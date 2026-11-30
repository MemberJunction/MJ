import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { ExtractionRawValue } from '../../../graph/ModelExtractionOutputValidator.js';
import {
    CANON_DRAFT_AI_CONFIGURATION_NAME,
    CANON_JUDGE_AI_CONFIGURATION_NAME,
    CANON_STRONG_AI_CONFIGURATION_NAME,
    type ExtractionMetadataSource,
    GRAPH_EXTRACTION_JUDGE_PROMPT_NAME,
    GRAPH_EXTRACTION_PROMPT_NAME,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
} from '../../../evaluation/gold-set/index.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..', '..', '..');
const EXPECTED_HIGH_EFFORT = 100;
const EXPECTED_LOW_EFFORT = 20;
const UPPERCASE_UUID_PATTERN = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

interface MetadataRecordEntry {
    readonly fields: Readonly<Record<string, ExtractionRawValue>>;
    readonly relatedEntities?: Readonly<Record<string, ReadonlyArray<MetadataRecordEntry>>>;
    readonly primaryKey: { readonly ID: string };
    readonly sync?: Readonly<Record<string, ExtractionRawValue>>;
}

function readJsonArray(repoRelativePath: string): MetadataRecordEntry[] {
    return JSON.parse(readFileSync(resolve(REPO_ROOT, repoRelativePath), 'utf8')) as MetadataRecordEntry[];
}

function createTestUser(): UserInfo {
    const user = new UserInfo();
    user.ID = '00000000-0000-0000-0000-000000000001';
    user.Name = 'Test Admin';
    user.Email = 'test-admin@example.com';
    return user;
}

function createTestProvider(user: UserInfo): IMetadataProvider {
    const stub: Pick<IMetadataProvider, 'Entities' | 'Applications' | 'CurrentUser'> = {
        Entities: [],
        Applications: [],
        CurrentUser: user,
    };
    return stub as IMetadataProvider;
}

describe('Model Tier AI Configuration Resolution (D57 / AC-1B2-1)', () => {
    it('defines active STRONG, DRAFT, and D49 JUDGE AI Configurations with UPPER-CASE IDs and no sync blocks', () => {
        const configs = readJsonArray('metadata/ai-configurations/.ai-configurations.json');
        const configByName = new Map(configs.map((entry) => [String(entry.fields['Name']), entry]));

        const strong = configByName.get(CANON_STRONG_AI_CONFIGURATION_NAME);
        const draft = configByName.get(CANON_DRAFT_AI_CONFIGURATION_NAME);
        const judge = configByName.get(CANON_JUDGE_AI_CONFIGURATION_NAME);

        expect(strong?.fields['Status']).toBe('Active');
        expect(draft?.fields['Status']).toBe('Active');
        expect(judge?.fields['Status']).toBe('Active');
        expect(strong?.primaryKey.ID).toBe('A8CF6699-BDE9-4F9C-85F6-EA1F6F9EA68D');
        expect(draft?.primaryKey.ID).toBe('AA044309-9DEA-434B-BE38-D261B100BF33');
        expect(judge?.primaryKey.ID).toBe('8AB014FB-C07A-4753-BB4B-17F8A1304D29');
        expect(strong?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(draft?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(judge?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(strong?.sync).toBeUndefined();
        expect(draft?.sync).toBeUndefined();
        expect(judge?.sync).toBeUndefined();
    });

    it('binds STRONG (high effort) and DRAFT (low effort) via active unified models with UPPER-CASE IDs and no sync blocks', () => {
        const aiModels = readJsonArray('metadata/ai-models/.ai-models.json');
        const activeModelNames = new Set(
            aiModels.filter((m) => m.fields['IsActive'] !== false).map((m) => String(m.fields['Name'])),
        );
        const inactiveModelNames = new Set(
            aiModels.filter((m) => m.fields['IsActive'] === false).map((m) => String(m.fields['Name'])),
        );

        const extractionPrompts = readJsonArray('metadata/prompts/.graph-concept-extraction-prompt.json');
        const prompt = extractionPrompts.find((p) => p.fields['Name'] === GRAPH_EXTRACTION_PROMPT_NAME);
        expect(prompt).toBeDefined();
        expect(prompt?.sync).toBeUndefined();
        expect(prompt?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(prompt?.fields['SelectionStrategy']).toBe('Specific');
        expect(prompt?.fields['RequireSpecificModels']).toBe(true);

        const promptModels = prompt?.relatedEntities?.['MJ: AI Prompt Models'] ?? [];
        const strongRows = promptModels.filter(
            (pm) => pm.fields['ConfigurationID'] === `@lookup:MJ: AI Configurations.Name=${CANON_STRONG_AI_CONFIGURATION_NAME}`,
        );
        const draftRows = promptModels.filter(
            (pm) => pm.fields['ConfigurationID'] === `@lookup:MJ: AI Configurations.Name=${CANON_DRAFT_AI_CONFIGURATION_NAME}`,
        );

        expect(strongRows.length).toBeGreaterThanOrEqual(1);
        expect(draftRows.length).toBeGreaterThanOrEqual(1);

        for (const row of promptModels) {
            expect(row.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
            expect(row.sync).toBeUndefined();
            const lookup = String(row.fields['ModelID']);
            const modelName = lookup.replace('@lookup:MJ: AI Models.Name=', '');
            expect(activeModelNames.has(modelName)).toBe(true);
            expect(inactiveModelNames.has(modelName)).toBe(false);
            expect(modelName).not.toContain('(High)');
            expect(modelName).not.toContain('(Medium)');
            expect(modelName).not.toContain('(Low)');
        }

        for (const row of strongRows) {
            expect(row.fields['EffortLevel']).toBe(EXPECTED_HIGH_EFFORT);
            expect(row.fields['ModelID']).toBe('@lookup:MJ: AI Models.Name=Gemini 4 Neon');
        }
        for (const row of draftRows) {
            expect(row.fields['EffortLevel']).toBe(EXPECTED_LOW_EFFORT);
            expect(row.fields['ModelID']).toBe('@lookup:MJ: AI Models.Name=Gemini 4 Hydrogen');
        }
    });

    it('binds Graph Extraction Judge exclusively to active non-Google vendor models with UPPER-CASE IDs and no sync blocks', () => {
        const aiModels = readJsonArray('metadata/ai-models/.ai-models.json');
        const activeModelNames = new Set(
            aiModels.filter((m) => m.fields['IsActive'] !== false).map((m) => String(m.fields['Name'])),
        );

        const judgePrompts = readJsonArray('metadata/prompts/.graph-extraction-judge-prompt.json');
        const judgePrompt = judgePrompts.find((p) => p.fields['Name'] === GRAPH_EXTRACTION_JUDGE_PROMPT_NAME);
        expect(judgePrompt).toBeDefined();
        expect(judgePrompt?.sync).toBeUndefined();
        expect(judgePrompt?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(judgePrompt?.fields['SelectionStrategy']).toBe('Specific');
        expect(judgePrompt?.fields['RequireSpecificModels']).toBe(true);

        const judgeBindings = judgePrompt?.relatedEntities?.['MJ: AI Prompt Models'] ?? [];
        expect(judgeBindings.length).toBeGreaterThanOrEqual(1);
        for (const row of judgeBindings) {
            expect(row.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
            expect(row.sync).toBeUndefined();
            expect(row.fields['ConfigurationID']).toBe(
                `@lookup:MJ: AI Configurations.Name=${CANON_JUDGE_AI_CONFIGURATION_NAME}`,
            );
            const modelName = String(row.fields['ModelID']).replace('@lookup:MJ: AI Models.Name=', '');
            const vendorName = String(row.fields['VendorID']).replace('@lookup:MJ: AI Vendors.Name=', '').toLowerCase();
            expect(activeModelNames.has(modelName)).toBe(true);
            expect(vendorName).not.toBe('google');
            expect(vendorName).not.toBe('vertex ai');
        }
    });

    it('contains zero hard-coded model names, API keys, or effort literals in extraction TypeScript modules', () => {
        const guardedPaths = [
            'packages/ContentPipeline/engine/src/evaluation/gold-set/ModelTierConfig.ts',
            'packages/ContentPipeline/engine/src/evaluation/gold-set/RealPipelineExtractionRunner.ts',
            'packages/ContentPipeline/engine/src/evaluation/gold-set/JudgedPrecisionEvaluator.ts',
            'packages/ContentPipeline/engine/src/ManagedPromptConceptSynthesizer.ts',
            'packages/ContentPipeline/engine/src/stages/GraphStage.ts',
            'packages/TestingFramework/integration-test-suite/src/checks/canon-wave1b-extraction-live.checks.ts',
            'packages/TestingFramework/integration-test-suite/src/checks/canon-wave1b-extraction-replay.checks.ts',
        ];
        const forbiddenLiterals = [
            'gemini-4-neon',
            'gemini-4-hydrogen',
            'Gemini 4 Neon',
            'Gemini 4 Hydrogen',
            'AI_VENDOR_API_KEY__',
            'GeminiLLM',
        ];

        for (const relPath of guardedPaths) {
            const source = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
            for (const literal of forbiddenLiterals) {
                expect(source, `${relPath} must not hardcode '${literal}'`).not.toContain(literal);
            }
        }
    });

    it('resolves tiers strictly from AIEngine metadata so swapping a model requires zero TypeScript changes and rejects inactive models', async () => {
        const strongCfgID = 'A8CF6699-BDE9-4F9C-85F6-EA1F6F9EA68D';
        const draftCfgID = 'AA044309-9DEA-434B-BE38-D261B100BF33';
        const judgeCfgID = '8AB014FB-C07A-4753-BB4B-17F8A1304D29';
        const extractionPromptID = '6512D99A-3A12-4CA8-A9C5-C27154B03F1D';
        const judgePromptID = '2069B696-FD94-46A7-9EF8-FCE0B10CFCD5';

        const mockEngine: ExtractionMetadataSource = {
            Config: async () => undefined,
            Configurations: [
                { ID: strongCfgID, Name: CANON_STRONG_AI_CONFIGURATION_NAME, Status: 'Active' },
                { ID: draftCfgID, Name: CANON_DRAFT_AI_CONFIGURATION_NAME, Status: 'Active' },
                { ID: judgeCfgID, Name: CANON_JUDGE_AI_CONFIGURATION_NAME, Status: 'Active' },
            ],
            Prompts: [
                { ID: extractionPromptID, Name: GRAPH_EXTRACTION_PROMPT_NAME, Status: 'Active' },
                { ID: judgePromptID, Name: GRAPH_EXTRACTION_JUDGE_PROMPT_NAME, Status: 'Active' },
            ],
            Models: [
                { ID: 'M-STRONG', Name: 'Swapped Strong Model', APIName: 'swapped-strong', IsActive: true },
                { ID: 'M-DRAFT', Name: 'Swapped Draft Model', APIName: 'swapped-draft', IsActive: true },
                { ID: 'M-JUDGE', Name: 'Swapped Judge Model', APIName: 'swapped-judge', IsActive: true },
            ],
            Vendors: [
                { ID: 'V-GOOGLE', Name: 'Google' },
                { ID: 'V-OPENAI', Name: 'OpenAI' },
            ],
            PromptModelsByPromptID: new Map([
                [
                    extractionPromptID,
                    [
                        {
                            ID: 'PM-1',
                            ModelID: 'M-STRONG',
                            VendorID: 'V-GOOGLE',
                            Vendor: 'Google',
                            ConfigurationID: strongCfgID,
                            Priority: 10,
                            EffortLevel: EXPECTED_HIGH_EFFORT,
                            Status: 'Active',
                        },
                        {
                            ID: 'PM-2',
                            ModelID: 'M-DRAFT',
                            VendorID: 'V-GOOGLE',
                            Vendor: 'Google',
                            ConfigurationID: draftCfgID,
                            Priority: 10,
                            EffortLevel: EXPECTED_LOW_EFFORT,
                            Status: 'Active',
                        },
                    ],
                ],
                [
                    judgePromptID,
                    [
                        {
                            ID: 'PM-3',
                            ModelID: 'M-JUDGE',
                            VendorID: 'V-OPENAI',
                            Vendor: 'OpenAI',
                            ConfigurationID: judgeCfgID,
                            Priority: 20,
                            EffortLevel: null,
                            Status: 'Active',
                        },
                    ],
                ],
            ]),
        };

        const user = createTestUser();
        const provider = createTestProvider(user);
        const resolvedStrong = await ResolveExtractionTierConfig('STRONG', user, provider, mockEngine);
        const resolvedDraft = await ResolveExtractionTierConfig('DRAFT', user, provider, mockEngine);
        const resolvedJudge = await ResolveExtractionJudgeConfig(CANON_JUDGE_AI_CONFIGURATION_NAME, user, provider, mockEngine);

        expect(resolvedStrong.ConfigurationID).toBe(strongCfgID);
        expect(resolvedStrong.PrimaryBinding.ModelName).toBe('Swapped Strong Model');
        expect(resolvedStrong.PrimaryBinding.EffortLevel).toBe(EXPECTED_HIGH_EFFORT);
        expect(resolvedDraft.ConfigurationID).toBe(draftCfgID);
        expect(resolvedDraft.PrimaryBinding.ModelName).toBe('Swapped Draft Model');
        expect(resolvedDraft.PrimaryBinding.EffortLevel).toBe(EXPECTED_LOW_EFFORT);
        expect(resolvedJudge.ConfigurationID).toBe(judgeCfgID);
        expect(resolvedJudge.PrimaryBinding.VendorName).toBe('OpenAI');

        // Verify deprecated inactive model binding is rejected fast
        const inactiveEngine: ExtractionMetadataSource = {
            ...mockEngine,
            Models: mockEngine.Models.map((m) => (m.ID === 'M-DRAFT' ? { ...m, IsActive: false } : m)),
        };
        await expect(ResolveExtractionTierConfig('DRAFT', user, provider, inactiveEngine)).rejects.toThrow(
            'missing or inactive AI Model',
        );
    });
});
