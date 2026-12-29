/**
 * `mj app install` / `mj app upgrade` rebuild the security MJ derives from entity permissions.
 *
 * An Open App's migrations grant its roles in plain SQL. That reaches neither field-level security
 * (an FLS-enabled entity denies every field to a role with no field rows) nor the compiled native
 * RLS predicates, and the app commands run no CodeGen — so on a fresh MJ 6.3 host an app's new
 * grant was refused at the field or row level (MJ Forms' on-submit automations, bizapps-forms#401).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockReconcileFieldPermissions = vi.fn();
const mockReconcileRLSEnforcement = vi.fn();
const mockCheckDBLoginRLSExemption = vi.fn();
const mockDispose = vi.fn(async () => undefined);
const mockPoolClose = vi.fn(async () => undefined);
const mockEntities = vi.hoisted(() => ({ list: [] as Array<{ Name: string; EnableFieldLevelSecurity: boolean }> }));
/** Metadata of core entities, by name. `beforeEach` fills it from the generated schemas. */
const mockCoreFields = vi.hoisted(() => ({ byEntity: new Map<string, string[]>() }));
const mockConfigInfo = vi.hoisted(() => ({
  rlsEnforcement: { mode: 'sensitive' as 'off' | 'sensitive' | 'all', bypassRoleName: 'mj_rls_bypass' } as
    | { mode: 'off' | 'sensitive' | 'all'; bypassRoleName: string }
    | undefined,
}));

vi.mock('@memberjunction/codegen-lib', () => ({
  InitializeConfig: vi.fn(),
  ClosePGConnection: vi.fn(async () => undefined),
  DbPlatform: () => 'sqlserver',
  outputDir: () => null,
  configInfo: mockConfigInfo,
  ReconcileRLSEnforcement: (...args: unknown[]) => mockReconcileRLSEnforcement(...args),
  CheckDBLoginRLSExemption: (...args: unknown[]) => mockCheckDBLoginRLSExemption(...args),
  RunCodeGenBase: class {
    async SetupDataSource() {
      return {
        provider: {
          Entities: mockEntities.list,
          EntityByName: (name: string) => {
            const fields = mockCoreFields.byEntity.get(name);
            return fields && { Name: name, Fields: fields.map((Name) => ({ Name })) };
          },
          Dispose: mockDispose,
        },
        connection: { Pool: { close: mockPoolClose } },
        currentUser: { ID: 'owner' },
        connectionInfo: 'test',
      };
    }
  },
}));

vi.mock('@memberjunction/core-entities-server', () => ({
  ReconcileFieldPermissions: (...args: unknown[]) => mockReconcileFieldPermissions(...args),
}));

import {
  DERIVED_SECURITY_SCHEMAS,
  ReconcileDerivedSecurity,
  ReconcileDerivedSecurityAfterAppChange,
  ReconcileDerivedSecurityAfterMigrate,
  type DerivedSecurityReport,
} from '../lib/derived-security.js';

function rlsResult(overrides: Partial<{ Success: boolean; FailedApplyEntities: string[]; PoliciesApplied: string[] }> = {}) {
  return {
    Success: true,
    FiltersUpdated: 0,
    FailedApplyEntities: [],
    PoliciesApplied: ['MJ: AI Prompt Runs'],
    PoliciesSkippedUnchanged: [],
    PoliciesDropped: [],
    Warnings: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCoreFields.byEntity = new Map(Object.entries(DERIVED_SECURITY_SCHEMAS).map(([name, schema]) => [name, Object.keys(schema.shape)]));
  mockEntities.list = [
    { Name: 'People', EnableFieldLevelSecurity: true },
    { Name: 'Tasks', EnableFieldLevelSecurity: false },
    { Name: 'Contacts', EnableFieldLevelSecurity: true },
  ];
  mockConfigInfo.rlsEnforcement = { mode: 'sensitive', bypassRoleName: 'mj_rls_bypass' };
  mockReconcileFieldPermissions.mockResolvedValue({ Inserted: 3, Deleted: 1 });
  mockCheckDBLoginRLSExemption.mockResolvedValue({ IsLoginExempt: true });
  mockReconcileRLSEnforcement.mockResolvedValue(rlsResult());
});

describe('ReconcileDerivedSecurity', () => {
  it('reconciles field permissions for every FLS-enabled entity, and only those', async () => {
    const report = await ReconcileDerivedSecurity('/repo');

    const reconciled = mockReconcileFieldPermissions.mock.calls.map((call) => (call[0] as { Name: string }).Name);
    expect(reconciled).toEqual(['People', 'Contacts']);
    expect(report.FieldSecurity).toEqual({ EntitiesReconciled: 2, RowsInserted: 6, RowsDeleted: 2, Failures: [] });
    expect(report.Ok).toBe(true);
  });

  it('keeps reconciling after one entity fails, and reports that entity', async () => {
    mockReconcileFieldPermissions.mockRejectedValueOnce(new Error('deadlock')).mockResolvedValueOnce({ Inserted: 2, Deleted: 0 });

    const report = await ReconcileDerivedSecurity('/repo');

    expect(mockReconcileFieldPermissions).toHaveBeenCalledTimes(2);
    expect(report.FieldSecurity.Failures).toEqual(['People: deadlock']);
    expect(report.FieldSecurity.RowsInserted).toBe(2);
    expect(report.Ok).toBe(false);
  });

  it('compiles native RLS in the configured mode, and never lets the compile drop a live policy', async () => {
    mockConfigInfo.rlsEnforcement = { mode: 'all', bypassRoleName: 'custom_bypass' };

    const report = await ReconcileDerivedSecurity('/repo');

    expect(mockCheckDBLoginRLSExemption).toHaveBeenCalledWith(expect.anything(), 'sqlserver', 'custom_bypass', {
      RequireExemptionEvenWithoutPolicies: true,
    });
    const [, , config, , , options] = mockReconcileRLSEnforcement.mock.calls[0];
    expect(config).toMatchObject({ mode: 'all', bypassRoleName: 'custom_bypass', classifyFilters: true });
    // An entity the config no longer enables keeps its live policy; the reconciler warns and the
    // operator drops it with an explicit `mj rls reconcile`, as `mj codegen` requires (#7630 review).
    expect(options).toEqual({ AllowDropPolicies: false });
    expect(report.RLS).toMatchObject({ Status: 'compiled' });
  });

  it("defaults to CodeGen's 'sensitive' mode when mj.config.cjs sets none", async () => {
    mockConfigInfo.rlsEnforcement = undefined;

    await ReconcileDerivedSecurity('/repo');

    const [, , config] = mockReconcileRLSEnforcement.mock.calls[0];
    expect(config).toMatchObject({ mode: 'sensitive', bypassRoleName: 'mj_rls_bypass' });
  });

  it("compiles and drops nothing when rlsEnforcement.mode is 'off'", async () => {
    mockConfigInfo.rlsEnforcement = { mode: 'off', bypassRoleName: 'mj_rls_bypass' };

    const report = await ReconcileDerivedSecurity('/repo');

    expect(mockCheckDBLoginRLSExemption).not.toHaveBeenCalled();
    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(report.RLS).toBeNull();
    expect(report.Ok).toBe(true);
  });

  it('refuses to compile policies for a login that is not exempt from them', async () => {
    mockCheckDBLoginRLSExemption.mockResolvedValue({ IsLoginExempt: false, ErrorMessage: 'login X is not in mj_rls_bypass' });

    const report = await ReconcileDerivedSecurity('/repo');

    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(report.RLS).toEqual({ Status: 'refused', Reason: 'login X is not in mj_rls_bypass' });
    expect(report.Ok).toBe(false);
  });

  it('is not Ok when a policy fails to apply', async () => {
    mockReconcileRLSEnforcement.mockResolvedValue(rlsResult({ FailedApplyEntities: ['MJ: AI Prompt Runs'] }));

    expect((await ReconcileDerivedSecurity('/repo')).Ok).toBe(false);
  });

  it('closes the data source even when a pass throws', async () => {
    mockReconcileRLSEnforcement.mockRejectedValue(new Error('connection reset'));

    await expect(ReconcileDerivedSecurity('/repo')).rejects.toThrow('connection reset');
    expect(mockDispose).toHaveBeenCalledTimes(1);
    expect(mockPoolClose).toHaveBeenCalledTimes(1);
  });
});

describe('ReconcileDerivedSecurityAfterAppChange', () => {
  function output() {
    return { Log: vi.fn(), Warn: vi.fn() };
  }

  it('logs what changed and returns true on a clean pass', async () => {
    const out = output();

    const ok = await ReconcileDerivedSecurityAfterAppChange('mj app install', out);

    expect(ok).toBe(true);
    expect(out.Warn).not.toHaveBeenCalled();
    expect(out.Log).toHaveBeenCalledWith(expect.stringContaining('6 permission row(s) added'));
    expect(out.Log).toHaveBeenCalledWith(expect.stringContaining('1 policy set(s) applied'));
  });

  it('warns with the recovery commands, and does not throw, when the pass throws', async () => {
    const out = output();
    const failing = async (): Promise<DerivedSecurityReport> => {
      throw new Error('login failed');
    };

    const ok = await ReconcileDerivedSecurityAfterAppChange('mj app upgrade', out, failing);

    expect(ok).toBe(false);
    const warning = out.Warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(warning).toContain('mj app upgrade: could not rebuild');
    expect(warning).toContain('login failed');
    expect(warning).toContain('mj rls reconcile');
    expect(warning).toContain('mj codegen');
  });

  it('prints the RLS warnings that explain an unsuccessful pass, before saying it failed', async () => {
    const out = output();
    mockReconcileRLSEnforcement.mockResolvedValue({
      ...rlsResult({ Success: false }),
      Warnings: ["Screening Claim Inherit: ParentEntityField 'IntakeSubmissionID' must carry RelatedEntityID"],
    });

    const ok = await ReconcileDerivedSecurityAfterAppChange('mj app install', out);

    expect(ok).toBe(false);
    const warnings = out.Warn.mock.calls.map((call) => String(call[0]));
    expect(warnings[0]).toContain("ParentEntityField 'IntakeSubmissionID' must carry RelatedEntityID");
    expect(warnings[1]).toContain('Native RLS reconciliation reported a failure');
    expect(warnings[2]).toContain('mj rls reconcile');
  });

  it('prints RLS warnings without recovery advice when the pass succeeded', async () => {
    const out = output();
    mockReconcileRLSEnforcement.mockResolvedValue({ ...rlsResult(), Warnings: ['Create cannot be enforced natively'] });

    const ok = await ReconcileDerivedSecurityAfterAppChange('mj app install', out);

    expect(ok).toBe(true);
    expect(out.Warn.mock.calls.map((call) => String(call[0]))).toEqual(['mj app install: Create cannot be enforced natively']);
  });

  it('warns once per problem, then the recovery commands', async () => {
    const out = output();
    mockReconcileFieldPermissions.mockRejectedValueOnce(new Error('deadlock'));
    mockCheckDBLoginRLSExemption.mockResolvedValue({ IsLoginExempt: false, ErrorMessage: 'not exempt' });

    const ok = await ReconcileDerivedSecurityAfterAppChange('mj app install', out);

    expect(ok).toBe(false);
    const warnings = out.Warn.mock.calls.map((call) => String(call[0]));
    expect(warnings[0]).toContain('Field-level security was not reconciled for People: deadlock');
    expect(warnings[1]).toContain('Native RLS policies were not compiled: not exempt');
    expect(warnings[2]).toContain('mj rls reconcile');
  });
});

describe('ReconcileDerivedSecurityAfterMigrate', () => {
  function output() {
    return { Log: vi.fn(), Warn: vi.fn() };
  }

  it('is complete after a clean pass, and says that it changed rows', async () => {
    const out = output();

    expect(await ReconcileDerivedSecurityAfterMigrate(out)).toEqual({ Outcome: 'complete', RowsChanged: true });

    expect(out.Warn).not.toHaveBeenCalled();
    expect(out.Log).toHaveBeenCalledWith(expect.stringContaining('1 policy set(s) applied'));
  });

  it('changed no rows when permission rows and filters already matched', async () => {
    mockReconcileFieldPermissions.mockResolvedValue({ Inserted: 0, Deleted: 0 });

    expect(await ReconcileDerivedSecurityAfterMigrate(output())).toEqual({ Outcome: 'complete', RowsChanged: false });
  });

  it('warns, and does not fail, when the login is not exempt from the policies', async () => {
    const out = output();
    mockCheckDBLoginRLSExemption.mockResolvedValue({ IsLoginExempt: false, ErrorMessage: 'grant mj_rls_bypass to X' });

    expect((await ReconcileDerivedSecurityAfterMigrate(out)).Outcome).toBe('login-not-exempt');

    const warnings = out.Warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(warnings).toContain('grant mj_rls_bypass to X');
    expect(warnings).toContain('mj rls reconcile');
    expect(warnings).toContain('MJAPI can refuse to start');
  });

  it('fails when a policy does not apply', async () => {
    mockReconcileRLSEnforcement.mockResolvedValue(rlsResult({ FailedApplyEntities: ['MJ: Files'] }));

    expect((await ReconcileDerivedSecurityAfterMigrate(output())).Outcome).toBe('failed');
  });

  it('fails when field security is incomplete, even if the login is also not exempt', async () => {
    mockReconcileFieldPermissions.mockRejectedValueOnce(new Error('deadlock'));
    mockCheckDBLoginRLSExemption.mockResolvedValue({ IsLoginExempt: false, ErrorMessage: 'not exempt' });

    expect((await ReconcileDerivedSecurityAfterMigrate(output())).Outcome).toBe('failed');
  });

  it('fails, and names the cause, when the pass throws', async () => {
    const out = output();
    const failing = async (): Promise<DerivedSecurityReport> => {
      throw new Error('connection lost');
    };

    expect((await ReconcileDerivedSecurityAfterMigrate(out, failing)).Outcome).toBe('failed');
    expect(out.Warn).toHaveBeenCalledWith(expect.stringContaining('connection lost'));
  });

  it('changes nothing and warns when the database is older than the CLI', async () => {
    const out = output();
    const current = mockCoreFields.byEntity.get('MJ: Entities') ?? [];
    mockCoreFields.byEntity.set('MJ: Entities', current.filter((field) => field !== 'RecordAccessModel'));

    expect(await ReconcileDerivedSecurityAfterMigrate(out)).toEqual({ Outcome: 'database-older', RowsChanged: false });

    expect(mockReconcileFieldPermissions).not.toHaveBeenCalled();
    expect(mockReconcileRLSEnforcement).not.toHaveBeenCalled();
    expect(mockDispose).toHaveBeenCalled();
    expect(String(out.Warn.mock.calls[0][0])).toContain('MJ: Entities.RecordAccessModel');
  });
});
