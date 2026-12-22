/**
 * @fileoverview Server-side `BaseRemotableOperation` implementations for live AI canary
 * lifecycle control (Contract B Slice B/S-2).
 *
 * Exposes two operations via `ExecuteRemoteOperation` (ZERO custom GraphQL resolvers):
 * - `Testing.CreateCanaryDraft` — validates an eligible completed suite run and creates a
 *   Draft AI-canary `MJ: Split Tests` record plus control/challenger `MJ: Split Test Variants`
 *   inside `ServerOperationScopeManager.Instance.RunWithAuthority(...)`.
 * - `Testing.ControlCanary` — performs authoritative `BypassCache: true` state reads and
 *   executes guarded lifecycle transitions (`Activate`, `Pause`, `Resume`, `Kill`, `Complete`,
 *   `Promote`) plus kill-switch cancellation of uncompleted observations inside `RunWithAuthority`.
 *
 * Both operations enforce:
 * - `DisallowMagicLinkScope` returning `true`
 * - Explicit `Authorize()` failing closed for unauthenticated, magic-link, or non-privileged users
 * - Fail-closed `GetScopeResourceIds()` returning `[]` when required UUIDs are missing/invalid
 * - Zero hardcoded model names or vendor IDs
 *
 * @module @memberjunction/server
 */

import { IsOwner } from '@memberjunction/actions-base';
import { GetUnsupportedExperimentOverrides } from '@memberjunction/ai-core-plus';
import {
    BaseRemotableOperation,
    RemoteOperationError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IEntityDataProvider,
    type IMetadataProvider,
    type IRunViewProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJSplitTestEntity,
    MJSplitTestEntity_ISplitTestConfiguration,
    MJSplitTestRunObservationEntity,
    MJSplitTestVariantEntity,
    MJTestSuiteRunEntity,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    RegisterClass,
    UUIDsEqual,
} from '@memberjunction/global';
import { KILL_SWITCH_ERROR_CODE } from '../experiments/AIExperimentInterceptor.js';

/** Canonical Remote Operation key for creating a Draft AI-canary split test. */
export const TESTING_CREATE_CANARY_DRAFT_KEY = 'Testing.CreateCanaryDraft' as const;

/** Canonical Remote Operation key for controlling an AI-canary split test lifecycle. */
export const TESTING_CONTROL_CANARY_KEY = 'Testing.ControlCanary' as const;

/** Required API-key scope for mutating live AI canary experiments (seeded `entity:update` scope). */
export const TESTING_CANARY_WRITE_SCOPE = 'entity:update' as const;

/** Schema version written on newly created canary `Configuration` objects. */
const CANARY_CONFIG_SCHEMA_VERSION = 1;
/** Upper bound percentage (100%) for traffic weight and sample rate validation. */
const MAX_PERCENTAGE = 100;
/** Default kill reason recorded when a kill action omits an operator reason. */
const DEFAULT_KILL_REASON = 'Stopped by operator via Testing.ControlCanary';

/** Privileged role names permitted to create or control live production AI canaries. */
const CANARY_ADMIN_ROLES: ReadonlySet<string> = new Set([
    'system administrator',
    'administrator',
    'admin',
    'administration',
    'agent administrator',
]);

/** Allowed lifecycle control verbs for `Testing.ControlCanary`. */
export type CanaryControlAction =
    | 'Activate'
    | 'Pause'
    | 'Resume'
    | 'Kill'
    | 'Complete'
    | 'Promote';

type AIExperimentConfig = NonNullable<MJSplitTestEntity_ISplitTestConfiguration['aiExperiment']>;

/** Input payload for `Testing.CreateCanaryDraft`. */
export interface CreateCanaryDraftInput {
    Name: string;
    Slug: string;
    Description?: string;
    TargetType: AIExperimentConfig['targetType'];
    TargetID: string;
    EligibilitySuiteRunID: string;
    BaselineModelID?: string;
    ChallengerModelID?: string;
    ChallengerVendorID?: string;
    ChallengerConfigurationID?: string;
    ChallengerEffortLevel?: number;
    ChallengerMaxTokens?: number;
    ChallengerPolicyOverrides?: Record<string, string | number | boolean>;
    ChallengerTrafficPct: number;
    SampleRatePct: number;
    StickinessScope: AIExperimentConfig['stickinessScope'];
    ExcludeSharedConversations?: boolean;
    BudgetCapUSD?: number;
    StopConditions?: AIExperimentConfig['stopConditions'];
    MinSampleSizePerVariant?: number;
    ConfidenceThreshold?: number;
}

/** Output payload for `Testing.CreateCanaryDraft`. */
export interface CreateCanaryDraftOutput {
    SplitTestID: string;
    Slug: string;
    Status: MJSplitTestEntity['Status'];
    ControlVariantID: string;
    ChallengerVariantID: string;
}

/** Input payload for `Testing.ControlCanary`. */
export interface ControlCanaryInput {
    SplitTestID: string;
    Action: CanaryControlAction;
    Reason?: string;
    WinnerVariantID?: string;
}

/** Output payload for `Testing.ControlCanary`. */
export interface ControlCanaryOutput {
    SplitTestID: string;
    PreviousStatus: MJSplitTestEntity['Status'];
    Status: MJSplitTestEntity['Status'];
    CancelledObservationCount: number;
    WinnerVariantID: string | null;
}

function asRunViewProvider(provider: IMetadataProvider): IRunViewProvider {
    if ('RunView' in provider && typeof (provider as { RunView?: () => void }).RunView === 'function') {
        return provider as IMetadataProvider & IRunViewProvider;
    }
    throw new RemoteOperationError('NO_PROVIDER', 'A RunView-capable metadata provider is required.');
}

function asTransactionalProvider(
    provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
    if ('BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function') {
        return provider as Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>;
    }
    return undefined;
}

function isAuthorizedCanaryOperator(user: UserInfo | undefined): boolean {
    if (!user?.ID) {
        return false;
    }
    if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
        return false;
    }
    if (IsOwner(user)) {
        return true;
    }
    const userRoles = user.UserRoles ?? [];
    return userRoles.some((r) => CANARY_ADMIN_ROLES.has((r.Role ?? '').trim().toLowerCase()));
}

function assertValidDraftInput(input: CreateCanaryDraftInput): void {
    if (!input || typeof input !== 'object') {
        throw new RemoteOperationError('INVALID_INPUT', 'CreateCanaryDraft input payload is required.');
    }
    if (!input.Name?.trim()) {
        throw new RemoteOperationError('INVALID_INPUT', 'Canary Name is required.');
    }
    if (!input.Slug?.trim()) {
        throw new RemoteOperationError('INVALID_INPUT', 'Canary Slug is required.');
    }
    if (input.TargetType !== 'Prompt' && input.TargetType !== 'Agent') {
        throw new RemoteOperationError('INVALID_INPUT', 'TargetType must be Prompt or Agent.');
    }
    if (!IsValidUUID(input.TargetID)) {
        throw new RemoteOperationError('INVALID_INPUT', 'A valid TargetID UUID is required.');
    }
    if (!IsValidUUID(input.EligibilitySuiteRunID)) {
        throw new RemoteOperationError('INVALID_INPUT', 'A valid EligibilitySuiteRunID UUID is required.');
    }
    if (!Number.isFinite(input.SampleRatePct) || input.SampleRatePct <= 0 || input.SampleRatePct > MAX_PERCENTAGE) {
        throw new RemoteOperationError('INVALID_INPUT', 'SampleRatePct must be greater than 0 and at most 100.');
    }
    if (!Number.isFinite(input.ChallengerTrafficPct) || input.ChallengerTrafficPct <= 0 || input.ChallengerTrafficPct >= MAX_PERCENTAGE) {
        throw new RemoteOperationError('INVALID_INPUT', 'ChallengerTrafficPct must be strictly between 0 and 100.');
    }
    if (input.BaselineModelID && !IsValidUUID(input.BaselineModelID)) {
        throw new RemoteOperationError('INVALID_INPUT', 'BaselineModelID must be a valid UUID when supplied.');
    }
    if (input.ChallengerModelID && !IsValidUUID(input.ChallengerModelID)) {
        throw new RemoteOperationError('INVALID_INPUT', 'ChallengerModelID must be a valid UUID when supplied.');
    }
    const entryPoint = input.TargetType === 'Agent' ? 'AgentRunner' : 'AIPromptRunner';
    const unsupportedOverrides = GetUnsupportedExperimentOverrides(entryPoint, {
        ModelId: input.ChallengerModelID,
        VendorId: input.ChallengerVendorID,
        ConfigurationId: input.ChallengerConfigurationID,
        EffortLevel: input.ChallengerEffortLevel,
        MaxTokens: input.ChallengerMaxTokens,
        PolicyOverrides: input.ChallengerPolicyOverrides,
    });
    if (unsupportedOverrides.length > 0) {
        throw new RemoteOperationError(
            'INVALID_INPUT',
            `Unsupported challenger override field(s) for ${input.TargetType} canary: ${unsupportedOverrides.join(', ')}.`,
        );
    }
}

const VALID_CANARY_TRANSITIONS: Readonly<Record<CanaryControlAction, ReadonlySet<MJSplitTestEntity['Status']>>> = {
    Activate: new Set(['Draft', 'Scheduled']),
    Pause: new Set(['Running']),
    Resume: new Set(['Paused']),
    Kill: new Set(['Draft', 'Scheduled', 'Running', 'Paused', 'Killed']),
    Complete: new Set(['Running', 'Paused']),
    Promote: new Set(['Running', 'Paused', 'Completed']),
};

const TARGET_STATUS_BY_ACTION: Readonly<Record<CanaryControlAction, MJSplitTestEntity['Status']>> = {
    Activate: 'Running',
    Pause: 'Paused',
    Resume: 'Running',
    Kill: 'Killed',
    Complete: 'Completed',
    Promote: 'Promoted',
};

/**
 * `Testing.CreateCanaryDraft` — creates a Draft live AI canary experiment backed by an
 * eligible completed `MJ: Test Suite Runs` record.
 */
@RegisterClass(BaseRemotableOperation, TESTING_CREATE_CANARY_DRAFT_KEY)
export class TestingCreateCanaryDraftOperation extends BaseRemotableOperation<
    CreateCanaryDraftInput,
    CreateCanaryDraftOutput
> {
    public readonly OperationKey = TESTING_CREATE_CANARY_DRAFT_KEY;
    public readonly RequiredScope = TESTING_CANARY_WRITE_SCOPE;
    public readonly AuthorizedWriteEntities = ['MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Split Test Goals'];
    public readonly ExposeAsAgentTool = false;
    public readonly ExposeAsMCPTool = false;

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    public override GetScopeResourceIds(input: CreateCanaryDraftInput): string[] {
        const targetId = input?.TargetID?.trim();
        if (!targetId || !IsValidUUID(targetId)) {
            return [];
        }
        return [targetId];
    }

    protected override async Authorize(
        _input: CreateCanaryDraftInput,
        user: UserInfo,
        _context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!isAuthorizedCanaryOperator(user)) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                'Owner or Admin role is required to create a live AI canary draft.',
            );
        }
        return true;
    }

    protected override async InternalExecute(
        input: CreateCanaryDraftInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<CreateCanaryDraftOutput> {
        assertValidDraftInput(input);
        await this.verifyEligibilitySuiteRun(provider, user, input.EligibilitySuiteRunID);

        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: TESTING_CREATE_CANARY_DRAFT_KEY,
                source: 'RemotableOperation',
                allowedEntities: ['MJ: Split Tests', 'MJ: Split Test Variants', 'MJ: Split Test Goals'],
                userId: user.ID,
            },
            async () => await RunInEntityTransaction(asTransactionalProvider(provider), async () => {
                const splitTest = await this.createDraftSplitTest(provider, user, input);
                const controlWeight = MAX_PERCENTAGE - input.ChallengerTrafficPct;
                const control = await this.createVariant(provider, user, {
                    splitTestId: splitTest.ID,
                    variantKey: 'control',
                    name: 'Control (Baseline)',
                    isControl: true,
                    trafficWeight: controlWeight,
                });
                const challenger = await this.createVariant(provider, user, {
                    splitTestId: splitTest.ID,
                    variantKey: 'challenger',
                    name: 'Challenger',
                    isControl: false,
                    trafficWeight: input.ChallengerTrafficPct,
                    modelId: input.ChallengerModelID,
                    vendorId: input.ChallengerVendorID,
                    configurationId: input.ChallengerConfigurationID,
                    effortLevel: input.ChallengerEffortLevel,
                    maxTokens: input.ChallengerMaxTokens,
                    policyOverrides: input.ChallengerPolicyOverrides,
                });
                return {
                    SplitTestID: splitTest.ID,
                    Slug: splitTest.Slug,
                    Status: splitTest.Status,
                    ControlVariantID: control.ID,
                    ChallengerVariantID: challenger.ID,
                };
            }),
        );
    }

    private async verifyEligibilitySuiteRun(
        provider: IMetadataProvider,
        user: UserInfo,
        suiteRunId: string,
    ): Promise<void> {
        const rv = new RunView(asRunViewProvider(provider));
        const res = await rv.RunView<{ ID: string; Status: MJTestSuiteRunEntity['Status'] }>(
            {
                EntityName: 'MJ: Test Suite Runs',
                ExtraFilter: `ID='${EscapeSQLString(suiteRunId)}'`,
                Fields: ['ID', 'Status'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            throw new RemoteOperationError(
                'INVALID_ELIGIBILITY_RUN',
                `Eligibility suite run '${suiteRunId}' was not found.`,
            );
        }
        if (res.Results[0].Status !== 'Completed') {
            throw new RemoteOperationError(
                'INVALID_ELIGIBILITY_RUN',
                `Eligibility suite run '${suiteRunId}' must have status 'Completed' (found '${res.Results[0].Status}').`,
            );
        }
    }

    private async createDraftSplitTest(
        provider: IMetadataProvider,
        user: UserInfo,
        input: CreateCanaryDraftInput,
    ): Promise<MJSplitTestEntity> {
        const splitTest = await provider.GetEntityObject<MJSplitTestEntity>('MJ: Split Tests', user);
        splitTest.Name = input.Name.trim();
        splitTest.Slug = input.Slug.trim();
        splitTest.Description = input.Description?.trim() ?? null;
        splitTest.TargetKind = input.TargetType;
        splitTest.PartitionStrategy = 'Random';
        splitTest.AllocationMode = 'Percentage';
        splitTest.Status = 'Draft';
        if (input.MinSampleSizePerVariant !== undefined) {
            splitTest.MinSampleSizePerVariant = input.MinSampleSizePerVariant;
        }
        if (input.ConfidenceThreshold !== undefined) {
            splitTest.ConfidenceThreshold = input.ConfidenceThreshold;
        }
        splitTest.ConfigurationObject = {
            schemaVersion: CANARY_CONFIG_SCHEMA_VERSION,
            aiExperiment: {
                targetType: input.TargetType,
                targetId: input.TargetID,
                eligibilitySuiteRunId: input.EligibilitySuiteRunID,
                baselineModelId: input.BaselineModelID,
                challengerModelId: input.ChallengerModelID,
                sampleRatePct: input.SampleRatePct,
                stickinessScope: input.StickinessScope,
                excludeSharedConversations: input.ExcludeSharedConversations ?? true,
                authoritativeKillCheck: true,
                budgetCapUSD: input.BudgetCapUSD,
                stopConditions: input.StopConditions,
            },
        };
        if (!(await splitTest.Save())) {
            throw new RemoteOperationError(
                'SAVE_FAILED',
                `Failed to create canary split test: ${splitTest.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return splitTest;
    }

    private async createVariant(
        provider: IMetadataProvider,
        user: UserInfo,
        args: {
            splitTestId: string;
            variantKey: string;
            name: string;
            isControl: boolean;
            trafficWeight: number;
            modelId?: string;
            vendorId?: string;
            configurationId?: string;
            effortLevel?: number;
            maxTokens?: number;
            policyOverrides?: Record<string, string | number | boolean>;
        },
    ): Promise<MJSplitTestVariantEntity> {
        const variant = await provider.GetEntityObject<MJSplitTestVariantEntity>('MJ: Split Test Variants', user);
        variant.SplitTestID = args.splitTestId;
        variant.VariantKey = args.variantKey;
        variant.Name = args.name;
        variant.IsControl = args.isControl;
        variant.IsHoldout = false;
        variant.TrafficWeight = args.trafficWeight;
        const hasOverride =
            !args.isControl &&
            (args.modelId !== undefined ||
                args.vendorId !== undefined ||
                args.configurationId !== undefined ||
                args.effortLevel !== undefined ||
                args.maxTokens !== undefined ||
                args.policyOverrides !== undefined);
        if (hasOverride) {
            variant.ConfigurationObject = {
                schemaVersion: CANARY_CONFIG_SCHEMA_VERSION,
                aiOverride: {
                    modelId: args.modelId,
                    vendorId: args.vendorId,
                    configurationId: args.configurationId,
                    effortLevel: args.effortLevel,
                    maxTokens: args.maxTokens,
                    policyOverrides: args.policyOverrides,
                },
            };
        }
        if (!(await variant.Save())) {
            throw new RemoteOperationError(
                'SAVE_FAILED',
                `Failed to create canary variant '${args.variantKey}': ${variant.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return variant;
    }
}

/**
 * `Testing.ControlCanary` — authoritative lifecycle controller for AI-canary split tests.
 * Always reads target status with `BypassCache: true` and executes mutations strictly inside
 * `ServerOperationScopeManager.Instance.RunWithAuthority(...)`.
 */
@RegisterClass(BaseRemotableOperation, TESTING_CONTROL_CANARY_KEY)
export class TestingControlCanaryOperation extends BaseRemotableOperation<
    ControlCanaryInput,
    ControlCanaryOutput
> {
    public readonly OperationKey = TESTING_CONTROL_CANARY_KEY;
    public readonly RequiredScope = TESTING_CANARY_WRITE_SCOPE;
    public readonly AuthorizedWriteEntities = [
        'MJ: Split Tests',
        'MJ: Split Test Variants',
        'MJ: Split Test Goals',
        'MJ: Split Test Snapshots',
        'MJ: Split Test Run Observations',
    ];
    public readonly ExposeAsAgentTool = false;
    public readonly ExposeAsMCPTool = false;

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    public override GetScopeResourceIds(input: ControlCanaryInput): string[] {
        const splitTestId = input?.SplitTestID?.trim();
        if (!splitTestId || !IsValidUUID(splitTestId)) {
            return [];
        }
        return [splitTestId];
    }

    protected override async Authorize(
        _input: ControlCanaryInput,
        user: UserInfo,
        _context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!isAuthorizedCanaryOperator(user)) {
            throw new RemoteOperationError(
                'FORBIDDEN',
                'Owner or Admin role is required to control a live AI canary.',
            );
        }
        return true;
    }

    protected override async InternalExecute(
        input: ControlCanaryInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<ControlCanaryOutput> {
        if (!input || !IsValidUUID(input.SplitTestID)) {
            throw new RemoteOperationError('INVALID_INPUT', 'A valid SplitTestID UUID is required.');
        }
        const allowedFrom = VALID_CANARY_TRANSITIONS[input.Action];
        if (!allowedFrom) {
            throw new RemoteOperationError('INVALID_INPUT', `Unsupported canary action '${String(input.Action)}'.`);
        }

        const authoritative = await this.loadAuthoritativeSplitTest(provider, user, input.SplitTestID);
        if (!authoritative.ConfigurationObject?.aiExperiment) {
            throw new RemoteOperationError(
                'NOT_AI_CANARY',
                `Split test '${input.SplitTestID}' is not an AI-canary experiment.`,
            );
        }

        const previousStatus = authoritative.Status;
        if (!allowedFrom.has(previousStatus)) {
            throw new RemoteOperationError(
                'INVALID_TRANSITION',
                `Cannot execute '${input.Action}' on canary in status '${previousStatus}'.`,
            );
        }

        if (input.Action === 'Promote') {
            await this.verifyWinnerVariantBelongsToTest(provider, user, authoritative.ID, input.WinnerVariantID);
        }

        const nextStatus = TARGET_STATUS_BY_ACTION[input.Action];
        const isKillRetry = input.Action === 'Kill' && previousStatus === 'Killed';
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: TESTING_CONTROL_CANARY_KEY,
                source: 'RemotableOperation',
                allowedEntities: this.AuthorizedWriteEntities,
                userId: user.ID,
                targetRecordId: authoritative.ID,
            },
            async () => {
                if (!isKillRetry) {
                    authoritative.Status = nextStatus;
                    if (input.Action === 'Activate' && !authoritative.StartedAt) {
                        authoritative.StartedAt = new Date();
                    }
                    if (input.Action === 'Kill') {
                        authoritative.KillReason = input.Reason?.trim() || DEFAULT_KILL_REASON;
                        authoritative.EndedAt = new Date();
                    } else if (input.Action === 'Complete' || input.Action === 'Promote') {
                        authoritative.EndedAt = new Date();
                        if (input.Action === 'Promote' && input.WinnerVariantID) {
                            authoritative.WinnerVariantID = input.WinnerVariantID;
                        }
                    }
                    if (!(await authoritative.Save())) {
                        throw new RemoteOperationError(
                            'SAVE_FAILED',
                            `Failed to update canary status: ${authoritative.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                }

                const cancelledCount =
                    input.Action === 'Kill'
                        ? await this.cancelUncompletedObservations(provider, user, authoritative.ID)
                        : 0;

                return {
                    SplitTestID: authoritative.ID,
                    PreviousStatus: previousStatus,
                    Status: authoritative.Status,
                    CancelledObservationCount: cancelledCount,
                    WinnerVariantID: authoritative.WinnerVariantID,
                };
            },
        );
    }

    /**
     * Reads `MJ: Split Tests` with `BypassCache: true` so concurrent kill/pause/promote actions
     * never evaluate transitions against stale cached status.
     */
    private async loadAuthoritativeSplitTest(
        provider: IMetadataProvider,
        user: UserInfo,
        splitTestId: string,
    ): Promise<MJSplitTestEntity> {
        const rv = new RunView(asRunViewProvider(provider));
        const res = await rv.RunView<{ ID: string; Status: MJSplitTestEntity['Status']; Configuration: string | null }>(
            {
                EntityName: 'MJ: Split Tests',
                ExtraFilter: `ID='${EscapeSQLString(splitTestId)}'`,
                Fields: ['ID', 'Status', 'Configuration'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            throw new RemoteOperationError('NOT_FOUND', `Split test '${splitTestId}' was not found.`);
        }
        const entity = await provider.GetEntityObject<MJSplitTestEntity>('MJ: Split Tests', user);
        if (!(await entity.Load(splitTestId))) {
            throw new RemoteOperationError('NOT_FOUND', `Unable to load split test '${splitTestId}'.`);
        }
        // Always pin status and configuration to the authoritative BypassCache: true read.
        entity.Status = res.Results[0].Status;
        entity.Configuration = res.Results[0].Configuration;
        return entity;
    }

    private async verifyWinnerVariantBelongsToTest(
        provider: IMetadataProvider,
        user: UserInfo,
        splitTestId: string,
        winnerVariantId: string | undefined,
    ): Promise<void> {
        if (!winnerVariantId || !IsValidUUID(winnerVariantId)) {
            throw new RemoteOperationError('INVALID_INPUT', 'A valid WinnerVariantID UUID is required for Promote.');
        }
        const rv = new RunView(asRunViewProvider(provider));
        const res = await rv.RunView<{ ID: string; SplitTestID: string }>(
            {
                EntityName: 'MJ: Split Test Variants',
                ExtraFilter: `ID='${EscapeSQLString(winnerVariantId)}'`,
                Fields: ['ID', 'SplitTestID'],
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!res.Success || !res.Results || res.Results.length === 0 || !UUIDsEqual(res.Results[0].SplitTestID, splitTestId)) {
            throw new RemoteOperationError(
                'INVALID_WINNER_VARIANT',
                `WinnerVariantID '${winnerVariantId}' does not belong to split test '${splitTestId}'.`,
            );
        }
    }

    private async cancelUncompletedObservations(
        provider: IMetadataProvider,
        callerUser: UserInfo,
        splitTestId: string,
    ): Promise<number> {
        const writeUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, callerUser);
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: TESTING_CONTROL_CANARY_KEY,
                source: 'RemotableOperation',
                allowedEntities: ['MJ: Split Test Run Observations'],
                userId: writeUser.ID,
                targetRecordId: splitTestId,
            },
            async () => {
                const rv = new RunView(asRunViewProvider(provider));
                const res = await rv.RunView<MJSplitTestRunObservationEntity>(
                    {
                        EntityName: 'MJ: Split Test Run Observations',
                        ExtraFilter: `SplitTestID='${EscapeSQLString(splitTestId)}' AND Status IN ('Reserved', 'Exposed')`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                        IgnoreMaxRows: true,
                    },
                    writeUser,
                );
                if (!res.Success) {
                    throw new RemoteOperationError(
                        'CANCELLATION_FAILED',
                        `Canary '${splitTestId}' was marked Killed, but loading open observations for cancellation failed: ${res.ErrorMessage ?? 'unknown error'}`,
                    );
                }
                if (!res.Results || res.Results.length === 0) {
                    return 0;
                }
                let cancelled = 0;
                const failedIds: string[] = [];
                let firstError: string | undefined;
                for (const obs of res.Results) {
                    obs.Status = 'Cancelled';
                    obs.CompletedAt = new Date();
                    obs.ErrorCode = KILL_SWITCH_ERROR_CODE;
                    if (await obs.Save()) {
                        cancelled += 1;
                    } else {
                        failedIds.push(obs.ID);
                        firstError ??= obs.LatestResult?.CompleteMessage ?? 'unknown error';
                    }
                }
                if (failedIds.length > 0) {
                    throw new RemoteOperationError(
                        'CANCELLATION_FAILED',
                        `Canary '${splitTestId}' was marked Killed, but cancelling ${failedIds.length} of ${res.Results.length} open observation(s) failed (${cancelled} cancelled; first error: ${firstError}).`,
                    );
                }
                return cancelled;
            },
        );
    }
}

/** Ensures `Testing.CreateCanaryDraft` and `Testing.ControlCanary` decorators are evaluated. */
export function LoadCanaryOperations(): void {
    // Importing this module registers @RegisterClass decorators on BaseRemotableOperation.
    void TestingCreateCanaryDraftOperation;
    void TestingControlCanaryOperation;
}
