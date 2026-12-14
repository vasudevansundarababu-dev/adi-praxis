import { createServer } from 'node:http';
import { loadConfig } from './config';
import { createDb } from './db';
import { defaultTutorialPipeline, tutorialVideoHandler } from './forge/tutorial-video';
import { redisConnection } from './lib/redis';
import { createDomainEventsQueue, createDomainEventsWorker, startOutboxPoller } from './outbox/dispatcher';
import { HandlerRegistry } from './outbox/handlers';

// C4 runs only tutorial jobs. Deployed environments use the full worker.
const config = loadConfig();
if (config.appEnv !== 'local') throw new Error('The tutorial-only worker is for the local build');

const db = createDb(config.DATABASE_URL);
const connection = redisConnection(config.REDIS_URL);
const handler = tutorialVideoHandler(defaultTutorialPipeline(config));
const queueName = 'tutorial-events';
const queue = createDomainEventsQueue(connection, queueName);
const worker = createDomainEventsWorker(db, new HandlerRegistry().register(handler), connection, queueName);
worker.on('failed', (job, err) => console.error('Tutorial event handler failed', job?.id, err));
const stopPoller = startOutboxPoller(db, queue, {
  names: [handler.event],
  onError: (err) => console.error('Tutorial outbox dispatch failed', err),
});

const health = process.env.WORKER_HEALTH_PORT
  ? createServer((req, res) => {
      if (req.url !== '/healthz') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    }).listen(Number(process.env.WORKER_HEALTH_PORT), '127.0.0.1')
  : null;
console.log('Tutorial worker started');

async function shutdown() {
  stopPoller();
  health?.close();
  await worker.close();
  await queue.close();
  await db.$disconnect();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
