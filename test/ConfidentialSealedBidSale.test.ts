import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";

const UNIT = 1_000_000n; // 6 decimals
const HCU_TX_CAP = 20_000_000;
const HCU_DEPTH_CAP = 5_000_000;

describe("CipherBid v3 — Trustless FHE ConfidentialSealedBidSale (Zama FHEVM v0.14)", function () {
  async function deployFixture() {
    const conn = await network.connect();
    const { viem, fhevm } = conn;
    const wallets = await viem.getWalletClients();
    const [seller, alice, bob, carol, dave] = wallets;
    const publicClient = await viem.getPublicClient();
    const testClient = await viem.getTestClient();

    const usdc = await viem.deployContract("MockUSDC");
    const cUsdc = await viem.deployContract("MockConfidentialUSDC", [usdc.address]);
    const saleToken = await viem.deployContract("ConfidentialSaleToken", [
      "CipherBid Launch Token",
      "CBR",
      seller.account.address,
    ]);
    const saleContract = await viem.deployContract("ConfidentialSealedBidSale", [cUsdc.address]);

    const getBlockTime = async () => {
      const block = await publicClient.getBlock();
      return block.timestamp;
    };

    const fundBidder = async (wallet: typeof alice, amountUsdc: bigint) => {
      await usdc.write.mint([wallet.account.address, amountUsdc]);
      await usdc.write.approve([cUsdc.address, amountUsdc], { account: wallet.account });
      await cUsdc.write.wrap([wallet.account.address, amountUsdc], { account: wallet.account });
      const now = await getBlockTime();
      await cUsdc.write.setOperator([saleContract.address, Number(now + 86400n * 30n)], {
        account: wallet.account,
      });
    };

    const createTestSale = async (opts?: {
      creator?: typeof seller;
      token?: `0x${string}`;
      skipMint?: boolean;
      title?: string;
      supply?: bigint;
      reservePrice?: bigint;
      maxBidPerWallet?: bigint;
      startOffset?: bigint;
      duration?: bigint;
      maxBidders?: number;
      bidBondWei?: bigint;
      priceTickSize?: bigint;
    }) => {
      const creator = opts?.creator ?? seller;
      const tokenAddr = opts?.token ?? saleToken.address;
      const supply = opts?.supply ?? 10_000n * UNIT;
      const reservePrice = opts?.reservePrice ?? 500_000n; // $0.50
      const maxBidPerWallet = opts?.maxBidPerWallet ?? 0n;
      const now = await getBlockTime();
      const startTime = opts?.startOffset !== undefined ? now + opts.startOffset : 0n;
      const endTime = (startTime === 0n ? now : startTime) + (opts?.duration ?? 3600n);
      const maxBidders = opts?.maxBidders ?? 16;
      const bidBondWei = opts?.bidBondWei ?? 0n;
      const priceTickSize = opts?.priceTickSize ?? 0n;

      if (!opts?.skipMint && tokenAddr === saleToken.address) {
        await saleToken.write.mint([creator.account.address, supply], {
          account: seller.account,
        });
      }
      if (tokenAddr === saleToken.address) {
        await saleToken.write.setOperator(
          [saleContract.address, Number(now + 86400n * 30n)],
          { account: creator.account }
        );
      }

      const saleId = await saleContract.read.saleCount();
      await saleContract.write.createSale(
        [
          opts?.title ?? "Genesis Sealed-Bid Sale",
          tokenAddr,
          supply,
          reservePrice,
          maxBidPerWallet,
          startTime,
          endTime,
          maxBidders,
          bidBondWei,
          priceTickSize,
        ],
        { account: creator.account }
      );
      return { saleId, startTime, endTime, supply };
    };

    const encryptBid = async (
      bidderAddress: `0x${string}`,
      bidAmount: bigint,
      maxPrice: bigint
    ) => {
      const { encryptedValues, inputProof } = await fhevm.client.encryptValues({
        values: [
          { type: "euint64", value: bidAmount },
          { type: "euint64", value: maxPrice },
        ],
        contractAddress: saleContract.address,
        userAddress: bidderAddress,
      });
      return {
        encBidAmount: encryptedValues[0] as `0x${string}`,
        encMaxPrice: encryptedValues[1] as `0x${string}`,
        inputProof: inputProof as `0x${string}`,
      };
    };

    const decryptClearingPrice = async (saleId: bigint) => {
      const handle = await saleContract.read.getEncryptedClearingPrice([saleId]);
      const pubDec = await fhevm.client.decryptPublicValuesWithSignatures({
        encryptedValues: [handle],
      });
      return {
        clearPrice: BigInt(pubDec.clearValues[0].value as bigint),
        proof: pubDec.checkSignaturesArgs.decryptionProof as `0x${string}`,
      };
    };

    const decryptFillRatio = async (saleId: bigint) => {
      const [demandHandle, supplyHandle] = await saleContract.read.getEncryptedFillRatioInputs([
        saleId,
      ]);
      const pubDec = await fhevm.client.decryptPublicValuesWithSignatures({
        encryptedValues: [demandHandle, supplyHandle],
      });
      return {
        clearFillDemand: BigInt(pubDec.clearValues[0].value as bigint),
        clearFillSupply: BigInt(pubDec.clearValues[1].value as bigint),
        proof: pubDec.checkSignaturesArgs.decryptionProof as `0x${string}`,
      };
    };

    const runTrustlessSettlement = async (
      saleId: bigint,
      settler: typeof alice = alice
    ) => {
      const bidderCount = await saleContract.read.getBidderCount([saleId]);
      if (bidderCount === 0n) {
        await saleContract.write.beginClearing([saleId], { account: settler.account });
        return saleContract.read.getSale([saleId]);
      }

      if (bidderCount <= 2n) {
        await saleContract.write.discoverClearing([saleId], { account: settler.account });
      } else {
        await saleContract.write.beginClearing([saleId], { account: settler.account });
        let demandCount = 0n;
        while (demandCount < bidderCount) {
          await saleContract.write.accumulateDemandBatch([saleId, 2n], {
            account: settler.account,
          });
          demandCount = (await saleContract.read.getSale([saleId])).demandCount;
        }
        await saleContract.write.computeClearingPrice([saleId], { account: settler.account });
      }

      const { clearPrice, proof } = await decryptClearingPrice(saleId);
      await saleContract.write.finalizeClearingPrice([saleId, clearPrice, proof], {
        account: settler.account,
      });

      if (bidderCount >= 3n) {
        const fill = await decryptFillRatio(saleId);
        await saleContract.write.finalizeFillRatio(
          [saleId, fill.clearFillDemand, fill.clearFillSupply, fill.proof],
          { account: settler.account }
        );
      }

      if (bidderCount <= 4n) {
        await saleContract.write.settleSale([saleId], { account: settler.account });
      } else {
        let status = (await saleContract.read.getSale([saleId])).status;
        while (status === 3) {
          await saleContract.write.settleBatch([saleId, 4n], { account: settler.account });
          status = (await saleContract.read.getSale([saleId])).status;
        }
      }
      return saleContract.read.getSale([saleId]);
    };

    const withdrawAllSellerFunds = async (saleId: bigint, who: typeof seller = seller) => {
      await saleContract.write.withdrawPaymentProceeds([saleId], { account: who.account });
      await saleContract.write.withdrawUnsoldTokens([saleId], { account: who.account });
    };

    const assertHcuSafe = async (hash: `0x${string}`) => {
      const hcu = await fhevm.computeTransactionHCU(hash);
      assert.ok(
        hcu.globalHCU <= HCU_TX_CAP,
        `tx HCU ${hcu.globalHCU} exceeds cap ${HCU_TX_CAP}`
      );
      assert.ok(
        hcu.maxHCUDepth <= HCU_DEPTH_CAP,
        `tx HCU depth ${hcu.maxHCUDepth} exceeds cap ${HCU_DEPTH_CAP}`
      );
      return hcu;
    };

    return {
      viem,
      fhevm,
      wallets,
      publicClient,
      testClient,
      seller,
      alice,
      bob,
      carol,
      dave,
      usdc,
      cUsdc,
      saleToken,
      saleContract,
      getBlockTime,
      fundBidder,
      createTestSale,
      encryptBid,
      decryptClearingPrice,
      decryptFillRatio,
      runTrustlessSettlement,
      withdrawAllSellerFunds,
      assertHcuSafe,
    };
  }

  it("1. Runs full end-to-end sealed-bid lifecycle with trustless FHE clearing, confidential allocations, refunds, and isolated seller withdrawals", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      carol,
      cUsdc,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
      withdrawAllSellerFunds,
    } = await deployFixture();

    await fundBidder(alice, 2_000n * UNIT);
    await fundBidder(bob, 1_000n * UNIT);
    await fundBidder(carol, 1_000n * UNIT);

    const { saleId } = await createTestSale({
      supply: 10_000n * UNIT,
      reservePrice: 500_000n,
      duration: 600n,
      priceTickSize: 250_000n,
    });

    const aliceEnc = await encryptBid(alice.account.address, 1_000n * UNIT, 2n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aliceEnc.encBidAmount, aliceEnc.encMaxPrice, aliceEnc.inputProof],
      { account: alice.account }
    );

    const bobEnc = await encryptBid(bob.account.address, 600n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, bobEnc.encBidAmount, bobEnc.encMaxPrice, bobEnc.inputProof],
      { account: bob.account }
    );

    const carolEnc = await encryptBid(carol.account.address, 500n * UNIT, 750_000n);
    await saleContract.write.submitBid(
      [saleId, carolEnc.encBidAmount, carolEnc.encMaxPrice, carolEnc.inputProof],
      { account: carol.account }
    );

    await testClient.increaseTime({ seconds: 700 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.closeSale([saleId], { account: alice.account });
    const sale = await runTrustlessSettlement(saleId, alice);

    // Undersubscribed: demand at reserve cannot fill 10,000 CBR, so clearing stays at $0.50.
    assert.equal(sale.clearingPrice, 500_000n);
    assert.equal(sale.status, 4); // Settled

    const aliceHandles = await saleContract.read.getMyBidHandles([saleId, alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: aliceHandles[2],
        contractAddress: saleContract.address,
        userAddress: alice.account.address,
      }),
      2_000n * UNIT
    );

    const carolHandles = await saleContract.read.getMyBidHandles([saleId, carol.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: carolHandles[2],
        contractAddress: saleContract.address,
        userAddress: carol.account.address,
      }),
      1_000n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: carolHandles[4],
        contractAddress: saleContract.address,
        userAddress: carol.account.address,
      }),
      0n
    );

    await saleContract.write.claim([saleId], { account: alice.account });
    await saleContract.write.claim([saleId], { account: bob.account });
    await saleContract.write.claim([saleId], { account: carol.account });

    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: saleToken.address,
        userAddress: alice.account.address,
      }),
      2_000n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([carol.account.address]),
        contractAddress: cUsdc.address,
        userAddress: carol.account.address,
      }),
      500n * UNIT
    );

    await withdrawAllSellerFunds(saleId, seller);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: cUsdc.address,
        userAddress: seller.account.address,
      }),
      2_100n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      5_800n * UNIT
    );
  });

  it("2. Verifies on-chain KMS public decryption of aggregate totals via FHE.checkSignatures (>= 3 bidders)", async () => {
    const {
      fhevm,
      testClient,
      alice,
      bob,
      carol,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 1_000n * UNIT);
    await fundBidder(bob, 1_000n * UNIT);
    await fundBidder(carol, 1_000n * UNIT);

    const { saleId } = await createTestSale({
      supply: 5_000n * UNIT,
      reservePrice: 500_000n,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    for (const [w, amt, p] of [
      [alice, 400n * UNIT, 1n * UNIT],
      [bob, 200n * UNIT, 500_000n],
      [carol, 100n * UNIT, 500_000n],
    ] as const) {
      const enc = await encryptBid(w.account.address, amt, p);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    const settled = await runTrustlessSettlement(saleId);
    assert.equal(settled.clearingPrice, 500_000n);

    const salePre = await saleContract.read.getSale([saleId]);
    assert.equal(salePre.publicTotalsEnabled, true);

    const [totalRaisedHandle, totalSoldHandle] = await saleContract.read.getEncryptedSaleTotals([
      saleId,
    ]);
    const pubDec = await fhevm.client.decryptPublicValuesWithSignatures({
      encryptedValues: [totalRaisedHandle, totalSoldHandle],
    });
    const clearRaised = BigInt(pubDec.clearValues[0].value as bigint);
    const clearSold = BigInt(pubDec.clearValues[1].value as bigint);
    assert.equal(clearRaised, 700n * UNIT);
    assert.equal(clearSold, 1_400n * UNIT);

    const proof = pubDec.checkSignaturesArgs.decryptionProof;

    await assert.rejects(
      saleContract.write.finalizePublicTotals([saleId, clearRaised + 1n, clearSold, proof])
    );

    await saleContract.write.finalizePublicTotals([saleId, clearRaised, clearSold, proof]);
    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.publicTotalsFinalized, true);
    assert.equal(sale.clearTotalRaised, 700n * UNIT);
    assert.equal(sale.clearTotalSold, 1_400n * UNIT);

    await assert.rejects(
      saleContract.write.finalizePublicTotals([saleId, clearRaised, clearSold, proof])
    );
  });

  it("3. Enforces strict FHE ACL isolation — other bidders and seller cannot decrypt Alice's bid or allocation", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 1_000n * UNIT);
    const { saleId } = await createTestSale({ duration: 300n });

    const aEnc = await encryptBid(alice.account.address, 500n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await runTrustlessSettlement(saleId);

    const aliceHandles = await saleContract.read.getMyBidHandles([saleId, alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: aliceHandles[0],
        contractAddress: saleContract.address,
        userAddress: alice.account.address,
      }),
      500n * UNIT
    );

    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: aliceHandles[0],
        contractAddress: saleContract.address,
        userAddress: bob.account.address,
      })
    );
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: aliceHandles[2],
        contractAddress: saleContract.address,
        userAddress: seller.account.address,
      })
    );
    await assert.rejects(
      fhevm.helpers.decryptPublicUint64({ euint64: aliceHandles[0] })
    );
  });

  it("4. Discovers an oversubscribed clearing price above reserve and conserves supply with 100% excess refunds", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      carol,
      cUsdc,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
      withdrawAllSellerFunds,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    const { saleId } = await createTestSale({
      supply: 500n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    for (const [w, amt, p] of [
      [alice, 400n * UNIT, 1_500_000n],
      [bob, 400n * UNIT, 1_500_000n],
      [carol, 300n * UNIT, 2n * UNIT],
    ] as const) {
      const enc = await encryptBid(w.account.address, amt, p);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    const sale = await runTrustlessSettlement(saleId);
    assert.equal(sale.clearingPrice, 1_500_000n);
    assert.equal(sale.proRataEnabled, true);
    assert.equal(sale.independentFills, true);
    // Demand at $1.50: floor(400/1.50)+floor(400/1.50)+floor(300/1.50) = 266+266+200 = 732
    assert.equal(sale.clearFillDemand, 732n);
    assert.equal(sale.clearFillSupply, 500n);

    await saleContract.write.claim([saleId], { account: alice.account });
    await saleContract.write.claim([saleId], { account: bob.account });
    await saleContract.write.claim([saleId], { account: carol.account });
    await withdrawAllSellerFunds(saleId, seller);

    const expectedWhole = {
      [alice.account.address]: (266n * 500n) / 732n,
      [bob.account.address]: (266n * 500n) / 732n,
      [carol.account.address]: (200n * 500n) / 732n,
    };

    let totalTokensWon = 0n;
    for (const w of [alice, bob, carol]) {
      const tok = await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([w.account.address]),
        contractAddress: saleToken.address,
        userAddress: w.account.address,
      });
      const usd = await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([w.account.address]),
        contractAddress: cUsdc.address,
        userAddress: w.account.address,
      });
      assert.equal(tok, expectedWhole[w.account.address] * UNIT);
      const spent = (tok / UNIT) * 1_500_000n;
      assert.equal(spent + usd, 500n * UNIT);
      totalTokensWon += tok;
    }
    assert.ok(totalTokensWon <= 500n * UNIT);

    const sellerUsd = await fhevm.helpers.decryptUint64({
      euint64: await cUsdc.read.confidentialBalanceOf([seller.account.address]),
      contractAddress: cUsdc.address,
      userAddress: seller.account.address,
    });
    assert.equal(sellerUsd, ((expectedWhole[alice.account.address] + expectedWhole[bob.account.address] + expectedWhole[carol.account.address]) * 1_500_000n));
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      2n * UNIT
    );
  });

  it("5. Enforces anti-whale maxBidPerWallet cap and ERC-7984 silent-zero insolvency protection", async () => {
    const {
      fhevm,
      testClient,
      alice,
      dave,
      cUsdc,
      saleContract,
      getBlockTime,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 1_000n * UNIT);
    const now = await getBlockTime();
    await cUsdc.write.setOperator([saleContract.address, Number(now + 86400n)], {
      account: dave.account,
    });

    const { saleId } = await createTestSale({
      supply: 1_000n * UNIT,
      reservePrice: 1n * UNIT,
      maxBidPerWallet: 250n * UNIT,
      duration: 300n,
    });

    const aEnc = await encryptBid(alice.account.address, 1_000n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );

    const dEnc = await encryptBid(dave.account.address, 200n * UNIT, 2n * UNIT);
    await saleContract.write.submitBid(
      [saleId, dEnc.encBidAmount, dEnc.encMaxPrice, dEnc.inputProof],
      { account: dave.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await runTrustlessSettlement(saleId);

    const aliceHandles = await saleContract.read.getMyBidHandles([saleId, alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: aliceHandles[0],
        contractAddress: saleContract.address,
        userAddress: alice.account.address,
      }),
      250n * UNIT
    );

    const daveHandles = await saleContract.read.getMyBidHandles([saleId, dave.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: daveHandles[0],
        contractAddress: saleContract.address,
        userAddress: dave.account.address,
      }),
      0n
    );
  });

  it("6. Enforces strict state machine, param validation, duplicate-bid, seller inability to override clearing, and double-claim guards", async () => {
    const {
      testClient,
      seller,
      alice,
      bob,
      carol,
      saleToken,
      saleContract,
      getBlockTime,
      fundBidder,
      createTestSale,
      encryptBid,
      decryptClearingPrice,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    await assert.rejects(
      createTestSale({ reservePrice: 2n * UNIT, maxBidPerWallet: 1n * UNIT })
    );
    await assert.rejects(createTestSale({ title: "A".repeat(129) }));

    const { saleId } = await createTestSale({
      startOffset: 100n,
      duration: 300n,
      reservePrice: 1n * UNIT,
      maxBidders: 2,
      priceTickSize: 250_000n,
    });

    const earlyEnc = await encryptBid(alice.account.address, 100n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, earlyEnc.encBidAmount, earlyEnc.encMaxPrice, earlyEnc.inputProof],
        { account: alice.account }
      )
    );

    await testClient.increaseTime({ seconds: 120 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.submitBid(
      [saleId, earlyEnc.encBidAmount, earlyEnc.encMaxPrice, earlyEnc.inputProof],
      { account: alice.account }
    );

    const dupEnc = await encryptBid(alice.account.address, 50n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, dupEnc.encBidAmount, dupEnc.encMaxPrice, dupEnc.inputProof],
        { account: alice.account }
      )
    );

    const bobEnc = await encryptBid(bob.account.address, 100n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, bobEnc.encBidAmount, bobEnc.encMaxPrice, bobEnc.inputProof],
      { account: bob.account }
    );

    const carolEnc = await encryptBid(carol.account.address, 100n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, carolEnc.encBidAmount, carolEnc.encMaxPrice, carolEnc.inputProof],
        { account: carol.account }
      )
    );

    await saleContract.write.closeSale([saleId], { account: seller.account });
    await saleContract.write.discoverClearing([saleId], { account: alice.account });

    const { clearPrice, proof } = await decryptClearingPrice(saleId);
    // Seller cannot substitute a different ladder tick or an off-ladder price.
    await assert.rejects(
      saleContract.write.finalizeClearingPrice([saleId, clearPrice + 250_000n, proof], {
        account: seller.account,
      })
    );
    await assert.rejects(
      saleContract.write.finalizeClearingPrice([saleId, 999_999n, proof], {
        account: seller.account,
      })
    );

    await saleContract.write.finalizeClearingPrice([saleId, clearPrice, proof], {
      account: alice.account,
    });
    // 2-bidder sale: public fill ratio is disabled; settlement starts immediately.
    await assert.rejects(
      saleContract.write.finalizeFillRatio([saleId, 1n, 1n, proof], { account: seller.account })
    );
    await saleContract.write.settleSale([saleId], { account: bob.account });
    await saleContract.write.claim([saleId], { account: alice.account });
    await assert.rejects(saleContract.write.claim([saleId], { account: alice.account }));
    await saleContract.write.withdrawPaymentProceeds([saleId], { account: seller.account });
    await assert.rejects(
      saleContract.write.withdrawPaymentProceeds([saleId], { account: seller.account })
    );

    void saleToken;
    void getBlockTime;
  });

  it("7. Supports permissionless paginated demand discovery and batch settlement (H-1 + L-2 overflow-safe batchSize)", async () => {
    const {
      fhevm,
      testClient,
      alice,
      bob,
      carol,
      dave,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      decryptClearingPrice,
      decryptFillRatio,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    const { saleId } = await createTestSale({
      supply: 2_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    for (const [w, amt, p] of [
      [alice, 200n * UNIT, 1n * UNIT],
      [bob, 300n * UNIT, 1_500_000n],
      [carol, 100n * UNIT, 2n * UNIT],
    ] as const) {
      const enc = await encryptBid(w.account.address, amt, p);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);

    await assert.rejects(
      saleContract.write.discoverClearing([saleId], { account: dave.account })
    );

    await saleContract.write.beginClearing([saleId], { account: dave.account });
    await saleContract.write.accumulateDemandBatch([saleId, 1n], { account: dave.account });
    assert.equal((await saleContract.read.getSale([saleId])).demandCount, 1n);

    await saleContract.write.accumulateDemandBatch([saleId, (1n << 255n)], {
      account: dave.account,
    });
    assert.equal((await saleContract.read.getSale([saleId])).demandCount, 3n);

    await saleContract.write.computeClearingPrice([saleId], { account: dave.account });
    const { clearPrice, proof } = await decryptClearingPrice(saleId);
    await saleContract.write.finalizeClearingPrice([saleId, clearPrice, proof], {
      account: dave.account,
    });
    const fill = await decryptFillRatio(saleId);
    await saleContract.write.finalizeFillRatio(
      [saleId, fill.clearFillDemand, fill.clearFillSupply, fill.proof],
      { account: dave.account }
    );

    await saleContract.write.settleBatch([saleId, 1n], { account: dave.account });
    assert.equal((await saleContract.read.getSale([saleId])).settledCount, 1n);

    await saleContract.write.settleBatch([saleId, (1n << 255n)], { account: dave.account });
    const finalSale = await saleContract.read.getSale([saleId]);
    assert.equal(finalSale.status, 4); // Settled
    assert.equal(finalSale.settledCount, 3n);

    await saleContract.write.claim([saleId], { account: carol.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([carol.account.address]),
        contractAddress: saleToken.address,
        userAddress: carol.account.address,
      }),
      100n * UNIT
    );
  });

  it("8. [C-1] Blocks zero-capital unfunded-sale drain, saleToken==paymentToken, and past/stale timestamps", async () => {
    const {
      fhevm,
      testClient,
      seller,
      dave,
      cUsdc,
      saleToken,
      saleContract,
      getBlockTime,
      createTestSale,
      runTrustlessSettlement,
      withdrawAllSellerFunds,
    } = await deployFixture();

    const { saleId: genesisId } = await createTestSale({
      supply: 10_000n * UNIT,
      duration: 3600n,
    });
    void genesisId;

    const now = await getBlockTime();

    await cUsdc.write.setOperator([saleContract.address, Number(now + 3600n)], {
      account: dave.account,
    });
    await assert.rejects(
      saleContract.write.createSale(
        ["Bad Sale", cUsdc.address, 100n * UNIT, 1n * UNIT, 0n, 0n, now + 600n, 8, 0n, 0n],
        { account: dave.account }
      )
    );

    await saleToken.write.setOperator([saleContract.address, Number(now + 3600n)], {
      account: dave.account,
    });
    await assert.rejects(
      saleContract.write.createSale(
        ["Past Sale", saleToken.address, 100n * UNIT, 1n * UNIT, 0n, now - 200n, now - 10n, 8, 0n, 0n],
        { account: dave.account }
      )
    );

    await assert.rejects(
      saleContract.write.createSale(
        ["Stale Start", saleToken.address, 100n * UNIT, 1n * UNIT, 0n, now - 600n, now + 600n, 8, 0n, 0n],
        { account: dave.account }
      )
    );

    const { saleId: attackerSaleId } = await createTestSale({
      creator: dave,
      skipMint: true,
      title: "Unfunded Attack Sale",
      supply: 10_000n * UNIT,
      duration: 120n,
    });

    await testClient.increaseTime({ seconds: 200 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([attackerSaleId], { account: dave.account });
    await runTrustlessSettlement(attackerSaleId, dave);
    await withdrawAllSellerFunds(attackerSaleId, dave);

    const daveBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([dave.account.address]),
      contractAddress: saleToken.address,
      userAddress: dave.account.address,
    });
    assert.equal(daveBal, 0n);

    await testClient.increaseTime({ seconds: 4000 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([0n], { account: seller.account });
    await runTrustlessSettlement(0n, seller);
    await withdrawAllSellerFunds(0n, seller);

    const sellerBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
      contractAddress: saleToken.address,
      userAddress: seller.account.address,
    });
    assert.equal(sellerBal, 10_000n * UNIT);
  });

  it("9. [H-1 + H-2] Emergency timeout cancellation refunds 100% of cUSDC + bidBondWei and returns seller tokens", async () => {
    const {
      fhevm,
      publicClient,
      testClient,
      seller,
      alice,
      cUsdc,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    const bond = 1_000_000_000_000_000n; // 0.001 ETH

    const { saleId } = await createTestSale({
      supply: 1_000n * UNIT,
      duration: 300n,
      bidBondWei: bond,
    });

    const enc = await encryptBid(alice.account.address, 400n * UNIT, 1n * UNIT);

    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: alice.account, value: 0n }
      )
    );

    await saleContract.write.submitBid(
      [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
      { account: alice.account, value: bond }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await assert.rejects(
      saleContract.write.cancelUnsettledSale([saleId], { account: alice.account })
    );

    await testClient.increaseTime({ seconds: 7 * 86400 + 10 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.cancelUnsettledSale([saleId], { account: alice.account });
    assert.equal((await saleContract.read.getSale([saleId])).status, 5); // Cancelled

    const ethBefore = await publicClient.getBalance({ address: alice.account.address });
    const txHash = await saleContract.write.claimRefund([saleId], { account: alice.account });
    const rcpt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    const ethAfter = await publicClient.getBalance({ address: alice.account.address });
    const gasPaid = rcpt.gasUsed * rcpt.effectiveGasPrice;
    assert.equal(ethAfter + gasPaid - ethBefore, bond);

    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: cUsdc.address,
        userAddress: alice.account.address,
      }),
      500n * UNIT
    );

    await saleContract.write.withdrawCancelledTokens([saleId], { account: seller.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      1_000n * UNIT
    );
  });

  it("10. [M-1] Isolates cUSDC refunds from a broken/reverting saleToken", async () => {
    const {
      viem,
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      cUsdc,
      saleContract,
      getBlockTime,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    const brokenToken = await viem.deployContract("MockRevertingSaleToken");
    const now = await getBlockTime();
    await brokenToken.write.setOperator([saleContract.address, Number(now + 86400n)], {
      account: seller.account,
    });

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);

    const { saleId } = await createTestSale({
      token: brokenToken.address,
      skipMint: true,
      supply: 1_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    for (const w of [alice, bob]) {
      const enc = await encryptBid(w.account.address, 300n * UNIT, 500_000n);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await runTrustlessSettlement(saleId);

    await brokenToken.write.setFailTransfers([true]);

    await saleContract.write.claimRefund([saleId], { account: alice.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: cUsdc.address,
        userAddress: alice.account.address,
      }),
      500n * UNIT
    );

    await saleContract.write.claim([saleId], { account: bob.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([bob.account.address]),
        contractAddress: cUsdc.address,
        userAddress: bob.account.address,
      }),
      500n * UNIT
    );
  });

  it("11. [M-3] Enforces 3-bidder k-anonymity gate on public aggregate totals", async () => {
    const {
      fhevm,
      testClient,
      alice,
      bob,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);

    const { saleId } = await createTestSale({ duration: 300n, reservePrice: 1n * UNIT });

    for (const w of [alice, bob]) {
      const enc = await encryptBid(w.account.address, 200n * UNIT, 1n * UNIT);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await runTrustlessSettlement(saleId);

    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.publicTotalsEnabled, false);

    const [totalRaisedHandle] = await saleContract.read.getEncryptedSaleTotals([saleId]);
    await assert.rejects(
      fhevm.helpers.decryptPublicUint64({ euint64: totalRaisedHandle })
    );
    await assert.rejects(
      saleContract.write.finalizePublicTotals([saleId, 400n * UNIT, 400n * UNIT, "0x"])
    );
  });

  it("12. [M-4 + Judge UX] Enforces uint64 supply cap and lets ANY non-deployer faucetMint & run a full sale", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      cUsdc,
      saleToken,
      saleContract,
      getBlockTime,
      fundBidder,
      encryptBid,
      runTrustlessSettlement,
      withdrawAllSellerFunds,
    } = await deployFixture();

    await assert.rejects(
      saleToken.write.faucetMint([1_000_001n * UNIT], { account: alice.account })
    );

    const supply = 5_000n * UNIT;
    await saleToken.write.faucetMint([supply], { account: alice.account });
    const now = await getBlockTime();
    await saleToken.write.setOperator([saleContract.address, Number(now + 3600n)], {
      account: alice.account,
    });
    const saleId = await saleContract.read.saleCount();
    await saleContract.write.createSale(
      [
        "Judge Test Sale by Alice",
        saleToken.address,
        supply,
        1n * UNIT,
        0n,
        0n,
        now + 300n,
        16,
        0n,
        250_000n,
      ],
      { account: alice.account }
    );

    await fundBidder(bob, 300n * UNIT);
    const enc = await encryptBid(bob.account.address, 250n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
      { account: bob.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId], { account: bob.account });
    const sale = await runTrustlessSettlement(saleId, bob);
    assert.equal(sale.clearingPrice, 1n * UNIT);
    await withdrawAllSellerFunds(saleId, alice);

    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: cUsdc.address,
        userAddress: alice.account.address,
      }),
      250n * UNIT
    );

    const maxU64 = (1n << 64n) - 1n;
    await assert.rejects(
      saleToken.write.mint([seller.account.address, maxU64], { account: seller.account })
    );
  });

  it("13. Handles 0-bidder sale cleanly (settle at reserve + seller recovers 100% escrowed tokens, k-anonymity false)", async () => {
    const {
      fhevm,
      testClient,
      seller,
      saleToken,
      saleContract,
      createTestSale,
      runTrustlessSettlement,
      withdrawAllSellerFunds,
    } = await deployFixture();

    const { saleId } = await createTestSale({
      supply: 4_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 180n,
    });

    await testClient.increaseTime({ seconds: 200 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.closeSale([saleId]);
    const sale = await runTrustlessSettlement(saleId, seller);
    assert.equal(sale.status, 4); // Settled
    assert.equal(sale.clearingPrice, 1n * UNIT);
    assert.equal(sale.publicTotalsEnabled, false);

    await withdrawAllSellerFunds(saleId, seller);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      4_000n * UNIT
    );
  });

  it("14. Enforces UsePaginatedSettlement for >4 bidders and settles accurately across demand + settlement batches", async () => {
    const {
      fhevm,
      wallets,
      testClient,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      decryptClearingPrice,
      decryptFillRatio,
      assertHcuSafe,
      publicClient,
    } = await deployFixture();

    const bidders = wallets.slice(1, 10); // 9 distinct bidders
    assert.equal(bidders.length, 9);

    const { saleId } = await createTestSale({
      supply: 5_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 600n,
      maxBidders: 16,
      priceTickSize: 250_000n,
    });

    for (const w of bidders) {
      await fundBidder(w, 200n * UNIT);
      const enc = await encryptBid(w.account.address, 100n * UNIT, 1n * UNIT);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 700 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);

    await saleContract.write.beginClearing([saleId], { account: bidders[0].account });
    for (let i = 0; i < 5; i++) {
      const hash = await saleContract.write.accumulateDemandBatch([saleId, 2n], {
        account: bidders[0].account,
      });
      await publicClient.waitForTransactionReceipt({ hash });
      await assertHcuSafe(hash);
    }
    await saleContract.write.computeClearingPrice([saleId], { account: bidders[1].account });
    const { clearPrice, proof } = await decryptClearingPrice(saleId);
    assert.equal(clearPrice, 1n * UNIT);
    await saleContract.write.finalizeClearingPrice([saleId, clearPrice, proof], {
      account: bidders[1].account,
    });
    const fill = await decryptFillRatio(saleId);
    await saleContract.write.finalizeFillRatio(
      [saleId, fill.clearFillDemand, fill.clearFillSupply, fill.proof],
      { account: bidders[1].account }
    );

    await assert.rejects(
      saleContract.write.settleSale([saleId], { account: bidders[0].account })
    );

    const batch1 = await saleContract.write.settleBatch([saleId, 4n], {
      account: bidders[0].account,
    });
    await publicClient.waitForTransactionReceipt({ hash: batch1 });
    await assertHcuSafe(batch1);
    await saleContract.write.settleBatch([saleId, 4n], { account: bidders[1].account });
    await saleContract.write.settleBatch([saleId, 4n], { account: bidders[2].account });

    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.status, 4); // Settled
    assert.equal(sale.settledCount, 9n);
    assert.equal(sale.publicTotalsEnabled, true);

    const [raisedH, soldH] = await saleContract.read.getEncryptedSaleTotals([saleId]);
    const pubDec = await fhevm.client.decryptPublicValuesWithSignatures({
      encryptedValues: [raisedH, soldH],
    });
    assert.equal(BigInt(pubDec.clearValues[0].value as bigint), 900n * UNIT);
    assert.equal(BigInt(pubDec.clearValues[1].value as bigint), 900n * UNIT);

    await saleContract.write.claim([saleId], { account: bidders[8].account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([bidders[8].account.address]),
        contractAddress: saleToken.address,
        userAddress: bidders[8].account.address,
      }),
      100n * UNIT
    );
  });

  it("15. Covers exact-fill, zero-amount encrypted bid, post-endTime bid revert, and independent claimRefund + claimTokens", async () => {
    const {
      fhevm,
      testClient,
      alice,
      bob,
      carol,
      cUsdc,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    const { saleId } = await createTestSale({
      supply: 500n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    const aEnc = await encryptBid(alice.account.address, 500n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );

    const bEnc = await encryptBid(bob.account.address, 0n, 2n * UNIT);
    await saleContract.write.submitBid(
      [saleId, bEnc.encBidAmount, bEnc.encMaxPrice, bEnc.inputProof],
      { account: bob.account }
    );

    await testClient.increaseTime({ seconds: 350 });
    await testClient.mine({ blocks: 1 });
    const cEnc = await encryptBid(carol.account.address, 100n * UNIT, 2n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, cEnc.encBidAmount, cEnc.encMaxPrice, cEnc.inputProof],
        { account: carol.account }
      )
    );

    await saleContract.write.closeSale([saleId]);
    const sale = await runTrustlessSettlement(saleId);
    assert.equal(sale.clearingPrice, 1n * UNIT);

    await saleContract.write.claimRefund([saleId], { account: alice.account });
    await assert.rejects(saleContract.write.claimRefund([saleId], { account: alice.account }));

    await saleContract.write.claimTokens([saleId], { account: alice.account });
    await assert.rejects(saleContract.write.claimTokens([saleId], { account: alice.account }));
    await assert.rejects(saleContract.write.claim([saleId], { account: alice.account }));

    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: saleToken.address,
        userAddress: alice.account.address,
      }),
      500n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([bob.account.address]),
        contractAddress: cUsdc.address,
        userAddress: bob.account.address,
      }),
      500n * UNIT
    );
  });

  it("16. Clears at reserve when undersubscribed, at the exact-fill tick, and at a boundary maxPrice equal to the tick", async () => {
    const {
      testClient,
      alice,
      bob,
      carol,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 1_000n * UNIT);
    await fundBidder(bob, 1_000n * UNIT);
    await fundBidder(carol, 1_000n * UNIT);

    // Undersubscribed at every tick -> reserve
    const under = await createTestSale({
      supply: 5_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });
    for (const w of [alice, bob]) {
      const enc = await encryptBid(w.account.address, 200n * UNIT, 2n * UNIT);
      await saleContract.write.submitBid(
        [under.saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    // Exact fill at $1.50: Alice 300 + Bob 300 = 400 tokens? 450/1.50 = 300 each = 600 > 400
    // Use supply 400, Alice $300 @ $1.50 => 200 tokens, Bob $300 @ $1.50 => 200 tokens. Exact 400.
    const exact = await createTestSale({
      supply: 400n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });
    for (const w of [alice, bob]) {
      const enc = await encryptBid(w.account.address, 300n * UNIT, 1_500_000n);
      await saleContract.write.submitBid(
        [exact.saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    // Boundary: Carol maxPrice == $1.25 tick must qualify at that tick.
    const boundary = await createTestSale({
      supply: 100n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });
    const cEnc = await encryptBid(carol.account.address, 250n * UNIT, 1_250_000n);
    await saleContract.write.submitBid(
      [boundary.saleId, cEnc.encBidAmount, cEnc.encMaxPrice, cEnc.inputProof],
      { account: carol.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.closeSale([under.saleId]);
    const underSale = await runTrustlessSettlement(under.saleId);
    assert.equal(underSale.clearingPrice, 1n * UNIT);

    await saleContract.write.closeSale([exact.saleId]);
    const exactSale = await runTrustlessSettlement(exact.saleId);
    // Demand at $1.50 = 400 exactly; demand at $1.75 = 0 because maxPrice is $1.50.
    assert.equal(exactSale.clearingPrice, 1_500_000n);

    await saleContract.write.closeSale([boundary.saleId]);
    const boundarySale = await runTrustlessSettlement(boundary.saleId);
    // maxPrice equals the $1.25 tick, so Carol still qualifies there: 250 / 1.25 = 200 >= 100.
    // She does not qualify at $1.50, so the highest filling tick is $1.25.
    assert.equal(boundarySale.clearingPrice, 1_250_000n);
  });

  it("17. [V3-2] Isolates seller cUSDC proceeds from a reverting sale token unsold-token withdrawal", async () => {
    const {
      viem,
      fhevm,
      testClient,
      seller,
      alice,
      cUsdc,
      saleContract,
      getBlockTime,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    const brokenToken = await viem.deployContract("MockRevertingSaleToken");
    const now = await getBlockTime();
    await brokenToken.write.setOperator([saleContract.address, Number(now + 86400n)], {
      account: seller.account,
    });

    await fundBidder(alice, 500n * UNIT);
    const { saleId } = await createTestSale({
      token: brokenToken.address,
      skipMint: true,
      supply: 1_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    const enc = await encryptBid(alice.account.address, 200n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
      { account: alice.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await runTrustlessSettlement(saleId);

    await brokenToken.write.setFailTransfers([true]);

    await saleContract.write.withdrawPaymentProceeds([saleId], { account: seller.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: cUsdc.address,
        userAddress: seller.account.address,
      }),
      200n * UNIT
    );

    await assert.rejects(
      saleContract.write.withdrawUnsoldTokens([saleId], { account: seller.account })
    );
    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.paymentProceedsWithdrawn, true);
    assert.equal(sale.unsoldTokensWithdrawn, false);
  });

  it("18. Allocates oversubscribed 3+ bidder sales pro-rata, refunds unfilled cUSDC, and keeps rounding dust unsold", async () => {
    const {
      fhevm,
      testClient,
      alice,
      bob,
      carol,
      cUsdc,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    // Supply 100. Demand at $1.00: 40+40+30 = 110 > 100.
    const { saleId } = await createTestSale({
      supply: 100n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    for (const [w, amt] of [
      [alice, 40n * UNIT],
      [bob, 40n * UNIT],
      [carol, 30n * UNIT],
    ] as const) {
      const enc = await encryptBid(w.account.address, amt, 1n * UNIT);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    const sale = await runTrustlessSettlement(saleId);
    assert.equal(sale.clearingPrice, 1n * UNIT);
    assert.equal(sale.proRataEnabled, true);
    assert.equal(sale.clearFillDemand, 110n);
    assert.equal(sale.clearFillSupply, 100n);

    const expected = {
      [alice.account.address]: (40n * 100n) / 110n, // 36
      [bob.account.address]: (40n * 100n) / 110n, // 36
      [carol.account.address]: (30n * 100n) / 110n, // 27
    };

    let sold = 0n;
    for (const w of [alice, bob, carol]) {
      await saleContract.write.claim([saleId], { account: w.account });
      const tok = await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([w.account.address]),
        contractAddress: saleToken.address,
        userAddress: w.account.address,
      });
      const usd = await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([w.account.address]),
        contractAddress: cUsdc.address,
        userAddress: w.account.address,
      });
      assert.equal(tok, expected[w.account.address] * UNIT);
      const spent = tok; // clearing price is $1.00
      assert.equal(usd, 500n * UNIT - spent);
      sold += tok;
    }
    // 36+36+27 = 99; 1 CBR of rounding dust remains unsold.
    assert.equal(sold, 99n * UNIT);
    assert.ok(sold <= 100n * UNIT);
  });

  it("19. Gives 100% fills on undersubscribed and exact-fill sales", async () => {
    const {
      fhevm,
      testClient,
      alice,
      bob,
      carol,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    const under = await createTestSale({
      supply: 1_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });
    for (const [w, amt] of [
      [alice, 100n * UNIT],
      [bob, 100n * UNIT],
      [carol, 100n * UNIT],
    ] as const) {
      const enc = await encryptBid(w.account.address, amt, 1n * UNIT);
      await saleContract.write.submitBid(
        [under.saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    const exact = await createTestSale({
      supply: 300n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });
    for (const [w, amt] of [
      [alice, 100n * UNIT],
      [bob, 100n * UNIT],
      [carol, 100n * UNIT],
    ] as const) {
      const enc = await encryptBid(w.account.address, amt, 1n * UNIT);
      await saleContract.write.submitBid(
        [exact.saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.closeSale([under.saleId]);
    const underSale = await runTrustlessSettlement(under.saleId);
    assert.equal(underSale.proRataEnabled, false);
    assert.equal(underSale.independentFills, true);

    await saleContract.write.closeSale([exact.saleId]);
    const exactSale = await runTrustlessSettlement(exact.saleId);
    assert.equal(exactSale.proRataEnabled, false);
    assert.equal(exactSale.clearFillDemand, 300n);
    assert.equal(exactSale.clearFillSupply, 300n);

    for (const saleId of [under.saleId, exact.saleId]) {
      for (const w of [alice, bob, carol]) {
        await saleContract.write.claim([saleId], { account: w.account });
      }
    }

    // Alice claimed 100 from undersubscribed + 100 from exact-fill = 200 CBR
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: saleToken.address,
        userAddress: alice.account.address,
      }),
      200n * UNIT
    );
  });

  it("20. Keeps < 3 bidder demand private and never publishes a fill ratio", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
      runTrustlessSettlement,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);

    const { saleId } = await createTestSale({
      supply: 100n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
      priceTickSize: 250_000n,
    });

    for (const w of [alice, bob]) {
      const enc = await encryptBid(w.account.address, 80n * UNIT, 1n * UNIT);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: w.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    const sale = await runTrustlessSettlement(saleId);

    assert.equal(sale.independentFills, false);
    assert.equal(sale.proRataEnabled, false);
    assert.equal(sale.clearFillDemand, 0n);
    assert.equal(sale.clearFillSupply, 0n);
    assert.equal(sale.publicTotalsEnabled, false);

    const [demandHandle] = await saleContract.read.getEncryptedFillRatioInputs([saleId]);
    await assert.rejects(fhevm.helpers.decryptPublicUint64({ euint64: demandHandle }));
    await assert.rejects(
      saleContract.write.finalizeFillRatio([saleId, 160n, 100n, "0x"], { account: seller.account })
    );

    await saleContract.write.claim([saleId], { account: alice.account });
    await saleContract.write.claim([saleId], { account: bob.account });
    const aliceTok = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([alice.account.address]),
      contractAddress: saleToken.address,
      userAddress: alice.account.address,
    });
    const bobTok = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([bob.account.address]),
      contractAddress: saleToken.address,
      userAddress: bob.account.address,
    });
    assert.equal(aliceTok + bobTok, 100n * UNIT);

    const aliceHandles = await saleContract.read.getMyBidHandles([saleId, alice.account.address]);
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: aliceHandles[2],
        contractAddress: saleContract.address,
        userAddress: bob.account.address,
      })
    );
  });
});
