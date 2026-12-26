// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IArbitratorV2, IArbitrableV2, IDisputeTemplateRegistry} from "./interfaces/IKleros.sol";
import {CleanAirCertificate} from "./CleanAirCertificate.sol";

/// @title Fah Sai no-burn escrow
/// @notice Early prototype, unaudited, test networks only.
/// A funder locks USDC for a village group. The village gets 30% when it signs. After the season a
/// verifier reports whether the registered plots burned. The side that loses can challenge the
/// report, and Kleros jurors then decide who gets the remaining 70%.
contract FahSaiEscrow is IArbitrableV2, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status { None, Funded, Active, Reported, Disputed, Paid, Refunded, Cancelled }

    /// What the village will do with its crop residue instead of burning it.
    enum ResiduePlan { None, BaleAndSell, PloughIn, CompostOrMushrooms, Biochar, BiomassPower, MixedCrops }

    struct Agreement {
        address funder;
        address village;
        uint256 amount;
        uint256 remaining;
        bytes32 plotHash; // hash of the registered plot boundary file
        uint64 seasonStart; // dates of the satellite data being checked
        uint64 seasonEnd;
        uint64 signedAt;
        uint64 challengeDeadline;
        Status status;
        ResiduePlan plan;
        bool reportedClean;
        bytes32 evidenceHash; // hash of the evidence file
        string evidenceURI;
        uint256 disputeID;
        uint256 certificateId;
    }

    uint256 public constant UPFRONT_BPS = 3000;
    uint256 public constant REPORT_TIMEOUT = 30 days;
    uint256 public constant RULING_NOT_BURNED = 1;
    uint256 public constant RULING_BURNED = 2;
    uint256 private constant CHOICES = 2;

    IERC20 public immutable usdc;
    IArbitratorV2 public immutable arbitrator;
    CleanAirCertificate public immutable certificate;
    address public immutable verifier;
    uint64 public immutable challengeWindow;
    uint256 public immutable templateId;
    bytes public arbitratorExtraData;

    uint256 public nextId = 1;
    mapping(uint256 => Agreement) private _agreements;
    mapping(uint256 => uint256) public disputeToAgreement;

    event Funded(uint256 indexed id, address indexed funder, address indexed village, uint256 amount, string plotURI);
    event Signed(uint256 indexed id, uint256 upfront, ResiduePlan plan, bytes32 guideHash);
    event ReviewFlagged(uint256 indexed id, string sensorURI);
    event Reported(uint256 indexed id, bool clean, bytes32 evidenceHash, string evidenceURI, uint64 challengeDeadline);
    event Challenged(uint256 indexed id, address indexed by, uint256 indexed disputeID);
    event Settled(uint256 indexed id, bool villagePaid, uint256 amount, uint256 certificateId);
    event Cancelled(uint256 indexed id);

    error BadInput();
    error WrongStatus();
    error NotAllowed();
    error TooEarly();
    error TooLate();
    error FeeTooLow();
    error RefundFailed();

    constructor(
        IERC20 _usdc,
        IArbitratorV2 _arbitrator,
        bytes memory _extraData,
        IDisputeTemplateRegistry _registry,
        string memory _templateData,
        address _verifier,
        uint64 _challengeWindow
    ) {
        require(address(_usdc) != address(0) && address(_arbitrator) != address(0), BadInput());
        require(_verifier != address(0) && _challengeWindow > 0, BadInput());
        usdc = _usdc;
        arbitrator = _arbitrator;
        arbitratorExtraData = _extraData;
        verifier = _verifier;
        challengeWindow = _challengeWindow;
        certificate = new CleanAirCertificate(address(this));
        templateId = _registry.setDisputeTemplate("fah-sai", _templateData, "");
    }

    // ------------------------------------------------------------ funding and signing

    function fund(
        address village,
        uint256 amount,
        bytes32 plotHash,
        string calldata plotURI,
        uint64 seasonStart,
        uint64 seasonEnd
    ) external nonReentrant returns (uint256 id) {
        require(village != address(0) && village != msg.sender && amount >= 10, BadInput());
        require(plotHash != bytes32(0) && seasonStart < seasonEnd, BadInput());
        id = nextId++;
        Agreement storage a = _agreements[id];
        a.funder = msg.sender;
        a.village = village;
        a.amount = amount;
        a.remaining = amount;
        a.plotHash = plotHash;
        a.seasonStart = seasonStart;
        a.seasonEnd = seasonEnd;
        a.status = Status.Funded;
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit Funded(id, msg.sender, village, amount, plotURI);
    }

    function cancel(uint256 id) external nonReentrant {
        Agreement storage a = _in(id, Status.Funded);
        require(msg.sender == a.funder, NotAllowed());
        a.status = Status.Cancelled;
        uint256 amount = a.remaining;
        a.remaining = 0;
        usdc.safeTransfer(a.funder, amount);
        emit Cancelled(id);
    }

    /// @notice The village picks a residue plan before the first payment is released.
    /// @param guideHash Hash of the residue guide the village was shown.
    function sign(uint256 id, ResiduePlan plan, bytes32 guideHash) external nonReentrant {
        Agreement storage a = _in(id, Status.Funded);
        require(msg.sender == a.village, NotAllowed());
        require(plan != ResiduePlan.None && guideHash != bytes32(0), BadInput());
        a.plan = plan;
        uint256 upfront = (a.amount * UPFRONT_BPS) / 10_000;
        a.status = Status.Active;
        a.signedAt = uint64(block.timestamp);
        a.remaining = a.amount - upfront;
        usdc.safeTransfer(a.village, upfront);
        emit Signed(id, upfront, plan, guideHash);
    }

    // ------------------------------------------------------------ checking

    /// @notice A ground sensor saw smoke. This only records a flag: smoke drifts, so it never moves money.
    function flagReview(uint256 id, string calldata sensorURI) external {
        _in(id, Status.Active);
        require(msg.sender == verifier, NotAllowed());
        emit ReviewFlagged(id, sensorURI);
    }

    function report(uint256 id, bool clean, bytes32 evidenceHash, string calldata evidenceURI) external {
        Agreement storage a = _in(id, Status.Active);
        require(msg.sender == verifier, NotAllowed());
        require(block.timestamp >= a.seasonEnd, TooEarly());
        require(evidenceHash != bytes32(0), BadInput());
        a.status = Status.Reported;
        a.reportedClean = clean;
        a.evidenceHash = evidenceHash;
        a.evidenceURI = evidenceURI;
        a.challengeDeadline = uint64(block.timestamp) + challengeWindow;
        emit Reported(id, clean, evidenceHash, evidenceURI, a.challengeDeadline);
    }

    /// @notice Settle an unchallenged report. Anyone can call this.
    function finalize(uint256 id) external nonReentrant {
        Agreement storage a = _in(id, Status.Reported);
        require(block.timestamp > a.challengeDeadline, TooEarly());
        _settle(id, a, a.reportedClean);
    }

    /// @notice If the verifier never reports, the unspent money goes back to the funder.
    function expire(uint256 id) external nonReentrant {
        Agreement storage a = _in(id, Status.Active);
        uint256 from = a.signedAt > a.seasonEnd ? a.signedAt : a.seasonEnd;
        require(block.timestamp > from + REPORT_TIMEOUT, TooEarly());
        _settle(id, a, false);
    }

    // ------------------------------------------------------------ disputes

    /// @notice The side that loses from the report can send it to Kleros by paying the jurors' fee.
    function challenge(uint256 id) external payable nonReentrant returns (uint256 disputeID) {
        Agreement storage a = _in(id, Status.Reported);
        require(block.timestamp <= a.challengeDeadline, TooLate());
        require(msg.sender == (a.reportedClean ? a.funder : a.village), NotAllowed());
        uint256 cost = arbitrator.arbitrationCost(arbitratorExtraData);
        require(msg.value >= cost, FeeTooLow());
        a.status = Status.Disputed;
        disputeID = arbitrator.createDispute{value: cost}(CHOICES, arbitratorExtraData);
        a.disputeID = disputeID;
        disputeToAgreement[disputeID] = id;
        emit DisputeRequest(arbitrator, disputeID, templateId);
        emit Challenged(id, msg.sender, disputeID);
        if (msg.value > cost) {
            (bool ok, ) = msg.sender.call{value: msg.value - cost}("");
            require(ok, RefundFailed());
        }
    }

    /// @notice Called by Kleros. 1 = not burned, 2 = burned, 0 = jurors could not decide, so the report stands.
    function rule(uint256 disputeID, uint256 ruling) external override nonReentrant {
        require(msg.sender == address(arbitrator), NotAllowed());
        _applyRuling(disputeToAgreement[disputeID], disputeID, ruling);
    }

    /// @notice Anyone can apply a final ruling that Kleros recorded but failed to deliver.
    /// The arbitrator can mark a case as ruled even if the call to `rule` ran out of gas.
    function settleRuling(uint256 id) external nonReentrant {
        uint256 disputeID = _in(id, Status.Disputed).disputeID;
        (, , , bool ruled, , ) = arbitrator.disputes(disputeID);
        require(ruled, TooEarly());
        (uint256 ruling, , ) = arbitrator.currentRuling(disputeID);
        _applyRuling(id, disputeID, ruling);
    }

    function _applyRuling(uint256 id, uint256 disputeID, uint256 ruling) private {
        Agreement storage a = _in(id, Status.Disputed);
        require(ruling <= CHOICES, BadInput());
        emit Ruling(arbitrator, disputeID, ruling);
        _settle(id, a, ruling == 0 ? a.reportedClean : ruling == RULING_NOT_BURNED);
    }

    // ------------------------------------------------------------ views and internals

    function agreement(uint256 id) external view returns (Agreement memory) {
        return _agreements[id];
    }

    function arbitrationCost() external view returns (uint256) {
        return arbitrator.arbitrationCost(arbitratorExtraData);
    }

    function _in(uint256 id, Status s) private view returns (Agreement storage a) {
        a = _agreements[id];
        require(a.status == s, WrongStatus());
    }

    function _settle(uint256 id, Agreement storage a, bool payVillage) private {
        uint256 amount = a.remaining;
        a.remaining = 0;
        a.status = payVillage ? Status.Paid : Status.Refunded;
        if (payVillage) {
            a.certificateId = certificate.issue(
                a.funder, id, a.plotHash, a.seasonStart, a.seasonEnd, a.evidenceHash, a.evidenceURI
            );
        }
        usdc.safeTransfer(payVillage ? a.village : a.funder, amount);
        emit Settled(id, payVillage, amount, a.certificateId);
    }
}
