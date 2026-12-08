/**
 * Copy of review/float-sim.cjs (the review's simulation) with one more rule, "dapp": the funded amount
 * is what the manager dApp's own ledger gives after this change, fund.netFunded(), fed by
 * fund.recordFunding at each funding and fund.recordReturn at each return of an address's balance.
 * Everything else (order flow, gas figures, ESTIMATES, seeds) is the review's.
 *
 *   DAPPS=<scratch>/dapps NODE_PATH=manager-frontend/node_modules node float-sim-dapp.cjs   (OUT=<json>)
 */
/**
 * Review simulation of the cash-out float rule (manager-frontend utils/cashout.js) over a period of
 * orders, with the manager dApp's own functions (transpiled copies): cashoutStatus, planCashout and
 * planAmounts (cashout.js), fundingPlan and settlementFee (orderFunding.js), gasReturnOffer
 * (gasReturn.js). No chain: the pool is a list of notes and the one-time addresses are balances.
 *
 * The order flow follows Order.sol: the stipend (1.6M gas x price x 1.5, estimateGasStipend) goes to
 * the one-time address and out of the total; the funding (collateral + settlement fee + budget with
 * room) is withdrawn from the pool to that address; prepareOrder sends the collateral and the fee;
 * the ending pays the establishment a note (Util.payment) of total + collateral (concluded, or
 * cancelled by the customer after acceptance), the collateral alone (a worker leaves), or nothing (the
 * establishment cancels with a worker); the note holds S - cap, cap = min(S, NOTE_GAS x price) of
 * which the sender keeps the note's gas and the rest goes to the one-time address. After the ending the
 * dApp offers to return the address's balance to the pool (an ordinary deposit, not revenue).
 *
 * Gas figures are the dApps' own constants (orderFunding.js, Sepolia estimates) and, for what the dApp
 * does not state, ESTIMATES marked below. The gas price follows a random walk.
 *
 *   DAPPS=<scratch>/dapps NODE_PATH=manager-frontend/node_modules node float-sim.cjs   (OUT=<json>)
 */
const path = require("path");
const fs = require("fs");
const DAPPS = process.env.DAPPS;
global.window = global;
const store = {};
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const M = (f) => require(path.join(DAPPS, "manager/utils", f));
const cash = M("cashout"), fund = M("orderFunding"), gret = M("gasReturn");

const USD = 10n ** 15n, GWEI = 10n ** 9n;
const NOTE_GAS = 670000n;
// gas used by the one-time address (ESTIMATES from the dApp's own Sepolia table, orderFunding.js)
const USED = { withdrawal: 1529591n, prepareOrder: 492172n, pickup: 158690n, rating: 68187n, deposit: 700000n /* ESTIMATE */ };
const NOTE_USED = 600000n; // ESTIMATE: gas of the note in an ending, reimbursed to the sender

function makeRng(seed) { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; }

function simulate({ seed, orders, gweiStart, gweiMin, gweiMax, depositFundings, rule, endings, concurrency }) {
  for (const k of Object.keys(store)) delete store[k];
  const rnd = makeRng(seed);
  let price = BigInt(Math.round(gweiStart * 1e9));
  let notes = [];
  let nullifier = 0;
  const addNote = (amount, kind) => { if (amount > 0n) notes.push({ nullifier: "n" + (++nullifier), amount: amount.toString(), kind }); };
  // the deposit: enough for `depositFundings` fundings of a typical order at the starting price
  const typicalFunding = fund.fundingNeeded(6n * USD, price.toString(), fund.settlementFee(NOTE_GAS, price.toString(), (price * 9n / 10n).toString(), (price / 10n).toString()));
  let deposits = typicalFunding * BigInt(depositFundings);
  addNote(deposits, "deposit");
  const state = { revenueCount: 0, revenueWei: 0n, fundedWei: 0n, countedNotes: 0, cashedOutWei: 0n, fundedBaseWei: 0n, open: false };
  const topUps = [];
  let cashOuts = 0, returned = 0n, lowestMargin = null, maxOpen = 0, gasSpent = 0n, refunds = 0;
  const open = [];
  const poolWei = () => notes.reduce((s, n) => s + BigInt(n.amount), 0n);
  // pays `amount` out of the pool as the dApp plans it; returns the merge/withdraw steps used
  function withdraw(amount) {
    const steps = cash.planAmounts(notes, [amount]);
    if (steps.length === 0 || steps[steps.length - 1].type !== "withdraw") return null;
    // a change note of an earlier step is { planned: true, nullifier: 'change-of-step-<k>' }: it stands
    // for the note made by step k
    const made = {};
    const real = (n) => (n && n.planned ? made[n.nullifier] : n);
    steps.forEach((st, i) => {
      const spent = [real(st.note1), real(st.note2)];
      notes = notes.filter((n) => spent.indexOf(n) < 0);
      if (st.changeAmount > 0n) {
        const change = { nullifier: "n" + (++nullifier), amount: st.changeAmount.toString(), kind: "change" };
        notes.push(change);
        made["change-of-step-" + (i + 1)] = change;
      }
    });
    return steps.length;
  }
  function cashOut() {
    // runCashout: plan, mark open and count the notes, pay one denomination at a time
    for (;;) {
      const st = { revenueCount: state.revenueCount, revenueWei: state.revenueWei.toString(), fundedWei: (rule === "dapp" ? fund.netFunded() : rule === "float" ? state.fundedWei : rule === "float-net" ? state.fundedWei - returned : 0n).toString(),
        countedNotes: state.countedNotes, cashedOutWei: state.cashedOutWei.toString(), fundedBaseWei: state.fundedBaseWei.toString(), open: state.open };
      const plan = cash.planCashout(notes, cash.CASHOUT_POLICY, st);
      if (plan.length === 0) { state.open = false; return; }
      if (!state.open) { state.open = true; state.countedNotes = state.revenueCount; }
      const denomination = cash.denominationWei(cash.CASHOUT_POLICY);
      if (withdraw(denomination) === null) { state.open = false; return; }
      state.cashedOutWei += denomination;
      cashOuts++;
    }
  }
  function end(o) {
    const p = price;
    // the ending: who pays the establishment what
    const u = rnd();
    let amount;
    let kind;
    if (u < endings.concluded) { amount = o.total + o.c; kind = "concluded"; }
    else if (u < endings.concluded + endings.clientCancel) { amount = o.total + o.c; kind = "clientCancel"; }
    else if (u < endings.concluded + endings.clientCancel + endings.workerLeft) { amount = o.c; kind = "workerLeft"; refunds++; }
    else { amount = 0n; kind = "establishmentCancel"; refunds++; }
    if (amount > 0n) {
      const most = NOTE_GAS * p;
      const cap = o.S < most ? o.S : most;
      const owed = NOTE_USED * p;
      const toSender = owed < cap ? owed : cap - 1n;
      addNote(amount + o.S - cap, "revenue");
      state.revenueCount += 1; state.revenueWei += amount + o.S - cap;
      o.balance += cap - toSender;
    } else {
      o.balance += o.S; // no note: S goes back to the address
    }
    // the establishment's own steps from the address
    const own = (kind === "concluded" || kind === "clientCancel" ? USED.pickup : 0n) + USED.rating;
    o.balance -= own * p; gasSpent += own * p;
    // the return of the address's balance to the pool, when the dApp offers it
    const offer = gret.gasReturnOffer(o.balance.toString(), (USED.deposit * 12n / 10n).toString(), p.toString(), 0);
    if (offer.offered) {
      addNote(offer.amount, "gasReturn");
      returned += offer.amount;
      fund.recordReturn("r" + nullifier, offer.amount.toString());
      o.balance -= offer.amount + USED.deposit * p; gasSpent += USED.deposit * p;
    }
    cashOut();
  }
  for (let i = 0; i < orders; i++) {
    // gas price random walk (multiplicative, bounded)
    const f = 0.85 + rnd() * 0.3;
    let g = Number(price) * f;
    g = Math.min(Math.max(g, gweiMin * 1e9), gweiMax * 1e9);
    price = BigInt(Math.round(g));
    // a new order: item total 8 to 80 U$ on the grid, a delivery fee of 3 to 9 U$
    const total = BigInt(5 * (2 + Math.floor(rnd() * 15))) * USD;
    const c = BigInt(300 + Math.floor(rnd() * 600)) * 10n ** 13n;
    const stipend = 1600000n * price * 3n / 2n;
    const S = fund.settlementFee(NOTE_GAS, price.toString(), (price * 9n / 10n).toString(), (price / 10n).toString());
    const w = fund.fundingPlan(0, c.toString(), price.toString(), S).withdraw;
    const o = { total: total - stipend, c, S, balance: stipend };
    // the funding: from the pool if it holds it; otherwise the establishment must deposit first
    let margin = poolWei() - w;
    if (lowestMargin === null || margin < lowestMargin) lowestMargin = margin;
    let steps = withdraw(w);
    if (steps === null) {
      const missing = w - poolWei() + (w / 10n);
      topUps.push({ order: i, missingUsd: Number(w - poolWei()) / 1e15, open: open.length, price: Number(price) / 1e9 });
      addNote(missing, "deposit"); deposits += missing;
      steps = withdraw(w);
    }
    state.fundedWei += w;
    fund.recordFunding("0x" + (i + 1).toString(16).padStart(40, "0"), w.toString());
    o.balance += w;
    o.balance -= BigInt(steps) * USED.withdrawal * price + c + S + USED.prepareOrder * price;
    gasSpent += BigInt(steps) * USED.withdrawal * price + USED.prepareOrder * price;
    open.push(o);
    maxOpen = Math.max(maxOpen, open.length);
    // endings: the open orders end in random order; at most `concurrency` stay open
    while (open.length > 0 && (open.length > concurrency || rnd() < 0.5)) end(open.splice(Math.floor(rnd() * open.length), 1)[0]);
  }
  while (open.length > 0) end(open.shift());
  const pool = poolWei();
  const X = state.revenueWei - state.cashedOutWei - (rule === "dapp" ? fund.netFunded() : rule === "float" ? state.fundedWei : rule === "float-net" ? state.fundedWei - returned : 0n);
  const kinds = {};
  for (const n of notes) kinds[n.kind] = (kinds[n.kind] || 0) + 1;
  return {
    rule, orders, seed, gwei: [gweiStart, gweiMin, gweiMax], depositFundings, concurrency,
    depositedUsd: Number(deposits) / 1e15, topUps: topUps.length, firstTopUps: topUps.slice(0, 3),
    cashOuts, cashedOutUsd: Number(state.cashedOutWei) / 1e15,
    poolEndUsd: Number(pool) / 1e15, cashableNowUsd: Number(X > 0n ? X : 0n) / 1e15,
    // what stays in the pool beyond the deposits and what can still be cashed out
    leftoverBeyondDepositsUsd: Number(pool - deposits - (X > 0n ? X : 0n)) / 1e15,
    gasReturnedUsd: Number(returned) / 1e15,
    revenueUsd: Number(state.revenueWei) / 1e15, fundedUsd: Number(state.fundedWei) / 1e15,
    lowestMarginUsd: Number(lowestMargin) / 1e15, maxOpen, refunds, notesLeft: notes.length, notesByKind: kinds,
    // what a withdrawal of everything would take: one mergeWithdraw per note beyond the first (two notes per proof)
    withdrawAllSteps: Math.max(0, notes.length - 1), withdrawAllGasUsdAtEndPrice: Number(BigInt(Math.max(0, notes.length - 1)) * USED.withdrawal * price) / 1e15,
  };
}

const runs = [];
const ENDINGS = { concluded: 0.92, clientCancel: 0.03, workerLeft: 0.03 };
// "float-net": a variant for comparison (not in the dApp): the returned gas money counts against the fundings
for (const rule of ["dapp", "float-net"]) {
  for (const [gweiStart, gweiMin, gweiMax] of [[1, 0.5, 3], [0.01, 0.005, 0.03], [1, 1, 1]]) {
    for (const seed of [1, 2, 3]) {
      runs.push(simulate({ seed, orders: 1000, gweiStart, gweiMin, gweiMax, depositFundings: 5, rule, endings: ENDINGS, concurrency: 4 }));
    }
  }
}
// a period with more refunds, and with a deposit too small for the open orders
runs.push(simulate({ seed: 4, orders: 1000, gweiStart: 1, gweiMin: 0.5, gweiMax: 3, depositFundings: 5, rule: "dapp", endings: { concluded: 0.80, clientCancel: 0.02, workerLeft: 0.10 }, concurrency: 4 }));
runs.push(simulate({ seed: 5, orders: 1000, gweiStart: 1, gweiMin: 0.5, gweiMax: 3, depositFundings: 2, rule: "dapp", endings: ENDINGS, concurrency: 4 }));
for (const r of runs) console.log(JSON.stringify(r));
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(runs, null, 1));
