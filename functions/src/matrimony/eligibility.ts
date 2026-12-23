import { Firestore, getFirestore } from 'firebase-admin/firestore';
import { CHURCHES_COLLECTION, DEFAULT_CHURCH_ID, MIN_MATRIMONY_AGE } from './constants.js';
import { isChurchMatrimonySubscribed } from '../utils/subscriptionGuard.js';
import { isMatrimonyBanned } from './store.js';

export async function resolveMemberChurchContext(
  db: Firestore,
  uid: string,
  preferredChurchId?: string
): Promise<{
  churchId: string;
  memberRef: FirebaseFirestore.DocumentReference;
  memberSnap: FirebaseFirestore.DocumentSnapshot | null;
}> {
  const userSnap = await db.collection('users').doc(uid).get().catch(() => null);
  const uData = userSnap?.exists ? userSnap.data() || {} : {};
  const userChurchId = String(uData.primaryChurchId || uData.churchId || '').trim();
  const candidateChurchId = String(preferredChurchId || userChurchId || '').trim();

  if (candidateChurchId) {
    const ref = db.collection(CHURCHES_COLLECTION).doc(candidateChurchId).collection('members').doc(uid);
    const snap = await ref.get().catch(() => null);
    if (snap?.exists) {
      return { churchId: candidateChurchId, memberRef: ref, memberSnap: snap };
    }
  }

  try {
    const cgSnap = await db.collectionGroup('members').where('uid', '==', uid).limit(1).get();
    if (!cgSnap.empty && cgSnap.docs[0]) {
      const mDoc = cgSnap.docs[0];
      const parentChurchId = mDoc.ref.parent?.parent?.id || candidateChurchId || DEFAULT_CHURCH_ID;
      return { churchId: parentChurchId, memberRef: mDoc.ref, memberSnap: mDoc };
    }
  } catch {
    // Fallback below if collectionGroup index or lookup fails
  }

  const fallbackChurchId = candidateChurchId || DEFAULT_CHURCH_ID;
  const fallbackRef = db.collection(CHURCHES_COLLECTION).doc(fallbackChurchId).collection('members').doc(uid);
  const fallbackSnap = await fallbackRef.get().catch(() => null);
  return { churchId: fallbackChurchId, memberRef: fallbackRef, memberSnap: fallbackSnap };
}

export interface MemberEligibilityResult {
  eligible: boolean;
  reasons: string[];
  banReason?: string;
  uid: string;
  churchId: string;
  age: number | null;
  prefilled: {
    displayName: string;
    firstName: string;
    lastName: string;
    gender: string;
    maritalStatus: string;
    motherTongue?: string | undefined;
    city: string;
    state: string;
    country: string;
    zip?: string | undefined;
    baptized: boolean;
    baptismDate?: string | undefined;
    baptismChurch?: string | undefined;
    existingPhotoUrl?: string | undefined;
    // Private fields (stored only in matrimony_private, never in matrimony_profiles)
    dob?: string | undefined;
    phone?: string | undefined;
    email?: string | undefined;
    street?: string | undefined;
  };
}

export function computeAgeFromDob(dobRaw: unknown): number | null {
  if (typeof dobRaw !== 'string' || !dobRaw.trim()) return null;
  const parsed = new Date(dobRaw.trim());
  if (Number.isNaN(parsed.getTime())) return null;

  const now = new Date();
  let age = now.getUTCFullYear() - parsed.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - parsed.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < parsed.getUTCDate())) {
    age -= 1;
  }
  return age >= 0 && age <= 120 ? age : null;
}

export async function verifyRhemaMemberEligibility(
  uid: string,
  preferredChurchId?: string
): Promise<MemberEligibilityResult> {
  const db = getFirestore();

  const [ctx, banInfo] = await Promise.all([
    resolveMemberChurchContext(db, uid, preferredChurchId),
    isMatrimonyBanned(db, uid),
  ]);
  const resolvedChurchId = ctx.churchId;
  const memberSnap = ctx.memberSnap;
  if (banInfo.banned) {
    return {
      eligible: false,
      reasons: ['MATRIMONY_ACCESS_REVOKED'],
      ...(banInfo.reason ? { banReason: banInfo.reason } : {}),
      uid,
      churchId: resolvedChurchId,
      age: null,
      prefilled: {
        displayName: '',
        firstName: '',
        lastName: '',
        gender: '',
        maritalStatus: '',
        city: '',
        state: '',
        country: 'India',
        baptized: false,
      },
    };
  }
  if (!memberSnap || !memberSnap.exists) {
    return {
      eligible: false,
      reasons: ['NOT_A_CHURCH_MEMBER'],
      uid,
      churchId: resolvedChurchId,
      age: null,
      prefilled: {
        displayName: '',
        firstName: '',
        lastName: '',
        gender: '',
        maritalStatus: '',
        city: '',
        state: '',
        country: 'India',
        baptized: false,
      },
    };
  }

  const m = memberSnap.data() || {};
  const reasons: string[] = [];

  if (m.isGuest === true) {
    reasons.push('GUEST_NOT_ELIGIBLE');
  }

  const status = String(m.status || 'active').toLowerCase();
  if (status === 'inactive' || status === 'suspended' || status === 'rejected' || status === 'deleted') {
    reasons.push('MEMBERSHIP_INACTIVE');
  }

  const churchId = String(m.churchId || m.primaryChurchId || resolvedChurchId || DEFAULT_CHURCH_ID).trim();

  // Check church-level Matrimony subscription/license
  const churchDocSnap = await db.collection(CHURCHES_COLLECTION).doc(churchId).get().catch(() => null);
  const churchHasMatrimony = isChurchMatrimonySubscribed(
    churchDocSnap?.exists ? churchDocSnap.data() : null,
    churchId
  );
  if (!churchHasMatrimony) {
    reasons.push('CHURCH_MATRIMONY_NOT_SUBSCRIBED');
  }

  const age = computeAgeFromDob(m.dob);
  if (age === null) {
    reasons.push('DOB_MISSING_OR_INVALID');
  } else if (age < MIN_MATRIMONY_AGE) {
    reasons.push('UNDER_MINIMUM_AGE');
  }

  const firstName = String(m.firstName || '').trim();
  const lastName = String(m.lastName || '').trim();
  const displayName =
    String(m.displayName || m.name || m.fullName || `${firstName} ${lastName}`.trim() || 'Church Member').trim();

  return {
    eligible: reasons.length === 0,
    reasons,
    uid,
    churchId,
    age,
    prefilled: {
      displayName,
      firstName,
      lastName,
      gender: String(m.gender || '').trim(),
      maritalStatus: String(m.maritalStatus || 'Single').trim(),
      motherTongue: m.motherTongue ? String(m.motherTongue).trim() : undefined,
      city: String(m.city || m.village || m.mailingCity || '').trim(),
      state: String(m.state || m.mailingState || '').trim(),
      country: String(m.nationality || 'India').trim() || 'India',
      zip: m.zip ? String(m.zip).trim() : undefined,
      baptized: String(m.baptized || '').toLowerCase() === 'yes' || Boolean(m.baptismDate),
      baptismDate: m.baptismDate ? String(m.baptismDate) : undefined,
      baptismChurch: m.baptismChurch ? String(m.baptismChurch) : undefined,
      existingPhotoUrl: m.photoURL ? String(m.photoURL) : undefined,
      dob: m.dob ? String(m.dob) : undefined,
      phone: m.phone ? String(m.phone) : undefined,
      email: m.email ? String(m.email) : undefined,
      street: m.mailingStreet || m.street ? String(m.mailingStreet || m.street) : undefined,
    },
  };
}
