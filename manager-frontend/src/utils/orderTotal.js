/* global BigInt */
// The establishment's check of an order's total against the public grid (orderGrid.js).
//
// T is the sum of the order's item lines at the establishment's own menu prices (the prices
// sealed in the order are not used), R the total the customer sent to makeOrder, read from that
// transaction. The order is accepted only if R is a positive multiple of GRID_USD and
// |R - T| <= GRID_USD / 2, also on a Chain deployed without the grid or with a finer one. The difference R - T of every
// accepted order is kept in this browser, so that the establishment sees its running net shift.
import { GRID_USD, acceptsTotal, toCents, gridWei } from './orderGrid';
import { getLogsChunked } from './chainLogs';
import { readDeployment, writeDeployment } from './deploymentStorage';

var priceUtils = require('./priceUtils');

const SHIFTS_KEY = 'gridShifts';
const ORDER_ACTORS_EVENT = 'OrderActors(address,address,address,address)';
const NO_ACCOUNT_TOPIC = '0x' + '0'.repeat(64);
const MAKE_ORDER_SIGNATURE = 'makeOrder(address,uint256,uint256,string,string,address,address,uint256,string)';
const MAKE_ORDER_INPUTS = ['address', 'uint256', 'uint256', 'string', 'string', 'address', 'address', 'uint256', 'string'];
const GET_PAYMENT_ABI = [{
  inputs: [], name: 'getPayment',
  outputs: [{ type: 'uint256', name: '' }, { type: 'uint256', name: '' }, { type: 'uint256', name: '' }, { type: 'uint256', name: '' }],
  stateMutability: 'view', type: 'function',
}];

const WEI_PER_CENT = BigInt('10000000000000'); // 10^13

/**
 * T: the item lines at the menu's prices.
 * @param {Array} lines - [{ id, quantity, priceCents }] of the order
 * @param {Array} menuItems - the establishment's items ({ id, title, price }) from the API
 * @returns {Object} { cents } or { missing: [ids not on the menu] }
 */
export function listedItemCents(lines, menuItems) {
  var byId = {};
  (menuItems || []).forEach(function (item) {
    if (item && item.id !== undefined && item.id !== null) byId[String(item.id)] = item;
  });
  var missing = [];
  var cents = 0;
  lines.forEach(function (line) {
    var item = byId[String(line.id)];
    if (!item) {
      missing.push(line.id);
      return;
    }
    cents += line.quantity * toCents(item.price);
  });
  return missing.length > 0 ? { missing: missing } : { cents: cents };
}

/**
 * R: the total the customer sent to makeOrder, from the transaction that created the order (the
 * first OrderActors log of the order). It must be a direct call of Chain.makeOrder, and its total
 * less its stipend plus its fee must be what the order holds from the customer.
 * @returns {Promise<BigInt|null>} wei, or null when it could not be read or does not match
 */
export async function sentTotalOf(logWeb3, chainAddress, orderAddress, fromBlock) {
  try {
    // the log of Order.initialize: no establishment and no worker yet
    var logs = await getLogsChunked(logWeb3, {
      address: orderAddress, fromBlock: fromBlock || 0, toBlock: 'latest',
      topics: [logWeb3.utils.keccak256(ORDER_ACTORS_EVENT), null, NO_ACCOUNT_TOPIC, NO_ACCOUNT_TOPIC],
    });
    if (!logs || logs.length === 0) return null;
    var first = logs.slice().sort(function (a, b) {
      return Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex);
    })[0];
    var tx = await logWeb3.eth.getTransaction(first.transactionHash);
    if (!tx || !tx.to || String(tx.to).toLowerCase() !== String(chainAddress).toLowerCase()) return null;
    var input = String(tx.input || tx.data || '');
    var selector = logWeb3.eth.abi.encodeFunctionSignature(MAKE_ORDER_SIGNATURE);
    if (input.slice(0, 10).toLowerCase() !== selector.toLowerCase()) return null;
    var args = logWeb3.eth.abi.decodeParameters(MAKE_ORDER_INPUTS, '0x' + input.slice(10));
    var fee = BigInt(String(args[1]));
    var total = BigInt(String(args[2]));
    var stipend = BigInt(String(args[7]));
    var order = new logWeb3.eth.Contract(GET_PAYMENT_ABI, orderAddress);
    var held = await order.methods.getPayment().call();
    if (BigInt(String(held[0])) !== total - stipend + fee) return null;
    return total;
  } catch (_) {
    return null;
  }
}

function usd(cents) {
  return 'U$ ' + (Math.abs(cents) / 100).toFixed(2);
}

/**
 * The check before an order is accepted.
 * @param {Object} order - what the establishment decrypted (pickupSeal.js parseEstablishmentOrder:
 *   { items, pickupSecret, restaurantId, lines })
 * @param {Object|null} menu - { restaurantId, items } of the establishment, from the API
 * @param {BigInt|null} sentWei - R (sentTotalOf)
 * @returns {Object} { ok: true, itemCents, shiftCents } or { ok: false, message }
 */
export function checkOrderTotal(order, menu, sentWei) {
  if (!order || !order.lines) {
    return { ok: false, message: 'This order is in an older format: its items cannot be priced from your menu, so its total cannot be checked. Refuse it, and the customer is refunded.' };
  }
  if (!menu || !Array.isArray(menu.items)) {
    return { ok: false, message: 'Your menu could not be read from the server, so the total of this order cannot be checked. Nothing was sent. Reload the page and try again.' };
  }
  if (order.restaurantId !== null && order.restaurantId !== undefined &&
      menu.restaurantId !== null && menu.restaurantId !== undefined && String(order.restaurantId) !== String(menu.restaurantId)) {
    return { ok: false, message: 'This order names another establishment. Refuse it, and the customer is refunded.' };
  }
  // order.lines: the items are the lines of the fixed-width text
  var listed = listedItemCents(order.items, menu.items);
  if (listed.missing) {
    return { ok: false, message: 'This order has ' + (listed.missing.length === 1 ? 'an item' : 'items') + ' that ' + (listed.missing.length === 1 ? 'is' : 'are') + ' not on your menu (id ' + listed.missing.join(', ') + '). Refuse it, and the customer is refunded.' };
  }
  if (sentWei === null || sentWei === undefined) {
    return { ok: false, message: 'The total sent with this order could not be read from the chain. Nothing was sent. Try again in a moment.' };
  }
  var sent = BigInt(String(sentWei));
  if (sent <= 0n || sent % gridWei() !== 0n) {
    return {
      ok: false,
      message: 'The total the customer sent (U$ ' + priceUtils.weiToDollars(sent.toString()) + ') is not a multiple of U$ ' +
        GRID_USD.toFixed(2) + ', the rounding of every order total. Refuse it, and the customer is refunded.',
    };
  }
  if (!acceptsTotal(sentWei, listed.cents)) {
    return {
      ok: false,
      message: 'The total the customer sent (U$ ' + priceUtils.weiToDollars(sentWei.toString()) + ') differs from your prices for these items (' +
        usd(listed.cents) + ') by more than ' + usd(GRID_USD * 50) + '. Refuse it, and the customer is refunded.',
    };
  }
  var sentCents = Number(BigInt(String(sentWei)) / WEI_PER_CENT);
  return { ok: true, itemCents: listed.cents, shiftCents: sentCents - listed.cents };
}

// ─── The running net shift (localStorage, per deployment) ────────────────────

/** Keeps R - T (cents) of an accepted order; an order is counted once. */
export function recordShift(orderId, orderAddress, shiftCents) {
  var all = readDeployment(SHIFTS_KEY, {});
  all[String(orderId) + ':' + String(orderAddress).toLowerCase()] = shiftCents;
  writeDeployment(SHIFTS_KEY, all);
}

/** @returns {Object} { orders, cents }: the accepted orders counted and the sum of their R - T */
export function runningShift() {
  var all = readDeployment(SHIFTS_KEY, {});
  var keys = Object.keys(all);
  return {
    orders: keys.length,
    cents: keys.reduce(function (sum, key) { return sum + Number(all[key] || 0); }, 0),
  };
}

/** The line the Orders page shows. */
export function runningShiftText(shift) {
  if (!shift || shift.orders === 0) {
    return 'Order totals are rounded to multiples of U$ ' + GRID_USD.toFixed(2) + '. No accepted order has been counted in this browser yet.';
  }
  var direction = shift.cents > 0 ? 'more than' : shift.cents < 0 ? 'less than' : 'the same as';
  return 'Order totals are rounded to multiples of U$ ' + GRID_USD.toFixed(2) + '. Over the ' + shift.orders +
    (shift.orders === 1 ? ' order' : ' orders') + ' you accepted in this browser, the customers paid ' +
    (shift.cents === 0 ? '' : usd(shift.cents) + ' ') + direction + ' your prices. Prices in multiples of U$ ' +
    GRID_USD.toFixed(2) + ' give totals that are not rounded.';
}
