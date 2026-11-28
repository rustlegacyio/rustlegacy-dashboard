/** Says what the block will show and why it is empty right now. Never an error. */
export function EmptyState({ title, reason }: { title: string; reason: string }) {
  return (
    <div className="border border-dashed border-line px-4 py-5 text-sm">
      <p className="text-base text-text">{title}</p>
      <p className="mt-1 text-muted">{reason}</p>
    </div>
  );
}
