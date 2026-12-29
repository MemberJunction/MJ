import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    runAgentMock,
    processAgentArtifactsMock,
    agents,
    presets,
    archetypes,
    brandKits,
    savedQueries,
    queryEngineConfigMock,
    queryEngineLookupMock,
} = vi.hoisted(() => ({
    runAgentMock: vi.fn(),
    processAgentArtifactsMock: vi.fn(),
    agents: [] as Array<Record<string, unknown>>,
    presets: [] as Array<Record<string, unknown>>,
    archetypes: [] as Array<Record<string, unknown>>,
    brandKits: [] as Array<Record<string, unknown>>,
    savedQueries: [] as Array<{ ID: string; Name: string }>,
    queryEngineConfigMock: vi.fn(),
    /** QueryEngine.GetProviderInstance: records which provider's engine was asked for. */
    queryEngineLookupMock: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
    UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));
vi.mock('@memberjunction/actions-base', () => ({
    ActionParam: class ActionParam {
        Name = '';
        Type = '';
        Value: unknown = null;
    },
}));
vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: vi.fn(),
}));
vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: class {
        RunAgent = (...args: unknown[]) => runAgentMock(...args);
        ProcessAgentArtifacts = (...args: unknown[]) => processAgentArtifactsMock(...args);
    },
}));
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get Agents() {
                return agents;
            },
            GetAgentByName: vi.fn((name: string) =>
                agents.find(
                    (a) => String(a.Name ?? '').trim().toLowerCase() === name.trim().toLowerCase(),
                ),
            ),
            GetAgentConfigurationPresets: vi.fn(() => presets),
            GetDefaultAgentConfigurationPreset: vi.fn(() =>
                presets.find((p) => p.IsDefault === true),
            ),
            FindActiveAgentConfigurationPreset: vi.fn((_agentId: string, presetName: string) => {
                const target = presetName.trim().toLowerCase();
                return (
                    presets.find((p) => String(p.Name ?? '').trim().toLowerCase() === target) ??
                    presets.find((p) => String(p.DisplayName ?? '').trim().toLowerCase() === target)
                );
            }),
        },
    },
}));
vi.mock('@memberjunction/core-entities', () => ({
    VideoStudioEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get Archetypes() {
                return archetypes;
            },
            GetArchetypesForCompany: vi.fn(() => archetypes),
            GetArchetypeByName: vi.fn((name: string) =>
                archetypes.find(
                    (a) => String(a.Name ?? '').trim().toLowerCase() === name.trim().toLowerCase(),
                ) ?? null,
            ),
        },
    },
    BrandKitEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            get BrandKits() {
                return brandKits;
            },
            GetKitsForCompany: vi.fn(() => brandKits),
            GetDefaultKit: vi.fn(() => brandKits.find((k) => k.IsDefault === true) ?? null),
        },
    },
    QueryEngine: (() => {
        const engine = {
            Config: (...args: unknown[]) => queryEngineConfigMock(...args),
            FindQueryByName: (name: string) =>
                savedQueries.find((q) => q.Name.trim().toLowerCase() === name.trim().toLowerCase()),
        };
        return {
            Instance: engine,
            GetProviderInstance: (...args: unknown[]) => {
                queryEngineLookupMock(...args);
                return engine;
            },
        };
    })(),
}));

import { ProduceVideoAction } from '../produce-video.action.js';
import type { RunActionParams } from '@memberjunction/actions-base';

type Param = { Name: string; Type: string; Value: unknown };

function invokeAction(action: ProduceVideoAction, params: unknown) {
    return (
        action as unknown as {
            InternalRunAction(p: unknown): Promise<{
                Success: boolean;
                ResultCode: string;
                Message?: string;
                Params?: Param[];
            }>;
        }
    ).InternalRunAction(params);
}

describe('ProduceVideoAction', () => {
    beforeEach(() => {
        runAgentMock.mockReset();
        processAgentArtifactsMock.mockReset();
        agents.length = 0;
        presets.length = 0;
        archetypes.length = 0;
        brandKits.length = 0;
        savedQueries.length = 0;
        queryEngineConfigMock.mockReset().mockResolvedValue(undefined);
        queryEngineLookupMock.mockReset();

        agents.push({
            ID: 'ag-video-studio',
            Name: 'Video Studio',
            ParentID: null,
            ExposeAsAction: true,
        });
        presets.push(
            {
                ID: 'pr-draft',
                Name: 'Video Studio Draft',
                DisplayName: 'Draft',
                AIConfigurationID: 'cfg-draft',
                IsDefault: false,
                Status: 'Active',
            },
            {
                ID: 'pr-standard',
                Name: 'Video Studio Standard',
                DisplayName: 'Standard',
                AIConfigurationID: 'cfg-standard',
                IsDefault: true,
                Status: 'Active',
            },
        );
        archetypes.push({
            ID: 'arch-kpi',
            Name: 'KPI Briefing',
            Status: 'Active',
            CompanyID: null,
            DefaultFormats: '["16:9"]',
            DefaultDurationSeconds: 45,
        });
        brandKits.push({
            ID: 'kit-default',
            Name: 'Default Kit',
            Status: 'Active',
            CompanyID: null,
            IsDefault: true,
        });
    });

    it('forwards configuration, company, run scope, credential scope, and abort signal to RunAgent and sets all outputs on success', async () => {
        const abortController = new AbortController();
        const deliveredSpec = {
            SpecVersion: '1.0',
            Status: 'Delivered',
            Output: {
                Videos: {
                    '16:9': {
                        Format: '16:9',
                        FileID: 'file-mp4-16x9',
                        MimeType: 'video/mp4',
                        Width: 1920,
                        Height: 1080,
                        DurationSeconds: 45,
                        FileSizeBytes: 102400,
                    },
                    '9:16': {
                        Format: '9:16',
                        FileID: 'file-mp4-9x16',
                        MimeType: 'video/mp4',
                        Width: 1080,
                        Height: 1920,
                        DurationSeconds: 45,
                        FileSizeBytes: 98304,
                    },
                },
                PosterFileID: 'file-poster-1',
            },
            Review: {
                HumanReviewNotes: 'AI-generated assets (1): b-roll background.',
            },
        };

        runAgentMock.mockResolvedValue({
            success: true,
            payload: deliveredSpec,
            agentRun: {
                ID: 'run-vs-101',
                FinalStep: 'Success',
                Message: 'Delivered Q3 KPI Briefing.',
            },
        });
        processAgentArtifactsMock.mockResolvedValue({
            artifactId: 'art-500',
            versionId: 'ver-501',
            versionNumber: 1,
        });

        const contextUser = { ID: 'user-1' };
        const params: Partial<RunActionParams> & { Params: Param[] } = {
            Params: [
                { Name: 'Topic', Type: 'Input', Value: 'Summarize Q3 revenue growth' },
                { Name: 'Archetype', Type: 'Input', Value: 'KPI Briefing' },
                { Name: 'PowerLevel', Type: 'Input', Value: 'Draft' },
                { Name: 'CompanyID', Type: 'Input', Value: 'comp-1' },
                { Name: 'Formats', Type: 'Input', Value: '16:9,9:16' },
            ],
            ContextUser: contextUser as RunActionParams['ContextUser'],
            CredentialScope: 'RuntimeOnly' as RunActionParams['CredentialScope'],
            RuntimeAPIKeyResolver: () => 'runtime-secret-key',
            AbortSignal: abortController.signal,
            RunScope: {
                PrimaryScopeEntityName: 'Organizations',
                PrimaryScopeRecordID: 'org-99',
                SecondaryScopes: { Department: 'Finance' },
            },
        };

        const result = await invokeAction(new ProduceVideoAction(), params);

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(runAgentMock).toHaveBeenCalledTimes(1);

        const runAgentCall = runAgentMock.mock.calls[0][0] as Record<string, unknown>;
        expect(runAgentCall).toMatchObject({
            conversationMessages: [{ role: 'user', content: 'Summarize Q3 revenue growth' }],
            configurationId: 'cfg-draft',
            companyId: 'comp-1',
            contextUser,
            CredentialScope: 'RuntimeOnly',
            cancellationToken: abortController.signal,
            PrimaryScopeEntityName: 'Organizations',
            PrimaryScopeRecordID: 'org-99',
            SecondaryScopes: { Department: 'Finance' },
            payload: {
                Archetype: { ArchetypeID: 'arch-kpi', Name: 'KPI Briefing' },
                BrandKitID: 'kit-default',
                CompanyID: 'comp-1',
                Film: { Formats: ['16:9', '9:16'], DurationSeconds: 45 },
                Deliverables: { Formats: ['16:9', '9:16'] },
                Interaction: { Mode: 'Autonomous' },
            },
        });
        expect(runAgentCall.cancellationToken).toBe(abortController.signal);
        expect(runAgentCall).not.toHaveProperty('TrustReservedRunData');
        expect(runAgentCall).not.toHaveProperty('apiKeys');

        expect(processAgentArtifactsMock).toHaveBeenCalledTimes(1);
        expect(processAgentArtifactsMock).toHaveBeenCalledWith(
            expect.objectContaining({ success: true }),
            undefined,
            undefined,
            contextUser,
            undefined,
            expect.any(Function),
        );

        const getOut = (name: string) =>
            params.Params.find((p) => p.Name === name)?.Value;
        expect(getOut('AgentRunID')).toBe('run-vs-101');
        expect(getOut('ArtifactID')).toBe('art-500');
        expect(getOut('ArtifactVersionID')).toBe('ver-501');
        expect(getOut('Status')).toBe('Delivered');
        expect(getOut('VideoFileIDs')).toEqual({
            '16:9': 'file-mp4-16x9',
            '9:16': 'file-mp4-9x16',
        });
        expect(getOut('PosterFileID')).toBe('file-poster-1');
        expect(getOut('HumanReviewNotes')).toBe('AI-generated assets (1): b-roll background.');
    });

    it('returns NEEDS_INPUT with the agent question and creates no artifact when FinalStep is Chat', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            payload: { Status: 'Blocked' },
            agentRun: {
                ID: 'run-vs-chat',
                FinalStep: 'Chat',
                Message: 'Which fiscal quarter should the revenue comparison cover?',
            },
        });

        const params = {
            Params: [{ Name: 'Topic', Type: 'Input', Value: 'Compare quarterly revenue' }] as Param[],
            ContextUser: { ID: 'user-1' },
        };

        const result = await invokeAction(new ProduceVideoAction(), params);

        expect(result).toMatchObject({
            Success: false,
            ResultCode: 'NEEDS_INPUT',
            Message: 'Which fiscal quarter should the revenue comparison cover?',
        });
        expect(params.Params.find((p) => p.Name === 'AgentRunID')?.Value).toBe('run-vs-chat');
        expect(processAgentArtifactsMock).not.toHaveBeenCalled();
    });

    it('returns RUN_FAILED and creates no artifact when the agent run fails', async () => {
        runAgentMock.mockResolvedValue({
            success: false,
            payload: { Status: 'Failed' },
            agentRun: {
                ID: 'run-vs-fail',
                FinalStep: 'Failed',
                ErrorMessage: 'Render worker timed out after 300s.',
            },
        });

        const params = {
            Params: [{ Name: 'Topic', Type: 'Input', Value: 'Render timeout test' }] as Param[],
            ContextUser: { ID: 'user-1' },
        };

        const result = await invokeAction(new ProduceVideoAction(), params);

        expect(result).toMatchObject({
            Success: false,
            ResultCode: 'RUN_FAILED',
            Message: 'Render worker timed out after 300s.',
        });
        expect(params.Params.find((p) => p.Name === 'AgentRunID')?.Value).toBe('run-vs-fail');
        expect(processAgentArtifactsMock).not.toHaveBeenCalled();
    });

    it('returns ARTIFACT_SAVE_FAILED (Success: false) when ProcessAgentArtifacts invokes onArtifactError (H7)', async () => {
        runAgentMock.mockResolvedValue({
            success: true,
            agentRun: { ID: 'run-vs-art-err', FinalStep: 'Success', Message: 'Rendered' },
            payload: { Status: 'Delivered', Output: { Videos: {} } },
        });
        processAgentArtifactsMock.mockImplementationOnce(
            async (
                _runResult: unknown,
                _convDetailId: unknown,
                _sourceArtifactId: unknown,
                _user: unknown,
                _provider: unknown,
                onArtifactError?: (msg: string) => void,
            ) => {
                onArtifactError?.('Failed reconciling MJ: File Entity Record Links for Video Production.');
                return undefined;
            },
        );

        const params = {
            Params: [{ Name: 'Topic', Type: 'Input', Value: 'Q4 board deck' }] as Param[],
            ContextUser: { ID: 'user-1' },
        };
        const result = await invokeAction(new ProduceVideoAction(), params);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ARTIFACT_SAVE_FAILED');
        expect(result.Message).toMatch(/Failed reconciling MJ: File Entity Record Links/i);
    });

    describe('Query DataRefs resolved by name', () => {
        const QUERY_ID = 'A1B2C3D4-0000-4000-8000-000000000001';
        // The deprecated provider query list is empty: saved queries resolve through QueryEngine.
        const provider = { Queries: [] };

        function queryDataRefParams(queryName: string) {
            return {
                Params: [
                    { Name: 'Topic', Type: 'Input', Value: 'Revenue walkthrough' },
                    { Name: 'DataRefs', Type: 'Input', Value: [{ Key: 'rev', Kind: 'Query', QueryName: queryName, Shape: 'Series' }] },
                ] as Param[],
                ContextUser: { ID: 'user-1' },
                Provider: provider,
            };
        }

        beforeEach(() => {
            savedQueries.push({ ID: QUERY_ID, Name: 'Quarterly Revenue' });
            runAgentMock.mockResolvedValue({ success: false, payload: {}, agentRun: { ID: 'run-q', ErrorMessage: 'stop' } });
        });

        it('loads QueryEngine through the caller provider and binds the query found by trimmed, case-insensitive name', async () => {
            const params = queryDataRefParams('  quarterly REVENUE ');

            await invokeAction(new ProduceVideoAction(), params);

            expect(queryEngineConfigMock).toHaveBeenCalledWith(false, params.ContextUser, provider);
            // The engine is the one bound to the caller's provider, not the process-wide singleton.
            expect(queryEngineLookupMock).toHaveBeenCalledWith(provider, expect.anything());
            const payload = (runAgentMock.mock.calls[0][0] as { payload: { DataBindings: Array<{ Source: { QueryID: string } }> } }).payload;
            expect(payload.DataBindings[0].Source.QueryID).toBe(QUERY_ID);
        });

        it('returns NOT_FOUND without running the agent when QueryEngine holds no query of that name', async () => {
            const result = await invokeAction(new ProduceVideoAction(), queryDataRefParams('Unknown Query'));

            expect(result).toMatchObject({ Success: false, ResultCode: 'NOT_FOUND' });
            expect(runAgentMock).not.toHaveBeenCalled();
        });
    });
});
