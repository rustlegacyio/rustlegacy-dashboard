# Performance audit, 2 January 2027

Branch `audit-and-performance-improvements`. Each finding was measured, then challenged by a second review before being written.
Figures compare before and after on a shared 4-core machine. "db": made-up database of 1.4M events (1.27 GB), warm cache. "demo": `npm run seed-demo`, headless Chrome.

| Commit | What | Before | After | Impact | Risk |
|---|---|---|---|---|---|
| 269a1f2 | Live feed reads the latest events first (db) | 844 ms | 0.12 ms | high | low |
| 6e0caa9 | Map, 24 h: partial index on its four kinds of events (db) | 320-366 ms | 25-41 ms | high | low-medium |
| 645938e | Machine page, 30 days: past steps kept in memory (db); first view after a start, and once an hour, as before | 1567 ms | 35 ms | high | medium |
| d1a1e26 | Busy player's page: everyone's counters kept a minute (db, with 6e0caa9 and 5afddfa) | 588 ms | 284 ms | high | low-medium |
| 535e087 | Live refresh no longer prefetches every link again, /players (demo, one event a second) | 1330 requests/min | 65 | high | low-medium |
| a838588 | One language sent instead of six, /players JS (demo) | 276 KB | 177 KB | medium | low-medium |
| 85e6705 | Players curve, 30 days (db) | 1025 ms | 114 ms | medium | low |
| 036e334 | Header of every page: index on open sessions (db) | 4.6-5.0 ms | 2.7 ms | medium | low |
| 5afddfa | Latest events of a player (db) | 56 ms | 1 ms | medium | low |
| 580228c | Nightly copy in a thread: longest time without an answer (db) | 2.1 s | 20 ms | medium | medium |
| 130cae2 | Island picture as WebP | 929 KB | 156 KB | medium | low |
| 547808c | Demo data seeded once in the live-view tests | 20.3 s | 6.1 s | medium | low |
| 0f92c1b | Header lines kept between grid steps (demo, script time) | 59-62 ms/s | 6-8 ms/s | low | low |
| 1fa9418 | Docker: only the needed better-sqlite3 files | 27 MB + 8 MB | 5 MB | low | low |
| bc4f681, 52d4202, d2cfb7f | E2e port, unused code and texts | | | low | low |

## Before merging
- The first start builds three indexes and blocks meanwhile: 0.85 s for 1.4M events, 2-3 s estimated for 4M, more on a slow disk. The previous version still opens the database.
- Other players' medians can be a minute old. Lines received late now sit at their own date in a player's events.
- After a live refresh, a tab pressed without hovering shows a bar at once, and the grey page when the server answers.

## Not verified
The Docker image itself (its steps were replayed on x64), arm64, a slow disk, a real production database, Safari and Firefox.

## Measured, then refused
- An index on `events (server)`: ingest 2.7 -> 216 ms. An index on `events (kind, ts)` for every kind: chat 39 -> 591 ms.
- `db.backup()` for the nightly copy: deleted rows stay readable in it.

## Left for later
- Usage page (1 to 3.4 s over 30 to 90 days): keep its view for a few minutes.
- Nightly retention in smaller steps: deleting 1.2M chat rows at once blocked about 11 s in one extreme run.
- Refresh every 5 s instead of 2: cheaper, but less live.

## Check it
`npm ci && npm run seed-demo && npm test && npm run build && npm run e2e`
