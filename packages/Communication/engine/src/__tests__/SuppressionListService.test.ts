/**
 * Unit tests for SuppressionListService.SyncList non-destructive delta sync (REQ-2.2.3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RunView,
  type IMetadataProvider,
  type RunViewParams,
  type RunViewResult,
  type UserInfo,
} from '@memberjunction/core';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { UUIDsEqual } from '@memberjunction/global';
import { FakeCommsDb } from './helpers/FakeCommsDb';
import {
  ENTITY,
  IDS,
  InstallCommsEngine,
  SeedEndpoint,
  SeedSender,
  type InstalledEngine,
} from './helpers/CommsDispatchHarness';
import { SuppressionListService } from '../SuppressionListService';

const SUPP_LIST_A_ID = 'aaaa1111-1111-4111-8111-111111111111';
const SUPP_LIST_B_ID = 'bbbb2222-2222-4222-8222-222222222222';
const SOURCE_LIST_A_ID = 'cccc3333-3333-4333-8333-333333333333';
const SOURCE_LIST_B_ID = 'dddd4444-4444-4444-8444-444444444444';

describe('SuppressionListService.SyncList', () => {
  let db: FakeCommsDb;
  let users: InstalledEngine;

  beforeEach(() => {
    db = new FakeCommsDb();
    users = InstallCommsEngine(db);
    SeedSender(db);

    db.Seed('MJ: Lists', {
      ID: SOURCE_LIST_A_ID,
      Name: 'Do Not Solicit List A',
      EntityID: IDS.ContactsEntity,
    });
    db.Seed('MJ: Lists', {
      ID: SOURCE_LIST_B_ID,
      Name: 'Competitor Exclusion List B',
      EntityID: IDS.ContactsEntity,
    });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: SUPP_LIST_A_ID,
      Name: 'Managed DNS List A',
      ListID: SOURCE_LIST_A_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      AutoSync: true,
      LastSyncedAt: null,
      Status: 'Active',
    });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: SUPP_LIST_B_ID,
      Name: 'Managed Competitor List B',
      ListID: SOURCE_LIST_B_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      AutoSync: true,
      LastSyncedAt: null,
      Status: 'Active',
    });
  });

  it('syncs active MJ: Lists members into MJ: Communication Suppressions tagged with CommunicationSuppressionListID', async () => {
    db.Seed('MJ: List Details', { ListID: SOURCE_LIST_A_ID, RecordID: 'contact-1', Status: 'Active' });
    db.Seed('MJ: List Details', { ListID: SOURCE_LIST_A_ID, RecordID: 'contact-2', Status: 'Complete' });
    db.Seed('MJ: List Details', { ListID: SOURCE_LIST_A_ID, RecordID: 'contact-disabled', Status: 'Disabled' });

    const syncTime = new Date('2026-12-10T12:00:00Z');
    const result = await SuppressionListService.Instance.SyncList(SUPP_LIST_A_ID, users.CallerUser, {
      Now: syncTime,
    });

    expect(result.Success).toBe(true);
    expect(result.AddedCount).toBe(2);
    expect(result.RevokedCount).toBe(0);
    expect(result.UnchangedCount).toBe(0);
    expect(result.TotalMemberCount).toBe(2);

    const suppressions = db.Rows(ENTITY.Suppressions);
    expect(suppressions).toHaveLength(2);
    for (const row of suppressions) {
      expect(UUIDsEqual(String(row.CommunicationSuppressionListID), SUPP_LIST_A_ID)).toBe(true);
      expect(UUIDsEqual(String(row.EntityID), IDS.ContactsEntity)).toBe(true);
      expect(UUIDsEqual(String(row.CommunicationSenderID), IDS.Sender)).toBe(true);
      expect(UUIDsEqual(String(row.BaseMessageTypeID), IDS.ChannelEmail)).toBe(true);
      expect(row.Reason).toBe('Admin Block');
      expect(row.Status).toBe('Active');
    }
    expect(suppressions.map((r) => r.RecordID).sort()).toEqual(['contact-1', 'contact-2']);

    const listRows = db.Rows('MJ: Communication Suppression Lists');
    const listA = listRows.find((r) => UUIDsEqual(String(r.ID), SUPP_LIST_A_ID));
    expect((listA?.LastSyncedAt as Date).toISOString()).toBe(syncTime.toISOString());

    const audits = db.Rows('MJ: Communication Consent Audit Logs');
    expect(audits).toHaveLength(2);
    expect(audits.every((a) => a.Action === 'Created')).toBe(true);
  });

  it('revokes ONLY rows owned by that list ID and NEVER modifies manual Admin Block, User Unsubscribe, Hard Bounce, or other-list rows', async () => {
    const endpoint = SeedEndpoint(db, 'protected@example.test');

    // Seed pre-existing non-list suppressions for the SAME contacts
    const manualAdminBlock = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: null,
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-removed',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-01T00:00:00Z'),
      CommunicationSuppressionListID: null,
    });
    const userUnsubscribe = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: endpoint.ID,
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-removed',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      Reason: 'User Unsubscribe',
      Source: 'Preference Center',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-02T00:00:00Z'),
      CommunicationSuppressionListID: null,
    });
    const hardBounce = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: endpoint.ID,
      EntityID: null,
      RecordID: null,
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      Reason: 'Hard Bounce',
      Source: 'Provider Webhook',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-03T00:00:00Z'),
      CommunicationSuppressionListID: null,
    });
    const otherListOwned = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: null,
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-removed',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-04T00:00:00Z'),
      CommunicationSuppressionListID: SUPP_LIST_B_ID,
    });

    // Seed rows owned by List A: contact-kept (still in list) and contact-removed (dropped from list)
    const ownedKept = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: null,
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-kept',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-05T00:00:00Z'),
      CommunicationSuppressionListID: SUPP_LIST_A_ID,
    });
    const ownedRemoved = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: null,
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-removed',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-05T00:00:00Z'),
      CommunicationSuppressionListID: SUPP_LIST_A_ID,
    });

    // Source list A now contains contact-kept and contact-new (contact-removed was removed)
    db.Seed('MJ: List Details', { ListID: SOURCE_LIST_A_ID, RecordID: 'contact-kept', Status: 'Active' });
    db.Seed('MJ: List Details', { ListID: SOURCE_LIST_A_ID, RecordID: 'contact-new', Status: 'Active' });

    const syncTime = new Date('2026-12-12T10:00:00Z');
    const result = await SuppressionListService.SyncList(SUPP_LIST_A_ID, users.CallerUser, {
      Now: syncTime,
    });

    expect(result.Success).toBe(true);
    expect(result.AddedCount).toBe(1);
    expect(result.RevokedCount).toBe(1);
    expect(result.UnchangedCount).toBe(1);

    const rowsById = new Map(db.Rows(ENTITY.Suppressions).map((r) => [String(r.ID).toLowerCase(), r]));

    // ONLY ownedRemoved is revoked
    const revokedRow = rowsById.get(String(ownedRemoved.ID).toLowerCase());
    expect(revokedRow?.Status).toBe('Revoked');
    expect((revokedRow?.RevokedAt as Date).toISOString()).toBe(syncTime.toISOString());

    // ownedKept stays Active
    expect(rowsById.get(String(ownedKept.ID).toLowerCase())?.Status).toBe('Active');

    // Protected non-owned rows remain completely untouched & Active!
    expect(rowsById.get(String(manualAdminBlock.ID).toLowerCase())?.Status).toBe('Active');
    expect(rowsById.get(String(manualAdminBlock.ID).toLowerCase())?.RevokedAt ?? null).toBeNull();
    expect(rowsById.get(String(userUnsubscribe.ID).toLowerCase())?.Status).toBe('Active');
    expect(rowsById.get(String(userUnsubscribe.ID).toLowerCase())?.RevokedAt ?? null).toBeNull();
    expect(rowsById.get(String(hardBounce.ID).toLowerCase())?.Status).toBe('Active');
    expect(rowsById.get(String(hardBounce.ID).toLowerCase())?.RevokedAt ?? null).toBeNull();
    expect(rowsById.get(String(otherListOwned.ID).toLowerCase())?.Status).toBe('Active');
    expect(rowsById.get(String(otherListOwned.ID).toLowerCase())?.RevokedAt ?? null).toBeNull();

    // Newly added row is tagged with SUPP_LIST_A_ID
    const addedRow = db.Rows(ENTITY.Suppressions).find((r) => r.RecordID === 'contact-new');
    expect(addedRow?.Status).toBe('Active');
    expect(UUIDsEqual(String(addedRow?.CommunicationSuppressionListID), SUPP_LIST_A_ID)).toBe(true);

    // Audit log recorded 1 Created + 1 Revoked
    const audits = db.Rows('MJ: Communication Consent Audit Logs');
    expect(audits.map((a) => a.Action).sort()).toEqual(['Created', 'Revoked']);
  });

  it('skips Paused or Disabled suppression lists unless Force is true', async () => {
    const pausedId = 'eeee5555-5555-4555-8555-555555555555';
    db.Seed('MJ: Communication Suppression Lists', {
      ID: pausedId,
      Name: 'Paused Suppression List',
      ListID: SOURCE_LIST_A_ID,
      Reason: 'Admin Block',
      AutoSync: false,
      Status: 'Paused',
    });
    db.Seed('MJ: List Details', { ListID: SOURCE_LIST_A_ID, RecordID: 'contact-p1', Status: 'Active' });

    const skipped = await SuppressionListService.Instance.SyncList(pausedId, users.CallerUser);
    expect(skipped.Success).toBe(true);
    expect(skipped.Skipped).toBe(true);
    expect(db.Rows(ENTITY.Suppressions)).toHaveLength(0);

    const forced = await SuppressionListService.Instance.SyncList(pausedId, users.CallerUser, { Force: true });
    expect(forced.Success).toBe(true);
    expect(forced.AddedCount).toBe(1);
    expect(db.Rows(ENTITY.Suppressions)).toHaveLength(1);
  });

  it('compensates and records Errors instead of throwing when audit log persistence fails on create or revoke', async () => {
    // 1. Create path: first member's audit fails -> orphan suppression deleted, second member still succeeds
    // Assign deterministic ascending UUIDs so ID ASC ordering always processes contact-fail-audit first.
    db.Seed('MJ: List Details', {
      ID: '00000001-0000-4000-8000-000000000001',
      ListID: SOURCE_LIST_A_ID,
      RecordID: 'contact-fail-audit',
      Status: 'Active',
    });
    db.Seed('MJ: List Details', {
      ID: '00000002-0000-4000-8000-000000000002',
      ListID: SOURCE_LIST_A_ID,
      RecordID: 'contact-ok',
      Status: 'Active',
    });
    db.FailSave('MJ: Communication Consent Audit Logs', { Times: 1, Message: 'Simulated audit create failure' });

    const createRes = await SuppressionListService.Instance.SyncList(SUPP_LIST_A_ID, users.CallerUser, {
      Now: new Date('2026-12-13T10:00:00Z'),
    });

    expect(createRes.Success).toBe(false);
    expect(createRes.AddedCount).toBe(1);
    expect(createRes.Errors).toHaveLength(1);
    expect(createRes.Errors[0]).toContain('Simulated audit create failure');
    const afterCreateSuppressions = db.Rows(ENTITY.Suppressions);
    expect(afterCreateSuppressions).toHaveLength(1);
    expect(afterCreateSuppressions[0].RecordID).toBe('contact-ok');

    // 2. Revoke path: remove contact-ok from source list and fail audit save -> suppression restored to Active
    const detailToDisable = db.Rows('MJ: List Details').find((d) => d.RecordID === 'contact-ok');
    expect(detailToDisable).toBeDefined();
    detailToDisable!.Status = 'Disabled';
    const failAuditDetail = db.Rows('MJ: List Details').find((d) => d.RecordID === 'contact-fail-audit');
    failAuditDetail!.Status = 'Disabled';

    db.FailSave('MJ: Communication Consent Audit Logs', { Times: 1, Message: 'Simulated audit revoke failure' });

    const revokeRes = await SuppressionListService.Instance.SyncList(SUPP_LIST_A_ID, users.CallerUser, {
      Now: new Date('2026-12-13T11:00:00Z'),
    });

    expect(revokeRes.Success).toBe(false);
    expect(revokeRes.RevokedCount).toBe(0);
    expect(revokeRes.Errors).toHaveLength(1);
    expect(revokeRes.Errors[0]).toContain('Simulated audit revoke failure');
    const restoredRow = db.Rows(ENTITY.Suppressions).find((r) => r.RecordID === 'contact-ok');
    expect(restoredRow?.Status).toBe('Active');
    expect(restoredRow?.RevokedAt ?? null).toBeNull();
  });

  it('uses RunInEntityTransaction and rolls back on audit failure when the provider supports transactions', async () => {
    const LIST_ID = 'aaaa9999-1111-4111-8111-111111111111';
    const SUPP_LIST_ID = 'bbbb9999-2222-4222-8222-222222222222';
    const ENTITY_ID = 'cccc9999-3333-4333-8333-333333333333';

    const txOutcomes: string[] = [];
    const listConfig = {
      ID: SUPP_LIST_ID,
      ListID: LIST_ID,
      Name: 'TxList',
      Status: 'Active',
      Reason: 'Admin Block',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      LatestResult: null,
      Save: vi.fn(async () => true),
    };

    type TxMockRow =
      | typeof listConfig
      | { ID: string; EntityID: string }
      | { RecordID: string; Status: string };

    const fakeRv = {
      RunView: vi.fn(async (p: RunViewParams): Promise<Partial<RunViewResult<TxMockRow>>> => {
        switch (p.EntityName) {
          case 'MJ: Communication Suppression Lists':
            return { Success: true, Results: [listConfig], TotalRowCount: 1 };
          case 'MJ: Lists':
            return { Success: true, Results: [{ ID: LIST_ID, EntityID: ENTITY_ID }], TotalRowCount: 1 };
          case 'MJ: List Details':
            return { Success: true, Results: [{ RecordID: 'rec-tx-1', Status: 'Active' }], TotalRowCount: 1 };
          case 'MJ: Communication Suppressions':
            return { Success: true, Results: [], TotalRowCount: 0 };
          default:
            return { Success: true, Results: [], TotalRowCount: 0 };
        }
      }),
    };
    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRv as never);

    try {
      const txProvider = {
        SupportsEntityTransactions: true,
        BeginEntityTransaction: vi.fn(async () => ({
          Commit: async () => {
            txOutcomes.push('Committed');
          },
          Rollback: async () => {
            txOutcomes.push('RolledBack');
          },
        })),
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Communication Consent Audit Logs') {
            return {
              LatestResult: { CompleteMessage: 'tx audit failure' },
              Save: vi.fn(async () => false),
            };
          }
          return {
            ID: 'supp-tx-1',
            LatestResult: null,
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => true),
          };
        }),
      } as Partial<IMetadataProvider> as IMetadataProvider;

      const res = await SuppressionListService.Instance.SyncList(SUPP_LIST_ID, users.CallerUser, {
        Provider: txProvider,
      });
      expect(res.Success).toBe(false);
      expect(res.AddedCount).toBe(0);
      expect(res.Errors[0]).toContain('tx audit failure');
      expect(txOutcomes).toEqual(['RolledBack']);
    } finally {
      rvSpy.mockRestore();
    }
  });
});

describe('SuppressionListService.SyncList beyond default MaxRows', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('neither revokes nor duplicates suppressions for members past the entity row cap', async () => {
    const LIST_ID = '11111111-1111-4111-8111-111111111111';
    const SUPP_LIST_ID = '22222222-2222-4222-8222-222222222222';
    const ENTITY_ID = '33333333-3333-4333-8333-333333333333';
    const DEFAULT_MAX = 1000;
    const members = Array.from({ length: 1500 }, (_, i) => `rec-${i}`);

    type MockEntityFieldValue =
      | string
      | number
      | boolean
      | null
      | undefined
      | { CompleteMessage?: string }
      | ReturnType<typeof vi.fn>;
    interface MockEntityRecord {
      [key: string]: MockEntityFieldValue;
      LatestResult: { CompleteMessage?: string } | null;
      Save: ReturnType<typeof vi.fn>;
    }
    const mk = (o: Record<string, MockEntityFieldValue>): MockEntityRecord => ({
      ...o,
      LatestResult: null,
      Save: vi.fn(async () => true),
    });

    const listConfig = mk({
      ID: SUPP_LIST_ID,
      ListID: LIST_ID,
      Name: 'L',
      Status: 'Active',
      Reason: 'Admin Block',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
    });
    const owned = members.map((m, i) =>
      mk({
        ID: `s-${i}`,
        RecordID: m,
        Status: 'Active',
        CommunicationSuppressionListID: SUPP_LIST_ID,
      }),
    );

    const cap = <T>(p: RunViewParams, rows: T[]): T[] =>
      p.IgnoreMaxRows ? rows : rows.slice(0, p.MaxRows ?? DEFAULT_MAX);

    type LargeMockRow =
      | MockEntityRecord
      | { ID: string; EntityID: string }
      | { RecordID: string; Status: string };

    const fakeRv = {
      RunView: vi.fn(async (p: RunViewParams): Promise<Partial<RunViewResult<LargeMockRow>>> => {
        switch (p.EntityName) {
          case 'MJ: Communication Suppression Lists':
            return { Success: true, Results: [listConfig], TotalRowCount: 1 };
          case 'MJ: Lists':
            return { Success: true, Results: [{ ID: LIST_ID, EntityID: ENTITY_ID }], TotalRowCount: 1 };
          case 'MJ: List Details': {
            const all = members.map((r) => ({ RecordID: r, Status: 'Active' }));
            return { Success: true, Results: cap(p, all), TotalRowCount: all.length };
          }
          // unordered SELECT: DB returns owned rows in a different physical order
          case 'MJ: Communication Suppressions': {
            const all = [...owned].reverse();
            return { Success: true, Results: cap(p, all), TotalRowCount: all.length };
          }
          default:
            return { Success: true, Results: [], TotalRowCount: 0 };
        }
      }),
    };

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRv as never);
    const md = { GetEntityObject: vi.fn(async () => mk({})) } as Partial<IMetadataProvider> as IMetadataProvider;
    const caller = { ID: 'u-1' } as Partial<UserInfo> as UserInfo;

    const res = await SuppressionListService.Instance.SyncList(SUPP_LIST_ID, caller, { Provider: md });
    expect(res.Success).toBe(true);
    expect(res.RevokedCount).toBe(0);
    expect(res.AddedCount).toBe(0);
    expect(res.UnchangedCount).toBe(1500);
  });

  it('aborts without revoking or creating rows when a RunView returns fewer rows than TotalRowCount', async () => {
    const LIST_ID = '11111111-1111-4111-8111-111111111112';
    const SUPP_LIST_ID = '22222222-2222-4222-8222-222222222223';
    const ENTITY_ID = '33333333-3333-4333-8333-333333333334';
    const members = Array.from({ length: 1200 }, (_, i) => `rec-${i}`);

    const saveSpy = vi.fn(async () => true);
    const listConfig = {
      ID: SUPP_LIST_ID,
      ListID: LIST_ID,
      Name: 'TruncatedList',
      Status: 'Active',
      Reason: 'Admin Block',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      LatestResult: null,
      Save: saveSpy,
    };
    const owned = members.map((m, i) => ({
      ID: `s-${i}`,
      RecordID: m,
      Status: 'Active',
      CommunicationSuppressionListID: SUPP_LIST_ID,
      LatestResult: null,
      Save: saveSpy,
    }));

    type TruncatedMockRow =
      | typeof listConfig
      | (typeof owned)[number]
      | { ID: string; EntityID: string }
      | { RecordID: string; Status: string };

    // Simulate a server/provider that truncates results despite IgnoreMaxRows: true
    const fakeRv = {
      RunView: vi.fn(async (p: RunViewParams): Promise<Partial<RunViewResult<TruncatedMockRow>>> => {
        switch (p.EntityName) {
          case 'MJ: Communication Suppression Lists':
            return { Success: true, Results: [listConfig], TotalRowCount: 1 };
          case 'MJ: Lists':
            return { Success: true, Results: [{ ID: LIST_ID, EntityID: ENTITY_ID }], TotalRowCount: 1 };
          case 'MJ: List Details':
            return {
              Success: true,
              Results: members.slice(0, 1000).map((r) => ({ RecordID: r, Status: 'Active' })),
              TotalRowCount: members.length,
            };
          case 'MJ: Communication Suppressions':
            return { Success: true, Results: owned, TotalRowCount: owned.length };
          default:
            return { Success: true, Results: [], TotalRowCount: 0 };
        }
      }),
    };

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRv as never);
    const md = { GetEntityObject: vi.fn(async () => ({ LatestResult: null, Save: saveSpy })) } as Partial<IMetadataProvider> as IMetadataProvider;
    const caller = { ID: 'u-1' } as Partial<UserInfo> as UserInfo;

    const res = await SuppressionListService.Instance.SyncList(SUPP_LIST_ID, caller, { Provider: md });
    expect(res.Success).toBe(false);
    expect(res.RevokedCount).toBe(0);
    expect(res.AddedCount).toBe(0);
    expect(res.Errors[0]).toMatch(/partial|TotalRowCount/i);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('compares non-UUID RecordIDs case-sensitively while normalizing single-UUID primary keys with NormalizeUUID', async () => {
    const NON_UUID_ENTITY_ID = '55551111-1111-4111-8111-111111111111';
    const UUID_ENTITY_ID = '55552222-2222-4222-8222-222222222222';
    const NON_UUID_LIST_ID = '66661111-1111-4111-8111-111111111111';
    const UUID_LIST_ID = '66662222-2222-4222-8222-222222222222';
    const NON_UUID_SUPP_LIST_ID = '77771111-1111-4111-8111-111111111111';
    const UUID_SUPP_LIST_ID = '77772222-2222-4222-8222-222222222222';
    const RECORD_UUID_LOWER = '88881111-1111-4111-8111-111111111111';
    const RECORD_UUID_UPPER = RECORD_UUID_LOWER.toUpperCase();

    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed('MJ: Lists', { ID: NON_UUID_LIST_ID, Name: 'String PK List', EntityID: NON_UUID_ENTITY_ID });
    db.Seed('MJ: Lists', { ID: UUID_LIST_ID, Name: 'UUID PK List', EntityID: UUID_ENTITY_ID });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: NON_UUID_SUPP_LIST_ID,
      Name: 'Non-UUID Suppression List',
      ListID: NON_UUID_LIST_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      AutoSync: true,
      Status: 'Active',
    });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: UUID_SUPP_LIST_ID,
      Name: 'UUID Suppression List',
      ListID: UUID_LIST_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      AutoSync: true,
      Status: 'Active',
    });

    // Attach entity metadata to provider: one nvarchar PK entity, one uniqueidentifier PK entity
    const baseProvider = CommunicationEngineBase.Instance.ProviderToUse;
    const providerWithEntities = Object.assign(
      Object.create(Object.getPrototypeOf(baseProvider)),
      baseProvider,
      {
        Entities: [
          { ID: NON_UUID_ENTITY_ID, Name: 'ExternalCodes', PrimaryKeys: [{ Name: 'Code', Type: 'nvarchar', IsUniqueIdentifier: false }] },
          { ID: UUID_ENTITY_ID, Name: 'Contacts', PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', IsUniqueIdentifier: true }] },
        ],
      },
    ) as IMetadataProvider;

    // 1. Non-UUID entity: 'Abc' and 'abc' are distinct records!
    // Pre-existing active suppression for 'abc', list now has ONLY 'Abc' -> must ADD 'Abc' and REVOKE 'abc'!
    const existingLower = db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: null,
      EntityID: NON_UUID_ENTITY_ID,
      RecordID: 'abc',
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-01T00:00:00Z'),
      CommunicationSuppressionListID: NON_UUID_SUPP_LIST_ID,
    });
    db.Seed('MJ: List Details', { ListID: NON_UUID_LIST_ID, RecordID: 'Abc', Status: 'Active' });

    const nonUuidRes = await SuppressionListService.Instance.SyncList(NON_UUID_SUPP_LIST_ID, users.CallerUser, {
      Provider: providerWithEntities,
      Now: new Date('2026-12-14T00:00:00Z'),
    });
    expect(nonUuidRes.Success).toBe(true);
    expect(nonUuidRes.AddedCount).toBe(1);
    expect(nonUuidRes.RevokedCount).toBe(1);
    expect(nonUuidRes.UnchangedCount).toBe(0);

    const lowerRow = db.Rows(ENTITY.Suppressions).find((r) => r.ID === existingLower.ID);
    expect(lowerRow?.Status).toBe('Revoked');
    const upperRow = db.Rows(ENTITY.Suppressions).find((r) => r.RecordID === 'Abc');
    expect(upperRow?.Status).toBe('Active');

    // 2. Single-UUID entity: uppercase UUID in list matches lowercase UUID in owned suppression (no duplicate, no revoke!)
    db.Seed(ENTITY.Suppressions, {
      CommunicationEndpointID: null,
      EntityID: UUID_ENTITY_ID,
      RecordID: RECORD_UUID_LOWER,
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      Reason: 'Admin Block',
      Source: 'Admin',
      Status: 'Active',
      EffectiveAt: new Date('2026-11-01T00:00:00Z'),
      CommunicationSuppressionListID: UUID_SUPP_LIST_ID,
    });
    db.Seed('MJ: List Details', { ListID: UUID_LIST_ID, RecordID: RECORD_UUID_UPPER, Status: 'Active' });

    const uuidRes = await SuppressionListService.Instance.SyncList(UUID_SUPP_LIST_ID, users.CallerUser, {
      Provider: providerWithEntities,
      Now: new Date('2026-12-14T00:00:00Z'),
    });
    expect(uuidRes.Success).toBe(true);
    expect(uuidRes.AddedCount).toBe(0);
    expect(uuidRes.RevokedCount).toBe(0);
    expect(uuidRes.UnchangedCount).toBe(1);
  });
});
