import { builtInItemFields, CITATION_IDENTITY_FIELDS, itemFieldsOf, type ItemField } from './helpers';
import { isProfileV2, registerProfileV2 } from './v2';
import { FIELD_TYPES, SECTION_KEYS, TemplateProfileSchema, type ProfileCondition, type RequiredRule, type TemplateProfile } from './schema';

/**
 * The one template profile registry (handover ch. 05, ch. 16). A profile is registered once; registration checks it
 * and records a diagnostic when it is unsupported, so a broken profile never renders as a blank form.
 */

export type ProfileLookup =
  | { status: 'ok'; profile: TemplateProfile }
  | { status: 'unsupported'; workflow: string; problems: string[] }
  | { status: 'none'; workflow: string };

const registry = new Map<string, Exclude<ProfileLookup, { status: 'none' }>>();
const byId = new Map<string, TemplateProfile>();

/** Catalogue names match ignoring case, spacing and dash style (as the catalogue import does). */
export const workflowKey = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const KNOWN = new Set<string>(FIELD_TYPES);

/** Walks the raw input first, so an unknown type gets a plain diagnostic instead of a Zod enum message. */
function unknownTypes(raw: unknown): string[] {
  const out: string[] = [];
  const walk = (fields: unknown, path: string) => {
    if (!Array.isArray(fields)) return;
    fields.forEach((f, i) => {
      if (!isObj(f)) return;
      const p = `${path}.${typeof f.key === 'string' ? f.key : `[${i}]`}`;
      if (typeof f.type !== 'string' || !KNOWN.has(f.type)) out.push(`${p}: unsupported field type "${String(f.type)}"`);
      walk(f.itemFields, p);
    });
  };
  if (isObj(raw) && Array.isArray(raw.sections)) raw.sections.forEach((s, i) => isObj(s) && walk(s.fields, typeof s.key === 'string' ? s.key : `sections[${i}]`));
  return out;
}

/** Every reason a profile cannot be registered. Empty means supported. */
export function checkProfile(raw: unknown): string[] {
  const types = unknownTypes(raw);
  if (types.length) return types;
  const parsed = TemplateProfileSchema.safeParse(raw);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join('.') || 'profile'}: ${i.message}`);
  const p = parsed.data;
  const out: string[] = [];

  p.sections.forEach((s, i) => {
    if (s.key !== SECTION_KEYS[i]) out.push(`sections[${i}]: expected ${SECTION_KEYS[i]}, found ${s.key}`);
    if (s.checksOnly && s.key !== 'S8') out.push(`${s.key}: only S8 may be checks-only`);
    if (!s.fields.length && !(s.key === 'S8' && s.checksOnly)) out.push(`${s.key}: section has no fields`);
  });

  const top = new Map<string, ItemField>();
  for (const s of p.sections)
    for (const f of s.fields) {
      if ([...top.keys()].some((k) => k.endsWith(`.${f.key}`))) out.push(`${s.key}.${f.key}: duplicate field key`);
      top.set(`${s.key}.${f.key}`, f);
    }

  const checkConditions = (rule: RequiredRule | undefined, path: string, siblings: Map<string, ItemField> | null) => {
    if (!rule || typeof rule === 'boolean') return;
    for (const c of [...rule.anyOf, ...(rule.unless ?? [])] as ProfileCondition[]) {
      const ok = c.field.includes('.') ? top.has(c.field) : !!siblings?.has(c.field);
      if (!ok) out.push(`${path}: condition refers to unknown field "${c.field}"`);
    }
  };

  const outputFields = new Set<string>();
  const checkField = (f: ItemField, path: string, siblings: Map<string, ItemField> | null, section: string) => {
    if (f.type === 'pick_list' && !f.options?.length) out.push(`${path}: pick list has no options`);
    if (f.type === 'multi_select' && !f.options?.length && !f.allowCustom) out.push(`${path}: multi-select has no options`);
    if (f.type === 'tool_call' && !f.options?.length && !f.allowCustom) out.push(`${path}: tool call has no tool catalogue`);
    if (f.options && new Set(f.options.map((o) => o.value)).size !== f.options.length) out.push(`${path}: duplicate option values`);
    if (f.type === 'repeated_array' && !f.itemFields?.length) out.push(`${path}: repeated array has no item fields`);
    if (f.type === 'policy_citation' && f.itemFields) out.push(...citationVisibilityProblems(f, path));
    else if (f.type !== 'repeated_array' && f.itemFields) out.push(`${path}: only repeated arrays declare item fields`);
    if ((f.weightTotal !== undefined || f.requireCritical || f.scale || f.groups) && f.type !== 'criterion') out.push(`${path}: weight rules apply to criterion fields only`);
    if (f.criterionDefaults) {
      if (f.type !== 'criterion') out.push(`${path}: criterion defaults apply to criterion fields only`);
      const ids = f.criterionDefaults.map((d) => d.id);
      if (new Set(ids).size !== ids.length) out.push(`${path}: duplicate criterion default IDs`);
      const zeroToFour = f.scale === 'zero_to_four';
      for (const d of f.criterionDefaults) {
        // A default never carries another template's scoring scale (owner: KYC's 5/2/0 is never applied to a 0-4 form).
        if (zeroToFour && d.partialCredit !== undefined) out.push(`${path}: default ${d.id} gives "partial credit" (5/2/0) on a 0-4 field`);
        if (!zeroToFour && (d.level3 !== undefined || d.level2 !== undefined || d.level1 !== undefined)) out.push(`${path}: default ${d.id} gives levels 1-3 (0-4) on a 5/2/0 field`);
        if (d.group !== undefined && !f.groups?.some((g) => g.id === d.group)) out.push(`${path}: default ${d.id} names unknown group "${d.group}"`);
        if (d.criticalCondition !== undefined && d.critical !== true) out.push(`${path}: default ${d.id} has a whole-task failure condition but is not critical`);
      }
    }
    if (f.groups) {
      if (new Set(f.groups.map((g) => g.id)).size !== f.groups.length) out.push(`${path}: duplicate group IDs`);
      const total = f.groups.reduce((n, g) => n + g.weight, 0);
      if (f.weightTotal !== undefined && Math.abs(total - f.weightTotal) > 0.01) out.push(`${path}: group weights total ${total}, not ${f.weightTotal}`);
      for (const g of f.groups) if (g.minimum !== undefined && g.minimum > g.weight) out.push(`${path}: group ${g.id} minimum is above its weight`);
    }
    if (p.storage === 'canonical' && siblings === null && !f.path) out.push(`${path}: canonical profiles need a storage path for every field`);
    if (p.storage === 'sections' && f.path) out.push(`${path}: storage paths are for canonical profiles only`);
    if (f.outputField) {
      if (siblings !== null || section !== 'S6' || (f.type !== 'pick_list' && f.type !== 'number')) out.push(`${path}: only S6 pick-list or number fields map to an output field`);
      if (outputFields.has(f.outputField)) out.push(`${path}: duplicate output field "${f.outputField}"`);
      outputFields.add(f.outputField);
    }
    checkConditions(f.required, path, siblings);
    const items = itemFieldsOf(f);
    const keys = new Map<string, ItemField>();
    for (const sub of items) {
      if (keys.has(sub.key)) out.push(`${path}.${sub.key}: duplicate field key`);
      keys.set(sub.key, sub);
    }
    for (const sub of items) checkField(sub, `${path}.${sub.key}`, keys, section);
  };
  for (const s of p.sections) for (const f of s.fields) checkField(f, `${s.key}.${f.key}`, null, s.key);

  const title = top.get(`S1.${p.titleField}`);
  if (!title || title.type !== 'text') out.push(`titleField: S1.${p.titleField} must be a text field`);

  if (p.storage === 'sections' && !p.contract) out.push('contract: sections profiles need a contract mapping');
  if (p.contract) {
    const want = (ref: string | null, path: string, types: string[]) => {
      if (ref === null) return;
      const f = top.get(ref);
      if (!f) out.push(`contract.${path}: unknown field ${ref}`);
      else if (!types.includes(f.type)) out.push(`contract.${path}: ${ref} must be ${types.join(' or ')}`);
    };
    p.contract.objective.forEach((r, i) => {
      want(r, `objective[${i}]`, ['text', 'long_text']);
      if (!r.startsWith('S1.')) out.push(`contract.objective[${i}]: objective fields come from S1`);
    });
    p.contract.actorEvidence.forEach((r, i) => {
      want(r, `actorEvidence[${i}]`, [...FIELD_TYPES]);
      if ((top.get(r)?.visibility ?? 'author_and_agent') !== 'author_and_agent') out.push(`contract.actorEvidence[${i}]: ${r} is private`);
    });
    p.contract.privateEvidence.forEach((r, i) => want(r, `privateEvidence[${i}]`, ['text', 'long_text']));
    want(p.contract.policies, 'policies', ['policy_citation']);
    want(p.contract.decisionFields, 'decisionFields', ['repeated_array']);
    want(p.contract.criteria, 'criteria', ['criterion']);
    if (p.contract.outputsFrom === 'template_execution') {
      if (outputFields.size || p.contract.decisionFields) out.push('contract.outputsFrom: a form whose outputs come from the template execution declares no per-task output fields');
    } else if (!outputFields.size && !p.contract.decisionFields) out.push('contract: the profile declares no output fields (or set contract.outputsFrom "template_execution" for a reusable task)');
  }
  return out;
}

export type RegistrationResult = { ok: true; profile: TemplateProfile } | { ok: false; workflow: string | null; problems: string[] };

/**
 * Registers a profile for its catalogue workflow. An unsupported profile is recorded as a diagnostic. An `alternate`
 * profile is registered by ID only: the workflow's default form is unchanged, and a template version opts in through
 * `Template.profileId` (owner, 11 Nov 2026: KYC template version 2 follows the Golden Bank reference).
 */
export function registerProfile(raw: unknown, opts: { alternate?: boolean } = {}): RegistrationResult {
  const problems = checkProfile(raw);
  const workflow = isObj(raw) && typeof raw.catalogWorkflowName === 'string' ? raw.catalogWorkflowName : null;
  if (problems.length) {
    if (workflow && !opts.alternate) registry.set(workflowKey(workflow), { status: 'unsupported', workflow, problems });
    return { ok: false, workflow, problems };
  }
  const profile = TemplateProfileSchema.parse(raw);
  if (!opts.alternate) registry.set(workflowKey(profile.catalogWorkflowName), { status: 'ok', profile });
  byId.set(profile.profileId, profile);
  return { ok: true, profile };
}

/** The profile for a catalogue workflow, a diagnostic when its profile is unsupported, or `none`. */
export function profileForWorkflow(name: string): ProfileLookup {
  return registry.get(workflowKey(name)) ?? { status: 'none', workflow: name };
}

/** A supported profile by its ID. */
export const profileById = (id: string): TemplateProfile | undefined => byId.get(id);

/** Every supported profile. */
export const registeredProfiles = (): TemplateProfile[] => [...byId.values()];

/**
 * The form of one template version: its chosen profile (`profileId`) when set, else the workflow's default. A chosen
 * profile must belong to the same workflow.
 */
export function profileForTemplate(t: { workflowName: string; profileId?: string | null }): ProfileLookup {
  if (!t.profileId) return profileForWorkflow(t.workflowName);
  const p = byId.get(t.profileId);
  if (!p) return { status: 'unsupported', workflow: t.workflowName, problems: [`Unknown template profile ${t.profileId}`] };
  if (workflowKey(p.catalogWorkflowName) !== workflowKey(t.workflowName)) return { status: 'unsupported', workflow: t.workflowName, problems: [`Profile ${t.profileId} belongs to ${p.catalogWorkflowName}, not ${t.workflowName}`] };
  return { status: 'ok', profile: p };
}

/** Every supported profile a template of this workflow may choose (the default first). */
export function profilesForWorkflow(name: string): TemplateProfile[] {
  const def = profileForWorkflow(name);
  const all = [...byId.values()].filter((p) => workflowKey(p.catalogWorkflowName) === workflowKey(name));
  return def.status === 'ok' ? [def.profile, ...all.filter((p) => p !== def.profile)] : all;
}

const uploaded = new Set<string>();

/**
 * Registers an uploaded form (golden task pack) as an alternate profile. Idempotent for the same ID; the server loads
 * stored packs at start and after each upload. Returns the problems when the form is not supported.
 */
export function registerUploadedProfile(raw: unknown): string[] {
  // E-021: a v2 form (sections by kind) has its own registry; S1–S8 forms keep theirs.
  if (isProfileV2(raw)) {
    const v2 = registerProfileV2(raw);
    if (!v2.ok) return v2.problems;
    uploaded.add(v2.profile.profileId);
    return [];
  }
  const r = registerProfile(raw, { alternate: true });
  if (!r.ok) return r.problems;
  uploaded.add(r.profile.profileId);
  return [];
}

/** Whether a form came from an uploaded pack (as opposed to a built-in form). */
export const isUploadedProfile = (id: string) => uploaded.has(id);

/**
 * D26 follow-up (owner, 17 Nov 2026): a policy citation field may declare `itemFields` so RL Gym's projection, which
 * copies whole items of a field without `itemFields` (four confirmations, still-incompatible item 2), keeps the same
 * sub-fields private as ADI Forge does. The declaration is visibility metadata only: authoring, checks and the agent
 * view keep the built-in citation fields. It may only name built-in sub-fields with their built-in type, must declare
 * every agent-visible one as agent-visible, and never makes a private one visible.
 */
function citationVisibilityProblems(f: ItemField, path: string): string[] {
  const out: string[] = [];
  const builtIn = new Map([...builtInItemFields(f), ...CITATION_IDENTITY_FIELDS].map((x) => [x.key, x]));
  const isPrivate = (x: { visibility?: string }) => (x.visibility ?? 'author_and_agent') !== 'author_and_agent';
  // KYC Judgment v1 (C4): a citation field that is private as a whole (the SME's expected rules) keeps every sub-field
  // private and declares only the ones it uses; the agent never sees the field.
  const wholePrivate = isPrivate(f);
  // C4 writes the SME's notes as long text; in a private citation text and long text are the same kind of value.
  const TEXTUAL = new Set(['text', 'long_text']);
  const IDENTITY = new Set(['ruleId', 'ruleVersion', 'textSha256']);
  const declared = new Map<string, ItemField>();
  for (const d of f.itemFields ?? []) {
    const b = builtIn.get(d.key);
    if (!b) out.push(`${path}.${d.key}: not a policy citation sub-field`);
    else if (b.type !== d.type && !(d.key === 'ruleVersion' && d.type === 'number') && !(wholePrivate && !IDENTITY.has(d.key) && TEXTUAL.has(b.type) && TEXTUAL.has(d.type))) out.push(`${path}.${d.key}: must keep its type ${b.type}`);
    else if (wholePrivate) {
      if (!isPrivate(d)) out.push(`${path}.${d.key}: is in a private field and must stay private`);
    } else if (isPrivate(b) && !isPrivate(d)) out.push(`${path}.${d.key}: is private in ADI Forge and must stay private`);
    else if (!isPrivate(b) && isPrivate(d)) out.push(`${path}.${d.key}: is shown to the agent in ADI Forge and must stay agent-visible`);
    if (declared.has(d.key)) out.push(`${path}.${d.key}: duplicate field key`);
    declared.set(d.key, d);
  }
  if (!wholePrivate) for (const b of builtInItemFields(f)) if (!isPrivate(b) && !declared.has(b.key)) out.push(`${path}: declare the agent-visible sub-field ${b.key}`);
  return out;
}
