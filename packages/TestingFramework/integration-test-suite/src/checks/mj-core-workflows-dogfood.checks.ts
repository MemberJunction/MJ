/**
 * @fileoverview Integration check bundle `'mj-core-workflows-dogfood'` (`IT250`) — Real-database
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
 *
 * @module @memberjunction/integration-test-suite
 */

import { randomUUID } from 'node:crypto';
import { RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { ActionParam } from '@memberjunction/actions-base';
import '@memberjunction/core-actions';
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
    CanonDreamingCycleService,
    CanonGovernanceError,
    ComputeDreamingSampleFingerprint,
    DEFAULT_AGENT_LEARNING_CYCLE_WORKFLOW_NAME,
    ResolveAgentLearningCycleWorkflow,
    ResolveCanonContextConfig,
    ResolveConfiguredWorkflow,
} from '@memberjunction/ai-agents';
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
}

async function countEntityRows(
    ctx: IntegrationCheckContext,
    entityName: string,
): Promise<number> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView(
        { EntityName: entityName, ResultType: 'count_only', BypassCache: true },
        ctx.User,
    );
    Assert(res.Success, `Failed counting rows for '${entityName}': ${res.ErrorMessage}`);
    return res.TotalRowCount ?? 0;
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
    userRec.Name = `it250-${opts.tag}`;
    userRec.FirstName = 'ICF';
    userRec.LastName = opts.tag.slice(0, 40);
    userRec.Email = `it250-${opts.tag.toLowerCase()}@cheese-federation.invalid`;
    userRec.Type = opts.type;
    userRec.IsActive = true;
    Assert(await userRec.Save(), `IT250: failed creating disposable principal '${userRec.Name}': ${userRec.LatestResult?.CompleteMessage}`);
    const userId = userRec.ID;
    tracker.Cleanups.push(async () => {
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userId)}'`,
        );
        await DeleteRecordChangesForUser(ctx, userId);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userId);
        const reloadUser = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
        if (await reloadUser.Load(userId).catch(() => false)) {
            await reloadUser.Delete();
        }
    });

    const userRoles: UserRoleInfo[] = [];
    for (const roleName of opts.roleNames) {
        const role = (ctx.Provider.Roles ?? []).find((r) => r.Name?.trim().toLowerCase() === roleName.toLowerCase());
        Assert(role != null, `IT250: seeded role '${roleName}' not found in provider metadata`);
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        ur.NewRecord();
        ur.UserID = userId;
        ur.RoleID = role!.ID;
        Assert(await ur.Save(), `IT250: failed assigning role '${roleName}' to '${userRec.Name}': ${ur.LatestResult?.CompleteMessage}`);
        const urId = ur.ID;
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', urId);
            const reloadUr = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
            if (await reloadUr.Load(urId).catch(() => false)) {
                await reloadUr.Delete();
            }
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
        Assert(runsRes.Success, `IT250 teardown: failed querying disposable principal runs: ${runsRes.ErrorMessage}`);
        Assert(logsRes.Success, `IT250 teardown: failed querying disposable principal action logs: ${logsRes.ErrorMessage}`);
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
    const tracker = CreateWave5TeardownTracker();
    let failed = false;

    try {
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);
        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        const orchAction = ActionEngineServer.Instance.Actions.find(
            (a) => a.Name === AGENT_LEARNING_CYCLE_ACTION_NAMES.RunAgentLearningCycle,
        );
        Assert(Boolean(orchAction), 'WF3: Run Agent Learning Cycle action must exist');

        // Astra R3-C2 / Opus R3-M2: Run WF3 under a dedicated disposable Owner principal so every
        // generated AgentRun and ActionExecutionLog is positively owned by this test alone.
        const wf3Owner = await createDisposableTestPrincipal(ctx, tracker, {
            tag: `wf3-owner-${suffix}`,
            type: 'Owner',
            roleNames: ['Administrator'],
        });
        const explicitLogIds: string[] = [];
        tracker.Cleanups.push(async () => {
            await cleanupWorkflowRunsAndLogsForDisposablePrincipals(ctx, [wf3Owner.ID], [], explicitLogIds);
        });

        // M10 / R2-M9: Snapshot pre-run table counts to prove zero durable domain mutations on DryRun.
        const [cyclesBefore, proposalsBefore, notesBefore] = await Promise.all([
            countEntityRows(ctx, 'MJ: AI Agent Learning Cycles'),
            countEntityRows(ctx, 'MJ: AI Agent Learning Cycle Proposals'),
            countEntityRows(ctx, 'MJ: AI Agent Notes'),
        ]);

        // Opus R3-L10: Exercise Dreaming DryRun=true WITHOUT forcing MaxCostUSD=0 so DryRun itself
        // proves zero mutations & $0.00 spend rather than short-circuiting on MaxCostUSD=0.
        const runParams: ActionParam[] = [
            Object.assign(new ActionParam(), { Name: 'TriggerSource', Type: 'Input', Value: 'OnDemand' }),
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

        // Verify zero durable domain mutations across learning cycles, proposals, and agent notes.
        const [cyclesAfter, proposalsAfter, notesAfter] = await Promise.all([
            countEntityRows(ctx, 'MJ: AI Agent Learning Cycles'),
            countEntityRows(ctx, 'MJ: AI Agent Learning Cycle Proposals'),
            countEntityRows(ctx, 'MJ: AI Agent Notes'),
        ]);
        AssertEqual(cyclesAfter, cyclesBefore, 'WF3: DryRun must create 0 learning cycle rows');
        AssertEqual(proposalsAfter, proposalsBefore, 'WF3: DryRun must create 0 proposal rows');
        AssertEqual(notesAfter, notesBefore, 'WF3: DryRun must create 0 agent note rows');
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
            type: 'Owner',
            roleNames: ['Administrator'],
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
        tracker.Cleanups.push(async () => {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentNote')} WHERE ${QuoteIdent(ctx, 'AgentID')} = '${EscapeSQLString(agentId)}'`,
            );
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'AIAgentLearningCycle')} WHERE ${QuoteIdent(ctx, 'AgentID')} = '${EscapeSQLString(agentId)}'`,
            );
            // R2-M10 / Opus LOW-11: Delete through entity Delete(), verify return value, and refresh AIEngine cache.
            const reloaded = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
            if (await reloaded.Load(agentId)) {
                Assert(
                    await reloaded.Delete(),
                    `WF5: failed deleting throwaway test agent '${agentId}': ${reloaded.LatestResult?.CompleteMessage}`,
                );
            }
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
        Name: 'WF3: Real ActionEngineServer + AgentRunner DryRun execution of Run Agent Learning Cycle with zero mutations and LogValue:false redaction',
        Fn: runWF3RealDryRunExecution,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF4`,
        Name: 'WF4: Live-DB security gates (Developer/Integration RLS write refusal on agentlearning.% + inbox.%, cross-user refusal, CanCreate refusal with Failed AgentRun reconciliation, pre-reset validation)',
        Fn: runWF4SecurityAndGovernanceEnforcement,
    },
    {
        Id: `${MJ_CORE_WORKFLOWS_DOGFOOD_BUNDLE}.WF5`,
        Name: 'WF5: Smart-ON Dreaming $0 no-op guard (zero empty cycle rows) and D33 duplicate-model CanonGovernanceError enforcement',
        Fn: runWF5DreamingNoOpAndD33Invariant,
    },
];

for (const check of MJCoreWorkflowsDogfoodChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
