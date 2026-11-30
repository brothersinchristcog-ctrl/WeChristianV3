/**
 * Callable Cloud Function: redeemVoucherV1
 * Validates and atomically redeems a voucher code for a church.
 * Calculation: New Expiry = max(Current Subscription Expiry, Current Date) + durationDays
 */
export declare const redeemVoucherV1: import("firebase-functions/v2/https").CallableFunction<any, Promise<{
    success: boolean;
    message: string;
    validUntil: string;
    voucherCode: string;
    durationDays: any;
    previousExpiry: string | undefined;
}>, unknown>;
//# sourceMappingURL=vouchers.d.ts.map