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
    teamschat: 'TeamsDelegatedChat',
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
}) => Promise<{ OrgEnabledSurfaceCodes: string[]; EligibleUserIDs: string[] }>;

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
            const candidateScanLimit = skipInboxCovered ? Math.min(maxUsers * 4, HARD_MAX_USERS_PER_POLL_RUN * 4) : maxUsers;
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
                LogError(
                    `[WorkSurfacePollScheduledJob] Inbox coverage lookup failed (${inboxCoverage.ErrorMessage ?? 'unknown error'}); conservatively deferring overlapping mail/Teams surfaces while continuing Calendar/Slack/GoogleChat.`
                );
            }
            const unknownConservativeSkipSet = coverageUnknown
                ? new Set(Object.keys(WORK_SURFACE_TO_INBOX_DRIVER_MAP))
                : undefined;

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

            for (const userId of candidateUserIds) {
                if (totals.UsersProcessed >= maxUsers) {
                    break;
                }
                const coveredForUser = coverageUnknown
                    ? unknownConservativeSkipSet
                    : inboxCoverage.InboxBackgroundSyncActive
                      ? inboxCoverage.CoveredSurfacesByUser.Get(userId)
                      : undefined;
                const userSurfaceCodes = this.filterSurfacesNotCoveredByInbox(
                    effectiveSurfaceCodes,
                    coveredForUser,
                    totals
                );
                if (userSurfaceCodes.length === 0) {
                    continue;
                }
                await this.pollSingleUserIsolated(
                    userId,
                    context,
                    userSurfaceCodes,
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
}): Promise<{ OrgEnabledSurfaceCodes: string[]; EligibleUserIDs: string[] }> {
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
    const enabledSurfaceIds = new UUIDSet();
    const orgEnabledSurfaceCodes: string[] = [];
    for (const surface of surfaceRes.Results) {
        if (filterCodes && !filterCodes.has(surface.Code.trim().toLowerCase())) {
            continue;
        }
        enabledSurfaceIds.Add(surface.ID);
        orgEnabledSurfaceCodes.push(surface.Code);
    }

    if (enabledSurfaceIds.Size === 0) {
        return { OrgEnabledSurfaceCodes: [], EligibleUserIDs: [] };
    }

    const prefRes = await rv.RunView<{ UserID: string; WorkSurfaceTypeID: string }>(
        {
            EntityName: USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
            ExtraFilter: 'IsEnabled = 1',
            Fields: ['UserID', 'WorkSurfaceTypeID'],
            OrderBy: 'LastSyncedAt ASC',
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
        if (!enabledSurfaceIds.Has(row.WorkSurfaceTypeID)) {
            continue;
        }
        const uid = row.UserID?.trim();
        if (!uid || seenUsers.Has(uid)) {
            continue;
        }
        // Skip deactivated/unknown users BEFORE counting toward MaxUsers so active users are not starved
        if (activeUserIds && !activeUserIds.Has(uid)) {
            continue;
        }
        seenUsers.Add(uid);
        eligibleUserIds.push(uid);
        if (eligibleUserIds.length >= params.MaxUsers) {
            break;
        }
    }

    return {
        OrgEnabledSurfaceCodes: orgEnabledSurfaceCodes,
        EligibleUserIDs: eligibleUserIds,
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

async function loadCoveredInboxDriverSurfaceMap(
    rv: RunView,
    systemUser: UserInfo,
    coverage: Awaited<ReturnType<typeof ResolveActiveInboxBackgroundSyncCoverage>>
): Promise<{ Success: boolean; Map: UUIDMap<string>; ErrorMessage?: string }> {
    const driverToSurfaceCode = new Map<string, string>();
    for (const [surfaceCode, driverClass] of Object.entries(WORK_SURFACE_TO_INBOX_DRIVER_MAP)) {
        if (IsInboxDriverCoveredByBackgroundSync(driverClass, coverage)) {
            driverToSurfaceCode.set(driverClass.toLowerCase(), surfaceCode);
        }
    }
    const channelIdToSurface = new UUIDMap<string>();
    if (driverToSurfaceCode.size === 0) {
        return { Success: true, Map: channelIdToSurface };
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
        return { Success: false, Map: channelIdToSurface, ErrorMessage: channelRes.ErrorMessage || 'Failed to load MJ: Inbox Channel Types' };
    }
    for (const ch of channelRes.Results) {
        const mapped = driverToSurfaceCode.get((ch.DriverClass ?? '').trim().toLowerCase());
        if (mapped && ch.ID) {
            channelIdToSurface.Set(ch.ID, mapped);
        }
    }
    return { Success: true, Map: channelIdToSurface };
}

async function loadUserInboxCoveredSurfaceMap(
    rv: RunView,
    systemUser: UserInfo,
    eligibleUserIDs: readonly string[],
    channelIdToSurface: UUIDMap<string>
): Promise<{ Success: boolean; Map: UUIDMap<Set<string>>; ErrorMessage?: string }> {
    const coveredByUser = new UUIDMap<Set<string>>();
    const userIn = eligibleUserIDs.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const channelIn = [...channelIdToSurface.Keys()].map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const acctRes = await rv.RunView<{ OwnerUserID: string | null; ChannelTypeID: string }>(
        {
            EntityName: 'MJ: Inbox Accounts',
            ExtraFilter: `IsActive = 1 AND HealthStatus <> 'Reauth Required' AND ChannelTypeID IN (${channelIn}) AND OwnerUserID IN (${userIn})`,
            Fields: ['OwnerUserID', 'ChannelTypeID'],
            BypassCache: true,
            ResultType: 'simple',
        },
        systemUser
    );
    if (!acctRes.Success) {
        return { Success: false, Map: coveredByUser, ErrorMessage: acctRes.ErrorMessage || 'Failed to load MJ: Inbox Accounts' };
    }
    for (const acct of acctRes.Results) {
        const uid = acct.OwnerUserID?.trim();
        const surface = acct.ChannelTypeID ? channelIdToSurface.Get(acct.ChannelTypeID) : undefined;
        if (!uid || !surface) continue;
        let set = coveredByUser.Get(uid);
        if (!set) {
            set = new Set<string>();
            coveredByUser.Set(uid, set);
        }
        set.add(surface);
    }
    return { Success: true, Map: coveredByUser };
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
        const userMapRes = await loadUserInboxCoveredSurfaceMap(rv, systemUser, eligibleUserIDs, channelMapRes.Map);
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
