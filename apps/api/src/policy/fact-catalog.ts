import { conditionFacts, conditionLabel, conditionProblems, derivedAsFact, FactCatalog, PolicyRuleBody, type DerivedFactDef } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { checkPackageFor } from './rule-check';

/** The project scope's latest fact catalog (fact-catalog.v1), or null when the PM has not set one up. */
/** The rule-check package for a project (D-153): from the catalog its template binds and its own stored catalog. */
export async function projectCheckPackage(tx: Db | Tx, projectId: string) {
  const [catalog, project] = await Promise.all([projectFactCatalog(tx, projectId), tx.project.findUnique({ where: { id: projectId }, select: { template: { select: { anvilSpec: true } } } })]);
  return { catalog, pkg: checkPackageFor(catalog, templateBoundFacts(project?.template?.anvilSpec ?? null)?.factCatalog || null) };
}

export async function projectFactCatalog(tx: Db | Tx, projectId: string): Promise<FactCatalog | null> {
  const row = await tx.projectFactCatalog.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
  if (!row) return null;
  const parsed = FactCatalog.safeParse(row.catalog);
  return parsed.success ? parsed.data : null;
}

/** A derived fact (C1 derived_facts) and the rule version that defines it. */
export interface DefinedFact {
  fact: DerivedFactDef;
  ruleId: string;
  ruleKey: string;
  versionId: string;
  version: number;
  state: string;
}

/**
 * KYC Judgment v1 A1: the derived facts the project's rules define, from each rule's latest version (an excluded rule
 * defines nothing). Conditions may name them; the export lists the approved ones.
 */
export async function definedFacts(tx: Db | Tx, projectId: string): Promise<DefinedFact[]> {
  const rules = await tx.policyRule.findMany({ where: { projectId }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } }, orderBy: { ruleKey: 'asc' } });
  return rules.flatMap((r) => {
    const v = r.versions[0];
    if (!v || v.state === 'EXCLUDED') return [];
    const d = PolicyRuleBody.parse(v.body).library?.defines;
    return d ? [{ fact: d, ruleId: r.id, ruleKey: r.ruleKey, versionId: v.id, version: v.version, state: v.state }] : [];
  });
}

/** The catalog conditions are checked against: the project's facts plus the derived facts its rules define. */
export async function conditionCatalog(tx: Db | Tx, projectId: string): Promise<FactCatalog | null> {
  const catalog = await projectFactCatalog(tx, projectId);
  if (!catalog) return null;
  const derived = await definedFacts(tx, projectId);
  return { ...catalog, facts: [...catalog.facts, ...derived.filter((d) => !catalog.facts.some((f) => f.id === d.fact.id)).map((d) => derivedAsFact(d.fact))] };
}

/**
 * Problems with a rule's derived-fact definition: it may name catalog facts only (never another derived fact), its id
 * may not be a catalog fact, and no other rule of the project may define the same id.
 */
export async function derivedFactProblems(tx: Db | Tx, projectId: string, ruleId: string | null, def: DerivedFactDef): Promise<string[]> {
  const catalog = await projectFactCatalog(tx, projectId);
  const out = conditionProblems(def.definition, catalog, `defines.${def.id}`);
  if (catalog?.facts.some((f) => f.id === def.id)) out.push(`defines: ${def.id} is a fact in the catalog; a derived fact needs its own id.`);
  const other = (await definedFacts(tx, projectId)).find((d) => d.fact.id === def.id && d.ruleId !== ruleId);
  if (other) out.push(`defines: ${def.id} is already defined by ${other.ruleKey}.`);
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * template.v1 policies.policy_bindings (E-002, optional): the logical facts the template supplies. Read from a top-level
 * `policies`, or from the execution part where Authoring keeps Studio's rules. Null when the template has none, which
 * is every template today: then every clause with a condition is "setup needed".
 */
export function templateBoundFacts(anvilSpec: unknown): { factCatalog: string; facts: string[] } | null {
  if (!isObj(anvilSpec)) return null;
  const exec = isObj(anvilSpec.execution) ? anvilSpec.execution : {};
  const candidates = [isObj(anvilSpec.policies) ? anvilSpec.policies.policy_bindings : undefined, isObj(exec.policies) ? exec.policies.policy_bindings : undefined, exec.policy_bindings];
  const b = candidates.find(isObj);
  if (!b || !Array.isArray(b.facts)) return null;
  return { factCatalog: typeof b.fact_catalog === 'string' ? b.fact_catalog : '', facts: b.facts.filter(isObj).map((f) => String(f.fact ?? '')).filter(Boolean) };
}

/**
 * D-189 (UC1 US Policy page, 2 Dec 2026): a project builds a policy library when its template binds the environment's
 * facts (D-091), or binds the environment's fact catalog by name with no facts yet: Studio's AML templates bind
 * `aml-test.facts@1` with `facts: []` (D-162), and they build libraries all the same. A fact catalog the project loads
 * on its own, for clause conditions, still doesn't count, and neither does a binding with no catalog name and no facts.
 */
export function buildsPolicyLibrary(anvilSpec: unknown): boolean {
  const b = templateBoundFacts(anvilSpec);
  return !!b && (b.facts.length > 0 || b.factCatalog.trim() !== '');
}

/** The project's approved (Reviewed) clause versions, each with its condition in plain language and whether the template binds every fact it needs. */
export async function approvedClauses(tx: Db | Tx, clientId: string, projectId: string, anvilSpec: unknown) {
  const catalog = await projectFactCatalog(tx, projectId);
  const bound = templateBoundFacts(anvilSpec);
  const rules = await tx.policyRule.findMany({ where: { clientId, projectId }, include: { versions: { where: { state: 'REVIEWED' }, orderBy: { version: 'desc' }, take: 1, include: { citations: { include: { documentVersion: { select: { id: true, sha256: true, version: true, documentId: true } } } } } } }, orderBy: { ruleKey: 'asc' } });
  return rules.flatMap((r) => {
    const v = r.versions[0];
    if (!v) return [];
    const body = PolicyRuleBody.parse(v.body);
    const condition = body.condition ?? null;
    const facts = conditionFacts(condition);
    const missing = bound ? facts.filter((f) => !bound.facts.includes(f)) : facts;
    const src = v.citations[0]?.documentVersion ?? null;
    return [{
      clauseId: r.ruleKey,
      ruleId: r.id,
      versionId: v.id,
      version: v.version,
      title: body.title,
      condition,
      conditionText: conditionLabel(condition, catalog),
      exceptions: body.exceptions,
      facts,
      // "setup needed": the condition uses a fact the template does not bind (shown, never hidden).
      status: missing.length ? ('setup_needed' as const) : ('available' as const),
      missingFacts: missing,
      source: src ? { documentId: src.documentId, documentVersionId: src.id, documentVersion: src.version, sha256: src.sha256 } : null,
      approval: v.reviewedAt ? { approvalId: v.id, approvedById: v.reviewedById, approvedAt: v.reviewedAt.toISOString() } : null,
      bindingRevision: bound?.factCatalog || null,
    }];
  });
}

/** What starting a project's catalog from its template gives: the catalog, or why there is none (D-162). */
export type TemplateCatalog = { ok: true; catalog: FactCatalog } | { ok: false; code: 'NO_TEMPLATE_FACTS' | 'TEMPLATE_CATALOG_UNREADABLE'; message: string };

/** An environment catalog's name in policy bindings, "<id>@<version>" (Studio's; the library revision names it exactly). */
const CATALOG_NAME = /^([a-z][a-z0-9_.:-]{1,199})@([1-9][0-9]*)$/;

/** Why a catalog name can't be read. A full-width ＠ looks like @ on screen, so the first character that isn't plain ASCII is named. */
function unreadableName(name: string): string {
  const chars = [...name];
  const i = chars.findIndex((ch) => ch.codePointAt(0)! > 0x7e || ch.codePointAt(0)! < 0x20);
  const shown = chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : name;
  const why = i >= 0 ? ` Character ${i + 1} is U+${chars[i]!.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}, not plain ASCII.` : '';
  return `The template names its fact catalog "${shown}", which isn’t a name of the form <id>@<version> (for example aml-test.facts@1).${why} It can’t be loaded under that name, and the environment refuses a catalog under any other name. Studio corrects the template’s policy bindings.`;
}

/**
 * A first project fact catalog from the template's policy bindings, so the PM does not have to type JSON. A binding
 * entry may carry type, label and allowed_values (fact-catalog.v1 fields); otherwise the fact is text, available from
 * case data. The PM can edit it afterwards; saving makes a new version.
 * - Bindings that name the environment's catalog ("<id>@<version>", KYC Judgment v1 C1/C2) give it that identity, so the
 *   policy library names the catalog the environment resolves conditions with (G5). D-162: also with no facts
 *   (`facts: []`, Studio's AML TEST templates, whose rules have no conditions).
 * - D-162: a name that can't be read is refused with the reason. It is never replaced by a project-scope catalog,
 *   whose library the environment would refuse at every reset.
 * - Bindings with facts and no name give a project-scope catalog, as before.
 */
export function templateCatalog(anvilSpec: unknown, projectId: string): TemplateCatalog {
  const none = { ok: false, code: 'NO_TEMPLATE_FACTS', message: 'This project’s template does not bind any policy facts yet, so there is nothing to start from. Studio adds them to the template (policy bindings).' } as const;
  if (!isObj(anvilSpec)) return none;
  const exec = isObj(anvilSpec.execution) ? anvilSpec.execution : {};
  const b = [isObj(anvilSpec.policies) ? anvilSpec.policies.policy_bindings : undefined, isObj(exec.policies) ? exec.policies.policy_bindings : undefined, exec.policy_bindings].find(isObj);
  if (!b || !Array.isArray(b.facts)) return none;
  const facts = b.facts.filter(isObj).flatMap((f) => {
    const id = typeof f.fact === 'string' ? f.fact : '';
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(id)) return [];
    const type = ['string', 'number', 'boolean', 'date', 'enum'].includes(f.type as string) ? (f.type as FactCatalog['facts'][number]['type']) : 'string';
    const allowed = Array.isArray(f.allowed_values) ? f.allowed_values.filter((v) => ['string', 'number', 'boolean'].includes(typeof v)) as (string | number | boolean)[] : undefined;
    const label = typeof f.label === 'string' && f.label ? f.label : id.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
    return [{ id, label, type: allowed?.length && type === 'string' ? ('enum' as const) : type, ...(allowed?.length ? { allowed_values: allowed } : {}), availability: 'case_data' }];
  });
  // An empty catalog only when the template binds an empty list: entries that were all unreadable are not "no facts".
  if (!facts.length && b.facts.length) return none;
  const unique = facts.filter((f, i) => facts.findIndex((x) => x.id === f.id) === i);
  const name = typeof b.fact_catalog === 'string' ? b.fact_catalog : '';
  if (name) {
    const env = CATALOG_NAME.exec(name);
    if (!env) return { ok: false, code: 'TEMPLATE_CATALOG_UNREADABLE', message: unreadableName(name) };
    return { ok: true, catalog: FactCatalog.parse({ schema_version: 'adi.utility.fact-catalog.v1', catalog_id: env[1], version: Number(env[2]), owner: { kind: 'environment_version', id: name }, facts: unique }) };
  }
  if (!unique.length) return none;
  return { ok: true, catalog: FactCatalog.parse({ schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'project.facts', version: 1, owner: { kind: 'project_scope', id: projectId }, facts: unique }) };
}
