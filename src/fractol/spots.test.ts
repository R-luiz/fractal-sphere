import { describe, expect, it } from 'vitest';
import { makeCalc } from './calc';
import { SHIP_SPOTS } from './spots';

function significantDigits(decimal: string): number {
  return decimal.replace(/^-?0*\.?0*/, '').replace('.', '').length;
}

describe('Burning Ship spots', () => {
  it('give each nucleus more digits than its depth, so the mini-ship stays centred', () => {
    for (const spot of SHIP_SPOTS.filter(({ zoom }) => zoom >= 6)) {
      expect(significantDigits(spot.re), spot.id).toBeGreaterThanOrEqual(spot.zoom + 5);
      expect(significantDigits(spot.im), spot.id).toBeGreaterThanOrEqual(spot.zoom + 5);
    }
  });

  it('centre the mast mini-ship on a point of the set', () => {
    const mast = SHIP_SPOTS.find(({ id }) => id === 'ship-mast-12')!;
    const calc = makeCalc(mast.formula, mast.iterations, 7);
    expect(calc(Number(mast.re), Number(mast.im), 0)).toBe(mast.iterations);
  });
});
