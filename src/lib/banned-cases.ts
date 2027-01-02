import type { Db } from './db/client';
import { crossAlerts, envCrossRules } from './cross-signs';
import { dayAlerts, envDayRules } from './day-signs';
import { getDb } from './db/instance';
import { banFromDiscord } from './discord-alerts';
import { closeReportsAgainst } from './feedback';
import { flagSharedInstalls } from './installs';
import { canGameBan, type GameBan, getGameBans } from './game-bans';
import { refreshCases, reportChannel, reportSender } from './report-alerts';
import { refreshOpinions } from './report-opinion';
import { envWatchRules, runWatchRules, watchMessage } from './watch-rules';

/** Every ban from the whole game whose reason starts so was set by the anti-cheat (the server's, or the player's own game through the site). */
const ANTI_CHEAT = 'Anti-cheat:';
const EVERY_MS = 5 * 60_000;

/**
 * Closes the case of every player banned from the whole game, however the ban came (anti-cheat, an admin, the site): their reports
 * marked read. An anti-cheat ban also bans their linked Discord accounts, once (Charles, 21/12/2026).
 */
export async function closeBannedCases(
  db: Db, bans: Map<string, GameBan>, nowMs: number, discordBan: typeof banFromDiscord = banFromDiscord,
): Promise<{ reports: number; discord: number }> {
  const reports = closeReportsAgainst(db, [...bans.keys()], nowMs, { note: 'Banned from the whole game' });
  let discord = 0;
  for (const [steamId, b] of bans) if (b.reason?.startsWith(ANTI_CHEAT)) discord += await discordBan(db, steamId, b.reason);
  return { reports, discord };
}

/** Production wiring (instrumentation.ts): the official dashboard only, the one that reads and sets the list. */
export function startBannedCases(): boolean {
  const g = globalThis as { __rlBannedCases?: boolean };
  if (!process.env.DATA_DIR || !canGameBan() || g.__rlBannedCases) return false;
  g.__rlBannedCases = true;
  const tick = async () => {
    try {
      const bans = await getGameBans();
      if (!bans) return; // list unreadable: nothing closed rather than guessed
      const done = await closeBannedCases(getDb(), bans, Date.now());
      const shared = flagSharedInstalls(getDb(), bans, Date.now());
      if (shared) console.log(`bannis : ${shared} autres comptes signalés`);
      const url = process.env.REPORT_WEBHOOK_URL?.trim();
      const cross = envCrossRules();
      const daily = envDayRules();
      const more = [
        ...(cross ? [{ text: cross.text, found: crossAlerts(getDb(), cross, bans, Date.now()) }] : []),
        ...(daily ? [{ text: daily.text, found: dayAlerts(getDb(), daily, bans, Date.now()), again: daily.again }] : []),
      ];
      for (const a of runWatchRules(getDb(), envWatchRules(), bans, Date.now(), more)) {
        console.log(`à regarder : ${a.steamId}`);
        if (url) await reportSender(url)(watchMessage(getDb(), a, process.env.DASHBOARD_URL?.trim())).catch((e) => console.error('à regarder : alerte non envoyée', e instanceof Error ? e.message : e));
      }
      if (url) await refreshCases(getDb(), Date.now(), reportChannel(url), process.env.DASHBOARD_URL?.trim());
      else refreshOpinions(getDb(), Date.now());
      if (done.reports || done.discord) console.log(`bannis : ${done.reports} signalements lus, ${done.discord} bans Discord`);
    } catch (e) {
      console.error('bannis : passe en échec', e instanceof Error ? e.message : e);
    }
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, EVERY_MS).unref();
  return true;
}
