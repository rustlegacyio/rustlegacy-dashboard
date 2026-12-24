import { Panel } from '@/components/Panel';
import { BoneChart, BoneKpi, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';
import { JOURNEY_DAYS } from '@/lib/screens/journey-view';

/** Shown the moment Journey is clicked, while the page is read. */
export default async function JourneyLoading() {
  const t = await getT();
  const j = t.journey;
  return (
    <PageSkeleton title={t.screens['/journey']} icon="join" sub={j.help(JOURNEY_DAYS)} t={t}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <BoneKpi label={j.perDay} icon="players" /><BoneKpi label={j.newPlayers} icon="join" /><BoneKpi label={j.weekKpi} icon="clock" /><BoneKpi label={j.failedKpi} icon="warn" />
      </div>
      <Panel id="journey-players" title={j.perDay} icon="players"><BoneChart h="h-[260px]" /></Panel>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Panel id="journey-first-day" title={j.firstDay} icon="clock"><BoneRows n={6} /></Panel>
        <Panel id="journey-gone" title={j.gone} icon="leave"><BoneRows n={6} /></Panel>
      </div>
      <Panel id="journey-deaths" title={j.deaths} icon="death"><BoneRows n={8} /></Panel>
      <Panel id="journey-days" title={j.days} icon="activity"><BoneRows n={8} /></Panel>
    </PageSkeleton>
  );
}
