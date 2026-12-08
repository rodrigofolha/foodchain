// Deploys the Poseidon hasher of the payment pool on its own: the precompiled PoseidonT3 of
// scripts/poseidon-t3, through scripts/hasher.js, which GlobalReputation calls (hash(uint256[2])).
// scripts/deploy_all.js deploys it with the other contracts and checks its code; this script is for
// a hasher alone. Fill in the RPC URL and the key before running it with node.
const { ethers } = require("ethers");
const { hasherFactory, hashAt, POSEIDON_ZERO } = require("./hasher");

async function deployPoseidon() {
    const provider = new ethers.JsonRpcProvider("YOUR_RPC_URL");
    const wallet = new ethers.Wallet("YOUR_PRIVATE_KEY", provider);

    console.log("Deploying Poseidon (PoseidonT3)...");
    const poseidonContract = await hasherFactory(ethers, wallet).deploy();
    await poseidonContract.waitForDeployment();
    const address = await poseidonContract.getAddress();
    if ((await hashAt(ethers, address, provider)(0n, 0n)) !== POSEIDON_ZERO) throw new Error("the hash of (0, 0) is not the circomlibjs value");

    console.log("Poseidon deployed to:", address);
}

deployPoseidon().catch(console.error);
