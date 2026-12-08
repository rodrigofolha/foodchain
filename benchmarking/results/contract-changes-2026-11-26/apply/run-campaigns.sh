#!/bin/bash
# Invariant campaigns after the review's fixes, one at a time, in-process Hardhat network only: the small ones and
# the published size, with the seeds of contract-changes-2026-11-26/README.md. Skips a campaign whose JSON exists.
W=/home/rfolha/workspace/foodchain-gas
R=$W/benchmarking/results/contract-changes-2026-11-26/apply
cd $W || exit 1
log() { echo "$(date -u +%FT%TZ) $*" >> $R/logs/campaigns.log; }
waitmem() {
  while true; do
    avail=$(free -m | awk '/^Mem:/{print $7}')
    if [ "$avail" -ge 3072 ]; then return; fi
    log "waiting: available memory ${avail} MiB"; sleep 60
  done
}
run() { # profile seed sequences steps
  out=$R/invariants/$1-$2-$3x$4.json
  if [ -s "$out" ]; then log "skip $1 $2 (exists)"; return; fi
  waitmem
  log "start $1 $2 $3x$4 (available $(free -m | awk '/^Mem:/{print $7}') MiB)"
  INV_PROFILE=$1 INV_SEED=$2 INV_SEQUENCES=$3 INV_STEPS=$4 INV_PROGRESS=50 INV_OUT=$out.tmp \
    /usr/bin/time -v ./node_modules/.bin/hardhat test test/invariants/invariants.test.js > $R/logs/inv-$1-$2.log 2> $R/logs/inv-$1-$2.time
  rc=$?
  [ -s $out.tmp ] && mv $out.tmp $out
  log "end $1 $2 exit $rc peak $(grep 'Maximum resident' $R/logs/inv-$1-$2.time | awk '{print $NF}') KB"
}
log "campaigns start"
run orders 20261127 20 150
run pool 20261127 2 40
run orders 20261124 250 150
run orders 20261125 250 150
run orders 20261126 250 150
run pool 20261124 12 100
run pool 20261125 12 100
run pool 20261126 12 100
log "campaigns done"
