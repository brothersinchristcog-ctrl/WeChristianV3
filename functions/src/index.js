import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as functionsCompat from 'firebase-functions/v1';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import { sendWhatsAppTemplateInternal } from './whatsapp.js';
import { randomUUID } from 'crypto';
import { getActiveChurches, isChurchActive, } from './utils/subscriptionGuard.js';
export { weCelebrationDailySweepV3, weCelebrationWishCreatedTrigger, weCelebrationBatchedWishes, executeBatchedWishes, triggerMorningCelebrations } from './celebrations.js';
export { createZoomMeeting } from './meetings.js';
export { sendWAGreetingLatest } from './whatsapp.js';
export { getYoutubeAuthUrl, youtubeOAuthCallback, getYouTubeChannelStatus, disconnectYouTubeChannel, createZoomWithYouTubeLive, checkYouTubeLiveStatus, startZoomLiveStream } from './youtubeLive.js';
// Initialize Firebase Admin once at top level
initializeApp();
// TODO: When Salesforce integration becomes multi-tenant, remove this and loop over churches.
const DEFAULT_CHURCH_ID = 'KhmBeNWxlrxwS1hGhuw';
// Lazy initialization helpers
let _db;
let _messaging;
const getDb = () => _db || (_db = getFirestore());
const getMsg = () => _messaging || (_messaging = getMessaging());
// Helper to remove HTML tags from rich text before sending push notifications
const stripHtml = (html) => {
    if (!html)
        return '';
    return html.replace(/<[^>]*>?/gm, '').trim();
};
/**
 * ⏰ AUTOMATED DAILY PROMISE SCHEDULER
 * Scheduled to run every day at 07:00 AM IST (01:30 AM UTC)
 */
export const automatedDailyPromise = onSchedule({ schedule: '0 7 * * *', timeZone: 'Asia/Kolkata' }, async (event) => {
    try {
        console.log('⏰ Running automatedDailyPromise scheduler for all churches...');
        const db = getDb();
        // Get date in IST
        const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
        const dStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        const dateStr = today.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
        // Fetch active subscribed churches only
        const activeChurches = await getActiveChurches(db);
        for (const churchDoc of activeChurches) {
            const churchId = churchDoc.id;
            // Check if disabled for this specific church
            const settingsDoc = await db.collection('churches').doc(churchId).collection('settings').doc('notifications').get();
            const settings = settingsDoc.data();
            if (settings && settings.dailyPromise && settings.dailyPromise.enabled === false) {
                console.log(`🛑 Daily Promise automation is disabled for church: ${churchId}`);
                continue;
            }
            // Check if there's a promise for today for this church
            const promiseSnap = await db.collection('churches').doc(churchId).collection('promises').where('date', '==', dStr).limit(1).get();
            if (promiseSnap.empty) {
                console.log(`⚠️ No daily promise found in Firestore for today (${dStr}) for church: ${churchId}`);
                continue;
            }
            const promise = promiseSnap.docs[0].data();
            // Fallbacks for content based on app schema
            const content = promise.verse || promise.textEn || promise.text || promise.Promises__c || promise.Promise_text_telugu__c || 'Grace and Peace be multiplied to you today.';
            const title = promise.verseReferenceEn ? `📖 Daily Promise: ${promise.verseReferenceEn}` : '📖 Today\'s Promise · ఈ రోజు వాగ్దానం';
            // Push to broadcasts collection for this church
            await db.collection('churches').doc(churchId).collection('broadcasts').add({
                title: title,
                content: content,
                date: dateStr,
                type: 'announcement',
                silent: true,
                createdAt: FieldValue.serverTimestamp()
            });
            // Send push notification to the specific church topic
            const message = {
                notification: {
                    title: title,
                    body: stripHtml(content).slice(0, 100) + '...'
                },
                data: { type: 'general', churchId: churchId },
                android: {
                    priority: 'high',
                    notification: {
                        sound: 'default',
                        priority: 'max',
                        channelId: 'church_alerts'
                    }
                },
                apns: {
                    headers: { 'apns-priority': '10' },
                    payload: { aps: { sound: 'default', badge: 1 } }
                },
                topic: `church_${churchId}`
            };
            await getMsg().send(message);
            console.log(`✅ Automated Daily Promise sent to topic church_${churchId}`);
        }
    }
    catch (error) {
        console.error('Error in automatedDailyPromise scheduler:', error);
    }
});
/**
 * ⏰ AUTOMATED DAILY BIRTHDAYS TRIGGER (Manual Cloud Scheduler Endpoint)
 */
export const triggerAutomatedBirthdays = onRequest({ timeoutSeconds: 300, cors: true }, async (req, res) => {
    try {
        console.log('⏰ Running automatedDailyBirthdays scheduler...');
        const db = getDb();
        // Check if enabled
        const settingsDoc = await db.collection('churches').doc(DEFAULT_CHURCH_ID).collection('settings').doc('notifications').get();
        const settings = settingsDoc.data();
        if (settings && settings.birthdayNotif && settings.birthdayNotif.enabled === false) {
            console.log('🔇 Birthday greetings automation is disabled.');
            res.status(200).send('Birthday greetings automation is disabled.');
            return;
        }
        // Fetch birthdays from Firestore members collection instead of Salesforce
        const today = new Date();
        const m = today.getMonth() + 1;
        const d = today.getDate();
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const currentMonthStr = monthNames[today.getMonth()];
        const activeChurches = await getActiveChurches(db);
        const activeChurchIdSet = new Set(activeChurches.map((d) => d.id));
        const enabledChurchIds = new Set();
        const churchTemplates = new Map();
        activeChurches.forEach((doc) => {
            const data = doc.data();
            if (data.whatsappIntegrationEnabled === true && data.automatedWhatsappWishesEnabled === true) {
                enabledChurchIds.add(doc.id);
                const monthly = data.monthlyCelebrationTemplates;
                const fallback = data.automatedWeCelebrationTemplate || {};
                const tpl = (monthly && monthly[currentMonthStr]) ? monthly[currentMonthStr] : fallback;
                // Store the actual church name from the document so we can use it in the image
                tpl.actualChurchName = data.name || data.churchName || '';
                churchTemplates.set(doc.id, tpl);
            }
        });
        const processedMemberIds = new Set();
        const bdays = [];
        const processDoc = (doc, churchId) => {
            if (!activeChurchIdSet.has(churchId))
                return;
            if (processedMemberIds.has(doc.id))
                return;
            processedMemberIds.add(doc.id);
            const data = doc.data();
            const dobStr = data.dateOfBirth || data.dob || data.birthday;
            if (!dobStr)
                return;
            const parts = dobStr.split(/[-/]/);
            if (parts.length < 3)
                return;
            let month, day;
            if (parts[0].length === 4) { // YYYY-MM-DD
                month = parseInt(parts[1], 10);
                day = parseInt(parts[2], 10);
            }
            else if (parts[2].length === 4) { // DD-MM-YYYY
                day = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10);
            }
            else {
                return;
            }
            if (month === m && day === d) {
                bdays.push({
                    id: doc.id,
                    churchId,
                    name: data.name || (data.firstName ? data.firstName + ' ' + (data.lastName || '') : 'Unknown'),
                    phone: data.phone || data.mobile
                });
            }
        };
        if (activeChurchIdSet.has(DEFAULT_CHURCH_ID)) {
            const legacyMembersSnap = await db.collection('members').get();
            legacyMembersSnap.forEach((doc) => processDoc(doc, DEFAULT_CHURCH_ID));
        }
        for (const cDoc of activeChurches) {
            const membersSnap = await cDoc.ref.collection('members').get();
            membersSnap.forEach((doc) => processDoc(doc, cDoc.id));
        }
        if (bdays.length === 0) {
            console.log('📆 No birthdays celebrating today.');
            res.status(200).send('No birthdays celebrating today.');
            return;
        }
        const greetingTemplate = settings?.birthdayNotif?.greeting || 'Wishing you a very Happy Birthday! May God bless you abundantly and fulfill all your prayers today. 🎂🙏';
        const dateStr = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
        // Send push notifications
        const snapshot = await db.collection('users').get();
        const userMap = new Map(); // name/phone -> fcmToken
        snapshot.forEach((doc) => {
            const data = doc.data();
            if (data.fcmToken) {
                if (data.name)
                    userMap.set(data.name.toLowerCase(), data.fcmToken);
                if (data.phone)
                    userMap.set(data.phone.slice(-10), data.fcmToken);
            }
        });
        for (const member of bdays) {
            const personalGreeting = `Dear ${member.name}, ${greetingTemplate}`;
            // Save to broadcasts (targeted to this member only)
            const targetChurchId = member.churchId || DEFAULT_CHURCH_ID;
            const docRef = await db.collection('churches').doc(targetChurchId).collection('broadcasts').add({
                title: `🎂 Happy Birthday, ${member.name}!`,
                content: personalGreeting,
                date: dateStr,
                type: 'birthday',
                targetPhone: member.phone || '',
                silent: true,
                createdAt: FieldValue.serverTimestamp()
            });
            // Target individual user token if matches
            const token = userMap.get(member.name.toLowerCase()) || (member.phone ? userMap.get(member.phone.slice(-10)) : null);
            if (token) {
                const message = {
                    notification: {
                        title: `🎂 Happy Birthday, ${member.name}!`,
                        body: greetingTemplate
                    },
                    data: {
                        type: 'birthday',
                        id: docRef.id
                    },
                    android: {
                        priority: 'high',
                        notification: {
                            sound: 'default',
                            priority: 'max',
                            channelId: 'church_alerts'
                        }
                    },
                    apns: {
                        headers: {
                            'apns-priority': '10'
                        },
                        payload: {
                            aps: {
                                sound: 'default',
                                badge: 1
                            }
                        }
                    },
                    token: token
                };
                await getMsg().send(message);
                console.log(`✅ Individual Birthday FCM sent to ${member.name}`);
            }
            // Automatically send WhatsApp message
            if (member.phone && enabledChurchIds.has(member.churchId)) {
                try {
                    const tpl = churchTemplates.get(member.churchId) || {};
                    let msg = tpl.message || greetingTemplate;
                    let firstWord = member.name.split(' ')[0];
                    let formattedMsg = msg.includes(firstWord) || msg.toLowerCase().includes('dear ')
                        ? msg
                        : `Dear ${firstWord}, ${msg}`;
                    const verseStr = tpl.verseText ? `"${tpl.verseText}" — ${tpl.verseRef}` : '';
                    let imageUrl = tpl.imageUrl;
                    if (!imageUrl) {
                        const color = tpl.themeColor || '#3b82f6';
                        const { generateCelebrationImage } = await import('./imageGenerator.js');
                        const pngBuffer = await generateCelebrationImage({
                            themeColor: color,
                            type: 'birthday',
                            name: member.name,
                            message: formattedMsg,
                            churchName: tpl.actualChurchName || tpl.churchName
                        });
                        const fileName = `automated_wishes/${member.churchId}/birthday_${Date.now()}.png`;
                        const file = getStorage().bucket().file(fileName);
                        const downloadToken = randomUUID();
                        try {
                            await file.save(pngBuffer, {
                                contentType: 'image/png',
                                metadata: { metadata: { firebaseStorageDownloadTokens: downloadToken } }
                            });
                            imageUrl = `https://firebasestorage.googleapis.com/v0/b/${file.bucket.name}/o/${encodeURIComponent(file.name)}?alt=media&token=${downloadToken}`;
                        }
                        catch (uploadErr) {
                            console.warn('⚠️ Local upload failed, using fallback image for WhatsApp testing');
                            imageUrl = 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=800&q=80';
                        }
                    }
                    await sendWhatsAppTemplateInternal(member.churchId, member.phone, 'birthday_card', 'en', imageUrl, 'Automated Birthday Wish', [formattedMsg, verseStr]);
                    console.log(`✅ WhatsApp Birthday message sent to ${member.name}`);
                }
                catch (waErr) {
                    console.error(`❌ Failed to send WhatsApp to ${member.name}:`, waErr);
                }
            }
        }
        res.status(200).send(`Birthday automation completed. Processed ${bdays.length} members.`);
    }
    catch (error) {
        console.error('Error in automatedDailyBirthdays:', error);
        res.status(500).send('Error executing birthday automation.');
    }
});
/**
 * ⏰ AUTOMATED DAILY ANNIVERSARIES TRIGGER (Manual Cloud Scheduler Endpoint)
 */
export const triggerAutomatedAnniversaries = onRequest({ timeoutSeconds: 300, cors: true }, async (req, res) => {
    try {
        console.log('⏰ Running automatedDailyAnniversaries scheduler...');
        const db = getDb();
        // Check if enabled
        const settingsDoc = await db.collection('churches').doc(DEFAULT_CHURCH_ID).collection('settings').doc('notifications').get();
        const settings = settingsDoc.data();
        if (settings && settings.anniversaryNotif && settings.anniversaryNotif.enabled === false) {
            console.log('🔇 Anniversary greetings automation is disabled.');
            res.status(200).send('Anniversary greetings automation is disabled.');
            return;
        }
        // Fetch anniversaries from Firestore members collection
        const today = new Date();
        const m = today.getMonth() + 1;
        const d = today.getDate();
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const currentMonthStr = monthNames[today.getMonth()];
        const activeChurches = await getActiveChurches(db);
        const activeChurchIdSet = new Set(activeChurches.map((d) => d.id));
        const enabledChurchIds = new Set();
        const churchTemplates = new Map();
        activeChurches.forEach((doc) => {
            const data = doc.data();
            if (data.whatsappIntegrationEnabled === true && data.automatedWhatsappWishesEnabled === true) {
                enabledChurchIds.add(doc.id);
                const monthly = data.monthlyCelebrationTemplates;
                const fallback = data.automatedWeCelebrationTemplate || {};
                const tpl = (monthly && monthly[currentMonthStr]) ? monthly[currentMonthStr] : fallback;
                tpl.actualChurchName = data.name || data.churchName || '';
                churchTemplates.set(doc.id, tpl);
            }
        });
        const processedMemberIds = new Set();
        const annivs = [];
        const processDoc = (doc, churchId) => {
            if (!activeChurchIdSet.has(churchId))
                return;
            if (processedMemberIds.has(doc.id))
                return;
            processedMemberIds.add(doc.id);
            const data = doc.data();
            const annivStr = data.marriageDate || data.anniversaryDate || data.anniversary;
            if (!annivStr)
                return;
            const parts = annivStr.split(/[-/]/);
            if (parts.length < 3)
                return;
            let year, month, day;
            if (parts[0].length === 4) { // YYYY-MM-DD
                year = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10);
                day = parseInt(parts[2], 10);
            }
            else if (parts[2].length === 4) { // DD-MM-YYYY
                day = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10);
                year = parseInt(parts[2], 10);
            }
            else {
                return;
            }
            if (month === m && day === d) {
                const currentYear = new Date().getFullYear();
                const years = year > 1900 ? currentYear - year : 0;
                let husband = data.husbandName;
                let wife = data.wifeName;
                if (!husband && !wife) {
                    if (data.gender === 'Male') {
                        husband = data.name || (data.firstName ? data.firstName + ' ' + (data.lastName || '') : 'Unknown');
                        wife = data.spouseName || 'Sister';
                    }
                    else {
                        wife = data.name || (data.firstName ? data.firstName + ' ' + (data.lastName || '') : 'Unknown');
                        husband = data.spouseName || 'Brother';
                    }
                }
                annivs.push({
                    id: doc.id,
                    churchId,
                    husband: husband || 'Brother',
                    wife: wife || 'Sister',
                    years: years || '',
                    phone: data.phone || data.mobile
                });
            }
        };
        if (activeChurchIdSet.has(DEFAULT_CHURCH_ID)) {
            const legacyMembersSnap = await db.collection('members').get();
            legacyMembersSnap.forEach((doc) => processDoc(doc, DEFAULT_CHURCH_ID));
        }
        for (const cDoc of activeChurches) {
            const membersSnap = await cDoc.ref.collection('members').get();
            membersSnap.forEach((doc) => processDoc(doc, cDoc.id));
        }
        if (annivs.length === 0) {
            console.log('📆 No wedding anniversaries celebrating today.');
            res.status(200).send('No wedding anniversaries celebrating today.');
            return;
        }
        const greetingTemplate = settings?.anniversaryNotif?.greeting || 'Wishing you a wonderful wedding anniversary! May God bless your home with love, joy, and peace. 💐💒';
        const dateStr = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
        // Send push notifications
        const snapshot = await db.collection('users').get();
        const userMap = new Map();
        snapshot.forEach((doc) => {
            const data = doc.data();
            if (data.fcmToken) {
                if (data.name)
                    userMap.set(data.name.toLowerCase(), data.fcmToken);
                if (data.phone)
                    userMap.set(data.phone.slice(-10), data.fcmToken);
            }
        });
        for (const ann of annivs) {
            const coupleNames = `${ann.husband} & ${ann.wife}`;
            const husbandTitle = ann.husband === 'Brother' ? '' : 'Brother ';
            const wifeTitle = ann.wife === 'Sister' ? '' : 'Sister ';
            const yearsText = ann.years ? `${ann.years}th ` : '';
            const personalGreeting = `Wishing ${husbandTitle}${ann.husband} & ${wifeTitle}${ann.wife} a wonderful ${yearsText}Wedding Anniversary! ${greetingTemplate}`;
            // Save to broadcasts (targeted to this couple only)
            const targetChurchId = ann.churchId || DEFAULT_CHURCH_ID;
            const docRef = await db.collection('churches').doc(targetChurchId).collection('broadcasts').add({
                title: `💐 Happy Wedding Anniversary!`,
                content: personalGreeting,
                date: dateStr,
                type: 'anniversary',
                targetPhone: ann.phone || '',
                silent: true,
                createdAt: FieldValue.serverTimestamp()
            });
            // Target spouses
            const husbandToken = userMap.get(ann.husband.toLowerCase());
            const wifeToken = userMap.get(ann.wife.toLowerCase());
            const phoneToken = ann.phone ? userMap.get(ann.phone.slice(-10)) : null;
            const targetTokens = [...new Set([husbandToken, wifeToken, phoneToken].filter(Boolean))];
            if (targetTokens.length > 0) {
                const message = {
                    notification: {
                        title: `💐 Happy Wedding Anniversary!`,
                        body: `Wishing you a wonderful anniversary! ${greetingTemplate}`
                    },
                    data: {
                        type: 'anniversary',
                        id: docRef.id
                    },
                    android: {
                        priority: 'high',
                        notification: {
                            sound: 'default',
                            priority: 'max',
                            channelId: 'church_alerts'
                        }
                    },
                    apns: {
                        headers: {
                            'apns-priority': '10'
                        },
                        payload: {
                            aps: {
                                sound: 'default',
                                badge: 1
                            }
                        }
                    },
                    tokens: targetTokens
                };
                await getMsg().sendEachForMulticast(message);
                console.log(`✅ Individual Anniversary FCM sent to couple`);
            }
            // Automatically send WhatsApp message
            if (ann.phone) {
                try {
                    if (ann.churchId === DEFAULT_CHURCH_ID || enabledChurchIds.has(ann.churchId)) {
                        const tpl = churchTemplates.get(ann.churchId) || {};
                        let msg = tpl.message || greetingTemplate;
                        let couple = `${ann.husband} & ${ann.wife}`;
                        let formattedMsg = msg.includes(couple) || msg.toLowerCase().includes('dear ')
                            ? msg
                            : `Dear ${couple}, ${msg}`;
                        const verseStr = tpl.verseText ? `"${tpl.verseText}" — ${tpl.verseRef}` : '';
                        let imageUrl = tpl.imageUrl;
                        if (!imageUrl) {
                            const color = tpl.themeColor || '#3b82f6';
                            const { generateCelebrationImage } = await import('./imageGenerator.js');
                            const pngBuffer = await generateCelebrationImage({
                                themeColor: color,
                                type: 'anniversary',
                                name: couple,
                                message: formattedMsg,
                                churchName: tpl.actualChurchName || tpl.churchName
                            });
                            const fileName = `automated_wishes/${ann.churchId}/anniversary_${Date.now()}.png`;
                            const file = getStorage().bucket().file(fileName);
                            const downloadToken = randomUUID();
                            try {
                                await file.save(pngBuffer, {
                                    contentType: 'image/png',
                                    metadata: { metadata: { firebaseStorageDownloadTokens: downloadToken } }
                                });
                                imageUrl = `https://firebasestorage.googleapis.com/v0/b/${file.bucket.name}/o/${encodeURIComponent(file.name)}?alt=media&token=${downloadToken}`;
                            }
                            catch (uploadErr) {
                                console.warn('⚠️ Local upload failed, using fallback image for WhatsApp testing');
                                imageUrl = 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=800&q=80';
                            }
                        }
                        await sendWhatsAppTemplateInternal(ann.churchId, ann.phone, 'birthday_card', 'en', imageUrl, 'Automated Anniversary Wish', [formattedMsg, verseStr]);
                        console.log(`✅ WhatsApp Anniversary message sent to ${ann.husband} & ${ann.wife}`);
                    }
                }
                catch (waErr) {
                    console.error(`❌ Failed to send WhatsApp Anniversary to ${ann.husband}:`, waErr);
                }
            }
        }
        res.status(200).send(`Anniversary automation completed. Processed ${annivs.length} couples.`);
    }
    catch (error) {
        console.error('Error in automatedDailyAnniversaries:', error);
        res.status(500).send('Error executing anniversary automation.');
    }
});
/**
 * ⏰ AUTOMATED DAILY BAPTISM ANNIVERSARIES TRIGGER (Manual Cloud Scheduler Endpoint)
 */
export const triggerAutomatedBaptisms = onRequest({ timeoutSeconds: 300, cors: true }, async (req, res) => {
    try {
        console.log('⏰ Running automatedDailyBaptisms scheduler...');
        const db = getDb();
        // Check if enabled
        const settingsDoc = await db.collection('churches').doc(DEFAULT_CHURCH_ID).collection('settings').doc('notifications').get();
        const settings = settingsDoc.data();
        if (settings && settings.baptismNotif && settings.baptismNotif.enabled === false) {
            console.log('🔇 Baptism greetings automation is disabled.');
            res.status(200).send('Baptism greetings automation is disabled.');
            return;
        }
        // Fetch baptisms from Firestore members collection
        const today = new Date();
        const m = today.getMonth() + 1;
        const d = today.getDate();
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const currentMonthStr = monthNames[today.getMonth()];
        const activeChurches = await getActiveChurches(db);
        const activeChurchIdSet = new Set(activeChurches.map((d) => d.id));
        const enabledChurchIds = new Set();
        const churchTemplates = new Map();
        activeChurches.forEach((doc) => {
            const data = doc.data();
            if (data.whatsappIntegrationEnabled === true && data.automatedWhatsappWishesEnabled === true) {
                enabledChurchIds.add(doc.id);
                const monthly = data.monthlyCelebrationTemplates;
                const fallback = data.automatedWeCelebrationTemplate || {};
                const tpl = (monthly && monthly[currentMonthStr]) ? monthly[currentMonthStr] : fallback;
                tpl.actualChurchName = data.name || data.churchName || '';
                churchTemplates.set(doc.id, tpl);
            }
        });
        const processedMemberIds = new Set();
        const baptisms = [];
        const processDoc = (doc, churchId) => {
            if (!activeChurchIdSet.has(churchId))
                return;
            if (processedMemberIds.has(doc.id))
                return;
            processedMemberIds.add(doc.id);
            const data = doc.data();
            const bapStr = data.baptismDate || data.baptism;
            if (!bapStr)
                return;
            const parts = bapStr.split(/[-/]/);
            if (parts.length < 3)
                return;
            let year, month, day;
            if (parts[0].length === 4) { // YYYY-MM-DD
                year = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10);
                day = parseInt(parts[2], 10);
            }
            else if (parts[2].length === 4) { // DD-MM-YYYY
                day = parseInt(parts[0], 10);
                month = parseInt(parts[1], 10);
                year = parseInt(parts[2], 10);
            }
            else {
                return;
            }
            if (month === m && day === d) {
                const currentYear = new Date().getFullYear();
                const years = year > 1900 ? currentYear - year : 0;
                baptisms.push({
                    id: doc.id,
                    churchId,
                    name: data.name || (data.firstName ? data.firstName + ' ' + (data.lastName || '') : 'Unknown'),
                    years: years || '',
                    phone: data.phone || data.mobile
                });
            }
        };
        if (activeChurchIdSet.has(DEFAULT_CHURCH_ID)) {
            const legacyMembersSnap = await db.collection('members').get();
            legacyMembersSnap.forEach((doc) => processDoc(doc, DEFAULT_CHURCH_ID));
        }
        for (const cDoc of activeChurches) {
            const membersSnap = await cDoc.ref.collection('members').get();
            membersSnap.forEach((doc) => processDoc(doc, cDoc.id));
        }
        if (baptisms.length === 0) {
            console.log('📆 No baptism anniversaries celebrating today.');
            console.log('No baptism anniversaries celebrating today.');
            return;
        }
        const greetingTemplate = settings?.baptismNotif?.greeting || 'Happy Baptism Anniversary! May you continue to grow in faith and walk in His light. 🙏🕊️';
        const dateStr = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
        // Send push notifications
        const snapshot = await db.collection('users').get();
        const userMap = new Map(); // name/phone -> fcmToken
        snapshot.forEach((doc) => {
            const data = doc.data();
            if (data.fcmToken) {
                if (data.name)
                    userMap.set(data.name.toLowerCase(), data.fcmToken);
                if (data.phone)
                    userMap.set(data.phone.slice(-10), data.fcmToken);
            }
        });
        for (const member of baptisms) {
            const personalGreeting = `Dear ${member.name}, ${greetingTemplate}`;
            // Save to broadcasts (targeted to this member only)
            const targetChurchId = member.churchId || DEFAULT_CHURCH_ID;
            const docRef = await db.collection('churches').doc(targetChurchId).collection('broadcasts').add({
                title: `🕊️ Happy Baptism Anniversary, ${member.name}!`,
                content: personalGreeting,
                date: dateStr,
                type: 'baptism',
                targetPhone: member.phone || '',
                silent: true,
                createdAt: FieldValue.serverTimestamp()
            });
            // Target individual user token if matches
            const token = userMap.get(member.name.toLowerCase()) || (member.phone ? userMap.get(member.phone.slice(-10)) : null);
            if (token) {
                const message = {
                    notification: {
                        title: `🕊️ Happy Baptism Anniversary, ${member.name}!`,
                        body: greetingTemplate
                    },
                    data: {
                        type: 'baptism',
                        id: docRef.id
                    },
                    android: {
                        priority: 'high',
                        notification: {
                            sound: 'default',
                            priority: 'max',
                            channelId: 'church_alerts'
                        }
                    },
                    apns: {
                        headers: {
                            'apns-priority': '10'
                        },
                        payload: {
                            aps: {
                                sound: 'default',
                                badge: 1
                            }
                        }
                    },
                    token: token
                };
                await getMsg().send(message);
                console.log(`✅ Individual Baptism FCM sent to ${member.name}`);
            }
            // Automatically send WhatsApp message
            if (member.phone) {
                try {
                    if (member.churchId === DEFAULT_CHURCH_ID || enabledChurchIds.has(member.churchId)) {
                        const tpl = churchTemplates.get(member.churchId) || {};
                        let msg = tpl.message || greetingTemplate;
                        let firstWord = member.name.split(' ')[0];
                        let formattedMsg = msg.includes(firstWord) || msg.toLowerCase().includes('dear ')
                            ? msg
                            : `Dear ${firstWord}, ${msg}`;
                        const verseStr = tpl.verseText ? `"${tpl.verseText}" — ${tpl.verseRef}` : '';
                        let imageUrl = tpl.imageUrl;
                        if (!imageUrl) {
                            const color = tpl.themeColor || '#3b82f6'; // Default blue
                            const { generateCelebrationImage } = await import('./imageGenerator.js');
                            const pngBuffer = await generateCelebrationImage({
                                themeColor: color,
                                type: 'baptism',
                                name: member.name,
                                message: formattedMsg,
                                churchName: tpl.actualChurchName || tpl.churchName
                            });
                            const fileName = `automated_wishes/${member.churchId}/baptism_${Date.now()}.png`;
                            const file = getStorage().bucket().file(fileName);
                            const downloadToken = randomUUID();
                            try {
                                await file.save(pngBuffer, {
                                    contentType: 'image/png',
                                    metadata: { metadata: { firebaseStorageDownloadTokens: downloadToken } }
                                });
                                imageUrl = `https://firebasestorage.googleapis.com/v0/b/${file.bucket.name}/o/${encodeURIComponent(file.name)}?alt=media&token=${downloadToken}`;
                            }
                            catch (uploadErr) {
                                console.warn('⚠️ Local upload failed, using fallback image for WhatsApp testing');
                                imageUrl = 'https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=800&q=80';
                            }
                        }
                        await sendWhatsAppTemplateInternal(member.churchId, member.phone, 'birthday_card', 'en', imageUrl, 'Automated Baptism Wish', [formattedMsg, verseStr]);
                        console.log(`✅ WhatsApp Baptism message sent to ${member.name}`);
                    }
                }
                catch (waErr) {
                    console.error(`❌ Failed to send WhatsApp Baptism message to ${member.name}:`, waErr);
                }
            }
        }
        res.status(200).send(`Baptism automation completed. Processed ${baptisms.length} members.`);
    }
    catch (error) {
        console.error('Error in automatedDailyBaptisms:', error);
        res.status(500).send('Error executing baptism automation.');
    }
});
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
/**
 * 📣 ON BROADCAST CREATED TRIGGER (Gen 2)
 * Automatically sends push notifications when a new broadcast is added to Firestore (e.g. Emergency Meeting or custom admin updates)
 */
export const processBroadcastPushNotifications = functionsCompat
    .region('us-central1')
    .firestore
    .document('churches/{churchId}/broadcasts/{messageId}')
    .onCreate(async (snapshot, context) => {
    if (!snapshot) {
        console.log('No data associated with the event');
        return;
    }
    const data = snapshot.data();
    if (!data)
        return;
    // Skip if silent/already handled by scheduler
    if (data.silent === true) {
        console.log(`🛑 Skipping broadcast push for silent document: ${context.params.messageId}`);
        return;
    }
    const title = data.title || 'Church Update';
    const body = data.content || '';
    const type = data.type || 'general';
    console.log(`🔔 onBroadcastCreatedV2 fired for: [${title}] type: [${type}]`);
    try {
        const db = getDb();
        let query = db.collection('users');
        const churchId = context.params.churchId;
        if (churchId && !(await isChurchActive(db, churchId))) {
            return;
        }
        if (churchId) {
            query = query.where('primaryChurchId', '==', churchId);
        }
        // Filter by target phone number if provided (for individual greetings)
        if (data.targetPhone) {
            // We do NOT use query.where() here because if the DB stores +91... it will fail the lexicographical >= check
            // We will rely on the in-memory .includes() check below instead.
        }
        const isTargetedToAdmin = data.type === 'baptism_request_admin' || data.type === 'prayer_request_admin' || data.targetRole === 'admin';
        const isTargetedToMember = data.type === 'baptism_request_member' || Boolean(data.targetMemberId) || Boolean(data.targetPhone);
        const isTargeted = isTargetedToAdmin || isTargetedToMember;
        const phonesMatch = (target, userPhone) => {
            if (!target || !userPhone)
                return false;
            const rawTarget = String(target).replace(/\D/g, '');
            const rawUser = String(userPhone).replace(/\D/g, '');
            if (rawTarget.length < 6 || rawUser.length < 6)
                return false;
            const last10Target = rawTarget.slice(-10);
            const last10User = rawUser.slice(-10);
            return last10Target === last10User || rawUser.endsWith(last10Target) || rawTarget.endsWith(last10User);
        };
        const snapshotUsers = await query.get();
        const tokenSet = new Set();
        snapshotUsers.forEach((doc) => {
            const uData = doc.data();
            if (!uData.fcmToken)
                return;
            const uRole = String(uData.userType || uData.role || '').toLowerCase();
            const isAdminUser = uRole.includes('admin') || uRole.includes('pastor') || uRole.includes('super');
            const userPhone = uData.phone || uData.phoneNumber || uData.mobile || '';
            if (isTargetedToAdmin) {
                if (!isAdminUser)
                    return;
                if (data.targetPhone && !phonesMatch(data.targetPhone, userPhone))
                    return;
                tokenSet.add(uData.fcmToken);
                return;
            }
            if (isTargetedToMember) {
                let matched = false;
                if (data.targetMemberId && (uData.memberId === data.targetMemberId || doc.id === data.targetMemberId)) {
                    matched = true;
                }
                if (data.targetPhone && phonesMatch(data.targetPhone, userPhone)) {
                    matched = true;
                }
                if (matched) {
                    tokenSet.add(uData.fcmToken);
                }
                return;
            }
            tokenSet.add(uData.fcmToken);
        });
        // Also gather tokens from churches/{churchId}/members
        if (churchId) {
            try {
                const memSnap = await db.collection('churches').doc(churchId).collection('members').get();
                memSnap.forEach((doc) => {
                    const mData = doc.data();
                    if (!mData.fcmToken)
                        return;
                    const mRole = String(mData.userType || mData.role || '').toLowerCase();
                    const isMemAdmin = mRole.includes('admin') || mRole.includes('pastor') || mRole.includes('super');
                    const memPhone = mData.phone || mData.mobile || mData.phoneNumber || '';
                    if (isTargetedToAdmin) {
                        if (!isMemAdmin)
                            return;
                        if (data.targetPhone && !phonesMatch(data.targetPhone, memPhone))
                            return;
                        tokenSet.add(mData.fcmToken);
                        return;
                    }
                    if (isTargetedToMember) {
                        let matched = false;
                        if (data.targetMemberId && (doc.id === data.targetMemberId || mData.memberId === data.targetMemberId)) {
                            matched = true;
                        }
                        if (data.targetPhone && phonesMatch(data.targetPhone, memPhone)) {
                            matched = true;
                        }
                        if (matched) {
                            tokenSet.add(mData.fcmToken);
                        }
                        return;
                    }
                    tokenSet.add(mData.fcmToken);
                });
            }
            catch (memErr) {
                console.warn('Could not read church members for broadcast tokens:', memErr);
            }
        }
        const plainBody = stripHtml(body);
        const targetQuizId = data.quizId || data.relatedId || (data.type === 'quiz' ? data.id : undefined);
        const notificationData = {
            type,
            id: String(targetQuizId || context.params.messageId),
            ...(targetQuizId ? { quizId: String(targetQuizId) } : {}),
            ...(data.screen ? { screen: String(data.screen) } : {}),
            ...(churchId ? { churchId: String(churchId) } : {}),
            click_action: 'FLUTTER_NOTIFICATION_CLICK',
        };
        // 1. Broadcast to church topic church_{churchId} if churchId is present and not phone-targeted
        let topicDelivered = false;
        if (churchId && !isTargeted) {
            try {
                await getMsg().send({
                    notification: {
                        title,
                        body: plainBody.length > 200 ? plainBody.substring(0, 197) + '...' : plainBody,
                    },
                    data: notificationData,
                    topic: `church_${churchId}`,
                    android: {
                        priority: 'high',
                        notification: {
                            sound: 'default',
                            priority: 'max',
                            channelId: 'church_alerts',
                        },
                    },
                    apns: {
                        headers: {
                            'apns-priority': '10',
                        },
                        payload: {
                            aps: {
                                sound: 'default',
                                badge: 1,
                            },
                        },
                    },
                });
                topicDelivered = true;
                console.log(`✅ Broadcast push delivered to topic church_${churchId}`);
            }
            catch (topicErr) {
                console.warn(`⚠️ Topic broadcast push warning:`, topicErr);
            }
        }
        // 2. Multicast to individual registered devices ONLY IF phone-targeted OR topic send was not used
        const tokens = Array.from(tokenSet);
        if (tokens.length > 0 && (!topicDelivered || isTargeted)) {
            const message = {
                notification: {
                    title,
                    body: plainBody.length > 200 ? plainBody.substring(0, 197) + '...' : plainBody
                },
                data: notificationData,
                android: {
                    priority: 'high',
                    notification: {
                        sound: 'default',
                        priority: 'max',
                        channelId: 'church_alerts'
                    }
                },
                apns: {
                    headers: {
                        'apns-priority': '10'
                    },
                    payload: {
                        aps: {
                            sound: 'default',
                            badge: 1
                        }
                    }
                },
                tokens: tokens
            };
            const response = await getMsg().sendEachForMulticast(message);
            console.log(`✅ Broadcast push delivered: ${response.successCount} success, ${response.failureCount} failed.`);
        }
    }
    catch (error) {
        console.error('Error sending broadcast push:', error);
    }
});
/**
 * Helper to fetch a URL using global fetch (Node 18+)
 */
async function fetchPage(url) {
    const res = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
        }
    });
    return res.text();
}
/**
 * ⏰ YOUTUBE LIVE CHECK SCHEDULER
 * Runs every 15 minutes to check if YouTube channel is live
 */
export const checkYouTubeLive = onSchedule({ schedule: '*/15 * * * *', maxInstances: 3 }, async (event) => {
    try {
        const db = getDb();
        if (!(await isChurchActive(db, DEFAULT_CHURCH_ID))) {
            return;
        }
        console.log('⏰ Checking YouTube Live status...');
        const url = 'https://www.youtube.com/@Brothersinchristfellowship/live';
        const html = await fetchPage(url).catch(() => '');
        // Check if the stream is live
        const isLive = html.includes('"isLive":true') || html.includes('LIVE_STREAM') || html.includes('"style":"LIVE"');
        // Try to find the videoId
        let videoId;
        const match = html.match(/"liveStreamability".*?"videoId":"([^"]+)"/) || html.match(/"videoRenderer".*?"videoId":"([^"]+)"/);
        if (match && match[1]) {
            videoId = match[1];
        }
        const liveUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;
        const liveRef = db.collection('churches').doc(DEFAULT_CHURCH_ID).collection('settings').doc('youtube_live');
        const liveSnap = await liveRef.get();
        const prevState = liveSnap.exists ? liveSnap.data() : { isLive: false };
        // Save new state only when status/stream metadata actually changed
        const nextVideoId = videoId || '';
        const stateChanged = !liveSnap.exists ||
            Boolean(prevState?.isLive) !== isLive ||
            String(prevState?.videoId || '') !== nextVideoId ||
            String(prevState?.url || '') !== liveUrl;
        if (stateChanged) {
            await liveRef.set({
                isLive,
                url: liveUrl,
                videoId: nextVideoId,
                lastChecked: FieldValue.serverTimestamp()
            }, { merge: true });
        }
        // State transition: was offline, now live!
        if (isLive && !prevState?.isLive) {
            console.log('🚨 YouTube Live Stream detected! Sending notifications...');
            // 1. Add to broadcasts
            const dateStr = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
            const docRef = await db.collection('churches').doc(DEFAULT_CHURCH_ID).collection('broadcasts').add({
                title: '🎥 YouTube Live Stream Started!',
                content: 'Brothers in Christ Fellowship is now LIVE on YouTube. Click to join the stream and worship with us! 🎥🙏',
                date: dateStr,
                type: 'youtube_live',
                url: liveUrl,
                silent: true, // skip standard Gen1 trigger so we can send customized push
                createdAt: FieldValue.serverTimestamp()
            });
            // 2. Fetch all user tokens
            const snapshotUsers = await db.collection('users').get();
            const tokenSet = new Set();
            snapshotUsers.forEach((doc) => {
                const uData = doc.data();
                if (uData.fcmToken)
                    tokenSet.add(uData.fcmToken);
            });
            const tokens = Array.from(tokenSet);
            if (tokens.length > 0) {
                const message = {
                    notification: {
                        title: '🚨 We are Live on YouTube!',
                        body: 'Join the Brothers in Christ Fellowship live stream now! 🎥🙏'
                    },
                    data: {
                        type: 'youtube_live',
                        url: liveUrl,
                        id: docRef.id
                    },
                    android: {
                        priority: 'high',
                        notification: {
                            sound: 'default',
                            priority: 'max',
                            channelId: 'church_alerts'
                        }
                    },
                    apns: {
                        headers: {
                            'apns-priority': '10'
                        },
                        payload: {
                            aps: {
                                sound: 'default',
                                badge: 1
                            }
                        }
                    },
                    tokens: tokens
                };
                const response = await getMsg().sendEachForMulticast(message);
                console.log(`✅ YouTube Live push delivered: ${response.successCount} success, ${response.failureCount} failed.`);
            }
        }
    }
    catch (error) {
        console.error('Error in checkYouTubeLive scheduler:', error);
    }
});
export * from './payments.js';
export * from './checkPaymentStatus.js';
export * from './notifications.js';
export { createRazorpayOrderV4, razorpayWebhookV1, createRazorpayDonationOrderV6, verifyRazorpayDonationV6, verifyRazorpaySubscriptionV3, createChurchMatrimonyOrder, verifyChurchMatrimonySubscription, } from './razorpay.js';
export * from './subscriptionCron.js';
export * from './verseBackgrounds.js';
export * from './vouchers.js';
export * from './rosterNotifications.js';
export * from './chatNotifications.js';
export * from './memberLocations.js';
export { startMatrimonyRegistration, saveMatrimonyDraft, submitMatrimonyProfile, resetMatrimonyProfile, deactivateMyMatrimonyAccount, deleteMyMatrimonyAccount, getMatrimonyStatus, uploadMatrimonyPhoto, } from './matrimony/registration.js';
export { getMatrimonyAdminDashboard, getMatrimonyPendingProfiles, getMatrimonyAdminProfileDetail, approveMatrimonyProfile, rejectMatrimonyProfile, requestMatrimonyCorrection, suspendMatrimonyProfile, removeMatrimonyProfileForAbuse, deleteMatrimonyProfile, inactivateMatrimonyProfile, activateMatrimonyProfile, resolveMatrimonyReport, } from './matrimony/admin.js';
export { onMatrimonyProfileDeleted, onMatrimonyAdminProfileDeleted, } from './matrimony/triggers.js';
export { getMatrimonyMatches, getMatrimonyHomeSummary, toggleMatrimonyShortlist, recordMatrimonyProfileView, dismissMatrimonyMatch, restoreMatrimonyMatches, getMatrimonyHiddenProfiles, sendMatrimonyInterest, unlockMatrimonyContact, getMatrimonyInterestsHub, respondMatrimonyInterest, reportMatrimonyProfile, requestMatrimonyPhotoAccess, getMatrimonyPhotoRequests, respondMatrimonyPhotoRequest, getMatrimonyNotificationsFeed, manageMatrimonyNotification, getMatrimonyCandidatePhotos, searchMatrimonyById, } from './matrimony/matches.js';
export { sendDailyMatrimonyMatchNotifications, sendWeeklyMatrimonyDigestNotifications, } from './matrimony/digests.js';
export { ensureMatrimonyChatRoom, getMatrimonyChatContacts, notifyMatrimonyChatMessage, sendMatrimonyMessage, } from './matrimony/chat.js';
export { getMatrimonyPlans, getMemberEntitlements, createMatrimonyUpgradeOrder, verifyMatrimonyUpgradePayment, expireMatrimonySubscriptions, } from './matrimony/membership.js';
export { adminGetMatrimonyPlansAndSubs, adminUpsertMatrimonyPlan, adminGrantComplimentarySubscription, } from './matrimony/adminPlans.js';
export { seedMatrimonyTestUsers, deleteMatrimonyTestUsers, } from './matrimony/testSeed.js';
//# sourceMappingURL=index.js.map