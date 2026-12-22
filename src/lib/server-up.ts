/**
 * Does the server answer? Asked before every automatic refresh: when a refresh gets no answer or a gateway error (new version
 * going live, computer waking up), Next leaves the page for the browser's or the gateway's error page, for good.
 * A redirect or a 401 counts as an answer: the Access session has expired, and the refresh then leads to the sign-in page.
 */
export async function serverUp(): Promise<boolean> {
  try {
    const res = await fetch('/api/health', { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(8000) });
    return res.status < 500; // a redirect has status 0 here
  } catch {
    return false;
  }
}
