// Usage: npm run seed-demo   (DATA_DIR defaults to ./data)
// Fills $DATA_DIR/dashboard.db with fictional example data to develop the screens.
// Refuses to touch a database that already holds real data.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb } from '../src/lib/db/client.ts';
import { DEMO_VERSION, seedDemo } from '../src/lib/demo/seed.ts';

const dir = resolve(process.env.DATA_DIR || './data');
mkdirSync(dir, { recursive: true });
const file = join(dir, 'dashboard.db');
const db = openDb(file);

const state = db.prepare('SELECT version FROM agent_state WHERE id = 1').get() as { version: string | null } | undefined;
const events = (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
if (state?.version === DEMO_VERSION) {
  console.log(`${file}: données d'exemple déjà présentes, rien à faire.`);
} else if (events > 0 || state) {
  console.error(`${file} contient déjà des données réelles : refus d'y ajouter des données d'exemple.`);
  process.exitCode = 1;
} else {
  seedDemo(db, Date.now());
  console.log(`${file}: données d'exemple créées.`);
}
db.close();
