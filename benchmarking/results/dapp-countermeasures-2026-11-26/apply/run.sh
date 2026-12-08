#!/bin/bash
# Runs after the review was applied: Jest x3, the full contract suite, the small invariant campaigns,
# the cycle benchmark and the endings. Each heavy run takes the shared lock and waits for 3 GB.
cd /home/rfolha/workspace/foodchain-gas
R=benchmarking/results/dapp-countermeasures-2026-11-26
A=$R/apply
L=/home/rfolha/workspace/foodchain/benchmarking/.bigrun.lock
HH=./node_modules/.bin/hardhat
mkdir -p $A/logs $A/after $A/endings $A/invariants
log() { echo "$(date -u +%FT%TZ) $*" >> $A/logs/run.log; }
memwait() { while [ $(free -m | awk '/Mem:/{print $7}') -lt 3072 ]; do sleep 30; done; }
log start; free -g >> $A/logs/run.log
for d in customer-frontend manager-frontend deliveryman-frontend; do
  (cd $d && CI=true ./node_modules/.bin/react-scripts test --watchAll=false > ../$A/logs/jest-$d.log 2>&1); log "jest $d exit $?"
done
memwait; flock $L /usr/bin/time -v -o $A/logs/suite.time $HH test > $A/logs/suite.log 2>&1; log "suite exit $?"
for seed in 20261127 20261203; do
  memwait; flock $L env INV_PROFILE=orders INV_SEED=$seed INV_SEQUENCES=20 INV_STEPS=150 INV_OUT=$A/invariants/small-orders-$seed.json $HH test test/invariants/invariants.test.js > $A/logs/inv-small-orders-$seed.log 2>&1; log "small orders $seed exit $?"
  memwait; flock $L env INV_PROFILE=pool INV_SEED=$seed INV_SEQUENCES=2 INV_STEPS=40 INV_OUT=$A/invariants/small-pool-$seed.json $HH test test/invariants/invariants.test.js > $A/logs/inv-small-pool-$seed.log 2>&1; log "small pool $seed exit $?"
done
memwait; flock $L /usr/bin/time -v -o $A/logs/benchmark.time env OUT_DIR=$A/after $HH run benchmarking/benchmark-hardhat.cjs > $A/logs/benchmark.log 2>&1; log "benchmark exit $?"
memwait; flock $L env BUILDS=hasher,fee OUT_DIR=$A/endings $HH run benchmarking/settlement-fee-endings.cjs > $A/logs/endings-1gwei.log 2>&1; log "endings exit $?"
log done
