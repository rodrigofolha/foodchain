/* global BigInt */
// The public grid of order totals.
//
// The total of an order (makeOrder's _total, before the gas stipend is taken out of it) is
// public. The customer dApp rounds the item total to the nearest multiple of GRID_USD, ties to
// the even multiple, so that the totals of all establishments take the same few values; the
// customer sees the rounded total and the difference before paying. The establishment's dApp
// accepts an order only when the total sent differs from the items at its own prices by at
// most GRID_USD / 2. Prices that are multiples of GRID_USD give totals on the grid, which
// nothing shifts. Chain checks the grid too when it is deployed with GRID_WEI (0: no check).
//
// GRID_USD is the same for every establishment. This file is the same, byte for byte, in the
// three dApps. 1 U$ = 10^15 wei (priceUtils.js).

export const GRID_USD = 5;
export const GRID_CENTS = GRID_USD * 100;
const WEI_PER_CENT = BigInt('10000000000000'); // 10^13

/** The grid step in wei. */
export function gridWei() {
  return BigInt(GRID_CENTS) * WEI_PER_CENT;
}

export function centsToWei(cents) {
  return BigInt(cents) * WEI_PER_CENT;
}

/**
 * The item total rounded to the nearest multiple of the grid, ties to the even multiple.
 * @param {number} itemCents - the item total in cents (a whole number, at least 0)
 * @returns {Object} { roundedCents, shiftCents } (shiftCents = roundedCents - itemCents; the
 *   rounded total is 0 for an item total of at most half the grid)
 */
export function roundToGrid(itemCents) {
  if (!Number.isInteger(itemCents) || itemCents < 0) throw new Error('Invalid item total');
  var below = Math.floor(itemCents / GRID_CENTS);
  var rest = itemCents - below * GRID_CENTS;
  var steps = 2 * rest > GRID_CENTS ? below + 1
    : 2 * rest < GRID_CENTS ? below
      : (below % 2 === 0 ? below : below + 1);
  var roundedCents = steps * GRID_CENTS;
  return { roundedCents: roundedCents, shiftCents: roundedCents - itemCents };
}

// An order whose rounded total would be 0. The message is for the customer.
export const BELOW_GRID_TEXT = 'The items of this order add up to U$ ' + (GRID_USD / 2).toFixed(2) +
  ' or less. Order totals are rounded to multiples of U$ ' + GRID_USD.toFixed(2) +
  ', so this order cannot be placed: add an item.';

/**
 * The total the customer dApp sends to makeOrder for an item total.
 * @returns {Object} { roundedCents, shiftCents, totalWei (string) }
 * @throws when the rounded total would be 0
 */
export function gridTotal(itemCents) {
  var rounded = roundToGrid(itemCents);
  if (rounded.roundedCents === 0) throw new Error(BELOW_GRID_TEXT);
  return Object.assign(rounded, { totalWei: centsToWei(rounded.roundedCents).toString() });
}

/**
 * The establishment's check: the total sent (wei) is within half a grid step of the items at
 * its own prices (cents).
 */
export function acceptsTotal(sentWei, itemCents) {
  var diff = BigInt(String(sentWei)) - centsToWei(itemCents);
  if (diff < 0n) diff = -diff;
  return 2n * diff <= gridWei();
}

/** True for a price (U$, number or text) that is a multiple of the grid; also for an empty field. */
export function isGridPrice(value) {
  var text = String(value === undefined || value === null ? '' : value).trim();
  if (text === '') return true;
  var number = Number(text.replace(',', '.'));
  if (!Number.isFinite(number)) return true;
  var cents = Math.round(number * 100);
  return Math.abs(number * 100 - cents) < 1e-6 && cents % GRID_CENTS === 0;
}

/** A price in cents, from U$ (number or text). */
export function toCents(value) {
  var number = Number(String(value).replace(',', '.'));
  if (!Number.isFinite(number) || number < 0) throw new Error('Invalid price');
  return Math.round(number * 100);
}

// Chain.GRID_WEI, as an ABI fragment: an older config.js does not have it
export const GRID_WEI_ABI = [{
  inputs: [], name: 'GRID_WEI', outputs: [{ internalType: 'uint256', name: '', type: 'uint256' }],
  stateMutability: 'view', type: 'function',
}];

/**
 * The grid of the deployed Chain: BigInt wei (0n: no check on the chain), or null when the
 * Chain does not answer (a deployment from before the grid).
 */
export async function chainGridWei(web3, chainAddress) {
  try {
    var contract = new web3.eth.Contract(GRID_WEI_ABI, chainAddress);
    var value = await contract.methods.GRID_WEI().call();
    return BigInt(String(value));
  } catch (_) {
    return null;
  }
}

/** True when the deployed Chain accepts the totals of this dApp's grid. */
export function chainAcceptsGrid(chainGrid) {
  return chainGrid === null || chainGrid === 0n || gridWei() % chainGrid === 0n;
}
