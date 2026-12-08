// The total of an order is public on-chain. The customer dApp rounds it to the nearest multiple
// of GRID_USD (orderGrid.js), and the difference goes to or comes from the establishment. Prices
// in multiples of GRID_USD give totals on the grid, which are not rounded: the establishment that
// follows this hint never gains or loses by the rounding. The dApp recommends such prices; it does
// not require them.
import { GRID_USD, isGridPrice as isOnGrid } from './orderGrid';

export const GRID_PRICE_HINT =
  'Prefer prices in multiples of U$ ' + GRID_USD.toFixed(2) + ' (for example ' + (2 * GRID_USD) + ' instead of ' +
  (2 * GRID_USD - 0.02).toFixed(2) + '). Order totals are public and are rounded to multiples of U$ ' +
  GRID_USD.toFixed(2) + ', so that they say less about which establishment received the order; with such ' +
  'prices the totals of your orders are never rounded.';

export const NOT_GRID_PRICE_NOTICE =
  'This price is not a multiple of U$ ' + GRID_USD.toFixed(2) + '. It is accepted, but the totals of orders ' +
  'with it are rounded up or down: see the note above.';

// True for an empty field and for a multiple of the grid; false for any other price.
// Text that is not a number is left to the form's own validation.
export function isGridPrice(value) {
  return isOnGrid(value);
}
