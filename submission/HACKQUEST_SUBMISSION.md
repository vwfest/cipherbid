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
5. **Settle:** The seller sets a uniform clearing price (at least the reserve price). Under FHE, each bidder qualifies only if their encrypted max price meets the clearing price. Allocations are capped by the encrypted remaining supply, and refunds equal `deposit - actualCost`.
6. **Public totals:** Only aggregate `totalRaised` and `totalSold` can become publicly decryptable, and only when at least 3 bidders took part. They are finalized on-chain with `FHE.checkSignatures`.
7. **Claim:** Each bidder receives their encrypted CBR allocation and encrypted cUSDC refund. Only that bidder can decrypt their own bid, allocation, cost, and refund.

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

## Security Hardening Highlights (v2)

| ID | Fix |
| --- | --- |
| **C-1** | Solvent ERC-7984 escrow: `createSale` records the actual `fundedTokens` handle returned by the transfer, and settlement supply and unsold tokens are derived from it. Rejects `saleToken == paymentToken`, past end times, and stale start times. |
| **H-1** | `settleBatch()` is permissionless once the seller locks the clearing price. Any unsettled sale can be cancelled by anyone 7 days after it ends, and bidders then get 100% refunds. |
| **H-2** | Optional refundable native `bidBondWei` anti-Sybil bond (0 for frictionless testnet sales). |
| **M-1** | `claimRefund()` and `claimTokens()` are tracked independently. `claim()` delivers the cUSDC refund first and isolates a failing sale token, so a broken token cannot trap refunds. |
| **M-2** | Pseudo-random `settlementOffset` removes first-bidder FIFO advantage, at no extra FHE HCU cost. |
| **M-3** | 3-bidder k-anonymity gate on public aggregate totals. |
| **M-4** | `uint64` mint supply cap plus a capped testnet `faucetMint()` (up to 1,000,000 CBR per call) so any judge can run a full sale. |
| **Other** | ReentrancyGuard, strict state machine (Open → Closed → Settling → Settled / Cancelled), parameter validation, overflow-safe batch sizing, single-transaction settlement capped at 8 bidders with paginated batches above that, and HCU-safe scalar `euint64` math. |

**Automated tests:** **15/15 passing** on Hardhat 3 with `@fhevm/hardhat-plugin-v3`, covering the full lifecycle, ACL isolation, KMS verification with tamper rejection, oversubscribed partial fills, anti-whale caps, the C-1 drain exploit, emergency timeout refunds, a reverting sale token, k-anonymity, non-deployer `faucetMint`, 0-bidder sales, 9-bidder multi-batch settlement, exact fills, zero-amount bids, and double-claim prevention.

---

## Deployed Contracts (BSC Testnet, Chain 97)

| Contract | Address |
| --- | --- |
| CipherBid sale (v2) | [`0x353f68169f4d2f78b441cfa6dea35248a3e71bb2`](https://testnet.bscscan.com/address/0x353f68169f4d2f78b441cfa6dea35248a3e71bb2) |
| ConfidentialSaleToken CBR (v2) | [`0x2e5e970b1f7626c4f9ef10a63f4ac415cc81c560`](https://testnet.bscscan.com/address/0x2e5e970b1f7626c4f9ef10a63f4ac415cc81c560) |
| cUSDCMock (ERC-7984) | `0xbD875FBC6048461f703691793049Da082CeF9e78` |
| USDCMock | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` |


---

## Judge Quick-Test Guide

1. Open https://cipherbid-bsc-testnet-jp1v.onrender.com (works without a wallet: try the **Interactive Walkthrough** tab).
2. Connect MetaMask and switch to **BNB Smart Chain Testnet (97)**. You need a little testnet tBNB for gas.
3. **Quick Start, Step 2:** Mint $1,000 free test USDC.
4. **Quick Start, Step 3:** Shield USDC into private cUSDC, then click **Reveal** and sign the free permit to see your private balance.
5. **Launch Test Sale:** Any wallet can mint free CBR with `faucetMint` and open a short sale (minimum 2 minutes).
6. **Place Your Sealed Bid:** Enter an amount and max price, then encrypt and submit. Check BscScan: only encrypted handles are visible.
7. After the timer ends, click **Close Bidding Window** (any wallet), then the seller runs **Private FHE Settlement**.
8. **My Private Bid & Results:** Click **Reveal My Private Numbers** to decrypt only your own bid, tokens won, and refund.
9. **Claim My Tokens & Private Refund**, or **Claim cUSDC Refund Only (Isolated)**.
10. If 3 or more bidders took part, the seller can **Publish Verified Aggregate Totals (KMS)**.
11. Review **What's Private vs. Public** for the full confidentiality matrix and contract links.
