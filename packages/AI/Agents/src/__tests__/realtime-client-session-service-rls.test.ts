/**
 * Regression and security-boundary tests for {@link RealtimeClientSessionService} co-agent
 * `AIPromptRun` persistence under `rlsEnforcement.mode = 'sensitive'`.
 *
 * Exercises the real `createCoAgentObservabilityRun` -> `createCoAgentPromptRun` ->
 * `createCoAgentRunStep` -> `AccumulatePromptRunUsage` -> `FinalizeCoAgentRun` lifecycle
 * against an in-memory provider that enforces MJ's sensitive RLS rules (`UI: Own AI Agent Runs`,
 * `UI: Own AI Agent Run Steps`, `UI: Own AI Prompt Runs (Create)` on INSERT, and
 * `UI: Own AI Prompt Runs` on read-back / Load / Update).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as coreModule from '@memberjunction/core';
import { CompositeKey, DatabaseProviderBase, Metadata, UserInfo, WellKnownUserSource, type GetEntityObjectOptions, type IMetadataProvider } from '@memberjunction/core';
import type * as AiCorePlusModule from '@memberjunction/ai-core-plus';
import { MJAIAgentEntityExtended, MJAIAgentRunEntityExtended, MJAIPromptRunEntityExtended } from '@memberjunction/ai-core-plus';

type ResolvePromptRunUserIDFn = typeof AiCorePlusModule.ResolvePromptRunUserID;
type GetPromptRunLogEntityObjectFn = typeof AiCorePlusModule.GetPromptRunLogEntityObject;

const aiCorePlusSpies = vi.hoisted(() => ({
    resolvePromptRunUserID: vi.fn<ResolvePromptRunUserIDFn>(),
    getPromptRunLogEntityObject: vi.fn<GetPromptRunLogEntityObjectFn>(),
}));

vi.mock('@memberjunction/ai-core-plus', async (importOriginal) => {
    const actual = await importOriginal<typeof AiCorePlusModule>();
    aiCorePlusSpies.resolvePromptRunUserID.mockImplementation((params) => actual.ResolvePromptRunUserID(params));
    aiCorePlusSpies.getPromptRunLogEntityObject.mockImplementation((provider, contextUser) =>
        actual.GetPromptRunLogEntityObject(provider, contextUser),
    );
    return {
        ...actual,
        ResolvePromptRunUserID: aiCorePlusSpies.resolvePromptRunUserID,
        GetPromptRunLogEntityObject: aiCorePlusSpies.getPromptRunLogEntityObject,
    };
});
import { MJAIAgentRunStepEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { AgentRunWatchdog } from '../agent-run-watchdog';
import { RealtimeClientSessionService } from '../realtime/realtime-client-session-service';

interface AgentRunRow {
    ID: string;
    AgentID: string;
    Status: string;
    StartedAt: Date;
    CompletedAt?: Date;
    Success?: boolean;
    ErrorMessage?: string;
    AgentSessionID?: string;
    ConversationID?: string;
    UserID?: string | null;
    TotalPromptTokensUsed?: number;
    TotalCompletionTokensUsed?: number;
    TotalTokensUsed?: number;
    TotalCost?: number;
}

interface PromptRunRow {
    ID: string;
    PromptID: string;
    ModelID: string;
    VendorID: string;
    AgentID: string;
    UserID: string | null;
    RunAt: Date;
    RunType: string;
    Status: string;
    CompletedAt?: Date;
    Success?: boolean;
    ErrorMessage?: string;
    TokensPrompt: number | null;
    TokensCompletion: number | null;
    TokensUsed: number | null;
    Cost: number | null;
    TotalCost: number | null;
    CostCurrency: string | null;
    ModelSpecificResponseDetails: string | null;
    Messages: string | null;
}

interface AgentRunStepRow {
    ID: string;
    AgentRunID: string;
    StepNumber: number;
    StepType: string;
    StepName: string;
    TargetID: string | null;
    TargetLogID: string | null;
    Status: string;
    StartedAt: Date;
    CompletedAt?: Date;
    Success?: boolean;
    ErrorMessage?: string;
}

interface SensitiveRlsStore {
    mode: 'sensitive' | 'off';
    throwOnPromptRunSave: boolean;
    agentRuns: Map<string, AgentRunRow>;
    promptRuns: Map<string, PromptRunRow>;
    runSteps: Map<string, AgentRunStepRow>;
    nextSeq: number;
}

function createRlsStore(): SensitiveRlsStore {
    return {
        mode: 'sensitive',
        throwOnPromptRunSave: false,
        agentRuns: new Map<string, AgentRunRow>(),
        promptRuns: new Map<string, PromptRunRow>(),
        runSteps: new Map<string, AgentRunStepRow>(),
        nextSeq: 0,
    };
}

function makeUser(id: string, name: string, roles: string[]): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: name,
        Email: `${id}@example.com`,
        IsActive: true,
        Type: 'User',
        UserRoles: roles.map((roleName, idx) => ({
            UserID: id,
            RoleID: `role-${idx}-${roleName.toLowerCase()}`,
            Role: roleName,
        })),
    });
}

function makeCoAgent(id: string): MJAIAgentEntityExtended {
    const agent = Object.create(MJAIAgentEntityExtended.prototype) as MJAIAgentEntityExtended;
    Object.defineProperty(agent, 'ID', { value: id, enumerable: true });
    Object.defineProperty(agent, 'Name', { value: 'Realtime Co-Agent', enumerable: true });
    return agent;
}

function hasRole(user: UserInfo | undefined, roleName: string): boolean {
    if (!user?.UserRoles) {
        return false;
    }
    const target = roleName.trim().toLowerCase();
    return user.UserRoles.some((ur) => (ur.Role ?? '').trim().toLowerCase() === target);
}

function hasAiRunGrants(user: UserInfo | undefined): boolean {
    return (
        WellKnownUserSource.Instance.IsSystemUser(user) ||
        hasRole(user, 'UI') ||
        hasRole(user, 'Developer') ||
        hasRole(user, 'Integration')
    );
}

function canReadPromptRunUnderRls(store: SensitiveRlsStore, promptRunId: string, actor: UserInfo | undefined): boolean {
    if (store.mode === 'off' || WellKnownUserSource.Instance.IsSystemUser(actor)) {
        return true;
    }
    if (!actor || !hasAiRunGrants(actor)) {
        return false;
    }
    // Mirrors `UI: Own AI Prompt Runs`: ID IN (SELECT ars.TargetLogID FROM AIAgentRunStep ars INNER JOIN AIAgentRun ar ON ar.ID = ars.AgentRunID WHERE ars.StepType = 'Prompt' AND ars.TargetLogID IS NOT NULL AND ar.UserID = '{{UserID}}')
    for (const step of store.runSteps.values()) {
        if (step.StepType === 'Prompt' && step.TargetLogID && UUIDsEqual(step.TargetLogID, promptRunId)) {
            const parentRun = store.agentRuns.get(step.AgentRunID);
            if (parentRun?.UserID && UUIDsEqual(parentRun.UserID, actor.ID)) {
                return true;
            }
        }
    }
    return false;
}

function canCreatePromptRunUnderRls(store: SensitiveRlsStore, rowUserId: string | null | undefined, actor: UserInfo | undefined): boolean {
    if (store.mode === 'off' || WellKnownUserSource.Instance.IsSystemUser(actor)) {
        return true;
    }
    if (!actor || !hasAiRunGrants(actor) || !rowUserId) {
        return false;
    }
    // Mirrors `UI: Own AI Prompt Runs (Create)`: [UserID] = '{{UserID}}'
    return UUIDsEqual(rowUserId, actor.ID);
}

function canAccessAgentRunUnderRls(store: SensitiveRlsStore, rowUserId: string | null | undefined, actor: UserInfo | undefined): boolean {
    if (store.mode === 'off' || WellKnownUserSource.Instance.IsSystemUser(actor)) {
        return true;
    }
    if (!actor || !hasAiRunGrants(actor) || !rowUserId) {
        return false;
    }
    // Mirrors `UI: Own AI Agent Runs`: [UserID] = '{{UserID}}'
    return UUIDsEqual(rowUserId, actor.ID);
}

function canAccessRunStepUnderRls(store: SensitiveRlsStore, agentRunId: string, actor: UserInfo | undefined): boolean {
    if (store.mode === 'off' || WellKnownUserSource.Instance.IsSystemUser(actor)) {
        return true;
    }
    if (!actor || !hasAiRunGrants(actor)) {
        return false;
    }
    const parentRun = store.agentRuns.get(agentRunId);
    return Boolean(parentRun?.UserID && UUIDsEqual(parentRun.UserID, actor.ID));
}

function createAgentRunEntity(store: SensitiveRlsStore, actor: UserInfo | undefined): MJAIAgentRunEntityExtended {
    let dirty = false;
    const state: AgentRunRow = {
        ID: '',
        AgentID: '',
        Status: 'Running',
        StartedAt: new Date(),
    };
    const latestResult = { CompleteMessage: '' };
    const entity = Object.create(MJAIAgentRunEntityExtended.prototype) as MJAIAgentRunEntityExtended;
    Object.defineProperties(entity, {
        LatestResult: { get: () => latestResult },
        Dirty: { get: () => dirty },
        ID: { get: () => state.ID, set: (v: string) => { state.ID = v; dirty = true; } },
        AgentID: { get: () => state.AgentID, set: (v: string) => { state.AgentID = v; dirty = true; } },
        Status: { get: () => state.Status, set: (v: string) => { state.Status = v; dirty = true; } },
        StartedAt: { get: () => state.StartedAt, set: (v: Date) => { state.StartedAt = v; dirty = true; } },
        CompletedAt: { get: () => state.CompletedAt, set: (v: Date | undefined) => { state.CompletedAt = v; dirty = true; } },
        Success: { get: () => state.Success, set: (v: boolean | undefined) => { state.Success = v; dirty = true; } },
        ErrorMessage: { get: () => state.ErrorMessage, set: (v: string | undefined) => { state.ErrorMessage = v; dirty = true; } },
        AgentSessionID: { get: () => state.AgentSessionID, set: (v: string | undefined) => { state.AgentSessionID = v; dirty = true; } },
        ConversationID: { get: () => state.ConversationID, set: (v: string | undefined) => { state.ConversationID = v; dirty = true; } },
        UserID: { get: () => state.UserID ?? null, set: (v: string | null | undefined) => { state.UserID = v; dirty = true; } },
        TotalPromptTokensUsed: { get: () => state.TotalPromptTokensUsed, set: (v: number | undefined) => { state.TotalPromptTokensUsed = v; dirty = true; } },
        TotalCompletionTokensUsed: { get: () => state.TotalCompletionTokensUsed, set: (v: number | undefined) => { state.TotalCompletionTokensUsed = v; dirty = true; } },
        TotalTokensUsed: { get: () => state.TotalTokensUsed, set: (v: number | undefined) => { state.TotalTokensUsed = v; dirty = true; } },
        TotalCost: { get: () => state.TotalCost, set: (v: number | undefined) => { state.TotalCost = v; dirty = true; } },
        NewRecord: {
            value: () => {
                dirty = true;
                state.ID = `agent-run-${++store.nextSeq}`;
            },
        },
        Load: {
            value: async (id: string): Promise<boolean> => {
                const found = store.agentRuns.get(id);
                if (!found || !canAccessAgentRunUnderRls(store, found.UserID, actor)) {
                    return false;
                }
                Object.assign(state, found);
                dirty = false;
                return true;
            },
        },
        Save: {
            value: async (): Promise<boolean> => {
                if (!hasAiRunGrants(actor)) {
                    latestResult.CompleteMessage = 'Permission denied: caller lacks Create/Update on MJ: AI Agent Runs';
                    return false;
                }
                if (!canAccessAgentRunUnderRls(store, state.UserID, actor)) {
                    latestResult.CompleteMessage = 'RLS policy denied write on MJ: AI Agent Runs';
                    return false;
                }
                store.agentRuns.set(state.ID, { ...state });
                dirty = false;
                return true;
            },
        },
    });
    return entity;
}

function createPromptRunEntity(store: SensitiveRlsStore, actor: UserInfo | undefined): MJAIPromptRunEntityExtended {
    let isNew = false;
    const state: PromptRunRow = {
        ID: '',
        PromptID: '',
        ModelID: '',
        VendorID: '',
        AgentID: '',
        UserID: null,
        RunAt: new Date(),
        RunType: 'Single',
        Status: 'Running',
        TokensPrompt: null,
        TokensCompletion: null,
        TokensUsed: null,
        Cost: null,
        TotalCost: null,
        CostCurrency: null,
        ModelSpecificResponseDetails: null,
        Messages: null,
    };
    const latestResult = { CompleteMessage: '' };
    const entity = Object.create(MJAIPromptRunEntityExtended.prototype) as MJAIPromptRunEntityExtended;
    Object.defineProperties(entity, {
        LatestResult: { get: () => latestResult },
        ID: { get: () => state.ID, set: (v: string) => { state.ID = v; } },
        PromptID: { get: () => state.PromptID, set: (v: string) => { state.PromptID = v; } },
        ModelID: { get: () => state.ModelID, set: (v: string) => { state.ModelID = v; } },
        VendorID: { get: () => state.VendorID, set: (v: string) => { state.VendorID = v; } },
        AgentID: { get: () => state.AgentID, set: (v: string) => { state.AgentID = v; } },
        UserID: { get: () => state.UserID, set: (v: string | null) => { state.UserID = v; } },
        RunAt: { get: () => state.RunAt, set: (v: Date) => { state.RunAt = v; } },
        RunType: { get: () => state.RunType, set: (v: string) => { state.RunType = v; } },
        Status: { get: () => state.Status, set: (v: string) => { state.Status = v; } },
        CompletedAt: { get: () => state.CompletedAt, set: (v: Date | undefined) => { state.CompletedAt = v; } },
        Success: { get: () => state.Success, set: (v: boolean | undefined) => { state.Success = v; } },
        ErrorMessage: { get: () => state.ErrorMessage, set: (v: string | undefined) => { state.ErrorMessage = v; } },
        TokensPrompt: { get: () => state.TokensPrompt, set: (v: number | null) => { state.TokensPrompt = v; } },
        TokensCompletion: { get: () => state.TokensCompletion, set: (v: number | null) => { state.TokensCompletion = v; } },
        TokensUsed: { get: () => state.TokensUsed, set: (v: number | null) => { state.TokensUsed = v; } },
        Cost: { get: () => state.Cost, set: (v: number | null) => { state.Cost = v; } },
        TotalCost: { get: () => state.TotalCost, set: (v: number | null) => { state.TotalCost = v; } },
        CostCurrency: { get: () => state.CostCurrency, set: (v: string | null) => { state.CostCurrency = v; } },
        ModelSpecificResponseDetails: {
            get: () => state.ModelSpecificResponseDetails,
            set: (v: string | null) => { state.ModelSpecificResponseDetails = v; },
        },
        Messages: { get: () => state.Messages, set: (v: string | null) => { state.Messages = v; } },
        NewRecord: {
            value: () => {
                isNew = true;
                state.ID = `prompt-run-${++store.nextSeq}`;
            },
        },
        Load: {
            value: async (id: string): Promise<boolean> => {
                const found = store.promptRuns.get(id);
                if (!found || !canReadPromptRunUnderRls(store, id, actor)) {
                    return false;
                }
                Object.assign(state, found);
                isNew = false;
                return true;
            },
        },
        Save: {
            value: async (): Promise<boolean> => {
                if (store.throwOnPromptRunSave) {
                    throw new Error('Sensitive RLS read-back aborted transaction');
                }
                if (!hasAiRunGrants(actor)) {
                    latestResult.CompleteMessage = 'Permission denied: caller lacks Create/Update on MJ: AI Prompt Runs';
                    return false;
                }
                if (isNew) {
                    if (!canCreatePromptRunUnderRls(store, state.UserID, actor)) {
                        latestResult.CompleteMessage = 'Create RLS filter UI: Own AI Prompt Runs (Create) denied insert';
                        return false;
                    }
                    // Simulate SQL Server spCreateAIPromptRun / PG INSERT read-back through vwAIPromptRuns (`UI: Own AI Prompt Runs`)
                    store.promptRuns.set(state.ID, { ...state });
                    if (!canReadPromptRunUnderRls(store, state.ID, actor)) {
                        latestResult.CompleteMessage = 'Error creating new record, no rows returned from SQL';
                        return false;
                    }
                    isNew = false;
                    return true;
                }

                if (!canReadPromptRunUnderRls(store, state.ID, actor)) {
                    latestResult.CompleteMessage = 'Update RLS filter UI: Own AI Prompt Runs denied update';
                    return false;
                }

                // Simulate MJAIPromptRunEntityServer.Save cost calculation on completion
                if (state.CompletedAt && (state.Cost == null || state.Cost === 0) && (state.TokensUsed ?? 0) > 0 && state.ModelID && state.VendorID) {
                    const inputTokens = state.TokensPrompt ?? 0;
                    const outputTokens = state.TokensCompletion ?? 0;
                    const computedCost = Number(((inputTokens * 0.000001) + (outputTokens * 0.000004)).toFixed(6));
                    state.Cost = computedCost;
                    state.TotalCost = computedCost;
                    state.CostCurrency = 'USD';
                }

                store.promptRuns.set(state.ID, { ...state });
                return true;
            },
        },
    });
    return entity;
}

function createRunStepEntity(store: SensitiveRlsStore, actor: UserInfo | undefined): MJAIAgentRunStepEntity {
    const state: AgentRunStepRow = {
        ID: '',
        AgentRunID: '',
        StepNumber: 1,
        StepType: 'Prompt',
        StepName: '',
        TargetID: null,
        TargetLogID: null,
        Status: 'Running',
        StartedAt: new Date(),
    };
    const latestResult = { CompleteMessage: '' };
    const entity = Object.create(MJAIAgentRunStepEntity.prototype) as MJAIAgentRunStepEntity;
    Object.defineProperties(entity, {
        LatestResult: { get: () => latestResult },
        ID: { get: () => state.ID, set: (v: string) => { state.ID = v; } },
        AgentRunID: { get: () => state.AgentRunID, set: (v: string) => { state.AgentRunID = v; } },
        StepNumber: { get: () => state.StepNumber, set: (v: number) => { state.StepNumber = v; } },
        StepType: { get: () => state.StepType, set: (v: string) => { state.StepType = v; } },
        StepName: { get: () => state.StepName, set: (v: string) => { state.StepName = v; } },
        TargetID: { get: () => state.TargetID, set: (v: string | null) => { state.TargetID = v; } },
        TargetLogID: { get: () => state.TargetLogID, set: (v: string | null) => { state.TargetLogID = v; } },
        Status: { get: () => state.Status, set: (v: string) => { state.Status = v; } },
        StartedAt: { get: () => state.StartedAt, set: (v: Date) => { state.StartedAt = v; } },
        CompletedAt: { get: () => state.CompletedAt, set: (v: Date | undefined) => { state.CompletedAt = v; } },
        Success: { get: () => state.Success, set: (v: boolean | undefined) => { state.Success = v; } },
        ErrorMessage: { get: () => state.ErrorMessage, set: (v: string | undefined) => { state.ErrorMessage = v; } },
        NewRecord: {
            value: () => {
                state.ID = `run-step-${++store.nextSeq}`;
            },
        },
        Load: {
            value: async (id: string): Promise<boolean> => {
                const found = store.runSteps.get(id);
                if (!found || !canAccessRunStepUnderRls(store, found.AgentRunID, actor)) {
                    return false;
                }
                Object.assign(state, found);
                return true;
            },
        },
        Save: {
            value: async (): Promise<boolean> => {
                if (!hasAiRunGrants(actor)) {
                    latestResult.CompleteMessage = 'Permission denied: caller lacks Create/Update on MJ: AI Agent Run Steps';
                    return false;
                }
                if (!canAccessRunStepUnderRls(store, state.AgentRunID, actor)) {
                    latestResult.CompleteMessage = 'RLS policy UI: Own AI Agent Run Steps denied write';
                    return false;
                }
                store.runSteps.set(state.ID, { ...state });
                return true;
            },
        },
    });
    return entity;
}

function makeSensitiveRlsProvider(store: SensitiveRlsStore): DatabaseProviderBase {
    const prov = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
    Object.defineProperty(prov, 'GetEntityObject', {
        configurable: true,
        writable: true,
        value: async (entityName: string, loadKeyOrUser?: CompositeKey | GetEntityObjectOptions | UserInfo, thirdArgUser?: UserInfo) => {
            const contextUser = loadKeyOrUser instanceof UserInfo ? loadKeyOrUser : thirdArgUser;
            if (entityName === 'MJ: AI Agent Runs') {
                return createAgentRunEntity(store, contextUser);
            }
            if (entityName === 'MJ: AI Prompt Runs') {
                return createPromptRunEntity(store, contextUser);
            }
            if (entityName === 'MJ: AI Agent Run Steps') {
                return createRunStepEntity(store, contextUser);
            }
            throw new Error(`Unexpected entity requested in RLS test provider: ${entityName}`);
        },
    });
    return prov;
}

class ExposedObsService extends RealtimeClientSessionService {
    public CreateCoAgentObservabilityRun(
        coAgent: MJAIAgentEntityExtended,
        promptID: string | null,
        modelID: string,
        vendorID: string,
        userID: string | undefined,
        agentSessionID: string,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        conversationID?: string,
    ): Promise<{ CoAgentRunID: string; PromptRunID?: string; CoAgentRunStepID?: string } | null> {
        return this.createCoAgentObservabilityRun(
            coAgent,
            promptID,
            modelID,
            vendorID,
            userID,
            agentSessionID,
            contextUser,
            provider,
            conversationID,
        );
    }
}

describe('RealtimeClientSessionService co-agent AIPromptRun persistence under rlsEnforcement.mode=sensitive', () => {
    const systemUser = makeUser('system-user-001', 'System', ['Admin']);
    const uiUser = makeUser('ui-user-001', 'UI Operator', ['UI']);
    const otherUiUser = makeUser('ui-user-002', 'Other UI User', ['UI']);
    const anonUser = makeUser('anon-user-001', 'Anonymous Visitor', []);
    let prevSystemUserFn: WellKnownUserSource['GetSystemUser'];
    let prevIsSystemUserFn: WellKnownUserSource['IsSystemUser'];

    beforeEach(() => {
        prevSystemUserFn = WellKnownUserSource.Instance.GetSystemUser.bind(WellKnownUserSource.Instance);
        prevIsSystemUserFn = WellKnownUserSource.Instance.IsSystemUser.bind(WellKnownUserSource.Instance);
        WellKnownUserSource.Instance.IsSystemUser = (u) => Boolean(u && UUIDsEqual(u.ID, systemUser.ID));
        WellKnownUserSource.Instance.GetSystemUser = async () => systemUser;
        vi.spyOn(AgentRunWatchdog.Instance, 'Track').mockImplementation(() => undefined);
        vi.spyOn(AgentRunWatchdog.Instance, 'Untrack').mockImplementation(() => undefined);
    });

    afterEach(() => {
        WellKnownUserSource.Instance.GetSystemUser = prevSystemUserFn;
        WellKnownUserSource.Instance.IsSystemUser = prevIsSystemUserFn;
        vi.restoreAllMocks();
    });

    it('reproduces why bare user GetEntityObject fails read-back before createCoAgentRunStep links TargetLogID', async () => {
        const store = createRlsStore();
        const provider = makeSensitiveRlsProvider(store);

        const directAsUiUser = await provider.GetEntityObject<MJAIPromptRunEntityExtended>('MJ: AI Prompt Runs', uiUser);
        directAsUiUser.NewRecord();
        directAsUiUser.PromptID = 'prompt-1';
        directAsUiUser.ModelID = 'model-1';
        directAsUiUser.VendorID = 'vendor-1';
        directAsUiUser.AgentID = 'co-agent-1';
        directAsUiUser.UserID = uiUser.ID;
        directAsUiUser.Status = 'Running';

        const saved = await directAsUiUser.Save();
        expect(saved).toBe(false);
        expect(directAsUiUser.LatestResult.CompleteMessage).toContain('no rows returned');
    });

    it('persists co-agent AIPromptRun, accumulates token/modality usage, computes cost, and rolls up onto AIAgentRun under sensitive RLS', async () => {
        const store = createRlsStore();
        const provider = makeSensitiveRlsProvider(store);
        const svc = new ExposedObsService();

        const obs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            uiUser.ID,
            'session-1',
            uiUser,
            provider,
            'conv-1',
        );

        expect(obs).not.toBeNull();
        expect(obs?.CoAgentRunID).toBeTruthy();
        expect(obs?.PromptRunID).toBeTruthy();
        expect(obs?.CoAgentRunStepID).toBeTruthy();

        const createdPromptRun = store.promptRuns.get(obs!.PromptRunID!);
        expect(createdPromptRun?.UserID).toBe(uiUser.ID);
        expect(createdPromptRun?.Status).toBe('Running');

        // Accumulate usage as the UI user — now admitted by UI: Own AI Prompt Runs via the linked AIAgentRunStep
        const usageOk = await svc.AccumulatePromptRunUsage(
            obs!.PromptRunID!,
            1_000,
            250,
            uiUser,
            provider,
            { Input: { AudioTokens: 600 }, Output: { AudioTokens: 250 } },
        );
        expect(usageOk).toBe(true);

        // Finalize stamps CompletedAt, calculates cost on AIPromptRun, and rolls up tokens + cost onto AIAgentRun
        await svc.FinalizeCoAgentRun(obs!.CoAgentRunID, obs!.PromptRunID!, uiUser, provider, true, obs!.CoAgentRunStepID!);

        const finalizedPromptRun = store.promptRuns.get(obs!.PromptRunID!);
        expect(finalizedPromptRun?.Status).toBe('Completed');
        expect(finalizedPromptRun?.Success).toBe(true);
        expect(finalizedPromptRun?.TokensPrompt).toBe(1_000);
        expect(finalizedPromptRun?.TokensCompletion).toBe(250);
        expect(finalizedPromptRun?.TokensUsed).toBe(1_250);
        expect(finalizedPromptRun?.Cost).toBeCloseTo(0.002, 6);
        expect(finalizedPromptRun?.TotalCost).toBeCloseTo(0.002, 6);
        expect(finalizedPromptRun?.CostCurrency).toBe('USD');

        const finalizedAgentRun = store.agentRuns.get(obs!.CoAgentRunID);
        expect(finalizedAgentRun?.Status).toBe('Completed');
        expect(finalizedAgentRun?.TotalPromptTokensUsed).toBe(1_000);
        expect(finalizedAgentRun?.TotalCompletionTokensUsed).toBe(250);
        expect(finalizedAgentRun?.TotalTokensUsed).toBe(1_250);
        expect(finalizedAgentRun?.TotalCost).toBeCloseTo(0.002, 6);
    });

    it('propagates explicit userID onto co-agent AIPromptRun when elevated contextUser runs on behalf of a visitor/user', async () => {
        const store = createRlsStore();
        const provider = makeSensitiveRlsProvider(store);
        const svc = new ExposedObsService();

        const obs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            'visitor-user-42',
            'session-elevated',
            systemUser,
            provider,
            'conv-elevated',
        );

        expect(obs?.PromptRunID).toBeTruthy();
        expect(store.agentRuns.get(obs!.CoAgentRunID)?.UserID).toBe('visitor-user-42');
        expect(store.promptRuns.get(obs!.PromptRunID!)?.UserID).toBe('visitor-user-42');
    });

    it('invokes ResolvePromptRunUserID({ UserID: userID, ContextUser: contextUser }) and GetPromptRunLogEntityObject for sensitive-RLS read-back', async () => {
        const store = createRlsStore();
        const baseProvider = makeSensitiveRlsProvider(store);
        const getEntitySpy = vi.spyOn(baseProvider, 'GetEntityObject');
        aiCorePlusSpies.resolvePromptRunUserID.mockClear();
        aiCorePlusSpies.getPromptRunLogEntityObject.mockClear();
        const svc = new ExposedObsService();

        // 1. Elevated contextUser with explicit visitor userID: must forward UserID to ResolvePromptRunUserID
        const elevatedObs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            'visitor-user-99',
            'session-spy-elevated',
            systemUser,
            baseProvider,
        );
        expect(elevatedObs?.PromptRunID).toBeTruthy();
        expect(aiCorePlusSpies.resolvePromptRunUserID).toHaveBeenCalledWith({ UserID: 'visitor-user-99', ContextUser: systemUser });
        expect(aiCorePlusSpies.getPromptRunLogEntityObject).toHaveBeenCalledWith(baseProvider, systemUser);
        expect(store.promptRuns.get(elevatedObs!.PromptRunID!)?.UserID).toBe('visitor-user-99');

        aiCorePlusSpies.resolvePromptRunUserID.mockClear();
        aiCorePlusSpies.getPromptRunLogEntityObject.mockClear();
        getEntitySpy.mockClear();

        // 2. UI user context: must write AIPromptRun via GetPromptRunLogEntityObject (using systemUser for sensitive-RLS read-back)
        //    rather than bare provider.GetEntityObject('MJ: AI Prompt Runs', uiUser) which fails INSERT read-back.
        const uiObs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            uiUser.ID,
            'session-spy-ui',
            uiUser,
            baseProvider,
        );
        expect(uiObs?.PromptRunID).toBeTruthy();
        expect(aiCorePlusSpies.resolvePromptRunUserID).toHaveBeenCalledWith({ UserID: uiUser.ID, ContextUser: uiUser });
        expect(aiCorePlusSpies.getPromptRunLogEntityObject).toHaveBeenCalledWith(baseProvider, uiUser);
        expect(getEntitySpy).toHaveBeenCalledWith('MJ: AI Prompt Runs', systemUser);
        expect(getEntitySpy).not.toHaveBeenCalledWith('MJ: AI Prompt Runs', uiUser);
    });

    it('contains thrown errors in createCoAgentPromptRun best-effort without breaking session preparation', async () => {
        const store = createRlsStore();
        store.throwOnPromptRunSave = true;
        const provider = makeSensitiveRlsProvider(store);
        const logError = vi.spyOn(coreModule, 'LogError').mockImplementation(() => undefined);
        const svc = new ExposedObsService();

        const obs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            uiUser.ID,
            'session-throw',
            uiUser,
            provider,
        );

        expect(obs).not.toBeNull();
        expect(obs?.CoAgentRunID).toBeTruthy();
        expect(obs?.PromptRunID).toBeUndefined();
        expect(obs?.CoAgentRunStepID).toBeTruthy();
        expect(logError).toHaveBeenCalled();
    });

    it('unwraps a Metadata provider wrapper when creating the co-agent prompt run under sensitive RLS', async () => {
        const store = createRlsStore();
        const realProvider = makeSensitiveRlsProvider(store);
        const prevGlobalProvider = Metadata.Provider;
        Metadata.Provider = realProvider;
        try {
            const wrapper = new Metadata();
            const svc = new ExposedObsService();

            const obs = await svc.CreateCoAgentObservabilityRun(
                makeCoAgent('co-agent-1'),
                'prompt-1',
                'model-1',
                'vendor-1',
                uiUser.ID,
                'session-md-wrapper',
                uiUser,
                wrapper,
            );

            expect(obs?.PromptRunID).toBeTruthy();
            expect(store.promptRuns.get(obs!.PromptRunID!)?.UserID).toBe(uiUser.ID);
        } finally {
            Metadata.Provider = prevGlobalProvider;
        }
    });

    it('enforces sensitive RLS boundaries: refuses cross-user updates, unlinked runs, and roleless anonymous creation', async () => {
        const store = createRlsStore();
        const provider = makeSensitiveRlsProvider(store);
        const logError = vi.spyOn(coreModule, 'LogError').mockImplementation(() => undefined);
        const svc = new ExposedObsService();

        const obs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            uiUser.ID,
            'session-boundary',
            uiUser,
            provider,
        );
        expect(obs?.PromptRunID).toBeTruthy();

        // Cross-user isolation: another UI user must be refused by UI: Own AI Prompt Runs
        const crossUserUsage = await svc.AccumulatePromptRunUsage(obs!.PromptRunID!, 500, 100, otherUiUser, provider);
        expect(crossUserUsage).toBe(false);
        await svc.FinalizeCoAgentRun(obs!.CoAgentRunID, obs!.PromptRunID!, otherUiUser, provider, false);
        expect(store.promptRuns.get(obs!.PromptRunID!)?.Status).toBe('Running');
        expect(store.promptRuns.get(obs!.PromptRunID!)?.TokensUsed).toBeNull();

        // Unlinked standalone prompt run: UI user cannot load or update it even if UserID matches
        store.promptRuns.set('standalone-pr-1', {
            ID: 'standalone-pr-1',
            PromptID: 'prompt-1',
            ModelID: 'model-1',
            VendorID: 'vendor-1',
            AgentID: 'co-agent-1',
            UserID: uiUser.ID,
            RunAt: new Date(),
            RunType: 'Single',
            Status: 'Running',
            TokensPrompt: null,
            TokensCompletion: null,
            TokensUsed: null,
            Cost: null,
            TotalCost: null,
            CostCurrency: null,
            ModelSpecificResponseDetails: null,
            Messages: null,
        });
        const unlinkedUsage = await svc.AccumulatePromptRunUsage('standalone-pr-1', 100, 50, uiUser, provider);
        expect(unlinkedUsage).toBe(false);

        // Zero-role anonymous user cannot create runs
        const anonObs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            anonUser.ID,
            'session-anon',
            anonUser,
            provider,
        );
        expect(anonObs).toBeNull();
        expect(logError).toHaveBeenCalled();

        // Null promptID skips prompt run cleanly
        const noPromptObs = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            null,
            'model-1',
            'vendor-1',
            uiUser.ID,
            'session-no-prompt',
            uiUser,
            provider,
        );
        expect(noPromptObs).toEqual({
            CoAgentRunID: expect.any(String),
            PromptRunID: undefined,
            CoAgentRunStepID: undefined,
        });
    });

    it('attributes contextUser.ID when userID is omitted and fails closed on usage accumulation if step linkage was not saved', async () => {
        const store = createRlsStore();
        const baseProvider = makeSensitiveRlsProvider(store);
        const logError = vi.spyOn(coreModule, 'LogError').mockImplementation(() => undefined);
        const svc = new ExposedObsService();

        // Elevated context with omitted userID attributes contextUser.ID on AIPromptRun
        const elevatedNoUser = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            undefined,
            'session-omitted-user',
            systemUser,
            baseProvider,
        );
        expect(elevatedNoUser?.PromptRunID).toBeTruthy();
        expect(store.promptRuns.get(elevatedNoUser!.PromptRunID!)?.UserID).toBe(systemUser.ID);

        // Simulate AIAgentRunStep failing to save: AIPromptRun still persists via GetPromptRunLogEntityObject,
        // while subsequent UI-user usage writes fail closed because UI: Own AI Prompt Runs requires the step link.
        const stepFailProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(stepFailProvider, 'GetEntityObject', {
            value: async (entityName: string, loadKeyOrUser?: CompositeKey | GetEntityObjectOptions | UserInfo, thirdArgUser?: UserInfo) => {
                if (entityName === 'MJ: AI Agent Run Steps') {
                    const failingStep = await baseProvider.GetEntityObject<MJAIAgentRunStepEntity>(entityName, loadKeyOrUser as UserInfo);
                    Object.defineProperty(failingStep, 'Save', { value: async () => false });
                    return failingStep;
                }
                return baseProvider.GetEntityObject(entityName, loadKeyOrUser as CompositeKey, thirdArgUser);
            },
        });

        const obsWithoutStep = await svc.CreateCoAgentObservabilityRun(
            makeCoAgent('co-agent-1'),
            'prompt-1',
            'model-1',
            'vendor-1',
            uiUser.ID,
            'session-step-fail',
            uiUser,
            stepFailProvider,
        );
        expect(obsWithoutStep?.CoAgentRunID).toBeTruthy();
        expect(obsWithoutStep?.PromptRunID).toBeTruthy();
        expect(obsWithoutStep?.CoAgentRunStepID).toBeUndefined();

        const blockedAccum = await svc.AccumulatePromptRunUsage(obsWithoutStep!.PromptRunID!, 250, 50, uiUser, baseProvider);
        expect(blockedAccum).toBe(false);
        expect(logError).toHaveBeenCalled();
    });
});
