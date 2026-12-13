import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ERR_WORK_ACTIVITY_CROSS_USER_DENIED,
    ERR_WORK_ACTIVITY_OWNER_REQUIRED,
    EvaluateConnectedAccountAccess,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTokenEntity,
    MJUserWorkSurfacePreferenceEntity,
    MJWorkActivityEntity,
    MJWorkSurfaceTypeEntity,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_ACTIVITY_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import {
    type IWorkSurfaceSummarizer,
    type ObservedWorkSurfaceItem,
    type WorkSurfaceOAuthContext,
    type WorkSurfaceSummaryResult,
} from './work-surface-types';

/** Matches SQL column `WorkActivity.SubjectOrTitle nvarchar(500)`. */
const MAX_SUBJECT_LENGTH = 500;
/** Matches SQL column `WorkActivity.Summary nvarchar(2000)`. */
const MAX_SUMMARY_LENGTH = 2000;
/** Matches SQL column `WorkActivity.ExternalItemKey nvarchar(500)`. */
const MAX_EXTERNAL_KEY_LENGTH = 500;
/** Matches SQL column `WorkActivity.DeepLinkURL nvarchar(1000)`. */
const MAX_DEEPLINK_LENGTH = 1000;
/** Matches SQL column `WorkActivity.ChannelOrFolderKey nvarchar(255)`. */
const MAX_CHANNEL_OR_FOLDER_LENGTH = 255;
/** Matches SQL column `WorkActivity.SensitivityLabel nvarchar(100)`. */
const MAX_SENSITIVITY_LABEL_LENGTH = 100;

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

/** Live preference snapshot re-read before recording an activity row (I1 / F10). */
export interface WorkSurfacePreferenceLiveSnapshot {
    IsEnabled: boolean;
    IncludeDirectMessages: boolean;
    SelectedChannelsJSON: string | null;
    ExclusionsJSON: string | null;
}

/** Seam for persisting deduplicated `MJ: Work Activities` rows (injectable for tests). */
export interface IWorkActivityStore {
    ExistsByExternalKey(
        ownerUserId: string,
        workSurfaceTypeId: string,
        externalItemKey: string,
        ownerUser?: UserInfo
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
        OwnerUser?: UserInfo;
    }): Promise<void>;
    /**
     * Optional hook verifying the user preference is still enabled right before persisting a row,
     * preventing an in-flight sync from writing rows after a concurrent switch-off or disconnect.
     */
    IsPreferenceStillEnabled?(preferenceId: string, ownerUser?: UserInfo): Promise<boolean>;
    /**
     * Optional hook re-reading the live preference (`IsEnabled`, `IncludeDirectMessages`,
     * `SelectedChannelsJSON`, `ExclusionsJSON`) right before persisting a row so concurrent
     * scope narrowing immediately takes effect for in-flight syncs (I1 / F10).
     */
    ReloadPreferenceSnapshot?(
        preferenceId: string,
        ownerUser?: UserInfo
    ): Promise<WorkSurfacePreferenceLiveSnapshot | null>;
    InsertActivity(input: {
        OwnerUserID: string;
        WorkSurfaceTypeID: string;
        UserConnectedAccountID: string | null;
        Item: ObservedWorkSurfaceItem;
        Summary: string;
        OwnerUser?: UserInfo;
    }): Promise<string>;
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
 * Default OAuth resolver (F9 + connected-account bindings/types):
 * 1. Reads the owning user's `MJ: User Connected Accounts` row strictly under `ownerUser` so
 *    owner-only RLS and `MJUserConnectedAccountEntityServer` enforce account ownership.
 * 2. Evaluates `MJ: User Connected Account Types` (`Status='Active'`, `IsEnabledForOrg=true`) and
 *    fail-closed polymorphic `MJ: User Connected Account Bindings` via {@link EvaluateConnectedAccountAccess}.
 * 3. Narrow `System`-only vault read: ONLY after verifying `account.UserID === ownerUser.ID` and
 *    binding authorization, reads the 1:1 encrypted secret row from `MJ: User Connected Account Tokens`
 *    under `System`, because the token vault intentionally grants zero non-`System` read permissions.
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
        if (!requiredProvider || !ownerUser?.ID?.trim()) {
            return null;
        }
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();

        const filter = preference.UserConnectedAccountID
            ? `ID='${EscapeSQLString(preference.UserConnectedAccountID)}' AND UserID='${EscapeSQLString(ownerUser.ID)}' AND Type='${EscapeSQLString(requiredProvider)}' AND Status='Connected'`
            : `UserID='${EscapeSQLString(ownerUser.ID)}' AND Type='${EscapeSQLString(requiredProvider)}' AND Status='Connected'`;

        // Owner-scoped read: respects MJ: User Connected Accounts owner-only RLS (F9)
        const acctResult = await rv.RunView<MJUserConnectedAccountEntity>(
            {
                EntityName: USER_CONNECTED_ACCOUNT_ENTITY_NAME,
                ExtraFilter: filter,
                MaxRows: 10,
                ResultType: 'entity_object',
            },
            ownerUser
        );
        if (!acctResult.Success || acctResult.Results.length === 0) {
            return null;
        }

        const systemUser = await this.resolveSystemUser();
        for (const account of acctResult.Results) {
            if (!UUIDsEqual(account.UserID, ownerUser.ID) || account.Status !== 'Connected') {
                continue;
            }
            const access = await EvaluateConnectedAccountAccess({
                Account: account,
                OwnerUserId: ownerUser.ID,
                SystemUser: systemUser,
                AgentId: bindingContext?.AgentId,
                ApplicationId: bindingContext?.ApplicationId,
                RequiredScopes: bindingContext?.RequiredScopes,
                RequireExplicitBinding: bindingContext?.RequireExplicitBinding ?? true,
                MetadataProvider: this.provider,
            });
            if (!access.Allowed) {
                continue;
            }

            // Narrow System-only exception: MJ: User Connected Account Tokens has zero non-System grants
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

/**
 * Default database store writing deduplicated, observed-only `MJ: Work Activities` rows (F9 / I8).
 *
 * Security scoping:
 * - Always requires a valid `ownerUser` in the constructor (fail-closed — zero unscoped reads).
 * - All reads (`ExistsByExternalKey`, `ReloadPreferenceSnapshot`, `IsPreferenceStillEnabled`, and
 *   the lookup inside `UpdateExistingCalendarEvent`) execute strictly under `ownerUser` so
 *   owner-only RLS is enforced.
 * - Cross-user guard: every read or write verifies `UUIDsEqual(targetOwnerUserId, ownerUser.ID)`
 *   fail-closed before touching the database.
 * - Narrow `System`-only writes: `InsertActivity` and the server-managed timestamp/status save in
 *   `UpdateExistingCalendarEvent` run as `System` solely because `MJWorkActivityEntityServer` and
 *   `MJ: Entity Permissions` (`CanCreate = 0` for `UI`) restrict creation to server-managed flows.
 */
export class DefaultWorkActivityStore implements IWorkActivityStore {
    private readonly provider?: IMetadataProvider;
    private readonly boundOwnerUser: UserInfo;

    constructor(provider: IMetadataProvider | undefined, ownerUser: UserInfo) {
        if (!ownerUser?.ID?.trim()) {
            throw new Error(
                `${ERR_WORK_ACTIVITY_OWNER_REQUIRED}: DefaultWorkActivityStore requires a valid ownerUser; unscoped reads and writes are forbidden.`
            );
        }
        this.provider = provider;
        this.boundOwnerUser = ownerUser;
    }

    private resolveOwnerOrThrow(targetOwnerUserId: string, overrideOwner?: UserInfo): UserInfo {
        const effectiveOwner = overrideOwner ?? this.boundOwnerUser;
        if (!effectiveOwner?.ID?.trim()) {
            throw new Error(
                `${ERR_WORK_ACTIVITY_OWNER_REQUIRED}: Refusing WorkActivity operation without an authenticated ownerUser.`
            );
        }
        if (overrideOwner && !UUIDsEqual(overrideOwner.ID, this.boundOwnerUser.ID)) {
            throw new Error(
                `${ERR_WORK_ACTIVITY_CROSS_USER_DENIED}: Refusing cross-user WorkActivity operation: override owner does not match bound ownerUser.`
            );
        }
        if (!UUIDsEqual(targetOwnerUserId, effectiveOwner.ID)) {
            throw new Error(
                `${ERR_WORK_ACTIVITY_CROSS_USER_DENIED}: Refusing cross-user WorkActivity operation: target owner does not match authenticated ownerUser.`
            );
        }
        return effectiveOwner;
    }

    public async ExistsByExternalKey(
        ownerUserId: string,
        workSurfaceTypeId: string,
        externalItemKey: string,
        ownerUser?: UserInfo
    ): Promise<boolean> {
        const effectiveOwner = this.resolveOwnerOrThrow(ownerUserId, ownerUser);
        const truncatedKey = externalItemKey.trim().slice(0, MAX_EXTERNAL_KEY_LENGTH);
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(ownerUserId)}' AND WorkSurfaceTypeID='${EscapeSQLString(workSurfaceTypeId)}' AND ExternalItemKey='${EscapeSQLString(truncatedKey)}'`,
                ResultType: 'count_only',
            },
            effectiveOwner
        );
        if (!res.Success) {
            throw new Error(
                `ExistsByExternalKey query failed for WorkSurfaceType ${workSurfaceTypeId}: ${res.ErrorMessage || 'unknown error'}`
            );
        }
        return res.TotalRowCount > 0;
    }

    public async UpdateExistingCalendarEvent(input: {
        OwnerUserID: string;
        WorkSurfaceTypeID: string;
        ExternalItemKey: string;
        OccurredAt: Date;
        SubjectOrTitle: string | null;
        OwnerUser?: UserInfo;
    }): Promise<void> {
        const effectiveOwner = this.resolveOwnerOrThrow(input.OwnerUserID, input.OwnerUser);
        const truncatedKey = input.ExternalItemKey.trim().slice(0, MAX_EXTERNAL_KEY_LENGTH);
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView<MJWorkActivityEntity>(
            {
                EntityName: WORK_ACTIVITY_ENTITY_NAME,
                ExtraFilter: `OwnerUserID='${EscapeSQLString(input.OwnerUserID)}' AND WorkSurfaceTypeID='${EscapeSQLString(input.WorkSurfaceTypeID)}' AND ExternalItemKey='${EscapeSQLString(truncatedKey)}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            effectiveOwner
        );
        if (!res.Success || res.Results.length === 0) {
            return;
        }
        const existing = res.Results[0];
        if (!UUIDsEqual(existing.OwnerUserID, effectiveOwner.ID)) {
            throw new Error(
                'Refusing cross-user WorkActivity calendar update: loaded record owner does not match ownerUser.'
            );
        }
        const prevMs =
            existing.OccurredAt instanceof Date
                ? existing.OccurredAt.getTime()
                : Date.parse(String(existing.OccurredAt));
        const nextMs = input.OccurredAt.getTime();
        if (Number.isFinite(nextMs) && prevMs !== nextMs) {
            // Narrow System write: OccurredAt/SubjectOrTitle/Pending are server-managed on MJWorkActivityEntityServer
            const systemUser = await this.resolveSystemUser();
            const md = this.resolveProvider(systemUser);
            const sysRow = await md.GetEntityObject<MJWorkActivityEntity>(
                WORK_ACTIVITY_ENTITY_NAME,
                systemUser
            );
            if (!(await sysRow.Load(existing.ID))) {
                return;
            }
            if (!UUIDsEqual(sysRow.OwnerUserID, effectiveOwner.ID)) {
                throw new Error(
                    'Refusing cross-user WorkActivity calendar save: persisted owner does not match ownerUser.'
                );
            }
            sysRow.OccurredAt = input.OccurredAt;
            if (input.SubjectOrTitle) {
                sysRow.SubjectOrTitle = input.SubjectOrTitle.trim().slice(0, MAX_SUBJECT_LENGTH);
            }
            if (sysRow.AttentionStatus === 'Reviewed') {
                sysRow.AttentionStatus = 'Pending';
            }
            const saved = await sysRow.Save();
            if (!saved) {
                LogError(
                    `Failed to update rescheduled calendar event WorkActivity ${sysRow.ID}: ${
                        sysRow.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
        }
    }

    public async ReloadPreferenceSnapshot(
        preferenceId: string,
        ownerUser?: UserInfo
    ): Promise<WorkSurfacePreferenceLiveSnapshot | null> {
        const effectiveOwner = this.resolveOwnerOrThrow(this.boundOwnerUser.ID, ownerUser);
        const rv = this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
        const res = await rv.RunView<{
            IsEnabled: boolean;
            IncludeDirectMessages: boolean;
            SelectedChannelsJSON: string | null;
            ExclusionsJSON: string | null;
        }>(
            {
                EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
                ExtraFilter: `ID='${EscapeSQLString(preferenceId)}' AND UserID='${EscapeSQLString(effectiveOwner.ID)}'`,
                Fields: ['IsEnabled', 'IncludeDirectMessages', 'SelectedChannelsJSON', 'ExclusionsJSON'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            effectiveOwner
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }
        const row = res.Results[0];
        return {
            IsEnabled: Boolean(row.IsEnabled),
            IncludeDirectMessages: Boolean(row.IncludeDirectMessages),
            SelectedChannelsJSON: row.SelectedChannelsJSON ?? null,
            ExclusionsJSON: row.ExclusionsJSON ?? null,
        };
    }

    public async IsPreferenceStillEnabled(
        preferenceId: string,
        ownerUser?: UserInfo
    ): Promise<boolean> {
        const snapshot = await this.ReloadPreferenceSnapshot(preferenceId, ownerUser);
        return Boolean(snapshot?.IsEnabled);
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
        OwnerUser?: UserInfo;
    }): Promise<string> {
        this.resolveOwnerOrThrow(input.OwnerUserID, input.OwnerUser);
        // Narrow System write: UI has CanCreate = 0 on MJ: Work Activities (server-managed creation)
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
        row.ChannelOrFolderKey =
            input.Item.ChannelOrFolderKey?.trim().slice(0, MAX_CHANNEL_OR_FOLDER_LENGTH) || null;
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
        row.SensitivityLabel =
            input.Item.SensitivityLabel?.trim().slice(0, MAX_SENSITIVITY_LABEL_LENGTH) || null;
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
