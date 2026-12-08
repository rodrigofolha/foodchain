# Contract and dApp changes of 2026-11-26 (branch gas-settlement, uncommitted)

Working copy `/home/rfolha/workspace/foodchain-gas`, on top of the uncommitted rule B work (PoseidonT3 hasher and
the settlement fee). Everything ran on the in-process Hardhat network (Hardhat 2.28.6, hardfork osaka, chainId
31337, solc 0.8.20, 200 runs, paris). Nothing was sent to a public network, nothing was committed, and no
`config.js` of a dApp was changed. The circuit, the zkey, `MergeWithdrawVerifier.sol` and the handover digest are
unchanged.

The contracts as they were before this work are kept in `test/reference/ruleb/` (git-ignored); their hashes are in
`contracts-before.sha256`. Every comparison "before / now" below is between that build and `./contracts`.

## What changed

### 1. One fee rule for the three dApps

The customer and worker dApps send their transactions with explicit EIP-1559 fees, and the manager dApp sizes the
settlement fee S for those fees:

- `maxPriorityFeePerGas` = the node's `eth_maxPriorityFeePerGas`, at least 0.001 gwei;
- `maxFeePerGas` = 2 × the base fee of the latest block + that priority fee;
- S = NOTE_GAS × the higher of (3/2 × the gas price the acceptance pays at most) and (2 × the latest base fee +
  the same priority fee). The gas price the acceptance pays is the legacy gas price of the one-time address, or
  from the main wallet the `maxFeePerGas` of the rule, which the main wallet now sends too.

An ending sent by the customer or worker dApp then pays at most 2 × base fee + tip per gas at the base fee of the
acceptance, which S covers. The order's payment for the note is cut by S when the ending's gas price exceeds what S
covers: when the base fee more than doubles before the ending, and also when the node's suggested tip rises by more
than the room the base fee leaves (with the base fee unchanged, by more than the base fee), which is likely on test
networks whose base fee is far below their tips (measured in `test/feeRules.test.js`, see "After the review" below).
Before, the customer dApp used web3's own 2.5 gwei tip while S was sized from the legacy
gas price.

- `customer-frontend/src/utils/txFees.js`, `deliveryman-frontend/src/utils/txFees.js`,
  `manager-frontend/src/utils/txFees.js` (the same rule in each; the worker's also has `sendWithFees`, because its
  web3 1.3 adds a legacy gas price to every transaction it sends itself, so the worker dApp gives the transaction to
  the wallet directly and waits for the receipt).
- The customer dApp uses the rule for every transaction (announcement, order, address, cancellation, rating, claim);
  the worker dApp for the commitment, the leaving, the delivery and the claim. The estimate is made with the same
  fees, so it includes the order's payment for the note.
- `manager-frontend/src/utils/orderFunding.js`: `settlementFee(noteGas, gasPrice, baseFee, suggestedTip)`,
  `walletFees(latestBlock, legacyGasPrice, suggestedTip)`, `walletSettlementFee(noteGas, fees)`; `Order/index.js`
  reads the base fee and the tip for both paths.
- `scripts/settlement_fee.js` mirrors the rule (`dappFees`, `settlementFeeFor` with base fee and tip).

### 2. A payout that the payee's account does not take is kept for the payee

`Order._push` sends every payout of an ending with 20,000 gas (`PAYOUT_GAS`) and does not revert: if the payee's
account does not take it, the amount is kept in the order for the payee (`creditOf`, event `PaymentCredited`). This
covers the customer, the establishment's transfer, the first and the second worker, the sender's payment for the
note and every return of S to the establishment's address. The payee claims with
`Chain.claimPayment(order, to)` (`Order.claimPayment`), to its own address or to one it names; the balance is
cleared before the transfer, a flag stops any other claim on the order while the transfer runs, and a transfer that
fails reverts the claim and keeps the balance.

- **The limit.** An ordinary account uses none of the 20,000 gas. Measured receive paths (`test/payouts.test.js`):
  a Safe-like proxy (singleton read, delegate call, `SafeReceived` event) 6,278 gas, an ERC-1967 proxy with an empty
  receive 4,821, an account with EIP-7702 code running either the same. A receiver that spends all it is given costs
  the sender of the ending +48,967 gas (the 20,000, the first write of its credit and the event), against an ordinary
  account (`test/payouts.test.js`, after the review; +48,722 before it). The sender is not paid back for it; that is
  the price of payouts that never block an ending, and the returns to the establishment's address get the same
  20,000 (see "After the review").
- **The gas the sender gives.** `_push` reads the gas left before its call. If that was too little for the account to
  be given all of PAYOUT_GAS (64/63 of it, plus 36,600 for the call itself and 100 for the steps around it), a failed
  payout reverts the ending instead of crediting it ("Not enough gas for the payouts"), so a sender cannot make a
  payout fail by its gas limit, whatever the account does with its gas. (The first version tested the gas left
  after the call, which missed an account that reverts at once and gives its gas back; changed after the review.)
  Swept over 43 gas limits around the estimate for a customer whose account runs a Safe-like proxy: 40 reverted, 3
  paid it directly, none kept the payout; and over 5,385 gas limits each for an account that reverts at once below
  21,500 or 22,000 gas, with its credit slot in the access list: none kept the payout.
- **The pool's withdrawal is unchanged.** Its recipient is part of the proof and chosen by the owner of the notes; a
  recipient that refuses stops only that owner's own withdrawal, which spends nothing and can be proved again to
  another address (tested with real proofs). No other party waits on it.
- **The dApps.** Each dApp reads `creditOf` for its account in an ended order and offers a claim ("Claim my payment";
  the manager claims to the one-time address itself, so the order is not linked to the main wallet). The customer
  and worker dApps take an optional other address to claim to, for an account that does not take ether.
  `*/src/utils/orderCredit.js` carries the two ABI fragments, so this works with any `config.js`.

### 3. Explicit acceptance state, and one account in two roles

`Util.payment` reads the order's own `accepted` flag (set by `acceptOrder`, kept in the slot of `step`) instead of
`payment[restaurant]`. The address-keyed ledger `payment` is gone; `getPayment()` returns what the order holds from
the customer and the establishment until it ends, and zeros after.

Every combination of two roles in one account:

| Combination | Outcome | Where |
|---|---|---|
| customer and establishment | refused: "The customer cannot be the establishment of its order" (named, or as the one-time address) | `Chain.makeOrder` |
| customer and a worker (first or second) | refused: "The customer and the establishment cannot be the worker of their order" | `Order.confirmIntention` |
| establishment and a worker (first or second) | refused, same reason | `Order.confirmIntention` |
| the two workers (a worker who left, by its withdrawal or a replacement, commits again) | accepted; every ending pays the amounts of the table | — |

The reasons are in the code: one account as customer and establishment would see only the customer's view of the
order (without the amount of the establishment's note) and rate only as the customer; as its own worker it would
confirm its own delivery or pickup and rate itself.

### 4. A gas stipend needs a one-time address

`Chain.makeOrder` refuses a stipend without a one-time address ("A gas stipend needs a one-time address").

### 5. The value sent must match

One rule for every payable entry point: the exact value, any other is refused before anything moves.
`makeOrder` takes the price and the fee ("The value sent must match the price and the fee"); `prepareOrder` the
collateral ("The value sent must match the collateral"), or with a payment commitment the collateral and S ≥
NOTE_GAS × the gas price (all of S is paid out by the ending). `Order.initialize` checks the same. No other function
of Chain, Order, Storage, GlobalReputation or StealthAnnouncer is payable, and none takes plain ether
(`test/exactValues.test.js`, 33 functions).

### 6. Minor points of the review of rule B

- **A binding cap.** When the payment reaches the cap, the sender is paid the cap less one wei and the wei goes
  back to the establishment's address, so the return transfer is always made. Swept over S = (the payment without a
  binding cap) − d gas: now the sender's net gas less the ending without a commitment is +7 at d = 0 and d + 80 for
  d from 1,000 to 20,000; before it was −8,646 at d = 1,000 (`test/feeRules.test.js`).
- **`noteGasOf`** returns 0 when the Chain at the address does not answer `NOTE_GAS` (an ABI newer than the
  deployment); a Chain that requires a fee then refuses the acceptance before anything moves.
- **The texts** of the customer and worker dApps say that the payment is at most the fee.
- **REIMBURSEMENT_GAS** 7,460 → 7,493: the payouts of `_push` cost 33 gas more in the measured part; 7,408 after the
  review, when `_push` read the gas before its call and stopped copying return data
  (`test/reimbursementGas.test.js` checks it).

Left as they are, with why:

- The unused part of the cap goes to the establishment's address, not into the note: the note's amount is in its
  leaf and must be fixed before the insertion.
- The tip counts in the payment (tx.gasprice): a sender that produces the block can draw S up to the cap. Using the
  base fee only would leave every sender's tip unpaid. The cap bounds it.
- REIMBURSEMENT_GAS is calibrated on this schedule; NOTE_GAS must be measured on the target network.
- `customer-frontend/src/utils/stealth.js announceStealthAddress` has no web3 instance and keeps the wallet's fees;
  Checkout sends the announcement itself, with the rule. The manager's one-time address sends its own other
  transactions at the legacy gas price, as before.

## Behaviour that changed besides the above

- **A delivery fee of 0.** An accepted order with a delivery fee of 0 used to look not accepted (its deposit was 0),
  so the customer's cancellation in PREPARATION refunded everything. It now pays the establishment the price, as the
  table says for an accepted order. The authors have to confirm this change; it is pinned in
  `test/sharedAccounts.test.js` ("a delivery fee of 0").
- The return of S to the establishment's address gets 20,000 gas, not 2,300.
- A payee contract gets 20,000 gas, too little to call back into the order or to deposit into the pool from inside
  its payment; the order of the payouts can no longer be observed from a payee's code.

## Tests

New contract tests (all in `test/`, git-ignored):

| File | Passing | What it checks |
|---|---:|---|
| `sharedAccounts.test.js` | 73 | Every ending (20 with one worker, 22 with two) with four distinct accounts and with the two workers in one account, without and with a commitment, against the payout table (`test/helpers/endings.js`, written from the documentation); the refusals of the other combinations |
| `payouts.test.js` | 16 | Every payout kept when refused (7702 accounts and a contract party), claims, a claim entered again, the receive paths, the gas bound, the 63/64 sweep, the pool's withdrawal |
| `exactValues.test.js` | 7 | Every payable entry point, the stipend without an address, 33 non-payable functions with value |
| `feeRules.test.js` | 6 | The dApps' rules at base fees 0.01, 0.3, 0.7, 1 and 5 gwei and tips 0.001 to 2.5 gwei, accepted from the one-time address and from the main wallet, ended at the same base fee and at twice it: the customer's cancellation and the worker's delivery within 100 gas of the ending without a commitment (160 pairs); the earlier fees for the record (+286,210 / +283,795 gas at base 0.7, accepted at 1 gwei); the binding cap |

Sixteen existing test files in `test/` (git-ignored) encoded the earlier rules and were changed to the new ones; each
change is commented with the date.

Runs of the whole suite (`hardhat test`):

- run 1, before the existing tests were changed: 628 passing, 5 pending, 89 failing (`logs/suite-run-1.log`);
- run 2: 723 passing, 5 pending, 1 failing (`logs/suite-run-2.log`, 15 min 32 s, peak 8.6 GiB): the count of
  trials of `poolRefundsStates` after one variant was removed (4,218, 777 notes, 178 transfers); the count was then
  changed;
- run 3, after that: **724 passing, 5 pending, 0 failing** (`logs/suite-run-3.log`, 12 min 16 s, peak 8.6 GiB). The
  5 pending are the ones of the assurance report (`deliveryCode.test.js` and one test in `test/review/`).

Jest (`logs/jest-*.log`), after all changes: customer dApp 16 suites, 217 tests; worker dApp 19 suites, 216 tests;
manager dApp 31 suites, 400 tests; all passing. New: `utils/txFees.test.js` and `utils/orderCredit.test.js` in each
dApp (the fee rule at the five base fees, the floor, the node's answer in each form, the worker's direct send and its
receipt; reading and claiming a kept payout), the claim action in the customer's `PastOrder.test.js`, the main-wallet
fee and the floor in the manager's `Order.test.js`, the rule and the tolerant `noteGasOf` in `orderFunding.test.js`.
The claim action of the worker and manager cards had no component test; added after the review.

## Invariant tests

`test/invariants/` (git-ignored): `harness.js`, `invariants.test.js`, `signature-forms.test.js`, ported from
`benchmarking/results/assurance-2026-11-24/tests/` and adapted to this branch. Changes:

- Chain is deployed with NOTE_GAS 670,000; every step is a legacy transaction at a gas price the generator chooses
  (1, 1.5, 2, 5 or 20 gwei), so the cap binds in some endings; S is the dApps' rule, the floor, a larger one, or
  below the floor (refused).
- **I3 checks the amount of each party in each ending**: the payout table by ending, number of workers committed now
  and acceptance (`paymentTable` in the harness), the note (amount + S − cap), the sender's payment r ≤ cap − 1 (a whole
  number of gas, between 500,000 gas and NOTE_GAS, or cap − 1), the rest of the cap or S to the establishment's
  address, and which amounts are transferred or kept, by what each account does with ether. After the ending the
  order holds exactly what it keeps, and only a claim moves it.
- The generator adds: orders in which one account would have two roles (refused at makeOrder or confirmIntention),
  stipends without a one-time address and wrong values (refused), the last four actors as accounts with EIP-7702
  code that refuse ether, spend all their gas, need more than 20,000 gas, or run a Safe-like proxy (and a step that
  changes it), claims (to itself, to another account, to a new address, to the zero address, to an account that takes
  no ether), and at the end of a sequence every kept balance is claimed and every order must hold 0.

Campaigns (`invariants/*.json`, logs in `logs/inv-*.log`); no violation in any:

| Profile | Seed | Sequences × steps | Steps made | Accepted | Refused | Orders | Valid withdrawals | Endings with a note (sender paid / cap bound) | Payouts kept | Claims accepted / refused | Refused: two roles / stipend without an address / wrong value | Same worker twice | Time (s) |
|---|---|---|---:|---:|---:|---:|---:|---|---:|---|---|---:|---:|
| orders | 20261127 | 20 × 150 | 3,057 | 1,462 | 1,595 | 310 | 0 | 148 (89 / 15) | 100 | 100 / 93 | 70 / 9 / 67 | 1 | 77 |
| pool | 20261127 | 2 × 40 | 88 | 51 | 37 | 8 | 16 | 3 (3 / 0) | 2 | 2 / 2 | 1 / 0 / 3 | 0 | 44 |
| orders | 20261124 | 250 × 150 | 38,244 | 18,190 | 20,054 | 3,855 | 0 | 1,756 (1,012 / 186) | 1,180 | 1,180 / 1,395 | 838 / 94 / 1,211 | 32 | 942 |
| orders | 20261125 | 250 × 150 | 38,185 | 18,047 | 20,138 | 3,868 | 0 | 1,753 (944 / 209) | 1,110 | 1,110 / 1,365 | 827 / 90 / 1,144 | 31 | 696 |
| orders | 20261126 | 250 × 150 | 38,207 | 18,274 | 19,933 | 3,886 | 0 | 1,716 (946 / 179) | 1,186 | 1,186 / 1,419 | 778 / 97 / 1,151 | 29 | 640 |
| pool | 20261124 | 12 × 100 | 1,283 | 773 | 510 | 88 | 283 | 55 (31 / 2) | 22 | 22 / 17 | 16 / 3 / 26 | 1 | 476 |
| pool | 20261125 | 12 × 100 | 1,280 | 784 | 496 | 89 | 301 | 60 (40 / 5) | 21 | 21 / 22 | 22 / 2 / 42 | 0 | 480 |
| pool | 20261126 | 12 × 100 | 1,302 | 806 | 496 | 101 | 266 | 57 (33 / 8) | 39 | 39 / 28 | 17 / 2 / 40 | 1 | 500 |

"Endings with a note" that are neither "sender paid" nor "cap bound" were sent by the establishment's address,
which gets the whole cap. Claims include the closing claims of each sequence, after which every order held 0. The
4 × 80 default run and the signature-form test also ran in suite runs 2 and 3. Peak memory of one orders campaign:
8.5 GiB. Two smaller runs of seed 20261124 (3 × 60 and 20 × 150) were made while the harness was written and were
not saved; they found no violation.

Not run: the seeded faults and the Echidna harness of the assurance work were not ported.

## Gas

All from runs on the in-process network; the cycle at the network's own prices (about 1 gwei).

Cycle (`benchmarking/benchmark-hardhat.cjs`, 10 cycles, mean of cycles 2 to 10; before =
`benchmarking/benchmark-hardhat-ruleb.cjs` on `test/reference/ruleb`):

| Call | Before | Now | Change |
|---|---:|---:|---:|
| stealthAnnounce | 26,242 | 26,240 | −2 |
| makeOrder | 1,213,268 | 1,191,140 | −22,128 |
| poolDeposit | 576,722 | 576,718 | −4 |
| poolWithdraw | 853,380 | 853,374 | −6 |
| prepareOrder | 138,065 | 115,710 | −22,355 |
| confirmIntention | 230,245 | 230,581 | +336 |
| addInformation | 60,108 | 60,020 | −88 |
| pickupOrder | 68,776 | 68,776 | 0 |
| deliveryOrder | 739,510 | 736,604 | −2,906 |
| rateOrder_client | 57,957 | 58,002 | +45 |
| rateOrder_restaurant | 57,932 | 57,977 | +45 |
| Full cycle | 4,022,205 | 3,975,142 | −47,063 (−1.17 %) |
| Cycle without the pool deposit | 3,445,483 | 3,398,424 | −47,059 |

The paper's cycle is 4,833,322 gas; rule B with the hasher was measured at 4,022,217 on 2026-11-11 and 4,022,205
here. makeOrder and prepareOrder each write one storage slot less (the ledger `payment`); confirmIntention reads the
customer and the establishment for the new check. The worker's net gas for deliveryOrder (less its payment for the
note) is 140,268–140,297 before and 137,329–137,358 now. Per party in the later cycles: customer 1,357,575 →
1,335,402; worker 370,532 → 367,929; establishment (with the worker's payment for the note) 2,294,098 → 2,271,811.
Chain's deployment 4,236,843 → 4,433,663 gas; the privacy deployment 14,623,818 → 14,824,975. Order's runtime code
13,512 → 13,929 bytes, Chain's 5,676 → 6,171 (limit 24,576).

Every ending (`benchmarking/settlement-fee-endings.cjs`, one order with and one without a commitment per ending, the
four builds from one snapshot; `endings/`):

- At 1 gwei with no tip (the setup of 2026-11-11): the sender's net gas less the ending without a commitment is −5 /
  +7 (median) / +19 over the 18 endings that pay a sender for the note, before and now, after REIMBURSEMENT_GAS was
  set to 7,493.
- At the dApps' rule, base fee / tip 0.01/0.001, 0.3/0.1, 0.7/0.3, 1/1 and 5/2.5 gwei: the same −5 / +7 / +19 in all
  five runs, before and now (the dApps' rule is applied to both builds; the contracts did not change what an
  ending pays for the note).
- Endings without a commitment cost 647 to 4,964 gas less now (no clearing of the ledger), and 2,424 less in ORDERED (benchmark Table I: 102,148 → 99,724 for the customer's cancellation): e.g. the PREPARATION
  timeout 95,378 → 94,725, the delivery 140,273 → 137,334, the establishment's cancellation in WAITING 103,508 → 98,544.
- The first worker's withdrawal in WAITING, which reopens the order, is unchanged (91,977 in the endings script).

## Static analysis

Slither (from `~/.cargo/bin`, solc 0.8.20, high and medium impact only) on a copy of `Chain.sol` with its imports:
13 results before, 17 now (`slither-before.txt`, `slither-after.txt`; kept on this machine only, see `.gitignore`). The four more are reentrancy reports on the
new code: the write of a credit after a payout call that failed (a call that failed undoes everything its callee
did, and a later read of the credit is a fresh read of storage), and the reset of the claim's guard after its
transfer (the guard itself). Not triaged further.

## After the review (2026-11-26, second pass)

An independent review of the changes above found that the guarantee on the sender's gas limit did not hold in one
case, that the dApps' fee rule was not tested where it is used, and a few smaller points. What was applied, and
what was not:

| Point of the review | Applied | Where |
|---|---|---|
| A payee that reverts at once when given less gas than it needs could have a payout kept for it by a sender that chose a gas limit just below the one that pays it (with the credit slot in the access list): the rule tested the gas left after the call | Yes. `_push` reads the gas left before its call and, if a payout fails, reverts the ending when that was below PAYOUT_GAS_LEFT = 20,000 × 64/63 + 36,600 + 100 (the most a call costs before it passes gas on, a cold new account with value, and the steps between). The call is made in assembly and copies no return data | `contracts/Order.sol` |
| No test of the dApps' fees on the transactions they exist for | Yes: the customer's cancellation, Checkout's announcement and makeOrder, the worker's delivery, leaving and commitment are checked for maxFeePerGas = 2 × base + tip, the tip, no gas price, and an estimate made with the same fees | `customer-frontend/src/Components/PastOrder/PastOrder.test.js`, `customer-frontend/src/Pages/Checkout/Checkout.test.js`, `deliveryman-frontend/src/Components/PastOrder/PastOrder.test.js`, `deliveryman-frontend/src/Components/OrderItem/OrderItem.test.js` |
| The results folder named older test files and carried raw logs | Yes: the list is a count; raw logs, the review's folder and Slither's reports are listed in this folder's `.gitignore` | this README, `PROGRESS.md`, `.gitignore` |
| The comments said the payment for the note is cut only when the base fee more than doubles | Yes: they also name a rise of the suggested tip. The rule for S was not changed (a larger S for tip rises is a choice for the authors); a test records the effect | `*/src/utils/txFees.js`, `manager-frontend/src/utils/orderFunding.js`, `test/feeRules.test.js` |
| No test of the REIMBURSEMENT_GAS calibration | Yes: `test/reimbursementGas.test.js` runs the 18 endings that pay a sender for the note at 1 gwei and requires the median of "net less without" in 0..15 and every value in −15..30 | `test/reimbursementGas.test.js`, `benchmarking/settlement-fee-endings.cjs` (exports `runBuild`) |
| The claim's flag and the two value checks had no test of their own | Kept, with comments that say what each one adds, and tests: an address paid by a claim that claims its own balance in the same order from inside that payment is refused; Chain refuses a wrong value within 60,000 gas (before the order is created); `Order.initialize` refuses a wrong value from its Chain (an implementation whose Chain is a test account, behind a proxy) | `contracts/Order.sol`, `contracts/Chain.sol`, `test/payouts.test.js`, `test/exactValues.test.js` |
| The customer and worker dApps claimed to the connected account only | Yes: an optional other address, with a note that says why; the worker's and the manager's claim actions now have component tests | `*/src/utils/orderCredit.js` (`claimDestination`, `CLAIM_TO_NOTE`), the two `PastOrder` cards, `manager-frontend/src/components/Order/OrderOneTime.test.js` |
| A replaced worker can commit again as the second worker | No: a rule of the protocol for the authors to decide; behaviour unchanged | — |
| A payee that spends its gas costs the sender up to about 49,000 gas, not paid back; the returns to the establishment's address get 20,000 | Documented, not changed: it is the price of payouts that never block an ending. Giving those returns only 2,300 gas would cap it lower for an establishment with code, at the cost of crediting a contract establishment's returns; left to the authors. With no return data copied, a payee cannot add to it by returning data | this README |
| A delivery fee of 0 changes the customer's cancellation in PREPARATION | Pinned by a test; the authors have to confirm it | `test/sharedAccounts.test.js` |
| Hardhat's estimate of an EIP-1559 call sees a gas price of the tip only | A note at `at()` | `test/helpers/endings.js` |

### Checks that the new tests detect the changes they protect

Each change was undone or weakened alone, the tests written for it run, and the file restored byte for byte
(`apply/mutations/`, with the review's `mutate.py`):

- Contracts (`apply/mutations/results.jsonl`), all detected: the claim's flag removed; Chain's value check removed;
  the order's check relaxed to ≥; the fee-0 reading (`accepted && deliveryPrice > 0`); the pre-call gas check
  removed; PAYOUT_GAS_LEFT without the cost of the call; the payout call given all the gas; REIMBURSEMENT_GAS
  +20, −20 and back to 7,493.
- The new sweep with the access list failed on the code before the fix (8 gas limits kept the payout,
  `apply/logs/starve-before-fix.log`) and passes after it (0 kept over 5,385 limits for each of two payees).
- dApps (`apply/mutations/dapp-results.jsonl`), all detected: the six the review found undetected (the manager's and
  the worker's claim calls removed; the customer's cancellation and Checkout's makeOrder without the fees; the
  worker's delivery and commitment sent by web3 without the fees), and three more (the worker's leaving sent by
  web3; the customer's and the worker's claim to the account whatever address is entered).

### Gas after the review

All on the in-process network, same setup as above (`apply/endings/`, `apply/after/`).

- `_push` costs less: endings without a commitment cost 170 gas less than before the review (e.g. the PREPARATION
  timeout 94,725 → 94,555, the delivery 137,334 → 137,164), endings with a note 170 to 255 gas less (the delivery
  730,937 → 730,682). REIMBURSEMENT_GAS 7,493 → 7,408, so what a sender is paid for the note is 85 gas less
  (591,520 → 591,435 at the cheapest ending), and the sender's net gas less the same ending without a commitment
  is again −5 / +7 (median) / +19 over the 18 endings, at 1 gwei and in each of the five runs at the dApps' rule
  (base fee / tip 0.01/0.001, 0.3/0.1, 0.7/0.3, 1/1, 5/2.5 gwei).
- A payee that spends all its gas: +48,967 gas for the sender (+48,722 before the review). A payee that fails with
  48 KiB of return data: +35,913 now; with the high-level call, which copies the return data, it was +49,864 in the
  same test (`apply/logs/return-data-comparison.txt`).
- Cycle (10 cycles, mean of cycles 2 to 10): 3,974,902 gas (3,975,142 before the review, 4,022,205 for rule B
  before this work). deliveryOrder 736,604 → 736,349; the worker's net gas for it 137,159–137,188; the other calls
  within ±7 gas. First cycle 4,011,474. Chain's deployment 4,433,663 → 4,426,095; the privacy deployment
  14,824,975 → 14,817,407. Paths (run 2): leaving 2,893,008 → 2,892,753, replacement 2,891,443 → 2,891,176. ORDERED:
  the customer's cancellation 99,724 → 99,639, the establishment's refusal 102,539 → 102,454. Against baseline (a),
  893,072: 4.45.
- The tip rises between acceptance and ending, the base fee unchanged, accepted from the one-time address, the
  customer's cancellation (`test/feeRules.test.js`): base 0.01 gwei, tip 0.001 → 0.01: +19 gas; tip 0.001 → 0.1:
  +472,266; base 0.3, tip 0.1 → 1: +241,485; base 1, tip 1 → 2: +19.

### Tests after the review

- Whole contract suite: **737 passing, 5 pending, 0 failing** (`apply/logs/suite.log`, 10 min 27 s, peak 9.6 GiB).
  13 tests more than run 3: 4 in `payouts.test.js`, 2 in `exactValues.test.js`, 5 in `sharedAccounts.test.js`,
  1 in `feeRules.test.js`, 1 in the new `reimbursementGas.test.js`.
- Jest: customer dApp 221/221 (16 suites), worker dApp 223/223 (19), manager dApp 403/403 (31) (`apply/logs/jest-*.log`).
- Invariant campaigns (`apply/invariants/*.json`, `apply/campaign-table.md`), the small ones and the published size
  with the seeds of the first pass: no violation in any. Every count (steps, accepted and refused steps, orders,
  withdrawals, endings with a note, senders paid, binding caps, payouts kept, claims) is the same as in the first
  pass: the generator is deterministic and no step it makes is near the new gas rule, so these campaigns run the
  same sequences on the new code. Orders 3 × 250 × 150: 38,244 / 38,185 / 38,207 steps, 1,180 / 1,110 / 1,186 payouts
  kept and all claimed, 547–550 s each, peak 8.2–8.7 GB; pool 3 × 12 × 100: 283 / 301 / 266 valid withdrawals,
  391–432 s; orders 20 × 150 and pool 2 × 40 (seed 20261127): 3,057 and 88 steps.
- Slither on the same scratch copy and settings: 12 results (`apply/logs/slither-apply.txt`, local only). The five
  fewer than before are reentrancy reports on `_distributePayments` and `_reimburse`: Slither does not follow a
  call made in inline assembly, so their absence says nothing about the code.

## Not run, or not checked

- No public network; no other gas schedule. NOTE_GAS and REIMBURSEMENT_GAS stay calibrated on this one.
- The dApps were tested with Jest only; they were not run in a browser or against a wallet. Whether a given wallet
  accepts the dApps' EIP-1559 fields from web3 1.3 (`eth_sendTransaction` directly) was not checked.
- The receive paths of real Safe and smart-account deployments were not measured; the probes reproduce their code
  paths.
- The invariant model and the payout table of the tests were written in this work, from the documentation and the
  contracts; an error shared by them and the contracts would not be seen.
- The privacy model (`benchmarking/privacy-eval`) was not run.
- `test/reference/ruleb` holds the contracts before this work; the paper's tag build was run only in the endings
  script.
- After the review: the Echidna harness and the seeded faults of the assurance work were not ported or run; the
  invariant campaigns ran on the in-process network with the generator of the first pass; the review's own probes
  were run again (`review/probes/review.test.js` and `starve.test.js`: 128 passing, no payout kept by a gas limit,
  the largest extra gas of a party that spends all its gas 141,901, `apply/logs/review-probes.log`). PAYOUT_GAS_LEFT
  was checked against the payees of the tests; a call that costs more before it passes gas on than a cold new
  account with value was not considered. The fees the dApps send were checked with stand-ins of web3 and the wallet,
  not with a wallet.
