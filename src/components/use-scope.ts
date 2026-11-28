'use client';

import { useSearchParams } from 'next/navigation';
import { parseScope, type Scope } from '@/lib/scope';

/** The scope kept in the URL (?server=N or ?region=CODE). */
export function useScope(): Scope {
  const sp = useSearchParams();
  return parseScope({ server: sp.get('server') ?? undefined, region: sp.get('region') ?? undefined });
}
