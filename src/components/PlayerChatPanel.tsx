import Link from 'next/link';
import { type PlayerChat, PLAYER_CHAT_SIZE } from '@/lib/chat';
import type { T } from '@/lib/i18n';
import { ChatLog } from './ChatLog';
import { EmptyState } from './EmptyState';
import { Panel } from './Panel';
import { segClass, segGroup } from './tab-class';

/** What a player wrote (public, team, whispers, commands), on their page: the Chat page's lines, without their name on each. */
export function PlayerChatPanel({ steamId, name, chat, online, ban, t }: {
  steamId: string; name: string; chat: PlayerChat; online: boolean;
  /** `?ban=` of the page, kept by the filters: the ban form stays open. */
  ban?: string; t: T;
}) {
  const href = (type: PlayerChat['type']) => {
    const q = new URLSearchParams({ ...(ban ? { ban } : {}), ...(type === 'all' ? {} : { chat: type }) });
    return `/players/${steamId}${q.size ? `?${q}` : ''}`;
  };
  const total = chat.types.find((k) => k.type === chat.type)?.count ?? 0;
  return (
    <Panel
      id="player-chat-title" title={t.playerChat.title} icon="chat" className="lg:col-span-2"
      aside={total > PLAYER_CHAT_SIZE ? (
        <>
          {t.playerChat.last(PLAYER_CHAT_SIZE, total)}{' '}
          <Link href={`/activity?kinds=CHAT,WHISPER,REPLY,COMMAND,MUTED&player=${steamId}`} className="font-bold text-text underline underline-offset-2">{t.playerChat.all}</Link>
        </>
      ) : t.playerChat.aside}
    >
      <ul className={`${segGroup} self-start`} aria-label={t.chat.type}>
        {chat.types.map(({ type, count }) => (
          <li key={type}>
            <Link href={href(type)} scroll={false} aria-current={chat.type === type ? 'true' : undefined} className={segClass(chat.type === type)}>
              {t.playerChat.types[type]} <span className="num ml-1.5 text-xs opacity-80">{t.num(count)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {chat.lines.length === 0 ? (
        <EmptyState title={t.chatLog.noneTitle} reason={t.playerChat.none} />
      ) : (
        <div role="group" aria-label={t.playerChat.of(name)} tabIndex={0} className="max-h-[32rem] overflow-y-auto">
          <ChatLog lines={chat.lines} newestFirst own online={new Set(online ? [steamId] : [])} replyHref={(id) => `/chat?to=${id}#reply`} t={t} />
        </div>
      )}
    </Panel>
  );
}
