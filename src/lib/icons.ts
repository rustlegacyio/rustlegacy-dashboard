/**
 * House icon set: 16 px grid, 1.75 stroke, square caps and mitred joins (the dashboard's square-corner
 * rule). Plain path data so both the SVG <Icon> and the map canvas (Path2D) draw the same shapes.
 */
export const ICON_PATHS = {
  // Screens
  live: 'M1.5 8.5h2.5l2-5 4 9 2-4h2.5',
  players: 'M5.5 2.5h5v5h-5z M2.5 14v-2.5l2-2h7l2 2V14',
  activity: 'M2 4h1.5 M6 4h8 M2 8h1.5 M6 8h8 M2 12h1.5 M6 12h8',
  bots: 'M3 5.5h10v8H3z M8 2.5v3 M6 9v1.5 M10 9v1.5 M1 9v2 M15 9v2',
  map: 'M1.5 4l4.5-2 4 2 4.5-2v10l-4.5 2-4-2-4.5 2z M6 2v10 M10 4v10',
  machine: 'M2 2.5h12v4.5H2z M2 9h12v4.5H2z M4.5 4.75h1.5 M4.5 11.25h1.5',
  logs: 'M1.5 2.5h13v11h-13z M4 6l2 2-2 2 M8 10.5h4',
  // Activity kinds
  kill: 'M8 1.5v4 M8 10.5v4 M1.5 8h4 M10.5 8h4 M6 6h4v4H6z',
  death: 'M4.5 14V6.5a3.5 3.5 0 0 1 7 0V14z M8 7.5v4 M6.5 9h3 M2.5 14h11',
  join: 'M9.5 2.5h4v11h-4 M1.5 8h8 M6.5 5l3 3-3 3',
  leave: 'M6.5 2.5h-4v11h4 M6.5 8h8 M11.5 5l3 3-3 3',
  build: 'M1.5 3.5h13v10h-13z M1.5 8.5h13 M6 3.5v5 M10 8.5v5',
  feedback: 'M3 14.5v-13 M3 2.5h10l-2.5 3 2.5 3H3',
  chat: 'M1.5 2.5h13v8.5H7l-3.5 3v-3h-2z',
  admin: 'M8 1.5l5.5 2v4.5c0 3-2.5 5.25-5.5 6.5-3-1.25-5.5-3.5-5.5-6.5V3.5z M5.75 8l1.5 1.5 3-3',
  sleeper: 'M2.5 3h4.5l-4.5 5h4.5 M9 8.5h4.5L9 13.5h4.5',
  respawn: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9 M12.5 1.5v3h-3',
  start: 'M8 1.5v6 M4.25 3.75a5.5 5.5 0 1 0 7.5 0',
  other: 'M5.5 5.5h5v5h-5z',
  // Figures and panels
  peak: 'M1.5 12.5l4-4 3 3 6-6.5 M10.5 5h4v4',
  memory: 'M4 4h8v8H4z M6 1.5V4 M10 1.5V4 M6 12v2.5 M10 12v2.5 M1.5 6H4 M1.5 10H4 M12 6h2.5 M12 10h2.5',
  clock: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13z M8 4.5V8l2.5 2.5',
  chart: 'M1.5 1.5v13h13 M4.5 10.5l3-3.5 2.5 2 4-5',
  announce: 'M1.5 6h3l7.5-3.5v11L4.5 10h-3z M4.5 10l1.25 4.5h2.5L7 10',
  filter: 'M1.5 2.5h13l-5 6v5.5l-3-1.5v-4z',
  search: 'M7 1.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 1 0 0-11z M11 11l3.5 3.5',
  agent: 'M8 9v5.5 M5 14.5h6 M5.5 5.5a3.5 3.5 0 0 1 5 0 M3.25 3.25a6.75 6.75 0 0 1 9.5 0 M7.25 8.25h1.5',
  calendar: 'M1.5 3.5h13v11h-13z M1.5 7h13 M5 1.5v3.5 M11 1.5v3.5',
  base: 'M1.5 7.5L8 2l6.5 5.5V14h-13z M6.25 14v-4h3.5v4',
  loot: 'M1.5 6h13v7.5h-13z M1.5 6L3 2.5h10L14.5 6 M6.5 6v3h3V6',
  layers: 'M8 1.5l6.5 3.5L8 8.5 1.5 5z M1.5 8.5L8 12l6.5-3.5 M1.5 11.5L8 15l6.5-3.5',
  // Display mode
  settings: 'M6.77 3.05L6.9 1.09h2.2l.13 1.96 1.4.58 1.48-1.29 1.55 1.55-1.29 1.48.58 1.4 1.96.13v2.2l-1.96.13-.58 1.4 1.29 1.48-1.55 1.55-1.48-1.29-1.4.58-.13 1.96H6.9l-.13-1.96-1.4-.58-1.48 1.29-1.55-1.55 1.29-1.48-.58-1.4-1.96-.13V6.9l1.96-.13.58-1.4-1.29-1.48 1.55-1.55 1.48 1.29z M8 5.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 1 0 0-4.5z',
  system: 'M1.5 2.5h13v9h-13z M5.5 14.5h5 M8 11.5v3',
  light: 'M5.5 5.5h5v5h-5z M8 1v2 M8 13v2 M1 8h2 M13 8h2 M3 3l1.5 1.5 M11.5 11.5L13 13 M3 13l1.5-1.5 M11.5 4.5L13 3',
  dark: 'M13.5 10A6 6 0 0 1 6 2.5a6 6 0 1 0 7.5 7.5z',
  // Map controls and states
  plus: 'M8 2.5v11 M2.5 8h11',
  minus: 'M2.5 8h11',
  fit: 'M1.5 5.5v-4h4 M10.5 1.5h4v4 M14.5 10.5v4h-4 M5.5 14.5h-4v-4',
  close: 'M3 3l10 10 M13 3L3 13',
  check: 'M3 8.5l3 3 7-7',
  chevron: 'M3.5 6l4.5 4.5L12.5 6',
  external: 'M9.5 1.5h5v5 M14.5 1.5L7.5 8.5 M12.5 9.5v5h-11v-11h5',
  warn: 'M8 1.5l7 12.5H1z M8 6v4 M8 11.75v.5',
} as const;

export type IconName = keyof typeof ICON_PATHS;
