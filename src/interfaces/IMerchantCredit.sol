// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Shared credit scoring interface between `MerchantAccount7702` and `MerchantCreditLine`.
interface IMerchantCreditScoring {
    struct CreditProfile {
        uint256 totalVolumeIDR;
        uint256 settlementCount;
        uint256 totalTaxPaidIDR;
        uint256 taxComplianceBps;
        uint16 creditScore;
        uint256 maxCreditLimitIDR;
        bool eligible;
    }

    /// @notice Computes the on-chain cash-flow credit profile for `merchant`.
    function getCreditProfile(address merchant) external view returns (CreditProfile memory profile);
}

/// @notice Working-capital credit line interface invoked during settlement auto-repayment.
interface IMerchantCreditLine {
    function activeDebtIDR(address merchant) external view returns (uint256);

    function repayFromSettlement(address merchant, uint256 maxRepayAmount)
        external
        returns (uint256 actualRepaid);
}
