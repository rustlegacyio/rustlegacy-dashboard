import Database from 'better-sqlite3';
import { migrate } from './migrate';
import { searchKey } from '../search-key';

export type Db = import('better-sqlite3').Database;
export { migrate };

export function openDb(file: string): Db {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // search_key(text): the loose form of search-key.ts, so a SQL search ignores case, accents, spaces and dashes
  db.function('search_key', { deterministic: true }, (v: unknown) => searchKey(typeof v === 'string' ? v : v == null ? '' : String(v)));
  migrate(db);
  return db;
}
