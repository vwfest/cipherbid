# CipherBid — Confidential Sealed-Bid Token Sale on BNB Chain

> **BNB Chain Privacy Hackathon — Zama Track**  
> Powered by **Zama Protocol FHEVM v0.14** and **ERC-7984 (`cUSDCMock`)** on **BNB Smart Chain Testnet (Chain ID 97)**.

---

## 1. Why Confidentiality Is Essential

Standard on-chain token sales expose every bid size and price in the public mempool and block history. That creates three structural failures:

1. **Front-Running & Sniping:** Bots and whales watch incoming bids and outbid smart buyers by $0.01 at the final block.
2. **Demand Manipulation:** Early large bids distort price discovery, while late-stage observers free-ride on others' conviction.
3. **Permanent Portfolio Exposure:** Every wallet's allocation, spend, and refund is permanently visible on BscScan.

**CipherBid eliminates all three by math.** Using Fully Homomorphic Encryption (Zama FHEVM v0.14), every bidder's deposit (`cUSDCMock`) and maximum price per token are encrypted in the browser before touching BNB Chain. Settlement—price qualification, supply-capped allocation, exact cost, and refunds—runs homomorphically on encrypted `euint64` state. Both the launch token (`ConfidentialSaleToken`, ERC-7984) and refunds (`cUSDCMock`, ERC-7984) settle confidentially in one atomic transaction. **If the data were public, the sealed-bid mechanism would collapse.**

---

## 2. On-Chain Confidentiality Matrix

| State / Field | Solidity Type | Visibility | Who Can Decrypt | Purpose |
| --- | --- | --- | --- | --- |
| Bidder Deposit (`bid.deposit`) | `euint64` | **Encrypted** | Bidder only (`FHE.allow`) | Hides capital committed during & after sale |
| Bidder Max Price (`bid.maxPrice`) | `euint64` | **Encrypted** | Bidder only (`FHE.allow`) | Prevents price-sniping & outbidding |
| Token Allocation (`bid.allocatedTokens`) | `euint64` (ERC-7984) | **Encrypted** | Bidder only (`FHE.allow`) | Private token delivery on `claim()` |
| Actual Spend (`bid.actualCost`) | `euint64` | **Encrypted** | Bidder only (`FHE.allow`) | Keeps individual fill size private |
| Excess / Losing Refund (`bid.refund`) | `euint64` (ERC-7984) | **Encrypted** | Bidder only (`FHE.allow`) | 100% private `cUSDCMock` refund |
| Aggregate Totals (`totalRaised`, `totalSold`) | `euint64` → KMS proof | **Aggregate Only (Post-Settlement)** | Public via `FHE.makePubliclyDecryptable` + `FHE.checkSignatures` | Verifiable final sale outcome without leaking any individual bid |
| Sale Config (`title`, `supply`, `reservePrice`, `endTime`) | Plaintext | **Public** | Everyone | Transparent, auditable sale rules |

---

## 3. Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    Browser Frontend (React + Vite + Viem)               │
│   @fhevm/sdk@0.14.9 (bscTestnet) • Client-Side FHE Encrypt & Decrypt   │
│   1. Mint USDCMock  2. Wrap → cUSDCMock  3. Encrypt Bid  4. Reveal/Claim│
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ EIP-1193 / BSC Testnet (Chain 97)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                 ConfidentialSealedBidSale.sol (ZamaBscConfig)           │
│  • State Machine: Open → Closed → Settling → Settled                    │
│  • submitBid(): FHE.fromExternal + anti-whale FHE.min + ERC-7984 pull   │
│  • settleSale() / settleBatch(): HCU-optimized scalar euint64 math      │
│  • finalizePublicTotals(): FHE.checkSignatures on aggregate totals      │
│  • claim(): Atomic confidential CBR allocation + cUSDCMock refund       │
│  • withdrawProceeds(): Seller claims confidential cUSDCMock + unsold    │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │ ERC-7984 (allowTransient)               │ ERC-7984
                ▼                                         ▼
┌───────────────────────────────┐         ┌───────────────────────────────┐
│   cUSDCMock (Live Testnet)    │         │   ConfidentialSaleToken.sol   │
│ 0xbD875FBC6048461f7036917930  │         │  ERC-7984 Launch Token (CBR)  │
│         49Da082CeF9e78        │         │  6 decimals • ZamaBscConfig   │
└───────────────────────────────┘         └───────────────────────────────┘
```

---

## 4. Security & HCU Engineering

- **Solvent ERC-7984 Escrow (C-1):** `createSale()` captures the *actual* `euint64` handle returned by `saleToken.confidentialTransferFrom()` into `fundedTokens` and derives settlement supply (`remainingWhole`) and `unsoldTokens` strictly from `fundedTokens`. Rejects `saleToken == paymentToken`, past `endTime`, and stale `startTime`, eliminating zero-capital cross-sale drains.
- **Zero Permanent Fund Lock (H-1):** Once `beginSettlement()` locks `clearingPrice`, `settleBatch()` is permissionless so no seller can stall settlement. If any sale remains unsettled more than `7 days` past `endTime`, anyone can call `cancelUnsettledSale()` to unlock 100% confidential `cUSDCMock` refunds (+ optional `bidBondWei`).
- **Optional Anti-Sybil Bid Bond (H-2):** Sellers may set an optional refundable native `bidBondWei` (`0` for frictionless testnet sales), refunded cleanly on `claim()` or `claimRefund()`.
- **Isolated Refund Path (M-1):** `claimRefund()` and `claimTokens()` track independent state flags, and one-click `claim()` delivers `cUSDCMock` refunds first with `try/catch` around `saleToken` delivery—so a broken or malicious launch token can never trap bidder funds.
- **Fair Randomized Settlement Order (M-2):** `_initSettlement()` derives a deterministic pseudo-random `settlementOffset` from `block.prevrandao` + `blockhash(block.number - 1)`, eliminating index-0 FIFO sniping at zero extra FHE HCU cost.
- **3-Bidder k-Anonymity Gate (M-3):** Aggregate totals (`totalRaised`, `totalSold`) are only marked publicly decryptable when `bidderCount >= 3`, preventing deduction of individual fills in 1–2 bidder sales.
- **Strict FHE ACL Hygiene & Supply Cap (M-4):** Every individual bid handle is granted **only** to `address(this)` and the bidder (`FHE.allow`). `ConfidentialSaleToken` tracks `_mintedSupply` against `type(uint64).max` and provides a capped testnet `faucetMint()` (≤ 1M CBR/call) so any judge can test the full sale lifecycle.
- **HCU-Safe Scalar `euint64` Math:** Single-tx `settleSale()` is capped at `<= 8` bidders (`UsePaginatedSettlement` directs larger sales to `beginSettlement()` + `settleBatch()`), avoiding `HCUTransactionDepthLimitExceeded`.
---

## 5. Verified BSC Testnet Infrastructure (Chain 97)

| Contract | Address |
| --- | --- |
| `ConfidentialSealedBidSale` (CipherBid) | [`0x353f68169f4d2f78b441cfa6dea35248a3e71bb2`](https://testnet.bscscan.com/address/0x353f68169f4d2f78b441cfa6dea35248a3e71bb2) |
| `ConfidentialSaleToken` (CBR, ERC-7984) | [`0x2e5e970b1f7626c4f9ef10a63f4ac415cc81c560`](https://testnet.bscscan.com/address/0x2e5e970b1f7626c4f9ef10a63f4ac415cc81c560) |
| `cUSDCMock` (ERC-7984 Confidential Wrapper) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| `USDCMock` (Mintable 6-dec Underlying ERC-20) | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |
| Zama `BNB_ACL_HOST` | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` |
| Zama `BNB_FHEVM_EXECUTOR` | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` |
| Zama `BNB_KMS_VERIFIER` | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` |

---

## 6. Local Build & Automated FHEVM Test Suite

```bash
# Install contract dependencies & run all 7 FHEVM tests
npm install
npx hardhat test

# Build the production web frontend
cd frontend
npm install
npm run build
```

## 7. Deploying Live to BNB Smart Chain Testnet

1. Copy `.env.example` to `.env` and set `DEPLOYER_PRIVATE_KEY` (a funded BSC Testnet wallet with ~0.05 tBNB).
2. Run:
   ```bash
   npm run deploy:bscTestnet
   ```
   This deploys `ConfidentialSaleToken` + `ConfidentialSealedBidSale` wired to live `cUSDCMock`, creates Genesis Sale #0, and writes `frontend/src/config/deployment.json`.
3. Rebuild `frontend/` (`cd frontend && npm run build`) and deploy to Render using the included `render.yaml` (which automatically sets the required `COOP`/`COEP` headers for Zama's browser WASM runtime).
