/**
 * Unit tests for BuildIntegrationLLMPKCallback covering prompt resolution,
 * model selection, AIPromptRunner invocation, response validation/clamping,
 * error handling, metadata hygiene, and Nunjucks template rendering.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import nunjucks from 'nunjucks';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { LLMPrompt } from '@memberjunction/integration-pk-classifier';

const {
    mockConfig,
    mockGetAIAPIKeyGlobal,
    mockExecutePrompt,
    mockPrompts,
    mockLanguageModels,
} = vi.hoisted(() => ({
    mockConfig: vi.fn(async () => undefined),
    mockGetAIAPIKeyGlobal: vi.fn(),
    mockExecutePrompt: vi.fn(),
    mockPrompts: [] as Array<{ ID: string; Name: string; Category: string }>,
    mockLanguageModels: [] as Array<{
        ID: string;
        Name: string;
        DriverClass: string;
        APINameOrName: string;
        IsActive: boolean;
        PowerRank?: number;
    }>,
}));

vi.mock('@memberjunction/ai', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai')>();
    return {
        ...actual,
        GetAIAPIKeyGlobal: (...args: unknown[]) => mockGetAIAPIKeyGlobal(...args),
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: mockConfig,
            get Prompts() { return mockPrompts; },
            get LanguageModels() { return mockLanguageModels; },
        },
    },
}));

vi.mock('@memberjunction/ai-prompts', () => ({
    AIPromptRunner: class {
        public ExecutePrompt = mockExecutePrompt;
    },
}));

import {
    BuildIntegrationLLMPKCallback,
    INTEGRATION_PK_INFERENCE_PROMPT_CATEGORY,
    INTEGRATION_PK_INFERENCE_PROMPT_NAME,
} from '../custom/IntegrationLLMPKCallback';
import type { AIPromptParams } from '@memberjunction/ai-core-plus';

function samplePrompt(overrides?: Partial<LLMPrompt>): LLMPrompt {
    return {
        objectName: 'Contacts',
        fields: [
            { name: 'contact_key', type: 'uuid', isUnique: true },
            { name: 'email', type: 'varchar', length: 255 },
        ],
        sampleSnippet: '[{"contact_key":"a-1","email":"ada@example.com"}]',
        ...overrides,
    };
}

describe('BuildIntegrationLLMPKCallback', () => {
    const fakeUser = { ID: 'user-1' } as UserInfo;
    const defaultPromptEntity = {
        ID: '7CA5FD52-F46E-4163-98AF-2C4A064688F2',
        Name: INTEGRATION_PK_INFERENCE_PROMPT_NAME,
        Category: INTEGRATION_PK_INFERENCE_PROMPT_CATEGORY,
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockConfig.mockResolvedValue(undefined);
        mockGetAIAPIKeyGlobal.mockReturnValue('fake-key');
        mockPrompts.splice(0, mockPrompts.length, defaultPromptEntity);
        mockLanguageModels.splice(
            0,
            mockLanguageModels.length,
            { ID: 'm-low', Name: 'Small', DriverClass: 'OpenAILLM', APINameOrName: 'gpt-4o-mini', IsActive: true, PowerRank: 4 },
            { ID: 'm-high', Name: 'FastBest', DriverClass: 'GoogleLLM', APINameOrName: 'gemini-3.5-flash-lite', IsActive: true, PowerRank: 10 },
        );
    });

    it('ships valid metadata JSON with valid optional sync blocks and renders Nunjucks template cleanly', () => {
        const metaPath = resolve(__dirname, '../../../../metadata/prompts/.integration-pk-inference-prompt.json');
        const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as Array<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
            sync?: unknown;
            relatedEntities: Record<string, Array<{ primaryKey: { ID: string }; sync?: unknown }>>;
        }>;
        expect(meta).toHaveLength(1);
        expect(meta[0].fields['Name']).toBe(INTEGRATION_PK_INFERENCE_PROMPT_NAME);
        expect(meta[0].fields['CategoryID']).toBe(`@lookup:MJ: AI Prompt Categories.Name=${INTEGRATION_PK_INFERENCE_PROMPT_CATEGORY}`);
        expect(meta[0].primaryKey.ID).toBeTruthy();
        if (meta[0].sync !== undefined) {
            const sync = meta[0].sync as Record<string, unknown>;
            expect(typeof sync['lastModified']).toBe('string');
            expect(typeof sync['checksum']).toBe('string');
        }
        for (const pm of meta[0].relatedEntities['MJ: AI Prompt Models']) {
            expect(pm.primaryKey.ID).toBeTruthy();
            if (pm.sync !== undefined) {
                const sync = pm.sync as Record<string, unknown>;
                expect(typeof sync['lastModified']).toBe('string');
                expect(typeof sync['checksum']).toBe('string');
            }
        }

        const tplPath = resolve(__dirname, '../../../../metadata/prompts/templates/system/integration-pk-inference.template.md');
        const tpl = readFileSync(tplPath, 'utf8');
        const env = new nunjucks.Environment(null, { autoescape: false });

        const withSamples = env.renderString(tpl, { fieldCount: 4, hasSampleRows: true });
        expect(withSamples).toContain("4 fields and sample rows");
        expect(withSamples).toContain('NEVER guess a non-existent field name');

        const singleNoSamples = env.renderString(tpl, { fieldCount: 1, hasSampleRows: false });
        expect(singleNoSamples).toContain("1 field,");
        expect(singleNoSamples).not.toContain('sample rows');
    });

    it('returns null when AIEngine.Config fails', async () => {
        mockConfig.mockRejectedValue(new Error('db down'));
        expect(await BuildIntegrationLLMPKCallback(fakeUser)).toBeNull();
    });

    it('returns null when the governed prompt is missing', async () => {
        mockPrompts.splice(0, mockPrompts.length);
        expect(await BuildIntegrationLLMPKCallback(fakeUser)).toBeNull();
    });

    it('returns null when no active language model exists', async () => {
        mockLanguageModels.splice(0, mockLanguageModels.length, {
            ID: 'm-off',
            Name: 'Inactive',
            DriverClass: 'OpenAILLM',
            APINameOrName: 'gpt-4o-mini',
            IsActive: false,
            PowerRank: 99,
        });
        expect(await BuildIntegrationLLMPKCallback(fakeUser)).toBeNull();
    });

    it('returns null when selected model lacks a DriverClass or API key', async () => {
        mockLanguageModels.splice(0, mockLanguageModels.length, {
            ID: 'm-nodrv',
            Name: 'NoDriver',
            DriverClass: '',
            APINameOrName: 'x',
            IsActive: true,
            PowerRank: 10,
        });
        expect(await BuildIntegrationLLMPKCallback(fakeUser)).toBeNull();

        mockLanguageModels.splice(0, mockLanguageModels.length, {
            ID: 'm-ok',
            Name: 'Ok',
            DriverClass: 'OpenAILLM',
            APINameOrName: 'gpt-4o-mini',
            IsActive: true,
            PowerRank: 10,
        });
        mockGetAIAPIKeyGlobal.mockReturnValue('');
        expect(await BuildIntegrationLLMPKCallback(fakeUser)).toBeNull();
    });

    it('executes AIPromptRunner with highest-PowerRank model override and parses structured result', async () => {
        mockExecutePrompt.mockResolvedValue({
            success: true,
            result: { nominee: 'contact_key', confidence: 0.92, reason: 'Unique immutable UUID' },
            rawResult: '{"nominee":"contact_key","confidence":0.92,"reason":"Unique immutable UUID"}',
        });

        const cb = await BuildIntegrationLLMPKCallback(fakeUser);
        expect(cb).not.toBeNull();
        const verdict = await cb!(samplePrompt());

        expect(verdict).toEqual({
            nominee: 'contact_key',
            confidence: 0.92,
            reason: 'Unique immutable UUID',
        });

        const params = mockExecutePrompt.mock.calls[0][0] as AIPromptParams;
        expect(params.prompt).toBe(defaultPromptEntity);
        expect(params.contextUser).toBe(fakeUser);
        expect(params.apiKeys).toEqual([{ driverClass: 'GoogleLLM', apiKey: 'fake-key' }]);
        expect(params.override).toEqual({ modelId: 'm-high' });
        expect(params.templateMessageRole).toBe('system');
        expect(params.templateAutoescape).toBe(false);
        expect(params.data).toEqual({ fieldCount: 2, hasSampleRows: true });
        expect(params.additionalParameters).toEqual({ temperature: 0.1 });
        expect(params.conversationMessages?.[0]?.role).toBe('user');
        expect(params.conversationMessages?.[0]?.content).toContain('Table: Contacts');
        expect(params.conversationMessages?.[0]?.content).toContain('contact_key (uuid) UNIQUE');
        expect(params.conversationMessages?.[0]?.content).toContain('Sample rows');
    });

    it('falls back to parsing rawResult JSON, rejects hallucinated nominees, and clamps confidence', async () => {
        mockExecutePrompt.mockResolvedValue({
            success: true,
            result: undefined,
            rawResult: JSON.stringify({ nominee: 'invented_id', confidence: 1.8, reason: 'Guess' }),
        });

        const cb = await BuildIntegrationLLMPKCallback(fakeUser);
        const verdict = await cb!(samplePrompt({ sampleSnippet: undefined }));

        expect(verdict).toEqual({
            nominee: null,
            confidence: 1,
            reason: 'Guess',
        });
    });

    it('handles failed prompt run, empty content, and thrown errors without throwing', async () => {
        const cb = await BuildIntegrationLLMPKCallback(fakeUser);

        mockExecutePrompt.mockResolvedValueOnce({ success: false, errorMessage: 'timeout' });
        expect(await cb!(samplePrompt())).toEqual({
            nominee: null,
            confidence: 0,
            reason: 'LLM call failed: timeout',
        });

        mockExecutePrompt.mockResolvedValueOnce({ success: true, result: undefined, rawResult: '' });
        expect(await cb!(samplePrompt())).toEqual({
            nominee: null,
            confidence: 0,
            reason: 'LLM returned no content.',
        });

        mockExecutePrompt.mockRejectedValueOnce(new Error('network reset'));
        expect(await cb!(samplePrompt())).toEqual({
            nominee: null,
            confidence: 0,
            reason: 'Exception during LLM inference: network reset',
        });
    });
});
