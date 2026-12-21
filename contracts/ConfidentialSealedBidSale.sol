// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title ConfidentialSealedBidSale (CipherBid v3)
 * @notice Trustless confidential sealed-bid token sale on BNB Smart Chain powered by
 *         Zama Protocol FHEVM v0.14 and ERC-7984 (cUSDCMock).
 *
 * @dev v3 upgrade: uniform clearing price is discovered inside FHE over a discrete
 *      8-tick price ladder. The seller cannot choose or override the clearing price.
 *      FHE.div only accepts a plaintext divisor, so the encrypted clearing tick is
 *      published via KMS and locked with FHE.checkSignatures before settlement.
 *
 *      Hardened Security Properties:
 *      - C-1 (Solvent Escrow): Captures actual ERC-7984 funded handle on createSale();
 *        rejects saleToken == paymentToken and past/stale sale windows; derives settlement
 *        supply & unsold tokens strictly from fundedTokens (zero cross-sale drain possible).
 *      - H-1 (Zero Fund Lock): Clearing discovery, KMS lock, and settleBatch() are
 *        permissionless so a seller cannot stall. Unsettled sales past endTime +
 *        SETTLEMENT_TIMEOUT (7d) can be cancelled permissionlessly.
 *      - H-2 (Anti-Sybil Bond): Optional refundable native bidBondWei per bid (0 = frictionless).
 *      - M-1 (Isolated Refunds): claimRefund() and claimTokens() are independent so a broken
 *        or malicious saleToken can NEVER trap a bidder's cUSDC refund.
 *      - M-2 (Fair Settlement Order): For < 3 bidder sales, a pseudo-random settlementOffset
 *        is the privacy-preserving fallback when a public fill ratio would leak demand.
 *      - M-3 (k-Anonymity Gate): Aggregate totals are only made publicly decryptable when
 *        bidderCount >= 3, preventing deduction of individual bids in 1-2 bidder sales.
 *      - V3-1 (Trustless Clearing): 8-tick FHE demand curve; highest tick with demand >=
 *        funded whole supply wins; undersubscribed sales clear at reserve.
 *      - V3-2 (Isolated Seller Withdrawals): cUSDC proceeds and unsold sale tokens withdraw
 *        independently so a reverting sale token cannot block the seller's cUSDC payout.
 *      - V3-3 (Privacy-Preserving Pro-Rata): When bidderCount >= 3, KMS verifies aggregate
 *        clearing-tick demand and funded whole supply. If demand > supply, every qualifying
 *        bidder receives floor(desired * supply / demand) and a private refund for the rest.
 *        Rounding dust stays in unsold tokens. Sales with < 3 bidders NEVER publish demand
 *        or a fill ratio; they settle with encrypted sequential fills so a 1- or 2-bidder
 *        sale cannot leak an individual's exact order size.
 *
 *      Privacy boundary:
 *      - Individual deposit, maxPrice, allocation, cost, and refund stay euint64 with
 *        per-bidder ACL only.
 *      - Aggregate demand / fill ratio is public only when bidderCount >= 3.
 *      - FHE.div / FHE.mulDiv require a plaintext divisor, which is why the >= 3 path
 *        uses a KMS-verified aggregate ratio rather than an encrypted denominator.
 */
contract ConfidentialSealedBidSale is ZamaBscConfig, ReentrancyGuard {
    uint64 public constant TOKEN_UNIT = 1_000_000; // 6 decimals (matches cUSDCMock & CBR)
    uint16 public constant MAX_BIDDERS_LIMIT = 64;
    uint16 public constant MAX_SINGLE_TX_SETTLE = 4;
    uint16 public constant MAX_DEMAND_BATCH = 2;
    uint8 public constant PRICE_TICK_COUNT = 8;
    uint16 public constant MIN_BIDDERS_FOR_PUBLIC_TOTALS = 3;
    uint64 public constant MIN_DURATION = 60;
    uint64 public constant MAX_DURATION = 30 days;
    uint64 public constant MAX_START_DRIFT = 300; // 5 min tolerance for startTime
    uint64 public constant SETTLEMENT_TIMEOUT = 7 days;
    uint256 public constant MAX_TITLE_BYTES = 128;

    enum SaleStatus {
        Open,
        Closed,
        Discovering,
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
        uint64 priceTickSize;      // ladder step in micro-cUSDC; ticks = reserve + i * tickSize
        uint64 clearingPrice;      // locked after KMS verification, >= reservePrice
        uint32 settlementOffset;   // < 3 bidder fallback only; 0 when pro-rata/100% independent fills run
        uint256 demandCount;       // bidders whose demand has been accumulated
        uint256 settledCount;      // number of bidders settled so far
        SaleStatus status;
        bool paymentProceedsWithdrawn;
        bool unsoldTokensWithdrawn;
        bool publicTotalsEnabled;  // true only when bidderCount >= 3 (k-anonymity)
        bool publicTotalsFinalized;
        bool clearingComputed;     // encrypted clearing tick published for KMS
        bool fillRatioFinalized;   // true once settlement may begin
        bool proRataEnabled;       // true only for >= 3 bidder oversubscribed sales
        bool independentFills;     // true when >= 3: 100% or pro-rata, no sequential remainder
        uint64 clearFillDemand;    // KMS aggregate whole-token demand at clearing; 0 if < 3
        uint64 clearFillSupply;    // KMS funded whole supply; 0 if < 3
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
        euint64 clearingPriceEnc;  // FHE-discovered uniform clearing price (micro-cUSDC)
        euint64 fillDemandEnc;     // encrypted demand at the locked clearing tick
        euint64 fillSupplyEnc;     // encrypted funded whole-token supply
        euint64[8] demandWhole;    // encrypted whole-token demand at each ladder tick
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
        uint256 bidBondWei,
        uint64 priceTickSize
    );
    event SealedBidSubmitted(uint256 indexed saleId, address indexed bidder, uint256 bidderIndex);
    event SaleClosed(uint256 indexed saleId, uint256 bidderCount);
    event ClearingDiscoveryStarted(uint256 indexed saleId, uint256 bidderCount);
    event DemandBatchProcessed(uint256 indexed saleId, uint256 demandSoFar, uint256 totalBidders);
    event ClearingPriceComputed(uint256 indexed saleId);
    event FillRatioInputsPublished(uint256 indexed saleId);
    event FillRatioFinalized(
        uint256 indexed saleId,
        uint64 clearFillDemand,
        uint64 clearFillSupply,
        bool proRataEnabled
    );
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
    event SellerPaymentWithdrawn(uint256 indexed saleId, address indexed seller);
    event SellerUnsoldTokensWithdrawn(uint256 indexed saleId, address indexed seller);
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
    error SaleNotDiscovering(uint256 saleId);
    error SaleNotSettling(uint256 saleId);
    error SaleNotSettled(uint256 saleId);
    error SaleNotCancelled(uint256 saleId);
    error SaleNotClaimableForRefund(uint256 saleId);
    error SettlementTimeoutNotReached(uint256 saleId, uint64 unlockTime);
    error CannotCancelSale(uint256 saleId);
    error UsePaginatedSettlement(uint256 bidderCount, uint16 maxSingleTx);
    error UsePaginatedDemand(uint256 bidderCount, uint16 maxDemandBatch);
    error DemandIncomplete(uint256 saleId, uint256 demandCount, uint256 bidderCount);
    error ClearingNotComputed(uint256 saleId);
    error ClearingAlreadyComputed(uint256 saleId);
    error ClearingAlreadyFinalized(uint256 saleId);
    error InvalidClearingTick(uint64 clearingPrice);
    error FillRatioNotReady(uint256 saleId);
    error FillRatioAlreadyFinalized(uint256 saleId);
    error PublicFillRatioDisabled(uint256 saleId);
    error InvalidFillRatio(uint64 clearFillDemand, uint64 clearFillSupply);
    error NotSeller(address caller);
    error MaxBiddersReached(uint256 saleId);
    error BidAlreadySubmitted(uint256 saleId, address bidder);
    error NoBidFound(uint256 saleId, address bidder);
    error RefundAlreadyClaimed(uint256 saleId, address bidder);
    error TokensAlreadyClaimed(uint256 saleId, address bidder);
    error AlreadyClaimed(uint256 saleId, address bidder);
    error PaymentAlreadyWithdrawn(uint256 saleId);
    error UnsoldAlreadyWithdrawn(uint256 saleId);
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
     * @param  priceTickSize Ladder step in micro-cUSDC. Pass 0 to default to
     *         max(reservePrice / 4, 1). Clearing is discovered on 8 ticks:
     *         reserve, reserve+tick, ..., reserve+7*tick.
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
        uint256 bidBondWei,
        uint64 priceTickSize
    ) external nonReentrant returns (uint256 saleId) {
        uint64 resolvedStart = startTime == 0 ? uint64(block.timestamp) : startTime;
        uint64 minAllowedStart = block.timestamp > MAX_START_DRIFT
            ? uint64(block.timestamp) - MAX_START_DRIFT
            : 0;
        uint64 resolvedTick = priceTickSize == 0
            ? (reservePrice / 4 > 0 ? reservePrice / 4 : 1)
            : priceTickSize;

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
            maxBidders > MAX_BIDDERS_LIMIT ||
            resolvedTick == 0 ||
            uint256(reservePrice) + uint256(PRICE_TICK_COUNT - 1) * uint256(resolvedTick) >
            type(uint64).max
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
            priceTickSize: resolvedTick,
            clearingPrice: 0,
            settlementOffset: 0,
            demandCount: 0,
            settledCount: 0,
            status: SaleStatus.Open,
            paymentProceedsWithdrawn: false,
            unsoldTokensWithdrawn: false,
            publicTotalsEnabled: false,
            publicTotalsFinalized: false,
            clearingComputed: false,
            fillRatioFinalized: false,
            proRataEnabled: false,
            independentFills: false,
            clearFillDemand: 0,
            clearFillSupply: 0,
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
            bidBondWei,
            resolvedTick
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
    // Phase 3: Trustless FHE Clearing-Price Discovery
    // -------------------------------------------------------------------------

    /**
     * @notice Permissionless start of FHE demand accumulation on the 8-tick ladder.
     *         0-bidder sales skip discovery and settle immediately at the reserve price.
     */
    function beginClearing(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Closed) revert SaleNotClosed(saleId);

        uint256 bidderCount = _saleBidders[saleId].length;
        if (bidderCount == 0) {
            sale.clearingPrice = sale.reservePrice;
            sale.clearingComputed = true;
            sale.fillRatioFinalized = true;
            _startSettlement(saleId);
            _finalizeSettlement(saleId);
            return;
        }

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        euint64 zero64 = FHE.asEuint64(0);
        for (uint8 i = 0; i < PRICE_TICK_COUNT; i++) {
            totals.demandWhole[i] = zero64;
            FHE.allowThis(totals.demandWhole[i]);
        }

        sale.demandCount = 0;
        sale.status = SaleStatus.Discovering;
        emit ClearingDiscoveryStarted(saleId, bidderCount);
    }

    /**
     * @notice Convenience path for small sales (<= MAX_DEMAND_BATCH bidders): accumulate
     *         every bid's demand and compute the encrypted clearing tick in one tx.
     */
    function discoverClearing(uint256 saleId) external nonReentrant {
        uint256 count = _saleBidders[saleId].length;
        if (count > MAX_DEMAND_BATCH) {
            revert UsePaginatedDemand(count, MAX_DEMAND_BATCH);
        }
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Closed) revert SaleNotClosed(saleId);

        if (count == 0) {
            sale.clearingPrice = sale.reservePrice;
            sale.clearingComputed = true;
            sale.fillRatioFinalized = true;
            _startSettlement(saleId);
            _finalizeSettlement(saleId);
            return;
        }

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        euint64 zero64 = FHE.asEuint64(0);
        for (uint8 i = 0; i < PRICE_TICK_COUNT; i++) {
            totals.demandWhole[i] = zero64;
            FHE.allowThis(totals.demandWhole[i]);
        }
        sale.demandCount = 0;
        sale.status = SaleStatus.Discovering;
        emit ClearingDiscoveryStarted(saleId, count);

        _accumulateDemand(saleId, count);
        _computeClearingPrice(saleId);
    }

    /**
     * @notice Permissionless HCU-safe demand batch. batchSize is clamped to
     *         MAX_DEMAND_BATCH (2) so 8 ticks * per-bidder euint64 div stays
     *         under the 20M transaction HCU cap.
     */
    function accumulateDemandBatch(uint256 saleId, uint256 batchSize) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Discovering) revert SaleNotDiscovering(saleId);
        if (sale.clearingComputed) revert ClearingAlreadyComputed(saleId);
        if (batchSize == 0) revert InvalidSaleParams();
        _accumulateDemand(saleId, batchSize);
    }

    /**
     * @notice After every bidder's demand is accumulated, compute the highest ladder
     *         tick whose encrypted demand still covers funded whole supply. The
     *         resulting euint64 is made publicly decryptable for KMS verification.
     */
    function computeClearingPrice(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Discovering) revert SaleNotDiscovering(saleId);
        if (sale.clearingComputed) revert ClearingAlreadyComputed(saleId);
        uint256 bidderCount = _saleBidders[saleId].length;
        if (sale.demandCount != bidderCount) {
            revert DemandIncomplete(saleId, sale.demandCount, bidderCount);
        }
        _computeClearingPrice(saleId);
    }

    /**
     * @notice Permissionless KMS lock of the FHE-discovered clearing price.
     *         The seller cannot substitute a different price: checkSignatures binds
     *         `clearClearingPrice` to the encrypted handle.
     */
    function finalizeClearingPrice(
        uint256 saleId,
        uint64 clearClearingPrice,
        bytes calldata decryptionProof
    ) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Discovering) revert SaleNotDiscovering(saleId);
        if (!sale.clearingComputed) revert ClearingNotComputed(saleId);
        if (sale.clearingPrice != 0) revert ClearingAlreadyFinalized(saleId);
        if (!_isLadderTick(sale, clearClearingPrice)) {
            revert InvalidClearingTick(clearClearingPrice);
        }

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(totals.clearingPriceEnc);
        bytes memory abiEncodedCleartexts = abi.encode(clearClearingPrice);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        sale.clearingPrice = clearClearingPrice;

        uint256 bidderCount = _saleBidders[saleId].length;
        if (bidderCount >= MIN_BIDDERS_FOR_PUBLIC_TOTALS) {
            _publishFillRatioInputs(saleId);
        } else {
            // Privacy fallback: never publish 1- or 2-bidder demand.
            sale.fillRatioFinalized = true;
            sale.proRataEnabled = false;
            sale.independentFills = false;
            _startSettlement(saleId);
        }
    }

    /**
     * @notice Permissionless KMS lock of the aggregate fill ratio for sales with
     *         >= 3 bidders. The seller cannot substitute demand or supply figures.
     */
    function finalizeFillRatio(
        uint256 saleId,
        uint64 clearFillDemand,
        uint64 clearFillSupply,
        bytes calldata decryptionProof
    ) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Discovering) revert SaleNotDiscovering(saleId);
        if (sale.clearingPrice == 0) revert ClearingNotComputed(saleId);
        if (_saleBidders[saleId].length < MIN_BIDDERS_FOR_PUBLIC_TOTALS) {
            revert PublicFillRatioDisabled(saleId);
        }
        if (sale.fillRatioFinalized) revert FillRatioAlreadyFinalized(saleId);

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(totals.fillDemandEnc);
        handles[1] = FHE.toBytes32(totals.fillSupplyEnc);
        bytes memory abiEncodedCleartexts = abi.encode(clearFillDemand, clearFillSupply);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);

        sale.clearFillDemand = clearFillDemand;
        sale.clearFillSupply = clearFillSupply;
        sale.independentFills = true;
        sale.proRataEnabled = clearFillDemand > clearFillSupply && clearFillDemand > 0;
        sale.fillRatioFinalized = true;

        emit FillRatioFinalized(saleId, clearFillDemand, clearFillSupply, sale.proRataEnabled);
        _startSettlement(saleId);
    }

    function _publishFillRatioInputs(uint256 saleId) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        uint8 tickIndex = uint8((sale.clearingPrice - sale.reservePrice) / sale.priceTickSize);

        totals.fillDemandEnc = totals.demandWhole[tickIndex];
        totals.fillSupplyEnc = FHE.div(totals.fundedTokens, TOKEN_UNIT);
        FHE.allowThis(totals.fillDemandEnc);
        FHE.allowThis(totals.fillSupplyEnc);
        FHE.makePubliclyDecryptable(totals.fillDemandEnc);
        FHE.makePubliclyDecryptable(totals.fillSupplyEnc);

        emit FillRatioInputsPublished(saleId);
    }

    function _accumulateDemand(uint256 saleId, uint256 batchSize) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        address[] storage bidders = _saleBidders[saleId];

        uint256 totalBidders = bidders.length;
        uint256 start = sale.demandCount;
        uint256 remaining = totalBidders - start;
        uint256 capped = batchSize < remaining ? batchSize : remaining;
        if (capped > MAX_DEMAND_BATCH) capped = MAX_DEMAND_BATCH;
        uint256 end = start + capped;

        euint64 zero64 = FHE.asEuint64(0);
        euint64[8] memory demand;
        for (uint8 t = 0; t < PRICE_TICK_COUNT; t++) {
            demand[t] = totals.demandWhole[t];
        }

        for (uint256 i = start; i < end; i++) {
            SealedBid storage bid = _bids[saleId][bidders[i]];
            for (uint8 t = 0; t < PRICE_TICK_COUNT; t++) {
                uint64 tick = _tickPrice(sale, t);
                ebool qualifies = FHE.ge(bid.maxPrice, tick);
                euint64 desiredWhole = FHE.div(bid.deposit, tick);
                euint64 contrib = FHE.select(qualifies, desiredWhole, zero64);
                demand[t] = FHE.add(demand[t], contrib);
            }
        }

        for (uint8 t = 0; t < PRICE_TICK_COUNT; t++) {
            totals.demandWhole[t] = demand[t];
            FHE.allowThis(totals.demandWhole[t]);
        }

        sale.demandCount = end;
        emit DemandBatchProcessed(saleId, end, totalBidders);
    }

    function _computeClearingPrice(uint256 saleId) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];

        euint64 supplyWhole = FHE.div(totals.fundedTokens, TOKEN_UNIT);
        euint64 clearing = FHE.asEuint64(sale.reservePrice);

        // Walk low -> high: keep raising the tick while demand still covers supply.
        for (uint8 t = 0; t < PRICE_TICK_COUNT; t++) {
            ebool fills = FHE.ge(totals.demandWhole[t], supplyWhole);
            clearing = FHE.select(fills, FHE.asEuint64(_tickPrice(sale, t)), clearing);
        }

        totals.clearingPriceEnc = clearing;
        FHE.allowThis(clearing);
        FHE.allow(clearing, sale.seller);
        FHE.makePubliclyDecryptable(clearing);

        sale.clearingComputed = true;
        emit ClearingPriceComputed(saleId);
    }

    function _tickPrice(SaleConfig storage sale, uint8 index) internal view returns (uint64) {
        return sale.reservePrice + uint64(index) * sale.priceTickSize;
    }

    function _isLadderTick(SaleConfig storage sale, uint64 price) internal view returns (bool) {
        if (price < sale.reservePrice) return false;
        uint64 delta = price - sale.reservePrice;
        if (delta % sale.priceTickSize != 0) return false;
        return delta / sale.priceTickSize < PRICE_TICK_COUNT;
    }

    // -------------------------------------------------------------------------
    // Phase 4: Confidential FHE Settlement (Settling -> Settled)
    // -------------------------------------------------------------------------

    /**
     * @notice Permissionless single-transaction settlement for small sales
     *         (<= MAX_SINGLE_TX_SETTLE bidders) after the clearing price is locked.
     */
    function settleSale(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settling) revert SaleNotSettling(saleId);
        if (!sale.fillRatioFinalized) revert FillRatioNotReady(saleId);
        uint256 count = _saleBidders[saleId].length;
        if (count > MAX_SINGLE_TX_SETTLE) {
            revert UsePaginatedSettlement(count, MAX_SINGLE_TX_SETTLE);
        }
        if (count == 0) {
            _finalizeSettlement(saleId);
        } else {
            _processBatch(saleId, count);
        }
    }

    /**
     * @notice H-1: Permissionless batch settlement once the KMS-locked clearing
     *         price is in place, so a seller cannot stall settlement mid-way.
     *         batchSize is clamped to MAX_SINGLE_TX_SETTLE for HCU safety.
     */
    function settleBatch(uint256 saleId, uint256 batchSize) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (sale.status != SaleStatus.Settling) revert SaleNotSettling(saleId);
        if (!sale.fillRatioFinalized) revert FillRatioNotReady(saleId);
        if (batchSize == 0) revert InvalidSaleParams();
        _processBatch(saleId, batchSize);
    }

    /**
     * @notice H-1 FIX: Emergency permissionless cancellation if clearing/settlement
     *         is not finished within SETTLEMENT_TIMEOUT (7 days) after endTime.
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

    function _startSettlement(uint256 saleId) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        uint256 totalBidders = _saleBidders[saleId].length;
        uint32 offset = 0;
        if (!sale.independentFills && totalBidders > 1) {
            offset = uint32(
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
            );
        }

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

        emit SettlementStarted(saleId, sale.clearingPrice, offset);
    }

    function _processBatch(uint256 saleId, uint256 batchSize) internal {
        SaleConfig storage sale = _getSaleStorage(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        address[] storage bidders = _saleBidders[saleId];

        uint256 totalBidders = bidders.length;
        uint256 start = sale.settledCount;
        // L-2 FIX: Overflow-safe batch end calculation
        uint256 remaining = totalBidders - start;
        uint256 capped = batchSize < remaining ? batchSize : remaining;
        if (capped > MAX_SINGLE_TX_SETTLE) capped = MAX_SINGLE_TX_SETTLE;
        uint256 end = start + capped;

        uint64 clearingPrice = sale.clearingPrice;
        uint256 offset = sale.settlementOffset;
        euint64 zero64 = FHE.asEuint64(0);
        euint64 remainingWhole = totals.remainingWhole;
        euint64 totalRaised = totals.totalRaised;
        euint64 totalSoldWhole = totals.totalSoldWhole;
        bool independent = sale.independentFills;
        bool proRata = sale.proRataEnabled;
        uint64 fillSupply = sale.clearFillSupply;
        uint64 fillDemand = sale.clearFillDemand;

        for (uint256 i = start; i < end; i++) {
            address bidderAddr = independent
                ? bidders[i]
                : bidders[(offset + i) % totalBidders];
            SealedBid storage bid = _bids[saleId][bidderAddr];

            ebool qualifies = FHE.ge(bid.maxPrice, clearingPrice);
            euint64 qualifiedDeposit = FHE.select(qualifies, bid.deposit, zero64);
            euint64 desiredWhole = FHE.div(qualifiedDeposit, clearingPrice);

            euint64 allocatedWhole;
            if (independent) {
                // >= 3 bidders: 100% fill if undersubscribed, else round-down pro-rata.
                allocatedWhole = proRata
                    ? FHE.mulDiv(desiredWhole, fillSupply, fillDemand)
                    : desiredWhole;
            } else {
                // < 3 bidder privacy fallback: encrypted sequential remainder, no public demand.
                allocatedWhole = FHE.min(desiredWhole, remainingWhole);
                remainingWhole = FHE.sub(remainingWhole, allocatedWhole);
            }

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

        euint64 totalSoldWhole = FHE.isInitialized(totals.totalSoldWhole)
            ? totals.totalSoldWhole
            : FHE.asEuint64(0);
        euint64 totalRaised = FHE.isInitialized(totals.totalRaised)
            ? totals.totalRaised
            : FHE.asEuint64(0);
        totals.totalRaised = totalRaised;
        totals.totalSoldWhole = totalSoldWhole;

        euint64 totalSold = FHE.mul(totalSoldWhole, TOKEN_UNIT);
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
    // Phase 5: Isolated Confidential Claims & Seller Withdrawals (M-1 + V3-2)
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

    /**
     * @notice V3-2: Withdraw ONLY confidential cUSDC sale proceeds. Isolated from
     *         saleToken so a reverting launch token cannot block the seller payout.
     */
    function withdrawPaymentProceeds(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);
        if (sale.paymentProceedsWithdrawn) revert PaymentAlreadyWithdrawn(saleId);

        sale.paymentProceedsWithdrawn = true;

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        FHE.allowTransient(totals.totalRaised, address(paymentToken));
        paymentToken.confidentialTransfer(sale.seller, totals.totalRaised);

        emit SellerPaymentWithdrawn(saleId, sale.seller);
    }

    /**
     * @notice V3-2: Withdraw ONLY unsold confidential launch tokens after settlement.
     */
    function withdrawUnsoldTokens(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Settled) revert SaleNotSettled(saleId);
        if (sale.unsoldTokensWithdrawn) revert UnsoldAlreadyWithdrawn(saleId);

        sale.unsoldTokensWithdrawn = true;

        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        FHE.allowTransient(totals.unsoldTokens, sale.saleToken);
        IERC7984(sale.saleToken).confidentialTransfer(sale.seller, totals.unsoldTokens);

        emit SellerUnsoldTokensWithdrawn(saleId, sale.seller);
    }

    /**
     * @notice Allows seller to recover escrowed fundedTokens after a sale is Cancelled.
     */
    function withdrawCancelledTokens(uint256 saleId) external nonReentrant {
        SaleConfig storage sale = _getSaleStorage(saleId);
        if (msg.sender != sale.seller) revert NotSeller(msg.sender);
        if (sale.status != SaleStatus.Cancelled) revert SaleNotCancelled(saleId);
        if (sale.unsoldTokensWithdrawn) revert UnsoldAlreadyWithdrawn(saleId);

        sale.unsoldTokensWithdrawn = true;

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

    function getPriceLadder(uint256 saleId) external view returns (uint64[8] memory ticks) {
        SaleConfig storage sale = _getSaleStorage(saleId);
        for (uint8 i = 0; i < PRICE_TICK_COUNT; i++) {
            ticks[i] = _tickPrice(sale, i);
        }
    }

    function getEncryptedClearingPrice(uint256 saleId) external view returns (euint64) {
        _validateSaleId(saleId);
        return _saleTotals[saleId].clearingPriceEnc;
    }

    function getEncryptedFillRatioInputs(uint256 saleId)
        external
        view
        returns (euint64 fillDemand, euint64 fillSupply)
    {
        _validateSaleId(saleId);
        EncryptedSaleTotals storage totals = _saleTotals[saleId];
        return (totals.fillDemandEnc, totals.fillSupplyEnc);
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
