import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatResult } from '@memberjunction/ai';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import {
    ComputerUseEngine, ComputerUseResult, ComputerUseTrace, ControllerPromptRequest, JudgePromptRequest, ModelConfig,
} from '@memberjunction/computer-use';
import { MJComputerUseEngine } from '../engine/MJComputerUseEngine.js';
import { MJRunComputerUseParams } from '../types/mj-params.js';

const catalog = vi.hoisted(() => ({
    Config: vi.fn().mockResolvedValue(undefined),
    Prompts: ['Controller', 'Judge', 'Heal'].map(role => ({ Name: `Computer Use - ${role}`, Status: 'Active' })),
    Models: [
        { ID: 'retired', Name: 'Retired', IsActive: false },
        { ID: 'flash', Name: 'Flash Lite', APIName: 'flash-lite', IsActive: true },
        { ID: 'pro', Name: 'Pro', APIName: 'pro-api', IsActive: true },
        { ID: 'abcdef01-0000-4000-8000-000000000001', Name: 'Heal Model', IsActive: true },
    ],
    Vendors: [{ ID: 'google', Name: 'Google' }],
    ModelVendors: [
        { ModelID: 'flash', VendorID: 'google', Vendor: null, Status: 'Active' },
        { ModelID: 'pro', VendorID: 'other', Vendor: 'Hosted', Status: 'Active' },
        { ModelID: 'pro', VendorID: 'retired', Vendor: 'Retired Host', Status: 'Inactive' },
        { ModelID: 'ABCDEF01-0000-4000-8000-000000000001', VendorID: 'hosted', Vendor: 'Hosted', Status: 'Active' },
    ],
}));

vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: catalog } }));

/** Replace only the browser loops and provider call. Exercise the MJ prompt paths inside each invocation. */
function setup() {
    const engine = new MJComputerUseEngine();
    const execute = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
        success: true, rawResult: '{}', chatResult: new ChatResult(true, new Date(), new Date()),
    });
    vi.spyOn(ComputerUseEngine.prototype, 'Run').mockImplementation(async () => {
        await engine['executeControllerPrompt'](new ControllerPromptRequest());
        await engine['executeJudgePrompt'](new JudgePromptRequest());
        return new ComputerUseResult();
    });
    vi.spyOn(ComputerUseEngine.prototype, 'Replay').mockImplementation(async () => {
        await engine['healTargetViaLLM']({ goal: 'Save', instruction: 'Click Save', elements: [], recorded: {} });
        await engine['executeJudgePrompt'](new JudgePromptRequest());
        return new ComputerUseResult();
    });
    return { engine, execute };
}

describe('MJComputerUseEngine prompt overrides', () => {
    afterEach(() => vi.restoreAllMocks());

    it('runs the controller by API name and the judge by name with independent settings', async () => {
        const { engine, execute } = setup();
        const params = new MJRunComputerUseParams();
        params.ControllerPromptModelOverride = { Model: 'FLASH-LITE', Vendor: 'google' };
        params.ControllerGeneration = { temperature: 0, effortLevel: 'minimal' };
        params.JudgePromptModelOverride = { Model: 'pRO' };
        params.JudgeGeneration = { effortLevel: 25 };
        await engine.Run(params);

        const [[controller], [judge]] = execute.mock.calls;
        expect(controller.override).toStrictEqual({ modelId: 'flash', vendorId: 'google' });
        expect(controller.effortLevel).toBe('minimal');
        expect(controller.additionalParameters?.temperature).toBe(0);
        expect(judge.override).toStrictEqual({ modelId: 'pro' });
        expect(judge.effortLevel).toBe(25);
    });

    it('uses the replay judge generation and resolves the heal vendor for the matching model only', async () => {
        const { engine, execute } = setup();
        const params = new MJRunComputerUseParams();
        params.JudgePromptModelOverride = { Model: 'Flash Lite', Vendor: 'GOOGLE' };
        params.JudgeGeneration = { effortLevel: 'minimal' };
        params.HealPromptModelOverride = { Model: 'Heal Model', Vendor: 'hosted' };
        await engine.Replay(new ComputerUseTrace(), params);

        const [[heal], [judge]] = execute.mock.calls;
        expect(heal.override).toStrictEqual({ modelId: catalog.Models[3].ID, vendorId: 'hosted' });
        expect(heal.effortLevel).toBeUndefined();
        expect(judge.override).toStrictEqual({ modelId: 'flash', vendorId: 'google' });
        expect(judge.effortLevel).toBe('minimal');
    });

    it.each(['Run', 'Replay'])('uses stored prompt defaults when override configuration rejects during %s', async mode => {
        const { engine, execute } = setup();
        const params = new MJRunComputerUseParams();
        params.LogCallback = vi.fn();
        params.ControllerPromptModelOverride = { Model: 'Flash Lite' };
        params.HealPromptModelOverride = { Model: 'Heal Model' };
        params.JudgePromptModelOverride = { Model: 'Pro' };
        catalog.Config.mockRejectedValueOnce(new Error('Catalog unavailable'));

        if (mode === 'Run') {
            await engine.Run(params);
        } else {
            await engine.Replay(new ComputerUseTrace(), params);
        }

        expect(params.LogCallback).toHaveBeenCalledWith('warn', expect.stringContaining('Catalog unavailable'));
        expect(execute).toHaveBeenCalledTimes(2);
        for (const [prompt] of execute.mock.calls) {
            expect(prompt.override).toBeUndefined();
        }
    });

    it('keeps running with explicit models when the catalog stays unavailable', async () => {
        const engine = new MJComputerUseEngine();
        const params = new MJRunComputerUseParams();
        params.LogCallback = vi.fn();
        params.ControllerPromptModelOverride = { Model: 'Flash Lite' };
        params.ControllerModel = new ModelConfig('Google', 'flash-lite');
        params.JudgeModel = new ModelConfig('Google', 'flash-lite');
        const result = new ComputerUseResult();
        vi.spyOn(ComputerUseEngine.prototype, 'Run').mockResolvedValue(result);
        vi.spyOn(ComputerUseEngine.prototype, 'Replay').mockResolvedValue(result);
        catalog.Config.mockRejectedValue(new Error('Catalog offline'));
        try {
            await expect(engine.Run(params)).resolves.toBe(result);
            await expect(engine.Replay(new ComputerUseTrace(), params)).resolves.toBe(result);
            expect(params.LogCallback).toHaveBeenCalledWith('warn', expect.stringContaining('Catalog offline'));
        } finally {
            catalog.Config.mockResolvedValue(undefined);
        }
    });

    it('selects the vendor ID from an active link with a case-insensitive vendor name', async () => {
        const { engine, execute } = setup();
        const params = new MJRunComputerUseParams();
        params.ControllerPromptModelOverride = { Model: 'Pro', Vendor: ' HOSTED ' };
        await engine.Run(params);
        expect(execute.mock.calls[0][0].override).toStrictEqual({ modelId: 'pro', vendorId: 'other' });
    });

    it.each([
        ['unknown', 'Unknown vendor'],
        ['linked only to another model', 'Google'],
        ['inactive for this model', 'Retired Host'],
    ])('keeps only the selected model when the vendor is %s', async (_, vendor) => {
        const { engine, execute } = setup();
        const params = new MJRunComputerUseParams();
        params.LogCallback = vi.fn();
        params.ControllerPromptModelOverride = { Model: 'Pro', Vendor: vendor };
        await engine.Run(params);

        expect(params.LogCallback).toHaveBeenCalledWith('warn', expect.stringContaining(vendor));
        expect(execute.mock.calls[0][0].override).toStrictEqual({ modelId: 'pro' });
    });

    it('warns on unavailable models and clears previous overrides on engine reuse', async () => {
        const { engine, execute } = setup();
        const first = new MJRunComputerUseParams();
        first.JudgePromptModelOverride = { Model: 'Pro' };
        first.JudgeGeneration = { effortLevel: 'high' };
        await engine.Run(first);
        execute.mockClear();

        const next = new MJRunComputerUseParams();
        next.LogCallback = vi.fn();
        next.HealPromptModelOverride = { Model: 'Missing' };
        next.JudgePromptModelOverride = { Model: 'Retired' };
        await engine.Replay(new ComputerUseTrace(), next);

        expect(next.LogCallback).toHaveBeenCalledWith('warn', expect.stringContaining('Missing'));
        expect(next.LogCallback).toHaveBeenCalledWith('warn', expect.stringContaining('Retired'));
        expect(execute).toHaveBeenCalledTimes(2);
        for (const [params] of execute.mock.calls) {
            expect(params.override).toBeUndefined();
            expect(params.effortLevel).toBeUndefined();
        }
    });
});
