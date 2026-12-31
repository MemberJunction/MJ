import { describe, expect, it, vi } from 'vitest';
import { AgentComponentRegistry, COMPONENT_RESULT_CHARACTER_BUDGET } from '../core/agent-component-registry.js';
import type { AgentComponentAction, AgentComponentDefinition, AgentComponentScope } from '../core/agent-component.js';

const visible = { Active: () => true };

function grid(actions: readonly AgentComponentAction[] = []): AgentComponentDefinition {
    return {
        Type: 'grid', Label: () => 'Customers', State: () => ({ count: 7 }), Actions: () => actions,
    };
}

function setup() {
    const registry = new AgentComponentRegistry('test');
    const execute = vi.fn(() => ({ Success: true }));
    const action: AgentComponentAction = {
        Name: 'sort', Description: 'Sort column',
        Parameters: { direction: { Type: 'string', Required: true, Values: ['asc', 'desc'] } }, Execute: execute,
    };
    const handle = registry.Register(grid([action]), visible);
    return { registry, execute, handle, action };
}

describe('AgentComponentRegistry', () => {
    it('addresses two matching widgets and their ancestor separately, with lazy metadata', async () => {
        const registry = new AgentComponentRegistry('view');
        const State = vi.fn(() => ({ rows: 77 }));
        const first = vi.fn(() => ({ Success: true }));
        const second = vi.fn(() => ({ Success: true }));
        const workspace = registry.Register({ ...grid(), Type: 'workspace' }, visible);
        const bind = (Execute: typeof first) => registry.Register({
            ...grid([{ Name: 'select', Description: 'Select a row', Execute }]), State,
        }, { ...visible, Parent: () => workspace });
        const a = bind(first), b = bind(second);
        const initial = await registry.Dispatch({ operation: 'describe' });
        expect(initial.Data?.Components).toMatchObject([
            { ID: workspace.ID }, { ID: a.ID, ParentID: workspace.ID }, { ID: b.ID, ParentID: workspace.ID },
        ]);
        expect(State).not.toHaveBeenCalled();
        const capabilities = await registry.Dispatch({ operation: 'capabilities', component: b.ID });
        expect(capabilities.Data?.Actions).toEqual([{ Name: 'select', Description: 'Select a row', Parameters: {}, Effect: 'navigate' }]);
        expect((await registry.Dispatch({ operation: 'inspect', component: b.ID })).Data?.State).toEqual({ rows: 77 });
        await registry.Dispatch({ operation: 'execute', component: b.ID, action: 'select' });
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledOnce();
        workspace.Dispose();
        expect((await registry.Dispatch({ operation: 'inspect', component: a.ID })).Success).toBe(false);
    });

    it('does not retarget a delayed command after a hidden ancestor, tab switch or data rebind', async () => {
        const registry = new AgentComponentRegistry('view');
        let active = true, identity = 'private-internal-record-id';
        const parent = registry.Register({ ...grid(), Identity: () => identity }, { Active: () => active });
        const child = registry.Register(grid(), { ...visible, Parent: () => parent });
        for (const invalidate of [() => { identity = 'other'; }, () => registry.Invalidate(), () => { active = false; }]) {
            expect(JSON.stringify(await registry.Dispatch({ operation: 'describe' }))).not.toContain(identity);
            const id = child.ID;
            expect(id).not.toBe('');
            invalidate();
            expect((await registry.Dispatch({ operation: 'inspect', component: id })).Success).toBe(false);
        }
    });

    it.each([{}, { direction: 'sideways' }, { direction: 1 }, { direction: 'desc', extra: true }])(
        'rejects invalid arguments %j before dispatch', async bad => {
            const { registry, execute, handle } = setup();
            await registry.Dispatch({ operation: 'describe' });
            const result = await registry.Dispatch({ operation: 'execute', component: handle.ID, action: 'sort', parameters: bad });
            expect(result.Success).toBe(false);
            expect(execute).not.toHaveBeenCalled();
        },
    );

    it('rechecks component and ancestor policy at execution, including after a pending grant', async () => {
        let allowed = true;
        let approve: (yes: boolean) => void = () => { throw new Error('No pending grant'); };
        const registry = new AgentComponentRegistry('test', {
            AuthorizeChange: () => new Promise(resolve => { approve = resolve; }),
        });
        const { action, execute } = setup();
        const parent = registry.Register({ ...grid(), AllowChildAction: () => allowed }, visible);
        const child = registry.Register(grid([{ ...action, Effect: 'edit' }]), { ...visible, Parent: () => parent });
        await registry.Dispatch({ operation: 'describe' });
        const pending = registry.Dispatch({ operation: 'execute', action: 'sort', component: child.ID, parameters: { direction: 'asc' } });
        allowed = false;
        approve(true);
        expect((await pending).Success).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        expect((await registry.Dispatch({ operation: 'capabilities', component: child.ID })).Data?.Actions).toEqual([]);
    });

    it('excludes changes without authorization and denies ambiguous actions or cycles', async () => {
        const { action, execute } = setup();
        const registry = new AgentComponentRegistry('test');
        const handle = registry.Register(grid([{ ...action, Name: 'save', Effect: 'edit' }, action, action]), visible);
        const scope: AgentComponentScope = { ...visible };
        const cycle = registry.Register(grid(), scope);
        scope.Parent = () => cycle;
        await registry.Dispatch({ operation: 'describe' });
        expect(cycle.ID).toEqual('');
        for (const name of ['save', 'sort', 'notRegistered']) {
            expect((await registry.Dispatch({ operation: 'execute', action: name, component: handle.ID, parameters: { direction: 'asc' } })).Success).toBe(false);
        }
        expect(execute).not.toHaveBeenCalled();
    });

    it('paginates even when hundreds of matching widgets are live, with no handlers or state in discovery', async () => {
        const registry = new AgentComponentRegistry('test');
        const count = 250;
        for (let i = 0; i < count; i++) registry.Register(grid(), visible);
        let offset = 0;
        const ids = new Set<string>();
        do {
            const result = await registry.Dispatch({ operation: 'describe', offset });
            expect(JSON.stringify(result).length).toBeLessThan(COMPONENT_RESULT_CHARACTER_BUDGET);
            const items = result.Data?.Components;
            if (!Array.isArray(items)) throw new Error('missing directory');
            for (const item of items) ids.add(item.ID);
            offset = Number(result.Data?.NextOffset ?? 0);
        } while (offset);
        expect(ids.size).toBe(count);
    });

    it('discards a pending read after the parent withdraws permission', async () => {
        let allowed = true;
        const registry = new AgentComponentRegistry('test');
        const parent = registry.Register({ ...grid(), AllowChildAction: () => allowed }, visible);
        const child = registry.Register(grid([{
            Name: 'list', Description: 'List visible items', Effect: 'read',
            Execute: async () => ({ Success: true, Data: { items: ['private'] } }),
        }]), { ...visible, Parent: () => parent });
        await registry.Dispatch({ operation: 'describe' });
        const result = registry.Dispatch({ operation: 'execute', action: 'list', component: child.ID }, true);
        allowed = false;
        expect(await result).toMatchObject({ Success: false });
        expect((await result).Data).toBeUndefined();
    });

    it('isolates a broken widget during discovery and retires its previous identity', async () => {
        const { registry, handle } = setup();
        let ready = true;
        const broken = registry.Register({ ...grid(), Label: () => {
            if (!ready) throw new Error('Private state');
            return 'Ready';
        } }, visible);
        await registry.Dispatch({ operation: 'describe' });
        const original = broken.ID;
        ready = false;
        expect((await registry.Dispatch({ operation: 'describe' })).Data?.Components).toMatchObject([{ ID: handle.ID }]);
        ready = true;
        expect((await registry.Dispatch({ operation: 'inspect', component: original })).Success).toBe(false);
    });

    it('never returns adapter exception details or oversized payloads', async () => {
        const registry = new AgentComponentRegistry('test');
        const broken = registry.Register({ ...grid(), State: () => { throw new Error('private URL'); } }, visible);
        const wide = registry.Register({ ...grid(), State: () => ({ large: 'a'.repeat(COMPONENT_RESULT_CHARACTER_BUDGET) }) }, visible);
        await registry.Dispatch({ operation: 'describe' });
        for (const id of [broken.ID, wide.ID]) {
            const result = await registry.Dispatch({ operation: 'inspect', component: id });
            expect(result).toMatchObject({ Success: false });
            expect(result.Message).not.toContain('private URL');
            expect(result.Data).toBeUndefined();
        }
    });
});

describe('AgentComponentRegistry request boundaries', () => {
    it('rejects malformed offsets, empty targets and unsupported wire operations', async () => {
        const { registry, handle } = setup();
        for (const offset of [-1, 0.5]) {
            expect(await registry.Dispatch({ operation: 'describe', offset })).toEqual({ Success: false, Message: 'Invalid offset.' });
        }
        expect((await registry.Dispatch({ operation: 'inspect', component: '' })).Success).toBe(false);
        await registry.Dispatch({ operation: 'describe' });
        // @ts-expect-error An external caller may send an operation outside the typed contract.
        const invalid = await registry.Dispatch({ operation: 'rename', component: handle.ID });
        expect(invalid).toEqual({ Success: false, Message: 'Unsupported operation.' });
    });

    it('advertises the allowed literal schema and validates optional finite numbers before a read', async () => {
        const { action, execute } = setup();
        const registry = new AgentComponentRegistry('read', {
            CanInspect: type => type === 'grid',
            CanInvoke: (_type, operation) => operation.Name !== 'restricted',
        });
        const parameters = {
            direction: { Type: 'string', Required: true, Values: ['asc', 'desc'] },
            limit: { Type: 'number', Description: 'Row count' },
        } as const;
        const handle = registry.Register(grid([
            { ...action, Effect: 'read', Parameters: parameters },
            { ...action, Name: 'hidden', Effect: 'read', Available: () => false },
            { ...action, Name: 'restricted', Effect: 'read' },
            { ...action, Name: 'move' },
        ]), visible);
        registry.Register({ ...grid(), Enabled: () => false }, visible);
        registry.Register({ ...grid(), Type: 'restricted' }, visible);
        expect((await registry.Dispatch({ operation: 'describe' })).Data?.Components).toHaveLength(1);
        const capabilities = await registry.Dispatch({ operation: 'capabilities', component: handle.ID }, true);
        expect(capabilities.Data?.Actions).toEqual([{
            Name: action.Name, Description: action.Description, Effect: 'read',
            Parameters: { direction: parameters.direction, limit: { ...parameters.limit, Required: false } },
        }]);
        const request = { operation: 'execute', component: handle.ID, action: action.Name } as const;
        for (const limit of [NaN, Infinity]) {
            expect((await registry.Dispatch({ ...request, parameters: { direction: 'asc', limit } }, true)).Success).toBe(false);
        }
        expect(execute).not.toHaveBeenCalled();
        expect((await registry.Dispatch({ ...request, parameters: { direction: 'asc' } }, true)).Success).toBe(true);
        expect((await registry.Dispatch({ ...request, parameters: { direction: 'desc', limit: 2 } }, true)).Success).toBe(true);
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it.each(['approved', 'denied', 'removed', 'duplicate', 'effect changed', 'schema changed'])(
        'executes only the freshly authorized action when the result is %s', async outcome => {
            const { action, execute } = setup();
            const change: AgentComponentAction = { ...action, Effect: 'destructive' };
            let actions = [change];
            const registry = new AgentComponentRegistry('write', {
                AuthorizeChange: async () => {
                    if (outcome === 'removed') registry.Invalidate();
                    if (outcome === 'duplicate') actions = [change, change];
                    if (outcome === 'effect changed') actions = [{ ...change, Effect: 'edit' }];
                    if (outcome === 'schema changed') actions = [{ ...change, Parameters: {} }];
                    return outcome !== 'denied';
                },
            });
            const handle = registry.Register({ ...grid(), Actions: () => actions }, visible);
            await registry.Dispatch({ operation: 'describe' });
            const result = await registry.Dispatch({
                operation: 'execute', component: handle.ID, action: change.Name, parameters: { direction: 'desc' },
            });
            expect(result.Success).toBe(outcome === 'approved');
            expect(execute).toHaveBeenCalledTimes(outcome === 'approved' ? 1 : 0);
        },
    );

    it('drops a read that completes after its widget was removed', async () => {
        const registry = new AgentComponentRegistry('read');
        const handle = registry.Register(grid([{
            Name: 'rows', Description: 'Read rows', Effect: 'read',
            Execute: async () => ({ Success: true, Data: { value: 'old context' } }),
        }]), visible);
        await registry.Dispatch({ operation: 'describe' });
        const pending = registry.Dispatch({ operation: 'execute', component: handle.ID, action: 'rows' });
        handle.Dispose();
        expect(await pending).toMatchObject({ Success: false });
        expect((await pending).Data).toBeUndefined();
    });
});
