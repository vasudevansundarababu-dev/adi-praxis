import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { createInternalSession, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { documentSections, readSetupDocument, sectionNamed } from '../src/benchmark-v3/v4-setup-documents';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { AppError } from '../src/lib/errors';
import { sha256 } from '../src/lib/crypto';

/**
 * G3g: Project Setup's document upload reads Word and PDF as well as numbered text and Markdown. Neutral fixtures only:
 * no bank, template or use-case names, no real identifiers. Runs only on a disposable scratch database on 55442.
 */
const fixture = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
const clientId = randomUUID();
const tenant = randomUUID();
const credential = 'studio-v4-release-' + 'b'.repeat(64);
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const consoleClient = 'authoring-build';
const intake = '/api/v1/integrations/studio/v4-releases';
const peer = { authorization: `Bearer ${credential}` };
const env = {
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
  REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142', OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: consoleClient, OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId, STUDIO_TENANT_ID: tenant,
};
const target = new URL(process.env.I3_AUTHORING_SCRATCH_URL ?? 'postgresql://fixture@127.0.0.1:55442/missing');
if (!process.env.I3_AUTHORING_SCRATCH_URL || target.protocol !== 'postgresql:' || target.hostname !== '127.0.0.1' ||
    target.port !== '55442' || !/^\/i3_authoring_[a-f0-9]+$/.test(target.pathname) || target.search || target.hash) {
  throw new Error('Use a disposable scratch database on port 55442.');
}
const config = loadConfig(env);
const db = createDb(target.toString());
const storage = new MemoryStorage();
let app: FastifyInstance;
let admin: { cookie: string; origin: string };
const key = () => ({ 'idempotency-key': randomUUID() });
const hash = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

// ───────── Neutral fixtures ─────────
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** A .docx with real Word heading styles (built with JSZip, which mammoth already depends on). */
async function docx(paragraphs: { text: string; heading?: 1 | 2 }[]): Promise<Buffer> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('word/styles.xml', '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>');
  const body = paragraphs.map((p) => `<w:p>${p.heading ? `<w:pPr><w:pStyle w:val="Heading${p.heading}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${esc(p.text)}</w:t></w:r></w:p>`).join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
/** A one-page PDF with one line of text per entry (valid xref offsets); no lines gives a page with no text, as a scan. */
function pdf(lines: string[], extraTrailer = '', extraObject?: string): Buffer {
  const show = lines.map((l, i) => `BT /F1 11 Tf 40 ${760 - i * 16} Td (${l.replace(/[\\()]/g, (c) => `\\${c}`)}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${show.length} >>\nstream\n${show}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...(extraObject ? [extraObject] : []),
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R ${extraTrailer}>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
/** The same PDF behind the standard security handler with a user password: it cannot be opened without it. */
const lockedPdf = () => pdf(['1. Scope of the sample procedure and its checks.'],
  `/Encrypt 6 0 R /ID [<${'ab'.repeat(16)}> <${'ab'.repeat(16)}>] `,
  `<< /Filter /Standard /V 1 /R 2 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> /P -44 >>`);

const WORD = [
  { text: 'Sample procedure', heading: 1 as const },
  { text: 'This document describes a sample procedure used in tests.' },
  { text: '1 Scope', heading: 2 as const },
  { text: 'The procedure covers sample requests received by the team.' },
  { text: 'Review thresholds', heading: 2 as const },
  { text: 'A second person reviews any request above the sample limit.' },
];
const PDF_LINES = [
  '1. Purpose',
  'This sample document sets out how requests are checked.',
  '2. Limits',
  '2.1 A request above the sample limit needs a second review.',
  'In 2026 the sample limit stays the same.',
];
const TEXT = '# Sample procedure\n1. Scope\nThe procedure covers sample requests.\n1.2 Review\nA second person reviews larger requests.\n';

async function refusal(promise: Promise<unknown>) {
  try { await promise; } catch (e) { if (e instanceof AppError) return { status: e.statusCode, code: e.code, message: e.message }; throw e; }
  throw new Error('expected a refusal');
}

describe('G3g reading a setup document (no database)', () => {
  it('reads a Word document and offers its own headings and numbers as sections', async () => {
    const read = await readSetupDocument(await docx(WORD), 'procedure.docx', 50);
    expect(read.format).toBe('docx');
    expect(read.sections).toEqual([
      { heading: 'Sample procedure', text: 'This document describes a sample procedure used in tests.' },
      { number: '1', text: 'Scope\nThe procedure covers sample requests received by the team.' },
      { heading: 'Review thresholds', text: 'A second person reviews any request above the sample limit.' },
    ]);
  });

  it('reads a PDF and offers its numbered sections, without numbering a year', async () => {
    const read = await readSetupDocument(pdf(PDF_LINES), 'procedure.pdf', 50);
    expect(read.format).toBe('pdf');
    expect(read.sections.map(({ number }) => number)).toEqual(['1', '2', '2.1']);
    expect(read.sections.at(-1)!.text).toContain('In 2026 the sample limit stays the same.');
  });

  it('reads text and Markdown exactly as before', async () => {
    const read = await readSetupDocument(Buffer.from(TEXT), 'procedure.md', 50);
    expect(read).toMatchObject({ format: 'md', sections: [
      { number: '1', text: 'Scope\nThe procedure covers sample requests.' },
      { number: '1.2', text: 'Review\nA second person reviews larger requests.' },
    ] });
    expect((await readSetupDocument(Buffer.from(TEXT), 'procedure.txt', 50)).format).toBe('txt');
    expect(await refusal(readSetupDocument(Buffer.from('An opening line with no number at all, long enough to read.\n1. Scope\nText.'), 'p.txt', 50)))
      .toMatchObject({ status: 422, code: 'NOT_NUMBERED' });
  });

  it('goes by the bytes, not the file name', async () => {
    expect((await readSetupDocument(await docx(WORD), 'procedure.pdf', 50)).format).toBe('docx');
    expect((await readSetupDocument(pdf(PDF_LINES), 'procedure.txt', 50)).format).toBe('pdf');
    expect((await readSetupDocument(Buffer.from(TEXT), 'procedure.docx', 50)).format).toBe('txt');
  });

  it('refuses plainly: a scan, a locked file, an unreadable file, almost no text, too large, a picture', async () => {
    expect(await refusal(readSetupDocument(pdf([]), 'scan.pdf', 50))).toMatchObject({ status: 422, code: 'NO_TEXT_FOUND', message: expect.stringMatching(/scanned or picture-only PDF/) });
    expect(await refusal(readSetupDocument(lockedPdf(), 'locked.pdf', 50))).toMatchObject({ status: 422, code: 'ENCRYPTED_FILE', message: expect.stringMatching(/password protected/) });
    expect(await refusal(readSetupDocument(Buffer.from('%PDF-1.4\nthis is not a document\n%%EOF'), 'broken.pdf', 50))).toMatchObject({ status: 422, code: 'UNREADABLE_FILE' });
    expect(await refusal(readSetupDocument(await docx([{ text: 'Short.' }]), 'short.docx', 50))).toMatchObject({ status: 422, code: 'NO_TEXT_FOUND' });
    expect(await refusal(readSetupDocument(Buffer.alloc(10 * 1024 * 1024 + 1, 65), 'big.txt', 50))).toMatchObject({ status: 413, code: 'FILE_TOO_LARGE' });
    expect(await refusal(readSetupDocument(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), 'picture.png', 50))).toMatchObject({ status: 415, code: 'UNSUPPORTED_FILE' });
  });

  it('reads Markdown not numbered from its first line by its own headings and numbers', async () => {
    const md = '# Federal customer policy\nThis policy applies to every account.\n\n## Required documents\nA government photo identification is required.\n\n## Exceptions\nA second person approves any exception.';
    const read = await readSetupDocument(Buffer.from(md), 'federal-policy.md', 50);
    expect(read.format).toBe('md');
    expect(read.sections.map(({ heading }) => heading)).toEqual(['Federal customer policy', 'Required documents', 'Exceptions']);
    expect(read.sections[1]!.text).toContain('A government photo identification is required.');
  });

  it('does not take a number inside a section, out of the document order, as a new section', () => {
    const text = '1. Scope\nAccounts for minors.\n2. Custodian\nThe custodian acts until the minor turns\n21 (standard gift/transfer), after which the property passes.\nThe gift is irrevocable.\n3. Signatures\nThe custodian signs.\n4. Records\nKept seven years.';
    const sections = documentSections(text);
    expect(sections.map(({ number }) => number)).toEqual(['1', '2', '3', '4']);
    expect(sections[1]!.text).toContain('21 (standard gift/transfer)');
    expect(sections[1]!.text).toContain('The gift is irrevocable.');
    expect(documentSections('1 Scope\nText.\n1.1 Detail\nMore.\n2 Next\nText.\n2.3 Sub\nText.').map(({ number }) => number)).toEqual(['1', '1.1', '2', '2.3']);
  });

  it('names a section by its number or heading, or by its words where the document has neither', () => {
    const plain = documentSections('A sample policy with no numbers or headings.\nEvery request above the sample limit is reviewed by a second person.');
    expect(plain).toHaveLength(1);
    expect(sectionNamed({ sections: plain }, 'reviewed by a second person')).toBe(true);
    expect(sectionNamed({ sections: plain }, 'invented words not in it')).toBe(false);
    const headed = documentSections('# Review thresholds\nA second person reviews.');
    expect(sectionNamed({ sections: headed }, 'review thresholds')).toBe(true);
    expect(sectionNamed({ sections: headed }, 'A second person reviews')).toBe(false);
  });
});

describe('G3g Project Setup upload route (scratch database)', () => {
  beforeAll(async () => {
    await db.client.create({ data: { id: clientId, name: 'G3g fixture' } });
    const user = await db.user.create({ data: { clientId, name: 'Fixture ADMIN', email: `${randomUUID()}@example.test`, roles: ['ADMIN'], passwordHash: 'fixture' } });
    const { token } = await createInternalSession(db, { clientId, userId: user.id, ttlHours: 1, oidc: { issuer, clientId: consoleClient, sid: randomUUID() } });
    admin = { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin };
    app = await buildApp({ config, db, logger: false, storage, pingRedis: async () => true, selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) } });
    await app.ready();
  });
  afterAll(async () => { await app?.close(); await db.$disconnect(); });

  async function project() {
    const { digest: _d, ...body } = structuredClone(fixture);
    body.release.id = randomUUID();
    body.release.tenant = tenant;
    body.template.key = `g3g-${randomUUID().slice(0, 8)}`;
    body.compiled.template.template.key = body.template.key;
    body.compiled.template.setup_needs = body.compiled.template.setup_needs.filter((n: { id: string }) => ['procedure_document', 'limit_rule', 'reviewer_role'].includes(n.id));
    const received = await app.inject({ method: 'POST', url: intake, headers: { ...peer, ...key() }, payload: { ...body, digest: jcsSha256(body) } });
    expect(received.statusCode, received.body).toBe(201);
    const templateId = received.json().template_version_id;
    expect((await app.inject({ method: 'POST', url: `/api/v1/templates/${templateId}/publish`, headers: { ...admin, ...key() } })).statusCode).toBe(200);
    const made = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: { ...admin, ...key() }, payload: { templateId, name: `Fixture ${randomUUID()}`, authoringExperience: 'CLASSIC', jdGenerated: false } });
    expect(made.statusCode, made.body).toBe(201);
    return made.json().id as string;
  }
  const upload = (id: string, name: string, buf: Buffer) => {
    const boundary = `----g3g${randomUUID()}`;
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), buf, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    return app.inject({ method: 'POST', url: `/api/v1/projects/${id}/setup/documents`, headers: { ...admin, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  };
  const setup = async (id: string) => (await app.inject({ method: 'GET', url: `/api/v1/projects/${id}/setup`, headers: admin })).json();
  const command = (id: string, action: 'draft' | 'confirm', payload: object) =>
    app.inject({ method: action === 'draft' ? 'PUT' : 'POST', url: `/api/v1/projects/${id}/setup/${action}`, headers: { ...admin, ...key() }, payload });
  const expected = (v: { revision: number; declaration: string; templateId: string }) => ({ expectedRevision: v.revision, declaration: v.declaration, templateId: v.templateId });

  it('keeps a Word and a PDF upload with the text read from it, and saves and confirms with a heading as the section', async () => {
    const id = await project();
    const word = await docx(WORD);
    const sent = await upload(id, 'Sample procedure.docx', word);
    expect(sent.statusCode, sent.body).toBe(201);
    const { document } = sent.json();
    expect(document.source).toMatchObject({ format: 'docx', sizeBytes: word.length, sha256: hash(word) });
    expect(hash(await storage.get(document.source.storageKey))).toBe(hash(word));
    const text = await storage.get(document.source.textStorageKey);
    expect(hash(text)).toBe(document.source.textSha256);
    expect(text.toString()).toContain('## Review thresholds');
    const sheet = (await upload(id, 'limits.pdf', pdf(PDF_LINES))).json().document;
    expect(sheet.sections.map(({ number }: { number?: string }) => number)).toEqual(['1', '2', '2.1']);
    expect(await db.auditEvent.count({ where: { entityId: id, action: 'project.setup.document_read' } })).toBe(2);

    const before = await setup(id);
    const entries = { procedure_document: document, limit_rule: { document: sheet, section_or_clause: '2.1' }, reviewer_role: 'Review officer' };
    const saved = await command(id, 'draft', { ...expected(before), entries });
    expect(saved.statusCode, saved.body).toBe(200);
    const draft = await setup(id);
    expect(draft.entries.procedure_document.value).toEqual(document);
    const confirm = await command(id, 'confirm', expected(draft));
    expect(confirm.statusCode, confirm.body).toBe(200);

    const headed = await setup(id);
    const byHeading = await command(id, 'draft', { ...expected(headed), entries: { limit_rule: { document, section_or_clause: 'Review thresholds' } } });
    expect(byHeading.statusCode, byHeading.body).toBe(200);
    expect((await command(id, 'confirm', expected(await setup(id)))).statusCode).toBe(200);
  });

  it('saves and confirms a Markdown policy read by its headings, as it was read at upload', async () => {
    const id = await project();
    const md = '# Federal customer policy\nThis policy applies to every account.\n\n## Required documents\nA government photo identification is required.\n\n## Exceptions\nA second person approves any exception.';
    const sent = await upload(id, 'federal-policy.md', Buffer.from(md));
    expect(sent.statusCode, sent.body).toBe(201);
    const { document } = sent.json();
    expect(document.sections.map(({ heading }: { heading?: string }) => heading)).toEqual(['Federal customer policy', 'Required documents', 'Exceptions']);
    const saved = await command(id, 'draft', { ...expected(await setup(id)), entries: { procedure_document: document, limit_rule: { document, section_or_clause: 'Required documents' }, reviewer_role: 'Review officer' } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await command(id, 'confirm', expected(await setup(id)))).statusCode).toBe(200);
  });

  it('refuses a document whose sections or files do not match what was kept, and keeps nothing on a refused upload', async () => {
    const id = await project();
    const { document } = (await upload(id, 'procedure.pdf', pdf(PDF_LINES))).json();
    const view = await setup(id);
    const forged = { ...document, sections: [...document.sections, { number: '9', text: 'A section the document does not have.' }] };
    const elsewhere = { ...document, source: { ...document.source, storageKey: document.source.storageKey.replace(id, randomUUID()) } };
    for (const doc of [forged, elsewhere]) {
      const r = await command(id, 'draft', { ...expected(view), entries: { procedure_document: doc } });
      expect(r.statusCode, r.body).toBe(400);
    }
    const audits = await db.auditEvent.count({ where: { entityId: id, action: 'project.setup.document_read' } });
    for (const [name, buf, status] of [['scan.pdf', pdf([]), 422], ['locked.pdf', lockedPdf(), 422], ['picture.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), 415]] as const) {
      const r = await upload(id, name, buf);
      expect(r.statusCode, `${name} ${r.body}`).toBe(status);
    }
    expect(await db.auditEvent.count({ where: { entityId: id, action: 'project.setup.document_read' } })).toBe(audits);
  });

  it('still saves a numbered text document typed in without an upload, as before', async () => {
    const id = await project();
    const view = await setup(id);
    const doc = { name: 'Procedure.md', sections: [{ number: '1.2', text: 'Fixture procedure.' }] };
    const r = await command(id, 'draft', { ...expected(view), entries: { procedure_document: doc, limit_rule: { document: doc, section_or_clause: '1.2' }, reviewer_role: 'Review officer' } });
    expect(r.statusCode, r.body).toBe(200);
    expect((await command(id, 'confirm', expected(await setup(id)))).statusCode).toBe(200);
  });
});
