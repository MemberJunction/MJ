import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { ApplicationSettingEngine } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { ResolveConfiguredWorkflow } from '../ConfiguredWorkflowResolver.js';

const USER_CLAIRE_ID = '31000000-0000-4000-8000-000000000101';
const APP_INBOX_ID = '78B0C46C-2E66-4956-9FBF-71B204FEFB68';
const DEFAULT_WORKFLOW_ID = '10000000-0000-4000-8000-000000000201';
const CUSTOM_WORKFLOW_ID = '10000000-0000-4000-8000-000000000202';
const DISABLED_WORKFLOW_ID = '10000000-0000-4000-8000-000000000203';
const APP_SCOPED_WORKFLOW_ID = '10000000-0000-4000-8000-000000000204';
const MISSING_WORKFLOW_ID = '10000000-0000-4000-8000-000000000999';

function makeClaireUser(): UserInfo {
    return {
        ID: USER_CLAIRE_ID,
        Name: 'Claire Dubois',
        Email: 'claire.dubois@cheese-federation.org',
        Type: 'User',
        IsActive: true,
        UserRoles: [],
    } as unknown as UserInfo;
}

function makeWorkflowAgent(id: string, name: string, status: 'Active' | 'Disabled' | 'Pending' = 'Active'): MJAIAgentEntityExtended {
    return {
        ID: id,
        Name: name,
        Status: status,
    } as unknown as MJAIAgentEntityExtended;
}

interface SettingRow {
    ID: string;
    ApplicationID: string | null;
    Name: string;
    Value: string;
}

function createMockProvider(seed: {
    Settings?: SettingRow[];
    Agents?: MJAIAgentEntityExtended[];
}): IMetadataProvider {
    const settings = seed.Settings ?? [];
    const agents = seed.Agents ?? [];

    return {
        ProviderType: 'Database',
        Entities: [],
        EntityByName: () => undefined,
        RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
            if (params.EntityName === 'MJ: Application Settings') {
                const nameMatch = /Name\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                const rows = nameMatch
                    ? settings.filter((s) => s.Name.toLowerCase() === nameMatch[1].toLowerCase())
                    : settings;
                return { Success: true, Results: rows as unknown as T[], RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult<T>;
            }
            if (params.EntityName === 'MJ: AI Agents') {
                const idMatch = /ID\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                const nameMatch = /Name\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                const rows = agents.filter((a) => {
                    if (idMatch) return a.ID.toLowerCase() === idMatch[1].toLowerCase();
                    if (nameMatch) return a.Name.toLowerCase() === nameMatch[1].toLowerCase();
                    return true;
                });
                return { Success: true, Results: rows as unknown as T[], RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult<T>;
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 } as RunViewResult<T>;
        },
        RunViews: async () => [],
    } as unknown as IMetadataProvider;
}

describe('ResolveConfiguredWorkflow', () => {
    const claire = makeClaireUser();
    const defaultAgent = makeWorkflowAgent(DEFAULT_WORKFLOW_ID, 'Inbox: Message Triage Workflow', 'Active');
    const customAgent = makeWorkflowAgent(CUSTOM_WORKFLOW_ID, 'ICF: Executive Inbox Triage Workflow', 'Active');
    const appScopedAgent = makeWorkflowAgent(APP_SCOPED_WORKFLOW_ID, 'ICF: App-Scoped Inbox Triage Workflow', 'Active');
    const disabledAgent = makeWorkflowAgent(DISABLED_WORKFLOW_ID, 'ICF: Retired Triage Workflow', 'Disabled');

    beforeEach(() => {
        vi.restoreAllMocks();
        // Force per-provider resolution to use our isolated mock provider's RunView cleanly
        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: false,
            Config: async () => undefined,
            GetSetting: () => undefined,
        } as unknown as ApplicationSettingEngine);
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Loaded: false,
            Config: async () => undefined,
            Agents: [],
        } as unknown as AIEngineBase);
    });

    it('resolves custom org workflow by UUID from global MJ: Application Settings (case-insensitive)', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's1',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: CUSTOM_WORKFLOW_ID.toUpperCase(),
                },
            ],
            Agents: [defaultAgent, customAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(true);
        expect(res.Agent?.ID).toBe(CUSTOM_WORKFLOW_ID);
        expect(res.Source).toBe('application-setting-id');
        expect(res.IsMisconfigured).toBe(false);
        expect(res.DisabledBySetting).toBe(false);
    });

    it('resolves custom org workflow by Name from global MJ: Application Settings', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's2',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: 'ICF: Executive Inbox Triage Workflow',
                },
            ],
            Agents: [defaultAgent, customAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(true);
        expect(res.Agent?.ID).toBe(CUSTOM_WORKFLOW_ID);
        expect(res.Source).toBe('application-setting-name');
    });

    it('prefers app-scoped Application Setting over global row when ApplicationID is provided', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's-global',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: CUSTOM_WORKFLOW_ID,
                },
                {
                    ID: 's-app',
                    ApplicationID: APP_INBOX_ID,
                    Name: 'Inbox.TriageWorkflow',
                    Value: APP_SCOPED_WORKFLOW_ID,
                },
            ],
            Agents: [defaultAgent, customAgent, appScopedAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            ApplicationID: APP_INBOX_ID,
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(true);
        expect(res.Agent?.ID).toBe(APP_SCOPED_WORKFLOW_ID);
        expect(res.Source).toBe('application-setting-id');
    });

    it('falls back to canonical workflow name when setting is missing or blank', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's-blank',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: '   ',
                },
            ],
            Agents: [defaultAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(true);
        expect(res.Agent?.ID).toBe(DEFAULT_WORKFLOW_ID);
        expect(res.Source).toBe('canonical-name-fallback');
        expect(res.ConfiguredSettingValue).toBeNull();
    });

    it('fails loudly with IsMisconfigured=true when custom setting points to missing agent (never falls back silently)', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's-missing',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: MISSING_WORKFLOW_ID,
                },
            ],
            Agents: [defaultAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.IsMisconfigured).toBe(true);
        expect(res.ErrorCode).toBe('SETTING_WORKFLOW_NOT_FOUND');
        expect(res.Agent).toBeUndefined();
    });

    it('fails loudly with IsMisconfigured=true when custom setting points to an inactive workflow', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's-disabled',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: DISABLED_WORKFLOW_ID,
                },
            ],
            Agents: [defaultAgent, disabledAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.IsMisconfigured).toBe(true);
        expect(res.ErrorCode).toBe('SETTING_WORKFLOW_INACTIVE');
        expect(res.Agent).toBeUndefined();
    });

    it('treats explicit disable tokens ("disabled", "none", "off") as clean opt-out', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's-opt-out',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: 'disabled',
                },
            ],
            Agents: [defaultAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.DisabledBySetting).toBe(true);
        expect(res.IsMisconfigured).toBe(false);
        expect(res.ErrorCode).toBe('WORKFLOW_DISABLED_BY_SETTING');
    });

    it('reports CANONICAL_WORKFLOW_INACTIVE when setting is unset and default workflow is Disabled', async () => {
        const provider = createMockProvider({
            Settings: [],
            Agents: [makeWorkflowAgent(DEFAULT_WORKFLOW_ID, 'Inbox: Message Triage Workflow', 'Disabled')],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.IsMisconfigured).toBe(false);
        expect(res.ErrorCode).toBe('CANONICAL_WORKFLOW_INACTIVE');
    });

    it('reads cached ApplicationSettingEngine + AIEngineBase when already loaded without extra RunView calls', async () => {
        const runViewSpy = vi.fn();
        const provider = {
            ProviderType: 'Database',
            RunView: runViewSpy,
            RunViews: async () => [],
        } as unknown as IMetadataProvider;

        vi.spyOn(ApplicationSettingEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: async () => undefined,
            GetSetting: (name: string) =>
                name === 'Inbox.TriageWorkflow' ? 'ICF: Executive Inbox Triage Workflow' : undefined,
        } as unknown as ApplicationSettingEngine);
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: async () => undefined,
            Agents: [defaultAgent, customAgent],
        } as unknown as AIEngineBase);

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(true);
        expect(res.Agent?.ID).toBe(CUSTOM_WORKFLOW_ID);
        expect(res.Source).toBe('application-setting-name');
        expect(runViewSpy).not.toHaveBeenCalled();
    });

    it('fails loudly with SETTING_READ_FAILED when reading MJ: Application Settings fails (never falls back silently)', async () => {
        const failingProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async () => ({
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: 'Permission denied on MJ: Application Settings',
                UserViewRunID: '',
            })),
            RunViews: async () => [],
        } as unknown as IMetadataProvider;

        const res = await ResolveConfiguredWorkflow({
            Provider: failingProvider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.IsMisconfigured).toBe(true);
        expect(res.DisabledBySetting).toBe(false);
        expect(res.ErrorCode).toBe('SETTING_READ_FAILED');
        expect(res.ErrorMessage).toContain('Permission denied');
    });

    it('treats a blank app-scoped setting row as absent and falls through to the global setting (e.g. disabled)', async () => {
        const provider = createMockProvider({
            Settings: [
                {
                    ID: 's-global-disabled',
                    ApplicationID: null,
                    Name: 'Inbox.TriageWorkflow',
                    Value: 'disabled',
                },
                {
                    ID: 's-app-blank',
                    ApplicationID: APP_INBOX_ID,
                    Name: 'Inbox.TriageWorkflow',
                    Value: '   ',
                },
            ],
            Agents: [defaultAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            ApplicationID: APP_INBOX_ID,
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.DisabledBySetting).toBe(true);
        expect(res.ErrorCode).toBe('WORKFLOW_DISABLED_BY_SETTING');
    });

    it('fails loudly with WORKFLOW_LOOKUP_FAILED when MJ: AI Agents RunView fails instead of reporting unseeded', async () => {
        const failingAgentsProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Application Settings') {
                    return {
                        Success: true,
                        Results: [],
                        RowCount: 0,
                        TotalRowCount: 0,
                        ExecutionTime: 1,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return {
                    Success: false,
                    Results: [],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 1,
                    ErrorMessage: 'Transient DB timeout querying MJ: AI Agents',
                    UserViewRunID: '',
                };
            }),
            RunViews: async () => [],
        } as unknown as IMetadataProvider;

        const res = await ResolveConfiguredWorkflow({
            Provider: failingAgentsProvider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(false);
        expect(res.IsMisconfigured).toBe(true);
        expect(res.ErrorCode).toBe('WORKFLOW_LOOKUP_FAILED');
        expect(res.ErrorMessage).toContain('Transient DB timeout');
    });

    it('does not bind or mutate unloaded global AIEngineBase/ApplicationSettingEngine singletons when an explicit Provider is passed', async () => {
        // Restore spies so the real BaseEngine.GetProviderInstance path is active.
        vi.restoreAllMocks();
        const prevAppProvider = ApplicationSettingEngine.Instance.ProviderToUse;
        const prevAIProvider = AIEngineBase.Instance.ProviderToUse;
        const provider = createMockProvider({
            Settings: [],
            Agents: [defaultAgent],
        });

        const res = await ResolveConfiguredWorkflow({
            Provider: provider,
            ContextUser: claire,
            SettingName: 'Inbox.TriageWorkflow',
            DefaultWorkflowName: 'Inbox: Message Triage Workflow',
        });

        expect(res.Found).toBe(true);
        expect(res.Agent?.ID).toBe(DEFAULT_WORKFLOW_ID);
        expect(ApplicationSettingEngine.Instance.ProviderToUse).toBe(prevAppProvider);
        expect(AIEngineBase.Instance.ProviderToUse).toBe(prevAIProvider);
    });
});
