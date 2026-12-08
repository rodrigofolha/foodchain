/* global BigInt */
import { MIN_PRIORITY_FEE, priorityFee, eip1559Fees, suggestedPriorityFee, feeOptions } from './txFees';

// The fee rule of the three dApps: maxPriorityFeePerGas = the node's eth_maxPriorityFeePerGas, at least
// 0.001 gwei; maxFeePerGas = 2 x the latest base fee + that priority fee
const web3With = ({ block, tip, provider }) => ({
  eth: { getBlock: async () => { if (block instanceof Error) throw block; return block; } },
  currentProvider: provider || { request: async ({ method }) => { if (method !== 'eth_maxPriorityFeePerGas') throw new Error(method); if (tip instanceof Error) throw tip; return tip; } },
});

describe('the fee rule', () => {
  it('takes the node\'s priority fee, at least 0.001 gwei', () => {
    expect(MIN_PRIORITY_FEE).toBe(1000000n);
    expect(priorityFee('0x3b9aca00')).toBe(1000000000n);
    expect(priorityFee('2500000000')).toBe(2500000000n);
    expect(priorityFee({ toString: () => '300000000' })).toBe(300000000n);
    expect(priorityFee(0)).toBe(MIN_PRIORITY_FEE);
    expect(priorityFee('0x0')).toBe(MIN_PRIORITY_FEE);
    expect(priorityFee(999999)).toBe(MIN_PRIORITY_FEE);
    expect(priorityFee(null)).toBe(MIN_PRIORITY_FEE);
    expect(priorityFee(undefined)).toBe(MIN_PRIORITY_FEE);
    expect(priorityFee('not a number')).toBe(MIN_PRIORITY_FEE);
  });

  it('gives twice the latest base fee plus that priority fee, at the base fees of the measurement', () => {
    const GWEI = 1000000000n;
    for (const [base, tip] of [[GWEI / 100n, GWEI / 1000n], [3n * GWEI / 10n, GWEI / 10n], [7n * GWEI / 10n, 3n * GWEI / 10n], [GWEI, GWEI], [5n * GWEI, 2n * GWEI]]) {
      expect(eip1559Fees(base, tip)).toEqual({ maxFeePerGas: 2n * base + tip, maxPriorityFeePerGas: tip });
    }
    expect(eip1559Fees('0x29b92700', null)).toEqual({ maxFeePerGas: 1400000000n + MIN_PRIORITY_FEE, maxPriorityFeePerGas: MIN_PRIORITY_FEE });
    // no base fee: no EIP-1559 fees
    expect(eip1559Fees(null, '0x1')).toBe(null);
    expect(eip1559Fees(undefined, '0x1')).toBe(null);
  });

  it('reads the base fee of the latest block and the node\'s suggestion, and gives hex strings for web3', async () => {
    expect(await feeOptions(web3With({ block: { baseFeePerGas: 700000000 }, tip: '0x11e1a300' })))
      .toEqual({ maxFeePerGas: '0x' + (1400000000n + 300000000n).toString(16), maxPriorityFeePerGas: '0x11e1a300' });
    // web3 1.3 gives the base fee as a hex string
    expect(await feeOptions(web3With({ block: { baseFeePerGas: '0x29b92700' }, tip: '0x11e1a300' })))
      .toEqual({ maxFeePerGas: '0x' + (1700000000n).toString(16), maxPriorityFeePerGas: '0x11e1a300' });
    // a node without the method: the floor
    expect(await feeOptions(web3With({ block: { baseFeePerGas: 700000000 }, tip: new Error('the method eth_maxPriorityFeePerGas does not exist') })))
      .toEqual({ maxFeePerGas: '0x' + (1400000000n + MIN_PRIORITY_FEE).toString(16), maxPriorityFeePerGas: '0x' + MIN_PRIORITY_FEE.toString(16) });
  });

  it('gives nothing (the wallet sets the fees) on a network without a base fee or when the block cannot be read', async () => {
    expect(await feeOptions(web3With({ block: { number: 5 }, tip: '0x1' }))).toEqual({});
    expect(await feeOptions(web3With({ block: null, tip: '0x1' }))).toEqual({});
    expect(await feeOptions(web3With({ block: new Error('network'), tip: '0x1' }))).toEqual({});
    expect(await feeOptions(undefined)).toEqual({});
  });

  it('asks the node through an older provider too (send with a callback)', async () => {
    const provider = { send: (payload, cb) => cb(null, { result: payload.method === 'eth_maxPriorityFeePerGas' ? '0x5f5e100' : null }) };
    expect(await suggestedPriorityFee({ currentProvider: provider })).toBe(100000000n);
    const failing = { send: (payload, cb) => cb(null, { error: { message: 'no' } }) };
    expect(await suggestedPriorityFee({ currentProvider: failing })).toBe(null);
    expect(await suggestedPriorityFee({})).toBe(null);
  });
});

describe('sending with the fee rule (web3 1.3 adds a legacy gas price to what it sends itself)', () => {
  const { sendWithFees } = require('./txFees');
  const estimated = async (tx, options) => Object.assign({}, options, { gas: 125000 });
  const contract = { options: { address: '0x00000000000000000000000000000000000000C1' } };
  const call = () => {
    const sent = [];
    return { sent, encodeABI: () => '0xabcdef', send: async (options) => { sent.push(options); return { via: 'web3' }; } };
  };

  it('gives the transaction with the fees and the estimated limit to the wallet directly, and waits for its receipt', async () => {
    const requests = [];
    let polls = 0;
    const web3 = {
      eth: {
        getBlock: async () => ({ baseFeePerGas: '0x29b92700' }),
        getTransactionReceipt: async (hash) => (++polls < 2 ? null : { transactionHash: hash, status: true }),
      },
      currentProvider: { request: async (req) => { requests.push(req); return req.method === 'eth_maxPriorityFeePerGas' ? '0x11e1a300' : '0xhash'; } },
    };
    const tx = call();
    const receipt = await sendWithFees(web3, contract, tx, { from: '0x00000000000000000000000000000000000000A1' }, estimated);
    expect(receipt).toEqual({ transactionHash: '0xhash', status: true });
    expect(tx.sent).toEqual([]);
    const sent = requests.filter(r => r.method === 'eth_sendTransaction');
    expect(sent).toEqual([{ method: 'eth_sendTransaction', params: [{
      from: '0x00000000000000000000000000000000000000A1', to: contract.options.address, data: '0xabcdef',
      maxFeePerGas: '0x' + (1700000000n).toString(16), maxPriorityFeePerGas: '0x11e1a300', gas: '0x' + (125000).toString(16),
    }] }]);
    expect(sent[0].params[0].gasPrice).toBeUndefined();
  });

  it('throws when the transaction reverted', async () => {
    const web3 = {
      eth: { getBlock: async () => ({ baseFeePerGas: 1 }), getTransactionReceipt: async () => ({ status: false }) },
      currentProvider: { request: async (req) => (req.method === 'eth_sendTransaction' ? '0xhash' : '0x1') },
    };
    await expect(sendWithFees(web3, contract, call(), { from: '0x1' }, estimated)).rejects.toThrow('reverted');
  });

  it('on a network without a base fee: sent by web3 as before', async () => {
    const web3 = { eth: { getBlock: async () => ({}) }, currentProvider: { request: async () => '0x1' } };
    const tx = call();
    expect(await sendWithFees(web3, contract, tx, { from: '0x1' }, estimated)).toEqual({ via: 'web3' });
    expect(tx.sent).toEqual([{ from: '0x1', gas: 125000 }]);
  });
});
