/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C4: User Onboarding and Provisioning**
 * (`Users.OnboardingWorkflow` -> `'Users: Post-Creation Onboarding Workflow'`).
 *
 * Replaces bespoke `NewUserBase` TypeScript subclasses (`exampleNewUserSubClass.ts`) for
 * post-creation onboarding policy evaluation, external person/CRM record linking, and welcome
 * notifications while keeping ALL AuthN token verification, invite-only domain gating, and
 * atomic `MJ: Users` / `MJ: User Roles` / `MJ: User Applications` transactions strictly compiled
 * inside `NewUserBase.createNewUser`.
 *
 * Zero user PII (email, full name) is carried in Flow payloads or action logs; steps load user
 * fields strictly by `UserID` through the request/isolated provider under `ContextUser`.
 *
 * @module @memberjunction/core-actions
 */

import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    ExecuteConfiguredFlowWorkflow,
    type ConfiguredFlowAgentRunner,
    type ExecuteConfiguredFlowWorkflowResult,
} from '@memberjunction/ai-agents';
import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass } from '@memberjunction/global';

/** Global `MJ: Application Settings.Name` pointing post-creation user onboarding at a custom or shipped Flow workflow. */
export const USER_ONBOARDING_WORKFLOW_SETTING_NAME = 'Users.OnboardingWorkflow';

/** Canonical shipped Flow workflow agent name used when `Users.OnboardingWorkflow` is unset or blank. */
export const DEFAULT_USER_ONBOARDING_WORKFLOW_NAME = 'Users: Post-Creation Onboarding Workflow';

/** Canonical action driver names for the User Post-Creation Onboarding Flow steps. */
export const USER_ONBOARDING_WORKFLOW_ACTION_NAMES = {
    RunWorkflow: 'Users: Run Post-Creation Onboarding Workflow',
    EvaluatePolicy: 'Users: Evaluate Onboarding Policy',
    LinkProfile: 'Users: Link Onboarding Profile',
    SendWelcomeNotice: 'Users: Send Welcome Notice',
    FinalizeOnboarding: 'Users: Finalize Onboarding',
} as const;

/** Non-PII typed payload flowing through `Users: Post-Creation Onboarding Workflow`. */
export interface UserOnboardingWorkflowPayload extends Record<string, unknown> {
    UserID: string;
    LinkedRecordType?: string;
    LinkedEntityID?: string;
    LinkedEntityRecordID?: string;
    TriggerSource?: 'UserCreated' | 'TemplateClone' | 'OnDemand';
    SendWelcomeEmail?: boolean;
    DryRun?: boolean;
    // Step 1 outputs
    PolicyEvaluated?: boolean;
    PolicyBlocked?: boolean;
    NeedsProfileLink?: boolean;
    ShouldSendWelcome?: boolean;
    IsExternalDomain?: boolean;
    // Step 2 outputs
    LinkCompleted?: boolean;
    LinkBlocked?: boolean;
    LinkPartialFailure?: boolean;
    ProfileLinked?: boolean;
    // Step 3 outputs
    WelcomeCompleted?: boolean;
    WelcomeBlocked?: boolean;
    WelcomePartialFailure?: boolean;
    WelcomeSent?: boolean;
    // Step 4 outputs
    OnboardingFinalized?: boolean;
    OverallSuccess?: boolean;
}

/** Input accepted by {@link RunUserOnboardingWorkflow}. */
export interface RunUserOnboardingWorkflowInput {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    Payload: UserOnboardingWorkflowPayload;
    ApplicationID?: string | null;
    ExplicitSettingValue?: string | null;
    AbortSignal?: AbortSignal;
    RunAgent?: ConfiguredFlowAgentRunner<UserOnboardingWorkflowPayload>;
    OnUnseededFallback?: () => Promise<UserOnboardingWorkflowPayload>;
}

/** Loaded non-secret user onboarding snapshot used in memory by onboarding step hooks. */
export interface UserOnboardingSnapshot {
    readonly ID: string;
    readonly EmailDomain: string;
    readonly IsActive: boolean;
    readonly Type: string;
    readonly LinkedRecordType: string;
    readonly LinkedEntityID: string | null;
    readonly LinkedEntityRecordID: string | null;
}

/** Policy decision produced by {@link UsersEvaluateOnboardingPolicyAction.EvaluatePolicy}. */
export interface UserOnboardingPolicyOutcome {
    Success: boolean;
    Blocked: boolean;
    NeedsProfileLink: boolean;
    ShouldSendWelcome: boolean;
    IsExternalDomain: boolean;
    Message: string;
    ResultCode: string;
}

/** Result returned by {@link UsersLinkOnboardingProfileAction.LinkProfile}. */
export interface UserOnboardingProfileLinkOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    ProfileLinked: boolean;
    Message: string;
    ResultCode: string;
}

/** Result returned by {@link UsersSendWelcomeNoticeAction.SendWelcomeNotice}. */
export interface UserOnboardingWelcomeOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    WelcomeSent: boolean;
    Message: string;
    ResultCode: string;
}

// ── Shared Helpers ──────────────────────────────────────────────────────────────────────────

function getParam(params: RunActionParams, name: string): ActionParam | undefined {
    const lower = name.toLowerCase();
    return params.Params?.find((p) => p.Name.trim().toLowerCase() === lower);
}

function getStringParam(params: RunActionParams, name: string): string | undefined {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return undefined;
    const trimmed = String(raw).trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return defaultValue;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const lower = String(raw).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
    return defaultValue;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number | boolean): void {
    const existing = getParam(params, name);
    if (existing) {
        existing.Value = value;
    } else {
        params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
}

function resolveActionContext(
    params: RunActionParams,
    label: string,
): { readonly User: UserInfo; readonly Provider: IMetadataProvider } | { readonly ErrorResult: ActionResultSimple } {
    const user = params.ContextUser;
    const provider = params.Provider ?? user?.OwningProvider;
    if (!user || !provider) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'MISSING_CONTEXT',
                Message: `${label} requires an authenticated ContextUser with a metadata provider.`,
            },
        };
    }
    return { User: user, Provider: provider };
}

function extractEmailDomain(email: string | null | undefined): string {
    if (!email) return '';
    const atIdx = email.lastIndexOf('@');
    return atIdx >= 0 ? email.slice(atIdx + 1).trim().toLowerCase() : '';
}

async function loadUserSnapshot(
    userId: string,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UserOnboardingSnapshot | null> {
    if (!IsValidUUID(userId)) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<{
        ID: string;
        Email?: string | null;
        IsActive?: boolean | null;
        Type?: string | null;
        LinkedRecordType?: string | null;
        LinkedEntityID?: string | null;
        LinkedEntityRecordID?: string | null;
    }>(
        {
            EntityName: 'MJ: Users',
            Fields: [
                'ID',
                'Email',
                'IsActive',
                'Type',
                'LinkedRecordType',
                'LinkedEntityID',
                'LinkedEntityRecordID',
            ],
            ExtraFilter: `ID = '${EscapeSQLString(userId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!res.Success || res.Results.length === 0) {
        return null;
    }
    const row = res.Results[0];
    return {
        ID: row.ID,
        EmailDomain: extractEmailDomain(row.Email),
        IsActive: row.IsActive !== false,
        Type: (row.Type ?? 'User').trim(),
        LinkedRecordType: (row.LinkedRecordType ?? 'None').trim() || 'None',
        LinkedEntityID: row.LinkedEntityID ?? null,
        LinkedEntityRecordID: row.LinkedEntityRecordID ?? null,
    };
}

// ── Public Workflow Orchestrator Helper ─────────────────────────────────────────────────────

/**
 * Resolves and executes the org-configured post-creation user onboarding Flow workflow
 * (`Users.OnboardingWorkflow` -> `'Users: Post-Creation Onboarding Workflow'`).
 */
export async function RunUserOnboardingWorkflow(
    input: RunUserOnboardingWorkflowInput,
): Promise<ExecuteConfiguredFlowWorkflowResult<UserOnboardingWorkflowPayload>> {
    const payload: UserOnboardingWorkflowPayload = {
        SendWelcomeEmail: true,
        DryRun: false,
        TriggerSource: 'OnDemand',
        ...input.Payload,
    };

    return ExecuteConfiguredFlowWorkflow<UserOnboardingWorkflowPayload>({
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        SettingName: USER_ONBOARDING_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: DEFAULT_USER_ONBOARDING_WORKFLOW_NAME,
        ApplicationID: input.ApplicationID,
        ExplicitSettingValue: input.ExplicitSettingValue,
        Payload: payload,
        TriggerSummary: `Run post-creation onboarding workflow for user ${payload.UserID} (${payload.TriggerSource ?? 'OnDemand'}).`,
        AbortSignal: input.AbortSignal,
        RunAgent: input.RunAgent,
        OnUnseededFallback: input.OnUnseededFallback,
    });
}

// ── Entrypoint Action ───────────────────────────────────────────────────────────────────────

/**
 * Entrypoint action invoking the org-configured `Users.OnboardingWorkflow` Flow agent for a
 * newly created (or re-onboarded) user record.
 */
@RegisterClass(BaseAction, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.RunWorkflow, 1)
export class UsersRunOnboardingWorkflowAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.RunWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const userId = getStringParam(params, 'UserID');
        if (!userId || !IsValidUUID(userId)) {
            return {
                Success: false,
                ResultCode: 'MISSING_PARAMETER',
                Message: 'Valid UserID UUID is required to run Users: Run Post-Creation Onboarding Workflow.',
            };
        }

        const triggerRaw = getStringParam(params, 'TriggerSource')?.toLowerCase();
        const triggerSource: UserOnboardingWorkflowPayload['TriggerSource'] =
            triggerRaw === 'usercreated'
                ? 'UserCreated'
                : triggerRaw === 'templateclone'
                    ? 'TemplateClone'
                    : 'OnDemand';

        const result = await this.ExecuteWorkflow({
            Provider: ctx.Provider,
            ContextUser: ctx.User,
            Payload: {
                UserID: userId,
                LinkedRecordType: getStringParam(params, 'LinkedRecordType'),
                LinkedEntityID: getStringParam(params, 'LinkedEntityID'),
                LinkedEntityRecordID: getStringParam(params, 'LinkedEntityRecordID'),
                TriggerSource: triggerSource,
                SendWelcomeEmail: getBooleanParam(params, 'SendWelcomeEmail', true),
                DryRun: getBooleanParam(params, 'DryRun', false),
            },
            AbortSignal: params.AbortSignal,
        });

        setOutputParam(params, 'Executed', result.Executed);
        setOutputParam(params, 'DisabledBySetting', result.DisabledBySetting);
        setOutputParam(params, 'WorkflowAgentName', result.WorkflowAgentName ?? '');
        setOutputParam(params, 'ProfileLinked', result.Payload?.ProfileLinked === true);
        setOutputParam(params, 'WelcomeSent', result.Payload?.WelcomeSent === true);

        if (result.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED_BY_SETTING',
                Message: result.ErrorMessage ?? 'User onboarding workflow is disabled via application setting.',
            };
        }
        if (result.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'MISCONFIGURED_WORKFLOW',
                Message: result.ErrorMessage ?? 'Configured user onboarding workflow is missing or inactive.',
            };
        }
        if (!result.Success) {
            return {
                Success: false,
                ResultCode: result.ErrorCode ?? 'WORKFLOW_EXECUTION_FAILED',
                Message: result.ErrorMessage ?? 'User onboarding workflow failed.',
            };
        }

        const finalPayload = result.Payload;
        const anyBlocked =
            finalPayload?.PolicyBlocked === true ||
            finalPayload?.LinkBlocked === true ||
            finalPayload?.WelcomeBlocked === true;
        if (anyBlocked) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_BLOCKED',
                Message:
                    `User onboarding workflow '${result.WorkflowAgentName ?? DEFAULT_USER_ONBOARDING_WORKFLOW_NAME}' halted on a blocked stage ` +
                    `(policyBlocked=${finalPayload?.PolicyBlocked === true}, linkBlocked=${finalPayload?.LinkBlocked === true}, welcomeBlocked=${finalPayload?.WelcomeBlocked === true}).`,
            };
        }

        const isCanonicalWorkflow =
            (result.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_USER_ONBOARDING_WORKFLOW_NAME.toLowerCase();
        if (isCanonicalWorkflow && finalPayload?.OnboardingFinalized !== true) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_INCOMPLETE',
                Message: `User onboarding workflow '${result.WorkflowAgentName}' ended without finalizing.`,
            };
        }

        const overallSuccess = finalPayload?.OverallSuccess !== false;
        return {
            Success: overallSuccess,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message:
                `User onboarding workflow completed for user ${userId} ` +
                `(profileLinked=${finalPayload?.ProfileLinked === true}, welcomeSent=${finalPayload?.WelcomeSent === true}).`,
        };
    }

    /** Overrideable hook executing the resolved onboarding Flow workflow. */
    protected async ExecuteWorkflow(
        input: RunUserOnboardingWorkflowInput,
    ): Promise<ExecuteConfiguredFlowWorkflowResult<UserOnboardingWorkflowPayload>> {
        return RunUserOnboardingWorkflow(input);
    }
}

// ── Step 1: Evaluate Onboarding Policy ──────────────────────────────────────────────────────

/**
 * Step 1 of `Users: Post-Creation Onboarding Workflow`.
 * Validates that the target user exists and is active, checks profile linking state, and determines
 * whether welcome onboarding notices should be dispatched.
 */
@RegisterClass(BaseAction, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.EvaluatePolicy, 1)
export class UsersEvaluateOnboardingPolicyAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.EvaluatePolicy);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        if (params.AbortSignal?.aborted) {
            this.writeOutputs(params, {
                Success: false,
                Blocked: true,
                NeedsProfileLink: false,
                ShouldSendWelcome: false,
                IsExternalDomain: false,
                Message: 'Onboarding policy evaluation cancelled by AbortSignal.',
                ResultCode: 'CANCELLED',
            });
            return { Success: false, ResultCode: 'CANCELLED', Message: 'Onboarding policy evaluation cancelled.' };
        }

        try {
            const outcome = await this.EvaluatePolicy(params, ctx.User, ctx.Provider);
            this.writeOutputs(params, outcome);
            return {
                Success: outcome.Success,
                ResultCode: outcome.ResultCode,
                Message: outcome.Message,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`UsersEvaluateOnboardingPolicyAction failed: ${msg}`);
            this.writeOutputs(params, {
                Success: false,
                Blocked: true,
                NeedsProfileLink: false,
                ShouldSendWelcome: false,
                IsExternalDomain: false,
                Message: `Onboarding policy evaluation failed: ${msg}`,
                ResultCode: 'POLICY_ERROR',
            });
            return { Success: false, ResultCode: 'POLICY_ERROR', Message: msg };
        }
    }

    private writeOutputs(params: RunActionParams, outcome: UserOnboardingPolicyOutcome): void {
        setOutputParam(params, 'PolicyEvaluated', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'PolicyBlocked', outcome.Blocked);
        setOutputParam(params, 'NeedsProfileLink', outcome.NeedsProfileLink);
        setOutputParam(params, 'ShouldSendWelcome', outcome.ShouldSendWelcome);
        setOutputParam(params, 'IsExternalDomain', outcome.IsExternalDomain);
    }

    /** Overrideable hook evaluating onboarding policy for the newly created user. */
    protected async EvaluatePolicy(
        params: RunActionParams,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<UserOnboardingPolicyOutcome> {
        const userId = getStringParam(params, 'UserID');
        if (!userId || !IsValidUUID(userId)) {
            return {
                Success: false,
                Blocked: true,
                NeedsProfileLink: false,
                ShouldSendWelcome: false,
                IsExternalDomain: false,
                Message: 'Valid UserID UUID is required to evaluate onboarding policy.',
                ResultCode: 'MISSING_PARAMETER',
            };
        }

        const snapshot = await loadUserSnapshot(userId, user, provider);
        if (!snapshot) {
            return {
                Success: false,
                Blocked: true,
                NeedsProfileLink: false,
                ShouldSendWelcome: false,
                IsExternalDomain: false,
                Message: `User '${userId}' was not found for onboarding policy evaluation.`,
                ResultCode: 'USER_NOT_FOUND',
            };
        }

        if (!snapshot.IsActive) {
            return {
                Success: false,
                Blocked: true,
                NeedsProfileLink: false,
                ShouldSendWelcome: false,
                IsExternalDomain: false,
                Message: `User '${userId}' is inactive; halting post-creation onboarding.`,
                ResultCode: 'USER_INACTIVE',
            };
        }

        const needsProfileLink = snapshot.LinkedRecordType.toLowerCase() === 'none';
        const shouldSendWelcome = getBooleanParam(params, 'SendWelcomeEmail', true);

        return {
            Success: true,
            Blocked: false,
            NeedsProfileLink: needsProfileLink,
            ShouldSendWelcome: shouldSendWelcome,
            IsExternalDomain: snapshot.EmailDomain.length > 0,
            Message:
                `Evaluated onboarding policy for user ${snapshot.ID} ` +
                `(needsProfileLink=${needsProfileLink}, shouldSendWelcome=${shouldSendWelcome}).`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 2: Link Onboarding Profile (Conditional) ───────────────────────────────────────────

/**
 * Step 2 of `Users: Post-Creation Onboarding Workflow` (conditional when `NeedsProfileLink === true`).
 * Clean extension point replacing `ExampleNewUserSubClass`: deployments and BizApps (e.g.
 * `bizapps-common` linking `Common: People`) either swap this step in Workflow Studio or subclass
 * {@link LinkProfile} at priority 2.
 */
@RegisterClass(BaseAction, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.LinkProfile, 1)
export class UsersLinkOnboardingProfileAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.LinkProfile);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        if (params.AbortSignal?.aborted) {
            this.writeOutputs(params, {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                ProfileLinked: false,
                Message: 'Profile linking cancelled by AbortSignal.',
                ResultCode: 'CANCELLED',
            });
            return { Success: false, ResultCode: 'CANCELLED', Message: 'Profile linking cancelled.' };
        }

        try {
            const outcome = await this.LinkProfile(params, ctx.User, ctx.Provider);
            this.writeOutputs(params, outcome);
            return {
                Success: outcome.Success,
                ResultCode: outcome.ResultCode,
                Message: outcome.Message,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`UsersLinkOnboardingProfileAction failed: ${msg}`);
            this.writeOutputs(params, {
                Success: true,
                Blocked: false,
                PartialFailure: true,
                ProfileLinked: false,
                Message: `Profile linking failed (continuing onboarding): ${msg}`,
                ResultCode: 'PARTIAL_FAILURE',
            });
            return { Success: true, ResultCode: 'PARTIAL_FAILURE', Message: msg };
        }
    }

    private writeOutputs(params: RunActionParams, outcome: UserOnboardingProfileLinkOutcome): void {
        setOutputParam(params, 'LinkCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'LinkBlocked', outcome.Blocked);
        setOutputParam(params, 'LinkPartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'ProfileLinked', outcome.ProfileLinked);
    }

    /** Overrideable hook linking the newly created user to an organization/person/employee record. */
    protected async LinkProfile(
        params: RunActionParams,
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<UserOnboardingProfileLinkOutcome> {
        const userId = getStringParam(params, 'UserID') ?? '';
        const dryRun = getBooleanParam(params, 'DryRun', false);
        if (dryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                ProfileLinked: false,
                Message: `Skipped onboarding profile link for user ${userId} (DryRun=true).`,
                ResultCode: 'DRY_RUN_SKIPPED',
            };
        }
        LogStatus(
            `[UsersLinkOnboardingProfileAction] Default no-op profile linker for user ${userId}. Override via Workflow Studio or @RegisterClass(BaseAction, '${USER_ONBOARDING_WORKFLOW_ACTION_NAMES.LinkProfile}', 2) to link domain person records.`,
        );
        return {
            Success: true,
            Blocked: false,
            PartialFailure: false,
            ProfileLinked: false,
            Message: `No custom profile linker configured for user ${userId}.`,
            ResultCode: 'NO_OP',
        };
    }
}

// ── Step 3: Send Welcome Notice ─────────────────────────────────────────────────────────────

/**
 * Step 3 of `Users: Post-Creation Onboarding Workflow`.
 * Clean extensible welcome notice / onboarding message hook honoring `DryRun` and
 * `ShouldSendWelcome`. Swap visually in Workflow Studio or subclass {@link SendWelcomeNotice} at
 * priority 2 to send branded welcome emails, Slack/Teams greetings, or onboarding tasks.
 */
@RegisterClass(BaseAction, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.SendWelcomeNotice, 1)
export class UsersSendWelcomeNoticeAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.SendWelcomeNotice);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        if (params.AbortSignal?.aborted) {
            this.writeOutputs(params, {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                WelcomeSent: false,
                Message: 'Welcome notice cancelled by AbortSignal.',
                ResultCode: 'CANCELLED',
            });
            return { Success: false, ResultCode: 'CANCELLED', Message: 'Welcome notice cancelled.' };
        }

        try {
            const outcome = await this.SendWelcomeNotice(params, ctx.User, ctx.Provider);
            this.writeOutputs(params, outcome);
            return {
                Success: outcome.Success,
                ResultCode: outcome.ResultCode,
                Message: outcome.Message,
            };
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`UsersSendWelcomeNoticeAction failed: ${msg}`);
            this.writeOutputs(params, {
                Success: true,
                Blocked: false,
                PartialFailure: true,
                WelcomeSent: false,
                Message: `Welcome notice failed (continuing to finalize): ${msg}`,
                ResultCode: 'PARTIAL_FAILURE',
            });
            return { Success: true, ResultCode: 'PARTIAL_FAILURE', Message: msg };
        }
    }

    private writeOutputs(params: RunActionParams, outcome: UserOnboardingWelcomeOutcome): void {
        setOutputParam(params, 'WelcomeCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'WelcomeBlocked', outcome.Blocked);
        setOutputParam(params, 'WelcomePartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'WelcomeSent', outcome.WelcomeSent);
    }

    /** Overrideable hook dispatching branded welcome communications to the new user. */
    protected async SendWelcomeNotice(
        params: RunActionParams,
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<UserOnboardingWelcomeOutcome> {
        const userId = getStringParam(params, 'UserID') ?? '';
        const dryRun = getBooleanParam(params, 'DryRun', false);
        const shouldSend = getBooleanParam(params, 'ShouldSendWelcome', true);

        if (dryRun || !shouldSend) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                WelcomeSent: false,
                Message: dryRun
                    ? `Skipped welcome notice for user ${userId} (DryRun=true).`
                    : `Skipped welcome notice for user ${userId} (ShouldSendWelcome=false).`,
                ResultCode: dryRun ? 'DRY_RUN_SKIPPED' : 'SKIPPED',
            };
        }

        LogStatus(
            `[UsersSendWelcomeNoticeAction] Recorded default welcome onboarding hook for user ${userId}. Configure a communication step in Workflow Studio or subclass at priority 2 to send branded email/chat welcome messages.`,
        );
        return {
            Success: true,
            Blocked: false,
            PartialFailure: false,
            WelcomeSent: true,
            Message: `Completed welcome onboarding hook for user ${userId}.`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 4: Finalize User Onboarding ────────────────────────────────────────────────────────

/**
 * Step 4 of `Users: Post-Creation Onboarding Workflow`.
 * Aggregates profile linking, welcome delivery, and non-blocking partial-failure indicators into
 * the final onboarding outcome.
 */
@RegisterClass(BaseAction, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.FinalizeOnboarding, 1)
export class UsersFinalizeOnboardingAction extends BaseAction {
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, USER_ONBOARDING_WORKFLOW_ACTION_NAMES.FinalizeOnboarding);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const userId = getStringParam(params, 'UserID') ?? '';
        const linkPartial = getBooleanParam(params, 'LinkPartialFailure', false);
        const welcomePartial = getBooleanParam(params, 'WelcomePartialFailure', false);
        const profileLinked = getBooleanParam(params, 'ProfileLinked', false);
        const welcomeSent = getBooleanParam(params, 'WelcomeSent', false);
        const overallSuccess = !linkPartial && !welcomePartial;

        await this.FinalizeOnboarding(
            { UserID: userId, ProfileLinked: profileLinked, WelcomeSent: welcomeSent, OverallSuccess: overallSuccess },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'OnboardingFinalized', true);
        setOutputParam(params, 'OverallSuccess', overallSuccess);

        return {
            Success: true,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message:
                `Finalized user onboarding for ${userId} ` +
                `(overallSuccess=${overallSuccess}, profileLinked=${profileLinked}, welcomeSent=${welcomeSent}).`,
        };
    }

    /** Overrideable hook invoked when user onboarding completes. */
    protected async FinalizeOnboarding(
        summary: {
            readonly UserID: string;
            readonly ProfileLinked: boolean;
            readonly WelcomeSent: boolean;
            readonly OverallSuccess: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        LogStatus(
            `[UsersFinalizeOnboardingAction] Finalized onboarding for user ${summary.UserID} ` +
                `(success=${summary.OverallSuccess}, profileLinked=${summary.ProfileLinked}, welcomeSent=${summary.WelcomeSent}).`,
        );
    }
}
