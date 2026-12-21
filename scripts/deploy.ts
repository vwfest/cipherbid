import fs from "node:fs";
import path from "node:path";
import { network } from "hardhat";

const BSC_TESTNET_CUSDC = "0xbD875FBC6048461f703691793049Da082CeF9e78";
const BSC_TESTNET_USDC = "0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC";

async function main() {
  const { viem } = await network.connect();
  const [deployer] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const chainId = await publicClient.getChainId();

  const startBal = await publicClient.getBalance({ address: deployer.account.address });
  const liveGasPrice = await publicClient.getGasPrice();
  const gasPrice = liveGasPrice < 100_000_000n ? 100_000_000n : liveGasPrice;

  console.log("Deploying hardened CipherBid to chainId:", chainId);
  console.log("Deployer:", deployer.account.address);
  console.log("Start balance (tBNB):", Number(startBal) / 1e18);
  console.log("Using legacy gasPrice (gwei):", Number(gasPrice) / 1e9);

  const paymentTokenAddress =
    process.env.CUSDC_ADDRESS ?? (chainId === 97 ? BSC_TESTNET_CUSDC : "");
  if (!paymentTokenAddress) {
    throw new Error("Set CUSDC_ADDRESS or run on --network bscTestnet");
  }

  // 1. Deploy ConfidentialSaleToken (CBR — 6 decimals, with supply cap & testnet faucetMint)
  const saleToken = await viem.deployContract(
    "ConfidentialSaleToken",
    ["CipherBid Launch Token", "CBR", deployer.account.address],
    { gasPrice }
  );
  console.log("ConfidentialSaleToken deployed at:", saleToken.address);

  // 2. Deploy hardened ConfidentialSealedBidSale wired to live BSC Testnet cUSDCMock
  const saleContract = await viem.deployContract(
    "ConfidentialSealedBidSale",
    [paymentTokenAddress as `0x${string}`],
    { gasPrice }
  );
  console.log("ConfidentialSealedBidSale deployed at:", saleContract.address);

  // 3. Mint initial demo supply (100,000 CBR), create 7-day Genesis Sale #0, then revoke operator
  const supply = 100_000n * 1_000_000n;
  const mintHash = await saleToken.write.mint([deployer.account.address, supply], { gasPrice });
  await publicClient.waitForTransactionReceipt({ hash: mintHash });
  console.log("Minted 100,000 CBR tx:", mintHash);

  const block = await publicClient.getBlock();
  const now = block.timestamp;
  const opUntil = Number(now + 3600n); // short-lived approval
  const opHash = await saleToken.write.setOperator([saleContract.address, opUntil], { gasPrice });
  await publicClient.waitForTransactionReceipt({ hash: opHash });
  console.log("Approved temporary operator tx:", opHash);

  const createHash = await saleContract.write.createSale(
    [
      "CipherBid Genesis Sealed-Bid Sale",
      saleToken.address,
      supply,
      500_000n,
      10_000n * 1_000_000n,
      0n, // startTime = 0 -> defaults to block.timestamp
      now + 86400n * 7n,
      64,
      0n, // bidBondWei = 0 (frictionless testnet demo)
      0n, // priceTickSize = 0 -> defaults to reservePrice / 4
    ],
    { gasPrice }
  );
  await publicClient.waitForTransactionReceipt({ hash: createHash });
  console.log("Genesis Sale #0 created tx:", createHash);

  // L-3 FIX: Immediately revoke deployer operator approval after Genesis Sale #0 escrow
  const revokeHash = await saleToken.write.setOperator([saleContract.address, 0], { gasPrice });
  await publicClient.waitForTransactionReceipt({ hash: revokeHash });
  console.log("Revoked deployer operator approval tx:", revokeHash);

  const endBal = await publicClient.getBalance({ address: deployer.account.address });
  console.log("End balance (tBNB):", Number(endBal) / 1e18);
  console.log("Total spent (tBNB):", Number(startBal - endBal) / 1e18);

  const manifest = {
    chainId,
    deployedAt: new Date().toISOString(),
    deployer: deployer.account.address,
    usdcMock: BSC_TESTNET_USDC,
    cUsdcMock: paymentTokenAddress,
    saleToken: saleToken.address,
    saleContract: saleContract.address,
    genesisSaleId: 0,
  };

  const outPath = path.resolve(process.cwd(), "frontend/src/config/deployment.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log("Wrote deployment manifest to:", outPath);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
