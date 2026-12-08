# Precompiled Poseidon hasher (PoseidonT3)

`PoseidonT3.json` is the hasher of the payment pool's note tree: the `PoseidonT3` library of
[poseidon-solidity](https://www.npmjs.com/package/poseidon-solidity) 0.0.5, compiled on its own.
The deploy scripts, the tests and the benchmarks deploy it through `scripts/hasher.js`, and
`GlobalReputation` calls its `hash(uint256[2])` at its address (a STATICCALL through `IHasher`
in `contracts/Reputation.sol`). It replaces the contract circomlibjs generates
(`poseidonContract.createCode(2)`, `poseidon(uint256[2])`), which the contracts deployed on Hoodi
and every earlier deployment call.

Both compute Poseidon over BN254 with t = 3, 8 full and 57 partial rounds, and reduce each input
modulo the field, so the outputs, and with them the note tree, the circuits and the dApps, do not
change. The local test `test/hasherEquality.test.js` (test/ is not part of the repository) compares
the two contracts and circomlibjs in JS on 2,798 inputs (also inputs not reduced modulo p) and checks
the note roots of 64 insertions against a tree recomputed in JS. Equality is a test, not a proof, and
the library has not been audited.

## How it is built

| | |
|---|---|
| Source | `contracts/PoseidonT3.sol`: the package's `PoseidonT3.sol` (MIT license), unmodified. SHA-256 `08a7493be37838166954af6c77d583d797cc17d37673196498fc70cbf557831c`, the same file as `benchmarking/prototypes/tree-optimizations/contracts/vendor/poseidon-solidity-maxruns/PoseidonT3.sol` |
| Compiler | solc 0.8.20+commit.a1b79de6 (upstream builds with 0.7.6; only this build was tested) |
| Settings | optimizer on, runs 4294967295 (2^32 − 1), EVM target paris (`hardhat.config.json`) |
| Runtime code | 23,579 bytes, 997 under the EIP-170 limit of 24,576; creation code 23,638 bytes |

```
node scripts/poseidon-t3/build.js           # rebuild and write PoseidonT3.json
node scripts/poseidon-t3/build.js --check   # rebuild and compare with PoseidonT3.json
```

The build runs Hardhat with this folder's `hardhat.config.json` (its own `artifacts/` and `cache/`
here, both ignored by git). It refuses a source with another hash, another compiler or other
settings, and code above the EIP-170 or EIP-3860 limit. The repository's build does not compile
this folder: compiled there with 200 runs, the same source costs more per hash than the
circomlibjs hasher (30,873 gas against 29,005 in the prototype's measurement,
`benchmarking/prototypes/tree-optimizations/results/tree-optimizations.md`).

The runtime code of a library starts with `PUSH20 <its own address>`, zero in the artifact and
written by the creation code. `scripts/hasher.js` (`poseidonT3Runtime`, `checkHasher`) fills the
address in before it compares the deployed code with the artifact; `deploy_all.js`, `deploy_l2.js`,
`check_deployment.js` and `verify_deployment.js` check it. A deployment record names its hasher
(`"hasher": "PoseidonT3"`); a record without that field has the circomlibjs hasher.

## Gas

Measured on the in-process Hardhat network (Hardhat 2.28.6, hardfork osaka); the local test
`test/hasherEquality.test.js` prints these figures:

| | PoseidonT3 | circomlibjs hasher |
|---|---:|---:|
| One hash, transaction sent to the hasher (execution gas) | 18,234 | 29,005 |
| One hash called from a contract, first call of the transaction | 21,419 | 32,190 |
| One hash called from a contract, later calls | 18,910 | 29,681 |
| Deployment | 5,152,862 | 2,157,126 |

An insertion into the note tree makes 25 calls, and `depositPayment` one more for the leaf: 269,275
and 280,046 gas less. The order cycle of `benchmarking/benchmark-hardhat.cjs` with each hasher is in
`benchmarking/results/poseidon-t3-2026-11-10/`.
