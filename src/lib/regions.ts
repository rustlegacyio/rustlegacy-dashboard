// No Node imports here: the scope helpers use this module in the browser.
import type { T } from './i18n';

/** Display order of the regions; « Sans région » (null) always comes last. */
export const REGIONS = [{ code: 'EU' }, { code: 'NA' }, { code: 'SA' }, { code: 'ASIA' }, { code: 'OCE' }] as const;
export type RegionCode = (typeof REGIONS)[number]['code'];

export function isRegion(v: unknown): v is RegionCode {
  return REGIONS.some((r) => r.code === v);
}

export function regionLabel(code: RegionCode | null, t: T): string {
  return t.regions[code ?? 'none'];
}
