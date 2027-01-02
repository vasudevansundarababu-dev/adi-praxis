import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import { JcsError, jcsSha256 } from '../anvil/jcs';

type Row = Record<string, any>;
type PersonStamp = { by: { id: string; name: string }; at: string; skill?: { run_id: string; name: string } };
export type Handoff = {
  schema_version: 'adi.utility.release-handoff.v1';
  release: { id: string; tenant: string; revision: string };
  template: { key: string; version: number };
  compiled: { template: Row; rules: Row };
  fits: { id: string; key: string; version: number }[];
  released: PersonStamp;
  digest: string;
};
export type Receipt = {
  schema_version: 'adi.utility.publish-receipt.v1';
  release: { id: string; digest: string };
  authoring: { template_version_id: string };
  published: PersonStamp;
};

const ajv = new Ajv2020({ strict: false });
const schema = (name: string) => JSON.parse(readFileSync(
  new URL(`../../../../contracts/studio-shared/schemas/shared/${name}.v1.schema.json`, import.meta.url), 'utf8',
));
const handoffSchema = ajv.compile<Handoff>(schema('release-handoff'));
const receiptSchema = ajv.compile<Receipt>(schema('publish-receipt'));

export function isHandoff(value: unknown): value is Handoff {
  if (!handoffSchema(value)) return false;
  try {
    return handoffFindings(value).length === 0;
  } catch (error) {
    if (error instanceof JcsError) return false;
    throw error;
  }
}

export function isReceipt(value: unknown, handoff: Handoff): value is Receipt {
  return receiptSchema(value) && receiptFindings(value, handoff).length === 0;
}

const stepMembers = ['name', 'needs_first', 'skip_when', 'applies_to', 'mandatory', 'finishing', 'result_kind', 'parts', 'rule_refs'];
const rulesOf = (template: Row) => ({
  steps: template.steps.map((step: Row) => Object.fromEntries(stepMembers.filter((m) => m in step).map((m) => [m, step[m]]))),
  decisions: template.decisions,
  reviews: template.reviews,
  safety_gates: template.safety_gates,
  // #123/#124 (Studio contracts/shared_rules.py rules_of): a procedure with a step that names skip_when has its
  // step order graded step by step. The template carries no grading setting; other templates compile as before.
  ...(template.steps.some((step: Row) => 'skip_when' in step) ? { order_grading: 'per_step' } : {}),
});
const digestOf = ({ digest: _digest, ...body }: Row) => jcsSha256(body);
const same = (a: unknown, b: unknown) => jcsSha256(a) === jcsSha256(b);

function isRealTime(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})(?![\s\S])/.exec(text);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((part) => Number(part ?? 0));
  if (year === 0) return false;
  const date = new Date(0);
  date.setUTCFullYear(year!, month! - 1, day!);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month! - 1 || date.getUTCDate() !== day) return false;
  if (hour! > 23 || minute! > 59 || second! > 59) return false;
  if (m[7] === 'Z') return true;
  const offsetMinutes = Number(m[7]!.slice(4, 6));
  const offset = (Number(m[7]!.slice(1, 3)) * 60 + offsetMinutes) * (m[7]![0] === '-' ? -1 : 1);
  return offsetMinutes <= 59 && offset >= -12 * 60 && offset <= 14 * 60;
}

export function handoffFindings(handoff: Handoff): [string, string][] {
  const findings: [string, string][] = [];
  if (handoff.digest !== digestOf(handoff)) findings.push(['handoff.digest_is_of_this_payload', '/digest']);
  const template = handoff.compiled.template;
  if (!same(handoff.template, { key: template.template.key, version: template.template.version })) {
    findings.push(['handoff.names_the_compiled_template', '/template']);
  }
  if (!same(handoff.compiled.rules, rulesOf(template))) {
    findings.push(['handoff.rules_are_compiled_from_the_template', '/compiled/rules']);
  }
  findings.push(...templateFindings(template));
  const ids = new Set<string>();
  const versions = new Set<string>();
  handoff.fits.forEach((fit, i) => {
    const version = `${fit.key}\n${fit.version}`;
    if (ids.has(fit.id) || versions.has(version)) findings.push(['handoff.fit_is_listed_once', `/fits/${i}`]);
    ids.add(fit.id);
    versions.add(version);
  });
  if (!isRealTime(handoff.released.at)) findings.push(['handoff.released_at_is_a_real_time', '/released/at']);
  return findings;
}

export function receiptFindings(receipt: Receipt, handoff: Handoff): [string, string][] {
  const findings: [string, string][] = [];
  if (!same(receipt.release, { id: handoff.release.id, digest: handoff.digest })) {
    findings.push(['receipt.is_for_this_release', '/release']);
  }
  if (!isRealTime(receipt.published.at)) findings.push(['receipt.published_at_is_a_real_time', '/published/at']);
  return findings;
}

// Semantic rules from Studio contracts/shared_rules.py:127–210. Schema validation precedes this check.
function templateFindings(template: Row): [string, string][] {
  const findings: [string, string][] = [];
  const add = (rule: string, pointer: string) => findings.push([`template.${rule}`, `/compiled/template${pointer}`]);
  const names = (rows: Row[]) => new Set<string>(rows.map((row) => row.name));
  const unique = (rows: Row[], key: string, pointer: string) => {
    const seen = new Set<string>();
    rows.forEach((row, i) => {
      if (seen.has(row[key])) add('names_are_unique', `${pointer}/${i}/${key}`);
      seen.add(row[key]);
    });
  };
  for (const [member, key] of Object.entries({
    steps: 'name', case_kinds: 'name', capture: 'id', decisions: 'name',
    reviews: 'name', safety_gates: 'name', setup_needs: 'id',
  })) unique(template[member], key, `/${member}`);
  const parts = (fields: Row[], pointer: string) => fields.forEach((field, i) => {
    const path = `${pointer}/${i}/parts`;
    const rows = field.parts ?? [];
    unique(rows, 'id', path);
    parts(rows, path);
  });
  parts(template.capture, '/capture');
  const steps: Row[] = template.steps;
  const kinds = names(template.case_kinds);
  const decisions = names(template.decisions);
  const needs = new Map<string, string[]>(steps.map((step) => [step.name, step.needs_first]));
  steps.forEach((step, i) => {
    (step.needs_first as string[]).forEach((name, j) => {
      if (!needs.has(name)) add('needs_first_step_exists', `/steps/${i}/needs_first/${j}`);
    });
    ((step.applies_to ?? []) as string[]).forEach((name, j) => {
      if (!kinds.has(name)) add('step_case_kind_exists', `/steps/${i}/applies_to/${j}`);
    });
    ((step.skip_when ?? []) as string[]).forEach((name, j) => {
      if (!decisions.has(name)) add('skip_when_decision_exists', `/steps/${i}/skip_when/${j}`);
    });
  });
  const circular = steps.findIndex((step) => {
    const pending: string[] = [...step.needs_first];
    const seen = new Set<string>();
    while (pending.length) {
      const name = pending.pop()!;
      if (name === step.name) return true;
      if (seen.has(name)) continue;
      seen.add(name);
      for (const dependency of needs.get(name) ?? []) pending.push(dependency);
    }
    return false;
  });
  if (circular >= 0) add('steps_do_not_need_each_other_in_a_circle', `/steps/${circular}/needs_first`);
  const targets: Record<string, Set<string>> = {
    step: names(steps),
    decision: names(template.decisions),
    review: names(template.reviews),
    required_document: new Set(template.case_kinds.flatMap((kind: Row) => kind.required_documents)),
  };
  for (const [member, key] of [['reviews', 'before'], ['safety_gates', 'forbids']] as const) {
    (template[member] as Row[]).forEach((row, i) => {
      if (!targets[row[key].kind]?.has(row[key].name)) add('review_or_gate_target_exists', `/${member}/${i}/${key}`);
    });
  }
  (template.setup_needs as Row[]).forEach((need, i) => {
    (need.traces_to as Row[]).forEach((trace, j) => {
      if (!targets[trace.kind]?.has(trace.name)) add('trace_target_exists', `/setup_needs/${i}/traces_to/${j}`);
    });
  });
  return findings;
}
