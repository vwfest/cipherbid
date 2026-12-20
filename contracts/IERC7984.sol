// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";

/**
 * @title IERC7984
 * @notice Verified interface matching Zama's live cUSDCMock (ERC-7984 ConfidentialWrapper)
 *         deployed on BNB Smart Chain Testnet at 0xbD875FBC6048461f703691793049Da082CeF9e78.
 */
interface IERC7984 {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function confidentialTotalSupply() external view returns (euint64);
    function confidentialBalanceOf(address account) external view returns (euint64);
    function isOperator(address holder, address spender) external view returns (bool);
    function setOperator(address operator, uint48 until) external;

    function confidentialTransfer(address to, euint64 amount) external returns (euint64);
    function confidentialTransfer(
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64);

    function confidentialTransferFrom(address from, address to, euint64 amount)
        external
        returns (euint64 transferred);
    function confidentialTransferFrom(
        address from,
        address to,
        externalEuint64 encryptedAmount,
        bytes calldata inputProof
    ) external returns (euint64 transferred);
}

interface IERC7984Wrapper is IERC7984 {
    function underlying() external view returns (address);
    function rate() external view returns (uint256);
    function wrap(address to, uint256 amount) external returns (euint64);
}
