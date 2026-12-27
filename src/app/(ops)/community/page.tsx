import { CommunityList } from '@/components/CommunityList';
import { CommunityReports } from '@/components/CommunityReports';
import { CommunityChart } from '@/components/MachineCharts';
import { PageHead } from '@/components/PageHead';
import { communitySources } from '@/lib/community-reports';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { getCommunityView } from '@/lib/screens/community-view';

export const dynamic = 'force-dynamic';

const WEEK = 7 * 86_400_000;

/** Community (official dashboard only): servers and lobbies seen through their telemetry, our official servers apart. */
export default async function CommunityPage() {
  const nowMs = Date.now();
  const t = await getT();
  const v = getCommunityView(getDb(), nowMs - WEEK, nowMs);
  return (
    <>
      <PageHead title={t.screens['/community']} icon="agent" sub={t.community.help}>
        <p className="num text-sm text-muted">{`${t.community.all} · ${t.community.total(v.totals.all.servers, v.totals.all.players)}`}</p>
      </PageHead>
      {v.curve.length ? <CommunityChart rows={v.curve.map((p) => ({ ts: p.ts, v: [p.official, p.dedicated, p.lobbies] }))} /> : null}
      <CommunityList id="community-official" title={t.community.official} note={t.community.officialNote} list={v.official} total={v.totals.official} nowMs={nowMs} t={t} />
      <CommunityList id="community-dedicated" title={t.community.dedicated} list={v.dedicated} total={v.totals.dedicated} nowMs={nowMs} t={t} />
      <CommunityReports list={communitySources(getDb(), nowMs)} nowMs={nowMs} t={t} />
      <CommunityList id="community-lobbies" title={t.community.lobbies} list={v.lobbies} total={v.totals.lobbies} nowMs={nowMs} t={t} />
    </>
  );
}
