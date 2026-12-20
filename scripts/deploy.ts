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

  console.log("Deploying CipherBid to chainId:", chainId);
  console.log("Deployer:", deployer.account.address);

  const paymentTokenAddress =
    process.env.CUSDC_ADDRESS ?? (chainId === 97 ? BSC_TESTNET_CUSDC : "");
  if (!paymentTokenAddress) {
    throw new Error("Set CUSDC_ADDRESS or run on --network bscTestnet");
  }

  // 1. Deploy ConfidentialSaleToken (CBR — 6 decimals)
  const saleToken = await viem.deployContract("ConfidentialSaleToken", [
    "CipherBid Launch Token",
    "CBR",
    deployer.account.address,
  ]);
  console.log("ConfidentialSaleToken deployed at:", saleToken.address);

  // 2. Deploy ConfidentialSealedBidSale wired to live BSC Testnet cUSDCMock
  const saleContract = await viem.deployContract("ConfidentialSealedBidSale", [
    paymentTokenAddress as `0x${string}`,
  ]);
  console.log("ConfidentialSealedBidSale deployed at:", saleContract.address);

  // 3. Mint initial demo supply (100,000 CBR) and create a 7-day active Genesis Sale
  const supply = 100_000n * 1_000_000n; // 100,000 CBR (6 decimals)
  const mintHash = await saleToken.write.mint([deployer.account.address, supply]);
  await publicClient.waitForTransactionReceipt({ hash: mintHash });

  const now = BigInt(Math.floor(Date.now() / 1000));
  const opUntil = Number(now + 86400n * 30n);
  const opHash = await saleToken.write.setOperator([saleContract.address, opUntil]);
  await publicClient.waitForTransactionReceipt({ hash: opHash });

  const createHash = await saleContract.write.createSale([
    "CipherBid Genesis Sealed-Bid Sale",
    saleToken.address,
    supply,
    500_000n,           // $0.50 reserve price
    10_000n * 1_000_000n, // $10,000 max bid per wallet
    now,
    now + 86400n * 7n,  // 7 days open
    64,
  ]);
  await publicClient.waitForTransactionReceipt({ hash: createHash });
  console.log("Genesis Sale #0 created!");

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
