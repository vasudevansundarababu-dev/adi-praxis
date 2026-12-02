import {
  BankProfileBody,
  PolicyRuleBody,
  RegulationsContent,
  TableContent,
  DESIGN_RULE_FIELDS,
  conditionProblems,
  designRuleCandidate,
  designRuleFill,
  designRuleGiven,
  designRulesDocument,
  isIsoJurisdiction,
  libraryExportGaps,
  type DesignRule,
  type DesignRuleField,
  designTableRows,
  mergeBankProfile,
  mergeRegulations,
  mergeTableRows,
  projectSectionsOf,
  regulationsProblems,
  sectionOf,
  tableProblems,
  type DesignPart,
  type DesignSetup,
  type DesignSop,
  type ProfileSectionV2,
} from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { readPolicyDocument } from '../policy/document-reader';
import { addDocumentVersion, loadVersionText } from '../policy/documents';
import { conditionCatalog } from '../policy/fact-catalog';
import { createRuleFromCandidate, editRule } from '../policy/rules';
import { environmentFamilyOf, profileBodyProblems, projectFormV2, sectionContentProblems } from './setup';
import { confirmedRegulations } from './task-context';
import { regulationTextProblems, saveProfileVersion, saveSectionVersion } from './setup-save';

/**
 * E-030 "Import from design" (the owner's "both, start with B", 2 Dec 2026). The PM picks the design agent's setup
 * values; Authoring shows, per part, what importing it would add, and imports only the parts the PM ticks.
 *
 * - What the project already holds wins; the design only adds what is missing (D-182).
 * - Every value lands as a new version or a draft the PM still confirms, ticks or approves. Nothing is confirmed,
 *   approved, ticked or published here.
 * - Rules keep their ids exactly (D-180) and quote a generated policy document. SOPs without text are listed as "Text
 *   needed". Environment and data are bound only to versions Studio has released.
 * - Each import is kept (ProjectDesignImport, append-only) with the design run it came from, which is how the screens
 *   say "From design run …".
 */

export interface DesignImportPart {
  part: DesignPart;
  title: string;
  /** The template's sections this part fills (empty when the template has none). */
  sections: { key: string; title: string }[];
  /** Importing it would save something. */
  willChange: boolean;
  /** Ticked at first in the review: it would save something, nothing stops it, and it replaces nothing confirmed. */
  suggested: boolean;
  /** What importing it does, in plain words. */
  changes: string[];
  /** What the project already holds and keeps. */
  keeps: string[];
  notes: string[];
  /** Why it can't be imported (empty = it can). */
  problems: string[];
}

type Audit = (a: AuditInput) => Promise<void>;
export interface DesignImportDeps {
  storage: ObjectStorage;
  scanner: MalwareScanner;
  maxPages: number;
}
interface WriteCtx {
  tx: Tx;
  audit: Audit;
  clientId: string;
  projectId: string;
  actorId: string;
  deps: DesignImportDeps;
}
type Planned = DesignImportPart & { write?: (c: WriteCtx) => Promise<Record<string, unknown>> };

const TITLES: Record<DesignPart, string> = { profile: 'Bank profile', regulations: 'Regulations', rules: 'Bank rules', sops: 'SOPs', tables: 'Tables', data: 'Environment and data' };
/** The generated rules document's file name; a later import adds a version to the same document. */
export const DESIGN_RULES_FILE = 'design-import-rules.md';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const joinAnd = (xs: readonly string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function part(p: DesignPart, sections: ProfileSectionV2[]): Planned {
  return { part: p, title: sections.length === 1 ? sections[0]!.title : TITLES[p], sections: sections.map((s) => ({ key: s.key, title: s.title })), willChange: false, suggested: false, changes: [], keeps: [], notes: [], problems: [] };
}

/** What importing each part of the design would do in this project, without saving anything. */
export async function planDesignImport(tx: Db | Tx, input: { clientId: string; project: { id: string; templateId: string }; setup: DesignSetup }): Promise<Planned[]> {
  const { clientId, project, setup } = input;
  const pf = await projectFormV2(tx, project);
  if (!pf) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'This project’s template has the fixed S1–S8 form; it has no setup sections to import into.');
  const { form, template } = pf;
  const approved = new Set((await tx.projectContentApproval.findMany({ where: { projectId: project.id }, select: { contentType: true, contentId: true } })).map((a) => `${a.contentType}:${a.contentId}`));
  const latestContent = (sectionKey: string, kind: string) => tx.projectSectionContent.findFirst({ where: { projectId: project.id, sectionKey, kind: kind as never }, orderBy: { version: 'desc' } });
  const entity = typeof setup.profile?.body.entity === 'string' && setup.profile.body.entity ? setup.profile.body.entity : (setup.bank ?? 'bank');
  const jurisdiction = typeof setup.profile?.body.jurisdiction === 'string' ? setup.profile.body.jurisdiction : null;
  const out: Planned[] = [];

  // ───────── Bank profile ─────────
  {
    const section = sectionOf(form, 'profile', 'project');
    const p = part('profile', section ? [section] : []);
    if (!section) p.notes.push('This template has no bank profile section, so the design’s profile is not used.');
    else if (!setup.profile) p.notes.push('The design gives no bank profile.');
    else if (setup.problems.profile.length) p.problems.push(...setup.problems.profile);
    else {
      const incoming = BankProfileBody.parse(setup.profile.body);
      const rows = await tx.projectProfile.findMany({ where: { projectId: project.id }, orderBy: [{ profileKey: 'asc' }, { version: 'desc' }] });
      const newest = new Map<string, (typeof rows)[number]>();
      for (const r of rows) if (!newest.has(r.profileKey)) newest.set(r.profileKey, r);
      const target = [...newest.values()].find((r) => (r.body as { entity?: unknown }).entity === incoming.entity) ?? null;
      const keyTaken = newest.get(setup.profile.profileKey);
      const name = `${incoming.name} (${incoming.entity})`;
      if (!target && keyTaken) p.problems.push(`The profile key ${keyTaken.profileKey} already belongs to another bank entity (${String((keyTaken.body as { entity?: unknown }).entity)}). Give the design another “Profile key”.`);
      else if (!target) {
        const problems = profileBodyProblems(incoming);
        if (problems.length) p.problems.push(...problems.map((x) => `Bank profile: ${x}`));
        else {
          const profileKey = setup.profile.profileKey;
          p.willChange = true;
          p.suggested = true;
          p.changes.push(`Adds the bank profile ${name} as ${profileKey}, version 1.`, 'You confirm it on the Bank profile tab.');
          p.write = async (c) => {
            const r = await saveProfileVersion(c.tx, c.audit, { clientId: c.clientId, projectId: c.projectId, actorId: c.actorId, profileKey, body: incoming });
            return { profileKey, version: r.row.version, created: r.created };
          };
        }
      } else {
        const saved = BankProfileBody.safeParse(target.body);
        if (!saved.success) p.problems.push(`The saved profile ${target.profileKey} (version ${target.version}) can’t be read; fix it on the Bank profile tab first.`);
        else {
          // The saved profile's own name: what the project holds wins, so the review names it as the PM saved it.
          const savedName = `${saved.data.name} (${saved.data.entity})`;
          const merged = mergeBankProfile(saved.data, incoming);
          const problems = profileBodyProblems(merged.body);
          if (!merged.added.length) p.keeps.push(`${savedName}: version ${target.version} already holds everything the design gives.`);
          else if (problems.length) p.problems.push(...problems.map((x) => `Bank profile: ${x}`));
          else {
            const confirmed = approved.has(`profile:${target.id}`);
            p.willChange = true;
            p.suggested = !confirmed;
            p.changes.push(`Saves ${savedName} as version ${target.version + 1}, adding ${merged.added.join(', ')} from the design. The values already saved stay.`, 'You confirm it on the Bank profile tab.');
            if (confirmed) p.notes.push(`Version ${target.version} is confirmed; tasks keep using it until you confirm the new version.`);
            const profileKey = target.profileKey;
            p.write = async (c) => {
              const r = await saveProfileVersion(c.tx, c.audit, { clientId: c.clientId, projectId: c.projectId, actorId: c.actorId, profileKey, body: merged.body });
              return { profileKey, version: r.row.version, created: r.created, added: merged.added };
            };
          }
        }
      }
    }
    p.notes.push(...setup.notes.profile);
    out.push(p);
  }

  // ───────── Regulations ─────────
  {
    const section = sectionOf(form, 'regulations', 'project');
    const p = part('regulations', section ? [section] : []);
    if (!section) p.notes.push('This template has no regulations section, so the design’s regulations are not used.');
    else if (!setup.regulations.length) p.notes.push('The design gives no regulations.');
    else {
      const latest = await latestContent(section.key, 'regulations');
      const saved = latest ? RegulationsContent.safeParse(latest.content) : null;
      if (latest && !saved?.success) p.problems.push(`Regulations version ${latest.version} can’t be read; fix it on the Regulations tab first.`);
      else {
        const m = mergeRegulations(saved?.success ? saved.data.regulations : [], setup.regulations);
        for (const k of m.kept) p.keeps.push(`${k.regulation.title}: already in the library as ${k.as}.`);
        if (m.added.length) {
          const content = { regulations: m.regulations };
          // The same checks as saving on the Regulations tab (a held regulation's text must still be its document's version).
          const problems = [...regulationsProblems(content), ...(await regulationTextProblems(tx, project.id, content))];
          if (problems.length) p.problems.push(...problems);
          else {
            const confirmed = !!latest && approved.has(`section:${latest.id}`);
            p.willChange = true;
            p.suggested = !confirmed;
            p.changes.push(
              `Adds ${plural(m.added.length, 'regulation')} by reference: ${m.added.map((g) => `${g.regulationId} (${g.title})`).join('; ')}. The design gives no text: upload or paste it on the Regulations tab, or keep them by reference.`,
              `You confirm version ${(latest?.version ?? 0) + 1} on the Regulations tab, then publish a library revision.`,
            );
            for (const g of m.added.filter((x) => !x.idGiven)) p.notes.push(`${g.regulationId}: the design gives no id, so it is made from the jurisdiction and issuer. Change it before you confirm if you prefer another.`);
            if (confirmed) p.notes.push(`Version ${latest!.version} is confirmed; tasks keep using it until you confirm the new version.`);
            p.write = async (c) => {
              const r = await saveSectionVersion(c.tx, c.audit, { clientId: c.clientId, projectId: c.projectId, actorId: c.actorId, section, content });
              return { sectionKey: section.key, version: r.row.version, created: r.created, added: m.added.map((g) => g.regulationId) };
            };
          }
        }
      }
    }
    p.notes.push(...setup.problems.regulations);
    out.push(p);
  }

  // ───────── Bank rules ─────────
  {
    const section = sectionOf(form, 'rules', 'project');
    const p = part('rules', section ? [section] : []);
    if (!section) p.notes.push('This template has no bank rules section, so the design’s rules are not used.');
    else if (!setup.rules.length) p.notes.push('The design gives no rules.');
    else {
      const existing = new Map(
        (await tx.policyRule.findMany({ where: { projectId: project.id }, select: { id: true, ruleKey: true, versions: { orderBy: { version: 'desc' }, take: 1, select: { state: true, body: true, contentHash: true } } } })).map((r) => [r.ruleKey, r]),
      );
      // D-215: a rule's jurisdiction, when the design gives none, is the bank profile's (an ISO code), as for its document.
      const defaults = { jurisdiction: jurisdiction && isIsoJurisdiction(jurisdiction.trim().toUpperCase()) ? jurisdiction.trim().toUpperCase() : null };
      // What a save would check is checked here too: a condition against the project's fact catalog, and the regulation a
      // rule implements against the project's confirmed regulations. A value that doesn't pass is left out with its
      // reason, so the rest of the rule still imports; importing again fills it once the project has what it needs.
      const catalog = setup.rules.some((r) => r.condition?.value) ? await conditionCatalog(tx, project.id) : null;
      const confirmedRegs = setup.rules.some((r) => r.library.implementsRegulation) ? new Set((await confirmedRegulations(tx, clientId, project.id, form)).map((g) => g.regulationId)) : new Set<string>();
      const leaveOut = (r: DesignRule, fields: readonly DesignRuleField[] = DESIGN_RULE_FIELDS): DesignRule => {
        let out = r;
        const why = fields.includes('condition') && r.condition?.value ? conditionProblems(r.condition.value, catalog) : [];
        if (why.length) {
          p.notes.push(`${r.ruleKey}: its condition is left out for now: ${why.join(' ')} Import again to fill it once the project’s fact catalog has these facts.`);
          out = { ...out, condition: null };
        }
        const reg = r.library.implementsRegulation;
        if (fields.includes('regulation it implements') && reg && !confirmedRegs.has(reg)) {
          p.notes.push(`${r.ruleKey}: the regulation it implements, ${reg}, is left out for now: it isn’t a confirmed regulation of this project. Confirm it on the Regulations tab, then import again to fill it.`);
          const { implementsRegulation: _left, ...library } = out.library;
          out = { ...out, library };
        }
        return out;
      };
      const toAdd = setup.rules.filter((r) => !existing.has(r.ruleKey)).map((r) => leaveOut(r));
      // D-215: a rule already here is filled only while it is a draft, and only in the fields it leaves empty.
      const toFill: { ruleId: string; ruleKey: string; contentHash: string; body: PolicyRuleBody; fields: DesignRuleField[] }[] = [];
      for (const r of setup.rules.filter((x) => existing.has(x.ruleKey))) {
        const rule = existing.get(r.ruleKey)!;
        const latest = rule.versions[0];
        const draft = latest?.state === 'DRAFT' || latest?.state === 'NEEDS_DEFINITION';
        // Only the values the design gives the rule itself (the profile's jurisdiction is for new rules only), and only
        // the checks of the fields it would fill.
        const body = latest ? PolicyRuleBody.parse(latest.body) : null;
        const raw = body ? designRuleFill(body, r) : null;
        const fill = body && raw?.filled.length && draft ? designRuleFill(body, leaveOut(r, raw.filled)) : raw;
        if (latest && fill?.filled.length && draft) {
          toFill.push({ ruleId: rule.id, ruleKey: r.ruleKey, contentHash: latest.contentHash, body: fill.body, fields: fill.filled });
          continue;
        }
        p.keeps.push(`${r.ruleKey}: already a rule in this project; left as it is.`);
        if (latest && !draft && fill?.filled.length) p.notes.push(`${r.ruleKey} is ${latest.state === 'REVIEWED' ? 'approved' : 'excluded'}, so the design’s ${joinAnd(fill.filled)} ${fill.filled.length === 1 ? 'isn’t' : 'aren’t'} filled in: only a draft rule is filled.`);
      }
      const doc = toAdd.length ? designRulesDocument(setup, entity) : null;
      if (toAdd.length && doc) {
        const noType = toAdd.filter((r) => !r.kind).map((r) => r.ruleKey);
        p.changes.push(
          `Adds ${plural(toAdd.length, 'rule')}, not ticked: ${toAdd.map((r) => r.ruleKey).join(', ')}. Each keeps its id exactly as the design gives it.`,
          `Their words go in the policy document “${doc.title}”, so each rule quotes its source.`,
        );
        for (const r of toAdd) {
          const given = designRuleGiven(r).filter((f) => f !== 'requirement type');
          if (given.length) p.changes.push(`${r.ruleKey} comes with its ${joinAnd(given)}.`);
        }
        const profileJurisdiction = defaults.jurisdiction ? toAdd.filter((r) => r.library.jurisdiction === undefined).map((r) => r.ruleKey) : [];
        if (profileJurisdiction.length) p.changes.push(`${joinAnd(profileJurisdiction)} ${profileJurisdiction.length === 1 ? 'takes' : 'take'} the bank profile’s jurisdiction, ${defaults.jurisdiction}.`);
        p.changes.push('You review and tick them on the Policy page, then publish a library revision.');
        if (noType.length) p.notes.push(`The design doesn’t say whether ${noType.join(', ')} ${noType.length === 1 ? 'is' : 'are'} an obligation, prohibition, permission or definition (must, must not, may): choose it on each rule’s page. Until then ${noType.length === 1 ? 'it needs' : 'they need'} definition.`);
        const gaps = toAdd.map((r) => ({ key: r.ruleKey, gaps: libraryExportGaps(PolicyRuleBody.parse(designRuleCandidate(r, defaults))) })).filter((g) => g.gaps.length);
        for (const g of gaps) p.notes.push(`The design doesn’t give ${g.key}’s ${joinAnd(g.gaps)}, which the policy library export needs on every approved version: add ${g.gaps.length === 1 ? 'it' : 'them'} on the rule’s page before you tick it.`);
      }
      if (toFill.length) p.changes.push(`Fills only what ${toFill.length === 1 ? 'a draft rule leaves' : 'draft rules leave'} empty: ${toFill.map((f) => `${f.ruleKey} (${joinAnd(f.fields)})`).join('; ')}. What ${toFill.length === 1 ? 'it already holds' : 'they already hold'} is kept, and nothing is ticked.`);
      if (toAdd.length || toFill.length) {
        p.willChange = true;
        p.suggested = true;
        p.write = async (c) => {
          const created: string[] = [];
          let made: { documentId: string; documentVersion: number } | null = null;
          if (toAdd.length && doc) {
            const buf = Buffer.from(doc.text, 'utf8');
            const read = await readPolicyDocument(buf, DESIGN_RULES_FILE, c.deps.maxPages);
            const earlier = await c.tx.policyDocument.findFirst({ where: { projectId: c.projectId, title: doc.title, archivedAt: null, versions: { some: { fileName: DESIGN_RULES_FILE } } }, orderBy: { createdAt: 'desc' } });
            const d = await addDocumentVersion(c.tx, c.deps, { clientId: c.clientId, projectId: c.projectId, actorId: c.actorId, documentId: earlier?.id ?? null, meta: { title: doc.title, jurisdiction }, fileName: DESIGN_RULES_FILE, buf, origin: 'MANUAL_TEXT', read }, c.audit);
            if (!earlier) {
              // The design's rules are the bank's own rules: the document is a bank policy, in the profile's jurisdiction.
              await c.tx.policyDocument.update({ where: { id: d.document.id }, data: { libraryKind: 'bank_policy', jurisdiction } });
              await c.audit({ entityType: 'PolicyDocument', entityId: d.document.id, action: 'policy.document_library_set', before: { kind: null, jurisdiction: null }, after: { kind: 'bank_policy', jurisdiction, from: `design run ${setup.designRun}` } });
            }
            for (const r of toAdd) {
              const m = await createRuleFromCandidate(c.tx, { clientId: c.clientId, projectId: c.projectId, documentVersion: d.version, doc: { text: read.text, pages: read.pages, format: d.version.format }, candidate: designRuleCandidate(r, defaults), origin: `design:${setup.designRun}`, editedById: c.actorId, ruleKey: r.ruleKey, keyAsGiven: true });
              await c.audit({ entityType: 'PolicyRuleVersion', entityId: m.version.id, action: 'policy.rule_created', after: { ruleKey: m.rule.ruleKey, state: m.version.state, from: `design run ${setup.designRun}` } });
              created.push(m.rule.ruleKey);
            }
            made = { documentId: d.document.id, documentVersion: d.version.version };
          }
          const filled: { ruleKey: string; version: number; fields: DesignRuleField[] }[] = [];
          for (const f of toFill) {
            // The same edit a PM makes on the rule's page (a draft is edited in place), with only the empty fields filled.
            const v = await editRule(c.tx, { loadText: (dv) => loadVersionText(c.deps.storage, dv) }, { clientId: c.clientId, projectId: c.projectId, ruleId: f.ruleId, actorId: c.actorId, expectedContentHash: f.contentHash, body: f.body }, c.audit);
            await c.audit({ entityType: 'PolicyRuleVersion', entityId: v.id, action: 'policy.rule_filled_from_design', after: { ruleKey: f.ruleKey, version: v.version, fields: f.fields, from: `design run ${setup.designRun}` } });
            filled.push({ ruleKey: f.ruleKey, version: v.version, fields: f.fields });
          }
          return { ...(made ?? {}), added: created, ...(filled.length ? { filled } : {}) };
        };
      }
    }
    p.notes.push(...setup.problems.rules);
    out.push(p);
  }

  // ───────── SOPs ─────────
  {
    const section = sectionOf(form, 'sop', 'project');
    const p = part('sops', section ? [section] : []);
    if (!section) p.notes.push('This template has no SOP section, so the design’s SOPs are not used.');
    else if (!setup.sops.length) p.notes.push('The design gives no SOPs.');
    else {
      const docs = await tx.policyDocument.findMany({ where: { projectId: project.id, libraryKind: 'sop' }, select: { sopId: true, archivedAt: true } });
      const live = new Set(docs.filter((d) => !d.archivedAt).map((d) => d.sopId));
      const archived = new Set(docs.filter((d) => d.archivedAt).map((d) => d.sopId));
      const expected: DesignSop[] = [];
      for (const s of setup.sops) {
        if (live.has(s.sopId)) p.keeps.push(`${s.sopId}: already in the SOP library.`);
        else if (archived.has(s.sopId)) p.notes.push(`${s.sopId} was archived in this project, so it can’t be added again under the same id.`);
        else expected.push(s);
      }
      if (expected.length) {
        p.willChange = true;
        p.suggested = true;
        p.changes.push(`Lists ${plural(expected.length, 'SOP')} on the SOPs tab as “Text needed”: ${expected.map((s) => `${s.sopId} (${s.title})`).join('; ')}.`, 'The design gives no SOP text: upload it there (one file can hold several SOPs), then approve each SOP.');
        p.write = async () => ({ expected });
      }
    }
    p.notes.push(...setup.problems.sops);
    out.push(p);
  }

  // ───────── Tables (the escalation matrix) ─────────
  {
    const tableSections = projectSectionsOf(form).filter((s) => s.kind === 'table');
    const matched: ProfileSectionV2[] = [];
    const writes: ((c: WriteCtx) => Promise<Record<string, unknown>>)[] = [];
    const p = part('tables', []);
    let anyConfirmed = false;
    if (!setup.tables.length) p.notes.push('The design gives no tables.');
    for (const t of setup.tables) {
      const section = tableSections.find((s) => s.key === t.tabKey) ?? tableSections.find((s) => norm(s.title) === norm(t.title));
      if (!section) {
        p.notes.push(`This template has no table section for the design’s ${t.title}, so it is not used.`);
        continue;
      }
      matched.push(section);
      const keyField = section.fields[0];
      if (!keyField) {
        p.problems.push(`${section.title} has no columns in this template.`);
        continue;
      }
      const { rows, unmatched } = designTableRows(t, section.fields);
      if (unmatched.length) p.notes.push(`${section.title}: the design’s ${unmatched.length === 1 ? 'column' : 'columns'} ${unmatched.join(', ')} ${unmatched.length === 1 ? 'is not a column' : 'are not columns'} of this table, so ${unmatched.length === 1 ? 'it is' : 'they are'} left out.`);
      const latest = await latestContent(section.key, 'table');
      const saved = latest ? TableContent.safeParse(latest.content) : null;
      if (latest && !saved?.success) {
        p.problems.push(`${section.title} version ${latest.version} can’t be read; fix it on its tab first.`);
        continue;
      }
      const m = mergeTableRows(saved?.success ? saved.data.rows : [], rows, keyField.key);
      if (m.kept.length) p.keeps.push(`${section.title}: ${m.kept.join(', ')} ${m.kept.length === 1 ? 'is already a row' : 'are already rows'}; left as ${m.kept.length === 1 ? 'it is' : 'they are'}.`);
      if (!m.added.length) continue;
      const content = { rows: m.rows };
      const problems = tableProblems(section, content);
      if (problems.length) {
        p.problems.push(...problems.map((x) => `${section.title}: ${x}`));
        continue;
      }
      if (latest && approved.has(`section:${latest.id}`)) {
        anyConfirmed = true;
        p.notes.push(`${section.title} version ${latest.version} is confirmed; tasks keep using it until you confirm the new version.`);
      }
      p.willChange = true;
      p.changes.push(`${section.title}: adds ${plural(m.added.length, 'row')} (${m.added.join(', ')}). You confirm version ${(latest?.version ?? 0) + 1} on its tab.`);
      writes.push(async (c) => {
        const r = await saveSectionVersion(c.tx, c.audit, { clientId: c.clientId, projectId: c.projectId, actorId: c.actorId, section, content });
        return { sectionKey: section.key, version: r.row.version, created: r.created, added: m.added };
      });
    }
    p.sections = matched.map((s) => ({ key: s.key, title: s.title }));
    if (matched.length === 1) p.title = matched[0]!.title;
    p.suggested = p.willChange && !anyConfirmed && !p.problems.length;
    if (writes.length) p.write = async (c) => ({ tables: await writes.reduce<Promise<Record<string, unknown>[]>>(async (acc, w) => [...(await acc), await w(c)], Promise.resolve([])) });
    out.push(p);
  }

  // ───────── Environment and data ─────────
  {
    const section = sectionOf(form, 'inputs', 'project');
    const p = part('data', section ? [section] : []);
    const d = setup.data;
    if (!section) p.notes.push('This template has no environment and data section, so the design’s values are not used.');
    else if (!d) p.notes.push('The design gives no environment or dataset.');
    else {
      const family = environmentFamilyOf(template.anvilSpec);
      const reasons: string[] = [];
      if (!d.environmentId) reasons.push(`The design gives no environment id${d.text.environment ? ` (it says “${d.text.environment}”)` : ''}.`);
      else if (family && d.environmentId !== family) reasons.push(`The design names the environment ${d.environmentId}, but this template’s environment is ${family}.`);
      if (!d.environmentVersion) reasons.push(`The environment has no released version yet (the design says “${d.text.environmentVersion || 'nothing'}”).`);
      let datasetVersion = d.datasetVersion;
      if (!d.datasetAlias) reasons.push('The design gives no dataset name.');
      else {
        const sent = (await tx.studioDatasetVersion.findMany({ where: { clientId, alias: d.datasetAlias }, orderBy: { version: 'desc' }, select: { version: true } })).map((v) => v.version);
        if (!sent.length) reasons.push(`Studio hasn’t sent the dataset ${d.datasetAlias} yet.`);
        else if (datasetVersion && !sent.includes(datasetVersion)) reasons.push(`Studio hasn’t sent version ${datasetVersion} of ${d.datasetAlias} (it has sent ${sent.join(', ')}).`);
        else if (!datasetVersion) {
          datasetVersion = sent[0]!;
          p.notes.push(`The design gives no dataset version number, so the newest version Studio has sent (${datasetVersion}) is used.`);
        }
      }
      if (reasons.length) {
        p.keeps.push(`${section.title} stays as it is: it is bound only to versions Studio has released.`);
        p.notes.push(...reasons);
      } else {
        const content = { environment: { id: d.environmentId!, version: d.environmentVersion! }, dataset: { alias: d.datasetAlias!, version: datasetVersion! } };
        const problems = sectionContentProblems(form, section, content, { environmentFamily: family });
        const latest = await latestContent(section.key, 'inputs');
        if (problems.length) p.problems.push(...problems);
        else if (latest && latest.contentSha256 === jcsSha256(content)) p.keeps.push(`${section.title}: version ${latest.version} already binds these versions.`);
        else {
          p.willChange = true;
          p.suggested = !latest;
          p.changes.push(`Binds the environment ${content.environment.id} version ${content.environment.version} and the dataset ${content.dataset.alias} version ${content.dataset.version}. You confirm it on its tab.`);
          if (latest) p.notes.push(`${section.title} already has version ${latest.version}; importing saves the design’s binding as version ${latest.version + 1}.`);
          p.write = async (c) => {
            const r = await saveSectionVersion(c.tx, c.audit, { clientId: c.clientId, projectId: c.projectId, actorId: c.actorId, section, content });
            return { sectionKey: section.key, version: r.row.version, created: r.created };
          };
        }
      }
    }
    p.notes.push(...setup.notes.data);
    out.push(p);
  }
  return out;
}

/** The plan as the review shows it (without the writes). */
export const publicParts = (parts: Planned[]): DesignImportPart[] => parts.map(({ write: _write, ...rest }) => rest);

/**
 * Imports the parts the PM ticked, in one transaction, and keeps the import with its design run. A part that can't be
 * imported stops the whole import with its reason; a ticked part with nothing to add is skipped.
 */
export async function applyDesignImport(c: WriteCtx, input: { setup: DesignSetup; fileSha256: string; parts: Planned[]; chosen: DesignPart[] }) {
  const summary: Record<string, unknown> = {};
  const applied: DesignPart[] = [];
  for (const p of input.parts) {
    if (!input.chosen.includes(p.part)) continue;
    if (p.problems.length) throw new AppError(422, 'DESIGN_PART_BLOCKED', `${p.title} can’t be imported: ${p.problems.slice(0, 3).join('; ')}`, { part: p.part, problems: p.problems });
    if (!p.write) continue;
    summary[p.part] = await p.write(c);
    applied.push(p.part);
  }
  if (!applied.length) throw new AppError(422, 'NOTHING_TO_IMPORT', 'Nothing to import: the parts you chose already hold what the design gives.');
  const row = await c.tx.projectDesignImport.create({
    data: { clientId: c.clientId, projectId: c.projectId, designRun: input.setup.designRun, bank: input.setup.bank, fileSha256: input.fileSha256, summary: { parts: applied, ...summary, notes: input.setup.notes } as object, createdById: c.actorId },
  });
  await c.audit({ entityType: 'ProjectDesignImport', entityId: row.id, action: 'project_setup.design_imported', after: { projectId: c.projectId, designRun: input.setup.designRun, bank: input.setup.bank, fileSha256: input.fileSha256, parts: applied } });
  return { row, applied, summary };
}

/**
 * Which versions an import made, for "From design run …" on the screens: a profile version by `key@version`, a section
 * version by `sectionKey@version`. Only versions an import created count (one it found unchanged was made by someone else).
 */
export function designProvenance(imports: { designRun: string; summary: unknown }[]) {
  const profiles = new Map<string, string>();
  const sections = new Map<string, string>();
  const made = (x: unknown): x is { created: true; version: number; sectionKey?: unknown } => !!x && typeof x === 'object' && (x as { created?: unknown }).created === true && typeof (x as { version?: unknown }).version === 'number';
  for (const i of imports) {
    const s = (i.summary ?? {}) as Record<string, unknown>;
    const p = s.profile as { profileKey?: string } | undefined;
    if (made(p) && p.profileKey) profiles.set(`${p.profileKey}@${p.version}`, i.designRun);
    const tables = ((s.tables as { tables?: unknown[] } | undefined)?.tables ?? []) as unknown[];
    for (const x of [s.regulations, s.data, ...tables]) if (made(x) && typeof x.sectionKey === 'string') sections.set(`${x.sectionKey}@${x.version}`, i.designRun);
  }
  return { profiles, sections };
}

/** The SOPs imports listed that the library doesn't hold yet ("Text needed"), newest import first. */
export function sopsTextNeeded(imports: { designRun: string; summary: unknown }[], present: Set<string>) {
  const out = new Map<string, DesignSop & { designRun: string }>();
  for (const i of imports) {
    const expected = (((i.summary ?? {}) as { sops?: { expected?: unknown } }).sops?.expected ?? []) as DesignSop[];
    if (!Array.isArray(expected)) continue;
    for (const s of expected) if (s && typeof s.sopId === 'string' && !present.has(s.sopId) && !out.has(s.sopId)) out.set(s.sopId, { ...s, designRun: i.designRun });
  }
  return [...out.values()];
}
