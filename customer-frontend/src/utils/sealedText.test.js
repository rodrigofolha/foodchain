import nacl from 'tweetnacl';
import {
  MAX_ORDER_LINES, MAX_QUANTITY, MAX_ADDRESS_BYTES, ORDER_TEXT_BYTES, WORKER_TEXT_BYTES, OLDER_WORKER_TEXT_BYTES,
  DETAILS_TEXT_BYTES, orderText, readOrderText, workerText, olderWorkerText, readWorkerText, detailsText,
  readDetailsText, checkLines, checkAddress, isDoesNotFitError, sealForKey, isCompactSealed, walletCiphertext,
  openWithSecretKey, namedLines, itemsForDisplay, addressBytes,
} from './sealedText';
import { sealDetails, openDetails, pickupKeyFor, parseEstablishmentOrder, parseWorkerPayload } from './pickupSeal';

// This file is the same, byte for byte, in the three dApps.

const KEYS = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7));
const PUBLIC_KEY = Buffer.from(KEYS.publicKey).toString('base64');
const K = 'AAECAwQFBgcICQoLDA0ODw';
const S = '8OHSw7Sllod4aVpLPC0eDw';
const WORKER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

const ONE = [{ id: 0, quantity: 1, priceCents: 1 }];
const MOST = Array.from({ length: MAX_ORDER_LINES }, (_, i) => ({ id: 2147483647 - i, quantity: MAX_QUANTITY, priceCents: 9999999 }));
const SHORT = 'A';
const LONG = 'ã'.repeat(150); // 150 characters of 2 bytes
const WIDEST = '€'.repeat(150); // 150 characters of 3 bytes: 450 bytes
const IDS = [0, 9, 10, 99999];
const BYTES = (text) => Buffer.from(text, 'utf8').length;

describe('the fixed-width texts', () => {
  it('have one size in bytes for 1 item and the most, short and long addresses, and ids 0, 9, 10 and 99999', () => {
    const sizes = { order: new Set(), worker: new Set(), older: new Set(), details: new Set() };
    IDS.forEach((id) => [ONE, MOST].forEach((lines) => [SHORT, LONG, WIDEST].forEach((address) => {
      [K, null].forEach((secret) => sizes.order.add(BYTES(orderText({ restaurantId: id, pickupSecret: secret, lines: lines }))));
      sizes.worker.add(BYTES(workerText(id, S)));
      sizes.older.add(BYTES(olderWorkerText(id, address)));
      sizes.details.add(BYTES(detailsText(address, lines)));
    })));
    expect([...sizes.order]).toEqual([ORDER_TEXT_BYTES]);
    expect([...sizes.worker]).toEqual([WORKER_TEXT_BYTES]);
    expect([...sizes.older]).toEqual([OLDER_WORKER_TEXT_BYTES]);
    expect([...sizes.details]).toEqual([DETAILS_TEXT_BYTES]);
  });

  it('give back what was written, the padding stripped', () => {
    IDS.forEach((id) => [ONE, MOST].forEach((lines) => [SHORT, LONG, WIDEST, ' two  spaces '].forEach((address) => {
      expect(readOrderText(orderText({ restaurantId: id, pickupSecret: K, lines: lines }))).toEqual({ restaurantId: id, pickupSecret: K, lines: lines });
      expect(readOrderText(orderText({ restaurantId: id, pickupSecret: null, lines: lines }))).toEqual({ restaurantId: id, pickupSecret: null, lines: lines });
      expect(readWorkerText(workerText(id, S))).toEqual({ restaurantId: id, s: S });
      expect(readWorkerText(olderWorkerText(id, address))).toEqual({ restaurantId: id, deliveryAddress: address });
      expect(readDetailsText(detailsText(address, lines))).toEqual({ deliveryAddress: address, items: lines });
    })));
  });

  it('write an establishment without an id as no id', () => {
    expect(readOrderText(orderText({ restaurantId: null, pickupSecret: K, lines: ONE })).restaurantId).toBeNull();
    expect(readWorkerText(workerText(undefined, S))).toEqual({ restaurantId: null, s: S });
    expect(readWorkerText(workerText('42', S))).toEqual({ restaurantId: 42, s: S });
    expect(() => workerText('shop', S)).toThrow('Invalid establishment id');
  });

  it('are not mistaken for other texts', () => {
    expect(readOrderText('[{"name":"Tea"}]')).toBeNull();
    expect(readOrderText(orderText({ restaurantId: 1, pickupSecret: K, lines: ONE }).slice(1))).toBeNull();
    expect(readWorkerText('{"restaurantId":1,"s":"' + S + '"}')).toBeNull();
    expect(readDetailsText('{"deliveryAddress":"x","items":[]}')).toBeNull();
    // a line after the count that is not zeros
    const text = orderText({ restaurantId: 1, pickupSecret: K, lines: ONE });
    const broken = text.slice(0, text.length - 1) + '1';
    expect(readOrderText(broken)).toBeNull();
  });
});

describe('the limits', () => {
  it('refuse an order that does not fit, with a message for the customer', () => {
    const tooMany = Array.from({ length: MAX_ORDER_LINES + 1 }, (_, i) => ({ id: i, quantity: 1, priceCents: 100 }));
    expect(() => checkLines(tooMany)).toThrow('at most ' + MAX_ORDER_LINES);
    expect(() => checkLines([{ id: 1, quantity: MAX_QUANTITY + 1, priceCents: 100 }])).toThrow('from 1 to ' + MAX_QUANTITY);
    expect(() => checkLines([{ id: 1, quantity: 0, priceCents: 100 }])).toThrow('from 1 to ' + MAX_QUANTITY);
    expect(() => checkLines([{ id: 1, quantity: 1.5, priceCents: 100 }])).toThrow('from 1 to ' + MAX_QUANTITY);
    expect(() => checkLines([{ quantity: 1, priceCents: 100 }])).toThrow('no menu id');
    expect(() => checkLines([{ id: 1, quantity: 1, priceCents: 10000000 }])).toThrow('price');
    expect(() => checkLines([])).toThrow('no items');
    let caught = null;
    try { checkLines(tooMany); } catch (err) { caught = err; }
    expect(isDoesNotFitError(caught)).toBe(true);
    expect(isDoesNotFitError(new Error('other'))).toBe(false);
  });

  it('refuse an address longer than the field, in bytes', () => {
    expect(addressBytes(WIDEST)).toBe(MAX_ADDRESS_BYTES);
    expect(checkAddress(WIDEST)).toBe(WIDEST);
    expect(() => checkAddress(WIDEST + 'x')).toThrow('too long');
    expect(() => detailsText('x'.repeat(MAX_ADDRESS_BYTES + 1), ONE)).toThrow('too long');
  });
});

describe('sealing for an encryption key', () => {
  it('gives one length for every order text and opens again', () => {
    const lengths = new Set();
    IDS.forEach((id) => [ONE, MOST].forEach((lines) => [K, null].forEach((secret) => {
      const text = orderText({ restaurantId: id, pickupSecret: secret, lines: lines });
      const sealed = sealForKey(PUBLIC_KEY, text);
      expect(isCompactSealed(sealed)).toBe(true);
      lengths.add(sealed.length);
      expect(openWithSecretKey(KEYS.secretKey, sealed)).toBe(text);
    })));
    expect(lengths.size).toBe(1);
  });

  it('gives one length for every worker text', () => {
    const lengths = new Set(IDS.map((id) => sealForKey(PUBLIC_KEY, workerText(id, S)).length));
    expect(lengths.size).toBe(1);
    const older = new Set();
    IDS.forEach((id) => [SHORT, WIDEST].forEach((address) => older.add(sealForKey(PUBLIC_KEY, olderWorkerText(id, address)).length)));
    expect(older.size).toBe(1);
  });

  it('rebuilds the envelope that eth_decrypt takes', () => {
    const sealed = sealForKey(PUBLIC_KEY, workerText(9, S));
    const hex = walletCiphertext(sealed);
    expect(hex).toMatch(/^0x[0-9a-f]+$/);
    const envelope = JSON.parse(Buffer.from(hex.slice(2), 'hex').toString('utf8'));
    expect(envelope.version).toBe('x25519-xsalsa20-poly1305');
    const plain = nacl.box.open(Buffer.from(envelope.ciphertext, 'base64'), Buffer.from(envelope.nonce, 'base64'),
      Buffer.from(envelope.ephemPublicKey, 'base64'), KEYS.secretKey);
    expect(Buffer.from(plain).toString('utf8')).toBe(workerText(9, S));
    // any other string is given as it is
    expect(walletCiphertext('0x7b7d')).toBe('0x7b7d');
    expect(walletCiphertext('plain')).toBe('plain');
  });

  it('refuses a key that is not one', () => {
    expect(() => sealForKey('not a key', 'x')).toThrow('Invalid encryption key');
  });
});

describe('the readers of pickupSeal.js', () => {
  it('read the fixed texts and still read the earlier JSON', () => {
    expect(parseEstablishmentOrder(orderText({ restaurantId: 10, pickupSecret: K, lines: ONE })))
      .toEqual({ items: ONE, pickupSecret: K, restaurantId: 10, lines: true });
    expect(parseEstablishmentOrder(JSON.stringify({ items: [{ name: 'Tea', quantity: 1, price: 7 }], k: K })))
      .toEqual({ items: [{ name: 'Tea', quantity: 1, price: 7 }], pickupSecret: K });
    expect(parseWorkerPayload(workerText(0, S))).toEqual({ restaurantId: 0, s: S });
    expect(parseWorkerPayload(olderWorkerText(99999, 'Rua A'))).toEqual({ restaurantId: 99999, deliveryAddress: 'Rua A' });
    expect(parseWorkerPayload(JSON.stringify({ restaurantId: 3, s: S }))).toEqual({ restaurantId: 3, s: S });
  });

  it('seal the details text in one length and open it', () => {
    const pickupKey = pickupKeyFor(K, 7, WORKER);
    const lengths = new Set();
    [ONE, MOST].forEach((lines) => [SHORT, WIDEST].forEach((address) => {
      const { s, sealed } = sealDetails(pickupKey, detailsText(address, lines));
      lengths.add(sealed.length);
      expect(openDetails(pickupKey, s, sealed)).toEqual({ deliveryAddress: address, items: lines });
    }));
    expect(lengths.size).toBe(1);
  });
});

describe('items for display', () => {
  it('names the lines from the menu, and an item no longer on it by its id', () => {
    const menu = [{ id: 3, title: 'Tea', price: 5 }];
    expect(namedLines([{ id: 3, quantity: 2, priceCents: 450 }, { id: 4, quantity: 1, priceCents: 100 }], menu)).toEqual([
      { id: 3, name: 'Tea', quantity: 2, price: 4.5 },
      { id: 4, name: 'Item #4', quantity: 1, price: 1 },
    ]);
    expect(itemsForDisplay([{ name: 'Old', quantity: 1, price: 7 }], menu)).toEqual([{ name: 'Old', quantity: 1, price: 7 }]);
    expect(itemsForDisplay(null, menu)).toEqual([]);
  });
});
