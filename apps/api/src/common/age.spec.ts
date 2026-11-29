import { isAdult } from './age';

describe('isAdult', () => {
  const now = new Date('2026-11-27T12:00:00Z');
  it('accepts someone who turned 18 today', () => {
    expect(isAdult(new Date('2008-11-27'), now)).toBe(true);
  });
  it('blocks someone who turns 18 tomorrow', () => {
    expect(isAdult(new Date('2008-11-28'), now)).toBe(false);
  });
});
