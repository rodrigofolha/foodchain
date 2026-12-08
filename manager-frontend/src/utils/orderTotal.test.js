/* global BigInt */
import { listedItemCents, checkOrderTotal, sentTotalOf, recordShift, runningShift, runningShiftText } from './orderTotal';
import { parseEstablishmentOrder } from './pickupSeal';
import { orderText } from './sealedText';
import {
  sentOrder, resetSentOrder, isCreationLookup, creationLog, makeOrderTransaction, heldByOrder, abi, utils,
} from '../components/Order/orderTotalFixture';
import { CHAIN_ADDRESS } from '../services/config';

const K = 'AAECAwQFBgcICQoLDA0ODw';
const MENU = { restaurantId: 12, items: [{ id: 3, title: 'Tea', price: 7 }, { id: 4, title: 'Cake', price: '12.5' }] };
const usd = (cents) => BigInt(cents) * 10n ** 13n;
const order = (lines, restaurantId = 12) => parseEstablishmentOrder(orderText({ restaurantId: restaurantId, pickupSecret: K, lines: lines }));

beforeEach(() => {
  localStorage.clear();
  resetSentOrder();
});

describe('listedItemCents', () => {
  it('prices the lines at the menu, whatever price they carry', () => {
    expect(listedItemCents([{ id: 3, quantity: 2, priceCents: 1 }, { id: 4, quantity: 1, priceCents: 1 }], MENU.items)).toEqual({ cents: 2650 });
    expect(listedItemCents([{ id: 5, quantity: 1, priceCents: 100 }, { id: 6, quantity: 1, priceCents: 100 }], MENU.items)).toEqual({ missing: [5, 6] });
  });
});

describe('checkOrderTotal', () => {
  const lines = [{ id: 3, quantity: 2, priceCents: 700 }, { id: 4, quantity: 1, priceCents: 1250 }]; // U$26.50

  it('accepts |R - T| <= U$2.50 and gives R - T', () => {
    expect(checkOrderTotal(order(lines), MENU, usd(2500))).toEqual({ ok: true, itemCents: 2650, shiftCents: -150 });
    expect(checkOrderTotal(order(lines), MENU, usd(2500) - 1n).ok).toBe(false);
    expect(checkOrderTotal(order(lines), MENU, usd(3000)).message).toMatch(/differs from your prices/);
  });

  // Added 2026-11-26: R must be a positive multiple of the grid, whatever the Chain accepts
  it('refuses a total that is not a positive multiple of U$5.00, also when it is close to the prices', () => {
    const menu = { restaurantId: 12, items: [{ id: 3, title: 'Tea', price: 6.17 }] };
    const two = [{ id: 3, quantity: 2, priceCents: 617 }]; // U$12.34
    [usd(1234), usd(1250), usd(1000) + 1n, usd(1500) - 1n, 0n].forEach((sent) => {
      const result = checkOrderTotal(order(two), menu, sent);
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/is not a multiple of U\$ 5\.00/);
    });
    expect(checkOrderTotal(order(two), menu, usd(1000))).toEqual({ ok: true, itemCents: 1234, shiftCents: -234 });
  });

  it('accepts |R - T| = U$2.50 and refuses U$2.51, both ways', () => {
    const menuAt = (price) => ({ restaurantId: 12, items: [{ id: 4, title: 'Cake', price: price }] });
    const one = [{ id: 4, quantity: 1, priceCents: 1 }];
    expect(checkOrderTotal(order(one), menuAt(12.5), usd(1000)).ok).toBe(true);
    expect(checkOrderTotal(order(one), menuAt(12.5), usd(1500)).ok).toBe(true);
    expect(checkOrderTotal(order(one), menuAt(12.51), usd(1000)).message).toMatch(/differs from your prices/);
    expect(checkOrderTotal(order(one), menuAt(12.51), usd(1500)).ok).toBe(true);
    expect(checkOrderTotal(order(one), menuAt(12.49), usd(1500)).message).toMatch(/differs from your prices/);
    expect(checkOrderTotal(order(one), menuAt(12.49), usd(1000)).ok).toBe(true);
  });

  it('refuses what it cannot check', () => {
    expect(checkOrderTotal(parseEstablishmentOrder(JSON.stringify({ items: [{ name: 'Tea', quantity: 1, price: 7 }], k: K })), MENU, usd(500)).message).toMatch(/older format/);
    expect(checkOrderTotal(order(lines), null, usd(2500)).message).toMatch(/menu could not be read/);
    expect(checkOrderTotal(order(lines, 13), MENU, usd(2500)).message).toMatch(/another establishment/);
    expect(checkOrderTotal(order([{ id: 9, quantity: 1, priceCents: 500 }]), MENU, usd(500)).message).toMatch(/not on your menu \(id 9\)/);
    expect(checkOrderTotal(order(lines), MENU, null).message).toMatch(/could not be read from the chain/);
    // an order without an establishment id is priced as it is
    expect(checkOrderTotal(order(lines, null), MENU, usd(2500)).ok).toBe(true);
  });
});

describe('sentTotalOf', () => {
  const logWeb3 = (overrides) => Object.assign({
    utils: utils,
    eth: {
      abi: abi,
      getBlockNumber: async () => 100,
      getPastLogs: async (filter) => (isCreationLookup(filter) ? [creationLog(filter.address)] : []),
      getTransaction: async (hash) => makeOrderTransaction(hash),
      Contract: function () { this.methods = { getPayment: () => ({ call: async () => heldByOrder() }) }; },
    },
  }, overrides);
  const ORDER = '0x00000000000000000000000000000000000000aa';

  it('reads the total of the makeOrder call that created the order', async () => {
    sentOrder.total = usd(2500).toString();
    sentOrder.stipend = '2400000000000000';
    await expect(sentTotalOf(logWeb3(), CHAIN_ADDRESS, ORDER, 1)).resolves.toBe(usd(2500));
  });

  it('gives null for a transaction to another contract, one that holds another amount, or no log', async () => {
    sentOrder.to = '0x00000000000000000000000000000000000000ee';
    await expect(sentTotalOf(logWeb3(), CHAIN_ADDRESS, ORDER, 1)).resolves.toBeNull();
    resetSentOrder();
    const other = logWeb3();
    other.eth.Contract = function () { this.methods = { getPayment: () => ({ call: async () => ['1', '0', '0', '0'] }) }; };
    await expect(sentTotalOf(other, CHAIN_ADDRESS, ORDER, 1)).resolves.toBeNull();
    const none = logWeb3();
    none.eth.getPastLogs = async () => [];
    await expect(sentTotalOf(none, CHAIN_ADDRESS, ORDER, 1)).resolves.toBeNull();
    const down = logWeb3();
    down.eth.getPastLogs = async () => { throw new Error('network'); };
    await expect(sentTotalOf(down, CHAIN_ADDRESS, ORDER, 1)).resolves.toBeNull();
  });
});

describe('the running net shift', () => {
  it('sums R - T over the accepted orders, each once', () => {
    expect(runningShift()).toEqual({ orders: 0, cents: 0 });
    expect(runningShiftText(runningShift())).toMatch(/No accepted order has been counted/);
    recordShift(7, '0xAA', 150);
    recordShift(8, '0xbb', -250);
    recordShift(7, '0xaa', 150);
    expect(runningShift()).toEqual({ orders: 2, cents: -100 });
    expect(runningShiftText(runningShift())).toBe('Order totals are rounded to multiples of U$ 5.00. Over the 2 orders you accepted in this browser, the customers paid U$ 1.00 less than your prices. Prices in multiples of U$ 5.00 give totals that are not rounded.');
    recordShift(9, '0xcc', 100);
    expect(runningShiftText(runningShift())).toMatch(/paid the same as your prices/);
  });
});
