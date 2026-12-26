// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

/// @title Fixed-price USDC market for Clean Air Certificates
/// @notice The seller keeps the certificate until it sells; they only approve this contract.
contract CertificateMarket {
    using SafeERC20 for IERC20;

    struct Listing {
        address seller;
        uint256 price;
    }

    IERC20 public immutable usdc;
    IERC721 public immutable certificate;
    mapping(uint256 => Listing) public listings;

    event Listed(uint256 indexed tokenId, address indexed seller, uint256 price);
    event Unlisted(uint256 indexed tokenId);
    event Sold(uint256 indexed tokenId, address indexed seller, address indexed buyer, uint256 price);

    error NotOwner();
    error BadPrice();
    error NotListed();

    constructor(IERC20 _usdc, IERC721 _certificate) {
        usdc = _usdc;
        certificate = _certificate;
    }

    function list(uint256 tokenId, uint256 price) external {
        require(certificate.ownerOf(tokenId) == msg.sender, NotOwner());
        require(price > 0, BadPrice());
        listings[tokenId] = Listing(msg.sender, price);
        emit Listed(tokenId, msg.sender, price);
    }

    function unlist(uint256 tokenId) external {
        require(listings[tokenId].seller == msg.sender, NotOwner());
        delete listings[tokenId];
        emit Unlisted(tokenId);
    }

    /// @param maxPrice Protects the buyer if the seller raises the price first.
    function buy(uint256 tokenId, uint256 maxPrice) external {
        Listing memory l = listings[tokenId];
        require(l.seller != address(0) && certificate.ownerOf(tokenId) == l.seller, NotListed());
        require(l.price <= maxPrice, BadPrice());
        delete listings[tokenId];
        usdc.safeTransferFrom(msg.sender, l.seller, l.price);
        certificate.transferFrom(l.seller, msg.sender, tokenId);
        emit Sold(tokenId, l.seller, msg.sender, l.price);
    }
}
