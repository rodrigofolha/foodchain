/**
 * Builds the precompiled Poseidon hasher of the note tree: PoseidonT3 of poseidon-solidity 0.0.5
 * (contracts/PoseidonT3.sol here, byte-identical to the package's file), compiled apart from the
 * repository's contracts with solc 0.8.20, optimizer runs 2^32 - 1 and EVM target paris
 * (hardhat.config.json here). The repository's own build (200 runs) would make every hash dearer
 * than the circomlibjs contract's; see README.md.
 *
 * Writes PoseidonT3.json next to this file: ABI, creation and runtime bytecode, the compiler and
 * its settings, and the SHA-256 of the source. The deploy scripts, the tests and the benchmarks
 * deploy that file (scripts/hasher.js).
 *
 * Run with:
 *   node scripts/poseidon-t3/build.js           rebuild and write PoseidonT3.json
 *   node scripts/poseidon-t3/build.js --check   rebuild and compare with PoseidonT3.json (exit 1 if they differ)
 *
 * It only compiles: no network is used. The build files go to artifacts/ and cache/ here.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const DIR = __dirname;
const CONFIG = path.join(DIR, "hardhat.config.json");
const SOURCE = path.join(DIR, "contracts", "PoseidonT3.sol");
const ARTIFACT = path.join(DIR, "artifacts", "contracts", "PoseidonT3.sol", "PoseidonT3.json");
const OUT = path.join(DIR, "PoseidonT3.json");

// SHA-256 of PoseidonT3.sol in the npm package poseidon-solidity 0.0.5 (also in
// benchmarking/prototypes/tree-optimizations/data/vendor-sha256.txt)
const SOURCE_SHA256 = "08a7493be37838166954af6c77d583d797cc17d37673196498fc70cbf557831c";
const MAX_RUNTIME_BYTES = 24576;  // EIP-170
const MAX_INITCODE_BYTES = 49152; // EIP-3860
// A library's runtime code starts with PUSH20 <its own address> ADDRESS: zero in the artifact,
// written by the creation code when it is deployed
const SELF_ADDRESS_PREFIX = "0x73" + "0".repeat(40) + "30";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const bytes = (hex) => (hex.length - 2) / 2;

function build() {
  const source = fs.readFileSync(SOURCE);
  if (sha256(source) !== SOURCE_SHA256) throw new Error(`${SOURCE} is not the PoseidonT3.sol of poseidon-solidity 0.0.5 (SHA-256 ${sha256(source)})`);

  // The parent's HARDHAT_* variables (network, config) must not reach the build
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("HARDHAT_")));
  execFileSync(process.execPath, [require.resolve("hardhat/internal/cli/cli"), "--config", CONFIG, "compile", "--force", "--quiet"],
    { cwd: DIR, env: { ...env, HARDHAT_DISABLE_TELEMETRY_PROMPT: "true" }, stdio: ["ignore", "ignore", "inherit"] });

  const art = JSON.parse(fs.readFileSync(ARTIFACT, "utf8"));
  const dbg = JSON.parse(fs.readFileSync(ARTIFACT.replace(/\.json$/, ".dbg.json"), "utf8"));
  const info = JSON.parse(fs.readFileSync(path.resolve(path.dirname(ARTIFACT), dbg.buildInfo), "utf8"));
  // The settings that decide the bytecode (the output selection does not)
  const { outputSelection, ...settings } = info.input.settings;

  const problems = [];
  if (!info.solcLongVersion.startsWith("0.8.20+")) problems.push(`compiler ${info.solcLongVersion}, not 0.8.20`);
  if (!settings.optimizer || settings.optimizer.enabled !== true || settings.optimizer.runs !== 2 ** 32 - 1) problems.push(`optimizer ${JSON.stringify(settings.optimizer)}, not enabled with runs 2^32 - 1`);
  if (settings.evmVersion !== "paris") problems.push(`EVM target ${settings.evmVersion}, not paris`);
  if (Object.keys(art.linkReferences).length || Object.keys(art.deployedLinkReferences).length) problems.push("the code has library placeholders");
  if (!art.deployedBytecode.startsWith(SELF_ADDRESS_PREFIX)) problems.push("the runtime code does not start with the library's self-address placeholder");
  if (bytes(art.deployedBytecode) > MAX_RUNTIME_BYTES) problems.push(`runtime code of ${bytes(art.deployedBytecode)} bytes, above the EIP-170 limit of ${MAX_RUNTIME_BYTES}`);
  if (bytes(art.bytecode) > MAX_INITCODE_BYTES) problems.push(`creation code of ${bytes(art.bytecode)} bytes, above the EIP-3860 limit of ${MAX_INITCODE_BYTES}`);
  if (problems.length) throw new Error(`PoseidonT3 build refused: ${problems.join("; ")}`);

  return {
    contractName: art.contractName,
    sourceName: art.sourceName,
    source: "poseidon-solidity 0.0.5, PoseidonT3.sol (MIT license), unmodified",
    sourceSha256: SOURCE_SHA256,
    solcLongVersion: info.solcLongVersion,
    settings,
    runtimeBytes: bytes(art.deployedBytecode),
    initcodeBytes: bytes(art.bytecode),
    abi: art.abi,
    bytecode: art.bytecode,
    deployedBytecode: art.deployedBytecode,
  };
}

function main() {
  const check = process.argv.includes("--check");
  const built = build();
  console.log(`PoseidonT3: solc ${built.solcLongVersion}, optimizer runs ${built.settings.optimizer.runs}, EVM ${built.settings.evmVersion}`);
  console.log(`  runtime ${built.runtimeBytes} bytes (${MAX_RUNTIME_BYTES - built.runtimeBytes} under the EIP-170 limit), creation code ${built.initcodeBytes} bytes`);
  if (!check) {
    fs.writeFileSync(OUT, JSON.stringify(built, null, 2) + "\n", "utf8");
    console.log(`Written: ${OUT}`);
    return;
  }
  const kept = JSON.parse(fs.readFileSync(OUT, "utf8"));
  const differ = Object.keys({ ...kept, ...built }).filter((k) => JSON.stringify(kept[k]) !== JSON.stringify(built[k]));
  if (differ.length) {
    console.log(`FAILED: the build differs from ${OUT} in: ${differ.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log(`ok  the build reproduces ${OUT}`);
  }
}

main();
