import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { Config } from '../config';
import type { Db } from '../db';
import { AppError, forbidden, notFound } from '../lib/errors';
import { GeminiVertexContentDrafter, GeminiVertexError, type ContentDrafter } from '../meta-compiler/drafter';
import { runStaffOrServiceCommandPrepared } from '../platform/command';
import contract from './writer-contract.json';

/**
 * M4: Gemini writes calibration narratives for the RL Gym's Claude judge. The RL Gym asks over its existing trusted
 * link (the route Rule Studio's drafting uses); Authoring calls Gemini on Vertex AI with its own Google sign-in, so the
 * RL Gym holds no Google key. The request must name an export this workspace received. The writing instructions are
 * fixed by the shared writer contract. The RL Gym sends the step, case facts, right answer and tests of the work.
 */

const access = { access: { roles: [] as const, apiClient: 'ANVIL' as const } };
const Point = z.string().min(1).max(1000);
export const NarrativeRequest = z.object({
  export_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  workspace: z.string().min(1).max(120),
  writer_contract: z.literal(contract.version).default(contract.version),
  step: z.string().min(1).nullish(),
  records_decisions: z.boolean().optional(),
  facts: z.record(z.string(), z.unknown()),
  right_answer: z.unknown().optional(),
  cover: z.array(Point).max(40),
  omit: z.array(Point).max(40),
}).strict();

export const WRITER_SYSTEM =
  contract.system.join(' ') + ' Return a JSON object {"narrative": string} and nothing else.';

type RequestBody = z.infer<typeof NarrativeRequest>;
const needsDecision = (body: RequestBody) => body.records_decisions ??
  [body.step ?? '', ...body.cover, ...body.omit].some((value) => new RegExp(contract.decisions_required, 'i').test(value));

export function writerMessage(body: RequestBody) {
  return `JUDGED STEP:\n${JSON.stringify(body.step ?? null)}\nRECORDS DECISIONS: ${needsDecision(body) ? 'yes' : 'no'}\n` +
    `CASE FACTS:\n${JSON.stringify(body.facts)}\nRIGHT ANSWER:\n${JSON.stringify(body.right_answer ?? null)}\n` +
    `COVER (tests the work must pass):\n${body.cover.map((p) => `- ${p}`).join('\n')}\n` +
    `OMIT (tests the work must visibly fail):\n${body.omit.map((p) => `- ${p}`).join('\n')}`;
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const narrativeResponse = z.object({ narrative: z.string().trim() }).strict();

function refusal(text: string, body: RequestBody) {
  if (!text) return contract.empty_reason;
  if (text.length > contract.max_length) return contract.length_reason;
  const normalized = ` ${words(text).join(' ')} `;
  for (const point of [...body.cover, ...body.omit]) {
    const test = words(point).join(' ');
    if (test && normalized.includes(` ${test} `)) return contract.copied_reason;
  }
  if (new RegExp(contract.forbidden_language, 'im').test(text)) return contract.language_reason;
  if (needsDecision(body) && ![...text.matchAll(new RegExp(contract.decision_line, 'gim'))].some(([, decision]) =>
    decision && words(decision).length >= 2 && !new RegExp(contract.absent_decision, 'i').test(decision.trim()))) {
    return contract.decision_reason;
  }
  return undefined;
}

export async function writeNarrative(model: ContentDrafter, body: RequestBody) {
  const prompt = writerMessage(body);
  let reason: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  for (let attempt = 0; attempt < contract.attempts; attempt++) {
    const completion = await model.complete({
      purpose: 'blueprint_content', system: WRITER_SYSTEM,
      user: reason ? `${prompt}\nRevise the write-up. ${reason}` : prompt,
      maxOutputTokens: 1024, thinkingLevel: 'low', timeoutMs: 60_000,
    }).catch((error: unknown) => {
      if (error instanceof GeminiVertexError) {
        throw new AppError(502, 'CALIBRATION_VERTEX_FAILED', 'The Gemini calibration writer failed.', error.providerError);
      }
      throw error;
    });
    inputTokens += completion.inputTokens ?? 0;
    outputTokens += completion.outputTokens ?? 0;
    let text: string;
    try {
      text = narrativeResponse.parse(JSON.parse(completion.text)).narrative;
    } catch {
      reason = contract.empty_reason;
      continue;
    }
    reason = refusal(text, body);
    if (!reason) return { text, model: model.model, inputTokens, outputTokens };
  }
  throw new AppError(422, 'CALIBRATION_NARRATIVE_INVALID', reason ?? contract.empty_reason);
}

type Settings = Pick<Config, 'VERTEX_PROJECT_ID' | 'VERTEX_LOCATION' | 'AUTHORING_MODEL'>;

function vertexWriter(config: Settings): ContentDrafter {
  const model = /^gemini:(gemini-[\w.-]+)$/.exec(config.AUTHORING_MODEL)?.[1];
  if (!model || !config.VERTEX_PROJECT_ID) {
    throw new AppError(503, 'CALIBRATION_VERTEX_UNAVAILABLE', 'Writing narratives needs the existing Authoring Gemini Vertex configuration.');
  }
  return new GeminiVertexContentDrafter(model, { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION });
}

export const calibrationWriterRoutes: FastifyPluginAsyncZod<{ db: Db; config: Settings; drafter?: ContentDrafter }> =
  async (app, { db, config, drafter }) => {
    app.post('/integrations/rl-gym/calibration-narratives', {
      config: access, schema: { tags: ['anvil'], body: NarrativeRequest },
    }, async (req, reply) => {
      const peer = req.apiClient!;
      await runStaffOrServiceCommandPrepared(db, req, reply, async () => {
        if (peer.exportWorkspace !== req.body.workspace) throw forbidden();
        const saved = await db.benchmarkV3Export.findUnique({
          where: { clientId_sha256: { clientId: peer.clientId, sha256: req.body.export_sha256 } },
        });
        if (!saved || saved.workspace !== peer.exportWorkspace || jcsSha256(saved.body) !== req.body.export_sha256) {
          throw notFound('Arrived export not found.');
        }
        const written = await writeNarrative(drafter ?? vertexWriter(config), req.body);
        return { ...written, saved };
      }, async ({ audit }, output) => {
        await audit({ entityType: 'Project', entityId: output.saved.projectId, action: 'calibration.narrative_written',
          after: { model: output.model, inputTokens: output.inputTokens, outputTokens: output.outputTokens } });
        return { status: 200, body: { text: output.text, model: output.model } };
      });
      return reply;
    });
  };
