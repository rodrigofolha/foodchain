# dApp countermeasures of 2026-11-26 (branch gas-settlement, uncommitted)

Working copy `/home/rfolha/workspace/foodchain-gas`, on top of the uncommitted work described in
`../contract-changes-2026-11-26/README.md`, which is kept. Everything ran on the in-process Hardhat network (Hardhat 2.28.6,
hardfork osaka, chainId 31337, solc 0.8.20). Nothing was sent to a public network, nothing was committed, and no
`config.js` of a dApp was changed. The circuit, the zkey, `MergeWithdrawVerifier.sol` and the handover tag are unchanged.

The contracts as they were before this work are in `test/reference/precm/` (git-ignored); their hashes are in
`contracts-before.sha256`. The only contract change is in `Chain.sol` (item 2).

The owner's parameters: grid step 5 USD, cash-out unit 1,000 USD (1 USD = 10^15 wei).

## What changed

### 1. Sealed strings

Every sealed string has one fixed length.

- `*/src/utils/sealedText.js` (the same file in the three dApps) writes the text to be sealed in fixed-width fields,
  padded to one size, and reads it back with the padding stripped. Ids have 10 digits; an item line is (menu id, quantity,
  unit price in cents); the address field has room for the 150 characters of the customer's address field (450 bytes of
  UTF-8). The text sealed for a wallet key is written as `dcx1:` + base64url(nonce, ephemeral key, ciphertext), the same
  x25519-xsalsa20-poly1305 encryption as eth-sig-util; `walletCiphertext` rebuilds the envelope that `eth_decrypt` takes.
- The limits of an order: 12 different items, 1 to 99 of each, a unit price of at most 99,999.99 USD, an address of at
  most 450 bytes. The customer dApp refuses an order or an address that does not fit before the wallet is asked, with a
  message that says what to change.
- `pickupSeal.js` (the same file in the three dApps) seals the details text as it is and reads the fixed texts; the
  readers of the three dApps (manager order card, worker and customer order pages) decrypt either form. Strings in the
  earlier formats are still read.
- The order carries the item lines, the establishment id and, for the establishment, the pickup secret. The pages name
  the lines from the establishment's menu: the manager from its own items (`/manager/items`), the customer and the worker
  from the public listing (`/customer/restaurants/:id/menu`). A line whose item is no longer on the menu shows its id.
  Since the review, the customer's page first uses the names of the basket kept with the order at checkout
  (`basketOrder.js basketItemNames`) and asks the API only when they do not name every line.
- `customer-frontend/src/utils/lateRelease.js`: `sealForWorker` (pickup key) and `sealForWorkerKeyOnly` (the path without
  the pickup secret: since the review, `sealForWorker` with the public `OPEN_PICKUP_SECRET` of `pickupSeal.js`, so that
  both paths send strings of the same lengths and forms; the worker dApp opens these at once with the public pickup key
  and `s`); `crypto.js` of each dApp: `encryptText` (customer), `isEncrypted`, `decrypt` through `walletCiphertext`.

Lengths in characters (every case of `sealed-length-gas.json`):

| String | Before (1 to 12 items) | Now |
|---|---:|---:|
| `makeOrder`, for the establishment | 644 to 2,460 | 453 |
| `makeOrder`, for the customer | 540 to 2,356 | 453 |
| `addInformation`, first | 492 to 508 | 147 |
| `addInformation`, second | 163 to 1,261 | 940 |

### 2. A public grid for the order total

- `*/src/utils/orderGrid.js` (the same file in the three dApps): `GRID_USD = 5`, `roundToGrid` (nearest multiple, ties to
  the even multiple), `acceptsTotal` (|R - T| <= GRID_USD / 2), `isGridPrice`, and `chainGridWei` (reads
  `Chain.GRID_WEI` through its own ABI fragment).
- Customer checkout (`utils/basketOrder.js`, `Pages/Checkout`): shows the item total, the total rounded to the grid and
  the difference before payment, and sends the rounded total to `makeOrder`. An item total of at most 2.50 USD rounds to 0
  and is refused. It refuses to send when the deployed Chain is on a grid that this dApp's totals are not multiples of.
- Manager (`utils/orderTotal.js`, `components/Order`, `pages/Orders`): before anything is withdrawn or sent, "Accept
  order" computes T from the decrypted lines at the establishment's own menu prices and reads R from the `makeOrder`
  transaction that created the order (the first `OrderActors` log of the order; the call must be to Chain, and R less its
  stipend plus its fee must be what `getPayment` says the order holds). It accepts only if R is a positive multiple of
  5 USD (since the review, whatever grid the deployed Chain has) and |R - T| <= 2.50 USD. It refuses,
  with a message, an order with an item that is not on its menu, an order that names another establishment, an order in
  the earlier format and an order whose total cannot be read. R - T of each accepted order is kept in the browser
  (`gridShifts`, per deployment), and the Orders page shows the running net difference.
- Price hint (`utils/priceHint.js`): suggests prices in multiples of 5 USD where it suggested whole prices.
- `Chain.sol`: `uint256 public immutable GRID_WEI`, the fourth constructor argument (0 disables the check), and in
  `makeOrder`, on the total as sent and before the stipend is deducted,
  `require(GRID_WEI == 0 || (_total >= GRID_WEI && _total % GRID_WEI == 0), "The total must be a multiple of the grid")`.
- Deploy scripts: `scripts/order_grid.js` (`gridWeiFromEnv`, default 5 × 10^15 wei; refused on any network but
  `hardhat` and `localhost` without `GRID_WEI`, as `NOTE_GAS` is). `deploy_all.js` and `deploy_l2.js` pass it and record it;
  `check_deployment.js` and `verify_deployment.js` compare it. `deploy_all.js` was run in-process with `CONFIG_OUT_DIR`
  and `DEPLOY_OUT_DIR` in a scratch folder: it deployed Chain with `GRID_WEI` 5 × 10^15 and recorded it.
- Benchmarks pass it (`benchmarking/benchmark-hardhat.cjs`); `benchmarking/privacy-eval/workload.cjs` passes 0, since the
  model's totals are not on a grid there.

### 3. Cash-out unit and float rule

- `CASHOUT_POLICY.denominationUsd` = 1,000, the same public amount for every establishment.
- The amount that can be cashed out is the revenue, less what was already cashed out, less what the funding
  withdrawals of the accepted orders took from the pool (the collateral, which returns in the revenue note, the settlement
  fee and the gas allowance of the one-time addresses; `orderFunding.js totalFunded`) and did not bring back: since the
  review, what the one-time addresses deposit back into the pool (`gasReturn.js`, recorded once per note by
  `orderFunding.js recordReturn` under the per-deployment key `gasReturned`) counts against the fundings
  (`orderFunding.js netFunded`). The money deposited to accept orders therefore stays in the pool, and what comes back
  can be cashed out. After "withdraw everything" (kept behind its warning) the net fundings so far are settled
  (`fundedBaseWei` in the ledger). The cash-out box explains the amount.

### 4. Worker minimums

The manager dApp offers the minimum reputation and the minimum number of deliveries only as three presets fixed in the
dApp, the same for every establishment (`utils/workerMinimums.js`): any worker (0, 0); 3.5 stars and 5 deliveries
(35, 5); 4.5 stars and 20 deliveries (45, 20). The free number fields are gone.

### Repository README

The deployment paragraph names `GRID_WEI`; the walk-through of the order names the rounded total, the check of the
establishment, the presets and the cash-out rule.

## Gas

`after/hardhat-*` against `before/hardhat-*` (`benchmarking/benchmark-hardhat.cjs`, 10 cycles; the scripts before the
change are kept in `before/scripts/`); mean of iterations 2 to 10 (iteration 1 in parentheses):

| | Before | After | Difference |
|---|---:|---:|---:|
| `makeOrder` | 1,191,148 (1,208,248) | 1,054,362 (1,071,462) | -136,786 |
| `addInformation` | 60,020 | 70,130 | +10,110 |
| Cycle on chain | 3,974,904 (4,011,510) | 3,848,189 (3,884,764) | -126,715 |
| Chain deployment (with the Order implementation) | 4,426,095 | 4,494,922 | +68,827 |

- The benchmark's order is one item with the pickup secret; before, its strings were 612 + 508 and 492 + 177 characters.
- Every other call of the cycle and every ending of TABLE I (with and without a payment commitment) changed by +22 or +44
  gas (one row +61 without and +32 with a commitment). This is most likely the function dispatch of Chain, which has one
  more public function; it was not isolated.
- The grid check alone (`test/orderGrid.test.js`, fresh deployments, the same calldata): `makeOrder` 351,458 / 334,358 gas
  on the build before (first / second order), 351,517 / 334,417 with `GRID_WEI` = 0, 351,615 / 334,515 with 5 × 10^15:
  +157 with the check, +59 without it.
- By order size (`sealed-length-gas.json`, the establishment's main account, no stipend, 24 cases): before, `makeOrder`
  1,201,829 to 3,776,291 gas (1 to 12 items) and `addInformation` 59,874 to 93,990; now 1,019,327 to 1,019,339 and
  70,130 in every case. The 12 gas of spread in `makeOrder` come from the total argument (10 USD per item), not from the
  strings. The first order of the deployment paid 17,100 gas more (the first write of the order counter).
- Endings of `benchmarking/settlement-fee-endings.cjs` (NOTE_GAS 670,000, base fee 1 gwei, no tip; `endings/` now,
  `endings-before/` the same script with `FEE_KIND=precm`, the contracts before this work): every one of the 28 endings
  costs +22 gas (12 endings) or +44 gas (16 endings) more, without and with a payment commitment; Chain's deployment
  4,426,107 -> 4,494,934 gas. The same script with the dApps' fee rule at a base fee of 0.01 gwei and a tip of 0.001 gwei
  ran on the current contracts only (`logs/endings-dapps-0.01-0.001.log`).

## Tests

All on the in-process network, each heavy run under `benchmarking/.bigrun.lock` (`logs/runall.log`):

| Run | Result |
|---|---|
| Full contract suite, run 1 (`logs/suite-run-1.log`) | 735 passing, 5 pending, 7 failing: all seven made orders with totals off the grid or read the Chain interface; adapted (below) |
| Full contract suite, run 2 (`logs/suite-run-2.log`) | 742 passing, 5 pending, 0 failing |
| Jest, customer dApp | 263 passing of 263 (19 suites) |
| Jest, manager dApp | 455 passing of 455 (35 suites) |
| Jest, worker dApp | 252 passing of 252 (21 suites) |
| Invariants, small, orders (20 × 150 steps, seed 20261127; `invariants/small-orders-20261127.json`) | no violation; 3,048 steps, 302 orders, 61 totals off the grid refused |
| Invariants, small, pool (2 × 40 steps, seed 20261127; `invariants/small-pool-20261127.json`) | no violation; 84 steps, 8 orders, 22 withdrawals |

Contract tests adapted after run 1, each with a dated comment: `exactValues`, `poolRefunds`, `poolRefundsStates`,
`review/abuse` (A6) and `helpers/noteTree.js` deploy Chain with `GRID_WEI` = 0, since they use totals of any number of
wei; `sharedAccounts` expects the grid's reason for an order without a payment and the self-order reason on a Chain
without the grid; `reputationAccess` lists the new constructor argument and `GRID_WEI()`.

New or changed tests, by file:

- Contracts: `test/orderGrid.test.js` (new, 5): the deploy scripts' default and their refusal on a public network,
  totals on and off the grid, the check on the total as sent before the stipend, `GRID_WEI` = 0, gas. The tests adapted to
  the four constructor arguments were already in place (`test/helpers/candidate.js`, `test/invariants/harness.js`, three
  others).
- Shared by the three dApps: `utils/sealedText.test.js` (one size for 1 item and 12, short and long addresses, ids 0, 9,
  10 and 99999; round trips; limits; the envelope for `eth_decrypt`; the readers of `pickupSeal.js`) and
  `utils/orderGrid.test.js` (rounding, ties, the mean shift over whole-price totals, acceptance at the bounds, the Chain's
  grid).
- Customer: `utils/basketOrder.test.js`; `lateRelease.test.js` (one length for both strings of both paths, decrypted with
  eth-sig-util; refusals); `Checkout.test.js` (rounded total and difference shown, rounded total sent, both item strings of
  one length for 1 and 12 items and read back with the establishment's key, refusals before the wallet is asked, another
  grid on the Chain); `PastOrder.test.js` (fixed texts sent with and without the pickup secret, an address that does not
  fit).
- Manager: `utils/orderTotal.test.js`, `utils/workerMinimums.test.js`, `utils/cashout.test.js` (1,000 USD, the float rule,
  a 500-order simulation in which the pool never falls below the float less one funding, while with the rule before it
  falls below 0), `priceHint.test.js`, `Order.test.js` (acceptance at |R - T| = 2.50 USD and refusal at 2.51 USD both ways,
  own prices, the refusals, the preset sent), `OrderOneTime.test.js` and `PoolCashout.test.js` adapted.
- Worker: `PastOrder.test.js` (fixed texts with the pickup key and without it, names from the menu).
- `benchmarking/late-release.cjs` reads the dApps' `sealedText.js` and checks it (8 checks, including one length for every
  string and the round trips).

## Not done, not checked

- Nothing ran in a browser or against MetaMask: `eth_decrypt` of the rebuilt envelope is tested with eth-sig-util's
  `decrypt`, which MetaMask uses.
- The API was not changed: it neither checks nor serves the grid.
- The privacy harness was not run; the figures of `countermeasures-2026-11-26` were not measured again.
- No gas was measured on a public network; the gas above is the in-process schedule.
- The manager dApp of this version refuses orders in the earlier format (their items cannot be priced from the menu), and
  the customer dApp cannot seal for the worker the items of such an order; both say so.

## After the review

The review (`review/`) was applied on 2026-11-26 (`apply/`, with `apply/PROGRESS.md`). Changes:

1. Float rule (`manager-frontend/src/utils/orderFunding.js`, `gasReturn.js`, `cashout.js`, `components/PoolCashout`): what
   the one-time addresses deposit back into the pool is recorded once per note (`recordReturn`, key `gasReturned`) and
   counted against the fundings (`netFunded` = `totalFunded` - `totalReturned`). `getCashoutState` passes the net, and
   "withdraw everything" settles the net. The net may be below 0 (what is left of the customers' stipends); the cashable
   amount stays between 0 and what the pool holds.
2. The establishment's check (`manager-frontend/src/utils/orderTotal.js checkOrderTotal`) refuses a total R that is not
   a positive multiple of 5 USD before it compares R with T, also on a Chain deployed with `GRID_WEI` 0 or a finer grid.
3. One form for both paths of `addInformation` (`pickupSeal.js` of the three dApps, identical; `lateRelease.js`; worker
   `Components/PastOrder`): without the pickup secret, the customer dApp seals the details as with it, with the public
   `OPEN_PICKUP_SECRET` (16 zero bytes). The first string is the same `W1` text (establishment and `s`), the second the
   same `dcs1:` details string. Only `s`, which is sealed for the worker's key, keeps the details from others; the worker
   dApp tries the public key first and opens them at once (the key is not kept as the order's pickup key). The `A1` text
   is still read. The worker can still read the address before pickup on this path, as before, and the customer is
   still asked first.
4. Tests for establishment id 0 in the customer and worker order pages.
5. The customer's order page names the lines from the basket's names kept with the order at checkout
   (`basketOrder.js basketItemNames`, in the record of `saveOrderRestaurantInfo` and of the pending order) and asks the
   API for the menu only when they do not name every line.
6. The folder of the previous job was renamed to `../contract-changes-2026-11-26/`; the links in the repository
   README, in a comment of `contracts/Order.sol`, in `../settlement-fee-exact-2026-11-10.md`, in that folder's own scripts
   and in this folder were updated. Recorded logs (`../contract-changes-2026-11-26/before/benchmark-run.log`,
   `review/PROGRESS.md`, `review/git-status-start.txt`) and the build before (`test/reference/precm`, hashed in
   `contracts-before.sha256`) keep the earlier name.

Also changed with item 3: `benchmarking/late-release.cjs` (`sealForWorkerKeyOnly` and `openForWorkerKeyOnly` take the
order and the worker; 10 checks, including the same lengths on both paths and the public secret read from the dApps'
`pickupSeal.js`) and `benchmarking/benchmark-hardhat.cjs` (its variant without the late release sends these strings).

### Results after the review

All on the in-process network, heavy runs under the lock (`apply/run.sh`, `apply/logs/run.log`):

| Run | Result |
|---|---|
| Full contract suite (`apply/logs/suite.log`) | 742 passing, 5 pending, 0 failing (9:57, 8.0 GB peak) |
| Jest, customer dApp | 269 passing of 269 (19 suites) |
| Jest, manager dApp | 466 passing of 466 (35 suites) |
| Jest, worker dApp | 257 passing of 257 (21 suites) |
| Invariants, small, orders, seed 20261127 | no violation; 3,048 steps, 302 orders, 61 totals off the grid refused (as before) |
| Invariants, small, orders, seed 20261203 | no violation; 3,062 steps, 302 orders, 67 totals off the grid refused |
| Invariants, small, pool, seeds 20261127 / 20261203 | no violation; 84 / 87 steps, 22 / 16 withdrawals |
| Mutations (`apply/logs/mutations.jsonl`) | 7 of 7 make a test fail: the two id-0 checks, the returns not recorded, the gross fundings, the grid multiple dropped, the public key not tried, the kept names not used |
| `benchmarking/late-release.cjs` | 10 checks passed |

Cycle benchmark (`apply/after/`, against `after/`, 10 cycles; every gas figure compared in `apply/compare-benchmark.txt`):
`makeOrder` 1,054,362 -> 1,054,359.3 (mean of iterations 2 to 10), `addInformation` 70,130 -> 70,130, cycle on chain
3,848,189 -> 3,848,185. The differences, here and elsewhere in the file, are of 12 to 48 gas in single iterations and
follow the zero bytes of random calldata (proofs, keys, addresses). The variant without the late release now sends
the strings of the other path: `addInformation` 72,356 -> 70,130 gas, lengths 721 + 453 -> 147 + 940 characters; its
cycle 3,850,416 -> 3,848,172. Storage's deployment 489,610 -> 489,598 gas (-12): Storage compiles `Order.sol`, whose
comment changed (item 6), and with it the metadata hash in the bytecode. Chain's deployment is unchanged (4,494,922).

Endings (`apply/endings/`, NOTE_GAS 670,000, 1 gwei, against `endings/settlement-fee-endings-2026-11-26T21-29-14-153Z`,
`apply/compare-endings.txt`): 905 figures the same, 1 different (Storage's deployment, -12).

Float rule (`apply/float-sim-dapp.cjs`, a copy of `review/float-sim.cjs` with a rule "dapp" that feeds the dApp's own
`recordFunding` and `recordReturn` and passes `netFunded()`; its gas figures include the review's ESTIMATES): in the 9
runs of 1,000 orders with a deposit of 5 fundings it gives exactly the review's "float-net" variant: 0 further deposits,
nothing beyond the deposits left uncashable, 117 to 196 notes left at 0.5 to 3 gwei and at 1 gwei, lowest margin
before a funding 4.83 to 30.56 USD. Two runs differ from the rule before the review: with a deposit of only 2
fundings and up to 5 open orders (seed 5) the pool needed 3 further deposits (0 before, when the returned gas money stayed
in the pool as a buffer); at 0.01 gwei, 692 to 917 small gas-return notes are left unspent (32 to 46 USD in all; a
withdrawal of everything is estimated at 8 to 21 USD of gas at the final price).

Not applied or not checked after the review:
- The API was not changed: it does not check or serve the grid.
- The planner does not merge small notes: at low gas prices the small gas-return notes stay in the pool (above).
- The checkout text on the rounded total was not changed (the review's note that the delivery fee and the zone remain
  public in `makeOrder`).
- Nothing ran in a browser or against MetaMask; no public network; the privacy harness was not run.

## Files of this folder

- `before/`, `after/`: the cycle benchmark (`benchmarking/benchmark-hardhat.cjs`) before and after; `before/scripts/`
  the benchmark scripts before the change.
- `sealed-length-gas.json`: `benchmarking/sealed-length-gas.cjs` (new), gas and lengths by order size and encoding.
- `endings/`, `endings-before/`: `benchmarking/settlement-fee-endings.cjs`, which now takes `FEE_KIND` (the build measured
  as "fee", default `./contracts`).
- `invariants/`: the summaries of the two small campaigns.
- `logs/`: every run (`runall.log` lists them with their exit codes; `orderGrid-test.log` the gas lines of the grid test).
- `review/`: the review of this work; `apply/`: the review applied (scripts, logs, benchmark, endings, invariants, float simulation).
