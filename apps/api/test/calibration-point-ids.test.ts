import { randomUUID } from 'node:crypto';
import multipart from '@fastify/multipart';
import ExcelJS from 'exceljs';
import Fastify from 'fastify';
import { validatorCompiler } from 'fastify-type-provider-zod';
import { describe, expect, it } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';
import { exportWorkbook, MET, NOT_MET, readWorkbook } from '../src/benchmark-v3/calibration-excel';
import type { Db } from '../src/db';
import { calibrationLabellingRoutes, PushBatch } from '../src/routes/calibration-labelling';

const ruleId = 'R-Decision_Rule.Citation@2';
const longId = 'A'.repeat(98) + '@1';
const points = [ruleId, longId, '__proto__', 'constructor', 'fp'].map((id) => ({ id, text: 'Check the narrative.' }));
const labels = Object.fromEntries(points.map(({ id }, i) => [id, i % 2 === 0]));
const narrative = 'The review is complete.';
const item = { id: randomUUID(), itemKey: 'item1', narrative, narrativeSha256: jcsSha256(narrative), sourceNote: 'Fixture', position: 1 };
const batchId = randomUUID();
const projectId = randomUUID();
const batch = {
  batch_id: batchId, kind: 'label', project_id: projectId, task_ids: [randomUUID()], exclude_labellers: [],
  title: 'Fixture', set: { id: 'set1', version: 1, sha256: 'a'.repeat(64) }, points,
  items: [{ item_id: item.itemKey, narrative, narrative_sha256: item.narrativeSha256, source_note: item.sourceNote }],
};

describe('Calibration point IDs', () => {
  it.each(['', 'x'.repeat(101), 'Rule/Decision', 'Rule ID', 'Règle@1', 'line\n'])('rejects invalid ID %j', (id) => {
    const result = PushBatch.safeParse({ ...batch, points: [{ id, text: 'Fixture' }] });
    expect(result.success).toBe(false);
  });

  it('preserves exact IDs through screen and Excel revisions and closes the batch on approval', async () => {
    const labeller = { id: randomUUID(), displayName: 'Fixture SME' };
    type StoredLabel = { smeUserId: string; itemId: string; labels: { toJSON: () => typeof labels }; via: string; revision: number };
    const marks: (Omit<StoredLabel, 'labels'> & { labels: typeof labels; createdAt: Date })[] = [];
    let stored: { id: string; title: string; points: typeof points } | undefined;
    let approval: { batchId: string } | null = null;
    const replays = new Map<string, { key: string; expiresAt: Date; responseBody: unknown }>();
    const fake = {
      calibrationBatch: {
        findUnique: async () => stored,
        findFirst: async () => stored && { ...stored, items: [item], labels: marks, approval, setRef: batch.set },
        create: async ({ data }: { data: typeof stored }) => { stored = data; },
      },
      calibrationBatchApproval: { create: async ({ data }: { data: { batchId: string } }) => { approval = data; } },
      calibrationLabel: {
        create: async ({ data }: { data: StoredLabel }) => {
          marks.push({ ...data, labels: data.labels.toJSON(), createdAt: new Date() });
        },
      },
      idempotencyKey: {
        findUnique: async ({ where }: { where: { actorId_key: { key: string } } }) => replays.get(where.actorId_key.key),
        create: async ({ data }: { data: { key: string; expiresAt: Date; responseBody: unknown } }) => {
          replays.set(data.key, { ...data, responseBody: JSON.parse(JSON.stringify(data.responseBody)) });
        },
      },
      client: { findUnique: async () => null },
      project: { findFirst: async () => ({ id: projectId }), findUnique: async () => ({ name: 'Fixture' }) },
      taskInstance: { findMany: async () => [{ assignedTo: { smeUserId: labeller.id } }] },
      smeUser: { findUnique: async () => labeller, findMany: async () => [labeller] },
      auditEvent: { create: async () => undefined },
      $executeRaw: async () => 0,
      $transaction: async (run: (tx: Db) => Promise<unknown>) => run(fake as unknown as Db),
    };

    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    await app.register(multipart);
    app.addHook('onRequest', async (req) => {
      req.apiClient = { type: 'SERVICE', kind: 'ANVIL', apiClientId: 'fixture', clientId: 'fixture' };
      req.candidate = { type: 'CANDIDATE', smeUserId: req.headers['x-test-other'] ? 'other' : labeller.id, clientId: 'fixture', sessionId: 'fixture' };
    });
    await app.register(calibrationLabellingRoutes, { db: fake as unknown as Db });
    try {
      const route = '/integrations/rl-gym/calibration-batches';
      const push = { method: 'POST' as const, url: route, payload: batch, headers: {
        'idempotency-key': batchId, 'x-adi-content-sha256': jcsSha256(batch),
      } };
      const first = await app.inject(push);
      expect(first.statusCode, first.body).toBe(201);
      expect((await app.inject(push)).headers['idempotent-replayed']).toBe('true');
      // Replay still works after the command's idempotency cache has been cleared.
      replays.clear();
      expect((await app.inject(push)).statusCode).toBe(200);
      expect(stored?.points).toEqual(points);
      const view = await app.inject({ method: 'GET', url: `/me/calibration/${batchId}` });
      expect(view.json().points).toEqual(points);
      const submit = { method: 'POST' as const, url: `/me/calibration/${batchId}/items/${item.id}/labels`,
        payload: { labels }, headers: { 'idempotency-key': randomUUID() } };
      const wrongCase = { ...labels };
      delete wrongCase[ruleId];
      wrongCase[ruleId.toUpperCase()] = true;
      expect((await app.inject({ ...submit, payload: { labels: wrongCase } })).statusCode).toBe(422);
      expect((await app.inject({ ...submit, payload: { labels: { ...labels, 'bad/id': true } } })).statusCode).toBe(400);
      const saved = await app.inject(submit);
      expect(saved.statusCode, saved.body).toBe(201);
      const replay = await app.inject(submit);
      expect(replay.json().done[0].labels).toEqual(labels);
      const back = await app.inject({ method: 'GET', url: `${route}/${batchId}/labels` });
      expect(back.json().labels[0].labels).toEqual(labels);
      expect(marks).toHaveLength(1);

      const replace = { ...submit, payload: { labels: { ...labels, [ruleId]: false } },
        headers: { 'idempotency-key': randomUUID() } };
      expect((await app.inject({ ...replace, headers: { ...replace.headers, 'x-test-other': 'true' } })).statusCode).toBe(404);
      const replacement = await app.inject(replace);
      expect(replacement.statusCode, replacement.body).toBe(201);
      expect(replacement.json()).toMatchObject({ labelled: 1, done: [{ labels: replace.payload.labels }] });

      const excelUrl = `/me/calibration/${batchId}/excel`;
      const exported = await app.inject({ method: 'GET', url: excelUrl });
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(exported.rawPayload as unknown as ArrayBuffer);
      const cell = workbook.getWorksheet('Labels')!.getRow(2).getCell(3);
      expect(cell.value).toBe(NOT_MET);
      cell.value = MET;
      const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
      const upload = () => app.inject({
        method: 'POST', url: excelUrl,
        headers: { 'idempotency-key': randomUUID(), 'content-type': 'multipart/form-data; boundary=fixture' },
        payload: Buffer.concat([
          Buffer.from('--fixture\r\nContent-Disposition: form-data; name="file"; filename="labels.xlsx"\r\nContent-Type: application/octet-stream\r\n\r\n'),
          bytes, Buffer.from('\r\n--fixture--\r\n'),
        ]),
      });
      const imported = await upload();
      expect(imported.statusCode, imported.body).toBe(201);
      expect(imported.json()).toMatchObject({ changed: 1, saved: 1 });
      expect((await upload()).json()).toMatchObject({ changed: 0, saved: 0 });
      const readBack = await app.inject({ method: 'GET', url: `${route}/${batchId}/labels?history=true` });
      expect(readBack.json().labels).toHaveLength(1);
      expect(readBack.json().labels[0]).toMatchObject({ labels, revision: 3, labelled_at: expect.any(String) });
      expect(readBack.json().revisions.map((r: { revision: number }) => r.revision)).toEqual([1, 2, 3]);

      const approve = () => app.inject({ method: 'POST', url: `${route}/${batchId}/approval` });
      expect((await approve()).statusCode).toBe(204);
      expect((await approve()).statusCode).toBe(204);
      expect((await app.inject({ ...replace, headers: { 'idempotency-key': randomUUID() } })).statusCode).toBe(409);
      expect((await upload()).statusCode).toBe(409);
      expect(marks.map((mark) => mark.revision)).toEqual([1, 2, 3]);
    } finally {
      await app.close();
    }
  });

  it('uses exact Excel headers and still accepts workbooks exported with uppercase headers', async () => {
    const source = { id: batchId, title: batch.title, setRef: batch.set, points, items: [item] };
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportWorkbook(source, [item]) as unknown as ArrayBuffer);
    const sheet = workbook.getWorksheet('Labels')!;
    expect(sheet.getRow(1).values).toEqual([undefined, 'Row', 'Narrative', ...points.map((p) => p.id), 'Fingerprint']);
    expect(sheet.getRow(2).getCell(2).value).toBe(narrative);
    points.forEach(({ id }, i) => { sheet.getRow(2).getCell(3 + i).value = labels[id] ? MET : NOT_MET; });
    const imported = async () => readWorkbook(source, new Map(), Buffer.from(await workbook.xlsx.writeBuffer()));
    expect((await imported()).labels).toEqual([{ itemId: item.id, labels }]);

    // Legacy worksheets had no format marker and displayed all IDs in uppercase.
    points.forEach(({ id }, i) => { sheet.getRow(1).getCell(3 + i).value = id.toUpperCase(); });
    expect((await imported()).labels).toEqual([]);
    workbook.getWorksheet('Set')!.spliceRows(5, 1);
    expect((await imported()).labels).toEqual([{ itemId: item.id, labels }]);
  });

  it('ties replacement set workbooks to their own batch even when item keys repeat', async () => {
    const source = { id: batchId, title: batch.title, setRef: batch.set, points, items: [item] };
    const narrative = 'Decision: I held the case because verification had expired.';
    const changed = { ...item, id: randomUUID(), narrative, narrativeSha256: jcsSha256(narrative) };
    const replacement = PushBatch.parse({ ...batch, batch_id: randomUUID(),
      set: { id: 'set2', version: 2, sha256: 'b'.repeat(64) },
      items: [{ item_id: changed.itemKey, narrative, narrative_sha256: changed.narrativeSha256,
        source_note: changed.sourceNote }] });
    const target = { ...source, id: replacement.batch_id, setRef: replacement.set, items: [changed] };
    const oldWorkbook = Buffer.from(await exportWorkbook(source, source.items));
    const newWorkbook = Buffer.from(await exportWorkbook(target, target.items));
    await expect(readWorkbook(target, new Map(), oldWorkbook)).resolves.toMatchObject({
      labels: [], checks: [{ check: 'Same set and version', ok: false }],
    });
    await expect(readWorkbook(target, new Map(), newWorkbook)).resolves.toMatchObject({ labels: [] });
  });
});
