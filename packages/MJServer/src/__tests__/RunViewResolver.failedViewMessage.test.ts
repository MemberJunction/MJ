// ResolverBase transitively pulls in type-graphql decorators, which need Reflect.metadata at import time.
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

const logError = vi.hoisted(() => vi.fn());
vi.mock('@memberjunction/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memberjunction/core')>()),
  LogError: logError,
}));

import type { DatabaseProviderBase, EntityInfo, RunViewResult, UserInfo } from '@memberjunction/core';
import { RunViewResolver } from '../generic/RunViewResolver.js';
import { VIEW_QUERY_FAILED_MESSAGE } from '../generic/viewQueryFailure.js';
import type { AppContext, UserPayload } from '../types.js';

/**
 * A view query that fails in the provider reaches the client with a fixed message;
 * the provider's own message is written to the server log.
 */

const USER = { ID: 'user-1', Email: 'tester@example.com', Name: 'Tester' } as UserInfo;
const PROVIDER_DETAIL = 'provider detail 7f3a';

const ENTITY = {
  ID: 'E-ITEMS',
  Name: 'Items',
  SchemaName: 'dbo',
  BaseView: 'vwItems',
  BaseTable: 'Item',
  Fields: [{ Name: 'ID', CodeName: 'ID', NeedsQuotes: true }],
  EncryptedFields: [],
  PrimaryKeys: [{ Name: 'ID' }],
  GetUserPermisions: () => ({ CanRead: true }),
  GetEffectiveRowFilterWhereClause: () => '',
  GetDeniedReadFields: () => new Set<string>(),
} as unknown as EntityInfo;

const FAILED: RunViewResult = {
  Success: false,
  Results: [],
  RowCount: 0,
  TotalRowCount: 0,
  ExecutionTime: 1,
  UserViewRunID: '',
  ErrorMessage: PROVIDER_DETAIL,
};

function makeProvider(): DatabaseProviderBase {
  const provider = {
    Entities: [ENTITY],
    EntityByName: (name: string) => (name.toLowerCase() === 'items' ? ENTITY : undefined),
    RunView: async () => ({ ...FAILED }),
    RunViews: async (params: unknown[]) => params.map(() => ({ ...FAILED })),
    RunViewsWithCacheCheck: async () => ({
      success: true,
      results: [{ viewIndex: 0, status: 'error' as const, errorMessage: PROVIDER_DETAIL }],
    }),
  };
  return provider as unknown as DatabaseProviderBase;
}

function makeContext(): AppContext {
  const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
  return { providers: [{ type: 'Read-Only', provider: makeProvider() }], userPayload } as unknown as AppContext;
}

function expectDetailLoggedOnly(clientMessage: string | undefined | null): void {
  expect(clientMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
  expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
}

describe('RunViewResolver — failed view query message', () => {
  beforeEach(() => logError.mockClear());

  it('RunDynamicView does not return the provider message and logs it', async () => {
    const result = await new RunViewResolver().RunDynamicView(
      { EntityName: 'Items', ExtraFilter: `ID = 'a'` } as never,
      makeContext(),
      undefined as unknown as PubSubEngine,
    );
    expect(result.Success).toBe(false);
    expect(JSON.stringify(result)).not.toContain(PROVIDER_DETAIL);
    expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
  });

  it('RunViews does not return the provider message and logs it', async () => {
    const results = await new RunViewResolver().RunViews(
      [{ EntityName: 'Items', ExtraFilter: `ID = 'a'` }] as never,
      makeContext(),
      undefined as unknown as PubSubEngine,
    );
    expect(results[0].Success).toBe(false);
    expect(JSON.stringify(results)).not.toContain(PROVIDER_DETAIL);
    expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
  });

  it('RunViewsWithCacheCheck returns the fixed message and logs the provider message', async () => {
    const output = await new RunViewResolver().RunViewsWithCacheCheck(
      [{ params: { EntityName: 'Items', ExtraFilter: `ID = 'a'` } }] as never,
      makeContext(),
    );
    expect(output.results[0].status).toBe('error');
    expectDetailLoggedOnly(output.results[0].errorMessage);
  });
});
