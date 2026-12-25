import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseDecision } from '@memberjunction/ai';
import * as core from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { AIEngineBase } from '../BaseAIEngine';

describe('AIEngineBase.IsVirtualCompositeModelVendor', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('identifies internal virtual composite drivers (via static flag or fallback set) and excludes external drivers', () => {
        const engine = AIEngineBase.Instance;
        const modelVendors = new Map([
            ['model-llm-decision', [{ VendorID: 'vendor-mj', DriverClass: 'LLMDecision', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-decision-reranker', [{ VendorID: 'vendor-mj', DriverClass: 'decisionreranker', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-llm-reranker', [{ VendorID: 'vendor-mj', DriverClass: 'LLMReranker', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-custom-composite', [{ VendorID: 'vendor-mj', DriverClass: 'CustomCompositeDecision', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-betty', [{ VendorID: 'vendor-mj', DriverClass: 'BettyLLM', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-openai', [{ VendorID: 'vendor-openai', DriverClass: 'OpenAILLM', Status: 'Active', TypeID: 'type-inf' }]],
        ]);
        vi.spyOn(engine, 'ModelVendorsByModelID', 'get').mockReturnValue(modelVendors as never);
        vi.spyOn(engine, 'IsInferenceProvider').mockReturnValue(true);

        const origGetReg = MJGlobal.Instance.ClassFactory.GetRegistration.bind(MJGlobal.Instance.ClassFactory);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration').mockImplementation((base, key) => {
            if (base === BaseDecision && key === 'CustomCompositeDecision') {
                return { BaseClass: BaseDecision, SubClass: { RollsUpCostFromChildRuns: true }, Key: key } as never;
            }
            return origGetReg(base, key);
        });

        expect(engine.IsVirtualCompositeModelVendor('MODEL-LLM-DECISION', 'VENDOR-MJ')).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-decision-reranker', 'vendor-mj')).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-decision-reranker', null)).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-llm-reranker', 'vendor-mj')).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-custom-composite', 'vendor-mj')).toBe(true);
        expect(engine.IsVirtualCompositeModelVendor('model-betty', 'vendor-mj')).toBe(false);
        expect(engine.IsVirtualCompositeModelVendor('model-openai', 'vendor-openai')).toBe(false);
        expect(engine.IsVirtualCompositeModelVendor('unknown-model', 'vendor-mj')).toBe(false);
    });

    it('suppresses missing cost config LogError for LLMDecision, DecisionReranker, and LLMReranker while preserving it for external models', () => {
        const engine = AIEngineBase.Instance;
        const logErrorSpy = vi.spyOn(core, 'LogError').mockImplementation(() => undefined);
        vi.spyOn(engine, 'GetActiveModelCost').mockReturnValue(null);
        const modelVendors = new Map([
            ['model-llm-decision', [{ VendorID: 'vendor-mj', DriverClass: 'LLMDecision', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-decision-reranker', [{ VendorID: 'vendor-mj', DriverClass: 'DecisionReranker', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-llm-reranker', [{ VendorID: 'vendor-mj', DriverClass: 'LLMReranker', Status: 'Active', TypeID: 'type-inf' }]],
            ['model-openai', [{ VendorID: 'vendor-openai', DriverClass: 'OpenAILLM', Status: 'Active', TypeID: 'type-inf' }]],
        ]);
        vi.spyOn(engine, 'ModelVendorsByModelID', 'get').mockReturnValue(modelVendors as never);
        vi.spyOn(engine, 'IsInferenceProvider').mockReturnValue(true);

        const usage = { promptTokens: 10, completionTokens: 5, totalInputTokens: 10, totalTokens: 15 };
        expect(engine.CalculateModelCost('model-llm-decision', 'vendor-mj', usage)).toBeNull();
        expect(engine.CalculateModelCost('model-decision-reranker', 'vendor-mj', usage)).toBeNull();
        expect(engine.CalculateModelCost('model-llm-reranker', 'vendor-mj', usage)).toBeNull();
        expect(logErrorSpy).not.toHaveBeenCalled();

        expect(engine.CalculateModelCost('model-openai', 'vendor-openai', usage)).toBeNull();
        expect(logErrorSpy).toHaveBeenCalledTimes(1);
        expect(String(logErrorSpy.mock.calls[0][0])).toContain('No active Realtime cost configuration');
    });
});
