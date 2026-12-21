import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext { mongoUrl: string }
}

let rs: MongoMemoryReplSet | undefined;

// One replica set for all test files; each file uses its own database.
export default async function setup(project: TestProject) {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  project.provide('mongoUrl', rs.getUri());
  return async () => {
    await rs?.stop();
  };
}
