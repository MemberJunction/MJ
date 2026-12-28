/**
 * Unit tests for GoogleFileStorage optional env configuration, DB-credential
 * initialization, and unconfigured operation errors.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ClearStorageConfig } from '../config';

const GCS_ENV_KEYS = [
  'STORAGE_GOOGLE_KEY_JSON',
  'STORAGE_GOOGLE_BUCKET_NAME',
  'STORAGE_GOOGLE_CLOUD_DEFAULT_BUCKET',
  'STORAGE_GOOGLE_CLOUD_PROJECT_ID',
  'STORAGE_GOOGLE_CLOUD_KEY_FILENAME',
] as const;

function captureGcsEnv(): Record<string, string | undefined> {
  const snapshot: Record<string, string | undefined> = {};
  for (const key of GCS_ENV_KEYS) {
    snapshot[key] = process.env[key];
  }
  return snapshot;
}

function restoreGcsEnv(snapshot: Record<string, string | undefined>): void {
  for (const key of GCS_ENV_KEYS) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  ClearStorageConfig();
}

function clearGcsEnv(): void {
  for (const key of GCS_ENV_KEYS) {
    delete process.env[key];
  }
  ClearStorageConfig();
}

describe('GoogleFileStorage configuration and DB-account initialization', () => {
  let savedEnv: Record<string, string | undefined>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    savedEnv = captureGcsEnv();
    clearGcsEnv();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    restoreGcsEnv(savedEnv);
    vi.restoreAllMocks();
  });

  it('constructs without throwing when zero STORAGE_GOOGLE_* env vars are set', async () => {
    const { GoogleFileStorage } = await import('../drivers/GoogleFileStorage');

    expect(() => new GoogleFileStorage()).not.toThrow();
    const driver = new GoogleFileStorage();
    expect(driver.IsConfigured).toBe(false);
  });

  it('configures the driver via initialize(dbAccountConfig) without env vars', async () => {
    const { GoogleFileStorage } = await import('../drivers/GoogleFileStorage');
    const driver = new GoogleFileStorage();
    expect(driver.IsConfigured).toBe(false);

    await driver.initialize({
      accountId: 'gcs-db-1',
      accountName: 'DB Configured GCS',
      keyJSON: JSON.stringify({
        type: 'service_account',
        client_email: 'test@example.iam.gserviceaccount.com',
        private_key: 'dummy-key',
      }),
      projectID: 'test-project',
      defaultBucket: 'db-gcs-bucket',
    });

    expect(driver.IsConfigured).toBe(true);
    expect(driver.AccountId).toBe('gcs-db-1');
    expect(driver.AccountName).toBe('DB Configured GCS');
  });

  it('throws a clear configuration error when initialize() receives incomplete GCS config', async () => {
    const { GoogleFileStorage } = await import('../drivers/GoogleFileStorage');
    const driver = new GoogleFileStorage();

    await expect(
      driver.initialize({
        accountId: 'gcs-partial',
        accountName: 'Partial GCS',
        defaultBucket: 'only-bucket',
      })
    ).rejects.toThrow(/Google Cloud Storage provider is not configured/i);
  });

  it('throws a clear configuration error when calling operations on an unconfigured driver', async () => {
    const { GoogleFileStorage } = await import('../drivers/GoogleFileStorage');
    const driver = new GoogleFileStorage();

    await expect(driver.initialize({ accountId: 'gcs-empty', accountName: 'Unconfigured GCS' })).resolves.toBeUndefined();
    expect(driver.IsConfigured).toBe(false);

    const expectedPattern = /Google Cloud Storage provider is not configured/i;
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
    await expect(driver.ObjectExists('a.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.DirectoryExists('dir/')).rejects.toThrow(expectedPattern);
    await expect(driver.CreatePreAuthUploadUrl('a.txt')).rejects.toThrow(expectedPattern);
    await expect(driver.CreatePreAuthDownloadUrl('a.txt')).rejects.toThrow(expectedPattern);
  });

  it('preserves existing env-var-configured usage without calling initialize()', async () => {
    process.env.STORAGE_GOOGLE_KEY_JSON = JSON.stringify({
      type: 'service_account',
      client_email: 'env@example.iam.gserviceaccount.com',
      private_key: 'dummy-key',
    });
    process.env.STORAGE_GOOGLE_BUCKET_NAME = 'env-gcs-bucket';

    const { GoogleFileStorage } = await import('../drivers/GoogleFileStorage');
    const driver = new GoogleFileStorage();

    expect(driver.IsConfigured).toBe(true);
    await driver.initialize();
    expect(driver.IsConfigured).toBe(true);
  });
});
