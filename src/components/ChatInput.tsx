'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ANNOUNCE_MAX_CHARS } from '@/lib/announce-shared';
import { helpLines, resolveChat, suggestions, type Partner } from '@/lib/chat-commands';
import { BusyLabel } from './BusyLabel';
import { useT } from './LangProvider';

type Status = { ok: boolean; lines: string[] } | null;

/**
 * The chat input of « Admin », as in the game: a line goes to everyone (the servers of the scope picked in the header, all when
 * « Tous les serveurs »), « /w Nom message » to one player online, « /r message » to the last whisper partner, « /help ».
 * Suggestions for the commands, the names after /w and after @: Up / Down pick one, Tab takes it (the first one when
 * none is picked), Enter or Space take a picked one, Escape hides them. Without suggestions Up / Down walk the lines
 * sent. `prefill`: text put in the field and focused (« Répondre » on a line).
 */
export function ChatInput({ online, servers, label, lastPartner, prefill }: {
  online: Partner[]; servers: number[]; label: string; lastPartner: Partner | null; prefill?: string;
}) {
  const router = useRouter();
  const t = useT();
  const [text, setText] = useState(prefill ?? '');
  const [selected, setSelected] = useState(-1);
  const [hidden, setHidden] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const history = useRef<string[]>([]);
  const historyAt = useRef(-1);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (prefill) input.current?.focus();
  }, [prefill]);

  const rows = hidden ? [] : suggestions(text, online.map((p) => p.name), t);
  const picks = rows.filter((r) => r.fill !== null);

  function fill(value: string) {
    setText(value.slice(0, ANNOUNCE_MAX_CHARS));
    setSelected(-1);
    setHidden(false);
    input.current?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (picks.length > 0) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const up = e.key === 'ArrowUp';
        setSelected(selected < 0 ? (up ? picks.length - 1 : 0) : (selected + (up ? -1 : 1) + picks.length) % picks.length);
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        fill((picks[selected] ?? picks[0]).fill as string);
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && selected >= 0 && picks[selected]) {
        e.preventDefault();
        fill(picks[selected].fill as string);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSelected(-1);
        setHidden(true);
        return;
      }
      if (e.key !== 'Shift') setSelected(-1);
      return;
    }
    const h = history.current;
    const cur = historyAt.current;
    const up = e.key === 'ArrowUp';
    if ((up || e.key === 'ArrowDown') && h.length > 0 && (up || cur >= 0)) {
      e.preventDefault();
      const next = up ? (cur < 0 ? h.length - 1 : Math.max(0, cur - 1)) : cur + 1 >= h.length ? -1 : cur + 1;
      historyAt.current = next;
      setText(next < 0 ? '' : h[next]);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    const action = resolveChat(text, online, lastPartner, t);
    if (history.current.at(-1) !== text) history.current.push(text);
    historyAt.current = -1;
    if (action.kind === 'help') return finish({ ok: true, lines: helpLines(t) });
    if (action.kind === 'error') return setStatus({ ok: false, lines: [action.message] });
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: action.text, servers, ...(action.kind === 'whisper' ? { to: action.to } : {}),
        }),
      });
      if (res.ok) {
        finish({ ok: true, lines: [action.kind === 'whisper' ? t.send.queuedWhisper(action.name) : t.send.queued] });
        router.refresh();
      } else {
        setStatus({ ok: false, lines: [res.status === 409 ? t.send.gone : t.send.refused] });
      }
    } catch {
      setStatus({ ok: false, lines: [t.send.network] });
    } finally {
      setBusy(false);
    }
  }

  function finish(s: Status) {
    // the field stays editable while a line is sent: keep what was typed meanwhile
    setText((cur) => (cur === text ? '' : cur));
    setSelected(-1);
    setHidden(false);
    setStatus(s);
  }

  const listId = 'chat-suggestions';
  return (
    <form data-admin id="reply" onSubmit={submit} className="flex flex-col gap-2">
      <label htmlFor="chat-text" className="sr-only">{t.send.asAdmin}</label>
      <div className="flex gap-2">
        <input
          ref={input} id="chat-text" value={text} maxLength={ANNOUNCE_MAX_CHARS} autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded={rows.length > 0} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={selected >= 0 ? `${listId}-${selected}` : undefined}
          placeholder={t.send.chatPlaceholder}
          onChange={(e) => {
            setText(e.target.value);
            setSelected(-1);
            setHidden(false);
            historyAt.current = -1;
          }}
          onKeyDown={onKeyDown}
          className="min-h-11 min-w-0 flex-1 border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
        />
        <button
          type="submit"
          disabled={busy || !text.trim()}
          className="key min-h-11 bg-accent-strong px-5 font-bold text-white disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
        >
          <BusyLabel busy={busy}>{t.send.send}</BusyLabel>
        </button>
      </div>
      {rows.length > 0 ? (
        <ul id={listId} role="listbox" aria-label={t.send.suggestions} className="flex flex-col border border-line bg-bar py-1">
          {rows.map((r, i) => {
            const pick = r.fill === null ? -1 : picks.indexOf(r);
            const active = pick >= 0 && pick === selected;
            return (
              <li
                key={`${r.label}-${i}`}
                id={pick >= 0 ? `${listId}-${pick}` : undefined}
                role="option"
                aria-selected={active}
                aria-disabled={r.fill === null}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => r.fill !== null && fill(r.fill)}
                className={`flex min-h-9 items-baseline gap-3 px-3 py-1 text-sm ${r.fill !== null ? 'cursor-pointer hover:bg-panel' : ''} ${active ? 'bg-panel shadow-[inset_3px_0_0_var(--accent)]' : ''}`}
              >
                <b className="text-text">{r.label}</b>
                {r.args ? <span className="text-muted">{r.args}</span> : null}
                {r.help ? <span className="ml-auto text-xs text-muted">{r.help}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div role="status" className={`text-sm ${status && !status.ok ? 'text-warn' : 'text-muted'}`}>
        {status
          ? status.lines.map((l) => <p key={l}>{l}</p>)
          : <p>{t.send.chatHint(`${text.length}/${ANNOUNCE_MAX_CHARS}`, label, lastPartner?.name ?? null)}</p>}
      </div>
    </form>
  );
}
