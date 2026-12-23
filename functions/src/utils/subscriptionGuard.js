const SYSTEM_CHURCH_IDS = new Set(['global', 'default', 'unmapped']);
const INACTIVE_STATUSES = new Set(['expired', 'inactive', 'cancelled', 'canceled', 'suspended']);
const DEFAULT_TRIAL_DAYS = 60;
const ACTIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const INACTIVE_CACHE_TTL_MS = 60 * 1000;
const churchStatusCache = new Map();
export function parseSubscriptionDate(val) {
    if (!val)
        return null;
    if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? null : val;
    }
    if (typeof val === 'string' || typeof val === 'number') {
        const parsed = new Date(val);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof val === 'object') {
        const obj = val;
        if (typeof obj.toDate === 'function') {
            const d = obj.toDate();
            return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
        }
        if (typeof obj.seconds === 'number') {
            const d = new Date(obj.seconds * 1000);
            return Number.isNaN(d.getTime()) ? null : d;
        }
    }
    return null;
}
/**
 * Evaluates whether a church document has an active or valid-trial subscription.
 * Preserves compatibility with legacy docs where `isActive` was omitted or stale after renewal.
 */
export function isChurchSubscriptionActive(data, churchId, now = new Date()) {
    if (churchId && SYSTEM_CHURCH_IDS.has(churchId))
        return false;
    if (!data)
        return false;
    const sub = (data.subscription && typeof data.subscription === 'object' ? data.subscription : {});
    const status = typeof sub.status === 'string' ? sub.status.trim().toLowerCase() : '';
    if (INACTIVE_STATUSES.has(status)) {
        return false;
    }
    const validUntil = parseSubscriptionDate(sub.validUntil);
    const trialEndsAt = parseSubscriptionDate(sub.trialEndsAt);
    const nowMs = now.getTime();
    // Respect explicit deactivation unless a newer paid active subscription holds a valid future date.
    if (data.isActive === false) {
        if (status === 'active' && validUntil && validUntil.getTime() >= nowMs) {
            return true;
        }
        return false;
    }
    if (validUntil) {
        return validUntil.getTime() >= nowMs;
    }
    if (trialEndsAt) {
        return trialEndsAt.getTime() >= nowMs;
    }
    if (status === 'active') {
        return true;
    }
    // Fallback for churches without explicit validUntil/trialEndsAt: 60-day trial from createdAt.
    const createdAt = parseSubscriptionDate(data.createdAt);
    if (createdAt) {
        const fallbackExpiry = createdAt.getTime() + DEFAULT_TRIAL_DAYS * 24 * 60 * 60 * 1000;
        return fallbackExpiry >= nowMs;
    }
    return data.isActive === true;
}
/**
 * Evaluates whether a church has an active Matrimony subscription/license.
 * Defaults to false so non-subscribed churches can view Matrimony features but cannot use them.
 */
export function isChurchMatrimonySubscribed(data, churchId, now = new Date()) {
    if (churchId && SYSTEM_CHURCH_IDS.has(churchId))
        return false;
    if (!data)
        return false;
    const matSub = (data.matrimonySubscription && typeof data.matrimonySubscription === 'object'
        ? data.matrimonySubscription
        : null);
    if (!matSub)
        return false;
    const status = typeof matSub.status === 'string' ? matSub.status.trim().toLowerCase() : '';
    if (INACTIVE_STATUSES.has(status))
        return false;
    if (matSub.enabled !== true && status !== 'active')
        return false;
    const validUntil = parseSubscriptionDate(matSub.validUntil);
    if (validUntil && validUntil.getTime() < now.getTime()) {
        return false;
    }
    return true;
}
/**
 * Checks whether a churchId currently has an active subscription (with short in-memory caching).
 * Use `cacheInactive: false` in interactive callables so renewals take effect immediately.
 */
export async function isChurchActive(db, churchId, options = {}) {
    const cleanId = String(churchId || '').trim();
    if (!cleanId || SYSTEM_CHURCH_IDS.has(cleanId))
        return false;
    const { useCache = true, cacheInactive = true, localMemo } = options;
    if (localMemo && localMemo.has(cleanId)) {
        return localMemo.get(cleanId) === true;
    }
    const nowMs = Date.now();
    if (useCache) {
        const cached = churchStatusCache.get(cleanId);
        if (cached && nowMs < cached.expiresAt) {
            if (cached.active || cacheInactive) {
                if (localMemo)
                    localMemo.set(cleanId, cached.active);
                return cached.active;
            }
        }
    }
    try {
        const snap = await db.collection('churches').doc(cleanId).get();
        const active = snap.exists && isChurchSubscriptionActive(snap.data(), cleanId, new Date(nowMs));
        if (useCache && (active || cacheInactive)) {
            const ttl = active ? ACTIVE_CACHE_TTL_MS : INACTIVE_CACHE_TTL_MS;
            churchStatusCache.set(cleanId, { active, expiresAt: nowMs + ttl });
        }
        if (localMemo)
            localMemo.set(cleanId, active);
        return active;
    }
    catch (err) {
        console.warn(`[SubscriptionGuard] Failed checking church ${cleanId}:`, err);
        return false;
    }
}
export function clearChurchSubscriptionCache(churchId) {
    if (churchId) {
        churchStatusCache.delete(churchId);
    }
    else {
        churchStatusCache.clear();
    }
}
export async function getActiveChurches(db) {
    const snap = await db.collection('churches').get();
    const now = new Date();
    return snap.docs.filter((doc) => isChurchSubscriptionActive(doc.data(), doc.id, now));
}
//# sourceMappingURL=subscriptionGuard.js.map