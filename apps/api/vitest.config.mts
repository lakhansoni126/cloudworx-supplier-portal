import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/globalSetup.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 60000,
    hookTimeout: 120000,
    pool: 'forks',
    env: { LOG_LEVEL: 'silent', JWT_SECRET: 'test-secret', ENABLE_DEV_CLOCK: 'true', APPROVAL_SLA_WORKING_DAYS: '2' },
  },
});
