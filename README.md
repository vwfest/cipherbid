# CipherBid — Confidential Sealed-Bid Token Sale on BNB Chain

> **BNB Chain Privacy Hackathon — Zama Track**  
> Powered by **Zama Protocol FHEVM v0.14** and **ERC-7984 (`cUSDCMock`)** on **BNB Smart Chain Testnet (Chain ID 97)**.

---

## 1. Why Confidentiality Is Essential

Standard on-chain token sales expose every bid size and price in the public mempool and block history. That creates three structural failures:

1. **Front-Running & Sniping:** Bots and whales watch incoming bids and outbid smart buyers by $0.01 at the final block.
2. **Demand Manipulation:** Early large bids distort price discovery, while late-stage observers free-ride on others' conviction.
3. **Permanent Portfolio Exposure:** Every wallet's allocation, spend, and refund is permanently visible on BscScan.

**CipherBid eliminates all three by math.** Using Fully Homomorphic Encryption (Zama FHEVM v0.14), every bidder's deposit (`cUSDCMock`) and maximum price per token are encrypted in the browser before touching BNB Chain. **v3 discovers the uniform clearing price inside FHE** over an 8-tick ladder, so the seller can no longer pick or override the price after bidding closes. Settlement—price qualification, supply-capped allocation, exact cost, and refunds—runs homomorphically on encrypted `euint64` state. Both the launch token (`ConfidentialSaleToken`, ERC-7984) and refunds (`cUSDCMock`, ERC-7984) settle confidentially. **If the data were public, the sealed-bid mechanism would collapse.**

---

## 2. On-Chain Confidentiality Matrix

| State / Field | Solidity Type | Visibility | Who Can Decrypt | Purpose |
| --- | --- | --- | --- | --- |
| Bidder Deposit (`bid.deposit`) | `euint64` | **Encrypted** | Bidder only (`FHE.allow`) | Hides capital committed during & after sale |
| Bidder Max Price (`bid.maxPrice`) | `euint64` | **Encrypted** | Bidder only (`FHE.allow`) | Prevents price-sniping & outbidding |
| Token Allocation (`bid.allocatedTokens`) | `euint64` (ERC-7984) | **Encrypted** | Bidder only (`FHE.allow`) | Private token delivery on `claim()` |
| Actual Spend (`bid.actualCost`) | `euint64` | **Encrypted** | Bidder only (`FHE.allow`) | Keeps individual fill size private |
| Excess / Losing Refund (`bid.refund`) | `euint64` (ERC-7984) | **Encrypted** | Bidder only (`FHE.allow`) | 100% private `cUSDCMock` refund |
| Encrypted demand at each ladder tick | `euint64[8]` | **Encrypted** | Contract only | Builds the confidential demand curve used for clearing |
| Uniform clearing price | `euint64` → KMS proof | **Public after discovery** | Everyone | Highest tick whose demand still fills supply; seller cannot override |
| Aggregate Totals (`totalRaised`, `totalSold`) | `euint64` → KMS proof | **Aggregate Only (Post-Settlement)** | Public via `FHE.makePubliclyDecryptable` + `FHE.checkSignatures` | Verifiable final sale outcome without leaking any individual bid |
| Sale Config (`title`, `supply`, `reservePrice`, `priceTickSize`, `endTime`) | Plaintext | **Public** | Everyone | Transparent, auditable sale rules |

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
│  • State Machine: Open → Closed → Discovering → Settling → Settled     │
│  • submitBid(): FHE.fromExternal + anti-whale FHE.min + ERC-7984 pull   │
│  • 8-tick FHE demand curve → KMS-locked uniform clearing price          │
│  • settleSale() / settleBatch(): HCU-optimized scalar euint64 math      │
│  • finalizePublicTotals(): FHE.checkSignatures on aggregate totals      │
│  • claim(): Atomic confidential CBR allocation + cUSDCMock refund       │
│  • Isolated seller withdrawals: cUSDC proceeds vs unsold CBR            │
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
- **Trustless FHE clearing (v3):** After close, anyone can accumulate encrypted demand on 8 public ticks (`reserve + i * priceTickSize`). The contract selects the highest tick whose demand still covers funded whole supply (or the reserve if undersubscribed). Because `FHE.div` only accepts a plaintext divisor, the encrypted tick is published and locked with `FHE.checkSignatures`. The seller cannot pass in a different price.
- **Zero Permanent Fund Lock (H-1):** Clearing discovery, KMS lock, and `settleBatch()` are permissionless so no seller can stall settlement. If any sale remains unsettled more than `7 days` past `endTime`, anyone can call `cancelUnsettledSale()` to unlock 100% confidential `cUSDCMock` refunds (+ optional `bidBondWei`).
- **Isolated seller withdrawals (v3):** `withdrawPaymentProceeds()` and `withdrawUnsoldTokens()` are independent, so a reverting sale token cannot block the seller's cUSDC payout.
- **Optional Anti-Sybil Bid Bond (H-2):** Sellers may set an optional refundable native `bidBondWei` (`0` for frictionless testnet sales), refunded cleanly on `claim()` or `claimRefund()`.
- **Isolated Refund Path (M-1):** `claimRefund()` and `claimTokens()` track independent state flags, and one-click `claim()` delivers `cUSDCMock` refunds first with `try/catch` around `saleToken` delivery—so a broken or malicious launch token can never trap bidder funds.
- **Privacy-preserving pro-rata fills (v3):** When `bidderCount >= 3`, KMS verifies aggregate clearing-tick demand and funded whole supply. If demand > supply, each qualifying bidder receives `floor(desired * supply / demand)` and a private refund for the unfilled portion. Rounding dust stays in unsold tokens. Sales with `< 3` bidders never publish demand or a fill ratio; they use encrypted sequential fills so a 1- or 2-bidder sale cannot leak an individual's exact order size.
- **Fair Randomized Settlement Order (M-2):** Used only as the `< 3` bidder privacy fallback. `_startSettlement()` derives a deterministic pseudo-random `settlementOffset` from `block.prevrandao` + `blockhash(block.number - 1)`.
- **3-Bidder k-Anonymity Gate (M-3):** Aggregate totals (`totalRaised`, `totalSold`) and the public fill ratio are only marked publicly decryptable when `bidderCount >= 3`, preventing deduction of individual fills in 1–2 bidder sales.
- **Strict FHE ACL Hygiene & Supply Cap (M-4):** Every individual bid handle is granted **only** to `address(this)` and the bidder (`FHE.allow`). `ConfidentialSaleToken` tracks `_mintedSupply` against `type(uint64).max` and provides a capped testnet `faucetMint()` (≤ 1M CBR/call) so any judge can test the full sale lifecycle.
- **HCU-Safe Scalar `euint64` Math:** Demand batches are capped at `MAX_DEMAND_BATCH = 2` (8 ticks × per-bidder `euint64` div). Independent pro-rata / 100% fills use `FHE.mulDiv`, so single-tx `settleSale()` is capped at `<= 4` bidders. Larger sales use permissionless `accumulateDemandBatch()` + `settleBatch()`.
---

## 5. Verified BSC Testnet Infrastructure (Chain 97)

CipherBid v3 pro-rata deployment (this branch):

| Contract | Address | Source verification |
| --- | --- | --- |
| `ConfidentialSealedBidSale` (CipherBid v3, pro-rata) | [`0xF0238914CccF6221897D3e619Abd552C00776DAF`](https://testnet.bscscan.com/address/0xF0238914CccF6221897D3e619Abd552C00776DAF) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0xF0238914CccF6221897D3e619Abd552C00776DAF) · [deploy tx](https://testnet.bscscan.com/tx/0x9ad334d6ea4f3fbc1d9cc0e06b45dc75ef1ba132df7052208ab06c2f7aa291d9) |
| `ConfidentialSaleToken` (CBR, ERC-7984) | [`0x2e5e970B1f7626c4f9Ef10A63f4AC415cC81C560`](https://testnet.bscscan.com/address/0x2e5e970B1f7626c4f9Ef10A63f4AC415cC81C560) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x2e5e970B1f7626c4f9Ef10A63f4AC415cC81C560) |
| `cUSDCMock` (ERC-7984 Confidential Wrapper) | `0xbD875FBC6048461f703691793049Da082CeF9e78` | Zama testnet wrapper |
| `USDCMock` (Mintable 6-dec Underlying ERC-20) | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` | Zama testnet mock |
| Zama `BNB_ACL_HOST` | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` | Zama protocol |
| Zama `BNB_FHEVM_EXECUTOR` | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` | Zama protocol |
| Zama `BNB_KMS_VERIFIER` | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` | Zama protocol |

**Open Judge Sale #0** on `0xF023…6DAF`: "CipherBid v3 Judge Sealed-Bid Sale", 100,000 CBR funded, $0.50–$1.20 8-tick ladder (reserve $0.50, tick $0.10), open until **Jan 18, 2027 6:21 PM PST** ([create tx](https://testnet.bscscan.com/tx/0x47c3c735c3383f8d8ca7129b756c20fb23b5f9698aaccd15cceab7ea6080f4bd)).

---

## 6. Local Build & Automated FHEVM Test Suite

```bash
# Install contract dependencies & run the v3 FHEVM test suite
npm install
npx hardhat test
# GitHub Actions (.github/workflows/ci.yml) runs the same tests plus the frontend build.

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
3. Rebuild `frontend/` (`cd frontend && npm run build`) and deploy to Render using the included `render.yaml` (COOP/COEP plus a CSP compatible with Zama FHEVM WASM, wallet RPCs, and the testnet relayer).

> **Note:** `main` and the live Render demo remain on v2 until v3 is verified and approved for merge. The v3 pro-rata contracts above are deployed and Sourcify `exact_match` verified on BSC Testnet. The live 3+ bidder pro-rata + k-anonymity proof is still pending.
