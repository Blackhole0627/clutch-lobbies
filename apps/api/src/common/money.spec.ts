import { fromCents, percentOf, toCents } from './money';

describe('money helpers', () => {
  it('converts decimals to cents without float errors', () => {
    expect(toCents('2.00')).toBe(200);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(null)).toBe(0);
  });

  it('formats cents', () => {
    expect(fromCents(200)).toBe('2.00');
    expect(fromCents(5)).toBe('0.05');
    expect(fromCents(-150)).toBe('-1.50');
  });

  it('takes a percentage rounding down', () => {
    expect(percentOf(20000, 15)).toBe(3000);
    expect(percentOf(999, 17.5)).toBe(174);
  });
});
