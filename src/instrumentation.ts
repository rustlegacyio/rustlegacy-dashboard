// Next.js hook, run once when the server starts (never at build time, never in tests).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { startNightlyMaintenance } = await import('./lib/maintenance');
  startNightlyMaintenance();
  const { startAlerts } = await import('./lib/alerts');
  startAlerts();
  const { startSboxSampler } = await import('./lib/sbox-history');
  startSboxSampler();
  const { startDiscordStatus } = await import('./lib/discord-status');
  startDiscordStatus();
  const { startDiscordAlerts } = await import('./lib/discord-alerts');
  const { getDb } = await import('./lib/db/instance');
  startDiscordAlerts(getDb());
  const { startSiteFeed } = await import('./lib/site-feed');
  startSiteFeed();
  const { startCommunityReports } = await import('./lib/community-reports');
  startCommunityReports();
  const { startBannedCases } = await import('./lib/banned-cases');
  startBannedCases();
}
