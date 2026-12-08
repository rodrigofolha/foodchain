/* global BigInt */
// What the tests of the order card give for the check of an order's total (utils/orderTotal.js):
// the establishment's menu, an order in the fixed-width text of utils/sealedText.js, the log of
// Order.initialize and the makeOrder transaction it names. Not a test itself.
import Web3 from 'web3';
import { CHAIN_ADDRESS } from '../../services/config';
import { orderText } from '../../utils/sealedText';

const web3 = new Web3();
const ZERO_TOPIC = '0x' + '0'.repeat(64);
const CREATION_TX = '0x' + '11'.repeat(32);

export const MENU = { restaurantId: 12, items: [{ id: 3, title: 'Pão de queijo', price: 7 }] };
// two of item 3: U$14.00 at the menu's price
export const LINES = [{ id: 3, quantity: 2, priceCents: 700 }];

export function fixedOrder(pickupSecret) {
  return orderText({ restaurantId: 12, pickupSecret: pickupSecret, lines: LINES });
}

// What the customer sent to makeOrder; a test may change it
export const sentOrder = { total: '15000000000000000', fee: '1000000000000000', stipend: '0', to: null };

export function resetSentOrder() {
  sentOrder.total = '15000000000000000';
  sentOrder.fee = '1000000000000000';
  sentOrder.stipend = '0';
  sentOrder.to = null;
}

export function isCreationLookup(filter) {
  return !!filter && Array.isArray(filter.topics) && filter.topics[2] === ZERO_TOPIC && filter.topics[3] === ZERO_TOPIC;
}

export function creationLog(orderAddress) {
  return { address: orderAddress, blockNumber: 1, logIndex: 0, transactionHash: CREATION_TX, topics: [], data: '0x' };
}

const MAKE_ORDER_ABI = {
  name: 'makeOrder', type: 'function',
  inputs: ['address', 'uint256', 'uint256', 'string', 'string', 'address', 'address', 'uint256', 'string']
    .map((type, i) => ({ type: type, name: 'a' + i })),
};

export function makeOrderTransaction(hash) {
  if (hash !== CREATION_TX) return null;
  const account = '0x00000000000000000000000000000000000000cc';
  return {
    to: sentOrder.to || CHAIN_ADDRESS,
    input: web3.eth.abi.encodeFunctionCall(MAKE_ORDER_ABI,
      [account, sentOrder.fee, sentOrder.total, 'sealed', 'sealed', account, account, sentOrder.stipend, 'zone']),
  };
}

// Order.getPayment: what the order holds from the customer
export function heldByOrder() {
  return [(BigInt(sentOrder.total) - BigInt(sentOrder.stipend) + BigInt(sentOrder.fee)).toString(), '0', '0', '0'];
}

export const abi = web3.eth.abi;
export const utils = web3.utils;
