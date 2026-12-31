import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

vi.mock('@memberjunction/actions', () => {
  class BaseAction {}
  class BaseOAuthAction extends BaseAction {
    protected get oauthParams(): Array<{ Name: string; Type: string; Value: unknown }> {
      return [{ Name: 'CompanyIntegrationID', Type: 'Input', Value: null }];
    }
  }
  class OAuth2Manager {}
  return { BaseAction, BaseOAuthAction, OAuth2Manager };
});

vi.mock('@memberjunction/global', () => ({
  RegisterClass: () => (target: unknown) => target,
  UUIDsEqual: (a: string, b: string) => a === b,
}));

vi.mock('@memberjunction/credentials', () => ({
  CredentialEngine: { Instance: { Config: vi.fn(), Credentials: [], getCredential: vi.fn() } },
}));

vi.mock('@memberjunction/core', () => ({
  UserInfo: class UserInfo {},
  Metadata: vi.fn(),
  LogStatus: vi.fn(),
  LogError: vi.fn(),
  RunView: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
  MJCompanyIntegrationEntity: class MJCompanyIntegrationEntity {},
  MJIntegrationEntity: class MJIntegrationEntity {},
}));

vi.mock('@memberjunction/actions-base', () => ({
  ActionParam: class ActionParam {},
}));

import * as BufferActionExports from '../providers/buffer/actions/index';

interface MetadataParamRecord {
  fields?: {
    Name?: string;
    Type?: string;
    ValueType?: string;
    IsRequired?: boolean;
    IsArray?: boolean;
    ValueSchema?: { type?: string };
  };
  primaryKey?: { ID?: string };
  deleteRecord?: { delete?: boolean; deletedAt?: string };
}

interface MetadataResultCodeRecord {
  fields?: { ResultCode?: string; IsSuccess?: boolean };
  primaryKey?: { ID?: string };
  deleteRecord?: { delete?: boolean; deletedAt?: string };
}

interface MetadataActionRecord {
  fields?: { Name?: string; DriverClass?: string };
  primaryKey?: { ID?: string };
  relatedEntities?: {
    'MJ: Action Params'?: MetadataParamRecord[];
    'MJ: Action Result Codes'?: MetadataResultCodeRecord[];
  };
}

type BufferActionCtor = { new (): { Params: Array<{ Name: string; Type: string }> } };

const __dirname = dirname(fileURLToPath(import.meta.url));
const METADATA_FILE = resolve(__dirname, '../../../../../../metadata/actions/.biz-apps-social.json');

// Derive the Buffer action registry directly from providers/buffer/actions/index.ts exports.
const BUFFER_CLASSES: Record<string, BufferActionCtor> = Object.fromEntries(
  Object.entries(BufferActionExports).filter(
    ([name, val]) => name.startsWith('Buffer') && name.endsWith('Action') && typeof val === 'function',
  ),
) as Record<string, BufferActionCtor>;

const OBJECT_PARAM_NAMES = new Set([
  'PlatformMetadata',
  'CreatedPosts',
  'Summary',
  'Posts',
  'Channels',
  'Analytics',
]);

const ARRAY_PARAM_NAMES = new Set([
  'ChannelIDs',
  'ImageURLs',
  'VideoURLs',
  'PostIDs',
  'Hashtags',
  'CreatedPosts',
  'Posts',
  'Channels',
]);

const REQUIRED_PARAMS_BY_DRIVER: Record<string, ReadonlySet<string>> = {
  BufferCreatePostAction: new Set(['CompanyIntegrationID', 'ChannelIDs']),
  BufferDeletePostAction: new Set(['CompanyIntegrationID', 'PostID']),
  BufferGetChannelsAction: new Set(['CompanyIntegrationID']),
  BufferGetPendingPostsAction: new Set(['CompanyIntegrationID']),
  BufferGetSentPostsAction: new Set(['CompanyIntegrationID']),
  BufferSearchPostsAction: new Set(['CompanyIntegrationID']),
  BufferGetAnalyticsAction: new Set(['CompanyIntegrationID']),
  BufferReorderQueueAction: new Set(['CompanyIntegrationID']),
};

const EXPECTED_VALUE_SCHEMA_TYPE: Record<string, string> = {
  PostNow: 'boolean',
  AddToTop: 'boolean',
  Limit: 'integer',
  Offset: 'integer',
};

const COMMON_GQL_CODES = [
  'SUCCESS',
  'MISSING_PARAM',
  'INVALID_TOKEN',
  'INVALID_CREDENTIAL',
  'INSUFFICIENT_PERMISSIONS',
  'POST_NOT_FOUND',
  'RATE_LIMIT',
  'TIMEOUT',
  'PLATFORM_ERROR',
];

const EXPECTED_RESULT_CODES_BY_DRIVER: Record<string, string[]> = {
  BufferCreatePostAction: [...COMMON_GQL_CODES, 'INVALID_MEDIA', 'CREATE_FAILED'],
  BufferDeletePostAction: [...COMMON_GQL_CODES, 'DELETE_FAILED'],
  BufferGetChannelsAction: [...COMMON_GQL_CODES],
  BufferGetPendingPostsAction: [...COMMON_GQL_CODES],
  BufferGetSentPostsAction: [...COMMON_GQL_CODES],
  BufferSearchPostsAction: [...COMMON_GQL_CODES],
  BufferGetAnalyticsAction: ['NOT_SUPPORTED'],
  BufferReorderQueueAction: ['NOT_SUPPORTED'],
};

describe('Buffer action metadata parity (.biz-apps-social.json)', () => {
  const allActions = JSON.parse(readFileSync(METADATA_FILE, 'utf8')) as MetadataActionRecord[];
  const bufferActions = allActions.filter((a) => (a.fields?.Name ?? '').includes('(Buffer)'));

  it('covers all 8 Buffer actions derived from exports with valid DriverClass registrations', () => {
    expect(Object.keys(BUFFER_CLASSES)).toHaveLength(8);
    expect(bufferActions).toHaveLength(8);
    const driverClasses = bufferActions.map((a) => a.fields?.DriverClass).sort();
    expect(driverClasses).toEqual(Object.keys(BUFFER_CLASSES).sort());

    const getProfiles = bufferActions.find((a) => a.fields?.Name === 'Get Profiles (Buffer)');
    expect(getProfiles?.fields?.DriverClass).toBe('BufferGetChannelsAction');
  });

  it('matches every active MJ: Action Params name, Type, IsRequired, IsArray, ValueType, and ValueSchema 1-to-1 and commits no deletedAt timestamps', () => {
    for (const actionRec of bufferActions) {
      const driverClass = actionRec.fields?.DriverClass ?? '';
      const Ctor = BUFFER_CLASSES[driverClass];
      expect(Ctor, `Missing exported class for ${driverClass}`).toBeDefined();

      const instance = new Ctor();
      const expected = instance.Params.map((p) => `${p.Type}:${p.Name}`).sort();
      const requiredSet = REQUIRED_PARAMS_BY_DRIVER[driverClass];
      expect(requiredSet, `Missing required param spec for ${driverClass}`).toBeDefined();

      const paramRows = actionRec.relatedEntities?.['MJ: Action Params'] ?? [];
      for (const p of paramRows) {
        if (p.deleteRecord?.delete) {
          expect(p.deleteRecord.deletedAt, `Never commit deletedAt on ${actionRec.fields?.Name} -> ${p.fields?.Name}`).toBeUndefined();
          continue;
        }
        const pName = p.fields?.Name ?? '';
        const expectedRequired = requiredSet.has(pName);
        expect(p.fields?.IsRequired, `IsRequired mismatch on ${actionRec.fields?.Name} -> ${pName}`).toBe(expectedRequired);

        const expectedIsArray = ARRAY_PARAM_NAMES.has(pName);
        expect(p.fields?.IsArray, `IsArray mismatch on ${actionRec.fields?.Name} -> ${pName}`).toBe(expectedIsArray);

        const expectedValueType = OBJECT_PARAM_NAMES.has(pName) ? 'Simple Object' : 'Scalar';
        expect(p.fields?.ValueType, `ValueType mismatch on ${actionRec.fields?.Name} -> ${pName}`).toBe(expectedValueType);

        const expectedSchemaType = EXPECTED_VALUE_SCHEMA_TYPE[pName];
        if (expectedSchemaType) {
          expect(p.fields?.ValueSchema?.type, `ValueSchema.type mismatch on ${actionRec.fields?.Name} -> ${pName}`).toBe(expectedSchemaType);
        }
      }

      const active = paramRows
        .filter((p) => !p.deleteRecord?.delete)
        .map((p) => `${p.fields?.Type}:${p.fields?.Name}`)
        .sort();

      expect(active, `Param mismatch on ${actionRec.fields?.Name} (${driverClass})`).toEqual(expected);
    }
  });

  it('matches active MJ: Action Result Codes bidirectionally (exact set) and commits no deletedAt timestamps', () => {
    for (const actionRec of bufferActions) {
      const driverClass = actionRec.fields?.DriverClass ?? '';
      const expectedCodes = EXPECTED_RESULT_CODES_BY_DRIVER[driverClass];
      expect(expectedCodes, `Missing expected result code list for ${driverClass}`).toBeDefined();

      const rcRows = actionRec.relatedEntities?.['MJ: Action Result Codes'] ?? [];
      for (const rc of rcRows) {
        if (rc.deleteRecord?.delete) {
          expect(rc.deleteRecord.deletedAt, `Never commit deletedAt on ${actionRec.fields?.Name} -> ${rc.fields?.ResultCode}`).toBeUndefined();
        }
      }

      const activeDeclared = rcRows
        .filter((rc) => !rc.deleteRecord?.delete)
        .map((rc) => rc.fields?.ResultCode ?? '')
        .sort();

      expect(activeDeclared, `ResultCode mismatch on ${actionRec.fields?.Name} (${driverClass})`).toEqual(
        [...expectedCodes].sort(),
      );
    }
  });
});
