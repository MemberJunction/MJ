/**
 * ai-config-vendor-ranking.checks.ts — the 'ai-config-vendor-ranking' bundle (VRF1–VRF5, IT239):
 * deterministic, $0 server-transport integration checks proving end-to-end AI Configuration
 * ranked vendor preference, Configuration ParentID inheritance, pinned-vendor override, and
 * seamless CLI -> CLI -> Cloud API failover persistence through the real AIPromptRunner and
 * live database.
 *
 * Uses three dedicated, deterministic mock BaseLLM drivers registered under IT239-scoped keys
 * (`IT239MockAntigravityCliLLM`, `IT239MockClaudeCodeCliLLM`, `IT239MockCloudApiLLM`) so zero
 * live LLM calls, zero CLI subprocess spawns, and zero environment API keys are required.
 */
import { BaseEntity, RunView } from '@memberjunction/core';
import type {
    MJAIConfigurationEntity,
    MJAIConfigurationParamEntity,
    MJAIModelEntity,
    MJAIModelVendorEntity,
    MJAIPromptModelEntity,
    MJAIPromptRunEntity,
    MJAIVendorEntity,
    MJTemplateContentEntity,
    MJTemplateEntity,
} from '@memberjunction/core-entities';
import {
    BaseLLM,
    ChatParams,
    ChatResult,
    ClassifyParams,
    ClassifyResult,
    ModelUsage,
    SummarizeParams,
    SummarizeResult,
} from '@memberjunction/ai';
import {
    AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
    AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
    AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
} from '@memberjunction/ai-engine-base';
import { CliHarnessQuotaError, CliHarnessUnavailableError } from '@memberjunction/ai-cli-harnesses';
import { AIPromptParams, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { TemplateEngineServer } from '@memberjunction/templates';
import {
    BaseSingleton,
    EscapeSQLString,
    IndexByUUID,
    RegisterClass,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    Assert,
    AssertDeepEqual,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';

const FIXTURE_PREFIX = 'it239-vrf-';
const CLI_AGY_VENDOR_NAME = 'it239-vrf-cli-agy';
const CLI_CLAUDE_VENDOR_NAME = 'it239-vrf-cli-claude';
const CLOUD_VENDOR_NAME = 'it239-vrf-cloud-api';
const TEST_MODEL_NAME = 'it239-vrf-model';
const DEV_CONFIG_NAME = 'it239-vrf-dev-config';
const DEV_CHILD_CONFIG_NAME = 'it239-vrf-dev-child-config';
const PROD_CONFIG_NAME = 'it239-vrf-prod-config';
const TEMPLATE_NAME = 'it239-vrf-template';
const AGNOSTIC_PROMPT_NAME = 'it239-vrf-agnostic-prompt';
const SAGE_PINNED_PROMPT_NAME = 'it239-vrf-sage-pinned-prompt';

const CLI_AGY_DRIVER_CLASS = 'IT239MockAntigravityCliLLM';
const CLI_CLAUDE_DRIVER_CLASS = 'IT239MockClaudeCodeCliLLM';
const CLOUD_DRIVER_CLASS = 'IT239MockCloudApiLLM';
const MOCK_CLOUD_RUNTIME_KEY = 'it239-deterministic-mock-cloud-key';

const MOCK_PROMPT_TOKENS = 12; // Deterministic prompt token count returned by mock LLM drivers
const MOCK_COMPLETION_TOKENS = 8; // Deterministic completion token count returned by mock LLM drivers
const TEST_MODEL_POWER_RANK = 15; // Mid-tier power rank for the throwaway IT239 test model
const CLI_VENDOR_PRIORITY = 0; // Lower default priority than cloud vendor to prove VendorPreferenceOrder wins
const CLOUD_VENDOR_PRIORITY = 5; // Higher default priority than CLI vendors so Prod config selects cloud naturally
const PROMPT_FAILOVER_MAX_ATTEMPTS = 4; // Sufficient budget for 2 CLI failures + Cloud API failover cascade

const SHIPPED_CLI_VENDOR_NAMES: readonly string[] = [
    'Antigravity CLI',
    'Claude Code CLI',
    'Codex CLI',
    'Grok Build CLI',
];

const HARDCODED_EFFORT_SUFFIX_PATTERN = /-(none|low|medium|high|xhigh)$/i;

type IT239MockDriverKey =
    | typeof CLI_AGY_DRIVER_CLASS
    | typeof CLI_CLAUDE_DRIVER_CLASS
    | typeof CLOUD_DRIVER_CLASS;

type IT239MockBehavior = 'succeed' | 'unavailable_not_installed' | 'quota_exhausted';

interface FailoverErrorEntry {
    model?: string;
    vendor?: string;
    error?: string;
    errorType?: string;
}

interface IT239FixtureState {
    CliAgyVendorID: string;
    CliClaudeVendorID: string;
    CloudVendorID: string;
    ModelID: string;
    DevConfigID: string;
    DevChildConfigID: string;
    ProdConfigID: string;
    TemplateID: string;
    AgnosticPromptID: string;
    SagePinnedPromptID: string;
}

/**
 * Shared in-process state controller for the IT239 mock LLM drivers.
 * Uses BaseSingleton so driver instances resolved via ClassFactory share one
 * deterministic behavior and invocation-counter table per process.
 */
class IT239MockDriverController extends BaseSingleton<IT239MockDriverController> {
    public static get Instance(): IT239MockDriverController {
        return super.getInstance<IT239MockDriverController>();
    }

    protected constructor() {
        super();
    }

    public Behaviors = new Map<IT239MockDriverKey, IT239MockBehavior>();
    public CallCounts = new Map<IT239MockDriverKey, number>();

    public Reset(): void {
        this.Behaviors.set(CLI_AGY_DRIVER_CLASS, 'succeed');
        this.Behaviors.set(CLI_CLAUDE_DRIVER_CLASS, 'succeed');
        this.Behaviors.set(CLOUD_DRIVER_CLASS, 'succeed');
        this.ResetCalls();
    }

    public ResetCalls(): void {
        this.CallCounts.set(CLI_AGY_DRIVER_CLASS, 0);
        this.CallCounts.set(CLI_CLAUDE_DRIVER_CLASS, 0);
        this.CallCounts.set(CLOUD_DRIVER_CLASS, 0);
    }

    public SetBehavior(driverKey: IT239MockDriverKey, behavior: IT239MockBehavior): void {
        this.Behaviors.set(driverKey, behavior);
    }

    public RecordCall(driverKey: IT239MockDriverKey): IT239MockBehavior {
        const current = this.CallCounts.get(driverKey) ?? 0;
        this.CallCounts.set(driverKey, current + 1);
        return this.Behaviors.get(driverKey) ?? 'succeed';
    }

    public GetCallCount(driverKey: IT239MockDriverKey): number {
        return this.CallCounts.get(driverKey) ?? 0;
    }
}

function buildMockSuccessResult(driverKey: IT239MockDriverKey, modelName: string): ChatResult {
    const start = new Date();
    const result = new ChatResult(true, start, new Date());
    result.data = {
        choices: [
            {
                message: {
                    role: 'assistant',
                    content: JSON.stringify({ status: 'OK', driver: driverKey, model: modelName }),
                },
                finish_reason: 'stop',
                index: 0,
            },
        ],
        usage: new ModelUsage(MOCK_PROMPT_TOKENS, MOCK_COMPLETION_TOKENS),
    };
    return result;
}

abstract class IT239MockBaseLLM extends BaseLLM {
    protected abstract get DriverKey(): IT239MockDriverKey;
    protected abstract get DisplayVendorName(): string;

    protected override async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        const behavior = IT239MockDriverController.Instance.RecordCall(this.DriverKey);
        if (behavior === 'unavailable_not_installed') {
            throw new CliHarnessUnavailableError(
                this.DisplayVendorName,
                'not_installed',
                `${this.DisplayVendorName} binary not found on PATH (IT239 simulated)`
            );
        }
        if (behavior === 'quota_exhausted') {
            throw new CliHarnessQuotaError(
                this.DisplayVendorName,
                `${this.DisplayVendorName} subscription quota exhausted (HTTP 429, IT239 simulated)`
            );
        }
        return buildMockSuccessResult(this.DriverKey, params.model);
    }

    protected override async createStreamingRequest(_params: ChatParams): Promise<AsyncIterable<string>> {
        const driverKey = this.DriverKey;
        return {
            async *[Symbol.asyncIterator](): AsyncIterator<string> {
                yield JSON.stringify({ status: 'OK', driver: driverKey });
            },
        };
    }

    protected override processStreamingChunk(chunk: string): { content: string } {
        return { content: chunk };
    }

    protected override finalizeStreamingResponse(accumulatedContent: string | null | undefined): ChatResult {
        return buildMockSuccessResult(this.DriverKey, accumulatedContent ?? '');
    }

    public override async ClassifyText(_params: ClassifyParams): Promise<ClassifyResult> {
        throw new Error('ClassifyText is not used by IT239 mock drivers');
    }

    public override async SummarizeText(_params: SummarizeParams): Promise<SummarizeResult> {
        throw new Error('SummarizeText is not used by IT239 mock drivers');
    }
}

@RegisterClass(BaseLLM, CLI_AGY_DRIVER_CLASS)
export class IT239MockAntigravityCliLLM extends IT239MockBaseLLM {
    public static override readonly RequiresAPIKey: boolean = false;
    public static override readonly RequiresExplicitVendorOptIn: boolean = true;

    protected override get DriverKey(): IT239MockDriverKey {
        return CLI_AGY_DRIVER_CLASS;
    }

    protected override get DisplayVendorName(): string {
        return 'Antigravity CLI';
    }
}

@RegisterClass(BaseLLM, CLI_CLAUDE_DRIVER_CLASS)
export class IT239MockClaudeCodeCliLLM extends IT239MockBaseLLM {
    public static override readonly RequiresAPIKey: boolean = false;
    public static override readonly RequiresExplicitVendorOptIn: boolean = true;

    protected override get DriverKey(): IT239MockDriverKey {
        return CLI_CLAUDE_DRIVER_CLASS;
    }

    protected override get DisplayVendorName(): string {
        return 'Claude Code CLI';
    }
}

@RegisterClass(BaseLLM, CLOUD_DRIVER_CLASS)
export class IT239MockCloudApiLLM extends IT239MockBaseLLM {
    public static override readonly RequiresAPIKey: boolean = true;
    public static override readonly RequiresExplicitVendorOptIn: boolean = false;

    protected override get DriverKey(): IT239MockDriverKey {
        return CLOUD_DRIVER_CLASS;
    }

    protected override get DisplayVendorName(): string {
        return 'Cloud API';
    }
}

let activeFixture: IT239FixtureState | null = null;

function requireFixture(): IT239FixtureState {
    Assert(activeFixture != null, 'IT239 fixture missing (bundle lifecycle Setup did not run)');
    return activeFixture!;
}

async function saveOrThrow(entity: BaseEntity, label: string): Promise<void> {
    const saved = await entity.Save();
    if (!saved) {
        throw new Error(`IT239 fixture failed saving ${label}: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

async function lookupRequiredId(ctx: IntegrationCheckContext, entityName: string, filter: string): Promise<string> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>({
        EntityName: entityName,
        ExtraFilter: filter,
        Fields: ['ID'],
        ResultType: 'simple',
        MaxRows: 1,
    }, ctx.User);
    const id = res.Success ? res.Results?.[0]?.ID : undefined;
    if (!id) {
        throw new Error(`IT239 lookup failed for ${entityName} (${filter}): ${res.Success ? 'no rows' : res.ErrorMessage}`);
    }
    return id;
}

function sqlIdList(ids: readonly string[]): string {
    return ids.map((id) => `'${EscapeSQLString(id)}'`).join(',');
}

async function deleteEntitiesWhere(ctx: IntegrationCheckContext, entityName: string, filter: string): Promise<void> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<BaseEntity>({
        EntityName: entityName,
        ExtraFilter: filter,
        ResultType: 'entity_object',
        BypassCache: true,
        IgnoreMaxRows: true,
    }, ctx.User);
    if (!res.Success || !res.Results?.length) {
        return;
    }
    for (const row of res.Results) {
        const deleted = await row.Delete().catch(() => false);
        if (!deleted) {
            console.warn(`IT239 teardown could not delete ${entityName} (${row.LatestResult?.CompleteMessage ?? 'unknown error'})`);
        }
    }
}

async function createVendor(ctx: IntegrationCheckContext, name: string, description: string): Promise<MJAIVendorEntity> {
    const vendor = await ctx.Provider.GetEntityObject<MJAIVendorEntity>('MJ: AI Vendors', ctx.User);
    vendor.NewRecord();
    vendor.Name = name;
    vendor.Description = description;
    await saveOrThrow(vendor, `vendor ${name}`);
    return vendor;
}

async function createModelVendor(
    ctx: IntegrationCheckContext,
    modelId: string,
    vendorId: string,
    inferenceTypeId: string,
    driverClass: IT239MockDriverKey,
    apiName: string,
    priority: number
): Promise<MJAIModelVendorEntity> {
    const mv = await ctx.Provider.GetEntityObject<MJAIModelVendorEntity>('MJ: AI Model Vendors', ctx.User);
    mv.NewRecord();
    mv.ModelID = modelId;
    mv.VendorID = vendorId;
    mv.TypeID = inferenceTypeId;
    mv.Status = 'Active';
    mv.DriverClass = driverClass;
    mv.APIName = apiName;
    mv.Priority = priority;
    await saveOrThrow(mv, `model vendor ${driverClass}`);
    return mv;
}

async function createConfiguration(
    ctx: IntegrationCheckContext,
    name: string,
    description: string,
    parentId: string | null = null
): Promise<MJAIConfigurationEntity> {
    const config = await ctx.Provider.GetEntityObject<MJAIConfigurationEntity>('MJ: AI Configurations', ctx.User);
    config.NewRecord();
    config.Name = name;
    config.Description = description;
    config.Status = 'Active';
    config.IsDefault = false;
    config.ParentID = parentId;
    await saveOrThrow(config, `configuration ${name}`);
    return config;
}

async function createConfigurationParam(
    ctx: IntegrationCheckContext,
    configurationId: string,
    name: string,
    type: MJAIConfigurationParamEntity['Type'],
    value: string
): Promise<void> {
    const param = await ctx.Provider.GetEntityObject<MJAIConfigurationParamEntity>('MJ: AI Configuration Params', ctx.User);
    param.NewRecord();
    param.ConfigurationID = configurationId;
    param.Name = name;
    param.Type = type;
    param.Value = value;
    await saveOrThrow(param, `configuration param ${name}`);
}

async function createTemplateWithContent(ctx: IntegrationCheckContext): Promise<string> {
    const template = await ctx.Provider.GetEntityObject<MJTemplateEntity>('MJ: Templates', ctx.User);
    template.NewRecord();
    template.Name = TEMPLATE_NAME;
    template.Description = 'IT239 throwaway prompt template';
    template.UserID = ctx.User.ID;
    template.IsActive = true;
    await saveOrThrow(template, `template ${TEMPLATE_NAME}`);

    const textContentTypeId = await lookupRequiredId(ctx, 'MJ: Template Content Types', `Name = 'Text'`);
    const content = await ctx.Provider.GetEntityObject<MJTemplateContentEntity>('MJ: Template Contents', ctx.User);
    content.NewRecord();
    content.TemplateID = template.ID;
    content.TypeID = textContentTypeId;
    content.TemplateText = 'Respond with OK for {{topic}}';
    content.Priority = 1;
    content.IsActive = true;
    await saveOrThrow(content, `template content for ${TEMPLATE_NAME}`);
    return template.ID;
}

async function createPromptWithBinding(
    ctx: IntegrationCheckContext,
    name: string,
    templateId: string,
    chatTypeId: string,
    llmModelTypeId: string,
    modelId: string,
    vendorId: string | null
): Promise<string> {
    const prompt = await ctx.Provider.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', ctx.User);
    prompt.NewRecord();
    prompt.Name = name;
    prompt.Description = `IT239 throwaway prompt (${name})`;
    prompt.TypeID = chatTypeId;
    prompt.TemplateID = templateId;
    prompt.AIModelTypeID = llmModelTypeId;
    prompt.Status = 'Active';
    prompt.ResponseFormat = 'Text';
    prompt.SelectionStrategy = 'Specific';
    prompt.RequireSpecificModels = true;
    prompt.FailoverStrategy = 'SameModelDifferentVendor';
    prompt.FailoverMaxAttempts = PROMPT_FAILOVER_MAX_ATTEMPTS;
    prompt.FailoverDelaySeconds = 0;
    await saveOrThrow(prompt, `prompt ${name}`);

    const promptModel = await ctx.Provider.GetEntityObject<MJAIPromptModelEntity>('MJ: AI Prompt Models', ctx.User);
    promptModel.NewRecord();
    promptModel.PromptID = prompt.ID;
    promptModel.ModelID = modelId;
    promptModel.VendorID = vendorId;
    promptModel.Priority = 1;
    promptModel.Status = 'Active';
    await saveOrThrow(promptModel, `prompt model for ${name}`);
    return prompt.ID;
}

async function loadPersistedPromptRun(ctx: IntegrationCheckContext, promptRunId: string): Promise<MJAIPromptRunEntity> {
    const res = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJAIPromptRunEntity>({
        EntityName: 'MJ: AI Prompt Runs',
        ExtraFilter: `ID = '${EscapeSQLString(promptRunId)}'`,
        ResultType: 'entity_object',
        BypassCache: true,
        MaxRows: 1,
    }, ctx.User);
    Assert(res.Success && res.Results.length === 1, `Expected persisted MJ: AI Prompt Runs row ${promptRunId}: ${res.ErrorMessage ?? 'not found'}`);
    return res.Results[0];
}

async function executeFixturePrompt(
    ctx: IntegrationCheckContext,
    promptId: string,
    configurationId: string,
    topic: string
): Promise<{ Success: boolean; PromptRun: MJAIPromptRunEntity }> {
    const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, promptId));
    Assert(prompt != null, `IT239 prompt ${promptId} not found in AIEngine cache`);

    const params = new AIPromptParams();
    params.prompt = prompt!;
    params.contextUser = ctx.User;
    params.provider = ctx.Provider;
    params.configurationId = configurationId;
    params.data = { topic };
    params.apiKeys = [{ driverClass: CLOUD_DRIVER_CLASS, apiKey: MOCK_CLOUD_RUNTIME_KEY }];

    const runner = new AIPromptRunner();
    runner.Provider = ctx.Provider;
    const result = await runner.ExecutePrompt(params);
    Assert(result.promptRun?.ID != null, `ExecutePrompt for ${prompt!.Name} created no MJ: AI Prompt Runs row (${result.errorMessage ?? 'no error'})`);
    await runner.WaitForPendingPromptRunSaves();

    const persistedRun = await loadPersistedPromptRun(ctx, result.promptRun!.ID);
    return { Success: result.success, PromptRun: persistedRun };
}

async function setupFixture(ctx: IntegrationCheckContext): Promise<void> {
    await teardownFixture(ctx);
    IT239MockDriverController.Instance.Reset();

    try {
        const [llmModelTypeId, inferenceTypeId, chatTypeId] = await Promise.all([
            lookupRequiredId(ctx, 'MJ: AI Model Types', `Name = 'LLM'`),
            lookupRequiredId(ctx, 'MJ: AI Vendor Type Definitions', `Name = 'Inference Provider'`),
            lookupRequiredId(ctx, 'MJ: AI Prompt Types', `Name = 'Chat'`),
        ]);

        const cliAgyVendor = await createVendor(ctx, CLI_AGY_VENDOR_NAME, 'IT239 mock Antigravity CLI vendor');
        const cliClaudeVendor = await createVendor(ctx, CLI_CLAUDE_VENDOR_NAME, 'IT239 mock Claude Code CLI vendor');
        const cloudVendor = await createVendor(ctx, CLOUD_VENDOR_NAME, 'IT239 mock Cloud API vendor');

        const testModel = await ctx.Provider.GetEntityObject<MJAIModelEntity>('MJ: AI Models', ctx.User);
        testModel.NewRecord();
        testModel.Name = TEST_MODEL_NAME;
        testModel.Description = 'IT239 throwaway LLM model';
        testModel.AIModelTypeID = llmModelTypeId;
        testModel.IsActive = true;
        testModel.PowerRank = TEST_MODEL_POWER_RANK;
        await saveOrThrow(testModel, `model ${TEST_MODEL_NAME}`);

        await createModelVendor(ctx, testModel.ID, cliAgyVendor.ID, inferenceTypeId, CLI_AGY_DRIVER_CLASS, 'it239-agy', CLI_VENDOR_PRIORITY);
        await createModelVendor(ctx, testModel.ID, cliClaudeVendor.ID, inferenceTypeId, CLI_CLAUDE_DRIVER_CLASS, 'it239-claude', CLI_VENDOR_PRIORITY);
        await createModelVendor(ctx, testModel.ID, cloudVendor.ID, inferenceTypeId, CLOUD_DRIVER_CLASS, 'it239-cloud', CLOUD_VENDOR_PRIORITY);

        const devConfig = await createConfiguration(ctx, DEV_CONFIG_NAME, 'IT239 dev config preferring CLI harnesses');
        await createConfigurationParam(
            ctx,
            devConfig.ID,
            AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
            'object',
            JSON.stringify([CLI_AGY_VENDOR_NAME, CLI_CLAUDE_VENDOR_NAME, CLOUD_VENDOR_NAME])
        );
        await createConfigurationParam(ctx, devConfig.ID, AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE, 'string', 'Prefer');
        await createConfigurationParam(ctx, devConfig.ID, AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS, 'boolean', 'true');

        const devChildConfig = await createConfiguration(
            ctx,
            DEV_CHILD_CONFIG_NAME,
            'IT239 child config inheriting VendorPreferenceOrder with OverridePinnedVendors=false',
            devConfig.ID
        );
        await createConfigurationParam(ctx, devChildConfig.ID, AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS, 'boolean', 'false');

        const prodConfig = await createConfiguration(ctx, PROD_CONFIG_NAME, 'IT239 prod config with cloud vendor only');
        await createConfigurationParam(
            ctx,
            prodConfig.ID,
            AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
            'object',
            JSON.stringify([CLOUD_VENDOR_NAME])
        );

        const templateId = await createTemplateWithContent(ctx);
        const agnosticPromptId = await createPromptWithBinding(
            ctx,
            AGNOSTIC_PROMPT_NAME,
            templateId,
            chatTypeId,
            llmModelTypeId,
            testModel.ID,
            null
        );
        const sagePinnedPromptId = await createPromptWithBinding(
            ctx,
            SAGE_PINNED_PROMPT_NAME,
            templateId,
            chatTypeId,
            llmModelTypeId,
            testModel.ID,
            cloudVendor.ID
        );

        await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
        await TemplateEngineServer.Instance.Config(true, ctx.User, ctx.Provider);

        activeFixture = {
            CliAgyVendorID: cliAgyVendor.ID,
            CliClaudeVendorID: cliClaudeVendor.ID,
            CloudVendorID: cloudVendor.ID,
            ModelID: testModel.ID,
            DevConfigID: devConfig.ID,
            DevChildConfigID: devChildConfig.ID,
            ProdConfigID: prodConfig.ID,
            TemplateID: templateId,
            AgnosticPromptID: agnosticPromptId,
            SagePinnedPromptID: sagePinnedPromptId,
        };
    } catch (err) {
        await teardownFixture(ctx);
        throw err;
    }
}

async function teardownPromptsAndTemplates(ctx: IntegrationCheckContext, nameFilter: string): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const promptsRes = await rv.RunView<{ ID: string }>({
        EntityName: 'MJ: AI Prompts',
        ExtraFilter: nameFilter,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
        IgnoreMaxRows: true,
    }, ctx.User);
    const promptIds = (promptsRes.Success ? promptsRes.Results : []).map((r) => r.ID);
    if (promptIds.length > 0) {
        const promptIn = `PromptID IN (${sqlIdList(promptIds)})`;
        await deleteEntitiesWhere(ctx, 'MJ: AI Prompt Runs', promptIn);
        await deleteEntitiesWhere(ctx, 'MJ: AI Prompt Models', promptIn);
        await deleteEntitiesWhere(ctx, 'MJ: AI Prompts', `ID IN (${sqlIdList(promptIds)})`);
    }

    const templatesRes = await rv.RunView<{ ID: string }>({
        EntityName: 'MJ: Templates',
        ExtraFilter: nameFilter,
        Fields: ['ID'],
        ResultType: 'simple',
        BypassCache: true,
        IgnoreMaxRows: true,
    }, ctx.User);
    const templateIds = (templatesRes.Success ? templatesRes.Results : []).map((r) => r.ID);
    if (templateIds.length > 0) {
        const templateIn = `TemplateID IN (${sqlIdList(templateIds)})`;
        await deleteEntitiesWhere(ctx, 'MJ: Template Params', templateIn);
        await deleteEntitiesWhere(ctx, 'MJ: Template Contents', templateIn);
        await deleteEntitiesWhere(ctx, 'MJ: Templates', `ID IN (${sqlIdList(templateIds)})`);
    }
}

async function teardownConfigsModelsAndVendors(ctx: IntegrationCheckContext, nameFilter: string): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const configsRes = await rv.RunView<{ ID: string; ParentID: string | null }>({
        EntityName: 'MJ: AI Configurations',
        ExtraFilter: nameFilter,
        Fields: ['ID', 'ParentID'],
        ResultType: 'simple',
        BypassCache: true,
        IgnoreMaxRows: true,
    }, ctx.User);
    const configs = configsRes.Success ? configsRes.Results : [];
    if (configs.length > 0) {
        const configIds = configs.map((c) => c.ID);
        await deleteEntitiesWhere(ctx, 'MJ: AI Configuration Params', `ConfigurationID IN (${sqlIdList(configIds)})`);
        const childIds = configs.filter((c) => c.ParentID != null).map((c) => c.ID);
        const parentIds = configs.filter((c) => c.ParentID == null).map((c) => c.ID);
        if (childIds.length > 0) {
            await deleteEntitiesWhere(ctx, 'MJ: AI Configurations', `ID IN (${sqlIdList(childIds)})`);
        }
        if (parentIds.length > 0) {
            await deleteEntitiesWhere(ctx, 'MJ: AI Configurations', `ID IN (${sqlIdList(parentIds)})`);
        }
    }

    const [modelsRes, vendorsRes] = await Promise.all([
        rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Models',
            ExtraFilter: nameFilter,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, ctx.User),
        rv.RunView<{ ID: string }>({
            EntityName: 'MJ: AI Vendors',
            ExtraFilter: nameFilter,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
            IgnoreMaxRows: true,
        }, ctx.User),
    ]);
    const modelIds = (modelsRes.Success ? modelsRes.Results : []).map((r) => r.ID);
    const vendorIds = (vendorsRes.Success ? vendorsRes.Results : []).map((r) => r.ID);
    const mvPredicates: string[] = [];
    if (modelIds.length > 0) {
        mvPredicates.push(`ModelID IN (${sqlIdList(modelIds)})`);
    }
    if (vendorIds.length > 0) {
        mvPredicates.push(`VendorID IN (${sqlIdList(vendorIds)})`);
    }
    if (mvPredicates.length > 0) {
        await deleteEntitiesWhere(ctx, 'MJ: AI Model Vendors', mvPredicates.join(' OR '));
    }
    if (modelIds.length > 0) {
        await deleteEntitiesWhere(ctx, 'MJ: AI Models', `ID IN (${sqlIdList(modelIds)})`);
    }
    if (vendorIds.length > 0) {
        await deleteEntitiesWhere(ctx, 'MJ: AI Vendors', `ID IN (${sqlIdList(vendorIds)})`);
    }
}

async function teardownFixture(ctx: IntegrationCheckContext): Promise<void> {
    const nameFilter = `Name LIKE '${EscapeSQLString(FIXTURE_PREFIX)}%'`;
    await teardownPromptsAndTemplates(ctx, nameFilter).catch(() => undefined);
    await teardownConfigsModelsAndVendors(ctx, nameFilter).catch(() => undefined);
    activeFixture = null;
    IT239MockDriverController.Instance.Reset();
    await AIEngine.Instance.Config(true, ctx.User, ctx.Provider).catch(() => undefined);
    await TemplateEngineServer.Instance.Config(true, ctx.User, ctx.Provider).catch(() => undefined);
}

export const AIConfigVendorRankingChecks: NamedCheck[] = [
    {
        Id: 'ai-config-vendor-ranking.VRF1',
        Name: 'VRF1: Dev AI Configuration routes vendor-agnostic prompt (VendorID=NULL) to primary CLI vendor',
        Fn: async (ctx: IntegrationCheckContext) => {
            const fx = requireFixture();
            const controller = IT239MockDriverController.Instance;
            controller.Reset();

            const { Success, PromptRun } = await executeFixturePrompt(ctx, fx.AgnosticPromptID, fx.DevConfigID, 'vrf1-primary-cli');

            AssertEqual(Success, true, 'VRF1: ExecutePrompt must succeed');
            AssertEqual(PromptRun.Success, true, 'VRF1: persisted AI Prompt Run Success must be true');
            Assert(UUIDsEqual(PromptRun.ModelID, fx.ModelID), `VRF1: persisted ModelID (${PromptRun.ModelID}) must match fixture model (${fx.ModelID})`);
            Assert(UUIDsEqual(PromptRun.VendorID, fx.CliAgyVendorID), `VRF1: persisted VendorID (${PromptRun.VendorID}) must match primary CLI vendor (${fx.CliAgyVendorID})`);
            AssertEqual(controller.GetCallCount(CLI_AGY_DRIVER_CLASS), 1, 'VRF1: primary CLI driver must be invoked once');
            AssertEqual(controller.GetCallCount(CLI_CLAUDE_DRIVER_CLASS), 0, 'VRF1: secondary CLI driver must not be invoked');
            AssertEqual(controller.GetCallCount(CLOUD_DRIVER_CLASS), 0, 'VRF1: cloud API driver must not be invoked');
        },
    },
    {
        Id: 'ai-config-vendor-ranking.VRF2',
        Name: 'VRF2: CLI not_installed + CLI 429 quota exhaustion cascades seamlessly to Cloud API on the same model',
        Fn: async (ctx: IntegrationCheckContext) => {
            const fx = requireFixture();
            const controller = IT239MockDriverController.Instance;
            controller.Reset();
            controller.SetBehavior(CLI_AGY_DRIVER_CLASS, 'unavailable_not_installed');
            controller.SetBehavior(CLI_CLAUDE_DRIVER_CLASS, 'quota_exhausted');
            controller.SetBehavior(CLOUD_DRIVER_CLASS, 'succeed');

            const { Success, PromptRun } = await executeFixturePrompt(ctx, fx.AgnosticPromptID, fx.DevConfigID, 'vrf2-failover-cascade');

            AssertEqual(Success, true, 'VRF2: ExecutePrompt must succeed after failover cascade');
            AssertEqual(PromptRun.Success, true, 'VRF2: persisted AI Prompt Run Success must be true');
            Assert(UUIDsEqual(PromptRun.ModelID, fx.ModelID), `VRF2: persisted ModelID (${PromptRun.ModelID}) must stay on same model (${fx.ModelID})`);
            Assert(UUIDsEqual(PromptRun.VendorID, fx.CloudVendorID), `VRF2: persisted VendorID (${PromptRun.VendorID}) must match cloud fallback vendor (${fx.CloudVendorID})`);
            AssertEqual(PromptRun.FailoverAttempts, 2, 'VRF2: persisted FailoverAttempts must record both CLI failures');
            AssertEqual(controller.GetCallCount(CLI_AGY_DRIVER_CLASS), 1, 'VRF2: primary CLI driver attempted once');
            AssertEqual(controller.GetCallCount(CLI_CLAUDE_DRIVER_CLASS), 1, 'VRF2: secondary CLI driver attempted once');
            AssertEqual(controller.GetCallCount(CLOUD_DRIVER_CLASS), 1, 'VRF2: cloud API driver succeeded on third attempt');

            const parsedErrors = JSON.parse(PromptRun.FailoverErrors ?? '[]') as FailoverErrorEntry[];
            AssertEqual(parsedErrors.length, 2, 'VRF2: persisted FailoverErrors must contain 2 entries');
            Assert(
                parsedErrors.some((entry) => UUIDsEqual(entry.vendor, fx.CliAgyVendorID)),
                `VRF2: FailoverErrors must include primary CLI vendor ${fx.CliAgyVendorID}`
            );
            Assert(
                parsedErrors.some((entry) => UUIDsEqual(entry.vendor, fx.CliClaudeVendorID)),
                `VRF2: FailoverErrors must include secondary CLI vendor ${fx.CliClaudeVendorID}`
            );
        },
    },
    {
        Id: 'ai-config-vendor-ranking.VRF3',
        Name: 'VRF3: Prod AI Configuration routes the same vendor-agnostic prompt straight to Cloud API, skipping CLI vendors',
        Fn: async (ctx: IntegrationCheckContext) => {
            const fx = requireFixture();
            const controller = IT239MockDriverController.Instance;
            controller.Reset();

            const savedEnvOptIn = process.env.MJ_ENABLE_CLI_HARNESS_LLMS;
            delete process.env.MJ_ENABLE_CLI_HARNESS_LLMS;
            try {
                const { Success, PromptRun } = await executeFixturePrompt(ctx, fx.AgnosticPromptID, fx.ProdConfigID, 'vrf3-prod-cloud');

                AssertEqual(Success, true, 'VRF3: ExecutePrompt must succeed under Prod config');
                AssertEqual(PromptRun.Success, true, 'VRF3: persisted AI Prompt Run Success must be true');
                Assert(UUIDsEqual(PromptRun.ModelID, fx.ModelID), `VRF3: persisted ModelID (${PromptRun.ModelID}) must match fixture model (${fx.ModelID})`);
                Assert(UUIDsEqual(PromptRun.VendorID, fx.CloudVendorID), `VRF3: persisted VendorID (${PromptRun.VendorID}) must match cloud vendor (${fx.CloudVendorID})`);
                AssertEqual(controller.GetCallCount(CLI_AGY_DRIVER_CLASS), 0, 'VRF3: primary CLI driver must be skipped under Prod config');
                AssertEqual(controller.GetCallCount(CLI_CLAUDE_DRIVER_CLASS), 0, 'VRF3: secondary CLI driver must be skipped under Prod config');
                AssertEqual(controller.GetCallCount(CLOUD_DRIVER_CLASS), 1, 'VRF3: cloud API driver must be invoked once');

                // Sub-assertion: without configurationId and with apiKeys=[], ExecutePrompt must fail and never invoke keyless CLI drivers
                controller.Reset();
                const prompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, fx.AgnosticPromptID));
                Assert(prompt != null, 'VRF3(no-config): agnostic prompt not found in AIEngine cache');
                const unconfiguredParams = new AIPromptParams();
                unconfiguredParams.prompt = prompt!;
                unconfiguredParams.contextUser = ctx.User;
                unconfiguredParams.provider = ctx.Provider;
                unconfiguredParams.data = { topic: 'vrf3-no-config-no-keys' };
                unconfiguredParams.apiKeys = [];
                const runner = new AIPromptRunner();
                runner.Provider = ctx.Provider;
                const noKeyResult = await runner.ExecutePrompt(unconfiguredParams);
                await runner.WaitForPendingPromptRunSaves();

                AssertEqual(noKeyResult.success, false, 'VRF3(no-config): ExecutePrompt must fail without configurationId and without cloud API keys');
                AssertEqual(controller.GetCallCount(CLI_AGY_DRIVER_CLASS), 0, 'VRF3(no-config): keyless primary CLI driver must stay at 0 calls');
                AssertEqual(controller.GetCallCount(CLI_CLAUDE_DRIVER_CLASS), 0, 'VRF3(no-config): keyless secondary CLI driver must stay at 0 calls');
                AssertEqual(controller.GetCallCount(CLOUD_DRIVER_CLASS), 0, 'VRF3(no-config): cloud API driver must stay at 0 calls without keys');
            } finally {
                if (savedEnvOptIn !== undefined) {
                    process.env.MJ_ENABLE_CLI_HARNESS_LLMS = savedEnvOptIn;
                }
            }
        },
    },
    {
        Id: 'ai-config-vendor-ranking.VRF4',
        Name: 'VRF4: Pinned-vendor prompt honors pin under child OverridePinnedVendors=false and expands to CLI under OverridePinnedVendors=true',
        Fn: async (ctx: IntegrationCheckContext) => {
            const fx = requireFixture();
            const controller = IT239MockDriverController.Instance;

            // Part A: Child config inherits VendorPreferenceOrder but overrides OverridePinnedVendors=false -> honors cloud pin
            controller.Reset();
            const pinnedRun = await executeFixturePrompt(ctx, fx.SagePinnedPromptID, fx.DevChildConfigID, 'vrf4-honors-pin');
            AssertEqual(pinnedRun.Success, true, 'VRF4(A): pinned prompt must succeed under child config');
            AssertEqual(pinnedRun.PromptRun.Success, true, 'VRF4(A): persisted PromptRun Success must be true');
            Assert(
                UUIDsEqual(pinnedRun.PromptRun.VendorID, fx.CloudVendorID),
                `VRF4(A): persisted VendorID (${pinnedRun.PromptRun.VendorID}) must honor pinned cloud vendor (${fx.CloudVendorID})`
            );
            AssertEqual(controller.GetCallCount(CLI_AGY_DRIVER_CLASS), 0, 'VRF4(A): CLI driver must not run when OverridePinnedVendors=false');
            AssertEqual(controller.GetCallCount(CLOUD_DRIVER_CLASS), 1, 'VRF4(A): pinned cloud driver must run once');

            // Part B: Parent dev config has OverridePinnedVendors=true -> expands pin and routes to primary CLI vendor
            controller.Reset();
            const overrideRun = await executeFixturePrompt(ctx, fx.SagePinnedPromptID, fx.DevConfigID, 'vrf4-overrides-pin');
            AssertEqual(overrideRun.Success, true, 'VRF4(B): pinned prompt must succeed under dev config with OverridePinnedVendors=true');
            AssertEqual(overrideRun.PromptRun.Success, true, 'VRF4(B): persisted PromptRun Success must be true');
            Assert(
                UUIDsEqual(overrideRun.PromptRun.VendorID, fx.CliAgyVendorID),
                `VRF4(B): persisted VendorID (${overrideRun.PromptRun.VendorID}) must route to primary CLI vendor (${fx.CliAgyVendorID})`
            );
            AssertEqual(controller.GetCallCount(CLI_AGY_DRIVER_CLASS), 1, 'VRF4(B): primary CLI driver must run once when OverridePinnedVendors=true');
            AssertEqual(controller.GetCallCount(CLOUD_DRIVER_CLASS), 0, 'VRF4(B): cloud driver must not run when primary CLI succeeds');
        },
    },
    {
        Id: 'ai-config-vendor-ranking.VRF5',
        Name: 'VRF5: Live DB metadata verifies ParentID VendorPreferenceConfig inheritance and effort-agnostic Priority-0 shipped CLI vendor links',
        Fn: async () => {
            const fx = requireFixture();
            const resolved = AIEngine.Instance.GetVendorPreferenceConfig(fx.DevChildConfigID);
            Assert(resolved != null, 'VRF5: GetVendorPreferenceConfig(devChildConfig) must resolve non-null config');
            AssertDeepEqual(
                resolved!.VendorPreferenceOrder,
                [CLI_AGY_VENDOR_NAME, CLI_CLAUDE_VENDOR_NAME, CLOUD_VENDOR_NAME],
                'VRF5: child config must inherit VendorPreferenceOrder from parent dev config'
            );
            AssertEqual(resolved!.VendorPreferenceMode, 'Prefer', 'VRF5: child config must inherit VendorPreferenceMode=Prefer from parent');
            AssertEqual(resolved!.OverridePinnedVendors, false, 'VRF5: child config must override OverridePinnedVendors=false');

            const shippedCliVendorLower = new Set(SHIPPED_CLI_VENDOR_NAMES.map((name) => name.toLowerCase()));
            const cliVendorIds = new UUIDSet();
            for (const vendor of AIEngine.Instance.Vendors) {
                if (vendor.Name && shippedCliVendorLower.has(vendor.Name.trim().toLowerCase())) {
                    cliVendorIds.Add(vendor.ID);
                }
            }

            const modelsById = IndexByUUID(AIEngine.Instance.Models);
            const invalidLinks: string[] = [];
            for (const mv of AIEngine.Instance.ModelVendors) {
                if (!cliVendorIds.Has(mv.VendorID)) {
                    continue;
                }
                const model = modelsById.Get(mv.ModelID);
                const apiName = (mv.APIName ?? '').trim();
                if (HARDCODED_EFFORT_SUFFIX_PATTERN.test(apiName)) {
                    invalidLinks.push(`${mv.Vendor ?? mv.VendorID} -> ${model?.Name ?? mv.ModelID} has hardcoded effort suffix (${apiName})`);
                }
                if ((mv.Priority ?? 0) !== 0) {
                    invalidLinks.push(`${mv.Vendor ?? mv.VendorID} -> ${model?.Name ?? mv.ModelID} has non-zero Priority (${mv.Priority})`);
                }
            }
            AssertEqual(
                invalidLinks.length,
                0,
                `VRF5: shipped CLI vendor links must use effort-agnostic APINames and Priority=0; found: ${invalidLinks.join(', ')}`
            );
        },
    },
];

for (const check of AIConfigVendorRankingChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle('ai-config-vendor-ranking', {
    Setup: setupFixture,
    Teardown: teardownFixture,
});
