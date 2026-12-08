import { basketLines, itemCentsOf, orderPlan, formatCents, basketItemNames, namesCoverLines } from './basketOrder';
import { MAX_ORDER_LINES } from './sealedText';

describe('basketLines', () => {
  it('takes the unit price from the price of the whole line', () => {
    expect(basketLines([{ id: 3, name: 'Tea', quantity: 1, price: 7.98 }, { id: 4, name: 'Cake', quantity: 3, price: '13.50' }]))
      .toEqual([{ id: 3, quantity: 1, priceCents: 798 }, { id: 4, quantity: 3, priceCents: 450 }]);
    // an entry without a quantity is one item
    expect(basketLines([{ id: 5, price: '20.00' }])).toEqual([{ id: 5, quantity: 1, priceCents: 2000 }]);
  });
});

describe('orderPlan', () => {
  it('rounds the item total to the grid and gives the difference', () => {
    const plan = orderPlan([{ id: 3, quantity: 1, price: 7.98 }, { id: 4, quantity: 3, price: '13.50' }]);
    expect(itemCentsOf(plan.lines)).toBe(2148);
    expect(plan).toMatchObject({ itemCents: 2148, roundedCents: 2000, shiftCents: -148, totalWei: '20000000000000000' });
  });

  it('refuses a basket that does not fit, or whose total rounds to 0, before the wallet is asked', () => {
    const many = Array.from({ length: MAX_ORDER_LINES + 1 }, (_, i) => ({ id: i, quantity: 1, price: 5 }));
    expect(() => orderPlan(many)).toThrow('at most ' + MAX_ORDER_LINES);
    expect(() => orderPlan([{ name: 'Tea', quantity: 1, price: 20 }])).toThrow('no menu id');
    expect(() => orderPlan([{ id: 1, quantity: 1, price: 2.5 }])).toThrow('cannot be placed');
  });
});

describe('formatCents', () => {
  it('writes U$ with two decimals, with a sign when asked', () => {
    expect(formatCents(2000)).toBe('20.00');
    expect(formatCents(-148, true)).toBe('-1.48');
    expect(formatCents(102, true)).toBe('+1.02');
    expect(formatCents(0, true)).toBe('0.00');
  });
});

// Added 2026-11-26: the names kept with the order
describe('basketItemNames and namesCoverLines', () => {
  it('keeps one name per menu id, in the form of the menu, and says whether they name every line', () => {
    const basket = [{ id: 7, name: 'Tea', quantity: 2, price: '4.00' }, { id: 0, name: 'Cake', quantity: 1, price: '5' }, { id: 7, name: 'Tea', quantity: 1, price: '2' }, { id: 9, quantity: 1, price: '1' }];
    const names = basketItemNames(basket);
    expect(names).toEqual([{ id: 7, title: 'Tea' }, { id: 0, title: 'Cake' }]);
    expect(namesCoverLines(names, [{ id: 7, quantity: 2, priceCents: 200 }, { id: 0, quantity: 1, priceCents: 500 }])).toBe(true);
    expect(namesCoverLines(names, [{ id: 9, quantity: 1, priceCents: 100 }])).toBe(false);
    expect(namesCoverLines(undefined, [{ id: 7, quantity: 1, priceCents: 1 }])).toBe(false);
    expect(basketItemNames(null)).toEqual([]);
  });
});
