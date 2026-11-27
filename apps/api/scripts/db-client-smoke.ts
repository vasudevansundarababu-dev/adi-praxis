import { Prisma } from '@prisma/client';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';

/**
 * Post-deploy smoke check (27 Nov 2026: a migration added a column the live API's database client didn't know, and
 * every approve failed). Read only: for every model, one findFirst that selects every scalar column, so a client that
 * doesn't match the schema, or a database that lacks a column, fails here instead of on the owner's click.
 * Exit 1 with the failing models listed.
 */
const db = createDb(loadConfig().DATABASE_URL);
const failed: string[] = [];
let checked = 0;
for (const model of Prisma.dmmf.datamodel.models) {
  const select = Object.fromEntries(model.fields.filter((f) => f.kind === 'scalar' || f.kind === 'enum').map((f) => [f.name, true]));
  const key = model.name.charAt(0).toLowerCase() + model.name.slice(1);
  const delegate = (db as unknown as Record<string, { findFirst: (a: unknown) => Promise<unknown> }>)[key];
  if (!delegate) continue;
  try {
    await delegate.findFirst({ select });
    checked++;
  } catch (e) {
    failed.push(`${model.name}: ${(e as Error).message.split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 200)}`);
  }
}
await db.$disconnect();
console.log(JSON.stringify({ dbClientSmoke: failed.length ? 'FAILED' : 'ok', models: checked, failed }));
if (failed.length) process.exit(1);
