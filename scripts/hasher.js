/**
 * The Poseidon hasher of the payment pool's note tree, for the deploy scripts, the checks, the
 * tests and the benchmarks, so that every path deploys the same code. Two kinds:
 *
 *   PoseidonT3   PoseidonT3 of poseidon-solidity 0.0.5, precompiled with solc 0.8.20 and optimizer
 *                runs 2^32 - 1 (scripts/poseidon-t3/README.md). GlobalReputation calls its
 *                hash(uint256[2]) at the hasher's address. The default.
 *   circomlibjs  the contract circomlibjs generates (poseidonContract.createCode(2)), with
 *                poseidon(uint256[2]): the hasher of the contracts of the paper (tag paper-v1) and
 *                of every deployment made before PoseidonT3. A record without a "hasher" field
 *                has this one.
 * Both compute Poseidon over BN254 with t = 3, 8 full and 57 partial rounds, the hash of the
 * circuits and of the dApps (customer-frontend/src/utils/poseidon.js), and reduce each input
 * modulo the field: the outputs are the same (the local test test/hasherEquality.test.js; test/ is
 * not part of the repository).
 */

const HASHER = "PoseidonT3";
// poseidon(0, 0)
const POSEIDON_ZERO = 14744269619966411208579211824598458697587494354926760081771325075741142829156n;

// Name of the hash function of each kind
const FUNCTION_OF = { PoseidonT3: "hash", circomlibjs: "poseidon" };

function functionOf(kind) {
  if (!FUNCTION_OF[kind]) throw new Error(`unknown hasher "${kind}" (PoseidonT3 or circomlibjs)`);
  return FUNCTION_OF[kind];
}

let poseidonT3;
function poseidonT3Artifact() {
  if (!poseidonT3) poseidonT3 = require("./poseidon-t3/PoseidonT3.json");
  return poseidonT3;
}

// ABI and creation code of a hasher
function hasherCode(kind = HASHER) {
  functionOf(kind);
  if (kind === "PoseidonT3") {
    const art = poseidonT3Artifact();
    return { abi: art.abi, bytecode: art.bytecode };
  }
  const { poseidonContract } = require("circomlibjs");
  return { abi: poseidonContract.generateABI(2), bytecode: poseidonContract.createCode(2) };
}

// Factory that deploys a hasher (ethers v6)
function hasherFactory(ethers, signer, kind = HASHER) {
  const { abi, bytecode } = hasherCode(kind);
  return new ethers.ContractFactory(abi, bytecode, signer);
}

// The hash of the hasher at `address`, as a function of two values (an eth_call through `runner`)
function hashAt(ethers, address, runner, kind = HASHER) {
  const fn = functionOf(kind);
  const contract = new ethers.Contract(address, [`function ${fn}(uint256[2]) pure returns (uint256)`], runner);
  return (a, b) => contract[fn]([a, b]);
}

// The hasher a deployment record names
const hasherOfRecord = (record) => record.hasher || "circomlibjs";

// Runtime code of PoseidonT3 deployed at `address`: the artifact's, with the 20 bytes after the
// first opcode set to that address (a library's creation code writes its own address there)
function poseidonT3Runtime(address) {
  return "0x73" + address.slice(2).toLowerCase() + poseidonT3Artifact().deployedBytecode.slice(44);
}

// Throws unless the hasher at `address` is of the given kind: for PoseidonT3, the code is the
// precompiled build (another build can make every hash dearer than the circomlibjs hasher's);
// for both kinds, the hash of (0, 0) is the circomlibjs value. With `attempts` > 1 a failed check
// is read again every 2 seconds: a public endpoint may answer before it has applied the block of
// the deployment's receipt.
async function checkHasher(ethers, address, kind = HASHER, attempts = 1) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (kind === "PoseidonT3") {
        const code = (await ethers.provider.getCode(address)).toLowerCase();
        if (code !== poseidonT3Runtime(address)) {
          throw new Error(`the code at ${address} (${(code.length - 2) / 2} bytes) is not the precompiled PoseidonT3 of scripts/poseidon-t3/PoseidonT3.json`);
        }
      }
      const zero = await hashAt(ethers, address, ethers.provider, kind)(0n, 0n);
      if (zero !== POSEIDON_ZERO) throw new Error(`the hash of (0, 0) at ${address} is ${zero}, not the circomlibjs value`);
      return;
    } catch (e) {
      if (attempt >= attempts) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

module.exports = { HASHER, POSEIDON_ZERO, hasherCode, hasherFactory, hashAt, hasherOfRecord, poseidonT3Runtime, checkHasher };
