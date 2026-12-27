import { ICON_PATHS, type IconName } from '@/lib/icons';

export type { IconName };

/** SVG icon from the house set (src/lib/icons.ts), colour from currentColor. Decorative only: the text next to an icon always says the same thing. */
export function Icon({ name, size = 16, className = '' }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className={`inline-block flex-none ${className}`}
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** Icon of an activity chip, from the keyword shown on it (KILL, JOIN, RESPAWN…). */
const KIND_ICONS = new Set<string>(['kill', 'death', 'join', 'leave', 'build', 'chat', 'admin', 'sleeper', 'respawn', 'start', 'announce']);
const LABEL_ICONS: Record<string, IconName> = { team: 'players', room: 'players', watch: 'players', channel: 'players', whisper: 'chat', reply: 'chat', muted: 'chat', cmd: 'logs' };
export function kindIcon(label: string): IconName {
  const k = label.toLowerCase();
  if (Object.hasOwn(LABEL_ICONS, k)) return LABEL_ICONS[k];
  return KIND_ICONS.has(k) ? (k as IconName) : 'other';
}
