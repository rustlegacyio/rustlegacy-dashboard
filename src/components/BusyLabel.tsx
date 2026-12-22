/** A button's text; while its request is out, a turning ring over it: the button keeps its width. */
export function BusyLabel({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <span className="relative inline-flex items-center justify-center" aria-busy={busy || undefined}>
      <span className={busy ? 'opacity-25' : undefined}>{children}</span>
      {busy ? <span aria-hidden="true" className="spinner absolute" /> : null}
    </span>
  );
}
