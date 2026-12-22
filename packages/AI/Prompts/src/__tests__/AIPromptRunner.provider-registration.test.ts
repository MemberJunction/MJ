import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseLLM } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { AIPromptRunner } from '../AIPromptRunner';

describe('AIPromptRunner provider registration & prose JSON detection', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('fails fast with Fatal non-failover error when zero BaseLLM providers are registered', () => {
        const factory = MJGlobal.Instance.ClassFactory;
        vi.spyOn(factory, 'CreateInstance').mockReturnValue(null);
        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([]);

        const runner = new AIPromptRunner();
        const createLLMInstance = (runner as unknown as {
            createLLMInstance: (driver: string, key: string | undefined, cfg: unknown) => BaseLLM;
        }).createLLMInstance.bind(runner);

        let caught: (Error & { errorInfo?: { errorType: string; severity: string; canFailover: boolean } }) | undefined;
        try {
            createLLMInstance('OpenAILLM', 'sk-test', undefined);
        } catch (err) {
            caught = err as Error & { errorInfo?: { errorType: string; severity: string; canFailover: boolean } };
        }

        expect(caught).toBeInstanceOf(Error);
        expect(caught?.message).toContain("Missing LLM provider registration for driver class 'OpenAILLM'");
        expect(caught?.message).toContain('@memberjunction/server-bootstrap');
        expect(caught?.errorInfo).toMatchObject({
            errorType: 'InvalidRequest',
            severity: 'Fatal',
            canFailover: false,
        });
    });

    it('throws Missing LLM provider registration when a single driver is unregistered even if others exist', () => {
        const factory = MJGlobal.Instance.ClassFactory;
        // Simulate ClassFactory fallback returning an abstract BaseLLM instance
        vi.spyOn(factory, 'CreateInstance').mockReturnValue(Object.create(BaseLLM.prototype) as BaseLLM);
        vi.spyOn(factory, 'GetAllRegistrations').mockReturnValue([
            { BaseClass: BaseLLM, SubClass: class DummyLLM {}, Key: 'OpenAILLM' } as never,
        ]);

        const runner = new AIPromptRunner();
        const createLLMInstance = (runner as unknown as {
            createLLMInstance: (driver: string, key: string | undefined, cfg: unknown) => BaseLLM;
        }).createLLMInstance.bind(runner);

        expect(() => createLLMInstance('MissingDriverLLM', 'sk-test', undefined)).toThrow(
            /Missing LLM provider registration for driver class 'MissingDriverLLM'/
        );
    });

    it('parsesAsJSON returns false for plain Markdown prose without emitting CleanJSON warnings', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const runner = new AIPromptRunner();
        const parsesAsJSON = (runner as unknown as { parsesAsJSON: (text: string) => boolean }).parsesAsJSON.bind(runner);

        const markdown = '# Executive Briefing\n\n- **Priority 1:** Ship Q4 launch.\n- **Decision needed:** Approve budget.';
        expect(parsesAsJSON(markdown)).toBe(false);
        expect(warnSpy).not.toHaveBeenCalled();

        expect(parsesAsJSON('{"ok": true}')).toBe(true);
    });
});
