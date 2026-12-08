import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { AppError } from '../lib/errors';
import { MAX_POLICY_BYTES, readPolicyDocument } from './document-reader';
import { textSha256 } from './text-hash';

type CellPin = { worksheet: string; cell: string; sha256: string };
type WorkbookPin = { raw_sha256: string; text_sha256: string; cells: readonly CellPin[] };

export const K1_PILOT_WORKBOOK = {
  raw_sha256: 'd3679ecb439d43a4dc3b885b0c202e63dd2fc13bf0b2de3b78997fbd4efe7188',
  text_sha256: '153a06a374729bed54934579114287c18dfe83aeac59f1e633676e58d06ba1fc',
  cells: [
    { worksheet: 'Analyst steps', cell: 'L306', sha256: '8f4f94632d352a3512741c5c70bf5a32b8335d217331eddd15c25e330ff643f1' },
    { worksheet: 'Analyst steps', cell: 'L308', sha256: '46315c1a52ff6df7d1aeff6d8728ce83c23225667def037d5288bc374ad7967b' },
    { worksheet: 'Common steps', cell: 'H30', sha256: '3bcad70c7ee4c5d947d0abb25d534451e2a2e44ed6f39fc2b6a776e1eea5b9e5' },
    { worksheet: 'Open questions', cell: 'E4', sha256: 'ccf707dfcb5fbd58ce471950e12ad13020576aa18dc7977fe6d1c09686f959d1' },
  ],
} as const satisfies WorkbookPin;

export const K1_WORKBOOK_TEXT_NAME = 'K1-pinned-workbook-scope.txt';
export const workbookLocator = (cell: CellPin) => `'${cell.worksheet}'!${cell.cell}`;
export const workbookSourceStorageKey = (clientId: string, projectId: string, versionId: string) =>
  `policy/${clientId}/${projectId}/${versionId}/workbook-original`;
export const workbookMismatch = () => new AppError(409, 'POLICY_WORKBOOK_SOURCE_MISMATCH', 'Use the exact approved K1 workbook and its four source cells.');

export async function normalizePilotWorkbook(bytes: Buffer, maxPages: number, pin: WorkbookPin = K1_PILOT_WORKBOOK) {
  if (bytes.length > MAX_POLICY_BYTES || createHash('sha256').update(bytes).digest('hex') !== pin.raw_sha256) throw workbookMismatch();
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer);
  } catch {
    throw workbookMismatch();
  }
  let excerpts = 'KYC K1 owner workbook excerpt\n\n';
  const cells = [];
  for (const entry of pin.cells) {
    const value = workbook.getWorksheet(entry.worksheet)?.getCell(entry.cell).value;
    if (typeof value !== 'string' || textSha256(value.trim()) !== entry.sha256) throw workbookMismatch();
    const locator = workbookLocator(entry);
    excerpts += `Worksheet ${locator}\n`;
    const quote = value.trim();
    cells.push({ locator, cell_sha256: entry.sha256, start_char: excerpts.length, end_char: excerpts.length + quote.length });
    excerpts += `${quote}\n\n`;
  }
  const read = await readPolicyDocument(Buffer.from(excerpts), K1_WORKBOOK_TEXT_NAME, maxPages);
  if (textSha256(read.text) !== pin.text_sha256 || cells.some((cell) => textSha256(read.text.slice(cell.start_char, cell.end_char)) !== cell.cell_sha256)) throw workbookMismatch();
  return { read, cells };
}
