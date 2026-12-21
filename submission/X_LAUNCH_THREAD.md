# CipherBid — X Launch Thread (DRAFT — do not post without approval)

---

**1/**
Introducing CipherBid 🔐

Confidential sealed-bid token sales on BNB Chain, powered by @zama FHE.

Bids are encrypted in your browser, and each bidder decrypts only their own result.

Live on BSC Testnet 👇
https://cipherbid-bsc-testnet-jp1v.onrender.com

#ZamaDeveloperProgram @BNBCHAIN

---

**2/**
The problem: public token sales leak every bid.

🤖 MEV bots snipe from the mempool
🐋 Whales copy-trade visible demand
⏱️ Last-second outbidding by $0.01
🔍 Allocations & refunds stay public forever

Sealed bids need real confidentiality.

---

**3/**
How it works:

1️⃣ Shield USDC → confidential cUSDC (ERC-7984)
2️⃣ Submit an encrypted bid: amount + max price (euint64)
3️⃣ Contract discovers the clearing price inside FHE (8-tick ladder, KMS-locked) — the seller can't override it
4️⃣ FHE computes encrypted pro-rata allocations + refunds on-chain
5️⃣ Claim private CBR tokens + private cUSDC refund

---

**4/**
Built for security:

✅ Solvent confidential escrow
✅ Permissionless batch settlement + 7-day emergency refunds
✅ Bidder refunds + seller withdrawals isolated from the sale token
✅ Encrypted pro-rata fills for 3+ bidder oversubscribed sales
✅ Trustless FHE clearing price (seller can't override)
✅ Public totals only with 3+ bidders (k-anonymity)
✅ Strict per-bidder FHE access control

---

**5/**
🧪 20/20 automated FHE tests passing, including exploit scenarios, with CI green.
🔎 Contracts verified exact-match on Sourcify (BSC Testnet).

Try the live demo on BSC Testnet. No wallet needed for the interactive walkthrough.

https://cipherbid-bsc-testnet-jp1v.onrender.com

@zama @BNBCHAIN #ZamaDeveloperProgram
