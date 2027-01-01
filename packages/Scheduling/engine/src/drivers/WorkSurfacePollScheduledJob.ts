import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    type MJScheduledJobEntity,
    type MJWorkSurfaceTypeEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDMap, UUIDSet } from '@memberjunction/global';
import {
    type NotificationContent,
    type ScheduledJobConfiguration,
    type ScheduledJobResult,
} from '@memberjunction/scheduling-base-types';
import {
    DEFAULT_ATTENTION_PASS_MAX_USERS,
    RunWorkActivityAttentionPass,
    SanitizeWorkSurfaceErrorMessage,
    type WorkActivityAttentionPassOptions,
    type WorkActivityAttentionPassResult,
} from '@memberjunction/ai-agents';
import { BaseScheduledJob, type ScheduledJobExecutionContext } from '../BaseScheduledJob';
import {
    IsInboxAccountCoveredByBackgroundSync,
    IsInboxDriverCoveredByBackgroundSync,
    ResolveActiveInboxBackgroundSyncCoverage,
} from './InboxBackgroundSyncScheduledJobDriver';

/** Maximum characters retained for the combined scheduled-job run ErrorMessage summary. */
const MAX_POLL_JOB_ERROR_SUMMARY_CHARS = 500;
/** Hard upper bound on users polled in a single scheduled execution to bound wall-clock and API load. */
const HARD_MAX_USERS_PER_POLL_RUN = 500;
/** Hard upper bound on items synced per surface in a single poll run (matches BaseWorkSurfaceSource cap). */
const HARD_MAX_ITEMS_PER_SURFACE = 100;
/** Default items fetched per surface when unset in job configuration. */
const DEFAULT_MAX_ITEMS_PER_SURFACE = 25;
/** Hard upper bound on pending activities evaluated per user in one poll run. */
const HARD_MAX_PENDING_ACTIVITIES_PER_USER = 200;

interface GlobalUserCacheRef {
    Users?: readonly UserInfo[];
    GetSystemUser?: () => UserInfo | undefined;
}

/** Lowercased Work Surface codes overlapped by Unified Inbox channel drivers (never double-polled when Inbox Background Sync is active). */
export const WORK_SURFACE_TO_INBOX_DRIVER_MAP: Readonly<Record<string, string>> = {
    microsoftmail: 'OutlookGraph',
    gmail: 'GmailOAuth',
    teamschat: 'TeamsDelegatedChannels',
};

/**
 * Full list of Inbox channel drivers required before suppressing each overlapping Work Surface.
 * `teamschat` (`TeamsChatSurface`) polls BOTH 1:1/group chats AND Teams Channels, so channel
 * polling must ONLY be suppressed when `TeamsDelegatedChannels` is actively syncing (alongside
 * `TeamsDelegatedChat` for DMs/group chats).
 */
export const WORK_SURFACE_REQUIRED_INBOX_DRIVERS: Readonly<Record<string, ReadonlyArray<string>>> = {
    microsoftmail: ['OutlookGraph'],
    gmail: ['GmailOAuth'],
    teamschat: ['TeamsDelegatedChat', 'TeamsDelegatedChannels'],
};

/** Result describing which messaging work surfaces are already covered by active Unified Inbox Background Sync. */
export interface WorkSurfaceInboxCoverageResult {
    Status?: 'active' | 'inactive' | 'unknown';
    InboxBackgroundSyncActive: boolean;
    CoveredSurfacesByUser: UUIDMap<Set<string>>;
    ErrorMessage?: string;
}

/** Injectable Inbox overlap discovery seam for deterministic unit testing. */
export type WorkSurfacePollDiscoverInboxCoverageFn = (params: {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    EligibleUserIDs: readonly string[];
}) => Promise<WorkSurfaceInboxCoverageResult>;

/** Configuration JSON schema for `ScheduledJobWorkSurfacePoll`. */
export interface WorkSurfacePollJobConfiguration extends ScheduledJobConfiguration {
    /** When true (default), skips Mail/Slack/Teams polling for users already covered by an active Unified Inbox account whenever Unified Inbox Background Sync is Active. */
    SkipInboxCoveredSurfaces?: boolean;
    MaxUsersPerRun?: number;
    MaxItemsPerSurface?: number;
    MaxPendingActivitiesPerUser?: number;
    MaxDailyCostPerUserUSD?: number;
    SurfaceCodes?: string[];
    AgentID?: string;
}

/** Injectable candidate discovery seam for deterministic unit testing of `WorkSurfacePollScheduledJob`. */
export type WorkSurfacePollDiscoverCandidatesFn = (params: {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    SurfaceCodes?: readonly string[];
    MaxUsers: number;
}) => Promise<{
    OrgEnabledSurfaceCodes: string[];
    EligibleUserIDs: string[];
    EnabledSurfacesByUser?: UUIDMap<string[]>;
    SurfaceLastSyncedMsByUser?: UUIDMap<Map<string, number | null>>;
}>;

/** Injectable per-user attention-pass runner seam for deterministic unit testing. */
export type WorkSurfacePollRunAttentionPassFn = (
    schedulerContextUser: UserInfo,
    options?: WorkActivityAttentionPassOptions
) => Promise<WorkActivityAttentionPassResult>;

/** Optional dependency overrides for `WorkSurfacePollScheduledJob`. */
export interface WorkSurfacePollScheduledJobDeps {
    DiscoverCandidates?: WorkSurfacePollDiscoverCandidatesFn;
    RunAttentionPass?: WorkSurfacePollRunAttentionPassFn;
    DiscoverInboxCoverage?: WorkSurfacePollDiscoverInboxCoverageFn;
}

/**
 * Scheduled job driver (`ScheduledJobWorkSurfacePoll`) that discovers opted-in users with active
 * `MJ: User Work Surface Preferences` (`IsEnabled = 1`) backed by org-enabled `MJ: Work Surface Types`
 * (`IsActive = 1 AND IsEnabledForOrg = 1`), polls each user's work surfaces strictly under that user's
 * own `UserInfo` (honoring owner-only RLS), and runs `RunWorkActivityAttentionPass` per user with
 * isolated per-user error handling.
 */
@RegisterClass(BaseScheduledJob, 'ScheduledJobWorkSurfacePoll')
export class WorkSurfacePollScheduledJob extends BaseScheduledJob {
    private readonly discoverCandidatesFn: WorkSurfacePollDiscoverCandidatesFn;
    private readonly runAttentionPassFn: WorkSurfacePollRunAttentionPassFn;
    private readonly discoverInboxCoverageFn: WorkSurfacePollDiscoverInboxCoverageFn;

    constructor(deps?: WorkSurfacePollScheduledJobDeps) {
        super();
        this.discoverCandidatesFn = deps?.DiscoverCandidates ?? defaultDiscoverOptedInWorkSurfaceUsers;
        this.runAttentionPassFn = deps?.RunAttentionPass ?? RunWorkActivityAttentionPass;
        this.discoverInboxCoverageFn = deps?.DiscoverInboxCoverage ?? defaultDiscoverInboxCoveredSurfaces;
    }

    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const config = this.readConfiguration(context.Schedule);
        const validation = this.ValidateConfiguration(context.Schedule);
        if (!validation.Success) {
            return {
                Success: false,
                ErrorMessage: SanitizeWorkSurfaceErrorMessage(
                    validation.Errors.map((e) => e.Message).join('; '),
                    MAX_POLL_JOB_ERROR_SUMMARY_CHARS
                ),
            };
        }

        const maxUsers = this.clampPositiveInt(
            config.MaxUsersPerRun,
            DEFAULT_ATTENTION_PASS_MAX_USERS,
            HARD_MAX_USERS_PER_POLL_RUN
        );
        const maxItemsPerSurface = this.clampPositiveInt(
            config.MaxItemsPerSurface,
            DEFAULT_MAX_ITEMS_PER_SURFACE,
            HARD_MAX_ITEMS_PER_SURFACE
        );
        const maxPendingPerUser =
            config.MaxPendingActivitiesPerUser !== undefined
                ? this.clampPositiveInt(
                      config.MaxPendingActivitiesPerUser,
                      1,
                      HARD_MAX_PENDING_ACTIVITIES_PER_USER
                  )
                : undefined;
        const maxDailyCostPerUser =
            config.MaxDailyCostPerUserUSD !== undefined ? config.MaxDailyCostPerUserUSD : undefined;
        const normalizedSurfaceCodes = this.normalizeSurfaceCodes(config.SurfaceCodes);

        try {
            const skipInboxCovered = config.SkipInboxCoveredSurfaces !== false;
            // R2-M12: When skipping Inbox-covered surfaces, scan full eligible candidate population so
            // leading covered users cannot starve later uncovered users.
            const candidateScanLimit = skipInboxCovered ? Number.MAX_SAFE_INTEGER : maxUsers;
            const discovery = await this.discoverCandidatesFn({
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                SurfaceCodes: normalizedSurfaceCodes,
                MaxUsers: candidateScanLimit,
            });

            if (discovery.OrgEnabledSurfaceCodes.length === 0 || discovery.EligibleUserIDs.length === 0) {
                return {
                    Success: true,
                    Details: {
                        OrgEnabledSurfaces: discovery.OrgEnabledSurfaceCodes,
                        UsersDiscovered: discovery.EligibleUserIDs.length,
                        UsersProcessed: 0,
                        SurfacesSynced: 0,
                        ActivitiesEvaluated: 0,
                        ActivitiesSurfaced: 0,
                        ActivitiesSkippedCap: 0,
                        UserErrors: 0,
                        Failures: [],
                    },
                };
            }

            const candidateUserIds = discovery.EligibleUserIDs;
            const inboxCoverage = skipInboxCovered
                ? await this.discoverInboxCoverageFn({
                      ContextUser: context.ContextUser,
                      Provider: context.Provider,
                      EligibleUserIDs: candidateUserIds,
                  })
                : { Status: 'inactive' as const, InboxBackgroundSyncActive: false, CoveredSurfacesByUser: new UUIDMap<Set<string>>() };

            const coverageUnknown = inboxCoverage.Status === 'unknown';
            if (coverageUnknown) {
                // R4-M04: Never suppress overlapping surfaces when Inbox coverage could not be verified;
                // preserve Work Surface Poll fallback until affirmative per-user coverage is proven.
                LogError(
                    `[WorkSurfacePollScheduledJob] Inbox coverage lookup failed (${inboxCoverage.ErrorMessage ?? 'unknown error'}); preserving Work Surface Poll fallback for all surfaces until coverage is verified.`
                );
            }

            const totals = {
                UsersProcessed: 0,
                SurfacesSynced: 0,
                SurfacesSkippedForInboxSync: 0,
                ActivitiesEvaluated: 0,
                ActivitiesSurfaced: 0,
                ActivitiesSkippedCap: 0,
                UserErrors: 0,
                Failures: [] as string[],
            };

            const effectiveSurfaceCodes =
                normalizedSurfaceCodes && normalizedSurfaceCodes.length > 0
                    ? normalizedSurfaceCodes
                    : discovery.OrgEnabledSurfaceCodes;

            // R3-M14: Compute each user's effective UNCOVERED surfaces first and rank users by
            // their oldest uncovered surface LastSyncedAt (NULL first) so an ancient covered preference
            // can never anchor a mixed-coverage user ahead of users with genuinely overdue uncovered surfaces.
            const prioritizedUsers: Array<{
                UserID: string;
                Surfaces: string[];
                MinUncoveredSyncMs: number;
                OriginalIndex: number;
            }> = [];
            for (let idx = 0; idx < candidateUserIds.length; idx++) {
                const userId = candidateUserIds[idx];
                const coveredForUser =
                    !coverageUnknown && inboxCoverage.InboxBackgroundSyncActive
                        ? inboxCoverage.CoveredSurfacesByUser.Get(userId)
                        : undefined;
                const userOptedInCodes = discovery.EnabledSurfacesByUser?.Get(userId);
                const candidateSurfacesForUser =
                    userOptedInCodes && userOptedInCodes.length > 0 ? userOptedInCodes : effectiveSurfaceCodes;
                const userSurfaceCodes = this.filterSurfacesNotCoveredByInbox(
                    candidateSurfacesForUser,
                    coveredForUser,
                    totals
                );
                if (userSurfaceCodes.length === 0) {
                    continue;
                }
                const syncMap = discovery.SurfaceLastSyncedMsByUser?.Get(userId);
                let minUncoveredSyncMs = Number.POSITIVE_INFINITY;
                if (syncMap) {
                    for (const code of userSurfaceCodes) {
                        const ms = syncMap.has(code.toLowerCase()) ? syncMap.get(code.toLowerCase()) : syncMap.get(code);
                        if (ms === null) {
                            minUncoveredSyncMs = Number.NEGATIVE_INFINITY;
                            break;
                        }
                        if (typeof ms === 'number' && Number.isFinite(ms) && ms < minUncoveredSyncMs) {
                            minUncoveredSyncMs = ms;
                        }
                    }
                }
                prioritizedUsers.push({
                    UserID: userId,
                    Surfaces: userSurfaceCodes,
                    MinUncoveredSyncMs: minUncoveredSyncMs,
                    OriginalIndex: idx,
                });
            }

            if (discovery.SurfaceLastSyncedMsByUser && discovery.SurfaceLastSyncedMsByUser.Size > 0) {
                prioritizedUsers.sort((a, b) => {
                    if (a.MinUncoveredSyncMs !== b.MinUncoveredSyncMs) {
                        return a.MinUncoveredSyncMs - b.MinUncoveredSyncMs;
                    }
                    return a.OriginalIndex - b.OriginalIndex;
                });
            }

            // R2-M17: Track attempted passes separately from UsersProcessed so throwing or zero-work
            // attention passes cannot exceed MaxUsersPerRun.
            let usersAttempted = 0;
            for (const entry of prioritizedUsers) {
                if (usersAttempted >= maxUsers) {
                    break;
                }
                usersAttempted++;
                await this.pollSingleUserIsolated(
                    entry.UserID,
                    context,
                    entry.Surfaces,
                    maxItemsPerSurface,
                    maxPendingPerUser,
                    maxDailyCostPerUser,
                    config.AgentID,
                    totals
                );
            }

            const errorSummary =
                totals.Failures.length > 0
                    ? SanitizeWorkSurfaceErrorMessage(
                          totals.Failures.join('; '),
                          MAX_POLL_JOB_ERROR_SUMMARY_CHARS
                      )
                    : undefined;

            return {
                Success: totals.Failures.length === 0,
                ErrorMessage: errorSummary,
                Details: {
                    OrgEnabledSurfaces: discovery.OrgEnabledSurfaceCodes,
                    UsersDiscovered: discovery.EligibleUserIDs.length,
                    UsersProcessed: totals.UsersProcessed,
                    SurfacesSynced: totals.SurfacesSynced,
                    SurfacesSkippedForInboxSync: totals.SurfacesSkippedForInboxSync,
                    InboxBackgroundSyncActive: inboxCoverage.InboxBackgroundSyncActive,
                    InboxCoverageStatus: inboxCoverage.Status ?? (inboxCoverage.InboxBackgroundSyncActive ? 'active' : 'inactive'),
                    ...(inboxCoverage.ErrorMessage ? { InboxCoverageLookupError: inboxCoverage.ErrorMessage } : {}),
                    ActivitiesEvaluated: totals.ActivitiesEvaluated,
                    ActivitiesSurfaced: totals.ActivitiesSurfaced,
                    ActivitiesSkippedCap: totals.ActivitiesSkippedCap,
                    UserErrors: totals.UserErrors,
                    Failures: totals.Failures,
                },
            };
        } catch (err) {
            const safeMsg = SanitizeWorkSurfaceErrorMessage(
                err instanceof Error ? err.message : String(err),
                MAX_POLL_JOB_ERROR_SUMMARY_CHARS
            );
            return { Success: false, ErrorMessage: safeMsg };
        }
    }

    public ValidateConfiguration(schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        const config = this.readConfiguration(schedule);

        if (config.AgentID !== undefined && config.AgentID !== null && config.AgentID.trim() !== '') {
            if (!IsValidUUID(config.AgentID.trim())) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'Configuration',
                        'AgentID must be a valid UUID when specified.',
                        config.AgentID,
                        ValidationErrorType.Failure
                    )
                );
            }
        }
        if (config.MaxUsersPerRun !== undefined && (!Number.isInteger(config.MaxUsersPerRun) || config.MaxUsersPerRun < 1)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'MaxUsersPerRun must be a positive integer when specified.',
                    config.MaxUsersPerRun,
                    ValidationErrorType.Failure
                )
            );
        }
        if (
            config.MaxItemsPerSurface !== undefined &&
            (!Number.isInteger(config.MaxItemsPerSurface) || config.MaxItemsPerSurface < 1)
        ) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'MaxItemsPerSurface must be a positive integer when specified.',
                    config.MaxItemsPerSurface,
                    ValidationErrorType.Failure
                )
            );
        }
        if (
            config.MaxPendingActivitiesPerUser !== undefined &&
            (!Number.isInteger(config.MaxPendingActivitiesPerUser) || config.MaxPendingActivitiesPerUser < 1)
        ) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'MaxPendingActivitiesPerUser must be a positive integer when specified.',
                    config.MaxPendingActivitiesPerUser,
                    ValidationErrorType.Failure
                )
            );
        }
        if (
            config.MaxDailyCostPerUserUSD !== undefined &&
            (typeof config.MaxDailyCostPerUserUSD !== 'number' ||
                !Number.isFinite(config.MaxDailyCostPerUserUSD) ||
                config.MaxDailyCostPerUserUSD < 0)
        ) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'MaxDailyCostPerUserUSD must be a finite non-negative number when specified.',
                    config.MaxDailyCostPerUserUSD,
                    ValidationErrorType.Failure
                )
            );
        }
        if (
            config.SurfaceCodes !== undefined &&
            (!Array.isArray(config.SurfaceCodes) ||
                config.SurfaceCodes.some((c) => typeof c !== 'string' || c.trim().length === 0))
        ) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'SurfaceCodes must be an array of non-empty strings when specified.',
                    config.SurfaceCodes,
                    ValidationErrorType.Failure
                )
            );
        }

        if (config.SkipInboxCoveredSurfaces !== undefined && typeof config.SkipInboxCoveredSurfaces !== 'boolean') {
            result.Errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    'SkipInboxCoveredSurfaces must be a boolean when specified.',
                    config.SkipInboxCoveredSurfaces,
                    ValidationErrorType.Failure
                )
            );
        }
        result.Success = result.Errors.length === 0;
        return result;
    }

    public FormatNotification(
        _context: ScheduledJobExecutionContext,
        result: ScheduledJobResult
    ): NotificationContent {
        const d = (result.Details ?? {}) as {
            UsersProcessed?: number;
            SurfacesSynced?: number;
            ActivitiesEvaluated?: number;
            ActivitiesSurfaced?: number;
            ActivitiesSkippedCap?: number;
            UserErrors?: number;
            Failures?: string[];
        };
        const failureCount = d.Failures?.length ?? 0;
        return {
            Subject: `Work Surface Poll: ${d.SurfacesSynced ?? 0} surface(s) synced across ${d.UsersProcessed ?? 0} user(s)`,
            Body: failureCount
                ? `Completed with ${failureCount} failure(s) (${d.UserErrors ?? 0} user error(s)): ${d.Failures?.join('; ')}`
                : `Synced ${d.SurfacesSynced ?? 0} surface(s), evaluated ${d.ActivitiesEvaluated ?? 0} item(s), surfaced ${d.ActivitiesSurfaced ?? 0}, skipped ${d.ActivitiesSkippedCap ?? 0} due to daily cap.`,
            Priority: failureCount > 0 ? 'High' : 'Low',
        };
    }

    private async pollSingleUserIsolated(
        userId: string,
        context: ScheduledJobExecutionContext,
        surfaceCodes: readonly string[],
        maxItemsPerSurface: number,
        maxPendingPerUser: number | undefined,
        maxDailyCostPerUser: number | undefined,
        agentId: string | undefined,
        totals: {
            UsersProcessed: number;
            SurfacesSynced: number;
            ActivitiesEvaluated: number;
            ActivitiesSurfaced: number;
            ActivitiesSkippedCap: number;
            UserErrors: number;
            Failures: string[];
        }
    ): Promise<void> {
        try {
            const pass = await this.runAttentionPassFn(context.ContextUser, {
                UserIDs: [userId],
                SurfaceCodes: surfaceCodes,
                MaxUsersPerRun: 1,
                MaxItemsPerSurface: maxItemsPerSurface,
                MaxPendingActivitiesPerUser: maxPendingPerUser,
                MaxDailyCostPerUserUSD: maxDailyCostPerUser,
                AgentID: agentId,
                Provider: context.Provider,
            });
            totals.UsersProcessed += pass.UsersProcessed;
            totals.SurfacesSynced += pass.SurfacesSynced;
            totals.ActivitiesEvaluated += pass.ActivitiesEvaluated;
            totals.ActivitiesSurfaced += pass.ActivitiesSurfaced;
            totals.ActivitiesSkippedCap += pass.ActivitiesSkippedCap;
            if (pass.Failures.length > 0) {
                totals.UserErrors++;
                for (const failure of pass.Failures) {
                    totals.Failures.push(SanitizeWorkSurfaceErrorMessage(failure));
                }
            }
        } catch (err) {
            totals.UserErrors++;
            const safeMsg = SanitizeWorkSurfaceErrorMessage(err instanceof Error ? err.message : String(err));
            totals.Failures.push(`User poll failed: ${safeMsg}`);
        }
    }

    private readConfiguration(schedule: MJScheduledJobEntity): WorkSurfacePollJobConfiguration {
        const raw = schedule?.Configuration;
        if (!raw || typeof raw !== 'string') {
            return {};
        }
        try {
            const parsed = JSON.parse(raw) as WorkSurfacePollJobConfiguration;
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }

    private clampPositiveInt(raw: number | undefined, fallback: number, max: number): number {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) {
            return fallback;
        }
        return Math.min(max, Math.floor(raw));
    }

    private filterSurfacesNotCoveredByInbox(
        surfaceCodes: readonly string[],
        coveredForUser: ReadonlySet<string> | undefined,
        totals: { SurfacesSkippedForInboxSync: number }
    ): string[] {
        if (!coveredForUser || coveredForUser.size === 0) {
            return [...surfaceCodes];
        }
        const remaining: string[] = [];
        for (const code of surfaceCodes) {
            if (coveredForUser.has(code.trim().toLowerCase())) {
                totals.SurfacesSkippedForInboxSync++;
            } else {
                remaining.push(code);
            }
        }
        return remaining;
    }

    private normalizeSurfaceCodes(raw: string[] | undefined): string[] | undefined {
        if (!Array.isArray(raw)) {
            return undefined;
        }
        const cleaned = raw.map((s) => s.trim()).filter(Boolean);
        return cleaned.length > 0 ? cleaned : undefined;
    }
}

async function resolveSystemUserForPollDiscovery(
    fallbackContextUser: UserInfo,
    provider?: IMetadataProvider
): Promise<UserInfo> {
    const userCache = (globalThis as { ___SINGLETON__UserCache?: GlobalUserCacheRef }).___SINGLETON__UserCache;
    return (
        (provider ? await WellKnownUserSource.Instance.GetSystemUser(provider) : null) ??
        userCache?.GetSystemUser?.() ??
        fallbackContextUser
    );
}

function getActiveCachedUserIdSet(): UUIDSet | null {
    const userCache = (globalThis as { ___SINGLETON__UserCache?: GlobalUserCacheRef }).___SINGLETON__UserCache;
    if (!userCache || !Array.isArray(userCache.Users) || userCache.Users.length === 0) {
        return null;
    }
    const activeIds = new UUIDSet();
    for (const user of userCache.Users) {
        if (user?.IsActive && user.ID?.trim()) {
            activeIds.Add(user.ID);
        }
    }
    return activeIds;
}

/**
 * Default candidate discovery for `WorkSurfacePollScheduledJob`:
 * - Uses `System` authority (matching `RunWorkActivityAttentionPass`) so manual non-System triggers
 *   do not silently narrow discovery to caller-only preferences.
 * - Filters candidate `UserID`s against active `UserCache` users (`IsActive === true`) BEFORE
 *   applying the `MaxUsers` cap so stale deactivated-user preferences never starve active users.
 */
export async function DiscoverOptedInWorkSurfaceUsers(params: {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    SurfaceCodes?: readonly string[];
    MaxUsers: number;
}): Promise<{
    OrgEnabledSurfaceCodes: string[];
    EligibleUserIDs: string[];
    EnabledSurfacesByUser: UUIDMap<string[]>;
    SurfaceLastSyncedMsByUser: UUIDMap<Map<string, number | null>>;
}> {
    const rv = params.Provider ? RunView.FromMetadataProvider(params.Provider) : new RunView();
    const systemUser = await resolveSystemUserForPollDiscovery(params.ContextUser, params.Provider);
    const surfaceRes = await rv.RunView<MJWorkSurfaceTypeEntity>(
        {
            EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
            ExtraFilter: 'IsActive = 1 AND IsEnabledForOrg = 1',
            ResultType: 'entity_object',
        },
        systemUser
    );
    if (!surfaceRes.Success) {
        throw new Error(`Failed to load org-enabled Work Surface Types: ${surfaceRes.ErrorMessage}`);
    }

    const filterCodes =
        params.SurfaceCodes && params.SurfaceCodes.length > 0
            ? new Set(params.SurfaceCodes.map((c) => c.trim().toLowerCase()).filter(Boolean))
            : null;
    const surfaceIdToCode = new UUIDMap<string>();
    const orgEnabledSurfaceCodes: string[] = [];
    for (const surface of surfaceRes.Results) {
        if (filterCodes && !filterCodes.has(surface.Code.trim().toLowerCase())) {
            continue;
        }
        surfaceIdToCode.Set(surface.ID, surface.Code);
        orgEnabledSurfaceCodes.push(surface.Code);
    }

    const enabledSurfacesByUser = new UUIDMap<string[]>();
    const surfaceLastSyncedMsByUser = new UUIDMap<Map<string, number | null>>();
    if (surfaceIdToCode.Size === 0) {
        return {
            OrgEnabledSurfaceCodes: [],
            EligibleUserIDs: [],
            EnabledSurfacesByUser: enabledSurfacesByUser,
            SurfaceLastSyncedMsByUser: surfaceLastSyncedMsByUser,
        };
    }

    const prefRes = await rv.RunView<{
        ID?: string;
        UserID: string;
        WorkSurfaceTypeID: string;
        LastSyncedAt?: Date | string | null;
    }>(
        {
            EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            ExtraFilter: 'IsEnabled = 1',
            Fields: ['ID', 'UserID', 'WorkSurfaceTypeID', 'LastSyncedAt'],
            OrderBy: 'LastSyncedAt ASC, ID ASC',
            ResultType: 'simple',
        },
        systemUser
    );
    if (!prefRes.Success) {
        throw new Error(`Failed to discover opted-in Work Surface Preferences: ${prefRes.ErrorMessage}`);
    }

    const activeUserIds = getActiveCachedUserIdSet();
    const seenUsers = new UUIDSet();
    const eligibleUserIds: string[] = [];
    for (const row of prefRes.Results) {
        const surfaceCode = surfaceIdToCode.Get(row.WorkSurfaceTypeID);
        if (!surfaceCode) {
            continue;
        }
        const uid = row.UserID?.trim();
        if (!uid) {
            continue;
        }
        // Skip deactivated/unknown users BEFORE counting toward MaxUsers so active users are not starved
        if (activeUserIds && !activeUserIds.Has(uid)) {
            continue;
        }
        const rawSync = row.LastSyncedAt;
        const parsedMs =
            rawSync instanceof Date
                ? rawSync.getTime()
                : typeof rawSync === 'string' && rawSync.trim().length > 0
                  ? Date.parse(rawSync)
                  : Number.NaN;
        const syncMs = Number.isFinite(parsedMs) ? parsedMs : null;

        if (!seenUsers.Has(uid)) {
            if (eligibleUserIds.length >= params.MaxUsers) {
                continue;
            }
            seenUsers.Add(uid);
            eligibleUserIds.push(uid);
            enabledSurfacesByUser.Set(uid, [surfaceCode]);
            surfaceLastSyncedMsByUser.Set(uid, new Map([[surfaceCode.toLowerCase(), syncMs]]));
        } else {
            const list = enabledSurfacesByUser.Get(uid);
            if (list && !list.some((c) => c.toLowerCase() === surfaceCode.toLowerCase())) {
                list.push(surfaceCode);
            }
            let syncMap = surfaceLastSyncedMsByUser.Get(uid);
            if (!syncMap) {
                syncMap = new Map();
                surfaceLastSyncedMsByUser.Set(uid, syncMap);
            }
            const normCode = surfaceCode.toLowerCase();
            const existingMs = syncMap.get(normCode);
            if (existingMs === undefined || syncMs === null || (existingMs !== null && syncMs < existingMs)) {
                syncMap.set(normCode, syncMs);
            }
        }
    }

    return {
        OrgEnabledSurfaceCodes: orgEnabledSurfaceCodes,
        EligibleUserIDs: eligibleUserIds,
        EnabledSurfacesByUser: enabledSurfacesByUser,
        SurfaceLastSyncedMsByUser: surfaceLastSyncedMsByUser,
    };
}

const defaultDiscoverOptedInWorkSurfaceUsers = DiscoverOptedInWorkSurfaceUsers;


/**
 * Discovers whether Unified Inbox Background Sync is Active and which overlapping inbound-capable
 * work surfaces (`MicrosoftMail`, `Gmail`, `TeamsChat`) each eligible user already has covered by
 * an active, healthy (not `Reauth Required`) `MJ: Inbox Accounts` row matched by an active
 * background sync job configuration.
 *
 * Returns `Status: 'unknown'` on transient DB lookup failures so Work Surface Poll conservatively
 * defers overlapping mail/Teams surfaces instead of silently double-polling (H11, M15).
 */
export async function DiscoverInboxCoveredWorkSurfaces(params: {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    EligibleUserIDs: readonly string[];
}): Promise<WorkSurfaceInboxCoverageResult> {
    if (params.EligibleUserIDs.length === 0) {
        return {
            Status: 'inactive',
            InboxBackgroundSyncActive: false,
            CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
        };
    }
    const rv = params.Provider ? RunView.FromMetadataProvider(params.Provider) : new RunView();
    const systemUser = await resolveSystemUserForPollDiscovery(params.ContextUser, params.Provider);
    return discoverInboxCoveredWorkSurfacesCrossDialect(rv, params.Provider, systemUser, params.EligibleUserIDs);
}

interface CoveredChannelMapping {
    SurfaceCode: string;
    DriverClass: string;
}

const SURFACE_TO_PROVIDER_FAMILY: Readonly<Record<string, 'microsoft' | 'google'>> = {
    microsoftmail: 'microsoft',
    teamschat: 'microsoft',
    gmail: 'google',
};

async function loadCoveredInboxDriverSurfaceMap(
    rv: RunView,
    systemUser: UserInfo,
    coverage: Awaited<ReturnType<typeof ResolveActiveInboxBackgroundSyncCoverage>>
): Promise<{ Success: boolean; Map: UUIDMap<CoveredChannelMapping>; ErrorMessage?: string }> {
    const driverToSurfaceCode = new Map<string, string>();
    for (const [surfaceCode, requiredDrivers] of Object.entries(WORK_SURFACE_REQUIRED_INBOX_DRIVERS)) {
        for (const driverClass of requiredDrivers) {
            const normDriver = driverClass.toLowerCase();
            // Include any overlapping driver matched by at least one active job predicate (even account-targeted jobs);
            // individual accounts are then verified via IsInboxAccountCoveredByBackgroundSync below (R2-H08).
            const anyJobMatchesDriver = coverage.JobPredicates
                ? coverage.JobPredicates.some((p) => p.DriverFilter === null || p.DriverFilter.has(normDriver))
                : IsInboxDriverCoveredByBackgroundSync(driverClass, coverage);
            if (anyJobMatchesDriver) {
                driverToSurfaceCode.set(normDriver, surfaceCode);
            }
        }
    }
    const channelIdToMapping = new UUIDMap<CoveredChannelMapping>();
    if (driverToSurfaceCode.size === 0) {
        return { Success: true, Map: channelIdToMapping };
    }
    const channelRes = await rv.RunView<{ ID: string; DriverClass: string }>(
        {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: 'IsActive = 1',
            Fields: ['ID', 'DriverClass'],
            ResultType: 'simple',
        },
        systemUser
    );
    if (!channelRes.Success) {
        return {
            Success: false,
            Map: channelIdToMapping,
            ErrorMessage: channelRes.ErrorMessage || 'Failed to load MJ: Inbox Channel Types',
        };
    }
    for (const ch of channelRes.Results) {
        const normDriver = (ch.DriverClass ?? '').trim().toLowerCase();
        const mappedSurface = driverToSurfaceCode.get(normDriver);
        if (mappedSurface && ch.ID) {
            channelIdToMapping.Set(ch.ID, { SurfaceCode: mappedSurface, DriverClass: ch.DriverClass });
        }
    }
    return { Success: true, Map: channelIdToMapping };
}

/**
 * R2-H08: Evaluates exact per-account AND per-connected-account coverage so:
 * 1. An account-targeted job covering account A never suppresses unrelated account B.
 * 2. A user with two active connected accounts for the same provider family (e.g. two Microsoft
 *    mailboxes) only suppresses that surface when EVERY active connected account for that family
 *    is covered by an active, healthy, job-matched Inbox account.
 */
async function loadUserInboxCoveredSurfaceMap(
    rv: RunView,
    systemUser: UserInfo,
    eligibleUserIDs: readonly string[],
    channelIdToMapping: UUIDMap<CoveredChannelMapping>,
    coverage: Awaited<ReturnType<typeof ResolveActiveInboxBackgroundSyncCoverage>>
): Promise<{ Success: boolean; Map: UUIDMap<Set<string>>; ErrorMessage?: string }> {
    const coveredByUser = new UUIDMap<Set<string>>();
    const channelIn = [...channelIdToMapping.Keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const USER_INVENTORY_CHUNK_SIZE = 200; // bounds SQL IN(...) list size for large org user batches (R4-M04)

    const ucaTypesRes = await rv
        .RunView<{ ID: string; Name?: string | null; Code?: string | null }>(
            {
                EntityName: 'MJ: User Connected Account Types',
                Fields: ['ID', 'Name', 'Code'],
                ResultType: 'simple',
            },
            systemUser
        )
        .catch(() => ({ Success: false, Results: [] as Array<{ ID: string; Name?: string | null; Code?: string | null }> }));

    const allAccounts: Array<{
        ID: string;
        OwnerUserID: string | null;
        ChannelTypeID: string;
        UserConnectedAccountID?: string | null;
        SyncPolicyJSON?: string | null;
        LastSyncError?: string | null;
    }> = [];
    const allUcas: Array<{ ID: string; UserID: string; TypeID: string }> = [];
    let ucaQuerySuccess = true;

    for (let i = 0; i < eligibleUserIDs.length; i += USER_INVENTORY_CHUNK_SIZE) {
        const chunk = eligibleUserIDs.slice(i, i + USER_INVENTORY_CHUNK_SIZE);
        const userIn = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const [acctRes, ucaRes] = await Promise.all([
            rv.RunView<{
                ID: string;
                OwnerUserID: string | null;
                ChannelTypeID: string;
                UserConnectedAccountID?: string | null;
                SyncPolicyJSON?: string | null;
                LastSyncError?: string | null;
            }>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `IsActive = 1 AND HealthStatus <> 'Reauth Required' AND ChannelTypeID IN (${channelIn}) AND OwnerUserID IN (${userIn})`,
                    Fields: ['ID', 'OwnerUserID', 'ChannelTypeID', 'UserConnectedAccountID', 'SyncPolicyJSON', 'LastSyncError'],
                    BypassCache: true,
                    ResultType: 'simple',
                },
                systemUser
            ),
            rv
                .RunView<{ ID: string; UserID: string; TypeID: string }>(
                    {
                        EntityName: 'MJ: User Connected Accounts',
                        ExtraFilter: `Status = 'Connected' AND UserID IN (${userIn})`,
                        Fields: ['ID', 'UserID', 'TypeID'],
                        BypassCache: true,
                        ResultType: 'simple',
                    },
                    systemUser
                )
                .catch(() => ({ Success: false, Results: [] as Array<{ ID: string; UserID: string; TypeID: string }> })),
        ]);
        if (!acctRes.Success) {
            return { Success: false, Map: coveredByUser, ErrorMessage: acctRes.ErrorMessage || 'Failed to load MJ: Inbox Accounts' };
        }
        allAccounts.push(...acctRes.Results);
        if (!ucaRes.Success) {
            ucaQuerySuccess = false;
        } else {
            allUcas.push(...ucaRes.Results);
        }
    }

    // Map TypeID -> provider family ('microsoft' | 'google' | 'other_known')
    const ucaTypeFamily = new UUIDMap<'microsoft' | 'google' | 'other_known'>();
    const recognizedFamilies = new Set<'microsoft' | 'google'>();
    if (ucaTypesRes.Success) {
        for (const t of ucaTypesRes.Results) {
            const label = `${t.Name ?? ''} ${t.Code ?? ''}`.toLowerCase();
            if (label.includes('microsoft') || label.includes('office') || label.includes('outlook') || label.includes('azure') || label.includes('teams') || label.includes('entra')) {
                ucaTypeFamily.Set(t.ID, 'microsoft');
                recognizedFamilies.add('microsoft');
            } else if (label.includes('google') || label.includes('gmail')) {
                ucaTypeFamily.Set(t.ID, 'google');
                recognizedFamilies.add('google');
            } else if (/\b(slack|zoom|salesforce|hubspot|github|jira|linear|notion|asana|dropbox|box|calendly|stripe)\b/.test(label)) {
                ucaTypeFamily.Set(t.ID, 'other_known');
            }
        }
    }

    // Active connected account IDs grouped by user -> family; track any user with an unrecognized UCA type
    const activeUcasByUserFamily = new UUIDMap<Map<'microsoft' | 'google', UUIDSet>>();
    const usersWithUnrecognizedUcaType = new UUIDSet();
    if (ucaQuerySuccess && ucaTypesRes.Success) {
        for (const uca of allUcas) {
            if (!uca.UserID || !uca.ID) continue;
            const fam = ucaTypeFamily.Get(uca.TypeID);
            if (!fam) {
                // R4-M04: Unrecognized/unmapped UCA type -> refuse to suppress family surfaces for this user.
                usersWithUnrecognizedUcaType.Add(uca.UserID);
                continue;
            }
            if (fam === 'other_known') continue;
            let famMap = activeUcasByUserFamily.Get(uca.UserID);
            if (!famMap) {
                famMap = new Map<'microsoft' | 'google', UUIDSet>();
                activeUcasByUserFamily.Set(uca.UserID, famMap);
            }
            let ids = famMap.get(fam);
            if (!ids) {
                ids = new UUIDSet();
                famMap.set(fam, ids);
            }
            ids.Add(uca.ID);
        }
    }

    // Track covered Inbox accounts per (user, surface, driver) so multi-driver surfaces such as
    // `teamschat` (`TeamsDelegatedChat` + `TeamsDelegatedChannels`) only suppress polling when
    // EVERY required driver is actively covering the user's connected account(s) (and channel
    // subscription mode is not `'none'`).
    const coveredByUserSurfaceDriver = new UUIDMap<
        Map<string, Map<string, { HasUnboundCovered: boolean; CoveredUcaIds: UUIDSet }>>
    >();
    for (const acct of allAccounts) {
        const uid = acct.OwnerUserID?.trim();
        const mapping = acct.ChannelTypeID ? channelIdToMapping.Get(acct.ChannelTypeID) : undefined;
        if (!uid || !mapping) continue;
        if (!IsInboxAccountCoveredByBackgroundSync(acct.ID, mapping.DriverClass, coverage)) {
            continue;
        }
        if (
            mapping.DriverClass.trim().toLowerCase() === 'teamsdelegatedchannels' &&
            !isChannelSubscriptionFullyCovering(acct.SyncPolicyJSON, acct.LastSyncError)
        ) {
            continue;
        }
        let surfaceMap = coveredByUserSurfaceDriver.Get(uid);
        if (!surfaceMap) {
            surfaceMap = new Map();
            coveredByUserSurfaceDriver.Set(uid, surfaceMap);
        }
        let driverMap = surfaceMap.get(mapping.SurfaceCode);
        if (!driverMap) {
            driverMap = new Map();
            surfaceMap.set(mapping.SurfaceCode, driverMap);
        }
        const normDriver = mapping.DriverClass.trim().toLowerCase();
        let entry = driverMap.get(normDriver);
        if (!entry) {
            entry = { HasUnboundCovered: false, CoveredUcaIds: new UUIDSet() };
            driverMap.set(normDriver, entry);
        }
        if (acct.UserConnectedAccountID) {
            entry.CoveredUcaIds.Add(acct.UserConnectedAccountID);
        } else {
            entry.HasUnboundCovered = true;
        }
    }

    // R3-H08 / R4-M04: Require affirmative proof of a complete, recognized connected-account inventory
    // (including non-empty recognized family membership and zero unrecognized UCA types for that user)
    // before suppressing any family-backed surface!
    const ucaInventoryVerified = ucaTypesRes.Success && ucaQuerySuccess;

    for (const [uid, surfaceMap] of coveredByUserSurfaceDriver) {
        const userFamilies = activeUcasByUserFamily.Get(uid);
        for (const [surface, driverMap] of surfaceMap.entries()) {
            const requiredDrivers = WORK_SURFACE_REQUIRED_INBOX_DRIVERS[surface] ?? [];
            if (requiredDrivers.length === 0) continue;
            const fam = SURFACE_TO_PROVIDER_FAMILY[surface];
            let allDriversCovered = true;
            for (const reqDriver of requiredDrivers) {
                const info = driverMap.get(reqDriver.toLowerCase());
                if (!info) {
                    allDriversCovered = false;
                    break;
                }
                if (fam) {
                    if (!ucaInventoryVerified || !recognizedFamilies.has(fam) || usersWithUnrecognizedUcaType.Has(uid)) {
                        allDriversCovered = false;
                        break;
                    }
                    const requiredUcas = userFamilies ? userFamilies.get(fam) : undefined;
                    if (!requiredUcas || requiredUcas.Size === 0) {
                        allDriversCovered = false;
                        break;
                    }
                    for (const ucaId of requiredUcas) {
                        if (!info.CoveredUcaIds.Has(ucaId)) {
                            allDriversCovered = false;
                            break;
                        }
                    }
                    if (!allDriversCovered) break;
                }
            }
            if (!allDriversCovered) {
                continue;
            }
            let set = coveredByUser.Get(uid);
            if (!set) {
                set = new Set<string>();
                coveredByUser.Set(uid, set);
            }
            set.add(surface);
        }
    }

    return { Success: true, Map: coveredByUser };
}

/**
 * Returns `true` ONLY when a channel-based Inbox account (such as `TeamsDelegatedChannels`)
 * actively syncs ALL channels and ALL messages without suppression and is NOT degraded by
 * missing Entra Admin Consent scopes (H5). Otherwise Work Surface polling MUST stay active.
 */
function isChannelSubscriptionFullyCovering(
    syncPolicyJson: string | null | undefined,
    lastSyncError: string | null | undefined
): boolean {
    if (
        typeof lastSyncError === 'string' &&
        /\badmin(?:istrator)?\s+consent\b|ChannelMessage\.Read\.All|Team\.ReadBasic\.All|Channel\.ReadBasic\.All/i.test(
            lastSyncError
        )
    ) {
        return false;
    }
    if (!syncPolicyJson || !syncPolicyJson.trim()) {
        return false;
    }
    try {
        const parsed: unknown = JSON.parse(syncPolicyJson);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        const obj = parsed as Record<string, unknown>;
        const sub = (obj['channelSubscription'] ?? obj['ChannelSubscription']) as Record<string, unknown> | undefined;
        if (!sub || typeof sub !== 'object' || Array.isArray(sub)) return false;
        const mode = sub['Mode'] ?? sub['mode'];
        if (mode !== 'all_except_suppressed') return false;
        const filterMode = sub['FilterMode'] ?? sub['filterMode'];
        if (filterMode !== undefined && filterMode !== 'all_messages') return false;
        const suppressed = sub['SuppressedChannelIDs'] ?? sub['suppressedChannelIds'];
        if (Array.isArray(suppressed) && suppressed.some((id) => typeof id === 'string' && id.trim().length > 0)) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
}

async function discoverInboxCoveredWorkSurfacesCrossDialect(
    rv: RunView,
    provider: IMetadataProvider | undefined,
    systemUser: UserInfo,
    eligibleUserIDs: readonly string[]
): Promise<WorkSurfaceInboxCoverageResult> {
    try {
        const coverage = await ResolveActiveInboxBackgroundSyncCoverage(provider, systemUser);
        if (coverage.Status === 'unknown') {
            return {
                Status: 'unknown',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
                ErrorMessage: coverage.ErrorMessage,
            };
        }
        if (coverage.Status !== 'active') {
            return {
                Status: 'inactive',
                InboxBackgroundSyncActive: false,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
            };
        }
        const channelMapRes = await loadCoveredInboxDriverSurfaceMap(rv, systemUser, coverage);
        if (!channelMapRes.Success) {
            return {
                Status: 'unknown',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
                ErrorMessage: channelMapRes.ErrorMessage,
            };
        }
        if (channelMapRes.Map.Size === 0) {
            return {
                Status: 'active',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
            };
        }
        const userMapRes = await loadUserInboxCoveredSurfaceMap(rv, systemUser, eligibleUserIDs, channelMapRes.Map, coverage);
        if (!userMapRes.Success) {
            return {
                Status: 'unknown',
                InboxBackgroundSyncActive: true,
                CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
                ErrorMessage: userMapRes.ErrorMessage,
            };
        }
        return {
            Status: 'active',
            InboxBackgroundSyncActive: true,
            CoveredSurfacesByUser: userMapRes.Map,
        };
    } catch (error) {
        return {
            Status: 'unknown',
            InboxBackgroundSyncActive: true,
            CoveredSurfacesByUser: new UUIDMap<Set<string>>(),
            ErrorMessage: error instanceof Error ? error.message : String(error),
        };
    }
}

const defaultDiscoverInboxCoveredSurfaces = DiscoverInboxCoveredWorkSurfaces;
