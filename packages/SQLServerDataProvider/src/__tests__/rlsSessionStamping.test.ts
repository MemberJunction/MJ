import { describe, it, expect, vi } from 'vitest';
import sql from 'mssql';
import {
  BuildRLSSessionStamp,
  EMPTY_RLS_SESSION_STAMP,
  RLS_SESSION_KEYS,
  UserInfo,
} from '@memberjunction/core';
import {
  ApplySQLServerSessionStamp,
  ApplySQLServerSessionStampForSkipMode,
  BuildSQLServerSessionStampPrefix,
  IsSQLServerBatchFirstDDL,
  IsSQLServerTransactionControlSQL,
  MAX_SQLSERVER_SESSION_CONTEXT_CHARS,
  SQLSERVER_RLS_PARAM_NAMES,
  StripLeadingTSQLTrivia,
} from '../rlsSessionStamping';

function makeUser(overrides: Partial<{
  ID: string;
  Email: string;
  UserRoles: Array<{ RoleID: string; Role: string }>;
  MagicLinkScope: { ResourceID: string; ResourceType: string };
}> = {}): UserInfo {
  const user = new UserInfo(undefined, {
    ID: overrides.ID ?? '11111111-2222-3333-4444-555555555555',
    Email: overrides.Email ?? 'alice@example.com',
    Name: 'Alice',
    UserRoles: overrides.UserRoles ?? [
      { RoleID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', Role: 'UI' },
      { RoleID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', Role: 'Analyst' },
    ],
  });
  if (overrides.MagicLinkScope) {
    user.MagicLinkScope = overrides.MagicLinkScope as UserInfo['MagicLinkScope'];
  }
  return user;
}

describe('IsSQLServerBatchFirstDDL & StripLeadingTSQLTrivia', () => {
  it('strips whitespace, line comments, and nested block comments', () => {
    const query = `
      -- header comment
      /* outer /* inner nested */ still outer */
      CREATE OR ALTER VIEW [__mj].[vwTest] AS SELECT 1 AS A
    `;
    expect(StripLeadingTSQLTrivia(query).startsWith('CREATE OR ALTER VIEW')).toBe(true);
    expect(IsSQLServerBatchFirstDDL(query)).toBe(true);
  });

  it('detects all batch-first DDL forms', () => {
    const batchFirst = [
      'CREATE VIEW dbo.v1 AS SELECT 1 AS A',
      'ALTER VIEW dbo.v1 AS SELECT 2 AS A',
      'CREATE OR ALTER PROCEDURE dbo.sp1 AS BEGIN SELECT 1 END',
      'ALTER PROC dbo.sp1 AS BEGIN SELECT 1 END',
      'CREATE FUNCTION dbo.fn1() RETURNS TABLE AS RETURN SELECT 1 AS A',
      'ALTER TRIGGER dbo.trg1 ON dbo.t1 AFTER INSERT AS BEGIN SET NOCOUNT ON END',
      'CREATE SCHEMA [rls_proof]',
      'CREATE SECURITY POLICY rls_proof.Pol ADD FILTER PREDICATE rls_proof.fn(OwnerID) ON rls_proof.T',
      'ALTER SECURITY POLICY rls_proof.Pol WITH (STATE = OFF)',
      'SET SHOWPLAN_XML ON',
    ];
    for (const stmt of batchFirst) {
      expect(IsSQLServerBatchFirstDDL(stmt), stmt).toBe(true);
    }
  });

  it('allows normal queries, CTEs, DML, EXEC, and non-batch-first DDL to be stamped', () => {
    const stampable = [
      'SELECT * FROM __mj.vwUsers',
      'WITH cte AS (SELECT 1 AS A) SELECT * FROM cte',
      'EXEC __mj.spCreateConversation @Name = @p0',
      'INSERT INTO dbo.T (ID) VALUES (@p0)',
      'UPDATE dbo.T SET Name = @p0 WHERE ID = @p1',
      'DELETE FROM dbo.T WHERE ID = @p0',
      'CREATE TABLE dbo.T (ID uniqueidentifier PRIMARY KEY)',
      'DROP VIEW IF EXISTS dbo.v1',
      'SET NOEXEC OFF; SELECT * FROM __mj.vwUsers',
      'SET FMTONLY OFF; SELECT * FROM __mj.vwUsers',
    ];
    for (const stmt of stampable) {
      expect(IsSQLServerBatchFirstDDL(stmt), stmt).toBe(false);
    }
  });
});

describe('BuildSQLServerSessionStampPrefix', () => {
  it('generates semicolon-terminated sp_set_session_context calls for all 11 canonical keys with @read_only = 0', () => {
    const stamp = BuildRLSSessionStamp(
      makeUser({
        MagicLinkScope: { ResourceID: 'conv-42', ResourceType: 'Conversation' },
      })
    );
    const { PrefixSQL, Parameters } = BuildSQLServerSessionStampPrefix(stamp);

    expect(Parameters).toHaveLength(11);
    expect(Parameters.map((p) => p.Key)).toEqual(Object.values(RLS_SESSION_KEYS));
    expect(Parameters.find((p) => p.Name === SQLSERVER_RLS_PARAM_NAMES.UserID)?.Value).toBe(
      '11111111-2222-3333-4444-555555555555'
    );
    expect(Parameters.find((p) => p.Name === SQLSERVER_RLS_PARAM_NAMES.RoleIDs)?.Value).toBe(
      'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa,bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
    );
    expect(Parameters.find((p) => p.Name === SQLSERVER_RLS_PARAM_NAMES.ScopeResourceID)?.Value).toBe('conv-42');
    expect(Parameters.find((p) => p.Name === SQLSERVER_RLS_PARAM_NAMES.ActingOrganizationID)?.Value).toBeNull();
    expect(Parameters.find((p) => p.Name === SQLSERVER_RLS_PARAM_NAMES.IsAnonymous)?.Value).toBe('0');

    const anonUser = makeUser({ MagicLinkScope: { ResourceID: 'conv-42', ResourceType: 'Conversation' } });
    anonUser.IsMagicLinkAnonymous = true;
    const anonBatch = BuildSQLServerSessionStampPrefix(BuildRLSSessionStamp(anonUser));
    expect(anonBatch.Parameters.find((p) => p.Name === SQLSERVER_RLS_PARAM_NAMES.IsAnonymous)?.Value).toBe('1');

    for (const p of Parameters) {
      expect(PrefixSQL).toContain(
        `EXEC sys.sp_set_session_context @key = N'${p.Key}', @value = @${p.Name}, @read_only = 0;`
      );
    }
    expect(PrefixSQL.endsWith(';\n')).toBe(true);
  });

  it('explicitly stamps NULL for all 11 keys on EMPTY_RLS_SESSION_STAMP to wipe pooled state', () => {
    const { Parameters } = BuildSQLServerSessionStampPrefix(EMPTY_RLS_SESSION_STAMP);
    expect(Parameters).toHaveLength(11);
    for (const p of Parameters) {
      expect(p.Value).toBeNull();
    }
  });

  it('throws fail-closed error naming userId and email when a value exceeds SQL Server 4000-char ceiling', () => {
    const hugeRoles = Array.from({ length: 120 }, (_, i) => ({
      RoleID: `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`,
      Role: `R${i}`,
    }));
    const stamp = BuildRLSSessionStamp(makeUser({ UserRoles: hugeRoles }));
    expect(stamp.RoleIDsCSV!.length).toBeGreaterThan(MAX_SQLSERVER_SESSION_CONTEXT_CHARS);
    expect(() => BuildSQLServerSessionStampPrefix(stamp)).toThrow(
      /userId=11111111-2222-3333-4444-555555555555, email=alice@example\.com.*exceeds SQL Server sql_variant limit/
    );
  });
});

describe('ApplySQLServerSessionStamp', () => {
  it('binds all 11 parameters as NVarChar(4000) and prepends prefix before WITH CTE', () => {
    const boundInputs: Array<{ name: string; type: unknown; value: unknown }> = [];
    const fakeRequest = {
      input: vi.fn((name: string, type: unknown, value: unknown) => {
        boundInputs.push({ name, type, value });
        return fakeRequest;
      }),
    } as unknown as sql.Request;

    const query = 'WITH c AS (SELECT 1 AS X) SELECT * FROM c';
    const stamp = BuildRLSSessionStamp(makeUser());
    const result = ApplySQLServerSessionStamp(fakeRequest, query, stamp);

    expect(boundInputs).toHaveLength(11);
    expect(boundInputs[0].name).toBe(SQLSERVER_RLS_PARAM_NAMES.UserID);
    expect(boundInputs[0].value).toBe('11111111-2222-3333-4444-555555555555');
    expect(result.endsWith(query)).toBe(true);
    expect(result).toContain("EXEC sys.sp_set_session_context @key = N'mj.user_id'");
  });

  it('fails closed (throws) and leaves request untouched for batch-first DDL', () => {
    const inputSpy = vi.fn();
    const fakeRequest = { input: inputSpy, parameters: {} } as unknown as sql.Request;
    const ddl = 'CREATE VIEW dbo.vwTest AS SELECT 1 AS A';

    expect(() => ApplySQLServerSessionStamp(fakeRequest, ddl, BuildRLSSessionStamp(makeUser()))).toThrow(
      /MarkInternalRLSSessionStampSkip/
    );
    expect(inputSpy).not.toHaveBeenCalled();
  });

  it('ApplySQLServerSessionStampForSkipMode skips batch-first DDL and strict tx-control, but clears all 8 keys on skipped SELECT', () => {
    const ddlReq = { input: vi.fn(), parameters: {} } as unknown as sql.Request;
    expect(ApplySQLServerSessionStampForSkipMode(ddlReq, 'CREATE VIEW dbo.v AS SELECT 1 AS A', 'ddl-or-non-tx')).toBe(
      'CREATE VIEW dbo.v AS SELECT 1 AS A'
    );
    expect(ddlReq.input).not.toHaveBeenCalled();

    expect(IsSQLServerTransactionControlSQL('SAVE TRANSACTION sp_1')).toBe(true);
    expect(IsSQLServerTransactionControlSQL('ROLLBACK TRANSACTION sp_1;')).toBe(true);
    expect(IsSQLServerTransactionControlSQL('SAVE TRANSACTION sp_1; SELECT * FROM dbo.Secret')).toBe(false);

    const txReq = { input: vi.fn(), parameters: {} } as unknown as sql.Request;
    expect(ApplySQLServerSessionStampForSkipMode(txReq, 'SAVE TRANSACTION sp_1', 'tx-control')).toBe(
      'SAVE TRANSACTION sp_1'
    );
    expect(txReq.input).not.toHaveBeenCalled();

    // Skipped SELECT MUST still wipe all 8 SESSION_CONTEXT keys to NULL so prior pooled user cannot leak!
    const bound: Array<{ name: string; value: unknown }> = [];
    const readReq = {
      input: vi.fn((name: string, _type: unknown, value: unknown) => {
        bound.push({ name, value });
        return readReq;
      }),
      parameters: {},
    } as unknown as sql.Request;
    const stampedSelect = ApplySQLServerSessionStampForSkipMode(readReq, 'SELECT * FROM dbo.Secret', 'ddl-or-non-tx');
    expect(stampedSelect).toContain("EXEC sys.sp_set_session_context @key = N'mj.user_id'");
    expect(bound).toHaveLength(11);
    expect(bound.every((b) => b.value === null)).toBe(true);
  });

  it('throws on case-insensitive collision with reserved __mj_rls_ parameter prefix', () => {
    const inputSpy = vi.fn();
    const fakeRequest = {
      input: inputSpy,
      parameters: { __MJ_RLS_USER_ID: { name: '__MJ_RLS_USER_ID', value: 'forged' } },
    } as unknown as sql.Request;

    expect(() =>
      ApplySQLServerSessionStamp(fakeRequest, 'SELECT 1', BuildRLSSessionStamp(makeUser()))
    ).toThrow(/reserved native RLS session-stamping prefix/);
    expect(inputSpy).not.toHaveBeenCalled();
  });
});
