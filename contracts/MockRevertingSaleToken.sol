// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "./IERC7984.sol";

/**
 * @title MockRevertingSaleToken
 * @notice Test-only mock that accepts createSale escrow but reverts on confidentialTransfer,
 *         verifying M-1 (a broken/malicious saleToken can never trap a bidder's cUSDC refund).
 */
contract MockRevertingSaleToken is ZamaBscConfig, IERC7984 {
    bool public failTransfers = false;
    mapping(address => mapping(address => uint48)) private _operators;

    function setFailTransfers(bool fail_) external {
        failTransfers = fail_;
    }

    function name() external pure override returns (string memory) { return "Broken Token"; }
    function symbol() external pure override returns (string memory) { return "BRK"; }
    function decimals() external pure override returns (uint8) { return 6; }
    function confidentialTotalSupply() external view override returns (euint64) { return euint64.wrap(bytes32(0)); }
    function confidentialBalanceOf(address) external view override returns (euint64) { return euint64.wrap(bytes32(0)); }

    function isOperator(address holder, address spender) public view override returns (bool) {
        return holder == spender || block.timestamp <= _operators[holder][spender];
    }

    function setOperator(address operator, uint48 until) external override {
        _operators[msg.sender][operator] = until;
    }

    function confidentialTransfer(address, euint64 amount) external override returns (euint64) {
        if (failTransfers) revert("BROKEN_SALE_TOKEN");
        return amount;
    }

    function confidentialTransfer(address, externalEuint64, bytes calldata) external override returns (euint64) {
        if (failTransfers) revert("BROKEN_SALE_TOKEN");
        return FHE.asEuint64(0);
    }

    function confidentialTransferFrom(address, address, euint64 amount) external override returns (euint64) {
        FHE.allowTransient(amount, msg.sender);
        return amount;
    }

    function confidentialTransferFrom(address, address, externalEuint64, bytes calldata) external override returns (euint64) {
        return FHE.asEuint64(0);
    }
}
