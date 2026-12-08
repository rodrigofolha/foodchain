import React from 'react';
import { render as renderElement, fireEvent, wait } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Checkout from './index';
import { useWeb3 } from '../../services/getWeb3';
import { REPUTATION_ADDRESS, STEALTH_ADDRESS } from '../../services/config';
import { setDeployment, deploymentKey } from '../../utils/deploymentStorage';
import { walletCiphertext, readOrderText, MAX_ORDER_LINES } from '../../utils/sealedText';

jest.mock('../../services/getWeb3');
jest.mock('../../Components/Header', () => () => null);

const nodeCrypto = require('crypto');
const sigUtil = require('eth-sig-util');
const { ethers } = require('ethers');

const CUSTOMER = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const CHAIN_ID = '0x7a69';
const GAS_PRICE = '1000000000';
// the stipend the page computes: 1.6M gas at 1.5 times the gas price
const STIPEND = '2400000000000000';

// The establishment of the basket: an encryption key and the two stealth keys
const establishment = {
  id: 12,
  name: 'Cantina',
  restaurant_name: 'Cantina',
  restaurant_address: 'Rua A, 1',
  delivery: 3,
  city: 'zone-1',
  public_key: sigUtil.getEncryptionPublicKey('22'.repeat(32)),
  spend_public_key: new ethers.utils.SigningKey('0x' + '33'.repeat(32)).compressedPublicKey,
  view_public_key: new ethers.utils.SigningKey('0x' + '44'.repeat(32)).compressedPublicKey,
};

// Stand-ins for the wallet's web3 and the Chain contract. `answers.estimate(name)` is
// what the node answers to an estimate; every estimate and send is noted in `trace`.
function fakeWeb3(trace, answers) {
  const method = (name, args) => ({
    estimateGas: async (options) => { trace.push(['estimate ' + name, options]); return answers.estimate(name); },
    send: (options) => {
      trace.push([name, args, options]);
      const sent = {
        on: (event, handler) => {
          if (event === 'receipt') setTimeout(() => handler({}), 0);
          return sent;
        },
        then: (resolve) => resolve({}),
      };
      return sent;
    },
  });
  const web3 = {
    eth: {
      getGasPrice: async () => GAS_PRICE,
      getBalance: async () => '0',
      Contract: function (abi, address) {
        trace.push(['contract', address]);
        this.methods = { announce: (...args) => method('announce', args) };
      },
    },
    utils: { fromWei: () => '0' },
  };
  const chain = {
    options: { address: '0x00000000000000000000000000000000000000C0' },
    methods: {
      getIndex: () => ({ call: async () => '4' }),
      findAddress: () => ({ call: async () => '0x0000000000000000000000000000000000000000' }),
      makeOrder: (...args) => method('makeOrder', args),
    },
  };
  return { web3, chain };
}

function pending() {
  return JSON.parse(localStorage.getItem(deploymentKey('pendingOrders')) || '{}');
}

const render = (element) => renderElement(<MemoryRouter>{element}</MemoryRouter>);

let logSpy;

beforeEach(() => {
  window.crypto = { getRandomValues: (bytes) => nodeCrypto.randomFillSync(bytes) };
  window.ethereum = {
    request: async ({ method }) => {
      if (method === 'eth_chainId') return CHAIN_ID;
      if (method === 'eth_getEncryptionPublicKey') return sigUtil.getEncryptionPublicKey('55'.repeat(32));
      return [CUSTOMER];
    },
  };
  window.alert = jest.fn();
  // (changed 2026-11-26: a basket entry has its menu id and quantity, as Components/Item writes it)
  localStorage.setItem('basket', JSON.stringify([{ id: 7, name: 'Tea', quantity: 1, price: '20.00' }]));
  localStorage.setItem('restaurantInfo', JSON.stringify(establishment));
  setDeployment(null);
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  logSpy.mockRestore();
  delete window.ethereum;
  localStorage.clear();
});

describe('Checkout: placing an order', () => {
  it('sends the announcement and makeOrder with the node\'s estimate and its margin, not a fixed limit', async () => {
    const trace = [];
    // makeOrder on Sepolia's schedule: above 5,000,000 gas
    useWeb3.mockReturnValue(fakeWeb3(trace, { estimate: (name) => (name === 'makeOrder' ? 6045576 : 29592) }));
    const history = { push: jest.fn() };
    const { getByText } = render(<Checkout history={history} />);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(history.push).toHaveBeenCalledWith('/user'));

    expect(trace).toContainEqual(['contract', STEALTH_ADDRESS]);
    const announce = trace.find(entry => entry[0] === 'announce');
    expect(announce[2]).toEqual({ from: CUSTOMER, gas: 36990 });

    // the order: U$20 of items and U$3 of delivery, with the stipend taken from the items
    const value = '23000000000000000';
    expect(trace).toContainEqual(['estimate makeOrder', { from: CUSTOMER, value: value }]);
    const order = trace.find(entry => entry[0] === 'makeOrder');
    expect(order[2]).toEqual({ from: CUSTOMER, value: value, gas: 7556970 });
    expect(order[1][1]).toBe('3000000000000000');
    expect(order[1][2]).toBe('20000000000000000');
    expect(order[1][5]).toBe(REPUTATION_ADDRESS);
    expect(order[1][7]).toBe(STIPEND);
    // estimated before it is sent
    expect(trace.findIndex(entry => entry[0] === 'estimate makeOrder')).toBeLessThan(trace.indexOf(order));

    // The order could not be matched to its number here: its pickup secret waits under
    // its stealth address, in the store of this chain and Chain contract.
    const stealth = order[1][0];
    expect(Object.keys(pending())).toEqual([stealth.toLowerCase()]);
    expect(pending()[stealth.toLowerCase()].secrets.pickupSecret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // the names of the items are kept with it, for the order's page (added 2026-11-26)
    expect(pending()[stealth.toLowerCase()].restaurantInfo.items).toEqual([{ id: 7, title: 'Tea' }]);
    expect(localStorage.getItem('pendingOrders')).toBeNull();
    expect(localStorage.getItem('orderSecrets')).toBeNull();
    expect(deploymentKey('pendingOrders')).toMatch(/^pendingOrders@31337:0x[0-9a-f]{40}$/);
  });

  it('sends the announcement and makeOrder with the dApps\' fee rule: maxFeePerGas 2 x the base fee + the tip, the estimates made with the same fees (added 2026-11-26)', async () => {
    const trace = [];
    const fake = fakeWeb3(trace, { estimate: (name) => (name === 'makeOrder' ? 6045576 : 29592) });
    // the wallet's node: base fee 1 gwei in the latest block, a suggested priority fee of 0.1 gwei
    fake.web3.eth.getBlock = async (which) => { trace.push(['getBlock', which]); return { baseFeePerGas: '1000000000' }; };
    fake.web3.currentProvider = { request: async ({ method }) => { trace.push(['rpc', method]); if (method === 'eth_maxPriorityFeePerGas') return '0x5f5e100'; throw new Error('unexpected ' + method); } };
    useWeb3.mockReturnValue(fake);
    const FEES = { maxFeePerGas: '0x' + (2100000000).toString(16), maxPriorityFeePerGas: '0x' + (100000000).toString(16) };
    const history = { push: jest.fn() };
    const { getByText } = render(<Checkout history={history} />);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(history.push).toHaveBeenCalledWith('/user'));
    const value = '23000000000000000';
    expect(trace).toContainEqual(['estimate makeOrder', Object.assign({ from: CUSTOMER, value: value }, FEES)]);
    const order = trace.find(entry => entry[0] === 'makeOrder');
    expect(order[2]).toEqual(Object.assign({ from: CUSTOMER, value: value, gas: 7556970 }, FEES));
    expect(order[2].gasPrice).toBeUndefined();
    const announce = trace.find(entry => entry[0] === 'announce');
    expect(announce[2]).toEqual(Object.assign({ from: CUSTOMER, gas: 36990 }, FEES));
  });

  it('sends no order, keeps nothing pending and shows the contract\'s reason when the estimate reverts', async () => {
    const trace = [];
    const revert = new Error("VM Exception while processing transaction: reverted with reason string 'Unknown reputation contract'");
    useWeb3.mockReturnValue(fakeWeb3(trace, { estimate: (name) => { if (name === 'makeOrder') throw revert; return 29592; } }));
    const errors = [];
    const spy = jest.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); });
    const history = { push: jest.fn() };
    const { getByText } = render(<Checkout history={history} />);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(window.alert).toHaveBeenCalledTimes(1));
    spy.mockRestore();

    expect(window.alert).toHaveBeenCalledWith('This page is set up for other contracts than the ones deployed. The order was not placed.');
    expect(errors).toEqual([['Order failed:', 'This page is set up for other contracts than the ones deployed. The order was not placed.']]);
    expect(trace.filter(entry => entry[0] === 'makeOrder')).toEqual([]);
    expect(pending()).toEqual({});
    expect(history.push).not.toHaveBeenCalled();
    // the button is back
    await wait(() => expect(getByText('Place order')).toBeTruthy());
  });

  it('sends nothing at all when the network of the wallet cannot be read', async () => {
    const trace = [];
    useWeb3.mockReturnValue(fakeWeb3(trace, { estimate: () => 100000 }));
    const request = window.ethereum.request;
    window.ethereum.request = async (call) => (call.method === 'eth_chainId' ? null : request(call));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { getByText } = render(<Checkout history={{ push: jest.fn() }} />);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(window.alert).toHaveBeenCalledTimes(1));
    spy.mockRestore();
    expect(window.alert.mock.calls[0][0]).toMatch(/The network of the wallet could not be read\. Nothing was sent\./);
    expect(trace.filter(entry => entry[0] === 'announce' || entry[0] === 'makeOrder')).toEqual([]);
  });

  // Added 2026-11-26: the total on the public grid, and the item strings of one length
  const ESTABLISHMENT_PRIVATE_KEY = '22'.repeat(32);
  const CUSTOMER_PRIVATE_KEY = '55'.repeat(32);
  const open = (text, key) => sigUtil.decrypt(JSON.parse(Buffer.from(walletCiphertext(text).slice(2), 'hex').toString('utf8')), key);

  async function placeWith(basket) {
    localStorage.setItem('basket', JSON.stringify(basket));
    const trace = [];
    useWeb3.mockReturnValue(fakeWeb3(trace, { estimate: (name) => (name === 'makeOrder' ? 6045576 : 29592) }));
    const history = { push: jest.fn() };
    const page = render(<Checkout history={history} />);
    fireEvent.click(page.getByText('Place order'));
    await wait(() => expect(history.push).toHaveBeenCalledWith('/user'));
    return { page, order: trace.find(entry => entry[0] === 'makeOrder') };
  }

  it('shows the total rounded to the grid and the difference before payment, and sends the rounded total', async () => {
    const basket = [{ id: 7, name: 'Tea', quantity: 1, price: 7.98 }, { id: 8, name: 'Cake', quantity: 3, price: '13.50' }];
    localStorage.setItem('basket', JSON.stringify(basket));
    useWeb3.mockReturnValue(fakeWeb3([], { estimate: () => 29592 }));
    const shown = render(<Checkout history={{ push: jest.fn() }} />);
    expect(shown.getByTestId('grid-total').textContent).toBe('Rounded to a multiple of U$5.00 (difference U$-1.48)U$20.00');
    // the total paid: the rounded items and the delivery fee
    expect(shown.getByText('U$23.00')).toBeTruthy();
    shown.unmount();

    const { order } = await placeWith(basket);
    expect(order[1][2]).toBe('20000000000000000');
    expect(order[2].value).toBe('23000000000000000');
  });

  it('seals both item strings in one length for one item and for the most, and the establishment reads its lines and the pickup secret', async () => {
    const one = await placeWith([{ id: 0, name: 'Tea', quantity: 1, price: '20.00' }]);
    one.page.unmount();
    localStorage.clear();
    localStorage.setItem('restaurantInfo', JSON.stringify(establishment));
    setDeployment(null);
    const most = Array.from({ length: MAX_ORDER_LINES }, (_, i) => ({ id: 99999 - i, name: 'Dish ' + i, quantity: 99, price: (99 * 99).toFixed(2) }));
    const many = await placeWith(most);
    expect(one.order[1][3].length).toBe(many.order[1][3].length);
    expect(one.order[1][4].length).toBe(many.order[1][4].length);
    expect(one.order[1][3].length).toBe(one.order[1][4].length);

    const forEstablishment = readOrderText(open(many.order[1][3], ESTABLISHMENT_PRIVATE_KEY));
    expect(forEstablishment.restaurantId).toBe(12);
    expect(forEstablishment.pickupSecret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(forEstablishment.lines).toEqual(most.map(item => ({ id: item.id, quantity: 99, priceCents: 9900 })));
    const forCustomer = readOrderText(open(one.order[1][4], CUSTOMER_PRIVATE_KEY));
    expect(forCustomer).toEqual({ restaurantId: 12, pickupSecret: null, lines: [{ id: 0, quantity: 1, priceCents: 2000 }] });
  });

  it('refuses an order with more items than fit, before the wallet is asked', async () => {
    const request = jest.fn(window.ethereum.request);
    window.ethereum.request = request;
    localStorage.setItem('basket', JSON.stringify(Array.from({ length: MAX_ORDER_LINES + 1 }, (_, i) => ({ id: i, name: 'Dish', quantity: 1, price: '5.00' }))));
    const trace = [];
    useWeb3.mockReturnValue(fakeWeb3(trace, { estimate: () => 29592 }));
    const { getByText } = render(<Checkout history={{ push: jest.fn() }} />);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(window.alert).toHaveBeenCalledTimes(1));
    expect(window.alert.mock.calls[0][0]).toMatch(/an order can have at most 12\. .*The order was not placed\./);
    expect(request).not.toHaveBeenCalled();
    expect(trace.filter(entry => entry[0] === 'announce' || entry[0] === 'makeOrder')).toEqual([]);
  });

  it('refuses an order whose items round to 0 and says why', async () => {
    localStorage.setItem('basket', JSON.stringify([{ id: 1, name: 'Mint', quantity: 1, price: '2.00' }]));
    useWeb3.mockReturnValue(fakeWeb3([], { estimate: () => 29592 }));
    const { getByText, getByTestId } = render(<Checkout history={{ push: jest.fn() }} />);
    expect(getByTestId('grid-error').textContent).toMatch(/cannot be placed/);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(window.alert).toHaveBeenCalledTimes(1));
    expect(window.alert.mock.calls[0][0]).toMatch(/rounded to multiples of U\$ 5\.00/);
  });

  it('refuses to send when the deployed Chain is on another grid', async () => {
    const trace = [];
    const fake = fakeWeb3(trace, { estimate: () => 29592 });
    const Contract = fake.web3.eth.Contract;
    fake.web3.eth.Contract = function (abi, address) {
      Contract.call(this, abi, address);
      this.methods.GRID_WEI = () => ({ call: async () => '2000000000000000' });
    };
    useWeb3.mockReturnValue(fake);
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { getByText } = render(<Checkout history={{ push: jest.fn() }} />);
    fireEvent.click(getByText('Place order'));
    await wait(() => expect(window.alert).toHaveBeenCalledTimes(1));
    spy.mockRestore();
    expect(window.alert.mock.calls[0][0]).toMatch(/another grid/);
    expect(trace.filter(entry => entry[0] === 'announce' || entry[0] === 'makeOrder')).toEqual([]);
  });
});

