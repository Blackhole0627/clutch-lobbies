import { parseMatch } from './match-parser';

describe('parseMatch', () => {
  it('reads placement and kills from participants', () => {
    const match = parseMatch({
      data: {
        type: 'match',
        id: 'm-1',
        attributes: { createdAt: '2026-12-01T20:00:00Z', matchType: 'custom', gameMode: 'squad-fpp', mapName: 'Baltic_Main' },
      },
      included: [
        { type: 'participant', id: 'p1', attributes: { stats: { playerId: 'account.aaa', name: 'Alpha', winPlace: 1, kills: 7 } } },
        { type: 'participant', id: 'p2', attributes: { stats: { playerId: 'account.bbb', name: 'Bravo', winPlace: 12, kills: 0 } } },
        { type: 'participant', id: 'bot', attributes: { stats: { playerId: 'ai.123', name: 'Bot', winPlace: 30, kills: 0 } } },
        { type: 'asset', id: 'a1', attributes: { URL: 'https://telemetry-cdn.pubg.com/x.json' } },
      ],
    });
    expect(match.matchType).toBe('custom');
    expect(match.players).toEqual([
      { accountId: 'account.aaa', name: 'Alpha', winPlace: 1, kills: 7 },
      { accountId: 'account.bbb', name: 'Bravo', winPlace: 12, kills: 0 },
    ]);
    expect(match.telemetryUrl).toContain('telemetry');
  });
});
