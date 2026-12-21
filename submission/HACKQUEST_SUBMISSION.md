# CipherBid — HackQuest Submission

**Project name:** CipherBid
**Track:** BNB Chain Privacy Hackathon — Zama Track: Confidential Onchain Finance
**Network:** BNB Smart Chain Testnet (Chain 97)
**Live demo:** https://cipherbid-bsc-testnet-jp1v.onrender.com
**Source code:** Private repository `cipherbid` — judges need read access before review; do not make public without owner approval.


---

## Tagline

**Bid in secret. Settle fairly. Confidential sealed-bid token sales on BNB Chain, powered by Zama FHE.**

---

## Problem

Public on-chain token sales expose everything:

- **MEV sniping & gas wars:** Bots watch incoming bids in the public mempool and jump ahead with higher gas.
- **Whale copy-trading:** Large, visible bids distort demand and let later participants free-ride on earlier conviction.
- **Last-second outbidding:** Anyone can outbid a buyer by one cent at the final block once prices are visible.
- **Exposed liquidity:** Every wallet's bid size, allocation, spend, and refund stays permanently visible on BscScan.

---

## Solution & Confidential Architecture

CipherBid runs sealed-bid token sales where bid amounts and max prices are encrypted **in the browser** and settlement happens **on encrypted data** using Zama Protocol FHEVM v0.14 on BSC Testnet.

**Stack**
- `@fhevm/solidity@0.14.9` with `ZamaBscConfig` (BSC Testnet ACL `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36`, FHEVM Executor `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08`, KMS Verifier `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB`)
- Payment: **cUSDCMock** (ERC-7984 confidential wrapper, 6 decimals) `0xbD875FBC6048461f703691793049Da082CeF9e78`, backed by **USDCMock** `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`
- Launch token: **ConfidentialSaleToken** (CBR, ERC-7984, 6 decimals), so allocations are delivered confidentially
- Frontend: React 19 + Vite + Tailwind + viem + `@fhevm/sdk@0.14.9` (`bscTestnet` preset)

**Why confidentiality is essential:** If bids, max prices, or allocations were public, the sealed-bid mechanism would collapse back into the sniping and copy-trading problems above. FHE is what makes the sale sealed.

**Flow**
1. **Get test funds:** Mint free USDCMock, then wrap it into confidential cUSDCMock.
2. **Approve escrow:** Bidder calls `cUSDCMock.setOperator(saleContract, until)`.
3. **Sealed bid:** The browser encrypts `bidAmount` (cUSDC) and `maxPrice` (per whole token) as `euint64` values with a ZK input proof. `submitBid()` verifies them via `FHE.fromExternal`, applies the optional anti-whale cap with `FHE.min`, and pulls cUSDC confidentially via `confidentialTransferFrom`.
4. **Close:** Anyone can close after `endTime` (the seller can close early only if the sale is full).
5. **Trustless clearing price (v3):** After close, anyone can run permissionless, batched FHE demand accumulation across an 8-tick ladder (`reserve + i * priceTickSize`). The contract picks the highest tick whose encrypted demand still covers funded supply (or the reserve if undersubscribed) and locks it on-chain with Zama KMS signatures (`FHE.checkSignatures`). The seller cannot set or override the clearing price.
6. **Settle (v3 pro-rata):** Under FHE, each bidder qualifies only if their encrypted max price meets the locked clearing price. For sales with 3 or more bidders, `finalizeFillRatio` locks the KMS-verified aggregate clearing-tick demand and funded supply; if the sale is oversubscribed, each qualifying bidder receives an encrypted pro-rata fill `floor(desired * supply / demand)` via `FHE.mulDiv`, and rounding dust stays unsold. Sales with fewer than 3 bidders never publish demand or a fill ratio and use encrypted randomized sequential fills, so a 1- or 2-bidder sale cannot leak an individual's order size. Refunds equal `deposit - actualCost`, and settlement is permissionless and batched (`MAX_SINGLE_TX_SETTLE = 4`).
7. **Public totals:** Only aggregate `totalRaised` and `totalSold` can become publicly decryptable, and only when at least 3 bidders took part. They are finalized on-chain with `FHE.checkSignatures`.
8. **Claim:** Each bidder receives their encrypted CBR allocation and encrypted cUSDC refund. Only that bidder can decrypt their own bid, allocation, cost, and refund.

### Confidentiality Matrix

| Data | On-chain type | Who can decrypt |
| --- | --- | --- |
| Bid deposit (cUSDC) | `euint64` | Bidder only |
| Bid max price | `euint64` | Bidder only |
| Token allocation (CBR, ERC-7984) | `euint64` | Bidder only |
| Actual cost & refund | `euint64` | Bidder only |
| Aggregate total raised / sold | `euint64`, then KMS proof | Public only if 3 or more bidders participated |
| Sale rules, supply, reserve price, timer | Plaintext | Everyone |

---

## Security & v3 Mechanism Highlights

| ID | Feature |
| --- | --- |
| **v3** | **Trustless 8-tick FHE clearing-price discovery:** encrypted demand is accumulated per ladder tick, and the discovered clearing price is locked on-chain with Zama KMS signatures. The seller has zero ability to set or override it. |
| **v3** | **Privacy-preserving encrypted pro-rata fills:** for 3+ bidder oversubscribed sales, `finalizeFillRatio` locks KMS-verified aggregate demand and supply, and each qualifying bidder gets `floor(desired * supply / demand)` via `FHE.mulDiv`, with individual allocations and refunds staying encrypted. Sales with fewer than 3 bidders use an encrypted randomized sequential fallback (pseudo-random `settlementOffset` from `block.prevrandao` + previous blockhash) and never publish demand or a fill ratio, preserving k-anonymity. |
| **v3** | **Isolated seller withdrawals:** `withdrawPaymentProceeds()` (cUSDC) and `withdrawUnsoldTokens()` (unsold CBR) are separate calls, so a reverting sale token cannot block the seller's cUSDC payout. |
| **C-1** | Solvent ERC-7984 escrow: `createSale` records the actual `fundedTokens` handle returned by the transfer, and settlement supply and unsold tokens are derived from it. Rejects `saleToken == paymentToken`, past end times, and stale start times. |
| **H-1** | Demand accumulation, clearing-price lock, fill-ratio lock, and `settleBatch()` are permissionless. Any unsettled sale can be cancelled by anyone 7 days after it ends, and bidders then get 100% refunds. |
| **H-2** | Optional refundable native `bidBondWei` anti-Sybil bond (0 for frictionless testnet sales). |
| **M-1** | `claimRefund()` and `claimTokens()` are tracked independently. `claim()` delivers the cUSDC refund first and isolates a failing sale token, so a broken token cannot trap refunds. |
| **M-3** | 3-bidder k-anonymity gate on public aggregate totals and the public fill ratio. |
| **M-4** | `uint64` mint supply cap plus a capped testnet `faucetMint()` (up to 1,000,000 CBR per call) so any judge can run a full sale. |
| **Frontend / ops (v3)** | BSC Testnet RPC fallbacks, explicit Chain 97 guard on writes, wallet state cleared on account change/disconnect, 0-balance shield guard, and a Content-Security-Policy header alongside COOP/COEP on Render. |
| **Other** | ReentrancyGuard, strict state machine (Open → Closed → Discovering → Settling → Settled / Cancelled), parameter validation, overflow-safe batch sizing, demand batches capped at 2 bidders and single-transaction settlement capped at 4 bidders with paginated batches above that, and HCU-safe scalar `euint64` math. |

**Automated tests:** **20/20 passing** on Hardhat with the Zama FHEVM plugin, and **GitHub Actions CI green** (`npx hardhat test` + frontend `npm run build`). Coverage includes the full lifecycle, trustless FHE clearing-price discovery (oversubscribed, undersubscribed, exact-fill, and boundary ticks), encrypted pro-rata fills with rounding dust, the < 3 bidder private fallback, ACL isolation, KMS verification with tamper rejection, anti-whale caps, the C-1 drain exploit, emergency timeout refunds, a reverting sale token with isolated bidder refunds and isolated seller withdrawals, k-anonymity, non-deployer `faucetMint`, 0-bidder sales, multi-batch demand and settlement, exact fills, zero-amount bids, and double-claim prevention.

## Deployed Contracts (BSC Testnet, Chain 97) — CipherBid v3 Pro-Rata

| Contract | Address | Source verification |
| --- | --- | --- |
| CipherBid v3 sale (`ConfidentialSealedBidSale`, pro-rata) | [`0xF0238914CccF6221897D3e619Abd552C00776DAF`](https://testnet.bscscan.com/address/0xF0238914CccF6221897D3e619Abd552C00776DAF) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0xF0238914CccF6221897D3e619Abd552C00776DAF) |
| ConfidentialSaleToken CBR (ERC-7984) | [`0x2e5e970B1f7626c4f9Ef10A63f4AC415cC81C560`](https://testnet.bscscan.com/address/0x2e5e970B1f7626c4f9Ef10A63f4AC415cC81C560) | [Sourcify `exact_match`](https://repo.sourcify.dev/97/0x2e5e970B1f7626c4f9Ef10A63f4AC415cC81C560) |
| cUSDCMock (ERC-7984) | `0xbD875FBC6048461f703691793049Da082CeF9e78` | Zama testnet wrapper |
| USDCMock | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` | Zama testnet mock |

**Deployment transactions**
- v3 sale contract deploy: https://testnet.bscscan.com/tx/0x9ad334d6ea4f3fbc1d9cc0e06b45dc75ef1ba132df7052208ab06c2f7aa291d9
- Open Judge Sale #0 create: https://testnet.bscscan.com/tx/0x47c3c735c3383f8d8ca7129b756c20fb23b5f9698aaccd15cceab7ea6080f4bd

**Open Judge Sale #0:** "CipherBid v3 Judge Sealed-Bid Sale", 100,000 CBR funded, $0.50–$1.20 8-tick ladder (reserve $0.50, tick $0.10), open until **Jan 18, 2027 6:21 PM PST**.

> Note: the live Render demo stays on v2 until v3 passes its live 3+ bidder proof and is approved for merge. The live 3+ bidder trustless clearing + pro-rata + k-anonymity proof on this v3 contract is still pending.

## Judge Quick-Test Guide

1. Open https://cipherbid-bsc-testnet-jp1v.onrender.com (works without a wallet: try the **Interactive Walkthrough** tab).
2. Connect MetaMask and switch to **BNB Smart Chain Testnet (97)**. You need a little testnet tBNB for gas.
3. **Quick Start, Step 2:** Mint $1,000 free test USDC.
4. **Quick Start, Step 3:** Shield USDC into private cUSDC, then click **Reveal** and sign the free permit to see your private balance.
5. **Launch Test Sale:** Any wallet can mint free CBR with `faucetMint` and open a short sale (minimum 2 minutes).
6. **Place Your Sealed Bid:** Enter an amount and max price, then encrypt and submit. Check BscScan: only encrypted handles are visible.
7. After the timer ends, click **Close Bidding Window** (any wallet), then any wallet runs **Discover Clearing Price & Settle**: permissionless FHE demand accumulation, KMS-locked clearing price, KMS-locked pro-rata fill ratio (3+ bidders), and batched settlement.
8. **My Private Bid & Results:** Click **Reveal My Private Numbers** to decrypt only your own bid, tokens won, and refund.
9. **Claim My Tokens & Private Refund**, or **Claim cUSDC Refund Only (Isolated)**.
10. If 3 or more bidders took part, the seller can **Publish Verified Aggregate Totals (KMS)**.
11. Review **What's Private vs. Public** for the full confidentiality matrix and contract links.
