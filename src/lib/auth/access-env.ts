// Server only (node:fs): kept out of role.ts, which the screen tabs (client) import too.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccessEnv } from './role';

const ACCESS_KEYS = ['ACCESS_TEAM', 'ACCESS_AUD', 'DASHBOARD_ADMINS'] as const;

/** `KEY=value` lines; anything else is ignored. */
export function parseSettings(text: string): AccessEnv {
  const out: AccessEnv = {};
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf('=');
    const key = line.slice(0, at).trim() as (typeof ACCESS_KEYS)[number];
    if (at > 0 && ACCESS_KEYS.includes(key)) out[key] = line.slice(at + 1).trim();
  }
  return out;
}

let fileEnv: AccessEnv | null = null;
/** The environment, or else DATA_DIR/access.env (read once: restart after changing it), like anticheat-rules.txt. */
export function accessEnv(): AccessEnv {
  if (ACCESS_KEYS.some((k) => process.env[k])) return Object.fromEntries(ACCESS_KEYS.map((k) => [k, process.env[k]]));
  if (!fileEnv) {
    try {
      fileEnv = parseSettings(readFileSync(join(process.env.DATA_DIR ?? '', 'access.env'), 'utf8'));
    } catch {
      fileEnv = {};
    }
  }
  return fileEnv;
}
