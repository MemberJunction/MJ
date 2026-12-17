/**
 * Unit tests for the MJStorage utility functions.
 * These tests focus on the initializeDriverWithAccountCredentials function
 * which is the core enterprise model for initializing storage drivers.
 */

import { vi } from 'vitest';
import {
  FileStorageBase,
  StorageProviderConfig,
  StorageListResult,
  CreatePreAuthUploadUrlPayload,
  StorageObjectMetadata,
  GetObjectParams,
  GetObjectMetadataParams,
  FileSearchResultSet,
  FileSearchOptions,
} from '../generic/FileStorageBase';
import { MJGlobal, ClassFactory } from '@memberjunction/global';
import { RegisterClass } from '@memberjunction/global';

// Mock the external dependencies
vi.mock('@memberjunction/global', async () => {
  const actualGlobal = await vi.importActual('@memberjunction/global');
  return {
    ...actualGlobal,
    MJGlobal: {
      Instance: {
        ClassFactory: {
          CreateInstance: vi.fn(),
          TryCreateInstance: vi.fn(),
          GetAllRegistrations: vi.fn(() => []),
        },
      },
    },
  };
});

vi.mock('@memberjunction/credentials', () => ({
  CredentialEngine: {
    Instance: {
      Config: vi.fn().mockResolvedValue(undefined),
      getCredentialById: vi.fn(),
      getCredential: vi.fn(),
    },
  },
}));

vi.mock('@memberjunction/core', () => ({
  LogStatus: vi.fn(),
  UserInfo: class MockUserInfo {
    ID = 'test-user-id';
    Name = 'Test User';
  },
}));

// Create a concrete implementation of FileStorageBase for testing
class MockFileStorageDriver extends FileStorageBase {
  protected readonly providerName = 'MockProvider';

  public initializeCalledWith: StorageProviderConfig | null = null;
  private _isConfigured = false;

  public async initialize(config: StorageProviderConfig): Promise<void> {
    await super.initialize(config);
    this.initializeCalledWith = config;
    this._isConfigured = true;
  }

  public get IsConfigured(): boolean {
    return this._isConfigured;
  }

  // Implement all abstract methods with minimal implementations
  public async CreatePreAuthUploadUrl(objectName: string): Promise<CreatePreAuthUploadUrlPayload> {
    return { UploadUrl: `https://mock.upload.url/${objectName}` };
  }

  public async CreatePreAuthDownloadUrl(objectName: string): Promise<string> {
    return `https://mock.download.url/${objectName}`;
  }

  public async MoveObject(oldObjectName: string, newObjectName: string): Promise<boolean> {
    return true;
  }

  public async DeleteObject(objectName: string): Promise<boolean> {
    return true;
  }

  public async ListObjects(prefix: string, delimiter?: string): Promise<StorageListResult> {
    return { objects: [], prefixes: [] };
  }

  public async CreateDirectory(directoryPath: string): Promise<boolean> {
    return true;
  }

  public async DeleteDirectory(directoryPath: string, recursive?: boolean): Promise<boolean> {
    return true;
  }

  public async GetObjectMetadata(params: GetObjectMetadataParams): Promise<StorageObjectMetadata> {
    return {
      name: 'test.txt',
      path: '/',
      fullPath: '/test.txt',
      size: 100,
      contentType: 'text/plain',
      lastModified: new Date(),
      isDirectory: false,
    };
  }

  public async GetObject(params: GetObjectParams): Promise<Buffer> {
    return Buffer.from('test content');
  }

  public async PutObject(objectName: string, data: Buffer, contentType?: string, metadata?: Record<string, string>): Promise<boolean> {
    return true;
  }

  public async CopyObject(sourceObjectName: string, destinationObjectName: string): Promise<boolean> {
    return true;
  }

  public async ObjectExists(objectName: string): Promise<boolean> {
    return true;
  }

  public async DirectoryExists(directoryPath: string): Promise<boolean> {
    return true;
  }

  public async SearchFiles(query: string, options?: FileSearchOptions): Promise<FileSearchResultSet> {
    return { results: [], hasMore: false };
  }
}

describe('initializeDriverWithAccountCredentials', () => {
  let mockDriver: MockFileStorageDriver;
  let mockAccountEntity: {
    ID: string;
    Name: string;
    CredentialID: string | null;
  };
  let mockProviderEntity: {
    Name: string;
    ServerDriverKey: string;
    Configuration: string | null;
  };
  let mockContextUser: { ID: string; Name: string };

  beforeEach(() => {
    // Reset all mocks
    vi.clearAllMocks();

    // Create fresh mock instances
    mockDriver = new MockFileStorageDriver();

    // Setup the ClassFactory to resolve our mock driver for the provider's ServerDriverKey.
    (MJGlobal.Instance.ClassFactory.TryCreateInstance as ReturnType<typeof vi.fn>).mockReturnValue({
      Resolved: true,
      Instance: mockDriver,
    });
    (MJGlobal.Instance.ClassFactory.GetAllRegistrations as ReturnType<typeof vi.fn>).mockReturnValue([]);

    mockAccountEntity = {
      ID: 'account-123',
      Name: 'Test Storage Account',
      CredentialID: null,
    };

    mockProviderEntity = {
      Name: 'Test Provider',
      ServerDriverKey: 'TestDriver',
      Configuration: null,
    };

    mockContextUser = {
      ID: 'user-123',
      Name: 'Test User',
    };
  });

  describe('driver creation', () => {
    it('should create a driver instance using the provider ServerDriverKey', async () => {
      // Import the function we're testing
      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(FileStorageBase, 'TestDriver');
    });

    // ── Fail-fast on an unresolved ServerDriverKey ────────────────────────────────────────────
    // The regression these guard: `CreateInstance` falls back to the anchor base for an
    // unregistered key, so resolution used to "succeed" with a FileStorageBase whose every method
    // is undefined. The misconfiguration then surfaced far away as
    // `driver.GetObject is not a function`. Resolution must fail HERE, and say enough to fix it.
    it('should throw when the ServerDriverKey resolves to no registered driver', async () => {
      (MJGlobal.Instance.ClassFactory.TryCreateInstance as ReturnType<typeof vi.fn>).mockReturnValue({
        Resolved: false,
        Instance: null,
        Reason: 'no registration found',
      });

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await expect(
        InitializeDriverWithAccountCredentials({
          accountEntity: mockAccountEntity as any,
          providerEntity: mockProviderEntity as any,
          contextUser: mockContextUser as any,
        }),
      ).rejects.toThrow(/no file storage driver is registered for ServerDriverKey 'TestDriver'/);
    });

    it('should throw rather than return the base-class fallback instance', async () => {
      // The exact historical shape: NOT resolved, but an instance (the hollow base) is offered.
      (MJGlobal.Instance.ClassFactory.TryCreateInstance as ReturnType<typeof vi.fn>).mockReturnValue({
        Resolved: false,
        Instance: { some: 'hollow base instance' },
        Reason: 'fell back to FileStorageBase',
      });

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await expect(
        InitializeDriverWithAccountCredentials({
          accountEntity: mockAccountEntity as any,
          providerEntity: mockProviderEntity as any,
          contextUser: mockContextUser as any,
        }),
      ).rejects.toThrow(/no file storage driver is registered/);
    });

    it('should name the provider and the keys that ARE registered so the fix is obvious', async () => {
      (MJGlobal.Instance.ClassFactory.TryCreateInstance as ReturnType<typeof vi.fn>).mockReturnValue({
        Resolved: false,
        Instance: null,
      });
      (MJGlobal.Instance.ClassFactory.GetAllRegistrations as ReturnType<typeof vi.fn>).mockReturnValue([
        { Key: 'Azure Blob Storage' },
        { Key: 'AWS S3 Storage' },
        { Key: null },
      ]);

      const { ResolveStorageDriver } = await import('../util');

      expect(() => ResolveStorageDriver({ ...mockProviderEntity, ID: 'provider-999' } as any)).toThrow(
        /provider "Test Provider", ID provider-999/,
      );
      expect(() => ResolveStorageDriver({ ...mockProviderEntity, ID: 'provider-999' } as any)).toThrow(
        /Registered driver keys: 'AWS S3 Storage', 'Azure Blob Storage'/,
      );
    });

    it('should report "(none)" when no drivers are registered at all', async () => {
      (MJGlobal.Instance.ClassFactory.TryCreateInstance as ReturnType<typeof vi.fn>).mockReturnValue({
        Resolved: false,
        Instance: null,
      });
      (MJGlobal.Instance.ClassFactory.GetAllRegistrations as ReturnType<typeof vi.fn>).mockReturnValue([]);

      const { ResolveStorageDriver } = await import('../util');

      expect(() => ResolveStorageDriver(mockProviderEntity as any)).toThrow(/Registered driver keys: \(none\)/);
    });
  });

  describe('account information', () => {
    it('should pass accountId from the account entity to the driver', async () => {
      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      expect(mockDriver.initializeCalledWith).toBeDefined();
      expect(mockDriver.initializeCalledWith!.accountId).toBe('account-123');
    });

    it('should pass accountName from the account entity to the driver', async () => {
      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      expect(mockDriver.initializeCalledWith).toBeDefined();
      expect(mockDriver.initializeCalledWith!.accountName).toBe('Test Storage Account');
    });
  });

  describe('credential handling', () => {
    it('should use Credential Engine when account has a CredentialID', async () => {
      const { CredentialEngine } = await import('@memberjunction/credentials');

      mockAccountEntity.CredentialID = 'credential-456';

      // Setup credential engine mocks
      (CredentialEngine.Instance.getCredentialById as ReturnType<typeof vi.fn>).mockReturnValue({
        ID: 'credential-456',
        Name: 'Test Credential',
      });

      (CredentialEngine.Instance.getCredential as ReturnType<typeof vi.fn>).mockResolvedValue({
        values: {
          accessKey: 'test-access-key',
          secretKey: 'test-secret-key',
          bucket: 'test-bucket',
        },
      });

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      // Verify Credential Engine was configured
      expect(CredentialEngine.Instance.Config).toHaveBeenCalledWith(false, mockContextUser);

      // Verify credential was looked up by ID
      expect(CredentialEngine.Instance.getCredentialById).toHaveBeenCalledWith('credential-456');

      // Verify getCredential was called with correct parameters
      expect(CredentialEngine.Instance.getCredential).toHaveBeenCalledWith(
        'Test Credential',
        expect.objectContaining({
          credentialId: 'credential-456',
          contextUser: mockContextUser,
          subsystem: 'FileStorage',
        }),
      );
    });

    it('should merge credential values with account info in driver config', async () => {
      const { CredentialEngine } = await import('@memberjunction/credentials');

      mockAccountEntity.CredentialID = 'credential-456';

      (CredentialEngine.Instance.getCredentialById as ReturnType<typeof vi.fn>).mockReturnValue({
        ID: 'credential-456',
        Name: 'Test Credential',
      });

      (CredentialEngine.Instance.getCredential as ReturnType<typeof vi.fn>).mockResolvedValue({
        values: {
          accessKey: 'decrypted-access-key',
          secretKey: 'decrypted-secret-key',
          region: 'us-west-2',
        },
      });

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      // Verify driver was initialized with merged config
      expect(mockDriver.initializeCalledWith).toMatchObject({
        accountId: 'account-123',
        accountName: 'Test Storage Account',
        accessKey: 'decrypted-access-key',
        secretKey: 'decrypted-secret-key',
        region: 'us-west-2',
      });

      // Verify that onTokenRefresh callback was added
      expect(mockDriver.initializeCalledWith.onTokenRefresh).toBeDefined();
      expect(typeof mockDriver.initializeCalledWith.onTokenRefresh).toBe('function');
    });

    it('should throw error if credential lookup fails', async () => {
      const { CredentialEngine } = await import('@memberjunction/credentials');

      mockAccountEntity.CredentialID = 'credential-456';

      // Return null to simulate credential not found
      (CredentialEngine.Instance.getCredentialById as ReturnType<typeof vi.fn>).mockReturnValue(null);

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await expect(
        InitializeDriverWithAccountCredentials({
          accountEntity: mockAccountEntity as any,
          providerEntity: mockProviderEntity as any,
          contextUser: mockContextUser as any,
        }),
      ).rejects.toThrow(/Credential with ID credential-456 not found/);
    });
  });

  describe('fallback to provider configuration', () => {
    it('should use provider Configuration when no CredentialID', async () => {
      mockAccountEntity.CredentialID = null;
      mockProviderEntity.Configuration = JSON.stringify({
        defaultBucket: 'provider-default-bucket',
        defaultRegion: 'us-east-1',
      });

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      // Verify driver was initialized with provider config merged with account info
      expect(mockDriver.initializeCalledWith).toEqual({
        accountId: 'account-123',
        accountName: 'Test Storage Account',
        defaultBucket: 'provider-default-bucket',
        defaultRegion: 'us-east-1',
      });
    });

    it('should initialize with just account info when no credential or provider config', async () => {
      mockAccountEntity.CredentialID = null;
      mockProviderEntity.Configuration = null;

      const { InitializeDriverWithAccountCredentials } = await import('../util');

      await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      // Verify driver was initialized with only account info
      expect(mockDriver.initializeCalledWith).toEqual({
        accountId: 'account-123',
        accountName: 'Test Storage Account',
      });
    });
  });

  describe('ResolveAccountStorageConfig', () => {
    it('returns the decrypted credential values without initializing a driver', async () => {
      const { CredentialEngine } = await import('@memberjunction/credentials');
      mockAccountEntity.CredentialID = 'credential-789';
      (CredentialEngine.Instance.getCredentialById as ReturnType<typeof vi.fn>).mockReturnValue({ ID: 'credential-789', Name: 'Recordings S3' });
      (CredentialEngine.Instance.getCredential as ReturnType<typeof vi.fn>).mockResolvedValue({
        values: { defaultBucket: 'recordings', region: 'us-east-1' },
      });

      const { ResolveAccountStorageConfig } = await import('../util');
      const config = await ResolveAccountStorageConfig({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      expect(config).toEqual({ Source: 'Credential', Values: { defaultBucket: 'recordings', region: 'us-east-1' } });
      expect(mockDriver.initializeCalledWith).toBeNull();
    });

    it('falls back to the provider Configuration, then to nothing', async () => {
      const { ResolveAccountStorageConfig } = await import('../util');
      const options = () => ({ accountEntity: mockAccountEntity as any, providerEntity: mockProviderEntity as any, contextUser: mockContextUser as any });

      mockProviderEntity.Configuration = JSON.stringify({ defaultBucket: 'from-provider' });
      expect(await ResolveAccountStorageConfig(options())).toEqual({ Source: 'ProviderConfiguration', Values: { defaultBucket: 'from-provider' } });

      mockProviderEntity.Configuration = null;
      expect(await ResolveAccountStorageConfig(options())).toEqual({ Source: 'None', Values: {} });
    });
  });

  describe('return value', () => {
    it('should return the initialized driver', async () => {
      const { InitializeDriverWithAccountCredentials } = await import('../util');

      const result = await InitializeDriverWithAccountCredentials({
        accountEntity: mockAccountEntity as any,
        providerEntity: mockProviderEntity as any,
        contextUser: mockContextUser as any,
      });

      expect(result).toBe(mockDriver);
      expect(mockDriver.IsConfigured).toBe(true);
    });
  });
});
