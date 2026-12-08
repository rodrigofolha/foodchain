/**
 * Late release of the customer's data ("pickup key"), as the dApps do it since 2026-10-11.
 *
 * A port of customer-frontend/src/utils/pickupSeal.js and lateRelease.js (ES modules of the
 * dApps, read, not imported). The benchmarks use it to send the payloads the dApps send:
 *
 *   makeOrder, establishment's string:  encrypt(establishmentKey, { items, k })
 *   addInformation, first string:       encrypt(workerKey, { restaurantId, s })
 *   addInformation, second string:      "dcs1:" + base64url(secretbox({ deliveryAddress, items }))
 *                                       (key, nonce) = sha512("dcs1|" + pickupKey + "|" + s)
 *   pickupKey = "dcpk1:" + base64url(sha512("dcpk1|" + k + "|" + orderId + "|" + worker)[0..16))
 *
 * `encrypt` is x25519-xsalsa20-poly1305 of eth-sig-util, written as "0x" + hex(JSON).
 *
 *   node benchmarking/late-release.cjs     checks the port against the dApps' fixed vectors
 */

const nacl = require("tweetnacl");
const { encrypt, decrypt } = require("@metamask/eth-sig-util");

const VERSION = "x25519-xsalsa20-poly1305";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/; // 16 bytes in base64url
const PICKUP_KEY_PATTERN = /^dcpk1:[A-Za-z0-9_-]{22}$/;
const SEALED_PATTERN = /^dcs1:[A-Za-z0-9_-]+$/;

const toBase64Url = (bytes) => Buffer.from(bytes).toString("base64url");
const utf8 = (text) => new Uint8Array(Buffer.from(text, "utf8"));

// Same format as the dApps' utils/crypto.js encrypt and benchmarking/crypto.js encryptLocal
function encryptFor(publicKey, data) {
  const encryptedObject = encrypt({ publicKey, data: JSON.stringify(data), version: VERSION });
  return "0x" + Buffer.from(JSON.stringify(encryptedObject), "utf8").toString("hex");
}

// What MetaMask's eth_decrypt returns for a string of encryptFor, parsed
function decryptWith(privateKey, encoded) {
  const encryptedData = JSON.parse(Buffer.from(encoded.slice(2), "hex").toString("utf8"));
  return JSON.parse(decrypt({ encryptedData, privateKey: privateKey.replace(/^0x/, "") }));
}

function newPickupSecret() {
  return toBase64Url(nacl.randomBytes(16));
}

function pickupKeyFor(kText, orderId, workerAddress) {
  if (!TOKEN_PATTERN.test(kText)) throw new Error("Invalid pickup secret");
  if (!/^[0-9]+$/.test(String(orderId))) throw new Error("Invalid order id");
  if (!/^0x[0-9a-fA-F]{40}$/.test(workerAddress)) throw new Error("Invalid worker address");
  const h = nacl.hash(utf8("dcpk1|" + kText + "|" + String(orderId) + "|" + workerAddress.toLowerCase()));
  return "dcpk1:" + toBase64Url(h.subarray(0, 16));
}

function boxKeys(pickupKey, sText) {
  const h = nacl.hash(utf8("dcs1|" + pickupKey + "|" + sText));
  return { key: h.subarray(0, 32), nonce: h.subarray(32, 56) };
}

function sealDetailsWith(pickupKey, sText, details) {
  if (!PICKUP_KEY_PATTERN.test(pickupKey)) throw new Error("Invalid pickup key");
  if (!TOKEN_PATTERN.test(sText)) throw new Error("Invalid seal value");
  const keys = boxKeys(pickupKey, sText);
  return "dcs1:" + toBase64Url(nacl.secretbox(utf8(JSON.stringify(details)), keys.nonce, keys.key));
}

// Throws PICKUP_KEY_MISMATCH for a wrong key, a wrong `s` or a changed text
function openDetails(pickupKey, sText, sealed) {
  let details = null;
  if (PICKUP_KEY_PATTERN.test(pickupKey) && TOKEN_PATTERN.test(sText) && SEALED_PATTERN.test(sealed)) {
    const keys = boxKeys(pickupKey, sText);
    const plain = nacl.secretbox.open(new Uint8Array(Buffer.from(sealed.slice(5), "base64url")), keys.nonce, keys.key);
    if (plain) details = JSON.parse(Buffer.from(plain).toString("utf8"));
  }
  if (details === null || typeof details !== "object") throw new Error("PICKUP_KEY_MISMATCH");
  return details;
}

// Customer at checkout: the establishment's string of makeOrder carries the pickup secret
function establishmentOrderPayload(establishmentKey, items, pickupSecret) {
  return encryptFor(establishmentKey, { items, k: pickupSecret });
}

// Customer, for a committed worker: the two strings of Storage.addInformation (lateRelease.js sealForWorker)
function sealForWorker(workerKey, pickupSecret, orderId, workerAddress, restaurantId, deliveryAddress, items) {
  const s = toBase64Url(nacl.randomBytes(16));
  const sealed = sealDetailsWith(pickupKeyFor(pickupSecret, orderId, workerAddress), s, { deliveryAddress, items });
  return { first: encryptFor(workerKey, { restaurantId, s }), second: sealed };
}

// Worker, with the pickup key the establishment shows: opens the two strings
function openForWorker(workerPrivateKey, pickupKey, first, second) {
  const payload = decryptWith(workerPrivateKey, first);
  return { restaurantId: payload.restaurantId, ...openDetails(pickupKey, payload.s, second) };
}

// The fixed vectors of */src/utils/pickupSeal.test.js
function selfCheck() {
  const K = "AAECAwQFBgcICQoLDA0ODw";
  const S = "8OHSw7Sllod4aVpLPC0eDw";
  const WORKER_1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
  const WORKER_2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  const SEALED_ASCII = "dcs1:_-GiBwq5NkR5zdPWQH-VT26qQAmBsR5UOuOwON4iqB0UH2PwCUPaZ-2rp57AD8-f2gVauIEQuCDGWA";
  const details = { deliveryAddress: "1 Main St", items: [] };
  const checks = [
    ["pickup key, worker 1", pickupKeyFor(K, 7, WORKER_1) === "dcpk1:mHyYqQwT6_c5_b6cKAwtyQ"],
    ["pickup key, worker 2", pickupKeyFor(K, 7, WORKER_2) === "dcpk1:Vh32Dp3DFxebtDusHX79Hw"],
    ["pickup key, order 8", pickupKeyFor(K, 8, WORKER_1) === "dcpk1:TyUU_Dx67xB_93dg6izIAg"],
    ["sealing", sealDetailsWith(pickupKeyFor(K, 7, WORKER_1), S, details) === SEALED_ASCII],
    ["opening", JSON.stringify(openDetails(pickupKeyFor(K, 7, WORKER_1), S, SEALED_ASCII)) === JSON.stringify(details)],
  ];
  let refused = false;
  try { openDetails(pickupKeyFor(K, 7, WORKER_2), S, SEALED_ASCII); } catch (err) { refused = err.message === "PICKUP_KEY_MISMATCH"; }
  checks.push(["another worker's key is refused", refused]);
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length) throw new Error("late-release.cjs differs from the dApps' pickupSeal.js: " + failed.join(", "));
  return checks.length;
}

module.exports = {
  encryptFor, decryptWith, newPickupSecret, pickupKeyFor, sealDetailsWith, openDetails,
  establishmentOrderPayload, sealForWorker, openForWorker, selfCheck,
};

if (require.main === module) console.log(`late-release.cjs: ${selfCheck()} checks against the dApps' vectors passed`);
