import { localPrice } from './fx-math';

describe('localPrice', () => {
  it('adds the spread and rounds BRL up to 0.50', () => {
    // 2 USD x 5.50 x 1.04 = 11.44 -> 11.50
    expect(localPrice(2, 5.5, 'BRL', 4)).toBe(11.5);
  });

  it('rounds ARS up to steps of 50', () => {
    // 2 x 1320 x 1.04 = 2745.6 -> 2750
    expect(localPrice(2, 1320, 'ARS', 4)).toBe(2750);
  });

  it('keeps USD unchanged', () => {
    expect(localPrice(2, 1, 'USD', 4)).toBe(2);
  });

  it('never returns less than the converted value', () => {
    const price = localPrice(10, 5.37, 'BRL', 4);
    expect(price).toBeGreaterThanOrEqual(10 * 5.37 * 1.04);
  });
});
