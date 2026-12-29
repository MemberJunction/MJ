/**
 * How `ExecuteSQL` binds parameters on SQL Server, and why MJ's own parameterized SQL passes them by name.
 *
 * The legacy array form (`ExecuteSQL(sql, [a, b])`) binds `@p0..@pN` and rewrites every `?` in the
 * statement text into the next `@pN`: inside string literals, quoted identifiers and comments too.
 * That form stays for callers outside MJ. MJ's materialized reads pass their values as named
 * parameter objects instead, so the statement text reaches the server unchanged.
 *
 * Only the mssql module is mocked; the provider's binding is real.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());

import sql from 'mssql';
import { EntityInfo, type BaseEntity } from '@memberjunction/core';
import { GenericDatabaseProvider, NamedQueryParameter, TypedQueryParameter } from '@memberjunction/generic-database-provider';
import { GetDialect } from '@memberjunction/sql-dialect';
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { mssqlState, MockConnectionPool } from './helpers/mock-mssql';

/** Structural view of the provider's private surface the harness needs to seed. */
interface ProviderPrivateSurface {
  _pool: MockConnectionPool;
  _datetimeOffsetTestComplete: boolean;
  _needsDatetimeOffsetAdjustment: boolean;
}

class BindingTestProvider extends SQLServerDataProvider {
  public ProjectMessage(message: string) {
    const info = new EntityInfo({
      Name: 'MJ: Conversation Details',
      Fields: [
        { Name: 'Role', Type: 'nvarchar', Length: 100, Status: 'Active' },
        { Name: 'Message', Type: 'nvarchar', Length: -1, Status: 'Active' },
      ],
    }, this);
    const entity = { EntityInfo: info, Get: (name: string) => name === 'Role' ? 'User' : message } as BaseEntity;
    return this.BuildRLSSyntheticRowProjectionsParameterized(entity, info);
  }
}

function makeProvider(): BindingTestProvider {
  const provider = new BindingTestProvider();
  const surface = provider as unknown as ProviderPrivateSurface;
  surface._pool = new MockConnectionPool();
  surface._datetimeOffsetTestComplete = true;
  surface._needsDatetimeOffsetAdjustment = false;
  return provider;
}

/** A materialized read over a snapshot whose column name carries a `?`, built without column types. */
function untypedReadOverQuestionMarkColumn(): { sql: string; parameters: unknown[] } {
  const plan = GenericDatabaseProvider.buildMaterializedReadQuery({
    outputColumns: ['ID', 'Ready?'],
    schemaName: '__mj',
    viewName: 'materialized_vwT',
    spec: [{ column: 'Status', operator: '=', paramName: 's', kind: 'scalar' }],
    paramValues: { s: 'Open' },
    paramTypes: { s: 'string' },
    dialect: GetDialect('sqlserver'),
  });
  expect(plan).not.toBeNull();
  return plan!;
}

describe('SQLServerDataProvider.ExecuteSQL parameter binding', () => {
  beforeEach(() => {
    mssqlState.Reset();
  });

  it('legacy array form: binds @p0.. and rewrites every `?`, a `?` inside a string literal included', async () => {
    await makeProvider().ExecuteSQL("SELECT 'Why?' AS Q WHERE Name = ?", ['Ann']);

    expect(mssqlState.Queries[0].sql).toBe("SELECT 'Why@p0' AS Q WHERE Name = @p1");
    expect(mssqlState.Queries[0].inputs).toEqual([{ name: 'p0', value: 'Ann' }]);
  });

  it('object form: binds each key by name and leaves the statement text alone', async () => {
    await makeProvider().ExecuteSQL("SELECT 'Why?' AS Q WHERE Name = @name", { name: 'Ann' });

    expect(mssqlState.Queries[0].sql).toBe("SELECT 'Why?' AS Q WHERE Name = @name");
    expect(mssqlState.Queries[0].inputs).toEqual([{ name: 'name', value: 'Ann' }]);
  });

  it('named parameter objects: bound by name, the statement text unchanged', async () => {
    await makeProvider().ExecuteSQL("SELECT 'Why?' AS Q WHERE Name = @p0", [new NamedQueryParameter('p0', 'Ann')]);

    expect(mssqlState.Queries[0].sql).toBe("SELECT 'Why?' AS Q WHERE Name = @p0");
    expect(mssqlState.Queries[0].inputs).toEqual([{ name: 'p0', value: 'Ann' }]);
  });

  it('declares only typed Unicode MAX inputs in a mixed synthetic row, even for empty and long values', async () => {
    const provider = makeProvider();
    for (const message of ['', '🦊', '界'.repeat(4000), '界'.repeat(4001), '🦊'.repeat(8000)]) {
      const { projections, parameters } = provider.ProjectMessage(message);
      await provider.ExecuteSQL(`SELECT ${projections}`, parameters);
      const executed = mssqlState.Queries.at(-1)!;
      expect(executed.sql).toBe('SELECT CAST(@p0 AS NVARCHAR(50)) AS [Role], CAST(@p1 AS NVARCHAR(MAX)) AS [Message]');
      expect(executed.inputs).toEqual([
        { name: 'p0', value: 'User' },
        { name: 'p1', type: sql.NVarChar(sql.MAX), value: message },
      ]);
    }
  });

  it('a materialized read without column types reaches the server with its `?`-bearing column name intact', async () => {
    const plan = untypedReadOverQuestionMarkColumn();
    await makeProvider().ExecuteSQL(plan.sql, plan.parameters);

    expect(mssqlState.Queries[0].sql).toBe(plan.sql);
    expect(mssqlState.Queries[0].sql).toContain('[Ready?]');
    expect(mssqlState.Queries[0].inputs).toEqual([{ name: 'p0', value: 'Open' }]);
  });

  it('a typed materialized read binds declared named parameters and leaves the text alone', async () => {
    const plan = GenericDatabaseProvider.buildMaterializedReadQuery({
      outputColumns: ['ID', 'Ready?'],
      schemaName: '__mj',
      viewName: 'materialized_vwT',
      spec: [{ column: 'Status', operator: '=', paramName: 's', kind: 'scalar' }],
      paramValues: { s: 'Open' },
      paramTypes: { s: 'string' },
      dialect: GetDialect('sqlserver'),
      columnTypes: { Status: 'varchar(20)' },
    });
    expect(plan!.parameters).toEqual([new TypedQueryParameter('mj_p0', 'varchar(20)', 'Open')]);
    await makeProvider().ExecuteSQL(plan!.sql, plan!.parameters);

    expect(mssqlState.Queries[0].sql).toBe(plan!.sql);
    expect(mssqlState.Queries[0].inputs.map((i) => [i.name, i.value])).toEqual([['mj_p0', 'Open']]);
  });

  it('ExecuteSQLBatch with NamedQueryParameter[][]: deduplicates shared @p0 across batched statements without rewriting `?`', async () => {
    const sharedParams = [new NamedQueryParameter('p0', 'Active'), new NamedQueryParameter('p1', 1)];
    await makeProvider().ExecuteSQLBatch(
      [
        "SELECT 'Why?' AS Q, * FROM [__mj].[vwUsers] WHERE Status = @p0 AND IsActive = @p1",
        "SELECT COUNT(*) AS TotalRowCount FROM [__mj].[vwUsers] WHERE Status = @p0 AND IsActive = @p1",
        "SELECT COUNT(ID) AS Agg0 FROM [__mj].[vwUsers] WHERE Status = @p0 AND IsActive = @p1",
      ],
      [sharedParams, sharedParams, sharedParams],
    );

    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].sql).toContain("SELECT 'Why?' AS Q");
    expect(mssqlState.Queries[0].inputs).toEqual([
      { name: 'p0', value: 'Active' },
      { name: 'p1', value: 1 },
    ]);
  });

  it('ExecuteSQLBatch with NamedQueryParameter[][]: scopes colliding parameter names with different values without touching string literals or comments', async () => {
    await makeProvider().ExecuteSQLBatch(
      [
        "SELECT * FROM [__mj].[vwUsers] WHERE Status = @p0",
        "SELECT 'user@p0.com' AS Email, [@p0] FROM [__mj].[vwUsers] WHERE Status = @p0 AND Other = @p0_extra -- keep @p0 in comment",
      ],
      [
        [new NamedQueryParameter('p0', 'Active')],
        [new NamedQueryParameter('p0', 'Pending'), new NamedQueryParameter('p0_extra', 42)],
      ],
    );

    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].sql).toBe(
      "SELECT * FROM [__mj].[vwUsers] WHERE Status = @p0;\n" +
      "SELECT 'user@p0.com' AS Email, [@p0] FROM [__mj].[vwUsers] WHERE Status = @q1_p0 AND Other = @p0_extra -- keep @p0 in comment",
    );
    expect(mssqlState.Queries[0].inputs).toEqual([
      { name: 'p0', value: 'Active' },
      { name: 'q1_p0', value: 'Pending' },
      { name: 'p0_extra', value: 42 },
    ]);
  });

  it('ExecuteSQLBatch with TypedQueryParameter[][]: scopes colliding parameter names with different values while preserving SQL types', async () => {
    await makeProvider().ExecuteSQLBatch(
      [
        "SELECT [ID] FROM [__mj].[materialized_vwT] WHERE [Status] = @mj_p0",
        "SELECT [ID] FROM [__mj].[materialized_vwT] WHERE [Status] = @mj_p0",
      ],
      [
        [new TypedQueryParameter('mj_p0', 'varchar(20)', 'Open')],
        [new TypedQueryParameter('mj_p0', 'varchar(20)', 'Closed')],
      ],
    );

    expect(mssqlState.Queries).toHaveLength(1);
    expect(mssqlState.Queries[0].sql).toBe(
      "SELECT [ID] FROM [__mj].[materialized_vwT] WHERE [Status] = @mj_p0;\n" +
      "SELECT [ID] FROM [__mj].[materialized_vwT] WHERE [Status] = @q1_mj_p0",
    );
    expect(mssqlState.Queries[0].inputs.map(i => [i.name, i.value])).toEqual([
      ['mj_p0', 'Open'],
      ['q1_mj_p0', 'Closed'],
    ]);
  });

  it('ExecuteSQLBatch scopes colliding parameters using dialect lexer (ignoring nested T-SQL block comments)', async () => {
    await makeProvider().ExecuteSQLBatch(
      [
        "SELECT * FROM [__mj].[vwUsers] WHERE Status = @p0",
        "SELECT /* outer /* @p0 inside nested block comment */ still comment @p0 */ * FROM [__mj].[vwUsers] WHERE Status = @p0",
      ],
      [
        [new NamedQueryParameter('p0', 'Active')],
        [new NamedQueryParameter('p0', 'Closed')],
      ],
    );

    expect(mssqlState.Queries[0].sql).toBe(
      "SELECT * FROM [__mj].[vwUsers] WHERE Status = @p0;\n" +
      "SELECT /* outer /* @p0 inside nested block comment */ still comment @p0 */ * FROM [__mj].[vwUsers] WHERE Status = @q1_p0",
    );
  });

  it('ExecuteSQL rejects duplicate parameter names within a single statement when values or types conflict', async () => {
    await expect(
      makeProvider().ExecuteSQL("SELECT * FROM [__mj].[vwUsers] WHERE Status = @p0", [
        new NamedQueryParameter('p0', 'Active'),
        new NamedQueryParameter('p0', 'Pending'),
      ]),
    ).rejects.toThrow(/Duplicate query parameter '@p0' bound with conflicting values/);

    await expect(
      makeProvider().ExecuteSQL("SELECT * FROM [__mj].[vwUsers] WHERE Status = @p0", [
        new TypedQueryParameter('p0', 'varchar(20)', 'Active'),
        new TypedQueryParameter('p0', 'varchar(20)', 'Pending'),
      ]),
    ).rejects.toThrow(/Duplicate typed query parameter '@p0' bound with conflicting type or value/);
  });
});
