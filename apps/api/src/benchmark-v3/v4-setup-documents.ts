import { createHash, randomUUID } from 'node:crypto';
import mammoth from 'mammoth';
import type { PolicyFormat } from '@praxis/shared';
import { MIN_TEXT_CHARS } from '../candidate/document-text';
import type { ObjectStorage } from '../candidate/storage';
import { AppError, badRequest } from '../lib/errors';
import { MAX_POLICY_BYTES, readPolicyDocument } from '../policy/document-reader';

/**
 * G3g (owner, 13 Dec 2026): Project Setup's document upload reads Word and PDF as well as numbered text and Markdown.
 * The file is identified by its bytes (the name only separates Markdown from plain text), read with the readers the
 * product already has (mammoth and unpdf), and kept as uploaded beside the text read from it, each with its SHA-256.
 * The sections offered are the document's own numbering and headings; nothing is numbered that the document did not
 * number. A document with neither gives one section of its text, and the person types the clause they mean.
 */
export const SETUP_DOCUMENT_MAX_BYTES = MAX_POLICY_BYTES;
export const SETUP_DOCUMENT_PREFIX = 'project-setup-documents';

export type SetupSection = { number?: string; heading?: string; text: string };
export type SetupSource = {
  format: PolicyFormat;
  mediaType: string;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  textSha256: string;
  textStorageKey: string;
  uploadedAt: string;
};
export type SetupDocument = { name: string; sections: SetupSection[]; source?: SetupSource };

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const NUMBERED = /^(?:#{1,6}\s+)?(\d+(?:\.\d+)*)(?:[.)](?:\s+|$)|\s+|$)(.*)$/;
/** In Word and PDF a section number has parts of at most three digits, so a year or an amount opening a line is text. */
const SHORT_NUMBER = /^\d{1,3}(?:\.\d{1,3})*$/;

/** I5's reading of a numbered text or Markdown file, unchanged: every section starts with its number. */
export function numberedSections(content: string): SetupSection[] {
  const sections: { number: string; text: string }[] = [];
  for (const line of content.split(/\r?\n/)) {
    const match = NUMBERED.exec(line.trim());
    if (match) sections.push({ number: match[1]!, text: match[2]! });
    else if (sections.length) sections.at(-1)!.text += `\n${line}`;
    else if (line.trim() && !/^#\s+/.test(line)) throw new AppError(422, 'NOT_NUMBERED', 'Start the document with a numbered section.');
  }
  if (!sections.length || sections.some(({ text }) => !text.trim()) || new Set(sections.map(({ number }) => number)).size !== sections.length) {
    throw new AppError(422, 'NOT_NUMBERED', 'Use unique numbered sections with text in each section.');
  }
  return sections.map(({ number, text }) => ({ number, text: text.trim() }));
}

/**
 * The sections of a Word or PDF document's read text. A line opening with a number not used before starts a numbered
 * section; a heading (marked "#" in the text read from Word) starts a section under its own words; a repeated number
 * or heading is text of the section it sits in. Text before the first section is a section of its own, untitled.
 */
export function documentSections(text: string): SetupSection[] {
  const sections: SetupSection[] = [];
  const numbers = new Set<string>();
  const headings = new Set<string>();
  const lead: string[] = [];
  // A number opens a section only in the document's own order: a top-level number is the next one (or the first),
  // and a sub-number belongs to the current or next top-level section. So "21 (standard gift)" inside section 2 is text.
  let top: number | undefined;
  const inOrder = (num: string) => {
    const first = Number(num.split('.')[0]);
    const ok = num.includes('.') ? top === undefined || first === top || first === top + 1 : top === undefined || first === top + 1;
    if (ok) top = first;
    return ok;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(line)?.[1]?.trim();
    const content = heading ?? line;
    const numbered = NUMBERED.exec(content);
    if (numbered && SHORT_NUMBER.test(numbered[1]!) && !numbers.has(numbered[1]!) && inOrder(numbered[1]!)) {
      numbers.add(numbered[1]!);
      sections.push({ number: numbered[1]!, text: numbered[2]!.trim() });
    } else if (heading && !headings.has(heading.toLowerCase())) {
      headings.add(heading.toLowerCase());
      sections.push({ heading, text: '' });
    } else if (sections.length) {
      sections.at(-1)!.text += `\n${content}`;
    } else {
      lead.push(content);
    }
  }
  const out = sections.map((s) => ({ ...s, text: s.text.trim() || (s.heading ?? s.number ?? '') }));
  const before = lead.join('\n').trim();
  return before ? [{ text: before }, ...out] : out.length ? out : [{ text: text.trim() }];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unescape = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
  if (e[0] === '#') { const n = e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : all; }
  return ENTITIES[e.toLowerCase()] ?? all;
});

/** A Word document's text with its headings kept: one line per paragraph, each heading marked "#" by its level. */
export async function wordTextWithHeadings(buf: Buffer): Promise<string> {
  const { value: html } = await mammoth.convertToHtml({ buffer: buf });
  const lines: string[] = [];
  for (const m of html.matchAll(/<(h[1-6]|p|li|td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const words = unescape(m[2]!.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (!words) continue;
    const level = /^h([1-6])$/i.exec(m[1]!)?.[1];
    lines.push(level ? `${'#'.repeat(Number(level))} ${words}` : words);
  }
  return lines.join('\n');
}

/**
 * Reads one upload: refuses plainly (too large, not a kind it reads, password protected, unreadable, almost no text,
 * text or Markdown without numbered sections) before anything is kept; then keeps the file and the text read from it.
 */
export async function readSetupDocument(buf: Buffer, fileName: string, maxPages: number) {
  if (buf.length > SETUP_DOCUMENT_MAX_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', `The file is larger than ${SETUP_DOCUMENT_MAX_BYTES / 1024 / 1024} MB.`);
  const read = await readPolicyDocument(buf, fileName, maxPages).catch((e: unknown) => {
    if (e instanceof AppError && e.code === 'UNSUPPORTED_FILE') throw new AppError(415, 'UNSUPPORTED_FILE', 'Upload a Word (.docx), PDF, plain text or Markdown file.');
    if (e instanceof AppError && e.code === 'UNREADABLE_FILE') throw new AppError(422, 'UNREADABLE_FILE', 'This file could not be read. Check it opens, or save it again as Word or PDF.');
    if (e instanceof AppError && e.code === 'NO_TEXT_FOUND') throw noText();
    throw e;
  });
  // Text and Markdown are read exactly as I5 read them in the browser; Word keeps its headings.
  const text = read.format === 'docx' ? await wordTextWithHeadings(buf) : read.format === 'pdf' ? read.text : buf.toString('utf8').replace(/^\uFEFF/, '');
  if (text.replace(/\s+/g, '').length < MIN_TEXT_CHARS) throw noText();
  // Markdown not numbered from its first line is read like Word: its own "#" headings and numbers are the sections.
  const sections = sectionsOf(read.format, text);
  return { format: read.format, mediaType: read.mediaType, text, sections };
}

/** The one reading of a document's sections, used at upload and again at save, so the two always agree. */
function sectionsOf(format: string, text: string): SetupSection[] {
  return format === 'txt' ? numberedSections(text) : format === 'md' ? markdownSections(text) : documentSections(text);
}

function markdownSections(text: string): SetupSection[] {
  try {
    return numberedSections(text);
  } catch (e) {
    if (e instanceof AppError && e.code === 'NOT_NUMBERED') return documentSections(text);
    throw e;
  }
}

const noText = () => new AppError(422, 'NO_TEXT_FOUND', 'This file has almost no text to read. A scanned or picture-only PDF cannot be read: upload the document as Word or as a PDF with text.');

export async function keepSetupDocument(storage: ObjectStorage, projectId: string, name: string, buf: Buffer, read: Awaited<ReturnType<typeof readSetupDocument>>): Promise<SetupDocument> {
  const id = randomUUID();
  const storageKey = `${SETUP_DOCUMENT_PREFIX}/${projectId}/${id}/original`;
  const textStorageKey = `${SETUP_DOCUMENT_PREFIX}/${projectId}/${id}/text.txt`;
  await storage.put(storageKey, buf, read.mediaType);
  await storage.put(textStorageKey, Buffer.from(read.text, 'utf8'), 'text/plain; charset=utf-8');
  return {
    name: name.replace(/[^\w.\- ()]+/g, '_').slice(0, 300) || 'document',
    sections: read.sections,
    source: {
      format: read.format, mediaType: read.mediaType, sizeBytes: buf.length, sha256: sha256(buf), storageKey,
      textSha256: sha256(Buffer.from(read.text, 'utf8')), textStorageKey, uploadedAt: new Date().toISOString(),
    },
  };
}

/**
 * On save, a document that says it came from an upload must match what was kept: both files under this project, both
 * hashes, and the sections read again from the kept text. A document with no source is saved as I5 left it.
 */
export async function verifySetupDocument(storage: ObjectStorage, projectId: string, doc: SetupDocument) {
  const s = doc.source;
  if (!s) return;
  const prefix = `${SETUP_DOCUMENT_PREFIX}/${projectId}/`;
  const refuse = () => badRequest(`The document "${doc.name}" does not match the file that was uploaded. Upload it again.`);
  if (!s.storageKey.startsWith(prefix) || !s.textStorageKey.startsWith(prefix)) throw refuse();
  const [original, text] = await Promise.all([storage.get(s.storageKey), storage.get(s.textStorageKey)]).catch(() => { throw refuse(); });
  if (sha256(original) !== s.sha256 || original.length !== s.sizeBytes || sha256(text) !== s.textSha256) throw refuse();
  const words = text.toString('utf8');
  const again = sectionsOf(s.format, words);
  if (JSON.stringify(again) !== JSON.stringify(doc.sections)) throw refuse();
}

/** The documents in a set of setup values: a document need's value, or a rule's document part. */
export function setupDocumentsOf(values: Record<string, unknown>, kinds: Map<string, string>): SetupDocument[] {
  return Object.entries(values).flatMap(([id, value]) => {
    const kind = kinds.get(id);
    const doc = kind === 'document' ? value : kind === 'rule' ? (value as { document?: unknown } | null)?.document : undefined;
    return doc && typeof doc === 'object' ? [doc as SetupDocument] : [];
  });
}

/** Whether a rule's "section or clause" names a section of its document: its number, its heading, or its words. */
export function sectionNamed(doc: { sections: SetupSection[] }, said: string): boolean {
  const want = said.trim();
  if (doc.sections.some(({ number }) => number === want)) return true;
  if (doc.sections.some(({ heading }) => heading && heading.toLowerCase() === want.toLowerCase())) return true;
  // A document without numbers or headings: the person types the clause, and it must be the document's own words.
  if (doc.sections.some(({ number, heading }) => number || heading)) return false;
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  return flat(want).length >= 12 && doc.sections.some(({ text }) => flat(text).includes(flat(want)));
}
