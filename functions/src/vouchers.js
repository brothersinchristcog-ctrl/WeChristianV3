import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { clearChurchSubscriptionCache } from './utils/subscriptionGuard.js';
/**
 * Callable Cloud Function: redeemVoucherV1
 * Validates and atomically redeems a voucher code for a church.
 * Calculation: New Expiry = max(Current Subscription Expiry, Current Date) + durationDays
 */
export const redeemVoucherV1 = onCall(async (request) => {
    try {
        const { code, churchId, churchName, userId, userName } = request.data || {};
        if (!code || typeof code !== 'string') {
            throw new HttpsError('invalid-argument', 'Voucher code is required.');
        }
        if (!churchId || typeof churchId !== 'string') {
            throw new HttpsError('invalid-argument', 'Church ID is required.');
        }
        const normalizedCode = code.trim().toUpperCase().replace(/\s+/g, '');
        const db = getFirestore();
        const result = await db.runTransaction(async (transaction) => {
            const voucherRef = db.collection('vouchers').doc(normalizedCode);
            const churchRef = db.collection('churches').doc(churchId);
            // 1. Fetch Voucher Doc
            const voucherDoc = await transaction.get(voucherRef);
            if (!voucherDoc.exists) {
                throw new HttpsError('not-found', 'Invalid voucher code. Please check and try again.');
            }
            const voucherData = voucherDoc.data();
            if (!voucherData) {
                throw new HttpsError('not-found', 'Voucher data is empty.');
            }
            // 2. Validate Voucher Status
            if (voucherData.status === 'redeemed') {
                throw new HttpsError('already-exists', 'This voucher code has already been redeemed.');
            }
            if (voucherData.status === 'disabled') {
                throw new HttpsError('failed-precondition', 'This voucher code has been disabled. Please contact support.');
            }
            // 3. Validate Voucher Expiry (how long code is available to be redeemed)
            const now = new Date();
            if (voucherData.voucherExpiryDate) {
                const expDate = new Date(voucherData.voucherExpiryDate);
                if (expDate < now) {
                    throw new HttpsError('failed-precondition', `This voucher expired on ${expDate.toLocaleDateString()} and can no longer be redeemed.`);
                }
            }
            // 4. Validate Church Restriction if specified
            if (voucherData.assignedChurchId && voucherData.assignedChurchId !== churchId) {
                throw new HttpsError('permission-denied', 'This voucher code is designated for another church.');
            }
            // 5. Fetch Church Doc
            const churchDoc = await transaction.get(churchRef);
            if (!churchDoc.exists) {
                throw new HttpsError('not-found', 'Church record not found.');
            }
            const churchData = churchDoc.data();
            // 6. Calculate New Subscription Expiry (Do not overwrite or reduce existing subscription)
            // New Expiry = max(Current Subscription Expiry, Current Date) + durationDays
            let baseDate = now;
            const currentValidUntil = churchData?.subscription?.validUntil;
            const trialEndsAt = churchData?.subscription?.trialEndsAt;
            if (currentValidUntil && new Date(currentValidUntil) > now) {
                baseDate = new Date(currentValidUntil);
            }
            else if (trialEndsAt && new Date(trialEndsAt) > now) {
                baseDate = new Date(trialEndsAt);
            }
            else if (churchData?.createdAt) {
                const createdDate = churchData.createdAt.toDate ? churchData.createdAt.toDate() : new Date(churchData.createdAt);
                const trialEnd = new Date(createdDate.getTime() + 60 * 24 * 60 * 60 * 1000);
                if (trialEnd > now) {
                    baseDate = trialEnd;
                }
            }
            const durationDays = voucherData.durationDays || (voucherData.durationMonths ? voucherData.durationMonths * 30 : (voucherData.durationYears ? voucherData.durationYears * 365 : 365));
            const newExpiry = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
            const redemptionDateIso = now.toISOString();
            const newExpiryIso = newExpiry.toISOString();
            const transactionId = `VOUCHER_${normalizedCode}_${Date.now()}`;
            // 7. Update Voucher
            transaction.update(voucherRef, {
                status: 'redeemed',
                redeemedAt: redemptionDateIso,
                redeemedChurchId: churchId,
                redeemedChurchName: churchName || churchData?.name || 'Church',
                redeemedByUserId: userId || null,
                redeemedByUserName: userName || 'Admin',
            });
            // 8. Update Church Main Doc (same source of truth as paid subscriptions)
            transaction.update(churchRef, {
                'subscription.status': 'active',
                'subscription.tier': 'premium',
                'subscriptionTier': 'premium',
                'subscription.validUntil': newExpiryIso,
                'subscription.lastVoucherCode': normalizedCode,
                'subscription.voucherRedeemedAt': redemptionDateIso,
                'subscription.lastPaymentId': transactionId,
                'isActive': true,
            });
            // 9. Add record to church subscriptions subcollection (Audit Ledger)
            const receiptRef = churchRef.collection('subscriptions').doc(transactionId);
            transaction.set(receiptRef, {
                type: 'voucher',
                voucherCode: normalizedCode,
                plan: 'annual',
                amount: 0,
                status: 'active',
                durationDays: durationDays,
                validUntil: newExpiryIso,
                paidAt: redemptionDateIso,
                paymentId: transactionId,
                redeemedBy: userId || null,
                redeemedByName: userName || 'Church Admin',
                notes: `Redeemed Voucher: ${normalizedCode} (${durationDays} Days Subscription)`,
                platform: 'mobile',
            });
            return {
                success: true,
                message: `Voucher ${normalizedCode} applied successfully! Subscription active until ${newExpiry.toLocaleDateString()}.`,
                validUntil: newExpiryIso,
                voucherCode: normalizedCode,
                durationDays: durationDays,
                previousExpiry: baseDate !== now ? baseDate.toISOString() : undefined,
            };
        });
        clearChurchSubscriptionCache(churchId);
        return result;
    }
    catch (error) {
        console.error('redeemVoucherV1 Error:', error);
        if (error instanceof HttpsError) {
            throw error;
        }
        throw new HttpsError('internal', error.message || 'Error redeeming voucher code.');
    }
});
//# sourceMappingURL=vouchers.js.map