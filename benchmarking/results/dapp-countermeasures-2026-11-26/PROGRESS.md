# PROGRESS (dapp-countermeasures-2026-11-26)

- [x] step 0: read recommendation.md, design.md, contract-changes README; folder created
- [x] step 1: reference build test/reference/precm (copy of ./contracts before this work; contracts-before.sha256);
      benchmark before: before/hardhat-*-2026-11-26T19-31-32-670Z.* (makeOrder 1,191,148 with 612+508 chars;
      addInformation 60,020 with 492+177 chars); scripts copied to before/scripts/
- [~] step 2 (resumed after interruption): found contracts/Chain.sol with GRID_WEI (immutable, constructor arg 4,
      require in makeOrder) and scripts/order_grid.js (default 2 U$ -> must become 5 U$). Owner parameters: grid 5 USD,
      cash-out unit 1,000 USD.
- [x] step 2a: scripts/order_grid.js default 5 U$; deploy_all.js and deploy_l2.js take GRID_WEI (gridWeiFromEnv,
      refused on a public network without it), record gridWei; check_deployment.js / verify_deployment.js compare it.
- [x] step 2b (found on resume 16:45): tests adapted to the 4-argument Chain: test/helpers/candidate.js (gridWei,
      default DEFAULT_GRID_WEI), test/invariants/harness.js (GRID_WEI, totals mostly on the grid, offGrid refusals),
      invariants.test.js (count), settlementFee/itemsEvent/ratingRules (constructor args).
      TODO: benchmarking/*.cjs deployers (benchmark-hardhat.cjs etc.), a contract test for the grid on/off.
- [x] step 2c (resume 2, design fixed): decisions
      * sealed strings: shared util sealedText.js (same bytes in the 3 dApps): fixed-width ASCII plaintexts
        (ids 10 digits, qty 2, unit price cents 8, max 16 lines, address <= 256 UTF-8 bytes, padded),
        x25519 envelope written compactly ('x1:' + base64url(nonce|ephemPub|ciphertext)), rebuilt as
        MetaMask hex(JSON) before eth_decrypt; old formats still read.
      * grid: utils/orderGrid.js (same in 3 dApps) GRID_USD=5, round half to even in cents; R from the
        makeOrder tx input (manager), T from manager's own menu (/manager/items) by item id.
      * cash-out: denominationUsd 1000; cashable = revenue - cashedOut - (fundings - fundedBase).
      * minimums: WORKER_MINIMUM_PRESETS fixed in manager dApp.
- [x] step 3a (dApp code written, not yet tested): sealedText.js, orderGrid.js (3 dApps, identical), pickupSeal.js
      (3, identical) reads fixed texts; crypto.js decrypt -> walletCiphertext; customer basketOrder.js, Checkout,
      PastOrder, lateRelease (sealForWorker, sealForWorkerKeyOnly); worker PastOrder; manager orderTotal.js,
      workerMinimums.js, Order card (total check, presets), Orders page (menu, running shift), priceHint (grid),
      deploymentStorage key gridShifts.
      TODO: cashout float rule + 1000 USD; Jest tests; benchmarks/late-release port; contract grid test.
- [x] step 3b: customer Jest adapted + new tests (sealedText, orderGrid, basketOrder, Checkout, PastOrder, lateRelease); suite passes
- [x] step 3c: manager Jest adapted + new tests (orderTotal, workerMinimums, cash-out float, Order card grid/presets); 455 passing
- [x] step 3d: worker Jest new tests (fixed texts); 252 passing. Shared files identical. NEXT: contract grid test, benchmark deployers + late-release port of fixed texts, then suite/benchmarks
- [x] step 4a: test/orderGrid.test.js (5 passing; grid gas +157/+59 vs precm); late-release.cjs ports sealedText.js (8 self-checks); benchmark-hardhat.cjs uses fixed payloads + GRID_WEI; workload.cjs passes GRID_WEI 0; sealed-length-gas.cjs run -> sealed-length-gas.json. NEXT: benchmark after (lock), suite, Jest x3, invariants small, README
- [~] step 5: runall.sh (scratchpad) started: endings x2, suite, small invariants, Jest x3 -> logs/runall.log
- [x] step 6 (draft): README.md written with placeholders ENDINGS_RESULT, TESTS_RESULT; repo README.md updated (GRID_WEI, rounding, presets, 1000 USD + float). deploy_all in-process to scratch OK (gridWei recorded, config.js untouched).
- [~] step 5: suite run 1: 735 passing, 5 pending, 7 failing (all grid-related; tests adapted: exactValues, noteTree helper, poolRefunds, poolRefundsStates, abuse A6, sharedAccounts, reputationAccess). Suite run 2 to do after runall.
- [x] step 5b: small invariants (orders 20x150: 0 violations, 61 off-grid refusals; pool 2x40: 0 violations), Jest 263/455/252 passing, endings fixed+dapps done. [~] run2.sh: precm endings (endings-before/) + suite run 2
- [x] step 5c: precm endings (+22/+44 on all 28), suite run 2: 742 passing, 5 pending, 0 failing. README filled. DONE except final answer.
