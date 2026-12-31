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
  fields?: { Name?: string; Type?: string; ValueType?: string; IsRequired?: boolean };
  primaryKey?: { ID?: string };
  deleteRecord?: { delete?: boolean; deletedAt?: string };
}

interface MetadataResultCodeRecord {
  fields?: { ResultCode?: string; IsSuccess?: boolean };
  primaryKey?: { ID?: string };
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

const REQUIRED_RESULT_CODES_BY_DRIVER: Record<string, string[]> = {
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

  it('matches every active MJ: Action Params name, Type, IsRequired, and ValueType 1-to-1 and commits no deletedAt timestamps', () => {
    for (const actionRec of bufferActions) {
      const driverClass = actionRec.fields?.DriverClass ?? '';
      const Ctor = BUFFER_CLASSES[driverClass];
      expect(Ctor, `Missing exported class for ${driverClass}`).toBeDefined();

      const instance = new Ctor();
      const expected = instance.Params.map((p) => `${p.Type}:${p.Name}`).sort();

      const paramRows = actionRec.relatedEntities?.['MJ: Action Params'] ?? [];
      for (const p of paramRows) {
        if (p.deleteRecord?.delete) {
          expect(p.deleteRecord.deletedAt, `Never commit deletedAt on ${actionRec.fields?.Name} -> ${p.fields?.Name}`).toBeUndefined();
          continue;
        }
        const pName = p.fields?.Name ?? '';
        // CompanyIntegrationID is mandatory in BufferBaseAction.ensureAuthenticated on all 8 actions
        if (pName === 'CompanyIntegrationID') {
          expect(p.fields?.IsRequired, `CompanyIntegrationID must be IsRequired: true on ${actionRec.fields?.Name}`).toBe(true);
        }
        // Object/object-array params use Simple Object; primitives/string arrays use Scalar; never Other
        const expectedValueType = OBJECT_PARAM_NAMES.has(pName) ? 'Simple Object' : 'Scalar';
        expect(p.fields?.ValueType, `ValueType mismatch on ${actionRec.fields?.Name} -> ${pName}`).toBe(expectedValueType);
      }

      const active = paramRows
        .filter((p) => !p.deleteRecord?.delete)
        .map((p) => `${p.fields?.Type}:${p.fields?.Name}`)
        .sort();

      expect(active, `Param mismatch on ${actionRec.fields?.Name} (${driverClass})`).toEqual(expected);
    }
  });

  it('declares every ResultCode returned by each Buffer action (including RATE_LIMIT and TIMEOUT)', () => {
    for (const actionRec of bufferActions) {
      const driverClass = actionRec.fields?.DriverClass ?? '';
      const requiredCodes = REQUIRED_RESULT_CODES_BY_DRIVER[driverClass];
      expect(requiredCodes, `Missing expected result code list for ${driverClass}`).toBeDefined();

      const declared = new Set(
        (actionRec.relatedEntities?.['MJ: Action Result Codes'] ?? []).map((rc) => rc.fields?.ResultCode),
      );
      for (const code of requiredCodes) {
        expect(declared.has(code), `Missing ResultCode '${code}' on ${actionRec.fields?.Name} (${driverClass})`).toBe(true);
      }
    }
  });
});
