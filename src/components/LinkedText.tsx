import { splitLinks } from '@/lib/feedback-detail';

/** A report's text with its links (the proof) clickable. Anyone can write one: new tab, and the site learns nothing of the dashboard. */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((part, i) =>
        i % 2 ? <a key={i} href={part} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline underline-offset-2">{part}</a> : part,
      )}
    </>
  );
}
