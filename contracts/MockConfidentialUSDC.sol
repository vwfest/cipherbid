// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC7984Wrapper} from "./IERC7984.sol";

/**
 * @title MockUSDC
 * @notice Local Hardhat test mock matching BSC Testnet USDCMock (6 decimals, mint(address,uint256)).
 */
contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin (Mock)", "USDCMock") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/**
 * @title MockConfidentialUSDC
 * @notice Local Hardhat FHEVM test mock mirroring live BSC Testnet cUSDCMock (ERC-7984 wrapper).
 *         Implements real FHE euint64 balances, wrap(), setOperator(), and silent-zero transfers.
 */
contract MockConfidentialUSDC is ZamaBscConfig, IERC7984Wrapper {
    MockUSDC public immutable underlyingToken;
    euint64 private _totalSupply;
    mapping(address => euint64) private _balances;
    mapping(address => mapping(address => uint48)) private _operators;

    event ConfidentialTransfer(address indexed from, address indexed to, euint64 indexed amount);
    event OperatorSet(address indexed holder, address indexed operator, uint48 until);

    error ERC7984InvalidReceiver(address receiver);
    error ERC7984InvalidSender(address sender);
    error ERC7984UnauthorizedSpender(address holder, address spender);
    error ERC7984UnauthorizedUseOfEncryptedAmount(euint64 amount, address user);

    constructor(address underlying_) {
        underlyingToken = MockUSDC(underlying_);
        _totalSupply = FHE.asEuint64(0);
        FHE.allowThis(_totalSupply);
    }

    function name() external pure override returns (string memory) {
        return "Confidential USDC (Mock)";
    }

    function symbol() external pure override returns (string memory) {
        return "cUSDCMock";
    }

    function decimals() external pure override returns (uint8) {
        return 6;
    }

    function underlying() external view override returns (address) {
        return address(underlyingToken);
    }

    function rate() external pure override returns (uint256) {
        return 1;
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

    function wrap(address to, uint256 amount) external override returns (euint64) {
        if (to == address(0)) revert ERC7984InvalidReceiver(to);
        require(amount <= type(uint64).max, "amount overflow");
        underlyingToken.transferFrom(msg.sender, address(this), amount);

        euint64 encAmount = FHE.asEuint64(uint64(amount));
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
        returns (euint64)
    {
        if (!FHE.isAllowed(amount, msg.sender)) {
            revert ERC7984UnauthorizedUseOfEncryptedAmount(amount, msg.sender);
        }
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransfer(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external override returns (euint64) {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        return _transfer(msg.sender, to, amount);
    }

    function confidentialTransferFrom(address from, address to, euint64 amount)
        public
        override
        returns (euint64)
    {
        if (!isOperator(from, msg.sender)) revert ERC7984UnauthorizedSpender(from, msg.sender);
        if (!FHE.isAllowed(amount, msg.sender)) {
            revert ERC7984UnauthorizedUseOfEncryptedAmount(amount, msg.sender);
        }
        return _transfer(from, to, amount);
    }

    function confidentialTransferFrom(
        address from,
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external override returns (euint64) {
        if (!isOperator(from, msg.sender)) revert ERC7984UnauthorizedSpender(from, msg.sender);
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        return _transfer(from, to, amount);
    }

    function _transfer(address from, address to, euint64 amount)
        internal
        returns (euint64 transferred)
    {
        if (from == address(0)) revert ERC7984InvalidSender(from);
        if (to == address(0)) revert ERC7984InvalidReceiver(to);

        euint64 fromBal = _balances[from];
        if (!FHE.isInitialized(fromBal)) {
            fromBal = FHE.asEuint64(0);
        }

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
