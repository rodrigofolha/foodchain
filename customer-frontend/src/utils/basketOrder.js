// The order the checkout sends for a basket: its item lines (sealedText.js) and its total on the
// public grid (orderGrid.js).
import { checkLines } from './sealedText';
import { toCents, gridTotal } from './orderGrid';

/**
 * The item lines of the basket: menu id, quantity and unit price in cents. A basket entry holds
 * the price of its whole line (quantity x unit price, see Components/Item).
 */
export function basketLines(basket) {
  return (basket || []).map(function (item) {
    var quantity = item.quantity === undefined || item.quantity === null ? 1 : Number(item.quantity);
    var lineCents = toCents(item.price);
    return { id: item.id, quantity: quantity, priceCents: quantity > 0 ? Math.round(lineCents / quantity) : lineCents };
  });
}

/**
 * The names of the basket's items by menu id, in the form of the menu's items ({ id, title }),
 * kept with the order so that its page names the lines without asking the API.
 */
export function basketItemNames(basket) {
  var seen = {};
  var names = [];
  (basket || []).forEach(function (item) {
    if (!item || item.id === undefined || item.id === null || seen[String(item.id)]) return;
    if (typeof item.name !== 'string' || item.name === '') return;
    seen[String(item.id)] = true;
    names.push({ id: item.id, title: item.name });
  });
  return names;
}

/** True when `names` ({ id, title }) name every one of the lines. */
export function namesCoverLines(names, lines) {
  if (!Array.isArray(names) || !Array.isArray(lines)) return false;
  var byId = {};
  names.forEach(function (item) { if (item && item.title) byId[String(item.id)] = true; });
  return lines.every(function (line) { return byId[String(line.id)] === true; });
}

/** The item total of the lines, in cents. */
export function itemCentsOf(lines) {
  return lines.reduce(function (sum, line) { return sum + line.quantity * line.priceCents; }, 0);
}

/**
 * Everything the checkout needs before it asks the wallet: the lines, checked against the fixed
 * size of the sealed order, the item total and the total on the grid.
 * @returns {Object} { lines, itemCents, roundedCents, shiftCents, totalWei }
 * @throws with a message for the customer when the order cannot be placed
 */
export function orderPlan(basket) {
  var lines = checkLines(basketLines(basket));
  var cents = itemCentsOf(lines);
  return Object.assign({ lines: lines, itemCents: cents }, gridTotal(cents));
}

/** U$ with two decimals, from cents; with a sign when `signed`. */
export function formatCents(cents, signed) {
  var text = (Math.abs(cents) / 100).toFixed(2);
  if (!signed) return (cents < 0 ? '-' : '') + text;
  return (cents > 0 ? '+' : cents < 0 ? '-' : '') + text;
}
