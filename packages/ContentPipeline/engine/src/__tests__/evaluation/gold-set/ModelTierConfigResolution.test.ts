import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { ExtractionRawValue } from '../../../graph/ModelExtractionOutputValidator.js';
import {
    CANON_DRAFT_AI_CONFIGURATION_NAME,
    CANON_EVAL_TARGET_SETTING_KEYS,
    CANON_JUDGE_AI_CONFIGURATION_NAME,
    CANON_STRONG_AI_CONFIGURATION_NAME,
    DEFAULT_CANON_EVAL_TARGETS,
    DistinctJudgeVendorError,
    type CanonEvalSettingSource,
    type ExtractionMetadataSource,
    GRAPH_EXTRACTION_JUDGE_PROMPT_NAME,
    GRAPH_EXTRACTION_PROMPT_NAME,
    ResolveCanonEvalTargets,
    ResolveExtractionJudgeConfig,
    ResolveExtractionTierConfig,
} from '../../../evaluation/gold-set/index.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..', '..', '..');
const FIXTURE_HIGH_EFFORT = 90; // Arbitrary fixture effort verifying config-driven resolution without pinning prod metadata
const FIXTURE_LOW_EFFORT = 15; // Arbitrary fixture effort strictly below FIXTURE_HIGH_EFFORT
const UPPERCASE_UUID_PATTERN = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const LIVE_EXTRACTION_TEST_METADATA =
    'metadata-optional/integration-test/tests/integration/.IT202-canon-wave1b-extraction-live.json';
const REPLAY_EXTRACTION_TEST_METADATA =
    'metadata-optional/integration-test/tests/integration/.IT203-canon-wave1b-extraction-replay.json';
const SUITE_METADATA = 'metadata-optional/integration-test/test-suites/.integration-suite.json';

interface MetadataRecordEntry {
    readonly fields: Readonly<Record<string, ExtractionRawValue>>;
    readonly relatedEntities?: Readonly<Record<string, ReadonlyArray<MetadataRecordEntry>>>;
    readonly primaryKey: { readonly ID: string };
    readonly sync?: Readonly<Record<string, ExtractionRawValue>>;
}

function readJsonArray(repoRelativePath: string): MetadataRecordEntry[] {
    return JSON.parse(readFileSync(resolve(REPO_ROOT, repoRelativePath), 'utf8')) as MetadataRecordEntry[];
}

function readSingleMetadataEntry(repoRelativePath: string): MetadataRecordEntry {
    const raw = JSON.parse(readFileSync(resolve(REPO_ROOT, repoRelativePath), 'utf8')) as
        | MetadataRecordEntry
        | MetadataRecordEntry[];
    const entries = Array.isArray(raw) ? raw : [raw];
    expect(entries).toHaveLength(1);
    return entries[0];
}

function assertWeeklyLiveTierOptIn(env: Readonly<Record<string, string | undefined>>): void {
    if (env['RUN_AGENT_TESTS'] !== '1' || env['MJ_INTEGRATION_TEST'] !== '1') {
        throw new Error(
            'D35 guard: live extraction tests execute exclusively in the D35 weekly live tier with RUN_AGENT_TESTS=1 and MJ_INTEGRATION_TEST=1.',
        );
    }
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
        Applications: [
            { ID: 'APP-KNOWLEDGE-HUB', Name: 'Knowledge Hub' } as IMetadataProvider['Applications'][number],
        ],
        CurrentUser: user,
    };
    return stub as IMetadataProvider;
}

describe('Model Tier AI Configuration & Eval Target Resolution (D57 / D50 / D59 / AC-1B2-1)', () => {
    it('defines active STRONG, DRAFT, and D49 JUDGE AI Configurations with UPPER-CASE IDs', () => {
        const configs = readJsonArray('metadata/ai-configurations/.ai-configurations.json');
        const configByName = new Map(configs.map((entry) => [String(entry.fields['Name']), entry]));

        const strong = configByName.get(CANON_STRONG_AI_CONFIGURATION_NAME);
        const draft = configByName.get(CANON_DRAFT_AI_CONFIGURATION_NAME);
        const judge = configByName.get(CANON_JUDGE_AI_CONFIGURATION_NAME);

        expect(strong?.fields['Status']).toBe('Active');
        expect(draft?.fields['Status']).toBe('Active');
        expect(judge?.fields['Status']).toBe('Active');
        expect(strong?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(draft?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(judge?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(strong?.primaryKey.ID).not.toBe(draft?.primaryKey.ID);
        expect(strong?.primaryKey.ID).not.toBe(judge?.primaryKey.ID);
    });

    it('binds STRONG and DRAFT via active unified models (without pinning concrete model names or effort numbers)', () => {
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
            const lookup = String(row.fields['ModelID']);
            const modelName = lookup.replace('@lookup:MJ: AI Models.Name=', '');
            expect(activeModelNames.has(modelName)).toBe(true);
            expect(inactiveModelNames.has(modelName)).toBe(false);
            expect(modelName).not.toContain('(High)');
            expect(modelName).not.toContain('(Medium)');
            expect(modelName).not.toContain('(Low)');
        }

        // Verify structural ordering (STRONG primary effort > DRAFT primary effort) without pinning exact numbers
        const sortByPriority = (rows: MetadataRecordEntry[]) =>
            [...rows].sort((a, b) => Number(b.fields['Priority'] ?? 0) - Number(a.fields['Priority'] ?? 0));
        const primaryStrongEffort = Number(sortByPriority(strongRows)[0].fields['EffortLevel']);
        const primaryDraftEffort = Number(sortByPriority(draftRows)[0].fields['EffortLevel']);
        expect(Number.isFinite(primaryStrongEffort)).toBe(true);
        expect(Number.isFinite(primaryDraftEffort)).toBe(true);
        expect(primaryStrongEffort).toBeGreaterThan(primaryDraftEffort);
    });

    it('binds Graph Extraction Judge exclusively to active vendor families distinct from extraction vendors', () => {
        const aiModels = readJsonArray('metadata/ai-models/.ai-models.json');
        const activeModelNames = new Set(
            aiModels.filter((m) => m.fields['IsActive'] !== false).map((m) => String(m.fields['Name'])),
        );

        const extractionPrompts = readJsonArray('metadata/prompts/.graph-concept-extraction-prompt.json');
        const extractionPrompt = extractionPrompts.find((p) => p.fields['Name'] === GRAPH_EXTRACTION_PROMPT_NAME);
        const extractionVendors = new Set(
            (extractionPrompt?.relatedEntities?.['MJ: AI Prompt Models'] ?? []).map((pm) =>
                String(pm.fields['VendorID']).replace('@lookup:MJ: AI Vendors.Name=', '').toLowerCase(),
            ),
        );

        const judgePrompts = readJsonArray('metadata/prompts/.graph-extraction-judge-prompt.json');
        const judgePrompt = judgePrompts.find((p) => p.fields['Name'] === GRAPH_EXTRACTION_JUDGE_PROMPT_NAME);
        expect(judgePrompt).toBeDefined();
        expect(judgePrompt?.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
        expect(judgePrompt?.fields['SelectionStrategy']).toBe('Specific');
        expect(judgePrompt?.fields['RequireSpecificModels']).toBe(true);

        const judgeBindings = judgePrompt?.relatedEntities?.['MJ: AI Prompt Models'] ?? [];
        expect(judgeBindings.length).toBeGreaterThanOrEqual(1);
        for (const row of judgeBindings) {
            expect(row.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
            expect(row.fields['ConfigurationID']).toBe(
                `@lookup:MJ: AI Configurations.Name=${CANON_JUDGE_AI_CONFIGURATION_NAME}`,
            );
            const modelName = String(row.fields['ModelID']).replace('@lookup:MJ: AI Models.Name=', '');
            const vendorName = String(row.fields['VendorID']).replace('@lookup:MJ: AI Vendors.Name=', '').toLowerCase();
            expect(activeModelNames.has(modelName)).toBe(true);
            expect(extractionVendors.has(vendorName)).toBe(false);
            expect(vendorName).not.toBe('vertex ai');
        }
    });

    it('defines D50/D59/D49 Canon eval target settings in .canon-eval-settings.json with UPPER-CASE IDs', () => {
        const settings = readJsonArray('metadata/application-settings/.canon-eval-settings.json');
        expect(settings.length).toBeGreaterThanOrEqual(Object.keys(CANON_EVAL_TARGET_SETTING_KEYS).length);
        const byName = new Map(settings.map((s) => [String(s.fields['Name']), s]));

        for (const entry of settings) {
            expect(entry.primaryKey.ID).toMatch(UPPERCASE_UUID_PATTERN);
            expect(entry.fields['ApplicationID']).toBe('@lookup:MJ: Applications.Name=Knowledge Hub');
        }

        for (const key of Object.values(CANON_EVAL_TARGET_SETTING_KEYS)) {
            const entry = byName.get(key);
            expect(entry, `Missing setting '${key}' in .canon-eval-settings.json`).toBeDefined();
            const parsed = Number(entry?.fields['Value']);
            expect(Number.isFinite(parsed) && parsed > 0 && parsed <= 1).toBe(true);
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
            'packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-baselines.ts',
            'packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b-slice61-eval.ts',
            'packages/TestingFramework/integration-test-suite/rigs/run-canon-wave1b4-multimodal-eval.ts',
        ];
        const forbiddenLiterals = [
            'gemini-4-neon',
            'gemini-4-hydrogen',
            'Gemini 4 Neon',
            'Gemini 4 Hydrogen',
            'claude-sonnet-',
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

    it('resolves arbitrary fixture bindings from AIEngine metadata, rejects inactive models, and checks ALL judge bindings (Finding 132)', async () => {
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
                { ID: 'M-STRONG', Name: 'Fixture Alpha Strong', APIName: 'fixture-alpha-strong', IsActive: true },
                { ID: 'M-DRAFT', Name: 'Fixture Beta Draft', APIName: 'fixture-beta-draft', IsActive: true },
                { ID: 'M-JUDGE-1', Name: 'Fixture Judge Primary', APIName: 'fixture-judge-1', IsActive: true },
                { ID: 'M-JUDGE-2', Name: 'Fixture Judge Fallback', APIName: 'fixture-judge-2', IsActive: true },
            ],
            Vendors: [
                { ID: 'V-EXT', Name: 'VendorAlpha' },
                { ID: 'V-JUDGE-1', Name: 'VendorBeta' },
                { ID: 'V-JUDGE-2', Name: 'VendorGamma' },
            ],
            PromptModelsByPromptID: new Map([
                [
                    extractionPromptID,
                    [
                        {
                            ID: 'PM-1',
                            ModelID: 'M-STRONG',
                            VendorID: 'V-EXT',
                            Vendor: 'VendorAlpha',
                            ConfigurationID: strongCfgID,
                            Priority: 10,
                            EffortLevel: FIXTURE_HIGH_EFFORT,
                            Status: 'Active',
                        },
                        {
                            ID: 'PM-2',
                            ModelID: 'M-DRAFT',
                            VendorID: 'V-EXT',
                            Vendor: 'VendorAlpha',
                            ConfigurationID: draftCfgID,
                            Priority: 10,
                            EffortLevel: FIXTURE_LOW_EFFORT,
                            Status: 'Active',
                        },
                    ],
                ],
                [
                    judgePromptID,
                    [
                        {
                            ID: 'PM-3',
                            ModelID: 'M-JUDGE-1',
                            VendorID: 'V-JUDGE-1',
                            Vendor: 'VendorBeta',
                            ConfigurationID: judgeCfgID,
                            Priority: 20,
                            EffortLevel: null,
                            Status: 'Active',
                        },
                        {
                            ID: 'PM-4',
                            ModelID: 'M-JUDGE-2',
                            VendorID: 'V-JUDGE-2',
                            Vendor: 'VendorGamma',
                            ConfigurationID: judgeCfgID,
                            Priority: 10,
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
        const resolvedJudge = await ResolveExtractionJudgeConfig(
            CANON_JUDGE_AI_CONFIGURATION_NAME,
            user,
            provider,
            mockEngine,
            ['VendorAlpha'],
        );

        expect(resolvedStrong.ConfigurationID).toBe(strongCfgID);
        expect(resolvedStrong.PrimaryBinding.ModelName).toBe('Fixture Alpha Strong');
        expect(resolvedStrong.PrimaryBinding.EffortLevel).toBe(FIXTURE_HIGH_EFFORT);
        expect(resolvedDraft.ConfigurationID).toBe(draftCfgID);
        expect(resolvedDraft.PrimaryBinding.ModelName).toBe('Fixture Beta Draft');
        expect(resolvedDraft.PrimaryBinding.EffortLevel).toBe(FIXTURE_LOW_EFFORT);
        expect(resolvedJudge.ConfigurationID).toBe(judgeCfgID);
        expect(resolvedJudge.AllBindings).toHaveLength(2);
        expect(resolvedJudge.PrimaryBinding.VendorName).toBe('VendorBeta');

        // Secondary fallback judge binding sharing extractor vendor must be rejected (Finding 132)
        const contaminatedFallbackEngine: ExtractionMetadataSource = {
            ...mockEngine,
            PromptModelsByPromptID: new Map([
                [extractionPromptID, mockEngine.PromptModelsByPromptID.get(extractionPromptID) ?? []],
                [
                    judgePromptID,
                    [
                        {
                            ID: 'PM-3',
                            ModelID: 'M-JUDGE-1',
                            VendorID: 'V-JUDGE-1',
                            Vendor: 'VendorBeta',
                            ConfigurationID: judgeCfgID,
                            Priority: 20,
                            EffortLevel: null,
                            Status: 'Active',
                        },
                        {
                            ID: 'PM-4-BAD',
                            ModelID: 'M-JUDGE-2',
                            VendorID: 'V-EXT',
                            Vendor: 'VendorAlpha',
                            ConfigurationID: judgeCfgID,
                            Priority: 5,
                            EffortLevel: null,
                            Status: 'Active',
                        },
                    ],
                ],
            ]),
        };
        await expect(
            ResolveExtractionJudgeConfig(
                CANON_JUDGE_AI_CONFIGURATION_NAME,
                user,
                provider,
                contaminatedFallbackEngine,
                ['VendorAlpha'],
            ),
        ).rejects.toThrow(DistinctJudgeVendorError);

        // Deprecated inactive model binding is rejected fast
        const inactiveEngine: ExtractionMetadataSource = {
            ...mockEngine,
            Models: mockEngine.Models.map((m) => (m.ID === 'M-DRAFT' ? { ...m, IsActive: false } : m)),
        };
        await expect(ResolveExtractionTierConfig('DRAFT', user, provider, inactiveEngine)).rejects.toThrow(
            'missing or inactive AI Model',
        );
    });

    it('resolves D50/D59/D49 evaluation target floors from Application Settings with overrides and clean fallbacks (Finding 128)', async () => {
        const user = createTestUser();
        const provider = createTestProvider(user);

        const storedValues = new Map<string, string>([
            [CANON_EVAL_TARGET_SETTING_KEYS.TargetConceptRecall, '0.77'],
            [CANON_EVAL_TARGET_SETTING_KEYS.TargetEdgeRecall, '0.58'],
            [CANON_EVAL_TARGET_SETTING_KEYS.TargetJudgedPrecision, '0.86'],
            [CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetConceptRecall, '0.42'],
            [CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetEdgeRecall, '0.31'],
        ]);
        const mockSettings: CanonEvalSettingSource = {
            Config: async () => undefined,
            GetSetting: (name: string) => storedValues.get(name),
        };

        const fromSettings = await ResolveCanonEvalTargets(user, provider, undefined, mockSettings);
        expect(fromSettings).toEqual({
            TargetConceptRecall: 0.77,
            TargetEdgeRecall: 0.58,
            TargetJudgedPrecision: 0.86,
            DraftTargetConceptRecall: 0.42,
            DraftTargetEdgeRecall: 0.31,
        });

        const withOverride = await ResolveCanonEvalTargets(
            user,
            provider,
            {
                [CANON_EVAL_TARGET_SETTING_KEYS.TargetEdgeRecall]: 0.62,
                [CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetConceptRecall]: 0.44,
            },
            mockSettings,
        );
        expect(withOverride.TargetConceptRecall).toBe(0.77);
        expect(withOverride.TargetEdgeRecall).toBe(0.62);
        expect(withOverride.TargetJudgedPrecision).toBe(0.86);
        expect(withOverride.DraftTargetConceptRecall).toBe(0.44);
        expect(withOverride.DraftTargetEdgeRecall).toBe(0.31);

        // Out-of-range or missing settings fall back cleanly to documented defaults
        expect(DEFAULT_CANON_EVAL_TARGETS.DraftTargetConceptRecall).toBe(0.40);
        expect(DEFAULT_CANON_EVAL_TARGETS.DraftTargetEdgeRecall).toBe(0.28);
        const evalSettingsFile = readJsonArray('metadata/application-settings/.canon-eval-settings.json');
        const bySettingName = new Map(evalSettingsFile.map((entry) => [String(entry.fields['Name']), String(entry.fields['Value'])]));
        expect(bySettingName.get(CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetConceptRecall)).toBe('0.40');
        expect(bySettingName.get(CANON_EVAL_TARGET_SETTING_KEYS.DraftTargetEdgeRecall)).toBe('0.28');
        const missingSettings: CanonEvalSettingSource = {
            Config: async () => undefined,
            GetSetting: () => undefined,
        };
        const missingFallback = await ResolveCanonEvalTargets(user, provider, undefined, missingSettings);
        expect(missingFallback).toEqual(DEFAULT_CANON_EVAL_TARGETS);

        const badSettings: CanonEvalSettingSource = {
            Config: async () => undefined,
            GetSetting: (name: string) =>
                name === CANON_EVAL_TARGET_SETTING_KEYS.TargetConceptRecall ? '1.5' : 'not-a-number',
        };
        const fallbackTargets = await ResolveCanonEvalTargets(user, provider, undefined, badSettings);
        expect(fallbackTargets).toEqual(DEFAULT_CANON_EVAL_TARGETS);

        // Provider / database errors from ApplicationSettingEngine MUST propagate and never be swallowed (Finding 128)
        const failingConfigSource: CanonEvalSettingSource = {
            Config: async () => {
                throw new Error('Database connection refused while loading MJ: Application Settings');
            },
            GetSetting: () => undefined,
        };
        await expect(ResolveCanonEvalTargets(user, provider, undefined, failingConfigSource)).rejects.toThrow(
            'Database connection refused while loading MJ: Application Settings',
        );

        const failingReadSource: CanonEvalSettingSource = {
            Config: async () => undefined,
            GetSetting: () => {
                throw new Error('ApplicationSettingEngine cache read failed');
            },
        };
        await expect(ResolveCanonEvalTargets(user, provider, undefined, failingReadSource)).rejects.toThrow(
            'ApplicationSettingEngine cache read failed',
        );
    });

    it('isolates IT202 strictly in the D35 Live Model suite and IT203 strictly in Deterministic (metadata-only check)', () => {
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: undefined, MJ_INTEGRATION_TEST: undefined })).toThrow(
            'D35 guard',
        );
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: '0', MJ_INTEGRATION_TEST: '1' })).toThrow('D35 guard');
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: '1', MJ_INTEGRATION_TEST: '0' })).toThrow('D35 guard');
        expect(() => assertWeeklyLiveTierOptIn({ RUN_AGENT_TESTS: '1', MJ_INTEGRATION_TEST: '1' })).not.toThrow();

        const it202 = readSingleMetadataEntry(LIVE_EXTRACTION_TEST_METADATA);
        const it203 = readSingleMetadataEntry(REPLAY_EXTRACTION_TEST_METADATA);

        expect(String(it202.fields['Name'])).toContain('IT202');
        expect(String(it203.fields['Name'])).toContain('IT203');

        const it202Config = it202.fields['Configuration'] as Readonly<Record<string, ExtractionRawValue>>;
        const it203Config = it203.fields['Configuration'] as Readonly<Record<string, ExtractionRawValue>>;
        expect(it202Config['tier']).toBe('live-model');
        expect(it203Config['tier']).toBe('deterministic');

        const suites = JSON.parse(readFileSync(resolve(REPO_ROOT, SUITE_METADATA), 'utf8')) as MetadataRecordEntry[];
        const deterministicSuite = suites.find((s) => s.fields['Name'] === 'Integration Tests — Deterministic');
        const liveSuite = suites.find((s) => s.fields['Name'] === 'Integration Tests — Live Model');
        expect(deterministicSuite).toBeDefined();
        expect(liveSuite).toBeDefined();

        const it202Ref = `@lookup:MJ: Tests.Name=${String(it202.fields['Name'])}`;
        const it203Ref = `@lookup:MJ: Tests.Name=${String(it203.fields['Name'])}`;
        const detLinks = deterministicSuite?.relatedEntities?.['MJ: Test Suite Tests'] ?? [];
        const liveLinks = liveSuite?.relatedEntities?.['MJ: Test Suite Tests'] ?? [];

        expect(detLinks.some((link) => link.fields['TestID'] === it202Ref)).toBe(false);
        expect(liveLinks.some((link) => link.fields['TestID'] === it202Ref)).toBe(true);
        expect(detLinks.some((link) => link.fields['TestID'] === it203Ref)).toBe(true);
        expect(liveLinks.some((link) => link.fields['TestID'] === it203Ref)).toBe(false);
    });
});
