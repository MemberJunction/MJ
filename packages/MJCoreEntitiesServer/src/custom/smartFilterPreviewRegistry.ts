import { BaseSingleton, NormalizeUUID } from '@memberjunction/global';

/** Tuple identifying a server-generated, FLS-screened Smart Filter preview. */
export interface VerifiedSmartFilterPreviewKey {
    UserID: string | null | undefined;
    EntityID: string | null | undefined;
    Prompt: string | null | undefined;
    WhereClause: string | null | undefined;
    AlternateBaseView?: string | null | undefined;
}

/**
 * Process-wide registry of freshly generated, FLS-screened Smart Filter previews issued by
 * `SmartFilterPreviewResolver` (or server-side CoreActions), plus the live server configuration
 * gate for `viewingSystem.enableSmartFilters`.
 *
 * Security purpose:
 * - Prevents non-Owner callers from bypassing server AI generation or `enableSmartFilters = false`
 *   by submitting arbitrary handcrafted SQL in `SmartFilterWhereClause`.
 * - Avoids redundant LLM calls when a user previews a Smart Filter via Just Ask and immediately
 *   saves the exact same `(UserID, EntityID, AlternateBaseView, Prompt, WhereClause)` tuple.
 */
export class SmartFilterPreviewRegistry extends BaseSingleton<SmartFilterPreviewRegistry> {
    /** 15-minute validity window between a server `PreviewSmartFilter` call and the subsequent `Save()`. */
    public static readonly DEFAULT_PREVIEW_TTL_MS = 15 * 60 * 1000;

    private readonly verifiedPreviews = new Map<string, number>();
    private smartFiltersEnabledProvider: (() => boolean) | null = null;

    public constructor() {
        super();
    }

    public static get Instance(): SmartFilterPreviewRegistry {
        return SmartFilterPreviewRegistry.getInstance<SmartFilterPreviewRegistry>();
    }

    /**
     * Registers a live callback reading `configInfo.viewingSystem?.enableSmartFilters` from the
     * server host so `MJUserViewEntityServer` enforces the exact same feature toggle without a
     * circular package dependency on `@memberjunction/server`.
     */
    public SetSmartFiltersEnabledProvider(provider: (() => boolean) | null): void {
        this.smartFiltersEnabledProvider = provider;
    }

    /**
     * Returns whether Smart Filters are enabled in server configuration.
     * Defaults to `true` when no server config provider has been registered (e.g., unit tests).
     */
    public IsSmartFiltersEnabled(): boolean {
        return this.smartFiltersEnabledProvider ? this.smartFiltersEnabledProvider() : true;
    }

    /**
     * Records a server-generated, FLS-screened Smart Filter WHERE clause for the calling user so
     * saving that exact preview within the TTL skips redundant AI regeneration.
     */
    public RegisterVerifiedPreview(
        key: VerifiedSmartFilterPreviewKey,
        ttlMs: number = SmartFilterPreviewRegistry.DEFAULT_PREVIEW_TTL_MS
    ): void {
        const now = Date.now();
        this.pruneExpired(now);
        const serialized = this.buildKey(key);
        if (!serialized) {
            return;
        }
        this.verifiedPreviews.set(serialized, now + Math.max(0, ttlMs));
    }

    /**
     * Returns `true` if `key` matches an unexpired server-generated, FLS-screened preview.
     */
    public IsVerifiedPreview(key: VerifiedSmartFilterPreviewKey): boolean {
        const now = Date.now();
        this.pruneExpired(now);
        const serialized = this.buildKey(key);
        if (!serialized) {
            return false;
        }
        const expiresAt = this.verifiedPreviews.get(serialized);
        if (expiresAt === undefined || expiresAt <= now) {
            this.verifiedPreviews.delete(serialized);
            return false;
        }
        return true;
    }

    /** Clears all recorded previews (intended for tests). */
    public Clear(): void {
        this.verifiedPreviews.clear();
    }

    private pruneExpired(now: number): void {
        for (const [entryKey, expiresAt] of this.verifiedPreviews.entries()) {
            if (expiresAt <= now) {
                this.verifiedPreviews.delete(entryKey);
            }
        }
    }

    private buildKey(key: VerifiedSmartFilterPreviewKey): string | null {
        const userId = key.UserID?.trim();
        const entityId = key.EntityID?.trim();
        const prompt = key.Prompt?.trim();
        const whereClause = key.WhereClause?.trim();
        if (!userId || !entityId || !prompt || !whereClause) {
            return null;
        }
        const abv = (key.AlternateBaseView ?? '').trim().toLowerCase();
        return `${NormalizeUUID(userId)}|${NormalizeUUID(entityId)}|${abv}|${prompt}|${whereClause}`;
    }
}
