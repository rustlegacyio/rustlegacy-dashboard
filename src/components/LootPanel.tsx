import type { ReactNode } from 'react';
import type { T } from '@/lib/i18n';
import { type Box, type Clue, type How, type Items, LOOT_DAYS, type LootStory, type Visit, type Who } from '@/lib/loot-story';
import { serverLabel } from '@/lib/server-label';
import { EmptyState } from './EmptyState';
import { Icon } from './Icon';
import { Owner } from './OwnedText';
import { Panel } from './Panel';

type Names = Record<string, string>;
const CHIP: Record<How, string> = { wall: 'kill', unknown: 'death', raid: 'build', before: 'build', stoodOpen: 'build', lived: 'team', outside: 'build', open: 'join', body: 'other', ground: 'other' };
const GROUPS = { box: ['wall', 'unknown', 'raid', 'before', 'stoodOpen', 'lived', 'outside'], body: ['body'], ground: ['ground'], open: ['open'] } satisfies Record<string, How[]>;
type Group = keyof typeof GROUPS;
/** Shown before « n earlier ». */
const SHOWN = 8, ITEMS = 9;
/** What a player raids for comes before the wood and the stones. */
const PRIZE = /^(?:M4|MP5A4|P250|9mm Pistol|Shotgun|Pipe Shotgun|Bolt Action|Revolver|HandCannon|C4|Explosive|F1 Grenade|Supply Signal|Kevlar|Rad Suit|Research Kit|Silencer|Holo|Laser|Flashlight Mod|\dx Scope|Gunpowder|Low Quality|Metal Fragments|Sulfur$)|Blueprint$| BP$/;
const ranked = (i: Items) => [...i.list.filter((x) => PRIZE.test(x.name)), ...i.list.filter((x) => !PRIZE.test(x.name))];

const summary = 'cursor-pointer text-sm font-bold text-muted hover:text-text';

function ItemList({ items, limit = Infinity, t }: { items: Items; limit?: number; t: T }) {
  const all = ranked(items);
  const left = Math.max(0, all.length - limit) + items.more;
  if (!all.length) return <span className="text-muted">{t.loot.nothing}</span>;
  return (
    <>
      {all.slice(0, limit).map((i, k) => <span key={i.name}>{k ? ', ' : ''}{i.name} <span className="num text-xs text-muted">×{t.num(i.n)}</span></span>)}
      {left ? <span className="text-muted"> {t.loot.items(left)}</span> : null}
    </>
  );
}

function Someone({ id, who, names, t }: { id: string | null; who: Who; names: Names; t: T }) {
  if (who === 'self') return <b>{t.loot.they}</b>;
  if (!id) return <>{t.loot.someone}</>;
  return <><Owner id={id} names={names} />{who === 'team' ? <span className="text-muted" title={t.loot.teammateHint}> ({t.loot.teammate})</span> : null}</>;
}

function ClueText({ c, v, names, t }: { c: Clue; v: Visit; names: Names; t: T }) {
  const l = t.loot.clue;
  if (c.kind === 'home') return <>{l.home}</>;
  if (c.kind === 'outside') return <>{l.outside}</>;
  if (c.kind === 'way') return <>{l.way(c.ways, c.decaying)}</>;
  if (c.kind === 'uses') return <><b>{t.loot.they}</b> {l.uses(c.visits)}</>;
  const before = v.ts - c.ts;
  if (c.kind === 'wall') return <><b>{t.loot.they}</b> {l.wall(c.piece)} <Owner id={c.owner} names={names} />, {t.loot.when(before)}.</>;
  if (c.kind === 'wasOpen') return <><Owner id={c.owner} names={names} /> {l.wasOpen(before)}.</>;
  if (c.kind === 'killed') {
    const body = v.how === 'body';
    if (!c.by) return <>{(body ? l.diedBody : l.died)(before)}.</>;
    return <><Someone id={c.by} who={c.who} names={names} t={t} /> {(body ? l.killedBody : l.killed)(before, c.asleep)}.</>;
  }
  if (c.kind === 'before') return <><Owner id={c.by} names={names} /> {l.before(before, c.players)}.</>;
  return <><Someone id={c.by} who={c.who} names={names} t={t} /> {l.raid(before, c.piece)}.</>;
}

const total = (boxes: Box[], key: 'took' | 'stored'): Items => {
  const by = new Map<string, number>();
  for (const i of boxes.flatMap((b) => b[key].list)) by.set(i.name, (by.get(i.name) ?? 0) + i.n);
  return { list: [...by].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n), more: boxes.reduce((n, b) => n + b[key].more, 0) };
};

/** « 3 boxes of Bob and Al with Cid (teammate) » */
function What({ v, names, t }: { v: Visit; names: Names; t: T }) {
  const l = t.loot;
  const owners = [...new Set(v.boxes.map((b) => b.owner))];
  const kinds = [...new Set(v.boxes.map((b) => b.what))];
  const list = (ids: string[]): ReactNode => ids.slice(0, 3).map((id, i) => <span key={id}>{i ? (i === Math.min(ids.length, 3) - 1 && ids.length <= 3 ? ` ${l.and} ` : ', ') : ''}<Owner id={id} names={names} /></span>);
  return (
    <span className="font-bold">
      {v.boxes.length > 1 && v.how !== 'body' && v.how !== 'ground' ? l.boxes(v.boxes.length) : kinds.slice(0, 3).join(', ')} {l.of} {list(owners)}
      {owners.length > 3 ? ` ${l.and} ${l.others(owners.length - 3)}` : null}
      {v.with.length ? <span className="font-normal text-muted"> {l.with} {list(v.with)}{v.with.length > 3 ? ` ${l.and} ${l.others(v.with.length - 3)}` : null} ({l.teammates(v.with.length)})</span> : null}
    </span>
  );
}

function VisitRow({ v, names, servers, t }: { v: Visit; names: Names; servers: Record<number, string>; t: T }) {
  const l = t.loot;
  const took = total(v.boxes, 'took'), stored = total(v.boxes, 'stored');
  const how = v.how === 'open' ? [...new Set(v.boxes.map((b) => (b.relation === 'friend' ? l.open.friend : l.open.team)))].join(' ') : v.how === 'unknown' ? l.unknown : null;
  const label = 'inline-block w-[3.6rem] flex-none text-xs text-muted';
  return (
    <li className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-2.5">
      <time dateTime={new Date(v.ts).toISOString()} className="num w-[6.6rem] flex-none text-xs text-muted">{t.shortDateTime(v.ts)}</time>
      <span className={`chip chip-${CHIP[v.how]} w-[6.6rem]! flex-none`}>{l.how[v.how]}</span>
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1 break-words text-sm">
        <p><What v={v} names={names} t={t} /> <span className="num ml-1 text-xs text-muted">{serverLabel(servers, v.server)}{v.place ? ` · ${v.place.x} ${v.place.y}` : ''}</span></p>
        {how || v.clues.length ? (
          <div className="flex gap-1.5">
            <span className={label}>{l.got}</span>
            <div className="min-w-0 flex-1">
              {how ? <p>{how}</p> : null}
              {v.clues.map((c) => <p key={c.kind}><ClueText c={c} v={v} names={names} t={t} /></p>)}
            </div>
          </div>
        ) : null}
        <p className="flex gap-1.5"><span className={label}>{l.took}</span><span className="min-w-0 flex-1"><ItemList items={took} limit={ITEMS} t={t} /></span></p>
        {stored.list.length ? <p className="flex gap-1.5"><span className={label}>{l.stored}</span><span className="min-w-0 flex-1"><ItemList items={stored} limit={ITEMS} t={t} /></span></p> : null}
        {v.boxes.length > 1 || took.list.length > ITEMS || stored.list.length > ITEMS ? (
          <details>
            <summary className={summary}>{v.boxes.length > 1 ? l.boxByBox : l.allItems}</summary>
            <ul className="mt-1 flex flex-col gap-1.5 border-l-2 border-line pl-3">
              {v.boxes.map((b, i) => (
                <li key={`${b.ts}-${i}`}>
                  <span className="num text-xs text-muted">{t.clock(b.ts)}</span> {b.what} {l.of} <Owner id={b.owner} names={names} />
                  <span className="block"><span className="text-xs text-muted">{l.took}</span> <ItemList items={b.took} t={t} /></span>
                  {b.stored.list.length ? <span className="block"><span className="text-xs text-muted">{l.stored}</span> <ItemList items={b.stored} t={t} /></span> : null}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </li>
  );
}

function VisitList({ visits, label, ...rest }: { visits: Visit[]; label: string; names: Names; servers: Record<number, string>; t: T }) {
  // no position in the key: a new visit on top would close the details being read below it
  const same = new Map<string, number>();
  const rows = visits.map((v) => {
    const at = `${v.server}-${v.ts}`;
    const n = same.get(at) ?? 0;
    same.set(at, n + 1);
    return <VisitRow key={`${at}-${n}`} v={v} {...rest} />;
  });
  return (
    <>
      <ol aria-label={label}>{rows.slice(0, SHOWN)}</ol>
      {visits.length > SHOWN ? (
        <details className="border-t border-line pt-2">
          <summary className={summary}>{rest.t.loot.earlier(visits.length - SHOWN)}</summary>
          <ol aria-label={label}>{rows.slice(SHOWN)}</ol>
        </details>
      ) : null}
    </>
  );
}

/** What this player took from others, visit by visit, and how each box was open to them: a log, apart from the reports. */
export function LootPanel({ story, names, servers, t }: { story: LootStory; names: Names; servers: Record<number, string>; t: T }) {
  const l = t.loot;
  const groups = (Object.keys(GROUPS) as Group[]).map((key) => ({ key, visits: story.visits.filter((v) => (GROUPS[key] as How[]).includes(v.how)) })).filter((g) => g.visits.length);
  const theirs = groups.find((g) => g.key === 'box')?.visits ?? [];
  const { wall = 0, unknown = 0 } = story.counts;
  return (
    <Panel id="loot-title" title={l.title} icon="loot" aside={l.aside(LOOT_DAYS)} className="lg:col-span-2">
      {groups.length === 0 ? <EmptyState title={l.noneTitle} reason={l.none} /> : (
        <>
          <p className={`flex items-baseline gap-2 text-base font-bold ${wall ? 'text-warn' : unknown ? '' : 'text-good'}`}>
            <Icon name={wall || unknown ? 'warn' : 'check'} size={14} className="flex-none self-center" />
            <span>{wall ? l.summary.wall(wall) : unknown ? l.summary.unknown(unknown, theirs.length) : l.summary.fine(theirs.length)}</span>
          </p>
          {groups.map((g) => {
            const head = (
              <>
                <span className="font-bold">{l.groups[g.key]}</span> <span className="num text-sm text-muted">{l.visits(g.visits.length)}</span>
                <span className="block text-sm font-normal text-muted">{l.groupHints[g.key]}</span>
              </>
            );
            // suspicious ones first, then as they come: newest first
            const visits = [...g.visits.filter((v) => v.how === 'wall'), ...g.visits.filter((v) => v.how !== 'wall')];
            return (
              <details key={g.key} open={g.key === 'box'} className="border-t border-line pt-2">
                <summary className="cursor-pointer list-item pb-1.5 text-base">{head}</summary>
                {g.key === 'box' && unknown ? <p className="pb-2 text-sm text-muted">{l.unknownHint}</p> : null}
                <VisitList visits={visits} label={l.groups[g.key]} names={names} servers={servers} t={t} />
              </details>
            );
          })}
          {story.cut ? <p className="text-sm text-muted">{l.cut(story.cut)}</p> : null}
        </>
      )}
    </Panel>
  );
}
