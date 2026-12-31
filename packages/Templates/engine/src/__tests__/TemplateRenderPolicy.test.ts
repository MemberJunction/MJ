import { describe, expect, it, vi } from 'vitest';
import { TemplateRenderBudget } from '../TemplateRenderPolicy.js';

describe('render budget', () => {
    it('enforces cumulative UTF-8, prompt, embed and depth limits at their boundaries', () => {
        const budget = new TemplateRenderBudget({ MaxOutputBytes: 4, MaxPromptCalls: 1, MaxEmbeds: 2, MaxDepth: 1 });
        budget.AccountOutput('éé');
        expect(() => budget.AccountOutput('x')).toThrow(/output/);
        budget.ReservePrompt();
        expect(() => budget.ReservePrompt()).toThrow(/prompt/);
        budget.ReserveEmbed('one');
        expect(() => budget.ReserveEmbed('two', ['one'])).toThrow(/depth/);
        budget.ReserveEmbed('one');
        expect(() => budget.ReserveEmbed('two')).toThrow(/embed/);
    });

    it.each([-1, NaN, Infinity, 1.2])('rejects invalid limits %s', value => {
        expect(() => new TemplateRenderBudget({ TimeoutMs: value })).toThrow();
    });

    it('releases timers on completion, failure and expiry', async () => {
        vi.useFakeTimers();
        try {
            const budget = new TemplateRenderBudget({ TimeoutMs: 50 });
            await expect(budget.WithinDeadline(async () => 'ok')).resolves.toBe('ok');
            await expect(budget.WithinDeadline(async () => { throw new Error('failed'); })).rejects.toThrow('failed');
            expect(vi.getTimerCount()).toBe(0);
            const expired = expect(budget.WithinDeadline(() => new Promise<void>(() => {}))).rejects.toThrow(/deadline/);
            await vi.advanceTimersByTimeAsync(51);
            await expired;
            expect(vi.getTimerCount()).toBe(0);
            expect(() => budget.ReservePrompt()).toThrow(/deadline/);
        } finally {
            vi.useRealTimers();
        }
    });
});
