import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { beforeAll, describe, expect, it } from 'vitest';
import { K1_PILOT_WORKBOOK, normalizePilotWorkbook, workbookLocator } from '../src/policy/k1-pilot-workbook';
import { textSha256 } from '../src/policy/text-hash';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const lines = ['Synthetic age clause', 'Synthetic example', 'Synthetic authority clause', 'Synthetic corroboration'];
const cells = K1_PILOT_WORKBOOK.cells.map((cell, index) => ({ ...cell, sha256: textSha256(lines[index]!) }));
const text = ['KYC K1 owner workbook excerpt', ...cells.map((cell, index) => `Worksheet ${workbookLocator(cell)}\n${lines[index]}`)].join('\n\n');
const buildWorkbook = async (values: readonly string[]) => {
  const workbook = new ExcelJS.Workbook();
  for (const [index, cell] of cells.entries()) {
    const sheet = workbook.getWorksheet(cell.worksheet) ?? workbook.addWorksheet(cell.worksheet);
    sheet.getCell(cell.cell).value = values[index]!;
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
};
let input: Buffer;
let pin: { raw_sha256: string; text_sha256: string; cells: typeof cells };
beforeAll(async () => {
  input = await buildWorkbook(lines);
  pin = { raw_sha256: hash(input), text_sha256: textSha256(text), cells };
});

describe('A-157 REQ-I5 scoped K1 workbook normalization', () => {
  it('uses only the exact four cells from matching original bytes and reproduces native text', async () => {
    const result = await normalizePilotWorkbook(input, 10, pin);
    expect(result.read.text).toBe(text);
    expect(result.cells).toEqual(cells.map((cell, index) => ({
      locator: workbookLocator(cell), cell_sha256: cell.sha256, start_char: text.indexOf(lines[index]!),
      end_char: text.indexOf(lines[index]!) + lines[index]!.length,
    })));
  });

  it('rejects a changed cell even when the received workbook digest is pinned', async () => {
    const changed = await buildWorkbook(['A changed clause', ...lines.slice(1)]);
    await expect(normalizePilotWorkbook(changed, 10, { ...pin, raw_sha256: hash(changed) })).rejects.toMatchObject({ code: 'POLICY_WORKBOOK_SOURCE_MISMATCH' });
  });

  it.each([{ worksheet: 'Wrong sheet' }, { cell: 'Z966' }])('rejects a wrong sheet or cell %o', async (patch) => {
    await expect(normalizePilotWorkbook(input, 10, { ...pin, cells: [{ ...cells[0]!, ...patch }, ...cells.slice(1)] }))
      .rejects.toMatchObject({ code: 'POLICY_WORKBOOK_SOURCE_MISMATCH' });
  });

  it('rejects both changed raw bytes and an inconsistent projected digest', async () => {
    await expect(normalizePilotWorkbook(Buffer.from('different document'), 10, pin)).rejects.toMatchObject({ code: 'POLICY_WORKBOOK_SOURCE_MISMATCH' });
    await expect(normalizePilotWorkbook(input, 10, { ...pin, text_sha256: 'a'.repeat(64) })).rejects.toMatchObject({ code: 'POLICY_WORKBOOK_SOURCE_MISMATCH' });
  });
});
