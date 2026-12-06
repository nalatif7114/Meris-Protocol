import { createPublicClient, createWalletClient, decodeEventLog, encodeFunctionData, formatUnits, http, keccak256, parseSignature, parseUnits, toHex, zeroAddress, } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { ERC20_PERMIT_TYPES, IDRX_SAVINGS_VAULT_ABI, MERCHANT_ACCOUNT_7702_ABI, MOCK_IDRX_ABI, SESSION_AUTHORIZATION_TYPES, } from './abis.js';
import { config } from './config.js';
const BPS_DENOMINATOR = 10000n;
const TAX_BPS = 50n;
const SAVINGS_BPS = 7950n;
export const relayerAccount = privateKeyToAccount(config.relayerPrivateKey);
export const demoMerchantAccount = config.demoMerchantPrivateKey
    ? privateKeyToAccount(config.demoMerchantPrivateKey)
    : undefined;
export const publicClient = createPublicClient({
    chain: baseSepolia,
    transport: http(config.rpcUrl),
});
export const relayerWalletClient = createWalletClient({
    account: relayerAccount,
    chain: baseSepolia,
    transport: http(config.rpcUrl),
});
// In-memory store untuk log demo cepat (didukung juga oleh pembacaan event on-chain di frontend)
const simulationHistory = [];
// Mutex sederhana agar nonce transaksi Relayer tidak bertabrakan saat klik cepat berturut-turut
let relayerQueue = Promise.resolve();
function enqueueRelayerJob(job) {
    const next = relayerQueue.then(job, job);
    relayerQueue = next.catch(() => undefined);
    return next;
}
function getExpected7702Designator(implementation) {
    return `0xef0100${implementation.slice(2).toLowerCase()}`;
}
export function getRecentSimulations(merchantAddress) {
    if (!merchantAddress)
        return simulationHistory.slice(0, 50);
    const target = merchantAddress.toLowerCase();
    return simulationHistory.filter((item) => item.merchantAddress.toLowerCase() === target).slice(0, 50);
}
/**
 * Menjalankan alur end-to-end gasless QRIS -> MockIDRX -> EIP-7702 AutoSplit:
 * 1. Mencetak `MockIDRX` ke EOA merchant (simulasi settlement acquirer QRIS).
 * 2. Mengirim transaksi dari akun Relayer (sponsor gas):
 *    - Jika EOA merchant belum terdelegasi / belum mengotorisasi Session Key Relayer dan cocok dengan
 *      `DEMO_MERCHANT_PRIVATE_KEY`, Relayer menandatangani delegasi EIP-7702 (`signAuthorization`)
 *      dan mengeksekusi `initializeAndAutoSplitWithSig` dalam 1 transaksi `type: 'eip7702'`.
 *    - Jika EOA merchant sudah terdelegasi & terinisialisasi, Relayer langsung mengeksekusi
 *      `executeAutoSplit(amountWei)` (tetap memakai `type: 'eip7702'` + `authorizationList` bila
 *      akun demo tersedia, atau eksekusi Session Key langsung bila dompet eksternal).
 */
export async function simulateQrisPaymentAndAutoSplit(params) {
    return enqueueRelayerJob(async () => {
        const { merchantAddress, amountIDR } = params;
        const normalizedAmountStr = String(amountIDR).trim();
        const amountWei = parseUnits(normalizedAmountStr, 18);
        if (amountWei < 200n) {
            throw new Error('Nominal terlalu kecil; minimum 200 wei IDRX agar potongan PPh 0,5% >= 1 wei.');
        }
        const qrisRefString = `KORA-QRIS-${Date.now()}-${merchantAddress.slice(2, 8).toUpperCase()}`;
        const qrisReferenceId = keccak256(toHex(qrisRefString));
        // =========================================================================
        // STEP 1: Simulasi Settlement QRIS -> Mint MockIDRX ke EOA Merchant
        // =========================================================================
        const mintData = encodeFunctionData({
            abi: MOCK_IDRX_ABI,
            functionName: 'simulateQRISSettlement',
            args: [merchantAddress, amountWei, qrisReferenceId],
        });
        const mintTxHash = await relayerWalletClient.sendTransaction({
            to: config.contracts.mockIdrx,
            data: mintData,
        });
        const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintTxHash });
        if (mintReceipt.status !== 'success') {
            throw new Error(`Transaksi mint MockIDRX gagal (tx: ${mintTxHash})`);
        }
        // =========================================================================
        // STEP 2: Deteksi Status Delegasi EIP-7702 & Otorisasi Session Key Merchant
        // =========================================================================
        const currentCode = (await publicClient.getCode({ address: merchantAddress }))?.toLowerCase();
        const expectedCode = getExpected7702Designator(config.contracts.merchantAccount7702);
        const isDelegated = currentCode === expectedCode;
        let isRelayerAuthorized = false;
        let currentSigNonce = 0n;
        if (isDelegated) {
            try {
                const [authorizedRelayer, expiry, initialized] = await publicClient.readContract({
                    address: merchantAddress,
                    abi: MERCHANT_ACCOUNT_7702_ABI,
                    functionName: 'getRelayerConfig',
                });
                const nowSec = BigInt(Math.floor(Date.now() / 1000));
                const notExpired = expiry === 0n || nowSec <= expiry;
                isRelayerAuthorized =
                    initialized &&
                        authorizedRelayer.toLowerCase() === relayerAccount.address.toLowerCase() &&
                        notExpired;
                const [, , , sigNonce] = await publicClient.readContract({
                    address: merchantAddress,
                    abi: MERCHANT_ACCOUNT_7702_ABI,
                    functionName: 'getAccountingStats',
                });
                currentSigNonce = sigNonce;
            }
            catch {
                isRelayerAuthorized = false;
            }
        }
        const isDemoMerchant = demoMerchantAccount !== undefined &&
            demoMerchantAccount.address.toLowerCase() === merchantAddress.toLowerCase();
        // =========================================================================
        // STEP 3: Eksekusi Auto-Split Tanpa Gas bagi Merchant via Relayer (EIP-7702)
        // =========================================================================
        let splitTxHash;
        let txType;
        if (isDemoMerchant && demoMerchantAccount) {
            // Gunakan native viem EIP-7702 `signAuthorization` + `sendTransaction({ type: 'eip7702', authorizationList })`
            const authorization = await relayerWalletClient.signAuthorization({
                account: demoMerchantAccount,
                contractAddress: config.contracts.merchantAccount7702,
            });
            let callData;
            if (!isDelegated || !isRelayerAuthorized) {
                // Onboarding Gasless 1-Tx: Merchant menandatangani izin Session Key EIP-712 off-chain
                const deadline = BigInt(Math.floor(Date.now() / 1000) + 600); // Berlaku 10 menit
                const merchantSignature = await demoMerchantAccount.signTypedData({
                    domain: {
                        name: 'KoraMerchantAccount7702',
                        version: '1',
                        chainId: baseSepolia.id,
                        verifyingContract: merchantAddress,
                    },
                    types: SESSION_AUTHORIZATION_TYPES,
                    primaryType: 'SessionKeyAuthorization',
                    message: {
                        merchantEOA: merchantAddress,
                        relayer: relayerAccount.address,
                        expiry: 0n,
                        nonce: currentSigNonce,
                        deadline,
                    },
                });
                callData = encodeFunctionData({
                    abi: MERCHANT_ACCOUNT_7702_ABI,
                    functionName: 'initializeAndAutoSplitWithSig',
                    args: [amountWei, relayerAccount.address, 0n, deadline, merchantSignature],
                });
            }
            else {
                callData = encodeFunctionData({
                    abi: MERCHANT_ACCOUNT_7702_ABI,
                    functionName: 'executeAutoSplit',
                    args: [amountWei],
                });
            }
            splitTxHash = await relayerWalletClient.sendTransaction({
                type: 'eip7702',
                to: merchantAddress,
                data: callData,
                authorizationList: [authorization],
            });
            txType = 'eip7702';
        }
        else {
            // Mode Non-Kustodial Eksternal: EOA Merchant harus sudah terdelegasi & menunjuk Relayer ini
            if (!isDelegated || !isRelayerAuthorized) {
                throw new Error(`Merchant EOA (${merchantAddress}) belum mendelegasikan EIP-7702 ke MerchantAccount7702 ` +
                    `atau belum mengotorisasi Relayer (${relayerAccount.address}). ` +
                    `Gunakan DEMO_MERCHANT_PRIVATE_KEY di .env atau lakukan delegasi terlebih dahulu.`);
            }
            const callData = encodeFunctionData({
                abi: MERCHANT_ACCOUNT_7702_ABI,
                functionName: 'executeAutoSplit',
                args: [amountWei],
            });
            splitTxHash = await relayerWalletClient.sendTransaction({
                to: merchantAddress,
                data: callData,
            });
            txType = 'eip1559';
        }
        const splitReceipt = await publicClient.waitForTransactionReceipt({ hash: splitTxHash });
        if (splitReceipt.status !== 'success') {
            throw new Error(`Transaksi executeAutoSplit gagal on-chain (tx: ${splitTxHash})`);
        }
        // =========================================================================
        // STEP 4: Dekode Event On-Chain `AutoSplitExecuted` untuk Laporan Akurat
        // =========================================================================
        let taxWei = (amountWei * TAX_BPS) / BPS_DENOMINATOR;
        let savingsWei = (amountWei * SAVINGS_BPS) / BPS_DENOMINATOR;
        let operationalWei = amountWei - taxWei - savingsWei;
        let vaultSharesMinted = 0n;
        for (const log of splitReceipt.logs) {
            if (log.address.toLowerCase() !== merchantAddress.toLowerCase())
                continue;
            try {
                const decoded = decodeEventLog({
                    abi: MERCHANT_ACCOUNT_7702_ABI,
                    data: log.data,
                    topics: log.topics,
                });
                if (decoded.eventName === 'AutoSplitExecuted') {
                    taxWei = decoded.args.taxAmount;
                    savingsWei = decoded.args.savingsAmount;
                    operationalWei = decoded.args.operationalRetained;
                    vaultSharesMinted = decoded.args.vaultSharesMinted;
                    break;
                }
            }
            catch {
                // Lewati log dari kontrak lain (Transfer, TaxAccrued, Deposit, dll.)
            }
        }
        const record = {
            id: qrisRefString,
            qrisReferenceId,
            merchantAddress,
            relayerAddress: relayerAccount.address,
            mintTxHash,
            splitTxHash,
            txType,
            explorerUrls: {
                mintTx: `${config.explorerBaseUrl}/tx/${mintTxHash}`,
                splitTx: `${config.explorerBaseUrl}/tx/${splitTxHash}`,
            },
            breakdown: {
                grossIDR: formatUnits(amountWei, 18),
                taxPPhIDR: formatUnits(taxWei, 18),
                operationalIDR: formatUnits(operationalWei, 18),
                savingsYieldIDR: formatUnits(savingsWei, 18),
                vaultSharesMinted: formatUnits(vaultSharesMinted, 21), // 18 decimals + 3 _decimalsOffset
                bps: {
                    tax: 50,
                    operational: 2000,
                    savings: 7950,
                },
            },
            timestamp: new Date().toISOString(),
        };
        simulationHistory.unshift(record);
        return record;
    });
}
/**
 * Menyimulasikan distribusi imbal hasil (yield) harian ke `IDRXSavingsVault` (ERC-4626):
 * - Jika Relayer memegang `STRATEGIST_ROLE`, Relayer mencetak MockIDRX -> approve -> memanggil
 *   `IDRXSavingsVault.distributeYield(amount)` (resmi mencatat `totalYieldDistributed` & event `YieldDistributed`).
 * - Jika Relayer bukan pemilik `STRATEGIST_ROLE`, Relayer mencetak MockIDRX langsung ke alamat
 *   `IDRXSavingsVault` sehingga `totalAssets()` dan nilai tukar `convertToAssets` per share `sIDRX`
 *   tetap langsung meningkat secara on-chain di Base Sepolia.
 */
export async function simulateVaultYieldDistribution(params) {
    return enqueueRelayerJob(async () => {
        const yieldAmountWei = parseUnits(String(params.yieldAmountIDR).trim(), 18);
        if (yieldAmountWei <= 0n) {
            throw new Error('Nominal yieldAmountIDR harus lebih besar dari 0.');
        }
        const [totalSupply, totalAssetsBefore, strategistRole] = await Promise.all([
            publicClient.readContract({
                address: config.contracts.idrxSavingsVault,
                abi: IDRX_SAVINGS_VAULT_ABI,
                functionName: 'totalSupply',
            }),
            publicClient.readContract({
                address: config.contracts.idrxSavingsVault,
                abi: IDRX_SAVINGS_VAULT_ABI,
                functionName: 'totalAssets',
            }),
            publicClient.readContract({
                address: config.contracts.idrxSavingsVault,
                abi: IDRX_SAVINGS_VAULT_ABI,
                functionName: 'STRATEGIST_ROLE',
            }),
        ]);
        if (totalSupply === 0n) {
            throw new Error('IDRXSavingsVault belum memiliki deposan aktif (totalSupply = 0). Jalankan minimal 1 simulasi pembayaran QRIS terlebih dahulu.');
        }
        const isStrategist = await publicClient.readContract({
            address: config.contracts.idrxSavingsVault,
            abi: IDRX_SAVINGS_VAULT_ABI,
            functionName: 'hasRole',
            args: [strategistRole, relayerAccount.address],
        });
        let txHash;
        let method;
        if (isStrategist) {
            // 1. Cetak MockIDRX yield ke akun Strategist/Relayer
            const mintHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.mockIdrx,
                data: encodeFunctionData({
                    abi: MOCK_IDRX_ABI,
                    functionName: 'mint',
                    args: [relayerAccount.address, yieldAmountWei],
                }),
            });
            const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: mintHash });
            if (mintReceipt.status !== 'success') {
                throw new Error(`Gagal mencetak MockIDRX yield untuk strategist (tx: ${mintHash})`);
            }
            // 2. Approve IDRXSavingsVault untuk menarik yield
            const approveHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.mockIdrx,
                data: encodeFunctionData({
                    abi: MOCK_IDRX_ABI,
                    functionName: 'approve',
                    args: [config.contracts.idrxSavingsVault, yieldAmountWei],
                }),
            });
            const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveHash });
            if (approveReceipt.status !== 'success') {
                throw new Error(`Gagal approve MockIDRX ke IDRXSavingsVault (tx: ${approveHash})`);
            }
            // 3. Panggil fungsi resmi distributeYield(uint256 amount)
            txHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.idrxSavingsVault,
                data: encodeFunctionData({
                    abi: IDRX_SAVINGS_VAULT_ABI,
                    functionName: 'distributeYield',
                    args: [yieldAmountWei],
                }),
            });
            const distributeReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
            if (distributeReceipt.status !== 'success') {
                throw new Error(`Transaksi distributeYield gagal on-chain (tx: ${txHash})`);
            }
            method = 'distributeYield';
        }
        else {
            // Fallback langsung: mint MockIDRX ke kontrak IDRXSavingsVault agar totalAssets() & convertToAssets() naik
            txHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.mockIdrx,
                data: encodeFunctionData({
                    abi: MOCK_IDRX_ABI,
                    functionName: 'mint',
                    args: [config.contracts.idrxSavingsVault, yieldAmountWei],
                }),
            });
            const mintReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
            if (mintReceipt.status !== 'success') {
                throw new Error(`Transaksi mint yield ke vault gagal on-chain (tx: ${txHash})`);
            }
            method = 'directMintDonation';
        }
        const [totalAssetsAfter, totalYieldDistributedAfter] = await Promise.all([
            publicClient.readContract({
                address: config.contracts.idrxSavingsVault,
                abi: IDRX_SAVINGS_VAULT_ABI,
                functionName: 'totalAssets',
            }),
            publicClient.readContract({
                address: config.contracts.idrxSavingsVault,
                abi: IDRX_SAVINGS_VAULT_ABI,
                functionName: 'totalYieldDistributed',
            }),
        ]);
        return {
            txHash,
            method,
            yieldAmountIDR: formatUnits(yieldAmountWei, 18),
            totalAssetsBeforeIDR: formatUnits(totalAssetsBefore, 18),
            totalAssetsAfterIDR: formatUnits(totalAssetsAfter, 18),
            totalYieldDistributedIDR: formatUnits(totalYieldDistributedAfter, 18),
            gasSponsoredBy: relayerAccount.address,
            explorerUrl: `${config.explorerBaseUrl}/tx/${txHash}`,
            timestamp: new Date().toISOString(),
        };
    });
}
/**
 * Mengirimkan dana operasional cair (porsi 20% di EOA merchant) tanpa gas bagi merchant:
 * - Mempertahankan invarian keamanan `MerchantAccount7702.withdrawOperational` yang hanya mengizinkan `onlyOwner`.
 * - Untuk Demo Merchant EOA (0 ETH), merchant menandatangani EIP-2612 `Permit` pada `MockIDRX` secara off-chain
 *   untuk nominal persis `amountIDR`, lalu Relayer membayar gas `permit` + `transferFrom` ke `toAddress`.
 */
export async function withdrawOperationalGasless(params) {
    return enqueueRelayerJob(async () => {
        const { merchantAddress, toAddress, amountIDR } = params;
        if (toAddress.toLowerCase() === zeroAddress) {
            throw new Error('Alamat penerima (toAddress) tidak boleh zero address.');
        }
        const amountWei = parseUnits(String(amountIDR).trim(), 18);
        if (amountWei <= 0n) {
            throw new Error('Nominal pengiriman operasional harus lebih besar dari 0.');
        }
        const currentBalance = await publicClient.readContract({
            address: config.contracts.mockIdrx,
            abi: MOCK_IDRX_ABI,
            functionName: 'balanceOf',
            args: [merchantAddress],
        });
        if (currentBalance < amountWei) {
            throw new Error(`Saldo operasional cair tidak mencukupi. Tersedia: Rp ${formatUnits(currentBalance, 18)}, diminta: Rp ${formatUnits(amountWei, 18)}.`);
        }
        const isDemoMerchant = demoMerchantAccount !== undefined &&
            demoMerchantAccount.address.toLowerCase() === merchantAddress.toLowerCase();
        let txHash;
        let permitTxHash;
        let executionMode;
        if (isDemoMerchant && demoMerchantAccount) {
            // Merchant menandatangani EIP-2612 Permit off-chain -> Relayer mensponsori gas permit + transferFrom
            const [tokenName, permitNonce] = await Promise.all([
                publicClient.readContract({
                    address: config.contracts.mockIdrx,
                    abi: MOCK_IDRX_ABI,
                    functionName: 'name',
                }),
                publicClient.readContract({
                    address: config.contracts.mockIdrx,
                    abi: MOCK_IDRX_ABI,
                    functionName: 'nonces',
                    args: [merchantAddress],
                }),
            ]);
            const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
            const permitSignature = await demoMerchantAccount.signTypedData({
                domain: {
                    name: tokenName,
                    version: '1',
                    chainId: baseSepolia.id,
                    verifyingContract: config.contracts.mockIdrx,
                },
                types: ERC20_PERMIT_TYPES,
                primaryType: 'Permit',
                message: {
                    owner: merchantAddress,
                    spender: relayerAccount.address,
                    value: amountWei,
                    nonce: permitNonce,
                    deadline,
                },
            });
            const parsedSig = parseSignature(permitSignature);
            const v = Number(parsedSig.v ?? BigInt(27 + parsedSig.yParity));
            permitTxHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.mockIdrx,
                data: encodeFunctionData({
                    abi: MOCK_IDRX_ABI,
                    functionName: 'permit',
                    args: [merchantAddress, relayerAccount.address, amountWei, deadline, v, parsedSig.r, parsedSig.s],
                }),
            });
            const permitReceipt = await publicClient.waitForTransactionReceipt({ hash: permitTxHash });
            if (permitReceipt.status !== 'success') {
                throw new Error(`Transaksi EIP-2612 permit gagal on-chain (tx: ${permitTxHash})`);
            }
            txHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.mockIdrx,
                data: encodeFunctionData({
                    abi: MOCK_IDRX_ABI,
                    functionName: 'transferFrom',
                    args: [merchantAddress, toAddress, amountWei],
                }),
            });
            const transferReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
            if (transferReceipt.status !== 'success') {
                throw new Error(`Transaksi transferFrom operasional gagal on-chain (tx: ${txHash})`);
            }
            executionMode = 'eip2612-gasless-permit';
        }
        else if (merchantAddress.toLowerCase() === relayerAccount.address.toLowerCase()) {
            // Jika EOA merchant identik dengan relayer (owner), panggil withdrawOperational langsung
            txHash = await relayerWalletClient.sendTransaction({
                to: merchantAddress,
                data: encodeFunctionData({
                    abi: MERCHANT_ACCOUNT_7702_ABI,
                    functionName: 'withdrawOperational',
                    args: [toAddress, amountWei],
                }),
            });
            const withdrawReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
            if (withdrawReceipt.status !== 'success') {
                throw new Error(`Transaksi withdrawOperational gagal on-chain (tx: ${txHash})`);
            }
            executionMode = 'owner-withdraw-operational';
        }
        else {
            // Cek apakah dompet eksternal sudah memberikan allowance ke Relayer
            const allowance = await publicClient.readContract({
                address: config.contracts.mockIdrx,
                abi: MOCK_IDRX_ABI,
                functionName: 'allowance',
                args: [merchantAddress, relayerAccount.address],
            });
            if (allowance < amountWei) {
                throw new Error(`MerchantAccount7702.withdrawOperational dilindungi guard onlyOwner (Relayer dilarang menarik dana operasional tanpa tanda tangan pemilik). ` +
                    `Gunakan Demo Merchant EOA (gasless EIP-2612 Permit) atau berikan allowance MockIDRX ke Relayer (${relayerAccount.address}).`);
            }
            txHash = await relayerWalletClient.sendTransaction({
                to: config.contracts.mockIdrx,
                data: encodeFunctionData({
                    abi: MOCK_IDRX_ABI,
                    functionName: 'transferFrom',
                    args: [merchantAddress, toAddress, amountWei],
                }),
            });
            const transferReceipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
            if (transferReceipt.status !== 'success') {
                throw new Error(`Transaksi transferFrom gagal on-chain (tx: ${txHash})`);
            }
            executionMode = 'preapproved-transferFrom';
        }
        const remainingOperationalWei = await publicClient.readContract({
            address: config.contracts.mockIdrx,
            abi: MOCK_IDRX_ABI,
            functionName: 'balanceOf',
            args: [merchantAddress],
        });
        return {
            txHash,
            permitTxHash,
            merchantAddress,
            toAddress,
            amountIDR: formatUnits(amountWei, 18),
            remainingOperationalIDR: formatUnits(remainingOperationalWei, 18),
            executionMode,
            gasSponsoredBy: relayerAccount.address,
            explorerUrl: `${config.explorerBaseUrl}/tx/${txHash}`,
            permitExplorerUrl: permitTxHash ? `${config.explorerBaseUrl}/tx/${permitTxHash}` : undefined,
            timestamp: new Date().toISOString(),
        };
    });
}
