import Link from '@/components/HoverLink';
import { getT } from '@/lib/i18n/server';

export default async function PlayerNotFound() {
  const t = await getT();
  return (
    <section className="flex flex-col gap-3 bg-panel px-5 py-[18px]">
      <h1 className="banner text-2xl tracking-[0.1em]">{t.player.notFound}</h1>
      <p className="text-muted">{t.player.notFoundReason}</p>
      <p>
        <Link href="/players" className="underline decoration-line underline-offset-2 hover:decoration-text">{t.player.back}</Link>
      </p>
    </section>
  );
}
