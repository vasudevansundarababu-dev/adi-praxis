import { channel } from 'node:diagnostics_channel';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../../../apps/api/src/app';
import { MockGoogleVerifier } from '../../../apps/api/src/candidate/google';
import { MockIdentityProvider } from '../../../apps/api/src/candidate/identity-provider';
import { MemoryStorage } from '../../../apps/api/src/candidate/storage';
import { loadConfig } from '../../../apps/api/src/config';
import type { Db } from '../../../apps/api/src/db';
import { MemoryEmailSender } from '../../../apps/api/src/lib/email';
import { HashingEmbeddingProvider } from '../../../apps/api/src/tasks/embeddings';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');

async function routeSnapshot() {
  const routes = new Set<string>();
  const initialization = channel('fastify.initialization');
  type App = Awaited<ReturnType<typeof buildApp>>;
  // Subscribe before calling the real factory so Fastify's automatic HEAD and
  // documentation routes are included alongside the prefixed application routes.
  function registerRecorder(message: unknown) {
    const { fastify } = message as { fastify: App };
    fastify.addHook('onRoute', ({ method, url }) => {
      for (const item of Array.isArray(method) ? method : [method]) routes.add(`${item} ${url}`);
    });
  }
  const forbidExternal = () => { throw new Error('Route inventory must never access the database or another product'); };
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://127.0.0.1:1/praxis_test',
    REDIS_URL: 'redis://127.0.0.1:1',
    SME_SUPPLY_ENABLED: 'true',
    FIELD_SUGGESTIONS_ENABLED: 'true',
    RUBRIC_RECOMMENDATIONS_ENABLED: 'true',
    TEMPLATE_EDITING_ENABLED: 'true',
  });
  initialization.subscribe(registerRecorder);
  try {
    const app = await buildApp({
      config,
      // The real template profile plugin loads persisted profiles at boot.
      db: new Proxy({ uploadedProfile: { findMany: async () => [] } }, {
        get(target, key) {
          if (key === 'uploadedProfile') return target.uploadedProfile;
          return forbidExternal();
        },
      }) as unknown as Db,
      pingRedis: async () => true,
      storage: new MemoryStorage(),
      tutorialStorage: new MemoryStorage(),
      email: new MemoryEmailSender(),
      google: new MockGoogleVerifier(config.MOCK_SECRET),
      identity: new MockIdentityProvider(config.MOCK_SECRET, config.CANDIDATE_APP_URL),
      embeddings: new HashingEmbeddingProvider(),
      outboundFetch: forbidExternal,
    });
    try {
      await app.ready();
    } finally {
      await app.close();
    }
  } finally {
    initialization.unsubscribe(registerRecorder);
  }
  if (!routes.has('GET /api/v1/openapi.json')) throw new Error('The real API registration was not captured');
  return [...routes].sort().map((entry) => {
    const split = entry.indexOf(' ');
    return { method: entry.slice(0, split), path: entry.slice(split + 1) };
  });
}

function vitestIdentifiers() {
  const temp = mkdtempSync(join(tmpdir(), 'authoring-m1-snapshot-'));
  try {
    return ['apps/api', 'apps/web', 'apps/candidate', 'packages/shared'].flatMap((workspace) => {
      const output = join(temp, 'test-ids.json');
      const cwd = join(root, workspace);
      execFileSync('pnpm', ['exec', 'vitest', 'list', '--json', output], { cwd, stdio: 'inherit' });
      const tests = JSON.parse(readFileSync(output, 'utf8')) as { name: string; file: string }[];
      if (!tests.length) throw new Error(`No Vitest IDs collected in ${workspace}`);
      return tests.map(({ name, file }) => {
        const sourcePath = relative(root, isAbsolute(file) ? file : resolve(cwd, file));
        return `${sourcePath} :: ${name}`;
      });
    }).sort();
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const routes = await routeSnapshot();
writeFileSync(join(here, 'routes.json'), JSON.stringify({ source: 'apps/api/src/app.ts:276 buildApp (mock test configuration)', routes }, null, 2) + '\n');
if (process.argv.includes('--routes-only')) {
  console.log(`REQ-B4 snapshot: ${routes.length} routes`);
} else {
  if (!process.env.TEST_DATABASE_URL) throw new Error('Pass TEST_DATABASE_URL for the disposable praxis_test database');
  const schema = readFileSync(join(root, 'apps/api/prisma/schema.prisma'), 'utf8');
  const tables = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((match) => match[1]).sort();
  const tests = vitestIdentifiers();
  writeFileSync(join(here, 'tables.txt'), tables.join('\n') + '\n');
  writeFileSync(join(here, 'tests.txt'), tests.join('\n') + '\n');
  console.log(`REQ-B4 snapshot: ${routes.length} routes, ${tables.length} Prisma models, ${tests.length} Vitest IDs`);
}
