// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title IMerchantCredit
 * @notice Antarmuka bersama antara `MerchantAccount7702` dan `MerchantCreditLine`.
 */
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

    function getCreditProfile(address merchant) external view returns (CreditProfile memory profile);
}

interface IMerchantCreditLine {
    function activeDebtIDR(address merchant) external view returns (uint256);

    function repayFromSettlement(address merchant, uint256 maxRepayAmount)
        external
        returns (uint256 actualRepaid);
}
