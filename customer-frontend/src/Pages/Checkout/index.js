/* global BigInt */
import React, { useEffect, useState } from 'react';

import Header from '../../Components/Header';

import { Container,  Details, Delivery, Order, PlaceOrder, ClearBasket } from './styles';
import { SecondaryLink, BlackButton } from '../../GlobalStyles';

import { FaMapMarkerAlt, FaClock, FaWindowMinimize } from 'react-icons/fa';
import { MdShoppingBasket } from 'react-icons/md';
import Cash from '../../assets/cash.png';

import { useWeb3 } from '../../services/getWeb3';
import { Button, CircularProgress } from '@material-ui/core';
import { encryptText, getEncryptionPublicKey } from '../../utils/crypto';
import { REPUTATION_ADDRESS, STEALTH_ADDRESS, STEALTH_ABI } from '../../services/config';
import { parseContractError, errorText } from '../../utils/contractErrors';
import { deriveStealthAddress, estimateGasStipend } from '../../utils/stealth';
import { newPickupSecret } from '../../utils/pickupSeal';
import { loadRestaurantInfo } from '../../utils/restaurantInfo';
import { withEstimatedGas } from '../../utils/txGas';
import { feeOptions } from '../../utils/txFees';
import { loadDeployment } from '../../utils/deploymentStorage';
import { orderText } from '../../utils/sealedText';
import { GRID_USD, chainGridWei, chainAcceptsGrid } from '../../utils/orderGrid';
import { orderPlan, formatCents, basketItemNames } from '../../utils/basketOrder';
import {
  resolvePlacedOrder, saveOrderSecrets, hasOrderSecrets, saveOrderRestaurantInfo,
  savePendingOrder, removePendingOrder,
} from '../../utils/orderSecrets';
var deliveryFeeUtils = require('../../utils/deliveryFee');
var priceUtils = require('../../utils/priceUtils');

export default function Checkout({ history }) {
  const [customer, setCustomer] = useState({});
  const [account, setAccount] = useState(null);
  const [balance, setBalance] = useState(null);
  const [loading, setLoading] = useState(false);
  const [customerLat, setCustomerLat] = useState(null);
  const [customerLng, setCustomerLng] = useState(null);
  const {web3, chain} = useWeb3();

  const [geoFailed, setGeoFailed] = useState(false);

  useEffect(function() {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        function(pos) {
          setCustomerLat(pos.coords.latitude);
          setCustomerLng(pos.coords.longitude);
        },
        function() {
          console.warn('Geolocation denied, using manual input');
          setGeoFailed(true);
        }
      );
    } else {
      setGeoFailed(true);
    }
  }, []);

  const setUserAccount = async () => {
    if (window.ethereum){
      const accounts = await window.ethereum.request({method:'eth_requestAccounts'});
      setAccount(accounts[0])
      setUserBalance(accounts[0])
    }
  }

  const setUserBalance = async fromAddress => {
    await web3.eth.getBalance(fromAddress).then(value => {
      const credit = web3.utils.fromWei(value, 'ether')
      setBalance(credit)
    })
  }

  async function makeOrder(content) {
    // The item lines and the total on the grid, before the wallet is asked anything: an order
    // that does not fit the fixed size of the sealed order, or whose total rounds to 0, is refused
    let plan;
    try {
      plan = orderPlan(items);
    } catch (err) {
      alert(err.message + ' The order was not placed.');
      return;
    }
    try {
      const accounts = await window.ethereum.request({method:'eth_requestAccounts'});
      setAccount(accounts[0]);

      // Get encryption key BEFORE showing spinner (triggers MetaMask popup)
      let encryptPublicKey = await getEncryptionPublicKey(accounts[0]);

      setLoading(true);

      // The pickup secret is kept for this chain and Chain contract
      await loadDeployment(web3);

      // The deployed Chain must accept totals on this dApp's grid
      if (!chainAcceptsGrid(await chainGridWei(web3, chain.options.address))) {
        throw new Error('The order totals of this deployment are on another grid than this app\'s (U$ ' + GRID_USD.toFixed(2) + '). The order was not placed.');
      }

      // Pickup secret: the establishment derives from it the key that releases the
      // delivery address to the worker at pickup.
      const pickupSecret = newPickupSecret();
      // The item lines (menu id, quantity, unit price), sealed in one fixed length for the
      // establishment (with the pickup secret) and for the customer (without it)
      let restaurant_items = encryptText(restaurant.public_key, orderText({ restaurantId: restaurant.id, pickupSecret: pickupSecret, lines: plan.lines }));
      let client_items = encryptText(encryptPublicKey, orderText({ restaurantId: restaurant.id, pickupSecret: null, lines: plan.lines }));

      console.log('[Checkout] Chain contract:', chain.options.address);
      console.log('[Checkout] REPUTATION_ADDRESS:', REPUTATION_ADDRESS);
      let index = await chain.methods.getIndex().call();
      console.log('[Checkout] Current order index:', index);

      // Derive stealth address — mandatory for all orders
      if (!restaurant.spend_public_key || !restaurant.view_public_key) {
        throw new Error('Restaurant does not support privacy (missing stealth keys). Cannot place order.');
      }

      console.log('[Checkout] Deriving stealth address for restaurant...');
      const stealth = deriveStealthAddress(restaurant.spend_public_key, restaurant.view_public_key);
      var stealthAddr = stealth.stealthAddress;

      // Announce stealth address so restaurant can discover it
      const stealthContract = new web3.eth.Contract(STEALTH_ABI, STEALTH_ADDRESS);
      const announce = stealthContract.methods.announce(
        1, // schemeId: secp256k1 ECDH
        stealthAddr,
        stealth.ephemeralPubKey,
        stealth.viewTag
      );
      await announce.send(await withEstimatedGas(announce, Object.assign({ from: accounts[0] }, await feeOptions(web3))));

      // Estimate gas stipend for stealth address operations
      // Kept as a decimal string: wei amounts above 2^53 overflow a JS Number
      var gasStipend = (await estimateGasStipend(web3)).toString();

      // Scale prices: 1 U$ = 10^15 wei (0.001 ETH). The total is the item total rounded to
      // the public grid, as shown to the customer.
      var scaledDeliveryFee = priceUtils.dollarsToWei(deliveryFee);
      var scaledTotal = plan.totalWei;
      // Chain.makeOrder takes the stipend out of the establishment's total, so the
      // customer pays only items + delivery fee.
      if (BigInt(gasStipend) > BigInt(scaledTotal)) {
        throw new Error('This order is too small to cover the private-withdrawal gas at the current gas price.');
      }
      var orderTotal = (BigInt(scaledDeliveryFee) + BigInt(scaledTotal)).toString();

      // The gas limit is the node's estimate with a margin: the order stores its two
      // item ciphertexts, so its gas grows with the item list and with the network's
      // price of storage. If the estimate says the order would fail, nothing is sent
      // and nothing is kept as pending.
      const order = chain.methods.makeOrder(
        stealthAddr,
        scaledDeliveryFee,
        scaledTotal,
        restaurant_items,
        client_items,
        REPUTATION_ADDRESS,
        stealthAddr,
        gasStipend,
        zone
      );
      // The value is the price and the fee exactly (Chain refuses any other value); the fees are the
      // dApps' rule (utils/txFees.js)
      const orderOptions = await withEstimatedGas(order, Object.assign({ from: accounts[0], value: orderTotal }, await feeOptions(web3)));

      // Keep the pickup secret before the order is sent, under its stealth address: if
      // this tab is closed during the wait, or the order is mined late, the orders page
      // gives it to the order that has this establishment address.
      const secrets = { pickupSecret: pickupSecret };
      // Restaurant info per order, for the two-phase revelation to the deliveryman
      const restaurantInfo = {
        id: restaurant.id,
        name: restaurant.restaurant_name || restaurant.name || '',
        address: restaurant.restaurant_address || restaurant.address || '',
        // the names of the items, for the order's page (it then asks the API for no menu)
        items: basketItemNames(items),
      };
      if (!savePendingOrder(stealthAddr, secrets, restaurantInfo)) {
        throw new Error('This browser could not keep the pickup secret of the order. The order was not placed.');
      }

      // Wait for receipt, but fall back to a timeout if MetaMask doesn't fire the event
      const receipt = await new Promise((resolve, reject) => {
        let resolved = false;
        const done = (result) => { if (!resolved) { resolved = true; resolve(result || null); } };

        order.send(orderOptions)
          .on('receipt', done)
          .on('error', (err) => { if (!resolved) { resolved = true; reject(err); } });

        // Fallback: if receipt doesn't fire within 30s, proceed anyway
        setTimeout(() => done(null), 30000);
      });

      // Find the id the order really got: another order can be mined between the
      // read of the index and this transaction.
      const placed = await resolvePlacedOrder(web3, chain, accounts[0], index, receipt, hasOrderSecrets);

      // Persist the pickup secret and the establishment of the order. If the order
      // cannot be found yet (for example the transaction is not mined), the pending
      // record stays and the orders page resolves it.
      if (placed) {
        saveOrderSecrets(placed.orderId, secrets, placed.orderAddress);
        saveOrderRestaurantInfo(placed.orderId, restaurantInfo, placed.orderAddress);
        removePendingOrder(stealthAddr);
      }

      // The order exists only on-chain: nothing about it is sent to the API server.
      setLoading(false);
      if (!placed) {
        alert('Your order was sent, but it could not be confirmed on-chain yet. '
          + 'Check your orders in a few minutes, in this browser: it keeps what is needed '
          + 'to keep your address closed until pickup.');
      }
      history.push('/user');
    } catch(err) {
      console.error('Order failed:', errorText(err));
      // Rejected in MetaMask: the order was never sent, so nothing is pending
      if (err && err.code === 4001) removePendingOrder(stealthAddr);
      alert(parseContractError(err));
      setLoading(false);
    }
  }

  const restaurant = loadRestaurantInfo();
  const items = JSON.parse(localStorage.getItem('basket'));
  const subtotal = items
    .map(item => parseFloat(item.price))
    .reduce((acc, curr) => acc + curr, 0)
    .toFixed(2);
  // The total on the grid and the difference, shown before payment
  let grid = null;
  let gridError = null;
  if (items.length > 0) {
    try {
      grid = orderPlan(items);
    } catch (err) {
      gridError = err.message;
    }
  }

  let smallorder = true;
  // subtotal < 15.00 ? smallorder = false : smallorder = true;  

  // const serviceFee = ((subtotal * 5) / 100).toFixed(2);
  var serviceFee = 0;
  var deliveryFee = restaurant.delivery; // fallback to static
  var zone = restaurant.city || '';
  var distanceKm = null;
  if (customerLat && customerLng && restaurant.latitude && restaurant.longitude) {
    distanceKm = deliveryFeeUtils.haversineDistance(restaurant.latitude, restaurant.longitude, customerLat, customerLng);
    deliveryFee = deliveryFeeUtils.calculateDeliveryFee(distanceKm);
  }
  // What the customer pays: the rounded total of the items and the delivery fee
  var total = (parseFloat(serviceFee) + (grid ? grid.roundedCents / 100 : parseFloat(subtotal)) + deliveryFee).toFixed(2);
  // if (smallorder === true) {
  //   total += 3.00;
  // }

  return ( 
    <>
    <Header />
    <Container>
    { items.length > 0 ?
        <Details>
          <Delivery>
            <h2>Delivery details</h2>
            
            <div className="address">
              <div className="details">
                <h3>{customer.address}</h3>
                <p>Delivery to door, {customer.address}, {customer.address_number}</p>
                <button>Add delivery instructions</button>
              </div>

              <div className="details">
                <h3>25-35 Min</h3>
                <p>Estimated arrival</p>
              </div>
            </div>

            {geoFailed && (
              <div style={{marginTop: '10px', padding: '10px', background: '#fff3cd', borderRadius: '8px'}}>
                <p style={{fontSize: '14px', marginBottom: '8px'}}>Location unavailable. Enter your coordinates for delivery fee calculation:</p>
                <div style={{display: 'flex', gap: '10px'}}>
                  <input type="number" step="any" placeholder="Latitude" style={{flex: 1, padding: '8px', borderRadius: '4px', border: '1px solid #ccc'}}
                    onChange={function(e) { setCustomerLat(parseFloat(e.target.value) || null); }} />
                  <input type="number" step="any" placeholder="Longitude" style={{flex: 1, padding: '8px', borderRadius: '4px', border: '1px solid #ccc'}}
                    onChange={function(e) { setCustomerLng(parseFloat(e.target.value) || null); }} />
                </div>
              </div>
            )}

            <h2>Payment</h2>
            
            <div className="payment">
              <img src={Cash} alt="cash"/>
              <h3>Digital coin</h3>
            </div>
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

          </Delivery>

          <Order>
            <div className="order-detail">
              <MdShoppingBasket size={25}/> <h3>From</h3> <SecondaryLink to="/restaurant/name">{restaurant.name}</SecondaryLink>
            </div>

            <div className="order-detail">
              <FaClock size={20}/> <h3>Arriving in 25-35 Min</h3>
            </div>

            <div className="order-detail">
              <FaMapMarkerAlt size={20}/> <h3>Meet at door, {customer.address}</h3>
            </div>

            <div className="receipt">

              <div className="receipt-item">
                <h3>Subtotal &middot; <span>{items.length} item</span></h3>
                <h3>U${subtotal}</h3>
              </div>

              {grid ? (
                <div className="receipt-item" data-testid="grid-total">
                  <p>Rounded to a multiple of U${GRID_USD.toFixed(2)} ({grid.shiftCents === 0 ? 'no difference' : 'difference U$' + formatCents(grid.shiftCents, true)})</p>
                  <h3>U${formatCents(grid.roundedCents)}</h3>
                </div>
              ) : null}
              {gridError ? <p data-testid="grid-error">{gridError}</p> : null}
              <p style={{fontSize: '12px', color: '#666'}}>
                Order totals are public. Every order total is rounded to the nearest multiple of U${GRID_USD.toFixed(2)},
                so that it does not tell which establishment received the order; the difference goes to, or comes from,
                the establishment.
              </p>

              <div className="fees">
                <h3>Fees</h3>

                <div className="receipt-item" style={smallorder ? {display: 'none' } : {display: 'flex'}}>
                  <p>Small order</p>
                  <h3>U$1.00</h3>
                </div>

                <div className="receipt-item">
                  <p>Service</p>
                  <h3>U${serviceFee}</h3>
                </div>

                <div className="receipt-item">
                  <p>Delivery{distanceKm !== null ? ' (' + distanceKm.toFixed(1) + ' km)' : ''}</p>
                  <h3>U${deliveryFee}</h3>
                </div>
                
                <div className="total">
                  <h3>Total</h3>
                  <h3>U${total}</h3>
                </div>
              </div>
            </div>

            <div>
              <h3>No promotion applied</h3>
            </div>

            { loading ? <CircularProgress /> :
            <PlaceOrder onClick={makeOrder.bind(this)}>
              Place order
            </PlaceOrder>}
          </Order>
      </Details>
      :
      <ClearBasket>
          <h2>You’re not picky.</h2>
          <p>You just have discerning taste.</p>
          <BlackButton onClick={() => history.push('/')}>
            Back to restaurants
          </BlackButton>
      </ClearBasket>
    }
    </Container>
    </>
  )
}