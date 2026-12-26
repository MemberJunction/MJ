import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJFeatureValueCacheEntity, MJRecordProcessEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    type DataFeatureSpec,
    FeatureValueCacheService,
} from '@memberjunction/feature-pipelines';
import type { RecordProcessorContext, RecordRef } from '@memberjunction/record-set-processor-base';
import {
    type IPIIRedactionOperator,
    type PIIOperatorApplyContext,
    PIIStage2FailedClosedError,
} from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    RedactionModeResolver,
    type RedactionModeRow,
} from '@memberjunction/pii-protection-mj';
import { BaseFeaturePipelineDriver, type FeaturePipelineComputeParams, type FeaturePipelineComputeResult } from '../drivers/BaseFeaturePipelineDriver';
import { InferProcessor, type FeatureValueWriteParams } from '../processors/InferProcessor';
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
    public CallCount = 0;
    public CapturedPromptData: Record<string, unknown> | null = null;
    public CapturedUserMessage: string | null = null;
    public OutputToReturn: Record<string, unknown> = { Summary: 'Done' };
    public OutputForPromptData?: (promptData: Record<string, unknown>) => Record<string, unknown>;

    public ValidateOutputs(): string[] {
        return [];
    }

    public async ComputeOutputs(params: FeaturePipelineComputeParams): Promise<FeaturePipelineComputeResult> {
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
});
