import { describe, expect, it } from 'vitest';
import { dayFirst, endWall, fromWall, isoHour, parseDay, rangeText, wall } from '@/lib/local-hours';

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
  it('writes and reads dates day first', () => {
    expect(dayFirst('2026-12-31')).toBe('31/12/2026');
    for (const [text, iso] of [['31/12/2026', '2026-12-31'], ['1/2/2026', '2026-02-01'], ['31.12.26', '2026-12-31'], ['31-12-2026 ', '2026-12-31'], ['31122026', '2026-12-31']]) expect(parseDay(text), text).toBe(iso);
    for (const bad of ['12/31/2026', '30/02/2026', '2026-12-31', '31/12', '', 'x']) expect(parseDay(bad), bad).toBeNull();
    const at = (d: number, h: number) => Date.UTC(2026, 11, d, h);
    expect(rangeText(at(30, 19), at(30, 22), 'Europe/Paris')).toBe('30/12/2026 20:00 – 23:00');
    expect(rangeText(at(29, 23), at(30, 23), 'Europe/Paris')).toBe('30/12/2026 00:00 – 24:00');
    expect(rangeText(at(30, 21), at(31, 1), 'Europe/Paris')).toBe('30/12/2026 22:00 – 31/12/2026 02:00');
  });
  it('ends a day at 24:00', () => {
    expect(endWall(Date.UTC(2026, 11, 28, 23), 'Europe/Paris')).toEqual({ date: '2026-12-28', time: '24:00' });
    expect(wall(Date.UTC(2026, 11, 28, 23), 'Europe/Paris')).toEqual({ date: '2026-12-29', time: '00:00' });
  });
});
