# Settlement fee, rule B: exact reimbursement for every sender

Measured on the in-process Hardhat network only: Hardhat 2.28.6, hardfork osaka, chainId 31337, block gas limit 60M, solc 0.8.20 (200 runs, paris), PoseidonT3 hasher. NOTE_GAS 670,000. Nothing was sent to a public network.

## Result

Any ending that inserts the establishment's note now costs its sender, whoever it is, what the same ending costs without a payment commitment. Over the 48 orders of the benchmark that pay a customer or a worker for the note, the sender's net gas is within −34 to +24 gas of the ending without a commitment (median +7). This includes the worker's own leaving.

The order pays for the note what the note used in that transaction. At the price of the measurement this is 591,487 to 618,982 gas on the leaves of a young tree, and 660,907 gas at the dearest leaf, 2^24 − 1.

The full cycle costs 18,254 gas more than before the fee (+0.46 %). The delivering worker's net gas falls from 721,889 gas for deliveryOrder to 140,287.

## The rule as implemented

- **Acceptance.** With a payment commitment, the establishment sends the settlement fee S with the collateral. acceptOrder requires S ≥ NOTE_GAS × tx.gasprice, the gas price of that transaction, tip included. The establishment's deposit (`payment[restaurant]`, `getPayment()[1]`) is the collateral alone; S is kept apart.
- **An ending with the note.**
  - The order measures with `gasleft()` the gas from the pool's checks to the end of the deposit (`_payEstablishment`). This covers `_poolTakes`, the write of `revenueNoteAmount` and `depositPayment`.
  - It pays the sender that gas plus REIMBURSEMENT_GAS (7,460, fixed) at tx.gasprice. The payment is at most the cap: S, or NOTE_GAS × tx.gasprice if less.
  - The note holds the establishment's amount and the rest of S beyond the cap. The establishment's address gets what the sender was not paid of the cap.
  - When the establishment's own address sends the ending, the whole cap goes to it.
  - The sender's payment is the last transfer, with no storage write after it.
- **Why the note cannot hold all the rest of S.** The note's amount is in its leaf, poseidon(commitment, amount), so it must be fixed before the insertion. The insertion's gas is known only after it. So the note holds S less the cap, and the unused part of the cap goes to the establishment's address. That transfer costs what the transfer to the establishment costs in the same ending without a commitment, which is why the sender's net gas comes out equal.
- **An ending without a note.** S goes back to the establishment's address: its own cancellation with a worker committed, an order with a delivery fee of 0, or a full tree (direct transfer with S).
- **Receivers that refuse.** If the sender does not take its payment, the payment goes to the establishment's address and the ending does not revert. Every return of S, or of part of it, to the establishment's address is sent with the 2,300 gas of a plain transfer and never reverts. What that address does not take stays in the order.
- **NOTE_GAS 0.** No fee is required and none is paid to a sender. Anything sent beyond the collateral goes into the note.
- **Manager dApp.** From the one-time address, S = NOTE_GAS × the legacy gas price that prepareOrder pays × 3/2. From the main wallet, S = NOTE_GAS × the maxFeePerGas that is sent (twice the base fee plus 2.5 gwei, web3's own setting).
- **Chain's constructor** refuses a NOTE_GAS above the block gas limit.

## Setup of the measurement

Every acceptance and every measured ending is mined in a block whose base fee is set to 1 gwei and is sent at 1 gwei with no tip. So S = 1,005,000 gas at that price and the cap is NOTE_GAS × the price, 670,000 gas. "Paid for the note" and "back to the establishment's address" are given in gas at that price.

Net gas = gas used − what the sender was paid for the note. When the establishment's one-time address sends an ending, what comes back to it of S is its own deposit, not a payment, so its net gas is the gas used.

Sources:
- `settlement-fee-exact-2026-11-10/hardhat-*-10it-2026-11-11T00-14-59-238Z.*`: benchmark-hardhat.cjs, rule B. 3 orders with a commitment and 1 without per ending, 10 cycles.
- `settlement-fee-exact-2026-11-10/before-fee/hardhat-*-10it-2026-11-11T00-24-57-503Z.*`: the same benchmark on the build before the fee (test/reference/nofee, NOTE_GAS 0).
- `settlement-fee-exact-2026-11-10/settlement-fee-endings-2026-11-11T00-12-55-367Z.*`: the three builds from one snapshot.

## Every ending

Median of 3 orders with a commitment; one order without. Workers have a record unless the row says otherwise.

| Ending | Sent by | Gas without a commitment | Gas with | Paid to the sender for the note | Back to the establishment's address | Net gas of the sender | Net less gas without |
|---|---|---:|---:|---:|---:|---:|---:|
| ORDERED, customer cancels | customer | 102,148 | 102,148 (no note) | - | - | 102,148 | - |
| ORDERED, establishment refuses | one-time address | 104,969 | 104,969 (no note) | - | - | 104,969 | - |
| PREPARATION, customer cancels | customer | 95,440 | 695,607 | 600,148 | 69,852 | 95,459 | +19 |
| PREPARATION, establishment cancels | one-time address | 95,754 | 688,562 | - | 670,000 | 688,562 | - |
| PREPARATION timeout | customer | 95,378 | 697,612 | 602,227 | 67,773 | 95,385 | +7 |
| reopened, customer cancels | customer | 97,679 | 697,831 | 600,145 | 69,855 | 97,686 | +7 |
| reopened, establishment cancels | one-time address | 97,981 | 690,786 | - | 670,000 | 690,786 | - |
| reopened, timeout | customer | 97,605 | 699,836 | 602,224 | 67,776 | 97,612 | +7 |
| WAITING, customer cancels | customer | 103,396 | 705,627 | 602,224 | 67,776 | 103,403 | +7 |
| WAITING, establishment cancels | one-time address | 103,508 | 110,571 (no note) | - | 1,005,000 (S) | 110,571 | - |
| WAITING timeout | customer | 137,568 | 737,378 | 599,803 | 70,197 | 137,575 | +7 |
| WAITING, second worker withdraws | worker | 143,834 | 743,644 | 599,803 | 70,197 | 143,841 | +7 |
| DISPATCHED, worker cancels (leaves after pickup) | worker | 142,076 | 735,649 | 593,566 | 76,434 | 142,083 | +7 |
| DISPATCHED timeout | customer | 138,052 | 733,704 | 595,645 | 74,355 | 138,059 | +7 |
| DISPATCHED, customer cancels | customer | 103,619 | 703,771 | 600,145 | 69,855 | 103,626 | +7 |
| DISPATCHED, establishment cancels | one-time address | 103,731 | 110,794 (no note) | - | 1,005,000 (S) | 110,794 | - |
| contested, against the customer | one-time address | 93,085 | 685,899 | - | 670,000 | 685,899 | - |
| contested, against the worker | one-time address | 132,209 | 722,614 | - | 670,000 | 722,614 | - |
| delivered | worker | 140,273 | 735,934 | 595,654 | 74,346 | 140,280 | +7 |
| WAITING timeout, worker without a record | customer | 154,668 | 752,387 | 597,724 | 72,276 | 154,675 | +7 |
| WAITING, second worker withdraws, worker without a record | worker | 160,934 | 758,665 | 597,724 | 72,276 | 160,941 | +7 |
| DISPATCHED, worker cancels, worker without a record | worker | 159,176 | 756,907 | 597,724 | 72,276 | 159,183 | +7 |
| DISPATCHED timeout, worker without a record | customer | 155,152 | 754,962 | 599,803 | 70,197 | 155,159 | +7 |
| contested, against the worker, worker without a record | one-time address | 149,321 | 737,635 | - | 670,000 | 737,635 | - |
| delivered, worker without a record | worker | 157,390 | 753,034 | 595,654 | 74,346 | 157,380 | −10 |

The differences of −34 to +24 gas come from the calldata of the two orders: their addresses and the delivery signature cost 12 gas more for each byte that is zero in one only. The test allows 100 gas.

When the one-time address sends an ending with the note, the whole cap of 670,000 gas comes back to it and the rest of S is in its note. Its net gas is the gas used, about 590,000 more than without a commitment: the establishment pays for its own note.

The endings without a commitment cost 302 gas more than before the fee (95,076 → 95,378 for the PREPARATION timeout), and 189 more in the establishment's own cancellation with a worker committed. With a commitment, that cancellation inserts no note; before the fee it made no transfer to the establishment, and now S goes back to its address, for 7,063 gas more than the same cancellation without a commitment.

## The payment follows the leaf

Two endings, with the tree installed in storage at each leaf (the rule of gas-study.cjs: noteFilledSubtrees[l] holds a value when 2^l ≤ index). NOTE_GAS was raised to 800,000 here, so that the cap does not bind.

| Leaf | PREPARATION timeout (the pool reached cold), paid for the note | Delivery, paid for the note | Net less gas without, timeout / delivery |
|---:|---:|---:|---:|
| 40 | 598,069 | 593,575 | +7 / +36 |
| 1,000 | 606,385 | 601,891 | +7 / −17 |
| 10^6 | 608,464 | 603,970 | +7 / +2 |
| 2^24 − 1 | 660,907 | 656,413 | +7 / −10 |
| 2^24 | 595,990 | 591,496 | +7 / +7 |
| 2^25 − 2 | 643,807 | 639,313 | +7 / +19 |
| 2^25 − 1, the last leaf | 640,837 | 636,343 | −5 / +24 |

- The delivery is paid 4,494 gas less than the timeout. The worker's record is written first, so the pool's account and the order's `reputationContract` slot are already warm. The measurement follows what the transaction actually spent.
- Between leaf 2^20 and leaf 2^24 − 1, the payment grows by 64,917 gas. One insertion of NoteTreeDepthHarness at the same two leaves grows by the same 64,917: 23 × 2,079 for the reads of filled subtrees, and 17,100 for the first write of level 24.
- NOTE_GAS = 670,000 covers the dearest payment, 660,907, with 9,093 to spare. The guard test asserts this maximum.
- After leaf 2^25 − 1 the tree is full, and an ending pays the establishment by transfer, with S.

## Before the fee, the paper's contracts, and rule B

From the endings script: one order with and one without a commitment per ending, all three builds from one snapshot, now taken again after every revert.

The tag build and the hasher-only build give identical gas in all 28 endings without a commitment. The earlier run differed in 6 of them by 12 to 17 gas.

| Ending | Paper (tag) | Hasher only | Rule B | Paid for the note | Net gas | Net less without |
|---|---:|---:|---:|---:|---:|---:|
| PREPARATION timeout (customer) | 972,979 | 692,933 | 710,554 | 615,169 | 95,385 | +7 |
| WAITING timeout, sent by the worker | 999,160 | 719,114 | 736,735 | 595,645 | 141,090 | +7 |
| DISPATCHED, worker cancels | 1,000,153 | 720,107 | 737,728 | 595,645 | 142,083 | +7 |
| DISPATCHED, customer cancels | 964,117 | 684,071 | 701,692 | 598,066 | 103,626 | +7 |
| delivered | 996,268 | 716,222 | 733,843 | 593,575 | 140,268 | −5 |
| contested, against the customer (establishment) | 956,080 | 676,034 | 683,808 | - | 683,808 | - |

- On the paper's contracts, every one of these endings cost its sender 854,221 to 880,058 gas more than without a commitment. Rule B charges the sender nothing for the note.
- A worker's own leaving in DISPATCHED cost it the whole note before: 1,000,153 gas on the paper's contracts, 721,455 under the first fee version's exception. Its net gas is now 142,083.
- Customers and workers are no longer paid more than the note costs. Under the first fee version, which paid the sender all of S at the dApp's 3/2 rule, a sender came out about 150,000 to 217,000 gas-equivalent ahead.
- A customer who ends a delivered order in DISPATCHED, instead of the worker, pays 103,626 gas and gains nothing. The payout is the delivery's (T + F to the establishment's note, F to the worker), and the worker loses the delivery on its record.
- The full table is in `settlement-fee-endings-2026-11-11T00-12-55-367Z.txt`.

## Cycle, prepareOrder and deliveryOrder

10 cycles; "later" is the mean of cycles 2 to 10. The cycles run at the in-process network's own prices, about 1 gwei. What the worker is paid for the note is given in gas at the delivery's gas price.

| Call | Before the fee, later | Rule B, later | Change | Before, first | Rule B, first |
|---|---:|---:|---:|---:|---:|
| stealthAnnounce | 26,242.3 | 26,245 | +2.7 | 26,245 | 26,245 |
| makeOrder | 1,213,293 | 1,213,271 | −22 | 1,230,393 | 1,230,359 |
| poolDeposit | 576,722 | 576,720.7 | −1.3 | 573,257 | 573,257 |
| poolWithdraw | 853,386.3 | 853,387.7 | +1.3 | 866,968 | 866,956 |
| prepareOrder | 137,390.7 | 138,064.7 | +674 | 137,392 | 138,054 |
| confirmIntention | 230,245 | 230,245 | 0 | 230,245 | 230,245 |
| addInformation | 60,130 | 60,108 | −22 | 60,130 | 60,108 |
| pickupOrder | 68,775.7 | 68,775.7 | 0 | 68,770 | 68,770 |
| deliveryOrder | 721,889.3 | 739,510.3 | +17,621 | 731,272 | 748,893 |
| rateOrder_client | 57,957 | 57,957 | 0 | 57,957 | 57,957 |
| rateOrder_restaurant | 57,932 | 57,932 | 0 | 57,932 | 57,932 |
| Full cycle, 11 transactions | 4,003,963.3 | 4,022,217 | +18,253.7 (+0.46 %) | 4,040,561 | 4,058,776 |
| Cycle without the pool deposit | 3,427,241.3 | 3,445,496.3 | +18,255 | 3,467,304 | 3,485,519 |

- **prepareOrder** +674: S is checked against NOTE_GAS × tx.gasprice and written into the slot of `step`. Without a commitment, +100 (117,108 → 117,208 in the endings script).
- **deliveryOrder** +17,621 in gas used: the measurement, the payment of the worker (about 6,800 gas) and the return of the rest of the cap to the one-time address (about 9,300).
  - The worker was paid 591,496 to 616,912 gas for the note (mean 599,223 over cycles 2 to 10), so its net gas for deliveryOrder is 140,268 to 140,297 (157,397 in cycle 1, its first record).
  - That is the delivery without a commitment, 140,273.
- **The rest of the cycle** is unchanged to within the calldata of other addresses (±22).
- Later min–max of the full cycle: 3,991,352–4,025,060 before, 4,009,579–4,043,311 with rule B.
- **Against the unchanged no-privacy baseline (a), 893,072.3:** 4.48 → 4.50; without the deposit, 3.84 → 3.86. Baseline (b): 1,061,353 → 1,061,732 (+379).
- **Variants:** every variant with the payment commitment rises by 18,243 to 18,279; those without it by 349 to 380.

Per party, in the later cycles at an unchanged price (gas used, less what the order paid for the note, plus what the establishment pays out of S):

| Party | Before the fee | Rule B |
|---|---:|---:|
| Customer (announcement, makeOrder, addInformation, rating) | 1,357,622 | 1,357,581 |
| Worker (confirmIntention, deliveryOrder less the payment for the note) | 952,134 | 370,532 |
| Establishment (deposit, withdrawal, prepareOrder, pickup, rating, and the worker's payment for the note) | 1,694,207 | 2,294,104 |

The establishment gets the rest of S back: what S has beyond the cap in its note, and the cap less the worker's payment at its one-time address (70,777 gas-equivalent on average at the delivery's price; the two parts of the cap add up to 670,000 in every cycle). The return of unused gas money sweeps the latter with what is left of its gas budget.

## Paths

- First worker's withdrawal in WAITING, which reopens the order: 111,877 / 94,777 in both builds.
- Replacement: 100,617 / 83,517 → 100,595 / 83,495.
- Second worker's delivery: 731,255 / 716,234 → 748,876 / 733,855, of which the worker is paid for the note.
- Second worker's leaving after pickup: 737,608 / 722,587 → 755,229 / 740,208, of which the worker is paid for the note.

An earlier before-fee run gave the reopening 2,800 gas less. Its runner loaded the test helper, which allows blocks with the same timestamp, and a `timestamp[step]` rewritten with the same value costs 2,200 instead of 5,000. The runner now keeps the benchmark's own setting. Measured directly, the withdrawal costs 109,077 in both builds in the same second and 111,877 in both otherwise.

## Deployment

| Contract | Before the fee | Rule B | Change |
|---|---:|---:|---:|
| Chain (with the Order implementation) | 4,049,292 | 4,236,843 | +187,551 |
| Privacy deployment, 9 transactions | 14,436,279 | 14,623,818 | +187,539 |

Order's runtime code is 13,512 bytes (12,717 for the paper's contracts; EIP-170 limit 24,576).

## Other behaviour, from test/settlementFee.test.js and the R3 table

- **The floor.** NOTE_GAS × the base fee is refused when the tip makes the gas price higher; NOTE_GAS × the gas price is accepted. A fee sized for a legacy gas price G passes at any base fee up to G, and is refused when the transaction is sent at 2G.
- **A price rise or fall between acceptance and ending, and a tip.** At 0.5, 1.2 and 1.5 times the price, and with a tip of 0.25 gwei, the sender's net gas equals the ending without a commitment. At twice the price the cap S binds: the sender is paid S and pays the part of the note that S does not cover.
- **The worker's own leaving** at 0.01, 1 and 1,000 gwei costs it what the same leaving costs without a commitment.
- **Receivers that refuse ether.**
  - A customer contract that refuses everything: the establishment's address gets the whole cap.
  - One that takes its refund and refuses the payment: the refund is paid, and the payment goes to the establishment's address.
  - One that calls back while it is paid finds the order ended, with the note already in the pool, and is paid once.
  - An establishment's address that refuses: what it does not take stays in the order (the rest of the cap, or the whole cap when the sender refuses too). Nothing reverts.
  - An establishment's address that burns all the gas it is given costs the sender 2,300 gas more, no more.
- **A delivery fee of 0.** The customer's cancellation in PREPARATION refunds everything, as before the fee, and S goes back to the establishment. An establishment's address that refuses ether no longer blocks the customer's refund after the hour.
- **R3, every reachable state.**
  - With the fee, all 3,320 trials pass.
  - 44 endings paid their sender 591,477 to 617,245 gas for the note, and 5 paid it S, the cap at a higher gas price.
  - 30 were sent by the establishment, and the whole cap came back to it.
  - Value is conserved in every trial.
- **Estimates made at a gas price of 0.** `eth_estimateGas` and `eth_call` with a tip of 0, or with no price, run with tx.gasprice = 0. The order then pays no one for the note, and the estimate leaves out the reimbursement's transfers.
  - For the customer's PREPARATION timeout the estimate is 731,338 gas, while the ending needs a limit of 742,118: 10,780 short. Sent by the establishment's address, 551 short.
  - The dApps send 1.2 times (manager) or 1.25 times (customer, worker) their estimate, which covers this.
  - Code that sends exactly the estimate must estimate with the gas price it sends. The benchmark and the endings script now give their endings a gas limit.

## Open points

- **The unused part of the cap goes to the one-time address, not into the note.** The decided rule puts all of S that the sender is not paid into the note. Here the note holds S less the cap, and the one-time address gets the cap less the payment: about 53,000 to 78,500 gas-equivalent per order at the leaves of a young tree. The return of unused gas money sweeps it into the pool with the rest of the gas budget.
- **At a binding cap.** When the price has risen so far that the cap just covers the note, nothing is left to return, so no return transfer is made. The sender then saves the cost of that transfer and can come out up to about 9,300 gas ahead of the ending without a commitment. Otherwise it is within −34 to +24 gas.
- **The tip counts.** The payment uses tx.gasprice, which includes the tip, as the rule says. A sender that produces the block, or gets the tip back from its producer, can draw S up to the cap by sending its ending with a high tip.
- **REIMBURSEMENT_GAS is fixed** at 7,460, calibrated on this schedule. On a schedule that prices a value transfer differently, the sender's net gas moves away from the ending without a commitment by that difference. NOTE_GAS must be measured on the target network, and the deploy scripts require it there.
- **An establishment's address that cannot take a plain transfer** (a contract that needs more than 2,300 gas) leaves its part of S in the order. The dApps' one-time addresses are ordinary accounts.
- **A worker who gives up explicitly** no longer pays for the note, but still pays the ordinary gas of the ending, 142,083 gas in DISPATCHED. If it stays silent, the order waits for the hour and someone else's transaction.

## Not measured

- Any public network or another gas schedule. On Sepolia and Hoodi a new storage slot costs more, and so does the note; NOTE_GAS must be measured there. REIMBURSEMENT_GAS (7,460) was calibrated on this schedule only.
- A sender that pays a tip to itself as the block producer (see the open issues).
- The privacy model (benchmarking/privacy-eval) still deploys with NOTE_GAS 0.

## 2026-11-26: payouts kept for payees, exact values, distinct accounts, the dApps' fee rule

Measured on the in-process Hardhat network only, with the same setup as above. The changes and their tests are in
`contract-changes-2026-11-26/README.md`; "before" is rule B as above (`test/reference/ruleb`), "now" is `./contracts`.

What changed in the contracts: every payout of an ending is pushed with 20,000 gas and, if the payee's account does
not take it, kept for the payee in the order (`creditOf`, `Chain.claimPayment`); the payout rules read an explicit
`accepted` flag, and the per-address ledger is gone; an account cannot be the customer and the establishment of an
order, and neither of them its worker; a stipend needs a one-time address; every payable entry point takes the
exact value; at a binding cap the sender is paid the cap less one wei; REIMBURSEMENT_GAS 7,460 → 7,493.

### Every ending

Sources: `contract-changes-2026-11-26/endings/settlement-fee-endings-2026-11-26T13-47-29-145Z.*` (1 gwei, no tip) and
the five runs at the dApps' fee rule in the same folder (base fee / tip 0.01/0.001, 0.3/0.1, 0.7/0.3, 1/1, 5/2.5
gwei; acceptance at the legacy price base + tip, every other transaction with maxFeePerGas 2 × base + tip).

| Ending | Sent by | With a commitment, before / now | Without, before / now | Paid for the note, before / now | Net less without, before / now |
|---|---|---:|---:|---:|---:|
| PREPARATION, customer cancels | customer | 708,549 / 707,935 | 95,452 / 94,805 | 613,090 / 613,123 | +7 / +7 |
| PREPARATION timeout | customer | 710,554 / 709,934 | 95,378 / 94,725 | 615,169 / 615,202 | +7 / +7 |
| reopened, customer cancels | customer | 695,740 / 695,126 | 97,679 / 97,032 | 598,066 / 598,099 | −5 / −5 |
| reopened, timeout | customer | 714,857 / 714,237 | 97,605 / 96,952 | 617,245 / 617,278 | +7 / +7 |
| WAITING, customer cancels | customer | 699,390 / 696,572 | 103,396 / 100,545 | 595,987 / 596,020 | +7 / +7 |
| WAITING, establishment cancels | establishment | 110,571 / 105,643 (no note) | 103,508 / 98,544 | - | - |
| WAITING timeout | customer | 731,141 / 730,505 | 137,568 / 136,899 | 593,566 / 593,599 | +7 / +7 |
| WAITING timeout, sent by the worker | worker | 736,735 / 736,099 | 141,083 / 140,414 | 595,645 / 595,678 | +7 / +7 |
| WAITING, second worker withdraws | worker | 737,407 / 736,771 | 143,822 / 143,153 | 593,566 / 593,599 | +19 / +19 |
| DISPATCHED, worker cancels | worker | 737,728 / 737,092 | 142,076 / 141,407 | 595,645 / 595,678 | +7 / +7 |
| DISPATCHED timeout | customer | 733,704 / 733,068 | 138,052 / 137,383 | 595,645 / 595,678 | +7 / +7 |
| DISPATCHED timeout, sent by the worker | worker | 733,061 / 732,425 | 141,567 / 140,898 | 591,487 / 591,520 | +7 / +7 |
| DISPATCHED, customer cancels | customer | 701,692 / 698,874 | 103,619 / 100,768 | 598,066 / 598,099 | +7 / +7 |
| DISPATCHED, establishment cancels | establishment | 110,794 / 105,866 (no note) | 103,731 / 98,767 | - | - |
| contested, against the customer | establishment | 683,808 / 680,930 | 93,073 / 90,200 | - | - |
| contested, against the worker | establishment | 720,535 / 719,839 | 132,221 / 131,530 | - | - |
| delivered | worker | 733,843 / 730,937 | 140,273 / 137,334 | 593,575 / 593,608 | −5 / −5 |

The rows sent by the establishment with a note (its own cancellations in PREPARATION, after a reopening, and its
timeouts) and the rows of workers without a record are in the source file. ORDERED (benchmark, Table I): the
customer's cancellation 102,148 → 99,724, the establishment's refusal 104,969 → 102,539.

- Over the 18 endings that pay a sender other than the establishment for the note, the sender's net gas less the same
  ending without a commitment is −5 / +7 (median) / +19, before and now, at 1 gwei and in each of the five runs at
  the dApps' rule.
- What a sender is paid for the note is 33 gas more now (REIMBURSEMENT_GAS was raised by 33 to match the payouts of
  `_push`). The tests of `settlementFee.test.js` at the dearest leaf, 2^24 − 1, and the guard that every payment is
  at most NOTE_GAS 670,000 at the price pass (suite run 2); the payment at that leaf was not printed again.
- Endings without a commitment cost 647 to 4,964 gas less: the ledger is no longer cleared.

### The dApps' fee rules (`test/feeRules.test.js`)

- At base fees 0.01, 0.3, 0.7, 1 and 5 gwei and tips 0.001, 0.1, 1 and 2.5 gwei, accepted from the one-time address or
  the main wallet, ended at the same base fee or at twice it: the customer's cancellation and the worker's delivery
  cost their sender within 100 gas of the ending without a commitment (160 pairs).
- With the earlier fees (an ending at web3's 2.5 gwei tip, S = 3/2 × the legacy price), at base 0.7 gwei and
  acceptance at 1 gwei: +286,210 gas for the customer and +283,795 for the worker; with the rule of now at a tip of 0.3
  gwei: +7 and −5.
- A binding cap: with S = (the payment without a binding cap) − d gas, the sender's net gas less the ending without
  a commitment is +7 at d = 0 and d + 80 for d = 1,000 to 20,000 now; before it was −8,646 at d = 1,000, −4,646 at
  5,000, −46 at 9,600.

### Cycle

Sources: `contract-changes-2026-11-26/before/hardhat-*-2026-11-26T13-04-46-898Z.*` and
`contract-changes-2026-11-26/after/hardhat-*-2026-11-26T13-47-20-687Z.*` (10 cycles; later = mean of cycles 2 to 10).

| | Before | Now | Change |
|---|---:|---:|---:|
| makeOrder | 1,213,268 | 1,191,140 | −22,128 |
| prepareOrder | 138,065 | 115,710 | −22,355 |
| confirmIntention | 230,245 | 230,581 | +336 |
| deliveryOrder | 739,510 | 736,604 | −2,906 |
| the worker's net for deliveryOrder | 140,268–140,297 | 137,329–137,358 | about −2,940 |
| Full cycle | 4,022,205 | 3,975,142 | −47,063 (−1.17 %) |
| Cycle without the pool deposit | 3,445,483 | 3,398,424 | −47,059 |
| First cycle | 4,058,764 | 4,011,789 | −46,975 |
| Chain's deployment | 4,236,843 | 4,433,663 | +196,820 |
| Privacy deployment, 9 transactions | 14,623,818 | 14,824,975 | +201,157 |

The other calls change by −88 to +45 gas. The paper's cycle is 4,833,322 gas. Paths: the leaving path 2,939,756 →
2,893,008, the replacement path 2,935,937 → 2,891,443. Against baseline (a), 893,072: 4.50 → 4.45.

### Not measured

The payment at the dearest leaf as a figure, any public network, and the cycle at the dApps' new fee rule (the benchmark keeps its
earlier fee settings for comparability; they change values, not gas).

### After the review of the same day

An independent review of these changes led to two changes in `Order._push`, the function that makes every payout of
an ending: it reads the gas left before its call (a failed payout reverts the ending if that was too little for the
account to be given all of PAYOUT_GAS), and it makes the call in assembly without copying return data. Details in
`contract-changes-2026-11-26/README.md`, "After the review". REIMBURSEMENT_GAS 7,493 → 7,408, now checked by
`test/reimbursementGas.test.js`.

Every ending (`contract-changes-2026-11-26/apply/endings/settlement-fee-endings-2026-11-26T18-23-19-153Z.*` at 1 gwei
with no tip, and the five runs at the dApps' rule in the same folder):

| Ending | Sent by | With a commitment, rule B before / first pass / now | Without, first pass / now | Paid for the note, first pass / now | Net less without, now |
|---|---|---:|---:|---:|---:|
| PREPARATION, customer cancels | customer | 708,549 / 707,935 / 707,680 | 94,805 / 94,635 | 613,123 / 613,038 | +7 |
| PREPARATION timeout | customer | 710,554 / 709,934 / 709,679 | 94,725 / 94,555 | 615,202 / 615,117 | +7 |
| reopened, customer cancels | customer | 695,740 / 695,126 / 694,871 | 97,032 / 96,862 | 598,099 / 598,014 | −5 |
| WAITING, customer cancels | customer | 699,390 / 696,572 / 696,317 | 100,545 / 100,375 | 596,020 / 595,935 | +7 |
| WAITING, establishment cancels | establishment | 110,571 / 105,643 / 105,388 (no note) | 98,544 / 98,374 | - | - |
| WAITING, second worker withdraws | worker | 737,407 / 736,771 / 736,516 | 143,153 / 142,983 | 593,599 / 593,514 | +19 |
| DISPATCHED timeout, sent by the worker | worker | 733,061 / 732,425 / 732,170 | 140,898 / 140,728 | 591,520 / 591,435 | +7 |
| contested, against the customer | establishment | 683,808 / 680,930 / 680,760 | 90,200 / 90,030 | - | - |
| delivered | worker | 733,843 / 730,937 / 730,682 | 137,334 / 137,164 | 593,608 / 593,523 | −5 |

- Over the 18 endings that pay a sender other than the establishment for the note: −5 / +7 (median) / +19, at 1 gwei
  and in each of the five runs at the dApps' rule, as before.
- Endings without a commitment cost 170 gas less than in the first pass, endings with a note 170 to 255 less; the
  payment for the note is 85 gas less.
- Cycle (`contract-changes-2026-11-26/apply/after/hardhat-*-2026-11-26T18-25-45-347Z.*`, mean of cycles 2 to 10):
  3,974,902 (first pass 3,975,142; rule B before 4,022,205); deliveryOrder 736,349 (736,604); the worker's net for
  it 137,159–137,188; first cycle 4,011,474; Chain's deployment 4,426,095 (4,433,663); the privacy deployment
  14,817,407 (14,824,975). Against baseline (a), 893,072: 4.45.
- A tip that rises between the acceptance and the ending, the base fee unchanged (`test/feeRules.test.js`): base
  0.01 gwei, tip 0.001 → 0.1 gwei: the customer pays +472,266 gas net; base 0.3, tip 0.1 → 1: +241,485; a rise within
  what S covers (tip 0.001 → 0.01 at base 0.01, or 1 → 2 at base 1): +19. The rule for S was not changed.

Not measured: any public network or another gas schedule; NOTE_GAS and REIMBURSEMENT_GAS stay calibrated on this one.
