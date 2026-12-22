'use client';

import { useEffect } from 'react';

/**
 * Brings the line a link points to into view, once, when the list mounts. The browser looks for `#…` while the page still
 * shows its loading skeleton and gives up. `id` is for links opened from outside, which carry the player in the query: a
 * `#…` breaks the sign-in of Cloudflare Access (« Invalid login session »).
 */
export function ScrollToTarget({ id }: { id?: string }) {
  useEffect(() => {
    const target = id ?? window.location.hash.slice(1);
    if (target) document.getElementById(target)?.scrollIntoView({ block: 'start' });
  }, [id]);
  return null;
}
