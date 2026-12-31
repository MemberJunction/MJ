// ResolverBase transitively pulls in type-graphql decorators, which need Reflect.metadata at import time.
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

const logError = vi.hoisted(() => vi.fn());
vi.mock('@memberjunction/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@memberjunction/core')>()),
  LogError: logError,
}));

import { FieldSecurityError, MarkClientSafeRefusal } from '@memberjunction/core';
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
  Results: [{ detail: PROVIDER_DETAIL }],
  RowCount: 0,
  TotalRowCount: 0,
  ExecutionTime: 1,
  UserViewRunID: '',
  ErrorMessage: PROVIDER_DETAIL,
};

type FailureMode = 'returned' | 'thrown';

function makeProvider(mode: FailureMode): DatabaseProviderBase {
  const fail = <T>(value: T): T => {
    if (mode === 'thrown') throw new Error(PROVIDER_DETAIL);
    return value;
  };
  const provider = {
    Entities: [ENTITY],
    EntityByName: (name: string) => (name.toLowerCase() === 'items' ? ENTITY : undefined),
    RunView: async () => fail({ ...FAILED }),
    RunViews: async (params: unknown[]) => fail(params.map(() => ({ ...FAILED }))),
    RunViewsWithCacheCheck: async () => fail({
      success: true,
      results: [{ viewIndex: 0, status: 'error' as const, errorMessage: PROVIDER_DETAIL }],
    }),
  };
  return provider as unknown as DatabaseProviderBase;
}

function makeContext(mode: FailureMode): AppContext {
  const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
  return { providers: [{ type: 'Read-Only', provider: makeProvider(mode) }], userPayload } as unknown as AppContext;
}

function expectDetailLoggedOnly(output: unknown, clientMessage: string | undefined | null): void {
  expect(clientMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
  expect(JSON.stringify(output)).not.toContain(PROVIDER_DETAIL);
  expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
}

describe.each<FailureMode>(['returned', 'thrown'])('RunViewResolver — failed view query message (%s by the provider)', (mode) => {
  beforeEach(() => logError.mockClear());

  it('RunDynamicView returns the fixed message and logs the provider message', async () => {
    const result = await new RunViewResolver().RunDynamicView(
      { EntityName: 'Items', ExtraFilter: `ID = 'a'` } as never,
      makeContext(mode),
      undefined as unknown as PubSubEngine,
    );
    expect(result.Success).toBe(false);
    expectDetailLoggedOnly(result, result.ErrorMessage);
  });

  it('RunViews returns the fixed message and logs the provider message', async () => {
    const results = await new RunViewResolver().RunViews(
      [{ EntityName: 'Items', ExtraFilter: `ID = 'a'` }] as never,
      makeContext(mode),
      undefined as unknown as PubSubEngine,
    );
    expect(results[0].Success).toBe(false);
    expectDetailLoggedOnly(results, results[0].ErrorMessage);
  });

  it('RunViewsWithCacheCheck returns the fixed message and logs the provider message', async () => {
    const output = await new RunViewResolver().RunViewsWithCacheCheck(
      [{ params: { EntityName: 'Items', ExtraFilter: `ID = 'a'` } }] as never,
      makeContext(mode),
    );
    const message = mode === 'returned' ? output.results[0].errorMessage : output.errorMessage;
    expectDetailLoggedOnly(output, message);
  });
});

describe('RunViewResolver — a field-security refusal keeps its own message', () => {
  const REFUSAL = new FieldSecurityError('Secret', 'Items').message;

  function refusingContext(): AppContext {
    const provider = {
      Entities: [ENTITY],
      EntityByName: (name: string) => (name.toLowerCase() === 'items' ? ENTITY : undefined),
      RunView: async () => { throw new FieldSecurityError('Secret', 'Items'); },
      RunViews: async (params: unknown[]) => params.map(() => MarkClientSafeRefusal<RunViewResult>({ ...FAILED, ErrorMessage: REFUSAL })),
      RunViewsWithCacheCheck: async () => ({
        success: true,
        results: [MarkClientSafeRefusal({ viewIndex: 0, status: 'error' as const, errorMessage: REFUSAL })],
      }),
    };
    const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
    return { providers: [{ type: 'Read-Only', provider }], userPayload } as unknown as AppContext;
  }

  it('RunDynamicView does not replace a thrown refusal', async () => {
    await expect(new RunViewResolver().RunDynamicView(
      { EntityName: 'Items', ExtraFilter: `Secret = 'a'` } as never,
      refusingContext(),
      undefined as unknown as PubSubEngine,
    )).rejects.toThrow(REFUSAL);
  });

  it('RunViews returns a returned refusal unchanged', async () => {
    const results = await new RunViewResolver().RunViews(
      [{ EntityName: 'Items', ExtraFilter: `Secret = 'a'` }] as never,
      refusingContext(),
      undefined as unknown as PubSubEngine,
    );
    expect(results[0].ErrorMessage).toBe(REFUSAL);
  });

  it('RunViewsWithCacheCheck returns a returned refusal unchanged', async () => {
    const output = await new RunViewResolver().RunViewsWithCacheCheck(
      [{ params: { EntityName: 'Items', ExtraFilter: `Secret = 'a'` } }] as never,
      refusingContext(),
    );
    expect(output.results[0].errorMessage).toBe(REFUSAL);
  });
});

describe('RunViewResolver — a read-permission refusal keeps its own message', () => {
  // The entity data grid shows "Access denied" (and no Retry) when the message reads like this.
  const DENIED = 'User tester@example.com does not have read permissions on Items';

  function denyingContext(): AppContext {
    const provider = {
      Entities: [ENTITY],
      EntityByName: (name: string) => (name.toLowerCase() === 'items' ? ENTITY : undefined),
      RunView: async () => MarkClientSafeRefusal<RunViewResult>({ ...FAILED, ErrorMessage: DENIED }),
      RunViews: async (params: unknown[]) => params.map(() => MarkClientSafeRefusal<RunViewResult>({ ...FAILED, ErrorMessage: DENIED })),
      RunViewsWithCacheCheck: async () => ({
        success: true,
        results: [MarkClientSafeRefusal({ viewIndex: 0, status: 'error' as const, errorMessage: DENIED })],
      }),
    };
    const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
    return { providers: [{ type: 'Read-Only', provider }], userPayload } as unknown as AppContext;
  }

  it('RunViews returns the permission message the grid recognises', async () => {
    const results = await new RunViewResolver().RunViews(
      [{ EntityName: 'Items' }] as never,
      denyingContext(),
      undefined as unknown as PubSubEngine,
    );
    expect(results[0].ErrorMessage).toBe(DENIED);
  });

  it('RunViewsWithCacheCheck returns the permission message the grid recognises', async () => {
    const output = await new RunViewResolver().RunViewsWithCacheCheck(
      [{ params: { EntityName: 'Items' } }] as never,
      denyingContext(),
    );
    expect(output.results[0].errorMessage).toBe(DENIED);
  });
});

describe('RunViewResolver — RunViewsWithCacheCheck batch-level failure', () => {
  beforeEach(() => logError.mockClear());

  it('replaces a returned top-level error message and logs it', async () => {
    const provider = {
      Entities: [ENTITY],
      EntityByName: (name: string) => (name.toLowerCase() === 'items' ? ENTITY : undefined),
      RunViewsWithCacheCheck: async () => ({ success: false, results: [], errorMessage: PROVIDER_DETAIL }),
    };
    const userPayload = { email: USER.Email, userRecord: USER } as UserPayload;
    const context = { providers: [{ type: 'Read-Only', provider }], userPayload } as unknown as AppContext;

    const output = await new RunViewResolver().RunViewsWithCacheCheck([{ params: { EntityName: 'Items' } }] as never, context);

    expectDetailLoggedOnly(output, output.errorMessage);
  });
});
