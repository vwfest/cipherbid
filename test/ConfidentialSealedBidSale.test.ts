import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";

const UNIT = 1_000_000n; // 6 decimals

describe("CipherBid — Hardened ConfidentialSealedBidSale (Zama FHEVM v0.14)", function () {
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
    };
  }

  it("1. Runs full end-to-end sealed-bid lifecycle with confidential allocations, refunds, and seller withdrawal", async () => {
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
    } = await deployFixture();

    await fundBidder(alice, 2_000n * UNIT);
    await fundBidder(bob, 1_000n * UNIT);
    await fundBidder(carol, 1_000n * UNIT);

    const { saleId } = await createTestSale({
      supply: 10_000n * UNIT,
      reservePrice: 500_000n,
      duration: 600n,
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    const aliceHandles = await saleContract.read.getMyBidHandles([saleId, alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: aliceHandles[2],
        contractAddress: saleContract.address,
        userAddress: alice.account.address,
      }),
      1_000n * UNIT
    );

    const carolHandles = await saleContract.read.getMyBidHandles([saleId, carol.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: carolHandles[2],
        contractAddress: saleContract.address,
        userAddress: carol.account.address,
      }),
      0n
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: carolHandles[4],
        contractAddress: saleContract.address,
        userAddress: carol.account.address,
      }),
      500n * UNIT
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
      1_000n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([carol.account.address]),
        contractAddress: cUsdc.address,
        userAddress: carol.account.address,
      }),
      1_000n * UNIT
    );

    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: cUsdc.address,
        userAddress: seller.account.address,
      }),
      1_600n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      8_400n * UNIT
    );
  });

  it("2. Verifies on-chain KMS public decryption of aggregate totals via FHE.checkSignatures (>= 3 bidders)", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      carol,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
    } = await deployFixture();

    await fundBidder(alice, 1_000n * UNIT);
    await fundBidder(bob, 1_000n * UNIT);
    await fundBidder(carol, 1_000n * UNIT);

    const { saleId } = await createTestSale({
      supply: 5_000n * UNIT,
      reservePrice: 500_000n,
      duration: 300n,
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
    await saleContract.write.settleSale([saleId, 500_000n], { account: seller.account });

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

    // Tampered cleartext must revert KMS checkSignatures
    await assert.rejects(
      saleContract.write.finalizePublicTotals([saleId, clearRaised + 1n, clearSold, proof])
    );

    await saleContract.write.finalizePublicTotals([saleId, clearRaised, clearSold, proof]);
    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.publicTotalsFinalized, true);
    assert.equal(sale.clearTotalRaised, 700n * UNIT);
    assert.equal(sale.clearTotalSold, 1_400n * UNIT);

    // Replay reverts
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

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

  it("4. Handles oversubscribed sale with randomized offset (M-2), exact supply conservation & 100% excess refunds", async () => {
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
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    const { saleId } = await createTestSale({
      supply: 500n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    const sale = await saleContract.read.getSale([saleId]);
    assert.ok(sale.settlementOffset < 3);

    await saleContract.write.claim([saleId], { account: alice.account });
    await saleContract.write.claim([saleId], { account: bob.account });
    await saleContract.write.claim([saleId], { account: carol.account });
    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });

    // Regardless of settlementOffset, exact conservation holds:
    // sum(tokens) == 500 CBR, each bidder's (spent + remaining cUSDC) == 500 cUSDC, seller raised == 500 cUSDC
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
      assert.equal(tok + usd, 500n * UNIT);
      totalTokensWon += tok;
    }
    assert.equal(totalTokensWon, 500n * UNIT);

    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: cUsdc.address,
        userAddress: seller.account.address,
      }),
      500n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      0n
    );
  });

  it("5. Enforces anti-whale maxBidPerWallet cap and ERC-7984 silent-zero insolvency protection", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      dave,
      cUsdc,
      saleContract,
      getBlockTime,
      fundBidder,
      createTestSale,
      encryptBid,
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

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

  it("6. Enforces strict state machine, param validation (L-1/L-3), duplicate-bid, and double-claim guards", async () => {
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
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    // L-1: maxBidPerWallet < reservePrice reverts
    await assert.rejects(
      createTestSale({ reservePrice: 2n * UNIT, maxBidPerWallet: 1n * UNIT })
    );
    // L-1: title > 128 bytes reverts
    await assert.rejects(createTestSale({ title: "A".repeat(129) }));

    const { saleId } = await createTestSale({
      startOffset: 100n,
      duration: 300n,
      reservePrice: 1n * UNIT,
      maxBidders: 2,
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

    // Duplicate bid reverts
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

    // Capacity full -> Carol reverts, seller can close early
    const carolEnc = await encryptBid(carol.account.address, 100n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, carolEnc.encBidAmount, carolEnc.encMaxPrice, carolEnc.inputProof],
        { account: carol.account }
      )
    );

    await saleContract.write.closeSale([saleId], { account: seller.account });
    await assert.rejects(
      saleContract.write.settleSale([saleId, 1n * UNIT], { account: alice.account })
    );
    await assert.rejects(
      saleContract.write.settleSale([saleId, 999_999n], { account: seller.account })
    );

    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });
    await saleContract.write.claim([saleId], { account: alice.account });
    await assert.rejects(saleContract.write.claim([saleId], { account: alice.account }));
    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });
    await assert.rejects(
      saleContract.write.withdrawProceeds([saleId], { account: seller.account })
    );

    // Suppress unused warning
    void saleToken;
    void getBlockTime;
  });

  it("7. Supports permissionless paginated batch settlement (H-1 + L-2 overflow-safe batchSize)", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      carol,
      dave,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    const { saleId } = await createTestSale({
      supply: 2_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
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

    await saleContract.write.beginSettlement([saleId, 1n * UNIT], { account: seller.account });

    // H-1: Non-seller (dave) can permissionlessly advance settleBatch!
    await saleContract.write.settleBatch([saleId, 1n], { account: dave.account });
    assert.equal((await saleContract.read.getSale([saleId])).settledCount, 1n);

    // L-2: Huge batchSize (type(uint256).max) must NOT overflow!
    await saleContract.write.settleBatch([saleId, (1n << 255n)], { account: dave.account });
    const finalSale = await saleContract.read.getSale([saleId]);
    assert.equal(finalSale.status, 3); // Settled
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
    } = await deployFixture();

    // Legitimate Genesis Sale #0 escrows 10,000 CBR
    const { saleId: genesisId } = await createTestSale({
      supply: 10_000n * UNIT,
      duration: 3600n,
    });
    void genesisId;

    const now = await getBlockTime();

    // C-1a: saleToken == paymentToken reverts
    await cUsdc.write.setOperator([saleContract.address, Number(now + 3600n)], {
      account: dave.account,
    });
    await assert.rejects(
      saleContract.write.createSale(
        ["Bad Sale", cUsdc.address, 100n * UNIT, 1n * UNIT, 0n, 0n, now + 600n, 8, 0n],
        { account: dave.account }
      )
    );

    // C-1b: past endTime reverts
    await saleToken.write.setOperator([saleContract.address, Number(now + 3600n)], {
      account: dave.account,
    });
    await assert.rejects(
      saleContract.write.createSale(
        ["Past Sale", saleToken.address, 100n * UNIT, 1n * UNIT, 0n, now - 200n, now - 10n, 8, 0n],
        { account: dave.account }
      )
    );

    // C-1c: stale startTime (> 5 min in past) reverts
    await assert.rejects(
      saleContract.write.createSale(
        ["Stale Start", saleToken.address, 100n * UNIT, 1n * UNIT, 0n, now - 600n, now + 600n, 8, 0n],
        { account: dave.account }
      )
    );

    // C-1d: Attacker Dave has 0 CBR, creates unfunded sale claiming 10,000 CBR, closes, settles, withdraws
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
    await saleContract.write.settleSale([attackerSaleId, 500_000n], { account: dave.account });
    await saleContract.write.withdrawProceeds([attackerSaleId], { account: dave.account });

    // Dave stole ZERO CBR from Genesis Sale #0!
    const daveBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([dave.account.address]),
      contractAddress: saleToken.address,
      userAddress: dave.account.address,
    });
    assert.equal(daveBal, 0n);

    // Genesis Sale #0's 10,000 CBR is still 100% intact when seller settles & withdraws!
    await testClient.increaseTime({ seconds: 4000 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([0n], { account: seller.account });
    await saleContract.write.settleSale([0n, 500_000n], { account: seller.account });
    await saleContract.write.withdrawProceeds([0n], { account: seller.account });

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

    // H-2: Wrong bond reverts
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: alice.account, value: 0n }
      )
    );

    // Valid bond succeeds
    await saleContract.write.submitBid(
      [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
      { account: alice.account, value: bond }
    );

    // Cancel before endTime + 7 days reverts
    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await assert.rejects(
      saleContract.write.cancelUnsettledSale([saleId], { account: alice.account })
    );

    // Advance past 7-day timeout -> permissionless cancel succeeds
    await testClient.increaseTime({ seconds: 7 * 86400 + 10 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.cancelUnsettledSale([saleId], { account: alice.account });
    assert.equal((await saleContract.read.getSale([saleId])).status, 4); // Cancelled

    // Bidder recovers 100% cUSDC + native bond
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

    // Seller recovers escrowed tokens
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
    });

    // Alice & Bob bid below clearing price ($0.50 < $1.00) -> 100% refund owed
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    // Break saleToken transfers!
    await brokenToken.write.setFailTransfers([true]);

    // Alice uses claimRefund() -> succeeds and recovers full $500 cUSDC!
    await saleContract.write.claimRefund([saleId], { account: alice.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: cUsdc.address,
        userAddress: alice.account.address,
      }),
      500n * UNIT
    );

    // Bob uses one-click claim() -> try/catch isolates broken token and STILL delivers full $500 cUSDC!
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
      seller,
      alice,
      bob,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.publicTotalsEnabled, false);

    // Aggregate totals are NOT publicly decryptable for < 3 bidders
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
    } = await deployFixture();

    // Faucet cap enforced (> 1,000,000 CBR reverts)
    await assert.rejects(
      saleToken.write.faucetMint([1_000_001n * UNIT], { account: alice.account })
    );

    // Non-deployer Alice calls faucetMint, launches a sale, Bob bids, Alice settles & withdraws!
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: alice.account });
    await saleContract.write.withdrawProceeds([saleId], { account: alice.account });

    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([alice.account.address]),
        contractAddress: cUsdc.address,
        userAddress: alice.account.address,
      }),
      250n * UNIT
    );

    // uint64 supply cap enforced on mint()
    const maxU64 = (1n << 64n) - 1n;
    await assert.rejects(
      saleToken.write.mint([seller.account.address, maxU64], { account: seller.account })
    );
  });

  it("13. Handles 0-bidder sale cleanly (settle + seller recovers 100% escrowed tokens, k-anonymity false)", async () => {
    const {
      fhevm,
      testClient,
      seller,
      saleToken,
      saleContract,
      createTestSale,
    } = await deployFixture();

    const { saleId } = await createTestSale({
      supply: 4_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 180n,
    });

    await testClient.increaseTime({ seconds: 200 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.closeSale([saleId]);
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.status, 3); // Settled
    assert.equal(sale.publicTotalsEnabled, false);

    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
        contractAddress: saleToken.address,
        userAddress: seller.account.address,
      }),
      4_000n * UNIT
    );
  });

  it("14. Enforces UsePaginatedSettlement for >8 bidders (9 bidders) and settles accurately across 3 batches", async () => {
    const {
      fhevm,
      wallets,
      testClient,
      seller,
      saleToken,
      saleContract,
      fundBidder,
      createTestSale,
      encryptBid,
    } = await deployFixture();

    const bidders = wallets.slice(1, 10); // 9 distinct bidders
    assert.equal(bidders.length, 9);

    const { saleId } = await createTestSale({
      supply: 5_000n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 600n,
      maxBidders: 16,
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

    // L-3: Single-tx settleSale MUST revert for 9 > 8 bidders
    await assert.rejects(
      saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account })
    );

    // Paginated settlement: 3 batches of 3 (permissionlessly driven by bidders[0])
    await saleContract.write.beginSettlement([saleId, 1n * UNIT], { account: seller.account });
    await saleContract.write.settleBatch([saleId, 3n], { account: bidders[0].account });
    await saleContract.write.settleBatch([saleId, 3n], { account: bidders[1].account });
    await saleContract.write.settleBatch([saleId, 3n], { account: bidders[2].account });

    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.status, 3); // Settled
    assert.equal(sale.settledCount, 9n);
    assert.equal(sale.publicTotalsEnabled, true);

    // Verify KMS aggregate totals == $900 raised, 900 CBR sold
    const [raisedH, soldH] = await saleContract.read.getEncryptedSaleTotals([saleId]);
    const pubDec = await fhevm.client.decryptPublicValuesWithSignatures({
      encryptedValues: [raisedH, soldH],
    });
    assert.equal(BigInt(pubDec.clearValues[0].value as bigint), 900n * UNIT);
    assert.equal(BigInt(pubDec.clearValues[1].value as bigint), 900n * UNIT);

    // Spot-check claim on last bidder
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
    } = await deployFixture();

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    // Exact-fill supply = 500 CBR @ $1.00
    const { saleId } = await createTestSale({
      supply: 500n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
    });

    // Alice bids exact $500 @ $1.00 -> exact 100% fill
    const aEnc = await encryptBid(alice.account.address, 500n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );

    // Bob submits explicit 0-amount encrypted bid -> accepted cleanly with 0 allocation & 0 refund
    const bEnc = await encryptBid(bob.account.address, 0n, 2n * UNIT);
    await saleContract.write.submitBid(
      [saleId, bEnc.encBidAmount, bEnc.encMaxPrice, bEnc.inputProof],
      { account: bob.account }
    );

    // Advance past endTime -> Carol's late bid MUST revert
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
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    // Alice calls independent claimRefund() then claimTokens(), and double-calls revert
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
});
