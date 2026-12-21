'use client';

import { createContext, type ReactNode, use } from 'react';
import { serverLabel } from '@/lib/server-label';

const NamesContext = createContext<Record<number, string>>({});

/** Gives every page the servers' names, as players see them in the game: staff know the servers by name, never by number. */
export function ServerNamesProvider({ names, children }: { names: Record<number, string>; children: ReactNode }) {
  return <NamesContext value={names}>{children}</NamesContext>;
}

/** The name of a server, for client components (confirmations, lists); its number only when it has none. */
export function useServerName(): (id: number) => string {
  const names = use(NamesContext);
  return (id) => serverLabel(names, id);
}

/** A server's name where a page shows where a line came from, also inside server components. */
export function ServerName({ id }: { id: number }) {
  return <>{useServerName()(id)}</>;
}
