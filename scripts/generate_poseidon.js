// Writes Poseidon.json: the hasher that circomlibjs generates (poseidon(uint256[2])), the one of the
// contracts of the paper (tag paper-v1) and of every deployment before PoseidonT3; the gas study of
// 2026-10-12 used it. The current GlobalReputation calls hash(uint256[2]) of the precompiled PoseidonT3
// (scripts/hasher.js, scripts/poseidon-t3) and its constructor refuses this contract.
const { poseidonContract } = require("circomlibjs");
const fs = require("fs");

const abi = poseidonContract.generateABI(2);
const bytecode = poseidonContract.createCode(2);

fs.writeFileSync("Poseidon.json", JSON.stringify({ abi, bytecode }, null, 2));
console.log("Success! Poseidon.json generated with ABI and Bytecode.");
