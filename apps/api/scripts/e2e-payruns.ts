import { PrismaClient } from '@prisma/client';
import { seed } from '../prisma/seed';
import { hashPassword } from '../src/auth/password';

// Explicit isolated local service only: never the normal dev/test database port.
const raw = process.env.E2E_DATABASE_URL;
if (!raw) throw new Error('Set E2E_DATABASE_URL to a dedicated local pagination fixture database');
const url = new URL(raw);
if (!['localhost', '127.0.0.1'].includes(url.hostname) || !url.port || ['5432', '5442'].includes(url.port) || !['/praxis_test', '/praxis_e2e'].includes(url.pathname)) {
  throw new Error('Pagination fixture requires a separate local PostgreSQL port and test database');
}
const db = new PrismaClient({ datasources: { db: { url: raw } } });
try {
  const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'pagination@e2e.local', SEED_ADMIN_PASSWORD: 'pagination-local-password', TASKFLOW_PATH: '/none' });
  const start = Date.UTC(2026, 0, 5);
  for (const role of ['PM', 'FINANCE'] as const) {
    await db.user.upsert({
      where: { email: `${role.toLowerCase()}-access@e2e.local` }, update: {},
      create: { clientId: client.id, email: `${role.toLowerCase()}-access@e2e.local`, name: `${role} access fixture`, roles: [role], passwordHash: await hashPassword('access-local-password') },
    });
  }
  for (let i = 0; i < 66; i++) {
    const periodStart = new Date(start - i * 604800000);
    if (await db.payRun.findFirst({ where: { clientId: client.id, periodStart } })) continue;
    await db.payRun.create({ data: { clientId: client.id, periodStart, periodEnd: new Date(start - (i - 1) * 604800000), status: i === 65 ? 'CANCELLED' : 'DRAFT' } });
  }
  console.log('Prepared 66 synthetic weekly pay runs for the local pagination browser test');
} finally {
  await db.$disconnect();
}
