/* global BigInt */
// The fees of the transactions this dApp sends, by one public rule that the three dApps share
// (customer-frontend, deliveryman-frontend and manager-frontend, utils/txFees.js):
//
//   maxPriorityFeePerGas = the node's eth_maxPriorityFeePerGas, at least MIN_PRIORITY_FEE
//   maxFeePerGas         = 2 x the base fee of the latest block + that priority fee
//
// The manager dApp sizes the settlement fee S of an order for the same rule (utils/orderFunding.js):
// S = NOTE_GAS x the higher of 3/2 x the gas price of its acceptance and 2 x the base fee + the same
// priority fee. An ending that puts the establishment's note into the payment pool pays its sender
// back the gas of the note at the gas price of the ending, at most S. With both sides on this rule,
// that payment is not cut by S while the ending's gas price stays within S / NOTE_GAS: it is cut when
// the base fee more than doubles between the acceptance and the ending, and also when the priority fee
// the node suggests at the ending is higher than at the acceptance by more than the room the base fee
// leaves (with the base fee unchanged, more than the base fee higher), which is likely on a network
// whose base fee is far below its tips. The sender then pays the rest. web3's own default priority fee (2.5 gwei) is not used: on a network whose tips are lower,
// it made the gas price of an ending higher than S had been sized for.
//
// On a network without a base fee, or when the latest block cannot be read, no fee is given and the
// wallet sets it, as before.

// 0.001 gwei: a priority fee of 0, which a quiet node may suggest, may never be included
export const MIN_PRIORITY_FEE = 1000000n;

function toBigOrNull(x) {
  if (x === null || x === undefined) return null;
  const text = String(x && x.toString ? x.toString() : x);
  if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(text)) return null;
  return BigInt(text);
}

// The priority fee for the node's suggestion (any number form, or nothing)
export function priorityFee(suggested) {
  const tip = toBigOrNull(suggested);
  return tip === null || tip < MIN_PRIORITY_FEE ? MIN_PRIORITY_FEE : tip;
}

// The fees for the latest base fee and the node's suggested priority fee, or null without a base fee.
// @returns {Object|null} { maxFeePerGas, maxPriorityFeePerGas } (BigInt)
export function eip1559Fees(baseFee, suggested) {
  const base = toBigOrNull(baseFee);
  if (base === null) return null;
  const tip = priorityFee(suggested);
  return { maxFeePerGas: 2n * base + tip, maxPriorityFeePerGas: tip };
}

// One JSON-RPC request through a web3 instance's provider (EIP-1193 request, or the older send)
function rpc(web3, method, params) {
  const provider = web3 && web3.currentProvider;
  if (!provider) return Promise.reject(new Error('no provider'));
  if (typeof provider.request === 'function') return provider.request({ method: method, params: params });
  return new Promise(function (resolve, reject) {
    provider.send({ jsonrpc: '2.0', id: Date.now(), method: method, params: params }, function (err, res) {
      if (err) reject(err);
      else if (res && res.error) reject(new Error(res.error.message || String(res.error)));
      else resolve(res && res.result);
    });
  });
}

// The node's suggested priority fee, or null when it does not give one
export async function suggestedPriorityFee(web3) {
  try {
    return toBigOrNull(await rpc(web3, 'eth_maxPriorityFeePerGas', []));
  } catch (_) {
    return null;
  }
}

/**
 * The fee options for a transaction from the wallet, by the rule above, as hex strings that web3
 * passes on to the wallet; {} on a network without a base fee or when the latest block cannot be read.
 * @param {Object} web3 - the wallet's web3 instance
 * @returns {Promise<Object>} { maxFeePerGas, maxPriorityFeePerGas } or {}
 */
export async function feeOptions(web3) {
  let block;
  try {
    block = await web3.eth.getBlock('latest');
  } catch (_) {
    return {};
  }
  if (!block) return {};
  const fees = eip1559Fees(block.baseFeePerGas, await suggestedPriorityFee(web3));
  if (!fees) return {};
  return { maxFeePerGas: '0x' + fees.maxFeePerGas.toString(16), maxPriorityFeePerGas: '0x' + fees.maxPriorityFeePerGas.toString(16) };
}

// How long to wait for the receipt of a transaction sent by sendWithFees
export const RECEIPT_POLL_MS = 1500;
export const RECEIPT_TIMEOUT_MS = 30 * 60 * 1000;

async function receiptOf(web3, hash) {
  const started = Date.now();
  for (;;) {
    const receipt = await web3.eth.getTransactionReceipt(hash);
    if (receipt) return receipt;
    if (Date.now() - started > RECEIPT_TIMEOUT_MS) throw new Error('No receipt for ' + hash + ' yet: check the wallet before sending again.');
    await new Promise(function (resolve) { setTimeout(resolve, RECEIPT_POLL_MS); });
  }
}

/**
 * Sends a contract call from the wallet with the fees of the rule above and the gas limit of
 * withEstimatedGas (the estimate is made with the same fees). This dApp's web3 (1.3) adds a legacy gas
 * price to every transaction it sends itself, which the wallet does not take together with EIP-1559
 * fees, so the transaction is given to the wallet directly (eth_sendTransaction) and its receipt is
 * awaited here. Without fees (a network without a base fee) the call is sent by web3 as before.
 * @param {Object} web3 - the wallet's web3 instance
 * @param {Object} contract - the web3 contract the call belongs to
 * @param {Object} tx - the web3 method call (contract.methods.x(...))
 * @param {Object} options - { from[, value] }
 * @param {Function} withEstimatedGas - utils/txGas.js
 * @returns {Promise<Object>} the receipt; an error if the transaction reverted
 */
export async function sendWithFees(web3, contract, tx, options, withEstimatedGas) {
  const fees = await feeOptions(web3);
  const sendOptions = await withEstimatedGas(tx, Object.assign({}, options, fees));
  if (!fees.maxFeePerGas) return tx.send(sendOptions);
  const params = {
    from: sendOptions.from,
    to: contract.options.address,
    data: tx.encodeABI(),
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  };
  if (sendOptions.gas !== undefined) params.gas = '0x' + BigInt(sendOptions.gas).toString(16);
  if (sendOptions.value !== undefined) params.value = '0x' + BigInt(String(sendOptions.value)).toString(16);
  const hash = await rpc(web3, 'eth_sendTransaction', [params]);
  const receipt = await receiptOf(web3, hash);
  if (receipt.status === false || receipt.status === '0x0' || receipt.status === 0) {
    const err = new Error('Transaction has been reverted by the EVM');
    err.receipt = receipt;
    throw err;
  }
  return receipt;
}
