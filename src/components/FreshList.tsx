'use client';

import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';

const Ready = createContext<RefObject<boolean> | null>(null);

/** An <ol> whose rows know whether they arrived after it was first shown (a live refresh), not with the page. */
export function FreshList(props: ComponentProps<'ol'>) {
  const ready = useRef(false);
  useEffect(() => { ready.current = true; }, []);
  return <Ready.Provider value={ready}><ol {...props} /></Ready.Provider>;
}

/** A row that slides in over an accent wash when it arrives in a FreshList already on screen; a plain <li> elsewhere. */
export function FreshItem({ className = '', ...props }: ComponentProps<'li'>) {
  const ready = useContext(Ready);
  const [fresh] = useState(() => ready?.current === true);
  return <li {...props} className={fresh ? `row-in ${className}` : className} />;
}
