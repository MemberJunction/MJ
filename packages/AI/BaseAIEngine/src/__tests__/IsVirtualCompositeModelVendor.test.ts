import { describe, it, expect, vi, afterEach } from 'vitest';
import * as core from '@memberjunction/core';
import { AIEngineBase } from '../BaseAIEngine';

describe('AIEngineBase.IsVirtualCompositeModelVendor', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('identifies internal virtual composite drivers (LLMDecision, DecisionReranker) and excludes external drivers (BettyLLM, OpenAILLM)', () => {
        const engine = AIEngineBase.Instance;
        const modelVendors = new Map([
            ['model-llm-decision', [{ VendorID: 'vendor-mj', DriverClass: 'LLMDecision', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-decision-reranker', [{ VendorID: 'vendor-mj', DriverClass: 'DecisionReranker', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-betty', [{ VendorID: 'vendor-mj', DriverClass: 'BettyLLM', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-openai', [{ VendorID: 'vendor-openai', DriverClass: 'OpenAILLM', Status: 'Active', TypeID: 'type-inf' }]],
        ]);
        vi.spyOn(engine, 'ModelVendorsByModelID', 'get').mockReturnValue(modelVendors as never);
        vi.spyOn(engine, 'IsInferenceProvider').mockReturnValue(true);

        expect(engine.IsVirtualCompositeModelVendor('MODEL-LLM-DECISION', 'VENDOR-MJ')).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-decision-reranker', 'vendor-mj')).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-betty', 'vendor-mj')).toBe(false);
        expect(engine.IsVirtualCompositeModelVendor('model-openai', 'vendor-openai')).toBe(false);
        expect(engine.IsVirtualCompositeModelVendor('unknown-model', 'vendor-mj')).toBe(false);
    });

    it('suppresses missing cost config LogError for LLMDecision while preserving it for external models', () => {
        const engine = AIEngineBase.Instance;
        const logErrorSpy = vi.spyOn(core, 'LogError').mockImplementation(() => undefined);
        vi.spyOn(engine, 'GetActiveModelCost').mockReturnValue(null);
        const modelVendors = new Map([
            ['model-llm-decision', [{ VendorID: 'vendor-mj', DriverClass: 'LLMDecision', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-openai', [{ VendorID: 'vendor-openai', DriverClass: 'OpenAILLM', Status: 'Active', TypeID: 'type-inf' }]],
        ]);
        vi.spyOn(engine, 'ModelVendorsByModelID', 'get').mockReturnValue(modelVendors as never);
        vi.spyOn(engine, 'IsInferenceProvider').mockReturnValue(true);

        expect(engine.CalculateModelCost('model-llm-decision', 'vendor-mj', { promptTokens: 10, completionTokens: 5 })).toBeNull();
        expect(logErrorSpy).not.toHaveBeenCalled();

        expect(engine.CalculateModelCost('model-openai', 'vendor-openai', { promptTokens: 10, completionTokens: 5 })).toBeNull();
        expect(logErrorSpy).toHaveBeenCalledTimes(1);
        expect(String(logErrorSpy.mock.calls[0][0])).toContain('No active Realtime cost configuration');
    });
});
