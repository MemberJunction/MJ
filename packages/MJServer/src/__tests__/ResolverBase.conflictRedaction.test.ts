import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLogError } = vi.hoisted(() => ({
  mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/encryption', () => ({ EncryptionEngine: { Instance: {} } }));
vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, LogError: mockLogError };
});

import { BaseEntity, EntityInfo, UserInfo, type IEntityDataProvider, type IMetadataProvider } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';

interface OldValueEntry {
  Key: string;
  Value: unknown;
}

interface ConflictTestInput {
  OldValues___: OldValueEntry[];
  [key: string]: unknown;
}

interface SavedErrorLogRecord {
  Code?: string;
  Message?: string;
  Status?: string;
  Category?: string;
  CreatedBy?: string;
}

class ProbeResolver extends ResolverBase {
  public async TestAndSet(
    entityObject: BaseEntity,
    input: ConflictTestInput,
    contextUser: UserInfo,
  ): Promise<void> {
    const clientNewValues: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      if (k !== 'OldValues___') {
        clientNewValues[k] = v;
      }
    }
    await this.TestAndSetClientOldValuesToDBValues(input, clientNewValues, entityObject, contextUser);
  }
}

class ProbeEntity extends BaseEntity {}

const probe = new ProbeResolver();
const entityId = 'E0000000-0000-4000-8000-000000000099';
const credentialId = '33333333-4444-5555-6666-777777777777';
const dbToken = 'decrypted-plaintext-token';
const dbApiSecret = 'decrypted-plaintext-api-secret';

const credentialEntityInfo = new EntityInfo({
  ID: entityId,
  Name: 'Probe Credentials',
  BaseTable: 'ProbeCredential',
  BaseView: 'vwProbeCredentials',
  SchemaName: '__mj',
  Status: 'Active',
  Fields: [
    {
      ID: 'C-1',
      EntityID: entityId,
      Name: 'ID',
      Type: 'uniqueidentifier',
      IsPrimaryKey: true,
      AllowsNull: false,
      AllowUpdateAPI: false,
      IsVirtual: false,
      Sequence: 1,
      Status: 'Active',
    },
    {
      ID: 'C-2',
      EntityID: entityId,
      Name: 'Name',
      Type: 'nvarchar',
      IsPrimaryKey: false,
      AllowsNull: false,
      AllowUpdateAPI: true,
      IsVirtual: false,
      Sequence: 2,
      Status: 'Active',
    },
    {
      ID: 'C-3',
      EntityID: entityId,
      Name: 'Token',
      Type: 'nvarchar',
      IsPrimaryKey: false,
      AllowsNull: true,
      AllowUpdateAPI: true,
      IsVirtual: false,
      Sequence: 3,
      Status: 'Active',
      Encrypt: true,
      AllowDecryptInAPI: true,
      SendEncryptedValue: false,
    },
    {
      ID: 'C-4',
      EntityID: entityId,
      Name: 'API Secret',
      Type: 'nvarchar',
      IsPrimaryKey: false,
      AllowsNull: true,
      AllowUpdateAPI: true,
      IsVirtual: false,
      Sequence: 4,
      Status: 'Active',
      Encrypt: true,
      AllowDecryptInAPI: false,
      SendEncryptedValue: false,
    },
  ],
});

function createLoadedCredential(errorLogSaves: SavedErrorLogRecord[]): { entity: BaseEntity; user: UserInfo } {
  const fakeProvider = {
    Entities: [credentialEntityInfo],
    GetEntityObject: async () => {
      const errEntity: SavedErrorLogRecord & { Save: () => Promise<boolean> } = {
        Save: async () => {
          errorLogSaves.push({
            Code: errEntity.Code,
            Message: errEntity.Message,
            Status: errEntity.Status,
            Category: errEntity.Category,
            CreatedBy: errEntity.CreatedBy,
          });
          return true;
        },
      };
      return errEntity;
    },
  } as unknown as IMetadataProvider & IEntityDataProvider;

  const entity = new ProbeEntity(credentialEntityInfo, fakeProvider);
  entity.SetMany(
    { ID: credentialId, Name: 'Vendor key', Token: dbToken, 'API Secret': dbApiSecret },
    true,
  );
  const user = new UserInfo(null, {
    ID: 'u-1',
    Name: 'Probe',
    Email: 'probe@example.test',
    IsActive: true,
    UserRoles: [],
  });
  return { entity, user };
}

describe('ResolverBase.TestAndSetClientOldValuesToDBValues encrypted field redaction', () => {
  beforeEach(() => {
    mockLogError.mockClear();
  });

  it('redacts encrypted field values from console.warn, LogError, and MJ: Error Logs on conflict', async () => {
    const errorLogSaves: SavedErrorLogRecord[] = [];
    const { entity, user } = createLoadedCredential(errorLogSaves);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const clientStaleToken = 'client-stale-token';
    const clientNewToken = 'client-new-token';

    try {
      await probe.TestAndSet(
        entity,
        {
          ID: credentialId,
          Token: clientNewToken,
          OldValues___: [
            { Key: 'ID', Value: credentialId },
            { Key: 'Token', Value: clientStaleToken },
          ],
        },
        user,
      );

      expect(warn).toHaveBeenCalledTimes(1);
      const warnText = warn.mock.calls[0].map(String).join(' ');
      expect(warnText).toContain('Token');
      expect(warnText).toContain(ENCRYPTED_SENTINEL);

      expect(mockLogError).toHaveBeenCalledTimes(1);
      const logErrorText = JSON.stringify(mockLogError.mock.calls[0]);
      expect(logErrorText).toContain('Token');
      expect(logErrorText).toContain(ENCRYPTED_SENTINEL);

      expect(errorLogSaves).toHaveLength(1);
      const savedMessage = String(errorLogSaves[0].Message);
      expect(savedMessage).toContain('Token');
      expect(savedMessage).toContain(ENCRYPTED_SENTINEL);

      const allOutputs = [warnText, logErrorText, savedMessage].join('\n');
      for (const secret of [dbToken, clientStaleToken, clientNewToken]) {
        expect(allOutputs).not.toContain(secret);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('redacts encrypted fields with spaces in Name (CodeName lookup) and non-overlapping encrypted DB differences while keeping plain fields', async () => {
    const errorLogSaves: SavedErrorLogRecord[] = [];
    const { entity, user } = createLoadedCredential(errorLogSaves);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const clientStaleApiSecret = 'client-stale-api-secret';
    const clientNewApiSecret = 'client-new-api-secret';

    try {
      await probe.TestAndSet(
        entity,
        {
          ID: credentialId,
          Name: 'Updated name',
          API_Secret: clientNewApiSecret,
          OldValues___: [
            { Key: 'ID', Value: credentialId },
            { Key: 'Name', Value: 'Stale name' },
            { Key: 'API_Secret', Value: clientStaleApiSecret },
            { Key: 'Token', Value: 'stale-non-overlapping-token' },
          ],
        },
        user,
      );

      expect(warn).toHaveBeenCalledTimes(1);
      const warnText = warn.mock.calls[0].map(String).join(' ');

      expect(mockLogError).toHaveBeenCalledTimes(1);
      const logErrorText = JSON.stringify(mockLogError.mock.calls[0]);

      expect(errorLogSaves).toHaveLength(1);
      const savedMessage = String(errorLogSaves[0].Message);

      for (const output of [warnText, logErrorText, savedMessage]) {
        expect(output).toContain('API_Secret');
        expect(output).toContain('Token');
        expect(output).toContain(ENCRYPTED_SENTINEL);
        expect(output).toContain('Stale name');
        expect(output).toContain('Updated name');
        expect(output).toContain('Vendor key');
        for (const secret of [
          dbToken,
          dbApiSecret,
          clientStaleApiSecret,
          clientNewApiSecret,
          'stale-non-overlapping-token',
        ]) {
          expect(output).not.toContain(secret);
        }
      }
    } finally {
      warn.mockRestore();
    }
  });
});
