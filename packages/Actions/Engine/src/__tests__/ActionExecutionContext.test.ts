import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunAsActionRoot, WithActionExecution, type ActionExecutionContext, type ActionExecutionPrincipal } from '../generic/ActionExecutionContext';

const id = 'abcdef00-0000-4000-8000-000000000001';
const principal = (ID: string): ActionExecutionPrincipal => ({ User: { ID } as UserInfo, Provider: {} as IMetadataProvider });

describe('dispatch authorization lifetime', () => {
    it('allows equivalent connections and reauthorizes an independent background principal', async () => {
        const first = principal('first');
        Object.assign(first.Provider, { InstanceConnectionString: 'primary' });
        const Check = vi.fn().mockResolvedValue(null);
        const check = (user: ActionExecutionPrincipal) => WithActionExecution(user, { Check }, ctx => ctx.Authorize(id));
        await WithActionExecution(first, { Check }, async () => {
            expect(await check({ ...first, Provider: { ...first.Provider } })).toBeNull();
            expect(await RunAsActionRoot(() => check(principal('other')))).toBeNull();
            expect(await check(principal('other'))).not.toBeNull();
        });
        expect(Check).toHaveBeenCalledTimes(2);
    });

    it('coalesces only pending decisions for the same action within a live dispatch', async () => {
        const Check = vi.fn().mockResolvedValue(null);
        let captured: ActionExecutionContext;
        await WithActionExecution(principal('user'), { Check }, async context => {
            captured = context;
            expect(await Promise.all([context.Authorize(id), context.Authorize(id.toUpperCase())])).toEqual([null, null]);
            expect(Check).toHaveBeenCalledTimes(1);
            await context.Authorize(id);
            expect(Check).toHaveBeenCalledTimes(2);
        });
        expect(await captured.Authorize(id)).not.toBeNull();
        expect(Check).toHaveBeenCalledTimes(2);
    });

    it('isolates concurrent users and rejects nested identity and provider changes', async () => {
        const first = principal('first');
        const second = principal('second');
        const Check = vi.fn(async ({ Principal }: { Principal: ActionExecutionPrincipal }) =>
            Principal === first ? null : { ActionID: id, Reason: 'denied' });
        const check = (user: ActionExecutionPrincipal) => WithActionExecution(user, { Check }, ctx => ctx.Authorize(id));
        const results = await Promise.all([check(first), check(second)]);
        expect(results[0]).toBeNull();
        expect(results[1]).not.toBeNull();
        await WithActionExecution(first, { Check }, async () => {
            expect(await check({ ...first, Provider: second.Provider })).not.toBeNull();
            expect(await check({ ...second, Provider: first.Provider })).not.toBeNull();
        });
        expect(Check).toHaveBeenCalledTimes(2);
    });

    it.each(['cancelled', 'timeout'])('expires pending authorization after %s', async reason => {
        let release: () => void;
        const gate = new Promise<null>(resolve => { release = () => resolve(null); });
        let pending: ReturnType<ActionExecutionContext['Authorize']>;
        await expect(WithActionExecution(principal('user'), { Check: () => gate }, async context => {
            pending = context.Authorize(id);
            throw new Error(reason);
        })).rejects.toThrow(reason);
        release();
        expect(await pending).not.toBeNull();
    });

    it('breaks out of a closed action scope on a real Node timer via RunAsActionRoot', async () => {
        const Check = vi.fn().mockResolvedValue(null);
        const user = principal('scheduler');
        let timerPromise!: Promise<{ direct: unknown; root: unknown }>;

        await WithActionExecution(principal('outer'), { Check }, async () => {
            // Arm a real Node timer INSIDE the outer action scope (which closes when this callback returns).
            timerPromise = new Promise(resolve => {
                setTimeout(() => {
                    void (async () => {
                        const direct = await WithActionExecution(user, { Check }, ctx => ctx.Authorize(id));
                        const root = await RunAsActionRoot(() =>
                            WithActionExecution(user, { Check }, ctx => ctx.Authorize(id))
                        );
                        resolve({ direct, root });
                    })();
                }, 10);
            });
        });

        const outcome = await timerPromise;
        // Direct dispatch inherits the closed outer scope and is refused; RunAsActionRoot starts a fresh root and succeeds.
        expect(outcome.direct).not.toBeNull();
        expect(outcome.root).toBeNull();
    });
});
