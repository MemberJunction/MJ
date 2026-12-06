import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    EvaluateConnectedAccountAccess,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    ResolveRequiredScopesForWorkSurface,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, MJGlobal, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    EvaluateWorkSurfaceExclusion,
    FormatUtcDateKey,
    type IWorkSurfaceSummarizer,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceChangeBatch,
    type WorkSurfaceNotificationVerificationResult,
    type WorkSurfaceOAuthContext,
    type WorkSurfaceSummaryResult,
    type WorkSurfaceSyncResult,
} from './work-surface-types';

/** Default maximum observed items fetched per surface sync pass. */
const DEFAULT_MAX_ITEMS_PER_SYNC = 25;
/** Hard upper bound on items processed in one sync pass to keep cost and latency bounded. */
const HARD_MAX_ITEMS_PER_SYNC = 100;
/** Matches SQL column `WorkActivity.SubjectOrTitle nvarchar(500)`. */
const MAX_SUBJECT_LENGTH = 500;
/** Matches SQL column `WorkActivity.Summary nvarchar(2000)`. */
const MAX_SUMMARY_LENGTH = 2000;
/** Matches SQL column `WorkActivity.ExternalItemKey nvarchar(500)`. */
const MAX_EXTERNAL_KEY_LENGTH = 500;
/** Matches SQL column `WorkActivity.DeepLinkURL nvarchar(1000)`. */
const MAX_DEEPLINK_LENGTH = 1000;

interface StoredOAuthTokenPayload {
    access_token?: string;
    accessToken?: string;
    expires_at?: string;
    expiresAt?: string;
}

/** Optional caller identity for enforcing `MJ: User Connected Account Bindings` on work-surface OAuth resolution. */
export interface WorkSurfaceOAuthBindingContext {
    readonly AgentId?: string | null;
    readonly ApplicationId?: string | null;
    readonly RequiredScopes?: readonly string[];
    readonly RequireExplicitBinding?: boolean;
}

/** Seam for resolving a user's own connected account & access token (injectable for tests). */
export interface IWorkSurfaceOAuthResolver {
    ResolveForPreference(
        preference: MJUserWorkSurfacePreferenceEntity,
        surfaceType: MJWorkSurfaceTypeEntity,
        ownerUser: UserInfo,
        bindingContext?: WorkSurfaceOAuthBindingContext
    ): Promise<WorkSurfaceOAuthContext | null>;
}

/** Seam for persisting deduplicated `MJ: Work Activities` rows (injectable for tests). */
export interface IWorkActivityStore {
    ExistsByExternalKey(
        ownerUserId: string,
        workSurfaceTypeId: string,
        externalItemKey: string
    ): Promise<boolean>;
    /**
     * Optional hook updating an existing activity when a calendar event is rescheduled so
     * `OccurredAt` stays accurate and previously reviewed events re-enter the prep window.
     */
    UpdateExistingCalendarEvent?(input: {
        OwnerUserID: string;
        WorkSurfaceTypeID: string;
        ExternalItemKey: string;
        OccurredAt: Date;
        SubjectOrTitle: string | null;
    }): Promise<void>;
    /**
     * Optional hook verifying the user preference is still enabled right before persisting a row,
     * preventing an in-flight sync from writing rows after a concurrent switch-off or disconnect.
     */
    IsPreferenceStillEnabled?(preferenceId: string): Promise<boolean>;
    InsertActivity(input: {
        OwnerUserID: string;
        WorkSurfaceTypeID: string;
        UserConnectedAccountID: string | null;
        Item: ObservedWorkSurfaceItem;
        Summary: string;
    }): Promise<string>;
}

/** Options accepted by {@link BaseWorkSurfaceSource.SyncForUserPreference}. */
export interface WorkSurfaceSyncOptions {
    MaxItems?: number;
    Now?: Date;
    OAuthResolver?: IWorkSurfaceOAuthResolver;
    ActivityStore?: IWorkActivityStore;
    Summarizer?: IWorkSurfaceSummarizer;
    Provider?: IMetadataProvider;
    AgentId?: string | null;
    ApplicationId?: string | null;
    RequiredScopes?: readonly string[];
    RequireExplicitBinding?: boolean;
}

function sanitizeHttpsDeepLink(raw: string | null | undefined): string | null {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:') {
            return null;
        }
        return parsed.toString().slice(0, MAX_DEEPLINK_LENGTH);
    } catch {
        return null;
    }
}

/**
 * Default deterministic metadata-only summarizer producing a concise reference summary strictly
 * from item metadata (surface, kind, subject/title, sender/participant count).
 *
 * Security & privacy invariant (§8A, "store message bodies = NO"):
 * This fallback NEVER copies `item.SnippetForSummary` (bodyPreview, Gmail snippet, or calendar
 * description) into `WorkActivity.Summary`. `SnippetForSummary` is solely an ephemeral in-memory
 * input for an injected LLM {@link IWorkSurfaceSummarizer}.
 */
export class DefaultWorkSurfaceSummarizer implements IWorkSurfaceSummarizer {
    public async Summarize(
        item: ObservedWorkSurfaceItem,
        surfaceType: MJWorkSurfaceTypeEntity
    ): Promise<WorkSurfaceSummaryResult> {
        const title = (item.SubjectOrTitle ?? '').trim();
        const sender =
            item.Participants?.find((p) => p.role === 'from' || p.role === 'organizer') ?? null;
        const senderLabel = sender?.name?.trim() || sender?.address?.trim() || item.SenderAddress?.trim() || '';
        const participantCount = item.Participants?.length ?? 0;

        const parts: string[] = [`[${surfaceType.Name} / ${item.ActivityKind}]`];
        if (title) {
            parts.push(title);
        } else {
            parts.push('(no subject)');
        }
        if (senderLabel) {
            parts.push(`from ${senderLabel}`);
        }
        if (participantCount > 1) {
            parts.push(`(${participantCount} participants)`);
        }
        return {
            Summary: parts.join(' ').slice(0, MAX_SUMMARY_LENGTH),
            CostUSD: 0,
        };
    }
}

/**
 * Default OAuth resolver reading the owning user's `MJ: User Connected Accounts` row and its 1:1
 * encrypted token vault row (`MJ: User Connected Account Tokens`) strictly under `System`
 * authority while verifying `account.UserID === ownerUser.ID`.
 */
export class DefaultWorkSurfaceOAuthResolver implements IWorkSurfaceOAuthResolver {
    private readonly provider?: IMetadataProvider;

    constructor(provider?: IMetadataProvider) {
        this.provider = provider;
    }

    public async ResolveForPreference(
        preference: MJUserWorkSurfacePreferenceEntity,
        surfaceType: MJWorkSurfaceTypeEntity,
        ownerUser: UserInfo,
        bindingContext?: WorkSurfaceOAuthBindingContext
    ): Promise<WorkSurfaceOAuthContext | null> {
        const requiredProvider = surfaceType.ConnectedAccountProvider?.trim();
        if (!requiredProvider) {
            return null;
        }
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();

        const filter = preference.UserConnectedAccountID
            ? `ID='${EscapeSQLString(preference.UserConnectedAccountID)}' AND UserID='${EscapeSQLString(ownerUser.ID)}' AND Type='${EscapeSQLString(requiredProvider)}' AND Status='Connected'`
            : `UserID='${EscapeSQLString(ownerUser.ID)}' AND Type='${EscapeSQLString(requiredProvider)}' AND Status='Connected'`;

        const acctResult = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: filter,
                MaxRows: 10,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!acctResult.Success || acctResult.Results.length === 0) {
            return null;
        }

        for (const account of acctResult.Results) {
            const access = await EvaluateConnectedAccountAccess({
                Account: account,
                OwnerUserId: ownerUser.ID,
                SystemUser: systemUser,
                AgentId: bindingContext?.AgentId,
                ApplicationId: bindingContext?.ApplicationId,
                RequiredScopes: bindingContext?.RequiredScopes,
                RequireExplicitBinding: bindingContext?.RequireExplicitBinding,
                MetadataProvider: this.provider,
            });
            if (!access.Allowed) {
                continue;
            }

            const tokenResult = await rv.RunView<MJUserConnectedAccountTokenEntity>(
                {
                    EntityName: USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
                    ExtraFilter: `UserConnectedAccountID='${EscapeSQLString(account.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                systemUser
            );
            if (!tokenResult.Success || tokenResult.Results.length === 0) {
                continue;
            }

            const payload = SafeJSONParse<StoredOAuthTokenPayload>(tokenResult.Results[0].EncryptedTokenJSON);
            const token = (payload?.access_token ?? payload?.accessToken ?? '').trim();
            if (!token) {
                continue;
            }

            const nowMs = Date.now();
            if (account.ExpiresAt instanceof Date && Number.isFinite(account.ExpiresAt.getTime())) {
                if (account.ExpiresAt.getTime() <= nowMs) {
                    continue;
                }
            } else {
                const expStr = payload?.expires_at ?? payload?.expiresAt;
                if (expStr && Number.isFinite(Date.parse(expStr)) && Date.parse(expStr) <= nowMs) {
                    continue;
                }
            }

            return {
                ConnectedAccount: account,
                AccessToken: token,
                AllowedScopes: access.AllowedScopes,
            };
        }

        return null;
    }

    private async resolveSystemUser(): Promise<UserInfo> {
        const sys =
            (this.provider ? await WellKnownUserSource.Instance.GetSystemUser(this.provider) : null) ??
            UserCache.Instance.GetSystemUser();
        if (!sys) {
            throw new Error('System user is unavailable for work-surface OAuth resolution.');
        }
        return sys;
    }
}

/** Default database store writing deduplicated, observed-only `MJ: Work Activities` rows. */
export class DefaultWorkActivityStore implements IWorkActivityStore {
    private readonly provider?: IMetadataProvider;

    constructor(provider?: IMetadataProvider) {
        this.provider = provider;
    }

    public async ExistsByExternalKey(
        ownerUserId: string,
        workSurfaceTypeId: string,
        externalItemKey: string
    ): Promise<boolean> {
        const truncatedKey = externalItemKey.trim().slice(0, MAX_EXTERNAL_KEY_LENGTH);
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(ownerUserId)}' AND WorkSurfaceTypeID='${EscapeSQLString(workSurfaceTypeId)}' AND ExternalItemKey='${EscapeSQLString(truncatedKey)}'`,
                ResultType: 'count_only',
            },
            systemUser
        );
        return Boolean(res.Success && res.TotalRowCount > 0);
    }

    public async UpdateExistingCalendarEvent(input: {
        OwnerUserID: string;
        WorkSurfaceTypeID: string;
        ExternalItemKey: string;
        OccurredAt: Date;
        SubjectOrTitle: string | null;
    }): Promise<void> {
        const truncatedKey = input.ExternalItemKey.trim().slice(0, MAX_EXTERNAL_KEY_LENGTH);
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView<MJWorkActivityEntity>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(input.OwnerUserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(input.WorkSurfaceTypeID)}' AND ExternalItemKey='${EscapeSQLString(truncatedKey)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );
        if (!res.Success || res.Results.length === 0) {
            return;
        }
        const existing = res.Results[0];
        const prevMs =
            existing.OccurredAt instanceof Date
                ? existing.OccurredAt.getTime()
                : Date.parse(String(existing.OccurredAt));
        const nextMs = input.OccurredAt.getTime();
        if (Number.isFinite(nextMs) && prevMs !== nextMs) {
            existing.OccurredAt = input.OccurredAt;
            if (input.SubjectOrTitle) {
                existing.SubjectOrTitle = input.SubjectOrTitle.trim().slice(0, MAX_SUBJECT_LENGTH);
            }
            if (existing.AttentionStatus === 'Reviewed') {
                existing.AttentionStatus = 'Pending';
            }
            const saved = await existing.Save();
            if (!saved) {
                LogError(
                    `Failed to update rescheduled calendar event WorkActivity ${existing.ID}: ${
                        existing.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
        }
    }

    public async IsPreferenceStillEnabled(preferenceId: string): Promise<boolean> {
        const systemUser = await this.resolveSystemUser();
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView(
            {
                EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(preferenceId)}' AND IsEnabled=1`,
                ResultType: 'count_only',
            },
            systemUser
        );
        return Boolean(res.Success && res.TotalRowCount > 0);
    }

    private resolveProvider(user?: UserInfo): IMetadataProvider {
        return (
            this.provider ??
            (user?.OwningProvider as IMetadataProvider | undefined) ??
            Metadata.Provider // global-provider-ok: fallback when caller does not supply an explicit provider
        );
    }

    public async InsertActivity(input: {
        OwnerUserID: string;
        WorkSurfaceTypeID: string;
        UserConnectedAccountID: string | null;
        Item: ObservedWorkSurfaceItem;
        Summary: string;
    }): Promise<string> {
        const systemUser = await this.resolveSystemUser();
        const md = this.resolveProvider(systemUser);
        const row = await md.GetEntityObject<MJWorkActivityEntity>(
            WORK_ACTIVITY_ENTITY_NAME,
            systemUser
        );
        row.OwnerUserID = input.OwnerUserID;
        row.WorkSurfaceTypeID = input.WorkSurfaceTypeID;
        row.UserConnectedAccountID = input.UserConnectedAccountID;
        row.ActivityKind = input.Item.ActivityKind;
        row.ExternalItemKey = input.Item.ExternalItemKey.trim().slice(0, MAX_EXTERNAL_KEY_LENGTH);
        row.ExternalThreadKey = input.Item.ExternalThreadKey?.trim().slice(0, MAX_EXTERNAL_KEY_LENGTH) || null;
        row.ChannelOrFolderKey = input.Item.ChannelOrFolderKey?.trim().slice(0, 255) || null;
        row.SubjectOrTitle = input.Item.SubjectOrTitle?.trim().slice(0, MAX_SUBJECT_LENGTH) || null;
        row.Summary = input.Summary.trim().slice(0, MAX_SUMMARY_LENGTH) || null;
        row.ParticipantsJSON =
            input.Item.Participants && input.Item.Participants.length > 0
                ? JSON.stringify(input.Item.Participants)
                : null;
        row.OccurredAt = input.Item.OccurredAt;
        row.DeepLinkURL = sanitizeHttpsDeepLink(input.Item.DeepLinkURL);
        row.SourceEntityID = input.Item.SourceEntityID?.trim() || null;
        row.SourceRecordID = input.Item.SourceRecordID?.trim() || null;
        row.SensitivityLabel = input.Item.SensitivityLabel?.trim().slice(0, 100) || null;
        row.IsObservedContent = true;
        row.AttentionStatus = 'Pending';

        const saved = await row.Save();
        if (!saved) {
            throw new Error(
                `Failed to persist MJ: Work Activities row (${input.Item.ExternalItemKey}): ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
        return row.ID;
    }

    private async resolveSystemUser(): Promise<UserInfo> {
        const sys =
            (this.provider ? await WellKnownUserSource.Instance.GetSystemUser(this.provider) : null) ??
            UserCache.Instance.GetSystemUser();
        if (!sys) {
            throw new Error('System user is unavailable for WorkActivity persistence.');
        }
        return sys;
    }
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
    protected abstract ListChanges(
        oauth: WorkSurfaceOAuthContext,
        preference: MJUserWorkSurfacePreferenceEntity,
        cursor: string | null,
        maxItems: number,
        ownerUser: UserInfo
    ): Promise<WorkSurfaceChangeBatch>;

    /** Fetches a single item on demand (e.g. from a push notification or on-demand read). */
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
        const dailyCap = Number(preference.DailyCostCapUSD ?? surfaceType.DefaultDailyCostCapUSD ?? 0);

        if (dailyCap <= 0 || dailySpend >= dailyCap) {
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
        const bindingCtx: WorkSurfaceOAuthBindingContext | undefined =
            options?.AgentId || options?.ApplicationId || options?.RequireExplicitBinding
                ? {
                      AgentId: options.AgentId,
                      ApplicationId: options.ApplicationId,
                      RequiredScopes: requiredScopes,
                      RequireExplicitBinding: options.RequireExplicitBinding,
                  }
                : undefined;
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
            options?.ActivityStore ?? new DefaultWorkActivityStore(options?.Provider);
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
                ownerUser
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

                // 2. Idempotent deduplication before spending any summarization cost
                const alreadyRecorded = await activityStore.ExistsByExternalKey(
                    ownerUser.ID,
                    surfaceType.ID,
                    externalKey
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

                // 4. Re-check preference enabled state before writing so concurrent switch-off/disconnect halts in-flight sync
                if (typeof activityStore.IsPreferenceStillEnabled === 'function') {
                    const stillEnabled = await activityStore.IsPreferenceStillEnabled(preference.ID);
                    if (!stillEnabled) {
                        disabledMidBatch = true;
                        break;
                    }
                }

                // 5. Generate short model summary in memory; never persist raw message body
                const summaryResult = await summarizer.Summarize(item, surfaceType);
                const cost = Math.max(0, Number(summaryResult.CostUSD) || 0);
                dailySpend += cost;
                spendAdded += cost;

                await activityStore.InsertActivity({
                    OwnerUserID: ownerUser.ID,
                    WorkSurfaceTypeID: surfaceType.ID,
                    UserConnectedAccountID: oauth.ConnectedAccount.ID,
                    Item: { ...item, ExternalItemKey: externalKey },
                    Summary: summaryResult.Summary,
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
            if (typeof preference.Save === 'function') {
                const prefSaved = await preference.Save();
                if (!prefSaved) {
                    const saveErr =
                        preference.LatestResult?.CompleteMessage ??
                        'Failed to persist updated UserWorkSurfacePreference state.';
                    LogError(
                        `WorkSurface preference save failed for ${surfaceType.Code} (pref=${preference.ID}): ${saveErr}`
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
                        ErrorMessage: saveErr,
                    };
                }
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
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`WorkSurface sync failed for ${surfaceType.Code} (pref=${preference.ID}): ${msg}`);
            if (spendAdded > 0) {
                preference.DailySpendUSD = Number(dailySpend.toFixed(4));
                preference.DailySpendDate = new Date(`${todayKey}T00:00:00.000Z`);
            }
            preference.LastError = msg.slice(0, 1000);
            if (typeof preference.Save === 'function') {
                try {
                    const saved = await preference.Save();
                    if (!saved) {
                        LogError(
                            `Failed to persist error/spend bookkeeping on UserWorkSurfacePreference ${preference.ID}: ${
                                preference.LatestResult?.CompleteMessage ?? 'unknown error'
                            }`
                        );
                    }
                } catch {
                    // Best-effort error recording
                }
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
                ErrorMessage: msg,
            };
        }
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
        const bindingCtx: WorkSurfaceOAuthBindingContext | undefined =
            options?.AgentId || options?.ApplicationId || options?.RequireExplicitBinding
                ? {
                      AgentId: options.AgentId,
                      ApplicationId: options.ApplicationId,
                      RequiredScopes: requiredScopes,
                      RequireExplicitBinding: options.RequireExplicitBinding,
                  }
                : undefined;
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
