import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseLLM } from '@memberjunction/ai';
import { CreateRegisteredLLMInstance } from '@memberjunction/aiengine';
import { MJGlobal } from '@memberjunction/global';
import { AIPromptRunner } from '../AIPromptRunner';

describe('CreateRegisteredLLMInstance & AIPromptRunner prose JSON detection', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('fails fast with Fatal non-failover error when zero BaseLLM providers are registered', () => {
        const factory = MJGlobal.Instance.ClassFactory;
        vi.spyOn(factory, 'CreateInstance').mockReturnValue(null);
        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([]);

        let caught: (Error & { errorInfo?: { errorType: string; severity: string; canFailover: boolean } }) | undefined;
        try {
            CreateRegisteredLLMInstance('OpenAILLM', 'sk-test');
        } catch (err) {
            caught = err as Error & { errorInfo?: { errorType: string; severity: string; canFailover: boolean } };
        }

        expect(caught).toBeInstanceOf(Error);
        expect(caught?.message).toContain("Missing LLM provider registration for driver class 'OpenAILLM'");
        expect(caught?.message).toContain('No BaseLLM providers are registered in this process');
        expect(caught?.message).toContain('@memberjunction/server-bootstrap');
        expect(caught?.errorInfo).toMatchObject({
            errorType: 'InvalidRequest',
            severity: 'Fatal',
            canFailover: false,
        });
        expect(() => JSON.stringify(caught?.errorInfo)).not.toThrow();
    });

    it('marks a single missing driver as Retriable failover-eligible when other BaseLLM drivers are registered', () => {
        const factory = MJGlobal.Instance.ClassFactory;
        // Simulate ClassFactory fallback returning an abstract BaseLLM instance
        vi.spyOn(factory, 'CreateInstance').mockReturnValue(Object.create(BaseLLM.prototype) as BaseLLM);
        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([
            { BaseClass: BaseLLM, SubClass: class DummyLLM {}, Key: 'OpenAILLM' } as never,
        ]);

        let caught: (Error & { errorInfo?: { errorType: string; severity: string; canFailover: boolean; context?: Record<string, unknown> } }) | undefined;
        try {
            CreateRegisteredLLMInstance('MissingDriverLLM', 'sk-test');
        } catch (err) {
            caught = err as Error & { errorInfo?: { errorType: string; severity: string; canFailover: boolean; context?: Record<string, unknown> } };
        }

        expect(caught).toBeInstanceOf(Error);
        expect(caught?.message).toContain("Missing LLM provider registration for driver class 'MissingDriverLLM'");
        expect(caught?.errorInfo).toMatchObject({
            errorType: 'ModelError',
            severity: 'Retriable',
            canFailover: true,
            context: {
                provider: 'MissingDriverLLM',
                immediateFailover: true,
            },
        });
        expect(caught?.errorInfo?.context?.skipVendorInFailover).toBeUndefined();
    });

    it('fails fast even when a duplicate-copy BaseLLM prototype lacks nonStreamingChatCompletion', () => {
        const factory = MJGlobal.Instance.ClassFactory;
        class DuplicateCopyBaseLLM {}
        Object.defineProperty(DuplicateCopyBaseLLM, 'name', { value: 'BaseLLM' });
        vi.spyOn(factory, 'CreateInstance').mockReturnValue(new DuplicateCopyBaseLLM() as unknown as BaseLLM);
        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([]);

        expect(() => CreateRegisteredLLMInstance('OpenAILLM', 'sk-test')).toThrow(
            /Missing LLM provider registration for driver class 'OpenAILLM'/
        );
    });

    it('parsesAsJSON returns false for plain Markdown prose without emitting CleanJSON warnings', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const runner = new AIPromptRunner();
        const parsesAsJSON = (runner as unknown as { parsesAsJSON: (text: string) => boolean }).parsesAsJSON.bind(runner);

        const markdown = '# Executive Briefing [1]\n\n- [ ] Ship Q4 launch ([plan](https://example.com)).\n- [x] Review Legal gate.';
        expect(parsesAsJSON(markdown)).toBe(false);
        expect(warnSpy).not.toHaveBeenCalled();

        expect(parsesAsJSON('{"ok": true}')).toBe(true);
    });
});
