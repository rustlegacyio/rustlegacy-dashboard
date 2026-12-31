import { describe, expect, it } from 'vitest';
import { endWall, fromWall, isoHour, wall } from '@/lib/local-hours';

describe('hours in the time of who looks', () => {
  it('goes to UTC and back, in summer and in winter', () => {
    const at = (date: string, time: string, zone: string) => isoHour(fromWall(date, time, zone));
    expect(at('2026-12-28', '20:00', 'Europe/Paris')).toBe('2026-12-28T19');
    expect(at('2026-07-14', '20:00', 'Europe/Paris')).toBe('2026-07-14T18');
    expect(at('2026-12-28', '20:00', 'America/New_York')).toBe('2026-12-29T01');
    expect(at('2026-12-28', '24:00', 'Europe/Paris')).toBe('2026-12-28T23');
    expect(at('2026-12-31', '24:00', 'UTC')).toBe('2027-01-01T00');
    // half an hour off: the UTC hour it falls in
    expect(at('2026-12-28', '20:00', 'Asia/Kolkata')).toBe('2026-12-28T14');
    expect(wall(Date.UTC(2026, 11, 28, 14), 'Asia/Kolkata')).toEqual({ date: '2026-12-28', time: '19:30' });
    for (const zone of ['Europe/Paris', 'America/New_York', 'Asia/Kolkata', 'Pacific/Auckland']) for (let h = 0; h < 48; h++) {
      const ms = Date.UTC(2026, 11, 28, h), a = wall(ms, zone), b = endWall(ms, zone);
      expect([fromWall(a.date, a.time, zone), fromWall(b.date, b.time, zone)], `${zone} ${h}`).toEqual([ms, ms]);
    }
  });
  it('ends a day at 24:00', () => {
    expect(endWall(Date.UTC(2026, 11, 28, 23), 'Europe/Paris')).toEqual({ date: '2026-12-28', time: '24:00' });
    expect(wall(Date.UTC(2026, 11, 28, 23), 'Europe/Paris')).toEqual({ date: '2026-12-29', time: '00:00' });
  });
});
