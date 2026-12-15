// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPriceFeedOracle} from "./interfaces/IPriceFeedOracle.sol";

/**
 * @title MockUsdcIdrxOracle
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Kontrak simulasi oracle kurs `USDC / IDRX` kompatibel Chainlink `AggregatorV3Interface`
 *         untuk pengujian ketahanan *staleness* dan *price sanity check* di Foundry maupun testnet.
 */
contract MockUsdcIdrxOracle is IPriceFeedOracle {
    uint8 public immutable override decimals;

    uint80 public latestRoundId;
    int256 public latestAnswer;
    uint256 public latestStartedAt;
    uint256 public latestUpdatedAt;
    uint80 public latestAnsweredInRound;

    event AnswerUpdated(int256 indexed current, uint80 indexed roundId, uint256 updatedAt);

    constructor(uint8 decimals_, int256 initialAnswer_) {
        decimals = decimals_;
        _setRoundData(1, initialAnswer_, block.timestamp, block.timestamp, 1);
    }

    function updateAnswer(int256 newAnswer) external {
        uint80 nextRound = latestRoundId + 1;
        _setRoundData(nextRound, newAnswer, block.timestamp, block.timestamp, nextRound);
    }

    function updateRoundData(
        uint80 roundId_,
        int256 answer_,
        uint256 startedAt_,
        uint256 updatedAt_,
        uint80 answeredInRound_
    ) external {
        _setRoundData(roundId_, answer_, startedAt_, updatedAt_, answeredInRound_);
    }

    function latestRoundData()
        external
        view
        override
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        )
    {
        return (latestRoundId, latestAnswer, latestStartedAt, latestUpdatedAt, latestAnsweredInRound);
    }

    function _setRoundData(
        uint80 roundId_,
        int256 answer_,
        uint256 startedAt_,
        uint256 updatedAt_,
        uint80 answeredInRound_
    ) private {
        latestRoundId = roundId_;
        latestAnswer = answer_;
        latestStartedAt = startedAt_;
        latestUpdatedAt = updatedAt_;
        latestAnsweredInRound = answeredInRound_;
        emit AnswerUpdated(answer_, roundId_, updatedAt_);
    }
}
