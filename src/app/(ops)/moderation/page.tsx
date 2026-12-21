import { BanForm, control } from '@/components/BanForm';
import { BansList } from '@/components/BansList';
import { LetInPanel } from '@/components/LetInPanel';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { RolesPanel } from '@/components/RolesPanel';
import { SuspectsList } from '@/components/Suspicion';
import { listAllBans, serverRoles } from '@/lib/bans';
import { currentRole } from '@/lib/auth/current-role';
import { getDb } from '@/lib/db/instance';
import { canGameBan, getGameBans } from '@/lib/game-bans';
import { getT } from '@/lib/i18n/server';
import { getLetInList } from '@/lib/limited-ok';
import { playerModeration } from '@/lib/moderation';
import { steamIdIn } from '@/lib/moderation-shared';
import { playerNames } from '@/lib/queries/players';
import { getSuspects } from '@/lib/screens/views';
import { getTeams } from '@/lib/teams';

export const dynamic = 'force-dynamic';

/**
 * Every ban of both kinds (whole game, each server) in one list, a ban by SteamID for someone not seen here (`?ban=`, a GET that
 * only opens the form), and the roles of each server. Every change is a click and a confirmation, through /api/moderation.
 */
export default async function ModerationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const db = getDb();
  const nowMs = Date.now();
  const official = canGameBan();
  const [t, game] = await Promise.all([getT(), official ? getGameBans(nowMs) : null]);
  const admin = (await currentRole()) === 'admin';
  // the evidence of a ban may be a whisper or a log line: a moderator reads only a report's
  const rows = listAllBans(db, game ?? undefined, nowMs).map((r) => admin || !r.game || r.game.evidenceHref?.startsWith('/feedback') ? r
    : { ...r, game: { ...r.game, evidence: null, evidenceHref: null } });
  const typed = typeof sp.ban === 'string' ? sp.ban : '';
  const steamId = typed ? steamIdIn(typed) : null;
  const states = playerModeration(db, steamId ?? '0', nowMs);
  const ready = states.filter((s) => !s.blocker);
  const b = t.bans;
  const suspects = getSuspects(db, nowMs, new Set(rows.map((r) => r.steamId)));
  return (
    <>
      <PageHead title={t.screens['/moderation']} icon="admin" />
      <Panel id="bans-title" title={b.listTitle} icon="admin" aside={b.count(rows.length)}>
        {game === undefined ? <p className="text-sm text-warn">{t.mod.gameBanUnknown}</p> : null}
        <form data-admin action="/moderation" method="get" className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1 md:max-w-md">
            <label htmlFor="ban-id" className="text-sm font-bold text-muted">{b.banId}</label>
            <input id="ban-id" name="ban" className={control} defaultValue={typed} autoComplete="off" aria-invalid={typed !== '' && !steamId} />
          </div>
          <button type="submit" className="min-h-11 border border-muted px-4 text-sm font-bold text-text hover:bg-line active:brightness-85">{b.banIdGo}</button>
          {typed && !steamId ? <p className="basis-full text-sm text-warn">{b.badSteamId}</p> : null}
        </form>
        {steamId ? (
          <BanForm
            steamId={steamId} name={playerNames(db, [steamId]).get(steamId) ?? null} evidence={null} canGameBan={official}
            defaultServer={null} servers={ready.map((s) => ({ server: s.server, name: s.name, online: s.online }))}
          />
        ) : null}
        <BansList rows={rows} ready={ready.map((s) => s.server)} canGameBan={official} teams={getTeams(db)} />
      </Panel>
      {suspects ? (
        <Panel id="suspects-title" title={t.suspicion.title} icon="warn" aside={t.suspicion.aside}>
          <SuspectsList rows={suspects} t={t} />
        </Panel>
      ) : null}
      {official && admin ? (
        <Panel id="letin-title" title={t.mod.letInTitle} icon="join">
          <LetInPanel rows={await letInRows(db)} />
        </Panel>
      ) : null}
      {admin ? (
        <Panel id="roles-title" title={t.roles.title} icon="players">
          <RolesPanel servers={serverRoles(db, nowMs)} />
        </Panel>
      ) : null}
    </>
  );
}

/** The let-in list with the names seen here; undefined when rustlegacy.io did not answer. */
async function letInRows(db: ReturnType<typeof getDb>) {
  const ids = await getLetInList();
  if (!ids) return undefined;
  const names = playerNames(db, ids);
  return ids.map((steamId) => ({ steamId, name: names.get(steamId) ?? null }));
}
