import Link from '@/components/HoverLink';
import { getT } from '@/lib/i18n/server';

/** Shown the moment a player's name is clicked, while their page is read (same frame as PlayerCard: header, figures, panels). */
export default async function PlayerLoading() {
  const t = await getT();
  return (
    <>
      <Link href="/players" className="font-bold text-sm text-muted hover:text-text">{t.player.allPlayers}</Link>
      <div role="status" aria-busy="true" className="flex flex-col gap-5">
        <span className="sr-only">{t.common.loading}</span>
        <section aria-hidden="true" className="flex flex-col gap-4 bg-panel px-5 py-[18px]">
          <div className="skeleton h-8 w-64 max-w-full bg-bar" />
          <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4">
            {Array.from({ length: 5 }, (_, i) => <div key={i} className="skeleton h-14 border-t-[3px] border-accent bg-bar" />)}
          </div>
        </section>
        <div aria-hidden="true" className="grid gap-5 lg:grid-cols-2">
          {Array.from({ length: 6 }, (_, i) => <div key={i} className={`skeleton h-48 bg-panel ${i < 4 ? 'lg:col-span-2' : ''}`} />)}
        </div>
      </div>
    </>
  );
}
