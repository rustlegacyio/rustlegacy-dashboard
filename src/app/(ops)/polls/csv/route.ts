import { getPollVotes, votesCsv } from '@/lib/polls';

export const dynamic = 'force-dynamic';

/** Every vote with its statistics, to open in a spreadsheet (UTF-8 mark first, or Excel breaks the accents). */
export async function GET() {
  const data = await getPollVotes();
  if (!data) return new Response('rustlegacy.io did not answer.', { status: 502 });
  return new Response(`\uFEFF${votesCsv(data)}`, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="rustlegacy-polls.csv"', 'Cache-Control': 'no-store' },
  });
}
