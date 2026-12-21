import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { createApp } from './app';
import { clock } from './clock';
import { assertSafeConfig, config } from './config';
import { cols, connect, disconnect } from './db';
import { startWorker, stopWorker } from './jobs';
import { log } from './log';
import { runSeed } from './seed/run';
import { initSocket } from './socket';

async function main() {
  assertSafeConfig(config);
  await connect(config.mongoUrl);
  await mkdir(config.filesDir, { recursive: true });
  if (config.seedOnStart && (await cols.users.estimatedDocumentCount()) === 0) {
    log.info('empty database: seeding');
    await runSeed();
  }
  await clock.load();
  const http = createServer(createApp());
  initSocket(http);
  startWorker();
  await new Promise<void>((resolve) => http.listen(config.port, resolve));
  log.info(`API listening on :${config.port}`);
  const stop = async () => {
    stopWorker();
    http.close();
    await disconnect();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((e) => {
  log.error('fatal', e);
  process.exit(1);
});
