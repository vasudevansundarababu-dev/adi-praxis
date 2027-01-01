import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import type { AnySchemaObject } from 'ajv';
import { describe, expect, it } from 'vitest';

const vendor = fileURLToPath(new URL('../../../contracts/studio-v3/', import.meta.url));
const useCases = ['aml-uc1', 'aml-uc2', 'aml-uc3', 'aml-uc4', 'kyc-k1', 'kyc-k2', 'kyc-k3', 'kyc-k4'];
const schemaNames = [
  'template.v3', 'check.v1', 'plan.v1', 'trace.v1', 'case-review.v1', 'verdict.v1',
  'effective-binding.v2', 'compiled-bundle.v1', 'rlgym.enterprise-metrics.v1', 'metric-observation.v1',
  'tool-catalog.v1', 'conformance.v1', 'case-truth.v1', 'skill-run.v1', 'validation-issue.v1', 'common.v1',
];
const fixtureSchemas = {
  'template.json': 'template.v3',
  'plan.ok.json': 'plan.v1',
  'plan.invalid-order.json': 'plan.v1',
  'trace.pass.json': 'trace.v1',
  'trace.right-for-wrong-reason.json': 'trace.v1',
  'verdict.pass.expected.json': 'verdict.v1',
  'verdict.rfwr.expected.json': 'verdict.v1',
};
const digest = (content: Buffer) => createHash('sha256').update(content).digest('hex');
const readJson = <T>(path: string): T => JSON.parse(readFileSync(join(vendor, path), 'utf8')) as T;
const fixturePath = (useCase: string, file: string) => `fixtures/v3/${useCase}/${file}`;

function manifestEntries(source: string) {
  const entries = new Map<string, string>();
  const linePattern = /^([0-9a-f]{64})  ((?:schemas\/|fixtures\/v3\/[a-z0-9-]+\/)[A-Za-z0-9][A-Za-z0-9.-]*\.(?:json|md))$/;
  for (const line of source.trimEnd().split('\n')) {
    const match = line.match(linePattern);
    if (!match || entries.has(match[2]!)) throw new Error('Invalid or repeated path in Studio SHA256SUMS');
    entries.set(match[2]!, match[1]!);
  }
  return entries;
}

function listedFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listedFiles(path);
    if (!entry.isFile()) throw new Error(`Non-file entry in vendored contracts: ${relative(vendor, path)}`);
    return [relative(vendor, path)];
  });
}

function wireSchemas() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  const ids = new Map<string, string>();
  for (const name of schemaNames) {
    const schema = readJson<AnySchemaObject>(`schemas/${name}.schema.json`);
    expect(schema.$schema, name).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(typeof schema.$id, name).toBe('string');
    if (typeof schema.$id !== 'string') throw new Error(`Schema ID is missing for ${name}`);
    ids.set(name, schema.$id);
    ajv.addSchema(schema);
  }
  return (name: string) => {
    const id = ids.get(name);
    const validate = id && ajv.getSchema(id);
    if (!validate) throw new Error(`Unregistered Studio schema: ${name}`);
    return validate;
  };
}

function validOrder(plan: { steps: { step_id: string; depends_on: string[] }[] }) {
  const done = new Set<string>();
  for (const step of plan.steps) {
    if (done.has(step.step_id) || step.depends_on.some((id) => !done.has(id))) return false;
    done.add(step.step_id);
  }
  return true;
}

describe('REQ-I2 Studio contracts in Authoring', () => {
  it('REQ-I2 rejects traversal and duplicate entries in a manifest', () => {
    const hash = '0'.repeat(64);
    const line = `${hash}  schemas/check.v1.schema.json`;
    expect(manifestEntries(line).get('schemas/check.v1.schema.json')).toBe(hash);
    expect(() => manifestEntries(`${hash}  fixtures/v3/../outside.json`)).toThrow();
    expect(() => manifestEntries(`${line}\n${line}`)).toThrow();
  });

  it('REQ-I2 vendored contracts match the exact Studio receipt', () => {
    const manifest = readFileSync(join(vendor, 'SHA256SUMS'));
    const pin = readJson<{ studioCommit: string; manifestSha256: string }>('SOURCE.json');
    expect(pin.studioCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(digest(manifest)).toBe(pin.manifestSha256);
    const entries = manifestEntries(manifest.toString('utf8'));
    expect(entries.size).toBe(85);
    expect([...entries.keys()].sort()).toEqual([
      ...listedFiles(join(vendor, 'schemas')), ...listedFiles(join(vendor, 'fixtures/v3')),
    ].sort());
    expect(listedFiles(join(vendor, 'schemas')).sort()).toEqual(schemaNames.map((name) => `schemas/${name}.schema.json`).sort());
    for (const [path, hash] of entries) expect(digest(readFileSync(join(vendor, path))), path).toBe(hash);
  });

  it('REQ-I2 REQ-T1 REQ-T2 REQ-T3 REQ-P2 REQ-E5 accepts the Draft 2020-12 shared schemas', () => {
    const validate = wireSchemas();
    for (const name of schemaNames) expect(typeof validate(name), name).toBe('function');
  });

  it('REQ-I2 resolves the compiled bundle release gate issue and its common definitions', () => {
    const validate = wireSchemas()('compiled-bundle.v1');
    const sha256 = '1'.repeat(64);
    const issue = {
      code: 'REQUIRED_FIELD_MISSING',
      path: '/fields/0',
      blocking: true,
      owner: 'Praxis',
      message: 'A required field is missing.',
      action: 'Add the required field.',
    };
    const bundle = {
      template: { key: 'fixture-template', version: 1, sha256 },
      compiler_version: 1,
      gozen_graphs: [],
      pddl_domain: { ref: 'fixture-domain', sha256 },
      evaluator_configs: [],
      path_configs: [],
      reference_plans: [],
      metric_protocol_ref: { sha256 },
      readable_tables_ref: 'fixture-tables',
      release_gate_results: [issue],
    };
    expect(validate(bundle)).toBe(true);
    expect(validate({ ...bundle, release_gate_results: [{ ...issue, owner: 'Unknown service' }] })).toBe(false);
    expect(validate.errors?.map(({ instancePath, keyword }) => [instancePath, keyword])).toEqual([
      ['/release_gate_results/0/owner', 'enum'],
    ]);
  });

  it.each(useCases)('REQ-I2 REQ-G1 validates fixture shapes and declared ordering for %s', (useCase) => {
    const schema = wireSchemas();
    for (const [file, name] of Object.entries(fixtureSchemas)) {
      const validate = schema(name);
      expect(validate(readJson(fixturePath(useCase, file))), `${file}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
    expect(validOrder(readJson(fixturePath(useCase, 'plan.ok.json')))).toBe(true);
    expect(validOrder(readJson(fixturePath(useCase, 'plan.invalid-order.json')))).toBe(false);
  });

  it('REQ-I2 matches Studio’s negative schema pointers and keywords', () => {
    const schema = wireSchemas();
    const expected = readJson<Record<string, { schema: string; pointer: string; keyword: string }>>('fixtures/v3/invalid/expected.json');
    expect(Object.keys(expected).sort()).toEqual([
      'check-missing-id.json', 'check-unknown-result.json', 'template-forbidden-tool.json', 'trace-unknown-effect.json',
    ]);
    for (const [file, issue] of Object.entries(expected)) {
      const validate = schema(issue.schema);
      expect(validate(readJson(fixturePath('invalid', file))), file).toBe(false);
      expect(validate.errors?.map((error) => ({ pointer: error.instancePath, keyword: error.keyword })), file).toEqual([
        { pointer: issue.pointer, keyword: issue.keyword },
      ]);
    }
  });
});
