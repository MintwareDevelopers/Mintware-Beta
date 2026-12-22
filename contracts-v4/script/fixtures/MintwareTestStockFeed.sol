// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @notice TEST ONLY. Owner-supplied USD per stock token, already including the UI multiplier.
/// @dev Not a production oracle. Deployment and updates are confined to the named test chains.
contract MintwareTestStockFeed is Ownable2Step {
    uint8 public constant decimals = 8;
    uint256 public constant version = 1;
    string public constant description = "TEST ONLY Mintware stock/USD owner feed";
    bool public constant TEST_ONLY = true;
    uint80 public latestRound;
    struct Round { int256 answer; uint256 at; }
    mapping(uint80 => Round) private rounds;
    error TestChainOnly();
    error InvalidAnswer();
    error NoDataPresent();
    error RenounceDisabled();
    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);
    event NewRound(uint256 indexed roundId, address indexed startedBy, uint256 startedAt);

    constructor(address owner_, int256 initialAnswer) Ownable(owner_) { _push(initialAnswer); }
    function pushPrice(int256 answer) external onlyOwner { _push(answer); }
    function renounceOwnership() public pure override { revert RenounceDisabled(); }
    function _push(int256 answer) private {
        if (block.chainid != 46630 && block.chainid != 31337 && block.chainid != 84532) revert TestChainOnly();
        if (answer <= 0 || block.timestamp == 0) revert InvalidAnswer();
        uint80 id = ++latestRound;
        rounds[id] = Round(answer, block.timestamp);
        emit NewRound(id, msg.sender, block.timestamp);
        emit AnswerUpdated(answer, id, block.timestamp);
    }
    function getRoundData(uint80 id) public view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = rounds[id];
        if (r.at == 0) revert NoDataPresent();
        return (id, r.answer, r.at, r.at, id);
    }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return getRoundData(latestRound);
    }
}
