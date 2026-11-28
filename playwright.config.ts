import { defineConfig } from '@playwright/test';
import { E2E_BASE_URL } from './tests/e2e/env.ts';

// Optional: path to an already-installed Chromium (no `playwright install` needed).
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: E2E_BASE_URL,
    launchOptions: { executablePath, args: process.env.PW_NO_SANDBOX ? ['--no-sandbox'] : [] },
  },
  webServer: {
    // Production build, started from the standalone output as in the Docker image, on a throwaway
    // data directory. E2E_SKIP_BUILD=1 reuses the existing build.
    command: `${process.env.E2E_SKIP_BUILD ? '' : 'npm run build && '}node --import tsx tests/e2e/serve.ts`,
    url: `${E2E_BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
