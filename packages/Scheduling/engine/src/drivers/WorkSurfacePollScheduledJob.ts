import {
    type IMetadataProvider,
    RunView,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    type MJScheduledJobEntity,
    type MJWorkSurfaceTypeEntity,
    USER_WORK_SURFACE_PREFERENCE_ENTITY_NAME,
    WORK_SURFACE_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass, UUIDSet } from '@memberjunction/global';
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

/** Maximum characters retained for the combined scheduled-job run ErrorMessage summary. */
const MAX_POLL_JOB_ERROR_SUMMARY_CHARS = 500;
/** Hard upper bound on users polled in a single scheduled execution to bound wall-clock and API load. */
const HARD_MAX_USERS_PER_POLL_RUN = 500;
/** Hard upper bound on items synced per surface in a single poll run (matches BaseWorkSurfaceSource cap). */
const HARD_MAX_ITEMS_PER_SURFACE = 100;
/** Default items fetched per surface when unset in job configuration. */
const DEFAULT_MAX_ITEMS_PER_SURFACE = 25;

/** Configuration JSON schema for `ScheduledJobWorkSurfacePoll`. */
export interface WorkSurfacePollJobConfiguration extends ScheduledJobConfiguration {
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

    constructor(deps?: WorkSurfacePollScheduledJobDeps) {
        super();
        this.discoverCandidatesFn = deps?.DiscoverCandidates ?? defaultDiscoverOptedInWorkSurfaceUsers;
        this.runAttentionPassFn = deps?.RunAttentionPass ?? RunWorkActivityAttentionPass;
    }

    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const config = this.readConfiguration(context.Schedule);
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
        const normalizedSurfaceCodes = this.normalizeSurfaceCodes(config.SurfaceCodes);

        try {
            const discovery = await this.discoverCandidatesFn({
                ContextUser: context.ContextUser,
                Provider: context.Provider,
                SurfaceCodes: normalizedSurfaceCodes,
                MaxUsers: maxUsers,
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

            const totals = {
                UsersProcessed: 0,
                SurfacesSynced: 0,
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

            for (const userId of discovery.EligibleUserIDs.slice(0, maxUsers)) {
                await this.pollSingleUserIsolated(
                    userId,
                    context,
                    effectiveSurfaceCodes,
                    maxItemsPerSurface,
                    config,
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
        config: WorkSurfacePollJobConfiguration,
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
                MaxPendingActivitiesPerUser: config.MaxPendingActivitiesPerUser,
                MaxDailyCostPerUserUSD: config.MaxDailyCostPerUserUSD,
                AgentID: config.AgentID,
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

    private normalizeSurfaceCodes(raw: string[] | undefined): string[] | undefined {
        if (!Array.isArray(raw)) {
            return undefined;
        }
        const cleaned = raw.map((s) => s.trim()).filter(Boolean);
        return cleaned.length > 0 ? cleaned : undefined;
    }
}

async function defaultDiscoverOptedInWorkSurfaceUsers(params: {
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
    SurfaceCodes?: readonly string[];
    MaxUsers: number;
}): Promise<{ OrgEnabledSurfaceCodes: string[]; EligibleUserIDs: string[] }> {
    const rv = params.Provider ? RunView.FromMetadataProvider(params.Provider) : new RunView();
    const surfaceRes = await rv.RunView<MJWorkSurfaceTypeEntity>(
        {
            EntityName: WORK_SURFACE_TYPE_ENTITY_NAME,
            ExtraFilter: 'IsActive = 1 AND IsEnabledForOrg = 1',
            ResultType: 'entity_object',
        },
        params.ContextUser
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
        params.ContextUser
    );
    if (!prefRes.Success) {
        throw new Error(`Failed to discover opted-in Work Surface Preferences: ${prefRes.ErrorMessage}`);
    }

    const seenUsers = new UUIDSet();
    const eligibleUserIds: string[] = [];
    for (const row of prefRes.Results) {
        if (!enabledSurfaceIds.Has(row.WorkSurfaceTypeID)) {
            continue;
        }
        const uid = row.UserID?.trim();
        if (uid && !seenUsers.Has(uid)) {
            seenUsers.Add(uid);
            eligibleUserIds.push(uid);
            if (eligibleUserIds.length >= params.MaxUsers) {
                break;
            }
        }
    }

    return {
        OrgEnabledSurfaceCodes: orgEnabledSurfaceCodes,
        EligibleUserIDs: eligibleUserIds,
    };
}
