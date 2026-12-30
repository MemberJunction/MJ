// ResolverBase transitively pulls in type-graphql decorators, which need the
// Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import type { DatabaseProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { UserPayload } from '../types.js';

/** A stored view over `Conversations`, found by name or by ID. */
const STORED_VIEW = { ID: 'V1', Name: 'My View', Entity: 'Conversations', EntityID: 'E1' };

/** Resolves every view to STORED_VIEW and records what it would run, without running it. */
class Probe extends ResolverBase {
    public Queued: Array<{ viewInfo: { Entity: string } }> = [];

    protected override async resolveUserViewByName(): Promise<never> {
        return STORED_VIEW as never;
    }

    protected override async resolveUserViewByID(): Promise<never> {
        return STORED_VIEW as never;
    }

    protected override async RunViewsGenericInternal(params: Array<{ viewInfo: { Entity: string } }>): Promise<RunViewResult[]> {
        this.Queued = params;
        return params.map(() => ({ Success: true, Results: [] }) as unknown as RunViewResult);
    }
}

const payload = { email: 'tester@example.com', userRecord: { Email: 'tester@example.com' } as UserInfo } as UserPayload;
const provider = { Entities: [] } as unknown as DatabaseProviderBase;

async function run(input: Record<string, unknown>): Promise<Probe> {
    const probe = new Probe();
    await probe.RunViewsGeneric([input as never], provider, payload);
    return probe;
}

describe('ResolverBase.RunViewsGeneric — a stored view keeps its own entity name', () => {
    it.each([['ViewName', 'My View'], ['ViewID', 'V1']])('fills in the view entity name when none is given (%s)', async (key, value) => {
        const input: Record<string, unknown> = { [key]: value };
        const probe = await run(input);
        expect(probe.Queued.map((p) => p.viewInfo.Entity)).toEqual(['Conversations']);
        expect(input.EntityName).toBe('Conversations');
    });

    it.each([['ViewName', 'My View'], ['ViewID', 'V1']])('accepts the view entity name given in another case (%s)', async (key, value) => {
        const input: Record<string, unknown> = { [key]: value, EntityName: ' conversations ' };
        const probe = await run(input);
        expect(probe.Queued).toHaveLength(1);
        expect(input.EntityName).toBe('Conversations');
    });

    it.each([['ViewName', 'My View'], ['ViewID', 'V1']])('drops a stored view run named with another entity (%s)', async (key, value) => {
        const input: Record<string, unknown> = { [key]: value, EntityName: 'Other Things' };
        const probe = await run(input);
        expect(probe.Queued).toEqual([]);
        expect(input.EntityName).toBe('Other Things');
    });
});
