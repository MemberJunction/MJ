// type-graphql decorators on the resolver class need the reflect-metadata polyfill.
import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { MockInstance } from 'vitest';
import { SQLExpressionValidator } from '@memberjunction/global';

const { executedSQL, executedCalls, mockSystemUser, mockGetReadOnlyProvider } = vi.hoisted(() => ({
  executedSQL: [] as string[],
  executedCalls: [] as Array<{ text: string; user: unknown }>,
  mockSystemUser: { ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762', Name: 'System', Email: 'system@memberjunction.org' },
  mockGetReadOnlyProvider: vi.fn<() => unknown>(() => null),
}));

// GetData's server bootstrap, provider, auth and driver imports are replaced so the resolver runs
// offline. The fake driver records every text it is asked to run.
vi.mock('../../index.js', () => ({ GetDbType: () => 'sqlserver' }));
vi.mock('@memberjunction/generic-database-provider', () => ({
  QueryCompositionEngine: class {
    HasCompositionTokens(): boolean {
      return false;
    }
  },
}));
vi.mock('../../util.js', () => ({
  GetReadOnlyDataSource: () => ({}),
  GetReadOnlyProvider: () => mockGetReadOnlyProvider(),
}));
vi.mock('../../auth/index.js', () => ({ GetSystemUser: async () => mockSystemUser }));
vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
  SQLServerDataProvider: {
    ExecuteSQLWithPool: async (_pool: unknown, text: string, _params?: unknown, contextUser?: unknown): Promise<Array<Record<string, unknown>>> => {
      executedSQL.push(text);
      executedCalls.push({ text, user: contextUser });
      return [];
    },
  },
}));

import { GetDataResolver, GetDataInputType, GetDataOutputType, RegisterAccessToken } from '../GetDataResolver.js';
import type { AppContext } from '../../types.js';

const CONTEXT = { dataSources: [] } as unknown as AppContext;

let tokenSeq = 0;

/** Calls GetData with a fresh valid token. */
async function runGetData(queries: string[]): Promise<GetDataOutputType> {
  const token = `getdata-validation-${Date.now()}-${++tokenSeq}`;
  RegisterAccessToken(token, 60_000);
  const input = Object.assign(new GetDataInputType(), { Token: token, Queries: queries });
  return new GetDataResolver().GetData(input, CONTEXT);
}

/** The text of every call to the validator's `validate` method. */
function validatedTexts(spy: MockInstance<SQLExpressionValidator['validate']>): string[] {
  return spy.mock.calls.map(([text]) => text);
}

describe('GetData runs exactly the SQL it validated', () => {
  beforeEach(() => {
    executedSQL.length = 0;
    executedCalls.length = 0;
    mockGetReadOnlyProvider.mockReset();
    mockGetReadOnlyProvider.mockReturnValue(null);
  });

  it('validates and runs the same text when the query contains backslash sequences, and executes as systemUser', async () => {
    const query = String.raw`SELECT Name FROM __mj.vwFiles WHERE Path = 'C:\new\temp'`;
    const validateSpy = vi.spyOn(SQLExpressionValidator.Instance, 'validate');

    const output = await runGetData([query]);

    expect(output.ErrorMessages).toEqual([null]);
    expect(executedSQL).toEqual(validatedTexts(validateSpy));
    expect(executedSQL).toEqual([query]);
    expect(executedCalls).toEqual([{ text: query, user: mockSystemUser }]);
    expect(validateSpy).toHaveBeenCalledWith(query, { context: 'full_query', Dialect: 'sqlserver' });
  });

  it('passes systemUser explicitly to read-only provider ExecuteSQL when GetReadOnlyProvider is available', async () => {
    const roExecuteSQL = vi.fn(async () => [{ One: 1 }]);
    mockGetReadOnlyProvider.mockReturnValue({ ExecuteSQL: roExecuteSQL });

    const token = `getdata-ro-user-${Date.now()}-${++tokenSeq}`;
    RegisterAccessToken(token, 60_000);
    const input = Object.assign(new GetDataInputType(), { Token: token, Queries: ['SELECT 1 AS One'] });
    const output = await new GetDataResolver().GetData(input, { providers: [{}], dataSources: [] } as unknown as AppContext);

    expect(output.Success).toBe(true);
    expect(roExecuteSQL).toHaveBeenCalledTimes(1);
    expect(roExecuteSQL).toHaveBeenCalledWith(
      'SELECT 1 AS One',
      undefined,
      { description: 'GetDataResolver.GetData' },
      mockSystemUser
    );
  });

  it('runs the trimmed text that the validator reads', async () => {
    const validateSpy = vi.spyOn(SQLExpressionValidator.Instance, 'validate');

    const output = await runGetData(['\n  SELECT 1 AS One  \n']);

    expect(output.ErrorMessages).toEqual([null]);
    expect(executedSQL).toEqual(['SELECT 1 AS One']);
    expect(validatedTexts(validateSpy)).toEqual(executedSQL);
  });

  it('refuses a query whose text, as written, does not open with SELECT or WITH', async () => {
    const output = await runGetData(["-- note\\n SELECT 1\nPRINT 'hello'"]);

    expect(executedSQL).toEqual([]);
    expect(output.Success).toBe(false);
    expect(output.ErrorMessages[0]).toMatch(/must start with SELECT or WITH/);
  });

  it('does not run a refused query and still runs the others', async () => {
    const output = await runGetData(['SELECT 1; SELECT 2', 'SELECT 1 AS One']);

    expect(executedSQL).toEqual(['SELECT 1 AS One']);
    expect(output.ErrorMessages[0]).toMatch(/Semicolons are not allowed/);
    expect(output.ErrorMessages[1]).toBeNull();
  });
});
