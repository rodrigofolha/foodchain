/* global BigInt */
// A payout of an ended order that the payee's account did not take (an account with contract or
// EIP-7702 code that refuses ether, or needs more gas than the order gives it) is kept for the payee
// in the order (Order.creditOf). The payee takes it with Chain.claimPayment(order, to), to its own
// address or to one it names. The ABI fragments are given here, so that the dApp can read and send
// them with any config.js.

export const CREDIT_OF_ABI = [{
  type: 'function', name: 'creditOf', stateMutability: 'view',
  inputs: [{ name: '_payee', type: 'address' }], outputs: [{ name: '', type: 'uint256' }],
}];
export const CLAIM_PAYMENT_ABI = [{
  type: 'function', name: 'claimPayment', stateMutability: 'nonpayable',
  inputs: [{ name: 'orderAddress', type: 'address' }, { name: 'to', type: 'address' }], outputs: [],
}];

export const ENDED_STATUSES = ['CONCLUDED', 'CANCELED BY CLIENT', 'CANCELED BY RESTAURANT',
  'CANCELED BY FIRST DELIVERYMAN', 'CANCELED BY SECOND DELIVERYMAN'];

/**
 * What the order keeps for `account`, in wei. 0 when it keeps nothing, and also for an order from
 * before these payouts (it has no creditOf) or when it cannot be read.
 * @returns {Promise<BigInt>}
 */
export async function creditFor(web3, orderAddress, account) {
  if (!web3 || !orderAddress || !account) return 0n;
  try {
    const order = new web3.eth.Contract(CREDIT_OF_ABI, orderAddress);
    return BigInt(String(await order.methods.creditOf(account).call()));
  } catch (_) {
    return 0n;
  }
}

// The web3 method call that claims it to `to`
export function claimCall(web3, chainAddress, orderAddress, to) {
  return new web3.eth.Contract(CLAIM_PAYMENT_ABI, chainAddress).methods.claimPayment(orderAddress, to);
}

// The text next to the claim button; `amount` is the amount as the page shows it
export function creditNotice(amount) {
  return 'This order keeps ' + amount + ' for you: your account did not take its payment when the order ended. ' +
    'Claim it to receive it in this account.';
}

// A claim goes to the account itself, or to another address the payee names: an account that does not
// take ether (contract or EIP-7702 code that refuses it) cannot receive its claim, and names an address
// that does. `input` is what the payee typed: empty for the account itself.
export const CLAIM_TO_NOTE = 'It is sent to this account. If this account does not take ether (for example a contract account that refuses it), enter another address of yours below.';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS = /^0x0{40}$/;

/**
 * The address a claim goes to: `account` when `input` is empty, else `input` when it is an address
 * (0x and 40 hex characters, not the zero address).
 * @returns {string|null} null when `input` is not such an address
 */
export function claimDestination(input, account) {
  const text = String(input === undefined || input === null ? '' : input).trim();
  if (text === '') return account;
  return ADDRESS.test(text) && !ZERO_ADDRESS.test(text) ? text : null;
}
export const CLAIM_TO_INVALID = 'Enter an address (0x followed by 40 hex characters), or leave the field empty to claim to this account.';
