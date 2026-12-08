import { isGridPrice, GRID_PRICE_HINT, NOT_GRID_PRICE_NOTICE } from './priceHint';
import { GRID_USD, roundToGrid, toCents } from './orderGrid';

// Changed 2026-11-26: the hint suggests prices in multiples of the public grid of order totals
describe('isGridPrice', () => {
  it('accepts multiples of the grid and an empty field', () => {
    expect(isGridPrice('10')).toBe(true);
    expect(isGridPrice('15.00')).toBe(true);
    expect(isGridPrice(5)).toBe(true);
    expect(isGridPrice('')).toBe(true);
    expect(isGridPrice(undefined)).toBe(true);
  });

  it('flags whole prices off the grid and prices with cents, with a dot or a comma', () => {
    expect(isGridPrice('8')).toBe(false);
    expect(isGridPrice('7.98')).toBe(false);
    expect(isGridPrice('7,5')).toBe(false);
    expect(isGridPrice(0.5)).toBe(false);
  });

  it('leaves text that is not a number to the form validation', () => {
    expect(isGridPrice('abc')).toBe(true);
  });
});

describe('the hint', () => {
  it('names the grid', () => {
    expect(GRID_PRICE_HINT).toContain('multiples of U$ ' + GRID_USD.toFixed(2));
    expect(GRID_PRICE_HINT).toContain('10 instead of 9.98');
    expect(NOT_GRID_PRICE_NOTICE).toContain('not a multiple of U$ ' + GRID_USD.toFixed(2));
  });

  it('gives totals that are never rounded when every price follows it', () => {
    const prices = ['5', '10', '15.00', '20', '35', '100'];
    prices.forEach((price) => expect(isGridPrice(price)).toBe(true));
    for (let a = 0; a < prices.length; a++) {
      for (let b = 0; b < prices.length; b++) {
        for (let q = 1; q <= 4; q++) {
          expect(roundToGrid(q * toCents(prices[a]) + toCents(prices[b])).shiftCents).toBe(0);
        }
      }
    }
  });
});
