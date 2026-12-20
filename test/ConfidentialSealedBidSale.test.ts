import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";

const UNIT = 1_000_000n; // 6 decimals

describe("CipherBid — ConfidentialSealedBidSale (Zama FHEVM v0.14)", function () {
  async function deployFixture() {
    const conn = await network.connect();
    const { viem, fhevm } = conn;
    const [seller, alice, bob, carol, dave] = await viem.getWalletClients();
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

    const fundBidder = async (
      wallet: typeof alice,
      amountUsdc: bigint
    ) => {
      await usdc.write.mint([wallet.account.address, amountUsdc]);
      await usdc.write.approve([cUsdc.address, amountUsdc], { account: wallet.account });
      await cUsdc.write.wrap([wallet.account.address, amountUsdc], { account: wallet.account });
      const now = await getBlockTime();
      await cUsdc.write.setOperator([saleContract.address, Number(now + 86400n * 30n)], {
        account: wallet.account,
      });
    };

    const createTestSale = async (opts?: {
      title?: string;
      supply?: bigint;
      reservePrice?: bigint;
      maxBidPerWallet?: bigint;
      startOffset?: bigint;
      duration?: bigint;
      maxBidders?: number;
    }) => {
      const supply = opts?.supply ?? 10_000n * UNIT;
      const reservePrice = opts?.reservePrice ?? 500_000n; // $0.50
      const maxBidPerWallet = opts?.maxBidPerWallet ?? 0n;
      const now = await getBlockTime();
      const startTime = now + (opts?.startOffset ?? 0n);
      const endTime = startTime + (opts?.duration ?? 3600n);
      const maxBidders = opts?.maxBidders ?? 16;

      await saleToken.write.mint([seller.account.address, supply], {
        account: seller.account,
      });
      await saleToken.write.setOperator(
        [saleContract.address, Number(now + 86400n * 30n)],
        { account: seller.account }
      );

      const saleId = await saleContract.read.saleCount();
      await saleContract.write.createSale(
        [
          opts?.title ?? "Genesis Sealed-Bid Sale",
          saleToken.address,
          supply,
          reservePrice,
          maxBidPerWallet,
          startTime,
          endTime,
          maxBidders,
        ],
        { account: seller.account }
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
      reservePrice: 500_000n, // $0.50
      duration: 600n,
    });

    // Alice bids $1,000 @ max $2.00
    const aliceEnc = await encryptBid(alice.account.address, 1_000n * UNIT, 2n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aliceEnc.encBidAmount, aliceEnc.encMaxPrice, aliceEnc.inputProof],
      { account: alice.account }
    );

    // Bob bids $600 @ max $1.00
    const bobEnc = await encryptBid(bob.account.address, 600n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, bobEnc.encBidAmount, bobEnc.encMaxPrice, bobEnc.inputProof],
      { account: bob.account }
    );

    // Carol bids $500 @ max $0.75 (will be below $1.00 clearing price -> 100% refund)
    const carolEnc = await encryptBid(carol.account.address, 500n * UNIT, 750_000n);
    await saleContract.write.submitBid(
      [saleId, carolEnc.encBidAmount, carolEnc.encMaxPrice, carolEnc.inputProof],
      { account: carol.account }
    );

    assert.equal(await saleContract.read.getBidderCount([saleId]), 3n);

    // Advance past endTime, close and settle at $1.00
    await testClient.increaseTime({ seconds: 700 });
    await testClient.mine({ blocks: 1 });

    await saleContract.write.closeSale([saleId], { account: alice.account });
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    // Verify each bidder can decrypt their own handles accurately
    const aliceHandles = await saleContract.read.getMyBidHandles([saleId, alice.account.address]);
    const aliceAlloc = await fhevm.helpers.decryptUint64({
      euint64: aliceHandles[2],
      contractAddress: saleContract.address,
      userAddress: alice.account.address,
    });
    const aliceRefund = await fhevm.helpers.decryptUint64({
      euint64: aliceHandles[4],
      contractAddress: saleContract.address,
      userAddress: alice.account.address,
    });
    assert.equal(aliceAlloc, 1_000n * UNIT);
    assert.equal(aliceRefund, 0n);

    const bobHandles = await saleContract.read.getMyBidHandles([saleId, bob.account.address]);
    const bobAlloc = await fhevm.helpers.decryptUint64({
      euint64: bobHandles[2],
      contractAddress: saleContract.address,
      userAddress: bob.account.address,
    });
    const bobRefund = await fhevm.helpers.decryptUint64({
      euint64: bobHandles[4],
      contractAddress: saleContract.address,
      userAddress: bob.account.address,
    });
    assert.equal(bobAlloc, 600n * UNIT);
    assert.equal(bobRefund, 0n);

    const carolHandles = await saleContract.read.getMyBidHandles([saleId, carol.account.address]);
    const carolAlloc = await fhevm.helpers.decryptUint64({
      euint64: carolHandles[2],
      contractAddress: saleContract.address,
      userAddress: carol.account.address,
    });
    const carolRefund = await fhevm.helpers.decryptUint64({
      euint64: carolHandles[4],
      contractAddress: saleContract.address,
      userAddress: carol.account.address,
    });
    assert.equal(carolAlloc, 0n);
    assert.equal(carolRefund, 500n * UNIT);

    // All three bidders claim atomically
    await saleContract.write.claim([saleId], { account: alice.account });
    await saleContract.write.claim([saleId], { account: bob.account });
    await saleContract.write.claim([saleId], { account: carol.account });

    // Verify Alice's confidential SaleToken & cUSDC balances
    const aliceTokenBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([alice.account.address]),
      contractAddress: saleToken.address,
      userAddress: alice.account.address,
    });
    const aliceUsdcBal = await fhevm.helpers.decryptUint64({
      euint64: await cUsdc.read.confidentialBalanceOf([alice.account.address]),
      contractAddress: cUsdc.address,
      userAddress: alice.account.address,
    });
    assert.equal(aliceTokenBal, 1_000n * UNIT);
    assert.equal(aliceUsdcBal, 1_000n * UNIT); // 2,000 - 1,000

    // Verify Carol got 0 tokens and her full $1,000 cUSDC back (1,000 - 500 + 500)
    const carolTokenBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([carol.account.address]),
      contractAddress: saleToken.address,
      userAddress: carol.account.address,
    });
    const carolUsdcBal = await fhevm.helpers.decryptUint64({
      euint64: await cUsdc.read.confidentialBalanceOf([carol.account.address]),
      contractAddress: cUsdc.address,
      userAddress: carol.account.address,
    });
    assert.equal(carolTokenBal, 0n);
    assert.equal(carolUsdcBal, 1_000n * UNIT);

    // Seller withdraws proceeds ($1,600 cUSDC) and unsold tokens (8,400 CBR)
    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });

    const sellerUsdcBal = await fhevm.helpers.decryptUint64({
      euint64: await cUsdc.read.confidentialBalanceOf([seller.account.address]),
      contractAddress: cUsdc.address,
      userAddress: seller.account.address,
    });
    const sellerUnsoldBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([seller.account.address]),
      contractAddress: saleToken.address,
      userAddress: seller.account.address,
    });
    assert.equal(sellerUsdcBal, 1_600n * UNIT);
    assert.equal(sellerUnsoldBal, 8_400n * UNIT);
  });

  it("2. Verifies on-chain KMS public decryption of aggregate totals via FHE.checkSignatures", async () => {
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
    await fundBidder(bob, 1_000n * UNIT);

    const { saleId } = await createTestSale({
      supply: 5_000n * UNIT,
      reservePrice: 500_000n,
      duration: 300n,
    });

    const aEnc = await encryptBid(alice.account.address, 400n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );
    const bEnc = await encryptBid(bob.account.address, 200n * UNIT, 500_000n);
    await saleContract.write.submitBid(
      [saleId, bEnc.encBidAmount, bEnc.encMaxPrice, bEnc.inputProof],
      { account: bob.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await saleContract.write.settleSale([saleId, 500_000n], { account: seller.account });

    const [totalRaisedHandle, totalSoldHandle] = await saleContract.read.getEncryptedSaleTotals([
      saleId,
    ]);

    const pubDec = await fhevm.client.decryptPublicValuesWithSignatures({
      encryptedValues: [totalRaisedHandle, totalSoldHandle],
    });
    const clearRaised = BigInt(pubDec.clearValues[0].value as bigint);
    const clearSold = BigInt(pubDec.clearValues[1].value as bigint);
    assert.equal(clearRaised, 600n * UNIT);
    assert.equal(clearSold, 1_200n * UNIT); // $600 / $0.50 = 1,200 tokens

    const proof = pubDec.checkSignaturesArgs.decryptionProof;

    // Tampered cleartext must revert KMS signature check
    await assert.rejects(
      saleContract.write.finalizePublicTotals([
        saleId,
        clearRaised + 1n,
        clearSold,
        proof,
      ])
    );

    // Valid KMS proof finalizes public totals on-chain
    await saleContract.write.finalizePublicTotals([
      saleId,
      clearRaised,
      clearSold,
      proof,
    ]);

    const sale = await saleContract.read.getSale([saleId]);
    assert.equal(sale.publicTotalsFinalized, true);
    assert.equal(sale.clearTotalRaised, 600n * UNIT);
    assert.equal(sale.clearTotalSold, 1_200n * UNIT);

    // Second finalization reverts
    await assert.rejects(
      saleContract.write.finalizePublicTotals([
        saleId,
        clearRaised,
        clearSold,
        proof,
      ])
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

    // Alice CAN decrypt her own deposit and allocation
    const aliceDeposit = await fhevm.helpers.decryptUint64({
      euint64: aliceHandles[0],
      contractAddress: saleContract.address,
      userAddress: alice.account.address,
    });
    assert.equal(aliceDeposit, 500n * UNIT);

    // Bob CANNOT decrypt Alice's deposit, maxPrice, allocation, or refund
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
        userAddress: bob.account.address,
      })
    );

    // Even the Seller CANNOT decrypt Alice's individual bid or allocation
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: aliceHandles[1],
        contractAddress: saleContract.address,
        userAddress: seller.account.address,
      })
    );
    await assert.rejects(
      fhevm.helpers.decryptUint64({
        euint64: aliceHandles[2],
        contractAddress: saleContract.address,
        userAddress: seller.account.address,
      })
    );

    // Individual bid handles are NOT publicly decryptable
    await assert.rejects(
      fhevm.helpers.decryptPublicUint64({ euint64: aliceHandles[0] })
    );
  });

  it("4. Handles oversubscribed sale with exact partial-fill cap and 100% excess confidential refund", async () => {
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

    // Only 500 tokens for sale at $1.00 reserve
    const { saleId } = await createTestSale({
      supply: 500n * UNIT,
      reservePrice: 1n * UNIT,
      duration: 300n,
    });

    // Alice wants 400 tokens ($400) -> fills 400, 100 left
    const aEnc = await encryptBid(alice.account.address, 400n * UNIT, 1_500_000n);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );

    // Bob wants 400 tokens ($400) -> capped to 100 tokens, $300 refund!
    const bEnc = await encryptBid(bob.account.address, 400n * UNIT, 1_500_000n);
    await saleContract.write.submitBid(
      [saleId, bEnc.encBidAmount, bEnc.encMaxPrice, bEnc.inputProof],
      { account: bob.account }
    );

    // Carol wants 300 tokens ($300) -> 0 left, $300 full refund!
    const cEnc = await encryptBid(carol.account.address, 300n * UNIT, 2n * UNIT);
    await saleContract.write.submitBid(
      [saleId, cEnc.encBidAmount, cEnc.encMaxPrice, cEnc.inputProof],
      { account: carol.account }
    );

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    await saleContract.write.claim([saleId], { account: alice.account });
    await saleContract.write.claim([saleId], { account: bob.account });
    await saleContract.write.claim([saleId], { account: carol.account });
    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });

    // Bob: 100 tokens, $400 remaining cUSDC (500 - 400 + 300)
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([bob.account.address]),
        contractAddress: saleToken.address,
        userAddress: bob.account.address,
      }),
      100n * UNIT
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([bob.account.address]),
        contractAddress: cUsdc.address,
        userAddress: bob.account.address,
      }),
      400n * UNIT
    );

    // Carol: 0 tokens, full $500 cUSDC
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await saleToken.read.confidentialBalanceOf([carol.account.address]),
        contractAddress: saleToken.address,
        userAddress: carol.account.address,
      }),
      0n
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: await cUsdc.read.confidentialBalanceOf([carol.account.address]),
        contractAddress: cUsdc.address,
        userAddress: carol.account.address,
      }),
      500n * UNIT
    );

    // Seller: $500 raised, 0 unsold tokens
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

    // Alice has $1,000, Dave has $0 (only operator approved)
    await fundBidder(alice, 1_000n * UNIT);
    const now = await getBlockTime();
    await cUsdc.write.setOperator([saleContract.address, Number(now + 86400n)], {
      account: dave.account,
    });

    const { saleId } = await createTestSale({
      supply: 1_000n * UNIT,
      reservePrice: 1n * UNIT,
      maxBidPerWallet: 250n * UNIT, // $250 cap
      duration: 300n,
    });

    // Alice tries to bid $1,000 -> confidentially capped to $250
    const aEnc = await encryptBid(alice.account.address, 1_000n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, aEnc.encBidAmount, aEnc.encMaxPrice, aEnc.inputProof],
      { account: alice.account }
    );

    // Dave has $0 cUSDC and submits a $200 bid -> ERC-7984 silently transfers 0 (no revert leak)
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
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: daveHandles[2],
        contractAddress: saleContract.address,
        userAddress: dave.account.address,
      }),
      0n
    );
  });

  it("6. Enforces strict state machine, access control, duplicate-bid, and double-claim security guards", async () => {
    const {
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

    await fundBidder(alice, 500n * UNIT);
    await fundBidder(bob, 500n * UNIT);
    await fundBidder(carol, 500n * UNIT);

    // Sale starting 100s in the future, maxBidders = 2
    const { saleId } = await createTestSale({
      startOffset: 100n,
      duration: 300n,
      reservePrice: 1n * UNIT,
      maxBidders: 2,
    });

    // Bid before startTime reverts
    const earlyEnc = await encryptBid(alice.account.address, 100n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, earlyEnc.encBidAmount, earlyEnc.encMaxPrice, earlyEnc.inputProof],
        { account: alice.account }
      )
    );

    // Advance into active window
    await testClient.increaseTime({ seconds: 120 });
    await testClient.mine({ blocks: 1 });

    // Alice bids successfully
    await saleContract.write.submitBid(
      [saleId, earlyEnc.encBidAmount, earlyEnc.encMaxPrice, earlyEnc.inputProof],
      { account: alice.account }
    );

    // Duplicate bid from Alice reverts
    const dupEnc = await encryptBid(alice.account.address, 50n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, dupEnc.encBidAmount, dupEnc.encMaxPrice, dupEnc.inputProof],
        { account: alice.account }
      )
    );

    // Close before endTime & before full capacity reverts
    await assert.rejects(saleContract.write.closeSale([saleId], { account: seller.account }));

    // Bob fills maxBidders = 2
    const bobEnc = await encryptBid(bob.account.address, 100n * UNIT, 1n * UNIT);
    await saleContract.write.submitBid(
      [saleId, bobEnc.encBidAmount, bobEnc.encMaxPrice, bobEnc.inputProof],
      { account: bob.account }
    );

    // Carol exceeds maxBidders -> reverts
    const carolEnc = await encryptBid(carol.account.address, 100n * UNIT, 1n * UNIT);
    await assert.rejects(
      saleContract.write.submitBid(
        [saleId, carolEnc.encBidAmount, carolEnc.encMaxPrice, carolEnc.inputProof],
        { account: carol.account }
      )
    );

    // Settle before close reverts
    await assert.rejects(
      saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account })
    );

    // Capacity is full -> seller can close early
    await saleContract.write.closeSale([saleId], { account: seller.account });

    // Non-seller settle reverts
    await assert.rejects(
      saleContract.write.settleSale([saleId, 1n * UNIT], { account: alice.account })
    );

    // Clearing price below reserve reverts
    await assert.rejects(
      saleContract.write.settleSale([saleId, 999_999n], { account: seller.account })
    );

    // Claim before settle reverts
    await assert.rejects(saleContract.write.claim([saleId], { account: alice.account }));

    // Valid settle
    await saleContract.write.settleSale([saleId, 1n * UNIT], { account: seller.account });

    // Non-bidder claim reverts
    await assert.rejects(saleContract.write.claim([saleId], { account: carol.account }));

    // Alice claims once; double-claim reverts
    await saleContract.write.claim([saleId], { account: alice.account });
    await assert.rejects(saleContract.write.claim([saleId], { account: alice.account }));

    // Non-seller withdrawProceeds reverts
    await assert.rejects(
      saleContract.write.withdrawProceeds([saleId], { account: alice.account })
    );

    // Seller withdraws once; double-withdraw reverts
    await saleContract.write.withdrawProceeds([saleId], { account: seller.account });
    await assert.rejects(
      saleContract.write.withdrawProceeds([saleId], { account: seller.account })
    );
  });

  it("7. Supports paginated HCU-safe batch settlement (beginSettlement + settleBatch) across multiple txs", async () => {
    const {
      fhevm,
      testClient,
      seller,
      alice,
      bob,
      carol,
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

    for (const [wallet, amt, price] of [
      [alice, 200n * UNIT, 1n * UNIT],
      [bob, 300n * UNIT, 1_500_000n],
      [carol, 100n * UNIT, 2n * UNIT],
    ] as const) {
      const enc = await encryptBid(wallet.account.address, amt, price);
      await saleContract.write.submitBid(
        [saleId, enc.encBidAmount, enc.encMaxPrice, enc.inputProof],
        { account: wallet.account }
      );
    }

    await testClient.increaseTime({ seconds: 400 });
    await testClient.mine({ blocks: 1 });
    await saleContract.write.closeSale([saleId]);

    // Begin settlement, then process 1 bidder per tx (Settling -> Settling -> Settled)
    await saleContract.write.beginSettlement([saleId, 1n * UNIT], { account: seller.account });
    assert.equal((await saleContract.read.getSale([saleId])).status, 2); // Settling

    await saleContract.write.settleBatch([saleId, 1n], { account: seller.account });
    assert.equal((await saleContract.read.getSale([saleId])).settledCount, 1n);
    assert.equal((await saleContract.read.getSale([saleId])).status, 2); // Settling

    await saleContract.write.settleBatch([saleId, 2n], { account: seller.account });
    const finalSale = await saleContract.read.getSale([saleId]);
    assert.equal(finalSale.settledCount, 3n);
    assert.equal(finalSale.status, 3); // Settled

    // Verify Carol claims her 100 CBR cleanly
    await saleContract.write.claim([saleId], { account: carol.account });
    const carolBal = await fhevm.helpers.decryptUint64({
      euint64: await saleToken.read.confidentialBalanceOf([carol.account.address]),
      contractAddress: saleToken.address,
      userAddress: carol.account.address,
    });
    assert.equal(carolBal, 100n * UNIT);
  });
});
