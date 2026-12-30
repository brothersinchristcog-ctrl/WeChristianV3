import * as functions from 'firebase-functions/v1';
/**
 * Callable function to create a Razorpay order before checkout
 */
export declare const createRazorpayOrderV4: functions.HttpsFunction & functions.Runnable<any>;
/**
 * Webhook to listen to Razorpay payment events
 */
export declare const razorpayWebhookV1: functions.HttpsFunction;
/**
 * Callable function to create a church-specific Razorpay order for Giving/Tithing
 */
export declare const createRazorpayDonationOrderV6: functions.HttpsFunction & functions.Runnable<any>;
/**
 * Callable function to verify a church-specific Razorpay donation signature
 */
export declare const verifyRazorpayDonationV6: functions.HttpsFunction & functions.Runnable<any>;
/**
 * Callable function to verify a platform subscription Razorpay signature
 */
export declare const verifyRazorpaySubscriptionV3: import("firebase-functions/v2/https").CallableFunction<any, Promise<{
    success: boolean;
    message: string;
}>, unknown>;
/**
 * Callable function to create a Razorpay order for a church-level Matrimony platform subscription
 * using Covenant Synergy's Razorpay keys.
 */
export declare const createChurchMatrimonyOrder: import("firebase-functions/v2/https").CallableFunction<any, Promise<{
    success: boolean;
    orderId: string;
    amount: string | number;
    amountInr: number;
    currency: string;
    keyId: string;
    planId: "monthly" | "annual";
}>, unknown>;
/**
 * Callable function to verify Covenant Synergy's Razorpay HMAC signature and enable
 * Matrimony access exclusively for the subscribed church.
 */
export declare const verifyChurchMatrimonySubscription: import("firebase-functions/v2/https").CallableFunction<any, Promise<{
    success: boolean;
    message: string;
    validUntil: string;
    planId: "monthly" | "annual";
    amountInr: number;
}>, unknown>;
//# sourceMappingURL=razorpay.d.ts.map