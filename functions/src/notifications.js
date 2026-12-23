import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onRequest } from 'firebase-functions/v2/https';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getActiveChurches, isChurchActive } from './utils/subscriptionGuard.js';
/**
 * 🔔 SEND MEETING NOTIFICATION
 * Triggered when a new online meeting is scheduled in Firestore.
 * Sends a notification to the church's topic with strict atomic deduplication to prevent 5x duplicates.
 */
export const pushMeetingLive = onDocumentCreated('churches/{churchId}/online_meetings/{meetingId}', async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const meetingId = event.params.meetingId;
    const churchId = event.params.churchId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const meetingRef = snap.ref;
    // 1. ATOMIC DEDUPLICATION: Run transaction to ensure notification is sent EXACTLY ONCE
    let shouldSend = false;
    try {
        shouldSend = await db.runTransaction(async (transaction) => {
            const freshDoc = await transaction.get(meetingRef);
            if (!freshDoc.exists)
                return false;
            const data = freshDoc.data();
            if (data?.notificationSent === true) {
                return false;
            }
            transaction.update(meetingRef, {
                notificationSent: true,
                notificationSentAt: FieldValue.serverTimestamp(),
            });
            return true;
        });
    }
    catch (txErr) {
        console.warn('Transaction error checking notificationSent:', txErr);
        // If transaction fails (e.g. concurrent race), check in-memory data
        if (snap.data()?.notificationSent === true) {
            return;
        }
        shouldSend = true;
    }
    if (!shouldSend) {
        console.log(`🛑 Skipping duplicate meeting push notification for: ${meetingId}`);
        return;
    }
    const meeting = snap.data();
    // Format the start time
    let timeString = '';
    try {
        if (meeting.startTime?.toDate) {
            const startDate = meeting.startTime.toDate();
            timeString = startDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
        }
    }
    catch (_) { }
    const timeNotice = timeString ? ` for today at ${timeString}` : '';
    const payload = {
        notification: {
            title: `📅 New Online Meeting`,
            body: `${meeting.title || 'An online meeting'} has been scheduled${timeNotice}. Tap to join!`,
        },
        data: {
            type: 'online_meeting',
            meetingId: meetingId,
            churchId: churchId,
            provider: meeting.provider || '',
            url: meeting.meetingLink || meeting.meetingUrl || meeting.url || '',
            password: meeting.password || '',
        },
        topic: `church_${churchId}`,
    };
    try {
        const response = await getMessaging().send(payload);
        console.log('Successfully sent meeting creation notification:', response);
    }
    catch (error) {
        console.error('Error sending meeting notification:', error);
    }
});
/**
 * 🙏 MANDATORY NOTIFICATION: ADMIN NOTIFIED OF EVERY PRAYER REQUEST
 * Triggered automatically whenever a member submits a prayer request in Firestore.
 * Always notifies church admins (public or private), clearly showing which specific member submitted it.
 */
export const onPrayerRequestCreatedAdmin = onDocumentCreated('churches/{churchId}/prayerRequests/{prayerId}', async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const prayer = snap.data();
    const churchId = event.params.churchId;
    const prayerId = event.params.prayerId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const messaging = getMessaging();
    // 1. Identify the specific submitting member's name
    let memberName = (prayer.name || prayer.memberName || prayer.authorName || '').trim();
    if (!memberName || memberName.toLowerCase() === 'faithful member' || memberName.toLowerCase() === 'church member') {
        const memberId = prayer.uid || prayer.authorId || prayer.contactId;
        if (memberId) {
            try {
                const mSnap = await db.collection('churches').doc(churchId).collection('members').doc(memberId).get();
                if (mSnap.exists && mSnap.data()?.name) {
                    memberName = mSnap.data().name;
                }
                else {
                    const uSnap = await db.collection('users').doc(memberId).get();
                    if (uSnap.exists && (uSnap.data()?.name || uSnap.data()?.displayName)) {
                        memberName = uSnap.data().name || uSnap.data().displayName;
                    }
                }
            }
            catch (err) {
                console.warn('Could not resolve member name from Firestore:', err);
            }
        }
    }
    if (!memberName) {
        memberName = 'A Church Member';
    }
    // 2. Extract request excerpt
    const rawText = (prayer.request || prayer.text || prayer.requestEn || '').trim();
    const excerpt = rawText.length > 80 ? `${rawText.substring(0, 80)}...` : rawText;
    // 3. Formulate clear notification title and body identifying member and request
    const title = `🙏 New Prayer Request: ${memberName}`;
    const body = excerpt
        ? `${memberName} submitted a prayer request: "${excerpt}"`
        : `${memberName} has submitted a new prayer request. Please review in the Admin Dashboard.`;
    // 4. Collect FCM tokens across all church admins (supports fcmToken, fcmTokens[], users/{uid}, and phone-migrated docs)
    const adminTokens = [];
    const adminUids = [];
    const addAdminToken = (tk) => {
        if (typeof tk === 'string' && tk.trim().length > 10 && !adminTokens.includes(tk.trim())) {
            adminTokens.push(tk.trim());
        }
    };
    try {
        const membersSnap = await db.collection('churches').doc(churchId).collection('members').get();
        membersSnap.forEach(doc => {
            const m = doc.data();
            const role = String(m.userType || m.role || '').toLowerCase();
            const isAdmin = role.includes('admin') || role.includes('pastor') || role.includes('super') || Boolean(m.isAdmin) || Boolean(m.isSuperAdmin);
            if (isAdmin) {
                adminUids.push(doc.id);
                addAdminToken(m.fcmToken);
                if (Array.isArray(m.fcmTokens))
                    m.fcmTokens.forEach(addAdminToken);
            }
        });
        // Also check church doc for direct admin/pastor UIDs
        const churchDoc = await db.collection('churches').doc(churchId).get();
        if (churchDoc.exists) {
            const cData = churchDoc.data();
            const ownerUids = [cData?.adminUid, cData?.createdBy, cData?.pastorUid, cData?.ownerUid].filter(Boolean);
            for (const uid of ownerUids) {
                if (!adminUids.includes(uid)) {
                    adminUids.push(uid);
                }
            }
        }
        // Check users collection for any admin tokens not captured
        for (const uid of adminUids) {
            try {
                const uSnap = await db.collection('users').doc(uid).get();
                const uData = uSnap.data();
                if (uData) {
                    addAdminToken(uData.fcmToken);
                    if (Array.isArray(uData.fcmTokens))
                        uData.fcmTokens.forEach(addAdminToken);
                }
            }
            catch (e) { }
        }
    }
    catch (lookupErr) {
        console.error('Error fetching admin tokens for prayer request notification:', lookupErr);
    }
    const notificationData = {
        type: 'prayer_request_admin',
        churchId: churchId,
        prayerId: prayerId,
        relatedId: prayerId,
        id: prayerId,
        memberName: memberName,
        screen: 'AdminRoot',
        targetTab: 'Prayers',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    // 5. Direct multicast push to admin devices
    const uniqueTokens = Array.from(new Set(adminTokens));
    if (uniqueTokens.length > 0) {
        try {
            const sendRes = await sendHighPriorityPush(messaging, uniqueTokens, title, body, notificationData, 'church_alerts');
            console.log(`✅ Sent prayer request notification to ${sendRes.successCount} admin devices (${sendRes.failureCount} failed).`);
        }
        catch (pushErr) {
            console.error('Error sending multicast prayer admin notification:', pushErr);
        }
    }
    // 6. Broadcast to church admin topic church_{churchId}_admin
    try {
        await messaging.send({
            notification: { title, body },
            data: notificationData,
            topic: `church_${churchId}_admin`,
        });
        console.log(`✅ Broadcasted prayer request notification to topic: church_${churchId}_admin`);
    }
    catch (topicErr) {
        console.error('Error sending to church admin topic:', topicErr);
    }
    // 7. Write in-app notification record to churches/{churchId}/notifications (strictly scoped to Admin View)
    try {
        await db.collection('churches').doc(churchId).collection('notifications').doc(`prayer_admin_${prayerId}`).set({
            id: `prayer_admin_${prayerId}`,
            type: 'prayer_request_admin',
            targetRole: 'admin',
            title,
            body,
            content: body,
            memberName: memberName,
            prayerId: prayerId,
            relatedId: prayerId,
            requestExcerpt: excerpt,
            category: prayer.category || '',
            isPublic: prayer.isPublic ?? false,
            read: false,
            createdAt: FieldValue.serverTimestamp(),
        }, { merge: true });
    }
    catch (dbErr) {
        console.error('Error writing in-app notification document:', dbErr);
    }
    // 8. If an Admin directly published a public prayer request on creation, also notify church members
    if (prayer.isPublic === true && prayer.isAnswered === true) {
        await deliverPublicPrayerWallNotification(db, messaging, churchId, prayerId, { ...prayer, name: memberName });
    }
});
async function deliverPublicPrayerWallNotification(db, messaging, churchId, prayerId, prayerData) {
    const requesterName = String(prayerData?.name || prayerData?.memberName || prayerData?.authorName || 'A Church Member').trim();
    const rawText = String(prayerData?.request || prayerData?.text || prayerData?.requestEn || '').trim();
    const excerpt = rawText.length > 90 ? `${rawText.substring(0, 87)}...` : rawText;
    const title = `🙏 Church Prayer Wall: ${requesterName}`;
    const body = excerpt
        ? `Please join in prayer for ${requesterName}: "${excerpt}"`
        : `Please join the church family in prayer for ${requesterName}.`;
    const requesterId = String(prayerData?.uid || prayerData?.authorId || prayerData?.contactId || '').trim();
    const requesterPhone = normalizeLast10(prayerData?.phone || '');
    // Collect church members' FCM tokens in bulk (excluding the requester)
    const tokenSet = new Set();
    try {
        const [membersSnap, usersSnap] = await Promise.all([
            db.collection('churches').doc(churchId).collection('members').get(),
            db.collection('users').where('primaryChurchId', '==', churchId).get(),
        ]);
        const addFromDoc = (docSnap) => {
            const d = docSnap.data() || {};
            const docId = String(docSnap.id || '').trim();
            const dUid = String(d.uid || '').trim();
            const dPhone = normalizeLast10(d.phone || d.mobile || d.phoneNumber || '');
            const isRequester = (requesterId && (docId === requesterId || dUid === requesterId)) ||
                (requesterPhone && dPhone && dPhone === requesterPhone);
            if (isRequester)
                return;
            if (typeof d.fcmToken === 'string' && d.fcmToken.trim().length > 10)
                tokenSet.add(d.fcmToken.trim());
            if (Array.isArray(d.fcmTokens)) {
                d.fcmTokens.forEach((tk) => {
                    if (typeof tk === 'string' && tk.trim().length > 10)
                        tokenSet.add(tk.trim());
                });
            }
        };
        membersSnap.forEach(addFromDoc);
        usersSnap.forEach(addFromDoc);
    }
    catch (err) {
        console.warn('Error collecting member tokens for Church Prayer Wall:', err);
    }
    const notifData = {
        type: 'prayer_request_public',
        churchId: String(churchId),
        prayerId: String(prayerId),
        relatedId: String(prayerId),
        id: `prayer_public_${prayerId}`,
        memberName: requesterName,
        screen: 'PrayerWall',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    try {
        await db.collection('churches').doc(churchId).collection('notifications').doc(`prayer_public_${prayerId}`).set({
            id: `prayer_public_${prayerId}`,
            type: 'prayer_request_public',
            title,
            body,
            content: body,
            prayerId: String(prayerId),
            relatedId: String(prayerId),
            memberName: requesterName,
            category: prayerData?.category || '',
            isPublic: true,
            read: false,
            createdAt: FieldValue.serverTimestamp(),
        }, { merge: true });
    }
    catch (dbErr) {
        console.error('Error writing Church Prayer Wall in-app notification:', dbErr);
    }
    const tokens = Array.from(tokenSet);
    if (tokens.length > 0) {
        await sendHighPriorityPush(messaging, tokens, title, body, notifData, 'church_alerts');
    }
    else {
        try {
            await messaging.send({
                notification: { title, body },
                data: notifData,
                topic: `church_${churchId}`,
                android: { priority: 'high', notification: { sound: 'default', channelId: 'church_alerts' } },
                apns: { payload: { aps: { sound: 'default', badge: 1 } } },
            });
        }
        catch (error) {
            console.error('Error sending prayer community topic notification:', error);
        }
    }
}
/**
 * 🙏 NOTIFY COMMUNITY OF APPROVED PUBLIC PRAYER OR REQUESTER OF PRIVATE ANSWER
 */
export const pushPrayerRequestApproved = onDocumentUpdated('churches/{churchId}/prayerRequests/{prayerId}', async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const before = snap.before.data();
    const after = snap.after.data();
    const churchId = event.params.churchId;
    const prayerId = event.params.prayerId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const messaging = getMessaging();
    if (!before.isAnswered && after.isAnswered && after.isPublic) {
        await deliverPublicPrayerWallNotification(db, messaging, churchId, prayerId, after);
    }
    else if (!before.isAnswered && after.isAnswered && !after.isPublic) {
        // Private prayer request marked prayed/answered -> notify ONLY the requester
        const requesterId = String(after.uid || after.contactId || after.authorId || '').trim();
        const requesterPhone = String(after.phone || '').trim();
        if (!requesterId && !requesterPhone)
            return;
        try {
            const resolved = await resolveMemberPushTargets(db, churchId, requesterId, requesterPhone);
            const title = '🙏 Prayer Request Update';
            const body = 'Our pastoral team has prayed for your confidential prayer request.';
            const notifId = `prayer_answered_${prayerId}`;
            await Promise.allSettled(resolved.memberDocIds.map((docId) => db.collection('churches').doc(churchId).collection('members').doc(docId).collection('notifications').doc(notifId).set({
                id: notifId,
                type: 'prayer_request_member',
                title,
                body,
                content: body,
                prayerId: String(prayerId),
                relatedId: String(prayerId),
                targetMemberId: docId,
                recipientId: docId,
                targetPhone: requesterPhone,
                read: false,
                createdAt: FieldValue.serverTimestamp(),
            }, { merge: true })));
            if (resolved.tokens.length > 0) {
                await sendHighPriorityPush(messaging, resolved.tokens, title, body, {
                    type: 'prayer_request_member',
                    churchId: String(churchId),
                    prayerId: String(prayerId),
                    relatedId: String(prayerId),
                    id: notifId,
                    screen: 'PrayerWall',
                }, 'church_alerts');
            }
        }
        catch (err) {
            console.error('Error sending private prayer update notification:', err);
        }
    }
});
/**
 * ⏱ CHECK ONLINE MEETINGS (CRON JOB)
 * Cron Job: Runs every 5 minutes to check if any online meeting is starting now (or within 5 minutes)
 */
export const monitorMeetingLive = onSchedule({ schedule: '*/5 * * * *', maxInstances: 3 }, async (event) => {
    const db = getFirestore();
    const now = new Date();
    const fiveMinsAgo = new Date(now.getTime() - 5 * 60 * 1000);
    try {
        const activeChurches = await getActiveChurches(db);
        for (const churchDoc of activeChurches) {
            const churchId = churchDoc.id;
            // Query meetings that are scheduled or live
            const meetingsSnapshot = await churchDoc.ref.collection('online_meetings')
                .where('status', 'in', ['scheduled', 'live'])
                .get();
            for (const meetingDoc of meetingsSnapshot.docs) {
                const meeting = meetingDoc.data();
                if (!meeting.startTime)
                    continue;
                const startTime = meeting.startTime.toDate();
                const updates = {};
                // 1. Check for "Live" notification
                if (startTime <= now && !meeting.liveNotified) {
                    const payload = {
                        notification: {
                            title: `🔴 Live Meeting Now`,
                            body: `${meeting.title} is now live.`,
                        },
                        data: {
                            type: 'online_meeting',
                            meetingId: meetingDoc.id,
                            churchId: churchId,
                            provider: meeting.provider || '',
                            url: meeting.meetingLink || meeting.meetingUrl || meeting.url || '',
                        },
                        topic: `church_${churchId}`,
                    };
                    await getMessaging().send(payload).catch(e => console.error('Error sending Live notification', e));
                    updates.liveNotified = true;
                    if (meeting.status !== 'live')
                        updates.status = 'live';
                }
                // 2. Check for "Reminder" notification (5 mins after start)
                if (startTime <= fiveMinsAgo && !meeting.reminderNotified) {
                    const payload = {
                        notification: {
                            title: `🔔 Meeting Reminder`,
                            body: `${meeting.title} is still live. Join now to participate.`,
                        },
                        data: {
                            type: 'online_meeting',
                            meetingId: meetingDoc.id,
                            churchId: churchId,
                            provider: meeting.provider || '',
                            url: meeting.meetingLink || meeting.meetingUrl || meeting.url || '',
                        },
                        topic: `church_${churchId}`,
                    };
                    await getMessaging().send(payload).catch(e => console.error('Error sending Reminder notification', e));
                    updates.reminderNotified = true;
                }
                // Apply updates if any notifications were sent
                if (Object.keys(updates).length > 0) {
                    await meetingDoc.ref.update(updates);
                }
            }
            // ─── 3. Check Scheduled Bible Quizzes (Release & Broadcast at exact scheduled time) ───
            if (churchId && churchId !== 'global') {
                try {
                    const quizzesSnapshot = await churchDoc.ref.collection('bibleQuizzes')
                        .where('status', '==', 'scheduled')
                        .get();
                    const nowStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); // YYYY-MM-DD
                    const nowTime = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }); // HH:MM
                    for (const quizDoc of quizzesSnapshot.docs) {
                        const quiz = quizDoc.data();
                        if (quiz.scheduledNotified)
                            continue;
                        const qDate = quiz.scheduledDate || '';
                        const qTime = quiz.scheduledTime || '00:00';
                        // Check if scheduled time has arrived or passed
                        if (qDate && (qDate < nowStr || (qDate === nowStr && qTime <= nowTime))) {
                            const quizTitle = quiz.title || 'Bible Quiz';
                            const pushTitle = `📖 Bible Quiz is Now Live: ${quizTitle}`;
                            const pushBody = `The scheduled Bible quiz is now unlocked and available to play! Tap to test your knowledge.`;
                            const payload = {
                                notification: { title: pushTitle, body: pushBody },
                                data: {
                                    type: 'quiz',
                                    quizId: quizDoc.id,
                                    id: quizDoc.id,
                                    relatedId: quizDoc.id,
                                    screen: 'BibleQuizDetail',
                                    churchId: churchId,
                                },
                                topic: `church_${churchId}`,
                            };
                            await getMessaging().send(payload).catch((e) => console.error('Error sending Quiz Live notification', e));
                            // Record in broadcasts so members see in Updates
                            await churchDoc.ref.collection('broadcasts').add({
                                title: pushTitle,
                                content: pushBody,
                                type: 'quiz',
                                id: quizDoc.id,
                                quizId: quizDoc.id,
                                relatedId: quizDoc.id,
                                screen: 'BibleQuizDetail',
                                churchId: churchId,
                                silent: true,
                                createdAt: FieldValue.serverTimestamp(),
                            }).catch(() => { });
                            // Record in notifications
                            await churchDoc.ref.collection('notifications').add({
                                title: pushTitle,
                                body: pushBody,
                                type: 'quiz',
                                id: quizDoc.id,
                                quizId: quizDoc.id,
                                relatedId: quizDoc.id,
                                screen: 'BibleQuizDetail',
                                churchId: churchId,
                                read: false,
                                createdAt: FieldValue.serverTimestamp(),
                            }).catch(() => { });
                            // Mark quiz as published and notified
                            await quizDoc.ref.update({
                                status: 'published',
                                scheduledNotified: true,
                                updatedAt: FieldValue.serverTimestamp(),
                            }).catch(() => { });
                        }
                    }
                }
                catch (quizErr) {
                    console.error(`Error checking scheduled quizzes for church ${churchId}:`, quizErr);
                }
            }
        }
    }
    catch (error) {
        console.error('Error in checkOnlineMeetings cron job:', error);
    }
});
/**
 * 🏛️ NOTIFY SUPER ADMINS OF NEW CHURCH REGISTRATION
 * Triggered automatically when a new church document is created in Firestore.
 */
export const pushNewChurchRegistered = onDocumentCreated('churches/{churchId}', async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const church = snap.data();
    const churchId = event.params.churchId;
    const churchName = church.name || 'A New Church';
    const regDate = church.createdAt?.toDate ? church.createdAt.toDate() : new Date();
    const dateFormatted = regDate.toLocaleDateString('en-US', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
    });
    const timeFormatted = regDate.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
        timeZone: 'Asia/Kolkata',
    });
    const dateTimeStr = `${dateFormatted} at ${timeFormatted}`;
    const title = '🏛️ New Church Registered';
    const pastorInfo = church.pastorName || church.adminName ? ` (Pastor: ${church.pastorName || church.adminName})` : '';
    const body = `"${churchName}"${pastorInfo} was registered on ${dateTimeStr}.`;
    const db = getFirestore();
    const messaging = getMessaging();
    try {
        // 1. Query all platform super admins
        const adminsSnapshot = await db.collection('platform_admins').get();
        if (adminsSnapshot.empty) {
            console.log('ℹ️ No platform super admins found in Firestore.');
            return;
        }
        const adminIds = adminsSnapshot.docs.map(d => d.id);
        const tokens = [];
        for (const adminId of adminIds) {
            const userSnap = await db.collection('users').doc(adminId).get();
            const data = userSnap.data();
            if (data?.fcmToken && typeof data.fcmToken === 'string') {
                tokens.push(data.fcmToken);
            }
        }
        // 2. Multicast push to Super Admin devices
        if (tokens.length > 0) {
            const payload = {
                notification: { title, body },
                data: {
                    type: 'new_church',
                    churchId,
                    churchName,
                    registrationDate: dateTimeStr,
                },
                tokens,
                android: {
                    priority: 'high',
                    notification: {
                        channelId: 'daily_verse',
                        sound: 'default',
                    },
                },
            };
            const response = await messaging.sendEachForMulticast(payload);
            console.log(`✅ Sent new church notification to ${response.successCount} super admin device(s).`);
        }
        // 3. Also send to topic 'platform_super_admins'
        try {
            await messaging.send({
                topic: 'platform_super_admins',
                notification: { title, body },
                data: {
                    type: 'new_church',
                    churchId,
                    churchName,
                    registrationDate: dateTimeStr,
                },
            });
        }
        catch (topicErr) {
            console.log('ℹ️ Topic broadcast completed or skipped');
        }
        // 4. Log in platform_notifications collection
        await db.collection('platform_notifications').add({
            type: 'new_church',
            title,
            body,
            churchId,
            churchName,
            pastorName: church.pastorName || church.adminName || '',
            registrationDateTime: dateTimeStr,
            createdAt: FieldValue.serverTimestamp(),
        });
    }
    catch (error) {
        console.error('❌ Error sending new church super admin notification:', error);
    }
});
/**
 * 📖 NOTIFY CHURCH MEMBERS OF PUBLISHED BIBLE QUIZ
 * Triggered automatically when an Admin creates or publishes a Bible Quiz in Firestore.
 * Dispatches push notification to topic church_{churchId} and multicast tokens.
 */
async function sendBibleQuizPublishNotification(churchId, quizId, quiz) {
    const db = getFirestore();
    const messaging = getMessaging();
    const title = `📖 New Bible Quiz: ${quiz.title || 'Challenge Your Bible Knowledge'}`;
    const details = quiz.book
        ? `${quiz.book}${quiz.chapterStart ? ` (Ch. ${quiz.chapterStart}${quiz.chapterEnd && quiz.chapterEnd !== quiz.chapterStart ? `-${quiz.chapterEnd}` : ''})` : ''}`
        : (quiz.topic || quiz.category || 'Holy Scripture');
    const body = `A new Bible quiz is now live: "${details}". Tap to test your knowledge!`;
    const notificationData = {
        type: 'quiz',
        quizId: String(quizId),
        id: String(quizId),
        relatedId: String(quizId),
        churchId: String(churchId),
        screen: 'BibleQuizDetail',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    // 1. Send to church topic (instant broadcast to all members subscribed to this church)
    if (churchId && churchId !== 'global') {
        try {
            await messaging.send({
                notification: { title, body },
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
                    headers: { 'apns-priority': '10' },
                    payload: { aps: { sound: 'default', badge: 1 } },
                },
            });
            console.log(`✅ Sent Bible quiz notification to topic: church_${churchId}`);
        }
        catch (topicErr) {
            console.warn(`Error sending quiz notification to topic church_${churchId}:`, topicErr);
        }
    }
    // 2. Also send multicast to registered tokens in users and members
    try {
        const tokenSet = new Set();
        if (churchId && churchId !== 'global') {
            const usersSnap = await db.collection('users').where('primaryChurchId', '==', churchId).get();
            usersSnap.forEach((doc) => {
                const u = doc.data();
                if (u.fcmToken)
                    tokenSet.add(u.fcmToken);
            });
            const membersSnap = await db.collection('churches').doc(churchId).collection('members').get();
            membersSnap.forEach((doc) => {
                const m = doc.data();
                if (m.fcmToken)
                    tokenSet.add(m.fcmToken);
            });
        }
        else {
            const usersSnap = await db.collection('users').limit(500).get();
            usersSnap.forEach((doc) => {
                const u = doc.data();
                if (u.fcmToken)
                    tokenSet.add(u.fcmToken);
            });
        }
        const tokens = Array.from(tokenSet);
        if (tokens.length > 0) {
            const response = await messaging.sendEachForMulticast({
                notification: { title, body },
                data: notificationData,
                tokens,
                android: {
                    priority: 'high',
                    notification: {
                        sound: 'default',
                        priority: 'max',
                        channelId: 'church_alerts',
                    },
                },
                apns: {
                    headers: { 'apns-priority': '10' },
                    payload: { aps: { sound: 'default', badge: 1 } },
                },
            });
            console.log(`✅ Sent Bible quiz multicast notification to ${response.successCount} devices (${response.failureCount} failed).`);
        }
    }
    catch (multicastErr) {
        console.error('Error sending multicast quiz notification:', multicastErr);
    }
    // 3. Write in-app notification document
    if (churchId && churchId !== 'global') {
        try {
            await db.collection('churches').doc(churchId).collection('notifications').add({
                type: 'quiz',
                title,
                body,
                quizId,
                quizTitle: quiz.title || '',
                category: quiz.category || '',
                read: false,
                createdAt: FieldValue.serverTimestamp(),
            });
        }
        catch (dbErr) {
            console.warn('Error saving quiz in-app notification:', dbErr);
        }
    }
}
export const pushBibleQuizCreated = onDocumentCreated('churches/{churchId}/bibleQuizzes/{quizId}', async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const quiz = snap.data();
    if (quiz?.status !== 'published')
        return;
    const churchId = event.params.churchId;
    const quizId = event.params.quizId;
    if (!(await isChurchActive(getFirestore(), churchId)))
        return;
    await sendBibleQuizPublishNotification(churchId, quizId, quiz);
    try {
        await snap.ref.update({ notificationSent: true });
    }
    catch (e) { }
});
export const pushBibleQuizUpdated = onDocumentUpdated('churches/{churchId}/bibleQuizzes/{quizId}', async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const before = snap.before.data();
    const after = snap.after.data();
    // If status transitioned to 'published' and notification hasn't been sent yet
    if (before?.status !== 'published' && after?.status === 'published' && !after?.notificationSent) {
        const churchId = event.params.churchId;
        const quizId = event.params.quizId;
        if (!(await isChurchActive(getFirestore(), churchId)))
            return;
        await sendBibleQuizPublishNotification(churchId, quizId, after);
        try {
            await snap.after.ref.update({ notificationSent: true });
        }
        catch (e) { }
    }
});
/**
 * 📖 SEND DAILY BIBLE QUIZ NOTIFICATION (Core Engine)
 * Dispatches the daily Bible quiz challenge to church members.
 * Supports:
 * - Direct FCM Multicast to all registered device tokens with sound, max priority, and channelId 'daily_quiz'
 * - FCM Topic broadcast to each active church topic (church_{churchId})
 * - Logging into broadcasts and notifications subcollections for all churches
 * - Idempotency tracking via lastBroadcastDate
 */
export async function sendDailyQuizNotificationInternal(force = false) {
    const db = getFirestore();
    const messaging = getMessaging();
    // 1. Current date and time in IST (Asia/Kolkata)
    const nowIst = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const dStr = `${nowIst.getFullYear()}-${String(nowIst.getMonth() + 1).padStart(2, '0')}-${String(nowIst.getDate()).padStart(2, '0')}`;
    const nowTime = `${String(nowIst.getHours()).padStart(2, '0')}:${String(nowIst.getMinutes()).padStart(2, '0')}`;
    console.log(`⏰ [DailyQuiz] Checking daily quiz schedule at IST ${nowTime} for date ${dStr} (force=${force})`);
    // 2. Read Super Admin schedule settings from Firestore
    let dailyConfig = null;
    let scheduleDocRef = null;
    try {
        const globalDoc = await db.collection('churches').doc('global').collection('settings').doc('daily_quiz_schedule').get();
        if (globalDoc.exists) {
            dailyConfig = globalDoc.data();
            scheduleDocRef = globalDoc.ref;
        }
        else {
            const rootDoc = await db.collection('settings').doc('daily_quiz_schedule').get();
            if (rootDoc.exists) {
                dailyConfig = rootDoc.data();
                scheduleDocRef = rootDoc.ref;
            }
        }
    }
    catch (err) {
        console.warn('[DailyQuiz] Notice reading daily_quiz_schedule settings:', err);
    }
    // Check if disabled by Super Admin
    if (dailyConfig && dailyConfig.enabled === false && !force) {
        console.log('🔇 [DailyQuiz] Automation is disabled in Super Admin settings.');
        return { success: false, sentCount: 0, message: 'Disabled in Super Admin settings' };
    }
    // Check scheduled time (default: 06:00 AM)
    const targetTime = dailyConfig?.time24 || dailyConfig?.scheduledTime || '06:00';
    if (!force) {
        if (dailyConfig?.lastBroadcastDate === dStr) {
            console.log(`ℹ️ [DailyQuiz] Already broadcasted today (${dStr}).`);
            return { success: true, sentCount: 0, message: 'Already sent today' };
        }
        if (nowTime < targetTime) {
            console.log(`⏳ [DailyQuiz] Current time ${nowTime} is before scheduled time ${targetTime}. Waiting for scheduled time.`);
            return { success: false, sentCount: 0, message: `Scheduled for ${targetTime}` };
        }
    }
    // ── ATOMIC EARLY IDEMPOTENCY GUARD ─────────────────────────────────────────
    // Write lastBroadcastDate NOW — before any network I/O — so that any other
    // concurrent scheduler invocation (automatedDailyQuiz / periodicDailyQuizSafetyNet
    // / monitorMeetingLive) that reads Firestore will see today's date and exit early.
    try {
        const earlyLockPayload = { lastBroadcastDate: dStr, lastBroadcastAt: FieldValue.serverTimestamp() };
        if (scheduleDocRef) {
            await scheduleDocRef.set(earlyLockPayload, { merge: true });
        }
        else {
            await db.collection('churches').doc('global').collection('settings').doc('daily_quiz_schedule').set(earlyLockPayload, { merge: true });
        }
        await db.collection('settings').doc('daily_quiz_schedule').set(earlyLockPayload, { merge: true });
        console.log(`🔒 [DailyQuiz] Idempotency lock acquired for ${dStr}. Proceeding with delivery...`);
    }
    catch (lockErr) {
        console.warn('[DailyQuiz] Could not acquire idempotency lock; continuing anyway:', lockErr);
    }
    const dParts = dStr.split('-');
    const displayDateStr = dParts.length === 3 ? `${dParts[2]}-${dParts[1]}-${dParts[0]}` : dStr;
    const pushTitle = dailyConfig?.customTitle || '📖 Daily Bible Quiz is Live!';
    const pushBody = dailyConfig?.customBody || `Today's Scripture challenge (${displayDateStr}) is ready. Test your knowledge and reflect on God's Word!`;
    const quizId = `daily_quiz_${dStr}`;
    const notificationData = {
        type: 'bible_quiz',
        quizId: quizId,
        id: quizId,
        relatedId: quizId,
        scheduledDate: dStr,
        screen: 'BibleQuizDetail',
        churchId: 'global',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    // 3. Collect registered FCM tokens from active churches' users and members
    const activeChurches = await getActiveChurches(db);
    const activeChurchIdSet = new Set(activeChurches.map((d) => d.id));
    const tokenSet = new Set();
    try {
        const usersSnap = await db.collection('users').get();
        usersSnap.forEach((doc) => {
            const data = doc.data();
            const userChurchId = String(data?.primaryChurchId || '').trim();
            if (userChurchId && !activeChurchIdSet.has(userChurchId))
                return;
            if (data?.fcmToken && typeof data.fcmToken === 'string' && data.fcmToken.trim().length > 10) {
                tokenSet.add(data.fcmToken.trim());
            }
        });
        for (const cDoc of activeChurches) {
            const membersSnap = await cDoc.ref.collection('members').get();
            membersSnap.forEach((doc) => {
                const data = doc.data();
                if (data?.fcmToken && typeof data.fcmToken === 'string' && data.fcmToken.trim().length > 10) {
                    tokenSet.add(data.fcmToken.trim());
                }
            });
        }
    }
    catch (tokenErr) {
        console.warn('[DailyQuiz] Error collecting user tokens:', tokenErr);
    }
    const tokens = Array.from(tokenSet);
    let multicastSuccess = 0;
    let multicastFailed = 0;
    // 4. Send high-priority multicast push to all registered devices (in batches of 500)
    if (tokens.length > 0) {
        for (let i = 0; i < tokens.length; i += 500) {
            const batchTokens = tokens.slice(i, i + 500);
            try {
                const fcmResponse = await messaging.sendEachForMulticast({
                    notification: {
                        title: pushTitle,
                        body: pushBody,
                    },
                    data: notificationData,
                    tokens: batchTokens,
                    android: {
                        priority: 'high',
                        notification: {
                            sound: 'default',
                            priority: 'max',
                            channelId: 'daily_quiz',
                        },
                    },
                    apns: {
                        headers: { 'apns-priority': '10' },
                        payload: { aps: { sound: 'default', badge: 1 } },
                    },
                });
                multicastSuccess += fcmResponse.successCount;
                multicastFailed += fcmResponse.failureCount;
            }
            catch (batchErr) {
                console.error('[DailyQuiz] Multicast batch send error:', batchErr);
            }
        }
        console.log(`✅ [DailyQuiz] Multicast push sent: ${multicastSuccess} success, ${multicastFailed} failed.`);
    }
    // 5. Log in broadcasts/notifications for each church (silent — push already sent via multicast above)
    // NOTE: Topic broadcast has been intentionally REMOVED to prevent duplicate deliveries.
    // Users subscribed to church_{churchId} topics would receive BOTH the direct multicast push
    // AND the topic push, resulting in 2× (or more) notifications. Delivery is solely via multicast.
    try {
        for (const cDoc of activeChurches) {
            const churchId = cDoc.id;
            if (churchId === 'global')
                continue;
            // Add to broadcasts collection (silent — no secondary push)
            await cDoc.ref.collection('broadcasts').add({
                title: pushTitle,
                content: pushBody,
                type: 'quiz',
                quizId: quizId,
                id: quizId,
                relatedId: quizId,
                screen: 'BibleQuizDetail',
                churchId: churchId,
                silent: true,
                createdAt: FieldValue.serverTimestamp(),
            }).catch(() => { });
            // Add to notifications collection
            await cDoc.ref.collection('notifications').add({
                title: pushTitle,
                body: pushBody,
                type: 'quiz',
                quizId: quizId,
                id: quizId,
                relatedId: quizId,
                screen: 'BibleQuizDetail',
                churchId: churchId,
                read: false,
                createdAt: FieldValue.serverTimestamp(),
            }).catch(() => { });
        }
    }
    catch (churchErr) {
        console.warn('[DailyQuiz] Error logging to churches:', churchErr);
    }
    // 6. Update lastBroadcastDate record with final delivery count (lock was already written at Step 0)
    try {
        const updatePayload = {
            lastBroadcastDate: dStr,
            lastBroadcastAt: FieldValue.serverTimestamp(),
            lastSuccessCount: multicastSuccess,
        };
        if (scheduleDocRef) {
            await scheduleDocRef.set(updatePayload, { merge: true });
        }
        else {
            await db.collection('churches').doc('global').collection('settings').doc('daily_quiz_schedule').set(updatePayload, { merge: true });
        }
        await db.collection('settings').doc('daily_quiz_schedule').set(updatePayload, { merge: true });
    }
    catch (recordErr) {
        console.warn('[DailyQuiz] Error updating lastBroadcastDate record:', recordErr);
    }
    console.log(`🎉 [DailyQuiz] Successfully delivered for ${dStr} (${multicastSuccess} devices reached)`);
    return { success: true, sentCount: multicastSuccess, message: `Delivered to ${multicastSuccess} devices` };
}
/**
 * ⏰ AUTOMATED DAILY BIBLE QUIZ SCHEDULER
 * Scheduled to run every day at 06:00 AM IST (12:30 AM UTC)
 * Automatically delivers the Daily Bible Quiz push notification to members worldwide.
 */
export const automatedDailyQuiz = onSchedule({ schedule: '0 6 * * *', timeZone: 'Asia/Kolkata' }, async (event) => {
    console.log('⏰ Running automatedDailyQuiz 06:00 AM IST scheduler...');
    await sendDailyQuizNotificationInternal(false);
});
/**
 * ⏰ PERIODIC SCHEDULED QUIZ SAFETY NET
 * Runs every 15 minutes between 05:00 AM and 09:00 AM IST
 * Ensures that if Super Admin configured a custom delivery time or a temporary network glitch occurred at 06:00,
 * the daily quiz is automatically delivered as soon as the scheduled time is reached.
 */
export const periodicDailyQuizSafetyNet = onSchedule({ schedule: '*/15 5-11 * * *', timeZone: 'Asia/Kolkata', maxInstances: 3 }, async (event) => {
    await sendDailyQuizNotificationInternal(false);
});
/**
 * 🚀 TRIGGER DAILY QUIZ NOTIFICATION (HTTP / Super Admin Test Endpoint)
 * Invokable endpoint for Super Admin to manually trigger or test the daily quiz push immediately.
 */
export const triggerDailyQuizNotificationHttp = onRequest({ cors: true }, async (req, res) => {
    try {
        const force = req.query.force === 'true' || req.body?.force === true;
        const result = await sendDailyQuizNotificationInternal(force);
        res.status(200).json(result);
    }
    catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});
// ─────────────────────────────────────────────────────────────────────────────
// 📖 DAILY VERSE PUSH NOTIFICATIONS
// ─────────────────────────────────────────────────────────────────────────────
/**
 * 📖 AUTOMATED DAILY VERSE MULTICAST PUSH (English & Telugu)
 * Determines the current slot (Morning, Afternoon, Evening, Night) or uses slotOverride.
 * Queries today's verse and dispatches FCM push notifications.
 */
export async function sendDailyVersePushInternal(slotOverride, targetChurchId = 'default', force = false) {
    if (getApps().length === 0) {
        initializeApp();
    }
    const db = getFirestore();
    const messaging = getMessaging();
    const PERIOD_SLOTS = {
        Morning: {
            index: 0,
            title: "✝️ Good Morning",
            titleEn: "✝️ Good Morning",
            titleTe: "✝️ శుభోదయం",
        },
        Afternoon: {
            index: 1,
            title: "✝️ Good Afternoon",
            titleEn: "✝️ Good Afternoon",
            titleTe: "✝️ శుభ మధ్యాహ్నం",
        },
        Evening: {
            index: 2,
            title: "✝️ Good Evening",
            titleEn: "✝️ Good Evening",
            titleTe: "✝️ శుభ సాయంత్రం",
        },
        Night: {
            index: 3,
            title: "✝️ Good Night",
            titleEn: "✝️ Good Night",
            titleTe: "✝️ శుభరాత్రి",
        },
    };
    const nowIst = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    let slot = slotOverride;
    if (!slot || !PERIOD_SLOTS[slot]) {
        const hour = nowIst.getHours();
        if (hour >= 5 && hour < 12)
            slot = 'Morning';
        else if (hour >= 12 && hour < 17)
            slot = 'Afternoon';
        else if (hour >= 17 && hour < 21)
            slot = 'Evening';
        else
            slot = 'Night';
    }
    const slotInfo = PERIOD_SLOTS[slot] || PERIOD_SLOTS.Morning;
    const todayStr = `${nowIst.getFullYear()}-${String(nowIst.getMonth() + 1).padStart(2, '0')}-${String(nowIst.getDate()).padStart(2, '0')}`;
    const slotLockKey = `${todayStr}_${slot}`;
    if (!force) {
        const lockRef = db.collection('churches').doc(targetChurchId).collection('settings').doc('daily_verse_lock');
        let lockAcquired = false;
        try {
            lockAcquired = await db.runTransaction(async (transaction) => {
                const lockSnap = await transaction.get(lockRef);
                if (lockSnap.exists) {
                    const lockData = lockSnap.data() || {};
                    if (lockData.lastSlotKey === slotLockKey)
                        return false;
                }
                transaction.set(lockRef, {
                    lastSlotKey: slotLockKey, slot, date: todayStr,
                    dispatchedAt: FieldValue.serverTimestamp(), targetChurchId,
                }, { merge: true });
                return true;
            });
        }
        catch (_) {
            return { success: true, message: `Concurrency contention for slot ${slotLockKey}, skipping.`, skipped: true };
        }
        if (!lockAcquired) {
            return { success: true, message: `Daily verse already dispatched for slot ${slotLockKey}. Skipped.`, skipped: true };
        }
    }
    let totalVerses = 5863;
    let epochStr = '2024-01-01';
    try {
        const metaDoc = await db.collection('daily_verses_meta').doc('metadata').get();
        if (metaDoc.exists) {
            const mData = metaDoc.data() || {};
            if (mData.totalVerses)
                totalVerses = mData.totalVerses;
        }
    }
    catch (_) { }
    // Synchronized with VerseNotificationService: local calendar day difference from 2024-01-01
    const epochDate = new Date(Date.UTC(2024, 0, 1));
    const localDate = new Date(Date.UTC(nowIst.getFullYear(), nowIst.getMonth(), nowIst.getDate()));
    const daysSinceEpoch = Math.floor((localDate.getTime() - epochDate.getTime()) / (1000 * 60 * 60 * 24));
    const todayIndices = [
        (daysSinceEpoch * 4 + 0) % totalVerses,
        (daysSinceEpoch * 4 + 1) % totalVerses,
        (daysSinceEpoch * 4 + 2) % totalVerses,
        (daysSinceEpoch * 4 + 3) % totalVerses,
    ];
    const targetIndex = (todayIndices[slotInfo.index] !== undefined ? todayIndices[slotInfo.index] : todayIndices[0]) ?? 0;
    let verseDocData = null;
    let verseId = `verse_${targetIndex}`;
    try {
        const directDoc = await db.collection('daily_verses').doc(`verse_${targetIndex}`).get();
        if (directDoc.exists) {
            verseDocData = directDoc.data();
            verseId = directDoc.id;
        }
    }
    catch (_) { }
    if (!verseDocData) {
        try {
            const snap = await db.collection('daily_verses').where('index', '==', targetIndex).get();
            if (!snap.empty) {
                verseDocData = snap.docs[0]?.data();
                verseId = snap.docs[0]?.id || verseId;
            }
        }
        catch (_) { }
    }
    const activeChurches = await getActiveChurches(db);
    // Fallback to active churches collection verse sub-store
    if (!verseDocData) {
        try {
            for (const cDoc of activeChurches) {
                const vs = await cDoc.ref.collection('daily_verses').where('index', '==', targetIndex).limit(1).get();
                if (!vs.empty) {
                    verseDocData = vs.docs[0]?.data();
                    verseId = vs.docs[0]?.id || verseId;
                    break;
                }
            }
        }
        catch (_) { }
    }
    if (!verseDocData) {
        console.warn(`[sendDailyVersePushInternal] No verse found for index ${targetIndex}`);
        return { success: false, error: `Verse not found for index ${targetIndex}` };
    }
    const verseEnText = (verseDocData.verseEn || verseDocData.english || verseDocData.textEn || '').trim();
    const verseTeText = (verseDocData.verseTe || verseDocData.verse || verseDocData.telugu || verseDocData.textTe || '').trim();
    const refEnText = (verseDocData.referenceEn || verseDocData.refEn || '').trim();
    const refTeText = (verseDocData.referenceTe || verseDocData.reference || verseDocData.refTe || '').trim();
    const cleanVerseTe = verseTeText.replace(/^[\"""'']+|[\"""'']+$/g, '').trim();
    const cleanVerseEn = verseEnText.replace(/^[\"""'']+|[\"""'']+$/g, '').trim();
    const unifiedTitle = slotInfo.title;
    const unifiedBody = cleanVerseEn && refEnText
        ? `"${cleanVerseEn}"\n${refEnText}`
        : (cleanVerseEn || cleanVerseTe);
    // Collect active church tokens & IDs (multi-church support)
    const tokenSet = new Set();
    const churchIds = [];
    try {
        for (const cDoc of activeChurches) {
            churchIds.push(cDoc.id);
            const membersSnap = await cDoc.ref.collection('members').get();
            membersSnap.forEach((d) => {
                const data = d.data();
                if (data.fcmToken && typeof data.fcmToken === 'string' && data.fcmToken.length > 10)
                    tokenSet.add(data.fcmToken);
                if (Array.isArray(data.fcmTokens)) {
                    data.fcmTokens.forEach((tk) => { if (typeof tk === 'string' && tk.length > 10)
                        tokenSet.add(tk); });
                }
            });
        }
    }
    catch (_) { }
    const tokens = Array.from(tokenSet);
    const verseData = {
        type: 'daily_verse', verseId: String(verseId), period: slot,
        churchId: targetChurchId, title: unifiedTitle, body: unifiedBody,
        verseTe: cleanVerseTe, refTe: refTeText, verseEn: cleanVerseEn, refEn: refEnText,
    };
    // Broadcast to all church topics
    for (const cid of churchIds) {
        try {
            await messaging.send({
                topic: `church_${cid}`,
                notification: { title: unifiedTitle, body: unifiedBody },
                data: { ...verseData, churchId: cid },
                android: {
                    priority: 'high', collapseKey: 'daily_verse',
                    notification: { sound: 'default', priority: 'max', channelId: 'daily_verse', tag: 'daily_verse', defaultSound: true, defaultVibrateTimings: true },
                },
                apns: {
                    headers: { 'apns-priority': '10', 'apns-collapse-id': 'daily_verse' },
                    payload: { aps: { sound: 'default', badge: 1, alert: { title: unifiedTitle, body: unifiedBody } } },
                },
            });
        }
        catch (e) {
            console.warn(`[DailyVerse] Topic broadcast failed for church_${cid}:`, e);
        }
    }
    // Fallback multicast to tokens
    if (tokens.length > 0) {
        for (let i = 0; i < tokens.length; i += 500) {
            try {
                await messaging.sendEachForMulticast({
                    notification: { title: unifiedTitle, body: unifiedBody },
                    data: verseData,
                    tokens: tokens.slice(i, i + 500),
                    android: { priority: 'high', collapseKey: 'daily_verse', notification: { sound: 'default', priority: 'max', channelId: 'daily_verse', tag: 'daily_verse', defaultSound: true, defaultVibrateTimings: true } },
                });
            }
            catch (_) { }
        }
    }
    // Log to broadcasts
    try {
        for (const cid of churchIds) {
            await db.collection('churches').doc(cid).collection('broadcasts').add({
                title: unifiedTitle, content: unifiedBody, date: todayStr,
                type: 'daily_verse', period: slot, verseId, silent: true,
                createdAt: FieldValue.serverTimestamp(),
            });
        }
    }
    catch (_) { }
    return { success: true, slot, targetIndex, totalTokens: tokens.length };
}
/**
 * ⏰ SCHEDULED DAILY VERSE PUSH
 * Automatically dispatches Daily Verse push notifications 4 times a day.
 */
export const sendDailyVersePushScheduled = onSchedule({
    schedule: '0 6,12,18,21 * * *',
    timeZone: 'Asia/Kolkata',
    region: 'asia-south1',
}, async () => {
    console.log('⏰ [sendDailyVersePushScheduled] Running scheduled Daily Verse push...');
    await sendDailyVersePushInternal();
});
/**
 * 🧪 HTTP endpoint to manually trigger the Daily Verse push
 */
export const triggerDailyVersePushHttp = onRequest({ cors: true, timeoutSeconds: 120, region: 'asia-south1' }, async (req, res) => {
    try {
        const slot = req.query.slot || req.body?.slot;
        const force = req.query.force === 'true' || req.body?.force === true;
        const result = await sendDailyVersePushInternal(slot, 'default', force);
        res.status(200).json(result);
    }
    catch (error) {
        console.error('triggerDailyVersePushHttp error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});
// ─────────────────────────────────────────────────────────────────────────────
// 🏥 CARE CELL PUSH NOTIFICATIONS
// ─────────────────────────────────────────────────────────────────────────────
function normalizeLast10(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : digits;
}
async function getCareCellTargetEntries(db, churchId, cellId, includeLeaders = true) {
    const targetMap = new Map();
    const membershipsSnap = await db
        .collection('churches')
        .doc(churchId)
        .collection('careCellMemberships')
        .where('cellId', '==', cellId)
        .where('membershipStatus', '==', 'Active')
        .get();
    membershipsSnap.docs.forEach((docSnap) => {
        const md = docSnap.data() || {};
        const mId = String(md.memberId || '').trim();
        if (!mId)
            return;
        targetMap.set(mId, {
            memberId: mId,
            memberPhone: String(md.memberPhone || '').trim(),
            memberName: String(md.memberName || '').trim(),
        });
    });
    if (includeLeaders) {
        try {
            const cellDoc = await db.collection('churches').doc(churchId).collection('careCells').doc(cellId).get();
            if (cellDoc.exists) {
                const cellData = cellDoc.data() || {};
                const leaderId = String(cellData.leaderId || '').trim();
                if (leaderId && !targetMap.has(leaderId)) {
                    targetMap.set(leaderId, {
                        memberId: leaderId,
                        memberPhone: String(cellData.leaderPhone || '').trim(),
                        memberName: String(cellData.leaderName || '').trim(),
                    });
                }
                const assistantId = String(cellData.assistantLeaderId || '').trim();
                if (assistantId && !targetMap.has(assistantId)) {
                    targetMap.set(assistantId, {
                        memberId: assistantId,
                        memberName: String(cellData.assistantLeaderName || '').trim(),
                    });
                }
            }
        }
        catch (_) { }
    }
    return Array.from(targetMap.values());
}
async function deliverInAppAndPushToCareCellTargets(params) {
    const { db, messaging, churchId, targetEntries, docId, type, notifTitle, notifBody, pushData, extraInAppFields = {}, } = params;
    const allTokens = new Set();
    const resolvedInAppMemberIds = new Map(); // memberDocId -> targetPhone
    for (const entry of targetEntries) {
        try {
            const resolved = await resolveMemberPushTargets(db, churchId, entry.memberId, entry.memberPhone);
            resolved.tokens.forEach((tk) => allTokens.add(tk));
            if (entry.memberId) {
                resolvedInAppMemberIds.set(entry.memberId, entry.memberPhone || '');
            }
            resolved.memberDocIds.forEach((resolvedId) => {
                if (!resolvedInAppMemberIds.has(resolvedId)) {
                    resolvedInAppMemberIds.set(resolvedId, entry.memberPhone || '');
                }
            });
        }
        catch (err) {
            console.warn('Error resolving care cell target:', entry.memberId, err);
        }
    }
    const inAppWrites = [];
    resolvedInAppMemberIds.forEach((targetPhone, memberDocId) => {
        const ref = db
            .collection('churches')
            .doc(churchId)
            .collection('members')
            .doc(memberDocId)
            .collection('notifications')
            .doc(docId);
        inAppWrites.push(ref.set({
            id: docId,
            type,
            title: notifTitle,
            body: notifBody,
            content: notifBody,
            churchId: String(churchId),
            targetMemberId: memberDocId,
            recipientId: memberDocId,
            recipientRole: 'member',
            targetPhone: targetPhone || '',
            read: false,
            createdAt: FieldValue.serverTimestamp(),
            ...extraInAppFields,
        }, { merge: true }));
    });
    const tokensList = Array.from(allTokens);
    const pushPromise = tokensList.length > 0
        ? sendHighPriorityPush(messaging, tokensList, notifTitle, notifBody, pushData, 'church_alerts')
        : Promise.resolve({ successCount: 0, failureCount: 0 });
    const [, pushResult] = await Promise.all([Promise.allSettled(inAppWrites), pushPromise]);
    return {
        resolvedMembers: resolvedInAppMemberIds.size,
        tokenCount: tokensList.length,
        successCount: pushResult.successCount,
    };
}
/**
 * 📢 CARE CELL ANNOUNCEMENT PUSH
 */
export const pushCareCellAnnouncement = onDocumentCreated({ document: 'churches/{churchId}/careCellAnnouncements/{announcementId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const announcementId = event.params.announcementId;
    const churchId = event.params.churchId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const announcementRef = snap.ref;
    const data = snap.data();
    let shouldSend = false;
    try {
        shouldSend = await db.runTransaction(async (transaction) => {
            const freshDoc = await transaction.get(announcementRef);
            if (!freshDoc.exists)
                return false;
            if (freshDoc.data()?.notificationSent === true)
                return false;
            transaction.update(announcementRef, { notificationSent: true, notificationSentAt: FieldValue.serverTimestamp() });
            return true;
        });
    }
    catch (txErr) {
        console.warn('Transaction error on careCellAnnouncement:', txErr);
        if (data?.notificationSent === true)
            return;
        shouldSend = true;
    }
    if (!shouldSend)
        return;
    const title = data.title || 'Care Cell Announcement';
    const message = data.message || '';
    const scope = data.scope || 'Cell';
    const cellId = String(data.cellId || '').trim();
    const cellName = data.cellName || 'Care Cell';
    const messaging = getMessaging();
    const notifTitle = scope === 'All_Cells' ? `📢 Church Notice: ${title}` : `📢 ${cellName}: ${title}`;
    const notifBody = message.length > 120 ? `${message.substring(0, 117)}...` : message;
    const pushData = {
        type: 'care_cell_announcement',
        title: notifTitle,
        body: notifBody,
        announcementId: String(announcementId),
        relatedId: String(announcementId),
        id: `cc_notice_${announcementId}`,
        churchId: String(churchId),
        cellId,
        cellName: String(cellName),
        scope: String(scope),
        screen: 'CareCell',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    if (scope === 'All_Cells') {
        try {
            await db.collection('churches').doc(churchId).collection('notifications').doc(`cc_notice_${announcementId}`).set({
                id: `cc_notice_${announcementId}`,
                type: 'care_cell_announcement',
                title: notifTitle,
                body: notifBody,
                content: notifBody,
                announcementId: String(announcementId),
                cellId,
                cellName: String(cellName),
                scope: 'All_Cells',
                isPublic: true,
                read: false,
                createdAt: FieldValue.serverTimestamp(),
            }, { merge: true });
            await messaging.send({
                notification: { title: notifTitle, body: notifBody },
                data: pushData,
                topic: `church_${churchId}`,
                android: { priority: 'high', notification: { sound: 'default', channelId: 'church_alerts' } },
                apns: { payload: { aps: { sound: 'default', badge: 1 } } },
            });
        }
        catch (e) {
            console.error('Care cell announcement topic send failed:', e);
        }
    }
    else if (cellId) {
        try {
            const targetEntries = await getCareCellTargetEntries(db, churchId, cellId, true);
            if (targetEntries.length === 0)
                return;
            await deliverInAppAndPushToCareCellTargets({
                db,
                messaging,
                churchId,
                targetEntries,
                docId: `cc_notice_${announcementId}`,
                type: 'care_cell_announcement',
                notifTitle,
                notifBody,
                pushData,
                extraInAppFields: {
                    announcementId: String(announcementId),
                    cellId,
                    cellName: String(cellName),
                    scope: String(scope),
                },
            });
        }
        catch (err) {
            console.error('Care cell announcement cell-scoped send failed:', err);
        }
    }
});
/**
 * 📅 CARE CELL MEETING PUSH
 */
export const pushCareCellMeeting = onDocumentCreated({ document: 'churches/{churchId}/careCellMeetings/{meetingId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const meetingId = event.params.meetingId;
    const churchId = event.params.churchId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const meetingRef = snap.ref;
    const data = snap.data();
    let shouldSend = false;
    try {
        shouldSend = await db.runTransaction(async (transaction) => {
            const freshDoc = await transaction.get(meetingRef);
            if (!freshDoc.exists)
                return false;
            if (freshDoc.data()?.notificationSent === true)
                return false;
            transaction.update(meetingRef, { notificationSent: true, notificationSentAt: FieldValue.serverTimestamp() });
            return true;
        });
    }
    catch (txErr) {
        if (data?.notificationSent === true)
            return;
        shouldSend = true;
    }
    if (!shouldSend)
        return;
    const cellId = String(data.cellId || '').trim();
    if (!cellId)
        return;
    const messaging = getMessaging();
    const meetingDate = String(data.meetingDate || '').trim();
    const meetingTime = String(data.meetingTime || '').trim();
    const venue = String(data.venue || 'Care Cell Location').trim();
    const cellName = String(data.cellName || 'Care Cell').trim();
    const notifTitle = `🙏 ${cellName}: Meeting Scheduled`;
    const notifBody = `Care Cell meeting on ${formatVisitDateText(meetingDate)} at ${formatVisitTimeText(meetingTime)}. Venue: ${venue}. All members are requested to attend.`;
    try {
        const targetEntries = await getCareCellTargetEntries(db, churchId, cellId, true);
        if (targetEntries.length === 0)
            return;
        await deliverInAppAndPushToCareCellTargets({
            db,
            messaging,
            churchId,
            targetEntries,
            docId: `cc_meeting_${meetingId}`,
            type: 'care_cell_meeting',
            notifTitle,
            notifBody,
            pushData: {
                type: 'care_cell_meeting',
                title: notifTitle,
                body: notifBody,
                meetingId: String(meetingId),
                relatedId: String(meetingId),
                id: `cc_meeting_${meetingId}`,
                cellId,
                cellName,
                churchId: String(churchId),
                meetingDate,
                meetingTime,
                screen: 'CareCell',
                click_action: 'FLUTTER_NOTIFICATION_CLICK',
            },
            extraInAppFields: {
                meetingId: String(meetingId),
                cellId,
                cellName,
                meetingDate,
                meetingTime,
                venue,
            },
        });
    }
    catch (err) {
        console.error('Care cell meeting push failed:', err);
    }
});
/**
 * 🙏 CARE CELL PRAYER REQUEST PUSH
 */
export const pushCareCellPrayerRequest = onDocumentCreated({ document: 'churches/{churchId}/careCellPrayerRequests/{requestId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const requestId = event.params.requestId;
    const churchId = event.params.churchId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const requestRef = snap.ref;
    const data = snap.data();
    let shouldSend = false;
    try {
        shouldSend = await db.runTransaction(async (transaction) => {
            const freshDoc = await transaction.get(requestRef);
            if (!freshDoc.exists)
                return false;
            if (freshDoc.data()?.notificationSent === true)
                return false;
            transaction.update(requestRef, { notificationSent: true, notificationSentAt: FieldValue.serverTimestamp() });
            return true;
        });
    }
    catch (_) {
        if (data?.notificationSent === true)
            return;
        shouldSend = true;
    }
    if (!shouldSend)
        return;
    // Public ("Church Prayer Wall") requests are routed to the Admin Approval / Church Prayer Wall pipeline.
    if (String(data.privacy || 'Cell') === 'Public') {
        return;
    }
    const cellId = String(data.cellId || '').trim();
    if (!cellId)
        return;
    const messaging = getMessaging();
    const memberName = String(data.memberName || 'A Member').trim();
    const submitterId = String(data.memberId || '').trim();
    const submitterPhone = normalizeLast10(data.memberPhone || '');
    const titlePart = String(data.title || '').trim();
    const descPart = String(data.description || data.request || data.prayerRequest || '').trim();
    const combinedText = titlePart && descPart ? `${titlePart}: ${descPart}` : titlePart || descPart;
    const cellName = String(data.cellName || 'Care Cell').trim();
    const notifTitle = `🙏 ${cellName}: Care Cell Prayer`;
    const excerpt = combinedText.length > 90 ? `${combinedText.substring(0, 87)}...` : combinedText;
    const notifBody = excerpt
        ? `${memberName} shared a prayer request: "${excerpt}"`
        : `${memberName} shared a prayer request with ${cellName}.`;
    try {
        const allEntries = await getCareCellTargetEntries(db, churchId, cellId, true);
        const filteredEntries = allEntries.filter((entry) => {
            if (submitterId && entry.memberId === submitterId)
                return false;
            const entryPhone = normalizeLast10(entry.memberPhone || '');
            if (submitterPhone && entryPhone && entryPhone === submitterPhone)
                return false;
            return true;
        });
        if (filteredEntries.length === 0)
            return;
        await deliverInAppAndPushToCareCellTargets({
            db,
            messaging,
            churchId,
            targetEntries: filteredEntries,
            docId: `cc_prayer_${requestId}`,
            type: 'care_cell_prayer',
            notifTitle,
            notifBody,
            pushData: {
                type: 'care_cell_prayer',
                title: notifTitle,
                body: notifBody,
                requestId: String(requestId),
                relatedId: String(requestId),
                id: `cc_prayer_${requestId}`,
                cellId,
                cellName,
                churchId: String(churchId),
                memberName,
                screen: 'CareCell',
                click_action: 'FLUTTER_NOTIFICATION_CLICK',
            },
            extraInAppFields: {
                requestId: String(requestId),
                cellId,
                cellName,
                memberName,
                privacy: 'Cell',
            },
        });
    }
    catch (err) {
        console.error('Care cell prayer request push failed:', err);
    }
});
function formatVisitDateText(dateStr) {
    const clean = String(dateStr || '').trim();
    const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match && match[1] && match[2] && match[3] ? `${match[3]}-${match[2]}-${match[1]}` : clean;
}
function formatVisitTimeText(timeStr) {
    const clean = String(timeStr || '').trim();
    const match = clean.match(/^(\d{1,2}):(\d{2})$/);
    if (!match || !match[1] || !match[2])
        return clean;
    const h24 = parseInt(match[1], 10);
    const mins = match[2];
    if (isNaN(h24) || h24 < 0 || h24 > 23)
        return clean;
    const period = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${mins} ${period}`;
}
/**
 * 🏡 CARE CELL PASTORAL VISIT PUSH & IN-APP DELIVERY
 */
export const pushCareCellVisit = onDocumentCreated({ document: 'churches/{churchId}/careCellVisits/{visitId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const visitId = event.params.visitId;
    const churchId = event.params.churchId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const visitRef = snap.ref;
    const data = snap.data();
    let shouldSend = false;
    try {
        shouldSend = await db.runTransaction(async (transaction) => {
            const freshDoc = await transaction.get(visitRef);
            if (!freshDoc.exists)
                return false;
            if (freshDoc.data()?.pushNotificationSent === true)
                return false;
            transaction.update(visitRef, { pushNotificationSent: true, pushNotificationSentAt: FieldValue.serverTimestamp() });
            return true;
        });
    }
    catch (_) {
        if (data?.pushNotificationSent === true)
            return;
        shouldSend = true;
    }
    if (!shouldSend)
        return;
    const cellId = data.cellId;
    if (!cellId)
        return;
    const messaging = getMessaging();
    const title = String(data.title || 'Pastoral Home Visit').trim();
    const cellName = String(data.cellName || 'Care Cell').trim();
    const visitDate = String(data.visitDate || '').trim();
    const visitTime = String(data.visitTime || '').trim();
    const visitors = String(data.visitors || 'Cell Leaders').trim();
    const purpose = String(data.purpose || '').trim();
    try {
        const responsesMap = data.responses && typeof data.responses === 'object' ? data.responses : {};
        const explicitTargetIds = Array.isArray(data.targetMemberIds)
            ? Array.from(new Set(data.targetMemberIds.map((id) => String(id || '').trim()).filter(Boolean)))
            : [];
        const membershipById = new Map();
        let activeCellMemberships = [];
        const needMembershipsLookup = explicitTargetIds.length === 0 && Object.keys(responsesMap).length === 0;
        const needPhoneEnrichment = explicitTargetIds.some((id) => !responsesMap[id]?.memberPhone);
        if (needMembershipsLookup || needPhoneEnrichment) {
            const membershipsSnap = await db
                .collection('churches')
                .doc(churchId)
                .collection('careCellMemberships')
                .where('cellId', '==', cellId)
                .where('membershipStatus', '==', 'Active')
                .get();
            activeCellMemberships = membershipsSnap.docs
                .map((d) => {
                const md = d.data() || {};
                const mId = String(md.memberId || '').trim();
                if (!mId)
                    return null;
                const info = {
                    memberId: mId,
                    memberPhone: String(md.memberPhone || '').trim(),
                    memberName: String(md.memberName || '').trim(),
                };
                membershipById.set(mId, info);
                return info;
            })
                .filter(Boolean);
        }
        let targetEntries = [];
        if (explicitTargetIds.length > 0) {
            targetEntries = explicitTargetIds.map((mId) => {
                const respEntry = responsesMap[mId] || {};
                const memEntry = membershipById.get(mId) || {};
                return {
                    memberId: mId,
                    memberPhone: String(respEntry.memberPhone || memEntry.memberPhone || '').trim(),
                    memberName: String(respEntry.memberName || memEntry.memberName || '').trim(),
                };
            });
        }
        else if (Object.keys(responsesMap).length > 0) {
            targetEntries = Object.entries(responsesMap).map(([key, val]) => ({
                memberId: String(val?.memberId || key || '').trim(),
                memberPhone: String(val?.memberPhone || '').trim(),
                memberName: String(val?.memberName || '').trim(),
            })).filter((e) => Boolean(e.memberId));
        }
        else {
            targetEntries = activeCellMemberships;
        }
        if (targetEntries.length === 0)
            return;
        const dateDisplay = formatVisitDateText(visitDate);
        const timeDisplay = formatVisitTimeText(visitTime);
        const notifTitle = `🏡 ${cellName}: ${title}`;
        const schedulePart = dateDisplay && timeDisplay
            ? `${dateDisplay} at ${timeDisplay}`
            : dateDisplay || timeDisplay || 'soon';
        const purposePart = purpose ? ` Purpose: ${purpose}.` : '';
        const notifBody = `Visit scheduled on ${schedulePart} with ${visitors}.${purposePart} Tap to confirm your availability!`;
        const notificationData = {
            type: 'care_cell_visit',
            title: notifTitle,
            body: notifBody,
            visitId: String(visitId),
            relatedId: String(visitId),
            id: String(visitId),
            cellId: String(cellId),
            cellName,
            churchId: String(churchId),
            visitDate,
            visitTime,
            visitors,
            screen: 'CareCell',
        };
        const allTokens = new Set();
        const resolvedInAppMemberIds = new Map(); // docId -> phone
        for (const entry of targetEntries) {
            try {
                const resolved = await resolveMemberPushTargets(db, churchId, entry.memberId, entry.memberPhone);
                resolved.tokens.forEach((tk) => allTokens.add(tk));
                if (entry.memberId) {
                    resolvedInAppMemberIds.set(entry.memberId, entry.memberPhone || '');
                }
                resolved.memberDocIds.forEach((docId) => {
                    if (!resolvedInAppMemberIds.has(docId)) {
                        resolvedInAppMemberIds.set(docId, entry.memberPhone || '');
                    }
                });
            }
            catch (resolveErr) {
                console.warn('Error resolving care cell visit target:', entry.memberId, resolveErr);
            }
        }
        const inAppDocId = `cc_visit_${visitId}`;
        const inAppWrites = [];
        resolvedInAppMemberIds.forEach((targetPhone, docId) => {
            const ref = db
                .collection('churches')
                .doc(churchId)
                .collection('members')
                .doc(docId)
                .collection('notifications')
                .doc(inAppDocId);
            inAppWrites.push(ref.set({
                id: inAppDocId,
                type: 'care_cell_visit',
                title: notifTitle,
                body: notifBody,
                content: notifBody,
                visitId: String(visitId),
                cellId: String(cellId),
                cellName,
                visitDate,
                visitTime,
                visitors,
                purpose,
                churchId: String(churchId),
                targetMemberId: docId,
                recipientId: docId,
                recipientRole: 'member',
                targetPhone: targetPhone || '',
                read: false,
                createdAt: FieldValue.serverTimestamp(),
            }, { merge: true }));
        });
        const tokensList = Array.from(allTokens);
        const pushPromise = tokensList.length > 0
            ? sendHighPriorityPush(messaging, tokensList, notifTitle, notifBody, notificationData, 'church_alerts')
            : Promise.resolve({ successCount: 0, failureCount: 0 });
        const [, pushResult] = await Promise.all([Promise.allSettled(inAppWrites), pushPromise]);
        try {
            await visitRef.update({
                notificationSent: true,
                notificationSentAt: FieldValue.serverTimestamp(),
                pushResolvedMembers: resolvedInAppMemberIds.size,
                pushTokenCount: tokensList.length,
                pushSuccessCount: pushResult.successCount,
            });
        }
        catch (_) { }
    }
    catch (err) {
        console.error('Care cell visit push failed:', err);
    }
});
/**
 * Collects FCM tokens & member doc IDs for the responsible leader / admin(s) on a visit.
 */
async function resolveVisitResponsibleTargets(db, churchId, visitData, excludeMemberId) {
    const cellId = String(visitData.cellId || '').trim();
    let cellData = null;
    if (cellId && cellId !== 'DIRECT') {
        try {
            const cellDoc = await db.collection('churches').doc(churchId).collection('careCells').doc(cellId).get();
            if (cellDoc.exists)
                cellData = cellDoc.data() || null;
        }
        catch (_) { }
    }
    const candidateIds = new Set();
    const addCandidate = (id) => {
        const val = String(id || '').trim();
        if (!val || (excludeMemberId && val === excludeMemberId))
            return;
        candidateIds.add(val);
    };
    addCandidate(visitData.assignedLeaderId);
    addCandidate(visitData.createdBy);
    if (Array.isArray(visitData.assignedAdminIds)) {
        visitData.assignedAdminIds.forEach(addCandidate);
    }
    if (cellData) {
        if (Array.isArray(cellData.assignedAdminIds)) {
            cellData.assignedAdminIds.forEach(addCandidate);
        }
        addCandidate(cellData.leaderId);
        addCandidate(cellData.assistantLeaderId);
    }
    const tokens = new Set();
    const docIds = new Set();
    for (const cid of candidateIds) {
        try {
            const resolved = await resolveMemberPushTargets(db, churchId, cid);
            resolved.tokens.forEach((tk) => tokens.add(tk));
            docIds.add(cid);
            resolved.memberDocIds.forEach((mDocId) => docIds.add(mDocId));
        }
        catch (_) { }
    }
    if (tokens.size === 0) {
        const adminFallback = await resolveVolunteerAdminTokens(db, churchId);
        adminFallback.tokens.forEach((tk) => tokens.add(tk));
        adminFallback.adminUids.forEach((uId) => {
            if (uId && (!excludeMemberId || uId !== excludeMemberId)) {
                docIds.add(uId);
            }
        });
    }
    if (excludeMemberId)
        docIds.delete(excludeMemberId);
    return { tokens: Array.from(tokens), docIds: Array.from(docIds) };
}
/**
 * Collects FCM tokens & member doc IDs for all members targeted by a visit.
 */
async function resolveVisitTargetMemberRecipients(db, churchId, visitData) {
    const responsesMap = visitData.responses && typeof visitData.responses === 'object' ? visitData.responses : {};
    const explicitIds = Array.isArray(visitData.targetMemberIds)
        ? Array.from(new Set(visitData.targetMemberIds.map((id) => String(id || '').trim()).filter(Boolean)))
        : [];
    let targetEntries = [];
    if (explicitIds.length > 0) {
        targetEntries = explicitIds.map((mId) => ({
            memberId: mId,
            memberPhone: String(responsesMap[mId]?.memberPhone || '').trim(),
        }));
    }
    else if (Object.keys(responsesMap).length > 0) {
        targetEntries = Object.entries(responsesMap)
            .map(([k, v]) => ({
            memberId: String(v?.memberId || k || '').trim(),
            memberPhone: String(v?.memberPhone || '').trim(),
        }))
            .filter((e) => Boolean(e.memberId));
    }
    else if (visitData.cellId && visitData.cellId !== 'DIRECT') {
        const membershipsSnap = await db
            .collection('churches')
            .doc(churchId)
            .collection('careCellMemberships')
            .where('cellId', '==', visitData.cellId)
            .where('membershipStatus', '==', 'Active')
            .get();
        targetEntries = membershipsSnap.docs
            .map((d) => ({
            memberId: String(d.data()?.memberId || '').trim(),
            memberPhone: String(d.data()?.memberPhone || '').trim(),
        }))
            .filter((e) => Boolean(e.memberId));
    }
    const tokens = new Set();
    const docIdToPhone = new Map();
    for (const entry of targetEntries) {
        try {
            const resolved = await resolveMemberPushTargets(db, churchId, entry.memberId, entry.memberPhone);
            resolved.tokens.forEach((tk) => tokens.add(tk));
            docIdToPhone.set(entry.memberId, entry.memberPhone || '');
            resolved.memberDocIds.forEach((docId) => {
                if (!docIdToPhone.has(docId)) {
                    docIdToPhone.set(docId, entry.memberPhone || '');
                }
            });
        }
        catch (_) { }
    }
    return { tokens: Array.from(tokens), docIdToPhone };
}
/**
 * Claims an idempotency key on a visit document so duplicate alerts are never sent.
 */
async function claimVisitNotificationKey(visitRef, notifDocId) {
    try {
        return await visitRef.firestore.runTransaction(async (tx) => {
            const snap = await tx.get(visitRef);
            if (!snap.exists)
                return false;
            const sentKeys = Array.isArray(snap.data()?.sentNotificationKeys)
                ? snap.data().sentNotificationKeys
                : [];
            if (sentKeys.includes(notifDocId))
                return false;
            tx.update(visitRef, { sentNotificationKeys: FieldValue.arrayUnion(notifDocId) });
            return true;
        });
    }
    catch (_) {
        try {
            const fallbackSnap = await visitRef.get();
            if (!fallbackSnap.exists)
                return false;
            const sentKeys = Array.isArray(fallbackSnap.data()?.sentNotificationKeys)
                ? fallbackSnap.data().sentNotificationKeys
                : [];
            return !sentKeys.includes(notifDocId);
        }
        catch (__) {
            return false;
        }
    }
}
/**
 * Dispatches deduped push + in-app Updates notifications for Visit lifecycle events.
 */
async function dispatchVisitLifecycleAlert(params) {
    const claimed = await claimVisitNotificationKey(params.visitRef, params.notifDocId);
    if (!claimed)
        return;
    const isAdminAlert = params.targetRole === 'admin';
    const pushData = {
        type: params.type,
        title: params.notifTitle,
        body: params.notifBody,
        id: params.notifDocId,
        visitId: String(params.visitId),
        relatedId: String(params.visitId),
        churchId: String(params.churchId),
        screen: isAdminAlert ? 'AdminRoot' : 'CareCell',
        ...(isAdminAlert ? { targetTab: 'Care Cells', careCellTab: 'visits' } : { careCellTab: 'visits' }),
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
        ...(params.extraPushData || {}),
    };
    const notifRecord = {
        id: params.notifDocId,
        type: params.type,
        title: params.notifTitle,
        body: params.notifBody,
        content: params.notifBody,
        visitId: String(params.visitId),
        relatedId: String(params.visitId),
        churchId: String(params.churchId),
        targetRole: params.targetRole,
        recipientRole: params.targetRole,
        targetMemberIds: params.recipientDocIds,
        careCellTab: 'visits',
        read: false,
        createdAt: FieldValue.serverTimestamp(),
        ...(params.extraInAppFields || {}),
    };
    const inAppWrites = [];
    if (isAdminAlert) {
        inAppWrites.push(params.db
            .collection('churches')
            .doc(params.churchId)
            .collection('notifications')
            .doc(params.notifDocId)
            .set(notifRecord, { merge: true }));
    }
    for (const docId of params.recipientDocIds) {
        inAppWrites.push(params.db
            .collection('churches')
            .doc(params.churchId)
            .collection('members')
            .doc(docId)
            .collection('notifications')
            .doc(params.notifDocId)
            .set({
            ...notifRecord,
            targetMemberId: docId,
            recipientId: docId,
        }, { merge: true }));
    }
    const pushPromise = params.tokens.length > 0
        ? sendHighPriorityPush(params.messaging, params.tokens, params.notifTitle, params.notifBody, pushData, 'church_alerts')
        : Promise.resolve({ successCount: 0, failureCount: 0 });
    await Promise.all([Promise.allSettled(inAppWrites), pushPromise]);
}
/**
 * 🔔 CARE CELL VISIT LIFECYCLE TRIGGER
 * Fires for Confirmed / Declined member responses, plus Completed & Cancelled status transitions.
 */
export const onCareCellVisitUpdated = onDocumentUpdated({ document: 'churches/{churchId}/careCellVisits/{visitId}', region: 'asia-south1' }, async (event) => {
    const beforeData = event.data?.before?.data();
    const afterData = event.data?.after?.data();
    if (!beforeData || !afterData)
        return;
    const visitId = event.params.visitId;
    const churchId = event.params.churchId;
    const visitRef = event.data.after.ref;
    const beforeResponses = beforeData.responses || {};
    const afterResponses = afterData.responses || {};
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const messaging = getMessaging();
    const cellId = String(afterData.cellId || '').trim();
    const cellName = String(afterData.cellName || 'Care Cell').trim();
    const title = String(afterData.title || 'Home Visit').trim();
    const visitDate = String(afterData.visitDate || '').trim();
    const visitTime = String(afterData.visitTime || '').trim();
    const visitors = Array.isArray(afterData.visitors)
        ? afterData.visitors.filter(Boolean).join(', ')
        : String(afterData.visitors || 'Visiting Team').trim();
    const dateDisplay = formatVisitDateText(visitDate);
    const timeDisplay = formatVisitTimeText(visitTime);
    const schedulePart = dateDisplay && timeDisplay
        ? `${dateDisplay} at ${timeDisplay}`
        : dateDisplay || timeDisplay || 'Scheduled Date';
    // 1. Member Declined responses -> Assigned Admin/Leader
    const newlyDeclined = Object.entries(afterResponses).filter(([key, afterVal]) => {
        const afterStatus = String(afterVal?.response || '').trim();
        const beforeStatus = String(beforeResponses[key]?.response || '').trim();
        return afterStatus === 'Declined' && beforeStatus !== 'Declined';
    });
    for (const [respKey, declInfo] of newlyDeclined) {
        try {
            const declinerId = String(declInfo?.memberId || respKey || '').trim();
            const declinerName = String(declInfo?.memberName || 'A Member').trim();
            const declinerPhone = String(declInfo?.memberPhone || '').trim();
            const declineNotes = String(declInfo?.notes || '').trim();
            const declinerLast10 = normalizeLast10(declinerPhone);
            const responsible = await resolveVisitResponsibleTargets(db, churchId, afterData, declinerId);
            const safeKey = (declinerId || 'member').replace(/[^a-zA-Z0-9_-]/g, '').slice(-24) || 'member';
            const notifDocId = `cc_visit_decline_${visitId}_${safeKey}`;
            const notifTitle = `❌ Visit Declined: ${declinerName}`;
            const reasonPart = declineNotes ? ` Reason: "${declineNotes}"` : '';
            const phonePart = declinerPhone ? ` (${declinerPhone})` : '';
            const notifBody = `${declinerName}${phonePart} declined the ${cellName} visit (${title}) scheduled for ${schedulePart} with ${visitors}.${reasonPart}`;
            await dispatchVisitLifecycleAlert({
                db,
                messaging,
                visitRef,
                churchId,
                visitId,
                notifDocId,
                type: 'care_cell_visit_declined',
                notifTitle,
                notifBody,
                targetRole: 'admin',
                recipientDocIds: responsible.docIds,
                tokens: responsible.tokens,
                extraPushData: {
                    cellId,
                    cellName,
                    visitDate,
                    visitTime,
                    visitors,
                    declinedByMemberId: declinerId,
                    declinedByMemberName: declinerName,
                    declinedByMemberPhone: declinerPhone,
                    declineNotes,
                },
                extraInAppFields: {
                    cellId,
                    cellName,
                    visitTitle: title,
                    visitDate,
                    visitTime,
                    visitors,
                    declinedByMemberId: declinerId,
                    declinedByMemberName: declinerName,
                    declinedByMemberPhone: declinerPhone,
                    declineNotes,
                    declinerPhoneLast10: declinerLast10,
                },
            });
        }
        catch (err) {
            console.error('Error processing care cell visit decline notification:', err);
        }
    }
    // 2. Member Confirmed responses -> Assigned Admin/Leader
    const newlyAccepted = Object.entries(afterResponses).filter(([key, afterVal]) => {
        const afterStatus = String(afterVal?.response || '').trim();
        const beforeStatus = String(beforeResponses[key]?.response || '').trim();
        return afterStatus === 'Accepted' && beforeStatus !== 'Accepted';
    });
    for (const [respKey, accInfo] of newlyAccepted) {
        try {
            const accepterId = String(accInfo?.memberId || respKey || '').trim();
            const accepterName = String(accInfo?.memberName || 'A Member').trim();
            const responsible = await resolveVisitResponsibleTargets(db, churchId, afterData, accepterId);
            const safeKey = (accepterId || 'member').replace(/[^a-zA-Z0-9_-]/g, '').slice(-24) || 'member';
            const notifDocId = `cc_visit_confirm_${visitId}_${safeKey}`;
            const notifTitle = `✅ Visit Confirmed: ${accepterName}`;
            const notifBody = `${accepterName} confirmed availability for the ${cellName} visit (${title}) on ${schedulePart}.`;
            await dispatchVisitLifecycleAlert({
                db,
                messaging,
                visitRef,
                churchId,
                visitId,
                notifDocId,
                type: 'care_cell_visit_confirmed',
                notifTitle,
                notifBody,
                targetRole: 'admin',
                recipientDocIds: responsible.docIds,
                tokens: responsible.tokens,
                extraPushData: { cellId, cellName, visitDate, visitTime, confirmedByMemberName: accepterName },
                extraInAppFields: { cellId, cellName, visitTitle: title, visitDate, visitTime, confirmedByMemberId: accepterId, confirmedByMemberName: accepterName },
            });
        }
        catch (err) {
            console.error('Error processing care cell visit confirmation notification:', err);
        }
    }
    // 3. Visit Status transitions (Completed -> Admin, Cancelled -> Member)
    const beforeVisitStatus = String(beforeData.status || '').trim();
    const afterVisitStatus = String(afterData.status || '').trim();
    if (afterVisitStatus === 'Completed' && beforeVisitStatus !== 'Completed') {
        try {
            const responsible = await resolveVisitResponsibleTargets(db, churchId, afterData);
            const notifDocId = `cc_visit_completed_${visitId}`;
            const notifTitle = `🏠 Visit Completed: ${title}`;
            const notifBody = `${cellName} visit (${title}) scheduled for ${schedulePart} with ${visitors} has been marked Completed.`;
            await dispatchVisitLifecycleAlert({
                db,
                messaging,
                visitRef,
                churchId,
                visitId,
                notifDocId,
                type: 'care_cell_visit_completed',
                notifTitle,
                notifBody,
                targetRole: 'admin',
                recipientDocIds: responsible.docIds,
                tokens: responsible.tokens,
                extraPushData: { cellId, cellName, visitDate, visitTime },
                extraInAppFields: { cellId, cellName, visitTitle: title, visitDate, visitTime, visitors },
            });
        }
        catch (err) {
            console.error('Error processing care cell visit completed notification:', err);
        }
    }
    if (afterVisitStatus === 'Cancelled' && beforeVisitStatus !== 'Cancelled') {
        try {
            const recipients = await resolveVisitTargetMemberRecipients(db, churchId, afterData);
            const notifDocId = `cc_visit_cancelled_${visitId}`;
            const notifTitle = `🚫 Visit Cancelled: ${title}`;
            const notifBody = `Your ${cellName} visit (${title}) on ${schedulePart} has been cancelled. Contact your Care Cell leader for details.`;
            await dispatchVisitLifecycleAlert({
                db,
                messaging,
                visitRef,
                churchId,
                visitId,
                notifDocId,
                type: 'care_cell_visit_cancelled',
                notifTitle,
                notifBody,
                targetRole: 'member',
                recipientDocIds: Array.from(recipients.docIdToPhone.keys()),
                tokens: recipients.tokens,
                extraPushData: { cellId, cellName, visitDate, visitTime },
                extraInAppFields: { cellId, cellName, visitTitle: title, visitDate, visitTime, visitors },
            });
        }
        catch (err) {
            console.error('Error processing care cell visit cancelled notification:', err);
        }
    }
});
function parseVisitTimeMinutes(timeStr) {
    const match = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
    if (!match || !match[1] || !match[2])
        return null;
    let hours = parseInt(match[1], 10);
    const mins = parseInt(match[2], 10);
    const meridiem = match[3]?.toUpperCase();
    if (meridiem === 'PM' && hours < 12)
        hours += 12;
    if (meridiem === 'AM' && hours === 12)
        hours = 0;
    if (hours < 0 || hours > 23 || mins < 0 || mins > 59)
        return null;
    return hours * 60 + mins;
}
/**
 * ⏰ SCHEDULED CARE CELL VISIT REMINDERS
 * Runs every 2 hours (Asia/Kolkata) to send deduplicated reminders for upcoming visits today or tomorrow.
 */
export const sendCareCellVisitReminders = onSchedule({ schedule: '0 */2 * * *', timeZone: 'Asia/Kolkata', region: 'asia-south1' }, async () => {
    const db = getFirestore();
    const messaging = getMessaging();
    const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
    const todayStr = nowIst.toISOString().slice(0, 10);
    const nowIstMinutes = nowIst.getUTCHours() * 60 + nowIst.getUTCMinutes();
    const tomorrowIst = new Date(nowIst.getTime() + 24 * 60 * 60 * 1000);
    const tomorrowStr = tomorrowIst.toISOString().slice(0, 10);
    const activeChurches = await getActiveChurches(db);
    for (const churchDoc of activeChurches) {
        const churchId = churchDoc.id;
        try {
            const visitsSnap = await db
                .collection('churches')
                .doc(churchId)
                .collection('careCellVisits')
                .where('visitDate', '>=', todayStr)
                .where('visitDate', '<=', tomorrowStr)
                .get();
            for (const vDoc of visitsSnap.docs) {
                const v = vDoc.data() || {};
                const st = String(v.status || '');
                if (!['Scheduled', 'Awaiting Confirmation', 'Confirmed'].includes(st))
                    continue;
                if (v.reminderSent === true)
                    continue;
                const visitDate = String(v.visitDate || '');
                const visitTime = String(v.visitTime || '');
                if (visitDate === todayStr) {
                    const visitMins = parseVisitTimeMinutes(visitTime);
                    if (visitMins !== null && nowIstMinutes > visitMins + 60) {
                        continue;
                    }
                }
                let claimedReminder = false;
                try {
                    claimedReminder = await db.runTransaction(async (tx) => {
                        const fresh = await tx.get(vDoc.ref);
                        if (!fresh.exists || fresh.data()?.reminderSent === true)
                            return false;
                        tx.update(vDoc.ref, {
                            reminderSent: true,
                            reminderSentAt: FieldValue.serverTimestamp(),
                        });
                        return true;
                    });
                }
                catch (_) {
                    claimedReminder = false;
                }
                if (!claimedReminder)
                    continue;
                const cellName = String(v.cellName || 'Care Cell').trim();
                const title = String(v.title || 'Pastoral Home Visit').trim();
                const schedulePart = `${formatVisitDateText(visitDate)}${visitTime ? ` at ${formatVisitTimeText(visitTime)}` : ''}`;
                const [memberRecipients, leaderRecipients] = await Promise.all([
                    resolveVisitTargetMemberRecipients(db, churchId, v),
                    resolveVisitResponsibleTargets(db, churchId, v),
                ]);
                // Avoid sending both a Member Reminder and a Leader Reminder to the same physical device/account
                const leaderTokenSet = new Set(leaderRecipients.tokens);
                const leaderDocIdSet = new Set(leaderRecipients.docIds);
                const memberOnlyTokens = memberRecipients.tokens.filter((tk) => !leaderTokenSet.has(tk));
                const memberOnlyDocIds = Array.from(memberRecipients.docIdToPhone.keys()).filter((id) => !leaderDocIdSet.has(id));
                await Promise.all([
                    memberOnlyTokens.length > 0 || memberOnlyDocIds.length > 0
                        ? dispatchVisitLifecycleAlert({
                            db,
                            messaging,
                            visitRef: vDoc.ref,
                            churchId,
                            visitId: vDoc.id,
                            notifDocId: `cc_visit_rem_member_${vDoc.id}`,
                            type: 'care_cell_visit_reminder',
                            notifTitle: `⏰ Visit Reminder: ${title}`,
                            notifBody: `Reminder: ${cellName} visit is scheduled for ${schedulePart}.`,
                            targetRole: 'member',
                            recipientDocIds: memberOnlyDocIds,
                            tokens: memberOnlyTokens,
                            extraPushData: { cellId: String(v.cellId || ''), cellName, visitDate, visitTime },
                            extraInAppFields: { cellId: String(v.cellId || ''), cellName, visitTitle: title, visitDate, visitTime },
                        })
                        : Promise.resolve(),
                    dispatchVisitLifecycleAlert({
                        db,
                        messaging,
                        visitRef: vDoc.ref,
                        churchId,
                        visitId: vDoc.id,
                        notifDocId: `cc_visit_rem_leader_${vDoc.id}`,
                        type: 'care_cell_visit_reminder',
                        notifTitle: `⏰ Upcoming Pastoral Visit: ${title}`,
                        notifBody: `Reminder: You have a ${cellName} visit (${title}) on ${schedulePart}.`,
                        targetRole: 'admin',
                        recipientDocIds: leaderRecipients.docIds,
                        tokens: leaderRecipients.tokens,
                        extraPushData: { cellId: String(v.cellId || ''), cellName, visitDate, visitTime },
                        extraInAppFields: { cellId: String(v.cellId || ''), cellName, visitTitle: title, visitDate, visitTime },
                    }),
                ]);
            }
        }
        catch (err) {
            console.warn(`Visit reminder scan failed for church ${churchId}:`, err);
        }
    }
});
// ─────────────────────────────────────────────────────────────────────────────
// ✨ TESTIMONY PUSH NOTIFICATIONS
// ─────────────────────────────────────────────────────────────────────────────
async function handleTestimonyAdminCreatedPush(testimony, churchId, testimonyId, snapRef) {
    if (!testimony)
        return;
    const status = String(testimony.status || '').trim();
    if (status && status !== 'Pending Review' && status !== 'Private')
        return;
    const db = getFirestore();
    const messaging = getMessaging();
    const docRef = snapRef || db.collection('churches').doc(churchId).collection('testimonies').doc(testimonyId);
    let lockAcquired = false;
    try {
        lockAcquired = await db.runTransaction(async (transaction) => {
            const snap = await transaction.get(docRef);
            if (!snap.exists)
                return false;
            if (snap.data()?.adminPushSent === true)
                return false;
            transaction.update(docRef, { adminPushSent: true, adminPushSentAt: FieldValue.serverTimestamp() });
            return true;
        });
    }
    catch (_) {
        if (testimony.adminPushSent === true)
            return;
    }
    if (!lockAcquired)
        return;
    const memberName = (testimony.memberName || 'Church Member').trim();
    const testimonyTitle = (testimony.title || 'Untitled').trim();
    const title = '✨ New Testimony Submitted!';
    const body = `${memberName} submitted a new testimony: "${testimonyTitle}". Please review it.`;
    const adminTokens = [];
    const adminUids = [];
    const addAdminToken = (tk) => {
        if (typeof tk === 'string' && tk.trim().length > 10 && !adminTokens.includes(tk.trim())) {
            adminTokens.push(tk.trim());
        }
    };
    try {
        const membersSnap = await db.collection('churches').doc(churchId).collection('members').get();
        membersSnap.forEach((doc) => {
            const m = doc.data();
            const role = String(m.userType || m.role || '').toLowerCase();
            const isAdminRole = role.includes('admin') ||
                role.includes('pastor') ||
                role.includes('super') ||
                Boolean(m.isAdmin) ||
                Boolean(m.isSuperAdmin);
            if (isAdminRole) {
                adminUids.push(doc.id);
                addAdminToken(m.fcmToken);
                if (Array.isArray(m.fcmTokens))
                    m.fcmTokens.forEach(addAdminToken);
            }
        });
        const churchDoc = await db.collection('churches').doc(churchId).get();
        if (churchDoc.exists) {
            const cData = churchDoc.data();
            const ownerUids = [cData?.adminUid, cData?.createdBy, cData?.pastorUid, cData?.ownerUid].filter(Boolean);
            for (const uid of ownerUids) {
                if (!adminUids.includes(uid)) {
                    adminUids.push(uid);
                }
            }
        }
        for (const uid of adminUids) {
            try {
                const uSnap = await db.collection('users').doc(uid).get();
                const uData = uSnap.data();
                if (uData) {
                    addAdminToken(uData.fcmToken);
                    if (Array.isArray(uData.fcmTokens))
                        uData.fcmTokens.forEach(addAdminToken);
                }
            }
            catch (_) { }
        }
    }
    catch (err) {
        console.error('Error fetching admin tokens for testimony:', err);
    }
    const notificationData = {
        type: 'testimony_admin',
        churchId: String(churchId),
        testimonyId: String(testimonyId),
        relatedId: String(testimonyId),
        id: String(testimonyId),
        memberName,
        screen: 'AdminRoot',
        targetTab: 'Testimonies',
        click_action: 'FLUTTER_NOTIFICATION_CLICK',
        channelId: 'church_alerts',
    };
    const uniqueAdminTokens = Array.from(new Set(adminTokens));
    if (uniqueAdminTokens.length > 0) {
        try {
            await messaging.sendEachForMulticast({
                notification: { title, body }, data: notificationData, tokens: uniqueAdminTokens,
                android: { priority: 'high', notification: { sound: 'default', priority: 'max', channelId: 'church_alerts', defaultSound: true, defaultVibrateTimings: true } },
                apns: { payload: { aps: { sound: 'default', badge: 1, contentAvailable: true } } },
            });
        }
        catch (err) {
            console.error('Error sending testimony admin multicast:', err);
        }
    }
    try {
        await messaging.send({
            notification: { title, body }, data: notificationData, topic: `church_${churchId}_admin`,
            android: { priority: 'high', notification: { sound: 'default', priority: 'max', channelId: 'church_alerts', defaultSound: true, defaultVibrateTimings: true } },
            apns: { payload: { aps: { sound: 'default', badge: 1, contentAvailable: true } } },
        });
    }
    catch (err) {
        console.error('Error sending testimony to admin topic:', err);
    }
    const notifDocId = `testimony_admin_${testimonyId}`;
    const notifPayload = {
        id: notifDocId,
        type: 'testimony_admin',
        targetRole: 'admin',
        recipientRole: 'admin',
        title,
        body,
        content: body,
        memberName,
        testimonyId: String(testimonyId),
        relatedId: String(testimonyId),
        churchId: String(churchId),
        privacy: testimony.privacy || 'Public',
        screen: 'AdminRoot',
        targetTab: 'Testimonies',
        read: false,
        createdAt: FieldValue.serverTimestamp(),
    };
    try {
        const writes = [
            db.collection('churches').doc(churchId).collection('notifications').doc(notifDocId).set(notifPayload, { merge: true }),
        ];
        const uniqueAdminUids = Array.from(new Set(adminUids.filter(Boolean)));
        uniqueAdminUids.forEach((uid) => {
            writes.push(db.collection('churches').doc(churchId).collection('members').doc(uid).collection('notifications').doc(notifDocId).set(notifPayload, { merge: true }));
        });
        await Promise.allSettled(writes);
    }
    catch (err) {
        console.error('Error writing testimony in-app notification:', err);
    }
}
async function handleTestimonyWorkflowUpdatedPush(before, after, churchId, testimonyId, snapRef) {
    if (!after)
        return;
    const db = getFirestore();
    const messaging = getMessaging();
    const memberName = (after.memberName || 'Church Member').trim();
    const testimonyTitle = (after.title || 'Testimony').trim();
    // Case 0: Resubmitted for review
    if (before?.status !== 'Pending Review' && after.status === 'Pending Review' && after.adminPushSent !== true) {
        await handleTestimonyAdminCreatedPush(after, churchId, testimonyId, snapRef);
    }
    // Case 1: Member status update (Approved/Rejected)
    const statusChanged = before?.status !== after.status;
    if (statusChanged && (after.status === 'Approved' || after.status === 'Rejected') && after.lastMemberNotifiedStatus !== after.status && after.memberId) {
        if (snapRef) {
            try {
                await snapRef.update({ lastMemberNotifiedStatus: after.status, lastMemberNotifiedAt: FieldValue.serverTimestamp() });
            }
            catch (_) { }
        }
        const memberTokens = [];
        try {
            const memberDoc = await db.collection('churches').doc(churchId).collection('members').doc(after.memberId).get();
            if (memberDoc.exists) {
                const mData = memberDoc.data() || {};
                if (mData.fcmToken && typeof mData.fcmToken === 'string' && mData.fcmToken.trim().length > 10)
                    memberTokens.push(mData.fcmToken.trim());
                if (Array.isArray(mData.fcmTokens))
                    mData.fcmTokens.forEach((tk) => { if (typeof tk === 'string' && tk.trim().length > 10)
                        memberTokens.push(tk.trim()); });
            }
        }
        catch (_) { }
        const isApproved = after.status === 'Approved';
        const title = isApproved ? '🎉 Testimony Approved!' : 'Testimony Review Update';
        const body = isApproved
            ? `Your testimony "${testimonyTitle}" has been approved by the church admin.`
            : `Your testimony "${testimonyTitle}" was reviewed.${after.rejectionReason ? ` Note: ${after.rejectionReason}` : ''}`;
        const uniqueTokens = Array.from(new Set(memberTokens));
        if (uniqueTokens.length > 0) {
            try {
                await messaging.sendEachForMulticast({
                    notification: { title, body },
                    data: { type: 'testimony_member_status', churchId, testimonyId, status: after.status, rejectionReason: after.rejectionReason || '', click_action: 'FLUTTER_NOTIFICATION_CLICK' },
                    tokens: uniqueTokens,
                    android: { priority: 'high', notification: { sound: 'default', channelId: 'church_alerts' } },
                    apns: { payload: { aps: { sound: 'default', badge: 1 } } },
                });
            }
            catch (err) {
                console.error('Error sending testimony member status push:', err);
            }
        }
        try {
            const memberBroadcast = {
                type: 'testimony_member_status', targetMemberId: after.memberId, title, body, content: body,
                testimonyId, relatedId: testimonyId, churchId, status: after.status, createdAt: FieldValue.serverTimestamp(),
            };
            await db.collection('churches').doc(churchId).collection('broadcasts').add(memberBroadcast);
            await db.collection('churches').doc(churchId).collection('members').doc(after.memberId).collection('notifications').add(memberBroadcast);
        }
        catch (_) { }
    }
    // Case 2: Published publicly – church-wide broadcast
    const isNewlyPublished = before?.status !== 'Published' && after.status === 'Published' && after.privacy === 'Public' && after.publicationPushSent !== true;
    if (isNewlyPublished) {
        if (snapRef) {
            try {
                await snapRef.update({ publicationPushSent: true, publicationPushSentAt: FieldValue.serverTimestamp() });
            }
            catch (_) { }
        }
        const title = '✨ New Testimony Shared!';
        const body = `${memberName} shared a testimony: "${testimonyTitle}". Tap to watch or read!`;
        const notificationData = {
            type: 'testimony_published', churchId, testimonyId, screen: 'TestimonyDetail', click_action: 'FLUTTER_NOTIFICATION_CLICK',
        };
        try {
            await messaging.send({ notification: { title, body }, data: notificationData, topic: `church_${churchId}`, android: { priority: 'high', notification: { sound: 'default', channelId: 'church_alerts' } }, apns: { payload: { aps: { sound: 'default', badge: 1 } } } });
        }
        catch (_) { }
        try {
            const membersSnap = await db.collection('churches').doc(churchId).collection('members').get();
            const allTokens = [];
            membersSnap.forEach((doc) => {
                const d = doc.data();
                if (d.fcmToken && typeof d.fcmToken === 'string' && d.fcmToken.trim().length > 10)
                    allTokens.push(d.fcmToken.trim());
                if (Array.isArray(d.fcmTokens))
                    d.fcmTokens.forEach((tk) => { if (typeof tk === 'string' && tk.trim().length > 10)
                        allTokens.push(tk.trim()); });
            });
            const uniqueTokens = Array.from(new Set(allTokens));
            for (let i = 0; i < uniqueTokens.length; i += 500) {
                await messaging.sendEachForMulticast({ notification: { title, body }, data: notificationData, tokens: uniqueTokens.slice(i, i + 500), android: { priority: 'high', notification: { sound: 'default', channelId: 'church_alerts' } }, apns: { payload: { aps: { sound: 'default', badge: 1 } } } });
            }
        }
        catch (_) { }
        try {
            const pubPayload = { type: 'testimony_published', title, body, content: body, testimonyId, relatedId: testimonyId, memberName, churchId, createdAt: FieldValue.serverTimestamp() };
            await db.collection('churches').doc(churchId).collection('broadcasts').add(pubPayload);
        }
        catch (_) { }
    }
}
export const onTestimonyCreatedAdmin = onDocumentCreated({ document: 'churches/{churchId}/testimonies/{testimonyId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    if (!(await isChurchActive(getFirestore(), event.params.churchId)))
        return;
    await handleTestimonyAdminCreatedPush(snap.data(), event.params.churchId, event.params.testimonyId, snap.ref);
});
export const onTestimonyUpdatedWorkflow = onDocumentUpdated({ document: 'churches/{churchId}/testimonies/{testimonyId}', region: 'asia-south1' }, async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    const snapRef = event.data?.after.ref;
    if (!after)
        return;
    if (!(await isChurchActive(getFirestore(), event.params.churchId)))
        return;
    await handleTestimonyWorkflowUpdatedPush(before, after, event.params.churchId, event.params.testimonyId, snapRef);
});
// ─────────────────────────────────────────────────────────────────────────────
// 🤝 VOLUNTEER PUSH NOTIFICATIONS
// ─────────────────────────────────────────────────────────────────────────────
async function resolveMemberPushTargets(db, churchId, memberId, memberPhone, memberEmail, directFcmToken) {
    const tokenSet = new Set();
    const docIdSet = new Set();
    const addToken = (t) => { if (typeof t === 'string' && t.trim().length > 10)
        tokenSet.add(t.trim()); };
    const addTokensFromArray = (arr) => { if (Array.isArray(arr))
        arr.forEach(addToken); };
    const extractFromDoc = (docSnap, trackDocId = true) => {
        if (docSnap && docSnap.exists) {
            if (trackDocId && docSnap.id)
                docIdSet.add(String(docSnap.id));
            const data = docSnap.data() || {};
            if (data.uid)
                docIdSet.add(String(data.uid));
            addToken(data.fcmToken);
            addTokensFromArray(data.fcmTokens);
        }
    };
    const cid = churchId || 'default';
    if (directFcmToken)
        addToken(directFcmToken);
    let resolvedPhone = memberPhone || '';
    let resolvedEmail = memberEmail || '';
    if (memberId) {
        docIdSet.add(String(memberId));
        try {
            const mSnap = await db.collection('churches').doc(cid).collection('members').doc(memberId).get();
            extractFromDoc(mSnap, true);
            if (mSnap.exists) {
                const mData = mSnap.data() || {};
                if (!resolvedPhone)
                    resolvedPhone = mData.phone || mData.mobile || '';
                if (!resolvedEmail)
                    resolvedEmail = mData.email || '';
            }
        }
        catch (_) { }
        try {
            const uSnap = await db.collection('users').doc(memberId).get();
            extractFromDoc(uSnap, true);
            if (uSnap.exists) {
                const uData = uSnap.data() || {};
                if (!resolvedPhone)
                    resolvedPhone = uData.phone || uData.mobile || '';
                if (!resolvedEmail)
                    resolvedEmail = uData.email || '';
            }
        }
        catch (_) { }
    }
    if (resolvedPhone) {
        const cleanPhone = String(resolvedPhone).replace(/[^\d+]/g, '');
        const last10 = cleanPhone.slice(-10);
        if (last10.length >= 7) {
            try {
                const snap = await db.collection('churches').doc(cid).collection('members').get();
                snap.forEach(d => {
                    const dData = d.data() || {};
                    if (String(dData.phone || dData.mobile || dData.phoneNumber || '').replace(/[^\d+]/g, '').endsWith(last10)) {
                        extractFromDoc(d, true);
                    }
                });
            }
            catch (_) { }
            if (tokenSet.size === 0 || docIdSet.size <= 1) {
                try {
                    const snap = await db.collection('users').get();
                    snap.forEach(d => {
                        const dData = d.data() || {};
                        if (String(dData.phone || dData.mobile || dData.phoneNumber || '').replace(/[^\d+]/g, '').endsWith(last10)) {
                            extractFromDoc(d, true);
                        }
                    });
                }
                catch (_) { }
            }
        }
    }
    if ((tokenSet.size === 0 || docIdSet.size <= 1) && resolvedEmail && resolvedEmail.includes('@')) {
        try {
            (await db.collection('churches').doc(cid).collection('members').where('email', '==', resolvedEmail.trim().toLowerCase()).limit(2).get()).forEach(d => extractFromDoc(d, true));
        }
        catch (_) { }
        try {
            (await db.collection('users').where('email', '==', resolvedEmail.trim().toLowerCase()).limit(2).get()).forEach(d => extractFromDoc(d, true));
        }
        catch (_) { }
    }
    return { tokens: Array.from(tokenSet), memberDocIds: Array.from(docIdSet) };
}
async function resolveVolunteerMemberTokens(db, churchId, memberId, memberPhone, memberEmail, memberName, directFcmToken) {
    const { tokens } = await resolveMemberPushTargets(db, churchId, memberId, memberPhone, memberEmail, directFcmToken);
    return tokens;
}
async function resolveVolunteerAdminTokens(db, churchId) {
    const tokenSet = new Set();
    const adminUidSet = new Set();
    const addToken = (t) => { if (typeof t === 'string' && t.trim().length > 10)
        tokenSet.add(t.trim()); };
    const cid = churchId || 'default';
    const checkMember = (doc) => {
        const m = doc.data() || {};
        const role = String(m.userType || m.role || '').toLowerCase();
        if (role.includes('admin') || role.includes('pastor') || role.includes('super') || role.includes('leader') || Boolean(m.isAdmin) || Boolean(m.isSuperAdmin)) {
            adminUidSet.add(doc.id);
            addToken(m.fcmToken);
            if (Array.isArray(m.fcmTokens))
                m.fcmTokens.forEach(addToken);
        }
    };
    try {
        (await db.collection('churches').doc(cid).collection('members').get()).forEach(checkMember);
    }
    catch (_) { }
    try {
        const cSnap = await db.collection('churches').doc(cid).get();
        if (cSnap.exists) {
            const cData = cSnap.data() || {};
            [cData.adminUid, cData.createdBy, cData.pastorUid, cData.ownerUid, ...(Array.isArray(cData.adminUids) ? cData.adminUids : [])].filter(Boolean).forEach((uid) => adminUidSet.add(uid));
        }
    }
    catch (_) { }
    for (const uid of Array.from(adminUidSet)) {
        try {
            const snap = await db.collection('users').doc(uid).get();
            if (snap.exists) {
                const d = snap.data() || {};
                addToken(d.fcmToken);
                if (Array.isArray(d.fcmTokens))
                    d.fcmTokens.forEach(addToken);
            }
        }
        catch (_) { }
    }
    try {
        (await db.collection('users').get()).forEach(doc => checkMember(doc));
    }
    catch (_) { }
    return { tokens: Array.from(tokenSet), adminUids: Array.from(adminUidSet) };
}
async function sendHighPriorityPush(messaging, tokens, title, body, data, channelId = 'church_alerts') {
    if (!tokens || tokens.length === 0)
        return { successCount: 0, failureCount: 0 };
    const uniqueTokens = Array.from(new Set(tokens.filter(t => typeof t === 'string' && t.trim().length > 10)));
    if (uniqueTokens.length === 0)
        return { successCount: 0, failureCount: 0 };
    let totalSuccess = 0, totalFailure = 0;
    for (let i = 0; i < uniqueTokens.length; i += 500) {
        const chunk = uniqueTokens.slice(i, i + 500);
        try {
            const res = await messaging.sendEachForMulticast({
                notification: { title, body },
                data: { ...data, title, body, channelId, sound: 'default', priority: 'high', click_action: 'FLUTTER_NOTIFICATION_CLICK' },
                tokens: chunk,
                android: { priority: 'high', notification: { title, body, sound: 'default', channelId, priority: 'max', defaultSound: true, defaultVibrateTimings: true, visibility: 'public', clickAction: 'FLUTTER_NOTIFICATION_CLICK' } },
                apns: { headers: { 'apns-priority': '10', 'apns-push-type': 'alert' }, payload: { aps: { alert: { title, body }, sound: 'default', badge: 1, contentAvailable: true } } },
            });
            totalSuccess += res.successCount;
            totalFailure += res.failureCount;
        }
        catch (_) {
            totalFailure += chunk.length;
        }
    }
    return { successCount: totalSuccess, failureCount: totalFailure };
}
async function writeVolunteerInAppNotifications(db, churchId, docId, payload, targetMemberIds) {
    const cid = churchId || 'default';
    const docData = { ...payload, churchId: cid, read: false, createdAt: FieldValue.serverTimestamp() };
    const writes = [
        db.collection('churches').doc(cid).collection('notifications').doc(docId).set(docData, { merge: true }),
        db.collection('churches').doc(cid).collection('broadcasts').doc(docId).set({ ...docData, silent: true }, { merge: true }),
    ];
    const memberIds = Array.isArray(targetMemberIds) ? Array.from(new Set(targetMemberIds.map(id => String(id || '').trim()).filter(Boolean))) : targetMemberIds ? [String(targetMemberIds).trim()].filter(Boolean) : [];
    for (const memberId of memberIds) {
        writes.push(db.collection('churches').doc(cid).collection('members').doc(memberId).collection('notifications').doc(docId).set(docData, { merge: true }));
    }
    const results = await Promise.allSettled(writes);
    for (const res of results) {
        if (res.status === 'rejected')
            console.error('Error writing volunteer in-app notification:', res.reason);
    }
}
function computeVolunteerAssignmentKey(data) {
    const raw = [data.assignedRole || '', data.assignedDate || '', data.assignedTimeSlot || '', data.assignedLocation || '', data.assignedResponsibility || ''].join('|');
    let hash = 5381;
    for (let i = 0; i < raw.length; i++)
        hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
    return hash.toString(36);
}
async function handleVolunteerApplicationAdminCreatedPush(appData, churchId, applicationId, snapRef) {
    if (!appData)
        return;
    const db = getFirestore();
    const messaging = getMessaging();
    const cid = churchId || 'default';
    if (appData.adminPushSent === true || appData.adminNotified === true)
        return;
    let memberName = (appData.memberName || '').trim();
    if (!memberName && appData.memberId) {
        try {
            const mDoc = await db.collection('churches').doc(cid).collection('members').doc(appData.memberId).get();
            if (mDoc.exists) {
                const m = mDoc.data();
                memberName = m?.name || m?.displayName || (m?.firstName ? `${m.firstName} ${m.lastName || ''}`.trim() : '');
            }
        }
        catch (_) { }
    }
    if (!memberName)
        memberName = 'A Church Member';
    const isEventVolunteer = appData.volunteerType === 'event';
    const eventName = (appData.eventTitle || 'Church Event').trim();
    const title = isEventVolunteer ? '📅 New Event Volunteer Application!' : '📋 New Volunteer Application!';
    const body = isEventVolunteer
        ? `${memberName} has applied to volunteer for ${eventName}. Please review the application.`
        : `${memberName} has submitted a new General Volunteer application. Please review the application.`;
    const { tokens: adminTokens, adminUids } = await resolveVolunteerAdminTokens(db, cid);
    const notificationData = {
        type: 'volunteer_application_admin', churchId: cid, applicationId, requestId: applicationId,
        volunteerType: appData.volunteerType || 'general', eventId: appData.eventId || '',
        eventTitle: isEventVolunteer ? eventName : '', memberName, screen: 'AdminRoot',
        targetTab: 'Volunteer Management', click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    if (adminTokens.length > 0)
        await sendHighPriorityPush(messaging, adminTokens, title, body, notificationData, 'church_alerts');
    try {
        await messaging.send({ notification: { title, body }, data: notificationData, topic: `church_${cid}_admin`, android: { priority: 'high', notification: { sound: 'default', channelId: 'church_alerts' } }, apns: { payload: { aps: { sound: 'default', badge: 1 } } } });
    }
    catch (_) { }
    await writeVolunteerInAppNotifications(db, cid, `vol_admin_${applicationId}`, {
        type: 'volunteer_application_admin', targetRole: 'admin', title, body, content: body, memberName,
        volunteerType: appData.volunteerType || 'general', eventId: appData.eventId || '',
        eventTitle: isEventVolunteer ? eventName : '', applicationId, referenceId: applicationId,
        referenceType: isEventVolunteer ? 'event_volunteer' : 'general_volunteer',
    }, adminUids);
    if (snapRef) {
        try {
            await snapRef.update({ adminPushSent: true, adminNotified: true, adminPushSentAt: FieldValue.serverTimestamp() });
        }
        catch (_) { }
    }
}
async function handleVolunteerApplicationWorkflowUpdatedPush(before, after, churchId, applicationId, snapRef) {
    if (!after)
        return;
    const db = getFirestore();
    const messaging = getMessaging();
    const cid = churchId || 'default';
    const isEventVolunteer = after.volunteerType === 'event';
    const eventName = (after.eventTitle || 'the church event').trim();
    const memberId = after.memberId;
    const memberTokens = await resolveVolunteerMemberTokens(db, cid, memberId, after.memberPhone, after.memberEmail, after.memberName, after.memberFcmToken || after.fcmToken);
    const currentStatus = String(after.status || '').toLowerCase().trim();
    const beforeStatus = String(before?.status || '').toLowerCase().trim();
    const isStatusDecision = currentStatus === 'approved' || currentStatus === 'rejected' || currentStatus === 'declined';
    const statusChanged = beforeStatus !== currentStatus;
    const currentAssignmentHash = [after.assignedRole || '', after.assignedDate || '', after.assignedTimeSlot || '', after.assignedLocation || '', after.assignedResponsibility || ''].join('|');
    if (isStatusDecision && after.lastNotifiedStatus !== currentStatus) {
        let title = '', body = '';
        if (currentStatus === 'approved') {
            title = '🎉 Volunteer Application Approved!';
            body = isEventVolunteer ? `Your application for ${eventName} has been approved.${after.assignedRole ? ` Assigned Role: ${after.assignedRole}.` : ''} Please check your event details.` : 'Your volunteer application has been approved. Thank you for your willingness to serve.';
        }
        else {
            title = 'Volunteer Application Update';
            const reasonPart = after.rejectionReason ? ` Reason: ${after.rejectionReason}` : ' Please check your application details.';
            body = isEventVolunteer ? `Your volunteer application for ${eventName} has not been approved.${reasonPart}` : `Your volunteer application has not been approved.${reasonPart}`;
        }
        const notificationData = { type: 'volunteer_application_member', churchId: cid, applicationId, status: currentStatus, volunteerType: after.volunteerType || 'general', eventId: after.eventId || '', eventTitle: isEventVolunteer ? eventName : '', screen: isEventVolunteer && after.eventId ? 'EventDetails' : 'Volunteer', click_action: 'FLUTTER_NOTIFICATION_CLICK' };
        if (memberTokens.length > 0)
            await sendHighPriorityPush(messaging, memberTokens, title, body, notificationData, 'church_alerts');
        if (memberId) {
            await writeVolunteerInAppNotifications(db, cid, `vol_status_${applicationId}_${currentStatus === 'declined' ? 'rejected' : currentStatus}`, {
                type: 'volunteer_application_member', recipientId: memberId, recipientRole: 'member', targetMemberId: memberId,
                targetPhone: after.memberPhone || '', title, body, content: body, status: currentStatus,
                volunteerType: after.volunteerType || 'general', eventId: after.eventId || '', eventTitle: isEventVolunteer ? eventName : '',
                applicationId, referenceId: applicationId, referenceType: isEventVolunteer ? 'event_volunteer' : 'general_volunteer',
            }, memberId);
        }
        if (snapRef) {
            try {
                const p = { lastNotifiedStatus: currentStatus, lastNotifiedStatusAt: FieldValue.serverTimestamp() };
                if (currentStatus === 'approved')
                    p.lastNotifiedAssignmentHash = currentAssignmentHash;
                await snapRef.update(p);
            }
            catch (_) { }
        }
    }
    const beforeAssignmentHash = [before?.assignedRole || '', before?.assignedDate || '', before?.assignedTimeSlot || '', before?.assignedLocation || '', before?.assignedResponsibility || ''].join('|');
    const assignmentChanged = currentStatus === 'approved' && !statusChanged && currentAssignmentHash.trim() !== '||||' && currentAssignmentHash !== beforeAssignmentHash && after.lastNotifiedAssignmentHash !== currentAssignmentHash;
    if (assignmentChanged) {
        const title = '⭐ You Have Been Assigned!';
        const roleText = after.assignedRole ? `as ${after.assignedRole}` : 'a volunteer';
        const body = `You have been assigned ${roleText} for ${eventName}.${after.assignedResponsibility ? ` Duty: ${after.assignedResponsibility}.` : ''} Please check your assignment details.`;
        const notificationData = { type: 'volunteer_assignment', churchId: cid, applicationId, eventId: after.eventId || '', assignedRole: after.assignedRole || '', assignedTimeSlot: after.assignedTimeSlot || '', assignedLocation: after.assignedLocation || '', screen: 'EventDetails', click_action: 'FLUTTER_NOTIFICATION_CLICK' };
        if (memberTokens.length > 0)
            await sendHighPriorityPush(messaging, memberTokens, title, body, notificationData, 'church_alerts');
        if (memberId) {
            const assignKey = computeVolunteerAssignmentKey({ assignedRole: after.assignedRole, assignedDate: after.assignedDate, assignedTimeSlot: after.assignedTimeSlot, assignedLocation: after.assignedLocation, assignedResponsibility: after.assignedResponsibility });
            await writeVolunteerInAppNotifications(db, cid, `vol_assign_${applicationId}_${assignKey}`, { type: 'volunteer_assignment', recipientId: memberId, recipientRole: 'member', targetMemberId: memberId, targetPhone: after.memberPhone || '', title, body, content: body, volunteerType: after.volunteerType || 'event', eventId: after.eventId || '', eventTitle: eventName, applicationId, referenceId: applicationId, referenceType: 'event_volunteer' }, memberId);
        }
        if (snapRef) {
            try {
                await snapRef.update({ lastNotifiedAssignmentHash: currentAssignmentHash, assignedAt: FieldValue.serverTimestamp() });
            }
            catch (_) { }
        }
    }
}
async function handleEventChangesForVolunteersPush(before, after, churchId, eventId) {
    if (!after)
        return;
    const db = getFirestore();
    const messaging = getMessaging();
    const cid = churchId || 'default';
    const isCancelled = !before?.isCancelled && after?.isCancelled === true;
    const dateChanged = before?.date !== after?.date;
    const timeChanged = (before?.time || before?.startTime) !== (after?.time || after?.startTime);
    const locationChanged = before?.location !== after?.location;
    if (!isCancelled && !dateChanged && !timeChanged && !locationChanged)
        return;
    try {
        const volSnap = await db.collection('churches').doc(cid).collection('volunteer_applications').where('eventId', '==', eventId).where('status', '==', 'approved').get();
        if (volSnap.empty)
            return;
        const eventName = (after.title || after.name || 'Church Event').trim();
        let title = '', body = '';
        if (isCancelled) {
            title = `⚠️ Event Cancelled: ${eventName}`;
            body = `The event "${eventName}" has been cancelled. Your volunteer assignment is cancelled. Thank you for your willingness to serve.`;
        }
        else {
            title = `📅 Volunteer Update: ${eventName}`;
            const changeParts = [];
            if (dateChanged && after.date)
                changeParts.push(`Date: ${after.date}`);
            if (timeChanged)
                changeParts.push(`Time: ${after.time || after.startTime}`);
            if (locationChanged && after.location)
                changeParts.push(`Location: ${after.location}`);
            body = `Details for "${eventName}" have changed (${changeParts.join(', ')}). Please check your updated volunteer assignment.`;
        }
        const allTokens = [];
        for (const vDoc of volSnap.docs) {
            const vd = vDoc.data();
            const mTokens = await resolveVolunteerMemberTokens(db, cid, vd.memberId, vd.memberPhone, vd.memberEmail, vd.memberName);
            allTokens.push(...mTokens);
        }
        const uniqueTokens = Array.from(new Set(allTokens));
        if (uniqueTokens.length > 0)
            await sendHighPriorityPush(messaging, uniqueTokens, title, body, { type: 'volunteer_event_change', churchId: cid, eventId, screen: 'EventDetails', isCancelled: String(isCancelled), click_action: 'FLUTTER_NOTIFICATION_CLICK' }, 'church_alerts');
        for (const vDoc of volSnap.docs) {
            const vd = vDoc.data();
            const mId = vd.memberId;
            if (!mId)
                continue;
            await writeVolunteerInAppNotifications(db, cid, `vol_event_${eventId}_${mId}`, { type: 'volunteer_event_change', recipientId: mId, recipientRole: 'member', targetMemberId: mId, targetPhone: vd.memberPhone || '', title, body, content: body, eventId, eventTitle: eventName, referenceId: vDoc.id, referenceType: 'event_volunteer' }, mId);
        }
    }
    catch (err) {
        console.error('Error dispatching event volunteer change pushes:', err);
    }
}
export const onVolunteerApplicationCreated = onDocumentCreated({ document: 'churches/{churchId}/volunteer_applications/{applicationId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    if (!(await isChurchActive(getFirestore(), event.params.churchId)))
        return;
    await handleVolunteerApplicationAdminCreatedPush(snap.data(), event.params.churchId, event.params.applicationId, snap.ref);
});
export const onVolunteerApplicationUpdated = onDocumentUpdated({ document: 'churches/{churchId}/volunteer_applications/{applicationId}', region: 'asia-south1' }, async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    const snapRef = event.data?.after.ref;
    if (!after)
        return;
    if (!(await isChurchActive(getFirestore(), event.params.churchId)))
        return;
    await handleVolunteerApplicationWorkflowUpdatedPush(before, after, event.params.churchId, event.params.applicationId, snapRef);
});
export const onEventUpdatedForVolunteers = onDocumentUpdated({ document: 'churches/{churchId}/events/{eventId}', region: 'asia-south1' }, async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!after)
        return;
    if (!(await isChurchActive(getFirestore(), event.params.churchId)))
        return;
    await handleEventChangesForVolunteersPush(before, after, event.params.churchId, event.params.eventId);
});
export const scheduledVolunteerReminders = onSchedule({ schedule: '0 * * * *', timeZone: 'Asia/Kolkata', region: 'asia-south1', maxInstances: 3 }, async () => {
    const db = getFirestore();
    const messaging = getMessaging();
    const now = new Date();
    try {
        const activeChurches = await getActiveChurches(db);
        for (const cDoc of activeChurches) {
            const churchId = cDoc.id;
            const eventsSnap = await db.collection('churches').doc(churchId).collection('events').where('volunteerEnabled', '==', true).get();
            if (eventsSnap.empty)
                continue;
            for (const eDoc of eventsSnap.docs) {
                const ev = eDoc.data();
                if (ev.isCancelled === true)
                    continue;
                const dateStr = ev.date;
                const timeStr = ev.time || ev.startTime || '10:00';
                if (!dateStr)
                    continue;
                let eventTimestamp;
                try {
                    eventTimestamp = new Date(`${dateStr}T${timeStr.includes(':') ? timeStr.split(' ')[0] : '10:00'}:00`).getTime();
                    if (isNaN(eventTimestamp))
                        eventTimestamp = new Date(dateStr).getTime();
                }
                catch (_) {
                    continue;
                }
                const diffHours = (eventTimestamp - now.getTime()) / (1000 * 60 * 60);
                const is24hWindow = diffHours >= 23 && diffHours <= 25;
                const is2hWindow = diffHours >= 1.4 && diffHours <= 2.6;
                if (!is24hWindow && !is2hWindow)
                    continue;
                const volSnap = await db.collection('churches').doc(churchId).collection('volunteer_applications').where('eventId', '==', eDoc.id).where('status', '==', 'approved').get();
                if (volSnap.empty)
                    continue;
                for (const vDoc of volSnap.docs) {
                    const vData = vDoc.data();
                    const remindersSent = vData.remindersSent || {};
                    let shouldSend = false, reminderType = '', title = '', body = '';
                    if (is24hWindow && !remindersSent.h24) {
                        shouldSend = true;
                        reminderType = '24h';
                        title = '⏰ Volunteer Reminder: Tomorrow!';
                        body = `You are scheduled to volunteer for ${ev.title || 'Church Event'} tomorrow. Date: ${dateStr}, Time: ${timeStr}, Role: ${vData.assignedRole || vData.preferredRole || 'Volunteer'}, Location: ${ev.location || 'Church'}.`;
                    }
                    else if (is2hWindow && !remindersSent.h2) {
                        shouldSend = true;
                        reminderType = '2h';
                        title = '🔔 Volunteer Reminder: In 2 Hours!';
                        body = `Reminder: You are scheduled to volunteer for ${ev.title || 'Church Event'} in 2 hours. Role: ${vData.assignedRole || vData.preferredRole || 'Volunteer'}, Location: ${ev.location || 'Church'}.`;
                    }
                    if (!shouldSend)
                        continue;
                    const updateField = reminderType === '24h' ? { 'remindersSent.h24': true, 'remindersSent.h24At': FieldValue.serverTimestamp() } : { 'remindersSent.h2': true, 'remindersSent.h2At': FieldValue.serverTimestamp() };
                    try {
                        await vDoc.ref.update(updateField);
                    }
                    catch (_) { }
                    const memberId = vData.memberId;
                    if (memberId) {
                        const tokens = await resolveVolunteerMemberTokens(db, churchId, memberId, vData.memberPhone, vData.memberEmail, vData.memberName);
                        if (tokens.length > 0)
                            await sendHighPriorityPush(messaging, tokens, title, body, { type: 'volunteer_reminder', churchId, eventId: eDoc.id, screen: 'EventDetails', click_action: 'FLUTTER_NOTIFICATION_CLICK' }, 'church_alerts');
                        await writeVolunteerInAppNotifications(db, churchId, `vol_rem_${reminderType}_${eDoc.id}_${memberId}`, { type: 'volunteer_reminder', recipientId: memberId, recipientRole: 'member', targetMemberId: memberId, targetPhone: vData.memberPhone || '', title, body, content: body, eventId: eDoc.id, eventTitle: ev.title || 'Church Event', referenceId: vDoc.id, referenceType: 'event_volunteer' }, memberId);
                    }
                }
            }
        }
    }
    catch (err) {
        console.error('Error in scheduledVolunteerReminders cron:', err);
    }
});
// ─────────────────────────────────────────────────────────────
// 💼 JOB CIRCLE NOTIFICATIONS (Applications & Opportunities)
// ─────────────────────────────────────────────────────────────
const JOB_CIRCLE_CLAIM_TTL_MS = 2 * 60 * 1000;
async function claimJobCircleNotificationLease(db, docRef, claimAtField, shouldSkip, claimFields = {}) {
    if (!docRef)
        return false;
    const nowMs = Date.now();
    return db.runTransaction(async (tx) => {
        const fresh = await tx.get(docRef);
        if (!fresh.exists)
            return false;
        const freshData = fresh.data() || {};
        if (shouldSkip(freshData, nowMs))
            return false;
        tx.update(docRef, {
            ...claimFields,
            [claimAtField]: nowMs,
        });
        return true;
    });
}
async function releaseJobCircleNotificationLease(docRef, fieldsToDelete) {
    if (!docRef || fieldsToDelete.length === 0)
        return;
    const payload = {};
    for (const field of fieldsToDelete) {
        payload[field] = FieldValue.delete();
    }
    await docRef.update(payload).catch(() => { });
}
async function resolveScopedChurchAdminTokens(db, churchId) {
    const cid = churchId || 'default';
    const tokenSet = new Set();
    const adminUidSet = new Set();
    const addToken = (t) => {
        if (typeof t === 'string' && t.trim().length > 10)
            tokenSet.add(t.trim());
    };
    try {
        const [membersSnap, churchSnap] = await Promise.all([
            db.collection('churches').doc(cid).collection('members').get(),
            db.collection('churches').doc(cid).get(),
        ]);
        membersSnap.forEach((doc) => {
            const m = doc.data() || {};
            const role = String(m.userType || m.role || '').toLowerCase();
            if (role.includes('admin') ||
                role.includes('pastor') ||
                role.includes('super') ||
                role.includes('leader') ||
                Boolean(m.isAdmin) ||
                Boolean(m.isSuperAdmin)) {
                adminUidSet.add(doc.id);
                addToken(m.fcmToken);
                if (Array.isArray(m.fcmTokens))
                    m.fcmTokens.forEach(addToken);
            }
        });
        if (churchSnap.exists) {
            const cData = churchSnap.data() || {};
            [cData.adminUid, cData.createdBy, cData.pastorUid, cData.ownerUid, ...(Array.isArray(cData.adminUids) ? cData.adminUids : [])]
                .filter(Boolean)
                .forEach((uid) => adminUidSet.add(String(uid).trim()));
        }
        const adminUids = Array.from(adminUidSet);
        if (adminUids.length > 0) {
            await Promise.all(adminUids.map(async (uid) => {
                try {
                    const snap = await db.collection('users').doc(uid).get();
                    if (snap.exists) {
                        const d = snap.data() || {};
                        addToken(d.fcmToken);
                        if (Array.isArray(d.fcmTokens))
                            d.fcmTokens.forEach(addToken);
                    }
                }
                catch (_) { }
            }));
        }
    }
    catch (_) { }
    return { tokens: Array.from(tokenSet), adminUids: Array.from(adminUidSet) };
}
async function sendScopedTopicPush(messaging, topic, title, body, data, channelId = 'church_alerts') {
    try {
        await messaging.send({
            notification: { title, body },
            data: {
                ...data,
                title,
                body,
                channelId,
                sound: 'default',
                priority: 'high',
                click_action: 'FLUTTER_NOTIFICATION_CLICK',
            },
            topic,
            android: {
                priority: 'high',
                notification: {
                    title,
                    body,
                    sound: 'default',
                    channelId,
                    priority: 'max',
                    defaultSound: true,
                    defaultVibrateTimings: true,
                    visibility: 'public',
                    clickAction: 'FLUTTER_NOTIFICATION_CLICK',
                },
            },
            apns: {
                headers: { 'apns-priority': '10', 'apns-push-type': 'alert' },
                payload: { aps: { alert: { title, body }, sound: 'default', badge: 1, contentAvailable: true } },
            },
        });
        return true;
    }
    catch (_) {
        return false;
    }
}
async function writeChurchAndMemberNotifications(db, churchId, docId, payload, targetMemberIds) {
    const cid = churchId || 'default';
    const docData = { ...payload, churchId: cid, read: false, createdAt: FieldValue.serverTimestamp() };
    const writes = [
        db.collection('churches').doc(cid).collection('notifications').doc(docId).set(docData, { merge: true }),
    ];
    const memberIds = Array.isArray(targetMemberIds)
        ? Array.from(new Set(targetMemberIds.map((id) => String(id || '').trim()).filter(Boolean)))
        : targetMemberIds
            ? [String(targetMemberIds).trim()].filter(Boolean)
            : [];
    for (const memberId of memberIds) {
        writes.push(db.collection('churches').doc(cid).collection('members').doc(memberId).collection('notifications').doc(docId).set(docData, { merge: true }));
    }
    const results = await Promise.allSettled(writes);
    return results.some((r) => r.status === 'fulfilled');
}
async function handleJobOpportunityPublishedPush(data, churchId, opportunityId, snapRef) {
    if (!data || data.status !== 'approved')
        return;
    const cid = churchId || 'default';
    const db = getFirestore();
    const messaging = getMessaging();
    if (snapRef) {
        const shouldSend = await claimJobCircleNotificationLease(db, snapRef, 'approvedNotificationClaimAt', (freshData, nowMs) => freshData.status !== 'approved' ||
            freshData.approvedNotificationSent === true ||
            (typeof freshData.approvedNotificationClaimAt === 'number' &&
                nowMs - freshData.approvedNotificationClaimAt < JOB_CIRCLE_CLAIM_TTL_MS));
        if (!shouldSend)
            return;
    }
    else if (data.approvedNotificationSent === true) {
        return;
    }
    try {
        const churchSnap = await db.collection('churches').doc(cid).get().catch(() => null);
        const churchName = String(churchSnap?.data()?.name || 'Your Church').trim();
        const oppTitle = data.title || 'Ministry Volunteer';
        const categoryText = data.categoryName ? ` in ${data.categoryName}` : '';
        const title = '💼 New Ministry Opportunity Open!';
        const body = `${churchName} is inviting members to serve in "${oppTitle}"${categoryText}. Tap to view details and submit your calling!`;
        const tokenSet = new Set();
        const addTokens = (docData) => {
            if (!docData)
                return;
            if (Array.isArray(docData.fcmTokens)) {
                docData.fcmTokens.forEach((tk) => {
                    if (typeof tk === 'string' && tk.trim().length > 10)
                        tokenSet.add(tk.trim());
                });
            }
            if (typeof docData.fcmToken === 'string' && docData.fcmToken.trim().length > 10) {
                tokenSet.add(docData.fcmToken.trim());
            }
        };
        try {
            const membersSnap = await db.collection('churches').doc(cid).collection('members').get();
            membersSnap.forEach((mDoc) => addTokens(mDoc.data()));
        }
        catch (_) { }
        try {
            const usersSnap = await db.collection('users').where('primaryChurchId', '==', cid).get();
            usersSnap.forEach((uDoc) => addTokens(uDoc.data()));
        }
        catch (_) { }
        const memberTokens = Array.from(tokenSet);
        const pushData = {
            type: 'job_opportunity_new',
            churchId: cid,
            opportunityId,
            targetTab: 'Job Circle',
            screen: 'OpportunityDetailScreen',
            click_action: 'FLUTTER_NOTIFICATION_CLICK',
        };
        let pushDelivered = false;
        if (memberTokens.length > 0) {
            const pushRes = await sendHighPriorityPush(messaging, memberTokens, title, body, pushData, 'church_alerts');
            pushDelivered = pushRes.successCount > 0;
        }
        else {
            pushDelivered = await sendScopedTopicPush(messaging, `church_${cid}`, title, body, pushData, 'church_alerts');
        }
        await db
            .collection('churches')
            .doc(cid)
            .collection('notifications')
            .doc(`job_opp_${opportunityId}`)
            .set({
            type: 'job_opportunity_new',
            churchId: cid,
            title,
            body,
            content: body,
            opportunityId,
            opportunityTitle: oppTitle,
            categoryName: data.categoryName || '',
            referenceId: opportunityId,
            referenceType: 'job_circle_opportunity',
            createdAt: FieldValue.serverTimestamp(),
            read: false,
        }, { merge: true });
        if (!pushDelivered) {
            throw new Error(`[JobCircle] Opportunity FCM push failed for ${opportunityId}`);
        }
        if (snapRef) {
            await snapRef.update({
                approvedNotificationSent: true,
                approvedNotificationSentAt: FieldValue.serverTimestamp(),
                approvedNotificationClaimAt: FieldValue.delete(),
            });
        }
    }
    catch (err) {
        await releaseJobCircleNotificationLease(snapRef, ['approvedNotificationClaimAt']);
        console.error('[JobCircle] Error broadcasting new opportunity push:', err);
        throw err;
    }
}
export const onJobApplicationCreated = onDocumentCreated({ document: 'churches/{churchId}/job_circle_applications/{applicationId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const data = snap.data();
    const churchId = event.params.churchId;
    const applicationId = event.params.applicationId;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const messaging = getMessaging();
    const shouldSend = await claimJobCircleNotificationLease(db, snap.ref, 'adminPushClaimAt', (freshData, nowMs) => freshData.adminPushSent === true ||
        (typeof freshData.adminPushClaimAt === 'number' &&
            nowMs - freshData.adminPushClaimAt < JOB_CIRCLE_CLAIM_TTL_MS));
    if (!shouldSend)
        return;
    try {
        const applicantName = data.memberName || 'A church member';
        const roleTitle = data.opportunityTitle || 'Ministry Position';
        const title = '💼 New Ministry Application!';
        const body = `${applicantName} has applied for "${roleTitle}". Please review their calling and attached CV.`;
        const { tokens: adminTokens, adminUids } = await resolveScopedChurchAdminTokens(db, churchId);
        const pushData = {
            type: 'job_application_admin',
            churchId,
            applicationId,
            opportunityId: data.opportunityId || '',
            targetTab: 'Job Circle',
            screen: 'AdminRoot',
            click_action: 'FLUTTER_NOTIFICATION_CLICK',
        };
        let pushDelivered = false;
        if (adminTokens.length > 0) {
            const pushRes = await sendHighPriorityPush(messaging, adminTokens, title, body, pushData, 'church_alerts');
            pushDelivered = pushRes.successCount > 0;
        }
        else if (adminUids.length === 0) {
            pushDelivered = await sendScopedTopicPush(messaging, `church_${churchId}_admin`, title, body, pushData, 'church_alerts');
        }
        else {
            pushDelivered = true;
        }
        const inAppDelivered = await writeChurchAndMemberNotifications(db, churchId, `job_admin_${applicationId}`, {
            type: 'job_application_admin',
            targetRole: 'admin',
            recipientRole: 'admin',
            requiredAdminModule: 'job_circle',
            targetTab: 'Job Circle',
            screen: 'AdminRoot',
            title,
            body,
            content: body,
            memberName: applicantName,
            applicationId,
            opportunityId: data.opportunityId || '',
            opportunityTitle: roleTitle,
            applicantName,
            referenceType: 'job_circle_application',
            referenceId: applicationId,
        }, adminUids);
        if (!pushDelivered || !inAppDelivered) {
            throw new Error(`[JobCircle] Incomplete admin notification delivery for application ${applicationId}`);
        }
        await snap.ref.update({
            adminPushSent: true,
            adminPushSentAt: FieldValue.serverTimestamp(),
            adminPushClaimAt: FieldValue.delete(),
        });
    }
    catch (err) {
        await releaseJobCircleNotificationLease(snap.ref, ['adminPushClaimAt']);
        console.error('[JobCircle] Error handling onJobApplicationCreated push:', err);
        throw err;
    }
});
export const onJobApplicationUpdated = onDocumentUpdated({ document: 'churches/{churchId}/job_circle_applications/{applicationId}', region: 'asia-south1' }, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const before = change.before.data();
    const after = change.after.data();
    const churchId = event.params.churchId;
    const applicationId = event.params.applicationId;
    if (!before || !after)
        return;
    if (before.status === after.status)
        return;
    const status = String(after.status || '').trim();
    if (!status || status === 'withdrawn' || status === 'submitted')
        return;
    if (after.lastNotifiedStatus === status)
        return;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const messaging = getMessaging();
    const memberId = after.memberId || '';
    const roleTitle = after.opportunityTitle || 'Ministry Position';
    let title = '💼 Ministry Application Update';
    let body = `Your application for "${roleTitle}" has been updated to ${status.replace(/_/g, ' ').toUpperCase()}.`;
    if (status === 'under_review') {
        title = '🔍 Application Under Review';
        body = `Your application for "${roleTitle}" is now prayerfully under review by church ministry leaders.`;
    }
    else if (status === 'meeting_scheduled') {
        title = '📅 Ministry Interview / Meeting Scheduled!';
        const dateStr = after.meetingDate ? ` on ${after.meetingDate}` : '';
        const timeStr = after.meetingTime ? ` at ${after.meetingTime}` : '';
        const locStr = after.meetingLocation ? ` (${after.meetingLocation})` : '';
        body = `A ministry interview has been scheduled for your application for "${roleTitle}"${dateStr}${timeStr}${locStr}. Tap to view full details.`;
    }
    else if (status === 'selected') {
        title = '🎉 Congratulations! You have been Selected!';
        body = `Congratulations! You have been selected to serve in "${roleTitle}". Welcome to the ministry team!`;
    }
    else if (status === 'shortlisted') {
        title = '⭐ Application Shortlisted!';
        body = `Your application for "${roleTitle}" has been shortlisted by church ministry leaders.`;
    }
    else if (status === 'rejected') {
        title = '📋 Ministry Application Update';
        const reasonStr = after.adminNotes ? ` Note: ${after.adminNotes}` : '';
        body = `Thank you for your heart to serve. Your application for "${roleTitle}" has not been selected at this time.${reasonStr}`;
    }
    const shouldSend = await claimJobCircleNotificationLease(db, change.after.ref, 'statusNotifyClaimAt', (freshData, nowMs) => freshData.status !== status ||
        freshData.lastNotifiedStatus === status ||
        (freshData.statusNotifyClaimStatus === status &&
            typeof freshData.statusNotifyClaimAt === 'number' &&
            nowMs - freshData.statusNotifyClaimAt < JOB_CIRCLE_CLAIM_TTL_MS), { statusNotifyClaimStatus: status });
    if (!shouldSend)
        return;
    try {
        const tokens = await resolveVolunteerMemberTokens(db, churchId, memberId, after.memberPhone, after.memberEmail, after.memberName, after.memberFcmToken || after.fcmToken);
        let pushDelivered = tokens.length === 0;
        if (tokens.length > 0) {
            const pushRes = await sendHighPriorityPush(messaging, tokens, title, body, {
                type: 'job_application_member',
                churchId,
                applicationId,
                opportunityId: after.opportunityId || '',
                status,
                screen: after.opportunityId ? 'OpportunityDetailScreen' : 'JobCircle',
                click_action: 'FLUTTER_NOTIFICATION_CLICK',
            }, 'church_alerts');
            pushDelivered = pushRes.successCount > 0;
        }
        const inAppDelivered = await writeChurchAndMemberNotifications(db, churchId, `job_status_${applicationId}_${status}`, {
            type: 'job_application_member',
            recipientId: memberId,
            recipientRole: 'member',
            targetMemberId: memberId,
            targetPhone: after.memberPhone || '',
            title,
            body,
            content: body,
            applicationId,
            opportunityId: after.opportunityId || '',
            opportunityTitle: roleTitle,
            status,
            referenceType: 'job_circle_application',
            referenceId: applicationId,
        }, memberId);
        if (!pushDelivered || !inAppDelivered) {
            throw new Error(`[JobCircle] Incomplete member status delivery for ${applicationId} -> ${status}`);
        }
        await db.runTransaction(async (tx) => {
            const fresh = await tx.get(change.after.ref);
            if (!fresh.exists)
                return;
            const freshData = fresh.data() || {};
            const updatePayload = {};
            if (freshData.status === status) {
                updatePayload.lastNotifiedStatus = status;
                updatePayload.lastNotifiedStatusAt = FieldValue.serverTimestamp();
            }
            if (freshData.statusNotifyClaimStatus === status) {
                updatePayload.statusNotifyClaimStatus = FieldValue.delete();
                updatePayload.statusNotifyClaimAt = FieldValue.delete();
            }
            if (Object.keys(updatePayload).length > 0) {
                tx.update(change.after.ref, updatePayload);
            }
        });
    }
    catch (err) {
        await db
            .runTransaction(async (tx) => {
            const fresh = await tx.get(change.after.ref);
            if (!fresh.exists)
                return;
            const freshData = fresh.data() || {};
            if (freshData.statusNotifyClaimStatus === status) {
                tx.update(change.after.ref, {
                    statusNotifyClaimStatus: FieldValue.delete(),
                    statusNotifyClaimAt: FieldValue.delete(),
                });
            }
        })
            .catch(() => { });
        console.error('[JobCircle] Error handling onJobApplicationUpdated push:', err);
        throw err;
    }
});
export const onJobOpportunityCreated = onDocumentCreated({ document: 'churches/{churchId}/job_circle_opportunities/{opportunityId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const data = snap.data();
    const churchId = event.params.churchId;
    const opportunityId = event.params.opportunityId;
    if (!(await isChurchActive(getFirestore(), churchId)))
        return;
    if (data.status !== 'approved')
        return;
    await handleJobOpportunityPublishedPush(data, churchId, opportunityId, snap.ref);
});
export const onJobOpportunityUpdated = onDocumentUpdated({ document: 'churches/{churchId}/job_circle_opportunities/{opportunityId}', region: 'asia-south1' }, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const before = change.before.data();
    const after = change.after.data();
    const churchId = event.params.churchId;
    const opportunityId = event.params.opportunityId;
    if (!after)
        return;
    if (!(await isChurchActive(getFirestore(), churchId)))
        return;
    if (before?.status !== 'approved' && after.status === 'approved') {
        await handleJobOpportunityPublishedPush(after, churchId, opportunityId, change.after.ref);
    }
});
// ─────────────────────────────────────────────────────────────
// 🧒 KIDS MINISTRY NOTIFICATIONS (Check-In, Check-Out, Absent, Safety)
// ─────────────────────────────────────────────────────────────
async function resolveKidsParentTargetsAndTokens(db, churchId, record) {
    let targetMemberId = String(record?.parentMemberId || '').trim();
    let targetAccountId = String(record?.familyId || '').trim();
    let targetPhone = String(record?.parentPhone || '').trim();
    const childDocId = String(record?.childDocId || '').trim();
    if ((!targetMemberId && !targetAccountId && !targetPhone) && childDocId) {
        try {
            const childSnap = await db
                .collection('churches')
                .doc(churchId)
                .collection('kids_children')
                .doc(childDocId)
                .get();
            if (childSnap.exists) {
                const cData = childSnap.data() || {};
                targetMemberId = String(cData.parentMemberId || '').trim();
                targetAccountId = String(cData.familyId || '').trim();
                targetPhone = String(cData.parentPhone || '').trim();
            }
        }
        catch (_) { }
    }
    const tokenSet = new Set();
    const addTokens = (d) => {
        if (!d)
            return;
        if (typeof d.fcmToken === 'string' && d.fcmToken.trim().length > 10) {
            tokenSet.add(d.fcmToken.trim());
        }
        if (Array.isArray(d.fcmTokens)) {
            d.fcmTokens.forEach((tk) => {
                if (typeof tk === 'string' && tk.trim().length > 10)
                    tokenSet.add(tk.trim());
            });
        }
    };
    const targetDigits = targetPhone.replace(/\D/g, '').slice(-10);
    const matchesParent = (docId, d) => {
        if (!d)
            return false;
        if (targetMemberId && (docId === targetMemberId || d.id === targetMemberId || d.uid === targetMemberId)) {
            return true;
        }
        if (targetAccountId && (d.accountId === targetAccountId || docId === targetAccountId)) {
            return !d.isKidMember;
        }
        if (targetDigits.length >= 10) {
            const mDigits = String(d.phone || d.mobile || d.MobilePhone || '').replace(/\D/g, '').slice(-10);
            if (mDigits && mDigits === targetDigits)
                return true;
        }
        return false;
    };
    try {
        const membersSnap = await db.collection('churches').doc(churchId).collection('members').get();
        membersSnap.forEach((mDoc) => {
            const d = mDoc.data();
            if (matchesParent(mDoc.id, d))
                addTokens(d);
        });
    }
    catch (_) { }
    try {
        const usersSnap = await db.collection('users').where('primaryChurchId', '==', churchId).get();
        usersSnap.forEach((uDoc) => {
            const u = uDoc.data();
            if (u && matchesParent(uDoc.id, u))
                addTokens(u);
        });
    }
    catch (_) { }
    return {
        targetMemberId,
        targetAccountId,
        targetPhone,
        tokens: Array.from(tokenSet),
    };
}
async function dispatchKidsAttendanceParentPush(params) {
    const db = getFirestore();
    const messaging = getMessaging();
    const { churchId, docId, type, title, body, record } = params;
    const targetInfo = await resolveKidsParentTargetsAndTokens(db, churchId, record);
    if (!targetInfo.targetMemberId && !targetInfo.targetAccountId && !targetInfo.targetPhone) {
        return;
    }
    await db
        .collection('churches')
        .doc(churchId)
        .collection('notifications')
        .doc(docId)
        .set({
        type,
        churchId,
        title,
        body,
        content: body,
        targetMemberId: targetInfo.targetMemberId,
        targetAccountId: targetInfo.targetAccountId,
        targetPhone: targetInfo.targetPhone,
        childDocId: String(record?.childDocId || ''),
        childId: String(record?.childId || ''),
        childName: String(record?.childName || ''),
        programSessionId: String(record?.programSessionId || ''),
        programTitle: String(record?.programTitle || ''),
        screen: 'KidsMinistry',
        initialCategory: 'attendance',
        read: false,
        createdAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    if (targetInfo.tokens.length > 0) {
        await sendHighPriorityPush(messaging, targetInfo.tokens, title, body, {
            type,
            churchId,
            childDocId: String(record?.childDocId || ''),
            programSessionId: String(record?.programSessionId || ''),
            initialCategory: 'attendance',
            screen: 'KidsMinistry',
            click_action: 'FLUTTER_NOTIFICATION_CLICK',
        }, 'church_alerts');
    }
}
export const onKidsSessionCreated = onDocumentCreated({ document: 'churches/{churchId}/kids_sessions/{sessionId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const data = snap.data() || {};
    if (data.checkInPushSent === true || data.status !== 'active')
        return;
    const churchId = event.params.churchId;
    if (!(await isChurchActive(getFirestore(), churchId)))
        return;
    const sessionId = event.params.sessionId;
    const childName = data.childName || 'Your child';
    const programTitle = data.programTitle || 'Sunday School';
    const className = data.className || programTitle;
    const pickupCode = data.pickupCode ? ` Pickup Code: ${data.pickupCode}.` : '';
    try {
        await snap.ref.update({ checkInPushSent: true, checkInPushSentAt: FieldValue.serverTimestamp() });
        await dispatchKidsAttendanceParentPush({
            churchId,
            docId: `kids_in_${sessionId}`,
            type: 'kids_check_in',
            title: `Checked In: ${childName}`,
            body: `${childName} safely checked into ${programTitle} (${className}).${pickupCode}`,
            record: data,
        });
    }
    catch (err) {
        console.error(`[KidsMinistry] Error sending check-in push for ${sessionId}:`, err);
    }
});
export const onKidsSessionUpdated = onDocumentUpdated({ document: 'churches/{churchId}/kids_sessions/{sessionId}', region: 'asia-south1' }, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    if (before.status === 'checked_out' || after.status !== 'checked_out')
        return;
    if (after.checkOutPushSent === true)
        return;
    const churchId = event.params.churchId;
    if (!(await isChurchActive(getFirestore(), churchId)))
        return;
    const sessionId = event.params.sessionId;
    const childName = after.childName || 'Your child';
    const programTitle = after.programTitle || 'Sunday School';
    const guardianName = after.checkedOutByName || 'an authorized guardian';
    try {
        await change.after.ref.update({ checkOutPushSent: true, checkOutPushSentAt: FieldValue.serverTimestamp() });
        await dispatchKidsAttendanceParentPush({
            churchId,
            docId: `kids_out_${sessionId}`,
            type: 'kids_check_out',
            title: `Checked Out: ${childName}`,
            body: `${childName} was safely checked out from ${programTitle} and handed over to ${guardianName}.`,
            record: after,
        });
    }
    catch (err) {
        console.error(`[KidsMinistry] Error sending check-out push for ${sessionId}:`, err);
    }
});
export const onKidsAttendanceAbsentCreated = onDocumentCreated({ document: 'churches/{churchId}/kids_attendance/{attendanceId}', region: 'asia-south1' }, async (event) => {
    const snap = event.data;
    if (!snap)
        return;
    const data = snap.data() || {};
    if (data.status !== 'absent' || data.absentPushSent === true)
        return;
    const churchId = event.params.churchId;
    const attendanceId = event.params.attendanceId;
    const programSessionId = String(data.programSessionId || '').trim();
    if (!programSessionId)
        return;
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    try {
        const progSnap = await db
            .collection('churches')
            .doc(churchId)
            .collection('kids_program_sessions')
            .doc(programSessionId)
            .get();
        if (!progSnap.exists || progSnap.data()?.attendanceFinalized !== true)
            return;
        await snap.ref.update({ absentPushSent: true, absentPushSentAt: FieldValue.serverTimestamp() });
        const childName = data.childName || 'Your child';
        const programTitle = data.programTitle || 'Sunday School';
        const dateStr = data.sessionDate || '';
        await dispatchKidsAttendanceParentPush({
            churchId,
            docId: `kids_absent_${programSessionId}_${data.childDocId || attendanceId}`,
            type: 'kids_absent',
            title: `Absent Notice: ${childName}`,
            body: `${childName} was marked absent for ${programTitle}${dateStr ? ` (${dateStr})` : ''} after attendance was finalized.`,
            record: data,
        });
    }
    catch (err) {
        console.error(`[KidsMinistry] Error sending absent push for ${attendanceId}:`, err);
    }
});
function buildKidsSafetySignature(record) {
    if (!record)
        return '';
    return JSON.stringify({
        consentPermissions: record.consentPermissions || null,
        parentConsentStatus: record.parentConsentStatus || '',
        parentConsentConfirmed: Boolean(record.parentConsentConfirmed),
        guardians: Array.isArray(record.guardians) ? record.guardians : [],
        medical: record.medical || null,
        notes: String(record.notes || '').trim(),
    });
}
export const onKidsChildSafetyUpdated = onDocumentUpdated({ document: 'churches/{churchId}/kids_children/{childDocId}', region: 'asia-south1' }, async (event) => {
    const change = event.data;
    if (!change)
        return;
    const before = change.before.data() || {};
    const after = change.after.data() || {};
    if (buildKidsSafetySignature(before) === buildKidsSafetySignature(after))
        return;
    const churchId = event.params.churchId;
    const childDocId = event.params.childDocId;
    const childName = String(after.fullName || after.firstName || 'Child').trim();
    const updaterName = String(after.consentPermissions?.updatedByName || after.parentName || 'Parent').trim();
    const db = getFirestore();
    if (!(await isChurchActive(db, churchId)))
        return;
    const messaging = getMessaging();
    try {
        const { adminUids, tokens: adminTokens } = await resolveScopedChurchAdminTokens(db, churchId);
        const targetUidSet = new Set(adminUids);
        const targetPhoneSet = new Set();
        const tokenSet = new Set(adminTokens);
        const addDocTokens = (d) => {
            if (!d)
                return;
            if (typeof d.fcmToken === 'string' && d.fcmToken.trim().length > 10)
                tokenSet.add(d.fcmToken.trim());
            if (Array.isArray(d.fcmTokens)) {
                d.fcmTokens.forEach((t) => {
                    if (typeof t === 'string' && t.trim().length > 10)
                        tokenSet.add(t.trim());
                });
            }
        };
        const [teachersSnap, membersSnap] = await Promise.all([
            db.collection('churches').doc(churchId).collection('kids_teachers').get().catch(() => null),
            db.collection('churches').doc(churchId).collection('members').get().catch(() => null),
        ]);
        const activeTeachers = [];
        teachersSnap?.docs?.forEach((tDoc) => {
            const t = tDoc.data() || {};
            if (t.status === 'on_leave' || t.isActive === false)
                return;
            const phone10 = normalizeLast10(t.phone);
            if (phone10)
                targetPhoneSet.add(phone10);
            if (t.memberId)
                targetUidSet.add(String(t.memberId).trim());
            activeTeachers.push({
                memberId: String(t.memberId || '').trim(),
                phone10,
                email: String(t.email || '').trim().toLowerCase(),
            });
        });
        if (activeTeachers.length > 0 && membersSnap) {
            const teacherMemberUids = [];
            membersSnap.docs.forEach((mDoc) => {
                const m = mDoc.data() || {};
                const mPhone10 = normalizeLast10(m.phone || m.mobile);
                const mEmail = String(m.email || '').trim().toLowerCase();
                const matched = activeTeachers.some((t) => (t.memberId && (mDoc.id === t.memberId || m.id === t.memberId || m.uid === t.memberId)) ||
                    (t.phone10 && mPhone10 && t.phone10 === mPhone10) ||
                    (t.email && mEmail && t.email === mEmail));
                if (matched) {
                    targetUidSet.add(mDoc.id);
                    if (m.uid)
                        targetUidSet.add(String(m.uid));
                    teacherMemberUids.push(mDoc.id);
                    addDocTokens(m);
                }
            });
            await Promise.all(Array.from(new Set(teacherMemberUids)).map(async (uid) => {
                const uSnap = await db.collection('users').doc(uid).get().catch(() => null);
                if (uSnap?.exists)
                    addDocTokens(uSnap.data());
            }));
        }
        const targetUids = Array.from(targetUidSet);
        const targetPhones = Array.from(targetPhoneSet);
        const tokens = Array.from(tokenSet);
        if (targetUids.length === 0 && targetPhones.length === 0)
            return;
        const title = `🛡️ Safety & Consent Updated: ${childName}`;
        const body = `${updaterName} updated safety instructions, emergency contacts, or consent permissions for ${childName}.`;
        const docId = `kids_safety_${childDocId}_${Date.now()}`;
        const payload = {
            type: 'kids_safety_admin',
            churchId,
            targetRole: 'kids_ministry_staff',
            requiredAdminModule: 'kids_ministry',
            targetTab: 'Kids Ministry',
            targetUids,
            targetPhones,
            childDocId,
            childId: String(after.childId || ''),
            childName,
            parentName: updaterName,
            screen: 'KidsMinistry',
            initialCategory: 'consent',
            title,
            body,
            content: body,
            read: false,
            createdAt: FieldValue.serverTimestamp(),
        };
        const writes = [
            db.collection('churches').doc(churchId).collection('notifications').doc(docId).set(payload, { merge: true }),
        ];
        for (const uid of targetUids) {
            writes.push(db.collection('churches').doc(churchId).collection('members').doc(uid).collection('notifications').doc(docId).set(payload, { merge: true }));
        }
        const tasks = [Promise.allSettled(writes)];
        if (tokens.length > 0) {
            tasks.push(sendHighPriorityPush(messaging, tokens, title, body, {
                type: 'kids_safety_admin',
                churchId,
                childDocId,
                requiredAdminModule: 'kids_ministry',
                targetTab: 'Kids Ministry',
                initialCategory: 'consent',
                screen: 'KidsMinistry',
                click_action: 'FLUTTER_NOTIFICATION_CLICK',
            }, 'church_alerts'));
        }
        await Promise.allSettled(tasks);
    }
    catch (err) {
        console.error(`[KidsMinistry] Error dispatching safety update alert for ${childDocId}:`, err);
    }
});
//# sourceMappingURL=notifications.js.map