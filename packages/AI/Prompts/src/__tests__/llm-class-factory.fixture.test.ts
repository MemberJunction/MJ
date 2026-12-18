import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseLLM } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { StubLLMCreation } from './__fixtures__/llm-class-factory';

class UnrelatedService {
    public readonly Kind = 'real';
}

describe('StubLLMCreation (test fixture)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('hands out the fake LLM for BaseLLM and resolves every other class normally', () => {
        const fakeLLM = { fake: true };
        StubLLMCreation(fakeLLM);

        const factory = MJGlobal.Instance.ClassFactory;
        expect(factory.CreateInstance(BaseLLM, 'AnyDriver')).toBe(fakeLLM);
        expect(factory.CreateInstance<UnrelatedService>(UnrelatedService)?.Kind).toBe('real');
    });

    it('can be called again in the same test (a later stub overrides an earlier one) without recursing', () => {
        const first = { which: 'first' };
        const second = { which: 'second' };
        StubLLMCreation(first);
        StubLLMCreation(second);

        const factory = MJGlobal.Instance.ClassFactory;
        expect(factory.CreateInstance(BaseLLM, 'AnyDriver')).toBe(second);
        expect(factory.CreateInstance<UnrelatedService>(UnrelatedService)?.Kind).toBe('real');
    });
});
