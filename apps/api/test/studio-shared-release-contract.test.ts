import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020';
import type { AnySchemaObject, ValidateFunction } from 'ajv';
import { describe, expect, it } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';
import { handoffFindings, isHandoff, receiptFindings, type Handoff, type Receipt } from '../src/benchmark-v3/v4-release-contract';

import { briefShape } from '../src/benchmark-v3/v4-setup-brief';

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

const digestOf = ({ digest: _digest, ...body }: Json) => jcsSha256(body);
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

const theHandoff = () => sample('release-handoff', 'valid', 'valid.json') as Handoff;
function ruleFindings(contract: Contract, document: Json) {
  return contract === 'release-handoff'
    ? handoffFindings(document as Handoff)
    : receiptFindings(document as Receipt, theHandoff());
}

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
        expect(ruleFindings(contract, document), file).toEqual([[why.rule, why.pointer]]);
      }
    }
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
    expect(receiptFindings(receipt as Receipt, theHandoff())).toEqual([]);
    const other = sample('release-handoff', 'valid', 'released-with-no-fit.json');
    expect(receiptFindings(receipt as Receipt, other as Handoff)).toEqual([['receipt.is_for_this_release', '/release']]);
  });

  it('REQ-E01 a receipt needs a person; a skill is recorded under that person, never instead', () => {
    const validate = validator('publish-receipt');
    const receipt = sample('publish-receipt', 'valid', 'published-through-a-skill.json');
    expect(refusals(validate, receipt)).toEqual([]);
    delete receipt.published.by;
    expect(refusals(validate, receipt)).toEqual([['/published', 'required']]);
  });
});

describe('Studio procedure steps with a final-decision condition', () => {
  function conditionalHandoff() {
    const handoff = theHandoff();
    const skipWhen = [handoff.compiled.template.decisions[0].name];
    handoff.compiled.template.steps[0].skip_when = skipWhen;
    handoff.compiled.rules.steps[0].skip_when = [...skipWhen];
    handoff.compiled.rules.order_grading = 'per_step';
    handoff.digest = digestOf(handoff);
    return handoff;
  }

  it('keeps the optional condition from the release in the locked Setup shape', () => {
    const handoff = conditionalHandoff();
    expect(isHandoff(handoff)).toBe(true);
    const shape = briefShape({ handoff, templateKey: handoff.template.key, version: handoff.template.version });
    expect(shape.steps[0]?.skipWhen).toEqual(handoff.compiled.template.steps[0].skip_when);
    expect(shape.steps[1]).not.toHaveProperty('skipWhen');
    expect(handoff.digest).toBe(digestOf(handoff));
  });

  it('refuses a condition that names an unknown decision', () => {
    const handoff = conditionalHandoff();
    handoff.compiled.template.steps[0].skip_when = ['unknown-decision'];
    handoff.compiled.rules.steps[0].skip_when = ['unknown-decision'];
    handoff.digest = digestOf(handoff);
    expect(handoffFindings(handoff)).toEqual([
      ['template.skip_when_decision_exists', '/compiled/template/steps/0/skip_when/0'],
    ]);
    expect(isHandoff(handoff)).toBe(false);
  });

  it('refuses a compiled rule that drops the condition', () => {
    const handoff = conditionalHandoff();
    delete handoff.compiled.rules.steps[0].skip_when;
    handoff.digest = digestOf(handoff);
    expect(handoffFindings(handoff)).toEqual([['handoff.rules_are_compiled_from_the_template', '/compiled/rules']]);
    expect(isHandoff(handoff)).toBe(false);
  });

  it.each([[[]], [['', 'another']], [['same', 'same']], ['stop']])('refuses a malformed condition: %j', (condition) => {
    const handoff = conditionalHandoff();
    handoff.compiled.template.steps[0].skip_when = condition;
    handoff.compiled.rules.steps[0].skip_when = condition;
    handoff.digest = digestOf(handoff);
    expect(refusals(validator('release-handoff'), handoff)).toHaveLength(2);
    expect(isHandoff(handoff)).toBe(false);
  });
});

describe('#123/#124 the order marker comes from the procedure, never from the template', () => {
  function conditionalHandoff() {
    const handoff = theHandoff();
    handoff.compiled.template.steps[0].skip_when = [handoff.compiled.template.decisions[0].name];
    handoff.compiled.rules.steps[0].skip_when = [handoff.compiled.template.decisions[0].name];
    handoff.compiled.rules.order_grading = 'per_step';
    handoff.digest = digestOf(handoff);
    return handoff;
  }

  it('a step that names skip_when makes the compiled rules carry order_grading "per_step", kept byte for byte', () => {
    const handoff = conditionalHandoff();
    const bytes = JSON.stringify(handoff);
    expect(refusals(validator('release-handoff'), handoff)).toEqual([]);
    expect(handoffFindings(handoff)).toEqual([]);
    expect(isHandoff(handoff)).toBe(true);
    expect(JSON.stringify(handoff)).toBe(bytes);
  });

  it('a procedure with no skip_when compiles as before: its rules carry no marker', () => {
    const handoff = theHandoff();
    expect(handoff.compiled.template.steps.some((s: Json) => 'skip_when' in s)).toBe(false);
    expect('order_grading' in handoff.compiled.rules).toBe(false);
    expect(isHandoff(handoff)).toBe(true);
  });

  it('refuses a conditional procedure whose rules leave the marker out', () => {
    const handoff = conditionalHandoff();
    delete handoff.compiled.rules.order_grading;
    handoff.digest = digestOf(handoff);
    expect(handoffFindings(handoff)).toEqual([['handoff.rules_are_compiled_from_the_template', '/compiled/rules']]);
    expect(isHandoff(handoff)).toBe(false);
  });

  it('refuses a marker on a procedure with no skip_when', () => {
    const handoff = theHandoff();
    handoff.compiled.rules.order_grading = 'per_step';
    handoff.digest = digestOf(handoff);
    expect(handoffFindings(handoff)).toEqual([['handoff.rules_are_compiled_from_the_template', '/compiled/rules']]);
    expect(isHandoff(handoff)).toBe(false);
  });

  it('refuses the marker as a template member: the template carries no grading setting', () => {
    const handoff = conditionalHandoff();
    handoff.compiled.template.order_grading = 'per_step';
    handoff.digest = digestOf(handoff);
    expect(refusals(validator('release-handoff'), handoff)).toContainEqual(['/compiled/template', 'additionalProperties']);
    expect(isHandoff(handoff)).toBe(false);
  });

  it.each([['PER_STEP'], [true], [null], ['']])('refuses any other value: %j', (value) => {
    const handoff = conditionalHandoff();
    handoff.compiled.rules.order_grading = value;
    handoff.digest = digestOf(handoff);
    expect([...new Set(refusals(validator('release-handoff'), handoff).map(([path]) => path))]).toEqual(['/compiled/rules/order_grading']);
    expect(isHandoff(handoff)).toBe(false);
  });
});
