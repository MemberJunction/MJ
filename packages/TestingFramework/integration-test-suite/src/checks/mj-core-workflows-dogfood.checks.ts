/**
 * @fileoverview Integration check bundle `'mj-core-workflows-dogfood'` (`IT251`) — Real-database
 * (SQL Server + PostgreSQL) deterministic (`$0`) verification for the MJ Core Workflows Dogfood
 * Initiative:
 *
 * - **Pilot 1 (`C1`):** `Inbox.TriageWorkflow` -> `'Inbox: Message Triage Workflow'` (6-step Smart 3-Tier Flow)
 * - **Catalog Item 2 (`C2`):** `AgentLearning.CycleWorkflow` -> `'Agent Learning: Canon Cycle Workflow'`
 *   (6-step Flow coordinating Memory Manager -> Smart-ON Dreaming with `$0` no-op guards ->
 *   Verify & Review -> Provisional Expiry -> Finalize -> Steward Notification Hook)
 *
 * Registered check IDs:
 *   - `mj-core-workflows-dogfood.WF1` — Shipped settings (exact `(Name, ApplicationID)` match), Flow agents
 *     (compilation + validation), all 13 actions (12 workflow step actions + 1 orchestrator, with
 *     `LogValue: false` on object params), `Default Decision` prompt, `canon.learning.dreamingEnabled='true'`,
 *     exact `canon.%` + `agentlearning.%` + `inbox.%` RLS filter & permission bindings, and Active scheduled job.
 *   - `mj-core-workflows-dogfood.WF2` — Live-DB `ResolveConfiguredWorkflow` &
 *     `ResolveAgentLearningCycleWorkflow` (global setting, UUID/Name override, explicit `'disabled'`
 *     opt-out, and fail-closed misconfiguration).
 *   - `mj-core-workflows-dogfood.WF3` — Real `ActionEngineServer.RunAction` execution of
 *     `'Run Agent Learning Cycle'` with `DryRun = true` under a dedicated disposable test principal
 *     through REAL `AgentRunner` + `FlowAgentType`, verifying `ExecutedViaWorkflow`, `DryRun`
 *     zero-mutation enforcement, `$0.00` spend, and `LogValue: false` redaction on persisted logs.
 *   - `mj-core-workflows-dogfood.WF4` — Live-DB security gates: `Developer` & `Integration` RLS write
 *     refusal on `agentlearning.%` and `inbox.%` settings (while preserving `UI` read & unrelated control
 *     writes), cross-user `UserID` refusal (`ACCESS_DENIED`), missing `CanCreate` on learning cycles
 *     refusal (`ACCESS_DENIED`) with `MJ: AI Agent Runs.Status = 'Failed'` reconciliation, and
 *     Decision A64 `MISSING_PROPOSAL_ID` pre-reset validation against a real `Failed` proposal row.
 *   - `mj-core-workflows-dogfood.WF5` — Smart-ON Dreaming `$0` no-op guard (zero notes/failed runs
 *     produces `Executed: false`, `$0.00`, zero cycle rows), real-DB note content-fingerprint stability vs
 *     substantive change, and D33 explicit duplicate-model `CanonGovernanceError('MODEL_SEPARATION_VIOLATION')`.
 *   - `mj-core-workflows-dogfood.WF6` — Live-DB Inbox Message Triage Flow execution & action metadata
 *     ResultCode contract verification (`LoadInboxServer()` loads real `@memberjunction/inbox-server`
 *     step actions, runs `'Inbox: Message Triage Workflow'` through `AgentRunner` + `FlowAgentType`,
 *     and positively asserts Step 1 `'Inbox: Load Triage Context'` executed and failed closed with
 *     `NOT_FOUND` or `AGENT_NOT_BOUND`).
 *
 * @module @memberjunction/integration-test-suite
 */

import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionParam } from '@memberjunction/actions-base';
import '@memberjunction/core-actions';
import { INBOX_HMAC_SECRET_ENV, LoadInboxServer } from '@memberjunction/inbox-server';
import {
    CompileFlowToTaskGraph,
    ValidateTaskGraphSpec,
    type FlowCompilerPath,
    type FlowCompilerStep,
} from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import {
    AGENT_LEARNING_CYCLE_ACTION_NAMES,
    AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME,
    AgentRunner,
    CanonDreamingCycleService,
    CanonGovernanceError,
    ComputeDreamingSampleFingerprint,
    DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
    ResolveAgentLearningCycleWorkflow,
    ResolveCanonContextConfig,
    ResolveConfiguredWorkflow,
    SampleDreamingCandidatesFromDatabase,
    type FlowAgentExecuteParams,
} from '@memberjunction/ai-agents';
import type { ExecuteAgentParams, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
    ApplicationSettingEngine,
    type MJAIAgentEntity,
    type MJAIAgentLearningCycleEntity,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentNoteEntity,
    type MJAIAgentRunEntity,
    type MJActionExecutionLogEntity,
    type MJApplicationSettingEntity,
    type MJEntityPermissionEntity,
    type MJRowLevelSecurityFilterEntity,
    type MJScheduledJobEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    CleanupWave5Fixtures,
    CreateWave5TeardownTracker,
    CreateWave5User,
    ResolveWave5Lookups,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures';

export const MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE = 'mj-core-workflows-dogfood';

const PROTECTED_SETTINGS_RLS_FILTER_ID = '82D09D83-9C7F-4331-9FE6-5A3378022451';
const RLS_DENIED_PATTERN = /access denied|does not have permission|permitted row scope/i;

const INBOX_TRIAGE_WORKFLOW_SETTING_NAME = 'Inbox.TriageWorkflow';
const INBOX_TRIAGE_WORKFLOW_NAME = 'Inbox: Message Triage Workflow';
const INBOX_TRIAGE_ACTION_NAMES = [
    'Inbox: Load Triage Context',
    'Inbox: Evaluate Deterministic Triage Rules',
    'Inbox: Fast Decision Triage',
    'Inbox: AI Classify Thread',
    'Inbox: Apply Triage Outcomes',
    'Inbox: Handle Urgent Escalation',
] as const;

const LEARNING_CYCLE_ALL_ACTION_NAMES = [
    AGENT_LEARNING_CYCLE_ACTION_NAMES.SyncAgentMemory,
    AGENT_LEARNING_CYCLE_ACTION_NAMES.RunDreamingStage,
    AGENT_LEARNING_CYCLE_ACTION_NAMES.VerifyAndReviewProposals,
    AGENT_LEARNING_CYCLE_ACTION_NAMES.ProcessProvisionalExpiry,
    AGENT_LEARNING_CYCLE_ACTION_NAMES.FinalizeLearningCycle,
    AGENT_LEARNING_CYCLE_ACTION_NAMES.NotifyStewardQueue,
    AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle,
] as const;

async function loadAndCompileFlowAgent(
    ctx: IntegrationCheckContext,
    workflowName: string,
    expectedStepCount: number,
): Promise<MJAIAgentEntity> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const agentRes = await rv.RunView<MJAIAgentEntity>(
        {
            EntityName: 'MJ: AI Agents',
            ExtraFilter: `[Name] = '${EscapeSQLString(workflowName)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        ctx.User,
    );
    Assert(agentRes.Success && (agentRes.Results?.length ?? 0) === 1, `Workflow agent '${workflowName}' must be seeded`);
    const agent = agentRes.Results![0];
    AssertEqual(agent.Status, 'Active', `Workflow agent '${workflowName}' must be Active`);
    AssertEqual(agent.Type, 'Flow', `Workflow agent '${workflowName}' must be Type='Flow'`);
    AssertEqual(agent.InvocationMode, 'Sub-Agent', `Workflow agent '${workflowName}' must use InvocationMode='Sub-Agent'`);

    const [stepsRes, pathsRes, actionsRes, agentsRes, promptsRes] = await rv.RunViews(
        [
            {
                EntityName: 'MJ: AI Agent Steps',
                ExtraFilter: `[AgentID] = '${EscapeSQLString(agent.ID)}'`,
                ResultType: 'entity_object',
            },
            { EntityName: 'MJ: AI Agent Step Paths', ResultType: 'entity_object' },
            { EntityName: 'MJ: Actions', Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: AI Agents', Fields: ['ID', 'Name'], ResultType: 'simple' },
            { EntityName: 'MJ: AI Prompts', Fields: ['ID', 'Name'], ResultType: 'simple' },
        ],
        ctx.User,
    );
    Assert(stepsRes.Success, `Failed loading steps for '${workflowName}': ${stepsRes.ErrorMessage}`);
    const stepRows = (stepsRes.Results ?? []) as unknown as FlowCompilerStep[];
    AssertEqual(
        stepRows.length,
        expectedStepCount,
        `Workflow '${workflowName}' must have exactly ${expectedStepCount} steps`,
    );
    const stepIdSet = new Set(stepRows.map((s) => s.ID.toLowerCase()));
    const pathRows = ((pathsRes.Results ?? []) as unknown as FlowCompilerPath[]).filter((p) =>
        stepIdSet.has(String(p.OriginStepID).toLowerCase()),
    );

    const toNameMap = (rows: readonly unknown[]): Map<string, string> =>
        new Map((rows as Array<{ ID: string; Name: string }>).map((r) => [r.ID.toLowerCase(), r.Name]));
    const actionNames = toNameMap(actionsRes.Results ?? []);
    const agentNames = toNameMap(agentsRes.Results ?? []);
    const promptNames = toNameMap(promptsRes.Results ?? []);

    const compiled = CompileFlowToTaskGraph(stepRows, pathRows, {
        WorkflowName: agent.Name ?? workflowName,
        ResolveActionName: (id) => actionNames.get(id.toLowerCase()) ?? null,
        ResolveAgentName: (id) => agentNames.get(id.toLowerCase()) ?? null,
        ResolvePromptName: (id) => promptNames.get(id.toLowerCase()) ?? null,
    });
    Assert(
        compiled.Errors.length === 0,
        `Workflow '${workflowName}' failed CompileFlowToTaskGraph: ${compiled.Errors.map((e) => e.Message).join('; ')}`,
    );
    Assert(Boolean(compiled.Spec), `Workflow '${workflowName}' compiled to an empty TaskGraphSpec`);
    const validation = ValidateTaskGraphSpec(compiled.Spec!);
    Assert(
        validation.Valid && validation.Errors.length === 0,
        `Workflow '${workflowName}' failed ValidateTaskGraphSpec: ${validation.Errors.join('; ')}`,
    );
    return agent;
}

async function runWF1MetadataAndCompilation(ctx: IntegrationCheckContext): Promise<void> {
    // 1. Verify BOTH C1 (6-step 3-tier Intelligence Stack) and C2 (6-step Canon Learning Cycle)
    //    Flow agents exist, are Active Sub-Agent Flows, and compile + validate cleanly.
    const inboxWorkflow = await loadAndCompileFlowAgent(ctx, INBOX_TRIAGE_WORKFLOW_NAME, 6);
    const learningWorkflow = await loadAndCompileFlowAgent(ctx, DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME, 6);

    // 2. Verify exact persisted MJ: Application Settings rows & ApplicationID scoping via RunView.
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const khApp = (ctx.Provider.Applications ?? []).find(
        (a) => (a.Name ?? '').trim().toLowerCase() === 'knowledge hub',
    );
    Assert(Boolean(khApp?.ID), 'WF1: Knowledge Hub application must be seeded in metadata');

    const settingsRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'ID' | 'Name' | 'Value' | 'ApplicationID'>>(
        {
            EntityName: 'MJ: Application Settings',
            Fields: ['ID', 'Name', 'Value', 'ApplicationID'],
            ExtraFilter:
                `[Name] IN ('${EscapeSQLString(INBOX_TRIAGE_WORKFLOW_SETTING_NAME)}', ` +
                `'${EscapeSQLString(AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME)}', ` +
                `'canon.learning.dreamingEnabled', 'canon.learning.maxDreamCycleCostUSD')`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(settingsRes.Success, `WF1: failed querying MJ: Application Settings: ${settingsRes.ErrorMessage}`);
    const persistedRows = settingsRes.Results ?? [];
    // Astra R3-M2: Select settings strictly by exact (Name, ApplicationID) pair so app-scoped
    // overrides and global rows never collide regardless of DB ordering.
    const findPersistedRow = (name: string, expectedAppId: string | null) =>
        persistedRows.find(
            (r) =>
                (r.Name ?? '').toLowerCase() === name.toLowerCase() &&
                (expectedAppId === null
                    ? r.ApplicationID == null
                    : Boolean(r.ApplicationID) && UUIDsEqual(r.ApplicationID, expectedAppId)),
        );

    const dreamingRow = findPersistedRow('canon.learning.dreamingEnabled', khApp!.ID);
    const maxCostRow = findPersistedRow('canon.learning.maxDreamCycleCostUSD', khApp!.ID);
    const inboxSettingRow = findPersistedRow(INBOX_TRIAGE_WORKFLOW_SETTING_NAME, null);
    const learningSettingRow = findPersistedRow(AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME, null);

    AssertEqual(
        dreamingRow?.Value?.trim().toLowerCase(),
        'true',
        'WF1: persisted Knowledge Hub canon.learning.dreamingEnabled row must be "true" (Smart ON)',
    );
    AssertEqual(
        Number(maxCostRow?.Value),
        1.0,
        'WF1: persisted Knowledge Hub canon.learning.maxDreamCycleCostUSD row must be 1.0',
    );
    Assert(
        Boolean(inboxSettingRow?.Value) &&
            (UUIDsEqual(inboxSettingRow!.Value, inboxWorkflow.ID) ||
                inboxSettingRow!.Value!.trim().toLowerCase() === INBOX_TRIAGE_WORKFLOW_NAME.toLowerCase()),
        `WF1: persisted global '${INBOX_TRIAGE_WORKFLOW_SETTING_NAME}' row must point to '${INBOX_TRIAGE_WORKFLOW_NAME}' (got '${inboxSettingRow?.Value}')`,
    );
    Assert(
        Boolean(learningSettingRow?.Value) &&
            (UUIDsEqual(learningSettingRow!.Value, learningWorkflow.ID) ||
                learningSettingRow!.Value!.trim().toLowerCase() === DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME.toLowerCase()),
        `WF1: persisted global '${AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME}' row must point to '${DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME}' (got '${learningSettingRow?.Value}')`,
    );

    // 2b. Verify exact persisted RLS filter ID and entity permission write bindings protecting
    //     canon.%, agentlearning.%, AND inbox.% settings (Astra R3-M2 / Opus R3-H5 & H9).
    const rlsRes = await rv.RunView<Pick<MJRowLevelSecurityFilterEntity, 'ID' | 'Name' | 'FilterText'>>(
        {
            EntityName: 'MJ: Row Level Security Filters',
            Fields: ['ID', 'Name', 'FilterText'],
            ExtraFilter: `[ID] = '${EscapeSQLString(PROTECTED_SETTINGS_RLS_FILTER_ID)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(
        rlsRes.Success && (rlsRes.Results?.length ?? 0) === 1,
        `WF1 (Astra M2): exact protected Application Settings RLS filter '${PROTECTED_SETTINGS_RLS_FILTER_ID}' must exist`,
    );
    const rlsFilterText = (rlsRes.Results![0].FilterText ?? '').toLowerCase();
    for (const prefix of ['canon.%', 'agentlearning.%', 'inbox.%']) {
        Assert(
            rlsFilterText.includes(prefix),
            `WF1 (Astra M2 / Opus H9): RLS filter '${PROTECTED_SETTINGS_RLS_FILTER_ID}' must protect '${prefix}'`,
        );
    }

    const appSettingsEntity = ctx.Provider.EntityByName('MJ: Application Settings');
    Assert(Boolean(appSettingsEntity?.ID), 'WF1: MJ: Application Settings entity metadata must exist');
    const permRes = await rv.RunView<
        Pick<
            MJEntityPermissionEntity,
            'ID' | 'RoleName' | 'ReadRLSFilterID' | 'CreateRLSFilterID' | 'UpdateRLSFilterID' | 'DeleteRLSFilterID'
        >
    >(
        {
            EntityName: 'MJ: Entity Permissions',
            Fields: ['ID', 'RoleName', 'ReadRLSFilterID', 'CreateRLSFilterID', 'UpdateRLSFilterID', 'DeleteRLSFilterID'],
            ExtraFilter: `[EntityID] = '${EscapeSQLString(appSettingsEntity!.ID)}' AND [RoleName] IN ('Developer', 'Integration')`,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(permRes.Success, `WF1: failed querying MJ: Entity Permissions for Application Settings: ${permRes.ErrorMessage}`);
    const devPerm = (permRes.Results ?? []).find((p) => (p.RoleName ?? '').trim().toLowerCase() === 'developer');
    const intPerm = (permRes.Results ?? []).find((p) => (p.RoleName ?? '').trim().toLowerCase() === 'integration');
    Assert(Boolean(devPerm), 'WF1 (Astra M2): Developer EntityPermission on MJ: Application Settings must exist');
    Assert(Boolean(intPerm), 'WF1 (Astra M2): Integration EntityPermission on MJ: Application Settings must exist');
    AssertEqual(devPerm!.ReadRLSFilterID ?? null, null, 'WF1: Developer ReadRLSFilterID must remain unfiltered');
    Assert(
        Boolean(devPerm!.CreateRLSFilterID) && UUIDsEqual(devPerm!.CreateRLSFilterID, PROTECTED_SETTINGS_RLS_FILTER_ID),
        'WF1: Developer CreateRLSFilterID must bind exact protected settings RLS filter',
    );
    Assert(
        Boolean(devPerm!.UpdateRLSFilterID) && UUIDsEqual(devPerm!.UpdateRLSFilterID, PROTECTED_SETTINGS_RLS_FILTER_ID),
        'WF1: Developer UpdateRLSFilterID must bind exact protected settings RLS filter',
    );
    AssertEqual(intPerm!.ReadRLSFilterID ?? null, null, 'WF1: Integration ReadRLSFilterID must remain unfiltered');
    Assert(
        Boolean(intPerm!.CreateRLSFilterID) && UUIDsEqual(intPerm!.CreateRLSFilterID, PROTECTED_SETTINGS_RLS_FILTER_ID),
        'WF1: Integration CreateRLSFilterID must bind exact protected settings RLS filter',
    );
    Assert(
        Boolean(intPerm!.UpdateRLSFilterID) && UUIDsEqual(intPerm!.UpdateRLSFilterID, PROTECTED_SETTINGS_RLS_FILTER_ID),
        'WF1: Integration UpdateRLSFilterID must bind exact protected settings RLS filter',
    );
    Assert(
        Boolean(intPerm!.DeleteRLSFilterID) && UUIDsEqual(intPerm!.DeleteRLSFilterID, PROTECTED_SETTINGS_RLS_FILTER_ID),
        'WF1: Integration DeleteRLSFilterID must bind exact protected settings RLS filter',
    );

    // 2c. Verify Tier 2 Fast Decision prompt ('Default Decision') is seeded and Active for Pilot 1.
    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
    const defaultDecisionPrompt = (AIEngine.Instance.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === 'default decision',
    );
    Assert(
        Boolean(defaultDecisionPrompt && defaultDecisionPrompt.Status === 'Active'),
        "WF1: 'Default Decision' prompt must be seeded and Active for Pilot 1 Tier 2 Fast Decision Triage",
    );

    const settingsEngine = ApplicationSettingEngine.GetProviderInstance(
        ctx.Provider,
        ApplicationSettingEngine,
    ) as ApplicationSettingEngine;
    await settingsEngine.Config(true, ctx.User, ctx.Provider);
    const canonConfig = await ResolveCanonContextConfig(ctx.User, ctx.Provider);
    AssertEqual(canonConfig.DreamingEnabled, true, 'WF1: resolved canon.learning.dreamingEnabled must be true');
    AssertEqual(canonConfig.MaxDreamCycleCostUSD, 1.0, 'WF1: resolved canon.learning.maxDreamCycleCostUSD must be 1.0');

    // 3. Verify all 6 C1 actions + all 7 C2 actions are Active and enforce LogValue:false on Simple Object params.
    await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
    for (const actionName of [...INBOX_TRIAGE_ACTION_NAMES, ...LEARNING_CYCLE_ALL_ACTION_NAMES]) {
        const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === actionName);
        Assert(Boolean(action), `WF1: Action '${actionName}' must be seeded`);
        AssertEqual(action!.Status, 'Active', `WF1: Action '${actionName}' must be Active`);
        for (const p of action!.Params ?? []) {
            if (p.ValueType === 'Simple Object') {
                AssertEqual(
                    p.LogValue,
                    false,
                    `WF1: Simple Object param '${actionName}.${p.Name}' must enforce LogValue=false`,
                );
            }
        }
    }

    // 4. Verify the C2 unified Scheduled Job ships Active, staggered at 04:07 UTC, MaxRuntimeMinutes=60,
    //    and binds ALL 7 expected parameter IDs & values targeting Run Agent Learning Cycle (Astra L1).
    const jobRes = await rv.RunView<
        Pick<MJScheduledJobEntity, 'ID' | 'Name' | 'Status' | 'CronExpression' | 'MaxRuntimeMinutes' | 'Configuration'>
    >(
        {
            EntityName: 'MJ: Scheduled Jobs',
            Fields: ['ID', 'Name', 'Status', 'CronExpression', 'MaxRuntimeMinutes', 'Configuration'],
            ExtraFilter: `[Name] = '${EscapeSQLString(DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        ctx.User,
    );
    Assert(jobRes.Success && (jobRes.Results?.length ?? 0) === 1, 'WF1: C2 scheduled job must be seeded');
    const job = jobRes.Results![0];
    AssertEqual(job.Status, 'Active', 'WF1: C2 scheduled job must ship Active (Smart ON with $0 guards)');
    AssertEqual(job.CronExpression, '0 7 4 * * *', 'WF1: C2 scheduled job must run at 04:07 UTC staggered from MM cron');
    AssertEqual(job.MaxRuntimeMinutes, 60, 'WF1: C2 scheduled job must configure MaxRuntimeMinutes=60');
    const parsedConfig = SafeJSONParse<{
        ActionID?: string;
        Params?: Array<{ ActionParamID?: string; ValueType?: string; Value?: string }>;
    }>(job.Configuration ?? '{}');
    const orchAction = ActionEngineServer.Instance.Actions.find(
        (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle,
    );
    Assert(
        Boolean(parsedConfig?.ActionID) && UUIDsEqual(parsedConfig!.ActionID, orchAction!.ID),
        'WF1: C2 scheduled job must target Run Agent Learning Cycle action',
    );
    // Astra R3-H1 / Opus R3-H5: Match the exact 7 shipped static parameter bindings (DryRun='false', not NotifyStewards).
    const expectedJobParams: Record<string, string> = {
        TriggerSource: 'Scheduled',
        DryRun: 'false',
        RunMemoryConsolidation: 'true',
        RunDreaming: 'true',
        RunAIReview: 'true',
        RunProvisionalExpiry: 'true',
        AutoPromote: 'true',
    };
    const jobParams = parsedConfig?.Params ?? [];
    AssertEqual(jobParams.length, Object.keys(expectedJobParams).length, 'WF1: C2 scheduled job param count');
    const jobParamByActionParamId = new UUIDMap<{ ActionParamID?: string; ValueType?: string; Value?: string }>();
    for (const jp of jobParams) {
        Assert(Boolean(jp.ActionParamID), 'WF1: every C2 scheduled job param binding must specify ActionParamID');
        Assert(!jobParamByActionParamId.Has(jp.ActionParamID!), `WF1: duplicate ActionParamID '${jp.ActionParamID}' in C2 scheduled job`);
        AssertEqual(jp.ValueType, 'Static', `WF1: C2 scheduled job param '${jp.ActionParamID}' must use ValueType='Static'`);
        jobParamByActionParamId.Set(jp.ActionParamID!, jp);
    }
    const orchActionParamByName = new Map(
        ActionEngineServer.Instance.ActionParams
            .filter((p) => UUIDsEqual(p.ActionID, orchAction!.ID))
            .map((p) => [p.Name, p]),
    );
    for (const [paramName, expectedVal] of Object.entries(expectedJobParams)) {
        const paramMeta = orchActionParamByName.get(paramName);
        Assert(Boolean(paramMeta?.ID), `WF1: Run Agent Learning Cycle must define param '${paramName}'`);
        const bound = jobParamByActionParamId.Get(paramMeta!.ID);
        Assert(Boolean(bound), `WF1: C2 scheduled job must bind '${paramName}'`);
        AssertEqual(
            String(bound!.Value ?? '').trim(),
            expectedVal,
            `WF1: C2 scheduled job param '${paramName}' value`,
        );
    }
    // Separately verify NotifyStewards defaults to 'true' on Run Agent Learning Cycle metadata.
    const notifyParamMeta = orchActionParamByName.get('NotifyStewards');
    Assert(Boolean(notifyParamMeta?.ID), 'WF1: Run Agent Learning Cycle must define NotifyStewards param');
    AssertEqual(
        String(notifyParamMeta!.DefaultValue ?? '').trim().toLowerCase(),
        'true',
        'WF1: Run Agent Learning Cycle NotifyStewards default value must be "true"',
    );
}

async function runWF2ConfiguredWorkflowResolver(ctx: IntegrationCheckContext): Promise<void> {
    await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);

    // 1. Default global setting resolution
    const defaultRes = await ResolveAgentLearningCycleWorkflow(ctx.Provider, ctx.User);
    AssertEqual(defaultRes.Found, true, 'WF2: default AgentLearning.CycleWorkflow must resolve');
    AssertEqual(defaultRes.Agent?.Name, DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME, 'WF2: resolved agent name');

    // 2. Explicit UUID override
    const byUuid = await ResolveAgentLearningCycleWorkflow(ctx.Provider, ctx.User, {
        ExplicitSettingValue: defaultRes.Agent!.ID,
    });
    AssertEqual(byUuid.Found, true, 'WF2: UUID override must resolve');
    AssertEqual(byUuid.Source, 'application-setting-id', 'WF2: UUID override source');

    // 3. Explicit Name override (pointing to C1 Inbox workflow to prove cross-workflow name lookup)
    const byName = await ResolveConfiguredWorkflow({
        Provider: ctx.Provider,
        ContextUser: ctx.User,
        SettingName: INBOX_TRIAGE_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: INBOX_TRIAGE_WORKFLOW_NAME,
        ExplicitSettingValue: INBOX_TRIAGE_WORKFLOW_NAME,
    });
    AssertEqual(byName.Found, true, 'WF2: Name override must resolve Inbox workflow');
    AssertEqual(byName.Source, 'application-setting-name', 'WF2: Name override source');

    // 4. Explicit disable opt-out
    const disabled = await ResolveAgentLearningCycleWorkflow(ctx.Provider, ctx.User, {
        ExplicitSettingValue: 'disabled',
    });
    AssertEqual(disabled.Found, false, 'WF2: disabled setting must not resolve an agent');
    AssertEqual(disabled.DisabledBySetting, true, 'WF2: DisabledBySetting must be true');
    AssertEqual(disabled.IsMisconfigured, false, 'WF2: explicit disable is NOT misconfigured');

    // 5. Misconfigured setting fails loudly — never falls back silently!
    const missing = await ResolveAgentLearningCycleWorkflow(ctx.Provider, ctx.User, {
        ExplicitSettingValue: '00000000-0000-4000-8000-999999999999',
    });
    AssertEqual(missing.Found, false, 'WF2: nonexistent UUID must not resolve');
    AssertEqual(missing.IsMisconfigured, true, 'WF2: nonexistent UUID must flag IsMisconfigured=true');

    // 6. M4: Active non-Flow agent fails loudly with CONFIGURED_WORKFLOW_WRONG_TYPE before AgentRunner.
    const nonFlowAgent = (AIEngine.Instance.Agents ?? []).find(
        (a) => (a.Status ?? '').toLowerCase() === 'active' && (a.Type ?? '').toLowerCase() !== 'flow',
    );
    Assert(Boolean(nonFlowAgent), 'WF2: expected at least one active non-Flow agent in seeded metadata');
    const wrongType = await ResolveAgentLearningCycleWorkflow(ctx.Provider, ctx.User, {
        ExplicitSettingValue: nonFlowAgent!.ID,
    });
    AssertEqual(wrongType.Found, false, 'WF2 (M4): non-Flow agent must not satisfy Flow workflow resolution');
    AssertEqual(wrongType.IsMisconfigured, true, 'WF2 (M4): non-Flow agent must flag IsMisconfigured=true');
    AssertEqual(
        wrongType.ErrorCode,
        'CONFIGURED_WORKFLOW_WRONG_TYPE',
        'WF2 (M4): non-Flow agent must return CONFIGURED_WORKFLOW_WRONG_TYPE',
    );

    // 7. Opus R4-M15: Prove live-DB MJ: Application Settings row lookup (WITHOUT ExplicitSettingValue!)
    //    by seeding a temporary Active Flow workflow + temporary MJ: Application Settings row pointing
    //    to its UUID, resolving from DB, and deleting both with checked Delete() in finally.
    const suffix = randomUUID().slice(0, 8);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;
    try {
        const flowType = (AIEngine.Instance.AgentTypes ?? []).find(
            (t) => (t.Name ?? '').trim().toLowerCase() === 'flow',
        );
        Assert(Boolean(flowType?.ID), 'WF2: Flow agent type must exist in AIEngine');

        const tempFlow = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        tempFlow.NewRecord();
        tempFlow.Name = `ICF: WF2 Custom Resolution Flow ${suffix}`;
        tempFlow.Description = 'Disposable Flow workflow verifying live DB MJ: Application Settings resolution';
        tempFlow.TypeID = flowType!.ID;
        tempFlow.Status = 'Active';
        Assert(await tempFlow.Save(), `WF2: failed creating disposable Flow agent: ${tempFlow.LatestResult?.CompleteMessage}`);
        const tempFlowId = tempFlow.ID;
        tracker.Cleanups.push(async () => {
            await deleteEntityRecordChecked(ctx, 'MJ: AI Agents', tempFlowId, 'WF2 disposable Flow agent');
            await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });

        const tempSettingName = `IT251.CustomWorkflow.${suffix}`;
        const tempSetting = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', ctx.User);
        tempSetting.NewRecord();
        tempSetting.ApplicationID = null;
        tempSetting.Name = tempSettingName;
        tempSetting.Value = tempFlowId;
        tempSetting.Comments = 'Disposable IT251 WF2 DB setting test row';
        Assert(
            await tempSetting.Save(),
            `WF2: failed creating disposable MJ: Application Settings row: ${tempSetting.LatestResult?.CompleteMessage}`,
        );
        const tempSettingId = tempSetting.ID;
        tracker.Cleanups.push(async () => {
            await deleteEntityRecordChecked(ctx, 'MJ: Application Settings', tempSettingId, 'WF2 disposable setting');
            await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });

        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        await ApplicationSettingEngine.Instance.Config(true, ctx.User, ctx.Provider);

        const fromDb = await ResolveConfiguredWorkflow({
            Provider: ctx.Provider,
            ContextUser: ctx.User,
            SettingName: tempSettingName,
            DefaultWorkflowName: DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
            RequiredAgentTypeName: 'Flow',
        });
        AssertEqual(fromDb.Found, true, 'WF2 (Opus M15): live DB setting must resolve disposable Flow workflow');
        AssertEqual(fromDb.Source, 'application-setting-id', 'WF2 (Opus M15): live DB setting source must be application-setting-id');
        Assert(
            Boolean(fromDb.Agent?.ID) && UUIDsEqual(fromDb.Agent!.ID, tempFlowId),
            'WF2 (Opus M15): live DB setting must resolve the exact disposable Flow agent UUID',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF2`, ctx, tracker, failed);
    }
}

async function deleteEntityRecordChecked(
    ctx: IntegrationCheckContext,
    entityName: string,
    recordId: string,
    label: string,
): Promise<void> {
    // Astra R4-M12 / Opus R4-M11: Distinguish already-absent rows from failed loads, assert Delete()
    // boolean return value, and verify post-delete absence via RunView!
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existsBefore = await rv.RunView(
        {
            EntityName: entityName,
            ExtraFilter: `[ID] = '${EscapeSQLString(recordId)}'`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(
        existsBefore.Success,
        `IT251 cleanup (${label}): failed checking existence of '${entityName}' (${recordId}): ${existsBefore.ErrorMessage}`,
    );
    if ((existsBefore.TotalRowCount ?? 0) === 0) {
        return;
    }
    const entity = await ctx.Provider.GetEntityObject(entityName, ctx.User);
    const loaded = await entity.InnerLoad(CompositeKey.FromID(recordId)); // first-pk-ok: single-PK ID cleanup helper
    Assert(
        loaded,
        `IT251 cleanup (${label}): row '${recordId}' exists in '${entityName}' but InnerLoad() returned false`,
    );
    const deleted = await entity.Delete();
    Assert(
        deleted,
        `IT251 cleanup (${label}): Delete() returned false on '${entityName}' (${recordId}): ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
    const existsAfter = await rv.RunView(
        {
            EntityName: entityName,
            ExtraFilter: `[ID] = '${EscapeSQLString(recordId)}'`,
            ResultType: 'count_only',
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(
        existsAfter.Success && (existsAfter.TotalRowCount ?? 0) === 0,
        `IT251 cleanup (${label}): row '${recordId}' still exists in '${entityName}' after Delete()`,
    );
}

async function countEntityRowsWithFilter(
    ctx: IntegrationCheckContext,
    entityName: string,
    extraFilter: string,
): Promise<number> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView(
        { EntityName: entityName, ExtraFilter: extraFilter, ResultType: 'count_only', BypassCache: true },
        ctx.User,
    );
    Assert(res.Success, `Failed counting rows for '${entityName}' (${extraFilter}): ${res.ErrorMessage}`);
    return res.TotalRowCount ?? 0;
}

async function deleteEntityRowsMatchingFilterChecked(
    ctx: IntegrationCheckContext,
    entityName: string,
    extraFilter: string,
    label: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<{ ID: string }>(
        {
            EntityName: entityName,
            Fields: ['ID'],
            ExtraFilter: extraFilter,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(res.Success, `IT251 cleanup (${label}): failed querying '${entityName}': ${res.ErrorMessage}`);
    for (const row of res.Results ?? []) {
        await DeleteRecordChangesForEntityRecord(ctx, entityName, row.ID);
        await deleteEntityRecordChecked(ctx, entityName, row.ID, `${label} (${row.ID})`);
    }
    const remaining = await countEntityRowsWithFilter(ctx, entityName, extraFilter);
    AssertEqual(remaining, 0, `IT251 cleanup (${label}): expected 0 remaining rows in '${entityName}' after delete`);
}

async function createDisposableTestPrincipal(
    ctx: IntegrationCheckContext,
    tracker: Wave5TeardownTracker,
    opts: {
        readonly tag: string;
        readonly type: 'User' | 'Owner';
        readonly roleNames: readonly string[];
    },
): Promise<UserInfo> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userRec.NewRecord();
    userRec.Name = `it251-${opts.tag}`;
    userRec.FirstName = 'ICF';
    userRec.LastName = opts.tag.slice(0, 40);
    userRec.Email = `it251-${opts.tag.toLowerCase()}@cheese-federation.invalid`;
    userRec.Type = opts.type;
    userRec.IsActive = true;
    Assert(await userRec.Save(), `IT251: failed creating disposable principal '${userRec.Name}': ${userRec.LatestResult?.CompleteMessage}`);
    const userId = userRec.ID;
    tracker.Cleanups.push(async () => {
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserNotification')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userId)}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userId)}'`,
        );
        await DeleteRecordChangesForUser(ctx, userId);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userId);
        await deleteEntityRecordChecked(ctx, 'MJ: Users', userId, `disposable user ${userRec.Name}`);
    });

    const userRoles: UserRoleInfo[] = [];
    for (const roleName of opts.roleNames) {
        const role = (ctx.Provider.Roles ?? []).find((r) => r.Name?.trim().toLowerCase() === roleName.toLowerCase());
        Assert(role != null, `IT251: seeded role '${roleName}' not found in provider metadata`);
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        ur.NewRecord();
        ur.UserID = userId;
        ur.RoleID = role!.ID;
        Assert(await ur.Save(), `IT251: failed assigning role '${roleName}' to '${userRec.Name}': ${ur.LatestResult?.CompleteMessage}`);
        const urId = ur.ID;
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', urId);
            await deleteEntityRecordChecked(ctx, 'MJ: User Roles', urId, `disposable user role ${roleName}`);
        });
        userRoles.push(new UserRoleInfo({ UserID: userId, RoleID: role!.ID, Role: roleName }));
    }

    return new UserInfo(ctx.Provider, {
        ID: userId,
        Name: userRec.Name,
        Email: userRec.Email,
        FirstName: userRec.FirstName,
        LastName: userRec.LastName,
        Type: opts.type,
        IsActive: true,
        UserRoles: userRoles,
    });
}

async function cleanupWorkflowRunsAndLogsForDisposablePrincipals(
    ctx: IntegrationCheckContext,
    disposableUserIds: readonly string[],
    explicitRunIds: readonly string[],
    explicitLogIds: readonly string[],
): Promise<void> {
    // Astra R3-C2 / Opus R3-M2: ONLY delete runs/logs positively owned by our freshly created
    // disposable test principals or explicitly returned IDs — NEVER touch ctx.User's history!
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const runIdSet = new UUIDSet(explicitRunIds);
    const logIdSet = new UUIDSet(explicitLogIds);

    if (disposableUserIds.length > 0) {
        const userListSql = disposableUserIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const [runsRes, logsRes] = await Promise.all([
            rv.RunView<Pick<MJAIAgentRunEntity, 'ID'>>(
                {
                    EntityName: 'MJ: AI Agent Runs',
                    Fields: ['ID'],
                    ExtraFilter: `[UserID] IN (${userListSql})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                ctx.User,
            ),
            rv.RunView<Pick<MJActionExecutionLogEntity, 'ID'>>(
                {
                    EntityName: 'MJ: Action Execution Logs',
                    Fields: ['ID'],
                    ExtraFilter: `[UserID] IN (${userListSql})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                ctx.User,
            ),
        ]);
        Assert(runsRes.Success, `IT251 teardown: failed querying disposable principal runs: ${runsRes.ErrorMessage}`);
        Assert(logsRes.Success, `IT251 teardown: failed querying disposable principal action logs: ${logsRes.ErrorMessage}`);
        for (const r of runsRes.Results ?? []) {
            runIdSet.Add(r.ID);
        }
        for (const l of logsRes.Results ?? []) {
            logIdSet.Add(l.ID);
        }
    }

    for (const runId of runIdSet) {
        const escaped = EscapeSQLString(runId);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AIAgentRunStep')} WHERE ${QuoteIdent(ctx, 'AgentRunID')} = '${escaped}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'ID')} = '${escaped}'`,
        );
    }
    for (const logId of logIdSet) {
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(logId)}'`,
        );
    }
}

async function runWF3RealDryRunExecution(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        const orchAction = ActionEngineServer.Instance.Actions.find(
            (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle,
        );
        Assert(Boolean(orchAction), 'WF3: Run Agent Learning Cycle action must exist');

        // Astra R4-H9 / Opus R4-M11: Create a dedicated disposable idle agent (0 notes, 0 runs) and
        // pin WF3 to it via AgentID so deterministic WF3 is 100% insulated from existing deployment
        // agents and guaranteed $0.00 even when live LLM API keys are configured in the environment!
        const wf3IdleAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        wf3IdleAgent.NewRecord();
        wf3IdleAgent.Name = `ICF: WF3 Idle DryRun Agent ${suffix}`;
        wf3IdleAgent.Description = 'Disposable zero-note/zero-run agent insulating IT251 WF3 from live deployment data';
        wf3IdleAgent.TypeID = lookups.AgentTypeID;
        wf3IdleAgent.Status = 'Active';
        Assert(
            await wf3IdleAgent.Save(),
            `WF3: failed creating disposable idle agent: ${wf3IdleAgent.LatestResult?.CompleteMessage}`,
        );
        const wf3AgentId = wf3IdleAgent.ID;
        tracker.Cleanups.push(async () => {
            await deleteEntityRowsMatchingFilterChecked(
                ctx,
                'MJ: AI Agent Learning Cycles',
                `[AgentID] = '${EscapeSQLString(wf3AgentId)}'`,
                'WF3 disposable agent learning cycles',
            );
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agents', wf3AgentId);
            await deleteEntityRecordChecked(ctx, 'MJ: AI Agents', wf3AgentId, 'WF3 disposable idle agent');
            await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });
        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);

        // Astra R3-C2 / Opus R3-M2: Run WF3 under a dedicated disposable Developer+Integration principal
        // (Type='User' so teardown never trips MJUserEntityServer's last-non-system-Owner delete guard
        // on clean-room CI databases where only the System Owner exists).
        const wf3Owner = await createDisposableTestPrincipal(ctx, tracker, {
            tag: `wf3-owner-${suffix}`,
            type: 'User',
            roleNames: ['Developer', 'Integration', 'UI'],
        });
        const explicitLogIds: string[] = [];
        tracker.Cleanups.push(async () => {
            await cleanupWorkflowRunsAndLogsForDisposablePrincipals(ctx, [wf3Owner.ID], [], explicitLogIds);
        });

        // Astra R5-M8: Scope DryRun mutation assertions strictly to the isolated disposable agent
        // and disposable principal — never assert DB-wide row counts that break under concurrent tests!
        const wf3AgentFilter = `[AgentID] = '${EscapeSQLString(wf3AgentId)}'`;
        const wf3OwnerFilter = `[UserID] = '${EscapeSQLString(wf3Owner.ID)}'`;
        const [cyclesBefore, proposalsBefore, notesBefore] = await Promise.all([
            countEntityRowsWithFilter(ctx, 'MJ: AI Agent Learning Cycles', wf3AgentFilter),
            countEntityRowsWithFilter(ctx, 'MJ: AI Agent Learning Cycle Proposals', wf3OwnerFilter),
            countEntityRowsWithFilter(ctx, 'MJ: AI Agent Notes', wf3AgentFilter),
        ]);

        // Opus R3-L10 + Astra R4-H9: Exercise Dreaming DryRun=true targeting the disposable idle agent
        // WITHOUT forcing MaxCostUSD=0 so DryRun itself proves zero mutations & $0.00 spend!
        const runParams: ActionParam[] = [
            Object.assign(new ActionParam(), { Name: 'TriggerSource', Type: 'Input', Value: 'OnDemand' }),
            Object.assign(new ActionParam(), { Name: 'AgentID', Type: 'Input', Value: wf3AgentId }),
            Object.assign(new ActionParam(), { Name: 'DryRun', Type: 'Input', Value: true }),
            Object.assign(new ActionParam(), { Name: 'RunMemoryConsolidation', Type: 'Input', Value: true }),
            Object.assign(new ActionParam(), { Name: 'RunDreaming', Type: 'Input', Value: true }),
            Object.assign(new ActionParam(), { Name: 'RunAIReview', Type: 'Input', Value: true }),
            Object.assign(new ActionParam(), { Name: 'RunProvisionalExpiry', Type: 'Input', Value: true }),
        ];

        const res = await ActionEngineServer.Instance.RunAction({
            Action: orchAction!,
            ContextUser: wf3Owner,
            Provider: ctx.Provider,
            Filters: [],
            Params: runParams,
        });

        AssertEqual(res.Success, true, `WF3: DryRun workflow execution must succeed (got: ${res.Message})`);
        const executedViaWorkflow = runParams.find((p) => p.Name === 'ExecutedViaWorkflow')?.Value;
        const workflowName = runParams.find((p) => p.Name === 'WorkflowAgentName')?.Value;
        const memoryExecuted = runParams.find((p) => p.Name === 'MemoryExecuted')?.Value;
        const totalCostUSD = runParams.find((p) => p.Name === 'TotalCostUSD')?.Value;
        AssertEqual(executedViaWorkflow, true, 'WF3: must execute through real Flow AgentRunner');
        AssertEqual(workflowName, DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME, 'WF3: workflow name');
        AssertEqual(memoryExecuted, false, 'WF3: DryRun must suppress Memory Manager writes');
        AssertEqual(Number(totalCostUSD ?? 0), 0, 'WF3: DryRun workflow must spend $0.00');

        // M10 / R2-M9: Await deterministic LogEntryPersisted promise, fetch the EXACT log row by ID,
        // and unconditionally assert CycleSummary redaction in ResultParams (NOT Params!).
        if (res.LogEntryPersisted) {
            await res.LogEntryPersisted;
        }
        Assert(Boolean(res.LogEntry?.ID), 'WF3: ActionEngineServer must produce a persisted LogEntry.ID');
        explicitLogIds.push(res.LogEntry!.ID);

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const logRes = await rv.RunView<Pick<MJActionExecutionLogEntity, 'ID' | 'ResultParams'>>(
            {
                EntityName: 'MJ: Action Execution Logs',
                Fields: ['ID', 'ResultParams'],
                ExtraFilter: `[ID] = '${EscapeSQLString(res.LogEntry!.ID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(logRes.Success && (logRes.Results?.length ?? 0) === 1, 'WF3: exact ActionExecutionLog row must exist');
        const resultParams = SafeJSONParse<Array<Record<string, unknown>>>(logRes.Results![0].ResultParams ?? '[]');
        Assert(Array.isArray(resultParams), 'WF3: ResultParams must parse as a JSON array');
        const cycleSummaryEntry = resultParams!.find((p) => p['Name'] === 'CycleSummary');
        Assert(Boolean(cycleSummaryEntry), 'WF3: CycleSummary output entry must appear in ResultParams');
        AssertEqual(cycleSummaryEntry!['Logged'], false, 'WF3: CycleSummary must be redacted via LogValue=false');
        AssertEqual(cycleSummaryEntry!['Value'], undefined, 'WF3: CycleSummary value must not be logged in ResultParams');

        // Verify zero durable domain mutations for the isolated disposable agent/principal.
        const [cyclesAfter, proposalsAfter, notesAfter] = await Promise.all([
            countEntityRowsWithFilter(ctx, 'MJ: AI Agent Learning Cycles', wf3AgentFilter),
            countEntityRowsWithFilter(ctx, 'MJ: AI Agent Learning Cycle Proposals', wf3OwnerFilter),
            countEntityRowsWithFilter(ctx, 'MJ: AI Agent Notes', wf3AgentFilter),
        ]);
        AssertEqual(cyclesAfter, cyclesBefore, 'WF3: DryRun must create 0 learning cycle rows for disposable agent');
        AssertEqual(proposalsAfter, proposalsBefore, 'WF3: DryRun must create 0 proposal rows for disposable principal');
        AssertEqual(notesAfter, notesBefore, 'WF3: DryRun must create 0 agent note rows for disposable agent');
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF3`, ctx, tracker, failed);
    }
}

async function runWF4SecurityAndGovernanceEnforcement(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        const orchAction = ActionEngineServer.Instance.Actions.find(
            (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle,
        );
        Assert(Boolean(orchAction), 'WF4: Run Agent Learning Cycle action must exist');
        const wfAgent = (AIEngine.Instance.Agents ?? []).find(
            (a) => a.Name === DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
        );
        Assert(Boolean(wfAgent), 'WF4: Agent Learning: Canon Cycle Workflow agent must exist');

        // Dedicated disposable principals so teardown NEVER touches ctx.User's history (Astra R3-C2 / Opus R3-M2).
        const restrictedUser = await CreateWave5User(ctx, lookups.UIRoleID, 'UI', 'wf4_restricted', suffix, tracker);
        const devUser = await createDisposableTestPrincipal(ctx, tracker, {
            tag: `wf4-dev-${suffix}`,
            type: 'User',
            roleNames: ['Developer'],
        });
        const integrationUser = await createDisposableTestPrincipal(ctx, tracker, {
            tag: `wf4-int-${suffix}`,
            type: 'User',
            roleNames: ['Integration'],
        });
        const wf4Owner = await createDisposableTestPrincipal(ctx, tracker, {
            tag: `wf4-owner-${suffix}`,
            type: 'User',
            roleNames: ['Developer', 'Integration', 'UI'],
        });
        const trackedLogIds: string[] = [];
        const trackedRunIds: string[] = [];
        const rv = RunView.FromMetadataProvider(ctx.Provider);

        tracker.Cleanups.push(async () => {
            await cleanupWorkflowRunsAndLogsForDisposablePrincipals(
                ctx,
                [restrictedUser.ID, devUser.ID, integrationUser.ID, wf4Owner.ID],
                trackedRunIds,
                trackedLogIds,
            );
        });

        // 0. Astra R3-M2 / Opus R3-H5 & H9: Verify true RLS role-operation matrix on MJ: Application Settings:
        //    - UI user CAN read AgentLearning.CycleWorkflow & Inbox.TriageWorkflow (reads preserved)
        //    - Developer & Integration users are REFUSED writes on BOTH agentlearning.% AND inbox.%
        //    - Developer CAN create a disposable unrelated control setting
        const uiReadRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'ID' | 'Name'>>(
            {
                EntityName: 'MJ: Application Settings',
                Fields: ['ID', 'Name'],
                ExtraFilter: `[Name] IN ('${EscapeSQLString(AGENT_LEARNING_CYCLE_WORKFLOW_SETTING_NAME)}', '${EscapeSQLString(INBOX_TRIAGE_WORKFLOW_SETTING_NAME)}')`,
                ResultType: 'simple',
                BypassCache: true,
            },
            restrictedUser,
        );
        Assert(uiReadRes.Success, `WF4: UI read of application settings failed unexpectedly: ${uiReadRes.ErrorMessage}`);
        Assert(
            (uiReadRes.Results?.length ?? 0) >= 2,
            'WF4 (Opus H5): UI role read access on workflow application settings must remain preserved',
        );

        const tryCreateSetting = async (actor: UserInfo, name: string): Promise<{ ok: boolean; error: string }> => {
            const rec = await ctx.Provider.GetEntityObject<MJApplicationSettingEntity>('MJ: Application Settings', actor);
            rec.NewRecord();
            rec.ApplicationID = null;
            rec.Name = name;
            rec.Value = 'synthetic-icf-rls-probe';
            rec.Comments = '(it250-wf4-probe — safe to delete)';
            try {
                const saved = await rec.Save();
                if (saved) {
                    const savedId = rec.ID;
                    tracker.Cleanups.push(async () => {
                        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Application Settings', savedId);
                        await ExecDialectSQL(
                            ctx,
                            `DELETE FROM ${QuoteTable(ctx, 'ApplicationSetting')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(savedId)}'`,
                        );
                    });
                    return { ok: true, error: '' };
                }
                return { ok: false, error: rec.LatestResult?.CompleteMessage ?? '' };
            } catch (err: unknown) {
                return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
        };

        for (const [roleLabel, actor] of [
            ['Developer', devUser],
            ['Integration', integrationUser],
        ] as const) {
            for (const protectedName of [`agentlearning.wf4_probe_${suffix}`, `inbox.wf4_probe_${suffix}`]) {
                const attempt = await tryCreateSetting(actor, protectedName);
                Assert(!attempt.ok, `WF4 (Opus H5/H9): ${roleLabel} MUST be refused creating '${protectedName}'`);
                Assert(
                    RLS_DENIED_PATTERN.test(attempt.error),
                    `WF4 (Opus H5/H9): ${roleLabel} refusal on '${protectedName}' must cite RLS/permission denial (got: ${attempt.error})`,
                );
            }
        }
        const devControlAttempt = await tryCreateSetting(devUser, `icf.wf4_control_${suffix}`);
        Assert(
            devControlAttempt.ok,
            `WF4 (Astra M2): Developer must still be allowed to create unrelated non-protected settings (got: ${devControlAttempt.error})`,
        );

        // 1. Cross-user UserID refused for non-Owner/non-Admin before any stage runs
        const crossUserRes = await ActionEngineServer.Instance.RunAction({
            Action: orchAction!,
            ContextUser: restrictedUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'UserID', Type: 'Input', Value: wf4Owner.ID }),
                Object.assign(new ActionParam(), { Name: 'DryRun', Type: 'Input', Value: true }),
            ],
        });
        if (crossUserRes.LogEntryPersisted) await crossUserRes.LogEntryPersisted;
        if (crossUserRes.LogEntry?.ID) trackedLogIds.push(crossUserRes.LogEntry.ID);
        AssertEqual(crossUserRes.Success, false, 'WF4: cross-user UserID must be refused for UI user');
        AssertEqual(crossUserRes.Result?.ResultCode, 'ACCESS_DENIED', 'WF4: cross-user must return ACCESS_DENIED');

        // 2. Missing CanCreate on MJ: AI Agent Learning Cycles refused fail-closed at Step 1
        //    AND persisted MJ: AI Agent Runs row MUST exist and reconcile to Status='Failed' (M10 / R2-M9)!
        const noCreateRes = await ActionEngineServer.Instance.RunAction({
            Action: orchAction!,
            ContextUser: restrictedUser,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false }),
                Object.assign(new ActionParam(), { Name: 'RunDreaming', Type: 'Input', Value: true }),
                Object.assign(new ActionParam(), { Name: 'AgentName', Type: 'Input', Value: 'Sage' }),
            ],
        });
        if (noCreateRes.LogEntryPersisted) await noCreateRes.LogEntryPersisted;
        if (noCreateRes.LogEntry?.ID) trackedLogIds.push(noCreateRes.LogEntry.ID);
        AssertEqual(noCreateRes.Success, false, 'WF4: UI user lacking CanCreate must fail closed on dreaming');
        AssertEqual(noCreateRes.Result?.ResultCode, 'ACCESS_DENIED', 'WF4: missing CanCreate must return ACCESS_DENIED');

        const runRes = await rv.RunView<Pick<MJAIAgentRunEntity, 'ID' | 'Status' | 'Success' | 'StartedAt'>>(
            {
                EntityName: 'MJ: AI Agent Runs',
                Fields: ['ID', 'Status', 'Success', 'StartedAt'],
                ExtraFilter: `[AgentID] = '${EscapeSQLString(wfAgent!.ID)}' AND [UserID] = '${EscapeSQLString(restrictedUser.ID)}'`,
                OrderBy: '[StartedAt] DESC',
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(runRes.Success, `WF4: failed querying MJ: AI Agent Runs: ${runRes.ErrorMessage}`);
        const blockedRun = runRes.Results?.[0];
        Assert(Boolean(blockedRun), 'WF4 (L5 / M10): blocked Flow AgentRun row must be found for restrictedUser');
        trackedRunIds.push(blockedRun!.ID);
        AssertEqual(blockedRun!.Status, 'Failed', 'WF4 (L5): blocked Flow AgentRun must reconcile to Failed');
        AssertEqual(blockedRun!.Success, false, 'WF4 (L5): blocked Flow AgentRun Success must be false');

        // 3. Astra R3-H2 / Opus R3-H5: Seed a REAL Failed proposal row cleanly without violating
        //    create-time server-only guards (create with defaults, then stamp Failed review state
        //    via dialect SQL), verify baseline, invoke RunCounterfactualReplay=true without ProposalID,
        //    and prove MISSING_PROPOSAL_ID leaves the persisted Failed review state untouched!
        const failedProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            'MJ: AI Agent Learning Cycle Proposals',
            wf4Owner,
        );
        failedProp.NewRecord();
        failedProp.UserID = wf4Owner.ID;
        failedProp.ProposalType = 'Create Note';
        failedProp.SamplerStrategy = 'Distant Note Pair';
        failedProp.Title = `ICF Pre-Reset Guard Proposal ${suffix}`;
        failedProp.Claim = `ICF aging claim ${suffix}`;
        failedProp.Rationale = 'Synthetic WF4 pre-reset guard fixture';
        failedProp.ProblemKey = `icf:wf4-prereset:${suffix}`;
        failedProp.ClaimHash = `wf4-prereset-hash-${suffix}`.padEnd(64, '0').slice(0, 64);
        failedProp.ProposedPayload = JSON.stringify({ note: 'Synthetic WF4 note', type: 'Context' });
        failedProp.Status = 'Draft';
        Assert(await failedProp.Save(), `WF4: failed creating proposal fixture: ${failedProp.LatestResult?.CompleteMessage}`);
        const failedPropId = failedProp.ID;
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agent Learning Cycle Proposals', failedPropId);
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(failedPropId)}'`,
            );
        });
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIAgentLearningCycleProposal')} ` +
                `SET ${QuoteIdent(ctx, 'Status')} = 'Awaiting Approval', ` +
                `${QuoteIdent(ctx, 'AIReviewState')} = 'Failed', ` +
                `${QuoteIdent(ctx, 'AIReviewAttemptCount')} = 3, ` +
                `${QuoteIdent(ctx, 'AIReviewLastError')} = 'Simulated prior review timeout' ` +
                `WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(failedPropId)}'`,
        );

        const baselineProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            'MJ: AI Agent Learning Cycle Proposals',
            ctx.User,
        );
        Assert(await baselineProp.Load(failedPropId), 'WF4: failed loading baseline Failed proposal fixture');
        AssertEqual(baselineProp.AIReviewState, 'Failed', 'WF4: baseline AIReviewState must be Failed');
        AssertEqual(baselineProp.AIReviewAttemptCount, 3, 'WF4: baseline AIReviewAttemptCount must be 3');

        const missingPropRes = await ActionEngineServer.Instance.RunAction({
            Action: orchAction!,
            ContextUser: wf4Owner,
            Provider: ctx.Provider,
            Filters: [],
            Params: [
                Object.assign(new ActionParam(), { Name: 'RunMemoryConsolidation', Type: 'Input', Value: false }),
                Object.assign(new ActionParam(), { Name: 'RunDreaming', Type: 'Input', Value: false }),
                Object.assign(new ActionParam(), { Name: 'RunCounterfactualReplay', Type: 'Input', Value: true }),
                Object.assign(new ActionParam(), {
                    Name: 'ResetProposalID',
                    Type: 'Input',
                    Value: failedPropId,
                }),
            ],
        });
        if (missingPropRes.LogEntryPersisted) await missingPropRes.LogEntryPersisted;
        if (missingPropRes.LogEntry?.ID) trackedLogIds.push(missingPropRes.LogEntry.ID);
        AssertEqual(missingPropRes.Success, false, 'WF4: replay without ProposalID must fail closed');
        AssertEqual(
            missingPropRes.Result?.ResultCode,
            'MISSING_PROPOSAL_ID',
            'WF4: replay without ProposalID must return MISSING_PROPOSAL_ID before attempting reset',
        );
        const reloadedProp = await ctx.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            'MJ: AI Agent Learning Cycle Proposals',
            ctx.User,
        );
        Assert(await reloadedProp.Load(failedPropId), 'WF4: failed reloading Failed proposal fixture');
        AssertEqual(reloadedProp.AIReviewState, 'Failed', 'WF4 (Astra H2/H9): ResetProposalID row must remain Failed');
        AssertEqual(reloadedProp.AIReviewAttemptCount, 3, 'WF4 (Astra H2/H9): ResetProposalID attempt count must remain 3');
        AssertEqual(
            reloadedProp.AIReviewLastError,
            'Simulated prior review timeout',
            'WF4 (Astra H2): ResetProposalID last error must remain untouched',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF4`, ctx, tracker, failed);
    }
}

async function runWF5DreamingNoOpAndD33Invariant(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const lookups = await ResolveWave5Lookups(ctx);
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        // Create an isolated throwaway agent with 0 notes and 0 failed runs (fictional ICF name).
        const testAgent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        testAgent.NewRecord();
        testAgent.Name = `ICF: Idle Cheese Policy Agent ${suffix}`;
        testAgent.Description = 'Throwaway integration test agent for WF5 $0 dreaming no-op verification';
        testAgent.TypeID = lookups.AgentTypeID;
        testAgent.Status = 'Active';
        Assert(await testAgent.Save(), `WF5: failed creating test agent: ${testAgent.LatestResult?.CompleteMessage}`);
        const agentId = testAgent.ID;
        const createdNoteIds: string[] = [];
        tracker.Cleanups.push(async () => {
            // Astra R5-M8: Checked entity deletes with post-delete absence verification for EVERY
            // fixture type — never raw unchecked SQL or silently skipped agent reloads!
            for (const nid of createdNoteIds) {
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agent Notes', nid);
                await deleteEntityRecordChecked(ctx, 'MJ: AI Agent Notes', nid, `WF5 note ${nid}`);
            }
            await deleteEntityRowsMatchingFilterChecked(
                ctx,
                'MJ: AI Agent Notes',
                `[AgentID] = '${EscapeSQLString(agentId)}'`,
                'WF5 remaining agent notes',
            );
            await deleteEntityRowsMatchingFilterChecked(
                ctx,
                'MJ: AI Agent Learning Cycles',
                `[AgentID] = '${EscapeSQLString(agentId)}'`,
                'WF5 agent learning cycles',
            );
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agents', agentId);
            await deleteEntityRecordChecked(ctx, 'MJ: AI Agents', agentId, 'WF5 throwaway test agent');
            await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        });

        const service = new CanonDreamingCycleService();

        // 1. D33 explicit duplicate model IDs MUST throw typed CanonGovernanceError('MODEL_SEPARATION_VIOLATION')
        //    even BEFORE $0 no-op guards!
        let d33Error: unknown = null;
        try {
            await service.RunCycle(
                {
                    AgentID: agentId,
                    ProposerModelID: lookups.ModelAID,
                    FalsifierModelID: lookups.ModelAID,
                },
                ctx.User,
                ctx.Provider,
            );
        } catch (err: unknown) {
            d33Error = err;
        }
        Assert(d33Error instanceof CanonGovernanceError, 'WF5: duplicate models must throw CanonGovernanceError');
        AssertEqual(
            (d33Error as CanonGovernanceError).Code,
            'MODEL_SEPARATION_VIOLATION',
            'WF5: duplicate models must carry MODEL_SEPARATION_VIOLATION code',
        );

        // 2. Smart-ON $0 no-op guard on idle agent (0 notes, 0 failed runs, or <2 credentialed models):
        //    must return Executed=false, typed SkippedCode, TotalCostUSD=0, LearningCycleID=null, and 0 cycle rows!
        const idleRes = await service.RunCycle(
            {
                AgentID: agentId,
                DryRun: false,
            },
            ctx.User,
            ctx.Provider,
        );
        AssertEqual(idleRes.Executed, false, 'WF5: idle agent dreaming must $0 no-op');
        AssertEqual(idleRes.TotalCostUSD, 0, 'WF5: idle agent dreaming spend must be $0.00');
        AssertEqual(idleRes.LearningCycleID, null, 'WF5: idle agent dreaming must not create a LearningCycle row');
        Assert(
            idleRes.SkippedCode === 'NO_ELIGIBLE_SAMPLES' || idleRes.SkippedCode === 'INSUFFICIENT_MODELS',
            `WF5: idle agent $0 skip must emit NO_ELIGIBLE_SAMPLES or INSUFFICIENT_MODELS (got code=${String(idleRes.SkippedCode)})`,
        );

        // 3. R2-H1 / Opus R3-L10: Persist a real MJ: AI Agent Notes row on the throwaway agent, reload
        //    from DB after a Comments-only save (bumping __mj_UpdatedAt without changing Type/Status/Note),
        //    and prove the dreaming content fingerprint stays identical while substantive Note edits change it!
        const realNote = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
        realNote.NewRecord();
        realNote.AgentID = agentId;
        realNote.Type = 'Preference';
        realNote.Status = 'Active';
        realNote.Note = `ICF Brie aging requires 28 days (${suffix}).`;
        realNote.IsAutoGenerated = true;
        Assert(await realNote.Save(), `WF5: failed creating real note fixture: ${realNote.LatestResult?.CompleteMessage}`);
        const noteId = realNote.ID;
        createdNoteIds.push(noteId);
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const loadPersistedNote = async () => {
            const res = await rv.RunView<
                Pick<MJAIAgentNoteEntity, 'ID' | 'Type' | 'Status' | 'Note' | 'SourceConversationID' | '__mj_UpdatedAt'>
            >(
                {
                    EntityName: 'MJ: AI Agent Notes',
                    Fields: ['ID', 'Type', 'Status', 'Note', 'SourceConversationID', '__mj_UpdatedAt'],
                    ExtraFilter: `[ID] = '${EscapeSQLString(noteId)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            );
            Assert(res.Success && (res.Results?.length ?? 0) === 1, 'WF5: failed reloading persisted note row');
            return res.Results![0];
        };

        const rowBase = await loadPersistedNote();
        const fpBase = ComputeDreamingSampleFingerprint([rowBase], []);
        realNote.Comments = 'Simulated Memory Manager score-decay maintenance save';
        Assert(await realNote.Save(), `WF5: failed re-saving real note fixture: ${realNote.LatestResult?.CompleteMessage}`);
        const rowAfterMetadataTouch = await loadPersistedNote();
        const fpAfterMetadataTouch = ComputeDreamingSampleFingerprint([rowAfterMetadataTouch], []);
        AssertEqual(fpAfterMetadataTouch, fpBase, 'WF5 (R2-H1): timestamp/metadata-only save must preserve fingerprint');

        realNote.Note = `ICF Brie aging requires 35 days (${suffix}).`;
        Assert(await realNote.Save(), `WF5: failed editing real note fixture: ${realNote.LatestResult?.CompleteMessage}`);
        const rowAfterContentEdit = await loadPersistedNote();
        const fpAfterContentEdit = ComputeDreamingSampleFingerprint([rowAfterContentEdit], []);
        Assert(fpAfterContentEdit !== fpBase, 'WF5 (R2-H1): substantive note change must change fingerprint');

        // 4. Opus R4-H2 & M15: Add a 2nd System/auto-generated note (same non-human author) and prove
        //    deterministically (even without live LLM keys!) that SampleDreamingCandidatesFromDatabase
        //    filters the System-authored note pair at $0 BEFORE any synthesizer call via D61 pre-screening!
        const secondSysNote = await ctx.Provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', ctx.User);
        secondSysNote.NewRecord();
        secondSysNote.AgentID = agentId;
        secondSysNote.Type = 'Context';
        secondSysNote.Status = 'Active';
        secondSysNote.Note = `ICF Camembert humidity target is 88% (${suffix}).`;
        secondSysNote.IsAutoGenerated = true;
        Assert(
            await secondSysNote.Save(),
            `WF5: failed creating second note fixture: ${secondSysNote.LatestResult?.CompleteMessage}`,
        );
        createdNoteIds.push(secondSysNote.ID);
        const sampledSysOnly = await SampleDreamingCandidatesFromDatabase({
            AgentID: agentId,
            MaxSamples: 5,
            MaxScanRows: 40,
            ScopedUserID: null,
            ScopedCompanyID: null,
            ContextUser: ctx.User,
            Provider: ctx.Provider,
        });
        AssertEqual(
            sampledSysOnly.Samples.length,
            0,
            'WF5 (Opus H2/M15): D61 pre-synthesis screening must filter single-author/system note pairs at $0 before synthesis',
        );

        const cycleRes = await rv.RunView<Pick<MJAIAgentLearningCycleEntity, 'ID'>>(
            {
                EntityName: 'MJ: AI Agent Learning Cycles',
                Fields: ['ID'],
                ExtraFilter: `[AgentID] = '${EscapeSQLString(agentId)}'`,
                ResultType: 'simple',
            },
            ctx.User,
        );
        Assert(cycleRes.Success, `WF5: failed querying learning cycles: ${cycleRes.ErrorMessage}`);
        AssertEqual(cycleRes.Results?.length ?? 0, 0, 'WF5: zero empty cycle rows persisted on $0 no-op');
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        await CleanupWave5Fixtures(`${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF5`, ctx, tracker, failed);
    }
}

async function runWF6InboxTriageWorkflowExecutionAndContracts(ctx: IntegrationCheckContext): Promise<void> {
    const suffix = randomUUID().slice(0, 8);
    const tracker = CreateWave5TeardownTracker();
    const prevInboxHmac = process.env[INBOX_HMAC_SECRET_ENV];
    if (!prevInboxHmac?.trim()) {
        process.env[INBOX_HMAC_SECRET_ENV] = `it251-wf6-icf-ephemeral-hmac-${suffix}`;
    }
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);

        // 1. Verify live-DB Inbox.TriageWorkflow resolution & all 6 step action result-code contracts
        //    (Astra R5-M7 / Opus R5-M12).
        // Opus R6-M2: Register real @memberjunction/inbox-server BaseAction drivers & entity guards
        // explicitly so WF6 executes real Inbox action code even when the integration driver boots
        // under server-bootstrap-lite!
        LoadInboxServer();
        const resolved = await ResolveConfiguredWorkflow({
            Provider: ctx.Provider,
            ContextUser: ctx.User,
            SettingName: INBOX_TRIAGE_WORKFLOW_SETTING_NAME,
            DefaultWorkflowName: INBOX_TRIAGE_WORKFLOW_NAME,
            RequiredAgentTypeName: 'Flow',
        });
        Assert(resolved.Found && Boolean(resolved.Agent), `WF6: '${INBOX_TRIAGE_WORKFLOW_NAME}' must resolve as Active Flow`);
        const workflowAgent = resolved.Agent as MJAIAgentEntityExtended;
        AssertEqual(workflowAgent.Name, INBOX_TRIAGE_WORKFLOW_NAME, 'WF6: resolved Inbox workflow name');

        let loadContextActionId: string | null = null;
        for (const actionName of INBOX_TRIAGE_ACTION_NAMES) {
            const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === actionName);
            Assert(Boolean(action), `WF6: Inbox workflow action '${actionName}' must exist in ActionEngineServer`);
            if (actionName === 'Inbox: Load Triage Context') {
                loadContextActionId = action!.ID;
            }
            const codes = new Set(Array.from(action!.ResultCodes ?? []).map((rc) => rc.ResultCode));
            Assert(codes.has('SUCCESS'), `WF6: '${actionName}' must declare SUCCESS result code`);
            Assert(codes.has('AGENT_NOT_BOUND'), `WF6: '${actionName}' must declare AGENT_NOT_BOUND result code`);
            Assert(codes.has('ERROR'), `WF6: '${actionName}' must declare ERROR result code`);
            if (actionName === 'Inbox: Handle Urgent Escalation') {
                Assert(
                    codes.has('MARKER_SAVE_FAILED'),
                    `WF6: '${actionName}' must declare MARKER_SAVE_FAILED result code`,
                );
            } else {
                Assert(
                    codes.has('RULE_LOAD_FAILED'),
                    `WF6: '${actionName}' must declare RULE_LOAD_FAILED result code`,
                );
            }
        }
        Assert(Boolean(loadContextActionId), 'WF6: could not resolve Inbox: Load Triage Context action ID');

        // 2. Execute the real compiled 'Inbox: Message Triage Workflow' Flow agent through AgentRunner +
        //    FlowAgentType under a disposable UI principal targeting a nonexistent synthetic ThreadID,
        //    and POSITIVELY verify that Step 1 ('Inbox: Load Triage Context') actually ran real Inbox
        //    code and returned NOT_FOUND or AGENT_NOT_BOUND (Astra R6-M15 / Opus R6-M2).
        const wf6User = await createDisposableTestPrincipal(ctx, tracker, {
            tag: `wf6-inbox-${suffix}`,
            type: 'User',
            roleNames: ['UI'],
        });
        const trackedRunIds: string[] = [];
        tracker.Cleanups.push(async () => {
            await cleanupWorkflowRunsAndLogsForDisposablePrincipals(ctx, [wf6User.ID], trackedRunIds, []);
        });

        const syntheticThreadId = randomUUID();
        const runner = new AgentRunner(ctx.Provider);
        const flowParams: FlowAgentExecuteParams = { executionMode: 'inRun' };
        const execParams: ExecuteAgentParams<Record<string, unknown>> = {
            agent: workflowAgent,
            contextUser: wf6User,
            provider: ctx.Provider,
            conversationMessages: [
                {
                    role: 'user',
                    content: `IT251 WF6 fail-closed probe for thread '${syntheticThreadId}' (Ingestion).`,
                },
            ],
            payload: {
                ThreadID: syntheticThreadId,
                MessageID: null,
                TriggerSource: 'Ingestion',
            },
            disableDataPreloading: true,
            agentTypeParams: flowParams,
            fastConvergenceJudgeEvaluator: async () => ({
                Converging: true,
                Reason: 'Deterministic Flow workflow (IT251 WF6 $0 judge).',
                LatencyMs: 0,
                TimedOut: false,
                UsedFallback: false,
                Source: 'Fallback',
                TokensUsed: 0,
                CostUsd: 0,
            }),
        };
        const runResult = await runner.RunAgent<Record<string, unknown>, Record<string, unknown>>(execParams);
        Assert(Boolean(runResult.agentRun?.ID), 'WF6: AgentRunner must persist an MJ: AI Agent Runs record');
        trackedRunIds.push(runResult.agentRun!.ID);

        // Positive Step 1 execution verification (Astra R7-M17 / Opus R7-L10): ActionEngineServer writes
        // MJ: Action Execution Logs asynchronously, so perform a bounded cache-bypassing poll until the
        // completed Step 1 log row for wf6User lands with a populated ResultCode.
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const MAX_LOG_POLL_ATTEMPTS = 40; // Up to 6s total (40 x 150ms) for async action-log persistence
        const LOG_POLL_INTERVAL_MS = 150;
        let step1Log: { ID: string; ResultCode: string | null; Message: string | null } | null = null;
        let lastLogErr: string | undefined;
        let lastLogCount = 0;
        for (let attempt = 0; attempt < MAX_LOG_POLL_ATTEMPTS; attempt++) {
            const actionLogsRes = await rv.RunView<{ ID: string; ResultCode: string | null; Message: string | null }>(
                {
                    EntityName: 'MJ: Action Execution Logs',
                    Fields: ['ID', 'ResultCode', 'Message'],
                    ExtraFilter: `[ActionID] = '${EscapeSQLString(loadContextActionId!)}' AND [UserID] = '${EscapeSQLString(wf6User.ID)}'`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 5,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                ctx.User,
            );
            lastLogErr = actionLogsRes.ErrorMessage;
            lastLogCount = actionLogsRes.Results?.length ?? 0;
            const settled = actionLogsRes.Success
                ? (actionLogsRes.Results ?? []).find((row) => (row.ResultCode ?? '').trim().length > 0) ?? null
                : null;
            if (settled) {
                step1Log = settled;
                break;
            }
            if (attempt < MAX_LOG_POLL_ATTEMPTS - 1) {
                await new Promise((resolve) => setTimeout(resolve, LOG_POLL_INTERVAL_MS));
            }
        }
        Assert(
            step1Log !== null,
            `WF6: expected Step 1 ('Inbox: Load Triage Context') to persist a completed MJ: Action Execution Logs row with ResultCode (lastCount=${lastLogCount}, err=${lastLogErr ?? 'none'})`,
        );
        const step1Code = (step1Log!.ResultCode ?? '').trim();
        Assert(
            step1Code === 'NOT_FOUND' || step1Code === 'AGENT_NOT_BOUND',
            `WF6: Step 1 ('Inbox: Load Triage Context') must fail closed with NOT_FOUND or AGENT_NOT_BOUND on synthetic thread (got ResultCode='${step1Code}', Message='${step1Log!.Message ?? ''}')`,
        );

        const finalPayload = (runResult.payload ?? {}) as Record<string, unknown>;
        Assert(
            finalPayload['OutcomesApplied'] !== true,
            'WF6: Inbox triage workflow must fail closed on nonexistent/unauthorized thread and never report OutcomesApplied=true',
        );
        Assert(
            finalPayload['ContextLoaded'] !== true,
            'WF6: Step 1 must not report ContextLoaded=true for nonexistent thread',
        );
    } catch (err: unknown) {
        failed = true;
        throw err;
    } finally {
        if (prevInboxHmac === undefined) {
            delete process.env[INBOX_HMAC_SECRET_ENV];
        } else {
            process.env[INBOX_HMAC_SECRET_ENV] = prevInboxHmac;
        }
        await CleanupWave5Fixtures(`${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF6`, ctx, tracker, failed);
    }
}

export const MJCoreWorkflowsDogfoodChecks: NamedCheck[] = [
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF1`,
        Name: 'WF1: C1 Inbox Triage + C2 Agent Learning Flow agents compile, settings, RLS, 13 actions (12 workflow steps + 1 orchestrator) & Active C2 job coherent',
        Fn: runWF1MetadataAndCompilation,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF2`,
        Name: 'WF2: Live-DB ResolveConfiguredWorkflow UUID/Name overrides, explicit disable opt-out, and fail-closed misconfiguration',
        Fn: runWF2ConfiguredWorkflowResolver,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF3`,
        Name: 'WF3: Real ActionEngineServer + AgentRunner DryRun execution of Run Agent Learning Cycle with isolated zero-mutation assertions and LogValue:false redaction',
        Fn: runWF3RealDryRunExecution,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF4`,
        Name: 'WF4: Live-DB security gates (Developer/Integration RLS write refusal on agentlearning.% + inbox.%, cross-user refusal, CanCreate refusal with Failed AgentRun reconciliation, pre-reset validation)',
        Fn: runWF4SecurityAndGovernanceEnforcement,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF5`,
        Name: 'WF5: Smart-ON Dreaming $0 no-op guard (zero empty cycle rows), D61 pre-screening, checked teardown, and D33 duplicate-model CanonGovernanceError enforcement',
        Fn: runWF5DreamingNoOpAndD33Invariant,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF6`,
        Name: 'WF6: Real AgentRunner + FlowAgentType execution of Inbox: Message Triage Workflow (fail-closed probe + result-code metadata contracts)',
        Fn: runWF6InboxTriageWorkflowExecutionAndContracts,
    },
];

for (const check of MJCoreWorkflowsDogfoodChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
