import { designSetupBanks } from '@praxis/shared';

/**
 * E-030 "Import from design" (the owner's "both, start with B", 2 Dec 2026): the review's pure logic, shared by the
 * Setup tab's screen and its tests. The API plans the import (what each part adds, keeps, notes and why it can't be
 * imported); this only decides what the PM can tick and what the buttons say.
 */
export type DesignPartKey = 'profile' | 'regulations' | 'rules' | 'sops' | 'tables' | 'data';
export interface DesignImportPart {
  part: DesignPartKey;
  title: string;
  sections: { key: string; title: string }[];
  willChange: boolean;
  suggested: boolean;
  changes: string[];
  keeps: string[];
  notes: string[];
  problems: string[];
}
export interface DesignImportPlan {
  designRun: string;
  bank: string | null;
  banks: string[];
  fileSha256: string;
  parts: DesignImportPart[];
}
export interface DesignImportRecord {
  id: string;
  designRun: string;
  bank: string | null;
  fileSha256: string;
  createdAt: string;
  summary: { parts?: string[] } | null;
}

/** The API takes up to 2 MB; a setup values file is a few kilobytes. */
export const MAX_DESIGN_FILE_BYTES = 2_000_000;
const CHOOSE = 'Choose the setup values file (…-setup-values.json) or the design bundle (bundle.json).';

export type DesignFileRead = { ok: true; file: unknown; banks: string[] } | { ok: false; error: string };
/** The chosen file as JSON, with the banks a bundle holds setup values for (empty for one bank's file). Pure. */
export function readDesignFile(text: string, bytes: number): DesignFileRead {
  if (bytes > MAX_DESIGN_FILE_BYTES) return { ok: false, error: `The file is larger than 2 MB. ${CHOOSE}` };
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, error: `This file isn’t JSON. ${CHOOSE}` };
  }
  return { ok: true, file, banks: designSetupBanks(file) };
}

/** Why a part can't be ticked (null = it can). */
export function partBlocked(p: DesignImportPart): string | null {
  if (p.problems.length) return 'Can’t be imported until the problems below are fixed in the design file.';
  if (!p.willChange) return 'Nothing to import from this part; the lines below say why.';
  return null;
}

/** The parts ticked at first: those the API suggests (they add something and replace nothing confirmed). */
export const initialTicks = (parts: DesignImportPart[]): DesignPartKey[] => parts.filter((p) => p.suggested && !partBlocked(p)).map((p) => p.part);

/** The import button's words, and why it is disabled (null = it isn't). */
export function importAction(plan: DesignImportPlan, ticked: DesignPartKey[]): { label: string; count: number; disabledReason: string | null } {
  const count = plan.parts.filter((p) => ticked.includes(p.part) && !partBlocked(p)).length;
  if (count) return { label: `Import ${count} part${count === 1 ? '' : 's'}`, count, disabledReason: null };
  return { label: 'Import', count, disabledReason: plan.parts.some((p) => !partBlocked(p)) ? 'Tick at least one part to import.' : 'Nothing in this file can be imported into this project.' };
}

const NEXT: Record<DesignPartKey, string> = {
  profile: 'check the new version, then confirm it',
  regulations: 'add each regulation’s text or keep it by reference, then confirm the version',
  rules: 'on the Policy page, choose each rule’s kind, review and tick it, then publish a library revision',
  sops: 'upload the text of each SOP marked “Text needed”, then approve it',
  tables: 'check the rows, then confirm the version',
  data: 'check the binding, then confirm it',
};
/** What the PM does next, per imported part, in the review's own titles. */
export function afterImport(plan: DesignImportPlan, applied: DesignPartKey[]): string[] {
  return plan.parts.filter((p) => applied.includes(p.part)).map((p) => `${p.title}: ${NEXT[p.part]}.`);
}

const WORDS: Record<string, string> = { profile: 'bank profile', regulations: 'regulations', rules: 'bank rules', sops: 'SOPs', tables: 'tables', data: 'environment and data' };
/** An earlier import's parts in words ("bank profile, bank rules"). */
export const partsInWords = (parts: string[] | undefined) => (parts ?? []).map((p) => WORDS[p] ?? p).join(', ') || 'nothing';
