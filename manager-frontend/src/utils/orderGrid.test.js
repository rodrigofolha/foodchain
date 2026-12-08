/* global BigInt */
import {
  GRID_USD, GRID_CENTS, gridWei, roundToGrid, gridTotal, acceptsTotal, isGridPrice, toCents, centsToWei,
  chainGridWei, chainAcceptsGrid, BELOW_GRID_TEXT,
} from './orderGrid';

// This file is the same, byte for byte, in the three dApps.

describe('the grid', () => {
  it('is 5 U$, 5 x 10^15 wei, the default of the deploy scripts', () => {
    expect(GRID_USD).toBe(5);
    expect(GRID_CENTS).toBe(500);
    expect(gridWei()).toBe(BigInt('5000000000000000'));
    expect(centsToWei(1)).toBe(BigInt('10000000000000'));
  });
});

describe('roundToGrid', () => {
  it('rounds to the nearest multiple', () => {
    expect(roundToGrid(1000)).toEqual({ roundedCents: 1000, shiftCents: 0 });
    expect(roundToGrid(1249)).toEqual({ roundedCents: 1000, shiftCents: -249 });
    expect(roundToGrid(1251)).toEqual({ roundedCents: 1500, shiftCents: 249 });
    expect(roundToGrid(2398)).toEqual({ roundedCents: 2500, shiftCents: 102 });
    expect(roundToGrid(251)).toEqual({ roundedCents: 500, shiftCents: 249 });
    expect(roundToGrid(0)).toEqual({ roundedCents: 0, shiftCents: 0 });
  });

  it('rounds ties to the even multiple', () => {
    expect(roundToGrid(250).roundedCents).toBe(0);      // 0 and 1 x 5: 0
    expect(roundToGrid(750).roundedCents).toBe(1000);   // 1 and 2 x 5: 2
    expect(roundToGrid(1250).roundedCents).toBe(1000);  // 2 and 3: 2
    expect(roundToGrid(1750).roundedCents).toBe(2000);  // 3 and 4: 4
    expect(roundToGrid(2250).roundedCents).toBe(2000);  // 4 and 5: 4
  });

  it('moves nothing on average over whole-price totals (ties to even)', () => {
    let sum = 0;
    for (let cents = 300; cents < 300 + 10 * GRID_CENTS; cents += 100) sum += roundToGrid(cents).shiftCents;
    expect(sum).toBe(0);
  });

  it('never moves more than half a step', () => {
    for (let cents = 251; cents < 5000; cents += 7) {
      expect(Math.abs(roundToGrid(cents).shiftCents)).toBeLessThanOrEqual(GRID_CENTS / 2);
    }
  });

  it('refuses what is not a whole number of cents', () => {
    expect(() => roundToGrid(10.5)).toThrow();
    expect(() => roundToGrid(-1)).toThrow();
  });
});

describe('gridTotal', () => {
  it('gives the total in wei', () => {
    expect(gridTotal(2398)).toEqual({ roundedCents: 2500, shiftCents: 102, totalWei: '25000000000000000' });
  });

  it('refuses an order whose total rounds to 0', () => {
    expect(() => gridTotal(250)).toThrow(BELOW_GRID_TEXT);
    expect(() => gridTotal(100)).toThrow(BELOW_GRID_TEXT);
    expect(gridTotal(251).roundedCents).toBe(500);
  });
});

describe('acceptsTotal', () => {
  it('accepts a total within half a step of the items, and nothing beyond', () => {
    expect(acceptsTotal(centsToWei(1000), 1000)).toBe(true);
    expect(acceptsTotal(centsToWei(1000), 1250)).toBe(true);
    expect(acceptsTotal(centsToWei(1000), 750)).toBe(true);
    expect(acceptsTotal(centsToWei(1000), 1251)).toBe(false);
    expect(acceptsTotal(centsToWei(1000), 749)).toBe(false);
    expect(acceptsTotal(centsToWei(1000) + 1n, 750)).toBe(false);
    expect(acceptsTotal('10000000000000000', 1100)).toBe(true);
  });

  it('accepts every total the customer dApp sends', () => {
    for (let cents = 251; cents < 6000; cents += 13) {
      expect(acceptsTotal(gridTotal(cents).totalWei, cents)).toBe(true);
    }
  });
});

describe('isGridPrice and toCents', () => {
  it('flags prices that are not multiples of the grid', () => {
    expect(isGridPrice('10')).toBe(true);
    expect(isGridPrice('15.00')).toBe(true);
    expect(isGridPrice(5)).toBe(true);
    expect(isGridPrice('')).toBe(true);
    expect(isGridPrice(undefined)).toBe(true);
    expect(isGridPrice('abc')).toBe(true);
    expect(isGridPrice('8')).toBe(false);
    expect(isGridPrice('9,98')).toBe(false);
    expect(isGridPrice(0.5)).toBe(false);
  });

  it('reads prices in cents', () => {
    expect(toCents('7.98')).toBe(798);
    expect(toCents('7,5')).toBe(750);
    expect(toCents(19.99)).toBe(1999);
    expect(() => toCents('abc')).toThrow();
  });
});

describe('the grid of the deployed Chain', () => {
  const web3With = (answer) => ({
    eth: {
      Contract: function () {
        this.methods = { GRID_WEI: () => ({ call: async () => { if (answer instanceof Error) throw answer; return answer; } }) };
      },
    },
  });

  it('is read through its own ABI fragment', async () => {
    await expect(chainGridWei(web3With('5000000000000000'), '0x1')).resolves.toBe(BigInt('5000000000000000'));
    await expect(chainGridWei(web3With('0'), '0x1')).resolves.toBe(0n);
    await expect(chainGridWei(web3With(new Error('no such function')), '0x1')).resolves.toBeNull();
  });

  it('accepts this grid when it is the same, a divisor, none or unknown', () => {
    expect(chainAcceptsGrid(gridWei())).toBe(true);
    expect(chainAcceptsGrid(centsToWei(100))).toBe(true);
    expect(chainAcceptsGrid(0n)).toBe(true);
    expect(chainAcceptsGrid(null)).toBe(true);
    expect(chainAcceptsGrid(centsToWei(200))).toBe(false);
    expect(chainAcceptsGrid(centsToWei(1000))).toBe(false);
  });
});
