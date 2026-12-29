import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ExecuteAgentResult, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import {
    ExecuteConfiguredFlowWorkflow,
    ResolveApplicationIdByName,
} from '../ConfiguredWorkflowExecutor';

const FLOW_TYPE_ID = '11111111-1111-4111-8111-111111111111';
const CANONICAL_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const CUSTOM_AGENT_ID = '33333333-3333-4333-8333-333333333333';
const KH_APP_ID = '44444444-4444-4444-8444-444444444444';

const claireUser = {
    ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
} as unknown as UserInfo;

function makeProvider(options: {
    agents?: Array<Partial<MJAIAgentEntityExtended>>;
    settings?: Array<{ ID: string; ApplicationID: string | null; Name: string; Value: string | null }>;
    applications?: Array<{ ID: string; Name: string }>;
}): IMetadataProvider {
    const agents = options.agents ?? [];
    const settings = options.settings ?? [];
    const applications = options.applications ?? [];

    return {
        Applications: applications,
        RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Application Settings') {
                return { Success: true, Results: settings };
            }
            if (params.EntityName === 'MJ: AI Agent Types') {
                return { Success: true, Results: [{ ID: FLOW_TYPE_ID, Name: 'Flow' }] };
            }
            if (params.EntityName === 'MJ: Applications') {
                return { Success: true, Results: applications };
            }
            if (params.EntityName === 'MJ: AI Agents') {
                const filter = (params.ExtraFilter ?? '').toLowerCase();
                const matched = agents.filter((a) => {
                    const idMatch = a.ID && filter.includes(a.ID.toLowerCase());
                    const nameMatch = a.Name && filter.includes(a.Name.toLowerCase());
                    return Boolean(idMatch || nameMatch);
                });
                return { Success: true, Results: matched };
            }
            return { Success: true, Results: [] };
        }),
    } as unknown as IMetadataProvider;
}

describe('ExecuteConfiguredFlowWorkflow', () => {
    it('resolves canonical Flow workflow by name and runs AgentRunner with typed payload', async () => {
        const provider = makeProvider({
            agents: [
                {
                    ID: CANONICAL_AGENT_ID,
                    Name: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
                    Status: 'Active',
                    TypeID: FLOW_TYPE_ID,
                },
            ],
            applications: [{ ID: KH_APP_ID, Name: 'Knowledge Hub' }],
        });

        const runAgent = vi.fn(async (params) => ({
            success: true,
            agentRun: { ID: 'run-icf-1' },
            payload: { ...(params.payload ?? {}), Completed: true },
        }) as unknown as ExecuteAgentResult<{ SourceID: string; Completed?: boolean }>);

        const res = await ExecuteConfiguredFlowWorkflow({
            Provider: provider,
            ContextUser: claireUser,
            SettingName: 'KnowledgeHub.IngestionWorkflow',
            DefaultWorkflowName: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
            ApplicationName: 'Knowledge Hub',
            Payload: { SourceID: 'icf-source-1' },
            RunAgent: runAgent,
        });

        expect(res.Success).toBe(true);
        expect(res.Executed).toBe(true);
        expect(res.FallbackUsed).toBe(false);
        expect(res.WorkflowAgentID).toBe(CANONICAL_AGENT_ID);
        expect(res.ResolutionSource).toBe('canonical-name-fallback');
        expect(res.AgentRunID).toBe('run-icf-1');
        expect(res.Payload).toEqual({ SourceID: 'icf-source-1', Completed: true });
        expect(runAgent).toHaveBeenCalledTimes(1);
    });

    it('honors custom org Application Setting override (by UUID) ahead of canonical default', async () => {
        const provider = makeProvider({
            agents: [
                {
                    ID: CANONICAL_AGENT_ID,
                    Name: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
                    Status: 'Active',
                    TypeID: FLOW_TYPE_ID,
                },
                {
                    ID: CUSTOM_AGENT_ID,
                    Name: 'ICF Custom Cheese Knowledge Flow',
                    Status: 'Active',
                    TypeID: FLOW_TYPE_ID,
                },
            ],
            settings: [
                {
                    ID: 'set-1',
                    ApplicationID: null,
                    Name: 'KnowledgeHub.IngestionWorkflow',
                    Value: CUSTOM_AGENT_ID,
                },
            ],
        });

        const runAgent = vi.fn(async (params) => ({
            success: true,
            agentRun: { ID: 'run-custom-1' },
            payload: params.payload,
        }) as unknown as ExecuteAgentResult<{ Mode: string }>);

        const res = await ExecuteConfiguredFlowWorkflow({
            Provider: provider,
            ContextUser: claireUser,
            SettingName: 'KnowledgeHub.IngestionWorkflow',
            DefaultWorkflowName: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
            Payload: { Mode: 'Custom' },
            RunAgent: runAgent,
        });

        expect(res.Success).toBe(true);
        expect(res.WorkflowAgentID).toBe(CUSTOM_AGENT_ID);
        expect(res.WorkflowAgentName).toBe('ICF Custom Cheese Knowledge Flow');
        expect(res.ResolutionSource).toBe('application-setting-id');
    });

    it('skips cleanly when explicitly disabled via setting token and NEVER calls fallback', async () => {
        const provider = makeProvider({
            settings: [
                {
                    ID: 'set-2',
                    ApplicationID: null,
                    Name: 'KnowledgeHub.IngestionWorkflow',
                    Value: 'disabled',
                },
            ],
        });
        const fallback = vi.fn(async () => ({ Used: true }));

        const res = await ExecuteConfiguredFlowWorkflow({
            Provider: provider,
            ContextUser: claireUser,
            SettingName: 'KnowledgeHub.IngestionWorkflow',
            DefaultWorkflowName: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
            Payload: {},
            OnUnseededFallback: fallback,
        });

        expect(res.Success).toBe(true);
        expect(res.Executed).toBe(false);
        expect(res.DisabledBySetting).toBe(true);
        expect(res.ErrorCode).toBe('WORKFLOW_DISABLED_BY_SETTING');
        expect(fallback).not.toHaveBeenCalled();
    });

    it('fails closed when org setting points to a missing workflow and NEVER silently runs fallback', async () => {
        const provider = makeProvider({
            settings: [
                {
                    ID: 'set-3',
                    ApplicationID: null,
                    Name: 'KnowledgeHub.IngestionWorkflow',
                    Value: 'Nonexistent ICF Flow',
                },
            ],
        });
        const fallback = vi.fn(async () => ({ Used: true }));

        const res = await ExecuteConfiguredFlowWorkflow({
            Provider: provider,
            ContextUser: claireUser,
            SettingName: 'KnowledgeHub.IngestionWorkflow',
            DefaultWorkflowName: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
            Payload: {},
            OnUnseededFallback: fallback,
        });

        expect(res.Success).toBe(false);
        expect(res.Executed).toBe(false);
        expect(res.IsMisconfigured).toBe(true);
        expect(res.ErrorCode).toBe('SETTING_WORKFLOW_NOT_FOUND');
        expect(fallback).not.toHaveBeenCalled();
    });

    it('invokes OnUnseededFallback ONLY when canonical workflow is unseeded', async () => {
        const provider = makeProvider({ agents: [] });
        const fallback = vi.fn(async () => ({ Synced: 3 }));

        const res = await ExecuteConfiguredFlowWorkflow({
            Provider: provider,
            ContextUser: claireUser,
            SettingName: 'KnowledgeHub.IngestionWorkflow',
            DefaultWorkflowName: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
            Payload: {},
            OnUnseededFallback: fallback,
        });

        expect(res.Success).toBe(true);
        expect(res.Executed).toBe(true);
        expect(res.FallbackUsed).toBe(true);
        expect(res.FallbackResult).toEqual({ Synced: 3 });
        expect(fallback).toHaveBeenCalledTimes(1);
    });

    it('aborts cleanly before resolution when AbortSignal is already aborted', async () => {
        const controller = new AbortController();
        controller.abort();
        const provider = makeProvider({});

        const res = await ExecuteConfiguredFlowWorkflow({
            Provider: provider,
            ContextUser: claireUser,
            SettingName: 'KnowledgeHub.IngestionWorkflow',
            DefaultWorkflowName: 'Knowledge Hub: Ingestion & Canon Promotion Workflow',
            Payload: {},
            AbortSignal: controller.signal,
        });

        expect(res.Success).toBe(false);
        expect(res.ErrorCode).toBe('CANCELLED');
    });

    it('ResolveApplicationIdByName prefers cached Applications before querying RunView', async () => {
        const provider = makeProvider({
            applications: [{ ID: KH_APP_ID, Name: 'Knowledge Hub' }],
        });
        const id = await ResolveApplicationIdByName(provider, claireUser, 'knowledge hub');
        expect(id).toBe(KH_APP_ID);
        expect((provider as unknown as { RunView: ReturnType<typeof vi.fn> }).RunView).not.toHaveBeenCalled();
    });
});
