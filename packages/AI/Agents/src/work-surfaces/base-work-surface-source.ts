import {
    LogError,
    Metadata,
    type IMetadataProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJUserWorkSurfacePreferenceEntity,
    MJWorkSurfaceTypeEntity,
    ResolveRequiredScopesForWorkSurface,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    DefaultWorkActivityStore,
    DefaultWorkSurfaceOAuthResolver,
    DefaultWorkSurfaceSummarizer,
    type IWorkActivityStore,
    type IWorkSurfaceOAuthResolver,
    type WorkSurfaceOAuthBindingContext,
    type WorkSurfacePreferenceLiveSnapshot,
} from './work-surface-default-stores';
import {
    EvaluateWorkSurfaceExclusion,
    FormatUtcDateKey,
    SanitizeWorkSurfaceErrorMessage,
    type IWorkSurfaceSummarizer,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
    type WorkSurfaceSyncResult,
} from './work-surface-types';

export {
    DefaultWorkActivityStore,
    DefaultWorkSurfaceOAuthResolver,
    DefaultWorkSurfaceSummarizer,
    type IWorkActivityStore,
    type IWorkSurfaceOAuthResolver,
    type WorkSurfaceOAuthBindingContext,
    type WorkSurfacePreferenceLiveSnapshot,
};

/** Default maximum observed items fetched per surface sync pass. */
const DEFAULT_MAX_ITEMS_PER_SYNC = 25;
/** Hard upper bound on items processed in one sync pass to keep cost and latency bounded. */
const HARD_MAX_ITEMS_PER_SYNC = 100;
/** Matches SQL column `WorkActivity.ExternalItemKey nvarchar(500)`. */
const MAX_EXTERNAL_KEY_LENGTH = 500;
/** Minimum verbatim raw-body overlap (R2) that triggers fallback to a metadata-only summary. */
const RAW_BODY_ECHO_MIN_CHARS = 80;

/**
 * R2 defense-in-depth guard: returns `true` when an injected summarizer echoes any verbatim
 * substring of length {@link RAW_BODY_ECHO_MIN_CHARS} from the ephemeral `SnippetForSummary`.
 */
function summaryEchoesRawBody(summary: string, snippetForSummary: string | null | undefined): boolean {
    const cleanBody = (snippetForSummary ?? '').replace(/\s+/g, ' ').trim();
    if (cleanBody.length < RAW_BODY_ECHO_MIN_CHARS) {
        return false;
    }
    const cleanSummary = summary.replace(/\s+/g, ' ').trim().toLowerCase();
    const lowerBody = cleanBody.toLowerCase();
    for (let offset = 0; offset + RAW_BODY_ECHO_MIN_CHARS <= lowerBody.length; offset++) {
        const probe = lowerBody.slice(offset, offset + RAW_BODY_ECHO_MIN_CHARS);
        if (cleanSummary.includes(probe)) {
            return true;
        }
    }
    return false;
}

/** Options accepted by {@link BaseWorkSurfaceSource.SyncForUserPreference}. */
export interface WorkSurfaceSyncOptions {
    MaxItems?: number;
    Now?: Date;
    /** Remaining aggregate per-person daily USD budget across all surfaces (F13). */
    RemainingUserDailyBudgetUSD?: number;
    OAuthResolver?: IWorkSurfaceOAuthResolver;
    ActivityStore?: IWorkActivityStore;
    Summarizer?: IWorkSurfaceSummarizer;
    Provider?: IMetadataProvider;
    AgentId?: string | null;
    ApplicationId?: string | null;
    RequiredScopes?: readonly string[];
    RequireExplicitBinding?: boolean;
}


/**
 * Abstract base class for every followed work surface (`MJ: Work Surface Types.DriverClass`).
 *
 * Owns every cross-surface invariant per Master Plan §8A and §10:
 * - Opt-in + org-availability gating (`surfaceType.IsActive && surfaceType.IsEnabledForOrg && preference.IsEnabled`).
 * - Per-user connected-account OAuth resolution (strictly matching `preference.UserID`).
 * - Pre-write exclusion evaluation (private events, sensitivity labels, senders, domains, channels,
 *   folders, labels, and the separate DM switch) BEFORE any summarization or database write.
 * - Per-user daily USD cost cap enforcement (`DailySpendUSD` / `DailySpendDate`).
 * - Idempotent deduplication by `(OwnerUserID, WorkSurfaceTypeID, ExternalItemKey)`.
 * - Observed-content-only storage (references + short summary; raw message bodies are never stored).
 * - Cursor & timestamp advancement on the preference row.
 *
 * Concrete subclasses (`MicrosoftMailSurface`, `GmailSurface`, `MicrosoftCalendarSurface`,
 * `GoogleCalendarSurface`, and Wave 10's `SlackSurface` / `TeamsChatSurface`) implement only
 * `ListChanges`, `FetchItem`, and `VerifyNotification`.
 */
export abstract class BaseWorkSurfaceSource {
    /** Stable code matching `MJ: Work Surface Types.Code`. */
    public abstract get SurfaceCode(): string;

    /** Lists new or changed items since `cursor` using the owning user's OAuth token. */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract ListChanges(
        oauth: WorkSurfaceOAuthContext,
        preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        ownerUser: UserInfo,
        now?: Date
    ): Promise<WorkSurfaceChangeBatch>;

    /** Fetches a single item on demand (e.g. from a push notification or on-demand read). */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract FetchItem(
        oauth: WorkSurfaceOAuthContext,
        externalItemKey: string,
        ownerUser: UserInfo
    ): Promise<ObservedWorkSurfaceItem | null>;

    /** Verifies a push change notification received via the §6.3 inbound ingress route. */
    public abstract VerifyNotification(
        headers: Readonly<Record<string, string | undefined>>,
        rawBody: string,
        expectedSecret?: string
    ): Promise<WorkSurfaceNotificationVerificationResult>;

    /**
     * Runs one bounded incremental sync pass for a single user's opted-in work surface preference.
     */
    public async SyncForUserPreference(
        surfaceType: MJWorkSurfaceTypeEntity,
        preference: MJUserWorkSurfacePreferenceEntity,
        ownerUser: UserInfo,
        options?: WorkSurfaceSyncOptions
    ): Promise<WorkSurfaceSyncResult> {
        const now = options?.Now ?? new Date();
        const todayKey = FormatUtcDateKey(now);
        const maxItems = Math.min(
            HARD_MAX_ITEMS_PER_SYNC,
            Math.max(1, Math.floor(options?.MaxItems ?? DEFAULT_MAX_ITEMS_PER_SYNC))
        );

        if (
            !ownerUser?.ID?.trim() ||
            !UUIDsEqual(preference.UserID, ownerUser.ID) ||
            !surfaceType.IsActive ||
            !surfaceType.IsEnabledForOrg ||
            !preference.IsEnabled
        ) {
            return {
                SurfaceCode: surfaceType.Code,
                PreferenceID: preference.ID,
                Status: 'Disabled',
                ItemsFetched: 0,
                ItemsExcluded: 0,
                ItemsDeduplicated: 0,
                ItemsRecorded: 0,
                SpendAddedUSD: 0,
                NextCursor: preference.SyncCursor,
            };
        }

        // Roll daily spend counter when UTC day advances
        const currentSpendDate = preference.DailySpendDate
            ? FormatUtcDateKey(
                  preference.DailySpendDate instanceof Date
                      ? preference.DailySpendDate
                      : new Date(preference.DailySpendDate)
              )
            : null;
        let dailySpend = currentSpendDate === todayKey ? Number(preference.DailySpendUSD ?? 0) : 0;
        const surfaceDailyCap = Number(preference.DailyCostCapUSD ?? surfaceType.DefaultDailyCostCapUSD ?? 0);
        const remainingUserBudget =
            options?.RemainingUserDailyBudgetUSD !== undefined
                ? Math.max(0, Number(options.RemainingUserDailyBudgetUSD))
                : Number.POSITIVE_INFINITY;
        const dailyCap = Math.min(surfaceDailyCap, dailySpend + remainingUserBudget);

        if (surfaceDailyCap <= 0 || remainingUserBudget <= 0 || dailySpend >= dailyCap) {
            return {
                SurfaceCode: surfaceType.Code,
                PreferenceID: preference.ID,
                Status: 'CostCapReached',
                ItemsFetched: 0,
                ItemsExcluded: 0,
                ItemsDeduplicated: 0,
                ItemsRecorded: 0,
                SpendAddedUSD: 0,
                NextCursor: preference.SyncCursor,
            };
        }

        const oauthResolver =
            options?.OAuthResolver ?? new DefaultWorkSurfaceOAuthResolver(options?.Provider);
        const requiredScopes = options?.RequiredScopes ?? ResolveRequiredScopesForWorkSurface(surfaceType.Code);
        const bindingCtx: WorkSurfaceOAuthBindingContext = {
            AgentId: options?.AgentId,
            ApplicationId: options?.ApplicationId,
            RequiredScopes: requiredScopes,
            RequireExplicitBinding: options?.RequireExplicitBinding ?? true,
        };
        const oauth = await oauthResolver.ResolveForPreference(preference, surfaceType, ownerUser, bindingCtx);
        if (!oauth) {
            return {
                SurfaceCode: surfaceType.Code,
                PreferenceID: preference.ID,
                Status: 'NotConnected',
                ItemsFetched: 0,
                ItemsExcluded: 0,
                ItemsDeduplicated: 0,
                ItemsRecorded: 0,
                SpendAddedUSD: 0,
                NextCursor: preference.SyncCursor,
            };
        }

        const activityStore =
            options?.ActivityStore ?? new DefaultWorkActivityStore(options?.Provider, ownerUser);
        const summarizer = options?.Summarizer ?? new DefaultWorkSurfaceSummarizer();

        let itemsFetched = 0;
        let itemsExcluded = 0;
        let itemsDeduplicated = 0;
        let itemsRecorded = 0;
        let spendAdded = 0;
        let hitCapMidBatch = false;
        let nextCursor = preference.SyncCursor;

        try {
            const batch = await this.ListChanges(
                oauth,
                preference,
                preference.SyncCursor,
                maxItems,
                ownerUser,
                now
            );
            itemsFetched = batch.Items.length;

            let disabledMidBatch = false;
            for (const item of batch.Items) {
                const externalKey = (item.ExternalItemKey ?? '').trim().slice(0, MAX_EXTERNAL_KEY_LENGTH);
                if (!externalKey) {
                    itemsExcluded++;
                    continue;
                }

                // 1. Pre-write exclusions honored STRICTLY before summarization or DB write
                const exclusionReason = EvaluateWorkSurfaceExclusion(item, surfaceType, preference);
                if (exclusionReason !== null) {
                    itemsExcluded++;
                    continue;
                }

                // 2. Idempotent deduplication before spending any summarization cost (owner-scoped read)
                const alreadyRecorded = await activityStore.ExistsByExternalKey(
                    ownerUser.ID,
                    surfaceType.ID,
                    externalKey,
                    ownerUser
                );
                if (alreadyRecorded) {
                    if (
                        item.ActivityKind === 'Calendar Event' &&
                        typeof activityStore.UpdateExistingCalendarEvent === 'function'
                    ) {
                        await activityStore.UpdateExistingCalendarEvent({
                            OwnerUserID: ownerUser.ID,
                            WorkSurfaceTypeID: surfaceType.ID,
                            ExternalItemKey: externalKey,
                            OccurredAt: item.OccurredAt,
                            SubjectOrTitle: item.SubjectOrTitle ?? null,
                            OwnerUser: ownerUser,
                        });
                    }
                    itemsDeduplicated++;
                    continue;
                }

                // 3. Re-check daily cost cap before summarizing
                if (dailySpend >= dailyCap) {
                    hitCapMidBatch = true;
                    break;
                }

                // 4. Re-read live preference before summarizing so concurrent switch-off, DM
                // toggle-off, channel deselection, or added exclusions halt before LLM spend (I1).
                const preSummarizeState = await this.checkLivePreferenceForItem(
                    activityStore,
                    preference.ID,
                    item,
                    surfaceType,
                    ownerUser
                );
                if (preSummarizeState === 'disabled') {
                    disabledMidBatch = true;
                    break;
                }
                if (preSummarizeState === 'excluded') {
                    itemsExcluded++;
                    continue;
                }

                // 5. Generate short model summary in memory; never persist raw message body (R2).
                // If an injected summarizer echoes raw body text verbatim, degrade safely to metadata-only.
                const summaryResult = await summarizer.Summarize(item, surfaceType);
                const cost = Math.max(0, Number(summaryResult.CostUSD) || 0);
                dailySpend += cost;
                spendAdded += cost;
                const safeSummary = summaryEchoesRawBody(summaryResult.Summary, item.SnippetForSummary)
                    ? (await new DefaultWorkSurfaceSummarizer().Summarize(item, surfaceType)).Summary
                    : summaryResult.Summary;

                // 6. Repeat live preference check right before InsertActivity to close the window
                // during async LLM summarization (I1).
                const preInsertState = await this.checkLivePreferenceForItem(
                    activityStore,
                    preference.ID,
                    item,
                    surfaceType,
                    ownerUser
                );
                if (preInsertState === 'disabled') {
                    disabledMidBatch = true;
                    break;
                }
                if (preInsertState === 'excluded') {
                    itemsExcluded++;
                    continue;
                }

                await activityStore.InsertActivity({
                    OwnerUserID: ownerUser.ID,
                    WorkSurfaceTypeID: surfaceType.ID,
                    UserConnectedAccountID: oauth.ConnectedAccount.ID,
                    Item: { ...item, ExternalItemKey: externalKey },
                    Summary: safeSummary,
                    OwnerUser: ownerUser,
                });
                itemsRecorded++;
            }

            if (disabledMidBatch) {
                return {
                    SurfaceCode: surfaceType.Code,
                    PreferenceID: preference.ID,
                    Status: 'Disabled',
                    ItemsFetched: itemsFetched,
                    ItemsExcluded: itemsExcluded,
                    ItemsDeduplicated: itemsDeduplicated,
                    ItemsRecorded: itemsRecorded,
                    SpendAddedUSD: Number(spendAdded.toFixed(4)),
                    NextCursor: preference.SyncCursor,
                };
            }

            // Only advance cursor when the full batch completed without stopping mid-batch on cost cap
            if (!hitCapMidBatch && batch.NextCursor !== null && batch.NextCursor !== undefined) {
                nextCursor = batch.NextCursor;
            }

            preference.DailySpendUSD = Number(dailySpend.toFixed(4));
            preference.DailySpendDate = new Date(`${todayKey}T00:00:00.000Z`);
            preference.SyncCursor = nextCursor;
            preference.LastSyncedAt = now;
            preference.LastError = null;
            const saveErr = await this.persistPreferenceBookkeeping(
                preference,
                ownerUser,
                options?.Provider
            );
            if (saveErr) {
                const safeSaveErr = SanitizeWorkSurfaceErrorMessage(saveErr);
                LogError(
                    `WorkSurface preference save failed for ${surfaceType.Code} (pref=${preference.ID}): ${safeSaveErr}`
                );
                return {
                    SurfaceCode: surfaceType.Code,
                    PreferenceID: preference.ID,
                    Status: 'Error',
                    ItemsFetched: itemsFetched,
                    ItemsExcluded: itemsExcluded,
                    ItemsDeduplicated: itemsDeduplicated,
                    ItemsRecorded: itemsRecorded,
                    SpendAddedUSD: Number(spendAdded.toFixed(4)),
                    NextCursor: preference.SyncCursor,
                    ErrorMessage: safeSaveErr,
                };
            }

            return {
                SurfaceCode: surfaceType.Code,
                PreferenceID: preference.ID,
                Status: hitCapMidBatch ? 'CostCapReached' : 'Synced',
                ItemsFetched: itemsFetched,
                ItemsExcluded: itemsExcluded,
                ItemsDeduplicated: itemsDeduplicated,
                ItemsRecorded: itemsRecorded,
                SpendAddedUSD: Number(spendAdded.toFixed(4)),
                NextCursor: nextCursor,
            };
        } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            const safeMsg = SanitizeWorkSurfaceErrorMessage(rawMsg);
            LogError(`WorkSurface sync failed for ${surfaceType.Code} (pref=${preference.ID}): ${safeMsg}`);
            if (spendAdded > 0) {
                preference.DailySpendUSD = Number(dailySpend.toFixed(4));
                preference.DailySpendDate = new Date(`${todayKey}T00:00:00.000Z`);
            }
            preference.LastError = safeMsg;
            try {
                const errSaveMsg = await this.persistPreferenceBookkeeping(
                    preference,
                    ownerUser,
                    options?.Provider
                );
                if (errSaveMsg) {
                    LogError(
                        `Failed to persist error/spend bookkeeping on UserWorkSurfacePreference ${preference.ID}: ${SanitizeWorkSurfaceErrorMessage(errSaveMsg)}`
                    );
                }
            } catch {
                // Best-effort error recording
            }
            return {
                SurfaceCode: surfaceType.Code,
                PreferenceID: preference.ID,
                Status: 'Error',
                ItemsFetched: itemsFetched,
                ItemsExcluded: itemsExcluded,
                ItemsDeduplicated: itemsDeduplicated,
                ItemsRecorded: itemsRecorded,
                SpendAddedUSD: Number(spendAdded.toFixed(4)),
                NextCursor: preference.SyncCursor,
                ErrorMessage: safeMsg,
            };
        }
    }

    private async checkLivePreferenceForItem(
        activityStore: IWorkActivityStore,
        preferenceId: string,
        item: ObservedWorkSurfaceItem,
        surfaceType: MJWorkSurfaceTypeEntity,
        ownerUser: UserInfo
    ): Promise<'allowed' | 'disabled' | 'excluded'> {
        if (typeof activityStore.ReloadPreferenceSnapshot === 'function') {
            const liveSnapshot = await activityStore.ReloadPreferenceSnapshot(preferenceId, ownerUser);
            if (!liveSnapshot || !liveSnapshot.IsEnabled) {
                return 'disabled';
            }
            return EvaluateWorkSurfaceExclusion(item, surfaceType, liveSnapshot) === null
                ? 'allowed'
                : 'excluded';
        }
        if (typeof activityStore.IsPreferenceStillEnabled === 'function') {
            const stillEnabled = await activityStore.IsPreferenceStillEnabled(preferenceId, ownerUser);
            return stillEnabled ? 'allowed' : 'disabled';
        }
        return 'allowed';
    }

    /**
     * Persists server-managed bookkeeping fields (`DailySpendUSD`, `DailySpendDate`, `SyncCursor`,
     * `LastSyncedAt`, `LastError`) while verifying `UUIDsEqual(preference.UserID, ownerUser.ID)`
     * fail-closed (F9). On a real Database provider when `preference` was loaded under `ownerUser`,
     * performs the narrow `System`-only write required by `MJUserWorkSurfacePreferenceEntityServer`.
     */
    private async persistPreferenceBookkeeping(
        preference: MJUserWorkSurfacePreferenceEntity,
        ownerUser: UserInfo,
        provider?: IMetadataProvider
    ): Promise<string | null> {
        if (!UUIDsEqual(preference.UserID, ownerUser.ID)) {
            return 'Refusing cross-user preference bookkeeping update.';
        }
        // B1: resolve provider from explicit option, entity's own ProviderToUse, owner's OwningProvider,
        // or Metadata.Provider so scheduled jobs running without an explicit Provider option still use
        // the System-write path for server-managed bookkeeping fields.
        const candidateEntityProvider: object | null | undefined = preference.ProviderToUse;
        const entityMetadataProvider =
            candidateEntityProvider && 'ProviderType' in candidateEntityProvider && 'GetEntityObject' in candidateEntityProvider
                ? (candidateEntityProvider as IMetadataProvider)
                : undefined;
        const resolvedProvider =
            provider ??
            entityMetadataProvider ??
            (ownerUser.OwningProvider as IMetadataProvider | undefined) ??
            (Metadata.Provider as IMetadataProvider | undefined); // global-provider-ok: fallback when caller omits explicit Provider
        const isDatabaseProvider = resolvedProvider?.ProviderType === 'Database';
        const sysUser =
            isDatabaseProvider && resolvedProvider
                ? (await WellKnownUserSource.Instance.GetSystemUser(resolvedProvider)) ??
                  UserCache.Instance.GetSystemUser()
                : null;
        const loadedAsNonSystem =
            Boolean(preference.ContextCurrentUser) &&
            Boolean(sysUser) &&
            !UUIDsEqual(preference.ContextCurrentUser?.ID, sysUser?.ID);

        if (
            isDatabaseProvider &&
            resolvedProvider &&
            sysUser &&
            loadedAsNonSystem &&
            typeof resolvedProvider.GetEntityObject === 'function'
        ) {
            const sysPref = await resolvedProvider.GetEntityObject<MJUserWorkSurfacePreferenceEntity>(
                USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                sysUser
            );
            if (!(await sysPref.Load(preference.ID))) {
                return 'Preference row no longer exists.';
            }
            if (!UUIDsEqual(sysPref.UserID, ownerUser.ID)) {
                return 'Refusing cross-user preference bookkeeping save.';
            }
            sysPref.DailySpendUSD = preference.DailySpendUSD;
            sysPref.DailySpendDate = preference.DailySpendDate;
            sysPref.SyncCursor = preference.SyncCursor;
            sysPref.LastSyncedAt = preference.LastSyncedAt;
            sysPref.LastError = preference.LastError;
            const saved = await sysPref.Save();
            return saved
                ? null
                : (sysPref.LatestResult?.CompleteMessage ??
                      'Failed to persist updated UserWorkSurfacePreference state.');
        }

        if (typeof preference.Save === 'function') {
            const saved = await preference.Save();
            return saved
                ? null
                : (preference.LatestResult?.CompleteMessage ??
                      'Failed to persist updated UserWorkSurfacePreference state.');
        }
        return null;
    }

    /**
     * Fetches a single item via the owning user's connection (for on-demand body/detail reads
     * without storing raw bodies in MJ).
     */
    public async FetchItemOnDemand(
        surfaceType: MJWorkSurfaceTypeEntity,
        preference: MJUserWorkSurfacePreferenceEntity,
        externalItemKey: string,
        ownerUser: UserInfo,
        options?: Pick<
            WorkSurfaceSyncOptions,
            'OAuthResolver' | 'Provider' | 'AgentId' | 'ApplicationId' | 'RequiredScopes' | 'RequireExplicitBinding'
        >
    ): Promise<ObservedWorkSurfaceItem | null> {
        if (!ownerUser?.ID?.trim() || !UUIDsEqual(preference.UserID, ownerUser.ID)) {
            return null;
        }
        if (!surfaceType.IsActive || !surfaceType.IsEnabledForOrg || !preference.IsEnabled) {
            return null;
        }
        const oauthResolver =
            options?.OAuthResolver ?? new DefaultWorkSurfaceOAuthResolver(options?.Provider);
        const requiredScopes = options?.RequiredScopes ?? ResolveRequiredScopesForWorkSurface(surfaceType.Code);
        const bindingCtx: WorkSurfaceOAuthBindingContext = {
            AgentId: options?.AgentId,
            ApplicationId: options?.ApplicationId,
            RequiredScopes: requiredScopes,
            RequireExplicitBinding: options?.RequireExplicitBinding ?? true,
        };
        const oauth = await oauthResolver.ResolveForPreference(preference, surfaceType, ownerUser, bindingCtx);
        if (!oauth) {
            return null;
        }
        return this.FetchItem(oauth, externalItemKey, ownerUser);
    }
}

/**
 * Instantiates a {@link BaseWorkSurfaceSource} subclass registered in `MJGlobal.ClassFactory`.
 */
export function ResolveWorkSurfaceDriver(
    driverClass: string | null | undefined
): BaseWorkSurfaceSource | null {
    const trimmed = (driverClass ?? '').trim();
    if (!trimmed) {
        return null;
    }
    try {
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseWorkSurfaceSource>(
            BaseWorkSurfaceSource,
            trimmed
        );
        if (!driver) {
            LogError(`No BaseWorkSurfaceSource driver is registered as '${trimmed}'.`);
        }
        return driver ?? null;
    } catch (error) {
        LogError(
            `BaseWorkSurfaceSource driver '${trimmed}' could not be created: ${error instanceof Error ? error.message : String(error)}`
        );
        return null;
    }
}
