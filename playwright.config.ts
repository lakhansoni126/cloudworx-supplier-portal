import { defineConfig, devices } from '@playwright/test';

// Starts the whole native stack (docs + api with in-memory Mongo + web) unless it is already running.
export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5173', viewport: { width: 1600, height: 900 }, trace: 'retain-on-failure', screenshot: 'only-on-failure', actionTimeout: 15_000 },
  projects: [{
    name: 'chromium',
    // software GL so the WebGL viewer renders on machines without a GPU (CI, VMs)
    use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 900 }, launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
  }],
  webServer: {
    command: 'npm run dev:all',
    url: 'http://localhost:4000/api/health',
    reuseExistingServer: true,
    timeout: 240_000,
  },
});
