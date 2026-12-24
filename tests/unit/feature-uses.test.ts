import { expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { featureUses, recordFeatureUses } from '@/lib/feature-uses';

it('counts the sights of 3.7.0; a counter not known yet is left out and shows on the Errors page', () => {
  const db = openDb(':memory:');
  recordFeatureUses(db, 1, 0, { kill_sight_red_dot: 2, kill_sight_3x: 1, kill_sight_9x: 4, 'a name': 1, trade_done: -1 });
  expect(featureUses(db, 0)).toEqual({ kill_sight_red_dot: 2, kill_sight_3x: 1 });
  expect(db.prepare('SELECT server, grp, type, place FROM error_counts').all()).toEqual([{ server: 1, grp: 'warning', type: 'UnknownCounter', place: 'FeatureCounts/kill_sight_9x' }]);
});
