import React, { useEffect, useState } from 'react';
import Moment from 'react-moment';
import { CircularProgress } from '@material-ui/core';
import { ethers } from "ethers";
import {
  Button,
  OrdersContainer,
  Order,
  OrderDetails,
  RestaurantThumbnail,
  ButtonsContainer,
  HandoverContainer
} from './styles';
import HandoverQR from '../HandoverQR';
import WorkerRatings from '../WorkerRatings';
import { decrypt, isEncrypted } from '../../utils/crypto';
import { readOrderText, itemsForDisplay, checkAddress, isDoesNotFitError } from '../../utils/sealedText';
import { namesCoverLines } from '../../utils/basketOrder';
import api from '../../services/api';
import { parseContractError, errorText, detailsErrorText } from '../../utils/contractErrors';
import { withEstimatedGas } from '../../utils/txGas';
import { feeOptions } from '../../utils/txFees';
import { ENDED_STATUSES, creditFor, claimCall, creditNotice, claimDestination, CLAIM_TO_NOTE, CLAIM_TO_INVALID } from '../../utils/orderCredit';
import { loadDeployment } from '../../utils/deploymentStorage';
import { pickupSecretOf, committedWorkerAndKey, sealForWorker, sealForWorkerKeyOnly, NO_PICKUP_SECRET_WARNING } from '../../utils/lateRelease';
import { orderSecretsFor, orderRestaurantInfoFor, adoptPendingOrder } from '../../utils/orderSecrets';
import {
  workersOfOrder, currentCommitment, readWorkerRatings, customerRatingState, detailsSentTo, workerNotice,
} from '../../utils/orderWorkers';
import { CHAIN_ADDRESS, REPUTATION_ADDRESS, REPUTATION_ABI, STORAGE_ADDRESS, DEPLOY_BLOCK } from '../../services/config';

import {useWeb3} from '../../services/getWeb3';
var priceUtils = require('../../utils/priceUtils');


// `orderAddress` is the order contract (checked against Chain by the orders page);
// `commitments` are the workers who committed to it, from its OrderActors logs.
// Once the establishment accepted, a cancellation or timeout that pays it puts its
// money back into the payment pool in the same transaction. On a Chain with the settlement
// fee (NOTE_GAS above 0) the order pays the customer back the gas of that part, at the gas
// price of the transaction, out of the fee the establishment deposited when it accepted, and at most that
// fee (sized for about twice the base fee at the acceptance: utils/txFees.js).
export const CANCEL_GAS_NOTE = "Cancelling now also returns the establishment's money to the payment pool, so this transaction costs more gas than the other steps.";
export const CANCEL_FEE_NOTE = "Cancelling now also returns the establishment's money to the payment pool. This transaction uses more gas than the other steps, and the order pays you back the gas of that part at the gas price you pay, out of the settlement fee the establishment deposited and up to that fee: if the gas price is now much higher than when the order was accepted, you pay the rest.";

// The establishment's id kept with the order (the id 0 included), or null
function establishmentIdOf(info) {
  return info && info.id !== undefined && info.id !== null && info.id !== '' ? info.id : null;
}

export default function Orders({ address, restaurant, orderBlock, orderAddress, commitments }) {
  let button_accept;
  let button_cancel;
  let cancel_note = null;
  let information_text = null;
  const [loading, setLoading] = useState(false);
  const { web3, logWeb3, chain, storage, reputation } = useWeb3();
  const [readMore, setReadMore] =  useState(false);
  // The items of the order: the lines of its sealed text ({ id, quantity, priceCents }), or the
  // items of an older order; menuItems: the establishment's menu, for the names of the lines
  const [items, setItems] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [customer_information, setCustomerInformation] = useState(null);
  const [workerRatings, setWorkerRatings] = useState([]);
  const [ratingWorker, setRatingWorker] = useState(null);
  const [detailsSent, setDetailsSent] = useState(null);
  const [handoverSig, setHandoverSig] = useState(null);
  // Whether the Chain pays the sender of an ending for the establishment's note: its NOTE_GAS,
  // read once, is above 0 (a Chain from before the settlement fee has none)
  const [feeChain, setFeeChain] = useState(false);

  useEffect(() => {
    let stale = false;
    async function readNoteGas() {
      if (!chain || !chain.methods || !chain.methods.NOTE_GAS) return;
      try {
        const noteGas = Number(await chain.methods.NOTE_GAS().call());
        if (!stale) setFeeChain(noteGas > 0);
      } catch (_) {
        // not read: the note without the fee is shown
      }
    }
    readNoteGas();
    return () => { stale = true; };
  }, [chain]);

  // What the ended order keeps for this account, if its account did not take a payout (orderCredit.js).
  // Read with the account the wallet already shows (eth_accounts: no popup).
  const [credit, setCredit] = useState(0n);
  const [creditAccount, setCreditAccount] = useState(null);
  // Another address to claim to, if the account does not take ether (empty: the account itself)
  const [claimTo, setClaimTo] = useState('');
  const ended = ENDED_STATUSES.indexOf(orderBlock[3]) !== -1;
  useEffect(() => {
    let stale = false;
    async function readCredit() {
      if (!ended || !orderAddress || !window.ethereum) return;
      try {
        const accounts = await window.ethereum.request({ method: 'eth_accounts' });
        if (!accounts || !accounts[0]) return;
        const amount = await creditFor(logWeb3 || web3, orderAddress, accounts[0]);
        if (!stale) { setCredit(amount); setCreditAccount(accounts[0]); }
      } catch (_) {
        // not read: no claim is shown
      }
    }
    readCredit();
    return () => { stale = true; };
  }, [ended, orderAddress, logWeb3, web3]);

  const claimCredit = async function () {
    setLoading(true);
    try {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const to = claimDestination(claimTo, accounts[0]);
      if (!to) {
        alert(CLAIM_TO_INVALID);
        setLoading(false);
        return;
      }
      const claim = claimCall(web3, (chain && chain.options && chain.options.address) || CHAIN_ADDRESS, orderAddress, to);
      await claim.send(await withEstimatedGas(claim, Object.assign({ from: accounts[0] }, await feeOptions(web3))));
      setLoading(false);
      setCredit(0n);
    } catch (err) {
      console.error('Claiming the payment failed:', errorText(err));
      alert(parseContractError(err));
      setLoading(false);
    }
  };

  // Which workers of this order the customer can rate, and which they rated: the
  // one who delivered and one who left after pickup. No worker exists in ORDERED.
  useEffect(() => {
    let stale = false;
    async function readRatings() {
      const reader = logWeb3 || web3;
      if (!reader || !REPUTATION_ADDRESS || !orderAddress || orderBlock[3] === 'ORDERED') return;
      const workers = workersOfOrder(commitments, orderBlock[8]);
      if (workers.length === 0) return;
      const reputationReader = new reader.eth.Contract(REPUTATION_ABI, REPUTATION_ADDRESS);
      const states = await readWorkerRatings(reputationReader, orderAddress, workers);
      if (!stale) setWorkerRatings(states);
    }
    readRatings();
    return () => { stale = true; };
  }, [web3, logWeb3, orderAddress, commitments, orderBlock]);

  // Whether the delivery details were already sent to the worker committed now.
  useEffect(() => {
    let stale = false;
    async function readDetailsSent() {
      const current = currentCommitment(commitments, orderBlock[8]);
      if (!logWeb3 || !current || orderBlock[3] !== 'WAITING') return;
      try {
        const sent = await detailsSentTo(logWeb3, STORAGE_ADDRESS, orderBlock[0], current.position,
          Math.max(current.blockNumber || 0, DEPLOY_BLOCK || 0));
        if (!stale) setDetailsSent(sent);
      } catch (_) {
        // the logs could not be read: the page says nothing about it
      }
    }
    readDetailsSent();
    return () => { stale = true; };
  }, [logWeb3, commitments, orderBlock]);

  const notice = workerNotice(orderBlock[3], commitments, orderBlock[8], detailsSent);
  const cancelNote = feeChain ? CANCEL_FEE_NOTE : CANCEL_GAS_NOTE;
  // When the worker can read the address, for an order this browser can seal.
  const sealedNotice = orderBlock[3] === 'WAITING' && pickupSecretOf(orderSecretsFor(orderBlock[0], orderAddress))
    ? 'Your address is sent closed: the delivery worker can open it only after the establishment has recorded the pickup of your order.'
    : null;

  if (orderBlock[3] === 'ORDERED'){
    button_accept = null;
    button_cancel = <Button warning onClick={() => cancelOrder(orderBlock[0])}>Cancel my order by time (free of charge)</Button>;
  } else if (orderBlock[3] === 'PREPARATION') {
    button_accept = null;
    button_cancel = <Button warning onClick={() => cancelOrder(orderBlock[0])}>Cancel my order</Button>;
    cancel_note = cancelNote;
  } else if (orderBlock[3] === 'WAITING') {
    button_accept = <Button atention onClick={() => addAddress(orderBlock[0])}>Send my address</Button>;
    button_cancel = <Button warning onClick={() => cancelOrder(orderBlock[0])}>Cancel my order </Button>;
    cancel_note = cancelNote;
    information_text = <input maxLength="150" type="text" placeholder="Your name and delivery address" onChange={ handleChange } />;
  } else if (orderBlock[3] === 'DISPATCHED') {
    button_accept = <Button atention onClick={() => signDelivery(orderBlock[0])}>Confirm delivery</Button>;
    button_cancel = <Button warning onClick={() => cancelOrder(orderBlock[0])}>Cancel my order </Button>;
    cancel_note = cancelNote;
  } else {
    button_accept = null;
    button_cancel = null;
  }

  function handleChange(e) {
    setCustomerInformation(e.target.value);
  }

  // Delivery confirmation: the customer signs a digest bound to this order and
  // to the committed worker, and hands the signature to the worker at the door.
  const signDelivery = async function (order_id) {
    try {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const orderAddress = await chain.methods.findAddress(order_id).call({ from: accounts[0] });
      const digest = await chain.methods.handoverDigest(orderAddress, 2, orderBlock[8]).call();
      const signature = await window.ethereum.request({ method: 'personal_sign', params: [digest, accounts[0]] });
      setHandoverSig(signature);
    } catch (err) {
      console.error('Delivery confirmation failed:', errorText(err));
      alert(parseContractError(err));
    }
  };

  // One rating of one worker of this order, 1 to 5, sent by the customer through
  // Chain. It is an ordinary transaction and the rating is public.
  const submitRatingHandler = async function (worker, score) {
    if (ratingWorker) return;
    setRatingWorker(worker);
    try {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const ratedOrderAddress = await chain.methods.findAddress(orderBlock[0]).call({ from: accounts[0] });

      // Read again before sending: the page may be older than a rating already given.
      const now = customerRatingState(worker,
        await reputation.methods.orderRatings(ratedOrderAddress, worker).call());
      if (now.rated || !now.canRate) {
        alert(now.rated
          ? 'You have already rated this delivery worker on this order.'
          : 'This delivery worker cannot be rated on this order by the customer.');
        setWorkerRatings(states => states.map(state => state.worker === worker ? now : state));
        setRatingWorker(null);
        return;
      }

      const rating = chain.methods.rateOrder(ratedOrderAddress, worker, score);
      await rating.send(await withEstimatedGas(rating, Object.assign({ from: accounts[0] }, await feeOptions(web3))));
      setWorkerRatings(states => states.map(state => state.worker === worker
        ? Object.assign({}, state, { score: score, rated: true, canRate: false })
        : state));
    } catch (err) {
      console.error('Rating submission failed:', errorText(err));
      alert(parseContractError(err));
    }
    setRatingWorker(null);
  };

  const decryptDetails = async function () {
    try {
      const accounts = await window.ethereum.request({method:'eth_requestAccounts'});
      let unecryptedItems;
      if (isEncrypted(orderBlock[1])) {
        unecryptedItems = await decrypt(accounts[0], orderBlock[1]);
      } else {
        unecryptedItems = orderBlock[1];
      }
      // The fixed-width text of the order (padding stripped), or the JSON of an older order
      const fixed = readOrderText(unecryptedItems);
      if (fixed) {
        setItems(fixed.lines);
        // the names kept at checkout in this browser; otherwise the establishment's public menu
        // (without either, the lines show their ids)
        await loadDeployment(web3).catch(() => null);
        let kept = null;
        try { kept = orderRestaurantInfoFor(orderBlock[0], orderAddress); } catch (_) { kept = null; }
        if (kept && namesCoverLines(kept.items, fixed.lines)) {
          setMenuItems(kept.items);
        } else if (fixed.restaurantId !== null) {
          try {
            const listing = await api.get('/restaurants/' + encodeURIComponent(fixed.restaurantId) + '/menu');
            if (listing.data && Array.isArray(listing.data.items)) setMenuItems(listing.data.items);
          } catch (apiErr) {
            console.warn('The menu of the establishment could not be read:', apiErr.message);
          }
        }
      } else {
        setItems(JSON.parse(unecryptedItems));
      }
      setReadMore(true);
    } catch (err) {
      // the error itself is not printed: a format error can quote the items
      const text = detailsErrorText(err);
      console.error('Could not open the order details:', text);
      alert(text);
    }
  }

  const cancelOrder = async function (order_id) {
    if (window.ethereum){
      setLoading(true);
      try {
        const accounts = await window.ethereum.request({method:'eth_requestAccounts'});
        let orderAddress = await chain.methods.findAddress(order_id).call({from: accounts[0]});
        const cancellation = chain.methods.cancelOrder(orderAddress);
        await cancellation.send(await withEstimatedGas(cancellation, Object.assign({ from: accounts[0] }, await feeOptions(web3))));
        setLoading(false);
        window.location.reload();
      } catch (err) {
        console.error('Cancelling the order failed:', errorText(err));
        alert(parseContractError(err));
        setLoading(false);
      }
    } else {
      console.log('Connect to MetaMask!');
    }
  }

  const addAddress = async function (order_id) {
    // The items go to the worker with the address, so they must be open here first.
    if (!readMore) {
      alert('Nothing was sent. Press "More details" first: your items are sent to the delivery worker together with your address.');
      return;
    }
    if (!customer_information || !customer_information.trim()) {
      alert('Nothing was sent. Type your name and delivery address in the field next to the button, then press "Send my address" again.');
      return;
    }
    // The address is sealed in a field of fixed size
    try {
      checkAddress(customer_information);
    } catch (err) {
      alert('Nothing was sent. ' + err.message);
      return;
    }
    if (window.ethereum){
      setLoading(true);
      let accounts;
      let encoded;
      let encoded_items;

      // Read now, not from the page: the secrets must belong to the order contract
      // that has this id, and another worker may have committed since the page loaded.
      // The worker is read before and after their encryption key, so that the key
      // and the pickup key are of the same worker.
      let secrets;
      let restInfo;
      let current;
      try {
        accounts = await window.ethereum.request({method:'eth_requestAccounts'});
        // the secrets are kept for this chain and Chain contract
        await loadDeployment(web3);
        const orderAddress = await chain.methods.findAddress(order_id).call({from: accounts[0]});
        adoptPendingOrder(order_id, orderAddress, orderBlock[4]);
        secrets = orderSecretsFor(order_id, orderAddress);
        // Restaurant info goes in the address payload so the delivery worker
        // can discover where to pick up (two-phase revelation for stealth privacy)
        restInfo = orderRestaurantInfoFor(order_id, orderAddress) || {};
        current = await committedWorkerAndKey(chain, orderAddress, accounts[0], async function () {
          const halves = await storage.methods.getDeliveryman(order_id).call({from: accounts[0]});
          return ethers.utils.parseBytes32String(halves[0]) + ethers.utils.parseBytes32String(halves[1]);
        });
      } catch (err) {
        console.error('Could not read the order:', errorText(err));
        alert(parseContractError(err));
        setLoading(false);
        return;
      }
      if (current.changed) {
        alert('The delivery worker of this order changed while your address was being prepared. Nothing was sent. Reload the page and try again.');
        setLoading(false);
        return;
      }
      if (current.status !== 'WAITING' || !current.worker) {
        // Also when the worker left and the order is offered again: the details
        // would go to the worker who left.
        alert('No delivery worker is committed to this order at the moment. Nothing was sent. Reload the page and try again.');
        setLoading(false);
        return;
      }
      const encryptPublicKey = current.encryptPublicKey;

      // Late release: the worker gets only the establishment now. The address and
      // the items are sealed for the pickup key, which the establishment shows once
      // the pickup of the order is recorded.
      const pickupSecret = pickupSecretOf(secrets);
      if (pickupSecret) {
        try {
          const strings = sealForWorker(encryptPublicKey, pickupSecret, order_id, current.worker,
            establishmentIdOf(restInfo), customer_information, items);
          encoded = strings.first;
          encoded_items = strings.second;
        } catch (err) {
          console.error('Could not seal the delivery details:', isDoesNotFitError(err) ? err.message : 'sealing failed');
          alert(isDoesNotFitError(err) ? 'Nothing was sent. ' + err.message : 'Could not prepare the delivery details. Nothing was sent.');
          setLoading(false);
          return;
        }
      } else {
        // No pickup secret here (order placed before the pickup key existed, or in
        // another browser): the details can only go straight to the worker, as
        // before. The customer decides.
        if (!window.confirm(NO_PICKUP_SECRET_WARNING)) {
          setLoading(false);
          return;
        }
        // The same two strings, sealed with the public pickup key: the worker opens them at once
        try {
          const strings = sealForWorkerKeyOnly(encryptPublicKey, order_id, current.worker,
            establishmentIdOf(restInfo), customer_information, items);
          encoded = strings.first;
          encoded_items = strings.second;
        } catch (err) {
          console.error('Could not seal the delivery details:', isDoesNotFitError(err) ? err.message : 'sealing failed');
          alert(isDoesNotFitError(err) ? 'Nothing was sent. ' + err.message : 'Could not prepare the delivery details. Nothing was sent.');
          setLoading(false);
          return;
        }
      }

      try {
        const details = storage.methods.addInformation(order_id, encoded, encoded_items);
        await details.send(await withEstimatedGas(details, Object.assign({ from: accounts[0] }, await feeOptions(web3))));
      } catch (err) {
        console.error('Sending the delivery details failed:', errorText(err));
        alert(parseContractError(err));
        setLoading(false);
        return;
      }

      setLoading(false);
      window.location.reload();
    } else {
      console.log('Connect to MetaMask!');
    }
  }

  return (
  <OrdersContainer>
  {loading?<CircularProgress />:
    <Order>
      <OrderDetails>
        <RestaurantThumbnail banner={restaurant.banner_path} />
        <div className="details">
          <h2>{restaurant.restaurant_name}</h2>
        <p>Restaurant: {orderBlock[4]}</p>
        <p> Created at: <Moment unix>{orderBlock[6]}</Moment> &middot; 
          Last updated at: <Moment unix>{orderBlock[7]}</Moment></p>
        {handoverSig ? <div>
          <p>Delivery confirmation (let the delivery worker scan the QR code, or give them the text, only after you receive your order):</p>
          <HandoverContainer>
            <HandoverQR value={handoverSig} />
            <textarea readOnly rows={3} cols={48} value={handoverSig} onFocus={e => e.target.select()} />
          </HandoverContainer>
        </div> : null}
        <p>Status: {orderBlock[3]} </p>
        {notice ? <p>{notice}</p> : null}
        {sealedNotice ? <p>{sealedNotice}</p> : null}
        <p>Delivery fee: U${priceUtils.weiToDollars(orderBlock[2])}</p>

          { readMore ? 
        <div>
        <p> {items.length} {(items.length > 1) ? "items" : "item"} for U$ {itemsForDisplay(items, menuItems).reduce(
          (sum, item) => sum+item.quantity*item.price, 0)} </p>
          {itemsForDisplay(items, menuItems).map((item, index) => (
              <div className="items" key={index}>
                <div className="items-quantity">
                  <div className="quantity">{item.quantity}</div>
                </div>

                <div className="item-detail">
                  <h3>{item.name}</h3>
                </div>
              </div>
            ))}
          </div> : <button onClick={decryptDetails}>More details</button>
          }

        <ButtonsContainer>
          {button_cancel}
          {button_accept}
          {information_text}
        </ButtonsContainer>
        {cancel_note ? <p>{cancel_note}</p> : null}
        {credit > 0n && creditAccount ? <div>
          <p>{creditNotice((web3 ? web3.utils.fromWei(credit.toString(), 'ether') : credit.toString() + ' wei') + (web3 ? ' ETH' : ''))}</p>
          <p>{CLAIM_TO_NOTE}</p>
          <input type="text" maxLength="42" placeholder="Another address (optional)" aria-label="Address to claim to" value={claimTo} onChange={e => setClaimTo(e.target.value)} />
          <Button atention onClick={claimCredit}>Claim my payment</Button>
        </div> : null}

        <WorkerRatings workers={workerRatings} busyWorker={ratingWorker} onRate={submitRatingHandler} />
      
        </div>
      </OrderDetails>
    </Order>}
  </OrdersContainer>
  )
}