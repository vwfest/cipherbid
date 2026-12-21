# CipherBid — 3-Minute Pitch Video Script (180s)

**Format:** Screen recording of https://cipherbid-bsc-testnet-jp1v.onrender.com plus voiceover. Record after the v3 rollout so the demo shows the v3 trustless FHE clearing and pro-rata contracts.

---

## 0:00–0:25 — Hook & Problem

**On screen:** Title card "CipherBid — Bid in secret. Settle fairly." Then a simple graphic of a public bid appearing in a mempool, with a bot labeled "MEV bot" jumping in front of it.

**Voiceover:**
"On public blockchains, every token-sale bid is visible. Bots snipe bids from the mempool, whales copy-trade big buyers, and anyone can outbid you by a cent at the last block. Your bid size, allocation, and refund stay public forever. CipherBid changes that."

---

## 0:25–0:55 — Architecture & FHEVM / ERC-7984 Flow

**On screen:** Architecture diagram: Browser (Zama SDK encrypts) → CipherBid sale contract on BSC Testnet → cUSDCMock (ERC-7984) and ConfidentialSaleToken (CBR, ERC-7984) → Zama KMS for aggregate totals. Then cut to the **What's Private vs. Public** tab showing the Confidentiality Matrix.

**Voiceover:**
"CipherBid uses Zama's Fully Homomorphic Encryption, FHEVM v0.14, on BNB Smart Chain Testnet. Each bidder encrypts their bid amount and maximum price in the browser. Payments use confidential cUSDC, an ERC-7984 token, and the launch token, CBR, is confidential too. Settlement computes qualification, capped allocations, and refunds entirely on encrypted data. Only each bidder can decrypt their own result, and aggregate totals are published only when at least three bidders took part."

---

## 0:55–2:10 — Live App Walkthrough on BSC Testnet

**0:55–1:10 — Onboarding**
**On screen:** Quick Start bar: Connect Wallet → Mint $1,000 Test USDC → Shield cUSDC → Reveal.
**Voiceover:** "In three steps I connect to BNB Testnet, mint free test USDC, and shield it into private cUSDC. My private balance stays hidden until I sign a permit to reveal it."

**1:10–1:30 — Launch a test sale & sealed bid**
**On screen:** Launch Test Sale tab (any wallet mints CBR with faucetMint and opens a short sale), then the bid form with lock icons, then "Encrypt & Submit Sealed Bid".
**Voiceover:** "Any wallet can launch a test sale. I enter my amount and max price, and they're encrypted before leaving my device."

**1:30–1:42 — Show BscScan**
**On screen:** The submitBid transaction on testnet.bscscan.com, showing only encrypted handles.
**Voiceover:** "On BscScan you see encrypted handles, not dollars or prices. There's nothing to snipe."

**1:42–1:58 — Close & settle**
**On screen:** Countdown reaches zero → Close Bidding Window → Discover Clearing Price & Settle (FHE demand accumulation across the 8-tick ladder → KMS-locked clearing price → KMS-locked pro-rata fill ratio).
**Voiceover:** "When bidding ends, anyone can close the sale, and the contract itself discovers one fair clearing price inside FHE, locked with Zama's KMS signatures. The seller can't change it. Bidders below it get a full private refund, and if a sale with three or more bidders is oversubscribed, every qualifying bidder gets the same encrypted pro-rata share."

**1:58–2:10 — Reveal, claim, public totals**
**On screen:** Reveal My Private Numbers → Claim My Tokens & Private Refund → Publish Verified Aggregate Totals (KMS), if 3+ bidders.
**Voiceover:** "I reveal only my own allocation and refund, then claim both privately. With three or more bidders, aggregate totals are verified on-chain with Zama's KMS signatures."

---

## 2:10–2:45 — Security Hardening & 20/20 Tests

**On screen:** Terminal running `npx hardhat test`, scrolling through the 20 passing tests and ending on "20 passing", plus the green GitHub Actions CI run. Overlay bullets: trustless FHE clearing price, encrypted pro-rata fills, solvent escrow, permissionless batch settlement + 7-day emergency refund, isolated bidder refunds, isolated seller withdrawals, 3-bidder k-anonymity, ACL isolation, Sourcify exact_match verification.

**Voiceover:**
"Security comes first. The clearing price is discovered inside FHE and locked with KMS signatures, so the seller can't pick it. Oversubscribed sales with three or more bidders fill pro-rata, with every allocation still encrypted; smaller sales use a private randomized fallback so no one's order size leaks. Sale escrow is recorded from the actual tokens received, so an unfunded sale can't drain another sale. Settlement is permissionless, and if a seller disappears, anyone can cancel after seven days so bidders recover everything. Bidder refunds and seller withdrawals are isolated from the sale token, and public totals require at least three bidders. Twenty of twenty automated FHE tests pass, including exploit attempts, and the contracts are verified exact-match on Sourcify."

---

## 2:45–3:00 — Closing

**On screen:** CipherBid hero screen with the demo URL. Text: "CipherBid — Confidential sealed-bid token sales on BNB Chain, powered by Zama FHE."

**Voiceover:**
"CipherBid brings fair, private price discovery to BNB Chain. It's fast and low-cost for bidders, uses Zama's confidential tokens, and keeps every bid sealed. Try it live at cipherbid-bsc-testnet-jp1v.onrender.com."
