/* global BigInt */
import { CREDIT_OF_ABI, CLAIM_PAYMENT_ABI, ENDED_STATUSES, creditFor, claimCall, creditNotice, claimDestination, CLAIM_TO_NOTE } from './orderCredit';

const web3With = (answer) => {
  const made = [];
  return {
    made,
    eth: {
      Contract: function (abi, address) {
        made.push({ abi, address });
        this.methods = {
          creditOf: (account) => ({ call: async () => { if (answer instanceof Error) throw answer; return answer(account); } }),
          claimPayment: (order, to) => ({ order, to, abi }),
        };
      },
    },
  };
};

describe('a payout that the account did not take', () => {
  it('is read from the order with creditOf; 0 when it keeps nothing, has no creditOf, or cannot be read', async () => {
    const web3 = web3With((account) => (account === '0xA' ? '700' : '0'));
    expect(await creditFor(web3, '0xORDER', '0xA')).toBe(700n);
    expect(web3.made[0]).toEqual({ abi: CREDIT_OF_ABI, address: '0xORDER' });
    expect(await creditFor(web3, '0xORDER', '0xB')).toBe(0n);
    expect(await creditFor(web3With(new Error("Returned values aren't valid")), '0xORDER', '0xA')).toBe(0n);
    expect(await creditFor(null, '0xORDER', '0xA')).toBe(0n);
    expect(await creditFor(web3, null, '0xA')).toBe(0n);
  });

  it('is claimed through Chain, to the address given, with an ABI of its own', () => {
    const web3 = web3With(() => '0');
    expect(claimCall(web3, '0xCHAIN', '0xORDER', '0xA')).toEqual({ order: '0xORDER', to: '0xA', abi: CLAIM_PAYMENT_ABI });
    expect(web3.made[0].address).toBe('0xCHAIN');
    expect(CLAIM_PAYMENT_ABI[0].inputs.map(i => i.type)).toEqual(['address', 'address']);
  });

  it('is shown for an ended order only, with the amount', () => {
    expect(ENDED_STATUSES).toEqual(['CONCLUDED', 'CANCELED BY CLIENT', 'CANCELED BY RESTAURANT', 'CANCELED BY FIRST DELIVERYMAN', 'CANCELED BY SECOND DELIVERYMAN']);
    expect(creditNotice('0.0011 ETH')).toMatch(/^This order keeps 0\.0011 ETH for you: your account did not take its payment/);
  });

  it('goes to the account, or to another address the payee names (added 2026-11-26)', () => {
    const ACCOUNT = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
    const OTHER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
    expect(claimDestination('', ACCOUNT)).toBe(ACCOUNT);
    expect(claimDestination('   ', ACCOUNT)).toBe(ACCOUNT);
    expect(claimDestination(undefined, ACCOUNT)).toBe(ACCOUNT);
    expect(claimDestination(' ' + OTHER + ' ', ACCOUNT)).toBe(OTHER);
    expect(claimDestination(OTHER.toLowerCase(), ACCOUNT)).toBe(OTHER.toLowerCase());
    expect(claimDestination('0x1234', ACCOUNT)).toBeNull();
    expect(claimDestination(OTHER + '00', ACCOUNT)).toBeNull();
    expect(claimDestination('0x' + '0'.repeat(40), ACCOUNT)).toBeNull();
    expect(claimDestination('alice.eth', ACCOUNT)).toBeNull();
    expect(CLAIM_TO_NOTE).toMatch(/does not take ether/);
  });
});
