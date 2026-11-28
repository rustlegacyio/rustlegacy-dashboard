import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { axisMax, channelName, chartPaths, chartPng, statusPayload } from '@/lib/discord-status';

const now = 1_700_000_000_000;
const MIN = 60_000;

describe('discord status', () => {
  it('names the channel and words the count', () => {
    expect(channelName(12)).toBe('🎮 12 in game');
    expect(statusPayload(1, 3, [], now).embeds[0].description).toContain('**1** player in game');
    expect(statusPayload(2, 3, [], now).embeds[0].description).toContain('**2** players in game');
  });
  it('lists the official servers only when there are some', () => {
    expect(statusPayload(2, 3, [], now).embeds[0].fields).toHaveLength(1);
    expect(statusPayload(2, 3, [{ name: 'EU #1', players: 2 }, { name: 'US #1', players: 0 }], now).embeds[0].fields[1].value)
      .toBe('**EU #1** · 2\n**US #1** · 0');
  });
  it('keeps headroom above the peak and a floor of 4', () => {
    expect(axisMax(0)).toBe(4);
    expect(axisMax(20)).toBe(24);
  });
  it('cuts the line and the area where readings are missing', () => {
    const pts = [0, 5, 10, 120, 125].map((m) => ({ ts: now - 24 * 60 * MIN + m * MIN, now: 3 }));
    const { line, area } = chartPaths(pts, now - 24 * 60 * MIN, now, 4);
    expect(line.match(/M/g)).toHaveLength(2);
    expect(area.match(/Z/g)).toHaveLength(2);
  });
  it('renders a PNG', async () => {
    const pts = Array.from({ length: 288 }, (_, i) => ({ ts: now - (288 - i) * 5 * MIN, now: Math.round(9 + 8 * Math.sin(i / 30)) }))
      .filter((_, i) => i < 100 || i > 130);
    const png = Buffer.from(await chartPng(pts, now));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    if (process.env.CHART_OUT) writeFileSync(process.env.CHART_OUT, png);
  });
});
