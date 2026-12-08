#!/usr/bin/env python3
"""Table of the invariant campaigns after the review, against the same seeds of the first pass (../invariants/)."""
import json, os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
RUNS = [("orders", 20261127, "20x150", "small-orders-20261127.json"), ("pool", 20261127, "2x40", "small-pool-20261127.json"),
        ("orders", 20261124, "250x150", "orders-20261124.json"), ("orders", 20261125, "250x150", "orders-20261125.json"),
        ("orders", 20261126, "250x150", "orders-20261126.json"), ("pool", 20261124, "12x100", "pool-20261124.json"),
        ("pool", 20261125, "12x100", "pool-20261125.json"), ("pool", 20261126, "12x100", "pool-20261126.json")]
KEYS = ["steps", "accepted", "refused", "orders", "withdrawals", "endingsWithNote", "senderPaidForNote", "capBound", "payoutsKept", "claims", "claimsRefused"]
print("| Profile | Seed | Sequences × steps | Violation | " + " | ".join(KEYS) + " | Same counts as the first pass | Time (s) |")
print("|---|---|---|---|" + "---:|" * len(KEYS) + "---|---:|")
for profile, seed, size, first in RUNS:
    p = os.path.join(HERE, "invariants", f"{profile}-{seed}-{size}.json")
    if not os.path.exists(p):
        print(f"| {profile} | {seed} | {size} | not run | " + " | ".join("-" for _ in KEYS) + " | - | - |")
        continue
    d = json.load(open(p))
    f = os.path.join(HERE, "..", "invariants", first)
    same = "-"
    if os.path.exists(f):
        e = json.load(open(f))
        diff = [k for k in KEYS if d.get(k) != e.get(k)]
        same = "yes" if not diff else "no: " + ", ".join(f"{k} {e.get(k)} -> {d.get(k)}" for k in diff)
    v = "none" if d.get("violation") is None else json.dumps(d["violation"])[:80]
    print(f"| {profile} | {seed} | {size.replace('x', ' × ')} | {v} | " + " | ".join(f"{d.get(k):,}" if isinstance(d.get(k), int) else str(d.get(k)) for k in KEYS) + f" | {same} | {d.get('seconds')} |")
