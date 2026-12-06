import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { axisMax, channelName, chartPaths, chartPng, communityEmbed, statusPayload } from '@/lib/discord-status';
import type { CommunityServer } from '@/lib/telemetry';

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
  it('lists community servers by players, and lobbies as a total without names', () => {
    const dir = [
      { name: 'Official EU', players: 9, max_players: 64, official: true },
      { name: 'Quiet', players: 0, max_players: 64, official: false },
      { name: 'Busy', players: 5, max_players: 32, official: false },
    ];
    const lobby = { name: "Bob's game", players: 2, kind: 'lobby', online: true, official: null } as CommunityServer;
    const seen = [lobby, lobby, { ...lobby, online: false }, { ...lobby, kind: 'dedicated' as const }, { ...lobby, official: 1 }];
    expect(communityEmbed(dir, seen, 20).description).toBe('**Busy** · 5/32\n**Quiet** · 0/64\n\n**Lobbies** · 2 online, 4 players');
    expect(communityEmbed([], [], 20).description).toBe('No community server online\n\n**Lobbies** · 0 online, 0 players');
    expect(communityEmbed(null, [{ ...lobby, players: 1000 }], 1).description).toBe('**Lobbies** · 1 online, 1 player');
  });
  it('neutralises hostile server names and stays under the Discord limit', () => {
    const server = (name: string) => ({ name, players: 1, max_players: 64, official: false });
    expect(communityEmbed([server('[free](https://evil.test)\n<@1> **x')], [], 5).description.split('\n')[0])
      .toBe('**\\[free\\]\\(https\\://evil.test\\) \\<\\@1\\> \\*\\*x** · 1/64');
    const full = communityEmbed(Array.from({ length: 40 }, () => server('*'.repeat(200))), [], 5).description;
    expect(full.match(/1\/64/g)).toHaveLength(15);
    expect(full.length).toBeLessThan(4096);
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
