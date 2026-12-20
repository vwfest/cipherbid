// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title ConfidentialSealedBidSale (CipherBid)
 * @notice Production-grade Confidential Sealed-Bid Token Sale on BNB Smart Chain
 *         powered by Zama Protocol FHEVM v0.14 and ERC-7984 (cUSDCMock).
 *
 * @dev HCU-Optimized Confidentiality Model:
 *      - Every bidder's deposit (6-dec cUSDC) and maxPrice (micro-cUSDC per whole token)
 *        are encrypted client-side as euint64 handles with ZKPoK inputProof.
 *      - All settlement arithmetic uses HCU-efficient scalar euint64 operations
 *        (zero euint128 ops, zero encrypted*encrypted multiplications) so settlement
 *        stays well within Zama's per-transaction HCU depth limit on BSC Testnet.
 *      - Allocations are computed in whole tokens (desired = floor(deposit / clearingPrice))
 *        so actualCost = allocated * clearingPrice <= deposit is exact with zero rounding
 *        drift and exact dust refunds.
 *      - Supports paginated batch settlement (beginSettlement + settleBatch) as well as
 *        single-tx settleSale() for sales up to 8 bidders.
 *      - Individual bids, allocations, costs, and refunds NEVER become publicly decryptable.
 *        Only aggregate totals (totalRaised, totalSold) are marked publicly decryptable
 *        and verifiable on-chain via KMS signatures (FHE.checkSignatures).
 */
contract ConfidentialSealedBidSale is ZamaBscConfig, ReentrancyGuard {
    uint64 public constant TOKEN_UNIT = 1_000_000; // 6 decimals (matches cUSDCMock & CBR)
    uint16 public constant MAX_BIDDERS_LIMIT = 64;
    uint64 public constant MIN_DURATION = 60;
    uint64 public constant MAX_DURATION = 30 days;

    enum SaleStatus {
        Open,
        Closed,
        Settling,
        Settled
    }

    struct SaleConfig {
        string title;
        address seller;
        address saleToken;
        uint64 totalTokensForSale; // in 6-decimal base units (must be multiple of TOKEN_UNIT)
        uint64 reservePrice;       // micro-cUSDC per 1.0 whole token
        uint64 maxBidPerWallet;    // 0 = uncapped, else max cUSDC (6 decimals)
        uint64 startTime;
        uint64 endTime;
        uint16 maxBidders;
        uint64 clearingPrice;      // set at settlement, >= reservePrice
        uint256 settledCount;      // number of bidders settled so far
        SaleStatus status;
        bool proceedsWithdrawn;
        bool publicTotalsFinalized;
        uint64 clearTotalRaised;   // populated only after KMS checkSignatures (6-dec cUSDC)
        uint64 clearTotalSold;     // populated only after KMS checkSignatures (6-dec CBR)
    }

    struct EncryptedSaleTotals {
        euint64 totalRaised;       // 6-dec cUSDC
        euint64 totalSold;         // 6-dec saleToken
        euint64 unsoldTokens;      // 6-dec saleToken
        euint64 remainingWhole;    // whole tokens remaining during settlement
        euint64 totalSoldWhole;    // whole tokens sold during settlement
    }

    struct SealedBid {
        euint64 deposit;          // actual cUSDC transferred in (6 decimals)
        euint64 maxPrice;         // bidder's secret max price per 1.0 token (6 decimals)
        euint64 allocatedTokens;  // computed at settlement (6 decimals)
        euint64 actualCost;       // computed at settlement (6 decimals)
        euint64 refund;           // computed at settlement: deposit - actualCost (6 decimals)
        bool exists;
        bool claimed;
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
        uint16 maxBidders
    );
    event SealedBidSubmitted(uint256 indexed saleId, address indexed bidder, uint256 bidderIndex);
    event SaleClosed(uint256 indexed saleId, uint256 bidderCount);
    event SettlementBatchProcessed(uint256 indexed saleId, uint256 settledSoFar, uint256 totalBidders);
    event SaleSettled(uint256 indexed saleId, uint64 clearingPrice, uint256 bidderCount);
    event PublicTotalsFinalized(
        uint256 indexed saleId,
        uint64 clearTotalRaised,
        uint64 clearTotalSold
    );
    event AllocationClaimed(uint256 indexed saleId, address indexed bidder);
    event SellerProceedsWithdrawn(uint256 indexed saleId, address indexed seller);

    error InvalidPaymentToken();
    error InvalidSaleId(uint256 saleId);
    error InvalidSaleParams();
    error SaleNotOpen(uint256 saleId);
    error SaleNotStarted(uint256 saleId);
    error SaleAlreadyEnded(uint256 saleId);
    error SaleStillActive(uint256 saleId);
    error SaleNotClosed(uint256 saleId);
    error SaleNotSettling(uint256 saleId);
    error SaleNotSettled(uint256 saleId);
    error NotSeller(address caller);
    error MaxBiddersReached(uint256 saleId);
    error BidAlreadySubmitted(uint256 saleId, address bidder);
    error NoBidFound(uint256 saleId, address bidder);
    error AlreadyClaimed(uint256 saleId, address bidder);
    error ProceedsAlreadyWithdrawn(uint256 saleId);
    error ClearingPriceBelowReserve(uint64 clearingPrice, uint64 reservePrice);
    error PublicTotalsAlreadyFinalized(uint256 saleId);
    error OperatorNotApproved(address holder, address operator);

    constructor(address paymentToken_) {
        if (paymentToken_ == address(0)) revert InvalidPaymentToken();
        paymentToken = IERC7984(paymentToken_);
    }

    // -------------------------------------------------------------------------
    // Sale Creation (Multi-Sale Factory)
    // -------------------------------------------------------------------------

    function createSale(
        string calldata title,
        address saleToken,
        uint64 totalTokensForSale,
        uint64 reservePrice,
        uint64 maxBidPerWallet,
        uint64 startTime,
        uint64 endTime,
        uint16 maxBidders
    ) external nonReentrant returns (uint256 saleId) {
        if (
            bytes(title).length == 0 ||
            saleToken == address(0) ||
            totalTokensForSale < TOKEN_UNIT ||
            totalTokensForSale % TOKEN_UNIT != 0 ||
            reservePrice == 0 ||
            endTime <= startTime ||
            endTime - startTime < MIN_DURATION ||
            endTime - startTime > MAX_DURATION ||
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
            startTime: startTime,
            endTime: endTime,
            maxBidders: maxBidders,
            clearingPrice: 0,
            settledCount: 0,
            status: SaleStatus.Open,
            proceedsWithdrawn: false,
            publicTotalsFinalized: false,
            clearTotalRaised: 0,
            clearTotalSold: 0
        });

        euint64 encSupply = FHE.asEuint64(totalTokensForSale);
        FHE.allowTransient(encSupply, saleToken);
        IERC7984(saleToken).confidentialTransferFrom(msg.sender, address(this), encSupply);

        emit SaleCreated(
            saleId,
            msg.sender,
            saleToken,
            title,
            totalTokensForSale,
            reservePrice,
            maxBidPerWallet,
            startTime,
            endTime,
            maxBidders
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
    ) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Open) revert SaleNotOpen(saleId);
        if (block.timestamp < sale.startTime) revert SaleNotStarted(saleId);
        if (block.timestamp >= sale.endTime) revert SaleAlreadyEnded(saleId);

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
        bid.exists = true;
        bid.claimed = false;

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
     * @notice Convenience single-transaction settlement for sales with small bidder counts.
     *         For larger sales (up to 64 bidders), use beginSettlement() + settleBatch().
     */
    function settleSale(uint256 saleId, uint64 clearingPrice) external nonReentrant {
        _initSettlement(saleId, clearingPrice);
        _processBatch(saleId, _saleBidders[saleId].length);
    }

    /**
     * @notice Starts paginated FHE settlement so large sales stay safely under Zama's
     *         per-transaction HCU depth limit.
     */
    function beginSettlement(uint256 saleId, uint64 clearingPrice) external nonReentrant {
        _initSettlement(saleId, clearingPrice);
        if (_saleBidders[saleId].length == 0) {
            _finalizeSettlement(saleId);
        }
    }

    /**
     * @notice Processes the next batch of up to batchSize bidders under FHE.
     */
    function settleBatch(uint256 saleId, uint256 batchSize) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Settling) revert SaleNotSettling(saleId);
        if (batchSize == 0) revert InvalidSaleParams();
        _processBatch(saleId, batchSize);
    }

    function _initSettlement(uint256 saleId, uint64 clearingPrice) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Closed) revert SaleNotClosed(saleId);
        if (clearingPrice < sale.reservePrice) {
            revert ClearingPriceBelowReserve(clearingPrice, sale.reservePrice);
        }

        sale.clearingPrice = clearingPrice;
        sale.settledCount = 0;
        sale.status = SaleStatus.Settling;

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        euint64 zero64 = FHE.asEuint64(0);
        euint64 initialWhole = FHE.asEuint64(sale.totalTokensForSale / TOKEN_UNIT);

        totals.totalRaised = zero64;
        totals.totalSoldWhole = zero64;
        totals.remainingWhole = initialWhole;

        FHE.allowThis(totals.totalRaised);
        FHE.allowThis(totals.totalSoldWhole);
        FHE.allowThis(totals.remainingWhole);
    }

    function _processBatch(uint256 saleId, uint256 batchSize) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        address[] storage bidders = _saleBidders[saleId];

        uint256 totalBidders = bidders.length;
        uint256 start = sale.settledCount;
        uint256 end = start + batchSize;
        if (end > totalBidders) end = totalBidders;

        uint64 clearingPrice = sale.clearingPrice;
        euint64 zero64 = FHE.asEuint64(0);
        euint64 remainingWhole = totals.remainingWhole;
        euint64 totalRaised = totals.totalRaised;
        euint64 totalSoldWhole = totals.totalSoldWhole;

        for (uint256 i = start; i < end; i++) {
            address bidderAddr = bidders[i];
            SealedBid storage bid = _bids[saleId][bidderAddr];

            // 1. Homomorphic price qualification: bid.maxPrice >= clearingPrice (scalar)
            ebool qualifies = FHE.ge(bid.maxPrice, clearingPrice);
            euint64 qualifiedDeposit = FHE.select(qualifies, bid.deposit, zero64);

            // 2. Desired whole tokens = floor(qualifiedDeposit / clearingPrice) (scalar euint64 div!)
            euint64 desiredWhole = FHE.div(qualifiedDeposit, clearingPrice);

            // 3. Cap against encrypted remaining whole-token supply
            euint64 allocatedWhole = FHE.min(desiredWhole, remainingWhole);
            remainingWhole = FHE.sub(remainingWhole, allocatedWhole);

            // 4. Exact cost = allocatedWhole * clearingPrice (scalar mul, always <= deposit!)
            euint64 actualCost = FHE.mul(allocatedWhole, clearingPrice);
            euint64 refund = FHE.sub(bid.deposit, actualCost);
            euint64 allocatedTokens = FHE.mul(allocatedWhole, TOKEN_UNIT);

            // 5. Store with strict bidder-only ACL
            bid.allocatedTokens = allocatedTokens;
            bid.actualCost = actualCost;
            bid.refund = refund;

            FHE.allowThis(allocatedTokens);
            FHE.allow(allocatedTokens, bidderAddr);
            FHE.allowThis(actualCost);
            FHE.allow(actualCost, bidderAddr);
            FHE.allowThis(refund);
            FHE.allow(refund, bidderAddr);

            // 6. Accumulate aggregate totals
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

        euint64 totalSold = FHE.mul(totals.totalSoldWhole, TOKEN_UNIT);
        euint64 unsoldTokens = FHE.mul(totals.remainingWhole, TOKEN_UNIT);

        totals.totalSold = totalSold;
        totals.unsoldTokens = unsoldTokens;

        FHE.allowThis(totals.totalRaised);
        FHE.allow(totals.totalRaised, sale.seller);
        FHE.allowThis(totalSold);
        FHE.allow(totalSold, sale.seller);
        FHE.allowThis(unsoldTokens);
        FHE.allow(unsoldTokens, sale.seller);

        // ONLY aggregate totals become publicly decryptable — NEVER individual bids
        FHE.makePubliclyDecryptable(totals.totalRaised);
        FHE.makePubliclyDecryptable(totalSold);

        sale.status = SaleStatus.Settled;
        emit SaleSettled(saleId, sale.clearingPrice, _saleBidders[saleId].length);
    }

    function finalizePublicTotals(
        uint256 saleId,
        uint64 clearTotalRaised,
        uint64 clearTotalSold,
        bytes calldata decryptionProof
    ) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);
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
    // Phase 4: Confidential Claim & Seller Withdrawal
    // -------------------------------------------------------------------------

    function claim(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);

        SealedBid storage bid = _bids[saleId][msg.sender];
        if (!bid.exists) revert NoBidFound(saleId, msg.sender);
        if (bid.claimed) revert AlreadyClaimed(saleId, msg.sender);

        bid.claimed = true;

        euint64 tokensToDeliver = bid.allocatedTokens;
        euint64 refundToDeliver = bid.refund;

        FHE.allowTransient(tokensToDeliver, sale.saleToken);
        IERC7984(sale.saleToken).confidentialTransfer(msg.sender, tokensToDeliver);

        FHE.allowTransient(refundToDeliver, address(paymentToken));
        paymentToken.confidentialTransfer(msg.sender, refundToDeliver);

        emit AllocationClaimed(saleId, msg.sender);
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
        return _bids[saleId][bidder].claimed;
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
            bool claimed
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
            bid.claimed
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
