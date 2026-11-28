// Run after `next build` (npm "postbuild"). `output: 'standalone'` leaves the static assets and
// `public/` out of `.next/standalone`; the standalone server needs them next to server.js.
import { cpSync, existsSync } from 'node:fs';

const out = '.next/standalone';
if (!existsSync(`${out}/server.js`)) {
  console.error(`${out}/server.js introuvable : lancer « next build » d'abord.`);
  process.exit(1);
}
cpSync('.next/static', `${out}/.next/static`, { recursive: true });
if (existsSync('public')) cpSync('public', `${out}/public`, { recursive: true });
console.log('assets statiques copiés dans .next/standalone');
