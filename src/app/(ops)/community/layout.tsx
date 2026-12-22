import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

export const dynamic = 'force-dynamic';

/** Official dashboard only: the 404 is answered here, before loading.tsx starts streaming with a 200. */
export default function CommunityLayout({ children }: { children: ReactNode }) {
  if (process.env.TELEMETRY_ENABLED !== '1') notFound();
  return children;
}
