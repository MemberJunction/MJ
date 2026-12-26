import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJRecordProcessEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    type DataFeatureSpec,
    FeatureValueCacheService,
} from '@memberjunction/feature-pipelines';
import type { RecordProcessorContext, RecordRef } from '@memberjunction/record-set-processor-base';
import type { IPIIRedactionOperator, PIIOperatorApplyContext } from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    RedactionModeResolver,
    type RedactionModeRow,
} from '@memberjunction/pii-protection-mj';
import { BaseFeaturePipelineDriver, type FeaturePipelineComputeParams, type FeaturePipelineComputeResult } from '../drivers/BaseFeaturePipelineDriver';
import { InferProcessor } from '../processors/InferProcessor';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';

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
    public CapturedPromptData: Record<string, unknown> | null = null;
    public CapturedUserMessage: string | null = null;
    public OutputToReturn: Record<string, unknown> = { Summary: 'Done' };

    public ValidateOutputs(): string[] {
        return [];
    }

    public async ComputeOutputs(params: FeaturePipelineComputeParams): Promise<FeaturePipelineComputeResult> {
        this.CapturedPromptData = await params.Hooks.BuildPromptData(params.Record, params.Context);
        this.CapturedUserMessage = await params.Hooks.BuildUserMessage(params.Record, params.Context);
        return {
            Success: true,
            RawResult: this.OutputToReturn,
        };
    }
}

class TestInferProcessor extends InferProcessor {
    private readonly driver: CapturingDriver;

    constructor(
        promptID: string,
        spec: DataFeatureSpec,
        redactionModeID: string | null,
        driver: CapturingDriver,
        resolver?: RedactionModeResolver
    ) {
        super(promptID, undefined, spec, null, redactionModeID);
        this.driver = driver;
        this.PIIModeResolver = resolver;
        this.WritesHistory = false;
    }

    protected override async ResolveDriver(): Promise<BaseFeaturePipelineDriver> {
        return this.driver;
    }

    protected override async SyncPromptTemplateText(): Promise<void> {
        // No-op in unit test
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

function makeRecord(): RecordRef {
    return {
        RecordID: 'rec-101',
        EntityID: '22222222-2222-4222-8222-222222222222',
        Record: {
            ID: '550e8400-e29b-41d4-a716-446655440000',
            Email: 'alice@example.org',
            Notes: 'Applicant SSN is 123-45-6789',
        },
    };
}

describe('InferProcessor PII Redaction Integration', () => {
    void FPTestCustomTagRedactionMode;
    const promptID = '44444444-4444-4444-8444-444444444444';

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
