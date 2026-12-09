/**
 * The RLS bypass-login preflight must check the login the guarded command writes with (#7509).
 * `mj migrate` writes as the CodeGen login; `mj sync push` writes as MetadataSync's `dbUsername`.
 * Checking the wrong one lets a push through that then fails on the first RLS-protected table.
 *
 * The database is replaced by a fake that knows which logins are in the bypass role and which can
 * read the policy catalog, so each test decides the answer by choosing who connects.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type ConnectionParams = { Dialect: string; Host: string; User: string; Password: string; Database: string };
type FakeState = { LoginName: string; LoginExempt: boolean; ActivePolicyCount: number; GrantBypassHint?: string };

const db = vi.hoisted(() => ({
  /** Logins that are members of the bypass role in the fake database. */
  exemptLogins: new Set<string>(),
  activePolicyCount: 57,
  /**
   * Logins that can read the policy catalog. A login outside this set counts zero policies, as a
   * SQL Server login without VIEW DEFINITION does against sys.security_policies.
   */
  catalogReaders: new Set<string>(),
  opened: [] as Array<{ Dialect: string; Host: string; User: string; Password: string; Database: string }>,
  closed: 0,
  /** When set, opening a connection rejects with this, as a bad password or unreachable host does. */
  connectError: null as Error | null,
  /** When set, only this login fails to connect. */
  failConnectFor: null as string | null,
  /** When set, the catalog introspection rejects with this. */
  introspectError: null as Error | null,
  dialectsIntrospected: [] as string[],
}));

vi.mock('../baseline/connection', () => ({
  OpenConnection: async (params: ConnectionParams) => {
    if (db.connectError) throw db.connectError;
    if (db.failConnectFor === params.User) throw new Error(`Login failed for user '${params.User}'.`);
    db.opened.push(params);
    return {
      // The fake answers "who am I" the way USER_NAME() / current_user does: with the connected login.
      query: async () => [{ login: params.User }],
      close: async () => {
        db.closed++;
      },
    };
  },
}));

async function fakeIntrospect(dialect: string, runner: (sql: string) => Promise<Array<{ login: string }>>): Promise<FakeState> {
  db.dialectsIntrospected.push(dialect);
  if (db.introspectError) throw db.introspectError;
  const rows = await runner('SELECT current login');
  const login = rows[0].login;
  return {
    LoginName: login,
    LoginExempt: db.exemptLogins.has(login),
    ActivePolicyCount: db.catalogReaders.has(login) ? db.activePolicyCount : 0,
    GrantBypassHint: `Run ALTER ROLE [mj_rls_bypass] ADD MEMBER [${login}].`,
  };
}

vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
  SQLServerDataProvider: {
    IntrospectLiveRLSEnforcementStateWithRunner: (runner: (sql: string) => Promise<Array<{ login: string }>>) => fakeIntrospect('sqlserver', runner),
  },
}));

vi.mock('@memberjunction/postgresql-dataprovider', () => ({
  PostgreSQLDataProvider: {
    IntrospectLiveRLSEnforcementStateWithRunner: (runner: (sql: string) => Promise<Array<{ login: string }>>) => fakeIntrospect('postgresql', runner),
  },
}));

import { CheckCLILoginRLSExemption, ResolveSyncPushGuardLogin } from '../lib/rls-login-guard';

const CLI_CONFIG = {
  dbPlatform: 'sqlserver' as const,
  dbHost: 'db.example.test',
  dbPort: 1433,
  dbDatabase: 'MJ_Test',
  codeGenLogin: 'MJ_CodeGen',
  codeGenPassword: 'codegen-secret',
  dbEncrypt: true,
  dbTrustServerCertificate: true,
  coreSchema: '__mj',
};

const SYNC_LOGIN = { User: 'MJ_Connect', Password: 'connect-secret' };

describe('CheckCLILoginRLSExemption', () => {
  beforeEach(() => {
    db.exemptLogins = new Set();
    db.catalogReaders = new Set(['MJ_CodeGen']);
    db.activePolicyCount = 57;
    db.opened = [];
    db.closed = 0;
    db.connectError = null;
    db.failConnectFor = null;
    db.introspectError = null;
    db.dialectsIntrospected = [];
  });

  it('checks the CodeGen login when no login is given, which is what mj migrate writes with', async () => {
    db.exemptLogins.add('MJ_CodeGen');

    const result = await CheckCLILoginRLSExemption(CLI_CONFIG);

    expect(db.opened).toHaveLength(1);
    expect(db.opened[0]).toMatchObject({ User: 'MJ_CodeGen', Password: 'codegen-secret', Database: 'MJ_Test' });
    expect(result.IsLoginExempt).toBe(true);
    expect(result.CurrentLoginName).toBe('MJ_CodeGen');
    expect(result.ErrorMessage).toBeUndefined();
  });

  it('checks the login it is given, with that login’s password', async () => {
    db.exemptLogins.add('MJ_Connect');

    const result = await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN);

    expect(db.opened[0]).toMatchObject({ User: 'MJ_Connect', Password: 'connect-secret', Host: 'db.example.test' });
    expect(result.IsLoginExempt).toBe(true);
    expect(result.CurrentLoginName).toBe('MJ_Connect');
  });

  it('counts policies as the CodeGen login when the checked login cannot read the policy catalog', async () => {
    // MJ_Connect sees zero rows in the catalog. Trusting its count would wave the push through.
    const result = await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN);

    expect(db.opened.map((o) => o.User)).toEqual(['MJ_Connect', 'MJ_CodeGen']);
    expect(db.opened[1].Password).toBe('codegen-secret');
    expect(db.closed).toBe(2);
    expect(result.ActivePolicyCount).toBe(57);
    expect(result.HasActivePolicies).toBe(true);
    expect(result.IsLoginExempt).toBe(false);
    expect(result.ErrorMessage).toContain('while 57 MJ RLS polic(ies) are active');
  });

  it('uses the checked login’s own count when it sees more than the CodeGen login does', async () => {
    db.catalogReaders = new Set(['MJ_Connect']);

    const result = await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN);

    expect(result.ActivePolicyCount).toBe(57);
    expect(result.IsLoginExempt).toBe(false);
    expect(result.ErrorMessage).toContain("Database login 'MJ_Connect'");
  });

  it('opens a single connection when the checked login is the CodeGen login', async () => {
    db.exemptLogins.add('MJ_CodeGen');

    await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, { User: 'MJ_CodeGen', Password: 'codegen-secret' });

    expect(db.opened).toHaveLength(1);
    expect(db.closed).toBe(1);
  });

  it('refuses when only the CodeGen login is exempt but the push writes as another login', async () => {
    // The #7509 false pass: MJ_CodeGen is in the bypass role, MJ_Connect is not.
    db.exemptLogins.add('MJ_CodeGen');

    const result = await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN);

    expect(result.HasActivePolicies).toBe(true);
    expect(result.IsLoginExempt).toBe(false);
    expect(result.CurrentLoginName).toBe('MJ_Connect');
    expect(result.ErrorMessage).toContain("Database login 'MJ_Connect' is NOT exempt from Row-Level Security");
    expect(result.ErrorMessage).toContain('ADD MEMBER [MJ_Connect]');
    expect(result.ErrorMessage).not.toContain('MJ_CodeGen');
  });

  it('passes when only the push login is exempt, without requiring the CodeGen login to be', async () => {
    db.exemptLogins.add('MJ_Connect');

    const result = await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN);

    expect(result.IsLoginExempt).toBe(true);
    expect(result.ErrorMessage).toBeUndefined();
  });

  it('does not refuse a non-exempt login when no policies are active', async () => {
    db.activePolicyCount = 0;

    const result = await CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN);

    expect(result.HasActivePolicies).toBe(false);
    expect(result.IsLoginExempt).toBe(false);
    expect(result.ErrorMessage).toBeUndefined();
  });

  it('uses the PostgreSQL introspection and dialect for a PostgreSQL database', async () => {
    db.exemptLogins.add('MJ_Connect');

    await CheckCLILoginRLSExemption({ ...CLI_CONFIG, dbPlatform: 'postgresql' }, undefined, SYNC_LOGIN);

    expect(db.opened.map((o) => o.Dialect)).toEqual(['postgres', 'postgres']);
    expect(db.dialectsIntrospected).toEqual(['postgresql', 'postgresql']);
  });

  it('closes the connection when the catalog introspection fails, and rethrows', async () => {
    db.introspectError = new Error('permission denied for sys.security_policies');

    await expect(CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN)).rejects.toThrow('permission denied');

    expect(db.opened).toHaveLength(1);
    expect(db.closed).toBe(1);
  });

  it('rethrows a failed connection for the caller to classify', async () => {
    db.connectError = new Error("Login failed for user 'MJ_Connect'.");

    await expect(CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN)).rejects.toThrow('Login failed');
    expect(db.closed).toBe(0);
  });

  it('rethrows when the CodeGen login cannot connect to count policies, rather than assuming none', async () => {
    db.exemptLogins.add('MJ_Connect');
    db.failConnectFor = 'MJ_CodeGen';

    await expect(CheckCLILoginRLSExemption(CLI_CONFIG, undefined, SYNC_LOGIN)).rejects.toThrow("Login failed for user 'MJ_CodeGen'");
    expect(db.closed).toBe(1);
  });
});

describe('ResolveSyncPushGuardLogin', () => {
  it('returns the username and password MetadataSync is configured with', () => {
    expect(ResolveSyncPushGuardLogin({ dbUsername: 'MJ_Connect', dbPassword: 'connect-secret' })).toEqual(SYNC_LOGIN);
  });

  it('keeps an absent password as empty, as token-based PostgreSQL logins have none', () => {
    expect(ResolveSyncPushGuardLogin({ dbUsername: 'mj_connect' })).toEqual({ User: 'mj_connect', Password: '' });
  });

  it.each([
    ['no configuration was found', null],
    ['the configuration has no username', { dbPassword: 'x' }],
    ['the username is empty', { dbUsername: '', dbPassword: 'x' }],
  ])('throws when %s, without mentioning Row-Level Security', (_label, syncConfig) => {
    // mj sync push rethrows only guard errors that mention Row-Level Security; this one must fall
    // through to the push's own bootstrap, which reports the missing setting.
    expect(() => ResolveSyncPushGuardLogin(syncConfig)).toThrow('DB_USERNAME');
    expect(() => ResolveSyncPushGuardLogin(syncConfig)).not.toThrow(/Row-Level Security/);
  });
});
