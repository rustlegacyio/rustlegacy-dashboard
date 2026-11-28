import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from './client';

let db: Db | null = null;

/** Lazy singleton on `$DATA_DIR/dashboard.db`; opened on first request, never at build time. */
export function getDb(): Db {
  if (!db) {
    const dir = process.env.DATA_DIR;
    if (!dir) throw new Error('DATA_DIR is not set');
    mkdirSync(dir, { recursive: true });
    db = openDb(join(dir, 'dashboard.db'));
  }
  return db;
}

/** Closes and forgets the singleton (tests, shutdown). */
export function resetDb(): void {
  db?.close();
  db = null;
}
