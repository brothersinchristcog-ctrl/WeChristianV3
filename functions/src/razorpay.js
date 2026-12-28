import * as functions from 'firebase-functions/v1';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import * as crypto from 'crypto';
import { clearChurchSubscriptionCache } from './utils/subscriptionGuard.js';
/**
 * Helper to get the Razorpay instance (lazy-loaded to reduce cold-start overhead)
 */
const getRazorpayInstance = async () => {
    const { default: Razorpay } = await import('razorpay');
    const key_id = process.env.RAZORPAY_KEY_ID || 'rzp_live_TRsx05AgR0CwMk';
    const key_secret = process.env.RAZORPAY_KEY_SECRET || 'Vz8oYPOYf0yOJ2st13r0abn0';
    if (!key_id || !key_secret) {
        console.error('Razorpay keys are missing from environment variables.');
    }
    return new Razorpay({
        key_id: key_id,
        key_secret: key_secret,
    });
};
/**
 * Callable function to create a Razorpay order before checkout
 */
export const createRazorpayOrderV4 = functions.https.onCall(async (data, context) => {
    try {
        const { amount, receipt } = data;
        if (!amount || amount <= 0) {
            throw new functions.https.HttpsError('invalid-argument', 'Valid amount in INR is required');
        }
        const instance = await getRazorpayInstance();
        const options = {
            amount: amount * 100, // amount in the smallest currency unit (paise)
            currency: "INR",
            receipt: receipt || `receipt_${Date.now()}`
        };
        const order = await instance.orders.create(options);
        return {
            success: true,
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            keyId: process.env.RAZORPAY_KEY_ID || 'rzp_live_TRsx05AgR0CwMk'
        };
    }
    catch (error) {
        console.error('createRazorpayOrder Error:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Failed to create Razorpay order');
    }
});
/**
 * Webhook to listen to Razorpay payment events
 */
export const razorpayWebhookV1 = functions.https.onRequest(async (req, res) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET || 'YOUR_WEBHOOK_SECRET';
    const signature = req.headers['x-razorpay-signature'];
    if (!signature || Array.isArray(signature)) {
        res.status(400).send('Signature missing or invalid');
        return;
    }
    const expectedSignature = crypto.createHmac('sha256', secret)
        .update(JSON.stringify(req.body))
        .digest('hex');
    if (expectedSignature !== signature) {
        res.status(400).send('Invalid signature');
        return;
    }
    try {
        const event = req.body.event;
        const payment = req.body.payload.payment.entity;
        const db = getFirestore();
        // Optionally handle async webhook verification logic here
        if (event === 'payment.captured' || event === 'payment.authorized') {
            console.log(`Payment successful for order: ${payment.order_id}, payment: ${payment.id}`);
            // NOTE: Subscriptions are currently activated optimistically in the app via the Razorpay success handler.
            // If you want backend verification to activate it, you can add logic here to update Firestore based on payment.notes or order tracking.
        }
        else if (event === 'payment.failed') {
            console.log(`Payment failed for order: ${payment.order_id}`);
        }
        res.status(200).send({ status: 'ok' });
    }
    catch (error) {
        console.error('Webhook processing error:', error);
        res.status(500).send('Internal Server Error');
    }
});
/**
 * Callable function to create a church-specific Razorpay order for Giving/Tithing
 */
export const createRazorpayDonationOrderV6 = functions.https.onCall(async (data, context) => {
    try {
        const { amount, churchId, purpose } = data;
        if (!amount) {
            throw new functions.https.HttpsError('invalid-argument', 'Amount is required');
        }
        if (!churchId) {
            throw new functions.https.HttpsError('invalid-argument', 'Church ID is required');
        }
        const db = getFirestore();
        const secretDoc = await db.collection('churches').doc(churchId).collection('secrets').doc('payment').get();
        const secrets = secretDoc.data();
        const keyId = secrets?.razorpayKeyId;
        const keySecret = secrets?.razorpayKeySecret;
        if (!keyId || !keySecret) {
            throw new functions.https.HttpsError('failed-precondition', 'Giving is not configured for this church yet.');
        }
        const { default: Razorpay } = await import('razorpay');
        const instance = new Razorpay({
            key_id: keyId,
            key_secret: keySecret,
        });
        const options = {
            amount: amount * 100, // amount in the smallest currency unit (paise)
            currency: "INR",
            receipt: `donation_${Date.now()}`
        };
        const order = await instance.orders.create(options);
        return {
            success: true,
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            keyId: keyId // Send key to frontend for initialization
        };
    }
    catch (error) {
        console.error('createRazorpayDonationOrder Error:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unknown error creating order');
    }
});
/**
 * Callable function to verify a church-specific Razorpay donation signature
 */
export const verifyRazorpayDonationV6 = functions.https.onCall(async (data, context) => {
    try {
        const { razorpay_payment_id, razorpay_order_id, razorpay_signature, churchId, donationId } = data;
        if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature || !churchId) {
            throw new functions.https.HttpsError('invalid-argument', 'Missing required payment verification data');
        }
        const db = getFirestore();
        const secretDoc = await db.collection('churches').doc(churchId).collection('secrets').doc('payment').get();
        const secrets = secretDoc.data();
        const keySecret = secrets?.razorpayKeySecret;
        if (!keySecret) {
            throw new functions.https.HttpsError('failed-precondition', 'Giving is not configured for this church yet.');
        }
        // Verify signature
        const hmac = crypto.createHmac('sha256', keySecret);
        hmac.update(razorpay_order_id + "|" + razorpay_payment_id);
        const generated_signature = hmac.digest('hex');
        if (generated_signature !== razorpay_signature) {
            throw new functions.https.HttpsError('invalid-argument', 'Invalid payment signature');
        }
        // Payment is verified, update the donation record if donationId is provided
        if (donationId) {
            await db.collection('churches').doc(churchId).collection('donations').doc(donationId).update({
                status: 'SUCCESS',
                paymentId: razorpay_payment_id,
                updatedAt: FieldValue.serverTimestamp()
            });
        }
        return {
            success: true,
            message: 'Payment verified successfully'
        };
    }
    catch (error) {
        console.error('verifyRazorpayDonation Error:', error);
        throw new functions.https.HttpsError('internal', error.message || 'Unknown error verifying payment');
    }
});
/**
 * Callable function to verify a platform subscription Razorpay signature
 */
export const verifyRazorpaySubscriptionV3 = onCall(async (request) => {
    try {
        const { razorpay_payment_id, razorpay_order_id, razorpay_signature, userId, churchId, amount } = request.data;
        if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature || !churchId || !userId) {
            throw new HttpsError('invalid-argument', 'Missing required subscription verification data');
        }
        const keySecret = process.env.RAZORPAY_KEY_SECRET || 'Vz8oYPOYf0yOJ2st13r0abn0';
        // Verify signature
        const hmac = crypto.createHmac('sha256', keySecret);
        hmac.update(razorpay_order_id + "|" + razorpay_payment_id);
        const generated_signature = hmac.digest('hex');
        if (generated_signature !== razorpay_signature) {
            throw new HttpsError('invalid-argument', 'Invalid payment signature');
        }
        const db = getFirestore();
        const paidAt = FieldValue.serverTimestamp();
        let nextDate = new Date();
        const churchRef = db.collection('churches').doc(churchId);
        const churchDoc = await churchRef.get();
        const currentValidUntil = churchDoc.data()?.subscription?.validUntil;
        if (currentValidUntil && new Date(currentValidUntil) > new Date()) {
            nextDate = new Date(currentValidUntil);
        }
        // Church subscription is 1 year (₹199)
        nextDate.setFullYear(nextDate.getFullYear() + 1);
        // Update the church's main document
        await churchRef.update({
            'subscription.status': 'active',
            'subscription.tier': 'premium',
            'subscriptionTier': 'premium',
            'subscription.validUntil': nextDate.toISOString(),
            'subscription.lastPaymentId': razorpay_payment_id,
            'isActive': true
        });
        clearChurchSubscriptionCache(churchId);
        // Save transaction
        await db.collection('churches').doc(churchId).collection('subscriptions').doc(razorpay_payment_id).set({
            type: 'church',
            userId,
            amount: amount || 0,
            plan: 'annual',
            status: 'active',
            validUntil: nextDate.toISOString(),
            paymentId: razorpay_payment_id,
            orderId: razorpay_order_id,
            paidAt
        });
        return {
            success: true,
            message: 'Subscription payment verified successfully'
        };
    }
    catch (error) {
        console.error('verifyRazorpaySubscriptionV3 Error:', error);
        throw new HttpsError('internal', error.message || 'Unknown error verifying subscription');
    }
});
const DEFAULT_MATRIMONY_MONTHLY_INR = 1; // TEMP TEST (revert to 299 after test)
const DEFAULT_MATRIMONY_ANNUAL_INR = 1; // TEMP TEST (revert to 1999 after test)
async function getChurchMatrimonyPlanPrice(db, planId) {
    try {
        const cfgSnap = await db.collection('platform_config').doc('matrimony_subscription').get();
        if (cfgSnap.exists) {
            const cfg = cfgSnap.data() || {};
            const raw = planId === 'monthly' ? Number(cfg.monthlyPriceInr) : Number(cfg.annualPriceInr);
            if (Number.isFinite(raw) && raw >= 1) {
                return Math.round(raw);
            }
        }
    }
    catch (err) {
        console.warn('[MatrimonySub] Failed to read platform_config/matrimony_subscription:', err);
    }
    return planId === 'monthly' ? DEFAULT_MATRIMONY_MONTHLY_INR : DEFAULT_MATRIMONY_ANNUAL_INR;
}
/**
 * Callable function to create a Razorpay order for a church-level Matrimony platform subscription
 * using Covenant Synergy's Razorpay keys.
 */
export const createChurchMatrimonyOrder = onCall({ invoker: 'public', cpu: 'gcf_gen1', memory: '256MiB', concurrency: 1, maxInstances: 5 }, async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
        throw new HttpsError('unauthenticated', 'Please sign in to subscribe your church to Matrimony.');
    }
    const churchId = String(request.data?.churchId || '').trim();
    if (!churchId || ['global', 'default', 'unmapped'].includes(churchId)) {
        throw new HttpsError('invalid-argument', 'A valid church ID is required.');
    }
    const rawPlan = String(request.data?.planId || 'annual').trim().toLowerCase();
    const planId = rawPlan === 'monthly' ? 'monthly' : 'annual';
    const db = getFirestore();
    const churchSnap = await db.collection('churches').doc(churchId).get();
    if (!churchSnap.exists) {
        throw new HttpsError('not-found', 'Church record not found.');
    }
    const amountInr = await getChurchMatrimonyPlanPrice(db, planId);
    const keyId = process.env.RAZORPAY_KEY_ID || 'rzp_live_TRsx05AgR0CwMk';
    const instance = await getRazorpayInstance();
    try {
        const order = await instance.orders.create({
            amount: amountInr * 100, // paise
            currency: 'INR',
            receipt: `ch_mat_${churchId.slice(0, 12)}_${Date.now()}`,
            notes: {
                type: 'church_matrimony',
                churchId,
                planId,
                userId: uid,
            },
        });
        return {
            success: true,
            orderId: order.id,
            amount: order.amount,
            amountInr,
            currency: order.currency,
            keyId,
            planId,
        };
    }
    catch (error) {
        console.error('createChurchMatrimonyOrder Error:', error);
        throw new HttpsError('internal', error.message || 'Failed to create Matrimony subscription order.');
    }
});
/**
 * Callable function to verify Covenant Synergy's Razorpay HMAC signature and enable
 * Matrimony access exclusively for the subscribed church.
 */
export const verifyChurchMatrimonySubscription = onCall({ invoker: 'public', cpu: 'gcf_gen1', memory: '256MiB', concurrency: 1, maxInstances: 5 }, async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
        throw new HttpsError('unauthenticated', 'Please sign in to verify your payment.');
    }
    const { razorpay_payment_id, razorpay_order_id, razorpay_signature, churchId: rawChurchId, planId: rawPlanId, } = request.data || {};
    const paymentId = String(razorpay_payment_id || '').trim();
    const orderId = String(razorpay_order_id || '').trim();
    const signature = String(razorpay_signature || '').trim();
    const churchId = String(rawChurchId || '').trim();
    const planId = String(rawPlanId || 'annual').trim().toLowerCase() === 'monthly' ? 'monthly' : 'annual';
    if (!paymentId || !orderId || !signature || !churchId) {
        throw new HttpsError('invalid-argument', 'Missing required Matrimony payment verification data.');
    }
    if (['global', 'default', 'unmapped'].includes(churchId)) {
        throw new HttpsError('invalid-argument', 'Invalid church ID.');
    }
    const keySecret = process.env.RAZORPAY_KEY_SECRET || 'Vz8oYPOYf0yOJ2st13r0abn0';
    const expectedSignature = crypto
        .createHmac('sha256', keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');
    if (expectedSignature !== signature) {
        throw new HttpsError('invalid-argument', 'Invalid payment signature.');
    }
    const db = getFirestore();
    const churchRef = db.collection('churches').doc(churchId);
    const churchSnap = await churchRef.get();
    if (!churchSnap.exists) {
        throw new HttpsError('not-found', 'Church record not found.');
    }
    const amountInr = await getChurchMatrimonyPlanPrice(db, planId);
    const existingValidUntil = churchSnap.data()?.matrimonySubscription?.validUntil;
    let nextDate = new Date();
    if (existingValidUntil) {
        const parsed = new Date(existingValidUntil);
        if (!Number.isNaN(parsed.getTime()) && parsed > nextDate) {
            nextDate = parsed;
        }
    }
    if (planId === 'monthly') {
        nextDate.setMonth(nextDate.getMonth() + 1);
    }
    else {
        nextDate.setFullYear(nextDate.getFullYear() + 1);
    }
    const validUntilIso = nextDate.toISOString();
    await churchRef.update({
        'matrimonySubscription.enabled': true,
        'matrimonySubscription.status': 'active',
        'matrimonySubscription.plan': planId,
        'matrimonySubscription.validUntil': validUntilIso,
        'matrimonySubscription.lastPaymentId': paymentId,
        'matrimonySubscription.lastOrderId': orderId,
        'matrimonySubscription.amountInr': amountInr,
        'matrimonySubscription.subscribedBy': uid,
        'matrimonySubscription.updatedAt': FieldValue.serverTimestamp(),
    });
    await churchRef.collection('matrimony_subscriptions').doc(paymentId).set({
        type: 'church_matrimony',
        churchId,
        userId: uid,
        planId,
        amountInr,
        currency: 'INR',
        status: 'active',
        paymentId,
        orderId,
        validUntil: validUntilIso,
        paidAt: FieldValue.serverTimestamp(),
    });
    clearChurchSubscriptionCache(churchId);
    return {
        success: true,
        message: 'Matrimony subscription activated for your church.',
        validUntil: validUntilIso,
        planId,
        amountInr,
    };
});
//# sourceMappingURL=razorpay.js.map