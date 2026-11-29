import { computePrizes, validatePrizeTable } from './prizes';

describe('prize table', () => {
  const table = validatePrizeTable([
    { from: 1, to: 1, percent: 40 },
    { from: 2, to: 2, percent: 25 },
    { from: 3, to: 3, percent: 15 },
    { from: 4, to: 5, percent: 10 },
  ]);

  it('pays each placement its percentage of the pool', () => {
    const prizes = computePrizes(
      table,
      [
        { participantId: 'a', rank: 1 },
        { participantId: 'b', rank: 2 },
        { participantId: 'c', rank: 3 },
        { participantId: 'd', rank: 5 },
        { participantId: 'e', rank: 9 },
      ],
      17000,
    );
    expect(prizes.get('a')).toBe(6800);
    expect(prizes.get('b')).toBe(4250);
    expect(prizes.get('c')).toBe(2550);
    expect(prizes.get('d')).toBe(1700);
    expect(prizes.get('e')).toBe(0);
  });

  it('splits a squad placement between the team members', () => {
    const prizes = computePrizes(
      table,
      [
        { participantId: 'a', rank: 1 },
        { participantId: 'b', rank: 1 },
        { participantId: 'c', rank: 1 },
        { participantId: 'd', rank: 1 },
      ],
      10000,
    );
    expect(prizes.get('a')).toBe(1000);
    expect(prizes.get('d')).toBe(1000);
  });

  it('never pays more than the pool', () => {
    const placements = Array.from({ length: 100 }, (_, i) => ({ participantId: `p${i}`, rank: i + 1 }));
    const total = [...computePrizes(table, placements, 9999).values()].reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(9999);
  });

  it('rejects tables above 100%', () => {
    expect(() => validatePrizeTable([{ from: 1, to: 2, percent: 60 }])).toThrow();
  });

  it('rejects overlapping ranges', () => {
    expect(() =>
      validatePrizeTable([
        { from: 1, to: 3, percent: 10 },
        { from: 3, to: 4, percent: 10 },
      ]),
    ).toThrow();
  });
});
