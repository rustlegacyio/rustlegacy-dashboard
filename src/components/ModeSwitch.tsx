'use client';

import { useEffect, useState } from 'react';
import { MODE_KEY, MODES, type Mode } from '@/lib/mode';
import { Icon } from './Icon';
import { useT } from './LangProvider';
import { segClass, segGroup } from './tab-class';

declare global {
  interface Window {
    __applyMode?: () => void;
  }
}

/** Système / Clair / Sombre. The choice lives in this browser only (localStorage); MODE_SCRIPT applies it. */
export function ModeSwitch() {
  const t = useT();
  const [mode, setMode] = useState<Mode>('system');
  useEffect(() => {
    try {
      const saved = localStorage.getItem(MODE_KEY);
      if (saved === 'light' || saved === 'dark') setMode(saved);
    } catch {
      // Storage blocked: stay on "Système".
    }
  }, []);

  const pick = (m: Mode) => {
    setMode(m);
    try {
      if (m === 'system') localStorage.removeItem(MODE_KEY);
      else localStorage.setItem(MODE_KEY, m);
    } catch {
      // Storage blocked: the choice lasts until the page is reloaded.
      document.documentElement.setAttribute('data-theme', m === 'light' ? 'light' : 'dark');
      return;
    }
    window.__applyMode?.();
  };

  return (
    <div role="group" aria-label={t.settings.displayMode} className={`${segGroup} w-full`}>
      {MODES.map((m) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          title={t.settings.modes[m]}
          onClick={() => pick(m)}
          className={`${segClass(mode === m)} flex-1 justify-center gap-1.5`}
        >
          <Icon name={m} size={14} />
          <span>{t.settings.modes[m]}</span>
        </button>
      ))}
    </div>
  );
}
