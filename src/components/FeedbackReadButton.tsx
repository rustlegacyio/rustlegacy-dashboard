'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from './LangProvider';

/** Marks one feedback read or unread (stored server-side), then refreshes the page so the list and the counter follow. */
export function FeedbackReadButton({ id, read }: { id: number; read: boolean }) {
  const router = useRouter();
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function toggle() {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch('/api/feedback/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, read: !read }),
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
      {failed ? <span role="alert" className="text-xs text-critical">{t.feedback.failed}</span> : null}
      <button
        type="button" onClick={toggle} disabled={busy}
        className="min-h-9 border border-muted px-3 text-[13px] font-bold text-text hover:bg-line disabled:opacity-50"
      >
        {read ? t.feedback.markUnread : t.feedback.markRead}
      </button>
    </span>
  );
}
