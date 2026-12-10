import { Icon } from './Icon';
import type { T } from '@/lib/i18n';
import { isAgentSilent } from '@/lib/silence';

/** Shown when neither the agent nor a game server sent anything for more than 60 s (or never). Renders nothing otherwise. */
export function SilenceBanner({ lastSeenMs, nowMs, t }: { lastSeenMs: number | null; nowMs: number; t: T }) {
  if (!isAgentSilent(lastSeenMs, nowMs)) return null;
  return (
    <div role="status" className="border-b border-line bg-panel px-4 py-3 sm:px-8">
      <p className="mx-auto flex max-w-[1360px] items-center gap-3 text-base">
        <Icon name="warn" className="text-warn" />
        <span>
          {lastSeenMs === null ? (
            <>
              <strong className="font-bold text-warn">{t.silence.never}</strong>
              {t.silence.neverRest}
            </>
          ) : (
            <>
              <strong className="font-bold text-warn">
                {t.silence.since(t.duration((nowMs - lastSeenMs) / 1000))}
              </strong>
              {t.silence.sinceRest}
            </>
          )}
        </span>
      </p>
    </div>
  );
}
