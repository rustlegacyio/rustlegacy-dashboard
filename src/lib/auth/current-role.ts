import { headers } from 'next/headers';
import { ROLE_HEADER, type Role } from './role';

/** The role src/proxy.ts gave this request; anything else (no proxy run) is the safer « viewer ». */
export async function currentRole(): Promise<Role> {
  return (await headers()).get(ROLE_HEADER) === 'admin' ? 'admin' : 'viewer';
}
