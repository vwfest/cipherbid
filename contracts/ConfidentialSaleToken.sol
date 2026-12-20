// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title ConfidentialSaleToken
 * @notice ERC-7984 Confidential Launch Token (6 decimals) for CipherBid sealed-bid token sales.
 *         Tracks plaintext _mintedSupply to prevent uint64 overflow under FHE, and exposes
 *         a rate-capped testnet faucetMint() so any judge or tester can launch a test sale.
 */
contract ConfidentialSaleToken is ZamaBscConfig, Ownable, IERC7984 {
    string private _name;
    string private _symbol;
    uint8 private constant _DECIMALS = 6;
    uint64 public constant MAX_FAUCET_MINT = 1_000_000 * 1_000_000; // 1,000,000 CBR per call

    uint64 private _mintedSupply;
    euint64 private _totalSupply;
    mapping(address holder => euint64 balance) private _balances;
    mapping(address holder => mapping(address spender => uint48 until)) private _operators;
    mapping(address minter => bool allowed) public isMinter;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 indexed amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);
    event MinterUpdated(address indexed minter, bool allowed);

    error InvalidReceiver(address receiver);
    error InvalidSender(address sender);
    error InvalidMintAmount(uint64 amount);
    error SupplyCapExceeded(uint64 currentSupply, uint64 requested);
    error FaucetCapExceeded(uint64 requested, uint64 maxPerCall);
    error UnauthorizedSpender(address holder, address spender);
    error UnauthorizedEncryptedAmount(euint64 amount, address caller);
    error UnauthorizedMinter(address caller);

    constructor(
        string memory name_,
        string memory symbol_,
        address initialOwner
    ) Ownable(initialOwner) {
        _name = name_;
        _symbol = symbol_;
        _totalSupply = FHE.asEuint64(0);
        FHE.allowThis(_totalSupply);
        isMinter[initialOwner] = true;
    }

    function setMinter(address minter, bool allowed) external onlyOwner {
        isMinter[minter] = allowed;
        emit MinterUpdated(minter, allowed);
    }

    function name() external view override returns (string memory) {
        return _name;
    }

    function symbol() external view override returns (string memory) {
        return _symbol;
    }

    function decimals() external pure override returns (uint8) {
        return _DECIMALS;
    }

    function mintedSupply() external view returns (uint64) {
        return _mintedSupply;
    }

    function confidentialTotalSupply() external view override returns (euint64) {
        return _totalSupply;
    }

    function confidentialBalanceOf(address account) external view override returns (euint64) {
        return _balances[account];
    }

    function isOperator(address holder, address spender) public view override returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    function setOperator(address operator, uint48 until) external override {
        _operators[msg.sender][operator] = until;
        emit OperatorSet(msg.sender, operator, until);
    }

    /**
     * @notice Authorized mint with strict uint64 supply-cap protection.
     */
    function mint(address to, uint64 amount) external returns (euint64 minted) {
        if (!isMinter[msg.sender]) revert UnauthorizedMinter(msg.sender);
        return _mintChecked(to, amount);
    }

    /**
     * @notice Testnet faucet mint (capped at 1,000,000 CBR per call) so any judge or tester
     *         can spin up and test a full Confidential Sealed-Bid Token Sale end-to-end.
     */
    function faucetMint(uint64 amount) external returns (euint64 minted) {
        if (amount == 0) revert InvalidMintAmount(amount);
        if (amount > MAX_FAUCET_MINT) revert FaucetCapExceeded(amount, MAX_FAUCET_MINT);
        return _mintChecked(msg.sender, amount);
    }

    function _mintChecked(address to, uint64 amount) internal returns (euint64 minted) {
        if (to == address(0)) revert InvalidReceiver(to);
        if (amount == 0) revert InvalidMintAmount(amount);
        if (uint256(_mintedSupply) + uint256(amount) > type(uint64).max) {
            revert SupplyCapExceeded(_mintedSupply, amount);
        }

        _mintedSupply += amount;

        euint64 encAmount = FHE.asEuint64(amount);
        euint64 current = _balances[to];
        euint64 updated = FHE.isInitialized(current) ? FHE.add(current, encAmount) : encAmount;
        _balances[to] = updated;
        _totalSupply = FHE.add(_totalSupply, encAmount);

        FHE.allowThis(updated);
        FHE.allow(updated, to);
        FHE.allowThis(_totalSupply);
        FHE.allowThis(encAmount);
        FHE.allow(encAmount, to);

        emit ConfidentialTransfer(address(0), to, encAmount);
        return encAmount;
    }

    function confidentialTransfer(address to, euint64 amount)
        public
        override
        returns (euint64 transferred)
    {
        if (!FHE.isAllowed(amount, msg.sender)) {
            revert UnauthorizedEncryptedAmount(amount, msg.sender);
        }
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransfer(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external override returns (euint64 transferred) {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount)
        public
        override
        returns (euint64 transferred)
    {
        if (!isOperator(from, msg.sender)) revert UnauthorizedSpender(from, msg.sender);
        if (!FHE.isAllowed(amount, msg.sender)) {
            revert UnauthorizedEncryptedAmount(amount, msg.sender);
        }
        return _transfer(from, to, amount);
    }

    function confidentialTransferFrom(
        address from,
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external override returns (euint64 transferred) {
        if (!isOperator(from, msg.sender)) revert UnauthorizedSpender(from, msg.sender);
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        return _transfer(from, to, amount);
    }

    function _transfer(address from, address to, euint64 amount)
        internal
        returns (euint64 transferred)
    {
        if (from == address(0)) revert InvalidSender(from);
        if (to == address(0)) revert InvalidReceiver(to);

        euint64 fromBal = _balances[from];
        if (!FHE.isInitialized(fromBal)) {
            fromBal = FHE.asEuint64(0);
        }

        // ERC-7984 silent-zero transfer: never leaks balance via revert
        ebool canTransfer = FHE.ge(fromBal, amount);
        transferred = FHE.select(canTransfer, amount, FHE.asEuint64(0));

        euint64 newFromBal = FHE.sub(fromBal, transferred);
        _balances[from] = newFromBal;
        FHE.allowThis(newFromBal);
        FHE.allow(newFromBal, from);

        euint64 toBal = _balances[to];
        euint64 newToBal = FHE.isInitialized(toBal)
            ? FHE.add(toBal, transferred)
            : transferred;
        _balances[to] = newToBal;
        FHE.allowThis(newToBal);
        FHE.allow(newToBal, to);

        FHE.allowThis(transferred);
        FHE.allow(transferred, from);
        FHE.allow(transferred, to);
        if (msg.sender != from && msg.sender != to) {
            FHE.allowTransient(transferred, msg.sender);
        }

        emit ConfidentialTransfer(from, to, transferred);
    }
}
