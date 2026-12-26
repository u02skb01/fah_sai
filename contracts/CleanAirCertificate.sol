// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";

/// @title Clean Air Certificate
/// @notice Records that a set of plots was checked for a season and settled as not burned.
/// It is NOT a carbon credit and makes no claim about tonnes of CO2 or health outcomes.
contract CleanAirCertificate is ERC721 {
    struct Record {
        uint256 agreementId;
        bytes32 plotHash;
        uint64 seasonStart;
        uint64 seasonEnd;
        bytes32 evidenceHash;
        string evidenceURI;
        address retiredBy;
        string retiredFor;
    }

    address public immutable escrow;
    uint256 public nextId = 1;
    mapping(uint256 => Record) private _records;

    event Issued(uint256 indexed tokenId, uint256 indexed agreementId, address indexed funder);
    event Retired(uint256 indexed tokenId, address indexed by, string onBehalfOf);

    error EscrowOnly();
    error NotOwner();
    error AlreadyRetired();

    constructor(address _escrow) ERC721("Fah Sai Clean Air Certificate", "FAHSAI") {
        escrow = _escrow;
    }

    function issue(
        address to,
        uint256 agreementId,
        bytes32 plotHash,
        uint64 seasonStart,
        uint64 seasonEnd,
        bytes32 evidenceHash,
        string calldata evidenceURI
    ) external returns (uint256 tokenId) {
        require(msg.sender == escrow, EscrowOnly());
        tokenId = nextId++;
        _records[tokenId] =
            Record(agreementId, plotHash, seasonStart, seasonEnd, evidenceHash, evidenceURI, address(0), "");
        _mint(to, tokenId); // no receiver callback, so a funder contract cannot block settlement
        emit Issued(tokenId, agreementId, to);
    }

    /// @notice Use the certificate for good. A retired certificate can never be transferred or resold.
    function retire(uint256 tokenId, string calldata onBehalfOf) external {
        require(ownerOf(tokenId) == msg.sender, NotOwner());
        require(_records[tokenId].retiredBy == address(0), AlreadyRetired());
        _records[tokenId].retiredBy = msg.sender;
        _records[tokenId].retiredFor = onBehalfOf;
        emit Retired(tokenId, msg.sender, onBehalfOf);
    }

    function record(uint256 tokenId) external view returns (Record memory) {
        _requireOwned(tokenId);
        return _records[tokenId];
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return _records[tokenId].evidenceURI;
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        require(_records[tokenId].retiredBy == address(0), AlreadyRetired());
        return super._update(to, tokenId, auth);
    }
}
