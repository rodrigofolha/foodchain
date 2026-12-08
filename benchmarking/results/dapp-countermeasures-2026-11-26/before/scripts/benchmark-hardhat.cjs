/**
 * FoodChain Benchmark — Privacy vs No-Privacy, local Hardhat network
 *
 * Deploys both contract sets on the in-process Hardhat network and runs full
 * order cycles, recording gas and latency per operation. There is no other
 * traffic and no RPC delay, so gasUsed is deterministic up to calldata bytes
 * (random secrets, proofs). It complements the Sepolia runs
 * (benchmark-privacy.js / benchmark-no-privacy.js), and uses the same
 * operation names (see generate-report.js).
 *
 * Privacy cycle (15 operations, * = off-chain, gasUsed 0):
 *   stealthDerivation*, stealthAnnounce, makeOrder, poolDeposit,
 *   zkProof_mergeWithdraw*, poolWithdraw, prepareOrder, confirmIntention,
 *   sealDetails*, addInformation, openDetails*, pickupOrder, deliveryOrder,
 *   rateOrder_client, rateOrder_restaurant
 * No-privacy cycle (7 operations):
 *   makeOrder, prepareOrder, confirmIntention, pickupOrder, deliveryOrder,
 *   rateOrder_client, rateOrder_restaurant
 *
 * Senders follow the dApps: the establishment's stealth wallet sends its own
 * pool withdrawal (paid from the makeOrder gas stipend), prepareOrder,
 * pickupOrder and its rating, each with a gas limit of the node's estimate x 1.2
 * and a legacy gas price (manager-frontend/src/utils/oneTimeSend.js). The
 * withdrawal is the delivery fee plus gasPrice x 3,150,000 x 1.5
 * (utils/orderFunding.js). The establishment's main wallet only funds the
 * pool (depositPayment) and never names the stealth address. Handover
 * confirmations are EIP-191 signatures over Chain.handoverDigest. The only
 * proof of a cycle is the pool withdrawal's: a real Groth16 proof, verified
 * on-chain. Ratings are ordinary calls (Chain.rateOrder), in the clear.
 *
 * Payloads are the dApps' (late-release.cjs): the establishment's item string
 * carries the pickup secret; the worker gets a short ciphertext and a sealed
 * text through the Information event of Storage, and opens them with the pickup
 * key the establishment derives after checking the worker's signed pickup
 * confirmation.
 *
 * GlobalReputation keeps one global note tree for the payment pool (depth 25,
 * NoteAdded events). The withdrawal proof is built from those events, as the
 * dApps do. Every past root stays valid (mapping, O(1)).
 *
 * After the cycles the script measures the paths that are not in a normal cycle
 * (a worker leaving before pickup and a second worker concluding, a replacement,
 * a leaving after pickup, the ratings after a leaving), cash-out withdrawals
 * of one fixed denomination, and every ending of an order with and without a
 * payment commitment (with one, whatever the order pays its establishment is a
 * note in the pool, inserted by the transaction that ends the order).
 *
 * With a payment commitment the establishment also deposits the settlement fee S in prepareOrder,
 * by the manager dApp's rule (NOTE_GAS of Chain x the legacy gas price of prepareOrder x 3/2,
 * withdrawn from the pool with the funding). Any ending that inserts the note pays its sender the
 * gas that the note used (measured by the order) at the ending's gas price, at most the cap (S, or
 * NOTE_GAS x that price if less); the note holds the rest of S beyond the cap and the one-time
 * address gets the rest of the cap. An ending that inserts no note gives S back to that address.
 *
 * The comparison. The network is then taken back to its state before cycle 1 and
 * the same cycles are run again from there, once per variant:
 *   baseline (a)  contracts/contracts_no_privacy, with what a system without privacy
 *                 must publish: the item list and the delivery address in the clear,
 *                 as one JSON string in makeOrder (the only field the baseline has)
 *   baseline (b)  the privacy contracts with every mechanism switched off: no
 *                 announcement, the establishment's own account, no stipend, payment
 *                 commitment zero and no pool calls, the same plain string, a zero
 *                 key at confirmIntention, no addInformation
 *   one mechanism switched off at a time, and one switched on at a time
 * Every variant starts from the same snapshot, so its cycle 1 is the first cycle of
 * the deployment and its notes use the same leaves as far as it inserts any.
 *
 * Usage:
 *   npx hardhat run benchmarking/benchmark-hardhat.cjs
 *
 * Environment:
 *   ITERATIONS=10            Full order cycles per variant (default 10)
 *   WARMUP_LEAVES=0          Default for WARMUP_NOTES
 *   WARMUP_NOTES             Notes deposited into the note tree before measuring (0 = fresh tree)
 *   WARMUP_DELIVERIES=0      Deliveries (with both ratings) the courier concluded before measuring
 *                            (0 = cycle 1 is the first cycle of a new worker)
 *   NOTE_START_INDEX=0       Leaf index of the first note of the run (0 = the tree as deployed). A tree
 *                            that already holds that many leaves is installed in the contract's storage
 *                            (hardhat_setStorageAt): the dummy note at index 0, empty leaves up to
 *                            2^top - 1 (top = highest bit of the index), and one given node for every
 *                            other left subtree. The withdrawal proofs stay real proofs against the
 *                            roots the contract computes. In-process network only.
 *   DENOMINATION             GlobalReputation denomination in wei (default 0.001 ETH, as deploy_all.js)
 *   ENDINGS=1                0 skips the endings
 *   ENDING_ORDERS=3          Orders with a payment commitment per ending (one more is run without)
 *   ENDING_BASE_FEE_GWEI=1   Base fee of the blocks of every acceptance and every ending of the endings,
 *                            which are sent at that price with no tip (the sender's net gas exact)
 *   NOTE_GAS                 Chain's NOTE_GAS (default scripts/settlement_fee.js)
 *   VARIANTS=1               0 skips the comparison (baselines and mechanism variants)
 *   OUT_DIR                  Where the report, the CSV and the JSON summary go (default benchmarking/results)
 */

const hre = require("hardhat");
const { buildPoseidon } = require("circomlibjs");
const snarkjs = require("snarkjs");
const EC = require("elliptic").ec;
const { getEncryptionPublicKey } = require("@metamask/eth-sig-util");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { performance } = require("perf_hooks");
const lateRelease = require("./late-release.cjs");
const { HASHER, hasherFactory, checkHasher } = require("../scripts/hasher.js");
const { noteGasFromEnv, settlementFeeFor, reimbursementCap } = require("../scripts/settlement_fee.js");

const { ethers } = hre;

const ITERATIONS = parseInt(process.env.ITERATIONS || "10", 10);
const WARMUP_LEAVES = parseInt(process.env.WARMUP_LEAVES || "0", 10);
const WARMUP_NOTES = parseInt(process.env.WARMUP_NOTES || String(WARMUP_LEAVES), 10);
const WARMUP_DELIVERIES = parseInt(process.env.WARMUP_DELIVERIES || "0", 10);
const NOTE_START_INDEX = parseInt(process.env.NOTE_START_INDEX || "0", 10);
const DENOMINATION = process.env.DENOMINATION || ethers.parseEther("0.001").toString();
const RUN_ENDINGS = process.env.ENDINGS !== "0";
const ENDING_ORDERS = parseInt(process.env.ENDING_ORDERS || "3", 10);
const RUN_VARIANTS = process.env.VARIANTS !== "0";
const NOTE_GAS = noteGasFromEnv();
const ENDING_BASE_FEE = ethers.parseUnits(process.env.ENDING_BASE_FEE_GWEI || "1", "gwei");

// ─── Constants ────────────────────────────────────────────────────────────────

const NOTE_TREE_DEPTH = 25;                    // Reputation.NOTE_TREE_DEPTH (global payment-pool tree)
// Storage slots of GlobalReputation's note tree (checked against the deployed contract before use)
const NOTE_ROOT_SLOT = 2n;
const NOTE_NEXT_INDEX_SLOT = 3n;
const NOTE_FILLED_SLOT = 4n;                   // noteFilledSubtrees[0..24]
const SNARK_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const CURVE_ORDER = BigInt("0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141");
const HANDOVER_PICKUP = 1;
const HANDOVER_DELIVERY = 2;

const WEI_PER_DOLLAR = 10n ** 15n;             // 1 USD = 10^15 wei (as the dApps)
const TOTAL_PRICE = 10n * WEI_PER_DOLLAR;      // food total (must cover the gas stipend)
const DELIVERY_FEE = 1n * WEI_PER_DOLLAR;      // delivery fee = establishment collateral
const POOL_DEPOSIT = ethers.parseEther("0.02"); // one pool note per cycle (covers the withdrawal at the network's gas price)
const CASHOUT_DENOMINATION = 10n * WEI_PER_DOLLAR; // manager-frontend/src/utils/cashout.js CASHOUT_POLICY.denominationUsd
const SCORE_CLIENT = 4;
const SCORE_RESTAURANT = 5;
// GlobalReputation.orderRatings outcome
const LEFT_BEFORE_PICKUP = 1n;
const LEFT_AFTER_PICKUP = 2n;
const DELIVERED = 3n;

// Gas figures taken from the dApps
const STIPEND_GAS = 1600000n;                  // customer-frontend/src/utils/stealth.js estimateGasStipend
const STIPEND_BUFFER_NUM = 3n;                 // x1.5 price buffer
const STIPEND_BUFFER_DEN = 2n;
// manager-frontend/src/utils/orderFunding.js: the one-time address withdraws the delivery fee, the
// settlement fee (with a payment commitment) and a gas budget of gasPrice x ORDER_GAS_BUDGET x 3/2
// (room for a rise of the gas price)
const ORDER_GAS_BUDGET = 3150000n;
const fundingFor = (gasPrice, settlementFee = 0n) => DELIVERY_FEE + settlementFee + (gasPrice * ORDER_GAS_BUDGET * 3n) / 2n;
// The settlement fee of the dApp's rule for the legacy gas price that prepareOrder pays: from the
// one-time address, eth_gasPrice of now (stealthOverrides). From the establishment's own account (a
// variant without the one-time address) the dApp sends web3's fee settings, twice the base fee plus a
// priority fee of 2.5 gwei, and S is NOTE_GAS x that maxFeePerGas (walletFees of orderFunding.js).
const WALLET_PRIORITY_FEE = 2500000000n;
async function walletFees() {
  const maxFeePerGas = (await ethers.provider.getBlock("latest")).baseFeePerGas * 2n + WALLET_PRIORITY_FEE;
  return { maxFeePerGas, maxPriorityFeePerGas: WALLET_PRIORITY_FEE };
}
// manager-frontend/src/utils/oneTimeSend.js: gas limit of a transaction of the one-time
// address = the node's estimate x 1.2. No dApp sends a fixed gas limit any more (the
// customer's and the worker's send their estimate x 1.25, utils/txGas.js).
const ONE_TIME_GAS_MARGIN_PERCENT = 120n;
const ETHERS_V5_PRIORITY_FEE = 1500000000n;    // ethers v5 getFeeData default maxPriorityFeePerGas (manager dApp)
// The transactions the one-time address sends in a cycle
const ONE_TIME_OPS = ["poolWithdraw", "prepareOrder", "pickupOrder", "rateOrder_restaurant"];

const PRIVACY_OPS = [
  "stealthDerivation", "stealthAnnounce", "makeOrder", "poolDeposit", "zkProof_mergeWithdraw",
  "poolWithdraw", "prepareOrder", "confirmIntention", "sealDetails", "addInformation", "openDetails",
  "pickupOrder", "deliveryOrder", "rateOrder_client", "rateOrder_restaurant",
];
const OFFCHAIN_OPS = ["stealthDerivation", "zkProof_mergeWithdraw", "sealDetails", "openDetails"];
// fundTransfer: only in the variants that keep the one-time address and switch the pool's funding off
const CHAIN_OPS = [...PRIVACY_OPS.slice(0, 6), "fundTransfer", ...PRIVACY_OPS.slice(6)];
const NO_PRIVACY_OPS = ["makeOrder", "prepareOrder", "confirmIntention", "pickupOrder", "deliveryOrder",
  "rateOrder_client", "rateOrder_restaurant"];

const ROOT_DIR = path.join(__dirname, "..");
const MERGE_WASM = path.join(ROOT_DIR, "circuits", "mergeWithdraw_js", "mergeWithdraw.wasm");
const MERGE_ZKEY = path.join(ROOT_DIR, "circuits", "mergeWithdraw_0001.zkey");

// Same benchmark payload as benchmark-privacy.js / benchmark-no-privacy.js
const PLAIN_ITEMS = [{ name: "Benchmark burger", quantity: 1, price: 1 }];
const PLAIN_ADDRESS = "Avenue Benchmark, 42. Apt 101.";
const RESTAURANT_ID = 1;                       // the establishment's id in the API, sent to the worker
const ZONE = "zone-benchmark";
// What a system without privacy publishes with the order: the items and the delivery address
const PLAIN_ORDER = JSON.stringify({ items: PLAIN_ITEMS, deliveryAddress: PLAIN_ADDRESS });

// The mechanisms of a cycle on the privacy contracts; each can be switched off (runChainCycle):
//   oneTime      the establishment acts through a one-time address (announcement, gas stipend)
//   encryption   the order's content is encrypted: two item ciphertexts in makeOrder, the worker's
//                key at confirmIntention, the worker's details in addInformation
//   lateRelease  the worker's details are sealed for the pickup key (needs encryption)
//   poolFunding  the acting account gets the collateral and its gas money from the payment pool
//   poolNote     a payment commitment: what the order pays its establishment is a note in the pool
//   zone         the order's zone, emitted in an event (not a privacy mechanism; kept in baseline (b))
//   clientCopy   without encryption: the plain string is stored a second time as the customer's copy
const FULL = Object.freeze({ oneTime: true, encryption: true, lateRelease: true, poolFunding: true, poolNote: true, zone: true, clientCopy: false });
const OFF = Object.freeze({ oneTime: false, encryption: false, lateRelease: false, poolFunding: false, poolNote: false, zone: true, clientCopy: false });
const VARIANTS = [
  { key: "full", name: "privacy cycle again (every mechanism on)", m: FULL },
  { key: "off", name: "baseline (b): privacy contracts, every mechanism off", m: OFF },
  { key: "noOneTime", name: "without the one-time address and its stipend", m: { ...FULL, oneTime: false } },
  { key: "noEncryption", name: "without the encryption of the order's content (and so without the late release)", m: { ...FULL, encryption: false, lateRelease: false } },
  { key: "noLateRelease", name: "without the late release (details encrypted for the worker's key at once)", m: { ...FULL, lateRelease: false } },
  { key: "noPool", name: "without the pool (no funding from it, no payment commitment)", m: { ...FULL, poolFunding: false, poolNote: false } },
  { key: "noPoolFunding", name: "without the funding from the pool (payment commitment kept)", m: { ...FULL, poolFunding: false } },
  { key: "noPoolNote", name: "without the payment commitment (funding from the pool kept)", m: { ...FULL, poolNote: false } },
  { key: "onlyOneTime", name: "only the one-time address and its stipend", m: { ...OFF, oneTime: true } },
  { key: "onlyEncryption", name: "only the encryption of the order's content, with the late release", m: { ...OFF, encryption: true, lateRelease: true } },
  { key: "onlyPool", name: "only the pool (funding and payment commitment)", m: { ...OFF, poolFunding: true, poolNote: true } },
  { key: "onlyPoolNote", name: "only the payment commitment", m: { ...OFF, poolNote: true } },
  { key: "offNoZone", name: "baseline (b) without the zone", m: { ...OFF, zone: false } },
  { key: "offTwoCopies", name: "baseline (b) with the plain string stored twice", m: { ...OFF, clientCopy: true } },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

let poseidon;
let zeros;
const H = (a, b) => poseidon.F.toObject(poseidon([BigInt(a), BigInt(b)]));

function randomField() {
  return BigInt(ethers.hexlify(ethers.randomBytes(31)));
}

function memoryUsageMB() {
  const mem = process.memoryUsage();
  return {
    rss: (mem.rss / 1024 / 1024).toFixed(2),
    heapUsed: (mem.heapUsed / 1024 / 1024).toFixed(2),
    heapTotal: (mem.heapTotal / 1024 / 1024).toFixed(2),
  };
}

// Measures an on-chain operation: client-side preparation (encryption,
// commitments, signatures, gas estimation) + send + mined receipt.
async function measureTx(label, fn) {
  const memBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const tx = await fn();
  const receipt = await tx.wait();
  const t1 = performance.now();
  if (!receipt || receipt.status !== 1) throw new Error(`${label}: transaction reverted`);
  const gasPrice = receipt.gasPrice ?? tx.gasPrice ?? 0n;
  return {
    label,
    gasUsed: Number(receipt.gasUsed),
    latencyMs: t1 - t0,
    costETH: Number(receipt.gasUsed * gasPrice) / 1e18,
    memDeltaKB: (process.memoryUsage().heapUsed - memBefore) / 1024,
    txHash: receipt.hash,
    from: receipt.from,
    gasLimit: tx.gasLimit,
    gasPrice,
    receipt,
  };
}

// Measures an off-chain operation (stealth derivation, ZK proof generation)
async function measureOffChain(label, fn) {
  const memBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const result = await fn();
  const t1 = performance.now();
  return {
    label,
    gasUsed: 0,
    latencyMs: t1 - t0,
    costETH: 0,
    memDeltaKB: (process.memoryUsage().heapUsed - memBefore) / 1024,
    txHash: null,
    result,
  };
}

function stats(arr) {
  const n = arr.length;
  if (n === 0) return null;
  const mean = arr.reduce((s, v) => s + v, 0) / n;
  const sorted = [...arr].sort((a, b) => a - b);
  const median = n % 2 === 0 ? (sorted[n / 2 - 1] + sorted[n / 2]) / 2 : sorted[Math.floor(n / 2)];
  const stddev = Math.sqrt(arr.reduce((s, v) => s + (v - mean) ** 2, 0) / n);
  return { mean, median, stddev, min: sorted[0], max: sorted[n - 1], n };
}

// x25519-xsalsa20-poly1305, same hex(JSON) format as benchmarking/crypto.js encryptLocal
const { encryptFor } = lateRelease;

function newEncryptionKeyPair() {
  const privateKey = ethers.hexlify(ethers.randomBytes(32)).slice(2);
  return { privateKey, publicKey: getEncryptionPublicKey(privateKey) };
}

// ─── Stealth addresses (EIP-5564 additive scheme, as customer-frontend/src/utils/stealth.js) ──

const ec = new EC("secp256k1");

// ethers v6 returns the full shared point (0x04 || x || y); the dApps (ethers v5)
// hash only the 32-byte x coordinate.
function sharedSecretX(signingKey, otherPubKey) {
  const point = signingKey.computeSharedSecret(otherPubKey);
  return "0x" + point.slice(4, 68);
}

// Customer side: derives the stealth ADDRESS from the establishment's spend and view public keys
function deriveStealthAddress(spendPubKey, viewPubKey) {
  const ephemeral = new ethers.SigningKey(ethers.hexlify(ethers.randomBytes(32)));
  const sharedX = sharedSecretX(ephemeral, viewPubKey);
  const h = BigInt(ethers.keccak256(sharedX)) % CURVE_ORDER;
  const hPoint = ec.keyFromPrivate(h.toString(16).padStart(64, "0"), "hex").getPublic();
  const spendPoint = ec.keyFromPublic(ethers.SigningKey.computePublicKey(spendPubKey, false).slice(2), "hex").getPublic();
  const stealthAddress = ethers.computeAddress("0x" + spendPoint.add(hPoint).encode("hex"));
  return {
    stealthAddress,
    ephemeralPubKey: ethers.SigningKey.computePublicKey(ephemeral.publicKey, true),
    viewTag: parseInt(sharedX.slice(2, 4), 16),
  };
}

// Establishment side: recovers the stealth PRIVATE key from the announcement
function recoverStealthKey(spendPrivKey, viewPrivKey, ephemeralPubKey) {
  const sharedX = sharedSecretX(new ethers.SigningKey(viewPrivKey), ephemeralPubKey);
  const h = BigInt(ethers.keccak256(sharedX)) % CURVE_ORDER;
  const priv = (BigInt(spendPrivKey) + h) % CURVE_ORDER;
  return "0x" + priv.toString(16).padStart(64, "0");
}

// ─── Note tree (rebuilt from NoteAdded events, as the dApps) ──────────────────

// Empty-node hashes
function computeZeros() {
  const z = [0n];
  for (let i = 1; i <= NOTE_TREE_DEPTH; i++) z.push(H(z[i - 1], z[i - 1]));
  return z;
}

// Leaves by index. With NOTE_START_INDEX the indices between the dummy note and the start
// have no event (that part of the tree was installed in storage) and stay undefined.
function indexLeaves(events, what, start = 0) {
  const leaves = [];
  for (const e of events) leaves[Number(e.args.leafIndex)] = BigInt(e.args.leaf);
  if (leaves.length > 0 && leaves[0] === undefined) throw new Error(`Missing ${what} event for leaf 0`);
  for (let i = Math.max(start, 1); i < leaves.length; i++) {
    if (leaves[i] === undefined) throw new Error(`Missing ${what} event for leaf ${i}`);
  }
  return leaves;
}

// Global note tree (payment pool); leaf 0 is the dummy note inserted by the constructor
async function fetchNoteLeaves(ctx) {
  const events = await ctx.reputation.queryFilter(ctx.reputation.filters.NoteAdded(), ctx.reputationDeployBlock);
  return indexLeaves(events, "NoteAdded", ctx.noteStart ? ctx.noteStart.index : 0);
}

// Path for leafIndex in an incremental tree of the given depth (missing right nodes at level l are zeros[l])
function densePath(leaves, leafIndex, depth) {
  const pathIndices = [];
  const siblings = [];
  let layer = leaves.slice();
  let idx = leafIndex;
  for (let level = 0; level < depth; level++) {
    const isRight = idx % 2;
    pathIndices.push(isRight);
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    siblings.push(siblingIdx < layer.length ? layer[siblingIdx] : zeros[level]);
    const next = [];
    for (let j = 0; j < layer.length; j += 2) {
      next.push(H(layer[j], j + 1 < layer.length ? layer[j + 1] : zeros[level]));
    }
    layer = next;
    idx = Math.floor(idx / 2);
  }
  return { pathIndices, siblings, root: layer[0] };
}

// The same path when the tree below `start.index` was installed in storage (NOTE_START_INDEX):
// a node wholly below the start is the dummy note's chain, an empty subtree next to it, or
// one of the installed left nodes; every other node is computed from the leaves of the run.
function pathFromStart(leaves, leafIndex, depth, start) {
  const n = leaves.length;
  const memo = new Map();
  const node = (level, m) => {
    const lo = m * 2 ** level;
    if (lo >= n) return zeros[level];
    if (lo + 2 ** level <= start.index) {
      if (m === 0) return start.dummyChain[level];
      if (lo < 2 ** start.top) return zeros[level];
      if (m === Math.floor(start.index / 2 ** level) - 1 && m % 2 === 0) return start.left[level];
      throw new Error(`Node (${level}, ${m}) of the installed tree is not known`);
    }
    if (level === 0) return leaves[m];
    const key = `${level}:${m}`;
    if (!memo.has(key)) memo.set(key, H(node(level - 1, 2 * m), node(level - 1, 2 * m + 1)));
    return memo.get(key);
  };
  const pathIndices = [];
  const siblings = [];
  for (let level = 0; level < depth; level++) {
    const m = Math.floor(leafIndex / 2 ** level);
    pathIndices.push(m % 2);
    siblings.push(node(level, m % 2 ? m - 1 : m + 1));
  }
  return { pathIndices, siblings, root: node(depth, 0) };
}

function merklePath(leaves, leafIndex, depth, start = null) {
  return start ? pathFromStart(leaves, leafIndex, depth, start) : densePath(leaves, leafIndex, depth);
}

// NOTE_START_INDEX: makes the deployed note tree one that already holds `index` leaves.
// Slots 0..top of noteFilledSubtrees get a value, as in a tree that grew to that size (level
// k is first written at leaf 2^k - 1); the slots above stay empty. The node of the highest
// level is the subtree with the dummy note and empty leaves, so the dummy note keeps a path.
async function installNoteTree(ctx, index) {
  const address = ctx.REPUTATION;
  const slot = async (s) => BigInt(await hre.network.provider.send("eth_getStorageAt", [address, "0x" + s.toString(16), "latest"]));
  const set = (s, v) => hre.network.provider.send("hardhat_setStorageAt", [address, "0x" + s.toString(16), ethers.toBeHex(v, 32)]);
  expectEqual("noteNextIndex slot", await slot(NOTE_NEXT_INDEX_SLOT), 1);
  expectEqual("noteRoot slot", await slot(NOTE_ROOT_SLOT), await ctx.reputation.noteRoot());
  expectEqual("noteFilledSubtrees[0] slot", await slot(NOTE_FILLED_SLOT), noteLeaf(DUMMY_NOTE));
  const top = Math.floor(Math.log2(index));
  const dummyChain = [noteLeaf(DUMMY_NOTE)];
  for (let l = 0; l < top; l++) dummyChain.push(H(dummyChain[l], zeros[l]));
  const left = [];
  for (let l = 0; l <= top; l++) {
    left.push(l === top ? dummyChain[top]
      : BigInt(ethers.solidityPackedKeccak256(["string", "uint256", "uint256"], ["installed note tree", index, l])) % SNARK_FIELD);
    await set(NOTE_FILLED_SLOT + BigInt(l), left[l]);
  }
  await set(NOTE_NEXT_INDEX_SLOT, BigInt(index));
  expectEqual("noteNextIndex after the installation", await ctx.reputation.noteNextIndex(), index);
  return { index, top, left, dummyChain };
}

// Leaf index of the note a transaction added (null if it added none)
function noteIndexIn(ctx, receipt) {
  for (const log of receipt.logs) {
    if (log.address !== ctx.REPUTATION) continue;
    const parsed = ctx.reputation.interface.parseLog(log);
    if (parsed && parsed.name === "NoteAdded") return Number(parsed.args.leafIndex);
  }
  return null;
}

// Payment note encoding (Reputation.depositPayment / mergeWithdraw.circom)
const noteLeaf = (n) => H(H(n.nullifier, n.trapdoor), n.amount);
const noteNullifierHash = (n) => H(n.amount, n.nullifier);
// Zero-value dummy note at note index 0; its nullifier hash is never marked spent
const DUMMY_NOTE = { nullifier: 0n, trapdoor: 0n, amount: 0n };

function toSolidityProof(proof) {
  return {
    a: [proof.pi_a[0], proof.pi_a[1]],
    b: [[proof.pi_b[0][1], proof.pi_b[0][0]], [proof.pi_b[1][1], proof.pi_b[1][0]]],
    c: [proof.pi_c[0], proof.pi_c[1]],
  };
}

function expectEqual(what, actual, expected) {
  if (BigInt(actual) !== BigInt(expected)) {
    throw new Error(`${what} mismatch: got ${actual}, expected ${expected}`);
  }
}

// A call that must be refused with the given reason (eth_call, nothing is sent)
async function expectRefused(what, call, reason) {
  try {
    await call();
  } catch (err) {
    const text = String(err.reason || err.shortMessage || err.message);
    if (!text.includes(reason)) throw new Error(`${what}: refused with "${text}", expected "${reason}"`);
    return;
  }
  throw new Error(`${what}: accepted, expected "${reason}"`);
}

// The worker's side of the late release: the last Information log of Storage for the
// order's index and the worker's own position, from the block of their commitment.
async function readWorkerStrings(ctx, index, position, fromBlock) {
  const logs = await ctx.storage.queryFilter(ctx.storage.filters.Information(index, position), fromBlock);
  if (logs.length === 0) return null;
  const last = logs[logs.length - 1];
  if (last.address !== ctx.STORAGE) throw new Error("Information log from another contract");
  return { first: last.args.encryptedAddress, second: last.args.encryptedItems };
}

// Expected GlobalReputation.orderRatings(order, worker)
async function expectOrderRatings(ctx, order, worker, outcome, byClient, byEstablishment) {
  const r = await ctx.reputation.orderRatings(order, worker);
  if (r[0] !== outcome || r[1] !== BigInt(byClient) || r[2] !== BigInt(byEstablishment)) {
    throw new Error(`orderRatings is (${r[0]}, ${r[1]}, ${r[2]}), expected (${outcome}, ${byClient}, ${byEstablishment})`);
  }
}

// Groth16 proof that merges two notes and withdraws withdrawAmount to recipient
async function generateMergeWithdrawProof(ctx, note1, note2, withdrawAmount, recipient) {
  const tTree = performance.now();
  const leaves = await fetchNoteLeaves(ctx);
  const idx1 = leaves.indexOf(noteLeaf(note1));
  const idx2 = leaves.indexOf(noteLeaf(note2));
  if (idx1 === -1 || idx2 === -1) throw new Error("Pool note not found in the note tree");
  const p1 = merklePath(leaves, idx1, NOTE_TREE_DEPTH, ctx.noteStart);
  const p2 = merklePath(leaves, idx2, NOTE_TREE_DEPTH, ctx.noteStart);
  const [noteRoot, noteCount] = await ctx.reputation.getNoteTreeInfo();
  expectEqual("Local note count vs getNoteTreeInfo", leaves.length, noteCount);
  expectEqual("Local root vs getNoteTreeInfo", p1.root, noteRoot);

  const change = {
    nullifier: randomField(),
    trapdoor: randomField(),
    amount: note1.amount + note2.amount - withdrawAmount,
  };
  if (change.amount < 0n) throw new Error("Pool notes do not cover the withdrawal");

  const input = {
    nullifier1: note1.nullifier.toString(),
    trapdoor1: note1.trapdoor.toString(),
    amount1: note1.amount.toString(),
    pathIndices1: p1.pathIndices.map(String),
    siblings1: p1.siblings.map(String),
    nullifier2: note2.nullifier.toString(),
    trapdoor2: note2.trapdoor.toString(),
    amount2: note2.amount.toString(),
    pathIndices2: p2.pathIndices.map(String),
    siblings2: p2.siblings.map(String),
    changeNullifier: change.nullifier.toString(),
    changeTrapdoor: change.trapdoor.toString(),
    root: p1.root.toString(),
    withdrawAmount: withdrawAmount.toString(),
    recipient: BigInt(recipient).toString(),
  };
  const tProve = performance.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, MERGE_WASM, MERGE_ZKEY);
  // The two parts of the measured time: logs and tree, then witness and proof
  ctx.lastProofParts = { treeMs: tProve - tTree, proveMs: performance.now() - tProve };

  // publicSignals: [nullHash1, nullHash2, changeCommitment, root, withdrawAmount, recipient]
  expectEqual("Note 1 nullifierHash", publicSignals[0], noteNullifierHash(note1));
  expectEqual("Note 2 nullifierHash", publicSignals[1], noteNullifierHash(note2));
  expectEqual("Change commitment", publicSignals[2], noteLeaf(change));
  expectEqual("Withdraw root", publicSignals[3], p1.root);
  return {
    ...toSolidityProof(proof),
    nullHash1: publicSignals[0],
    nullHash2: publicSignals[1],
    changeCommitment: publicSignals[2],
    root: publicSignals[3],
    withdrawAmount,
    recipient,
    change,
  };
}

// Transaction overrides for the stealth wallet, as the manager dApp sends from it: a gas
// limit of the node's estimate x 1.2 and a legacy gas price equal to eth_gasPrice, the
// price the dApp's stipend formula is based on.
async function stealthOverrides(ctx, label, estimate, extra = {}) {
  const gasLimit = (estimate * ONE_TIME_GAS_MARGIN_PERCENT + 99n) / 100n;
  // prepareOrder gives the gas price its settlement fee was sized for
  const gasPrice = extra.gasPrice !== undefined ? extra.gasPrice : (await ethers.provider.getFeeData()).gasPrice;
  return { ...extra, gasLimit, gasPrice, type: 0 };
}

// ─── Deployment ───────────────────────────────────────────────────────────────

async function deployed(factoryPromise, args, label, gasLog) {
  const factory = await factoryPromise;
  const contract = await factory.deploy(...args);
  const receipt = await contract.deploymentTransaction().wait();
  gasLog.push({ label, gasUsed: Number(receipt.gasUsed) });
  return { contract, address: await contract.getAddress(), blockNumber: receipt.blockNumber };
}

// Same order and linking as scripts/deploy_all.js
async function deployPrivacyContracts(deployer) {
  const gasLog = [];

  // Poseidon hasher: the precompiled PoseidonT3 (scripts/poseidon-t3), from the loader deploy_all.js
  // uses; its code and its hash of (0, 0) are checked
  console.log(`  Poseidon (${HASHER})...`);
  const poseidonC = await deployed(hasherFactory(ethers, deployer), [], "Poseidon", gasLog);
  await checkHasher(ethers, poseidonC.address);
  console.log("  MergeWithdrawVerifier...");
  const mwVerifier = await deployed(ethers.getContractFactory("MergeWithdrawVerifier", deployer), [], "MergeWithdrawVerifier", gasLog);
  console.log("  GlobalReputation...");
  const reputation = await deployed(ethers.getContractFactory("GlobalReputation", deployer),
    [poseidonC.address, mwVerifier.address, DENOMINATION], "GlobalReputation", gasLog);
  console.log("  Util...");
  const util = await deployed(ethers.getContractFactory("Util", deployer), [], "Util", gasLog);
  console.log("  Storage...");
  const storage = await deployed(ethers.getContractFactory("Storage", deployer), [], "Storage", gasLog);
  // Chain's constructor also deploys the Order implementation every order is a proxy of
  console.log("  Chain...");
  // (contracts from before the settlement fee take no NOTE_GAS: run them with NOTE_GAS=0)
  const chainFactory = await ethers.getContractFactory("Chain", { signer: deployer, libraries: { "contracts/Order.sol:Util": util.address } });
  const takesNoteGas = chainFactory.interface.deploy.inputs.length === 3;
  if (!takesNoteGas && NOTE_GAS !== 0n) throw new Error("This Chain has no settlement fee: run with NOTE_GAS=0");
  const chain = await deployed(chainFactory, [reputation.address, storage.address, ...(takesNoteGas ? [NOTE_GAS] : [])],
    "Chain (with the Order implementation)", gasLog);

  const r1 = await (await reputation.contract.setChain(chain.address)).wait();
  gasLog.push({ label: "GlobalReputation.setChain", gasUsed: Number(r1.gasUsed) });
  const r2 = await (await storage.contract.setChain(chain.address)).wait();
  gasLog.push({ label: "Storage.setChain", gasUsed: Number(r2.gasUsed) });

  console.log("  StealthAnnouncer...");
  const announcer = await deployed(ethers.getContractFactory("StealthAnnouncer", deployer), [], "StealthAnnouncer", gasLog);

  return {
    chain: chain.contract, CHAIN: chain.address,
    storage: storage.contract, STORAGE: storage.address,
    reputation: reputation.contract, REPUTATION: reputation.address, reputationDeployBlock: reputation.blockNumber,
    announcer: announcer.contract,
    privacyDeployGas: gasLog,
  };
}

// Same as scripts/deploy_no_privacy.js
async function deployNoPrivacyContracts(deployer) {
  const gasLog = [];
  console.log("  No_Util...");
  const noUtil = await deployed(ethers.getContractFactory("No_Util", deployer), [], "No_Util", gasLog);
  console.log("  No_Chain...");
  const noChain = await deployed(ethers.getContractFactory("No_Chain", {
    signer: deployer, libraries: { "contracts/contracts_no_privacy/No_Order.sol:No_Util": noUtil.address },
  }), [], "No_Chain", gasLog);
  return { noChain: noChain.contract, NO_CHAIN: noChain.address, noPrivacyDeployGas: gasLog };
}

// ─── Warm-up ──────────────────────────────────────────────────────────────────

// Earlier deliveries of the courier, for other actors: no stealth address and no
// payment commitment (the revenue is paid directly, so no note is added to the note
// tree). Both parties rate, so the courier starts the measured cycles with a record.
async function warmupDelivery(ctx) {
  const { chain, REPUTATION, STORAGE, courier, warmCustomer, warmEstablishment } = ctx;
  await (await chain.connect(warmCustomer).makeOrder(
    warmEstablishment.address, DELIVERY_FEE, TOTAL_PRICE, "warm-up", "warm-up",
    REPUTATION, ethers.ZeroAddress, 0, "", { value: TOTAL_PRICE + DELIVERY_FEE })).wait();
  const index = await chain.getIndex();
  const orderAddress = await chain.findAddress(index);
  await (await chain.connect(warmEstablishment).prepareOrder(orderAddress, 0, 0, 0, { value: DELIVERY_FEE })).wait();
  await (await chain.connect(courier.wallet).confirmIntention(orderAddress, index, STORAGE, ethers.ZeroHash, ethers.ZeroHash)).wait();
  const pickupDigest = await chain.handoverDigest(orderAddress, HANDOVER_PICKUP, courier.address);
  await (await chain.connect(warmEstablishment).pickupOrder(
    orderAddress, await courier.wallet.signMessage(ethers.getBytes(pickupDigest)))).wait();
  const deliveryDigest = await chain.handoverDigest(orderAddress, HANDOVER_DELIVERY, courier.address);
  await (await chain.connect(courier.wallet).deliveryOrder(
    orderAddress, await warmCustomer.signMessage(ethers.getBytes(deliveryDigest)))).wait();
  await (await chain.connect(warmCustomer).rateOrder(orderAddress, courier.address, SCORE_CLIENT)).wait();
  await (await chain.connect(warmEstablishment).rateOrder(orderAddress, courier.address, SCORE_RESTAURANT)).wait();
}

// ─── Cash-out withdrawals of one fixed denomination (outside the cycles) ──────

// The next mergeWithdraw that pays out exactly `amount`, as nextWithdrawalStep of
// manager-frontend/src/utils/cashout.js: the smallest note that covers it, with the
// dummy note; or the two largest notes when together they cover it.
function cashoutStep(notes, amount) {
  const sorted = [...notes].sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
  const covering = sorted.filter((n) => n.amount >= amount);
  if (covering.length > 0) return { note1: covering[covering.length - 1], note2: null };
  if (sorted.length >= 2 && sorted[0].amount + sorted[1].amount >= amount) return { note1: sorted[0], note2: sorted[1] };
  return null;
}

// The establishment's own wallet sends each withdrawal and receives it (cashout.js
// runCashout): gas limit = estimate x 1.2. The zero-value dummy note at note index 0
// is never marked spent, so a single-note withdrawal can always pair with it.
// `sets` are the notes each run may choose from: all the unspent notes (the policy),
// then the revenue notes only (no single note covers one denomination).
async function runCashouts(ctx, sets) {
  const { reputation, establishment } = ctx;
  const dummyNullHash = await reputation.dummyNoteNullifierHash();
  expectEqual("dummyNoteNullifierHash", dummyNullHash, noteNullifierHash(DUMMY_NOTE));
  const repMain = reputation.connect(establishment.wallet);
  const runs = [];
  for (const set of sets) {
    const step = cashoutStep(set.notes(), CASHOUT_DENOMINATION);
    if (!step) {
      ctx.warnings.push(`cash-out (${set.name}): the notes do not hold one denomination; not measured`);
      continue;
    }
    const proofRun = await measureOffChain("zkProof_mergeWithdraw", () =>
      generateMergeWithdrawProof(ctx, step.note1, step.note2 || DUMMY_NOTE, CASHOUT_DENOMINATION, establishment.address));
    const p = proofRun.result;
    if (!step.note2) expectEqual("Dummy nullHash2", p.nullHash2, dummyNullHash);
    const args = [p.recipient, p.withdrawAmount, p.nullHash1, p.nullHash2, p.changeCommitment, p.root, p.a, p.b, p.c];
    const balanceBefore = await ethers.provider.getBalance(establishment.address);
    const tx = await measureTx("cashout", async () => {
      const estimate = await repMain.mergeWithdraw.estimateGas(...args);
      return repMain.mergeWithdraw(...args, { gasLimit: (estimate * 12n) / 10n });
    });
    const paid = (await ethers.provider.getBalance(establishment.address)) - balanceBefore + BigInt(tx.gasUsed) * tx.gasPrice;
    expectEqual("Cash-out payout", paid, CASHOUT_DENOMINATION);
    for (const n of [step.note1, step.note2]) {
      if (n) n.spent = true;
    }
    ctx.cashoutChangeNotes.push(p.change);
    if (!(await reputation.spentNoteNullifiers(p.nullHash1))) throw new Error("Note 1 not marked as spent");
    if (await reputation.spentNoteNullifiers(dummyNullHash)) throw new Error("The dummy note was marked as spent");
    if (!(await reputation.isKnownNoteRoot(p.root))) throw new Error("Withdrawal root is no longer known");
    runs.push({
      name: set.name, notes: step.note2 ? "two notes" : "one note + dummy",
      gasUsed: tx.gasUsed, gasLimit: tx.gasLimit, proofMs: proofRun.latencyMs,
      changeLeafIndex: noteIndexIn(ctx, tx.receipt), proofParts: ctx.lastProofParts,
    });
  }
  return runs;
}

// ─── Cycle on the privacy contracts ───────────────────────────────────────────

// One order cycle on Chain / Order / GlobalReputation / Storage. `m` says which mechanisms are
// on: FULL is the privacy cycle, OFF is baseline (b). The calls, their arguments and their
// senders are the dApps' for every mechanism that is on.
async function runChainCycle(ctx, iteration, m, version) {
  const { chain, storage, reputation, announcer, REPUTATION, STORAGE, customer, establishment, courier } = ctx;
  const provider = ethers.provider;
  const s = {}; // per-cycle secrets (localStorage in the dApps)
  const results = [];
  const push = (r) => { r.iteration = iteration; r.version = version; results.push(r); return r; };
  if (m.lateRelease && !m.encryption) throw new Error("The late release needs the encryption");

  // The account that acts for the establishment on this order: a one-time address, or its own
  let actor = establishment.wallet;
  if (m.oneTime) {
    // stealthDerivation (off-chain): the customer derives the one-time address and
    // the establishment recovers its private key from the announced ephemeral key
    push(await measureOffChain("stealthDerivation", async () => {
      const d = deriveStealthAddress(establishment.spendKey.publicKey, establishment.viewKey.publicKey);
      const stealthPrivateKey = recoverStealthKey(establishment.spendKey.privateKey, establishment.viewKey.privateKey, d.ephemeralPubKey);
      if (ethers.computeAddress(stealthPrivateKey) !== d.stealthAddress) throw new Error("Stealth key does not match the stealth address");
      Object.assign(s, d, { stealthPrivateKey });
    }));
    actor = new ethers.Wallet(s.stealthPrivateKey, provider);

    // stealthAnnounce (customer)
    push(await measureTx("stealthAnnounce", () =>
      announcer.connect(customer).announce(1, s.stealthAddress, s.ephemeralPubKey, s.viewTag)));
  }
  const chainActor = chain.connect(actor);
  // The one-time address sends with the dApp's gas limit and a legacy gas price; the
  // establishment's own account sends as any other account does
  const actorOverrides = async (label, estimate, extra = {}) =>
    (m.oneTime ? stealthOverrides(ctx, label, await estimate(), extra) : extra);

  // makeOrder (customer). With a one-time address: that address as the establishment and
  // a gas stipend of gasPrice * 1.6M * 1.5, which Chain takes out of the food total
  const makeOrder = push(await measureTx("makeOrder", async () => {
    const { gasPrice } = await provider.getFeeData();
    s.gasPriceAtOrder = gasPrice;
    s.gasStipend = m.oneTime ? (gasPrice * STIPEND_GAS * STIPEND_BUFFER_NUM) / STIPEND_BUFFER_DEN : 0n;
    let itemsEstablishment;
    let itemsClient;
    if (m.encryption) {
      // The establishment's string carries the pickup secret; the customer's copy is the item list
      s.pickupSecret = lateRelease.newPickupSecret();
      itemsEstablishment = m.lateRelease
        ? lateRelease.establishmentOrderPayload(establishment.encryption.publicKey, PLAIN_ITEMS, s.pickupSecret)
        : encryptFor(establishment.encryption.publicKey, PLAIN_ITEMS);
      itemsClient = encryptFor(customer.encryption.publicKey, PLAIN_ITEMS);
    } else {
      // In the clear: the items and the delivery address, once (anybody can read the order's storage)
      itemsEstablishment = PLAIN_ORDER;
      itemsClient = m.clientCopy ? PLAIN_ORDER : "";
    }
    s.itemsChars = { establishment: itemsEstablishment.length, client: itemsClient.length };
    // Same arguments and value as customer-frontend Checkout: the customer pays food + fee
    return chain.connect(customer).makeOrder(
      actor.address, DELIVERY_FEE, TOTAL_PRICE, itemsEstablishment, itemsClient,
      REPUTATION, m.oneTime ? s.stealthAddress : ethers.ZeroAddress, s.gasStipend, m.zone ? ZONE : "",
      { value: TOTAL_PRICE + DELIVERY_FEE }
    );
  }));
  s.index = await chain.getIndex();
  s.orderAddress = await chain.findAddress(s.index);
  if (!(await chain.isOrder(s.orderAddress))) throw new Error("Chain.isOrder is false for the new order");
  if (m.oneTime) {
    s.stipendReceived = await provider.getBalance(s.stealthAddress);
    expectEqual("Stealth balance after makeOrder", s.stipendReceived, s.gasStipend);
  }

  let poolWithdraw = null;
  if (m.poolFunding) {
    // poolDeposit (establishment main wallet funds the pool; no stealth address involved)
    push(await measureTx("poolDeposit", async () => {
      s.depositNote = { nullifier: randomField(), trapdoor: randomField(), amount: POOL_DEPOSIT };
      return reputation.connect(establishment.wallet).depositPayment(
        H(s.depositNote.nullifier, s.depositNote.trapdoor), { value: POOL_DEPOSIT });
    }));

    // zkProof_mergeWithdraw (off-chain): merge this cycle's deposit with the change note of the
    // previous withdrawal; withdraw the delivery fee, the settlement fee and the gas budget (manager dApp)
    push(await measureOffChain("zkProof_mergeWithdraw", async () => {
      const { gasPrice } = await provider.getFeeData();
      const withdrawAmount = fundingFor(gasPrice, m.poolNote ? settlementFeeFor(NOTE_GAS, gasPrice) : 0n);
      s.merge = await generateMergeWithdrawProof(ctx, ctx.changeNote, s.depositNote, withdrawAmount, actor.address);
    }));
    ctx.proofParts.push({ iteration, ...ctx.lastProofParts });

    // poolWithdraw (the acting account, to itself; a one-time address pays the gas from the stipend)
    poolWithdraw = push(await measureTx("poolWithdraw", async () => {
      const p = s.merge;
      const repActor = reputation.connect(actor);
      const args = [p.recipient, p.withdrawAmount, p.nullHash1, p.nullHash2, p.changeCommitment, p.root, p.a, p.b, p.c];
      const estimate = await repActor.mergeWithdraw.estimateGas(...args);
      if (!m.oneTime) return repActor.mergeWithdraw(...args, { gasLimit: (estimate * 12n) / 10n });
      const overrides = await stealthOverrides(ctx, "poolWithdraw", estimate);
      s.withdrawUpfront = overrides.gasLimit * overrides.gasPrice;
      const latest = await provider.getBlock("latest");
      s.withdrawUpfrontEthersV5 = overrides.gasLimit * (latest.baseFeePerGas * 2n + ETHERS_V5_PRIORITY_FEE);
      s.balanceBeforeWithdraw = await provider.getBalance(s.stealthAddress);
      if (s.balanceBeforeWithdraw < s.withdrawUpfront) {
        throw new Error(`Stipend ${s.balanceBeforeWithdraw} does not cover the withdrawal upfront ${s.withdrawUpfront}`);
      }
      return repActor.mergeWithdraw(...args, overrides);
    }));
    ctx.changeNote = s.merge.change;
    for (const nh of [s.merge.nullHash1, s.merge.nullHash2]) {
      if (!(await reputation.spentNoteNullifiers(nh))) throw new Error("Pool note nullifier not marked as spent");
    }
  } else if (m.oneTime) {
    // Without the pool the one-time address still needs the collateral and its gas money: the
    // establishment's own wallet sends them, which names the address (no dApp does this)
    push(await measureTx("fundTransfer", async () => {
      const { gasPrice } = await provider.getFeeData();
      return establishment.wallet.sendTransaction({ to: s.stealthAddress, value: fundingFor(gasPrice, m.poolNote ? settlementFeeFor(NOTE_GAS, gasPrice) : 0n) });
    }));
  }

  // prepareOrder (the acting account): collateral = delivery fee; the payment commitment or zero; with
  // the commitment the settlement fee, sized for the gas price that prepareOrder pays (manager dApp)
  const prepareOrder = push(await measureTx("prepareOrder", async () => {
    s.paymentNote = m.poolNote ? { nullifier: randomField(), trapdoor: randomField() } : null;
    const args = [s.orderAddress, s.paymentNote ? H(s.paymentNote.nullifier, s.paymentNote.trapdoor) : 0n, 0, 0];
    let pricing = {};
    s.settlementFee = 0n;
    if (m.poolNote && m.oneTime) {
      pricing = { gasPrice: (await provider.getFeeData()).gasPrice };
      s.settlementFee = settlementFeeFor(NOTE_GAS, pricing.gasPrice);
    } else if (m.poolNote) {
      pricing = await walletFees();
      s.settlementFee = NOTE_GAS * pricing.maxFeePerGas;
    }
    const value = DELIVERY_FEE + s.settlementFee;
    return chainActor.prepareOrder(...args, await actorOverrides("prepareOrder",
      () => chainActor.prepareOrder.estimateGas(...args, { value }), { value, ...pricing }));
  }));

  // confirmIntention (courier): registers its encryption key halves in Storage, or a zero key
  const confirmIntention = push(await measureTx("confirmIntention", () => {
    const key = courier.encryption.publicKey;
    const halves = m.encryption
      ? [ethers.encodeBytes32String(key.substring(0, 31)), ethers.encodeBytes32String(key.substring(31))]
      : [ethers.ZeroHash, ethers.ZeroHash];
    return chain.connect(courier.wallet).confirmIntention(s.orderAddress, s.index, STORAGE, ...halves);
  }));
  s.commitBlock = confirmIntention.receipt.blockNumber;
  const committed = (await chain.connect(customer).getOrder(s.orderAddress))[8];
  if (committed !== courier.address) throw new Error("getOrder field [8] is not the committed courier");

  if (m.encryption) {
    // sealDetails (off-chain, customer). Late release: a short ciphertext for the courier's key and
    // the address and items sealed for the pickup key of this courier. Without it: the address
    // and the items, each encrypted for the courier's key.
    const halves = await storage.getDeliveryman(s.index);
    const courierKey = ethers.decodeBytes32String(halves[0]) + ethers.decodeBytes32String(halves[1]);
    push(await measureOffChain("sealDetails", () => {
      s.strings = m.lateRelease
        ? lateRelease.sealForWorker(courierKey, s.pickupSecret, s.index, committed, RESTAURANT_ID, PLAIN_ADDRESS, PLAIN_ITEMS)
        : { first: encryptFor(courierKey, PLAIN_ADDRESS), second: encryptFor(courierKey, PLAIN_ITEMS) };
    }));

    // addInformation (customer): the two strings are emitted in an event of Storage
    const addInformation = push(await measureTx("addInformation", () =>
      storage.connect(customer).addInformation(s.index, s.strings.first, s.strings.second)));
    s.infoChars = { first: s.strings.first.length, second: s.strings.second.length };
    if (addInformation.receipt.logs.length !== 1) throw new Error("addInformation should emit one log");
  }

  // The courier signs the pickup confirmation; the establishment checks it
  const pickupDigest = await chain.handoverDigest(s.orderAddress, HANDOVER_PICKUP, courier.address);
  const workerSignature = await courier.wallet.signMessage(ethers.getBytes(pickupDigest));
  if (ethers.verifyMessage(ethers.getBytes(pickupDigest), workerSignature) !== courier.address) {
    throw new Error("The pickup confirmation is not signed by the courier");
  }
  const orderForEstablishment = await chainActor.getOrder(s.orderAddress);
  if (m.encryption) {
    // Late release: only now the establishment shows the pickup key, which it derives from
    // the secret in its item string
    let pickupKey = null;
    if (m.lateRelease) {
      const fromOrder = lateRelease.decryptWith(establishment.encryption.privateKey, orderForEstablishment[1]);
      if (fromOrder.k !== s.pickupSecret) throw new Error("The establishment did not get the pickup secret");
      pickupKey = lateRelease.pickupKeyFor(fromOrder.k, s.index, orderForEstablishment[8]);
    }
    // openDetails (off-chain, courier): reads the Information event and opens it
    push(await measureOffChain("openDetails", async () => {
      const strings = await readWorkerStrings(ctx, s.index, 1, s.commitBlock);
      if (!strings) throw new Error("No Information event for the courier");
      const details = m.lateRelease
        ? lateRelease.openForWorker(courier.encryption.privateKey, pickupKey, strings.first, strings.second)
        : { deliveryAddress: lateRelease.decryptWith(courier.encryption.privateKey, strings.first),
          items: lateRelease.decryptWith(courier.encryption.privateKey, strings.second), restaurantId: RESTAURANT_ID };
      if (details.deliveryAddress !== PLAIN_ADDRESS || JSON.stringify(details.items) !== JSON.stringify(PLAIN_ITEMS)
        || details.restaurantId !== RESTAURANT_ID) {
        throw new Error("The courier did not get the customer's details");
      }
    }));
  } else if (orderForEstablishment[1] !== PLAIN_ORDER) {
    throw new Error("The order does not hold the plain items and address");
  }

  // pickupOrder: the acting account submits the courier's confirmation
  const pickupOrder = push(await measureTx("pickupOrder", async () =>
    chainActor.pickupOrder(s.orderAddress, workerSignature, await actorOverrides("pickupOrder",
      () => chainActor.pickupOrder.estimateGas(s.orderAddress, workerSignature)))));

  // deliveryOrder: the customer signs the delivery digest; the courier submits it
  const actorBalanceBefore = await provider.getBalance(actor.address);
  const delivered = push(await measureTx("deliveryOrder", async () => {
    const digest = await chain.handoverDigest(s.orderAddress, HANDOVER_DELIVERY, courier.address);
    const clientSignature = await customer.signMessage(ethers.getBytes(digest));
    return chain.connect(courier.wallet).deliveryOrder(s.orderAddress, clientSignature);
  }));

  const order = await chain.connect(customer).getOrder(s.orderAddress);
  if (order[3] !== "CONCLUDED") throw new Error(`Expected CONCLUDED, got ${order[3]}`);
  if (order[5] !== 0n) throw new Error(`getOrder field [5] should be 0, got ${order[5]}`);
  if (order[8] !== courier.address) throw new Error("getOrder field [8] is not the courier");
  expectEqual("Order balance after the delivery", await provider.getBalance(s.orderAddress), 0);

  // The establishment's revenue: a note in the note tree, or a transfer to its account. With the
  // commitment the note also holds S beyond the cap (S, or NOTE_GAS x the delivery's gas price if
  // less); the courier is paid the gas of the note within the cap, the acting account the rest of it.
  const revenue = TOTAL_PRICE - s.gasStipend + DELIVERY_FEE;
  const paidToActor = (await provider.getBalance(actor.address)) - actorBalanceBefore;
  if (m.poolNote) {
    const cap = reimbursementCap(NOTE_GAS, s.settlementFee, delivered.gasPrice);
    s.paymentNote.amount = revenue + s.settlementFee - cap;
    const notesAfterDelivery = await fetchNoteLeaves(ctx);
    if (!notesAfterDelivery.includes(noteLeaf(s.paymentNote))) throw new Error("Revenue note not found in the note tree");
    const paidForNote = cap - paidToActor;
    if (NOTE_GAS > 0n && !(paidForNote > 0n && paidForNote <= cap)) throw new Error(`deliveryOrder paid the courier ${paidForNote} for the note, the cap is ${cap}`);
    ctx.deliveryReimbursements.push({ iteration, version, gasUsed: delivered.gasUsed, gasPrice: delivered.gasPrice, paidForNoteGas: Number(paidForNote / delivered.gasPrice), backToEstablishment: paidToActor });
    expectEqual("getOrder field [5] for the establishment", (await chainActor.getOrder(s.orderAddress))[5], s.paymentNote.amount);
    ctx.revenueNotes.push(s.paymentNote);
  } else {
    expectEqual("Paid to the establishment's account at delivery", paidToActor, revenue);
  }
  await expectOrderRatings(ctx, s.orderAddress, courier.address, DELIVERED, 0, 0);

  // The customer rates the courier, from its wallet
  push(await measureTx("rateOrder_client", () =>
    chain.connect(customer).rateOrder(s.orderAddress, courier.address, SCORE_CLIENT)));

  // The establishment rates the courier, from the account that acted on the order
  const rateOrderRestaurant = push(await measureTx("rateOrder_restaurant", async () => {
    const args = [s.orderAddress, courier.address, SCORE_RESTAURANT];
    return chainActor.rateOrder(...args, await actorOverrides("rateOrder_restaurant", () => chainActor.rateOrder.estimateGas(...args)));
  }));
  await expectOrderRatings(ctx, s.orderAddress, courier.address, DELIVERED, SCORE_CLIENT, SCORE_RESTAURANT);
  await expectRefused("a second rating by the customer",
    () => chain.connect(customer).rateOrder.staticCall(s.orderAddress, courier.address, SCORE_CLIENT), "Already rated");

  if (m.oneTime) {
    await expectRefused("a rating by the establishment's main wallet",
      () => chain.connect(establishment.wallet).rateOrder.staticCall(s.orderAddress, courier.address, SCORE_RESTAURANT),
      "This caller is unauthorized");

    // Privacy invariants on senders
    const stealthTxs = [poolWithdraw, prepareOrder, pickupOrder, rateOrderRestaurant].filter(Boolean);
    for (const r of stealthTxs) {
      if (r.from !== s.stealthAddress) throw new Error(`${r.label} was not sent by the stealth wallet`);
    }
    for (const r of results.filter((x) => x.receipt && x.label !== "fundTransfer")) {
      const tx = await provider.getTransaction(r.txHash);
      if (r.from === establishment.address && tx.data.toLowerCase().includes(s.stealthAddress.slice(2).toLowerCase())) {
        throw new Error(`${r.label}: the main wallet sent a transaction naming the stealth address`);
      }
    }

    if (poolWithdraw) {
      const stealthGasCost = stealthTxs.reduce((acc, r) => acc + BigInt(r.gasUsed) * r.gasPrice, 0n);
      ctx.stipendChecks.push({
        iteration,
        gasPriceAtOrder: s.gasPriceAtOrder,
        stipend: s.gasStipend,
        withdrawGasLimit: poolWithdraw.gasLimit,
        withdrawGasPrice: poolWithdraw.gasPrice,
        withdrawUpfront: s.withdrawUpfront,
        withdrawUpfrontEthersV5: s.withdrawUpfrontEthersV5,
        withdrawGasUsed: poolWithdraw.gasUsed,
        withdrawCost: BigInt(poolWithdraw.gasUsed) * poolWithdraw.gasPrice,
        withdrawAmount: s.merge.withdrawAmount,
        stealthGasUsed: stealthTxs.reduce((acc, r) => acc + r.gasUsed, 0),
        stealthGasCost,
        stealthFinalBalance: await provider.getBalance(s.stealthAddress),
        makeOrderGas: makeOrder.gasUsed,
      });
    }
  }
  ctx.payloadChars = { makeOrder: s.itemsChars, addInformation: s.infoChars || null };

  for (const r of results) {
    if (r.receipt) {
      const leafIndex = noteIndexIn(ctx, r.receipt);
      if (leafIndex !== null) ctx.noteIndices.push({ iteration, operation: r.label, leafIndex, gasUsed: r.gasUsed });
    }
    delete r.receipt;
    delete r.result;
  }
  return results;
}

// The privacy cycle: every mechanism on
const runPrivacyCycle = (ctx, iteration) => runChainCycle(ctx, iteration, FULL, "privacy");

// ─── Paths that are not in a normal cycle ─────────────────────────────────────

// One order up to PREPARATION, for the paths below: a fresh stealth address as the
// establishment and a payment commitment, as in the cycle. The pool withdrawal that
// funds the stealth wallet in the cycle is left out here: the deployer sends it the
// collateral and gas money directly (not measured, not what the dApp does).
// opts.accept = false leaves the order in ORDERED; opts.commitment = false accepts it without
// a payment commitment. With a commitment the order also gets the settlement fee, sized by the dApp's
// rule for the legacy gas price of prepareOrder (eth_gasPrice of now), or for opts.baseFee: the base
// fee then set for the acceptance's block, which prepareOrder pays with no tip.
async function openOrderForPath(ctx, record, opts = {}) {
  const { chain, announcer, REPUTATION, customer, establishment, deployer } = ctx;
  const d = deriveStealthAddress(establishment.spendKey.publicKey, establishment.viewKey.publicKey);
  const stealthWallet = new ethers.Wallet(
    recoverStealthKey(establishment.spendKey.privateKey, establishment.viewKey.privateKey, d.ephemeralPubKey), ethers.provider);
  const o = { stealthWallet, chainStealth: chain.connect(stealthWallet), pickupSecret: lateRelease.newPickupSecret() };
  await record("stealthAnnounce", () => announcer.connect(customer).announce(1, d.stealthAddress, d.ephemeralPubKey, d.viewTag));
  await record("makeOrder", async () => {
    const { gasPrice } = await ethers.provider.getFeeData();
    o.gasStipend = (gasPrice * STIPEND_GAS * STIPEND_BUFFER_NUM) / STIPEND_BUFFER_DEN;
    return chain.connect(customer).makeOrder(
      d.stealthAddress, DELIVERY_FEE, TOTAL_PRICE,
      lateRelease.establishmentOrderPayload(establishment.encryption.publicKey, PLAIN_ITEMS, o.pickupSecret),
      encryptFor(customer.encryption.publicKey, PLAIN_ITEMS),
      REPUTATION, d.stealthAddress, o.gasStipend, ZONE, { value: TOTAL_PRICE + DELIVERY_FEE });
  });
  o.index = await chain.getIndex();
  o.orderAddress = await chain.findAddress(o.index);
  o.paymentNote = opts.commitment === false ? null : { nullifier: randomField(), trapdoor: randomField() };
  const acceptPrice = opts.baseFee || (await ethers.provider.getFeeData()).gasPrice;
  o.settlementFee = o.paymentNote && opts.accept !== false ? settlementFeeFor(NOTE_GAS, acceptPrice) : 0n;
  await (await deployer.sendTransaction({ to: d.stealthAddress, value: DELIVERY_FEE + o.settlementFee + ethers.parseEther("0.05") })).wait();
  if (opts.accept === false) return o;
  const overrides = { value: DELIVERY_FEE + o.settlementFee, gasPrice: acceptPrice, type: 0 };
  if (opts.baseFee) {
    await hre.network.provider.send("hardhat_setNextBlockBaseFeePerGas", [ethers.toQuantity(opts.baseFee)]);
    Object.assign(overrides, { gasPrice: undefined, type: undefined, maxFeePerGas: opts.baseFee, maxPriorityFeePerGas: 0n });
  }
  await record("prepareOrder", () => o.chainStealth.prepareOrder(
    o.orderAddress, o.paymentNote ? H(o.paymentNote.nullifier, o.paymentNote.trapdoor) : 0n, 0, 0, overrides));
  return o;
}

async function statusFor(ctx, o) {
  return (await ctx.chain.connect(ctx.customer).getOrder(o.orderAddress))[3];
}

// A worker commits; the customer sends them the details (position 1 or 2)
async function commitAndInform(ctx, o, worker, position, record, suffix) {
  const { chain, storage, STORAGE, customer } = ctx;
  const key = worker.encryption.publicKey;
  const commit = await record(`confirmIntention${suffix}`, () => chain.connect(worker.wallet).confirmIntention(
    o.orderAddress, o.index, STORAGE,
    ethers.encodeBytes32String(key.substring(0, 31)), ethers.encodeBytes32String(key.substring(31))));
  const halves = await storage.getDeliveryman(o.index);
  const workerKey = ethers.decodeBytes32String(halves[0]) + ethers.decodeBytes32String(halves[1]);
  const strings = lateRelease.sealForWorker(workerKey, o.pickupSecret, o.index, worker.address, RESTAURANT_ID, PLAIN_ADDRESS, PLAIN_ITEMS);
  await record(`addInformation${suffix}`, () => storage.connect(customer).addInformation(o.index, strings.first, strings.second));
  // The worker reads their own position from the block of their own commitment
  const got = await readWorkerStrings(ctx, o.index, position, commit.receipt.blockNumber);
  if (!got || got.first !== strings.first || got.second !== strings.second) {
    throw new Error(`The worker at position ${position} did not get their strings from the Information event`);
  }
  const details = lateRelease.openForWorker(worker.encryption.privateKey,
    lateRelease.pickupKeyFor(o.pickupSecret, o.index, worker.address), got.first, got.second);
  if (details.deliveryAddress !== PLAIN_ADDRESS) throw new Error("The worker's details do not open");
}

async function pickupFor(ctx, o, worker, record, suffix) {
  const digest = await ctx.chain.handoverDigest(o.orderAddress, HANDOVER_PICKUP, worker.address);
  const signature = await worker.wallet.signMessage(ethers.getBytes(digest));
  await record(`pickupOrder${suffix}`, () => o.chainStealth.pickupOrder(o.orderAddress, signature));
}

// What the note of an ending holds: the establishment's amount and S beyond the cap at the ending's gas price
const noteAmountOf = (o, amount, receipt) => amount + o.settlementFee - reimbursementCap(NOTE_GAS, o.settlementFee, receipt.gasPrice);

// The note an ending added for the establishment: its leaf is poseidon(commitment, amount) and
// the establishment reads the amount in getOrder field [5]. Recorded as a delivery's note is.
async function recordEndingNote(ctx, o, receipt, amount, what) {
  const leafIndex = noteIndexIn(ctx, receipt);
  if (leafIndex === null) throw new Error(`${what}: the ending added no note`);
  o.paymentNote.amount = amount;
  expectEqual(`${what}: note leaf`, (await fetchNoteLeaves(ctx))[leafIndex], noteLeaf(o.paymentNote));
  expectEqual(`${what}: getOrder field [5] for the establishment`, (await o.chainStealth.getOrder(o.orderAddress))[5], amount);
  expectEqual(`${what}: order balance`, await ethers.provider.getBalance(o.orderAddress), 0);
  ctx.revenueNotes.push(o.paymentNote);
  return leafIndex;
}

// Path A: the first worker gives up before pickup, the order is offered again and a
// second worker concludes it.
async function runLeavingPath(ctx, run, first, second) {
  const { chain, customer } = ctx;
  const steps = [];
  const record = async (label, fn) => {
    const r = await measureTx(label, fn);
    steps.push({ path: "leaving", run, label, gasUsed: r.gasUsed, noteLeafIndex: noteIndexIn(ctx, r.receipt) });
    return r;
  };
  const o = await openOrderForPath(ctx, record);
  await commitAndInform(ctx, o, first, 1, record, "_first");

  await record("leave_beforePickup (first worker's cancelOrder in WAITING)", () => chain.connect(first.wallet).cancelOrder(o.orderAddress));
  if ((await statusFor(ctx, o)) !== "PREPARATION") throw new Error("The order was not reopened");
  await expectOrderRatings(ctx, o.orderAddress, first.address, LEFT_BEFORE_PICKUP, 0, 0);
  await expectRefused("the customer's rating of a worker who left before pickup",
    () => chain.connect(customer).rateOrder.staticCall(o.orderAddress, first.address, 1),
    "Only the establishment rates a worker who left before pickup");
  await record("rateOrder_restaurant, worker who left before pickup", () => o.chainStealth.rateOrder(o.orderAddress, first.address, 2));

  await commitAndInform(ctx, o, second, 2, record, "_second");
  // The pickup key of the first worker does not open what was sealed for the second
  const forSecond = await readWorkerStrings(ctx, o.index, 2, 0);
  let opened = true;
  try {
    lateRelease.openForWorker(second.encryption.privateKey,
      lateRelease.pickupKeyFor(o.pickupSecret, o.index, first.address), forSecond.first, forSecond.second);
  } catch (err) {
    opened = err.message !== "PICKUP_KEY_MISMATCH";
  }
  if (opened) throw new Error("The first worker's pickup key opened the second worker's details");

  await pickupFor(ctx, o, second, record, "_second");
  const digest = await chain.handoverDigest(o.orderAddress, HANDOVER_DELIVERY, second.address);
  const clientSignature = await customer.signMessage(ethers.getBytes(digest));
  const delivery = await record("deliveryOrder_second", () => chain.connect(second.wallet).deliveryOrder(o.orderAddress, clientSignature));
  if ((await statusFor(ctx, o)) !== "CONCLUDED") throw new Error("The second worker did not conclude the order");
  await recordEndingNote(ctx, o, delivery.receipt, noteAmountOf(o, TOTAL_PRICE - o.gasStipend + DELIVERY_FEE, delivery.receipt), "deliveryOrder_second");
  await record("rateOrder_client, second worker", () => chain.connect(customer).rateOrder(o.orderAddress, second.address, SCORE_CLIENT));
  await record("rateOrder_restaurant, second worker", () => o.chainStealth.rateOrder(o.orderAddress, second.address, SCORE_RESTAURANT));
  await expectOrderRatings(ctx, o.orderAddress, first.address, LEFT_BEFORE_PICKUP, 0, 2);
  await expectOrderRatings(ctx, o.orderAddress, second.address, DELIVERED, SCORE_CLIENT, SCORE_RESTAURANT);
  return steps;
}

// Path B: the establishment replaces the first worker; the second picks up and then
// gives up, which ends the order (customer refunded, the establishment's collateral back as a
// note in the pool under the order's payment commitment) and lets both parties rate them.
async function runReplacementPath(ctx, run, first, second) {
  const { chain, customer } = ctx;
  const steps = [];
  const record = async (label, fn) => {
    const r = await measureTx(label, fn);
    steps.push({ path: "replacement", run, label, gasUsed: r.gasUsed, noteLeafIndex: noteIndexIn(ctx, r.receipt) });
    return r;
  };
  const o = await openOrderForPath(ctx, record);
  await commitAndInform(ctx, o, first, 1, record, "_first");

  await record("replacement (callSecondDeliveryman)", () => o.chainStealth.callSecondDeliveryman(o.orderAddress));
  if ((await statusFor(ctx, o)) !== "PREPARATION") throw new Error("The order was not reopened by the replacement");
  await record("rateOrder_restaurant, replaced worker", () => o.chainStealth.rateOrder(o.orderAddress, first.address, 2));

  await commitAndInform(ctx, o, second, 2, record, "_second");
  await pickupFor(ctx, o, second, record, "_second");
  const leaving = await record("leave_afterPickup (second worker's cancelOrder in DISPATCHED)", () => chain.connect(second.wallet).cancelOrder(o.orderAddress));
  if ((await statusFor(ctx, o)) !== "CANCELED BY SECOND DELIVERYMAN") throw new Error("Unexpected status after the leaving");
  // the worker's own leaving is paid for the note like any other ending: the note holds the collateral
  // and S beyond the cap
  await recordEndingNote(ctx, o, leaving.receipt, noteAmountOf(o, DELIVERY_FEE, leaving.receipt), "leave_afterPickup");
  await expectOrderRatings(ctx, o.orderAddress, second.address, LEFT_AFTER_PICKUP, 0, 0);
  await record("rateOrder_client, worker who left after pickup", () => chain.connect(customer).rateOrder(o.orderAddress, second.address, 1));
  await record("rateOrder_restaurant, worker who left after pickup", () => o.chainStealth.rateOrder(o.orderAddress, second.address, 1));
  await expectOrderRatings(ctx, o.orderAddress, first.address, LEFT_BEFORE_PICKUP, 0, 2);
  await expectOrderRatings(ctx, o.orderAddress, second.address, LEFT_AFTER_PICKUP, 1, 1);
  return steps;
}

// ─── Every ending of an order, with and without a payment commitment ──────────

const HOUR = 3600;
// The gas limit of every measured ending (it uses at most about 0.8 million)
const ENDING_GAS_LIMIT = 2000000n;
// steps before the ending: commit:<worker> (with the customer's addInformation), leave (the first
// worker withdraws, which reopens the order), pickup:<worker>, wait (one hour and one second).
// Workers: 1 and 2 have a record in the reputation contract; "new" is an account that never worked.
// pays: what the payout table gives each party (T = food total less the stipend, F = fee = collateral)
// fee: what the settlement fee does with a commitment: pays the sender for the note ("sender": the
// cap comes out of the note, the sender is paid the gas of the note within it and the one-time address
// gets the rest), goes back to the establishment's address ("establishment": no note), or none (not accepted)
const ENDINGS = [
  { key: "ORDERED, customer cancels", accept: false, steps: [], end: ["cancel", "customer"], pays: { customer: "T+F" }, fee: "none" },
  { key: "ORDERED, establishment refuses", accept: false, steps: [], end: ["cancel", "establishment"], pays: { customer: "T+F" }, fee: "none" },
  { key: "PREPARATION, customer cancels", steps: [], end: ["cancel", "customer"], pays: { customer: "F", establishment: "T+F" }, fee: "sender" },
  { key: "PREPARATION, establishment cancels", steps: [], end: ["cancel", "establishment"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "PREPARATION timeout", steps: ["wait"], end: ["cancel", "customer"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "reopened, customer cancels", steps: ["commit:1", "leave"], end: ["cancel", "customer"], pays: { customer: "F", establishment: "T+F" }, fee: "sender" },
  { key: "reopened, establishment cancels", steps: ["commit:1", "leave"], end: ["cancel", "establishment"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "reopened, timeout", steps: ["commit:1", "leave", "wait"], end: ["cancel", "customer"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "WAITING, customer cancels", steps: ["commit:1"], end: ["cancel", "customer"], pays: { establishment: "T+F", worker: "F" }, fee: "sender" },
  { key: "WAITING, establishment cancels", steps: ["commit:1"], end: ["cancel", "establishment"], pays: { customer: "T+F", worker: "F" }, fee: "establishment" },
  { key: "WAITING timeout", steps: ["commit:1", "wait"], end: ["cancel", "customer"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "WAITING, second worker withdraws", steps: ["commit:1", "leave", "commit:2"], end: ["cancel", "2"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "DISPATCHED, worker cancels (leaves after pickup)", steps: ["commit:1", "pickup:1"], end: ["cancel", "1"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "DISPATCHED timeout", steps: ["commit:1", "pickup:1", "wait"], end: ["cancel", "customer"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "DISPATCHED, customer cancels", steps: ["commit:1", "pickup:1"], end: ["cancel", "customer"], pays: { establishment: "T+F", worker: "F" }, fee: "sender" },
  { key: "DISPATCHED, establishment cancels", steps: ["commit:1", "pickup:1"], end: ["cancel", "establishment"], pays: { customer: "T+F", worker: "F" }, fee: "establishment" },
  { key: "contested, against the customer", steps: ["commit:1", "pickup:1"], end: ["contest", true], pays: { establishment: "T+F", worker: "F" }, fee: "sender" },
  { key: "contested, against the worker", steps: ["commit:1", "pickup:1"], end: ["contest", false], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "delivered", steps: ["commit:1", "pickup:1"], end: ["deliver", "1"], pays: { establishment: "T+F", worker: "F" }, fee: "sender" },
  // the worker charged with the leaving has no record yet (the first write of their record costs more)
  { key: "WAITING timeout, worker without a record", steps: ["commit:new", "wait"], end: ["cancel", "customer"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "WAITING, second worker withdraws, worker without a record", steps: ["commit:1", "leave", "commit:new"], end: ["cancel", "new"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "DISPATCHED, worker cancels, worker without a record", steps: ["commit:new", "pickup:new"], end: ["cancel", "new"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "DISPATCHED timeout, worker without a record", steps: ["commit:new", "pickup:new", "wait"], end: ["cancel", "customer"], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "contested, against the worker, worker without a record", steps: ["commit:new", "pickup:new"], end: ["contest", false], pays: { customer: "T+F", establishment: "F" }, fee: "sender" },
  { key: "delivered, worker without a record", steps: ["commit:new", "pickup:new"], end: ["deliver", "new"], pays: { establishment: "T+F", worker: "F" }, fee: "sender" },
];

// Runs every ending ENDING_ORDERS times with a payment commitment and once without. For the
// order without and the first one with: the lowest gas limit the ending is accepted with
// (bisection from the same state, which is restored). The acceptance and the measured ending are
// mined at ENDING_BASE_FEE and sent at that price with no tip: S is sized for that base fee, and the
// sender's net gas is its gas used less S / ENDING_BASE_FEE when the order pays it S.
async function runEndings(ctx, worker1, worker2) {
  const { chain, reputation, customer, deployer } = ctx;
  const provider = ethers.provider;
  const rpc = (method, params = []) => hre.network.provider.send(method, params);
  const record = async (label, fn) => measureTx(label, fn); // the steps before an ending are not reported
  const out = [];
  for (const e of ENDINGS) {
    const row = { key: e.key, steps: e.steps, sender: null, pays: e.pays, establishmentAmountWei: null, withCommitment: [], withoutCommitment: null };
    for (let n = 0; n <= ENDING_ORDERS; n++) {
      const withCommitment = n > 0; // the first order of each ending has no commitment
      const fresh = e.steps.concat(e.end.map(String)).some((x) => x.endsWith("new") )
        ? { wallet: ethers.Wallet.createRandom().connect(provider), encryption: newEncryptionKeyPair() } : null;
      if (fresh) {
        fresh.address = fresh.wallet.address;
        await (await deployer.sendTransaction({ to: fresh.address, value: ethers.parseEther("1") })).wait();
      }
      const W = { 1: worker1, 2: worker2, new: fresh };
      const o = await openOrderForPath(ctx, record, { accept: e.accept !== false, commitment: withCommitment, baseFee: ENDING_BASE_FEE });
      let commits = 0;
      for (const step of e.steps) {
        const [name, arg] = step.split(":");
        if (name === "wait") {
          await rpc("evm_increaseTime", [HOUR + 1]);
          await rpc("evm_mine");
        } else if (name === "commit") {
          commits += 1;
          await commitAndInform(ctx, o, W[arg], commits, record, "");
        } else if (name === "leave") {
          await (await chain.connect(worker1.wallet).cancelOrder(o.orderAddress)).wait();
          if ((await statusFor(ctx, o)) !== "PREPARATION") throw new Error(`${e.key}: the order was not reopened`);
        } else if (name === "pickup") {
          await pickupFor(ctx, o, W[arg], record, "");
        } else throw new Error(`Unknown step ${step}`);
      }

      // The ending: who sends it, and the call
      const [kind, arg] = e.end;
      let signer;
      let call;
      if (kind === "cancel") {
        signer = arg === "customer" ? customer : arg === "establishment" ? o.stealthWallet : W[arg].wallet;
        row.sender = arg === "customer" ? "customer" : arg === "establishment" ? "one-time address" : "worker";
        call = (overrides) => chain.connect(signer).cancelOrder(o.orderAddress, overrides);
      } else if (kind === "contest") {
        signer = o.stealthWallet;
        row.sender = "one-time address";
        call = (overrides) => o.chainStealth.contestOrder(o.orderAddress, arg, overrides);
      } else {
        signer = W[arg].wallet;
        row.sender = "worker";
        const digest = await chain.handoverDigest(o.orderAddress, HANDOVER_DELIVERY, W[arg].address);
        const clientSignature = await customer.signMessage(ethers.getBytes(digest));
        call = (overrides) => chain.connect(signer).deliveryOrder(o.orderAddress, clientSignature, overrides);
      }
      const accepted = async (gasLimit) => {
        const snap = await rpc("evm_snapshot");
        let ok = true;
        try {
          const receipt = await (await call({ gasLimit })).wait();
          ok = receipt.status === 1;
        } catch (err) { ok = false; }
        await rpc("evm_revert", [snap]);
        return ok;
      };
      let lowestGasLimit = null;
      if (n <= 1) {
        const snap = await rpc("evm_snapshot");
        const probe = Number((await (await call({})).wait()).gasUsed);
        await rpc("evm_revert", [snap]);
        let lo = probe - 1;
        let hi = Math.ceil(probe * 1.3);
        if (await accepted(lo)) throw new Error(`${e.key}: accepted with less gas than it used`);
        if (!(await accepted(hi))) throw new Error(`${e.key}: not accepted with 1.3 x the gas it used`);
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (await accepted(mid)) hi = mid; else lo = mid;
        }
        lowestGasLimit = hi;
      }

      const before = { oneTime: await provider.getBalance(o.stealthWallet.address), pool: await provider.getBalance(ctx.REPUTATION),
        sender: await provider.getBalance(signer.address) };
      // A gas limit of its own: an estimate made at a gas price of 0 (eth_estimateGas with a tip of 0, or
      // without a price) pays no one for the note, so it is short of the reimbursement's transfers. The
      // gas used does not depend on the limit.
      const r = await measureTx(e.key, async () => {
        await rpc("hardhat_setNextBlockBaseFeePerGas", [ethers.toQuantity(ENDING_BASE_FEE)]);
        return call({ maxFeePerGas: ENDING_BASE_FEE, maxPriorityFeePerGas: 0n, gasLimit: ENDING_GAS_LIMIT });
      });
      expectEqual(`${e.key}: gas price of the ending`, r.gasPrice, ENDING_BASE_FEE);
      const gasCost = BigInt(r.gasUsed) * r.gasPrice;
      const oneTimeSent = r.from === o.stealthWallet.address;
      const toOneTime = (await provider.getBalance(o.stealthWallet.address)) - before.oneTime + (oneTimeSent ? gasCost : 0n);
      const toPool = (await provider.getBalance(ctx.REPUTATION)) - before.pool;
      const T = TOTAL_PRICE - o.gasStipend;
      const amountOf = (x) => (x === "T+F" ? T + DELIVERY_FEE : x === "F" ? DELIVERY_FEE : 0n);
      const want = amountOf(e.pays.establishment);
      row.establishmentAmountWei = want;
      row.fee = e.fee;
      expectEqual(`${e.key}: order balance after the ending`, await provider.getBalance(o.orderAddress), 0);
      const leafIndex = noteIndexIn(ctx, r.receipt);
      const expectNote = withCommitment && want > 0n;
      if ((leafIndex !== null) !== expectNote) throw new Error(`${e.key}: ${leafIndex === null ? "no note" : "a note"}, with${withCommitment ? "" : "out"} a commitment`);
      // The settlement fee (0 without a commitment). With a note the cap (S, or NOTE_GAS x the ending's
      // gas price if less) comes out of it: the sender is paid the gas of the note within the cap (when
      // the one-time address sends, the whole cap is back at that address); without a note S goes back
      // to the one-time address.
      const S = o.settlementFee;
      const cap = expectNote ? reimbursementCap(NOTE_GAS, S, r.gasPrice) : 0n;
      const noteAmount = expectNote ? want + S - cap : 0n;
      expectEqual(`${e.key}: paid to the pool`, toPool, noteAmount);
      let paidForNote = 0n;
      if (!oneTimeSent) {
        // what the order paid the customer or the worker that sent the ending, beyond the payout table
        const payout = amountOf(e.pays[kind === "deliver" || (arg !== "customer" && arg !== "establishment") ? "worker" : "customer"]);
        paidForNote = (await provider.getBalance(signer.address)) - before.sender + gasCost - payout;
        if (expectNote && NOTE_GAS > 0n && !(paidForNote > 0n && paidForNote <= cap)) throw new Error(`${e.key}: the sender was paid ${paidForNote} for the note, the cap is ${cap}`);
        if (!expectNote) expectEqual(`${e.key}: paid to the sender for a note`, paidForNote, 0n);
      }
      const backToOneTime = expectNote ? cap - paidForNote : S;
      expectEqual(`${e.key}: paid to the one-time address`, toOneTime, (expectNote ? 0n : want) + backToOneTime);
      const field5 = (await o.chainStealth.getOrder(o.orderAddress))[5];
      expectEqual(`${e.key}: getOrder field [5] for the establishment`, field5, noteAmount);
      if (expectNote) {
        // The note is recorded as a delivery's is: the establishment can spend it
        o.paymentNote.amount = noteAmount;
        const leaves = await fetchNoteLeaves(ctx);
        expectEqual(`${e.key}: note leaf`, leaves[leafIndex], noteLeaf(o.paymentNote));
        ctx.revenueNotes.push(o.paymentNote);
      }
      // The sender's net gas: gas used less what it was paid for the note, at the price of the ending. When
      // the one-time address sends the ending, what comes back to it of S is the establishment's own
      // deposit, not a payment: its net gas is the gas used.
      const m = { gasUsed: r.gasUsed, lowestGasLimit, noteLeafIndex: leafIndex, settlementFeeWei: S, capWei: cap, paidForNoteWei: paidForNote,
        backToEstablishmentWei: withCommitment ? backToOneTime : 0n, oneTimeSent,
        paidForNoteGas: Number(paidForNote / r.gasPrice), netGas: r.gasUsed - Number(paidForNote / r.gasPrice) };
      if (withCommitment) row.withCommitment.push(m); else row.withoutCommitment = m;
    }
    out.push(row);
    console.log(`  ${e.key} (${row.sender}): without a commitment ${row.withoutCommitment.gasUsed}; with ${row.withCommitment.map((x) => x.gasUsed).join(" ")}` +
      `${row.withCommitment[0].noteLeafIndex === null ? " (no note)" : " (note)"}; lowest limit ${row.withoutCommitment.lowestGasLimit} / ${row.withCommitment[0].lowestGasLimit}`);
  }
  return out;
}

// ─── No-privacy cycle ─────────────────────────────────────────────────────────

// `payload` is the one string the baseline's makeOrder takes. Baseline (a) sends PLAIN_ORDER: the
// items and the delivery address in the clear, which the order stores and shows its worker.
// `withKey` sends the worker's key halves as the earlier measurements did; the baseline ignores them.
async function runNoPrivacyCycle(ctx, iteration, payload = PLAIN_ORDER, version = "no-privacy", withKey = false) {
  const { noChain, customer, establishment, courier } = ctx;
  const results = [];
  const push = (r) => { r.iteration = iteration; r.version = version; results.push(r); return r; };
  let orderAddress;
  let index;

  // 1. makeOrder (customer): the plain string, the establishment's main address
  push(await measureTx("makeOrder", () =>
    noChain.connect(customer).makeOrder(establishment.address, DELIVERY_FEE, TOTAL_PRICE, payload,
      { value: TOTAL_PRICE + DELIVERY_FEE })));
  index = await noChain.getIndex();
  orderAddress = await noChain.findAddress(index);

  // 2. prepareOrder (establishment main wallet): collateral = delivery fee
  push(await measureTx("prepareOrder", () =>
    noChain.connect(establishment.wallet).prepareOrder(orderAddress, { value: DELIVERY_FEE })));

  // 3. confirmIntention (courier): a zero key, as baseline (b) sends (the baseline ignores the
  //    storage address and the key halves)
  push(await measureTx("confirmIntention", () => {
    const key = courier.encryption.publicKey;
    const args = withKey
      ? [courier.address, ethers.encodeBytes32String(key.substring(0, 31)), ethers.encodeBytes32String(key.substring(31))]
      : [ethers.ZeroAddress, ethers.ZeroHash, ethers.ZeroHash];
    return noChain.connect(courier.wallet).confirmIntention(orderAddress, index, ...args);
  }));

  // 4. pickupOrder: the courier signs; the establishment submits
  push(await measureTx("pickupOrder", async () => {
    const digest = await noChain.handoverDigest(orderAddress, HANDOVER_PICKUP, courier.address);
    const workerSignature = await courier.wallet.signMessage(ethers.getBytes(digest));
    return noChain.connect(establishment.wallet).pickupOrder(orderAddress, workerSignature);
  }));

  // 5. deliveryOrder: the customer signs; the courier submits
  push(await measureTx("deliveryOrder", async () => {
    const digest = await noChain.handoverDigest(orderAddress, HANDOVER_DELIVERY, courier.address);
    const clientSignature = await customer.signMessage(ethers.getBytes(digest));
    return noChain.connect(courier.wallet).deliveryOrder(orderAddress, clientSignature);
  }));

  const order = await noChain.connect(customer).getOrder(orderAddress);
  if (order[3] !== "CONCLUDED") throw new Error(`Expected CONCLUDED, got ${order[3]}`);
  if (order[5] !== 0n) throw new Error(`getOrder field [5] should be 0, got ${order[5]}`);
  // The baseline pays its parties in the transaction that ends the order, and shows the worker the plain string
  expectEqual("Baseline order balance after the delivery", await ethers.provider.getBalance(orderAddress), 0);
  if ((await noChain.connect(courier.wallet).getOrder(orderAddress))[1] !== payload) throw new Error("The baseline's worker does not read the plain string");

  // 6-7. The two ratings, in the clear: the customer, then the establishment's main wallet
  push(await measureTx("rateOrder_client", () =>
    noChain.connect(customer).rateOrder(orderAddress, courier.address, SCORE_CLIENT)));
  push(await measureTx("rateOrder_restaurant", () =>
    noChain.connect(establishment.wallet).rateOrder(orderAddress, courier.address, SCORE_RESTAURANT)));
  const ratings = await noChain.orderRatings(orderAddress);
  if (ratings[0] !== BigInt(SCORE_CLIENT) || ratings[1] !== BigInt(SCORE_RESTAURANT)) throw new Error("Baseline ratings not recorded");

  for (const r of results) { delete r.receipt; delete r.result; }
  return results;
}

// ─── Report ───────────────────────────────────────────────────────────────────

const fmtGas = (v) => (v == null ? "n/a" : Math.round(v).toLocaleString("en-US"));
const fmtMs = (v) => (v == null ? "n/a" : v.toFixed(1));
const fmtEth = (wei) => ethers.formatEther(wei);
const fmtGwei = (wei) => ethers.formatUnits(wei, "gwei");

function table(headers, rows, aligns) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => "| " + cells.map((c, i) =>
    (aligns && aligns[i] === "l") ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i])).join(" | ") + " |";
  const sep = "|" + widths.map((w) => "-".repeat(w + 2)).join("|") + "|";
  return [line(headers), sep, ...rows.map(line)].join("\n");
}

function opStats(results, op) {
  const rows = results.filter((r) => r.label === op);
  const first = rows.find((r) => r.iteration === 1);
  const rest = rows.filter((r) => r.iteration > 1);
  return {
    iter1Gas: first ? first.gasUsed : null,
    rest: stats(rest.map((r) => r.gasUsed)),
    all: stats(rows.map((r) => r.gasUsed)),
    latency: stats(rows.map((r) => r.latencyMs)),
    maxGas: rows.length ? Math.max(...rows.map((r) => r.gasUsed)) : null,
  };
}

function cycleTotals(results, exclude = []) {
  const byIter = new Map();
  for (const r of results) {
    if (exclude.includes(r.label)) continue;
    const t = byIter.get(r.iteration) || { gas: 0, latency: 0 };
    t.gas += r.gasUsed;
    t.latency += r.latencyMs;
    byIter.set(r.iteration, t);
  }
  const iters = [...byIter.entries()].sort((a, b) => a[0] - b[0]);
  return {
    iter1: byIter.get(1) || null,
    restGas: stats(iters.filter(([i]) => i > 1).map(([, t]) => t.gas)),
    allGas: stats(iters.map(([, t]) => t.gas)),
    allLatency: stats(iters.map(([, t]) => t.latency)),
  };
}

function delta(p, np) {
  if (p == null || np == null || np === 0) return "n/a";
  const d = (p / np - 1) * 100;
  return (d >= 0 ? "+" : "") + d.toFixed(1) + "%";
}

function perOpTable(results, ops) {
  const rows = ops.map((op) => {
    const st = opStats(results, op);
    const offchain = st.all && st.all.max === 0;
    if (offchain) return [op, "off-chain", "", "", "", "", fmtMs(st.latency && st.latency.mean)];
    return [
      op,
      fmtGas(st.iter1Gas),
      fmtGas(st.rest && st.rest.mean),
      fmtGas(st.rest && st.rest.stddev),
      st.rest ? `${fmtGas(st.rest.min)}-${fmtGas(st.rest.max)}` : "n/a",
      fmtGas(st.all && st.all.mean),
      fmtMs(st.latency && st.latency.mean),
    ];
  });
  const ct = cycleTotals(results);
  rows.push([
    "TOTAL on-chain / cycle",
    fmtGas(ct.iter1 && ct.iter1.gas),
    fmtGas(ct.restGas && ct.restGas.mean),
    fmtGas(ct.restGas && ct.restGas.stddev),
    ct.restGas ? `${fmtGas(ct.restGas.min)}-${fmtGas(ct.restGas.max)}` : "n/a",
    fmtGas(ct.allGas && ct.allGas.mean),
    fmtMs(ct.allLatency && ct.allLatency.mean),
  ]);
  if (ops.includes("poolDeposit")) {
    const cw = cycleTotals(results, ["poolDeposit"]);
    rows.push([
      "TOTAL without poolDeposit",
      fmtGas(cw.iter1 && cw.iter1.gas),
      fmtGas(cw.restGas && cw.restGas.mean),
      fmtGas(cw.restGas && cw.restGas.stddev),
      cw.restGas ? `${fmtGas(cw.restGas.min)}-${fmtGas(cw.restGas.max)}` : "n/a",
      fmtGas(cw.allGas && cw.allGas.mean),
      fmtMs(cw.allLatency && cw.allLatency.mean),
    ]);
  }
  return table(
    ["Operation", "Gas iter 1", "Gas mean 2..N", "SD 2..N", "Min-Max 2..N", "Gas mean 1..N", "Latency ms (mean)"],
    rows, ["l"]);
}

function generateReport(ctx, privacyResults, noPrivacyResults) {
  const L = [];
  const N = ITERATIONS;
  L.push("=".repeat(100));
  L.push("FOODCHAIN LOCAL BENCHMARK (Hardhat in-process network) — Privacy vs No-Privacy");
  L.push("=".repeat(100));
  L.push("");
  L.push("SETUP");
  L.push(table(["Parameter", "Value"], [
    ["Network", `Hardhat ${ctx.env.hardhatVersion} in-process, chainId ${ctx.env.chainId}, hardfork ${ctx.env.hardfork}`],
    ["Solidity", "0.8.20, optimizer 200 runs, evm target paris"],
    ["Hasher", `${HASHER}: poseidon-solidity 0.0.5, solc 0.8.20, optimizer runs 2^32-1, called at its address (scripts/poseidon-t3)`],
    ["ZK","Groth16 (snarkjs 0.7.6); one real proof per cycle (the pool withdrawal), verified on-chain"],
    ["Circuit", `mergeWithdraw(${NOTE_TREE_DEPTH}) circuits/mergeWithdraw_0001.zkey`],
    ["Ratings", "Chain.rateOrder(order, worker, score), in the clear: the customer from its wallet, the establishment from the order's stealth wallet"],
    ["Note tree", `depth ${NOTE_TREE_DEPTH} (Poseidon); ${ctx.noteLeavesBeforeRun} notes before cycle 1 (` +
      (ctx.noteStart ? `a tree of ${ctx.noteStart.index} leaves installed in storage` : "dummy") +
      ` + seed note + ${WARMUP_NOTES} warm-up), ${ctx.noteLeavesAfterRun} after the last cycle`],
    ["Courier", WARMUP_DELIVERIES > 0 ? `${WARMUP_DELIVERIES} deliveries with both ratings before cycle 1` : "new in cycle 1 (no delivery, no rating before)"],
    ["Payloads", `makeOrder strings ${ctx.payloadChars.makeOrder.establishment} + ${ctx.payloadChars.makeOrder.client} characters ` +
      `(establishment: {items, k}; customer: items); addInformation strings ${ctx.payloadChars.addInformation.first} + ` +
      `${ctx.payloadChars.addInformation.second} characters ({restaurantId, s} for the courier's key; sealed {deliveryAddress, items})`],
    ["Iterations", `${N} per variant`],
    ["Baselines", `(a) contracts_no_privacy, makeOrder string of ${PLAIN_ORDER.length} characters (items and delivery address); (b) the privacy contracts, every mechanism off, the same string`],
    ["Order values", `total ${fmtEth(TOTAL_PRICE)} ETH, delivery fee ${fmtEth(DELIVERY_FEE)} ETH, pool deposit ${fmtEth(POOL_DEPOSIT)} ETH`],
    ["Gas stipend", `eth_gasPrice x ${STIPEND_GAS} x 1.5 (customer-frontend estimateGasStipend)`],
    ["Withdrawal", `deliveryFee + settlement fee + eth_gasPrice x ${ORDER_GAS_BUDGET} x 1.5 (manager dApp, orderFunding.js)`],
    ["Settlement fee", `NOTE_GAS ${NOTE_GAS} x the legacy gas price of prepareOrder x 1.5 with a payment commitment, sent with the collateral (manager dApp); an ending with the note pays its sender the gas the note used, measured by the order, at most the cap`],
    ["Gas limits", "one-time address: eth_estimateGas x 1.2 (manager dApp); the other senders: the node's estimate (their dApps send it x 1.25)"],
    ["Node.js", `${process.version} (${process.platform} ${process.arch})`],
  ], ["l", "l"]));
  L.push("");
  L.push("Latency of an on-chain operation runs from the start of its client-side preparation (encryption,");
  L.push("commitments, gas estimation) to the mined receipt. zkProof_mergeWithdraw includes reading the");
  L.push("NoteAdded logs, rebuilding the tree and fullProve. sealDetails is the customer's part of the late");
  L.push("release (pickup key, sealing, encryption of the seal value for the courier); openDetails is the");
  L.push("courier's (reading the Information log, decryption, opening with the pickup key).");
  L.push("");

  L.push("DEPLOYMENT GAS");
  const depRows = [
    ...ctx.privacyDeployGas.map((d) => ["privacy", d.label, fmtGas(d.gasUsed)]),
    ["privacy", "TOTAL", fmtGas(ctx.privacyDeployGas.reduce((s, d) => s + d.gasUsed, 0))],
    ...ctx.noPrivacyDeployGas.map((d) => ["no-privacy", d.label, fmtGas(d.gasUsed)]),
    ["no-privacy", "TOTAL", fmtGas(ctx.noPrivacyDeployGas.reduce((s, d) => s + d.gasUsed, 0))],
  ];
  L.push(table(["Variant", "Contract / tx", "Gas"], depRows, ["l", "l"]));
  L.push("");

  L.push(`TABLE A — Privacy variant, gas per operation (iteration 1 vs iterations 2..${N})`);
  L.push(perOpTable(privacyResults, PRIVACY_OPS));
  L.push("");
  L.push(`TABLE B — Baseline (a): no-privacy contracts, items and delivery address in the clear (${PLAIN_ORDER.length} characters in makeOrder), gas per operation`);
  L.push(perOpTable(noPrivacyResults, NO_PRIVACY_OPS));
  L.push("");
  const variant = (key) => ctx.variants.find((v) => v.key === key);
  const off = variant("off");
  if (off) {
    L.push("TABLE B2 — Baseline (b): the privacy contracts with every mechanism off (the same plain string, the establishment's own");
    L.push("account, no stipend, no announcement, payment commitment zero, no pool call, a zero key at confirmIntention, no addInformation)");
    L.push(perOpTable(off.results, NO_PRIVACY_OPS));
    L.push("");
  }

  L.push(`TABLE C — Overhead of the privacy cycle against baseline (a), per call (gas, mean of iterations 2..${N}; iteration 1 apart)`);
  const onChainOps = PRIVACY_OPS.filter((op) => !OFFCHAIN_OPS.includes(op));
  const signed = (v) => (v == null ? "n/a" : (v >= 0 ? "+" : "-") + fmtGas(Math.abs(v)));
  const cRows = onChainOps.map((op) => {
    const p = opStats(privacyResults, op);
    const shared = NO_PRIVACY_OPS.includes(op);
    const np = shared ? opStats(noPrivacyResults, op) : null;
    const pRest = p.rest && p.rest.mean;
    const npRest = np ? np.rest && np.rest.mean : 0;
    return [op,
      fmtGas(pRest), shared ? fmtGas(npRest) : "-", signed(pRest == null ? null : pRest - npRest), shared ? delta(pRest, npRest) : "privacy only",
      fmtGas(p.iter1Gas), shared ? fmtGas(np.iter1Gas) : "-", signed(p.iter1Gas == null ? null : p.iter1Gas - (np ? np.iter1Gas : 0))];
  });
  const npc = cycleTotals(noPrivacyResults);
  for (const [name, pc] of [["TOTAL on-chain / cycle", cycleTotals(privacyResults)],
    ["TOTAL without poolDeposit", cycleTotals(privacyResults, ["poolDeposit"])]]) {
    const pRest = pc.restGas && pc.restGas.mean;
    const npRest = npc.restGas && npc.restGas.mean;
    cRows.push([name, fmtGas(pRest), fmtGas(npRest), signed(pRest == null ? null : pRest - npRest), delta(pRest, npRest),
      fmtGas(pc.iter1 && pc.iter1.gas), fmtGas(npc.iter1 && npc.iter1.gas), signed(pc.iter1 && npc.iter1 ? pc.iter1.gas - npc.iter1.gas : null)]);
  }
  L.push(table(["Operation", "Privacy 2..N", "Baseline 2..N", "Overhead 2..N", "Overhead %", "Privacy it.1", "Baseline it.1", "Overhead it.1"],
    cRows, ["l"]));
  L.push("");

  if (off) {
    // The same comparison against baseline (b), and the two baselines against each other
    const gasOf = (results, op, first) => {
      const st = opStats(results, op);
      return first ? st.iter1Gas : st.rest && st.rest.mean;
    };
    const tot = (results, exclude, first) => {
      const t = cycleTotals(results, exclude);
      return first ? t.iter1 && t.iter1.gas : t.restGas && t.restGas.mean;
    };
    const ratio = (a, b) => (a == null || !b ? "n/a" : (a / b).toFixed(2) + "x");
    L.push(`TABLE C2 — The privacy cycle against both baselines (gas, mean of iterations 2..${N})`);
    const rows = onChainOps.map((op) => {
      const p = gasOf(privacyResults, op);
      const a = NO_PRIVACY_OPS.includes(op) ? gasOf(noPrivacyResults, op) : null;
      const b = NO_PRIVACY_OPS.includes(op) ? gasOf(off.results, op) : null;
      return [op, fmtGas(p), a == null ? "-" : fmtGas(a), b == null ? "-" : fmtGas(b),
        a == null ? "-" : signed(b - a), signed(p - (a || 0)), signed(p - (b || 0))];
    });
    for (const [name, exclude, first] of [["TOTAL on-chain / cycle", [], false], ["TOTAL without poolDeposit", ["poolDeposit"], false],
      ["TOTAL, iteration 1", [], true], ["TOTAL without poolDeposit, iteration 1", ["poolDeposit"], true]]) {
      const p = tot(privacyResults, exclude, first);
      const a = tot(noPrivacyResults, [], first);
      const b = tot(off.results, [], first);
      rows.push([name, fmtGas(p), fmtGas(a), fmtGas(b), signed(b - a), `${signed(p - a)} (${ratio(p, a)})`, `${signed(p - b)} (${ratio(p, b)})`]);
    }
    L.push(table(["Operation", "Privacy", "Baseline (a)", "Baseline (b)", "(b) - (a)", "Privacy - (a)", "Privacy - (b)"], rows, ["l"]));
    L.push("Neither ratio includes the cash-out that turns the establishment's notes into money, nor the fill level of the note tree.");
    L.push("");

    L.push(`TABLE C3 — Variants of the cycle on the privacy contracts, each from the state before cycle 1 (gas)`);
    const full = variant("full");
    const fullLater = tot(full.results, [], false);
    const offLater = tot(off.results, [], false);
    L.push(table(["Variant", "Iter 1", "Mean 2..N", "Min-Max 2..N", "Without poolDeposit 2..N", "vs every mechanism on", "vs baseline (b)", "Transactions"],
      ctx.variants.map((v) => {
        const t = cycleTotals(v.results);
        const w = cycleTotals(v.results, ["poolDeposit"]);
        const txs = v.results.filter((r) => r.iteration === 1 && r.gasUsed > 0).length;
        return [v.name, fmtGas(t.iter1.gas), fmtGas(t.restGas.mean), `${fmtGas(t.restGas.min)}-${fmtGas(t.restGas.max)}`, fmtGas(w.restGas.mean),
          signed(t.restGas.mean - fullLater), signed(t.restGas.mean - offLater), txs];
      }), ["l"]));
    L.push("A mechanism's overhead is read twice: what the cycle loses when only it is switched off, and what baseline (b) gains");
    L.push("when only it is switched on. The two differ where mechanisms interact. Without the pool's funding a one-time address");
    L.push("is funded by a plain transfer from the establishment's wallet (fundTransfer), which no dApp does.");
    L.push("");
  }

  L.push("TABLE D — Off-chain operations (ms)");
  L.push(table(["Operation", "Mean", "Median", "SD", "Min", "Max"], OFFCHAIN_OPS.map((op) => {
    const st = stats(privacyResults.filter((r) => r.label === op).map((r) => r.latencyMs));
    return [op, fmtMs(st.mean), fmtMs(st.median), fmtMs(st.stddev), fmtMs(st.min), fmtMs(st.max)];
  }), ["l"]));
  const partRows = [["zkProof_mergeWithdraw: logs and tree", "treeMs"], ["zkProof_mergeWithdraw: witness and proof (fullProve)", "proveMs"]].map(([name, key]) => {
    const first = ctx.proofParts.find((x) => x.iteration === 1);
    const st = stats(ctx.proofParts.filter((x) => x.iteration > 1).map((x) => x[key]));
    return [name, fmtMs(first && first[key]), fmtMs(st && st.mean), fmtMs(st && st.min), fmtMs(st && st.max)];
  });
  L.push(table(["Part of the proof step", "Iter 1", `Mean 2..${N}`, "Min", "Max"], partRows, ["l"]));
  L.push("Iteration 1 includes the first use of the circuit files and of the prover's threads in the process.");
  L.push("");

  L.push("TABLE D2 — Leaf index of each note the cycles added, with the gas of the call");
  L.push(table(["Iter", "Operation", "Leaf index", "1 bits", "Gas"], ctx.noteIndices.map((x) =>
    [x.iteration, x.operation, x.leafIndex, x.leafIndex.toString(2).replace(/0/g, "").length, fmtGas(x.gasUsed)]), ["r", "l"]));
  L.push("");

  L.push("TABLE E — Stealth wallet gas stipend (paid by makeOrder, spent first on the pool withdrawal)");
  L.push(table(
    ["Iter", "gasPrice@order (gwei)", "Stipend (ETH)", "Withdraw upfront (ETH)", "Stipend / upfront", "Withdraw gasUsed",
      "Upfront ethers-v5 1559 (ETH)", "Covers v5?", "Stealth gas (4 tx)", "Stealth final bal. (ETH)"],
    ctx.stipendChecks.map((c) => [
      c.iteration,
      fmtGwei(c.gasPriceAtOrder),
      fmtEth(c.stipend),
      fmtEth(c.withdrawUpfront),
      (Number(c.stipend) / Number(c.withdrawUpfront)).toFixed(3),
      fmtGas(c.withdrawGasUsed),
      fmtEth(c.withdrawUpfrontEthersV5),
      c.stipend >= c.withdrawUpfrontEthersV5 ? "yes" : "NO",
      fmtGas(c.stealthGasUsed),
      fmtEth(c.stealthFinalBalance),
    ])));
  L.push("Withdraw upfront = gasLimit x gasPrice of the legacy transaction this script sends (the price the");
  L.push("stipend formula uses). 'Upfront ethers-v5 1559' = gasLimit x (2 x baseFee + 1.5 gwei), what an");
  L.push("ethers v5 wallet (manager dApp) commits when it fills EIP-1559 fees itself.");
  L.push("");

  L.push("TABLE F — Transactions of the one-time address: gas used and the gas limit sent (eth_estimateGas x 1.2, as the manager dApp)");
  L.push(table(["Operation", "Max gasUsed", "Its gas limit", "Smallest limit / gasUsed", "Largest limit x gas price (ETH)"],
    ONE_TIME_OPS.map((op) => {
      const rows = privacyResults.filter((r) => r.label === op);
      const top = rows.reduce((a, r) => (a === null || r.gasUsed > a.gasUsed ? r : a), null);
      const upfront = rows.reduce((a, r) => (r.gasLimit * r.gasPrice > a ? r.gasLimit * r.gasPrice : a), 0n);
      return [op, fmtGas(top.gasUsed), fmtGas(Number(top.gasLimit)),
        Math.min(...rows.map((r) => Number(r.gasLimit) / r.gasUsed)).toFixed(3), fmtEth(upfront)];
    }), ["l"]));
  L.push("No dApp sends a fixed gas limit: the customer's and the worker's send the node's estimate x 1.25, the manager's x 1.2.");
  L.push("");

  L.push(`TABLE G — Cash-out withdrawals of one denomination (${fmtEth(CASHOUT_DENOMINATION)} ETH), after the cycles, not in the CSV`);
  const twoNote = opStats(privacyResults, "poolWithdraw");
  L.push(table(["Notes to choose from", "Inputs", "Withdraw gasUsed", "Gas limit (estimate x 1.2)", "vs poolWithdraw mean 2..N", "Proof ms"],
    ctx.cashouts.map((d) => [d.name, d.notes, fmtGas(d.gasUsed), fmtGas(Number(d.gasLimit)),
      twoNote.rest ? delta(d.gasUsed, twoNote.rest.mean) : "n/a", fmtMs(d.proofMs)]), ["l", "l"]));
  L.push("The establishment's own wallet sends each withdrawal and receives it (manager dApp, cashout.js). With");
  L.push("one input the second is the dummy note (note index 0), whose nullifier hash is never marked spent.");
  L.push("");

  L.push("TABLE H — Paths that are not in a normal cycle (gas per call; run 1: workers without a record, run 2: the same workers again)");
  const pathLabels = [];
  for (const st of ctx.pathSteps) {
    const key = `${st.path}|${st.label}`;
    if (!pathLabels.includes(key)) pathLabels.push(key);
  }
  const pathRuns = [...new Set(ctx.pathSteps.map((st) => st.run))].sort((a, b) => a - b);
  const pathGas = (key, run) => {
    const st = ctx.pathSteps.find((x) => `${x.path}|${x.label}` === key && x.run === run);
    return st ? st.gasUsed : null;
  };
  const hRows = pathLabels.map((key) => [key.split("|")[0], key.split("|")[1], ...pathRuns.map((run) => fmtGas(pathGas(key, run)))]);
  for (const name of [...new Set(ctx.pathSteps.map((st) => st.path))]) {
    hRows.push([name, "TOTAL of the path", ...pathRuns.map((run) =>
      fmtGas(ctx.pathSteps.filter((st) => st.path === name && st.run === run).reduce((acc, st) => acc + st.gasUsed, 0)))]);
  }
  L.push(table(["Path", "Call", ...pathRuns.map((run) => `Gas run ${run}`)], hRows, ["l", "l"]));
  L.push("leaving: the first worker gives up before pickup, the order is offered again, a second worker concludes.");
  L.push("replacement: the establishment replaces the first worker; the second picks up and then gives up. That leaving ends");
  L.push("the order and returns the establishment's collateral as a note in the pool (leaves " +
    ctx.pathSteps.filter((st) => st.label.startsWith("leave_afterPickup")).map((st) => st.noteLeafIndex).join(", ") + ").");
  L.push("Both use a fresh stealth address and a payment commitment, as the cycle; no pool deposit or withdrawal");
  L.push("(the deployer funds the stealth wallet directly, which is not what the dApp does).");
  L.push("");
  if (ctx.endings.length) {
    L.push(`TABLE I — Every ending, without a payment commitment (one order) and with one (${ENDING_ORDERS} orders; median, range)`);
    const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const gasOf = (wei) => Number(BigInt(wei) / ENDING_BASE_FEE);
    L.push(table(["Ending", "Sent by", "Establishment gets", "Gas without", "Gas with (median)", "Range", "S", "Paid to the sender for the note (gas)",
      "Back to the establishment's address (gas)", "Net gas (median)", "Net less gas without", "Note at leaves", "Lowest limit without", "Lowest limit with", "Limit / gas"],
      ctx.endings.map((e) => {
        const g = e.withCommitment.map((x) => x.gasUsed);
        const first = e.withCommitment[0];
        const note = first.noteLeafIndex !== null;
        const own = first.oneTimeSent;
        const net = med(e.withCommitment.map((x) => x.netGas));
        const what = e.fee === "none" ? "-" : e.fee === "establishment" ? "back to the establishment" : own ? "back to the establishment (sender)" : "pays the sender";
        return [e.key, e.sender, e.pays.establishment || "0", fmtGas(e.withoutCommitment.gasUsed), fmtGas(med(g)) + (note ? ", note" : ""),
          `${fmtGas(Math.min(...g))}-${fmtGas(Math.max(...g))}`, what,
          note && !own ? fmtGas(med(e.withCommitment.map((x) => x.paidForNoteGas))) : "-",
          e.fee === "none" ? "-" : fmtGas(med(e.withCommitment.map((x) => gasOf(x.backToEstablishmentWei)))),
          fmtGas(net), note && !own ? fmtGas(net - e.withoutCommitment.gasUsed) : "-",
          note ? e.withCommitment.map((x) => x.noteLeafIndex).join(" ") : "-",
          fmtGas(e.withoutCommitment.lowestGasLimit), fmtGas(first.lowestGasLimit), (first.lowestGasLimit / first.gasUsed).toFixed(3)];
      }), ["l", "l", "l", "r", "r", "r", "l"]));
    L.push("T = food total less the stipend, F = fee = collateral. Every order has a fresh one-time address with a stipend, funded by");
    L.push("the deployer; workers have a record unless the row says otherwise. With a commitment, whatever the order pays its");
    L.push("establishment is a note in the pool, inserted by the ending's transaction; without, a transfer. An order in ORDERED has no");
    L.push("commitment yet. The lowest limit is found by bisection for the order without a commitment and the first one with.");
    L.push(`With a commitment the establishment also deposits the settlement fee S = NOTE_GAS (${NOTE_GAS}) x the gas price of prepareOrder x 3/2.`);
    L.push(`The acceptance and the measured ending are mined at a base fee of ${ethers.formatUnits(ENDING_BASE_FEE, "gwei")} gwei and sent at that price with no tip, so S is`);
    L.push(`${fmtGas(gasOf(settlementFeeFor(NOTE_GAS, ENDING_BASE_FEE)))} gas at the price of the ending and the cap NOTE_GAS x the price, ${fmtGas(Number(NOTE_GAS))} gas. An ending with the note pays its`);
    L.push("sender the gas the note used, measured by the order; the one-time address gets the rest of the cap, and the note the rest");
    L.push("of S. When the one-time address sends the ending, the whole cap comes back to it. An ending without a note gives S back to");
    L.push("the one-time address. Net gas = gas used less what the sender was paid for the note, in gas at the price of the ending; when");
    L.push("the one-time address sends the ending, what comes back to it of S is the establishment's own deposit, so its net gas is the");
    L.push("gas used. \"Net less gas without\": the sender's net gas against the same ending without a commitment.");
    L.push("");
  }
  if (ctx.warnings.length) {
    L.push("WARNINGS");
    for (const w of ctx.warnings) L.push("  - " + w);
    L.push("");
  }

  L.push("NOTES");
  L.push("- Each privacy cycle inserts 3 notes into the note tree (pool deposit, change note, revenue note).");
  L.push("- Whatever an order with a payment commitment pays its establishment, in any ending, is a note in the pool.");
  L.push("- Baseline (a) pays its parties by transfers in the transaction that ends the order, as baseline (b) does.");
  L.push("- Every past root stays valid (mapping, O(1)). Each insertion records its new root in a mapping slot");
  L.push("  that was never written (zero -> non-zero SSTORE) and writes one filled-subtree slot.");
  if (WARMUP_DELIVERIES > 0) {
    L.push("- The warm-up deliveries already wrote Chain.lastOrder and the courier's record, so iteration 1");
    L.push("  pays only the tree levels whose filled-subtree slot is still empty.");
  } else {
    L.push("- Iteration 1 is the first cycle of a new worker. It also pays first writes that later cycles do");
    L.push("  not: Chain.lastOrder, the courier's record (deliveries, ratings), and tree levels whose");
    L.push("  filled-subtree slot is still empty.");
  }
  L.push("- The customer's two strings for the courier are emitted by Storage (event Information) and not stored.");
  L.push("- One order per cycle uses a fresh stealth account; the stipend transfer always creates it.");
  L.push("");
  return L.join("\n");
}

function generateCSV(privacyResults, noPrivacyResults) {
  const lines = ["version,iteration,operation,gasUsed,latencyMs,costETH,memDeltaKB"];
  for (const r of [...privacyResults, ...noPrivacyResults]) {
    lines.push(`${r.version},${r.iteration},${r.label},${r.gasUsed},${r.latencyMs.toFixed(4)},${r.costETH.toFixed(9)},${r.memDeltaKB.toFixed(2)}`);
  }
  return lines.join("\n") + "\n";
}

// Machine-readable summary of the same figures (no keys, no payload contents)
function generateSummary(ctx, privacyResults, noPrivacyResults) {
  const perOp = (results, ops) => Object.fromEntries(ops.map((op) => {
    const rows = results.filter((r) => r.label === op);
    const offchain = OFFCHAIN_OPS.includes(op);
    const values = rows.map((r) => (offchain ? r.latencyMs : r.gasUsed));
    return [op, {
      unit: offchain ? "ms" : "gas",
      perIteration: values,
      first: values[0],
      later: stats(values.slice(1)),
      all: stats(values),
      latencyMs: stats(rows.map((r) => r.latencyMs)),
    }];
  }));
  const totals = (results, exclude) => {
    const t = cycleTotals(results, exclude);
    return { first: t.iter1 && t.iter1.gas, later: t.restGas, all: t.allGas };
  };
  return {
    generatedAt: new Date().toISOString(),
    script: "benchmarking/benchmark-hardhat.cjs",
    env: ctx.env,
    settings: {
      iterations: ITERATIONS, warmupNotes: WARMUP_NOTES, warmupDeliveries: WARMUP_DELIVERIES,
      noteStartIndex: NOTE_START_INDEX, hasher: HASHER, noteGas: NOTE_GAS, settlementFeeRoom: "3/2", settlementFeeRule: "B: the sender of an ending with the note is paid the gas the note used, at the ending's gas price, at most the cap", endingBaseFeeWei: ENDING_BASE_FEE,
      endingOrders: ENDING_ORDERS, plainOrderChars: PLAIN_ORDER.length,
      totalPriceWei: TOTAL_PRICE, deliveryFeeWei: DELIVERY_FEE, poolDepositWei: POOL_DEPOSIT,
      cashoutDenominationWei: CASHOUT_DENOMINATION, denominationWei: DENOMINATION,
      orderGasBudget: ORDER_GAS_BUDGET, oneTimeGasMarginPercent: ONE_TIME_GAS_MARGIN_PERCENT,
      scores: { client: SCORE_CLIENT, restaurant: SCORE_RESTAURANT },
      payloadChars: ctx.payloadChars,
    },
    deployGas: { privacy: ctx.privacyDeployGas, noPrivacy: ctx.noPrivacyDeployGas },
    privacy: {
      operations: perOp(privacyResults, PRIVACY_OPS),
      cycleGas: totals(privacyResults, []),
      cycleGasWithoutPoolDeposit: totals(privacyResults, ["poolDeposit"]),
    },
    // Baseline (a): contracts/contracts_no_privacy, the items and the delivery address in makeOrder's string
    noPrivacy: { payload: "items and delivery address", payloadChars: PLAIN_ORDER.length,
      operations: perOp(noPrivacyResults, NO_PRIVACY_OPS), cycleGas: totals(noPrivacyResults, []) },
    noPrivacyItemsOnly: ctx.baselineItemsOnly.length ? { payload: "items only; the worker's key halves in confirmIntention's calldata", payloadChars: JSON.stringify(PLAIN_ITEMS).length,
      operations: perOp(ctx.baselineItemsOnly, NO_PRIVACY_OPS), cycleGas: totals(ctx.baselineItemsOnly, []) } : null,
    // Baseline (b) is the variant "off"; "full" repeats the privacy cycles from the same state
    variants: Object.fromEntries(ctx.variants.map((v) => [v.key, {
      name: v.name, mechanisms: v.mechanisms, payloadChars: v.payloadChars,
      operations: perOp(v.results, CHAIN_OPS.filter((op) => v.results.some((r) => r.label === op))),
      cycleGas: totals(v.results, []),
      cycleGasWithoutPoolDeposit: totals(v.results, ["poolDeposit"]),
      noteIndices: v.noteIndices,
    }])),
    endings: ctx.endings,
    // the cycle's delivery with the payment commitment: what the courier was paid for the note
    deliveryReimbursements: ctx.deliveryReimbursements,
    paths: ctx.pathSteps,
    cashouts: ctx.cashouts,
    noteLeaves: { beforeCycles: ctx.noteLeavesBeforeRun, afterCycles: ctx.noteLeavesAfterRun },
    noteIndices: ctx.noteIndices,
    proofParts: ctx.proofParts,
    host: { cpu: os.cpus()[0].model.trim(), threads: os.cpus().length, node: process.version },
    warnings: ctx.warnings,
  };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\nFoodChain local benchmark — ${ITERATIONS} iterations, ${WARMUP_NOTES} warm-up notes, ${WARMUP_DELIVERIES} warm-up deliveries\n`);
  for (const f of [MERGE_WASM, MERGE_ZKEY]) {
    if (!fs.existsSync(f)) throw new Error(`Missing circuit file: ${f}`);
  }
  for (const [name, v] of [["WARMUP_NOTES", WARMUP_NOTES], ["WARMUP_DELIVERIES", WARMUP_DELIVERIES], ["NOTE_START_INDEX", NOTE_START_INDEX]]) {
    if (!Number.isInteger(v) || v < 0) throw new Error(`${name} must be a non-negative integer`);
  }
  if (NOTE_START_INDEX === 1 || NOTE_START_INDEX >= 2 ** NOTE_TREE_DEPTH) throw new Error("NOTE_START_INDEX must be 0 or between 2 and 2^25 - 1");
  lateRelease.selfCheck();
  poseidon = await buildPoseidon();
  zeros = computeZeros();

  const signers = await ethers.getSigners();
  const deployer = signers[0];
  const customer = signers[1];
  customer.encryption = newEncryptionKeyPair();
  const establishment = {
    wallet: signers[2],
    address: signers[2].address,
    // Stealth meta-address keys (EIP-5564 spend + view) and the x25519 encryption key
    spendKey: new ethers.SigningKey(ethers.hexlify(ethers.randomBytes(32))),
    viewKey: new ethers.SigningKey(ethers.hexlify(ethers.randomBytes(32))),
    encryption: newEncryptionKeyPair(),
  };
  const courier = { wallet: signers[3], address: signers[3].address, encryption: newEncryptionKeyPair() };
  // Other customer and establishment the courier served before the measured cycles (warm-up only)
  const warmCustomer = signers[4];
  const warmEstablishment = signers[5];
  // Workers of the paths that are not in a normal cycle
  const pathWorkers = signers.slice(6, 10).map((w) => ({ wallet: w, address: w.address, encryption: newEncryptionKeyPair() }));

  const network = await ethers.provider.getNetwork();
  const env = {
    network: hre.network.name,
    hardhatVersion: require("hardhat/package.json").version,
    hardfork: hre.network.config.hardfork,
    chainId: network.chainId.toString(),
    blockGasLimit: String(hre.network.config.blockGasLimit),
    node: process.version,
  };
  if (hre.network.name !== "hardhat" && hre.network.name !== "localhost") {
    throw new Error(`This benchmark runs on the in-process network or on localhost only, not on ${hre.network.name}`);
  }
  console.log(`Network: ${hre.network.name} (chainId ${env.chainId}, hardfork ${env.hardfork})`);
  console.log("Customer:     ", customer.address);
  console.log("Establishment:", establishment.address);
  console.log("Courier:      ", courier.address);

  console.log("\n── Deploying privacy contracts (as scripts/deploy_all.js) ──");
  const P = await deployPrivacyContracts(deployer);
  console.log("\n── Deploying no-privacy contracts (as scripts/deploy_no_privacy.js) ──");
  const NP = await deployNoPrivacyContracts(deployer);

  const ctx = {
    ...P, ...NP, deployer, customer, establishment, courier, warmCustomer, warmEstablishment, env,
    warnings: [], stipendChecks: [], revenueNotes: [], cashoutChangeNotes: [], pathSteps: [],
    noteStart: null, noteIndices: [], proofParts: [], deliveryReimbursements: [],
  };

  expectEqual("GlobalReputation.NOTE_TREE_DEPTH", await P.reputation.NOTE_TREE_DEPTH(), NOTE_TREE_DEPTH);
  if ((await P.chain.reputation()) !== P.REPUTATION || (await P.chain.storageContract()) !== P.STORAGE) {
    throw new Error("Chain does not name the deployed GlobalReputation and Storage");
  }
  ctx.orderImplementation = await P.chain.orderImplementation();

  if (NOTE_START_INDEX > 0) {
    if (hre.network.name !== "hardhat") throw new Error("NOTE_START_INDEX needs the in-process network");
    ctx.noteStart = await installNoteTree(ctx, NOTE_START_INDEX);
    console.log(`\n── Note tree installed in storage: next leaf index ${NOTE_START_INDEX} ──`);
  }

  // Seed pool note: every cycle merges its deposit with the change note of the previous
  // withdrawal (two real notes, both marked spent); the first cycle merges with this note.
  const seed = { nullifier: randomField(), trapdoor: randomField(), amount: POOL_DEPOSIT };
  await (await P.reputation.connect(establishment.wallet).depositPayment(H(seed.nullifier, seed.trapdoor), { value: POOL_DEPOSIT })).wait();
  ctx.changeNote = seed;

  if (WARMUP_NOTES > 0) {
    console.log(`\n── Depositing ${WARMUP_NOTES} warm-up notes into the note tree ──`);
    for (let i = 0; i < WARMUP_NOTES; i++) {
      await (await P.reputation.connect(deployer).depositPayment(randomField(), { value: 1n })).wait();
    }
  }
  if (WARMUP_DELIVERIES > 0) {
    console.log(`\n── ${WARMUP_DELIVERIES} warm-up deliveries of the courier, with both ratings ──`);
    for (let i = 0; i < WARMUP_DELIVERIES; i++) await warmupDelivery(ctx);
  }
  ctx.noteLeavesBeforeRun = Number(await P.reputation.noteNextIndex());
  expectEqual("Notes before cycle 1", ctx.noteLeavesBeforeRun, (NOTE_START_INDEX || 1) + 1 + WARMUP_NOTES);

  // Note leaf 0 is the zero-value dummy note
  const notes0 = await fetchNoteLeaves(ctx);
  expectEqual("Dummy note leaf", notes0[0], noteLeaf(DUMMY_NOTE));
  expectEqual("Dummy note nullifier hash", await P.reputation.dummyNoteNullifierHash(), noteNullifierHash(DUMMY_NOTE));

  // The state every variant of the comparison starts from
  const canSnapshot = hre.network.name === "hardhat";
  let snapshot = canSnapshot ? await hre.network.provider.send("evm_snapshot", []) : null;
  const seedNote = ctx.changeNote;

  console.log("\n── Privacy cycles ──");
  const privacyResults = [];
  for (let i = 1; i <= ITERATIONS; i++) {
    const results = await runPrivacyCycle(ctx, i);
    privacyResults.push(...results);
    const gas = results.reduce((s, r) => s + r.gasUsed, 0);
    const ms = results.reduce((s, r) => s + r.latencyMs, 0);
    console.log(`  Iteration ${i}/${ITERATIONS}: on-chain gas ${gas} | ${ms.toFixed(0)} ms | ` +
      results.filter((r) => r.gasUsed > 0).map((r) => `${r.label}=${r.gasUsed}`).join(" "));
  }
  ctx.noteLeavesAfterRun = Number(await P.reputation.noteNextIndex());
  expectEqual("Notes after the cycles", ctx.noteLeavesAfterRun, ctx.noteLeavesBeforeRun + 3 * ITERATIONS);
  const [avg, totalRatings, completedOrders] = await P.reputation.getWorkerStats(courier.address);
  console.log(`  Courier stats: avg ${avg} (x10), ${totalRatings} ratings, ${completedOrders} completed orders`);
  if (totalRatings !== BigInt(2 * (ITERATIONS + WARMUP_DELIVERIES)) || completedOrders !== BigInt(ITERATIONS + WARMUP_DELIVERIES)) {
    throw new Error("Unexpected courier reputation counters");
  }
  const record = await P.reputation.workers(courier.address);
  if (record.leftOrders !== 0n || record.ratingsAfterLeaving !== 0n) throw new Error("The courier's record counts a leaving");

  console.log("\n── Paths that are not in a normal cycle ──");
  for (const run of [1, 2]) {
    ctx.pathSteps.push(...await runLeavingPath(ctx, run, pathWorkers[0], pathWorkers[1]));
    ctx.pathSteps.push(...await runReplacementPath(ctx, run, pathWorkers[2], pathWorkers[3]));
  }
  for (const st of ctx.pathSteps) console.log(`  ${st.path} run ${st.run}: ${st.label} = ${st.gasUsed}`);
  // Each of the four workers left twice or delivered twice, and was rated after each leaving
  const expectedRecords = [[0n, 2n, 2n], [2n, 0n, 0n], [0n, 2n, 2n], [0n, 2n, 4n]]; // completed, left, ratings after leaving
  for (let i = 0; i < 4; i++) {
    const w = await P.reputation.workers(pathWorkers[i].address);
    const [completed, left, afterLeaving] = expectedRecords[i];
    if (w.completedOrders !== completed || w.leftOrders !== left || w.ratingsAfterLeaving !== afterLeaving) {
      throw new Error(`Unexpected record of path worker ${i + 1}: ${w.completedOrders} deliveries, ${w.leftOrders} leavings, ${w.ratingsAfterLeaving} ratings after leaving`);
    }
  }

  console.log("\n── Cash-out withdrawals of one denomination ──");
  const unspentRevenue = () => ctx.revenueNotes.filter((n) => !n.spent);
  ctx.cashouts = await runCashouts(ctx, [
    { name: "all unspent notes (the policy)", notes: () => [...unspentRevenue(), ctx.changeNote].filter((n) => !n.spent) },
    { name: "revenue notes only", notes: unspentRevenue },
  ]);
  for (const d of ctx.cashouts) console.log(`  ${d.name}: ${d.notes}, cashout=${d.gasUsed} | proof ${d.proofMs.toFixed(0)} ms`);

  ctx.endings = [];
  if (RUN_ENDINGS) {
    console.log("\n── Every ending, with and without a payment commitment ──");
    // Worker 1 is the courier of the cycles, worker 2 delivered twice in the paths: both have a record
    ctx.endings = await runEndings(ctx, courier, pathWorkers[1]);
  }

  // The comparison: every variant from the state before cycle 1
  const backToStart = async () => {
    if (!canSnapshot) return;
    await hre.network.provider.send("evm_revert", [snapshot]);
    snapshot = await hre.network.provider.send("evm_snapshot", []);
  };
  ctx.variants = [];
  if (RUN_VARIANTS && canSnapshot) {
    console.log("\n── Comparison: the same cycles from the state before cycle 1, one variant at a time ──");
    for (const v of VARIANTS) {
      await backToStart();
      const vctx = { ...ctx, changeNote: seedNote, stipendChecks: [], revenueNotes: [], noteIndices: [], proofParts: [], payloadChars: null };
      const results = [];
      for (let i = 1; i <= ITERATIONS; i++) results.push(...await runChainCycle(vctx, i, v.m, `variant:${v.key}`));
      ctx.variants.push({ key: v.key, name: v.name, mechanisms: v.m, results, noteIndices: vctx.noteIndices, payloadChars: vctx.payloadChars });
      const t = cycleTotals(results);
      console.log(`  ${v.key}: cycle 1 ${t.iter1.gas} | later ${t.restGas ? t.restGas.mean.toFixed(1) : "n/a"}`);
    }
  } else if (RUN_VARIANTS) {
    ctx.warnings.push("The comparison variants need the in-process network (snapshots); only baseline (a) was run, after the other cycles");
  }

  // Baseline (a): the no-privacy contracts with the plain items and address; then with the items
  // only and the worker's key in the calldata (the cycle of the earlier measurements)
  console.log("\n── No-privacy cycles: baseline (a) ──");
  await backToStart();
  const noPrivacyResults = [];
  for (let i = 1; i <= ITERATIONS; i++) {
    const results = await runNoPrivacyCycle(ctx, i);
    noPrivacyResults.push(...results);
    const gas = results.reduce((s, r) => s + r.gasUsed, 0);
    console.log(`  Iteration ${i}/${ITERATIONS}: gas ${gas} | ` + results.map((r) => `${r.label}=${r.gasUsed}`).join(" "));
  }
  ctx.baselineItemsOnly = [];
  if (RUN_VARIANTS && canSnapshot) {
    await backToStart();
    for (let i = 1; i <= ITERATIONS; i++) {
      ctx.baselineItemsOnly.push(...await runNoPrivacyCycle(ctx, i, JSON.stringify(PLAIN_ITEMS), "no-privacy:items-only", true));
    }
    console.log(`  items only (no address): later cycles ${cycleTotals(ctx.baselineItemsOnly).restGas.mean.toFixed(1)}`);
  }

  const report = generateReport(ctx, privacyResults, noPrivacyResults);
  console.log("\n" + report);

  const outputDir = process.env.OUT_DIR || path.join(__dirname, "results");
  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const warm = (WARMUP_NOTES ? `-warm${WARMUP_NOTES}n` : "") + (WARMUP_DELIVERIES ? `-warm${WARMUP_DELIVERIES}d` : "") +
    (NOTE_START_INDEX ? `-start${NOTE_START_INDEX}` : "");
  const suffix = `${ITERATIONS}it${warm}-${timestamp}`;
  const reportPath = path.join(outputDir, `hardhat-report-${suffix}.txt`);
  const csvPath = path.join(outputDir, `hardhat-data-${suffix}.csv`);
  const jsonPath = path.join(outputDir, `hardhat-summary-${suffix}.json`);
  fs.writeFileSync(reportPath, report);
  fs.writeFileSync(csvPath, generateCSV(privacyResults,
    [...noPrivacyResults, ...ctx.baselineItemsOnly, ...ctx.variants.flatMap((v) => v.results)]));
  fs.writeFileSync(jsonPath, JSON.stringify(generateSummary(ctx, privacyResults, noPrivacyResults),
    (key, value) => (typeof value === "bigint" ? value.toString() : value), 2));
  console.log("Results saved to:");
  console.log("  Report:", reportPath);
  console.log("  CSV:   ", csvPath);
  console.log("  JSON:  ", jsonPath);
  console.log("Memory at end:", memoryUsageMB());
}

main()
  .then(() => process.exit(0)) // snarkjs keeps worker threads alive
  .catch((err) => {
    console.error("Benchmark failed:", err);
    process.exit(1);
  });
