// The sealed strings that the dApps write on chain, in one fixed length each.
//
// What is sealed is written as text of fixed width and padded to one fixed size before it is
// encrypted, so that the length of every sealed string is the same for every order: it does not
// depend on the number of items, the delivery address or the ids. The sizes are chosen for the
// largest order and address the dApps accept; the customer dApp refuses an order that would not fit.
//
//   order text (makeOrder, both copies)   "B1" + establishment id + pickup secret + item lines
//   worker text (addInformation, first)   "W1" + establishment id + s
//   older worker text (read only)         "A1" + establishment id + delivery address
//   details text (addInformation, second) "D1" + item lines + delivery address
//
// An id is written with ID_DIGITS digits ("-" in every place when there is none), a pickup
// secret or `s` with its 22 characters ("." in every place when there is none), an item line as
// the menu id, the quantity and the unit price in cents, each with a fixed number of digits, and
// the unused lines as zeros. The delivery address comes last: its length in bytes, then its
// UTF-8 text, then spaces up to MAX_ADDRESS_BYTES.
//
// The two strings sealed for an encryption key (MetaMask's x25519-xsalsa20-poly1305) are written
// as "dcx1:" + base64url(nonce, ephemeral public key, ciphertext): the same encryption as
// eth-sig-util, without the hex of a JSON envelope. walletCiphertext rebuilds that envelope for
// eth_decrypt. Strings in the earlier formats are still read.
//
// This file is the same, byte for byte, in the three dApps.
import nacl from 'tweetnacl';

export const MAX_ORDER_LINES = 12;        // different items in one order
export const MAX_QUANTITY = 99;           // of one item
export const MAX_UNIT_CENTS = 9999999;    // the unit price of an item, U$ 99,999.99
// The address field of the customer dApp takes 150 characters, at most 3 bytes each in UTF-8
export const MAX_ADDRESS_BYTES = 450;

const ID_DIGITS = 10;                     // the API's ids are integers below 2^31
const QUANTITY_DIGITS = 2;
const PRICE_DIGITS = 7;
const COUNT_DIGITS = 2;
const LENGTH_DIGITS = 3;
const TOKEN_CHARS = 22;                   // 16 bytes in base64url
const LINE_CHARS = ID_DIGITS + QUANTITY_DIGITS + PRICE_DIGITS;
const LINES_CHARS = COUNT_DIGITS + MAX_ORDER_LINES * LINE_CHARS;
const ADDRESS_CHARS = LENGTH_DIGITS + MAX_ADDRESS_BYTES;
const NO_ID = '-'.repeat(ID_DIGITS);
const NO_TOKEN = '.'.repeat(TOKEN_CHARS);
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

const ORDER_TAG = 'B1';
const WORKER_TAG = 'W1';
const OLDER_WORKER_TAG = 'A1';
const DETAILS_TAG = 'D1';

// Sizes in bytes of the four texts (all of them ASCII except the address)
export const ORDER_TEXT_BYTES = 2 + ID_DIGITS + TOKEN_CHARS + LINES_CHARS;
export const WORKER_TEXT_BYTES = 2 + ID_DIGITS + TOKEN_CHARS;
export const OLDER_WORKER_TEXT_BYTES = 2 + ID_DIGITS + ADDRESS_CHARS;
export const DETAILS_TEXT_BYTES = 2 + LINES_CHARS + ADDRESS_CHARS;

export const SEALED_PREFIX = 'dcx1:';
const VERSION = 'x25519-xsalsa20-poly1305';
const COMPACT_PATTERN = /^dcx1:[A-Za-z0-9_-]+$/;

// ─── Errors ──────────────────────────────────────────────────────────────────

// An order or an address that does not fit the fixed size. The message is for the customer.
function doesNotFit(message) {
  var err = new Error(message);
  err.code = 'ORDER_DOES_NOT_FIT';
  return err;
}

export function isDoesNotFitError(err) {
  return !!err && err.code === 'ORDER_DOES_NOT_FIT';
}

// ─── UTF-8 and base64 (TextEncoder is missing in some test environments) ─────

function toUtf8(text) {
  var out = [];
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      var low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd; // a surrogate without its pair
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    } else if (c < 0x10000) {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    } else {
      out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
  }
  return new Uint8Array(out);
}

// Returns null for bytes that are not valid UTF-8.
function fromUtf8(bytes) {
  var out = '';
  var i = 0;
  while (i < bytes.length) {
    var b = bytes[i++];
    var extra;
    var c;
    var min;
    if (b < 0x80) { extra = 0; c = b; min = 0; }
    else if (b >= 0xc0 && b < 0xe0) { extra = 1; c = b & 31; min = 0x80; }
    else if (b >= 0xe0 && b < 0xf0) { extra = 2; c = b & 15; min = 0x800; }
    else if (b >= 0xf0 && b < 0xf8) { extra = 3; c = b & 7; min = 0x10000; }
    else return null;
    for (; extra > 0; extra--) {
      if (i >= bytes.length || (bytes[i] & 0xc0) !== 0x80) return null;
      c = (c << 6) | (bytes[i++] & 63);
    }
    if (c < min || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) return null;
    if (c < 0x10000) {
      out += String.fromCharCode(c);
    } else {
      c -= 0x10000;
      out += String.fromCharCode(0xd800 + (c >> 10), 0xdc00 + (c & 1023));
    }
  }
  return out;
}

var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
var B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function encodeBase64(bytes, alphabet, pad) {
  var out = '';
  for (var i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i];
    var b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    var b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += alphabet[b0 >> 2];
    out += alphabet[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? alphabet[((b1 & 15) << 2) | (b2 >> 6)] : (pad ? '=' : '');
    out += i + 2 < bytes.length ? alphabet[b2 & 63] : (pad ? '=' : '');
  }
  return out;
}

// Returns null for text that is not in the alphabet.
function decodeBase64(text, alphabet) {
  var clean = String(text).replace(/=+$/, '');
  if (clean.length % 4 === 1) return null;
  var out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  var acc = 0;
  var bits = 0;
  var n = 0;
  for (var i = 0; i < clean.length; i++) {
    var v = alphabet.indexOf(clean[i]);
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 255;
      acc &= (1 << bits) - 1;
    }
  }
  return out;
}

function toHex(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
  return out;
}

// ─── Fixed-width fields ──────────────────────────────────────────────────────

function digits(value, width) {
  var text = String(value);
  while (text.length < width) text = '0' + text;
  return text;
}

function isWhole(value, max) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

// An id of the API as a number, or null when it is not one
function idNumber(value) {
  if (typeof value === 'number') return isWhole(value, Math.pow(10, ID_DIGITS) - 1) ? value : null;
  if (typeof value === 'string' && /^[0-9]{1,10}$/.test(value)) return Number(value);
  return null;
}

function idField(id) {
  if (id === null || id === undefined || id === '') return NO_ID;
  var n = idNumber(id);
  if (n === null) throw new Error('Invalid establishment id');
  return digits(n, ID_DIGITS);
}

function readIdField(text) {
  if (text === NO_ID) return null;
  if (!/^[0-9]{10}$/.test(text)) return undefined;
  return Number(text);
}

function tokenField(token) {
  if (token === null || token === undefined) return NO_TOKEN;
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) throw new Error('Invalid secret');
  return token;
}

function readTokenField(text) {
  if (text === NO_TOKEN) return null;
  return TOKEN_PATTERN.test(text) ? text : undefined;
}

/**
 * The item lines of an order, checked against the fixed size.
 * @param {Array} lines - [{ id, quantity, priceCents }]
 * @throws an error for which isDoesNotFitError is true when the order does not fit
 */
export function checkLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) throw doesNotFit('The order has no items.');
  if (lines.length > MAX_ORDER_LINES) {
    throw doesNotFit('This order has ' + lines.length + ' different items; an order can have at most ' +
      MAX_ORDER_LINES + '. Remove some, and order them separately.');
  }
  lines.forEach(function (line) {
    if (!line || idNumber(line.id) === null) {
      throw doesNotFit('An item of this order has no menu id. Empty the basket and add the items again.');
    }
    if (!isWhole(line.quantity, MAX_QUANTITY) || line.quantity < 1) {
      throw doesNotFit('An order can have from 1 to ' + MAX_QUANTITY + ' of one item.');
    }
    if (!isWhole(line.priceCents, MAX_UNIT_CENTS)) {
      throw doesNotFit('An item of this order has a price this dApp cannot send (at most U$ 99,999.99 each).');
    }
  });
  return lines;
}

function linesField(lines) {
  checkLines(lines);
  var text = digits(lines.length, COUNT_DIGITS);
  for (var i = 0; i < MAX_ORDER_LINES; i++) {
    var line = lines[i];
    text += line
      ? digits(idNumber(line.id), ID_DIGITS) + digits(line.quantity, QUANTITY_DIGITS) + digits(line.priceCents, PRICE_DIGITS)
      : digits(0, LINE_CHARS);
  }
  return text;
}

// Returns the lines, or null when the field is malformed
function readLinesField(text) {
  if (text.length !== LINES_CHARS || !/^[0-9]+$/.test(text)) return null;
  var count = Number(text.slice(0, COUNT_DIGITS));
  if (count < 1 || count > MAX_ORDER_LINES) return null;
  var lines = [];
  for (var i = 0; i < MAX_ORDER_LINES; i++) {
    var at = COUNT_DIGITS + i * LINE_CHARS;
    var line = text.slice(at, at + LINE_CHARS);
    if (i < count) {
      var quantity = Number(line.slice(ID_DIGITS, ID_DIGITS + QUANTITY_DIGITS));
      if (quantity < 1) return null;
      lines.push({
        id: Number(line.slice(0, ID_DIGITS)),
        quantity: quantity,
        priceCents: Number(line.slice(ID_DIGITS + QUANTITY_DIGITS)),
      });
    } else if (line !== digits(0, LINE_CHARS)) {
      return null;
    }
  }
  return lines;
}

/** The delivery address in bytes of UTF-8, to check it before anything is sealed. */
export function addressBytes(address) {
  return toUtf8(String(address)).length;
}

/**
 * @throws an error for which isDoesNotFitError is true when the address is too long
 */
export function checkAddress(address) {
  if (typeof address !== 'string') throw doesNotFit('There is no delivery address.');
  if (addressBytes(address) > MAX_ADDRESS_BYTES) {
    throw doesNotFit('The delivery address is too long: it can have at most ' + MAX_ADDRESS_BYTES +
      ' bytes (150 characters, fewer with accents or symbols). Shorten it and send it again.');
  }
  return address;
}

function addressField(address) {
  checkAddress(address);
  var n = addressBytes(address);
  var padding = '';
  for (var i = n; i < MAX_ADDRESS_BYTES; i++) padding += ' ';
  return digits(n, LENGTH_DIGITS) + address + padding;
}

// The address of a field at the end of a text, or null when it is malformed
function readAddressField(text) {
  if (!/^[0-9]{3}/.test(text)) return null;
  var n = Number(text.slice(0, LENGTH_DIGITS));
  var bytes = toUtf8(text.slice(LENGTH_DIGITS));
  if (n > MAX_ADDRESS_BYTES || bytes.length !== MAX_ADDRESS_BYTES) return null;
  for (var i = n; i < bytes.length; i++) if (bytes[i] !== 32) return null;
  return fromUtf8(bytes.subarray(0, n));
}

// ─── The four texts ──────────────────────────────────────────────────────────

/**
 * The text sealed in makeOrder, for the establishment (with the pickup secret) and for the
 * customer (without it). ORDER_TEXT_BYTES long.
 * @param {Object} order - { restaurantId, pickupSecret (or null), lines: [{ id, quantity, priceCents }] }
 */
export function orderText(order) {
  return ORDER_TAG + idField(order.restaurantId) + tokenField(order.pickupSecret) + linesField(order.lines);
}

/** @returns {Object|null} { restaurantId, pickupSecret, lines } of an order text, null for any other text */
export function readOrderText(text) {
  if (typeof text !== 'string' || text.length !== ORDER_TEXT_BYTES || text.slice(0, 2) !== ORDER_TAG) return null;
  var restaurantId = readIdField(text.slice(2, 2 + ID_DIGITS));
  var pickupSecret = readTokenField(text.slice(2 + ID_DIGITS, 2 + ID_DIGITS + TOKEN_CHARS));
  var lines = readLinesField(text.slice(2 + ID_DIGITS + TOKEN_CHARS));
  if (restaurantId === undefined || pickupSecret === undefined || !lines) return null;
  return { restaurantId: restaurantId, pickupSecret: pickupSecret, lines: lines };
}

/** The first string of addInformation, for the worker's key: the establishment and `s`. WORKER_TEXT_BYTES long. */
export function workerText(restaurantId, s) {
  if (s === null || s === undefined) throw new Error('Invalid seal value');
  return WORKER_TAG + idField(restaurantId) + tokenField(s);
}

/**
 * The first string of addInformation that an earlier version sent when the order had no pickup
 * secret in the customer's browser: the establishment and the delivery address, for the worker's
 * key. OLDER_WORKER_TEXT_BYTES long. Such strings are still read; the dApps now send workerText
 * on both paths (lateRelease.js sealForWorkerKeyOnly).
 */
export function olderWorkerText(restaurantId, deliveryAddress) {
  return OLDER_WORKER_TAG + idField(restaurantId) + addressField(deliveryAddress);
}

/** @returns {Object|null} { restaurantId, s } or { restaurantId, deliveryAddress }, null for any other text */
export function readWorkerText(text) {
  if (typeof text !== 'string') return null;
  if (text.length === WORKER_TEXT_BYTES && text.slice(0, 2) === WORKER_TAG) {
    var restaurantId = readIdField(text.slice(2, 2 + ID_DIGITS));
    var s = readTokenField(text.slice(2 + ID_DIGITS));
    if (restaurantId === undefined || !s) return null;
    return { restaurantId: restaurantId, s: s };
  }
  if (text.slice(0, 2) === OLDER_WORKER_TAG) {
    var id = readIdField(text.slice(2, 2 + ID_DIGITS));
    var address = readAddressField(text.slice(2 + ID_DIGITS));
    if (id === undefined || address === null) return null;
    return { restaurantId: id, deliveryAddress: address };
  }
  return null;
}

/** The second string of addInformation before it is sealed: the items and the address. DETAILS_TEXT_BYTES long. */
export function detailsText(deliveryAddress, lines) {
  return DETAILS_TAG + linesField(lines) + addressField(deliveryAddress);
}

/** @returns {Object|null} { deliveryAddress, items } (items: the lines), null for any other text */
export function readDetailsText(text) {
  if (typeof text !== 'string' || text.slice(0, 2) !== DETAILS_TAG) return null;
  var lines = readLinesField(text.slice(2, 2 + LINES_CHARS));
  var address = readAddressField(text.slice(2 + LINES_CHARS));
  if (!lines || address === null) return null;
  return { deliveryAddress: address, items: lines };
}

// ─── Sealing for an encryption key ───────────────────────────────────────────

/**
 * Encrypts `text` for a MetaMask encryption key (base64), as eth-sig-util's
 * x25519-xsalsa20-poly1305, and writes it in the compact form.
 */
export function sealForKey(encryptPublicKey, text) {
  var publicKey = decodeBase64(encryptPublicKey, B64);
  if (!publicKey || publicKey.length !== nacl.box.publicKeyLength) throw new Error('Invalid encryption key');
  var ephemeral = nacl.box.keyPair();
  var nonce = nacl.randomBytes(nacl.box.nonceLength);
  var box = nacl.box(toUtf8(text), nonce, publicKey, ephemeral.secretKey);
  var all = new Uint8Array(nonce.length + ephemeral.publicKey.length + box.length);
  all.set(nonce, 0);
  all.set(ephemeral.publicKey, nonce.length);
  all.set(box, nonce.length + ephemeral.publicKey.length);
  return SEALED_PREFIX + encodeBase64(all, B64URL, false);
}

export function isCompactSealed(text) {
  return typeof text === 'string' && COMPACT_PATTERN.test(text);
}

/**
 * What to give eth_decrypt: the hex of the JSON envelope for a compact string, any other
 * string as it is.
 */
export function walletCiphertext(text) {
  if (!isCompactSealed(text)) return text;
  var all = decodeBase64(text.slice(SEALED_PREFIX.length), B64URL);
  var head = nacl.box.nonceLength + nacl.box.publicKeyLength;
  if (!all || all.length <= head + nacl.box.overheadLength) throw new Error('Malformed sealed text');
  var envelope = {
    version: VERSION,
    nonce: encodeBase64(all.subarray(0, nacl.box.nonceLength), B64, true),
    ephemPublicKey: encodeBase64(all.subarray(nacl.box.nonceLength, head), B64, true),
    ciphertext: encodeBase64(all.subarray(head), B64, true),
  };
  return '0x' + toHex(toUtf8(JSON.stringify(envelope)));
}

/** Opens a compact string with a raw x25519 secret key (tests and benchmarks; the dApps use eth_decrypt). */
export function openWithSecretKey(secretKey, text) {
  if (!isCompactSealed(text)) return null;
  var all = decodeBase64(text.slice(SEALED_PREFIX.length), B64URL);
  var head = nacl.box.nonceLength + nacl.box.publicKeyLength;
  if (!all || all.length <= head) return null;
  var plain = nacl.box.open(all.subarray(head), all.subarray(0, nacl.box.nonceLength),
    all.subarray(nacl.box.nonceLength, head), secretKey);
  return plain ? fromUtf8(plain) : null;
}

// ─── Items for display ───────────────────────────────────────────────────────

/**
 * The item lines with the names of a menu ([{ id, title, price }] from the API), for display:
 * [{ id, name, quantity, price }], price being the unit price in U$ sealed in the order. An item
 * that is no longer on the menu is shown by its id.
 */
export function namedLines(lines, menuItems) {
  var byId = {};
  (menuItems || []).forEach(function (item) {
    if (item && item.id !== undefined && item.id !== null) byId[String(item.id)] = item;
  });
  return lines.map(function (line) {
    var item = byId[String(line.id)];
    return {
      id: line.id,
      name: item && item.title ? item.title : 'Item #' + line.id,
      quantity: line.quantity,
      price: line.priceCents / 100,
    };
  });
}

// True for an item line of a fixed-width text (no name, a unit price in cents)
export function isItemLine(item) {
  return !!item && typeof item === 'object' && typeof item.priceCents === 'number' && item.name === undefined;
}

/**
 * Items as the pages show them ({ name, quantity, price }): the lines of a fixed-width text with
 * the names of the menu (namedLines), the items of an older order as they are.
 */
export function itemsForDisplay(items, menuItems) {
  if (!Array.isArray(items)) return [];
  return items.length > 0 && items.every(isItemLine) ? namedLines(items, menuItems) : items;
}
