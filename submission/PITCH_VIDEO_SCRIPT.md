# CipherBid — 3-Minute Pitch Video Script (180s)

**Format:** Screen recording of https://cipherbid-bsc-testnet-jp1v.onrender.com plus voiceover. Record after the v2 redeploy so the demo shows the hardened contracts.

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
**On screen:** Countdown reaches zero → Close Bidding Window → seller enters clearing price → Run Private FHE Settlement.
**Voiceover:** "When bidding ends, anyone can close the sale, and the seller settles at one fair clearing price. Bidders below it get a full private refund, and oversubscribed demand is capped fairly."

**1:58–2:10 — Reveal, claim, public totals**
**On screen:** Reveal My Private Numbers → Claim My Tokens & Private Refund → Publish Verified Aggregate Totals (KMS), if 3+ bidders.
**Voiceover:** "I reveal only my own allocation and refund, then claim both privately. With three or more bidders, aggregate totals are verified on-chain with Zama's KMS signatures."

---

## 2:10–2:45 — Security Hardening & 15/15 Tests

**On screen:** Terminal running `npx hardhat test`, scrolling through the 15 passing tests and ending on "15 passing". Overlay bullets: solvent escrow, permissionless batch settlement + 7-day emergency refund, isolated refunds, randomized settlement order, 3-bidder k-anonymity, ACL isolation.

**Voiceover:**
"Security comes first. Sale escrow is recorded from the actual tokens received, so an unfunded sale can't drain another sale. Batch settlement is permissionless, and if a seller disappears, anyone can cancel after seven days so bidders recover everything. Refunds are isolated from the sale token, settlement order is randomized, and public totals require at least three bidders. Fifteen of fifteen automated FHE tests pass, including exploit attempts."

---

## 2:45–3:00 — Closing

**On screen:** CipherBid hero screen with the demo URL. Text: "CipherBid — Confidential sealed-bid token sales on BNB Chain, powered by Zama FHE."

**Voiceover:**
"CipherBid brings fair, private price discovery to BNB Chain. It's fast and low-cost for bidders, uses Zama's confidential tokens, and keeps every bid sealed. Try it live at cipherbid-bsc-testnet-jp1v.onrender.com."
