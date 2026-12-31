import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { dataDigests } from '../src/jobs/data-digests';
import { db } from './helpers';

/**
 * Owner (24 Nov 2026): "keep the existing tasks which I authored". Phase A migrations are additive only (new tables,
 * new nullable columns, widened checks): none updates, deletes, re-keys or drops an existing task, revision, approval
 * or export. The data-digests job (run before and after each migration on the dev database) must read back equal.
 */
const DIR = path.resolve(import.meta.dirname, '../prisma/migrations');
const PHASE_A = readdirSync(DIR).filter((d) => /^\d{14}_/.test(d) && d >= '20261208000000');

const COVERAGE_TENANCY_MIGRATION = '20261220000000_benchmark_coverage_tenancy';
const ARCHIVE_STATUS_MIGRATION = '20261220000200_v3_archive_existing';
const ARCHIVE_STATUS_SHA256 = 'a7b27471c5173c8a850a4d61ed40eb667fc883b2cdcf88d97f829e73db9cf85f';

const GLOBAL_FAILURE_CODE_MIGRATION = '20261220000300_v3_global_failure_codes';
const GLOBAL_FAILURE_CODE_SHA256 = '68ade375b4d9d2ade830327121a025b4951c6c4d378d093b33460cceac0157cb';
const CANCELLED_PROJECT_DELETE_MIGRATION = '20261231000000_cancelled_project_delete';
const CANCELLED_PROJECT_DELETE_SHA256 = 'd1c2d5931bcfc602bfa5457aeb000454774cd67d31b62ba310e262d45a645ad1';

const COVERAGE_TENANCY_SHA256 = '36fe812a5eeeeefbb31855ea70173d7e2922233a3992b3c721b2b8b2c53598b3';

// This migration fills only the two new tenant columns from their parents, then
// requires matching tenant IDs wherever the previous foreign keys matched IDs alone.
const COVERAGE_TENANCY_STATEMENTS = [
  `UPDATE "BenchmarkCoverageDraft" AS coverage
SET "client_id" = task."client_id"
FROM "TaskInstance" AS task
WHERE task."id" = coverage."task_id";`,
  `UPDATE "BenchmarkCoverageApproval" AS coverage
SET "client_id" = record."client_id"
FROM "ApprovedTaskRecord" AS record
WHERE record."id" = coverage."record_id";`,
  `ALTER TABLE "BenchmarkCoverageDraft"
  ALTER COLUMN "client_id" SET NOT NULL,
  DROP CONSTRAINT "BenchmarkCoverageDraft_task_id_fkey",
  ADD CONSTRAINT "BenchmarkCoverageDraft_task_id_client_id_fkey"
    FOREIGN KEY ("task_id", "client_id") REFERENCES "TaskInstance" ("id", "client_id")
    ON DELETE CASCADE ON UPDATE CASCADE;`,
  `ALTER TABLE "BenchmarkCoverageApproval"
  ALTER COLUMN "client_id" SET NOT NULL,
  DROP CONSTRAINT "BenchmarkCoverageApproval_record_id_fkey",
  ADD CONSTRAINT "BenchmarkCoverageApproval_record_id_client_id_fkey"
    FOREIGN KEY ("record_id", "client_id") REFERENCES "ApprovedTaskRecord" ("id", "client_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;`,
];

describe('Phase A migrations keep existing data', () => {
  afterAll(async () => db.$disconnect());

  it('are additive only', () => {
    expect(PHASE_A.length).toBeGreaterThanOrEqual(4);
    for (const d of PHASE_A) {
      const source = readFileSync(path.join(DIR, d, 'migration.sql'), 'utf8');
      let sql = source.replace(/--.*$/gm, '');
      if (d === COVERAGE_TENANCY_MIGRATION) {
        // Pin the entire file, including the transaction and trigger restoration.
        expect(createHash('sha256').update(source).digest('hex'), d).toBe(COVERAGE_TENANCY_SHA256);
        for (const statement of COVERAGE_TENANCY_STATEMENTS) {
          expect(sql, d).toContain(statement);
          sql = sql.replace(statement, '');
        }
      }
      if (d === ARCHIVE_STATUS_MIGRATION) {
        // M1-T3 authorizes exactly two archive-marker assignments. Freeze the
        // original SQL so the exception cannot expand to another field or table.
        expect(createHash('sha256').update(source).digest('hex'), d).toBe(ARCHIVE_STATUS_SHA256);
        sql = sql
          .replace(`UPDATE "Template" SET "status" = 'ARCHIVED' WHERE "status" <> 'ARCHIVED';`, '')
          .replace(`UPDATE "Project" SET "status" = 'ARCHIVED' WHERE "status" <> 'ARCHIVED';`, '');
      }
      if (d === GLOBAL_FAILURE_CODE_MIGRATION) {
        // M1 adds global catalog entries without rewriting tenant rows. Only
        // this exact nullable widening is permitted, and the source stays pinned.
        expect(createHash('sha256').update(source).digest('hex'), d).toBe(GLOBAL_FAILURE_CODE_SHA256);
        for (const statement of ['ALTER COLUMN "client_id" DROP NOT NULL,', 'ADD COLUMN "category" TEXT,']) {
          expect(sql, d).toContain(statement);
          sql = sql.replace(statement, '');
        }
      }
      if (d === CANCELLED_PROJECT_DELETE_MIGRATION) {
        // A-580 installs the Admin command. Its body runs only on invocation.
        // Keep the installed function pinned and check all other migration SQL.
        expect(createHash('sha256').update(source).digest('hex'), d).toBe(CANCELLED_PROJECT_DELETE_SHA256);
        const definition = /^CREATE FUNCTION public\.delete_cancelled_project\([\s\S]*?^END \$\$;$/m;
        expect(sql, d).toMatch(definition);
        sql = sql.replace(definition, '');
      }
      expect(sql, d).not.toMatch(/^\s*(UPDATE|DELETE|TRUNCATE)\b|\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bRENAME\b|\bALTER\s+COLUMN\b/im);
      // A dropped check constraint is only ever re-added wider in the same migration.
      for (const m of sql.matchAll(/DROP CONSTRAINT "([^"]+)"/g)) expect(sql, `${d}: ${m[1]}`).toMatch(new RegExp(`ADD CONSTRAINT "${m[1]}"`));
      for (const m of sql.matchAll(/ADD COLUMN "[^"]+" ([^;]+);/g)) expect(m[1], d).not.toMatch(/NOT NULL(?! DEFAULT)/);
    }
  });

  it('the digest job reads the same values twice (read-only)', async () => {
    const a = await dataDigests(db);
    const b = await dataDigests(db);
    expect(b).toEqual(a);
    expect(Object.keys(a)).toEqual(['TaskInstance', 'ApprovedTaskRecord', 'AuthoredTaskPackage', 'TaskSubmission', 'RlGymProjectExport']);
  });
});
