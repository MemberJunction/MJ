// ResolverBase transitively pulls in type-graphql decorators, which need the
// Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import type { DatabaseProviderBase, RunViewResult, UserInfo } from '@memberjunction/core';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { RunDynamicViewInput, RunViewByIDInput, RunViewByNameInput } from '../generic/RunViewResolver.js';
import type { UserPayload } from '../types.js';

type ViewInput = RunViewByNameInput & RunViewByIDInput & RunDynamicViewInput;

const USER = { ID: 'user-1', Email: 'reader@example.com', Name: 'Reader' } as UserInfo;
const PAYLOAD = { email: USER.Email, userRecord: USER } as UserPayload;
const VIEW = { ID: 'view-1', Name: 'All Customers', Entity: 'Customers' } as MJUserViewEntityExtended;

/** Resolves every view name to VIEW and records what reaches the run. */
class Probe extends ResolverBase {
    public ranEntities: string[] | null = null;

    protected override async findBy<T>(): Promise<Array<T>> {
        return [VIEW as unknown as T];
    }

    protected override async RunViewsGenericInternal(params: Array<{ viewInfo: MJUserViewEntityExtended }>): Promise<RunViewResult[]> {
        this.ranEntities = params.map((p) => p.viewInfo.Entity);
        return [];
    }

    public Run(input: Partial<ViewInput>) {
        const viewInput = input as ViewInput;
        return { result: this.RunViewsGeneric([viewInput], {} as DatabaseProviderBase, PAYLOAD), viewInput };
    }
}

describe('ResolverBase.RunViewsGeneric — a named view runs under its own entity', () => {
    it('refuses an EntityName that differs from the view\'s entity', async () => {
        const probe = new Probe();

        const { result } = probe.Run({ ViewName: 'All Customers', EntityName: 'Countries' });

        expect(await result).toBeNull();
        expect(probe.ranEntities).toBeNull();
    });

    it('accepts a matching EntityName and sets it to the view\'s entity name', async () => {
        const probe = new Probe();

        const { result, viewInput } = probe.Run({ ViewName: 'All Customers', EntityName: ' customers ' });

        expect(await result).toEqual([]);
        expect(probe.ranEntities).toEqual(['Customers']);
        expect(viewInput.EntityName).toBe('Customers');
    });

    it('fills EntityName from the view when none is given', async () => {
        const probe = new Probe();

        const { viewInput, result } = probe.Run({ ViewName: 'All Customers' });

        await result;
        expect(viewInput.EntityName).toBe('Customers');
    });
});
