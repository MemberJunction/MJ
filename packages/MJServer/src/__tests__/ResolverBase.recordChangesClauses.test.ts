// ResolverBase / RunViewResolver transitively pull in type-graphql decorators, which need the
// Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { describe, it, expect } from 'vitest';
import type { DatabaseProviderBase, RunViewParams, RunViewResult, RunViewsWithCacheCheckResponse, UserInfo } from '@memberjunction/core';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { PubSubEngine } from 'type-graphql';
import { RunViewResolver, type RunDynamicViewInput, type RunViewByIDInput, type RunViewByNameInput, type RunViewWithCacheCheckInput } from '../generic/RunViewResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const RECORD_CHANGES = 'MJ: Record Changes';
const NO_PUBSUB = undefined as unknown as PubSubEngine;

const payload = (): UserPayload => ({ email: 'tester@example.com', userRecord: { Email: 'tester@example.com' } as UserInfo }) as UserPayload;

function recordChangesEntity() {
    return {
        ID: 'ent-rc',
        Name: RECORD_CHANGES,
        BaseView: 'vwRecordChanges',
        SchemaName: '__mj',
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [{ Name: 'ID', CodeName: 'ID' }, { Name: 'ChangesJSON', CodeName: 'ChangesJSON' }],
        EncryptedFields: [],
    };
}

/** A provider over `MJ: Record Changes` that records the views it is asked to run. */
function recordingProvider() {
    const runs: RunViewParams[] = [];
    const provider = {
        Entities: [recordChangesEntity()],
        EntityByName: (name: string) => (name.trim().toLowerCase() === RECORD_CHANGES.toLowerCase() ? recordChangesEntity() : undefined),
        RunView: async (params: RunViewParams): Promise<RunViewResult> => {
            runs.push(params);
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: '' } as unknown as RunViewResult;
        },
        RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> => {
            runs.push(...params);
            return params.map(() => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ErrorMessage: '' }) as unknown as RunViewResult);
        },
        RunViewsWithCacheCheck: async (items: Array<{ params: RunViewParams }>): Promise<RunViewsWithCacheCheckResponse> => {
            runs.push(...items.map((i) => i.params));
            return { success: true, results: [] } as unknown as RunViewsWithCacheCheckResponse;
        },
    };
    return { provider: provider as unknown as DatabaseProviderBase, runs };
}

/** Skips the encrypted-field filter, which needs live metadata. */
class TestResolver extends ResolverBase {
    protected override async ArrayFilterEncryptedFieldsForAPI(_entityName: string, rows: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
        return rows;
    }
}

function dynamicView(extraFilter: string, orderBy: string): RunDynamicViewInput {
    return { EntityName: RECORD_CHANGES, ExtraFilter: extraFilter, OrderBy: orderBy } as RunDynamicViewInput;
}

describe('GraphQL RunView resolvers — Record Changes change columns', () => {
    it('RunDynamicViewGeneric refuses a filter or sort on a change column', async () => {
        const { provider, runs } = recordingProvider();
        const resolver = new TestResolver();
        await expect(resolver.RunDynamicViewGeneric(dynamicView("[FullRecordJSON] LIKE '%a%'", ''), provider, payload(), NO_PUBSUB)).rejects.toThrow(
            /Invalid ExtraFilter: '\[FullRecordJSON\]' cannot be used in a filter or sort on entity 'MJ: Record Changes'/,
        );
        await expect(resolver.RunDynamicViewGeneric(dynamicView('', 'rc.ChangesDescription'), provider, payload(), NO_PUBSUB)).rejects.toThrow(
            /Invalid OrderBy:/,
        );
        expect(runs).toHaveLength(0);
    });

    it('RunDynamicViewGeneric runs the filter and sort the change history readers use', async () => {
        const { provider, runs } = recordingProvider();
        await new TestResolver().RunDynamicViewGeneric(dynamicView("EntityID='e1' AND RecordID='ID|1'", 'ChangedAt DESC'), provider, payload(), NO_PUBSUB);
        expect(runs).toHaveLength(1);
    });

    it('RunViewsGeneric refuses a change column in OverrideExcludeFilter', async () => {
        const { provider, runs } = recordingProvider();
        const input = [{ EntityName: RECORD_CHANGES, ExtraFilter: '', OrderBy: '', OverrideExcludeFilter: "changesjson LIKE '%a%'" }] as (RunViewByNameInput & RunViewByIDInput & RunDynamicViewInput)[];
        await expect(new TestResolver().RunViewsGeneric(input, provider, payload())).rejects.toThrow(/Invalid OverrideExcludeFilter:/);
        expect(runs).toHaveLength(0);
    });

    it('RunViewsWithCacheCheck refuses a change column in ExtraFilter', async () => {
        const { provider, runs } = recordingProvider();
        const ctx = { providers: [{ type: 'Read-Only', provider }], userPayload: payload() } as unknown as AppContext;
        const input = [{ params: { EntityName: RECORD_CHANGES, ExtraFilter: "ChangesJSON LIKE '%a%'" } }] as RunViewWithCacheCheckInput[];
        const out = await new RunViewResolver().RunViewsWithCacheCheck(input, ctx);
        expect(out.success).toBe(false);
        expect(out.errorMessage).toMatch(/cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(runs).toHaveLength(0);
    });
});
