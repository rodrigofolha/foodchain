# Progress: contract changes of 2026-11-26 (branch gas-settlement, uncommitted)

## Steps

- [x] 0. Read: settlement-fee-exact-2026-11-10.md, the diff, Chain.sol, Order.sol, Reputation.sol, assurance README.
- [x] 1a. Snapshot of the contracts before the change: test/reference/ruleb/ (git-ignored), hashes in contracts-before.sha256.
- [x] 1b. Cycle benchmark on ruleb (benchmarking/benchmark-hardhat-ruleb.cjs): before/hardhat-*-2026-11-26T13-04-46-898Z.*;
      full cycle later mean 4,022,205 (2:27 wall, 3.5 GB peak).
- [x] 1c. Endings before/after: extend benchmarking/settlement-fee-endings.cjs with build "ruleb" and the dApps' fee rule (run after the change).
- [x] 2. Contract changes (tasks 2-6) written in contracts/Order.sol, contracts/Chain.sol, contracts/test/UtilHarness.sol,
      contracts/test/PayeeProbes.sol (new). Decisions: exact values (require), PAYOUT_GAS 20,000, credit + claimPayment,
      customer=establishment refused at makeOrder, customer/establishment as worker refused at confirmIntention,
      two workers one account allowed; cap binds -> sender paid cap-1, 1 wei back.
- [x] 3. Contract tests: test/helpers/endings.js, sharedAccounts (73), payouts (16), exactValues (7), feeRules (6): 102 passing.
      REIMBURSEMENT_GAS recalibrated 7,460 -> 7,493 (the new payouts cost +33 gas; net less without back to median +7).
      benchmarking/settlement-fee-endings.cjs extended (builds tag/hasher/ruleb/fee, FEE_RULE=dapps, TIP_GWEI).
- [x] 4. dApp fee rules and claim action (task 1, task 2 dApp part, task 6 texts), Jest:
      customer 217/217, worker 216/216, manager 400/400 (2026-11-26, after the edits).
      New: */src/utils/txFees.js(+test), */src/utils/orderCredit.js(+test); scripts/settlement_fee.js has dappFees + 4-arg settlementFeeFor.
- [x] 5. Invariant harness port (task 7), campaigns (small x2, orders 3x250x150, pool 3x12x100; no violation).
- [x] 6. Full contract suite (run 3: 724 passing, 5 pending, 0 failing), Jest 217/216/400 passing.
- [x] 7. "After" measurement; appended to settlement-fee-exact-2026-11-10.md; README.md here. ALL STEPS DONE.

## Notes
- Suite run 1 (logs/suite-run-1.log): 628 passing, 5 pending, 89 failing - all from intended changes; 16 existing test
  files in test/ updated to the new rules.
  Subset of 14 of those files after the edits: 465 passing, 1 pending.
- Behaviour change to report: delivery fee 0 + accepted order: the customer's PREPARATION cancellation now pays the
  establishment T (the table), before it refunded everything (deposit 0 read as not accepted).
- Harness port in test/invariants/ (harness.js, invariants.test.js, signature-forms.test.js) written; not yet run.
- Small campaigns run interactively (not saved): orders 3x60 and 20x150 seed 20261124, no violation.
- Started scratchpad runall.sh (logs/runall.log): benchmark after -> endings (fixed 1 gwei; dapps 0.01/0.001,
  0.3/0.1, 0.7/0.3, 1/1, 5/2.5) -> suite run 2 -> small saved campaigns -> orders 3x250x150 -> pool 3x12x100.
  If interrupted: check logs/runall.log for what finished; rerun only the rest.
- Done: after/ benchmark (cycle later mean 3,975,142; before 4,022,205); endings/ 6 runs (fixed 1 gwei; dapps x5), all
  "net less without" min -5 / median 7 / max 19 for both builds.
- Suite run 2: 723 passing, 5 pending, 1 failing (poolRefundsStates trial count after removing a variant; count updated
  to 4,218 / 777 / 178). Suite run 3 still to do (after the campaigns), then the three Jest suites.
- Small saved campaigns done (invariants/small-*.json). README.md and the dated section of
  settlement-fee-exact-2026-11-10.md written; fill RUN3, JEST and CAMPAIGNS placeholders in README.md at the end.
- Slither before/after saved (slither-*.txt).
- Orders campaigns 3x250x150 done, no violation (invariants/orders-*.json).
- Pool campaigns 3x12x100 done, no violation. Next: suite run 3, Jest.
- Suite run 3: 724 passing, 5 pending, 0 failing (12:16, 8.6 GiB).
