/**
 * Unit tests for AWSFileStorage lifecycle, optional env configuration, DB-credential
 * initialization, unconfigured operation errors, and Dispose() behavior.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { S3Client } from '@aws-sdk/client-s3';
import { ClearStorageConfig } from '../config';

const AWS_ENV_KEYS = [
  'STORAGE_AWS_REGION',
  'STORAGE_AWS_BUCKET_NAME',
  'STORAGE_AWS_DEFAULT_BUCKET',
  'STORAGE_AWS_ACCESS_KEY_ID',
  'STORAGE_AWS_SECRET_ACCESS_KEY',
  'STORAGE_AWS_KEY_PREFIX',
] as const;

function captureAwsEnv(): Record<string, string | undefined> {
  const snapshot: Record<string, string | undefined> = {};
  for (const key of AWS_ENV_KEYS) {
    snapshot[key] = process.env[key];
  }
  return snapshot;
}

function restoreAwsEnv(snapshot: Record<string, string | undefined>): void {
  for (const key of AWS_ENV_KEYS) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  ClearStorageConfig();
}

function clearAwsEnv(): void {
  for (const key of AWS_ENV_KEYS) {
    delete process.env[key];
  }
  ClearStorageConfig();
}

describe('AWSFileStorage.Dispose', () => {
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = captureAwsEnv();
    ClearStorageConfig();
    // Provide dummy values so constructor builds an S3Client eagerly; no real AWS calls are made.
    process.env.STORAGE_AWS_REGION = 'us-east-1';
    process.env.STORAGE_AWS_BUCKET_NAME = 'unit-test-bucket';
    process.env.STORAGE_AWS_ACCESS_KEY_ID = 'AKIA_TEST';
    process.env.STORAGE_AWS_SECRET_ACCESS_KEY = 'secret_test';
  });

  afterEach(() => {
    restoreAwsEnv(savedEnv);
  });

  it('destroys the underlying S3Client', async () => {
    const destroySpy = vi.spyOn(S3Client.prototype, 'destroy');
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    driver.Dispose();

    expect(destroySpy).toHaveBeenCalledTimes(1);
    destroySpy.mockRestore();
  });

  it('is safe to call before the client would ever be used', async () => {
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    expect(() => driver.Dispose()).not.toThrow();
  });

  it('destroys the client created at construction time even without calling initialize()', async () => {
    // The constructor eagerly builds an S3Client from env/config; Dispose() must release
    // that instance even if initialize(config) - which rebuilds the client - was never called.
    const destroySpy = vi.spyOn(S3Client.prototype, 'destroy');
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    driver.Dispose();

    expect(destroySpy).toHaveBeenCalledTimes(1);
    destroySpy.mockRestore();
  });
});

describe('AWSFileStorage configuration and DB-account initialization', () => {
  let savedEnv: Record<string, string | undefined>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    savedEnv = captureAwsEnv();
    clearAwsEnv();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    restoreAwsEnv(savedEnv);
    vi.restoreAllMocks();
  });

  it('constructs without throwing when zero STORAGE_AWS_* env vars are set', async () => {
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');

    expect(() => new AWSFileStorage()).not.toThrow();
    const driver = new AWSFileStorage();
    expect(driver.IsConfigured).toBe(false);
    expect(() => driver.Dispose()).not.toThrow();
  });

  it('configures the driver and S3 client via initialize(dbAccountConfig) without env vars', async () => {
    const destroySpy = vi.spyOn(S3Client.prototype, 'destroy');
    const sendSpy = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      Contents: [],
      CommonPrefixes: [],
    } as never);

    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();
    expect(driver.IsConfigured).toBe(false);

    await driver.initialize({
      accountId: 'acct-db-1',
      accountName: 'DB Configured S3',
      region: 'us-west-2',
      defaultBucket: 'db-configured-bucket',
      accessKeyID: 'AKIA_DB_KEY',
      secretAccessKey: 'db-secret-key',
      keyPrefix: 'tenant-a',
    });

    expect(driver.IsConfigured).toBe(true);
    expect(driver.AccountId).toBe('acct-db-1');
    expect(driver.AccountName).toBe('DB Configured S3');
    expect(driver.GetStorageKey('reports/q4.pdf')).toBe('tenant-a/reports/q4.pdf');

    const listed = await driver.ListObjects('reports/');
    expect(listed).toEqual({ objects: [], prefixes: [] });
    expect(sendSpy).toHaveBeenCalledTimes(1);

    const sentCommand = sendSpy.mock.calls[0][0] as { input: { Bucket: string; Prefix: string } };
    expect(sentCommand.input.Bucket).toBe('db-configured-bucket');
    expect(sentCommand.input.Prefix).toBe('tenant-a/reports/');

    // Pre-auth URL signing works with the DB-configured client (local SigV4 signing, no network)
    const downloadUrl = await driver.CreatePreAuthDownloadUrl('reports/q4.pdf');
    expect(downloadUrl).toContain('db-configured-bucket');
    expect(downloadUrl).toContain('us-west-2');
    expect(downloadUrl).toContain('AKIA_DB_KEY');

    driver.Dispose();
    expect(destroySpy).toHaveBeenCalledTimes(1);
  });

  it('supports camelCase accessKeyId from AWS IAM credential schemas in initialize()', async () => {
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    await driver.initialize({
      accountId: 'acct-iam-1',
      accountName: 'IAM Schema S3',
      region: 'eu-central-1',
      defaultBucket: 'iam-schema-bucket',
      accessKeyId: 'AKIA_CAMEL_CASE',
      secretAccessKey: 'camel-secret',
    });

    expect(driver.IsConfigured).toBe(true);
    const downloadUrl = await driver.CreatePreAuthDownloadUrl('file.txt');
    expect(downloadUrl).toContain('AKIA_CAMEL_CASE');
    expect(downloadUrl).toContain('eu-central-1');
    driver.Dispose();
  });

  it('merges DB config overrides over optional env defaults and destroys the previous S3Client', async () => {
    process.env.STORAGE_AWS_REGION = 'us-east-1';
    process.env.STORAGE_AWS_BUCKET_NAME = 'env-bucket';
    process.env.STORAGE_AWS_ACCESS_KEY_ID = 'AKIA_ENV';
    process.env.STORAGE_AWS_SECRET_ACCESS_KEY = 'env-secret';

    const destroySpy = vi.spyOn(S3Client.prototype, 'destroy');
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    await driver.initialize({
      accountId: 'acct-override',
      accountName: 'Override Bucket Account',
      region: 'ap-southeast-1',
      defaultBucket: 'override-bucket',
    });

    // Previous client from constructor was destroyed before building the new client
    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(driver.IsConfigured).toBe(true);

    const downloadUrl = await driver.CreatePreAuthDownloadUrl('doc.pdf');
    expect(downloadUrl).toContain('override-bucket');
    expect(downloadUrl).toContain('ap-southeast-1');
    expect(downloadUrl).toContain('AKIA_ENV');

    driver.Dispose();
    expect(destroySpy).toHaveBeenCalledTimes(2);
  });

  it('throws a clear configuration error when initialize() receives incomplete AWS credentials', async () => {
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    await expect(
      driver.initialize({
        accountId: 'acct-partial',
        accountName: 'Partial S3',
        region: 'us-east-1',
        accessKeyID: 'AKIA_ONLY',
      })
    ).rejects.toThrow(/AWS S3 storage provider is not configured.*defaultBucket.*secretAccessKey/i);
  });

  it('allows initialize() with only account metadata and throws a clear error when any operation runs', async () => {
    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    await expect(driver.initialize({ accountId: 'acct-empty', accountName: 'Unconfigured S3' })).resolves.toBeUndefined();
    expect(driver.IsConfigured).toBe(false);

    const expectedPattern = /AWS S3 storage provider is not configured/i;
    await expect(driver.ListObjects('/')).rejects.toThrow(expectedPattern);
    await expect(driver.GetObject({ fullPath: 'a.txt' })).rejects.toThrow(expectedPattern);
    await expect(driver.GetObjectMetadata({ fullPath: 'a.txt' })).rejects.toThrow(expectedPattern);
    await expect(driver.GetObjectStream({ fullPath: 'a.txt' })).rejects.toThrow(expectedPattern);
    await expect(driver.PutObject('a.txt', Buffer.from('hi'))).rejects.toThrow(expectedPattern);
    await expect(driver.DeleteObject('a.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.CopyObject('a.txt', 'b.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.MoveObject('a.txt', 'b.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.CreateDirectory('dir/')).rejects.toThrow(expectedPattern);
    await expect(driver.DeleteDirectory('dir/', false)).rejects.toThrow(expectedPattern);
    await expect(driver.DeleteDirectory('dir/', true)).rejects.toThrow(expectedPattern);
    await expect(driver.ObjectExists('a.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.DirectoryExists('dir/')).rejects.toThrow(expectedPattern);
    await expect(driver.CreatePreAuthUploadUrl('a.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.CreatePreAuthDownloadUrl('a.txt')).rejects.toThrow(expectedPattern);
  });

  it('preserves existing env-var-configured usage with and without calling initialize()', async () => {
    process.env.STORAGE_AWS_REGION = 'us-east-1';
    process.env.STORAGE_AWS_BUCKET_NAME = 'env-only-bucket';
    process.env.STORAGE_AWS_ACCESS_KEY_ID = 'AKIA_ENV_ONLY';
    process.env.STORAGE_AWS_SECRET_ACCESS_KEY = 'env-only-secret';
    process.env.STORAGE_AWS_KEY_PREFIX = 'env-prefix';

    const sendSpy = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      Contents: [],
      CommonPrefixes: [],
    } as never);

    const { AWSFileStorage } = await import('../drivers/AWSFileStorage');
    const driver = new AWSFileStorage();

    expect(driver.IsConfigured).toBe(true);
    await driver.ListObjects('folder/');
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const firstCmd = sendSpy.mock.calls[0][0] as { input: { Bucket: string; Prefix: string } };
    expect(firstCmd.input.Bucket).toBe('env-only-bucket');
    expect(firstCmd.input.Prefix).toBe('env-prefix/folder/');

    // Calling initialize() with no config preserves env-configured client
    await driver.initialize();
    expect(driver.IsConfigured).toBe(true);
    const downloadUrl = await driver.CreatePreAuthDownloadUrl('folder/item.pdf');
    expect(downloadUrl).toContain('env-only-bucket');
    expect(downloadUrl).toContain('AKIA_ENV_ONLY');

    driver.Dispose();
  });
});
