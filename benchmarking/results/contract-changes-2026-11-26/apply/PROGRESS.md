# Progress: applying the review of 2026-11-26 (branch gas-settlement, uncommitted)

## Steps

- [ ] 0. Read README, PROGRESS of the earlier work, Order.sol/_push, review probes.
- [ ] 1. F1: pre-call gas reading in _push; access-list test in payouts.test.js.
- [ ] 2. dApp fee-wiring component tests (customer cancel, Checkout makeOrder, worker delivery/cancel/confirm).
- [ ] 3. Neutral wording in README.md / PROGRESS.md of contract-changes-2026-11-26.
- [ ] 4. Minor: tip-rise wording; REIMBURSEMENT_GAS test; defence-in-depth comments/tests; claim destination; fee-0 row; at() note.
- [ ] 5. Re-measure REIMBURSEMENT_GAS; full suite; Jest x3; invariants small + published size.
- [ ] 6. Endings + cycle gas; update README and settlement-fee-exact-2026-11-10.md.

## Done
- [x] 0. Read. (2026-11-26)
- [x] 1. F1 applied in Order._push (gas read before the call, PAYOUT_GAS_LEFT = 20000*64/63 + 36600 + 100; call in
      assembly without copying return data). New tests: payouts.test.js 2 sweeps (access list, thresholds 21500/22000),
      large return data, claim flag; exactValues 2 (Chain cheap refusal, initialize from a Chain-like caller);
      sharedAccounts fee-0 (5). Sweep test failed before F1 (kept 8), passes after (logs/starve-before-fix.log).
      Mutations M1-M7 all caught (mutations/results.jsonl). targeted-1.log: 107 passing.
- [ ] next: recalibrate REIMBURSEMENT_GAS (endings script, fixed 1 gwei), then the calibration test.
- [x] 4a. REIMBURSEMENT_GAS 7,493 -> 7,408 (endings fixed 1 gwei: -90/-78/-66 with 7,493 after F1; -5/+7/+19 with 7,408;
      endings/calibration/). New test/reimbursementGas.test.js (uses runBuild exported from the endings script, main
      guarded by require.main). Mutations M8 (+20), M9 (-20), M10 (7,493) caught.
- [x] 4b. Comments: claim flag and the two value checks as two checks with distinct roles; at() note in test/helpers/endings.js.
- [ ] next: dApp fee-wiring tests (step 2), claim destination, tip-rise.
- [x] 2. dApp tests: customer cancel + Checkout makeOrder/announce fees; worker delivery, leaving (eth_sendTransaction with
      EIP-1559 fields), OrderItem commitment; worker and manager claim actions; claim destination (customer, worker)
      with claimDestination/CLAIM_TO_NOTE/CLAIM_TO_INVALID in */utils/orderCredit.js. dApp mutations D9 D11 D12 D13 D14
      D17 (review) + D18 D19 D20 all caught (mutations/dapp-results.jsonl).
- [ ] next: tip-rise (S headroom), wording, .gitignore for logs, then the runs.
- [x] 4c. Tip rise: comments corrected in */utils/txFees.js and manager orderFunding.js; feeRules.test.js tip-rise test
      (+19 / +472,266 / +241,485 / +19). S headroom for tips NOT changed (authors' decision).
- [x] 3. Wording: README/PROGRESS file list replaced by a count; .gitignore in contract-changes-2026-11-26 for logs/, review/,
      slither-*.txt, apply/logs/, apply/mutations/c/*.log.
- [ ] 5. Runs: full suite (apply/logs/suite.log) -> Jest x3 -> invariants small + published -> endings + cycle.
- [x] Slither (scratch copy, solc 0.8.20, --exclude-low/informational/optimization): 12 results (logs/slither-apply.txt);
      17 before the review. The 5 fewer are reentrancy-eth reports on _distributePayments/_reimburse: Slither does not
      follow the call in inline assembly. README to say so.
- [x] README passages updated (tip rise, _push gas rule, +48,967, claim destination, REIMBURSEMENT_GAS 7,408).
- [x] 5a. Full suite: 737 passing, 5 pending, 0 failing (10:27, peak 10,045,188 KB) logs/suite.log
- [x] 5b. Jest: customer 221/221 (16), worker 223/223 (19), manager 400->403/403 (31)
- [x] 6a. Endings: fixed 1 gwei + dapps x5, all -5/+7/+19 now (apply/endings/, logs/endings-*.log)
- [x] 6b. Cycle (apply/after/hardhat-*-2026-11-26T18-25-45-347Z.*): later mean 3,974,902 (pre-review 3,975,142; ruleb
      4,022,205); deliveryOrder 736,349; worker net 137,159-137,188; Chain deploy 4,426,095; privacy deploy 14,817,407.
- [ ] 5c. Campaigns running (run-campaigns.sh, nohup; logs/campaigns.log). Then write README "After the review" + dated
      section. README text for the rest can be written while they run.
- [x] README 'After the review' written (placeholder CAMPAIGNS_AFTER_REVIEW); dated section appended to settlement-fee-exact-2026-11-10.md.
- [x] Review probes rerun (review.test.js + starve.test.js): 128 passing, starve kept 0 in all 6, A2 max extra 141,901 (apply/logs/review-probes.log)
- campaigns: small x2, orders 20261124/25 done, no violation, same counts as first pass
- [x] 5c. Campaigns done: 8, no violation, counts identical to first pass (apply/campaign-table.md); README filled.
- [x] Final checks: no config.js, circuit, zkey or MergeWithdrawVerifier.sol change; handover tag unchanged; sources
      restored after every mutation. ALL STEPS DONE (2026-11-26).
