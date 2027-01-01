import { createHash, randomBytes, randomInt } from 'node:crypto';
import ExcelJS from 'exceljs';
import { jcsSha256 } from '../anvil/jcs';

/**
 * M4: the SME's calibration labels in Excel. Export: shuffled rows, locked narratives, only "Met" or "Not met" in the
 * point cells, a sheet explaining the points, a hidden fingerprint on each row, and no labels, sources or answers.
 * Import: every check must pass before anything is saved (the route saves; this module only reads and checks).
 */

export const MET = 'Met';
export const NOT_MET = 'Not met';
const LABELS = 'Labels';
const POINTS = 'Points';
const SET = 'Set';

export interface ExcelPoint { id: string; text: string }
export interface ExcelItem { id: string; itemKey: string; narrative: string; narrativeSha256: string }
export interface ExcelBatch { id: string; title: string; setRef: { id: string; version: number; sha256: string }; points: ExcelPoint[]; items: ExcelItem[] }

/** The hidden per-row fingerprint: which item the row is, and the narrative it was exported with. */
export const rowFingerprint = (batchId: string, item: { itemKey: string; narrativeSha256: string }) =>
  createHash('sha256').update(`${batchId}\n${item.itemKey}\n${item.narrativeSha256}`).digest('hex');

const setFingerprint = (b: Pick<ExcelBatch, 'id' | 'setRef'>) => jcsSha256({ batch: b.id, set: b.setRef });

function shuffled<T>(rows: T[]): T[] {
  const out = [...rows];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export async function exportWorkbook(batch: ExcelBatch, unlabelled: ExcelItem[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ADI Authoring';
  const sheet = wb.addWorksheet(LABELS, { views: [{ state: 'frozen', ySplit: 1 }] });
  const fpColumn = batch.points.length + 3;
  sheet.columns = [
    { header: 'Row', width: 6 },
    { header: 'Narrative', width: 90 },
    ...batch.points.map((p) => ({ header: p.id, width: 12 })),
    { header: 'Fingerprint', width: 10, hidden: true },
  ];
  sheet.getRow(1).font = { bold: true };
  const allowed = { type: 'list' as const, allowBlank: true, formulae: [`"${MET},${NOT_MET}"`], showErrorMessage: true, errorStyle: 'stop' as const, errorTitle: 'Met or Not met', error: `Choose ${MET} or ${NOT_MET}.` };
  shuffled(unlabelled).forEach((item, n) => {
    const row = sheet.addRow([n + 1, item.narrative]);
    row.getCell(fpColumn).value = rowFingerprint(batch.id, item);
    row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    batch.points.forEach((_, k) => {
      const cell = row.getCell(3 + k);
      cell.dataValidation = allowed;
      cell.protection = { locked: false };
    });
  });
  sheet.getColumn(fpColumn).hidden = true;
  await sheet.protect(randomBytes(16).toString('hex'), { selectLockedCells: true, selectUnlockedCells: true, formatColumns: true, formatRows: true });

  const help = wb.addWorksheet(POINTS);
  help.columns = [{ header: 'Point', key: 'id', width: 8 }, { header: 'What it means', key: 'text', width: 100 }];
  help.getRow(1).font = { bold: true };
  for (const p of batch.points) help.addRow({ id: p.id, text: p.text });
  help.addRow({});
  help.addRow({ text: `For each narrative on the ${LABELS} sheet, mark every point ${MET} if the narrative itself states it, otherwise ${NOT_MET}.` });
  help.addRow({ text: 'Judge only what the narrative says. Do not change the narratives, the rows or the hidden columns: the import checks them.' });
  help.addRow({ text: 'Every point of every row must be marked. Then import the file on the same screen, signed in as yourself.' });
  await help.protect(randomBytes(16).toString('hex'), {});

  const meta = wb.addWorksheet(SET, { state: 'veryHidden' });
  meta.addRow(['batch', batch.id]);
  meta.addRow(['set', batch.setRef.id]);
  meta.addRow(['version', batch.setRef.version]);
  meta.addRow(['fingerprint', setFingerprint(batch)]);
  meta.addRow(['point_headers', 'exact']);
  await meta.protect(randomBytes(16).toString('hex'), {});
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface ImportCheck { check: string; ok: boolean; detail: string }
export interface ImportResult { checks: ImportCheck[]; labels: { itemId: string; labels: Record<string, boolean> }[] }

const text = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((r) => r.text).join('');
  if (typeof v === 'object' && 'text' in v) return String(v.text);
  return String(v);
};

/** Reads a returned workbook and checks it. `labels` is filled only when every check passed. */
export async function readWorkbook(batch: ExcelBatch, already: Map<string, Record<string, boolean>>, bytes: Buffer): Promise<ImportResult> {
  const checks: ImportCheck[] = [];
  const fail = (check: string, detail: string): ImportResult => ({ checks: [...checks, { check, ok: false, detail }], labels: [] });
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  } catch {
    return fail('The file opens', 'This is not an Excel file exported from this screen.');
  }
  const meta = wb.getWorksheet(SET);
  const sheet = wb.getWorksheet(LABELS);
  if (!meta || !sheet) return fail('Same set and version', 'This file was not exported from this labelling task.');
  const metaOf = (k: string) => { let v = ''; meta.eachRow((r) => { if (text(r.getCell(1).value) === k) v = text(r.getCell(2).value); }); return v; };
  if (metaOf('batch') !== batch.id || metaOf('set') !== batch.setRef.id || metaOf('version') !== String(batch.setRef.version) || metaOf('fingerprint') !== setFingerprint(batch)) {
    return fail('Same set and version', 'This file belongs to a different set or version. Export again and label the new file.');
  }
  checks.push({ check: 'Same set and version', ok: true, detail: `Set version ${batch.setRef.version}` });

  const header = sheet.getRow(1);
  const exact = metaOf('point_headers') === 'exact';
  const want = ['Row', 'Narrative', ...batch.points.map((p) => exact ? p.id : p.id.toUpperCase()), 'Fingerprint'];
  if (want.some((h, i) => text(header.getCell(i + 1).value) !== h)) {
    return fail('Columns unchanged', 'The columns were changed. Export again.');
  }
  const byFp = new Map(batch.items.map((i) => [rowFingerprint(batch.id, i), i]));
  const fpCol = want.length;
  const seen = new Set<string>();
  const rows: { item: ExcelItem; row: ExcelJS.Row; n: number }[] = [];
  let unknown = 0;
  sheet.eachRow((row, n) => {
    if (n === 1) return;
    const item = byFp.get(text(row.getCell(fpCol).value));
    if (!item || seen.has(item.id)) { unknown++; return; }
    seen.add(item.id);
    rows.push({ item, row, n });
  });
  if (unknown) return fail('Rows unchanged', `${unknown} row${unknown === 1 ? ' is' : 's are'} not from this export (a hidden fingerprint is missing, changed or repeated).`);
  const changed = rows.filter(({ item, row }) => jcsSha256(text(row.getCell(2).value)) !== item.narrativeSha256);
  if (changed.length) return fail('Narratives unchanged', `Narrative in row ${changed.map((r) => text(r.row.getCell(1).value) || r.n).join(', ')} was changed.`);
  checks.push({ check: 'Narratives unchanged', ok: true, detail: `${rows.length} of ${rows.length}` });

  const labels: ImportResult['labels'] = [];
  const blanks: string[] = [];
  const bad: string[] = [];
  for (const { item, row, n } of rows) {
    const out: Record<string, boolean> = Object.create(null);
    batch.points.forEach((p, k) => {
      const v = text(row.getCell(3 + k).value).trim();
      const where = `row ${text(row.getCell(1).value) || n} ${p.id}`;
      if (!v) blanks.push(where);
      else if (v !== MET && v !== NOT_MET) bad.push(`${where} ("${v.slice(0, 20)}")`);
      else out[p.id] = v === MET;
    });
    labels.push({ itemId: item.id, labels: out });
  }
  if (bad.length) return fail('Only Met or Not met', `Not allowed: ${bad.slice(0, 5).join('; ')}${bad.length > 5 ? ` and ${bad.length - 5} more` : ''}.`);
  checks.push({ check: 'Only Met or Not met', ok: true, detail: 'Every value is allowed' });
  const total = rows.length * batch.points.length;
  if (blanks.length || !rows.length) return fail('Every point labelled', rows.length ? `${total - blanks.length} of ${total}. Missing: ${blanks.slice(0, 5).join('; ')}${blanks.length > 5 ? ` and ${blanks.length - 5} more` : ''}.` : 'The file has no rows.');
  checks.push({ check: 'Every point labelled', ok: true, detail: `${total} of ${total}` });
  const clash = labels.filter((l) => already.has(l.itemId) && jcsSha256(already.get(l.itemId)) !== jcsSha256(l.labels));
  if (clash.length) return fail('Agrees with labels already given', `${clash.length} narrative${clash.length === 1 ? ' was' : 's were'} already labelled on screen with different marks. A label is given once.`);
  return { checks, labels: labels.filter((l) => !already.has(l.itemId)) };
}
