// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title ConfidentialSealedBidSale (CipherBid)
 * @notice Security-hardened Confidential Sealed-Bid Token Sale on BNB Smart Chain
 *         powered by Zama Protocol FHEVM v0.14 and ERC-7984 (cUSDCMock).
 *
 * @dev Hardened Security Properties:
 *      - C-1 (Solvent Escrow): Captures actual ERC-7984 funded handle on createSale();
 *        rejects saleToken == paymentToken and past/stale sale windows; derives settlement
 *        supply & unsold tokens strictly from fundedTokens (zero cross-sale drain possible).
 *      - H-1 (Zero Fund Lock): settleBatch() is permissionless once beginSettlement() locks
 *        clearingPrice; unsettled sales past endTime + SETTLEMENT_TIMEOUT (7d) can be
 *        cancelled permissionlessly so bidders always recover 100% of cUSDC + bidBondWei.
 *      - H-2 (Anti-Sybil Bond): Optional refundable native bidBondWei per bid (0 = frictionless).
 *      - M-1 (Isolated Refunds): claimRefund() and claimTokens() are independent so a broken
 *        or malicious saleToken can NEVER trap a bidder's cUSDC refund.
 *      - M-2 (Fair Settlement Order): Deterministic pseudo-random settlementOffset eliminates
 *        index-0 FIFO sniping at zero extra FHE HCU cost.
 *      - M-3 (k-Anonymity Gate): Aggregate totals are only made publicly decryptable when
 *        bidderCount >= 3, preventing deduction of individual bids in 1-2 bidder sales.
 */
contract ConfidentialSealedBidSale is ZamaBscConfig, ReentrancyGuard {
    uint64 public constant TOKEN_UNIT = 1_000_000; // 6 decimals (matches cUSDCMock & CBR)
    uint16 public constant MAX_BIDDERS_LIMIT = 64;
    uint16 public constant MAX_SINGLE_TX_SETTLE = 8;
    uint16 public constant MIN_BIDDERS_FOR_PUBLIC_TOTALS = 3;
    uint64 public constant MIN_DURATION = 60;
    uint64 public constant MAX_DURATION = 30 days;
    uint64 public constant MAX_START_DRIFT = 300; // 5 min tolerance for startTime
    uint64 public constant SETTLEMENT_TIMEOUT = 7 days;
    uint256 public constant MAX_TITLE_BYTES = 128;

    enum SaleStatus {
        Open,
        Closed,
        Settling,
        Settled,
        Cancelled
    }

    struct SaleConfig {
        string title;
        address seller;
        address saleToken;
        uint64 totalTokensForSale; // requested 6-decimal base units (multiple of TOKEN_UNIT)
        uint64 reservePrice;       // micro-cUSDC per 1.0 whole token
        uint64 maxBidPerWallet;    // 0 = uncapped, else >= reservePrice (6-dec cUSDC)
        uint64 startTime;
        uint64 endTime;
        uint16 maxBidders;
        uint256 bidBondWei;        // optional refundable native anti-Sybil bond (0 allowed)
        uint64 clearingPrice;      // set at settlement, >= reservePrice
        uint32 settlementOffset;   // pseudo-random start index for fair fill order
        uint256 settledCount;      // number of bidders settled so far
        SaleStatus status;
        bool proceedsWithdrawn;
        bool publicTotalsEnabled;  // true only when bidderCount >= 3 (k-anonymity)
        bool publicTotalsFinalized;
        uint64 clearTotalRaised;   // populated only after KMS checkSignatures (6-dec cUSDC)
        uint64 clearTotalSold;     // populated only after KMS checkSignatures (6-dec CBR)
    }

    struct EncryptedSaleTotals {
        euint64 fundedTokens;      // actual ERC-7984 tokens received on createSale (6-dec)
        euint64 totalRaised;       // 6-dec cUSDC
        euint64 totalSold;         // 6-dec saleToken
        euint64 unsoldTokens;      // fundedTokens - totalSold (6-dec saleToken)
        euint64 remainingWhole;    // whole tokens remaining during settlement
        euint64 totalSoldWhole;    // whole tokens sold during settlement
    }

    struct SealedBid {
        euint64 deposit;          // actual cUSDC transferred in (6 decimals)
        euint64 maxPrice;         // bidder's secret max price per 1.0 token (6 decimals)
        euint64 allocatedTokens;  // computed at settlement (6 decimals)
        euint64 actualCost;       // computed at settlement (6 decimals)
        euint64 refund;           // computed at settlement: deposit - actualCost (6 decimals)
        uint256 bondPaidWei;      // refundable native bond paid on submitBid
        bool exists;
        bool tokensClaimed;
        bool refundClaimed;
    }

    IERC7984 public immutable paymentToken;
    uint256 public saleCount;

    mapping(uint256 saleId => SaleConfig) private _sales;
    mapping(uint256 saleId => EncryptedSaleTotals) private _saleTotals;
    mapping(uint256 saleId => address[]) private _saleBidders;
    mapping(uint256 saleId => mapping(address bidder => SealedBid)) private _bids;

    // Events — deliberately emit ZERO bid amounts, prices, or individual allocations
    event SaleCreated(
        uint256 indexed saleId,
        address indexed seller,
        address indexed saleToken,
        string title,
        uint64 totalTokensForSale,
        uint64 reservePrice,
        uint64 maxBidPerWallet,
        uint64 startTime,
        uint64 endTime,
        uint16 maxBidders,
        uint256 bidBondWei
    );
    event SealedBidSubmitted(uint256 indexed saleId, address indexed bidder, uint256 bidderIndex);
    event SaleClosed(uint256 indexed saleId, uint256 bidderCount);
    event SettlementStarted(uint256 indexed saleId, uint64 clearingPrice, uint32 settlementOffset);
    event SettlementBatchProcessed(uint256 indexed saleId, uint256 settledSoFar, uint256 totalBidders);
    event SaleSettled(
        uint256 indexed saleId,
        uint64 clearingPrice,
        uint256 bidderCount,
        bool publicTotalsEnabled
    );
    event SaleCancelled(uint256 indexed saleId, address indexed triggeredBy);
    event PublicTotalsFinalized(
        uint256 indexed saleId,
        uint64 clearTotalRaised,
        uint64 clearTotalSold
    );
    event RefundClaimed(uint256 indexed saleId, address indexed bidder);
    event TokensClaimed(uint256 indexed saleId, address indexed bidder);
    event AllocationClaimed(uint256 indexed saleId, address indexed bidder, bool tokensDelivered);
    event SellerProceedsWithdrawn(uint256 indexed saleId, address indexed seller);
    event CancelledTokensWithdrawn(uint256 indexed saleId, address indexed seller);

    error InvalidPaymentToken();
    error InvalidSaleId(uint256 saleId);
    error InvalidSaleParams();
    error InvalidBidBond(uint256 sent, uint256 required);
    error BondTransferFailed();
    error SaleNotOpen(uint256 saleId);
    error SaleNotStarted(uint256 saleId);
    error SaleAlreadyEnded(uint256 saleId);
    error SaleStillActive(uint256 saleId);
    error SaleNotClosed(uint256 saleId);
    error SaleNotSettling(uint256 saleId);
    error SaleNotSettled(uint256 saleId);
    error SaleNotCancelled(uint256 saleId);
    error SaleNotClaimableForRefund(uint256 saleId);
    error SettlementTimeoutNotReached(uint256 saleId, uint64 unlockTime);
    error CannotCancelSale(uint256 saleId);
    error UsePaginatedSettlement(uint256 bidderCount, uint16 maxSingleTx);
    error NotSeller(address caller);
    error MaxBiddersReached(uint256 saleId);
    error BidAlreadySubmitted(uint256 saleId, address bidder);
    error NoBidFound(uint256 saleId, address bidder);
    error RefundAlreadyClaimed(uint256 saleId, address bidder);
    error TokensAlreadyClaimed(uint256 saleId, address bidder);
    error AlreadyClaimed(uint256 saleId, address bidder);
    error ProceedsAlreadyWithdrawn(uint256 saleId);
    error ClearingPriceBelowReserve(uint64 clearingPrice, uint64 reservePrice);
    error PublicTotalsDisabled(uint256 saleId);
    error PublicTotalsAlreadyFinalized(uint256 saleId);
    error OperatorNotApproved(address holder, address operator);

    constructor(address paymentToken_) {
        if (paymentToken_ == address(0)) revert InvalidPaymentToken();
        paymentToken = IERC7984(paymentToken_);
    }

    // -------------------------------------------------------------------------
    // Sale Creation (Multi-Sale Factory)
    // -------------------------------------------------------------------------

    /**
     * @notice Creates a new Confidential Sealed-Bid Token Sale and escrows the actual
     *         ERC-7984 confidential launch tokens received from the seller.
     * @param  startTime Pass 0 to default to block.timestamp, or a timestamp within
     *         [block.timestamp - 300, endTime - MIN_DURATION].
     */
    function createSale(
        string calldata title,
        address saleToken,
        uint64 totalTokensForSale,
        uint64 reservePrice,
        uint64 maxBidPerWallet,
        uint64 startTime,
        uint64 endTime,
        uint16 maxBidders,
        uint256 bidBondWei
    ) external nonReentrant returns (uint256 saleId) {
        uint64 resolvedStart = startTime == 0 ? uint64(block.timestamp) : startTime;
        uint64 minAllowedStart = block.timestamp > MAX_START_DRIFT
            ? uint64(block.timestamp) - MAX_START_DRIFT
            : 0;

        if (
            bytes(title).length == 0 ||
            bytes(title).length > MAX_TITLE_BYTES ||
            saleToken == address(0) ||
            saleToken == address(paymentToken) ||
            totalTokensForSale < TOKEN_UNIT ||
            totalTokensForSale % TOKEN_UNIT != 0 ||
            reservePrice == 0 ||
            (maxBidPerWallet != 0 && maxBidPerWallet < reservePrice) ||
            resolvedStart < minAllowedStart ||
            endTime <= block.timestamp ||
            endTime <= resolvedStart ||
            endTime - resolvedStart < MIN_DURATION ||
            endTime - resolvedStart > MAX_DURATION ||
            maxBidders == 0 ||
            maxBidders > MAX_BIDDERS_LIMIT
        ) {
            revert InvalidSaleParams();
        }

        if (!IERC7984(saleToken).isOperator(msg.sender, address(this))) {
            revert OperatorNotApproved(msg.sender, address(this));
        }

        saleId = saleCount++;
        _sales[saleId] = SaleConfig({
            title: title,
            seller: msg.sender,
            saleToken: saleToken,
            totalTokensForSale: totalTokensForSale,
            reservePrice: reservePrice,
            maxBidPerWallet: maxBidPerWallet,
            startTime: resolvedStart,
            endTime: endTime,
            maxBidders: maxBidders,
            bidBondWei: bidBondWei,
            clearingPrice: 0,
            settlementOffset: 0,
            settledCount: 0,
            status: SaleStatus.Open,
            proceedsWithdrawn: false,
            publicTotalsEnabled: false,
            publicTotalsFinalized: false,
            clearTotalRaised: 0,
            clearTotalSold: 0
        });

        // C-1 FIX: Capture the ACTUAL ERC-7984 transferred handle (silent-zero safe)
        euint64 encSupply = FHE.asEuint64(totalTokensForSale);
        FHE.allowTransient(encSupply, saleToken);
        euint64 actualFunded = IERC7984(saleToken).confidentialTransferFrom(
            msg.sender,
            address(this),
            encSupply
        );

        _saleTotals[saleId].fundedTokens = actualFunded;
        FHE.allowThis(actualFunded);

        emit SaleCreated(
            saleId,
            msg.sender,
            saleToken,
            title,
            totalTokensForSale,
            reservePrice,
            maxBidPerWallet,
            resolvedStart,
            endTime,
            maxBidders,
            bidBondWei
        );
    }

    // -------------------------------------------------------------------------
    // Phase 1: Submit Sealed Encrypted Bid
    // -------------------------------------------------------------------------

    function submitBid(
        uint256 saleId,
        externalEuint64 encBidAmount,
        externalEuint64 encMaxPrice,
        bytes calldata inputProof
    ) external payable nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Open) revert SaleNotOpen(saleId);
        if (block.timestamp < sale.startTime) revert SaleNotStarted(saleId);
        if (block.timestamp >= sale.endTime) revert SaleAlreadyEnded(saleId);
        if (msg.value != sale.bidBondWei) revert InvalidBidBond(msg.value, sale.bidBondWei);

        SealedBid storage bid = _bids[saleId][msg.sender];
        if (bid.exists) revert BidAlreadySubmitted(saleId, msg.sender);

        address[] storage bidders = _saleBidders[saleId];
        if (bidders.length >= sale.maxBidders) revert MaxBiddersReached(saleId);

        if (!paymentToken.isOperator(msg.sender, address(this))) {
            revert OperatorNotApproved(msg.sender, address(this));
        }

        euint64 bidAmount = FHE.fromExternal(encBidAmount, inputProof);
        euint64 maxPrice = FHE.fromExternal(encMaxPrice, inputProof);

        euint64 cappedDeposit = sale.maxBidPerWallet > 0
            ? FHE.min(bidAmount, FHE.asEuint64(sale.maxBidPerWallet))
            : bidAmount;

        FHE.allowTransient(cappedDeposit, address(paymentToken));
        euint64 actualTransferred = paymentToken.confidentialTransferFrom(
            msg.sender,
            address(this),
            cappedDeposit
        );

        bid.deposit = actualTransferred;
        bid.maxPrice = maxPrice;
        bid.bondPaidWei = msg.value;
        bid.exists = true;
        bid.tokensClaimed = false;
        bid.refundClaimed = false;

        // Strict ACL: only this contract and the bidder themselves
        FHE.allowThis(bid.deposit);
        FHE.allow(bid.deposit, msg.sender);
        FHE.allowThis(bid.maxPrice);
        FHE.allow(bid.maxPrice, msg.sender);

        uint256 idx = bidders.length;
        bidders.push(msg.sender);

        emit SealedBidSubmitted(saleId, msg.sender, idx);
    }

    // -------------------------------------------------------------------------
    // Phase 2: Close Sale (Open -> Closed)
    // -------------------------------------------------------------------------

    function closeSale(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Open) revert SaleNotOpen(saleId);

        bool capacityFull = _saleBidders[saleId].length >= sale.maxBidders;
        if (block.timestamp < sale.endTime && !(capacityFull && msg.sender == sale.seller)) {
            revert SaleStillActive(saleId);
        }

        sale.status = SaleStatus.Closed;
        emit SaleClosed(saleId, _saleBidders[saleId].length);
    }

    // -------------------------------------------------------------------------
    // Phase 3: Confidential FHE Settlement (Closed -> Settling -> Settled)
    // -------------------------------------------------------------------------

    /**
     * @notice Single-transaction settlement for small sales (<= 8 bidders).
     *         Sales with > 8 bidders must use beginSettlement() + settleBatch().
     */
    function settleSale(uint256 saleId, uint64 clearingPrice) external nonReentrant {
        uint256 count = _saleBidders[saleId].length;
        if (count > MAX_SINGLE_TX_SETTLE) {
            revert UsePaginatedSettlement(count, MAX_SINGLE_TX_SETTLE);
        }
        _initSettlement(saleId, clearingPrice);
        if (count == 0) {
            _finalizeSettlement(saleId);
        } else {
            _processBatch(saleId, count);
        }
    }

    /**
     * @notice Seller locks clearingPrice and starts paginated FHE settlement.
     */
    function beginSettlement(uint256 saleId, uint64 clearingPrice) external nonReentrant {
        _initSettlement(saleId, clearingPrice);
        if (_saleBidders[saleId].length == 0) {
            _finalizeSettlement(saleId);
        }
    }

    /**
     * @notice H-1 FIX: Permissionless batch settlement once clearingPrice is locked by
     *         beginSettlement(), so a seller cannot stall settlement mid-way.
     */
    function settleBatch(uint256 saleId, uint256 batchSize) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settling) revert SaleNotSettling(saleId);
        if (batchSize == 0) revert InvalidSaleParams();
        _processBatch(saleId, batchSize);
    }

    /**
     * @notice H-1 FIX: Emergency permissionless cancellation if seller fails to finish
     *         settlement within SETTLEMENT_TIMEOUT (7 days) after endTime.
     */
    function cancelUnsettledSale(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status == SaleStatus.Settled || sale.status == SaleStatus.Cancelled) {
            revert CannotCancelSale(saleId);
        }
        uint64 unlockTime = sale.endTime + SETTLEMENT_TIMEOUT;
        if (block.timestamp <= unlockTime) {
            revert SettlementTimeoutNotReached(saleId, unlockTime);
        }

        sale.status = SaleStatus.Cancelled;
        emit SaleCancelled(saleId, msg.sender);
    }

    function _initSettlement(uint256 saleId, uint64 clearingPrice) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Closed) revert SaleNotClosed(saleId);
        if (clearingPrice < sale.reservePrice) {
            revert ClearingPriceBelowReserve(clearingPrice, sale.reservePrice);
        }

        uint256 totalBidders = _saleBidders[saleId].length;
        uint32 offset = totalBidders > 1
            ? uint32(
                uint256(
                    keccak256(
                        abi.encodePacked(
                            block.prevrandao,
                            blockhash(block.number - 1),
                            saleId,
                            totalBidders
                        )
                    )
                ) % totalBidders
            )
            : 0;

        sale.clearingPrice = clearingPrice;
        sale.settlementOffset = offset;
        sale.settledCount = 0;
        sale.status = SaleStatus.Settling;

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        euint64 zero64 = FHE.asEuint64(0);
        // C-1 FIX: Derive remaining supply strictly from actual encrypted fundedTokens
        euint64 initialWhole = FHE.div(totals.fundedTokens, TOKEN_UNIT);

        totals.totalRaised = zero64;
        totals.totalSoldWhole = zero64;
        totals.remainingWhole = initialWhole;

        FHE.allowThis(totals.totalRaised);
        FHE.allowThis(totals.totalSoldWhole);
        FHE.allowThis(totals.remainingWhole);

        emit SettlementStarted(saleId, clearingPrice, offset);
    }

    function _processBatch(uint256 saleId, uint256 batchSize) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        address[] storage bidders = _saleBidders[saleId];

        uint256 totalBidders = bidders.length;
        uint256 start = sale.settledCount;
        // L-2 FIX: Overflow-safe batch end calculation
        uint256 remaining = totalBidders - start;
        uint256 end = start + (batchSize < remaining ? batchSize : remaining);

        uint64 clearingPrice = sale.clearingPrice;
        uint256 offset = sale.settlementOffset;
        euint64 zero64 = FHE.asEuint64(0);
        euint64 remainingWhole = totals.remainingWhole;
        euint64 totalRaised = totals.totalRaised;
        euint64 totalSoldWhole = totals.totalSoldWhole;

        for (uint256 i = start; i < end; i++) {
            // M-2 FIX: Fair pseudo-random offset iteration (zero extra HCU)
            address bidderAddr = bidders[(offset + i) % totalBidders];
            SealedBid storage bid = _bids[saleId][bidderAddr];

            ebool qualifies = FHE.ge(bid.maxPrice, clearingPrice);
            euint64 qualifiedDeposit = FHE.select(qualifies, bid.deposit, zero64);
            euint64 desiredWhole = FHE.div(qualifiedDeposit, clearingPrice);

            euint64 allocatedWhole = FHE.min(desiredWhole, remainingWhole);
            remainingWhole = FHE.sub(remainingWhole, allocatedWhole);

            euint64 actualCost = FHE.mul(allocatedWhole, clearingPrice);
            euint64 refund = FHE.sub(bid.deposit, actualCost);
            euint64 allocatedTokens = FHE.mul(allocatedWhole, TOKEN_UNIT);

            bid.allocatedTokens = allocatedTokens;
            bid.actualCost = actualCost;
            bid.refund = refund;

            FHE.allowThis(allocatedTokens);
            FHE.allow(allocatedTokens, bidderAddr);
            FHE.allowThis(actualCost);
            FHE.allow(actualCost, bidderAddr);
            FHE.allowThis(refund);
            FHE.allow(refund, bidderAddr);

            totalRaised = FHE.add(totalRaised, actualCost);
            totalSoldWhole = FHE.add(totalSoldWhole, allocatedWhole);
        }

        sale.settledCount = end;
        totals.remainingWhole = remainingWhole;
        totals.totalRaised = totalRaised;
        totals.totalSoldWhole = totalSoldWhole;

        FHE.allowThis(totals.remainingWhole);
        FHE.allowThis(totals.totalRaised);
        FHE.allowThis(totals.totalSoldWhole);

        emit SettlementBatchProcessed(saleId, end, totalBidders);

        if (end == totalBidders) {
            _finalizeSettlement(saleId);
        }
    }

    function _finalizeSettlement(uint256 saleId) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        uint256 bidderCount = _saleBidders[saleId].length;

        euint64 totalSold = FHE.mul(totals.totalSoldWhole, TOKEN_UNIT);
        // C-1 FIX: unsoldTokens derived strictly from fundedTokens - totalSold (always <= fundedTokens)
        euint64 unsoldTokens = FHE.sub(totals.fundedTokens, totalSold);

        totals.totalSold = totalSold;
        totals.unsoldTokens = unsoldTokens;

        FHE.allowThis(totals.totalRaised);
        FHE.allow(totals.totalRaised, sale.seller);
        FHE.allowThis(totalSold);
        FHE.allow(totalSold, sale.seller);
        FHE.allowThis(unsoldTokens);
        FHE.allow(unsoldTokens, sale.seller);

        // M-3 FIX: k-Anonymity gate — only publish aggregate totals when >= 3 bidders participated
        bool enablePublic = bidderCount >= MIN_BIDDERS_FOR_PUBLIC_TOTALS;
        sale.publicTotalsEnabled = enablePublic;
        if (enablePublic) {
            FHE.makePubliclyDecryptable(totals.totalRaised);
            FHE.makePubliclyDecryptable(totalSold);
        }

        sale.status = SaleStatus.Settled;
        emit SaleSettled(saleId, sale.clearingPrice, bidderCount, enablePublic);
    }

    function finalizePublicTotals(
        uint256 saleId,
        uint64 clearTotalRaised,
        uint64 clearTotalSold,
        bytes calldata decryptionProof
    ) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);
        if (!sale.publicTotalsEnabled) revert PublicTotalsDisabled(saleId);
        if (sale.publicTotalsFinalized) revert PublicTotalsAlreadyFinalized(saleId);

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(totals.totalRaised);
        handles[1] = FHE.toBytes32(totals.totalSold);

        bytes memory abiEncodedCleartexts = abi.encode(clearTotalRaised, clearTotalSold);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        sale.publicTotalsFinalized = true;
        sale.clearTotalRaised = clearTotalRaised;
        sale.clearTotalSold = clearTotalSold;

        emit PublicTotalsFinalized(saleId, clearTotalRaised, clearTotalSold);
    }

    // -------------------------------------------------------------------------
    // Phase 4: Isolated Confidential Claims & Seller Withdrawals (M-1 + H-1)
    // -------------------------------------------------------------------------

    /**
     * @notice Claims ONLY the bidder's confidential cUSDCMock refund (+ bidBondWei).
     *         Works on BOTH Settled and Cancelled sales, completely isolated from saleToken.
     */
    function claimRefund(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settled && sale.status != SaleStatus.Cancelled) {
            revert SaleNotClaimableForRefund(saleId);
        }
        SealedBid storage bid = _bids[saleId][msg.sender];
        if (!bid.exists) revert NoBidFound(saleId, msg.sender);
        if (bid.refundClaimed) revert RefundAlreadyClaimed(saleId, msg.sender);

        _deliverRefund(saleId, sale, bid, msg.sender);
    }

    /**
     * @notice Claims ONLY the bidder's confidential launch token allocation (Settled sales).
     */
    function claimTokens(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);

        SealedBid storage bid = _bids[saleId][msg.sender];
        if (!bid.exists) revert NoBidFound(saleId, msg.sender);
        if (bid.tokensClaimed) revert TokensAlreadyClaimed(saleId, msg.sender);

        bid.tokensClaimed = true;
        euint64 tokensToDeliver = bid.allocatedTokens;
        FHE.allowTransient(tokensToDeliver, sale.saleToken);
        IERC7984(sale.saleToken).confidentialTransfer(msg.sender, tokensToDeliver);

        emit TokensClaimed(saleId, msg.sender);
    }

    /**
     * @notice One-click convenience claim: delivers cUSDC refund (+ bond) first, then safely
     *         attempts confidential saleToken delivery so a broken saleToken never traps refunds.
     */
    function claim(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);

        SealedBid storage bid = _bids[saleId][msg.sender];
        if (!bid.exists) revert NoBidFound(saleId, msg.sender);
        if (bid.refundClaimed && bid.tokensClaimed) revert AlreadyClaimed(saleId, msg.sender);

        if (!bid.refundClaimed) {
            _deliverRefund(saleId, sale, bid, msg.sender);
        }

        bool tokensDelivered = false;
        if (!bid.tokensClaimed) {
            bid.tokensClaimed = true;
            euint64 tokensToDeliver = bid.allocatedTokens;
            FHE.allowTransient(tokensToDeliver, sale.saleToken);
            try IERC7984(sale.saleToken).confidentialTransfer(msg.sender, tokensToDeliver) returns (euint64) {
                tokensDelivered = true;
                emit TokensClaimed(saleId, msg.sender);
            } catch {
                // Revert only the tokensClaimed flag so bidder keeps their cUSDC refund
                bid.tokensClaimed = false;
            }
        }

        emit AllocationClaimed(saleId, msg.sender, tokensDelivered);
    }

    function _deliverRefund(
        uint256 saleId,
        SaleConfig storage sale,
        SealedBid storage bid,
        address bidder
    ) internal {
        bid.refundClaimed = true;
        uint256 bondToReturn = bid.bondPaidWei;
        bid.bondPaidWei = 0;

        euint64 refundHandle = sale.status == SaleStatus.Cancelled ? bid.deposit : bid.refund;
        FHE.allowTransient(refundHandle, address(paymentToken));
        paymentToken.confidentialTransfer(bidder, refundHandle);

        if (bondToReturn > 0) {
            (bool ok, ) = bidder.call{value: bondToReturn}("");
            if (!ok) revert BondTransferFailed();
        }

        emit RefundClaimed(saleId, bidder);
    }

    function withdrawProceeds(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);
        if (sale.proceedsWithdrawn) revert ProceedsAlreadyWithdrawn(saleId);

        sale.proceedsWithdrawn = true;

        EncryptedSaleTotals storage totals = _saleTotals[saleId];

        FHE.allowTransient(totals.totalRaised, address(paymentToken));
        paymentToken.confidentialTransfer(sale.seller, totals.totalRaised);

        FHE.allowTransient(totals.unsoldTokens, sale.saleToken);
        IERC7984(sale.saleToken).confidentialTransfer(sale.seller, totals.unsoldTokens);

        emit SellerProceedsWithdrawn(saleId, sale.seller);
    }

    /**
     * @notice Allows seller to recover escrowed fundedTokens after a sale is Cancelled.
     */
    function withdrawCancelledTokens(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Cancelled) revert SaleNotCancelled(saleId);
        if (sale.proceedsWithdrawn) revert ProceedsAlreadyWithdrawn(saleId);

        sale.proceedsWithdrawn = true;

        euint64 funded = _saleTotals[saleId].fundedTokens;
        FHE.allowTransient(funded, sale.saleToken);
        IERC7984(sale.saleToken).confidentialTransfer(sale.seller, funded);

        emit CancelledTokensWithdrawn(saleId, sale.seller);
    }

    // -------------------------------------------------------------------------
    // View Functions
    // -------------------------------------------------------------------------

    function getSale(uint256 saleId) external view returns (SaleConfig memory) {
        return _getSaleStorage(saleId);
    }

    function getBidderCount(uint256 saleId) external view returns (uint256) {
        _validateSaleId(saleId);
        return _saleBidders[saleId].length;
    }

    function getBidders(uint256 saleId) external view returns (address[] memory) {
        _validateSaleId(saleId);
        return _saleBidders[saleId];
    }

    function hasBid(uint256 saleId, address bidder) external view returns (bool) {
        _validateSaleId(saleId);
        return _bids[saleId][bidder].exists;
    }

    function hasClaimed(uint256 saleId, address bidder) external view returns (bool) {
        _validateSaleId(saleId);
        SealedBid storage bid = _bids[saleId][bidder];
        return bid.tokensClaimed && bid.refundClaimed;
    }

    function getMyBidHandles(uint256 saleId, address bidder)
        external
        view
        returns (
            euint64 deposit,
            euint64 maxPrice,
            euint64 allocatedTokens,
            euint64 actualCost,
            euint64 refund,
            bool exists,
            bool tokensClaimed,
            bool refundClaimed
        )
    {
        _validateSaleId(saleId);
        SealedBid storage bid = _bids[saleId][bidder];
        return (
            bid.deposit,
            bid.maxPrice,
            bid.allocatedTokens,
            bid.actualCost,
            bid.refund,
            bid.exists,
            bid.tokensClaimed,
            bid.refundClaimed
        );
    }

    function getEncryptedSaleTotals(uint256 saleId)
        external
        view
        returns (euint64 totalRaised, euint64 totalSold, euint64 unsoldTokens)
    {
        _validateSaleId(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        return (totals.totalRaised, totals.totalSold, totals.unsoldTokens);
    }

    function _validateSaleId(uint256 saleId) internal view {
        if (saleId >= saleCount) revert InvalidSaleId(saleId);
    }

    function _getSaleStorage(uint256 saleId) internal view returns (SaleConfig storage) {
        if (saleId >= saleCount) revert InvalidSaleId(saleId);
        return _sales[saleId];
    }
}
