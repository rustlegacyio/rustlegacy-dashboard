'use client';

import Link from './HoverLink';
import { useState } from 'react';
import type { ServerRoles } from '@/lib/bans';
import { type Role, steamIdIn } from '@/lib/moderation-shared';
import type { AccessAdmin } from '@/lib/queries/access';
import { control, keyButton, smallButton, type Status, useModeration } from './BanForm';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';
import { isBlankName } from '@/lib/player-name';

/**
 * Admins and moderators of each server, as it last reported them, with « Remove » and a form to give a role. A server whose
 * build does not know the moderator role (no `moderators` in its [Access]) is read-only: admins only, nothing to change.
 */
export function RolesPanel({ servers }: { servers: ServerRoles[] }) {
  const t = useT();
  const r = t.roles;
  const [status, setStatus] = useState<Status>(null);
  const { send, busy, spins } = useModeration();

  async function order(server: number, steamId: string, role: Role, question: string): Promise<boolean> {
    if (!window.confirm(question)) return false;
    setStatus(null);
    const res = await send({ action: 'role', server, steamId, role }, role === 'none' ? `${server}:${steamId}` : `give:${server}`);
    setStatus(res.status === 200 ? { ok: true, msg: r.sent } : { ok: false, msg: res.status === 409 ? r.refused : res.status === 0 ? t.send.network : t.send.refused });
    return res.status === 200;
  }

  return (
    <div className="flex flex-col gap-3">
      <p role="status" className={`text-sm ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>{status?.msg ?? r.hint}</p>
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]">
        {servers.map((s) => (
          <section key={s.server} aria-labelledby={`roles-${s.server}`} className="flex min-w-0 flex-col gap-2 border border-line bg-bar px-4 py-3">
            <h3 id={`roles-${s.server}`} className="truncate font-bold" title={s.name}>{s.name}</h3>
            {!s.reported ? <p className="text-sm text-muted">{r.notReported}</p>
              : s.needAgent ? <p className="text-sm text-warn">{r.needAgent}</p>
              : !s.writable ? <p className="text-sm text-warn">{r.readOnly}</p> : null}
            {s.owners.length ? <People title={r.owners} people={s.owners} hint={r.ownersHint} /> : null}
            <People
              title={r.names.admin} people={s.admins}
              remove={s.writable ? (p) => void order(s.server, p.id, 'none', r.confirmRemove(isBlankName(p.name) ? p.id : p.name!, r.names.admin, s.name)) : undefined} busy={busy} spins={(id) => spins(`${s.server}:${id}`)}
            />
            {s.writable || s.moderators.length ? (
              <People
                title={r.names.moderator} people={s.moderators}
                remove={s.writable ? (p) => void order(s.server, p.id, 'none', r.confirmRemove(isBlankName(p.name) ? p.id : p.name!, r.names.moderator, s.name)) : undefined} busy={busy} spins={(id) => spins(`${s.server}:${id}`)}
              />
            ) : null}
            {s.pending.length ? (
              <ul className="text-xs text-muted">
                {s.pending.map((p) => <li key={`${p.steamId}-${p.createdAt}`} className="num">{p.steamId} → {r.names[p.role]} · {r.pending}</li>)}
              </ul>
            ) : null}
            {s.writable ? <Give server={s.server} busy={busy} spins={spins(`give:${s.server}`)} onGive={(id, role) => order(s.server, id, role, r.confirmGive(id, r.names[role], s.name))} /> : null}
          </section>
        ))}
      </div>
    </div>
  );
}

function People({ title, people, hint, remove, busy = false, spins }: {
  title: string; people: AccessAdmin[]; hint?: string; remove?: (p: AccessAdmin) => void; busy?: boolean; spins?: (steamId: string) => boolean;
}) {
  const t = useT();
  return (
    <div>
      <h4 className="text-sm font-bold text-muted">{title} <span className="num font-normal">({people.length})</span></h4>
      {hint && people.length ? <p className="text-xs text-muted">{hint}</p> : null}
      {people.length ? (
        <ul>
          {people.map((p) => (
            <li key={p.id} className="flex min-h-10 flex-wrap items-center gap-x-3 border-t border-line">
              <Link href={`/players/${p.id}`} className="font-bold underline decoration-line underline-offset-2 hover:decoration-text">{isBlankName(p.name) ? p.id : p.name}</Link>
              <span className="num text-xs text-muted">{p.id}</span>
              {remove ? <button type="button" disabled={busy} className={`${smallButton} ml-auto`} onClick={() => remove(p)}><BusyLabel busy={spins?.(p.id) ?? false}>{t.roles.remove}</BusyLabel></button> : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">{t.roles.nobody}</p>}
    </div>
  );
}

function Give({ server, busy, spins, onGive }: { server: number; busy: boolean; spins: boolean; onGive: (steamId: string, role: Role) => Promise<boolean> }) {
  const t = useT();
  const r = t.roles;
  const [typed, setTyped] = useState('');
  const [role, setRole] = useState<Role>('moderator');
  const steamId = steamIdIn(typed);
  const bad = typed.trim() !== '' && !steamId;
  return (
    <form
      className="flex flex-col gap-2 border-t border-line pt-2"
      onSubmit={async (e) => { e.preventDefault(); if (steamId && (await onGive(steamId, role))) setTyped(''); }}
    >
      <label htmlFor={`give-${server}`} className="text-sm font-bold text-muted">{r.steamId}</label>
      <input id={`give-${server}`} className={control} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" aria-invalid={bad} />
      {bad ? <p className="text-sm text-warn">{t.bans.badSteamId}</p> : null}
      <div className="flex gap-2">
        <select aria-label={r.role} className={control} value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="moderator">{r.names.moderator}</option>
          <option value="admin">{r.names.admin}</option>
        </select>
        <button type="submit" disabled={busy || !steamId} className={keyButton}><BusyLabel busy={spins}>{r.give}</BusyLabel></button>
      </div>
    </form>
  );
}
