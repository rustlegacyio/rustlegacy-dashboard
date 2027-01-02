import Link from './HoverLink';
import { HEAT_STOPS, MAP_KINDS, type MapKind } from '@/lib/map/layers';
import type { T } from '@/lib/i18n';
import { Icon } from './Icon';
import { mapHref, type MapParams } from '@/lib/screens/map-params';
import type { MapView } from '@/lib/screens/map-view';

/** The canvas marker: the kind's icon on a tile of its colour. */
export function KindTile({ kind }: { kind: MapKind }) {
  const k = MAP_KINDS.find((m) => m.key === kind)!;
  return (
    <span aria-hidden="true" className="inline-flex h-[18px] w-[18px] flex-none items-center justify-center" style={{ background: `var(--map-${kind})`, color: 'var(--bar)' }}>
      <Icon name={k.icon} size={13} />
    </span>
  );
}

/**
 * Legend and layer switch in one: each kind is a link that shows or hides it (soft navigation, the map
 * keeps its zoom), with the count of displayed points. The last visible kind cannot be hidden.
 */
export function MapLayers({ view, params, t }: { view: MapView; params: MapParams; t: T }) {
  const counts = new Map(view.layers.map((l) => [l.kind, l.xy.length / 2]));
  const heat = view.heat;
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={t.map.layers} className="flex flex-col">
        {MAP_KINDS.map((k) => {
          const on = params.kinds.includes(k.key);
          const n = counts.get(k.key);
          const inHeat = heat?.kinds.includes(k.key) ?? false;
          const next = on ? params.kinds.filter((x) => x !== k.key) : MAP_KINDS.map((m) => m.key).filter((x) => x === k.key || params.kinds.includes(x));
          const body = (
            <>
              <span className={on ? '' : 'opacity-35'}>
                <KindTile kind={k.key} />
              </span>
              <span className={on ? 'text-text' : 'text-muted line-through decoration-muted/60'}>{t.map.kinds[k.key]}</span>
              <span className="num ml-auto text-sm text-muted">{!on ? t.map.hidden : inHeat ? t.map.heat : (n ?? 0)}</span>
            </>
          );
          const row = 'flex min-h-10 items-center gap-2.5 border-t border-line px-1 text-[15px] first:border-t-0';
          return (
            <li key={k.key}>
              {next.length ? (
                <Link
                  href={mapHref({ ...params, kinds: next })}
                  scroll={false}
                  title={on ? t.map.hide(t.map.kinds[k.key]) : t.map.show(t.map.kinds[k.key])}
                  className={`${row} hover:bg-bar`}
                >
                  {body}
                </Link>
              ) : (
                <span className={row} title={t.map.lastLayer}>{body}</span>
              )}
            </li>
          );
        })}
      </ul>
      {heat && heat.max > 0 ? (
        <div className="flex flex-col gap-1">
          <div aria-label={t.map.scale(heat.max)} role="img" className="flex flex-col gap-1">
            <div className="h-2.5 w-full border border-line" style={{ background: `linear-gradient(to right, transparent, ${HEAT_STOPS.map((s) => `var(${s.token}) ${s.t * 100}%`).join(', ')})` }} />
            <div className="num flex justify-between text-xs text-muted"><span>{t.map.calm}</span><span>{t.map.perCell(heat.max)}</span></div>
          </div>
          <p className="text-xs text-muted">{t.map.heatNote}</p>
        </div>
      ) : null}
    </div>
  );
}
