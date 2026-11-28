import type { Kpi } from '@/lib/live-data';
import { Icon, type IconName } from './Icon';
import { LiveValue } from './LiveValue';

export function KpiTile({ kpi, icon }: { kpi: Kpi; icon?: IconName }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-t-[3px] border-accent bg-panel px-5 py-4">
      <dt className="flex items-center gap-2 text-[13px] font-normal text-muted">
        {icon ? <Icon name={icon} size={14} /> : null}
        {kpi.label}
      </dt>
      <dd className="num text-[40px] font-semibold leading-[1.1]">{kpi.value === null ? '—' : <LiveValue value={kpi.value} />}</dd>
      <dd className="num text-xs text-muted">{kpi.value === null ? kpi.empty : (kpi.sub ?? ' ')}</dd>
    </div>
  );
}
