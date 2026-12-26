// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IArbitratorV2, IArbitrableV2, IDisputeTemplateRegistry} from "../interfaces/IKleros.sol";

contract MockUSDC is ERC20("Mock USDC", "USDC") {
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice SIMULATED arbitrator: its owner gives the ruling. Never present this as Kleros.
contract SimulatedArbitrator is IArbitratorV2, IDisputeTemplateRegistry {
    address public immutable owner = msg.sender;
    uint256 public constant FEE = 0.0001 ether;
    address[] public arbitrables;
    uint256 public templates;
    mapping(uint256 => uint256) private _ruling;
    mapping(uint256 => bool) private _ruled;

    function arbitrationCost(bytes calldata) external pure returns (uint256) {
        return FEE;
    }

    function createDispute(uint256, bytes calldata) external payable returns (uint256 id) {
        require(msg.value >= FEE);
        id = arbitrables.length;
        arbitrables.push(msg.sender);
    }

    function giveRuling(uint256 id, uint256 ruling) external {
        recordRulingOnly(id, ruling);
        IArbitrableV2(arbitrables[id]).rule(id, ruling);
    }

    /// Mimics Kleros marking a case as ruled when its call to the escrow failed.
    function recordRulingOnly(uint256 id, uint256 ruling) public {
        require(msg.sender == owner);
        _ruling[id] = ruling;
        _ruled[id] = true;
    }

    function currentRuling(uint256 id) external view returns (uint256, bool, bool) {
        return (_ruling[id], false, false);
    }

    function disputes(uint256 id) external view returns (uint96, address, uint8, bool, bool, uint256) {
        return (1, arbitrables[id], _ruled[id] ? 4 : 0, _ruled[id], false, 0);
    }

    function setDisputeTemplate(string memory, string memory, string memory) external returns (uint256) {
        return templates++;
    }
}
