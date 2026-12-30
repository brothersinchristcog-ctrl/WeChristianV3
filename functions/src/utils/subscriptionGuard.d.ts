import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
export declare function parseSubscriptionDate(val: unknown): Date | null;
/**
 * Evaluates whether a church document has an active or valid-trial subscription.
 * Preserves compatibility with legacy docs where `isActive` was omitted or stale after renewal.
 */
export declare function isChurchSubscriptionActive(data: Record<string, any> | null | undefined, churchId?: string, now?: Date): boolean;
/**
 * Evaluates whether a church has an active Matrimony subscription/license.
 * Defaults to false so non-subscribed churches can view Matrimony features but cannot use them.
 */
export declare function isChurchMatrimonySubscribed(data: Record<string, any> | null | undefined, churchId?: string, now?: Date): boolean;
export interface ChurchActiveCheckOptions {
    useCache?: boolean;
    cacheInactive?: boolean;
    localMemo?: Map<string, boolean>;
}
/**
 * Checks whether a churchId currently has an active subscription (with short in-memory caching).
 * Use `cacheInactive: false` in interactive callables so renewals take effect immediately.
 */
export declare function isChurchActive(db: Firestore, churchId: string, options?: ChurchActiveCheckOptions): Promise<boolean>;
export declare function clearChurchSubscriptionCache(churchId?: string): void;
export declare function getActiveChurches(db: Firestore): Promise<QueryDocumentSnapshot[]>;
//# sourceMappingURL=subscriptionGuard.d.ts.map