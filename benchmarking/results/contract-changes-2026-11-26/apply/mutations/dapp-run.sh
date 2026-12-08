#!/bin/bash
# dApp mutations of the review that no test caught (D9 D11 D12 D13 D14 D17), and of this step's claim destination (D18 D19)
# and the worker's leaving (D20), each against the dApp's tests for the file (resumable).
W=/home/rfolha/workspace/foodchain-gas
M=$W/benchmarking/results/contract-changes-2026-11-26/apply/mutations
T=$W/benchmarking/results/contract-changes-2026-11-26/review/mutations/mutate.py
OUT=$M/dapp-results.jsonl
m() { id=$1; app=$2; file=$3; shift 3
  if grep -q "\"id\": \"$id\"" $OUT 2>/dev/null; then echo "skip $id"; return; fi
  MUT_CWD=$W/$app python3 $T $id $W/$app/$file $M/d/$id.old $M/d/$id.new $M/d/$id.log -- env CI=true npx react-scripts test --watchAll=false --maxWorkers=2 "$@" >> $OUT
  tail -1 $OUT; }
m D9 manager-frontend src/components/Order/index.js src/components/Order
m D11 deliveryman-frontend src/Components/PastOrder/index.js src/Components/PastOrder
m D12 customer-frontend src/Components/PastOrder/index.js src/Components/PastOrder
m D13 customer-frontend src/Pages/Checkout/index.js src/Pages/Checkout
m D14 deliveryman-frontend src/Components/PastOrder/index.js src/Components/PastOrder
m D17 deliveryman-frontend src/Components/OrderItem/index.js src/Components/OrderItem
m D18 deliveryman-frontend src/Components/PastOrder/index.js src/Components/PastOrder
m D19 customer-frontend src/Components/PastOrder/index.js src/Components/PastOrder
m D20 deliveryman-frontend src/Components/PastOrder/index.js src/Components/PastOrder
echo done
