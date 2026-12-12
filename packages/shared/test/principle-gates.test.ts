import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { jcsSha256 } from '../../../apps/api/src/anvil/jcs';
import { StudioClient } from '../../../apps/api/src/anvil/studio-client';
import { ensureStudioReleasePin, verifyStudioRelease } from '../../../apps/api/src/benchmark-v3/studio-release';
import baseline from './principle-baseline.json';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(import.meta.url);
const fromVitest = createRequire(require.resolve('vitest/package.json'));
const fromVite = createRequire(fromVitest.resolve('vite/package.json'));
const { parse } = fromVite('yaml') as { parse(source: string): unknown };

const frozenBuild = 'a38faac5625529dc04e800bbd4cda8e21cc47968';
const textFile = (path: string) => readFileSync(resolve(root, path), 'utf8');
const digest = (line: string) => createHash('sha256').update(line.trim()).digest('hex');
type Occurrence = { file: string; name: string; anchor: string };

function productFile(path: string) {
  if (path === '.env.example') return true;
  if (/^(docs|e2e|output)\//.test(path) || /(^|\/)(tests?|fixtures|samples|__tests__|__fixtures__|mocks?)\//.test(path)) return false;
  if (/(^|\/)(pnpm-lock|CHANGELOG)\.|\.(test|spec)\./i.test(basename(path))) return false;
  return /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|tf|sql|prisma|py|sh|zsh|html|css|ini|conf)$/i.test(path);
}

function namesIn(file: string, source: string): Occurrence[] {
  const expressions = Object.entries(baseline.names).map(([name, pattern]) =>
    [name, new RegExp(`(?<![a-z0-9])(?:${pattern})(?![a-z0-9])`, 'gi')] as const);
  const locations = [file, ...source.split(/\r?\n/)];
  return locations.flatMap((line, index) => expressions.flatMap(([name, pattern]) =>
    Array.from(line.matchAll(pattern), () => ({ file, name, anchor: index === 0 ? 'path' : digest(line) }))));
}

const keyFor = ({ file, name, anchor }: Occurrence) => JSON.stringify([file, name, anchor]);
const countOccurrences = (entries: Occurrence[]) => {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const key = keyFor(entry);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};

function enforceNameBudget(entries: Occurrence[], budgets: Map<string, number>) {
  const over = [...countOccurrences(entries)].flatMap(([key, count]) =>
    count > (budgets.get(key) ?? 0) ? [`${key} +${count - (budgets.get(key) ?? 0)}`] : []);
  if (over.length) throw new Error(`New use-case occurrences:\n${over.join('\n')}`);
}

function repositoryFiles() {
  return [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(file => productFile(file) && existsSync(resolve(root, file))))];
}

describe('REQ-A01 use-case name ratchet', () => {
  it('accepts neutral code and fails a planted use-case identifier', () => {
    expect(() => enforceNameBudget(namesIn('apps/demo/src/run.ts', "const kind = 'case-family';"), new Map())).not.toThrow();
    expect(() => enforceNameBudget(namesIn('apps/demo/src/run.ts', "const kind = 'AML_UC1';"), new Map())).toThrow(/New use-case occurrences/);
  });

  it('allows removing debt and detects a second occurrence on the same anchored line', () => {
    const file = 'apps/demo/src/run.ts';
    const line = "const kind = 'KYC-K2';";
    const debt = namesIn(file, line);
    expect(() => enforceNameBudget([], countOccurrences(debt))).not.toThrow();
    expect(() => enforceNameBudget(namesIn(file, `${line}\n${line}`), countOccurrences(debt))).toThrow(/\+1/);
  });

  it('permits only the frozen occurrence counts in product files', () => {
    const budgets = new Map<string, number>();
    for (const [file, name, anchor, count] of baseline.occurrences) {
      const key = keyFor({ file: String(file), name: String(name), anchor: String(anchor) });
      expect(budgets.has(key)).toBe(false);
      expect(Number.isInteger(count) && Number(count) > 0).toBe(true);
      budgets.set(key, Number(count));
    }
    const frozenFiles = new Set(baseline.occurrences.map(([file]) => String(file)));
    const frozenOccurrences = [...frozenFiles].flatMap(file => {
      const source = execFileSync('git', ['show', `${frozenBuild}:${file}`], { cwd: root, encoding: 'utf8' });
      return namesIn(file, source);
    });
    const original = countOccurrences(frozenOccurrences);
    for (const [key, count] of budgets) expect(count).toBeLessThanOrEqual(original.get(key) ?? 0);

    const acceptedRef = 'refs/remotes/origin/automation/v3-build';
    const snapshotPath = 'packages/shared/test/principle-baseline.json';
    const acceptedFiles = execFileSync('git', ['ls-tree', '--name-only', acceptedRef, '--', snapshotPath], { cwd: root, encoding: 'utf8' });
    if (acceptedFiles.trim()) {
      const accepted = JSON.parse(execFileSync('git', ['show', `${acceptedRef}:${snapshotPath}`], { cwd: root, encoding: 'utf8' })) as typeof baseline;
      expect(baseline.names).toEqual(accepted.names);
      const previous = new Map(accepted.occurrences.map(([file, name, anchor, count]) =>
        [keyFor({ file: String(file), name: String(name), anchor: String(anchor) }), Number(count)]));
      for (const [key, count] of budgets) expect(count).toBeLessThanOrEqual(previous.get(key) ?? 0);
    }
    enforceNameBudget(repositoryFiles().flatMap(file => namesIn(file, textFile(file))), budgets);
  });
});

type TemplateSpec = { template: { key: string; version: number } } & Record<string, unknown>;
const templateSpec = { template: { key: 'fixture-family', version: 1 }, procedure: { steps: ['review'] } };
const templateVersionId = '10000000-0000-4000-8000-000000000001';
const clientId = '10000000-0000-4000-8000-000000000002';

async function releaseFor(cases: string[], caseBearing: boolean, spec: TemplateSpec = templateSpec) {
  const template = { key: spec.template.key, version: spec.template.version, sha256: jcsSha256(spec) };
  const envelope = {
    template,
    compiler_version: 'fixture',
    release_gate_results: [],
    ...(caseBearing ? {
      reference_plans: cases.map(id => ({ row_id: id, length: 1, steps: ['review'] })),
      readable_tables_ref: `sha256:${jcsSha256({ dry_run: { ordinary_cases: cases.map(case_id => ({ case_id })) } })}`,
    } : {}),
  };
  const bundle_sha256 = jcsSha256(envelope);
  const protocol = { schema_id: 'rlgym.enterprise-metrics.v1', studio_evidence_sha256: bundle_sha256 };
  const metric_protocol_ref = { sha256: jcsSha256(protocol) };
  const ref = { template_version_id: templateVersionId, bundle_sha256, metric_protocol_ref };
  const loopbackOnly = new StudioClient(
    { apiUrl: 'http://127.0.0.1:19180', key: '', actorId: '', actorRoles: '', tenantId: '' },
    async input => {
      const path = new URL(input).pathname;
      if (path === `/api/v1/compiled-bundles/${bundle_sha256}`) return Response.json({ ...envelope, metric_protocol_ref });
      if (path === `/api/v1/metric-protocols/${metric_protocol_ref.sha256}`) return Response.json(protocol);
      throw new Error('Unexpected Studio fixture route');
    },
  );
  const identity = await verifyStudioRelease(loopbackOnly, ref);
  return { ref, identity };
}

function nativePinStore() {
  type Values = Record<string, unknown>;
  type Row = Values & { template?: Values };
  let template: Values;
  let release: Row | null = null;
  const tx = {
    $executeRaw: async () => 0,
    domain: { upsert: async () => ({ id: 'fixture-domain' }) },
    template: { create: async ({ data }: { data: Values }) => (template = { id: 'fixture-template', ...data }) },
    studioTemplateRelease: {
      findFirst: async () => release,
      create: async ({ data }: { data: Values }) => (release = { ...data, template }),
    },
  } as unknown as Parameters<typeof ensureStudioReleasePin>[0];
  return tx;
}

describe('REQ-A02 template data separation', () => {
  const dataKey = /^(?:cases?|case_ids?|case_list|dataset(?:_fingerprint|_sha256|_ref)?|expected_(?:answer|outcome)|reference_plans)$/;
  function dataFields(document: unknown, path = '$'): string[] {
    if (Array.isArray(document)) return document.flatMap((entry, index) => dataFields(entry, `${path}[${index}]`));
    return Object.entries(object(document)).flatMap(([key, value]) =>
      dataKey.test(key) ? [`${path}.${key}`] : dataFields(value, `${path}.${key}`));
  }

  it('finds planted case and answer data in nested template fields', () => {
    expect(dataFields(templateSpec)).toEqual([]);
    expect(dataFields({ ...templateSpec, procedure: { expected_answer: 'planted', case_ids: ['case-a'] } }))
      .toEqual(['$.procedure.expected_answer', '$.procedure.case_ids']);
  });

  it.each(Object.keys(baseline.names))('keeps the stored %s template and release pin unchanged when data stays in the suite', async family => {
    const spec = JSON.parse(textFile(`contracts/studio-v3/fixtures/v3/${family}/template.json`)) as TemplateSpec;
    expect(dataFields(spec)).toEqual([]);
    const before = jcsSha256(spec);
    const tx = nativePinStore();
    const one = await releaseFor(['case-a'], false, spec);
    const old = await ensureStudioReleasePin(tx, clientId, one.ref, one.identity);
    const two = await releaseFor(['case-a', 'case-b'], false, spec);
    const current = await ensureStudioReleasePin(tx, clientId, two.ref, two.identity);
    expect(jcsSha256(spec)).toBe(before);
    expect(jcsSha256(current.template)).toBe(jcsSha256(old.template));
    expect(current.release.bundleSha256).toBe(old.release.bundleSha256);
    expect(two.ref).toEqual(one.ref);
  });

  it('detects a planted case fingerprint in the native immutable release pin', async () => {
    const tx = nativePinStore();
    const clean = await releaseFor(['case-a'], false);
    const planted = await releaseFor(['case-a'], true);
    await ensureStudioReleasePin(tx, clientId, clean.ref, clean.identity);
    await expect(ensureStudioReleasePin(tx, clientId, planted.ref, planted.identity)).rejects.toMatchObject({
      code: 'STUDIO_RELEASE_FROZEN',
    });
  });

  describe('case-bound compiled Studio wire on the frozen Authoring boundary', () => {
    let hashes: string[];
    beforeAll(async () => {
      // This is the Studio wire shape, not a compiler implementation in Authoring.
      // Before declaring expected failure, independently verify both synthetic authoring inputs.
      const one = await releaseFor(['case-a'], true);
      const two = await releaseFor(['case-a', 'case-b'], true);
      expect(one.identity).toEqual(two.identity);
      const pin = async (release: Awaited<ReturnType<typeof releaseFor>>) =>
        (await ensureStudioReleasePin(nativePinStore(), clientId, release.ref, release.identity)).release.bundleSha256;
      hashes = [await pin(one), await pin(two)];
    });

    it.fails('requires the accepted compiled release pin to stay unchanged after one added case (S2, S5, S10)', () => {
      expect(hashes[0]).toBe(hashes[1]);
    });
  });
});

// awk emits only a host port and a PostgreSQL database identifier. It strips URL
// userinfo before examining the authority and never returns the input text.
const redactEndpoints = String.raw`
{
  line=$0
  while (match(line, /(https?|postgres(ql)?|redis):\/\/[^"'[:space:]\$]+/)) {
    uri=substr(line,RSTART,RLENGTH); line=substr(line,RSTART+RLENGTH)
    scheme=uri; sub(/:\/\/.*/, "", scheme); sub(/^[^:]+:\/\//, "", uri)
    authority=uri; sub(/\/.*$/, "", authority); sub(/^.*@/, "", authority)
    port=authority
    if (port ~ /:[0-9]+$/) {sub(/^.*:/, "", port); print "port " port}
    if (scheme ~ /^postgres/ && index(uri, "/") > 0) {
      db=uri; sub(/^[^\/]+\//, "", db); sub(/[?#].*$/, "", db)
      if (db ~ /^[a-zA-Z_][a-zA-Z0-9_-]*$/) print "database " db
    }
  }
  line=$0
  while (match(line, /(--port[ =]+|[A-Z_]*PORT=)[0-9]+/)) {
    field=substr(line,RSTART,RLENGTH); line=substr(line,RSTART+RLENGTH); sub(/^[^0-9]*/, "", field)
    print "port " field
  }
  line=$0
  while (match(line, /(POSTGRES_DB|PGDATABASE|DATABASE_NAME)=["']?[a-zA-Z_][a-zA-Z0-9_-]*/)) {
    field=substr(line,RSTART,RLENGTH); line=substr(line,RSTART+RLENGTH)
    sub(/^[^=]+=["']?/, "", field); print "database " field
  }
}
`;
function safeEndpoints(input: { path: string } | { fixture: string }) {
  const args = [redactEndpoints, ...('path' in input ? [input.path] : [])];
  return execFileSync('awk', args, {
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    ...('fixture' in input ? { input: input.fixture } : {}),
  }).split('\n').filter(line => /^(port [0-9]+|database [a-zA-Z_][a-zA-Z0-9_-]*)$/.test(line));
}
function enforcePilotSeparation(settings: string[]) {
  const forbidden = new Set([
    ...baseline.pilot.ports.map(port => `port ${port}`),
    ...baseline.pilot.databases.map(name => `database ${name}`),
  ]);
  const collisions = settings.filter(value => forbidden.has(value));
  if (collisions.length) throw new Error(`Pilot endpoints found: ${[...new Set(collisions)].join(', ')}`);
}

describe('REQ-A08 local build isolation', () => {
  it('accepts an isolated config and fails a planted pilot database and port independently', () => {
    expect(() => enforcePilotSeparation(safeEndpoints({ fixture: 'database=postgresql://127.0.0.1:55442/praxis_authoring_v3_build' }))).not.toThrow();
    expect(() => enforcePilotSeparation(safeEndpoints({ fixture: `DATABASE_URL=postgresql://127.0.0.1:55442/${baseline.pilot.databases[0]}` }))).toThrow(/database/);
    expect(() => enforcePilotSeparation(safeEndpoints({ fixture: `PGDATABASE=${baseline.pilot.databases[1]}` }))).toThrow(/database/);
    expect(() => enforcePilotSeparation(safeEndpoints({ fixture: `exec next dev --port ${baseline.pilot.ports[0]}` }))).toThrow(/port/);
  });

  it('reads the actual B0 Authoring build launcher through the redacted endpoint projection', () => {
    const path = process.env.PRAXIS_C6_BUILD_CONFIG ?? resolve(root, '../authoring-local.zsh');
    const settings = safeEndpoints({ path });
    enforcePilotSeparation(settings);
    expect(new Set(settings)).toEqual(new Set(baseline.buildEndpoints));
  });
});

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const browserCommand = /\b(?:playwright|puppeteer|selenium|cypress|chromium|chromedriver|firefox|geckodriver|webkit|safari|chrome|browserstack|saucelabs|xvfb-run)\b|\btest:e2e\b|\bbrowser-actions\//i;
const recursiveTests = /\bpnpm\s+(?:-r|--recursive)\s+(?:run\s+)?test\b/;
function browserJobs(file: string, yaml: string, packageTestsUseBrowser: boolean) {
  return Object.entries(object(object(parse(yaml)).jobs)).flatMap(([job, value]) => {
    const spec = object(value);
    const steps = Array.isArray(spec.steps) ? spec.steps.map(object) : [];
    const image = (entry: unknown) => typeof entry === 'string' ? entry : object(entry).image;
    const commands = [spec.uses, image(spec.container), ...Object.values(object(spec.services)).map(image),
      ...steps.flatMap(step => [step.run, step.uses])];
    return commands.some(command => typeof command === 'string' &&
      (browserCommand.test(command) || (packageTestsUseBrowser && recursiveTests.test(command))))
      ? [`${file}:${job}`] : [];
  });
}

function enforceNoBrowser(jobs: string[]) {
  if (jobs.length) throw new Error(`Hosted browser jobs: ${jobs.join(', ')}`);
}

describe('REQ-A10 no hosted browser jobs', () => {
  it('accepts a non-browser workflow and fails planted manual and indirect browser jobs', () => {
    const job = (run: string) => `on: workflow_dispatch\njobs:\n  check:\n    if: github.event_name == 'workflow_dispatch'\n    steps:\n      - run: ${run}\n`;
    expect(() => enforceNoBrowser(browserJobs('fixture.yml', job('pnpm -r typecheck'), true))).not.toThrow();
    expect(() => enforceNoBrowser(browserJobs('fixture.yml', job('pnpm exec playwright test'), false))).toThrow(/fixture.yml:check/);
    expect(() => enforceNoBrowser(browserJobs('fixture.yml', job('pnpm -r test'), true))).toThrow(/fixture.yml:check/);
  });

  it('rejects browser jobs anywhere in the current workflows, including workflow_dispatch', () => {
    const workflows = '.github/workflows';
    const packageTestsUseBrowser = execFileSync('git', [
      'ls-files', '-z', '--cached', '--others', '--exclude-standard', 'apps', 'packages',
    ], { cwd: root, encoding: 'utf8' }).split('\0')
      .filter(file => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file))
      .some(file => /\b(?:chromium|firefox|webkit|puppeteer)\s*\.\s*launch\s*\(/.test(textFile(file)));
    enforceNoBrowser(readdirSync(resolve(root, workflows)).filter(file => /\.ya?ml$/.test(file)).sort()
      .flatMap(file => browserJobs(file, textFile(`${workflows}/${file}`), packageTestsUseBrowser)));
  });
});
