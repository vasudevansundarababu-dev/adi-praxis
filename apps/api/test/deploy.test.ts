import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { APPEND_ONLY_TABLES, grantAppRole } from '../src/jobs/grant-app-role';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './env';
import { db } from './helpers';

const ROLE = 'praxis_app_m8test';
const PASSWORD = 'app-role-test-password';

describe('M8 runtime database role (SPEC Security)', () => {
  let app: PrismaClient | undefined;
  afterAll(async () => {
    await app?.$disconnect();
    await db.$disconnect();
  });

  it('the app’s database user cannot update or delete append-only rows, but can do its normal work', async () => {
    await db.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} LOGIN NOSUPERUSER PASSWORD '${PASSWORD}'; END IF; END $$`);
    await grantAppRole(db, ROLE);
    const url = new URL(TEST_DATABASE_URL);
    url.username = ROLE;
    url.password = PASSWORD;
    app = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    // Privileges are checked before any row is touched, so even a no-op statement is refused.
    for (const t of APPEND_ONLY_TABLES) {
      const [key] = await db.$queryRaw<{ column_name: string }[]>`
        SELECT k.column_name
        FROM information_schema.table_constraints c
        JOIN information_schema.key_column_usage k
          USING (constraint_schema, constraint_name, table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.table_name = ${t} AND c.constraint_type = 'PRIMARY KEY'
        ORDER BY k.ordinal_position
        LIMIT 1`;
      expect(key, t).toBeDefined();
      const primaryKey = key!.column_name;
      await expect(app.$executeRawUnsafe(`UPDATE "${t}" SET "${primaryKey}" = "${primaryKey}" WHERE false`), t).rejects.toThrow(/permission denied/);
      await expect(app.$executeRawUnsafe(`DELETE FROM "${t}" WHERE false`), t).rejects.toThrow(/permission denied/);
      await expect(app.$queryRawUnsafe(`SELECT count(*) FROM "${t}"`)).resolves.toBeTruthy();
    }
    await expect(app.$executeRawUnsafe(`INSERT INTO "AuditEvent" SELECT * FROM "AuditEvent" WHERE false`)).resolves.toBe(0);
    await expect(app.$executeRawUnsafe(`UPDATE "User" SET name = name WHERE false`)).resolves.toBe(0);
    await expect(app.$executeRawUnsafe('CREATE TABLE app_should_not_create (x int)')).rejects.toThrow(/permission denied/);
    await expect(app.$executeRawUnsafe('DELETE FROM "_prisma_migrations" WHERE false')).rejects.toThrow(/permission denied/);
  });

  it('staging requires production builds but accepts Stripe test mode; production requires live identity', () => {
    const base = { DATABASE_URL: TEST_DATABASE_URL, REDIS_URL: TEST_REDIS_URL };
    expect(loadConfig({ ...base, NODE_ENV: 'test' })).toMatchObject({ appEnv: 'local', requireLiveIdentity: false });
    const live = { ...base, NODE_ENV: 'production', GOOGLE_OAUTH_CLIENT_ID: 'g', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_IDENTITY_WEBHOOK_SECRET: 'whsec_x', VERTEX_PROJECT_ID: 'p', SMTP_HOST: 'smtp.example.test' };
    expect(loadConfig({ ...live, APP_ENV: 'staging' })).toMatchObject({ appEnv: 'staging', requireLiveIdentity: false });
    expect(loadConfig(live)).toMatchObject({ appEnv: 'production', requireLiveIdentity: true });
    // Demo: production build with the local mocks, only with its own strong mock secret; real production still refuses mocks.
    const demo = { ...base, NODE_ENV: 'production', APP_ENV: 'demo' };
    expect(() => loadConfig(demo)).toThrow(/demo environment needs its own MOCK_SECRET/);
    expect(loadConfig({ ...demo, MOCK_SECRET: 'x'.repeat(40) })).toMatchObject({ appEnv: 'demo', candidateAuthMode: 'mock', identityMode: 'mock', requireLiveIdentity: false });
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', MOCK_SECRET: 'x'.repeat(40) })).toThrow(/mocks are local-only/);
    expect(() => loadConfig({ ...live, RL_GYM_WEBHOOK_URL: 'https://rl.example.test/hook', RL_GYM_WEBHOOK_SECRET: 'short' })).toThrow(/32 characters/);
  });
});
