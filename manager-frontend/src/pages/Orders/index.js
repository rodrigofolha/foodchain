import React, { useEffect, useState } from 'react';

import Header from '../../components/Header';
import Navigation from '../../components/Navigation';

import OrderCard from '../../components/Order';

import { OrdersContainer, TitleSection, FilterTabs, FilterTab } from './styles';

import api from '../../services/api';
import {useWeb3 } from '../../services/getWeb3';
import { CHAIN_ADDRESS, SEPOLIA_RPC_URL, DEPLOY_BLOCK, STEALTH_ADDRESS, STEALTH_ABI, REPUTATION_ADDRESS } from '../../services/config'
import { Button, CircularProgress } from '@material-ui/core';
import {decrypt} from '../../utils/crypto';
import { getOrCreateSpendKey, scanAnnouncements, storeStealthKey } from '../../utils/stealth';
import { fetchTreeState, claimRevenueNote } from '../../utils/zkWithdraw';
import { ordersWithUnclaimedNote } from '../../utils/paymentSecrets';
import { hasPendingGasReturns, reconcileGasReturns } from '../../utils/gasReturn';
import { hasPendingPoolDeposits, reconcilePoolDeposits } from '../../utils/poolDeposit';
import { keepChainOrders } from '../../utils/orderCheck';
import { candidateOrdersFromLogs } from '../../utils/orderLogs';
import { chainOrderLogs } from '../../utils/chainLogs';
import { runningShift, runningShiftText } from '../../utils/orderTotal';


export default function Orders() {

  const [orders, setOrders] = useState([]);
  const [account, setAccount] = useState(null);
  const [balance, setBalance] = useState(null);
  const [ordersBlock, setOrdersBlock] = useState([]);
  const [loading, setLoading] = useState(false);
  const [filterTab, setFilterTab] = useState('active');
  const {web3, interact, chain, logWeb3} = useWeb3();

  const ACTIVE_STATUSES = ['ORDERED', 'PREPARATION', 'WAITING', 'DISPATCHED'];

  // The establishment's own menu and id, for the check of each order's total before it is
  // accepted (orderTotal.js); null until read, or when the server did not answer
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    let stale = false;
    (async () => {
      try {
        const headers = { authorization: localStorage.getItem('authorization') };
        const [restaurant, items] = await Promise.all([
          api.get('/manager/restaurant', { headers: headers }),
          api.get('/manager/items', { headers: headers }),
        ]);
        const own = restaurant.data && restaurant.data.restaurant ? restaurant.data.restaurant : restaurant.data;
        if (!stale && Array.isArray(items.data)) {
          setMenu({ restaurantId: own && own.id !== undefined ? own.id : null, items: items.data });
        }
      } catch (err) {
        console.warn('[Orders] The menu could not be read:', (err && err.message) || err);
      }
    })();
    return () => { stale = true; };
  }, []);

  // Store the note of each order that paid the establishment (read-only calls, no wallet
  // popup). An order pays in the transaction that ends it, in any ending: the payment plus the
  // collateral, or the returned collateral alone, as a note in the pool. Field 5 of
  // Chain.getOrder holds the amount. Every order is looked at on each load, so a note is
  // found also when the page was closed while the order ended; a note is stored once.
  // The notes of returned gas money and of wallet deposits that were not recorded yet are
  // looked for too.
  useEffect(() => {
    const withNote = ordersWithUnclaimedNote(ordersBlock);
    if (!logWeb3 || (withNote.length === 0 && !hasPendingGasReturns() && !hasPendingPoolDeposits())) return;
    (async () => {
      try {
        const treeState = await fetchTreeState(logWeb3, REPUTATION_ADDRESS, DEPLOY_BLOCK);
        withNote.forEach(order => {
          if (claimRevenueNote(order.orderId, order.amount, treeState)) {
            console.log('[Orders] Stored the note of order', order.orderId);
          }
        });
        reconcileGasReturns(treeState);
        reconcilePoolDeposits(treeState);
      } catch (err) {
        console.warn('[Orders] Could not store the notes of the orders yet:', err.message || err);
      }
    })();
  }, [ordersBlock, logWeb3]);

  const setUserAccount = async () => {
    if (window.ethereum){
      await window.ethereum.enable();
      web3.eth.getAccounts().then(accounts => {
        setAccount(accounts[0])
        setUserBalance(accounts[0])
      })
    }
  }

  const setUserBalance = async fromAddress => {
    await web3.eth.getBalance(fromAddress).then(value => {
      const credit = web3.utils.fromWei(value, 'ether')
      setBalance(credit)
    })
  }

//   async function handleSubmit() {
//     try {
//       console.log(JSON.stringify(items));
//       const response = await api.post(`/restaurants/${restaurant.id}/order`, 
//       {"orderAddress": orderAddress, "items_json": JSON.stringify(items)}, {
//       headers: {
//         "authorization": localStorage.getItem('authorization'),
//         "Content-Type": "application/json"
//       },
//       data: {
//         "order":orderAddress, 
//         "items": items
//       }
//     });
//       console.log(response.data);

//     } catch (err) {
//       console.log(err);
//     }
// }

  useEffect(() => {
    async function fetchData () {
      if (chain && logWeb3) {
        setLoading(true);
        if (window.ethereum){
          const accounts = await window.ethereum.request({method:'eth_requestAccounts'});
          const set = new Map();
          if (SEPOLIA_RPC_URL) {
            const eventTopic = logWeb3.utils.keccak256('OrderActors(address,address,address,address)');
            const fromBlock = DEPLOY_BLOCK || 0;

            // Stealth scanning: find orders addressed to stealth addresses belonging to this restaurant
            if (STEALTH_ADDRESS && STEALTH_ADDRESS !== '0x0000000000000000000000000000000000000000') {
              try {
                var spendKey = getOrCreateSpendKey();
                var ethersModule = await import('ethers');
                var ethers = ethersModule.ethers;
                var rpcProvider = new ethers.providers.JsonRpcProvider(SEPOLIA_RPC_URL);
                var stealthContract = new ethers.Contract(STEALTH_ADDRESS, STEALTH_ABI, rpcProvider);

                // 1. Scan announcements to find our stealth addresses (1 RPC call)
                var matches = await scanAnnouncements(stealthContract, spendKey.privateKey, spendKey.viewPrivateKey, fromBlock);
                // only the number is logged: each match holds the key of a one-time address
                console.log('[Orders] Stealth matches found:', matches.length);
                var stealthMap = {}; // stealthAddress → stealthPrivateKey
                for (var m = 0; m < matches.length; m++) {
                  stealthMap[matches[m].stealthAddress.toLowerCase()] = matches[m].stealthPrivateKey;
                  storeStealthKey(matches[m].stealthAddress, matches[m].stealthPrivateKey);
                }

                var stealthAddrs = Object.keys(stealthMap);
                if (stealthAddrs.length > 0) {
                  // 2. The OrderActors events of every order of Chain: the orders are named by
                  // Chain's OrderZone events, and each query names the addresses it reads
                  var allLogs = await chainOrderLogs(logWeb3, CHAIN_ADDRESS, fromBlock, [eventTopic])
                    .catch(function() { return []; });

                  console.log('[Orders] Total OrderActors events:', allLogs.length);

                  // Orders whose establishment is one of our one-time addresses (accepted), and
                  // orders not accepted yet (the establishment is in the order's state only: each
                  // one-time key is tried). Logs without the expected shape, and logs whose
                  // emitter is not the order they name, are skipped.
                  var candidateOrders = candidateOrdersFromLogs(allLogs, stealthMap, function(address) { return set.has(address); });

                  // An OrderActors log can come from any contract: keep only the orders of Chain
                  var loggedAddresses = candidateOrders.map(function(entry) { return entry.orderAddress; })
                    .filter(function(address, i, all) { return all.indexOf(address) === i; });
                  var chainOrders = await keepChainOrders(chain, loggedAddresses);
                  candidateOrders = candidateOrders.filter(function(entry) { return chainOrders.indexOf(entry.orderAddress) >= 0; });

                  console.log('[Orders] Candidate orders:', candidateOrders.length);

                  // 3. Batch getOrder calls
                  var stealthKeys = Object.values(stealthMap);
                  var batchSize = 5;
                  for (var b = 0; b < candidateOrders.length; b += batchSize) {
                    var batch = candidateOrders.slice(b, b + batchSize);
                    var results = await Promise.all(batch.map(function(entry) {
                      if (entry.stealthPrivateKey) {
                        var wallet = new ethers.Wallet(entry.stealthPrivateKey, rpcProvider);
                        var contract = new ethers.Contract(CHAIN_ADDRESS, chain.options.jsonInterface, wallet);
                        return contract.getOrder(entry.orderAddress).then(function(items) {
                          return { orderAddress: entry.orderAddress, items: items, stealthAddress: wallet.address };
                        }).catch(function() { return null; });
                      } else {
                        return (async function() {
                          for (var k = 0; k < stealthAddrs.length; k++) {
                            try {
                              var w = new ethers.Wallet(stealthMap[stealthAddrs[k]], rpcProvider);
                              var c = new ethers.Contract(CHAIN_ADDRESS, chain.options.jsonInterface, w);
                              var it = await c.getOrder(entry.orderAddress);
                              if (it[1] && it[1] !== '') {
                                return { orderAddress: entry.orderAddress, items: it, stealthAddress: w.address };
                              }
                            } catch(_) {}
                          }
                          return null;
                        })();
                      }
                    }));
                    for (var r = 0; r < results.length; r++) {
                      if (!results[r]) continue;
                      var itemsArray = Array.from({ length: 11 }, function(_, i) {
                        var v = results[r].items[i];
                        return v && v.toString ? v.toString() : (v || '');
                      });
                      if (itemsArray[1] !== '') {
                        // Store stealth address in the items array at index 11
                        itemsArray.push(results[r].stealthAddress);
                        set.set(results[r].orderAddress, itemsArray);
                      }
                    }
                  }
                }
              } catch (err) {
                console.warn('Stealth scanning error (non-fatal):', (err && err.message) || 'unknown error');
              }
            }
          } else {
            const lastIdx = parseInt(await chain.methods.getIndex().call());
            for (let i = 1; i <= lastIdx; i++) {
              const orderAddress = await chain.methods.findAddress(i).call();
              const items = await chain.methods.getOrder(orderAddress).call({from: accounts[0]});
              if (items[1] !== '' && items[3] !== '' && items[4] === '0x0000000000000000000000000000000000000000') {
                set.set(orderAddress, items);
              }
            }
          }
          const block_information = [...set.values()];
          setOrdersBlock(block_information);
        }
        else {
          console.log('Connect to metamask!')
        }
        setLoading(false);
      }

    }

    fetchData();
  }, [chain, logWeb3]);
  return (
    <>
    <Header />
    <Navigation />

    <TitleSection>
        <h2>Account</h2>
            <Button variant="outlined" color="primary"
              onClick={() => setUserAccount()}>
                Connect to MetaMask
              </Button>
              { account ? (
                <>
                <p>Your address: {account}</p>
                <p>Your balance: {balance}</p>
                </>
              ): null}
        <h2>Orders</h2>
    </TitleSection>

    <p data-testid="grid-shift" style={{fontSize: '13px', color: '#555', margin: '0 0 10px'}}>{runningShiftText(runningShift())}</p>

    <FilterTabs>
      <FilterTab active={filterTab === 'active'} onClick={() => setFilterTab('active')}>
        Active
      </FilterTab>
      <FilterTab active={filterTab === 'past'} onClick={() => setFilterTab('past')}>
        Past & Canceled
      </FilterTab>
    </FilterTabs>

    <OrdersContainer>
      {loading ? <CircularProgress /> :
      ordersBlock
        .filter(orderBlock => orderBlock[0] != 0)
        .filter(orderBlock =>
          filterTab === 'active'
            ? ACTIVE_STATUSES.includes(orderBlock[3])
            : !ACTIVE_STATUSES.includes(orderBlock[3])
        )
        .map(orderBlock => (
          <OrderCard
            key={orderBlock[0]}
            account={account}
            chain={chain}
            interact={interact}
            orderBlock={orderBlock}
            web3={web3}
            logWeb3={logWeb3}
            menu={menu}
            total={parseInt(orderBlock[2])}
          />
        ))}
    </OrdersContainer>
    </>
  )
}