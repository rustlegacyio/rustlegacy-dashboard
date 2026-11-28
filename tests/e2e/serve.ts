// Starts the production (standalone) server for the e2e run, on a throwaway data directory seeded
// with the demo data, with throwaway secrets. Run by Playwright's `webServer` (see playwright.config.ts).
// Playwright starts its webServer before any globalSetup, so the preparation lives here.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../../src/lib/db/client.ts';
import { seedDemo } from '../../src/lib/demo/seed.ts';
import { E2E_INGEST_TOKEN, E2E_PORT } from './env.ts';

const dir = mkdtempSync(join(tmpdir(), 'rl-e2e-'));
// RL_E2E_EMPTY=1 leaves the database empty (empty-state checks).
const db = openDb(join(dir, 'dashboard.db'));
if (!process.env.RL_E2E_EMPTY) seedDemo(db, Date.now());
db.close();

const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(E2E_PORT),
    HOSTNAME: '127.0.0.1',
    DATA_DIR: dir,
    INGEST_TOKEN: E2E_INGEST_TOKEN,
  },
});

const cleanup = () => rmSync(dir, { recursive: true, force: true });
const stop = () => server.kill('SIGTERM');
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
server.on('exit', (code) => {
  cleanup();
  process.exit(code ?? 0);
});
