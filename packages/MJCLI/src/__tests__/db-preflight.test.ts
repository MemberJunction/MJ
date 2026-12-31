/**
 * Tests for the database connection preflight. The SQL driver is mocked via the
 * `openConnection` helper, so no real database is touched — we drive it with the
 * error messages real drivers produce and assert the classification + suggestion.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Lazy reference (mirrors createBundle.test.ts) so the hoisted mock factory can
// resolve the spy that's defined just below.
const openConnectionMock = vi.fn();
vi.mock('../baseline/connection', () => ({
  OpenConnection: (...args: unknown[]) => openConnectionMock(...args),
    get openConnection() { return this.OpenConnection; },
}));

import type { DbConnectionParams } from '../baseline/connection';
import { VerifyDatabaseConnection, type DbConnectionConfig } from '../lib/db-preflight';

const baseConfig: DbConnectionConfig = {
  dbPlatform: 'sqlserver',
  dbHost: 'localhost',
  dbPort: 1433,
  dbDatabase: 'TestDB',
  codeGenLogin: 'MJ_CodeGen',
  codeGenPassword: 'secret',
  dbEncrypt: true,
  dbTrustServerCertificate: false,
};

function fakeRunner(close = vi.fn().mockResolvedValue(undefined)) {
  return {
    query: vi.fn().mockResolvedValue([{ value: 1 }]),
    close,
    stream: vi.fn(),
    dialect: 'mssql' as const,
    database: 'TestDB',
  };
}

describe('verifyDatabaseConnection', () => {
  beforeEach(() => {
    openConnectionMock.mockReset();
  });

  it('returns Ok and closes the connection on success', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    openConnectionMock.mockResolvedValue(fakeRunner(close));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Ok).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('passes the configured encrypt/trust settings through to the connection', async () => {
    openConnectionMock.mockResolvedValue(fakeRunner());

    await VerifyDatabaseConnection(baseConfig);

    expect(openConnectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        Dialect: 'mssql',
        Host: 'localhost',
        User: 'MJ_CodeGen',
        encrypt: true,
        trustServerCertificate: false,
      }),
    );
  });

  it('maps postgresql platform to the postgres dialect', async () => {
    openConnectionMock.mockResolvedValue(fakeRunner());

    await VerifyDatabaseConnection({ ...baseConfig, dbPlatform: 'postgresql' });

    expect(openConnectionMock).toHaveBeenCalledWith(expect.objectContaining({ Dialect: 'postgres' }));
  });

  it('classifies a self-signed cert error and suggests trusting the cert when trust is off', async () => {
    openConnectionMock.mockRejectedValue(new Error('Failed to connect to localhost:1433 - self-signed certificate'));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Ok).toBe(false);
    expect(result.Reason).toBe('tls-untrusted-cert');
    expect(result.Suggestion).toContain('DB_TRUST_SERVER_CERTIFICATE');
  });

  it('omits the trust suggestion when the cert is already trusted', async () => {
    openConnectionMock.mockRejectedValue(new Error('self-signed certificate'));

    const result = await VerifyDatabaseConnection({ ...baseConfig, dbTrustServerCertificate: true });

    expect(result.Reason).toBe('tls-untrusted-cert');
    expect(result.Suggestion).toBeUndefined();
  });

  it('classifies a login failure as auth', async () => {
    openConnectionMock.mockRejectedValue(new Error("Login failed for user 'MJ_CodeGen'."));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('auth');
  });

  it('classifies a refused connection as unreachable', async () => {
    openConnectionMock.mockRejectedValue(new Error('Failed to connect to localhost:1433 - ECONNREFUSED 127.0.0.1:1433'));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('unreachable');
  });

  it('falls back to "other" for an unrecognized error', async () => {
    openConnectionMock.mockRejectedValue(new Error('something unexpected'));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('other');
    expect(result.Suggestion).toBeUndefined();
  });

  it('still returns the classified failure when close() throws after a query failure', async () => {
    const close = vi.fn().mockRejectedValue(new Error('close boom'));
    const runner = fakeRunner(close);
    runner.query = vi.fn().mockRejectedValue(new Error('self-signed certificate'));
    openConnectionMock.mockResolvedValue(runner);

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('tls-untrusted-cert');
    expect(close).toHaveBeenCalled();
  });
});

describe('verifyDatabaseConnection — PostgreSQL TLS advice', () => {
  const pgConfig: DbConnectionConfig = { ...baseConfig, dbPlatform: 'postgresql', dbPort: 5432 };

  beforeEach(() => {
    openConnectionMock.mockReset();
  });

  it('points an untrusted PostgreSQL certificate at PG_SSL_CA_FILE, not the SQL Server setting', async () => {
    openConnectionMock.mockRejectedValue(new Error('unable to verify the first certificate'));
    const result = await VerifyDatabaseConnection(pgConfig);
    expect(result.Reason).toBe('tls-untrusted-cert');
    expect(result.Suggestion).toMatch(/PG_SSL_CA_FILE/);
    expect(result.Suggestion).not.toMatch(/DB_TRUST_SERVER_CERTIFICATE/);
  });

  it('explains a TLS-only server rejecting a plain-TCP connection', async () => {
    openConnectionMock.mockRejectedValue(new Error('no pg_hba.conf entry for host "127.0.0.1", user "mj", database "mj", no encryption'));
    const result = await VerifyDatabaseConnection(pgConfig);
    expect(result.Suggestion).toMatch(/only accepts TLS.*PG_SSL_MODE=verify-full/);
  });
});

describe('verifyDatabaseConnection — missing database behind a SQL Server login failure', () => {
  const loginFailed = new Error("Login failed for user 'sa'.");
  const query = vi.fn();
  const close = vi.fn();

  /** The probe is the second connection; the first is the configured one, which fails to log in. */
  function probeParams(): DbConnectionParams {
    expect(openConnectionMock).toHaveBeenCalledTimes(2);
    return openConnectionMock.mock.calls[1][0] as DbConnectionParams;
  }

  beforeEach(() => {
    query.mockReset().mockResolvedValue([{ DatabaseId: null }]);
    close.mockReset().mockResolvedValue(undefined);
    openConnectionMock
      .mockReset()
      .mockRejectedValueOnce(loginFailed)
      .mockResolvedValueOnce({ ...fakeRunner(close), query });
  });

  it('reports the database as missing when the login works against master but DB_ID is NULL', async () => {
    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Ok).toBe(false);
    expect(result.Reason).toBe('database-missing');
    expect(result.Message).toContain("Database 'TestDB' does not exist on localhost:1433");
    expect(result.Message).toContain("Login failed for user 'sa'.");
    expect(result.Suggestion).toContain('CREATE DATABASE [TestDB];');
    expect(result.Suggestion).toContain('mj-db-setup.sql');
    expect(result.Suggestion).not.toContain('codeGenPassword');
  });

  it('probes master with the same server, login and TLS settings, and closes the connection', async () => {
    await VerifyDatabaseConnection(baseConfig);

    expect(probeParams()).toEqual({
      Dialect: 'mssql',
      Host: 'localhost',
      port: 1433,
      User: 'MJ_CodeGen',
      Password: 'secret',
      Database: 'master',
      encrypt: true,
      trustServerCertificate: false,
    });
    expect(query).toHaveBeenCalledWith("SELECT DB_ID(N'TestDB') AS DatabaseId");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('escapes the database name in the probe and in the suggested CREATE DATABASE', async () => {
    const result = await VerifyDatabaseConnection({ ...baseConfig, dbDatabase: "My]'DB" });

    expect(query).toHaveBeenCalledWith("SELECT DB_ID(N'My]''DB') AS DatabaseId");
    expect(result.Suggestion).toContain("CREATE DATABASE [My]]'DB];");
  });

  it('says the login cannot open an existing database instead of blaming the credentials', async () => {
    query.mockResolvedValue([{ DatabaseId: 7 }]);

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('auth');
    expect(result.Message).toBe("Login failed for user 'sa'.");
    expect(result.Suggestion).toContain("database 'TestDB' exists");
    expect(result.Suggestion).not.toContain('codeGenPassword');
  });

  it('blames the credentials when master refuses the login too', async () => {
    openConnectionMock.mockReset().mockRejectedValue(loginFailed);

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(openConnectionMock).toHaveBeenCalledTimes(2);
    expect(result.Reason).toBe('auth');
    expect(result.Message).toBe("Login failed for user 'sa'.");
    expect(result.Suggestion).toContain('codeGenLogin / codeGenPassword');
  });

  it('falls back to the credentials message when the probe query fails, and still closes', async () => {
    query.mockRejectedValue(new Error('The SELECT permission was denied'));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('auth');
    expect(result.Suggestion).toContain('codeGenLogin / codeGenPassword');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('falls back when the probe returns no row', async () => {
    query.mockResolvedValue([]);

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('auth');
    expect(result.Suggestion).toContain('codeGenLogin / codeGenPassword');
  });

  it('keeps the original result when closing the probe connection fails', async () => {
    close.mockRejectedValue(new Error('close boom'));

    expect((await VerifyDatabaseConnection(baseConfig)).Reason).toBe('database-missing');
  });

  it('does not probe when the configured database is master', async () => {
    const result = await VerifyDatabaseConnection({ ...baseConfig, dbDatabase: 'master' });

    expect(result.Reason).toBe('auth');
    expect(openConnectionMock).toHaveBeenCalledTimes(1);
  });

  it('does not probe a PostgreSQL login failure', async () => {
    openConnectionMock.mockReset().mockRejectedValue(new Error('password authentication failed for user "MJ_CodeGen"'));

    const result = await VerifyDatabaseConnection({ ...baseConfig, dbPlatform: 'postgresql' });

    expect(result.Reason).toBe('auth');
    expect(openConnectionMock).toHaveBeenCalledTimes(1);
  });

  it('does not probe a failure that is not a login failure', async () => {
    openConnectionMock.mockReset().mockRejectedValue(new Error('Failed to connect to localhost:1433 - ECONNREFUSED 127.0.0.1:1433'));

    const result = await VerifyDatabaseConnection(baseConfig);

    expect(result.Reason).toBe('unreachable');
    expect(openConnectionMock).toHaveBeenCalledTimes(1);
  });
});
