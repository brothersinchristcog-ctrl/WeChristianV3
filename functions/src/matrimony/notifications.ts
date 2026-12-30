import { randomUUID } from 'node:crypto';
import { DocumentReference, FieldValue, Firestore, getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import { CHURCHES_COLLECTION, COLLECTIONS, DEFAULT_CHURCH_ID, MATRIMONY_BUCKET } from './constants.js';
import { resolveMemberChurchContext } from './eligibility.js';
import { getBlocksCol, getProfileRef, isMatrimonyBanned } from './store.js';

export type MatrimonyNotificationPrefKey =
  | 'request'
  | 'shortlist'
  | 'profileViews'
  | 'interestAcceptance'
  | 'recentlyJoined'
  | 'dailyMatches'
  | 'cityMatches'
  | 'photoMatches'
  | 'similarMatches'
  | 'newMatches'
  | 'dailyRecommendations'
  | 'basedOnActivity'
  | 'membershipOffers';

export interface SendMatrimonyNotificationParams {
  db?: Firestore;
  recipientUid: string;
  recipientProfile?: Record<string, any> | null;
  senderUid?: string | null;
  prefKey?: MatrimonyNotificationPrefKey;
  type: string;
  title: string;
  body: string;
  imageUrl?: string | null;
  tag?: string;
  data?: Record<string, string | number | boolean | null | undefined>;
  writeInAppDoc?: boolean;
  allowNonApprovedRecipient?: boolean;
}

const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

function buildFirebaseTokenUrl(bucketName: string, objectPath: string, token: string): string {
  return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(objectPath)}?alt=media&token=${encodeURIComponent(token)}`;
}

export async function resolveNotificationPhotoUrl(pathOrUrl?: string | null): Promise<string | null> {
  if (!pathOrUrl || typeof pathOrUrl !== 'string') return null;
  const clean = pathOrUrl.trim();
  if (!clean) return null;
  if (clean.startsWith('https://') || clean.startsWith('http://')) {
    return clean;
  }

  const bucket = getStorage().bucket(MATRIMONY_BUCKET);
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  try {
    const [signedUrl] = await bucket.file(clean).getSignedUrl({ action: 'read', expires });
    return signedUrl;
  } catch {
    try {
      const file = bucket.file(clean);
      const [meta] = await file.getMetadata();
      const existingTokens = String(meta?.metadata?.firebaseStorageDownloadTokens || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      let token = existingTokens[0];
      if (!token) {
        token = randomUUID();
        await file.setMetadata({
          metadata: {
            ...(meta?.metadata || {}),
            firebaseStorageDownloadTokens: token,
          },
        });
      }
      return buildFirebaseTokenUrl(MATRIMONY_BUCKET, clean, token);
    } catch {
      return null;
    }
  }
}

export function extractTokensFromDoc(data: Record<string, any> | undefined): string[] {
  if (!data) return [];
  const out: string[] = [];
  if (typeof data.fcmToken === 'string' && data.fcmToken.trim()) {
    out.push(data.fcmToken.trim());
  }
  if (Array.isArray(data.fcmTokens)) {
    for (const t of data.fcmTokens) {
      if (typeof t === 'string' && t.trim()) {
        out.push(t.trim());
      }
    }
  }
  return out;
}

export async function collectMemberFcmTokens(
  db: Firestore,
  uid: string,
  churchId?: string
): Promise<{ tokens: string[]; refs: DocumentReference[]; churchId: string }> {
  const ctx = await resolveMemberChurchContext(db, uid, churchId);
  const memberRef = ctx.memberRef;
  const userRef = db.collection('users').doc(uid);

  const [memberSnap, userSnap] = await Promise.all([
    ctx.memberSnap ? Promise.resolve(ctx.memberSnap) : memberRef.get(),
    userRef.get(),
  ]);
  const tokenSet = new Set<string>();
  const refs: DocumentReference[] = [];

  if (memberSnap.exists) {
    refs.push(memberRef);
    extractTokensFromDoc(memberSnap.data()).forEach((t) => tokenSet.add(t));
  }
  if (userSnap.exists) {
    refs.push(userRef);
    extractTokensFromDoc(userSnap.data()).forEach((t) => tokenSet.add(t));
  }

  return { tokens: Array.from(tokenSet), refs, churchId: ctx.churchId };
}

async function resolveChurchAdminRecipients(
  db: Firestore,
  churchId: string
): Promise<{ adminUids: string[]; tokens: string[] }> {
  const adminUidSet = new Set<string>();
  const tokenSet = new Set<string>();

  const [membersSnap, churchSnap] = await Promise.all([
    db.collection(CHURCHES_COLLECTION).doc(churchId).collection('members').get(),
    db.collection(CHURCHES_COLLECTION).doc(churchId).get(),
  ]);

  membersSnap.forEach((doc) => {
    const m = doc.data() || {};
    const role = String(m.userType || m.role || '').toLowerCase();
    const isAdmin =
      role.includes('admin') ||
      role.includes('pastor') ||
      role.includes('super') ||
      Boolean(m.isAdmin) ||
      Boolean(m.isSuperAdmin);
    if (isAdmin) {
      adminUidSet.add(doc.id);
      extractTokensFromDoc(m).forEach((t) => tokenSet.add(t));
    }
  });

  if (churchSnap.exists) {
    const cData = churchSnap.data() || {};
    const ownerUids = [cData.adminUid, cData.createdBy, cData.pastorUid, cData.ownerUid]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    for (const uid of ownerUids) {
      adminUidSet.add(uid);
    }
  }

  const adminUids = Array.from(adminUidSet);
  if (adminUids.length > 0) {
    const userSnaps = await Promise.all(
      adminUids.map((uid) => db.collection('users').doc(uid).get().catch(() => null))
    );
    for (const uSnap of userSnaps) {
      if (uSnap && uSnap.exists) {
        extractTokensFromDoc(uSnap.data()).forEach((t) => tokenSet.add(t));
      }
    }
  }

  return { adminUids, tokens: Array.from(tokenSet) };
}

export function isNotificationPrefEnabled(
  profile: Record<string, any> | null | undefined,
  prefKey?: MatrimonyNotificationPrefKey
): boolean {
  if (!prefKey) return true;
  const prefs = profile?.notificationPreferences;
  if (!prefs || typeof prefs !== 'object') return true;
  return prefs[prefKey] !== false;
}

export function getObjectPronoun(genderRaw: unknown): 'her' | 'him' | 'them' {
  const s = String(genderRaw || '').trim().toLowerCase();
  if (s === 'female' || s === 'f' || s === 'woman' || s === 'bride' || s === 'girl') return 'her';
  if (s === 'male' || s === 'm' || s === 'man' || s === 'groom' || s === 'boy') return 'him';
  return 'them';
}

function buildStringDataPayload(
  type: string,
  prefKey?: MatrimonyNotificationPrefKey,
  senderUid?: string | null,
  extra?: Record<string, string | number | boolean | null | undefined>
): Record<string, string> {
  const out: Record<string, string> = {
    type,
    module: 'matrimony',
  };
  if (prefKey) out.prefKey = prefKey;
  if (senderUid) out.senderUid = senderUid;
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null) {
        out[k] = String(v);
      }
    }
  }
  return out;
}

export async function sendMatrimonyNotification(
  params: SendMatrimonyNotificationParams
): Promise<{ sent: boolean; reason?: string; successCount?: number }> {
  const db = params.db || getFirestore();
  const {
    recipientUid,
    senderUid = null,
    prefKey,
    type,
    title,
    body,
    imageUrl = null,
    tag,
    data,
    writeInAppDoc = true,
    allowNonApprovedRecipient = false,
  } = params;

  if (!recipientUid) return { sent: false, reason: 'missing_recipient' };

  try {
    let profile = params.recipientProfile;
    if (!profile) {
      const snap = await getProfileRef(db, recipientUid).get();
      profile = snap.exists ? (snap.data() || null) : null;
    }

    if (!allowNonApprovedRecipient) {
      if (!profile) return { sent: false, reason: 'no_profile' };
      if (profile.selfDeactivated === true || profile.profileStatus !== 'approved') {
        return { sent: false, reason: 'recipient_inactive' };
      }
      const ban = await isMatrimonyBanned(db, recipientUid);
      if (ban.banned) return { sent: false, reason: 'recipient_banned' };
    }

    if (!isNotificationPrefEnabled(profile, prefKey)) {
      return { sent: false, reason: 'pref_disabled' };
    }

    if (senderUid) {
      const [blockSnap, blockedBySenderSnap] = await Promise.all([
        getBlocksCol(db, recipientUid).doc(senderUid).get(),
        getBlocksCol(db, senderUid).doc(recipientUid).get(),
      ]);
      if (blockSnap.exists || blockedBySenderSnap.exists) {
        return { sent: false, reason: 'blocked' };
      }
    }

    const tasks: Promise<any>[] = [];

    const recipientChurchId =
      typeof profile?.churchId === 'string' && profile.churchId.trim()
        ? profile.churchId.trim()
        : typeof data?.churchId === 'string' && data.churchId.trim()
        ? data.churchId.trim()
        : undefined;

    if (writeInAppDoc) {
      tasks.push(
        db.collection(COLLECTIONS.NOTIFICATIONS).add({
          recipientUid,
          ...(recipientChurchId ? { churchId: recipientChurchId } : {}),
          ...(senderUid ? { senderUid } : {}),
          ...(prefKey ? { prefKey } : {}),
          ...(imageUrl ? { imageUrl } : {}),
          type,
          title,
          body,
          read: false,
          createdAt: FieldValue.serverTimestamp(),
        })
      );
    }

    const { tokens, refs } = await collectMemberFcmTokens(db, recipientUid, recipientChurchId);
    if (tokens.length === 0) {
      await Promise.allSettled(tasks);
      return { sent: false, reason: 'no_tokens', successCount: 0 };
    }

    const cleanImageUrl =
      typeof imageUrl === 'string' && imageUrl.startsWith('https://') ? imageUrl : undefined;

    const multicastPromise = getMessaging().sendEachForMulticast({
      tokens,
      notification: {
        title,
        body,
        ...(cleanImageUrl ? { imageUrl: cleanImageUrl } : {}),
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'church_alerts',
          sound: 'default',
          color: '#E04B5A',
          ...(tag ? { tag } : {}),
          ...(cleanImageUrl ? { imageUrl: cleanImageUrl } : {}),
        },
      },
      apns: {
        payload: {
          aps: {
            sound: 'default',
            ...(cleanImageUrl ? { 'mutable-content': 1 } : {}),
          },
        },
        ...(cleanImageUrl ? { fcmOptions: { imageUrl: cleanImageUrl } } : {}),
      },
      data: buildStringDataPayload(type, prefKey, senderUid, data),
    });

    const [, fcmRes] = await Promise.all([Promise.allSettled(tasks), multicastPromise]);

    // Best-effort cleanup of unregistered/invalid tokens
    const badTokens: string[] = [];
    fcmRes.responses.forEach((resp, idx) => {
      const token = tokens[idx];
      if (token && !resp.success && resp.error?.code && INVALID_TOKEN_CODES.has(resp.error.code)) {
        badTokens.push(token);
      }
    });
    if (badTokens.length > 0 && refs.length > 0) {
      await Promise.allSettled(
        refs.map((ref) =>
          ref.set({ fcmTokens: FieldValue.arrayRemove(...badTokens) }, { merge: true })
        )
      );
    }

    return { sent: fcmRes.successCount > 0, successCount: fcmRes.successCount };
  } catch (err) {
    console.warn(`sendMatrimonyNotification warning [${type} -> ${recipientUid}]:`, err);
    return { sent: false, reason: 'error' };
  }
}

export interface NotifyAuthorizedMatrimonyAdminsParams {
  db?: Firestore;
  churchId?: string;
  docId: string;
  type: 'matrimony_profile_admin' | 'matrimony_report_admin';
  title: string;
  body: string;
  data?: Record<string, string | number | boolean | null | undefined>;
}

/**
 * Dispatches Matrimony admin alerts (push + Updates screen doc) to the target church's admins/pastors.
 */
export async function notifyAuthorizedMatrimonyAdmins(
  params: NotifyAuthorizedMatrimonyAdminsParams
): Promise<{ adminUids: string[]; successCount: number }> {
  const db = params.db || getFirestore();
  const { docId, type, title, body, data } = params;
  const targetChurchId =
    String(params.churchId || data?.churchId || DEFAULT_CHURCH_ID).trim() || DEFAULT_CHURCH_ID;

  try {
    const { adminUids, tokens } = await resolveChurchAdminRecipients(db, targetChurchId);

    const payload: Record<string, any> = {
      type,
      churchId: targetChurchId,
      targetRole: 'admin',
      recipientRole: 'admin',
      requiredAdminModule: 'matrimony',
      targetTab: 'We Christian Matrimony',
      screen: 'AdminRoot',
      module: 'matrimony',
      title,
      body,
      content: body,
      read: false,
      createdAt: FieldValue.serverTimestamp(),
      ...(data || {}),
    };

    const writes: Promise<any>[] = [
      db
        .collection(CHURCHES_COLLECTION)
        .doc(targetChurchId)
        .collection('notifications')
        .doc(docId)
        .set(payload, { merge: true }),
    ];

    for (const adminUid of adminUids) {
      writes.push(
        db
          .collection(CHURCHES_COLLECTION)
          .doc(targetChurchId)
          .collection('members')
          .doc(adminUid)
          .collection('notifications')
          .doc(docId)
          .set(payload, { merge: true })
      );
    }

    const pushData: Record<string, string> = {
      type,
      churchId: targetChurchId,
      requiredAdminModule: 'matrimony',
      targetTab: 'We Christian Matrimony',
      screen: 'AdminRoot',
      click_action: 'FLUTTER_NOTIFICATION_CLICK',
    };
    if (data) {
      for (const [k, v] of Object.entries(data)) {
        if (v !== undefined && v !== null) {
          pushData[k] = String(v);
        }
      }
    }

    let successCount = 0;
    if (tokens.length > 0) {
      const fcmRes = await getMessaging().sendEachForMulticast({
        tokens,
        notification: { title, body },
        android: {
          priority: 'high',
          notification: {
            channelId: 'church_alerts',
            sound: 'default',
            color: '#E04B5A',
            tag: docId,
          },
        },
        apns: {
          payload: {
            aps: { sound: 'default', badge: 1 },
          },
        },
        data: pushData,
      });
      successCount = fcmRes.successCount;
    }

    await Promise.allSettled(writes);
    return { adminUids, successCount };
  } catch (err) {
    console.warn(`notifyAuthorizedMatrimonyAdmins warning [${type}]:`, err);
    return { adminUids: [], successCount: 0 };
  }
}
