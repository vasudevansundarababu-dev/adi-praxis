import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { loadVersionText } from '../src/policy/documents';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { createProject, publishV2Template, uc2Pack, uc2Profile } from '../test/e021-fixtures';

/**
 * D-186 (A2; 2 Dec 2026): one uploaded file holding several SOPs adds one SOP per section headed by its id, with the
 * id and title filled in; the PM reviews the sections first, and each SOP is a draft the PM still approves.
 * Synthetic (TEST) text only.
 */
const UC1_US = JSON.parse(readFileSync(new URL('../../../packages/shared/test/fixtures/design-setup-uc1-us.json', import.meta.url), 'utf8')) as Record<string, unknown>;
const RUN = 'uc1-design-20261201-1743';
const FILE = [
  'TEST bank SOPs for US-SCN-06 (synthetic).',
  '',
  '# SOP-L1-TRIAGE — Level 1 alert triage',
  '1. Open the alert and check its 24-hour window.',
  '2. Count the qualifying payments.',
  '',
  '## ESC-02: Level 2 escalation',
  'Route the alert to Level 2 with the evidence pack.',
  '',
  'ESC-03. Urgent routing with approved backup',
  'Use the approved backup queue when the primary queue is closed.',
  '',
  'ESC-04',
  'Ask the designated reviewer, and request the missing evidence.',
  '',
].join('\n');
const sha = (s: string) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');

function multipart(fields: Record<string, string>, file: { name: string; type: string; data: Buffer }) {
  const boundary = `----praxis${randomUUID()}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), file.data, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

type Heading = { index: number; line: number; sopId: string; title: string; suggestedTitle: string; chars: number; bodyChars: number; preview: string; current: { version: number; title: string } | null; listedByDesign: string | null };

describe('D-186: one file holding several SOPs', () => {
  let app: FastifyInstance;
  const storage = new MemoryStorage();
  let clientId: string;
  let pm: string;
  let otherPm: string;
  let reviewer: string;
  let projectId: string;

  beforeAll(async () => {
    app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage });
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDb();
    clientId = (await createClient()).id;
    const admin = await login(app, (await createUser(clientId, ['ADMIN'])).email);
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    otherPm = await login(app, (await createUser(clientId, ['PM'])).email);
    reviewer = await login(app, (await createUser(clientId, ['REVIEWER'])).email);
    projectId = await createProject(app, pm, await publishV2Template(app, admin, uc2Pack(uc2Profile())), 'TEST UC1 US (SOP file)');
  });

  const get = (url: string, cookie = pm) => app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie } });
  const post = (url: string, payload: unknown, cookie = pm) => app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie, ...idem() }, payload: payload as object });
  const send = (fields: Record<string, string>, opts: { text?: string; name?: string; dryRun?: boolean; cookie?: string; key?: string } = {}) => {
    const m = multipart(fields, { name: opts.name ?? 'TEST bank SOPs.md', type: 'text/markdown', data: Buffer.from(opts.text ?? FILE, 'utf8') });
    return app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/setup/sops/file${opts.dryRun ? '?dryRun=1' : ''}`, headers: { cookie: opts.cookie ?? pm, 'content-type': m.contentType, 'idempotency-key': opts.key ?? randomUUID() }, payload: m.body });
  };
  const add = (sections: { index: number; sopId: string; title: string }[], opts: Parameters<typeof send>[1] = {}) => send({ sha256: sha(opts.text ?? FILE), sections: JSON.stringify(sections) }, opts);
  const counts = async () => ({ documents: await db.policyDocument.count(), versions: await db.policyDocumentVersion.count(), approvals: await db.projectContentApproval.count(), audits: await db.auditEvent.count() });

  /** ESC-02 already in the library (v1), and the design's SOP list imported (the others marked "Text needed"). */
  async function seed() {
    expect((await post('/setup/sops/text', { sopId: 'ESC-02', title: 'Level 2 escalation (TEST)', text: 'Route to Level 2 (TEST v1).' })).statusCode).toBe(201);
    const imp = await post('/setup/design-import', { file: UC1_US, parts: ['sops'] });
    expect(imp.statusCode, imp.body).toBe(201);
  }

  it('the review lists each SOP heading with its id, title, size and first words, and what it is to the library; it saves nothing', async () => {
    await seed();
    const before = await counts();
    const r = await send({}, { dryRun: true });
    expect(r.statusCode, r.body).toBe(200);
    const plan = r.json() as { fileName: string; sha256: string; format: string; preambleChars: number; headings: Heading[] };
    expect(plan).toMatchObject({ fileName: 'TEST bank SOPs.md', sha256: sha(FILE), format: 'md', preambleChars: 'TEST bank SOPs for US-SCN-06 (synthetic).'.length });
    expect(plan.headings.map((h) => [h.index, h.line, h.sopId, h.title, h.suggestedTitle, h.current?.version ?? null, h.listedByDesign])).toEqual([
      [0, 3, 'SOP-L1-TRIAGE', 'Level 1 alert triage', 'Level 1 alert triage', null, RUN],
      [1, 7, 'ESC-02', 'Level 2 escalation', 'Level 2 escalation', 1, null],
      [2, 10, 'ESC-03', 'Urgent routing with approved backup', 'Urgent routing with approved backup', null, RUN],
      // The id alone: its title comes from the design's list.
      [3, 13, 'ESC-04', '', 'Designated reviewer / evidence request', null, RUN],
    ]);
    expect(plan.headings[0]!.preview).toBe('1. Open the alert and check its 24-hour window. 2. Count the qualifying payments.');
    expect(await counts()).toEqual(before);
  });

  it('adds each ticked SOP, from its heading to the next ticked one, as a draft; an unticked heading stays in the SOP above', async () => {
    await seed();
    const before = await counts();
    const key = randomUUID();
    const choices = [
      { index: 0, sopId: 'SOP-L1-TRIAGE', title: 'Level 1 alert triage' },
      { index: 1, sopId: 'ESC-02', title: 'Level 2 escalation' },
      { index: 3, sopId: 'ESC-04', title: 'Designated reviewer / evidence request' },
    ];
    const r = await add(choices, { key });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().added.map((a: { sopId: string; version: number; created: boolean }) => [a.sopId, a.version, a.created])).toEqual([
      ['SOP-L1-TRIAGE', 1, true],
      ['ESC-02', 2, true],
      ['ESC-04', 1, true],
    ]);
    // Nothing approved for the PM; ESC-02's first version is unchanged.
    expect(await counts()).toMatchObject({ documents: before.documents + 2, versions: before.versions + 3, approvals: before.approvals });
    const sops = (await get('/setup/sops')).json() as { items: { sopId: string; title: string; versions: { version: number; fileName: string; approved: unknown }[] }[]; textNeeded: { sopId: string }[] };
    expect(sops.items.map((i) => [i.sopId, i.title, i.versions.map((v) => [v.version, v.fileName, v.approved])])).toEqual([
      ['ESC-02', 'Level 2 escalation (TEST)', [[2, 'ESC-02.md', null], [1, 'ESC-02.md', null]]],
      ['ESC-04', 'Designated reviewer / evidence request', [[1, 'ESC-04.md', null]]],
      ['SOP-L1-TRIAGE', 'Level 1 alert triage', [[1, 'SOP-L1-TRIAGE.md', null]]],
    ]);
    // ESC-03 wasn't ticked: its text is in ESC-02, and the design's ESC-03 still needs its own.
    expect(sops.textNeeded.map((s) => s.sopId)).toEqual(['ESC-03']);
    const esc02 = await db.policyDocumentVersion.findFirstOrThrow({ where: { document: { projectId, sopId: 'ESC-02' }, version: 2 } });
    expect((await loadVersionText(storage, esc02)).text).toBe('## ESC-02: Level 2 escalation\nRoute the alert to Level 2 with the evidence pack.\n\nESC-03. Urgent routing with approved backup\nUse the approved backup queue when the primary queue is closed.');
    const triage = await db.policyDocumentVersion.findFirstOrThrow({ where: { document: { projectId, sopId: 'SOP-L1-TRIAGE' } } });
    expect((await loadVersionText(storage, triage)).text.startsWith('# SOP-L1-TRIAGE — Level 1 alert triage\n1. Open the alert')).toBe(true);
    expect(await db.auditEvent.findFirstOrThrow({ where: { action: 'policy.sops_added_from_file' } })).toMatchObject({ entityId: projectId, after: { fileName: 'TEST bank SOPs.md', sha256: sha(FILE), sops: [{ sopId: 'SOP-L1-TRIAGE', version: 1, created: true }, { sopId: 'ESC-02', version: 2, created: true }, { sopId: 'ESC-04', version: 1, created: true }] } });

    // The same request again: the same answer, nothing added. The same file again: the same text is reused.
    const after = await counts();
    const replay = await add(choices, { key });
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(r.json());
    expect(await counts()).toEqual(after);
    const again = await add(choices);
    expect(again.json().added.map((a: { created: boolean }) => a.created)).toEqual([false, false, false]);
    expect(await db.policyDocumentVersion.count()).toBe(after.versions);
  });

  it('says what is missing and changes nothing; only the project’s PM or an admin may add', async () => {
    await seed();
    const before = await counts();
    const none = await send({}, { dryRun: true, text: 'No SOP here.\nSee ESC-02 for the escalation.' });
    expect(none.statusCode).toBe(422);
    expect(none.json()).toMatchObject({ error: 'NO_SOPS_FOUND' });
    expect((await add([])).json()).toMatchObject({ message: 'Tick at least one SOP to add.' });
    const bad = await add([
      { index: 1, sopId: 'ESC-02', title: 'Level 2' },
      { index: 2, sopId: 'ESC-02', title: 'Urgent' },
      { index: 3, sopId: 'ESC-04', title: ' ' },
    ]);
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ error: 'SOPS_INVALID', details: { problems: ['ESC-04 needs a title.', '2 SOPs have the id ESC-02: give each its own id, or untick all but one.'] } });
    // A file other than the one reviewed.
    const changed = await send({ sha256: sha('another file'), sections: JSON.stringify([{ index: 0, sopId: 'SOP-L1-TRIAGE', title: 'Level 1' }]) });
    expect(changed.statusCode).toBe(409);
    expect((await send({}, { dryRun: true, cookie: otherPm })).statusCode).toBe(404);
    expect((await send({}, { dryRun: true, cookie: reviewer })).statusCode).toBe(403);
    expect(await counts()).toEqual(before);
  });
});
