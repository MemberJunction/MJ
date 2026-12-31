// ResolverBase transitively pulls in type-graphql decorators, which need Reflect.metadata at import time.
import 'reflect-metadata';
import { VIEW_QUERY_FAILED_MESSAGE } from '../generic/viewQueryFailure.js';
import { describe, it, expect } from 'vitest';
import {
  FieldSecurityError,
  type DatabaseProviderBase,
  type EntityInfo,
  type IMetadataProvider,
  type RunViewParams,
  type RunViewResult,
  type RunViewWithCacheCheckParams,
  type RunViewsWithCacheCheckResponse,
  type UserInfo,
} from '@memberjunction/core';
import type { PubSubEngine } from 'type-graphql';
import { RunDynamicViewInput, RunViewResolver, RunViewWithCacheCheckInput } from '../generic/RunViewResolver.js';
import type { AppContext, UserPayload } from '../types.js';

/**
 * Browser `ProviderBase.flushCoalesceQueue` coalesces concurrent `RunView` / `RunViews` calls from
 * unrelated UI components into a single GraphQL `RunViews` or `RunViewsWithCacheCheck` batch.
 * A clause-screen or validation failure on one item must fail only that item's slot (and never
 * reach the database provider) without poisoning valid sibling views in the same batch.
 */

const USER = { ID: 'user-1', Email: 'tester@example.com', Name: 'Tester' } as UserInfo;

function makeEntity(name: string, id: string, schema: string, baseView: string, baseTable: string): EntityInfo {
  return {
    ID: id,
    Name: name,
    SchemaName: schema,
    BaseView: baseView,
    BaseTable: baseTable,
    Fields: [
      { Name: 'ID', CodeName: 'ID', NeedsQuotes: true },
      { Name: 'Name', CodeName: 'Name', NeedsQuotes: true },
    ],
    EncryptedFields: [],
    PrimaryKeys: [{ Name: 'ID' }],
    GetUserPermisions: () => ({ CanRead: true }),
    GetEffectiveRowFilterWhereClause: () => '',
    GetDeniedReadFields: () => new Set<string>(),
  } as unknown as EntityInfo;
}

function makeFakeProvider() {
  const entities = [
    makeEntity('MJ: Users', 'E-USERS', '__mj', 'vwUsers', 'User'),
    makeEntity('MJ: Roles', 'E-ROLES', '__mj', 'vwRoles', 'Role'),
    makeEntity('MJ: User Views', 'E-VIEWS', '__mj', 'vwUserViews', 'UserView'),
  ];
  const runViewsCalls: RunViewParams[][] = [];
  const cacheCheckCalls: RunViewWithCacheCheckParams[][] = [];

  const provider = {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    RunViews: async (params: RunViewParams[]): Promise<RunViewResult[]> => {
      runViewsCalls.push(params);
      return params.map((p) => ({
        Success: true,
        Results: [{ ID: `row-for-${p.EntityName}`, Name: p.EntityName }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
        UserViewRunID: '',
      }));
    },
    RunViewsWithCacheCheck: async (params: RunViewWithCacheCheckParams[]): Promise<RunViewsWithCacheCheckResponse> => {
      cacheCheckCalls.push(params);
      return {
        success: true,
        results: params.map((p, idx) => ({
          viewIndex: idx,
          status: 'stale' as const,
          results: [{ ID: `cached-row-for-${p.params.EntityName}`, Name: p.params.EntityName }],
          maxUpdatedAt: '2026-12-04T00:00:00Z',
          rowCount: 1,
        })),
      };
    },
  };

  return {
    provider: provider as unknown as DatabaseProviderBase,
    runViewsCalls,
    cacheCheckCalls,
  };
}

function makeContext(provider: DatabaseProviderBase): AppContext {
  const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
  return { providers: [{ type: 'Read-Only', provider }], userPayload } as unknown as AppContext;
}

function makeCacheCheckItem(params: Partial<RunDynamicViewInput>): RunViewWithCacheCheckInput {
  const dynamic = Object.assign(new RunDynamicViewInput(), params);
  return Object.assign(new RunViewWithCacheCheckInput(), { params: dynamic });
}

describe('RunViewResolver.RunViews — per-item error isolation in coalesced batches', () => {
  it('isolates a base-table ExtraFilter rejection so valid sibling views still execute and return rows', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();
    const input = [
      { EntityName: 'MJ: Users', ExtraFilter: `Name = 'Ada'` },
      { EntityName: 'MJ: Roles', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User] WHERE Name = 'Ada')` },
      { EntityName: 'MJ: User Views', ExtraFilter: `Name = 'Default'` },
    ] as Parameters<RunViewResolver['RunViews']>[0];

    const results = await new RunViewResolver().RunViews(
      input,
      makeContext(provider),
      undefined as unknown as PubSubEngine,
    );

    expect(results).toHaveLength(3);
    expect(results[0].Success).toBe(true);
    expect(results[0].Results).toHaveLength(1);
    expect(JSON.parse(results[0].Results[0].Data)).toMatchObject({ ID: 'row-for-MJ: Users' });

    expect(results[1].Success).toBe(false);
    expect(results[1].Results).toEqual([]);
    expect(results[1].ErrorMessage).toMatch(/Invalid ExtraFilter: subquery must use an entity base view, not '__mj\.User'/);

    expect(results[2].Success).toBe(true);
    expect(results[2].Results).toHaveLength(1);
    expect(JSON.parse(results[2].Results[0].Data)).toMatchObject({ ID: 'row-for-MJ: User Views' });

    // The rejected query must never reach the database provider.
    expect(runViewsCalls).toHaveLength(1);
    expect(runViewsCalls[0].map((p) => p.EntityName)).toEqual(['MJ: Users', 'MJ: User Views']);
  });

  it('isolates an unknown entity in RunViewsGeneric without failing valid sibling views', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();
    const input = [
      { EntityName: 'Does Not Exist' },
      { EntityName: 'MJ: Roles' },
    ] as Parameters<RunViewResolver['RunViews']>[0];

    const results = await new RunViewResolver().RunViews(
      input,
      makeContext(provider),
      undefined as unknown as PubSubEngine,
    );

    expect(results).toHaveLength(2);
    expect(results[0].Success).toBe(false);
    expect(results[0].ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
    expect(results[0].Results).toEqual([]);

    expect(results[1].Success).toBe(true);
    expect(results[1].Results).toHaveLength(1);
    expect(JSON.parse(results[1].Results[0].Data)).toMatchObject({ ID: 'row-for-MJ: Roles' });

    expect(runViewsCalls).toHaveLength(1);
    expect(runViewsCalls[0].map((p) => p.EntityName)).toEqual(['MJ: Roles']);
  });

  it('skips the provider completely when every item in the batch fails screening and preserves per-item errors', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();
    const input = [
      { EntityName: 'MJ: Users', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User])` },
      { EntityName: 'MJ: Roles', OrderBy: `[Name] ; SELECT 1` },
    ] as Parameters<RunViewResolver['RunViews']>[0];

    const results = await new RunViewResolver().RunViews(
      input,
      makeContext(provider),
      undefined as unknown as PubSubEngine,
    );

    expect(runViewsCalls).toHaveLength(0);
    expect(results).toHaveLength(2);
    expect(results[0].Success).toBe(false);
    expect(results[0].ErrorMessage).toMatch(/subquery must use an entity base view/);
    expect(results[1].Success).toBe(false);
    expect(results[1].ErrorMessage).toMatch(/Invalid OrderBy: multiple statements/);
  });
  it('filters encrypted fields against params[origIndex] (not params[j]) when an earlier item fails', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();
    const filteredEntities: string[] = [];

    class RecordingEncryptedFilterResolver extends RunViewResolver {
      protected override async ArrayFilterEncryptedFieldsForAPI(
        entityName: string,
        _records: Record<string, unknown>[],
        _contextUser: UserInfo,
        _provider?: IMetadataProvider,
      ): Promise<void> {
        filteredEntities.push(entityName);
      }
    }

    const input = [
      { EntityName: 'MJ: Users', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User])` },
      { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'` },
    ] as Parameters<RunViewResolver['RunViews']>[0];

    const results = await new RecordingEncryptedFilterResolver().RunViews(
      input,
      makeContext(provider),
      undefined as unknown as PubSubEngine,
    );

    expect(results).toHaveLength(2);
    expect(results[0].Success).toBe(false);
    expect(results[1].Success).toBe(true);
    expect(runViewsCalls).toHaveLength(1);
    // Must filter against index 1's entity ('MJ: Roles'), not index 0's rejected entity ('MJ: Users').
    expect(filteredEntities).toEqual(['MJ: Roles']);
  });

  it('rethrows FieldSecurityError instead of swallowing it into a per-item error slot', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();

    class FieldSecurityDenyingResolver extends RunViewResolver {
      protected override screenClientViewClauses(): void {
        throw new FieldSecurityError('MJ: Users', ['Secret']);
      }
    }

    const input = [
      { EntityName: 'MJ: Users', ExtraFilter: `Name = 'Ada'` },
      { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'` },
    ] as Parameters<RunViewResolver['RunViews']>[0];

    await expect(
      new FieldSecurityDenyingResolver().RunViews(
        input,
        makeContext(provider),
        undefined as unknown as PubSubEngine,
      ),
    ).rejects.toThrow(FieldSecurityError);
    expect(runViewsCalls).toHaveLength(0);
  });
});

describe('RunViewResolver.RunViewsSystemUser — positional slot preservation on per-item errors', () => {
  it('preserves slot order when an unknown entity precedes a valid entity', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();
    const input = [
      { EntityName: 'Does Not Exist' },
      { EntityName: 'MJ: Roles' },
    ] as Parameters<RunViewResolver['RunViewsSystemUser']>[0];

    const results = await new RunViewResolver().RunViewsSystemUser(
      input,
      makeContext(provider),
      undefined as unknown as PubSubEngine,
    );

    expect(results).toHaveLength(2);
    expect(results[0].Success).toBe(false);
    expect(results[0].Results).toEqual([]);
    expect(results[0].ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);

    expect(results[1].Success).toBe(true);
    expect(results[1].Results).toHaveLength(1);
    expect(JSON.parse(results[1].Results[0].Data)).toMatchObject({ ID: 'row-for-MJ: Roles' });

    expect(runViewsCalls).toHaveLength(1);
    expect(runViewsCalls[0].map((p) => p.EntityName)).toEqual(['MJ: Roles']);
  });

  it('preserves slot order when a clause-screen failure precedes a valid entity', async () => {
    const { provider, runViewsCalls } = makeFakeProvider();
    const input = [
      { EntityName: 'MJ: Users', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User])` },
      { EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'` },
    ] as Parameters<RunViewResolver['RunViewsSystemUser']>[0];

    const results = await new RunViewResolver().RunViewsSystemUser(
      input,
      makeContext(provider),
      undefined as unknown as PubSubEngine,
    );

    expect(results).toHaveLength(2);
    expect(results[0].Success).toBe(false);
    expect(results[0].Results).toEqual([]);
    expect(results[0].ErrorMessage).toMatch(/subquery must use an entity base view/);

    expect(results[1].Success).toBe(true);
    expect(results[1].Results).toHaveLength(1);
    expect(JSON.parse(results[1].Results[0].Data)).toMatchObject({ ID: 'row-for-MJ: Roles' });

    expect(runViewsCalls).toHaveLength(1);
    expect(runViewsCalls[0].map((p) => p.EntityName)).toEqual(['MJ: Roles']);
  });
});

describe('RunViewResolver.RunViewsWithCacheCheck — per-item error isolation in coalesced batches', () => {
  it('isolates invalid items to status error and remaps valid viewIndex slots back to caller positions', async () => {
    const { provider, cacheCheckCalls } = makeFakeProvider();
    const input = [
      makeCacheCheckItem({ EntityName: 'MJ: Users', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User])` }),
      makeCacheCheckItem({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'` }),
      makeCacheCheckItem({ EntityName: 'MJ: User Views', OrderBy: `[Name] ; SELECT 1` }),
    ];

    const response = await new RunViewResolver().RunViewsWithCacheCheck(input, makeContext(provider));

    expect(response.success).toBe(true);
    expect(cacheCheckCalls).toHaveLength(1);
    expect(cacheCheckCalls[0].map((c) => c.params.EntityName)).toEqual(['MJ: Roles']);

    expect(response.results).toHaveLength(3);
    expect(response.results[0]).toMatchObject({
      viewIndex: 0,
      status: 'error',
    });
    expect(response.results[0].errorMessage).toMatch(/subquery must use an entity base view/);

    expect(response.results[1]).toMatchObject({
      viewIndex: 1,
      status: 'stale',
    });
    expect(response.results[1].Results).toHaveLength(1);
    expect(JSON.parse(response.results[1].Results![0].Data)).toMatchObject({ ID: 'cached-row-for-MJ: Roles' });

    expect(response.results[2]).toMatchObject({
      viewIndex: 2,
      status: 'error',
    });
    expect(response.results[2].errorMessage).toMatch(/Invalid OrderBy: multiple statements/);
  });

  it('preserves each item error without calling the provider when every item in the batch fails screening', async () => {
    const { provider, cacheCheckCalls } = makeFakeProvider();
    const input = [
      makeCacheCheckItem({ EntityName: 'MJ: Users', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User])` }),
      makeCacheCheckItem({ EntityName: 'MJ: Roles', OrderBy: `[Name] ; SELECT 1` }),
    ];

    const response = await new RunViewResolver().RunViewsWithCacheCheck(input, makeContext(provider));

    expect(cacheCheckCalls).toHaveLength(0);
    expect(response.success).toBe(true);
    expect(response.results).toHaveLength(2);
    expect(response.results[0]).toMatchObject({ viewIndex: 0, status: 'error' });
    expect(response.results[0].errorMessage).toMatch(/subquery must use an entity base view/);
    expect(response.results[1]).toMatchObject({ viewIndex: 1, status: 'error' });
    expect(response.results[1].errorMessage).toMatch(/Invalid OrderBy: multiple statements/);
  });

  it('screens Aggregates expressions in RunViewsWithCacheCheck and isolates unsafe ones per slot', async () => {
    const { provider, cacheCheckCalls } = makeFakeProvider();
    const input = [
      makeCacheCheckItem({
        EntityName: 'MJ: Users',
        Aggregates: [{ expression: `(SELECT COUNT(*) FROM [__mj].[User])`, alias: 'leak' }],
      }),
      makeCacheCheckItem({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'` }),
    ];

    const response = await new RunViewResolver().RunViewsWithCacheCheck(input, makeContext(provider));

    expect(response.success).toBe(true);
    expect(cacheCheckCalls).toHaveLength(1);
    expect(cacheCheckCalls[0].map((c) => c.params.EntityName)).toEqual(['MJ: Roles']);
    expect(response.results).toHaveLength(2);
    expect(response.results[0]).toMatchObject({ viewIndex: 0, status: 'error' });
    expect(response.results[0].errorMessage).toMatch(/Invalid Aggregate: subquery must use an entity base view/);
    expect(response.results[1]).toMatchObject({ viewIndex: 1, status: 'stale' });
  });

  it('remaps columnar viewIndex back to caller slot when an earlier cache-check item fails', async () => {
    const { provider, cacheCheckCalls } = makeFakeProvider();
    const input = [
      makeCacheCheckItem({ EntityName: 'MJ: Users', ExtraFilter: `ID IN (SELECT ID FROM [__mj].[User])` }),
      makeCacheCheckItem({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'`, WireFormat: 'columnar' }),
    ];

    const response = await new RunViewResolver().RunViewsWithCacheCheck(input, makeContext(provider));

    expect(response.success).toBe(true);
    expect(cacheCheckCalls).toHaveLength(1);
    expect(response.results).toHaveLength(2);
    expect(response.results[0]).toMatchObject({ viewIndex: 0, status: 'error' });
    expect(response.results[1]).toMatchObject({ viewIndex: 1, status: 'stale' });
    expect(response.results[1].Columns).toBeDefined();
    expect(response.results[1].RowsJSON).toBeDefined();
  });

  it('rethrows FieldSecurityError instead of swallowing it into a per-item error slot', async () => {
    const { provider, cacheCheckCalls } = makeFakeProvider();

    class FieldSecurityDenyingResolver extends RunViewResolver {
      protected override screenClientViewClauses(): void {
        throw new FieldSecurityError('MJ: Users', ['Secret']);
      }
    }

    const input = [
      makeCacheCheckItem({ EntityName: 'MJ: Users', ExtraFilter: `Name = 'Ada'` }),
      makeCacheCheckItem({ EntityName: 'MJ: Roles', ExtraFilter: `Name = 'Admin'` }),
    ];

    await expect(
      new FieldSecurityDenyingResolver().RunViewsWithCacheCheck(input, makeContext(provider)),
    ).rejects.toThrow(FieldSecurityError);
    expect(cacheCheckCalls).toHaveLength(0);
  });
});
