/* global BigInt */
// The gas money of an order's one-time address.
//
// The address receives the customer's stipend with the order (it pays for the pool withdrawal
// below) and, when the order is accepted, a withdrawal from the establishment's notes in the
// payment pool: the delivery fee (the collateral prepareOrder sends), the settlement fee that
// prepareOrder sends with it (below), and a top-up for gas.
//
// The top-up is sized so that the address can pay, without counting what is left of the
// stipend, for prepareOrder and then for its heaviest sequence: one replacement and the rating
// of the replaced worker, the pickup, a cancellation or contested decision that inserts the
// establishment's note into the pool, and a second rating. Gas figures are those of Sepolia's
// schedule since 2026-10-06, the dearer of the two, as simulated on Sepolia's state
// of 2026-10-12 (the main network's schedule, which is the local one, needs less for
// every call):
//
//   prepareOrder                            492,172
//   callSecondDeliveryman                   286,257  (276,257 in the block of the commitment)
//   rateOrder                                68,187
//   pickupOrder                             158,690
//   ending that inserts a note, its limit 2,044,006  (1,583,175 used at most: a contested
//       decision against a worker without a record, on a new level of the note tree; the
//       dApp sends 1.2 times the node's estimate, and the address must hold the whole limit)
//   sum                                   3,049,312, under ORDER_GAS_BUDGET by 3 %
//
// After the ending about 461,000 gas of its limit comes back in the worst case, which pays
// the second rating (about 86,000 with its margin). The budget is withdrawn at GAS_PRICE_ROOM
// times the gas price of the moment, so the sequence stays payable while the price rises up
// to 1.5 times.
// These figures are simulated, not measured: the budget must be checked against the
// measurement on Sepolia.
//
// The settlement fee S (Order.acceptOrder). With a payment commitment the order requires it with the
// collateral, at least NOTE_GAS of Chain x the gas price of prepareOrder. An ending that inserts the
// establishment's note pays its sender, whoever it is (the customer, a worker, also one who leaves,
// or this address), the gas that the note used in that transaction at its gas price, at most S; the
// rest of S comes back to the establishment, in its note and at this address. So the note costs the
// establishment what it costs at the price of the ending, and any other sender nothing. An ending without
// a note sends S back to this address. Every establishment sizes S by one public rule, so that it
// tells nothing but the gas price:
//   S = NOTE_GAS x the higher of (the gas price prepareOrder pays x GAS_PRICE_ROOM) and
//       (2 x the base fee of the latest block + the priority fee of the dApps' rule, utils/txFees.js)
// The gas price prepareOrder pays is the legacy gas price of this address, or from the main wallet (an
// order without a one-time address) the maxFeePerGas it is sent with, by the same rule. The second term
// is the most that an ending sent by the customer or worker dApp pays per gas at the same base fee
// (they send with 2 x the base fee + that priority fee), so the order's payment for the note to them is
// not cut by S while the ending's gas price stays within S / NOTE_GAS: it is cut when the base fee more
// than doubles before the ending, and also when the priority fee the node suggests at the ending is
// higher than at the acceptance by more than the room the base fee leaves (with the base fee unchanged,
// more than the base fee higher). The part that is not used comes back. It is withdrawn on top of the budget.

import { readDeployment, writeDeployment } from './deploymentStorage';
import { eip1559Fees } from './txFees';
import { getLogsChunked } from './chainLogs';

export const ORDER_GAS_BUDGET = 3150000;
// room for a rise of the gas price after the funding: 3/2
export const GAS_PRICE_ROOM = { times: 3n, over: 2n };
// Gas limit of a pool withdrawal sent by the one-time address (1.2 x 1,529,591, Sepolia)
export const FUNDING_WITHDRAWAL_GAS = 1840000;

const FUNDINGS_KEY = 'orderFundings';
const RETURNED_KEY = 'gasReturned';
// MergeWithdrawal(address indexed to, uint256 amount, uint256 nullHash1, uint256 nullHash2)
export const MERGE_WITHDRAWAL_EVENT = 'MergeWithdrawal(address,uint256,uint256,uint256)';

/** The gas budget in wei at a gas price, with or without the room for a price rise. */
export function gasBudgetWei(gasPrice, withRoom) {
  var plain = BigInt(String(gasPrice)) * BigInt(ORDER_GAS_BUDGET);
  return withRoom ? plain * GAS_PRICE_ROOM.times / GAS_PRICE_ROOM.over : plain;
}

function bigOrNull(x) {
  if (x === null || x === undefined) return null;
  var text = String(x && x.toString ? x.toString() : x);
  return /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(text) ? BigInt(text) : null;
}

/**
 * The settlement fee in wei by the rule above: NOTE_GAS x the higher of (the gas price that
 * prepareOrder pays x GAS_PRICE_ROOM) and (2 x `baseFee` + the priority fee of the dApps' rule for
 * the node's suggestion `suggestedTip`). 0 when NOTE_GAS or the gas price is missing; on a network
 * without a base fee only the first term. @returns {BigInt}
 */
export function settlementFee(noteGas, gasPrice, baseFee, suggestedTip) {
  var gas = bigOrNull(noteGas) || 0n;
  var price = bigOrNull(gasPrice) || 0n;
  if (gas === 0n || price === 0n) return 0n;
  var fee = gas * price * GAS_PRICE_ROOM.times / GAS_PRICE_ROOM.over;
  var ending = eip1559Fees(baseFee, suggestedTip);
  if (ending && gas * ending.maxFeePerGas > fee) fee = gas * ending.maxFeePerGas;
  return fee;
}

/**
 * The fee settings of a transaction from the main wallet, by the dApps' rule (utils/txFees.js): twice
 * the base fee of the latest block plus the priority fee for the node's suggestion `suggestedTip`, or
 * the legacy gas price on a network without a base fee. `most` is the highest gas price the
 * transaction can pay.
 * @returns {Object} { overrides (strings, for web3's send), most (BigInt), baseFee (BigInt or null), tip (BigInt or null) }
 */
export function walletFees(latestBlock, legacyGasPrice, suggestedTip) {
  var fees = eip1559Fees(latestBlock ? latestBlock.baseFeePerGas : null, suggestedTip);
  if (fees) {
    return { overrides: { maxFeePerGas: fees.maxFeePerGas.toString(), maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString() },
      most: fees.maxFeePerGas, baseFee: bigOrNull(latestBlock.baseFeePerGas), tip: fees.maxPriorityFeePerGas };
  }
  return { overrides: { gasPrice: String(legacyGasPrice) }, most: bigOrNull(legacyGasPrice) || 0n, baseFee: null, tip: null };
}

/**
 * The settlement fee from the main wallet, for the fee settings of walletFees: the same rule, with the
 * highest gas price the transaction can pay as the gas price of prepareOrder. @returns {BigInt}
 */
export function walletSettlementFee(noteGas, fees) {
  if (!fees) return 0n;
  return settlementFee(noteGas, fees.most, fees.baseFee, fees.tip);
}

/**
 * NOTE_GAS of the Chain the dApp uses, or 0 when the Chain has none: a deployment from before the
 * settlement fee, whose orders would keep a fee sent to them. Also 0 when the Chain's ABI has
 * NOTE_GAS but the contract at the address does not answer it (an ABI newer than the deployment):
 * no fee is then sent, and a Chain that requires one refuses the acceptance before anything moves.
 * @param {Object} chain - web3 contract of Chain
 * @returns {Promise<BigInt>}
 */
export async function noteGasOf(chain) {
  if (!chain || !chain.methods || !chain.methods.NOTE_GAS) return 0n;
  try {
    var value = bigOrNull(await chain.methods.NOTE_GAS().call());
    return value === null ? 0n : value;
  } catch (_) {
    return 0n;
  }
}

/**
 * What the first funding of an order withdraws: the delivery fee, the settlement fee (0 if none)
 * and the budget with room. @returns {BigInt} wei
 */
export function fundingNeeded(deliveryFee, gasPrice, fee) {
  return BigInt(String(deliveryFee)) + BigInt(String(fee || 0)) + gasBudgetWei(gasPrice, true);
}

/**
 * What to withdraw from the pool for an order, given what the pool already paid to its one-time
 * address (`withdrawn`, read from the chain). The address's balance is not looked at: the
 * customer's stipend is never taken for the funding. `fee` is the settlement fee of now (0 if none).
 *
 *   - nothing was paid yet: the whole funding;
 *   - the amount paid still covers the delivery fee, the settlement fee and the budget at the gas
 *     price of now: nothing (a rise of the price that the room covers does not cause a second
 *     withdrawal: up to 50 % without a settlement fee, less with one, since the fee grows with the price);
 *   - otherwise: only what is missing to the funding at the gas price of now, plus what that
 *     withdrawal itself costs the address.
 *
 * @returns {Object} { withdraw (BigInt, 0 when nothing is to be withdrawn), first (boolean) }
 */
export function fundingPlan(withdrawn, deliveryFee, gasPrice, fee) {
  var paid = BigInt(String(withdrawn || 0));
  var target = fundingNeeded(deliveryFee, gasPrice, fee);
  if (paid === 0n) return { withdraw: target, first: true };
  if (paid >= BigInt(String(deliveryFee)) + BigInt(String(fee || 0)) + gasBudgetWei(gasPrice, false)) return { withdraw: 0n, first: false };
  return { withdraw: target - paid + BigInt(String(gasPrice)) * BigInt(FUNDING_WITHDRAWAL_GAS), first: false };
}

/**
 * Keeps what a mined funding withdrawal paid to a one-time address. The chain decides (see
 * withdrawnTo); this record only covers a log node that is behind the node that mined it.
 */
export function recordFunding(address, amount) {
  var all = readDeployment(FUNDINGS_KEY, {});
  var key = String(address).toLowerCase();
  all[key] = (BigInt(all[key] || 0) + BigInt(String(amount))).toString();
  writeDeployment(FUNDINGS_KEY, all);
}

/** @returns {BigInt} what this browser saw the pool pay to all the one-time addresses so far (cashout.js) */
export function totalFunded() {
  var all = readDeployment(FUNDINGS_KEY, {});
  return Object.keys(all).reduce(function (sum, key) { return sum + BigInt(all[key] || 0); }, 0n);
}

/**
 * Keeps what a one-time address deposited back into the pool (gasReturn.js), once per note: the
 * unused gas money, what is left of the stipend and the part of the settlement fee that came back
 * there. Recording the same commitment again changes nothing.
 */
export function recordReturn(commitment, amount) {
  var all = readDeployment(RETURNED_KEY, {});
  var key = String(commitment);
  if (all[key] !== undefined) return;
  all[key] = BigInt(String(amount)).toString();
  writeDeployment(RETURNED_KEY, all);
}

/** @returns {BigInt} what the one-time addresses deposited back into the pool so far, as recorded by this browser */
export function totalReturned() {
  var all = readDeployment(RETURNED_KEY, {});
  return Object.keys(all).reduce(function (sum, key) { return sum + BigInt(all[key] || 0); }, 0n);
}

/**
 * What the fundings of the orders took from the pool and did not bring back: what the pool paid
 * to the one-time addresses less what they deposited back (cashout.js). Below 0 when the
 * addresses brought back more than they received (what was left of the customers' stipends).
 * @returns {BigInt}
 */
export function netFunded() {
  return totalFunded() - totalReturned();
}

/** @returns {BigInt} what this browser saw the pool pay to the address */
export function recordedFunding(address) {
  var all = readDeployment(FUNDINGS_KEY, {});
  return BigInt(all[String(address).toLowerCase()] || 0);
}

/**
 * What the pool paid to an address so far: the sum of the MergeWithdrawal events of the pool
 * to it, or what this browser recorded when that is more.
 *
 * @param {Object} logWeb3 - web3 instance for reading logs
 * @param {string} reputationAddress - the pool
 * @param {string} address - the order's one-time address
 * @param {number} fromBlock - DEPLOY_BLOCK
 * @returns {Promise<BigInt>} wei; throws when the logs could not be read
 */
export async function withdrawnTo(logWeb3, reputationAddress, address, fromBlock) {
  var logs = await getLogsChunked(logWeb3, {
    address: reputationAddress,
    fromBlock: fromBlock,
    toBlock: 'latest',
    topics: [logWeb3.utils.keccak256(MERGE_WITHDRAWAL_EVENT), '0x' + '0'.repeat(24) + String(address).slice(2).toLowerCase()],
  });
  var onChain = logs.reduce(function (sum, log) {
    return sum + BigInt('0x' + String(log.data).slice(2, 66));
  }, 0n);
  var seen = recordedFunding(address);
  return onChain > seen ? onChain : seen;
}
