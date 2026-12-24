/**
 * The screens (labels: `t.screens[href]`). A screen that is not built yet is `enabled: false`: the tab is shown as
 * plain text (aria-disabled, « bientôt ») instead of a link to a 404. Each later task flips its flag.
 */
export const SCREENS = [
  { href: '/', enabled: true },
  { href: '/players', enabled: true },
  { href: '/activity', enabled: true },
  { href: '/chat', enabled: true },
  { href: '/feedback', enabled: true },
  { href: '/moderation', enabled: true },
  { href: '/bots', enabled: true },
  { href: '/map', enabled: true },
  { href: '/machine', enabled: true },
  { href: '/logs', enabled: true },
  { href: '/errors', enabled: true },
  { href: '/servers', enabled: true },
  { href: '/stats', enabled: true },
  { href: '/journey', enabled: true },
  // shown only on the official dashboard (TELEMETRY_ENABLED=1): see ScreenTabs
  { href: '/community', enabled: true },
  { href: '/usage', enabled: true },
  { href: '/polls', enabled: true },
] as const;
