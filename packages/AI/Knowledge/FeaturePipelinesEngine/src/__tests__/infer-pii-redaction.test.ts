import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJFeatureValueCacheEntity, MJRecordProcessEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    type DataFeatureSpec,
    FeaturePipelineVersionService,
    FeatureValueCacheService,
    LLM_FEATURE_PIPELINE_CAPABILITIES,
} from '@memberjunction/feature-pipelines';
import type { RecordProcessorContext, RecordRef } from '@memberjunction/record-set-processor-base';
import {
    AnchorVerbatimSpans,
    type IPIIDecisionModel,
    type IPIIRedactionOperator,
    type PIIOperatorApplyContext,
    PIIStage2FailedClosedError,
} from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    type IPromptExecutionAdapter,
    MJPIIProtectionEngine,
    PIIProtectionStartup,
    RedactionModeResolver,
    type RedactionModeRow,
} from '@memberjunction/pii-protection-mj';
import { BaseFeaturePipelineDriver, type FeaturePipelineComputeRequest, type FeaturePipelineComputeResult } from '../drivers/BaseFeaturePipelineDriver.js';
import { InferProcessor, type FeatureValueWriteParams } from '../processors/InferProcessor.js';
import { CacheEntry } from './helpers/cache-entry.js';
import { AIEngine } from '@memberjunction/aiengine';
import type { AIPromptParams, AIPromptRunResult, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';

@RegisterClass(BasePIIRedactionMode, 'FPTestCustomTagRedactionMode')
class FPTestCustomTagRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'fp_custom_tag';
    public readonly IsReversible = false;

    public ToOperator(): IPIIRedactionOperator {
        return {
            Name: this.OperatorName,
            IsReversible: false,
            Apply: (ctx: PIIOperatorApplyContext) => `{{CLEAN:${ctx.EntityType}}}`,
        };
    }
}

const MODE_ROWS: RedactionModeRow[] = [
    {
        ID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
        Name: 'Redact',
        DriverClass: 'RedactPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
        Status: 'Active',
    },
    {
        ID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
        Name: 'Pseudonymize',
        DriverClass: 'PseudonymizePIIRedactionMode',
        IsReversible: true,
        DefaultConfig: '{"UnknownTokenBehavior":"KeepLiteral"}',
        Status: 'Active',
    },
    {
        ID: 'AA11BB22-CC33-4D44-8E55-FF6677889900',
        Name: 'CustomTag',
        DriverClass: 'FPTestCustomTagRedactionMode',
        IsReversible: false,
        Status: 'Active',
    },
];

class CapturingDriver extends BaseFeaturePipelineDriver {
    public get Capabilities() {
        return LLM_FEATURE_PIPELINE_CAPABILITIES;
    }

    public CallCount = 0;
    public CapturedPromptData: Record<string, unknown> | null = null;
    public CapturedUserMessage: string | null = null;
    public OutputToReturn: Record<string, unknown> = { Summary: 'Done' };
    public OutputForPromptData?: (promptData: Record<string, unknown>) => Record<string, unknown>;

    public ValidateOutputs(): string[] {
        return [];
    }

    public async ComputeOutputs(params: FeaturePipelineComputeRequest): Promise<FeaturePipelineComputeResult> {
        this.CallCount++;
        this.CapturedPromptData = await params.Hooks.BuildPromptData(params.Record, params.Context);
        this.CapturedUserMessage = await params.Hooks.BuildUserMessage(params.Record, params.Context);
        return {
            Success: true,
            RawResult: this.OutputForPromptData
                ? this.OutputForPromptData(this.CapturedPromptData)
                : this.OutputToReturn,
        };
    }
}

class TestInferProcessor extends InferProcessor {
    private readonly driver: CapturingDriver;
    public RecordedWrites: FeatureValueWriteParams[] = [];
    public CapturedChallengerParams: AIPromptParams[] = [];

    constructor(
        promptID: string,
        spec: DataFeatureSpec,
        redactionModeID: string | null,
        driver: CapturingDriver,
        resolver?: RedactionModeResolver,
        writesHistory = false
    ) {
        super(promptID, undefined, spec, null, redactionModeID);
        this.driver = driver;
        this.PIIModeResolver = resolver;
        this.WritesHistory = writesHistory;
    }

    protected override async ResolveDriver(): Promise<BaseFeaturePipelineDriver> {
        return this.driver;
    }

    protected override async SyncPromptTemplateText(): Promise<void> {
        // No-op in unit test
    }

    protected override async UpsertFeatureValues(params: FeatureValueWriteParams): Promise<{ Upserted: number; Unchanged: number; Previous: Record<string, null> }> {
        this.RecordedWrites.push(params);
        return { Upserted: 1, Unchanged: 0, Previous: {} };
    }

    protected override async ExecuteChallengerPrompt(params: AIPromptParams): Promise<AIPromptRunResult<unknown>> {
        this.CapturedChallengerParams.push(params);
        return {
            success: true,
            result: { Summary: 'Challenger done' },
        } as unknown as AIPromptRunResult<unknown>;
    }
}

function makeContext(): RecordProcessorContext {
    return {
        ContextUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Tester' } as unknown as UserInfo,
        Provider: {
            EntityByID: () => undefined,
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider,
        DryRun: false,
        BypassCache: false,
        EntityID: '22222222-2222-4222-8222-222222222222',
        RecordProcessID: '33333333-3333-4333-8333-333333333333',
    };
}

function makeRecord(overrides?: Partial<{ RecordID: string; Record: Record<string, unknown> }>): RecordRef {
    return {
        RecordID: overrides?.RecordID ?? 'rec-101',
        EntityID: '22222222-2222-4222-8222-222222222222',
        Record: overrides?.Record ?? {
            ID: '550e8400-e29b-41d4-a716-446655440000',
            Email: 'alice@example.org',
            Notes: 'Applicant SSN is 123-45-6789',
        },
    };
}

describe('InferProcessor PII Redaction Integration', () => {
    void FPTestCustomTagRedactionMode;
    const promptID = '44444444-4444-4444-8444-444444444444';
    const challengerPromptID = '55555555-5555-4555-8555-555555555555';

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined as never);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            {
                ID: promptID,
                Name: 'Test Feature Prompt',
                TemplateText: 'Analyze {{ record }} {{ constraints }}',
                ResponseFormat: 'JSON',
            } as unknown as MJAIPromptEntityExtended,
            {
                ID: challengerPromptID,
                Name: 'Challenger Feature Prompt',
                TemplateText: 'Shadow analyze {{ record }}',
                ResponseFormat: 'JSON',
            } as unknown as MJAIPromptEntityExtended,
        ]);
        vi.spyOn(AIEngine.Instance, 'PromptModels', 'get').mockReturnValue([]);
    });

    it('scrubs promptData, BuildUserMessage, AND FeatureValueCache keys BEFORE drivers/cache see them', async () => {
        const driver = new CapturingDriver();
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Customer Summary',
            Description: 'Summarizes notes',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'], RecordAsUserMessage: true },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: true, KeyFields: ['Email', 'Notes'] },
        };

        const lookupSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Lookup').mockResolvedValue(null);
        const storeSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Store').mockResolvedValue({ ID: 'cache-1' } as never);

        const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, driver, resolver);
        const res = await proc.ProcessRecord(makeRecord(), makeContext());

        expect(res.Status).toBe('Succeeded');
        // Prompt data scrubbed
        expect(JSON.stringify(driver.CapturedPromptData)).not.toContain('alice@example.org');
        expect(JSON.stringify(driver.CapturedPromptData)).not.toContain('123-45-6789');
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('[REDACTED_EMAIL_ADDRESS]');
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('[REDACTED_US_SSN]');
        // BuildUserMessage scrubbed
        expect(driver.CapturedUserMessage).not.toBeNull();
        expect(driver.CapturedUserMessage!).not.toContain('alice@example.org');
        expect(driver.CapturedUserMessage!).not.toContain('123-45-6789');
        // FeatureValueCache keys scrubbed (ZERO raw PII in KeyJSON/KeyDisplay!)
        expect(lookupSpy).toHaveBeenCalledTimes(1);
        expect(storeSpy).toHaveBeenCalledTimes(1);
        const storedArg = storeSpy.mock.calls[0][0];
        expect(storedArg.keyJSON).not.toContain('alice@example.org');
        expect(storedArg.keyJSON).not.toContain('123-45-6789');
        expect(storedArg.keyDisplay).not.toContain('alice@example.org');
        expect(storedArg.keyDisplay).not.toContain('123-45-6789');
    });

    it.each([MODE_ROWS[0], MODE_ROWS[1]])('protects HIPAA scalar leaves in prompts and cache keys with $Name', async mode => {
        const values = { DateOfBirth: new Date('1958-03-14'), MRN: 482913 };
        const model: IPIIDecisionModel = {
            Name: 'Clinical identifiers',
            TrustTier: 'Local',
            SupportsCandidateVerification: false,
            SupportsSpanExtraction: true,
            ExtractSpans: async ({ Texts }) => Texts.map(text => AnchorVerbatimSpans(text, [
                { EntityType: 'DATE_TIME', Value: values.DateOfBirth.toISOString(), Score: 0.99 },
                { EntityType: 'MRN', Value: String(values.MRN), Score: 0.99 },
            ])),
        };
        MJPIIProtectionEngine.Instance.Configure({ Stage2Model: model });
        try {
            const driver = new CapturingDriver();
            driver.OutputForPromptData = data => ({ Summary: JSON.stringify(data.record) });
            const spec: DataFeatureSpec = {
                Name: 'Patient summary',
                Description: 'Summarizes a patient record',
                PromptID: promptID,
                Context: { Fields: Object.keys(values), RecordAsUserMessage: true },
                Caching: { Cacheable: true, KeyFields: Object.keys(values) },
                Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
                PIIProtection: { Profile: 'HIPAA_SafeHarbor', RehydrateOutputs: mode.IsReversible },
            };
            const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
            vi.spyOn(FeatureValueCacheService.Instance, 'Lookup').mockResolvedValue(null);
            const store = vi.spyOn(FeatureValueCacheService.Instance, 'Store')
                .mockResolvedValue(CacheEntry({ ID: 'cache-patient' }));
            const proc = new TestInferProcessor(promptID, spec, mode.ID, driver, resolver);
            const result = await proc.ProcessRecord(makeRecord({ Record: { GetAll: () => values } }), makeContext());
            expect(result.Status).toBe('Succeeded');
            expect(store).toHaveBeenCalledOnce();
            const { keyJSON, keyDisplay, outputsJSON } = store.mock.calls[0][0];
            for (const text of [JSON.stringify(driver.CapturedPromptData), driver.CapturedUserMessage, keyJSON, keyDisplay, outputsJSON]) {
                expect(text).not.toMatch(/1958|482913/);
                // FeatureValueKey normalizes the JSON key to lowercase.
                expect(text?.toUpperCase()).toContain(mode.IsReversible ? '[[PII:DATE_TIME_1]]' : '[REDACTED_DATE_TIME]');
                expect(text?.toUpperCase()).toContain(mode.IsReversible ? '[[PII:MRN_1]]' : '[REDACTED_MRN]');
            }
            if (mode.IsReversible) {
                expect(result.ResultPayload).toMatchObject({
                    Summary: JSON.stringify({ DateOfBirth: values.DateOfBirth.toISOString(), MRN: String(values.MRN) }),
                });
            }
        } finally {
            MJPIIProtectionEngine.Instance.ClearStage2Model();
        }
    });

    it('supports custom @RegisterClass(BasePIIRedactionMode, ...) plugins via RedactionModeID', async () => {
        const driver = new CapturingDriver();
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Custom Mode Pipeline',
            Description: 'Tests custom plugin',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'] },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: false },
        };

        const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[2].ID, driver, resolver);
        const res = await proc.ProcessRecord(makeRecord(), makeContext());

        expect(res.Status).toBe('Succeeded');
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('{{CLEAN:EMAIL_ADDRESS}}');
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('{{CLEAN:US_SSN}}');
    });

    it('rehydrates string output values when IsReversible=true AND RehydrateOutputs=true while keeping inputs & cache scrubbed', async () => {
        const driver = new CapturingDriver();
        driver.OutputToReturn = { Summary: 'Contact [[PII:EMAIL_ADDRESS_1]] regarding [[PII:US_SSN_1]]' };
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Reversible Pipeline',
            Description: 'Rehydrates output',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'], RecordAsUserMessage: true },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: true, KeyFields: ['Email'] },
            PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
        };

        vi.spyOn(FeatureValueCacheService.Instance, 'Lookup').mockResolvedValue(null);
        const storeSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Store').mockResolvedValue({ ID: 'cache-2' } as never);

        const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[1].ID, driver, resolver);
        const res = await proc.ProcessRecord(makeRecord(), makeContext());

        expect(res.Status).toBe('Succeeded');
        // Prompt & UserMessage saw only placeholders
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('[[PII:EMAIL_ADDRESS_1]]');
        expect(JSON.stringify(driver.CapturedPromptData)).not.toContain('alice@example.org');
        expect(driver.CapturedUserMessage!).not.toContain('alice@example.org');
        // Cache key & stored cache outputs remain scrubbed
        const storedArg = storeSpy.mock.calls[0][0];
        expect(storedArg.keyJSON).not.toContain('alice@example.org');
        expect(storedArg.outputsJSON).not.toContain('alice@example.org');
        // Materialized ResultPayload is rehydrated!
        expect((res.ResultPayload as Record<string, unknown>)['Summary']).toBe(
            'Contact alice@example.org regarding 123-45-6789'
        );
    });

    it('rehydrates cached outputs and recomputes annotations on single-record cache hit (F-5)', async () => {
        const driver = new CapturingDriver();
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Single Cache Hit Rehydration',
            Description: 'Tests single-record cache hit rehydration',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'] },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: true, KeyFields: ['Email'] },
            CaptureReasoning: true,
            PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
        };

        const cachedRow = {
            ID: 'cache-hit-1',
            AIPromptRunID: 'run-cached-1',
            OutputsJSON: JSON.stringify({
                Summary: 'Reach [[PII:EMAIL_ADDRESS_1]] about [[PII:US_SSN_1]]',
                reasoning: 'Matched record for [[PII:EMAIL_ADDRESS_1]]',
            }),
        } as unknown as MJFeatureValueCacheEntity;
        vi.spyOn(FeatureValueCacheService.Instance, 'Lookup').mockResolvedValue(cachedRow);

        const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[1].ID, driver, resolver, true);
        const res = await proc.ProcessRecord(makeRecord(), makeContext());

        expect(res.Status).toBe('Succeeded');
        expect(driver.CallCount).toBe(0);
        expect((res.ResultPayload as Record<string, unknown>)['Summary']).toBe(
            'Reach alice@example.org about 123-45-6789'
        );
        expect(proc.RecordedWrites).toHaveLength(1);
        expect((proc.RecordedWrites[0].Payload as Record<string, unknown>)['Summary']).toBe(
            'Reach alice@example.org about 123-45-6789'
        );
        expect(proc.RecordedWrites[0].Reasoning).toBe('Matched record for alice@example.org');
    });

    it('keeps distinct PII KeyFields separate via server-keyed HMAC across both cache miss and cache hit while keeping KeyJSON/KeyDisplay scrubbed (F-2)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Churn Risk Classifier',
            Description: 'Classifies churn risk without collapsing distinct PII keys',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'] },
            Outputs: [{ Name: 'Risk', Ref: '$.Risk' }],
            Caching: { Cacheable: true, KeyFields: ['Email'] },
        };

        const recAlice = makeRecord({
            RecordID: 'rec-alice',
            Record: {
                ID: '550e8400-e29b-41d4-a716-446655440001',
                Email: 'alice@example.org',
                Notes: 'Customer says she wants to churn next month',
            },
        });
        const recBob = makeRecord({
            RecordID: 'rec-bob',
            Record: {
                ID: '550e8400-e29b-41d4-a716-446655440002',
                Email: 'bob@example.org',
                Notes: 'Customer renewed happily for two years',
            },
        });

        const storedEntries = new Map<string, MJFeatureValueCacheEntity>();
        vi.spyOn(FeatureValueCacheService.Instance, 'BatchLookup').mockImplementation(async (args) => {
            const hits = new Map<string, MJFeatureValueCacheEntity>();
            for (const h of args.keyHashes) {
                const entry = storedEntries.get(h);
                if (entry) {
                    hits.set(h, entry);
                }
            }
            return hits;
        });
        const storeSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Store').mockImplementation(async (args) => {
            // KeyJSON & KeyDisplay MUST contain ZERO raw PII!
            expect(args.keyJSON).not.toContain('alice@example.org');
            expect(args.keyJSON).not.toContain('bob@example.org');
            expect(args.keyDisplay).not.toContain('alice@example.org');
            expect(args.keyDisplay).not.toContain('bob@example.org');
            // KeyHash MUST be keyed (never equal to an unkeyed SHA-256 of the raw email)
            const unkeyedAlice = createHash('sha256').update('{"Email":"alice@example.org"}').digest('hex');
            expect(args.keyHash).not.toBe(unkeyedAlice);
            const row = {
                ID: `cache-${storedEntries.size + 1}`,
                KeyHash: args.keyHash,
                OutputsJSON: args.outputsJSON,
                AIPromptRunID: args.aiPromptRunID ?? 'run-1',
            } as unknown as MJFeatureValueCacheEntity;
            storedEntries.set(args.keyHash, row);
            return row;
        });

        // 1. Cache MISS batch: Alice & Bob MUST produce 2 distinct keys and 2 driver calls!
        const missDriver = new CapturingDriver();
        missDriver.OutputForPromptData = (promptData) => {
            const notes = String((promptData['record'] as Record<string, unknown> | undefined)?.['Notes'] ?? promptData['Notes'] ?? '');
            return { Risk: notes.includes('churn') ? 'AT RISK' : 'HEALTHY' };
        };
        const missProc = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, missDriver, resolver, true);
        const missResults = await missProc.ProcessBatch([recAlice, recBob], makeContext());

        expect(missDriver.CallCount).toBe(2);
        expect(storeSpy).toHaveBeenCalledTimes(2);
        expect(storedEntries.size).toBe(2);
        expect((missResults.get('rec-alice')?.ResultPayload as Record<string, unknown>)['Risk']).toBe('AT RISK');
        expect((missResults.get('rec-bob')?.ResultPayload as Record<string, unknown>)['Risk']).toBe('HEALTHY');

        // 2. Cache HIT batch: re-running Alice & Bob hits each record's OWN cached row with 0 driver calls!
        const hitDriver = new CapturingDriver();
        const hitProc = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, hitDriver, resolver, true);
        const hitResults = await hitProc.ProcessBatch([recAlice, recBob], makeContext());

        expect(hitDriver.CallCount).toBe(0);
        expect((hitResults.get('rec-alice')?.ResultPayload as Record<string, unknown>)['Risk']).toBe('AT RISK');
        expect((hitResults.get('rec-bob')?.ResultPayload as Record<string, unknown>)['Risk']).toBe('HEALTHY');
    });

    it('rehydrates per-record outputs accurately on batch cache hits AND batch cache-miss fan-out when sharing a non-PII KeyField (F-2, F-5)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Batch Cache Rehydration',
            Description: 'Tests batch cache hit & miss fan-out per-record rehydration',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'] },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: true, KeyFields: ['Segment'] },
            CaptureReasoning: true,
            PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
        };

        // Intentionally reverse JS property order + include an unrelated PII column to verify canonical numbering
        const recAlice = makeRecord({
            RecordID: 'rec-alice',
            Record: {
                ID: '550e8400-e29b-41d4-a716-446655440001',
                Segment: 'Enterprise',
                UnrelatedCol: 'noise@example.org',
                Notes: 'Applicant SSN is 123-45-6789',
                Email: 'alice@example.org',
            },
        });
        const recBob = makeRecord({
            RecordID: 'rec-bob',
            Record: {
                ID: '550e8400-e29b-41d4-a716-446655440002',
                Segment: 'Enterprise',
                Email: 'bob@example.org',
                Notes: 'Applicant SSN is 234-56-7890',
            },
        });

        // 1. Batch CACHE HIT: both records legitimately share non-PII KeyFields {"Segment":"enterprise"}
        const hitDriver = new CapturingDriver();
        vi.spyOn(FeatureValueCacheService.Instance, 'BatchLookup').mockImplementation(async (args) => {
            expect(args.keyHashes).toHaveLength(1);
            return new Map<string, MJFeatureValueCacheEntity>([
                [
                    args.keyHashes[0],
                    {
                        ID: 'cache-batch-1',
                        AIPromptRunID: 'run-batch-1',
                        OutputsJSON: JSON.stringify({
                            Summary: 'Contact [[PII:EMAIL_ADDRESS_1]] re [[PII:US_SSN_1]]',
                            reasoning: 'Derived for [[PII:EMAIL_ADDRESS_1]]',
                        }),
                    } as unknown as MJFeatureValueCacheEntity,
                ],
            ]);
        });

        const hitProc = new TestInferProcessor(promptID, spec, MODE_ROWS[1].ID, hitDriver, resolver, true);
        const hitResults = await hitProc.ProcessBatch([recAlice, recBob], makeContext());

        expect(hitDriver.CallCount).toBe(0);
        expect((hitResults.get('rec-alice')?.ResultPayload as Record<string, unknown>)['Summary']).toBe(
            'Contact alice@example.org re 123-45-6789'
        );
        expect((hitResults.get('rec-bob')?.ResultPayload as Record<string, unknown>)['Summary']).toBe(
            'Contact bob@example.org re 234-56-7890'
        );
        expect(hitProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-alice')?.Reasoning).toBe(
            'Derived for alice@example.org'
        );
        expect(hitProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-bob')?.Reasoning).toBe(
            'Derived for bob@example.org'
        );

        // 2. Batch CACHE MISS fan-out: driver runs ONCE for the shared Segment key and Bob gets BOB's PII (never Alice's!)
        const missDriver = new CapturingDriver();
        missDriver.OutputToReturn = { Summary: 'Contact [[PII:EMAIL_ADDRESS_1]] re [[PII:US_SSN_1]]' };
        vi.spyOn(FeatureValueCacheService.Instance, 'BatchLookup').mockResolvedValue(new Map());
        vi.spyOn(FeatureValueCacheService.Instance, 'Store').mockResolvedValue({ ID: 'cache-batch-2' } as never);

        const missProc = new TestInferProcessor(promptID, spec, MODE_ROWS[1].ID, missDriver, resolver, true);
        const missResults = await missProc.ProcessBatch([recAlice, recBob], makeContext());

        expect(missDriver.CallCount).toBe(1);
        expect((missResults.get('rec-alice')?.ResultPayload as Record<string, unknown>)['Summary']).toBe(
            'Contact alice@example.org re 123-45-6789'
        );
        expect((missResults.get('rec-bob')?.ResultPayload as Record<string, unknown>)['Summary']).toBe(
            'Contact bob@example.org re 234-56-7890'
        );
    });

    it('scrubs shadow challenger inputs on a Feature Value Cache hit (F-4)', async () => {
        const driver = new CapturingDriver();
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Shadow Challenger Scrubbing',
            Description: 'Tests challenger scrubbing on cache hit',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'], RecordAsUserMessage: true },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: true, KeyFields: ['Email'] },
        };

        vi.spyOn(FeatureValueCacheService.Instance, 'Lookup').mockResolvedValue({
            ID: 'cache-shadow-1',
            AIPromptRunID: 'run-cached-shadow',
            OutputsJSON: JSON.stringify({ Summary: 'Cached result' }),
        } as unknown as MJFeatureValueCacheEntity);

        const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, driver, resolver, true);
        proc.ChallengerConfig = {
            Enabled: true,
            WorkType: 'Infer',
            SampleRate: 1,
            ChallengerPromptID: challengerPromptID,
            MaxLatencyMs: 5_000,
        };

        const res = await proc.ProcessRecord(makeRecord(), makeContext());
        await proc.FlushShadowInFlight();

        expect(res.Status).toBe('Succeeded');
        expect(driver.CallCount).toBe(0);
        expect(proc.CapturedChallengerParams).toHaveLength(1);
        const shadowParams = proc.CapturedChallengerParams[0];
        const shadowDataJson = JSON.stringify(shadowParams.data);
        expect(shadowDataJson).not.toContain('alice@example.org');
        expect(shadowDataJson).not.toContain('123-45-6789');
        expect(shadowDataJson).toContain('[REDACTED_EMAIL_ADDRESS]');
        expect(shadowDataJson).toContain('[REDACTED_US_SSN]');

        const shadowUserMsg = String(shadowParams.conversationMessages?.[0]?.content ?? '');
        expect(shadowUserMsg).not.toContain('alice@example.org');
        expect(shadowUserMsg).not.toContain('123-45-6789');
        expect(shadowUserMsg).toContain('[REDACTED_EMAIL_ADDRESS]');
    });

    it('fails closed when HIPAA_SafeHarbor profile is selected with no Stage-2 model configured (F-6)', async () => {
        const driver = new CapturingDriver();
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'HIPAA Clinical Notes',
            Description: 'Must fail closed without Stage-2 model',
            PromptID: promptID,
            Context: { Fields: ['Notes'] },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: false },
            PIIProtection: { Profile: 'HIPAA_SafeHarbor' },
        };

        const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, driver, resolver);
        const hipaaRec = makeRecord({
            Record: {
                ID: '550e8400-e29b-41d4-a716-446655440099',
                Notes: 'Patient Jane Doe diagnosed with diabetes, MRN 994422',
            },
        });

        await expect(proc.ProcessRecord(hipaaRec, makeContext())).rejects.toBeInstanceOf(
            PIIStage2FailedClosedError
        );
        expect(driver.CapturedPromptData).toBeNull();
    });

    it('has zero overhead and leaves data untouched when RecordProcess.RedactionModeID is null', async () => {
        const driver = new CapturingDriver();
        const loaderSpy = vi.fn(async () => MODE_ROWS);
        const resolver = new RedactionModeResolver({ Loader: loaderSpy });
        const spec: DataFeatureSpec = {
            Name: 'No PII Mode Pipeline',
            Description: 'Default off',
            PromptID: promptID,
            Context: { Fields: ['Email', 'Notes'], RecordAsUserMessage: true },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: false },
        };

        const proc = new TestInferProcessor(promptID, spec, null, driver, resolver);
        const res = await proc.ProcessRecord(makeRecord(), makeContext());

        expect(res.Status).toBe('Succeeded');
        expect(loaderSpy).not.toHaveBeenCalled();
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('alice@example.org');
        expect(driver.CapturedUserMessage!).toContain('123-45-6789');
    });

    it('carries RecordProcess.RedactionModeID from InferProcessor.FromRecordProcess into ResolvePin SpecHash', async () => {
        const baseSpec: DataFeatureSpec = {
            Name: 'Spec Hash Check',
            Description: 'Checks SpecHash',
            PromptID: promptID,
            Context: { Fields: ['Email'] },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: false },
        };
        const makeRow = (redactionModeID: string | null): MJRecordProcessEntity =>
            ({
                ID: 'rp-1',
                Name: 'Spec Hash Check',
                PromptID: promptID,
                Configuration: JSON.stringify(baseSpec),
                OutputMapping: null,
                InputMapping: null,
                RedactionModeID: redactionModeID,
                ChallengerConfigurationObject: null,
            }) as unknown as MJRecordProcessEntity;

        const procOff = InferProcessor.FromRecordProcess(makeRow(null));
        const procOn = InferProcessor.FromRecordProcess(makeRow(MODE_ROWS[0].ID));
        const prompt = AIEngine.Instance.Prompts[0];

        const pinOff = await procOff.ResolvePin(prompt, makeContext());
        const pinOn = await procOn.ResolvePin(prompt, makeContext());
        expect(pinOn.SpecHash).not.toBe(pinOff.SpecHash);
    });

    it('preserves full-record cache key distinctness for Query and EntityDocument contexts when KeyFields is omitted (Cycle 4 F-1)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });

        const checkDistinctness = async (contextSpec: DataFeatureSpec['Context']) => {
            const spec: DataFeatureSpec = {
                Name: 'Whole-Record Key Distinctness',
                Description: 'Omitted KeyFields must keep full record identity including ID',
                PromptID: promptID,
                Context: contextSpec,
                Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
                Caching: { Cacheable: true },
            };

            const cacheStore = new Map<string, MJFeatureValueCacheEntity>();
            const batchLookupSpy = vi
                .spyOn(FeatureValueCacheService.Instance, 'BatchLookup')
                .mockImplementation(async (params) => {
                    const out = new Map<string, MJFeatureValueCacheEntity>();
                    for (const h of params.keyHashes) {
                        const hit = cacheStore.get(h);
                        if (hit) out.set(h, hit);
                    }
                    return out;
                });
            const lookupSpy = vi
                .spyOn(FeatureValueCacheService.Instance, 'Lookup')
                .mockImplementation(async (params) => cacheStore.get(params.keyHash) ?? null);
            const storeSpy = vi
                .spyOn(FeatureValueCacheService.Instance, 'Store')
                .mockImplementation(async (params) => {
                    const row = {
                        ID: `cache-${cacheStore.size + 1}`,
                        KeyHash: params.keyHash,
                        KeyJSON: params.keyJSON,
                        KeyDisplay: params.keyDisplay,
                        ResultPayload: JSON.stringify(params.resultPayload),
                    } as unknown as MJFeatureValueCacheEntity;
                    cacheStore.set(params.keyHash, row);
                    return row;
                });

            try {
                const driverOff = new CapturingDriver();
                driverOff.OutputForPromptData = (pd) => ({ Summary: `off:${String((pd.record as { ID?: string })?.ID)}` });
                const driverOn = new CapturingDriver();
                driverOn.OutputForPromptData = (pd) => ({ Summary: `on:${String((pd.record as { ID?: string })?.ID)}` });

                const recA = makeRecord({
                    RecordID: '550e8400-e29b-41d4-a716-446655440011',
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440011', Status: 'Active', Notes: 'No PII' },
                });
                const recB = makeRecord({
                    RecordID: '550e8400-e29b-41d4-a716-446655440022',
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440022', Status: 'Active', Notes: 'No PII' },
                });

                // Unredacted baseline: 2 distinct cache entries, 2 driver calls
                const procOff = new TestInferProcessor(promptID, spec, null, driverOff, resolver);
                const offRes = await procOff.ProcessBatch([recA, recB], makeContext());
                expect(driverOff.CallCount).toBe(2);
                expect(offRes.get(recA.RecordID)?.ResultPayload).not.toEqual(offRes.get(recB.RecordID)?.ResultPayload);

                // Redacted path: MUST produce 2 distinct cache keys and 2 driver calls (never share A's answer with B)
                cacheStore.clear();
                const procOn = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, driverOn, resolver);
                const onRes = await procOn.ProcessBatch([recA, recB], makeContext());
                expect(driverOn.CallCount).toBe(2);
                expect(cacheStore.size).toBe(2);
                expect(onRes.get(recA.RecordID)?.ResultPayload).toEqual({
                    Summary: 'on:550e8400-e29b-41d4-a716-446655440011',
                });
                expect(onRes.get(recB.RecordID)?.ResultPayload).toEqual({
                    Summary: 'on:550e8400-e29b-41d4-a716-446655440022',
                });
            } finally {
                batchLookupSpy.mockRestore();
                lookupSpy.mockRestore();
                storeSpy.mockRestore();
            }
        };

        // 1. Query context with Context.Fields projection & no KeyFields
        await checkDistinctness({
            Fields: ['Status'],
            QueryID: 'query-account-summary',
            QueryParams: { AccountID: '$.ID' },
        });
        // 2. EntityDocument context with Context.Fields projection & no KeyFields
        await checkDistinctness({
            Fields: ['Status'],
            EntityDocumentID: 'doc-account-profile',
        });
    });

    it('fails closed when Stage-2 decision model throws 503 under EnterpriseNER so raw names never reach the LLM (Cycle 4 F-3)', async () => {
        const failingStage2: IPIIDecisionModel = {
            ModelID: 'mock-503-stage2',
            TrustTier: 'Local',
            VerifyCandidates: async () => {
                throw new Error('HTTP 503 Service Unavailable');
            },
            ExtractSpans: async () => {
                throw new Error('HTTP 503 Service Unavailable');
            },
        };
        MJPIIProtectionEngine.Instance.Configure({ Stage2Model: failingStage2 });

        try {
            const driver = new CapturingDriver();
            const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
            const spec: DataFeatureSpec = {
                Name: 'EnterpriseNER Feature Pipeline',
                Description: 'Must fail closed when Stage 2 returns 503',
                PromptID: promptID,
                Context: { Fields: ['Notes'] },
                Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
                Caching: { Cacheable: false },
                PIIProtection: { Profile: 'EnterpriseNER' },
            };

            const proc = new TestInferProcessor(promptID, spec, MODE_ROWS[0].ID, driver, resolver);
            const rec = makeRecord({
                Record: {
                    ID: '550e8400-e29b-41d4-a716-446655440088',
                    Notes: 'Patient Jane Doe lives in Boston',
                },
            });

            await expect(proc.ProcessRecord(rec, makeContext())).rejects.toBeInstanceOf(PIIStage2FailedClosedError);
            expect(driver.CallCount).toBe(0);
            expect(driver.CapturedPromptData).toBeNull();
        } finally {
            MJPIIProtectionEngine.Instance.ClearStage2Model();
        }
    });

    it('inherits Decision pipeline RedactionModeID & PIIProtection on an unredacted LLM escalation target (Cycle 4 F-6)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const targetPromptID = '99999999-9999-4999-8999-999999999999';
        const targetPipelineID = 'target-llm-pipeline-id';

        const targetSpec: DataFeatureSpec = {
            Name: 'Unredacted LLM Target',
            Description: 'Target row has RedactionModeID = null',
            PromptID: targetPromptID,
            PipelineType: 'LLM',
            Context: { Fields: ['Email', 'Notes'], RecordAsUserMessage: true },
            Outputs: [{ Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } }],
            Caching: { Cacheable: false },
        };
        const targetRow = {
            ID: targetPipelineID,
            Name: 'Unredacted LLM Target',
            EntityID: 'entity-1',
            WorkType: 'Infer',
            Status: 'Active',
            PromptID: targetPromptID,
            Configuration: JSON.stringify(targetSpec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: null,
            ChallengerConfigurationObject: null,
        } as unknown as MJRecordProcessEntity;

        const targetDriver = new CapturingDriver();
        targetDriver.OutputToReturn = { Tier: 'Enterprise' };

        // Spy on BaseFeaturePipelineDriver resolution via FromRecordProcess target processor
        const origFromRP = InferProcessor.FromRecordProcess.bind(InferProcessor);
        let capturedTargetProcessor: InferProcessor | null = null;
        const fromSpy = vi.spyOn(InferProcessor, 'FromRecordProcess').mockImplementation((rp, prov, inherited) => {
            const built = origFromRP(rp, prov, inherited);
            capturedTargetProcessor = built;
            // Stub driver, prompt-template sync, & preflight on the built target processor
            vi.spyOn(
                built as unknown as { ResolveDriver: () => Promise<BaseFeaturePipelineDriver> },
                'ResolveDriver'
            ).mockResolvedValue(targetDriver);
            vi.spyOn(
                built as unknown as { SyncPromptTemplateText: () => Promise<void> },
                'SyncPromptTemplateText'
            ).mockResolvedValue(undefined);
            vi.spyOn(built, 'Preflight').mockResolvedValue();
            return built;
        });

        // Register targetPromptID in AIEngine mock alongside promptID
        const prevPrompts = AIEngine.Instance.Prompts;
        const targetPrompt = { ...prevPrompts[0], ID: targetPromptID, Name: 'Target LLM Prompt' };
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([...prevPrompts, targetPrompt]);

        try {
            const decisionSpec: DataFeatureSpec = {
                Name: 'Protected Decision Pipeline',
                Description: 'Redacts records and escalates low-confidence answers',
                PromptID: promptID,
                PipelineType: 'Decision',
                Context: { Fields: ['Email', 'Notes'] },
                Outputs: [{ Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } }],
                Caching: { Cacheable: false },
                Escalation: { PipelineID: targetPipelineID, BelowConfidence: 0.8 },
                PIIProtection: { Profile: 'StructuredPII' },
            };

            const decisionDriver = new CapturingDriver();
            // Return low confidence (< 0.8) so the record escalates to the target LLM pipeline
            decisionDriver.ComputeOutputs = async (params) => {
                decisionDriver.CallCount++;
                decisionDriver.CapturedPromptData = await params.Hooks.BuildPromptData(params.Record, params.Context);
                return {
                    Success: true,
                    RawResult: { Tier: 'Standard' },
                    Confidence: { Tier: 0.35 },
                };
            };

            const fakeEntity = {
                ID: 'entity-1',
                Name: 'Contacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Notes', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Tier', IsPrimaryKey: false, Type: 'nvarchar' },
                ],
            };
            const provider = {
                EntityByName: (name: string) => (name === 'Contacts' ? fakeEntity : undefined),
                EntityByID: (id: string) => (id === 'entity-1' ? fakeEntity : undefined),
                GetEntityObject: async () => ({
                    Load: async () => true,
                    ...targetRow,
                }),
            } as unknown as IMetadataProvider;

            const decisionProc = new TestInferProcessor(promptID, decisionSpec, MODE_ROWS[0].ID, decisionDriver, resolver);
            const ctx: RecordProcessorContext = {
                ...makeContext(),
                Provider: provider,
                EntityID: 'entity-1',
            };

            const rec = makeRecord();
            const batchRes = await decisionProc.ProcessBatch([rec], ctx);
            expect(batchRes.get(rec.RecordID)?.ErrorMessage).toBeUndefined();
            expect(batchRes.get(rec.RecordID)?.Status).toBe('Succeeded');
            expect(targetDriver.CallCount).toBe(1);

            // Target LLM driver MUST receive scrubbed data (ZERO raw PII!) even though target row had RedactionModeID = null
            const targetPromptJson = JSON.stringify(targetDriver.CapturedPromptData);
            expect(targetPromptJson).not.toContain('alice@example.org');
            expect(targetPromptJson).not.toContain('123-45-6789');
            expect(targetPromptJson).toContain('[REDACTED_EMAIL_ADDRESS]');
            expect(targetPromptJson).toContain('[REDACTED_US_SSN]');
            expect(targetDriver.CapturedUserMessage).not.toContain('alice@example.org');
            expect(targetDriver.CapturedUserMessage).toContain('[REDACTED_EMAIL_ADDRESS]');

            // Target pin MUST include the inherited RedactionModeID
            expect(capturedTargetProcessor).not.toBeNull();
            const unredactedTarget = origFromRP(targetRow, provider);
            const targetPinInherited = await capturedTargetProcessor!.ResolvePin(targetPrompt, ctx);
            const targetPinRaw = await unredactedTarget.ResolvePin(targetPrompt, ctx);
            expect(targetPinInherited.SpecHash).not.toBe(targetPinRaw.SpecHash);
        } finally {
            fromSpy.mockRestore();
        }
    });

    it('invalidates FeatureValueCache when RedactionModeID or PIIProtection profile changes even with non-PII KeyFields (F-7)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const cacheStore = new Map<string, MJFeatureValueCacheEntity>();
        const lookupSpy = vi
            .spyOn(FeatureValueCacheService.Instance, 'Lookup')
            .mockImplementation(async (params) => cacheStore.get(params.keyHash) ?? null);
        const storeSpy = vi
            .spyOn(FeatureValueCacheService.Instance, 'Store')
            .mockImplementation(async (params) => {
                const row = {
                    ID: `cache-${cacheStore.size + 1}`,
                    KeyHash: params.keyHash,
                    KeyJSON: params.keyJSON,
                    KeyDisplay: params.keyDisplay,
                    OutputsJSON: params.outputsJSON,
                } as unknown as MJFeatureValueCacheEntity;
                cacheStore.set(params.keyHash, row);
                return row;
            });

        // Stage-2 mock so EnterpriseNER / HIPAA_SafeHarbor runs cleanly without failing closed
        const fakeStage2: IPIIDecisionModel = {
            Name: 'FakeStage2F7',
            SupportsCandidateVerification: true,
            SupportsSpanExtraction: true,
            TrustTier: 'Local',
            VerifyCandidates: async (cands) =>
                cands.map((c) => ({ CandidateIndex: c.CandidateIndex, IsPII: true, Confidence: 0.9 })),
            ExtractSpans: async (req) =>
                req.Texts.map((text) => {
                    const idx = text.indexOf('Jane Doe');
                    return idx >= 0
                        ? [{ Start: idx, End: idx + 'Jane Doe'.length, EntityType: 'PERSON', Score: 0.95, Priority: 60 }]
                        : [];
                }),
        };
        MJPIIProtectionEngine.Instance.Configure({ Stage2Model: fakeStage2 });

        try {
            // Non-PII key field (CompanyName) while context field Notes contains PII + PERSON name
            const rec = makeRecord({
                RecordID: 'rec-f7-1',
                Record: {
                    ID: '550e8400-e29b-41d4-a716-446655440099',
                    CompanyName: 'Acme Industrial Corp',
                    Notes: 'Contact Jane Doe at alice@example.org',
                },
            });

            const baseSpec: DataFeatureSpec = {
                Name: 'Company Enrichment',
                Description: 'Keyed by non-PII CompanyName',
                PromptID: promptID,
                Context: { Fields: ['CompanyName', 'Notes'] },
                Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
                Caching: { Cacheable: true, KeyFields: ['CompanyName'] },
                PIIProtection: { Profile: 'StructuredPII' },
            };

            // 1. Run under Pseudonymize + StructuredPII -> computes and stores in cache
            const driverPseudo = new CapturingDriver();
            driverPseudo.OutputToReturn = { Summary: 'Echo Jane Doe and [[PII:EMAIL_ADDRESS_1]]' };
            const procPseudo = new TestInferProcessor(promptID, baseSpec, MODE_ROWS[1].ID, driverPseudo, resolver);
            const res1 = await procPseudo.ProcessRecord(rec, makeContext());
            expect(res1.Status).toBe('Succeeded');
            expect(driverPseudo.CallCount).toBe(1);
            expect(cacheStore.size).toBe(1);

            // 2. Re-run with SAME RedactionModeID (lowercase UUID) + SAME PIIProtection -> MUST HIT cache
            const driverSame = new CapturingDriver();
            driverSame.OutputToReturn = { Summary: 'Should not run' };
            const procSame = new TestInferProcessor(promptID, baseSpec, MODE_ROWS[1].ID.toLowerCase(), driverSame, resolver);
            const resSame = await procSame.ProcessRecord(rec, makeContext());
            expect(resSame.Status).toBe('Succeeded');
            expect(driverSame.CallCount).toBe(0);
            expect(resSame.ResultPayload).toEqual({ Summary: 'Echo Jane Doe and [[PII:EMAIL_ADDRESS_1]]' });

            // 3. Switch mode from Pseudonymize -> Redact (same non-PII CompanyName!) -> MUST MISS cache!
            const driverRedact = new CapturingDriver();
            driverRedact.OutputToReturn = { Summary: 'Clean redacted summary' };
            const procRedact = new TestInferProcessor(promptID, baseSpec, MODE_ROWS[0].ID, driverRedact, resolver);
            const resRedact = await procRedact.ProcessRecord(rec, makeContext());
            expect(resRedact.Status).toBe('Succeeded');
            expect(driverRedact.CallCount).toBe(1);
            expect(resRedact.ResultPayload).toEqual({ Summary: 'Clean redacted summary' });
            expect(cacheStore.size).toBe(2);

            // 4. Switch profile from StructuredPII -> HIPAA_SafeHarbor (same Redact mode, same non-PII CompanyName!) -> MUST MISS cache!
            const hipaaSpec: DataFeatureSpec = {
                ...baseSpec,
                PIIProtection: { Profile: 'HIPAA_SafeHarbor' },
            };
            const driverHipaa = new CapturingDriver();
            driverHipaa.OutputToReturn = { Summary: 'HIPAA scrubbed summary' };
            const procHipaa = new TestInferProcessor(promptID, hipaaSpec, MODE_ROWS[0].ID, driverHipaa, resolver);
            const resHipaa = await procHipaa.ProcessRecord(rec, makeContext());
            expect(resHipaa.Status).toBe('Succeeded');
            expect(driverHipaa.CallCount).toBe(1);
            expect(JSON.stringify(driverHipaa.CapturedPromptData)).not.toContain('Jane Doe');
            expect(resHipaa.ResultPayload).toEqual({ Summary: 'HIPAA scrubbed summary' });
            expect(cacheStore.size).toBe(3);

            // 5. Unredacted pipeline (RedactionModeID = null) preserves exact plain FeatureValueCacheService keyHash
            const expectedPlainKey = await FeatureValueCacheService.Instance.ComputeCacheKey({
                keyFields: ['CompanyName'],
                recordData: rec.Record as Record<string, unknown>,
            });
            const driverOff = new CapturingDriver();
            driverOff.OutputToReturn = { Summary: 'Unredacted' };
            const procOff = new TestInferProcessor(promptID, baseSpec, null, driverOff, resolver);
            await procOff.ProcessRecord(rec, makeContext());
            const lastLookupKeyHash = lookupSpy.mock.calls[lookupSpy.mock.calls.length - 1][0].keyHash;
            expect(lastLookupKeyHash).toBe(expectedPlainKey.keyHash);
            expect(storeSpy).toHaveBeenCalled();
        } finally {
            lookupSpy.mockRestore();
            storeSpy.mockRestore();
            MJPIIProtectionEngine.Instance.ClearStage2Model();
        }
    });

    it('succeeds on ambiguous 9-digit and EIN-like fields under default StructuredPII with PIIProtectionStartup defaults while still failing closed for semantic/FailClosed/explicit Stage-2 (Cycle 3 F-4)', async () => {
        const shippedRoutesAdapter: IPromptExecutionAdapter = {
            FindPromptByName: async (name: string) => ({ ID: `prompt-${name}`, Name: name }) as never,
            ResolvePromptRoutes: async () => [
                {
                    ModelID: 'm-gemini',
                    ModelName: 'Gemini 3.1 Flash-Lite',
                    VendorName: 'Google',
                    DriverClass: 'GeminiLLM',
                    Priority: 1,
                },
                {
                    ModelID: 'm-claude',
                    ModelName: 'Claude Haiku 4.5',
                    VendorName: 'Anthropic',
                    DriverClass: 'AnthropicLLM',
                    Priority: 2,
                },
            ],
            ExecutePrompt: async () => {
                throw new Error('Must never invoke ExecutePrompt for un-attested Public_Cloud routes');
            },
        };

        const ctx = makeContext();
        PIIProtectionStartup.Instance.ConfigureStage2Model(ctx.ContextUser, ctx.Provider, {
            PromptAdapter: shippedRoutesAdapter,
        });

        try {
            const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
            const defaultSpec: DataFeatureSpec = {
                Name: 'Account Enrichment',
                Description: 'Default StructuredPII profile',
                PromptID: promptID,
                Context: { Fields: ['AccountNumber', 'MemberNumber', 'ExternalID', 'Notes'], RecordAsUserMessage: true },
                Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
                Caching: { Cacheable: false },
            };

            const driver = new CapturingDriver();
            const proc = new TestInferProcessor(promptID, defaultSpec, MODE_ROWS[0].ID, driver, resolver);

            // 1. Ambiguous 9-digit AccountNumber, numeric MemberNumber, and EIN-like ExternalID MUST succeed
            for (const payload of [
                { ID: '550e8400-e29b-41d4-a716-446655440101', AccountNumber: '482910384' },
                { ID: '550e8400-e29b-41d4-a716-446655440102', MemberNumber: 482910384 },
                { ID: '550e8400-e29b-41d4-a716-446655440103', ExternalID: '12-3456789' },
            ]) {
                const res = await proc.ProcessRecord(
                    makeRecord({ RecordID: payload.ID, Record: payload }),
                    ctx
                );
                expect(res.Status).toBe('Succeeded');
            }
            expect(proc.PIIStage2DegradedCount).toBeGreaterThan(0);

            // 2. Real SSN alongside ambiguous AccountNumber MUST still be redacted while succeeding
            const mixedDriver = new CapturingDriver();
            const mixedProc = new TestInferProcessor(promptID, defaultSpec, MODE_ROWS[0].ID, mixedDriver, resolver);
            const mixedRes = await mixedProc.ProcessRecord(
                makeRecord({
                    RecordID: '550e8400-e29b-41d4-a716-446655440104',
                    Record: {
                        ID: '550e8400-e29b-41d4-a716-446655440104',
                        AccountNumber: '482910384',
                        Notes: 'Employee SSN 123-45-6789',
                    },
                }),
                ctx
            );
            expect(mixedRes.Status).toBe('Succeeded');
            expect(JSON.stringify(mixedDriver.CapturedPromptData)).toContain('[REDACTED_US_SSN]');
            expect(JSON.stringify(mixedDriver.CapturedPromptData)).not.toContain('123-45-6789');

            // 3. Semantic profiles, FailClosed profiles, semantic EntityTypes, and explicit EnableStage2=true MUST fail closed!
            const failCases: Array<{ Label: string; PIIProtection: DataFeatureSpec['PIIProtection']; Record: Record<string, unknown> }> = [
                {
                    Label: 'EnterpriseNER',
                    PIIProtection: { Profile: 'EnterpriseNER' },
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440201', Notes: 'Patient Jane Doe lives in Boston' },
                },
                {
                    Label: 'HIPAA_SafeHarbor',
                    PIIProtection: { Profile: 'HIPAA_SafeHarbor' },
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440202', Notes: 'Patient Jane Doe diagnosed with diabetes' },
                },
                {
                    Label: 'PCIDSS',
                    PIIProtection: { Profile: 'PCIDSS' },
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440203', AccountNumber: '482910384' },
                },
                {
                    Label: 'StructuredPII + explicit EnableStage2=true',
                    PIIProtection: { Profile: 'StructuredPII', EnableStage2: true },
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440204', AccountNumber: '482910384' },
                },
                {
                    Label: 'StructuredPII + semantic EntityTypes',
                    PIIProtection: { Profile: 'StructuredPII', EntityTypes: ['US_SSN', 'PERSON'] },
                    Record: { ID: '550e8400-e29b-41d4-a716-446655440205', Notes: 'Jane Doe' },
                },
            ];

            for (const tc of failCases) {
                const failDriver = new CapturingDriver();
                const failProc = new TestInferProcessor(
                    promptID,
                    { ...defaultSpec, PIIProtection: tc.PIIProtection },
                    MODE_ROWS[0].ID,
                    failDriver,
                    resolver
                );
                await expect(
                    failProc.ProcessRecord(makeRecord({ RecordID: String(tc.Record.ID), Record: tc.Record }), ctx),
                    tc.Label
                ).rejects.toBeInstanceOf(PIIStage2FailedClosedError);
                expect(failDriver.CallCount, tc.Label).toBe(0);
            }
        } finally {
            MJPIIProtectionEngine.Instance.ClearStage2Model();
        }
    });

    it('rehydrates escalated key-group sibling records from their own vaults without leaking sample PII into payload or reasoning (F-2)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const targetPromptID = '99999999-9999-4999-8999-999999999998';
        const targetPipelineID = 'target-llm-fanout-pipeline';

        const targetSpec: DataFeatureSpec = {
            Name: 'Budget Owner LLM Target',
            Description: 'Target LLM pipeline returning reasoning referencing the pseudonymized email token',
            PromptID: targetPromptID,
            PipelineType: 'LLM',
            CaptureReasoning: true,
            Context: { Fields: ['JobTitle', 'Email'] },
            Outputs: [{ Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } }],
            Caching: { Cacheable: false },
        };
        const targetRow = {
            ID: targetPipelineID,
            Name: 'Budget Owner LLM Target',
            EntityID: 'entity-1',
            WorkType: 'Infer',
            Status: 'Active',
            PromptID: targetPromptID,
            Configuration: JSON.stringify(targetSpec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: null,
            ChallengerConfigurationObject: null,
        } as unknown as MJRecordProcessEntity;

        const targetDriver = new CapturingDriver();
        targetDriver.OutputToReturn = {
            Tier: 'Enterprise',
            reasoning: '[[PII:EMAIL_ADDRESS_1]] is the budget owner',
        };

        const origFromRP = InferProcessor.FromRecordProcess.bind(InferProcessor);
        const fromSpy = vi.spyOn(InferProcessor, 'FromRecordProcess').mockImplementation((rp, prov, inherited) => {
            const built = origFromRP(rp, prov, inherited);
            vi.spyOn(
                built as unknown as { ResolveDriver: () => Promise<BaseFeaturePipelineDriver> },
                'ResolveDriver'
            ).mockResolvedValue(targetDriver);
            vi.spyOn(
                built as unknown as { SyncPromptTemplateText: () => Promise<void> },
                'SyncPromptTemplateText'
            ).mockResolvedValue(undefined);
            vi.spyOn(built, 'Preflight').mockResolvedValue();
            return built;
        });

        const prevPrompts = AIEngine.Instance.Prompts;
        const targetPrompt = { ...prevPrompts[0], ID: targetPromptID, Name: 'Budget Owner LLM Prompt' };
        const promptsSpy = vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([...prevPrompts, targetPrompt]);
        const batchLookupSpy = vi.spyOn(FeatureValueCacheService.Instance, 'BatchLookup').mockResolvedValue(new Map());

        try {
            const decisionSpec: DataFeatureSpec = {
                Name: 'Decision Escalation Fanout',
                Description: 'Cacheable decision pipeline with Pseudonymize + RehydrateOutputs escalating to LLM',
                PromptID: promptID,
                PipelineType: 'Decision',
                CaptureReasoning: true,
                Context: { Fields: ['JobTitle', 'Email'] },
                Outputs: [{ Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } }],
                Caching: { Cacheable: true, KeyFields: ['JobTitle'] },
                Escalation: { PipelineID: targetPipelineID, BelowConfidence: 0.8 },
                PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
            };

            const decisionDriver = new CapturingDriver();
            decisionDriver.ComputeOutputs = async (params) => {
                decisionDriver.CallCount++;
                decisionDriver.CapturedPromptData = await params.Hooks.BuildPromptData(params.Record, params.Context);
                return {
                    Success: true,
                    RawResult: { Tier: 'Standard' },
                    Confidence: { Tier: 0.35 },
                };
            };

            const fakeEntity = {
                ID: 'entity-1',
                Name: 'Contacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { Name: 'JobTitle', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Tier', IsPrimaryKey: false, Type: 'nvarchar' },
                ],
            };
            const provider = {
                EntityByName: (name: string) => (name === 'Contacts' ? fakeEntity : undefined),
                EntityByID: (id: string) => (id === 'entity-1' ? fakeEntity : undefined),
                GetEntityObject: async () => ({
                    Load: async () => true,
                    ...targetRow,
                }),
            } as unknown as IMetadataProvider;

            const decisionProc = new TestInferProcessor(
                promptID,
                decisionSpec,
                MODE_ROWS[1].ID, // Pseudonymize (IsReversible = true)
                decisionDriver,
                resolver,
                true // WritesHistory = true so RecordedWrites captures each record's Payload & Reasoning
            );
            const ctx: RecordProcessorContext = {
                ...makeContext(),
                Provider: provider,
                EntityID: 'entity-1',
            };

            const recA = makeRecord({
                RecordID: 'rec-alice',
                Record: { ID: '550e8400-e29b-41d4-a716-446655440301', JobTitle: 'CFO', Email: 'alice@example.org' },
            });
            const recB = makeRecord({
                RecordID: 'rec-bob',
                Record: { ID: '550e8400-e29b-41d4-a716-446655440302', JobTitle: 'CFO', Email: 'bob@example.net' },
            });

            const batchRes = await decisionProc.ProcessBatch([recA, recB], ctx);
            expect(batchRes.get('rec-alice')?.Status).toBe('Succeeded');
            expect(batchRes.get('rec-bob')?.Status).toBe('Succeeded');
            expect(targetDriver.CallCount).toBe(1);

            const writeA = decisionProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-alice' && !w.OmitValues)!;
            const writeB = decisionProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-bob' && !w.OmitValues)!;
            expect(writeA).toBeDefined();
            expect(writeB).toBeDefined();

            // Record A receives ONLY Alice's rehydrated email, never Bob's
            expect(JSON.stringify(writeA.Payload)).toContain('alice@example.org');
            expect(JSON.stringify(writeA.Payload)).not.toContain('bob@example.net');
            expect(writeA.Reasoning).toContain("Escalated to LLM pipeline 'Budget Owner LLM Target'");
            expect(writeA.Reasoning).toContain('alice@example.org is the budget owner');
            expect(writeA.Reasoning).not.toContain('bob@example.net');

            // Record B receives ONLY Bob's rehydrated email + escalation note, NEVER Alice's email!
            expect(JSON.stringify(writeB.Payload)).toContain('bob@example.net');
            expect(JSON.stringify(writeB.Payload)).not.toContain('alice@example.org');
            expect(writeB.Reasoning).toContain("Escalated to LLM pipeline 'Budget Owner LLM Target'");
            expect(writeB.Reasoning).toContain('bob@example.net is the budget owner');
            expect(writeB.Reasoning).not.toContain('alice@example.org');
            expect(JSON.stringify(batchRes.get('rec-bob')?.ResultPayload)).toContain('bob@example.net');
            expect(JSON.stringify(batchRes.get('rec-bob')?.ResultPayload)).not.toContain('alice@example.org');
        } finally {
            fromSpy.mockRestore();
            promptsSpy.mockRestore();
            batchLookupSpy.mockRestore();
        }
    });

    it('materializes escalated key-group siblings through the target scrubber when parent has no RedactionModeID (Cycle 2 F-3 case 1)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const targetPromptID = '99999999-9999-4999-8999-999999999997';
        const targetPipelineID = 'target-llm-only-pii-pipeline';

        const targetSpec: DataFeatureSpec = {
            Name: 'Target Reversible LLM',
            Description: 'Target LLM pipeline with own Pseudonymize + RehydrateOutputs',
            PromptID: targetPromptID,
            PipelineType: 'LLM',
            CaptureReasoning: true,
            Context: { Fields: ['JobTitle', 'Email'] },
            Outputs: [
                { Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } },
                { Name: 'OwnerEmail', Ref: '$.OwnerEmail', Target: { Mode: 'field', EntityFieldName: 'OwnerEmail' } },
            ],
            Caching: { Cacheable: false },
            PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
        };
        const targetRow = {
            ID: targetPipelineID,
            Name: 'Target Reversible LLM',
            EntityID: 'entity-1',
            WorkType: 'Infer',
            Status: 'Active',
            PromptID: targetPromptID,
            Configuration: JSON.stringify(targetSpec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: MODE_ROWS[1].ID, // Pseudonymize on target ONLY
            ChallengerConfigurationObject: null,
        } as unknown as MJRecordProcessEntity;

        const targetDriver = new CapturingDriver();
        targetDriver.OutputToReturn = {
            Tier: 'Enterprise',
            OwnerEmail: '[[PII:EMAIL_ADDRESS_1]]',
            reasoning: '[[PII:EMAIL_ADDRESS_1]] is the budget owner',
        };

        const origFromRP = InferProcessor.FromRecordProcess.bind(InferProcessor);
        const fromSpy = vi.spyOn(InferProcessor, 'FromRecordProcess').mockImplementation((rp, prov, inherited) => {
            const built = origFromRP(rp, prov, inherited);
            vi.spyOn(
                built as unknown as { ResolveDriver: () => Promise<BaseFeaturePipelineDriver> },
                'ResolveDriver'
            ).mockResolvedValue(targetDriver);
            vi.spyOn(
                built as unknown as { SyncPromptTemplateText: () => Promise<void> },
                'SyncPromptTemplateText'
            ).mockResolvedValue(undefined);
            vi.spyOn(built, 'Preflight').mockResolvedValue();
            return built;
        });

        const prevPrompts = AIEngine.Instance.Prompts;
        const targetPrompt = { ...prevPrompts[0], ID: targetPromptID, Name: 'Target Reversible LLM Prompt' };
        const promptsSpy = vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([...prevPrompts, targetPrompt]);
        const batchLookupSpy = vi.spyOn(FeatureValueCacheService.Instance, 'BatchLookup').mockResolvedValue(new Map());

        try {
            // Parent Decision pipeline has NO RedactionModeID (null) and NO PIIProtection
            const decisionSpec: DataFeatureSpec = {
                Name: 'Unredacted Parent Escalating To Reversible Target',
                Description: 'Cacheable decision pipeline with no RedactionModeID escalating to reversible LLM',
                PromptID: promptID,
                PipelineType: 'Decision',
                CaptureReasoning: true,
                Context: { Fields: ['JobTitle', 'Email'] },
                Outputs: [
                    { Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } },
                    { Name: 'OwnerEmail', Ref: '$.OwnerEmail', Target: { Mode: 'field', EntityFieldName: 'OwnerEmail' } },
                ],
                Caching: { Cacheable: true, KeyFields: ['JobTitle'] },
                Escalation: { PipelineID: targetPipelineID, BelowConfidence: 0.8 },
            };

            const decisionDriver = new CapturingDriver();
            decisionDriver.ComputeOutputs = async (params) => {
                decisionDriver.CallCount++;
                decisionDriver.CapturedPromptData = await params.Hooks.BuildPromptData(params.Record, params.Context);
                return {
                    Success: true,
                    RawResult: { Tier: 'Standard', OwnerEmail: '' },
                    Confidence: { Tier: 0.35, OwnerEmail: 0.35 },
                };
            };

            const fakeEntity = {
                ID: 'entity-1',
                Name: 'Contacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { Name: 'JobTitle', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Tier', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'OwnerEmail', IsPrimaryKey: false, Type: 'nvarchar' },
                ],
            };
            const provider = {
                EntityByName: (name: string) => (name === 'Contacts' ? fakeEntity : undefined),
                EntityByID: (id: string) => (id === 'entity-1' ? fakeEntity : undefined),
                GetEntityObject: async () => ({
                    Load: async () => true,
                    ...targetRow,
                }),
            } as unknown as IMetadataProvider;

            const decisionProc = new TestInferProcessor(
                promptID,
                decisionSpec,
                null, // Parent has NO RedactionModeID!
                decisionDriver,
                resolver,
                true
            );
            const ctx: RecordProcessorContext = {
                ...makeContext(),
                Provider: provider,
                EntityID: 'entity-1',
            };

            const recA = makeRecord({
                RecordID: 'rec-f3-alice',
                Record: { ID: '550e8400-e29b-41d4-a716-446655440401', JobTitle: 'CFO', Email: 'alice@example.org' },
            });
            const recB = makeRecord({
                RecordID: 'rec-f3-bob',
                Record: { ID: '550e8400-e29b-41d4-a716-446655440402', JobTitle: 'CFO', Email: 'bob@example.net' },
            });

            const batchRes = await decisionProc.ProcessBatch([recA, recB], ctx);
            expect(batchRes.get('rec-f3-alice')?.Status).toBe('Succeeded');
            expect(batchRes.get('rec-f3-bob')?.Status).toBe('Succeeded');
            expect(targetDriver.CallCount).toBe(1);

            const writeA = decisionProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-f3-alice' && !w.OmitValues)!;
            const writeB = decisionProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-f3-bob' && !w.OmitValues)!;
            expect(writeA).toBeDefined();
            expect(writeB).toBeDefined();

            // Sample record A is rehydrated with Alice's email
            expect((writeA.Payload as { OwnerEmail: string }).OwnerEmail).toBe('alice@example.org');
            expect(writeA.Reasoning).toContain('alice@example.org is the budget owner');
            expect(JSON.stringify(writeA.Payload)).not.toContain('[[PII:');

            // Sibling record B is ALSO rehydrated with Bob's email (NEVER literal '[[PII:...]]' or Alice's email!)
            expect((writeB.Payload as { OwnerEmail: string }).OwnerEmail).toBe('bob@example.net');
            expect(writeB.Reasoning).toContain("Escalated to LLM pipeline 'Target Reversible LLM'");
            expect(writeB.Reasoning).toContain('bob@example.net is the budget owner');
            expect(JSON.stringify(writeB.Payload)).not.toContain('[[PII:');
            expect(writeB.Reasoning).not.toContain('[[PII:');
            expect(JSON.stringify(writeB.Payload)).not.toContain('alice@example.org');
            expect((batchRes.get('rec-f3-bob')?.ResultPayload as { OwnerEmail: string }).OwnerEmail).toBe('bob@example.net');
        } finally {
            fromSpy.mockRestore();
            promptsSpy.mockRestore();
            batchLookupSpy.mockRestore();
        }
    });

    it('uses the target pipeline field order when parent and target have different KeyFields / Context.Fields orders (Cycle 2 F-3 case 2)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const targetPromptID = '99999999-9999-4999-8999-999999999996';
        const targetPipelineID = 'target-llm-different-field-order';

        // Target orders PrimaryEmail BEFORE BackupEmail (and uses PrimaryEmail as its KeyField),
        // so EMAIL_ADDRESS_1 = PrimaryEmail and EMAIL_ADDRESS_2 = BackupEmail.
        const targetSpec: DataFeatureSpec = {
            Name: 'Target Primary First LLM',
            Description: 'Target LLM pipeline with PrimaryEmail before BackupEmail',
            PromptID: targetPromptID,
            PipelineType: 'LLM',
            CaptureReasoning: true,
            Context: { Fields: ['JobTitle', 'PrimaryEmail', 'BackupEmail'] },
            Outputs: [
                { Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } },
                { Name: 'PrimaryOwner', Ref: '$.PrimaryOwner', Target: { Mode: 'field', EntityFieldName: 'PrimaryOwner' } },
            ],
            Caching: { Cacheable: true, KeyFields: ['PrimaryEmail'] },
            PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
        };
        const targetRow = {
            ID: targetPipelineID,
            Name: 'Target Primary First LLM',
            EntityID: 'entity-1',
            WorkType: 'Infer',
            Status: 'Active',
            PromptID: targetPromptID,
            Configuration: JSON.stringify(targetSpec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: MODE_ROWS[1].ID, // Pseudonymize
            ChallengerConfigurationObject: null,
        } as unknown as MJRecordProcessEntity;

        const targetDriver = new CapturingDriver();
        targetDriver.OutputToReturn = {
            Tier: 'Enterprise',
            PrimaryOwner: '[[PII:EMAIL_ADDRESS_1]]',
            reasoning: 'Primary is [[PII:EMAIL_ADDRESS_1]], backup is [[PII:EMAIL_ADDRESS_2]]',
        };

        const origFromRP = InferProcessor.FromRecordProcess.bind(InferProcessor);
        const fromSpy = vi.spyOn(InferProcessor, 'FromRecordProcess').mockImplementation((rp, prov, inherited) => {
            const built = origFromRP(rp, prov, inherited);
            vi.spyOn(
                built as unknown as { ResolveDriver: () => Promise<BaseFeaturePipelineDriver> },
                'ResolveDriver'
            ).mockResolvedValue(targetDriver);
            vi.spyOn(
                built as unknown as { SyncPromptTemplateText: () => Promise<void> },
                'SyncPromptTemplateText'
            ).mockResolvedValue(undefined);
            vi.spyOn(built, 'Preflight').mockResolvedValue();
            return built;
        });

        const prevPrompts = AIEngine.Instance.Prompts;
        const targetPrompt = { ...prevPrompts[0], ID: targetPromptID, Name: 'Target Primary First Prompt' };
        const promptsSpy = vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([...prevPrompts, targetPrompt]);
        const batchLookupSpy = vi.spyOn(FeatureValueCacheService.Instance, 'BatchLookup').mockResolvedValue(new Map());
        const storeSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Store').mockResolvedValue({ ID: 'cache-f3-1' } as never);

        try {
            // Parent Decision pipeline orders BackupEmail BEFORE PrimaryEmail!
            // If parent's scrubber were used for sibling fan-out, EMAIL_ADDRESS_1 would wrongly resolve to BackupEmail!
            const decisionSpec: DataFeatureSpec = {
                Name: 'Parent Backup First Decision',
                Description: 'Parent pipeline with BackupEmail before PrimaryEmail escalating to PrimaryEmail-first target',
                PromptID: promptID,
                PipelineType: 'Decision',
                CaptureReasoning: true,
                Context: { Fields: ['JobTitle', 'BackupEmail', 'PrimaryEmail'] },
                Outputs: [
                    { Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } },
                    { Name: 'PrimaryOwner', Ref: '$.PrimaryOwner', Target: { Mode: 'field', EntityFieldName: 'PrimaryOwner' } },
                ],
                Caching: { Cacheable: true, KeyFields: ['JobTitle'] },
                Escalation: { PipelineID: targetPipelineID, BelowConfidence: 0.8 },
                PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
            };

            const decisionDriver = new CapturingDriver();
            decisionDriver.ComputeOutputs = async (params) => {
                decisionDriver.CallCount++;
                decisionDriver.CapturedPromptData = await params.Hooks.BuildPromptData(params.Record, params.Context);
                return {
                    Success: true,
                    RawResult: { Tier: 'Standard', PrimaryOwner: '' },
                    Confidence: { Tier: 0.3, PrimaryOwner: 0.3 },
                };
            };

            const fakeEntity = {
                ID: 'entity-1',
                Name: 'Contacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { Name: 'JobTitle', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'PrimaryEmail', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'BackupEmail', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Tier', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'PrimaryOwner', IsPrimaryKey: false, Type: 'nvarchar' },
                ],
            };
            const provider = {
                EntityByName: (name: string) => (name === 'Contacts' ? fakeEntity : undefined),
                EntityByID: (id: string) => (id === 'entity-1' ? fakeEntity : undefined),
                GetEntityObject: async () => ({
                    Load: async () => true,
                    ...targetRow,
                }),
            } as unknown as IMetadataProvider;

            const decisionProc = new TestInferProcessor(
                promptID,
                decisionSpec,
                MODE_ROWS[1].ID, // Pseudonymize on parent too
                decisionDriver,
                resolver,
                true
            );
            const ctx: RecordProcessorContext = {
                ...makeContext(),
                Provider: provider,
                EntityID: 'entity-1',
            };

            const recA = makeRecord({
                RecordID: 'rec-f3-order-alice',
                Record: {
                    ID: '550e8400-e29b-41d4-a716-446655440501',
                    JobTitle: 'CFO',
                    PrimaryEmail: 'alice-primary@example.org',
                    BackupEmail: 'alice-backup@example.org',
                },
            });
            const recB = makeRecord({
                RecordID: 'rec-f3-order-bob',
                Record: {
                    ID: '550e8400-e29b-41d4-a716-446655440502',
                    JobTitle: 'CFO',
                    PrimaryEmail: 'bob-primary@example.net',
                    BackupEmail: 'bob-backup@example.net',
                },
            });

            const batchRes = await decisionProc.ProcessBatch([recA, recB], ctx);
            expect(batchRes.get('rec-f3-order-alice')?.Status).toBe('Succeeded');
            expect(batchRes.get('rec-f3-order-bob')?.Status).toBe('Succeeded');
            expect(targetDriver.CallCount).toBe(1);

            const writeA = decisionProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-f3-order-alice' && !w.OmitValues)!;
            const writeB = decisionProc.RecordedWrites.find((w) => w.Record.RecordID === 'rec-f3-order-bob' && !w.OmitValues)!;

            // Sample record A resolves EMAIL_ADDRESS_1 -> alice-primary and EMAIL_ADDRESS_2 -> alice-backup
            expect((writeA.Payload as { PrimaryOwner: string }).PrimaryOwner).toBe('alice-primary@example.org');
            expect(writeA.Reasoning).toContain('Primary is alice-primary@example.org, backup is alice-backup@example.org');

            // Sibling record B MUST resolve EMAIL_ADDRESS_1 -> bob-primary (NOT bob-backup!) using target's field order
            expect((writeB.Payload as { PrimaryOwner: string }).PrimaryOwner).toBe('bob-primary@example.net');
            expect((writeB.Payload as { PrimaryOwner: string }).PrimaryOwner).not.toBe('bob-backup@example.net');
            expect(writeB.Reasoning).toContain('Primary is bob-primary@example.net, backup is bob-backup@example.net');
            expect(JSON.stringify(writeB.Payload)).not.toContain('alice');
            expect((batchRes.get('rec-f3-order-bob')?.ResultPayload as { PrimaryOwner: string }).PrimaryOwner).toBe(
                'bob-primary@example.net'
            );
        } finally {
            fromSpy.mockRestore();
            promptsSpy.mockRestore();
            batchLookupSpy.mockRestore();
            storeSpy.mockRestore();
        }
    });

    it('enforces RedactionModeID on ProcessorExtensionKey subclasses using the legacy 4-argument constructor (Cycle 4 F-1)', async () => {
        const driver = new CapturingDriver();
        const capturedChallengerParams: AIPromptParams[] = [];

        // Legacy customer extension written against the original 4-argument constructor contract
        @RegisterClass(InferProcessor, 'Legacy4ArgPIIExtension')
        class Legacy4ArgPIIExtension extends InferProcessor {
            constructor(
                pID: string,
                inMap: Record<string, string> | undefined,
                featureSpec: DataFeatureSpec | undefined,
                outMap: string | null
            ) {
                super(pID, inMap, featureSpec, outMap);
            }

            protected override async ResolveDriver(): Promise<BaseFeaturePipelineDriver> {
                return driver;
            }

            protected override async SyncPromptTemplateText(): Promise<void> {
                // No-op in unit test
            }

            protected override async UpsertFeatureValues(): Promise<{ Upserted: number; Unchanged: number; Previous: Record<string, null> }> {
                return { Upserted: 1, Unchanged: 0, Previous: {} };
            }

            protected override async ExecuteChallengerPrompt(params: AIPromptParams): Promise<AIPromptRunResult<unknown>> {
                capturedChallengerParams.push(params);
                return { success: true, result: { Summary: 'Shadow done' } } as unknown as AIPromptRunResult<unknown>;
            }
        }
        void Legacy4ArgPIIExtension;

        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Legacy 4-Arg Extension Pipeline',
            Description: 'Verifies RedactionModeID cannot be silently dropped by 4-arg subclass constructors',
            PromptID: promptID,
            ProcessorExtensionKey: 'Legacy4ArgPIIExtension',
            Context: { Fields: ['Email', 'Notes'], RecordAsUserMessage: true },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: true, KeyFields: ['Email', 'Notes'] },
        };

        const row: MJRecordProcessEntity = {
            ID: 'rp-legacy-4arg',
            Name: 'Legacy 4-Arg Extension Pipeline',
            PromptID: promptID,
            Configuration: JSON.stringify(spec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: MODE_ROWS[0].ID, // Redact
            ChallengerConfigurationObject: {
                Enabled: true,
                WorkType: 'Infer',
                SampleRate: 1,
                ChallengerPromptID: challengerPromptID,
                MaxLatencyMs: 5_000,
            },
        } as unknown as MJRecordProcessEntity;

        const lookupSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Lookup').mockResolvedValue(null);
        const storeSpy = vi.spyOn(FeatureValueCacheService.Instance, 'Store').mockResolvedValue({ ID: 'cache-legacy-1' } as never);

        try {
            const proc = InferProcessor.FromRecordProcess(row);
            proc.PIIModeResolver = resolver;
            expect(proc).toBeInstanceOf(Legacy4ArgPIIExtension);

            const rec = makeRecord({
                RecordID: 'rec-legacy-1',
                Record: {
                    ID: '550e8400-e29b-41d4-a716-446655440601',
                    Email: 'jane@example.org',
                    Notes: 'Employee SSN is 123-45-6789',
                },
            });

            const res = await proc.ProcessRecord(rec, makeContext());
            await proc.FlushShadowInFlight();

            expect(res.Status).toBe('Succeeded');
            // 1. Prompt data scrubbed
            expect(JSON.stringify(driver.CapturedPromptData)).not.toContain('jane@example.org');
            expect(JSON.stringify(driver.CapturedPromptData)).not.toContain('123-45-6789');
            expect(JSON.stringify(driver.CapturedPromptData)).toContain('[REDACTED_EMAIL_ADDRESS]');
            expect(JSON.stringify(driver.CapturedPromptData)).toContain('[REDACTED_US_SSN]');

            // 2. BuildUserMessage scrubbed
            expect(driver.CapturedUserMessage).not.toBeNull();
            expect(driver.CapturedUserMessage!).not.toContain('jane@example.org');
            expect(driver.CapturedUserMessage!).not.toContain('123-45-6789');
            expect(driver.CapturedUserMessage!).toContain('[REDACTED_EMAIL_ADDRESS]');

            // 3. Cache keys scrubbed (ZERO raw PII in KeyJSON/KeyDisplay)
            expect(lookupSpy).toHaveBeenCalledTimes(1);
            expect(storeSpy).toHaveBeenCalledTimes(1);
            const storedArg = storeSpy.mock.calls[0][0];
            expect(storedArg.keyJSON).not.toContain('jane@example.org');
            expect(storedArg.keyJSON).not.toContain('123-45-6789');
            expect(storedArg.keyDisplay).not.toContain('jane@example.org');
            expect(storedArg.keyDisplay).not.toContain('123-45-6789');

            // 4. Shadow challenger scrubbed
            expect(capturedChallengerParams).toHaveLength(1);
            expect(JSON.stringify(capturedChallengerParams[0].data)).not.toContain('jane@example.org');
            expect(JSON.stringify(capturedChallengerParams[0].conversationMessages)).not.toContain('123-45-6789');

            // 5. SpecHash reflects RedactionModeID (differs from an unredacted row)
            const unredactedProc = InferProcessor.FromRecordProcess({ ...row, RedactionModeID: null } as unknown as MJRecordProcessEntity);
            const pinRedacted = await proc.ResolvePin(AIEngine.Instance.Prompts[0], makeContext());
            const pinUnredacted = await unredactedProc.ResolvePin(AIEngine.Instance.Prompts[0], makeContext());
            expect(pinRedacted.SpecHash).not.toBe(pinUnredacted.SpecHash);
        } finally {
            lookupSpy.mockRestore();
            storeSpy.mockRestore();
        }
    });

    it('propagates inherited PIIProtection into a 4-argument ProcessorExtensionKey subclass even if its constructor reconstructs spec (Cycle 4 F-1)', async () => {
        const driver = new CapturingDriver();
        driver.OutputToReturn = { Summary: 'Owner is [[PII:EMAIL_ADDRESS_1]]' };

        @RegisterClass(InferProcessor, 'SpecRebuilding4ArgPIIExtension')
        class SpecRebuilding4ArgPIIExtension extends InferProcessor {
            constructor(
                pID: string,
                inMap: Record<string, string> | undefined,
                featureSpec: DataFeatureSpec | undefined,
                outMap: string | null
            ) {
                // Intentionally rebuild spec without copying PIIProtection (simulating a legacy subclass)
                const rebuilt = featureSpec
                    ? {
                          Name: featureSpec.Name,
                          Description: featureSpec.Description,
                          PromptID: featureSpec.PromptID,
                          ProcessorExtensionKey: featureSpec.ProcessorExtensionKey,
                          Context: featureSpec.Context,
                          Outputs: featureSpec.Outputs,
                          Caching: featureSpec.Caching,
                      }
                    : undefined;
                super(pID, inMap, rebuilt, outMap);
            }

            protected override async ResolveDriver(): Promise<BaseFeaturePipelineDriver> {
                return driver;
            }

            protected override async SyncPromptTemplateText(): Promise<void> {
                // No-op in unit test
            }
        }
        void SpecRebuilding4ArgPIIExtension;

        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const spec: DataFeatureSpec = {
            Name: 'Spec-Rebuilding 4-Arg Target',
            Description: 'Rebuilds spec inside 4-arg constructor',
            PromptID: promptID,
            ProcessorExtensionKey: 'SpecRebuilding4ArgPIIExtension',
            Context: { Fields: ['Email'] },
            Outputs: [{ Name: 'Summary', Ref: '$.Summary' }],
            Caching: { Cacheable: false },
        };
        const row = {
            ID: 'rp-spec-rebuilding',
            Name: 'Spec-Rebuilding 4-Arg Target',
            PromptID: promptID,
            Configuration: JSON.stringify(spec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: null,
            ChallengerConfigurationObject: null,
        } as unknown as MJRecordProcessEntity;

        const proc = InferProcessor.FromRecordProcess(row, undefined, {
            RedactionModeID: MODE_ROWS[1].ID, // Pseudonymize
            PIIProtection: { Profile: 'StructuredPII', RehydrateOutputs: true },
            PIIModeResolver: resolver,
        });
        proc.WritesHistory = false;

        expect(proc.Spec?.PIIProtection).toEqual({ Profile: 'StructuredPII', RehydrateOutputs: true });

        const rec = makeRecord({
            RecordID: 'rec-rebuilt-1',
            Record: { ID: '550e8400-e29b-41d4-a716-446655440602', Email: 'jane@example.org' },
        });
        const res = await proc.ProcessRecord(rec, makeContext());

        expect(res.Status).toBe('Succeeded');
        expect(JSON.stringify(driver.CapturedPromptData)).toContain('[[PII:EMAIL_ADDRESS_1]]');
        expect(JSON.stringify(driver.CapturedPromptData)).not.toContain('jane@example.org');
        // Inherited RehydrateOutputs = true reached both spec and scrubber!
        expect((res.ResultPayload as { Summary: string }).Summary).toBe('Owner is jane@example.org');
    });

    it('fails closed with an actionable RedactionModeID error on an activation-gated escalation target inheriting RedactionModeID, and succeeds once configured on the target (Cycle 4 F-2)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => MODE_ROWS });
        const targetPromptID = '99999999-9999-4999-8999-999999999995';
        const targetPipelineID = 'target-llm-gated-pipeline';
        const goldenSetTestID = 'T-GATED-99';

        const targetSpec: DataFeatureSpec = {
            Name: 'Gated LLM Target',
            Description: 'Activation-gated LLM escalation target',
            PromptID: targetPromptID,
            PipelineType: 'LLM',
            Context: { Fields: ['Email', 'Notes'] },
            Outputs: [{ Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } }],
            Caching: { Cacheable: false },
            Activation: { GoldenSetTestID: goldenSetTestID, Metric: 'accuracy', Threshold: 0.9 },
        };
        const targetRow = {
            ID: targetPipelineID,
            Name: 'Gated LLM Target',
            EntityID: 'entity-1',
            WorkType: 'Infer',
            Status: 'Active',
            PromptID: targetPromptID,
            Configuration: JSON.stringify(targetSpec),
            OutputMapping: null,
            InputMapping: null,
            RedactionModeID: null as string | null,
            ChallengerConfigurationObject: null,
        } as unknown as MJRecordProcessEntity;

        const targetDriver = new CapturingDriver();
        targetDriver.OutputToReturn = { Tier: 'Enterprise' };

        const origFromRP = InferProcessor.FromRecordProcess.bind(InferProcessor);
        const fromSpy = vi.spyOn(InferProcessor, 'FromRecordProcess').mockImplementation((rp, prov, inherited) => {
            const built = origFromRP(rp, prov, inherited);
            // Keep the REAL Preflight intact so Activation + inherited RedactionModeID gating executes!
            vi.spyOn(
                built as unknown as { ResolveDriver: () => Promise<BaseFeaturePipelineDriver> },
                'ResolveDriver'
            ).mockResolvedValue(targetDriver);
            vi.spyOn(
                built as unknown as { SyncPromptTemplateText: () => Promise<void> },
                'SyncPromptTemplateText'
            ).mockResolvedValue(undefined);
            return built;
        });

        const prevPrompts = AIEngine.Instance.Prompts;
        const targetPrompt = {
            ...prevPrompts[0],
            ID: targetPromptID,
            Name: 'Gated Target Prompt',
            TemplateText: 'Classify {{ record }} {{ constraints }}',
        } as unknown as MJAIPromptEntityExtended;
        const promptsSpy = vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([...prevPrompts, targetPrompt]);
        const assertRunnableSpy = vi.spyOn(FeaturePipelineVersionService.Instance, 'AssertRunnable').mockResolvedValue();

        try {
            const decisionSpec: DataFeatureSpec = {
                Name: 'Protected Decision Escalating To Gated Target',
                Description: 'Decision pipeline with RedactionModeID escalating to gated target',
                PromptID: promptID,
                PipelineType: 'Decision',
                Context: { Fields: ['Email', 'Notes'] },
                Outputs: [{ Name: 'Tier', Ref: '$.Tier', Target: { Mode: 'field', EntityFieldName: 'Tier' } }],
                Caching: { Cacheable: false },
                Escalation: { PipelineID: targetPipelineID, BelowConfidence: 0.8 },
                PIIProtection: { Profile: 'StructuredPII' },
            };

            const decisionDriver = new CapturingDriver();
            decisionDriver.ComputeOutputs = async (params) => {
                decisionDriver.CallCount++;
                const isLowConf = params.Record.RecordID === 'rec-below-floor';
                return {
                    Success: true,
                    RawResult: { Tier: 'Standard' },
                    Confidence: { Tier: isLowConf ? 0.35 : 0.95 },
                };
            };

            const fakeEntity = {
                ID: 'entity-1',
                Name: 'Contacts',
                Fields: [
                    { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                    { Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Notes', IsPrimaryKey: false, Type: 'nvarchar' },
                    { Name: 'Tier', IsPrimaryKey: false, Type: 'nvarchar' },
                ],
            };
            const provider = {
                EntityByName: (name: string) => (name === 'Contacts' ? fakeEntity : undefined),
                EntityByID: (id: string) => (id === 'entity-1' ? fakeEntity : undefined),
                GetEntityObject: async () => ({
                    Load: async () => true,
                    ...targetRow,
                }),
            } as unknown as IMetadataProvider;

            const ctx: RecordProcessorContext = {
                ...makeContext(),
                Provider: provider,
                EntityID: 'entity-1',
            };

            const confidentRec = makeRecord({ RecordID: 'rec-confident' });
            const belowFloorRec = makeRecord({ RecordID: 'rec-below-floor' });

            // 1. Target has RedactionModeID = null (inherited from parent) -> fails closed with actionable guidance!
            const decisionProcInherited = new TestInferProcessor(
                promptID,
                decisionSpec,
                MODE_ROWS[0].ID,
                decisionDriver,
                resolver
            );
            const resInherited = await decisionProcInherited.ProcessBatch([confidentRec, belowFloorRec], ctx);

            expect(resInherited.get('rec-confident')?.Status).toBe('Succeeded');
            const failedEsc = resInherited.get('rec-below-floor');
            expect(failedEsc?.Status).toBe('Failed');
            expect(failedEsc?.ErrorMessage).toContain('Decision confidence below 0.8');
            expect(failedEsc?.ErrorMessage).toContain('RedactionModeID');
            expect(failedEsc?.ErrorMessage).toContain(MODE_ROWS[0].ID);
            expect(failedEsc?.ErrorMessage).toContain(goldenSetTestID);
            expect(failedEsc?.ErrorMessage).toContain('directly on the target pipeline');
            // Never invokes AssertRunnable with the un-activatable inherited pin and never calls the LLM!
            expect(assertRunnableSpy).not.toHaveBeenCalled();
            expect(targetDriver.CallCount).toBe(0);

            // 2. Operator sets RedactionModeID on the target row & activates its golden set -> succeeds cleanly!
            targetRow.RedactionModeID = MODE_ROWS[0].ID;
            const standalonePin = await origFromRP(targetRow, provider).ResolvePin(targetPrompt, ctx);

            const decisionProcConfigured = new TestInferProcessor(
                promptID,
                decisionSpec,
                MODE_ROWS[0].ID,
                decisionDriver,
                resolver
            );
            const resConfigured = await decisionProcConfigured.ProcessBatch([belowFloorRec], ctx);

            expect(resConfigured.get('rec-below-floor')?.Status).toBe('Succeeded');
            expect(assertRunnableSpy).toHaveBeenCalledTimes(1);
            expect(assertRunnableSpy.mock.calls[0][0].Pin).toEqual(standalonePin);
            expect(targetDriver.CallCount).toBe(1);
            expect(JSON.stringify(targetDriver.CapturedPromptData)).not.toContain('alice@example.org');
            expect(JSON.stringify(targetDriver.CapturedPromptData)).toContain('[REDACTED_EMAIL_ADDRESS]');
        } finally {
            fromSpy.mockRestore();
            promptsSpy.mockRestore();
            assertRunnableSpy.mockRestore();
        }
    });
});
