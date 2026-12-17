import { describe, expect, it, vi } from 'vitest';
import { AgentComponentRegistry } from '@memberjunction/ui-primitives-core/core';
import { BuildComponentUITool } from '../lib/component-ui-tool';

describe('ComponentUI through the Explorer client-tool boundary', () => {
    it('uses one stable metadata entry and invokes the requested instance without screen sharing', async () => {
        const registry = new AgentComponentRegistry('shell');
        const tool = BuildComponentUITool(registry);
        const metadata = JSON.stringify(tool);
        const Execute = vi.fn(() => ({ Success: true, Message: 'Sorted' }));
        const handle = registry.Register({
            Type: 'grid', Label: () => 'Customers', State: () => ({ count: 2 }),
            Actions: () => [{ Name: 'sort', Description: 'Sort by amount', Execute }],
        }, { Active: () => true });
        expect(JSON.stringify(tool)).toBe(metadata);
        expect(await tool.Handler({ operation: 'describe' })).toMatchObject({ Success: true, Data: { Components: [{ Label: 'Customers' }] } });
        const component = handle.ID;
        expect(await tool.Handler({ operation: 'inspect', component })).toMatchObject({ Data: { State: { count: 2 } } });
        expect(await tool.Handler({ operation: 'capabilities', component })).toMatchObject({ Data: { Actions: [{ Name: 'sort' }] } });
        const request = { operation: 'execute', action: 'sort', component };
        expect(await tool.Handler(request)).toMatchObject({ Data: { Message: 'Sorted' } });
        registry.Invalidate();
        expect(await tool.Handler(request)).toMatchObject({ Success: false });
        expect(Execute).toHaveBeenCalledOnce();
    });

    it.each([
        {}, { operation: 'describe', offset: -1 }, { operation: 'inspect' }, { operation: 'click' },
        { operation: 'execute', component: 'x', action: 'sort', parameters: null },
        { operation: 'execute', component: 'x', action: 'sort', parameters: [] },
        { operation: 'execute', component: 'x', action: 'sort', parameters: { field: { value: 'Name' } } },
        { operation: 'execute', action: 'sort', component: 'x', selector: 'button' },
    ])('rejects malformed or out-of-contract arguments %j', async input => {
        const Dispatch = vi.fn();
        expect((await BuildComponentUITool({ Dispatch }).Handler(input)).Success).toBe(false);
        expect(Dispatch).not.toHaveBeenCalled();
    });
});
