// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

/// Minimal Kleros V2 interfaces (signatures match kleros/kleros-v2).
interface IArbitratorV2 {
    function createDispute(uint256 _numberOfChoices, bytes calldata _extraData)
        external payable returns (uint256 disputeID);
    function arbitrationCost(bytes calldata _extraData) external view returns (uint256 cost);
    function currentRuling(uint256 _disputeID) external view returns (uint256 ruling, bool tied, bool overridden);
    function disputes(uint256 _disputeID)
        external view
        returns (uint96 courtID, address arbitrated, uint8 period, bool ruled, bool executed, uint256 lastPeriodChange);
}

interface IArbitrableV2 {
    event DisputeRequest(IArbitratorV2 indexed _arbitrator, uint256 indexed _arbitratorDisputeID, uint256 _templateId);
    event Ruling(IArbitratorV2 indexed _arbitrator, uint256 indexed _disputeID, uint256 _ruling);
    function rule(uint256 _disputeID, uint256 _ruling) external;
}

interface IDisputeTemplateRegistry {
    function setDisputeTemplate(string memory _templateTag, string memory _templateData, string memory _templateDataMappings)
        external returns (uint256 templateId);
}
