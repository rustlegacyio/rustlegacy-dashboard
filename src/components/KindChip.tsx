import type { ChipKey } from '@/lib/activity-text';
import { Icon, kindIcon } from './Icon';

/** Activity chip: icon and keyword on the kind's tint (globals.css `.chip-<key>`). */
export function KindChip({ chip, label, className = '' }: { chip: ChipKey; label: string; className?: string }) {
  return (
    <span className={`chip chip-${chip} ${className}`}>
      <Icon name={kindIcon(label)} size={12} />
      {label}
    </span>
  );
}
