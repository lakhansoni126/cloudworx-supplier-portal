// Native dev mode: no Docker, no installed MongoDB. `npm run dev:mem`
import os from 'node:os';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

async function main() {
  const dbPath = process.env.MEM_PERSIST === '1' ? path.join(os.homedir(), 'work/scratch/cloudworx/mongo') : undefined;
  if (dbPath) mkdirSync(dbPath, { recursive: true });
  const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger', dbName: 'supplier_portal' }, instanceOpts: dbPath ? [{ dbPath }] : [{}] });
  process.env.MONGO_URL = rs.getUri('supplier_portal');
  process.env.FILES_DIR ??= './.data/files';
  process.env.SEED_ON_START ??= 'true';
  process.env.ENABLE_DEV_CLOCK ??= 'true';
  console.log(`[dev:mem] in-memory MongoDB replica set at ${process.env.MONGO_URL}`);
  const stop = () => void rs.stop().finally(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await import('./index.js');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
