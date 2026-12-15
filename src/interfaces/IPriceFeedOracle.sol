// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title IPriceFeedOracle
 * @author Meris Protocol (Kora-PayFi) Engineering
 * @notice Antarmuka feed harga oracle kompatibel Chainlink (`AggregatorV3Interface`)
 *         untuk kurs konversi `USDC` <-> `IDRX`.
 */
interface IPriceFeedOracle {
    function decimals() external view returns (uint8);

    function latestRoundData()
        external
        view
        returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        );
}
