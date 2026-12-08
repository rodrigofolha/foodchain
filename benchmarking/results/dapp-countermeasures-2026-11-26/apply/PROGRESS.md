# PROGRESS (apply review of dapp-countermeasures-2026-11-26)

Findings: F1 major (float rule, gas returns), F2 minor (grid multiple in checkOrderTotal), F3 minor (two paths, two
lengths), F4 minor (id 0 tests), F5 minor (menu request before addInformation), F6 minor (name of the folder of the previous job).

- [x] step 0: folder created, no earlier PROGRESS
- [x] F1: orderFunding.js recordReturn/totalReturned/netFunded (key gasReturned, by commitment); gasReturn.js settleReturn
      records it; cashout.js getCashoutState fundedWei = netFunded, withdraw-all fundedBaseWei = netFunded, no clamp
      of the net at 0; PoolCashout hint; tests cashout/gasReturn (78 passing in the 4 affected suites)
- [x] F2: orderTotal.js checkOrderTotal refuses R <= 0 or R % gridWei != 0 before the bound; orderTotal.test.js (2 new
      tests, bound both ways at 2.50/2.51 on the grid), Order.test.js bound cases moved onto the grid (menu prices
      6.24/6.25/6.26) and 3 off-grid refusals; 91 passing in the 3 affected suites
- [x] F3: one form for both paths: pickupSeal.js (3 dApps, identical) OPEN_PICKUP_SECRET + openPickupKeyFor;
      lateRelease.sealForWorkerKeyOnly(key, orderId, worker, id, address, lines) = sealForWorker with it; worker
      PastOrder opens with the public key first (not stored); sealedText.js comment (3, identical); late-release.cjs
      (10 checks) + benchmark-hardhat.cjs; tests lateRelease, customer/worker PastOrder, pickupSeal.test (3 identical)
- [x] F4: customer PastOrder test with { id: 0 }; worker PastOrder test with restaurantId 0 (API call recorded)
- [x] F5: basketOrder basketItemNames/namesCoverLines; Checkout keeps restaurantInfo.items; customer PastOrder uses
      the kept names, API only when they do not cover the lines; tests
- [x] F6: folder renamed to benchmarking/results/contract-changes-2026-11-26; links updated in README.md,
      contracts/Order.sol (comment), settlement-fee-exact-2026-11-10.md, the folder's own scripts and PROGRESS, this
      job's README/PROGRESS. Left as recorded: before/benchmark-run.log, review/PROGRESS.md, review/git-status-start.txt,
      test/reference/precm (the build before, hashed in contracts-before.sha256)
- NEXT: Jest x3 full, contract suite (lock), small invariants (lock), cycle benchmark + endings (lock), README
- [x] mutation checks (logs/mutations.jsonl): 7 of 7 make a test fail (exit 1); files restored, hashes checked
- [~] run.sh started in background (Jest x3, suite, small invariants x2 seeds, benchmark, endings) -> logs/run.log
- [x] float-sim-dapp.cjs (copy of the review's sim + rule "dapp" = fund.netFunded via recordFunding/recordReturn):
      identical to the review's float-net in all 9 paired runs; 0 top-ups with deposit 5; seed 5 deposit 2: 3 top-ups
- [x] Jest x3 (run.sh): see logs/jest-*.log
- [x] suite: 742 passing, 5 pending, 0 failing (9:57, 8.0 GB peak)
- [x] invariants x4 no violation; benchmark + endings compared (compare-*.txt); config.js untouched. NEXT: README
- [x] README: section 'After the review' + files list; repo README cash-out sentence. DONE except final answer.
