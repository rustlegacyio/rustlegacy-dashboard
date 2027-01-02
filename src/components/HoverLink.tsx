'use client';

import NextLink from 'next/link';
import { type ComponentProps, useEffect, useState } from 'react';

type Props = Omit<ComponentProps<typeof NextLink>, 'onPointerEnter' | 'onPointerLeave' | 'onFocus' | 'onBlur'> & { warm?: boolean };

/**
 * Next's Link that prefetches on intent only (pointer over it, or focus). A plain Link prefetches as soon as it is on screen, and
 * every live refresh (router.refresh) throws those prefetches away and asks for them all again. `warm`: also prefetched once when
 * the page opens, for the screen tabs (a click shows the page in grey at once, even on a slow server).
 */
export default function Link({ prefetch, warm = false, ...rest }: Props) {
  const [intent, setIntent] = useState(false);
  const [first, setFirst] = useState(warm);
  useEffect(() => {
    if (!first) return;
    const id = setTimeout(() => setFirst(false), 5000);
    return () => clearTimeout(id);
  }, [first]);
  return (
    <NextLink
      {...rest}
      prefetch={prefetch === false ? false : intent || first ? null : false}
      onPointerEnter={() => setIntent(true)} onPointerLeave={() => setIntent(false)}
      onFocus={() => setIntent(true)} onBlur={() => setIntent(false)}
    />
  );
}
