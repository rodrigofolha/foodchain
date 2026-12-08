#!/bin/bash
# Mutations of the changes of this step, each against the tests written for it (resumable: skips ids done).
W=/home/rfolha/workspace/foodchain-gas
M=$W/benchmarking/results/contract-changes-2026-11-26/apply/mutations
T=$W/benchmarking/results/contract-changes-2026-11-26/review/mutations/mutate.py
OUT=$M/results.jsonl
HH=$W/node_modules/.bin/hardhat
m() { id=$1; file=$2; shift 2
  if grep -q "\"id\": \"$id\"" $OUT 2>/dev/null; then echo "skip $id"; return; fi
  avail=$(free -m | awk '/^Mem:/{print $7}')
  while [ "$avail" -lt 3072 ]; do sleep 30; avail=$(free -m | awk '/^Mem:/{print $7}'); done
  MUT_CWD=$W python3 $T $id $W/$file $M/c/$id.old $M/c/$id.new $M/c/$id.log -- "$@" >> $OUT; tail -1 $OUT; }
m M1 contracts/Order.sol $HH test test/payouts.test.js --grep "claim"
m M2 contracts/Chain.sol $HH test test/exactValues.test.js
m M3 contracts/Order.sol $HH test test/exactValues.test.js
m M4 contracts/Order.sol $HH test test/sharedAccounts.test.js --grep "delivery fee of 0"
m M5 contracts/Order.sol $HH test test/payouts.test.js --grep "reverts at once|too little gas"
m M6 contracts/Order.sol $HH test test/payouts.test.js --grep "reverts at once|too little gas"
m M7 contracts/Order.sol $HH test test/payouts.test.js --grep "gas a payee"
m M8 contracts/Order.sol $HH test test/reimbursementGas.test.js
m M9 contracts/Order.sol $HH test test/reimbursementGas.test.js
m M10 contracts/Order.sol $HH test test/reimbursementGas.test.js
cd $W && $HH compile >/dev/null
echo done
