import * as functionsCompat from 'firebase-functions/v1';
export { weCelebrationDailySweepV3, weCelebrationWishCreatedTrigger, weCelebrationBatchedWishes, executeBatchedWishes, triggerMorningCelebrations } from './celebrations.js';
export { createZoomMeeting } from './meetings.js';
export { sendWAGreetingLatest } from './whatsapp.js';
export { getYoutubeAuthUrl, youtubeOAuthCallback, getYouTubeChannelStatus, disconnectYouTubeChannel, createZoomWithYouTubeLive, checkYouTubeLiveStatus, startZoomLiveStream } from './youtubeLive.js';
/**
 * ⏰ AUTOMATED DAILY PROMISE SCHEDULER
 * Scheduled to run every day at 07:00 AM IST (01:30 AM UTC)
 */
export declare const automatedDailyPromise: import("firebase-functions/v2/scheduler").ScheduleFunction;
/**
 * ⏰ AUTOMATED DAILY BIRTHDAYS TRIGGER (Manual Cloud Scheduler Endpoint)
 */
export declare const triggerAutomatedBirthdays: import("firebase-functions/v2/https").HttpsFunction;
/**
 * ⏰ AUTOMATED DAILY ANNIVERSARIES TRIGGER (Manual Cloud Scheduler Endpoint)
 */
export declare const triggerAutomatedAnniversaries: import("firebase-functions/v2/https").HttpsFunction;
/**
 * ⏰ AUTOMATED DAILY BAPTISM ANNIVERSARIES TRIGGER (Manual Cloud Scheduler Endpoint)
 */
export declare const triggerAutomatedBaptisms: import("firebase-functions/v2/https").HttpsFunction;
/**
 * 📣 ON BROADCAST CREATED TRIGGER (Gen 2)
 * Automatically sends push notifications when a new broadcast is added to Firestore (e.g. Emergency Meeting or custom admin updates)
 */
export declare const processBroadcastPushNotifications: functionsCompat.CloudFunction<functionsCompat.firestore.QueryDocumentSnapshot>;
/**
 * ⏰ YOUTUBE LIVE CHECK SCHEDULER
 * Runs every 15 minutes to check if YouTube channel is live
 */
export declare const checkYouTubeLive: import("firebase-functions/v2/scheduler").ScheduleFunction;
export * from './payments.js';
export * from './checkPaymentStatus.js';
export * from './notifications.js';
export { createRazorpayOrderV4, razorpayWebhookV1, createRazorpayDonationOrderV6, verifyRazorpayDonationV6, verifyRazorpaySubscriptionV3 } from './razorpay.js';
export * from './subscriptionCron.js';
export * from './verseBackgrounds.js';
export * from './vouchers.js';
export * from './rosterNotifications.js';
export * from './chatNotifications.js';
export * from './memberLocations.js';
//# sourceMappingURL=index.d.ts.map