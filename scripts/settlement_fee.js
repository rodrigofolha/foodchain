/**
 * The settlement fee of an order, for the deploy scripts, the checks, the tests and the benchmarks.
 *
 * With a payment commitment, the establishment deposits the fee S with its collateral in prepareOrder.
 * Any ending that inserts the establishment's note into the payment pool pays its sender, whoever it
 * is (the customer, a worker, also one who leaves, or the establishment's own one-time address), the
 * gas that the note used in that transaction, measured by the order, at the transaction's gas price
 * and at most S; the rest of S goes back to the establishment, into its note and to its one-time
 * address. So an ending costs its sender what it costs without a payment commitment. An ending that
 * inserts no note gives S back to the establishment's address (Order.sol, acceptOrder and
 * _distributePayments).
 *
 *   NOTE_GAS    Chain's constructor argument (an immutable of every order): the gas that an ending
 *               pays its sender for the note at the dearest leaf of the tree. acceptOrder refuses a
 *               fee below NOTE_GAS x the gas price of its transaction, and an ending pays its sender
 *               at most NOTE_GAS x the gas price of its own; the note holds what S has beyond that.
 *   fee rule    the manager dApp's (manager-frontend/src/utils/orderFunding.js): NOTE_GAS x the higher
 *               of (the gas price that the acceptance pays x 3/2, the room of its gas budget for a rise
 *               of the price) and (2 x the latest base fee + the priority fee of the dApps' rule). The
 *               acceptance pays the legacy gas price of the one-time address, or from the main wallet
 *               the maxFeePerGas of the dApps' rule. One public rule, so that the fee tells nothing but
 *               the gas price.
 *   dApps' rule the fees of the transactions of the three dApps (utils/txFees.js of each):
 *               maxPriorityFeePerGas = the node's eth_maxPriorityFeePerGas, at least MIN_PRIORITY_FEE;
 *               maxFeePerGas = 2 x the latest base fee + that priority fee. The customer and worker
 *               dApps send their endings with it, so the second term of the fee rule is the most that
 *               such an ending pays per gas at the same base fee.
 */

// What an ending pays its sender for the note at the dearest leaf of the tree, 2^24 - 1 (the first
// insertion on level 24, after 24 reads of filled subtrees): 660,907 gas for an ending that reaches
// the pool cold (the PREPARATION timeout), on the in-process network (PoseidonT3 hasher, Osaka
// schedule; benchmarking/results/settlement-fee-exact-2026-11-10.md), rounded up. On the leaves of a
// young tree the note costs about 594,000 to 615,000. It depends on the network's gas schedule:
// measure it on the network before a deployment and pass NOTE_GAS, which the deploy scripts require
// on any network but the local ones.
const DEFAULT_NOTE_GAS = 670000n;

// The manager dApp's room over the gas price (GAS_PRICE_ROOM of orderFunding.js)
const FEE_ROOM = { times: 3n, over: 2n };

// The floor of the priority fee of the dApps' rule (MIN_PRIORITY_FEE of utils/txFees.js): 0.001 gwei
const MIN_PRIORITY_FEE = 1000000n;

// The fees of the dApps' rule for the latest base fee and the node's suggested priority fee (wei)
function dappFees(baseFee, suggestedTip) {
  const tip = suggestedTip === undefined || suggestedTip === null || BigInt(suggestedTip) < MIN_PRIORITY_FEE ? MIN_PRIORITY_FEE : BigInt(suggestedTip);
  return { maxFeePerGas: 2n * BigInt(baseFee) + tip, maxPriorityFeePerGas: tip };
}

// The networks on which the default NOTE_GAS may be used: the in-process network and a local node
const LOCAL_NETWORKS = ["hardhat", "localhost"];

// NOTE_GAS from the environment (a whole number of gas; 0 allowed: no fee is required or paid), or the
// default. Given the name of the Hardhat network, the default is refused on any network but the local
// ones, since it was measured on the in-process network.
function noteGasFromEnv(network) {
  const raw = process.env.NOTE_GAS;
  if (raw === undefined || raw.trim() === "") {
    if (network !== undefined && !LOCAL_NETWORKS.includes(network)) {
      throw new Error(`NOTE_GAS is not set. On "${network}" it must be given (NOTE_GAS=<gas>), as measured on that network: ` +
        `the default of scripts/settlement_fee.js (${DEFAULT_NOTE_GAS}) was measured on the in-process network.`);
    }
    return DEFAULT_NOTE_GAS;
  }
  if (!/^\d+$/.test(raw.trim())) throw new Error(`NOTE_GAS="${raw}" is not a whole number of gas`);
  return BigInt(raw.trim());
}

// The fee by the dApp's rule, in wei, for NOTE_GAS and the gas price (wei) that the acceptance pays, and,
// when they are given, the latest base fee and the node's suggested priority fee: NOTE_GAS x the higher of
// 3/2 x that gas price and 2 x the base fee + the priority fee of the dApps' rule. Without a base fee, the
// first term alone (the rule before 2026-11-26).
function settlementFeeFor(noteGas, gasPrice, baseFee, suggestedTip) {
  const room = (BigInt(noteGas) * BigInt(gasPrice) * FEE_ROOM.times) / FEE_ROOM.over;
  if (baseFee === undefined || baseFee === null) return room;
  const ending = BigInt(noteGas) * dappFees(baseFee, suggestedTip).maxFeePerGas;
  return ending > room ? ending : room;
}

// The most that an ending with the note pays its sender at a gas price: S, or NOTE_GAS x that price if
// it is less. The note holds the rest of S; the sender gets the measured gas of the note at that price,
// up to this, and the establishment's address what is left of it.
function reimbursementCap(noteGas, fee, gasPrice) {
  const most = BigInt(noteGas) * BigInt(gasPrice);
  return BigInt(fee) < most ? BigInt(fee) : most;
}

module.exports = { DEFAULT_NOTE_GAS, FEE_ROOM, MIN_PRIORITY_FEE, LOCAL_NETWORKS, noteGasFromEnv, dappFees, settlementFeeFor, reimbursementCap };
