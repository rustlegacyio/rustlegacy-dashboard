'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { T } from '@/lib/i18n';
import type { PickerServer } from '@/lib/live-data';
import type { Access } from '@/lib/queries/access';
import { REGIONS, regionLabel, type RegionCode } from '@/lib/regions';
import type { ServerInfo } from '@/lib/servers';
import { Icon } from './Icon';
import { useT } from './LangProvider';
import { PageHead } from './PageHead';
import { Panel } from './Panel';

export type AdminServer = PickerServer & { wipe: string | null; access: Access | null };

const control =
  'min-h-11 w-full border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';
const button =
  'key min-h-11 border border-line bg-bar px-4 text-sm font-bold text-text hover:border-muted disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';
const DOT: Record<PickerServer['state'], string> = { active: 'bg-good', stopped: 'bg-critical', unknown: 'border-2 border-muted' };


type Body = { action: 'create'; name: string; region: RegionCode | null }
  | { action: 'update'; id: number; name?: string; region?: RegionCode | null; archived?: boolean }
  | { action: 'rotate'; id: number };

async function send(body: Body, t: T): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; msg: string }> {
  try {
    const res = await fetch('/api/servers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return { ok: true, data: (await res.json()) as Record<string, unknown> };
    return { ok: false, msg: res.status === 400 ? t.admin.badValue : t.admin.refused };
  } catch {
    return { ok: false, msg: t.send.network };
  }
}

function RegionSelect({ id, label, value, onChange }: { id: string; label: string; value: RegionCode | null; onChange: (v: RegionCode | null) => void }) {
  const t = useT();
  return (
    <select id={id} aria-label={label} value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as RegionCode | null)} className={control}>
      {REGIONS.map((r) => <option key={r.code} value={r.code}>{t.regions[r.code]}</option>)}
      <option value="">{t.regions.none}</option>
    </select>
  );
}

/** Shown once after a creation or a new token: the two convars to paste into the server config. */
function TokenLines({ name, token, onClose }: { name: string; token: string; onClose: () => void }) {
  const text = `rl_dashboard_url ${window.location.origin}\nrl_dashboard_token ${token}`;
  const [copied, setCopied] = useState(false);
  const t = useT();
  return (
    <section aria-label={t.admin.tokenOf(name)} className="flex flex-col gap-3 border border-accent-bright bg-panel px-5 py-4">
      <p className="text-sm">
        <strong>{t.admin.tokenOf(name)}</strong>
        {t.admin.tokenHelp}
      </p>
      <pre className="num overflow-x-auto whitespace-pre bg-bar px-3 py-2 text-sm">{text}</pre>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className={button}
          onClick={() => navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))}
        >
          {copied ? t.admin.copied : t.admin.copy}
        </button>
        <button type="button" className={button} onClick={onClose}>{t.admin.done}</button>
      </div>
    </section>
  );
}

/** Admins and running bans from the server's last [Access] report: real Steam names and SteamIDs. */
function AccessLists({ access }: { access: Access | null }) {
  const t = useT();
  if (!access) return <p className="text-xs text-muted sm:col-span-full">{t.admin.accessNone}</p>;
  const who = (name: string | null, id: string) => (
    <>
      <strong className="font-bold">{name ?? id}</strong>
      {name ? <span className="num text-muted">{` · ${id}`}</span> : null}
    </>
  );
  return (
    <details className="sm:col-span-full">
      <summary className="cursor-pointer text-sm font-bold text-muted">{t.admin.access(access.admins.length, access.bans.length)}</summary>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <section aria-label={t.admin.admins}>
          <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{t.admin.admins}</h3>
          {access.admins.length ? (
            <ul className="text-sm">
              {access.admins.map((a) => (
                <li key={a.id} className="border-t border-line py-1.5 first:border-t-0">
                  {who(a.name, a.id)}
                  {a.owner ? <span className="text-muted">{` · ${t.admin.owner}`}</span> : null}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">{t.admin.noAdmins}</p>}
          <p className="mt-1 text-xs text-muted">{t.admin.ownerNote}</p>
        </section>
        <section aria-label={t.admin.bans}>
          <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{t.admin.bans}</h3>
          {access.bans.length ? (
            <ul className="text-sm">
              {access.bans.map((b) => (
                <li key={b.id} className="border-t border-line py-1.5 first:border-t-0">
                  {who(b.name, b.id)}
                  {b.reason ? <p>{b.reason}</p> : null}
                  <p className="num text-xs text-muted">
                    {[
                      b.at !== null ? t.admin.since(t.dateTime(b.at)) : null,
                      b.at !== null ? t.admin.lasting(t.duration((b.until - b.at) / 1000)) : null,
                      t.admin.until(t.dateTime(b.until)),
                      b.by ? t.admin.by(b.by) : null,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">{t.admin.noBans}</p>}
        </section>
      </div>
    </details>
  );
}

function ServerRow({ s, nowMs, onToken }: { s: AdminServer; nowMs: number; onToken: (name: string, token: string) => void }) {
  const router = useRouter();
  const t = useT();
  const [name, setName] = useState(s.name);
  const [region, setRegion] = useState(s.region);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(patch: { name?: string; region?: RegionCode | null; archived?: boolean }) {
    setBusy(true);
    setError(null);
    const r = await send({ action: 'update', id: s.id, ...patch }, t);
    setBusy(false);
    if (r.ok) return router.refresh();
    setError(r.msg);
    setName(s.name);
    setRegion(s.region);
  }

  async function rotate() {
    const warn = s.hasToken ? t.admin.rotateWarn(s.name) : t.admin.firstTokenWarn(s.name);
    if (!window.confirm(warn)) return;
    setBusy(true);
    setError(null);
    const r = await send({ action: 'rotate', id: s.id }, t);
    setBusy(false);
    if (!r.ok) return setError(r.msg);
    onToken(s.name, String(r.data.token));
    router.refresh();
  }

  const seen = s.lastSeen === null ? t.common.never : t.common.ago(t.duration(Math.max(0, nowMs - s.lastSeen) / 1000));
  return (
    <li className="grid gap-x-4 gap-y-2 border-t border-line py-3 first:border-t-0 sm:grid-cols-[8.5rem_minmax(0,1fr)_12rem] lg:grid-cols-[8.5rem_minmax(0,1fr)_12rem_auto] lg:items-center">
      <span className="num flex items-center gap-2 text-sm">
        <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 shrink-0 ${DOT[s.state]}`} />
        {`#${s.id} · ${t.states[s.state]}`}
      </span>
      <input
        aria-label={t.admin.nameOf(s.id)}
        className={control}
        value={name}
        maxLength={60}
        disabled={busy}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() !== s.name && save({ name })}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      <RegionSelect id={`region-${s.id}`} label={t.admin.regionOf(s.id)} value={region} onChange={(v) => { setRegion(v); void save({ region: v }); }} />
      <div className="flex flex-wrap gap-2 lg:justify-end">
        <button type="button" className={button} disabled={busy} onClick={rotate}>{t.admin.newToken}</button>
        <button type="button" className={button} disabled={busy} onClick={() => save({ archived: true })}>{t.admin.archive}</button>
      </div>
      <p className="num text-xs text-muted sm:col-span-full">
        {[
          s.slots !== null ? t.admin.players(`${s.players}/${s.slots}`) : t.admin.online(s.players),
          t.admin.source(s.hasToken ? t.admin.game : t.admin.agent),
          t.admin.lastData(seen),
          s.wipe,
        ].filter(Boolean).join(' · ')}
      </p>
      <AccessLists access={s.access} />
      {error ? <p role="alert" className="text-sm text-warn sm:col-span-full">{error}</p> : null}
    </li>
  );
}

function AddServer({ onCreated }: { onCreated: (name: string, token: string) => void }) {
  const router = useRouter();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [region, setRegion] = useState<RegionCode | null>('EU');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await send({ action: 'create', name, region }, t);
    setBusy(false);
    if (!r.ok) return setError(r.msg);
    onCreated(name.trim(), String(r.data.token));
    setOpen(false);
    setName('');
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" className={`${button} flex items-center gap-2`} onClick={() => setOpen(true)}>
        <Icon name="plus" /> {t.admin.add}
      </button>
    );
  }
  return (
    <form onSubmit={submit} className="grid w-full gap-3 bg-panel px-5 py-4 sm:grid-cols-[minmax(0,1fr)_12rem_auto_auto] sm:items-end">
      <div className="flex flex-col gap-1">
        <label htmlFor="new-name" className="text-sm font-bold text-muted">{t.admin.name}</label>
        <input id="new-name" className={control} value={name} maxLength={60} required autoFocus onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="new-region" className="text-sm font-bold text-muted">{t.admin.region}</label>
        <RegionSelect id="new-region" label={t.admin.serverRegion} value={region} onChange={setRegion} />
      </div>
      <button type="submit" className={button} disabled={busy || !name.trim()}>{t.admin.create}</button>
      <button type="button" className={button} onClick={() => setOpen(false)}>{t.admin.cancel}</button>
      {error ? <p role="alert" className="text-sm text-warn sm:col-span-full">{error}</p> : null}
    </form>
  );
}

/** Gestion: create servers (token shown once), rename, move between regions, re-key, archive and restore. */
export function ServersAdmin({ servers, archived, nowMs }: {
  servers: AdminServer[]; archived: ServerInfo[]; nowMs: number;
}) {
  const router = useRouter();
  const t = useT();
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const groups = [...REGIONS.map((r) => r.code as RegionCode | null), null]
    .map((region) => ({ region, list: servers.filter((s) => s.region === region) }))
    .filter((g) => g.list.length > 0);
  const regions = groups.filter((g) => g.region !== null).length;
  const showToken = (name: string, value: string) => setToken({ name, token: value });

  async function restore(id: number) {
    const r = await send({ action: 'update', id, archived: false }, t);
    if (r.ok) router.refresh();
    else setRestoreError(r.msg);
  }

  return (
    <>
      <PageHead
        title={t.screens['/servers']}
        icon="system"
        sub={`${t.admin.activeServers(servers.length)} · ${t.admin.regions(regions)}`}
      >
        <AddServer onCreated={showToken} />
      </PageHead>
      {token ? <TokenLines name={token.name} token={token.token} onClose={() => setToken(null)} /> : null}
      {groups.map((g) => (
        <Panel key={g.region ?? 'none'} id={`region-${g.region ?? 'none'}`} title={regionLabel(g.region, t)} aside={t.scope.servers(g.list.length)}>
          <ul>
            {g.list.map((s) => <ServerRow key={`${s.id}-${s.name}-${s.region}`} s={s} nowMs={nowMs} onToken={showToken} />)}
          </ul>
        </Panel>
      ))}
      {archived.length ? (
        <details className="bg-panel px-5 py-[18px]">
          <summary className="banner cursor-pointer text-base tracking-[0.14em]">{t.admin.archived(archived.length)}</summary>
          <ul className="mt-3">
            {archived.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 border-t border-line py-3 first:border-t-0">
                <span className="num text-sm text-muted">{`#${s.id}`}</span>
                <span>{s.name}</span>
                <button type="button" className={`${button} ml-auto`} onClick={() => restore(s.id)}>{t.admin.restore}</button>
              </li>
            ))}
          </ul>
          {restoreError ? <p role="alert" className="text-sm text-warn">{restoreError}</p> : null}
        </details>
      ) : null}
    </>
  );
}
