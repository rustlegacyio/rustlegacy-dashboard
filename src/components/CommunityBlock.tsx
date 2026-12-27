'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from './LangProvider';

/** Hides a community server that lies (what it sent is erased, the rest ignored), or accepts it again. */
export function CommunityBlock({ server, name, blocked }: { server: string; name: string; blocked: boolean }) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function send() {
    if (!blocked && !window.confirm(t.community.declared.confirm(name))) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch('/api/community', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ server, blocked: !blocked }) });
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
      {failed ? <span role="alert" className="text-xs text-critical">{t.feedback.failed}</span> : null}
      <button type="button" onClick={send} disabled={busy} className="min-h-9 border border-muted px-3 text-[13px] font-bold text-text hover:bg-line disabled:opacity-50">
        {blocked ? t.community.declared.unblock : t.community.declared.block}
      </button>
    </span>
  );
}
