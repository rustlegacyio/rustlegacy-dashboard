'use client';

import { useState } from 'react';
import { useModeration } from './BanForm';
import { useT } from './LangProvider';
import { ReasonForm } from './ReasonForm';

/** On an unban of the player's record: writes or changes why it was made, also long after. */
export function UnbanReason({ steamId, id, reason }: { steamId: string; id: number; reason: string | null }) {
  const t = useT();
  const { send, busy, spins } = useModeration();
  const [failed, setFailed] = useState(false);
  return (
    <>
      {failed ? <span role="alert" className="text-xs text-critical">{t.send.refused}</span> : null}
      <ReasonForm
        label={reason ? t.bans.editReason : t.bans.addReason} submit={t.bans.saveReason} initial={reason ?? ''} busy={busy} spins={spins()}
        onSend={async (words) => {
          const ok = (await send({ action: 'unban-reason', steamId, id, reason: words })).status === 200;
          setFailed(!ok);
          return ok;
        }}
      />
    </>
  );
}
