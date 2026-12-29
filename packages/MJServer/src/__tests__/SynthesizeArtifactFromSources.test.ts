import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';
import type * as Agents from '@memberjunction/ai-agents';
import type * as Prompts from '@memberjunction/ai-prompts';

const { agentRunSpy, executePromptSpy, aiPrompts } = vi.hoisted(() => ({
    agentRunSpy: vi.fn(),
    executePromptSpy: vi.fn(),
    aiPrompts: [] as Array<{ ID: string; Name: string; Category: string; TemplateText?: string }>,
}));

vi.mock('../config.js', () => ({
    configInfo: {},
}));

vi.mock('@memberjunction/ai-prompts', async importOriginal => ({
    // Preserve the decision runner and other exports used by the registered workflow operations.
    ...await importOriginal<typeof Prompts>(),
    AIPromptRunner: class {
        public async ExecutePrompt(params: Record<string, unknown>): Promise<Record<string, unknown>> {
            return executePromptSpy(params);
        }
    },
}));

vi.mock('@memberjunction/ai-agents', async importOriginal => ({
    ...await importOriginal<typeof Agents>(),
    AgentRunner: class {
        public async RunAgent(params: Record<string, unknown>): Promise<Record<string, unknown>> {
            return agentRunSpy(params);
        }
    },
    LoadNotetakerRemoteOperations: vi.fn(),
}));

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { AIEngine } from '@memberjunction/aiengine';
import { TemplateEngineServer } from '@memberjunction/templates';
import {
    BaseEntity,
    DispatchRemoteOperationInProcess,
    IMetadataProvider,
    RemoteOpInvokeOptions,
    RemoteOpProgress,
    RemoteOpResult,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    ARTIFACT_SYNTHESIS_PROMPT_CATEGORY,
    ARTIFACT_SYNTHESIS_PROMPT_NAME,
    ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    MJArtifactEntity,
    MJArtifactTypeEntity,
    MJArtifactVersionEntity,
    MJCollectionArtifactEntity,
    RemoteOperationEngineBase,
    SynthesizeArtifactFromSourcesInput,
    SynthesizeArtifactFromSourcesOutput,
} from '@memberjunction/core-entities';
import { ExecuteRemoteOperationResolver } from '../resolvers/ExecuteRemoteOperationResolver.js';
import { LoadSynthesizeArtifactFromSourcesOperation } from '../operations/SynthesizeArtifactFromSourcesServerOperation.js';
import type { AppContext } from '../types.js';

LoadSynthesizeArtifactFromSourcesOperation();

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ART_DOC_ID = '22222222-2222-4222-8222-222222222222';
const ART_SHEET_ID = '33333333-3333-4333-8333-333333333333';
const ART_SECRET_ID = '44444444-4444-4444-8444-444444444444';
const COL_EDIT_ID = '55555555-5555-4555-8555-555555555555';
const COL_DENIED_ID = '66666666-6666-4666-8666-666666666666';
const ENV_ID = '77777777-7777-4777-8777-777777777777';
const TYPE_PRES_ID = '88888888-8888-4888-8888-888888888888';
const TYPE_DOC_ID = '99999999-9999-4999-8999-999999999999';
const TYPE_IMAGE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const TYPE_VIDEO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const TYPE_AUDIO_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
const AGENT_SAGE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface SavedRecordCapture {
    EntityName: string;
    Record: Record<string, unknown>;
}

function createFakeEntityProxy<T extends BaseEntity>(
    entityName: string,
    id: string,
    savedList: SavedRecordCapture[],
): T {
    const store: Record<string, unknown> = {
        ID: id,
        LatestResult: { Success: true, CompleteMessage: '' },
        NewRecord: vi.fn(),
        Save: vi.fn(async () => {
            savedList.push({ EntityName: entityName, Record: { ...store } });
            return true;
        }),
        Delete: vi.fn(async () => true),
    };
    return new Proxy(store, {
        get(target, prop) {
            return target[prop as string];
        },
        set(target, prop, value) {
            target[prop as string] = value;
            return true;
        },
    }) as unknown as T;
}

function expandMockFilterParams(params: RunViewParams): string {
    const raw = params.ExtraFilter ?? '';
    const parameters = params.Parameters;
    if (!raw || !parameters) {
        return raw;
    }
    const formatScalar = (val: unknown): string => {
        if (val === null || val === undefined) return 'NULL';
        if (typeof val === 'number') return String(val);
        if (typeof val === 'boolean') return val ? '1' : '0';
        return `'${String(val).replace(/'/g, "''")}'`;
    };
    return raw.replace(/@([A-Za-z_][A-Za-z0-9_]*)\b/g, (full, name: string) => {
        if (!Object.prototype.hasOwnProperty.call(parameters, name)) {
            return full;
        }
        const val = parameters[name];
        return Array.isArray(val) ? val.map(formatScalar).join(',') : formatScalar(val);
    });
}

describe('SynthesizeArtifactFromSourcesServerOperation', () => {
    const fakeUser = { ID: USER_ID, Email: 'analyst@example.com', Name: 'Analyst' } as UserInfo;
    let savedRecords: SavedRecordCapture[];

    function buildMockProvider(): IMetadataProvider {
        const providerObj: {
            RunView: (params: RunViewParams, user?: UserInfo) => Promise<{ Success: boolean; Results: Record<string, unknown>[] }>;
            GetEntityObject: <T extends BaseEntity>(entityName: string, user?: UserInfo) => Promise<T>;
            RouteOperation: <TIn, TOut>(
                key: string,
                opInput: TIn,
                options?: RemoteOpInvokeOptions,
            ) => Promise<RemoteOpResult<TOut>>;
        } = {
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = expandMockFilterParams(params);
                if (params.EntityName === 'MJ: Collections') {
                    if (filter.includes(COL_EDIT_ID)) {
                        return { Success: true, Results: [{ ID: COL_EDIT_ID, OwnerID: USER_ID, EnvironmentID: ENV_ID }] };
                    }
                    if (filter.includes(COL_DENIED_ID)) {
                        return {
                            Success: true,
                            Results: [{ ID: COL_DENIED_ID, OwnerID: 'ffffffff-ffff-4fff-8fff-ffffffffffff', EnvironmentID: ENV_ID }],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: Collection Permissions') {
                    return { Success: true, Results: [{ CanEdit: false }] };
                }
                if (params.EntityName === 'MJ: Collection Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ArtifactVersionID: 'ver-doc-1' }, { ArtifactVersionID: 'ver-sheet-1' }],
                    };
                }
                if (params.EntityName === 'MJ: Artifacts') {
                    if (filter.includes(ART_DOC_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: ART_DOC_ID,
                                    Name: 'Q3 Market Strategy',
                                    Description: 'Market analysis',
                                    EnvironmentID: ENV_ID,
                                    Type: 'Markdown Document',
                                },
                            ],
                        };
                    }
                    if (filter.includes(ART_SHEET_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: ART_SHEET_ID,
                                    Name: 'Q3 Revenue Workbook',
                                    Description: 'Financial workbook',
                                    EnvironmentID: ENV_ID,
                                    Type: 'Spreadsheet',
                                },
                            ],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    if (filter.includes('IN (')) {
                        return {
                            Success: true,
                            Results: [
                                ...(filter.includes('ver-doc-1') ? [{ ArtifactID: ART_DOC_ID }] : []),
                                ...(filter.includes('ver-sheet-1') ? [{ ArtifactID: ART_SHEET_ID }] : []),
                            ],
                        };
                    }
                    if (filter.includes('ver-doc-1')) {
                        return { Success: true, Results: [{ ArtifactID: ART_DOC_ID }] };
                    }
                    if (filter.includes('ver-sheet-1')) {
                        return { Success: true, Results: [{ ArtifactID: ART_SHEET_ID }] };
                    }
                    if (filter.includes(ART_DOC_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'ver-doc-1',
                                    VersionNumber: 2,
                                    ContentMode: 'Text',
                                    Content: '# Strategy\nEnterprise ARR grew 38% YoY in Q3.',
                                    Configuration: null,
                                    MimeType: 'text/markdown',
                                },
                            ],
                        };
                    }
                    if (filter.includes(ART_SHEET_ID)) {
                        return {
                            Success: true,
                            Results: [
                                {
                                    ID: 'ver-sheet-1',
                                    VersionNumber: 1,
                                    ContentMode: 'Text',
                                    Content: JSON.stringify({
                                        Worksheets: [
                                            {
                                                Name: 'Summary',
                                                Cells: {
                                                    A1: { RawValue: 'Segment' },
                                                    B1: { RawValue: 'ARR' },
                                                },
                                                Charts: [
                                                    {
                                                        ChartID: 'chart-arr',
                                                        Title: 'ARR by Segment',
                                                        ChartType: 'bar',
                                                        SourceRange: 'A1:B4',
                                                    },
                                                ],
                                            },
                                        ],
                                    }),
                                    Configuration: null,
                                    MimeType: 'application/json',
                                },
                            ],
                        };
                    }
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async <T extends BaseEntity>(entityName: string): Promise<T> => {
                if (entityName === 'MJ: Artifacts') {
                    return createFakeEntityProxy<MJArtifactEntity>(
                        entityName,
                        'abababab-abab-4bab-8bab-abababababab',
                        savedRecords,
                    ) as unknown as T;
                }
                if (entityName === 'MJ: Artifact Versions') {
                    return createFakeEntityProxy<MJArtifactVersionEntity>(
                        entityName,
                        'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd',
                        savedRecords,
                    ) as unknown as T;
                }
                if (entityName === 'MJ: Collection Artifacts') {
                    return createFakeEntityProxy<MJCollectionArtifactEntity>(
                        entityName,
                        'efefefef-efef-4fef-8fef-efefefefefef',
                        savedRecords,
                    ) as unknown as T;
                }
                return createFakeEntityProxy<BaseEntity>(
                    entityName,
                    '12121212-1212-4121-8121-121212121212',
                    savedRecords,
                ) as unknown as T;
            }),
            RouteOperation: async <TIn, TOut>(
                key: string,
                opInput: TIn,
                options: RemoteOpInvokeOptions = {},
            ): Promise<RemoteOpResult<TOut>> => {
                return DispatchRemoteOperationInProcess<TIn, TOut>(
                    key,
                    opInput,
                    options,
                    providerObj as unknown as IMetadataProvider,
                    fakeUser,
                );
            },
        };
        return providerObj as unknown as IMetadataProvider;
    }

    const synthesisTemplateText = readFileSync(
        resolve(__dirname, '../../../../metadata/prompts/templates/artifacts/multi-artifact-synthesis.template.md'),
        'utf8',
    );
    const synthesisPromptEntity = {
        ID: '407994AA-E403-416C-8E0A-62AF2646F07C',
        Name: ARTIFACT_SYNTHESIS_PROMPT_NAME,
        Category: ARTIFACT_SYNTHESIS_PROMPT_CATEGORY,
        TemplateText: synthesisTemplateText,
    };

    beforeEach(() => {
        savedRecords = [];
        agentRunSpy.mockReset();
        executePromptSpy.mockReset();
        executePromptSpy.mockResolvedValue({ success: false, errorMessage: 'No model available' });
        aiPrompts.splice(0, aiPrompts.length, synthesisPromptEntity);

        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockImplementation(
            () => aiPrompts as unknown as AIEngine['Prompts'],
        );

        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(
            async (_provider, artifactId) => {
                if (artifactId === ART_SECRET_ID) {
                    return { CanRead: false, CanEdit: false, CanShare: false, IsOwner: false };
                }
                return { CanRead: true, CanEdit: true, CanShare: false, IsOwner: true };
            },
        );

        const presType = {
            ID: TYPE_PRES_ID,
            Name: 'Presentation',
            DriverClass: 'PresentationArtifactPlugin',
            IsEnabled: true,
        } as MJArtifactTypeEntity;
        const docType = {
            ID: TYPE_DOC_ID,
            Name: 'Markdown Document',
            DriverClass: 'MarkdownArtifactPlugin',
            IsEnabled: true,
        } as MJArtifactTypeEntity;
        const imageType = {
            ID: TYPE_IMAGE_ID,
            Name: 'Image Production',
            DriverClass: 'ImageArtifactPlugin',
            IsEnabled: true,
        } as MJArtifactTypeEntity;
        const videoType = {
            ID: TYPE_VIDEO_ID,
            Name: 'Video Production',
            DriverClass: 'VideoArtifactPlugin',
            IsEnabled: true,
        } as MJArtifactTypeEntity;
        const audioType = {
            ID: TYPE_AUDIO_ID,
            Name: 'Audio Production',
            DriverClass: 'AudioArtifactPlugin',
            IsEnabled: true,
        } as MJArtifactTypeEntity;

        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue([
            presType,
            docType,
            imageType,
            videoType,
            audioType,
        ]);
        vi.spyOn(ArtifactMetadataEngine.Instance, 'FindArtifactType').mockImplementation((name: string) => {
            if (name === 'Presentation') return presType;
            if (name === 'Markdown Document') return docType;
            if (name === 'Image Production') return imageType;
            if (name === 'Video Production') return videoType;
            if (name === 'Audio Production') return audioType;
            return undefined;
        });

        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Models: [],
            Agents: [],
        } as unknown as AIEngineBase);

        vi.spyOn(RemoteOperationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(RemoteOperationEngineBase.Instance, 'IsInvokable').mockReturnValue({ Invokable: true });
        vi.spyOn(RemoteOperationEngineBase.Instance, 'GetContractFingerprint').mockReturnValue(undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects source artifact when user lacks CanRead permission (ACCESS_DENIED)', async () => {
        const provider = buildMockProvider();
        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                SourceArtifactIds: [ART_DOC_ID, ART_SECRET_ID],
                TargetKind: 'presentation',
                Goal: 'Combine strategy with confidential doc',
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(res.ErrorMessage).toContain('CanRead');
        expect(savedRecords).toHaveLength(0);
    });

    it('rejects target collection when user lacks CanEdit permission (ACCESS_DENIED)', async () => {
        const provider = buildMockProvider();
        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                SourceArtifactIds: [ART_DOC_ID],
                CollectionId: COL_DENIED_ID,
                TargetKind: 'document',
                Goal: 'Publish summary into restricted folder',
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACCESS_DENIED');
        expect(res.ErrorMessage).toContain('CanEdit');
        expect(savedRecords).toHaveLength(0);
    });

    it('synthesizes via governed AIPromptRunner, emits progress stages, preserves chart embeds, and saves artifact + collection link', async () => {
        const provider = buildMockProvider();
        executePromptSpy.mockResolvedValue({
            success: true,
            rawResult: JSON.stringify({
                title: 'Q3 Board Executive Deck',
                description: 'Synthesized from strategy & ARR model',
                slides: [
                    {
                        Title: 'Executive Summary',
                        Subtitle: 'ARR +38% YoY',
                        Layout: 'ChartAndText',
                        Regions: [
                            {
                                RegionID: 'notes',
                                Label: 'Highlights',
                                Kind: 'rich-text',
                                MarkdownContent: '- Enterprise ARR grew 38% YoY',
                            },
                            {
                                RegionID: 'chart',
                                Label: 'Chart',
                                Kind: 'mj-block',
                                MarkdownContent: '',
                                BlockSpec: {
                                    BlockID: 'chart-blk-1',
                                    Kind: 'Artifact',
                                    Mode: 'Live',
                                    EmbedMode: 'Inline',
                                    ArtifactID: ART_SHEET_ID,
                                    ArtifactType: 'Excel Spreadsheet',
                                    SheetID: 'Summary',
                                    SheetChartID: 'chart-arr',
                                    SheetRange: 'A1:B4',
                                    Title: 'ARR by Segment',
                                },
                            },
                        ],
                        SpeakerNotes: 'ARR overview',
                    },
                ],
            }),
        });

        const progressEvents: RemoteOpProgress[] = [];
        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                SourceArtifactIds: [ART_DOC_ID, ART_SHEET_ID],
                CollectionId: COL_EDIT_ID,
                TargetKind: 'presentation',
                Title: 'Q3 Board Executive Deck',
                Goal: 'Executive review deck with live ARR chart',
                LinkChartsAndRanges: true,
            },
            {
                onProgress: (ev) => progressEvents.push(ev),
            },
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(true);
        expect(res.Output?.UsedFallback).toBe(false);
        expect(res.Output?.Title).toBe('Q3 Board Executive Deck');
        expect(res.Output?.ArtifactTypeName).toBe('Presentation');
        expect(res.Output?.LinkedChartCount).toBe(1);
        expect(res.Output?.SourceCount).toBe(2);
        expect(res.Output?.AgentRunID).toBeNull();
        expect(progressEvents.map((p) => p.Status)).toEqual(['Reading', 'Synthesizing', 'Saving', 'Completed']);

        expect(executePromptSpy).toHaveBeenCalledTimes(1);
        const calledParams = executePromptSpy.mock.calls[0][0] as {
            prompt: { Name: string };
            contextUser: UserInfo;
            data: { targetKind: string; hasLiveCharts: boolean };
            templateMessageRole: string;
            templateAutoescape: boolean;
            conversationMessages: Array<{ role: string; content: string }>;
        };
        expect(calledParams.prompt.Name).toBe(ARTIFACT_SYNTHESIS_PROMPT_NAME);
        expect(calledParams.contextUser).toBe(fakeUser);
        expect(calledParams.data).toEqual({ targetKind: 'presentation', hasLiveCharts: true });
        expect(calledParams.templateMessageRole).toBe('system');
        expect(calledParams.templateAutoescape).toBe(false);
        expect(calledParams.conversationMessages[0].role).toBe('user');
        expect(calledParams.conversationMessages[0].content).toContain('Executive review deck with live ARR chart');

        const entityNames = savedRecords.map((s) => s.EntityName);
        expect(entityNames).toEqual(['MJ: Artifacts', 'MJ: Artifact Versions', 'MJ: Collection Artifacts']);

        const savedVersion = savedRecords[1].Record;
        const parsedConfig = JSON.parse(String(savedVersion.Configuration ?? '{}')) as Record<string, unknown>;
        expect(parsedConfig.synthesizedFromArtifactIds).toEqual([ART_DOC_ID, ART_SHEET_ID]);
    });

    it('enforces the no-live-chart preference even when the model returns a known tuple', async () => {
        const provider = buildMockProvider();
        const block = {
            BlockID: 'chart-blk-1', Kind: 'Artifact', Mode: 'Live', ArtifactID: ART_SHEET_ID,
            SheetID: 'Summary', SheetChartID: 'chart-arr', SheetRange: 'A1:B4',
        };
        executePromptSpy.mockResolvedValue({
            success: true,
            rawResult: JSON.stringify({ slides: [{ Title: 'Review', Layout: 'ChartAndText',
                Regions: [{ Kind: 'mj-block', BlockSpec: block }] }] }),
        });
        const result = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput, SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            { SourceArtifactIds: [ART_SHEET_ID], TargetKind: 'presentation', Title: 'Review',
                Goal: 'Summarize without linking', LinkChartsAndRanges: false },
            {}, provider, fakeUser,
        );
        expect(result.Success).toBe(true);
        expect(result.Output?.LinkedChartCount).toBe(0);
        expect(result.Output?.Warnings.join(' ')).toContain('unverified chart');
    });

    it('falls back deterministically when the governed synthesis prompt is missing', async () => {
        const provider = buildMockProvider();
        aiPrompts.splice(0, aiPrompts.length);

        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                CollectionId: COL_EDIT_ID,
                TargetKind: 'document',
                Goal: 'Executive memo summarizing collection artifacts',
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(true);
        expect(res.Output?.UsedFallback).toBe(true);
        expect(res.Output?.ArtifactTypeName).toBe('Markdown Document');
        expect(res.Output?.SourceCount).toBe(2);
        expect(executePromptSpy).not.toHaveBeenCalled();
    });

    it('renders the Multi-Artifact Synthesis Nunjucks template for presentation, document, and spreadsheet targets', async () => {
        TemplateEngineServer.Instance.SetupNunjucks();
        const docWithCharts = await TemplateEngineServer.Instance.RenderTemplateSimple(
            synthesisTemplateText,
            { targetKind: 'document', hasLiveCharts: true },
            { autoescape: false },
        );
        expect(docWithCharts.Success).toBe(true);
        expect(docWithCharts.Output).toContain('Multi-Artifact Synthesis AI');
        expect(docWithCharts.Output).toContain(':::mj-block');
        expect(docWithCharts.Output).not.toContain('```mj-block');

        const presWithCharts = await TemplateEngineServer.Instance.RenderTemplateSimple(
            synthesisTemplateText,
            { targetKind: 'presentation', hasLiveCharts: true },
            { autoescape: false },
        );
        expect(presWithCharts.Success).toBe(true);
        expect(presWithCharts.Output).toContain('ChartAndText');
        expect(presWithCharts.Output).toContain('"slides"');

        const sheet = await TemplateEngineServer.Instance.RenderTemplateSimple(
            synthesisTemplateText,
            { targetKind: 'spreadsheet', hasLiveCharts: false },
            { autoescape: false },
        );
        expect(sheet.Success).toBe(true);
        expect(sheet.Output).toContain('"worksheets"');
        expect(sheet.Output).toContain('=SUM(B2:B10)');
    });

    it('falls back deterministically when AIPromptRunner reports failure', async () => {
        const provider = buildMockProvider();
        executePromptSpy.mockResolvedValue({ success: false, errorMessage: 'No API key' });

        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                CollectionId: COL_EDIT_ID,
                TargetKind: 'document',
                Goal: 'Executive memo summarizing collection artifacts',
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(true);
        expect(res.Output?.UsedFallback).toBe(true);
        expect(res.Output?.ArtifactTypeName).toBe('Markdown Document');
        expect(res.Output?.SourceCount).toBe(2);
    });

    it('routes synthesis through a named AI agent when AgentHandle is specified, rendering the governed prompt template', async () => {
        const provider = buildMockProvider();
        TemplateEngineServer.Instance.SetupNunjucks();
        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn().mockResolvedValue(undefined),
            Models: [],
            Agents: [
                {
                    ID: AGENT_SAGE_ID,
                    Name: 'Sage',
                    Status: 'Active',
                },
            ],
        } as unknown as AIEngineBase);
        vi.spyOn(AIAgentPermissionHelper, 'HasPermission').mockResolvedValue(true);

        agentRunSpy.mockResolvedValue({
            success: true,
            agentRun: { ID: 'run-sage-99' },
            payload: '# Sage Synthesis\nSynthesized insights across Q3 Strategy & Revenue Workbook.',
        });

        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                SourceArtifactIds: [ART_DOC_ID],
                TargetKind: 'document',
                Goal: 'Write an executive summary',
                AgentHandle: '@Sage',
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(true);
        expect(res.Output?.UsedFallback).toBe(false);
        expect(res.Output?.AgentName).toBe('Sage');
        expect(res.Output?.AgentRunID).toBe('run-sage-99');
        expect(agentRunSpy).toHaveBeenCalledTimes(1);
        const agentParams = agentRunSpy.mock.calls[0][0] as {
            conversationMessages: Array<{ role: string; content: string }>;
        };
        expect(agentParams.conversationMessages[0].role).toBe('system');
        expect(agentParams.conversationMessages[0].content).toContain('Multi-Artifact Synthesis AI');
    });

    it('executes end-to-end via ExecuteRemoteOperationResolver and publishes RemoteOperationProgress events', async () => {
        const provider = buildMockProvider();
        const resolver = new ExecuteRemoteOperationResolver();
        const pubSub: PubSubEngine = {
            publish: vi.fn(async () => undefined),
            subscribe: vi.fn(async () => 1),
            unsubscribe: vi.fn(),
            asyncIterator: vi.fn(),
        } as unknown as PubSubEngine;

        const ctx: AppContext = {
            dataSource: {} as AppContext['dataSource'],
            dataSources: [],
            providers: [{ provider: provider as unknown as AppContext['providers'][number]['provider'], type: 'Read-Write' }],
            userPayload: {
                email: 'analyst@example.com',
                userRecord: fakeUser,
            },
        };

        const res = await resolver.ExecuteRemoteOperation(
            {
                operationKey: ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
                inputJSON: JSON.stringify({
                    SourceArtifactIds: [ART_DOC_ID],
                    TargetKind: 'document',
                    Goal: 'Resolver E2E check',
                } satisfies SynthesizeArtifactFromSourcesInput),
                invokeMode: 'attached',
                progressChannelId: 'chan-synth-1',
            },
            ctx,
            pubSub,
        );

        expect(res.success).toBe(true);
        expect(res.resultCode).toBe('SUCCESS');
        const parsed = JSON.parse(res.outputJSON ?? '{}') as SynthesizeArtifactFromSourcesOutput;
        expect(parsed.ArtifactTypeName).toBe('Markdown Document');
        expect(parsed.SourceCount).toBe(1);
        expect(parsed.UsedFallback).toBe(true);
        expect((pubSub.publish as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(4);
    });

    it('rejects unknown TargetKind explicitly with INVALID_INPUT instead of silently falling back to presentation', async () => {
        const provider = buildMockProvider();
        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                SourceArtifactIds: [ART_DOC_ID],
                TargetKind: 'hologram',
                Goal: 'Should fail validation cleanly',
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('INVALID_INPUT');
        expect(res.ErrorMessage).toContain('Unsupported artifact synthesis target kind');
        expect(savedRecords).toHaveLength(0);
    });

    it.each([
        ['image', 'Image Production'],
        ['video', 'Video Production'],
        ['audio', 'Audio Production'],
    ] as const)('synthesizes %s target into %s with validated MediaProjectSpec JSON', async (targetKind, expectedTypeName) => {
        const provider = buildMockProvider();
        TemplateEngineServer.Instance.SetupNunjucks();
        const rendered = await TemplateEngineServer.Instance.RenderTemplateSimple(
            synthesisTemplateText,
            { targetKind, hasLiveCharts: false },
            { autoescape: false },
        );
        expect(rendered.Success).toBe(true);
        expect(rendered.Output).toContain(expectedTypeName);

        const res = await DispatchRemoteOperationInProcess<
            SynthesizeArtifactFromSourcesInput,
            SynthesizeArtifactFromSourcesOutput
        >(
            ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
            {
                SourceArtifactIds: [ART_DOC_ID],
                TargetKind: targetKind,
                Title: `Q3 ${expectedTypeName}`,
                Goal: `Create ${targetKind} deliverable from Q3 strategy`,
            },
            {},
            provider,
            fakeUser,
        );

        expect(res.Success, res.ErrorMessage).toBe(true);
        expect(res.Output?.ArtifactTypeName).toBe(expectedTypeName);
        expect(res.Output?.SourceCount).toBe(1);
        const savedVersion = savedRecords.find((s) => s.EntityName === 'MJ: Artifact Versions')?.Record;
        const parsedSpec = JSON.parse(String(savedVersion?.Content ?? '{}')) as { MediaKind?: string; SpecVersion?: string };
        expect(parsedSpec.SpecVersion).toBe('1.0');
        expect(parsedSpec.MediaKind).toBe(targetKind);
    });
});
