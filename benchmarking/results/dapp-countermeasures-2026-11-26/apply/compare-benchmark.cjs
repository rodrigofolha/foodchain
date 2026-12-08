// Compares two summaries of benchmarking/benchmark-hardhat.cjs: every gas figure that differs.
// node compare-benchmark.cjs <before.json> <after.json>
const [A, B] = process.argv.slice(2).map((f) => require(require("path").resolve(f)));
const diffs = [];
let same = 0;
function walk(a, b, at) {
  if (typeof a === "number" && typeof b === "number") {
    if (/latency|Ms|ms|rss|heap|time|seconds/i.test(at)) return;
    if (a === b) same++; else diffs.push([at, a, b, b - a]);
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    if (a.unit && a.unit !== "gas") return;
    for (const k of Object.keys(a)) if (k in b && !["host", "generatedAt", "env", "proofParts"].includes(k)) walk(a[k], b[k], at + "." + k);
  }
}
walk(A, B, "");
console.log(JSON.stringify({ same, differing: diffs.length }));
for (const d of diffs) console.log(d.join("\t"));
