'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from './LangProvider';

/** Erases the player's linked Discord accounts (and their raid alerts), when the player asks for it. */
export function DiscordErase({ steamId }: { steamId: string }) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function erase() {
    if (!window.confirm(t.player.discordEraseConfirm)) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch('/api/players/erase-discord', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ steamId }),
      });
      if (!res.ok) throw new Error(String(res.status));
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span data-admin className="flex flex-none items-center gap-2">
      <button
        type="button" onClick={erase} disabled={busy}
        className="min-h-9 border border-muted px-3 text-[13px] font-bold text-text hover:bg-line disabled:opacity-50"
      >
        {t.player.discordErase}
      </button>
      {failed ? <span role="alert" className="text-xs text-critical">{t.feedback.failed}</span> : null}
    </span>
  );
}
