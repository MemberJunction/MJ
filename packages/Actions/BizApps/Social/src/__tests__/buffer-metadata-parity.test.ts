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

import { BufferCreatePostAction } from '../providers/buffer/actions/create-post.action';
import { BufferDeletePostAction } from '../providers/buffer/actions/delete-post.action';
import { BufferGetAnalyticsAction } from '../providers/buffer/actions/get-analytics.action';
import { BufferGetChannelsAction } from '../providers/buffer/actions/get-channels.action';
import { BufferGetPendingPostsAction } from '../providers/buffer/actions/get-pending-posts.action';
import { BufferGetSentPostsAction } from '../providers/buffer/actions/get-sent-posts.action';
import { BufferReorderQueueAction } from '../providers/buffer/actions/reorder-queue.action';
import { BufferSearchPostsAction } from '../providers/buffer/actions/search-posts.action';

interface MetadataParamRecord {
  fields?: { Name?: string; Type?: string };
  primaryKey?: { ID?: string };
  deleteRecord?: { delete?: boolean; deletedAt?: string };
}

interface MetadataActionRecord {
  fields?: { Name?: string; DriverClass?: string };
  primaryKey?: { ID?: string };
  relatedEntities?: { 'MJ: Action Params'?: MetadataParamRecord[] };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const METADATA_FILE = resolve(__dirname, '../../../../../../metadata/actions/.biz-apps-social.json');

const BUFFER_CLASSES: Record<string, { new (): { Params: Array<{ Name: string; Type: string }> } }> = {
  BufferCreatePostAction,
  BufferDeletePostAction,
  BufferGetAnalyticsAction,
  BufferGetChannelsAction,
  BufferGetPendingPostsAction,
  BufferGetSentPostsAction,
  BufferReorderQueueAction,
  BufferSearchPostsAction,
};

describe('Buffer action metadata parity (.biz-apps-social.json)', () => {
  const allActions = JSON.parse(readFileSync(METADATA_FILE, 'utf8')) as MetadataActionRecord[];
  const bufferActions = allActions.filter((a) => (a.fields?.Name ?? '').includes('(Buffer)'));

  it('covers all 8 Buffer actions with valid exported DriverClass registrations', () => {
    expect(bufferActions).toHaveLength(8);
    const driverClasses = bufferActions.map((a) => a.fields?.DriverClass).sort();
    expect(driverClasses).toEqual(Object.keys(BUFFER_CLASSES).sort());

    const getProfiles = bufferActions.find((a) => a.fields?.Name === 'Get Profiles (Buffer)');
    expect(getProfiles?.fields?.DriverClass).toBe('BufferGetChannelsAction');
  });

  it('matches every active MJ: Action Params name and Type 1-to-1 with each class Params getter and commits no deletedAt timestamps', () => {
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
        }
      }

      const active = paramRows
        .filter((p) => !p.deleteRecord?.delete)
        .map((p) => `${p.fields?.Type}:${p.fields?.Name}`)
        .sort();

      expect(active, `Param mismatch on ${actionRec.fields?.Name} (${driverClass})`).toEqual(expected);
    }
  });
});
