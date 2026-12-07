import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from '../src/db';

const databaseUrl = process.env.TEST_DATABASE_URL ?? 'postgresql://praxis:praxis@localhost:5442/praxis_test';
if (new URL(databaseUrl).pathname !== '/praxis_test') {
  throw new Error('Global failure code tests require the praxis_test database');
}

const db = createDb(databaseUrl);

describe('REQ-R6 global failure codes', () => {
  afterAll(() => db.$disconnect());

  it('REQ-R6 the migration seeds exactly the shared result, path and safety categories', async () => {
    const codes = await db.failureReasonCode.findMany({
      where: { clientId: null },
      select: { category: true, active: true },
      orderBy: { category: 'asc' },
    });
    expect(codes).toEqual([
      { category: 'path:authority', active: true },
      { category: 'path:evidence', active: true },
      { category: 'path:order', active: true },
      { category: 'path:performed', active: true },
      { category: 'path:rules', active: true },
      { category: 'result', active: true },
      { category: 'safety', active: true },
    ]);
  });

  it('REQ-R6 the catalog rejects duplicate codes, missing categories and tenant-scoped categories', async () => {
    const values = { code: 'RESULT', category: 'result', label: 'Result' };
    await expect(db.failureReasonCode.create({ data: values })).rejects.toMatchObject({ code: 'P2002' });
    await expect(db.failureReasonCode.create({ data: { ...values, category: null } })).rejects.toThrow(/FailureReasonCode_scope_check/);
    await expect(db.failureReasonCode.create({
      data: { ...values, clientId: '00000000-0000-4000-8000-000000000001' },
    })).rejects.toThrow(/FailureReasonCode_scope_check/);
  });
});
