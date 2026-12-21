import Link from 'next/link';
import { ChatInput } from '@/components/ChatInput';
import { ChatLog } from '@/components/ChatLog';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { segClass, segGroup } from '@/components/tab-class';
import { type ChatFilter, getChatView, parseChatFilter } from '@/lib/chat';
import { Icon } from '@/components/Icon';
import { currentRole } from '@/lib/auth/current-role';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { liveServers, parseScope, scopeEntries, scopeTargetLabel } from '@/lib/scope';
import { listServers } from '@/lib/servers';
import type { SearchParams } from '@/lib/screens/players-params';
import { STEAM_ID } from '@/lib/screens/views';
import { getTeams } from '@/lib/teams';

export const dynamic = 'force-dynamic';

const ORDERS = ['desc', 'asc'] as const;
// bot lines are on the Bots page
const FROMS: ChatFilter['from'][] = ['all', 'players', 'admin'];
const TYPES: ChatFilter['type'][] = ['all', 'public', 'private', 'actions'];

export default async function ChatPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const scope = parseScope(sp);
  const registry = listServers(getDb());
  const servers = liveServers(scope, registry);
  const order = sp.order === 'asc' ? 'asc' : 'desc';
  const to = typeof sp.to === 'string' && STEAM_ID.test(sp.to) ? sp.to : undefined;
  const admin = (await currentRole()) === 'admin';
  const filter = { ...parseChatFilter(sp), noWhispers: !admin };
  const t = await getT();
  const v = getChatView(getDb(), servers, Date.now(), t, filter);
  const href = (p: { order?: string; to?: string } & Partial<ChatFilter>) => {
    const f = { ...filter, ...p };
    const q = new URLSearchParams({
      ...Object.fromEntries(scopeEntries(scope)),
      ...((p.order ?? order) === 'asc' ? { order: 'asc' } : {}),
      ...(f.from !== 'all' ? { from: f.from } : {}),
      ...(f.type !== 'all' ? { type: f.type } : {}),
      ...(f.q ? { q: f.q } : {}),
      ...(p.to ? { to: p.to } : {}),
    });
    return `/chat${q.size ? `?${q}` : ''}`;
  };
  const target = to ? v.online.find((p) => p.steamId === to) : undefined;
  return (
    <>
      <PageHead title={t.screens['/chat']} icon="chat" />
      <Panel id="chat-title" title={t.chat.title} icon="chat" aside={t.chat.aside(v.lines.length, filter.from !== 'all' || filter.type !== 'all' || filter.q !== '')}>
        {admin ? <ChatInput key={to ?? ''} online={v.online} servers={servers} label={scopeTargetLabel(scope, registry, t)} lastPartner={v.lastPartner} prefill={target ? `/w ${target.name} ` : undefined} /> : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
          <ul className={segGroup} aria-label={t.chat.order}>
            {ORDERS.map((o) => (
              <li key={o}>
                <Link href={href({ order: o })} scroll={false} aria-current={order === o ? 'true' : undefined} className={segClass(order === o)}>
                  {t.chat.orders[o]}
                </Link>
              </li>
            ))}
          </ul>
          <ul className={segGroup} aria-label={t.chat.author}>
            {FROMS.map((o) => (
              <li key={o}>
                <Link href={href({ from: o })} scroll={false} aria-current={filter.from === o ? 'true' : undefined} className={segClass(filter.from === o)}>
                  {t.chat.froms[o]}
                </Link>
              </li>
            ))}
          </ul>
          <ul className={segGroup} aria-label={t.chat.type}>
            {TYPES.filter((o) => admin || o !== 'private').map((o) => (
              <li key={o}>
                <Link href={href({ type: o })} scroll={false} aria-current={filter.type === o ? 'true' : undefined} className={segClass(filter.type === o)}>
                  {t.chat.types[o]}
                </Link>
              </li>
            ))}
          </ul>
          <form method="get" action="/chat" role="search" aria-label={t.chat.search} className="relative min-w-0 flex-[1_1_14rem]">
            {Object.entries({
              ...Object.fromEntries(scopeEntries(scope)),
              ...(order === 'asc' ? { order: 'asc' } : {}),
              ...(filter.from !== 'all' ? { from: filter.from } : {}),
              ...(filter.type !== 'all' ? { type: filter.type } : {}),
            }).map(([k, val]) => <input key={k} type="hidden" name={k} value={val} />)}
            <label>
              <span className="sr-only">{t.chat.searchLabel}</span>
              <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                type="search" name="q" defaultValue={filter.q} maxLength={64} autoComplete="off" spellCheck={false}
                placeholder={t.chat.searchPlaceholder}
                className="min-h-10 w-full border border-muted bg-bar pl-9 pr-3 text-base text-text focus-visible:border-accent-bright focus-visible:outline-offset-0"
              />
            </label>
          </form>
        </div>
        <ChatLog
          lines={order === 'desc' ? [...v.lines].reverse() : v.lines}
          newestFirst={order === 'desc'}
          online={new Set(v.online.map((p) => p.steamId))}
          replyHref={(steamId) => `${href({ to: steamId })}#reply`}
          filtered={filter.from !== 'all' || filter.type !== 'all' || filter.q !== ''}
          teams={getTeams(getDb())}
          t={t}
        />
      </Panel>
    </>
  );
}
