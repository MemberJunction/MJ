import { describe, expect, it, vi } from 'vitest';
import type { RLSEnforcementHealthReport } from '@memberjunction/generic-database-provider';
import { AssertRLSEnforcementStartupHealth } from '../rlsStartupHealth.js';
import { ExtendConnectionPoolWithQuery, RegisterPoolQueryExecutor } from '../util.js';
import type sql from 'mssql';

function makeBaseReport(overrides: Partial<RLSEnforcementHealthReport> = {}): RLSEnforcementHealthReport {
  return {
    Status: 'healthy',
    Mode: 'sensitive',
    ActivePolicyCount: 67,
    MissingEntities: [],
    UnexpectedPolicyTables: [],
    DriftedEntities: [],
    LoginName: 'MJ_Connect',
    LoginExempt: false,
    UnstampedProbeRan: true,
    UnstampedProbePassed: true,
    UnstampedProbeStatus: 'passed',
    Errors: [],
    Warnings: [],
    ...overrides,
  };
}

describe('AssertRLSEnforcementStartupHealth (#7528)', () => {
  it('throws FATAL when active policies exist while mode=off EVEN WHEN strictStartupCheck is false', () => {
    const report = makeBaseReport({
      Status: 'misconfigured',
      Mode: 'off',
      ActivePolicyCount: 67,
      UnexpectedPolicyTables: ['__mj.conversation'],
      Errors: ['policies active while mode=off'],
    });

    expect(() =>
      AssertRLSEnforcementStartupHealth(report, {
        Mode: 'off',
        EnableRLSSessionStamping: false,
        StrictStartupCheck: false,
        BypassRoleName: 'mj_rls_bypass',
      })
    ).toThrow(/FATAL regardless of strictStartupCheck[\s\S]*mj rls reconcile --mode off[\s\S]*mode: 'sensitive'/);
  });

  it('throws FATAL when stamping is disabled and ActivePolicyCount > 0 even if UnexpectedPolicyTables is empty', () => {
    const report = makeBaseReport({
      Status: 'misconfigured',
      Mode: 'off',
      ActivePolicyCount: 5,
      UnexpectedPolicyTables: [],
      Errors: ['5 active policies'],
    });

    expect(() =>
      AssertRLSEnforcementStartupHealth(report, {
        Mode: 'off',
        EnableRLSSessionStamping: false,
        StrictStartupCheck: false,
        BypassRoleName: 'mj_rls_bypass',
      })
    ).toThrow(/5 active MJ RLS polic\(ies\)/);
  });

  it('allows mode=off with strictStartupCheck=false when ActivePolicyCount === 0', () => {
    const report = makeBaseReport({
      Status: 'healthy',
      Mode: 'off',
      ActivePolicyCount: 0,
      UnexpectedPolicyTables: [],
    });

    expect(() =>
      AssertRLSEnforcementStartupHealth(report, {
        Mode: 'off',
        EnableRLSSessionStamping: false,
        StrictStartupCheck: false,
        BypassRoleName: 'mj_rls_bypass',
      })
    ).not.toThrow();
  });

  it('refuses startup when HasElevatedDDLPrivilege is true (db_owner/sysadmin/SUPERUSER) and strictStartupCheck is true', () => {
    const report = makeBaseReport({
      Status: 'degraded',
      Mode: 'sensitive',
      LoginName: 'MJ_Connect',
      HasElevatedDDLPrivilege: true,
      ElevatedDDLPrivilegeReason: "SQL Server 'db_owner'/'dbo' database ownership",
      Warnings: ['holds db_owner'],
    });

    expect(() =>
      AssertRLSEnforcementStartupHealth(report, {
        Mode: 'sensitive',
        EnableRLSSessionStamping: true,
        StrictStartupCheck: true,
        BypassRoleName: 'mj_rls_bypass',
      })
    ).toThrow(/MJAPI startup refused[\s\S]*MJ_Connect[\s\S]*db_owner/);
  });

  it('logs a loud error warning instead of crashing when HasElevatedDDLPrivilege is true and strictStartupCheck is explicitly false', () => {
    const report = makeBaseReport({
      Status: 'degraded',
      Mode: 'sensitive',
      LoginName: 'dbo',
      HasElevatedDDLPrivilege: true,
      ElevatedDDLPrivilegeReason: "SQL Server 'sysadmin' server role and 'db_owner'/'dbo' database ownership",
      Warnings: ['holds sysadmin'],
    });
    const logError = vi.fn();

    expect(() =>
      AssertRLSEnforcementStartupHealth(
        report,
        {
          Mode: 'sensitive',
          EnableRLSSessionStamping: true,
          StrictStartupCheck: false,
          BypassRoleName: 'mj_rls_bypass',
        },
        logError
      )
    ).not.toThrow();
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0][0]).toContain('CRITICAL WARNING');
    expect(logError.mock.calls[0][0]).toContain('sysadmin');
  });

  it('ExtendConnectionPoolWithQuery delegates to registered pool query executor instead of raw sql.Request()', async () => {
    const fakePool = {} as unknown as sql.ConnectionPool;
    const calls: Array<{ pool: sql.ConnectionPool; query: string; params: unknown[] | undefined }> = [];
    RegisterPoolQueryExecutor(async (pool, query, params) => {
      calls.push({ pool, query, params });
      return [{ OK: 1 }];
    });

    const wrapped = ExtendConnectionPoolWithQuery(fakePool);
    const rows = await wrapped.query('SELECT ? AS OK', [1]);
    expect(rows).toEqual([{ OK: 1 }]);
    expect(calls).toEqual([{ pool: fakePool, query: 'SELECT ? AS OK', params: [1] }]);
  });
});
