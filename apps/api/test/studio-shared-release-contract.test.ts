import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020';
import type { AnySchemaObject, ValidateFunction } from 'ajv';
import { describe, expect, it } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';

/**
 * I3: the release handoff (Studio to Authoring) and the publish receipt (Authoring to Studio), copied from Studio.
 * Every sample is run through Authoring's own validator and canonical JSON. Files only: no database, no service.
 */
const vendor = fileURLToPath(new URL('../../../contracts/studio-shared/', import.meta.url));
const contracts = {
  'release-handoff': 'adi.utility.release-handoff.v1',
  'publish-receipt': 'adi.utility.publish-receipt.v1',
} as const;
type Contract = keyof typeof contracts;
type Json = Record<string, any>;
type Expected = {
  schema: string;
  cases: Record<string, { refused_by: 'schema' | 'rule'; pointer: string; keyword?: string; rule?: string; reason: string }>;
};

const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
const readJson = <T = Json>(path: string): T => JSON.parse(readFileSync(join(vendor, path), 'utf8')) as T;
const sample = (contract: Contract, kind: 'valid' | 'invalid', file: string) =>
  readJson(`fixtures/shared/${contract}/${kind}/${file}`);
const expected = (contract: Contract) => readJson<Expected>(`fixtures/shared/${contract}/invalid/expected.json`);
const validFiles = (contract: Contract) => readdirSync(join(vendor, `fixtures/shared/${contract}/valid`)).sort();

function listedFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? listedFiles(path) : [relative(vendor, path)];
  });
}

function validator(contract: Contract): ValidateFunction {
  const schema = readJson<AnySchemaObject>(`schemas/shared/${contract}.v1.schema.json`);
  return new Ajv2020({ allErrors: true, strict: false }).compile(schema);
}

/** The pointer and keyword of each refusal. `if` only says that a `then` beside it failed. */
function refusals(validate: ValidateFunction, document: unknown): [string, string][] {
  if (validate(document)) return [];
  return (validate.errors ?? []).filter((e) => e.keyword !== 'if').map((e) => [e.instancePath, e.keyword]);
}

// --- the rules a schema cannot state, as Studio names them -----------------------------------------------------------

const stepMembers = ['name', 'needs_first', 'applies_to', 'mandatory', 'finishing', 'result_kind', 'parts', 'rule_refs'];
const rulesOf = (template: Json) => ({
  steps: template.steps.map((step: Json) => Object.fromEntries(stepMembers.filter((m) => m in step).map((m) => [m, step[m]]))),
  decisions: template.decisions,
  reviews: template.reviews,
  safety_gates: template.safety_gates,
});
const digestOf = ({ digest: _digest, ...body }: Json) => jcsSha256(body);
const same = (a: unknown, b: unknown) => jcsSha256(a) === jcsSha256(b);

function isRealTime(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})(?![\s\S])/.exec(text);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((part) => Number(part ?? 0));
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) return false;
  if (hour! > 23 || minute! > 59 || second! > 59) return false;
  if (m[7] === 'Z') return true;
  const offsetMinutes = Number(m[7]!.slice(4, 6));
  const offset = (Number(m[7]!.slice(1, 3)) * 60 + offsetMinutes) * (m[7]![0] === '-' ? -1 : 1);
  return offsetMinutes <= 59 && offset >= -12 * 60 && offset <= 14 * 60;
}

function handoffFindings(handoff: Json): [string, string][] {
  const findings: [string, string][] = [];
  if (handoff.digest !== digestOf(handoff)) findings.push(['handoff.digest_is_of_this_payload', '/digest']);
  const template = handoff.compiled.template;
  if (!same(handoff.template, { key: template.template.key, version: template.template.version })) {
    findings.push(['handoff.names_the_compiled_template', '/template']);
  }
  if (!same(handoff.compiled.rules, rulesOf(template))) {
    findings.push(['handoff.rules_are_compiled_from_the_template', '/compiled/rules']);
  }
  const ids = new Set<string>();
  const versions = new Set<string>();
  handoff.fits.forEach((fit: Json, i: number) => {
    const version = `${fit.key}\n${fit.version}`;
    if (ids.has(fit.id) || versions.has(version)) findings.push(['handoff.fit_is_listed_once', `/fits/${i}`]);
    ids.add(fit.id);
    versions.add(version);
  });
  if (!isRealTime(handoff.released.at)) findings.push(['handoff.released_at_is_a_real_time', '/released/at']);
  return findings;
}

function receiptFindings(receipt: Json, handoff: Json): [string, string][] {
  const findings: [string, string][] = [];
  if (!same(receipt.release, { id: handoff.release.id, digest: handoff.digest })) {
    findings.push(['receipt.is_for_this_release', '/release']);
  }
  if (!isRealTime(receipt.published.at)) findings.push(['receipt.published_at_is_a_real_time', '/published/at']);
  return findings;
}

const theHandoff = () => sample('release-handoff', 'valid', 'valid.json');
const ruleFindings = (contract: Contract, document: Json) =>
  contract === 'release-handoff' ? handoffFindings(document) : receiptFindings(document, theHandoff());

/** Rules of the template inside a handoff are Studio's template rules; Authoring's I3 build brings them. */
const leftToTheBuild = new Set(['release-handoff/template-that-breaks-its-own-rules.json']);

describe('I3 shared form of release and publish, copied from Studio', () => {
  it('REQ-B02 every copied file is the same as Studio lists it, and nothing else is here', () => {
    const manifest = readFileSync(join(vendor, 'SHA256SUMS'));
    const pin = readJson<{ studioCommit: string; manifestSha256: string; studioManifestSha256: string }>('SOURCE.json');
    expect(pin.studioCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(pin.studioManifestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256(manifest)).toBe(pin.manifestSha256);
    const entries = new Map<string, string>();
    for (const line of manifest.toString('utf8').trimEnd().split('\n')) {
      const match = /^([0-9a-f]{64})  ((?:schemas|fixtures)\/shared(?:\/[A-Za-z0-9][A-Za-z0-9.-]*)+)$/.exec(line);
      if (!match || entries.has(match[2]!)) throw new Error('Invalid or repeated path in SHA256SUMS');
      entries.set(match[2]!, match[1]!);
    }
    expect([...entries.keys()].sort()).toEqual(
      [...listedFiles(join(vendor, 'schemas')), ...listedFiles(join(vendor, 'fixtures'))].sort(),
    );
    for (const [path, hash] of entries) expect(sha256(readFileSync(join(vendor, path))), path).toBe(hash);
  });

  it.each(Object.keys(contracts) as Contract[])('REQ-B02 %s is a closed Draft 2020-12 schema with its version', (contract) => {
    const schema = readJson<AnySchemaObject>(`schemas/shared/${contract}.v1.schema.json`);
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.$id).toBe(`urn:adi-labs:utility:${contract}:v1`);
    expect(schema.properties.schema_version).toEqual({ const: contracts[contract] });
    expect(schema.additionalProperties).toBe(false);
    expect(typeof validator(contract)).toBe('function');
  });

  it.each(Object.keys(contracts) as Contract[])('REQ-B02 %s accepts every valid sample', (contract) => {
    const validate = validator(contract);
    expect(validFiles(contract).length).toBeGreaterThan(0);
    for (const file of validFiles(contract)) {
      const document = sample(contract, 'valid', file);
      expect(refusals(validate, document), file).toEqual([]);
      expect(ruleFindings(contract, document), file).toEqual([]);
    }
  });

  it.each(Object.keys(contracts) as Contract[])('REQ-B02 %s refuses every invalid sample for the stated reason', (contract) => {
    const validate = validator(contract);
    const { cases } = expected(contract);
    const files = readdirSync(join(vendor, `fixtures/shared/${contract}/invalid`)).filter((f) => f !== 'expected.json');
    expect(files.sort()).toEqual(Object.keys(cases).sort());
    for (const [file, why] of Object.entries(cases)) {
      const document = sample(contract, 'invalid', file);
      if (why.refused_by === 'schema') {
        expect(refusals(validate, document), file).toEqual([[why.pointer, why.keyword]]);
      } else {
        expect(refusals(validate, document), file).toEqual([]);
        if (leftToTheBuild.has(`${contract}/${file}`)) continue;
        expect(ruleFindings(contract, document), file).toEqual([[why.rule, why.pointer]]);
      }
    }
  });

  it('REQ-B02 only the template rules inside a handoff are left to the I3 build', () => {
    const ruleSamples = (Object.keys(contracts) as Contract[]).flatMap((contract) =>
      Object.entries(expected(contract).cases)
        .filter(([, why]) => why.refused_by === 'rule' && !why.rule!.startsWith('handoff.') && !why.rule!.startsWith('receipt.'))
        .map(([file]) => `${contract}/${file}`),
    );
    expect(ruleSamples).toEqual([...leftToTheBuild]);
  });

  it('REQ-D07 Authoring computes the same digest as Studio wrote into each valid handoff', () => {
    for (const file of validFiles('release-handoff')) {
      const handoff = sample('release-handoff', 'valid', file);
      expect(digestOf(handoff), file).toBe(handoff.digest);
    }
  });

  it('REQ-D05 a release with no fit is accepted and nothing requires a project, task, sign-off or approval', () => {
    const handoff = sample('release-handoff', 'valid', 'released-with-no-fit.json');
    expect(handoff.fits).toEqual([]);
    expect(refusals(validator('release-handoff'), handoff)).toEqual([]);
    const schema = readJson<AnySchemaObject>('schemas/shared/release-handoff.v1.schema.json');
    expect(schema.required).toEqual(['schema_version', 'release', 'template', 'compiled', 'fits', 'released', 'digest']);
  });

  it.each(['cases', 'dataset_sha256', 'project_values', 'plans', 'answers', 'scores', 'scoring_profile', 'sme_sign_off', 'state'])(
    'REQ-D07 a handoff carrying %s is refused',
    (member) => {
      const handoff = { ...theHandoff(), [member]: 'anything' };
      expect(refusals(validator('release-handoff'), handoff)).toEqual([['', 'additionalProperties']]);
    },
  );

  it('REQ-D10 a receipt is tied to its release by id and digest, and to nothing else', () => {
    const receipt = sample('publish-receipt', 'valid', 'valid.json');
    expect(receiptFindings(receipt, theHandoff())).toEqual([]);
    const other = sample('release-handoff', 'valid', 'released-with-no-fit.json');
    expect(receiptFindings(receipt, other)).toEqual([['receipt.is_for_this_release', '/release']]);
  });

  it('REQ-E01 a receipt needs a person; a skill is recorded under that person, never instead', () => {
    const validate = validator('publish-receipt');
    const receipt = sample('publish-receipt', 'valid', 'published-through-a-skill.json');
    expect(refusals(validate, receipt)).toEqual([]);
    delete receipt.published.by;
    expect(refusals(validate, receipt)).toEqual([['/published', 'required']]);
  });
});
