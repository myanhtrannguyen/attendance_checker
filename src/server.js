import { pathToFileURL } from 'node:url';
import { attachDatabasePool } from '@vercel/functions';
import Fastify from 'fastify';
import { buildApp, serverOptions } from './build-app.js';
import { loadConfig } from './config.js';
import { createPool, createStore } from './store.js';

const config = loadConfig();
const pool = createPool(config.database);
if (process.env.VERCEL === '1') attachDatabasePool(pool);
const app = Fastify(serverOptions());
await buildApp(app, config, createStore(pool), {
  ready: () => pool.query(`
    SELECT qr_resumed_at FROM attendance_sessions WHERE EXISTS (SELECT 1 FROM microsoft_qr_cycles) LIMIT 1
  `),
});
app.addHook('onClose', () => pool.end());

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      try {
        await app.close();
      } catch (error) {
        app.log.error({ code: error.code, name: error.name }, 'Shutdown failed');
        process.exitCode = 1;
      }
    });
  }
  await app.listen({ host: config.host, port: config.port });
}

export default async function handler(request, response) {
  await app.ready();
  app.routing(request, response);
}
