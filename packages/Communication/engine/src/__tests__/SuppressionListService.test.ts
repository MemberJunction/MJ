import { beforeEach, describe, expect, it } from 'vitest';
import type { MJCommunicationSuppressionListEntity, MJListDetailEntity } from '@memberjunction/core-entities';
import { SuppressionListService } from '../SuppressionListService';
import {
  ENTITY,
  IDS,
  InstallCommsEngine,
  InstalledEngine,
  SameID,
  SeedEndpoint,
  SeedSender,
  SeedSuppression,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb } from './helpers/FakeCommsDb';

const LIST_ID = 'aaaa1111-1111-4111-8111-111111111111';
const SUPP_LIST_ID = 'bbbb2222-2222-4222-8222-222222222222';
const OTHER_SUPP_LIST_ID = 'cccc3333-3333-4333-8333-333333333333';

describe('SuppressionListService.SyncList (REQ-2.2.3)', () => {
  let db: FakeCommsDb;
  let installed: InstalledEngine;

  beforeEach(() => {
    db = new FakeCommsDb();
    installed = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed('MJ: Lists', {
      ID: LIST_ID,
      Name: 'Do Not Contact Segment',
      EntityID: IDS.ContactsEntity,
      UserID: installed.CallerUser.ID,
    });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: SUPP_LIST_ID,
      Name: 'DNC Sync',
      ListID: LIST_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      AutoSync: true,
      Status: 'Active',
    });
  });

  it('adds suppressions for list members tagged with CommunicationSuppressionListID and revokes only owned rows on removal', async () => {
    // 1. Seed initial members: contact-1, contact-2 (and ignored Disabled contact-disabled)
    db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: 'contact-1', Status: 'Active', Sequence: 1 });
    const d2 = db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: 'contact-2', Status: 'Complete', Sequence: 2 });
    db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: 'contact-disabled', Status: 'Disabled', Sequence: 3 });

    // 2. Seed unowned suppressions & rows owned by a different suppression list that MUST stay untouched
    const endpoint1 = SeedEndpoint(db, 'c1@example.com');
    const adminManual = SeedSuppression(db, {
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-2',
      CommunicationEndpointID: null,
      Reason: 'Admin Block',
      Source: 'Admin',
      CommunicationSuppressionListID: null,
    });
    const userUnsub = SeedSuppression(db, {
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-2',
      CommunicationEndpointID: endpoint1.ID,
      Reason: 'User Unsubscribe',
      Source: 'Preference Center',
      CommunicationSuppressionListID: null,
    });
    const hardBounce = SeedSuppression(db, {
      CommunicationEndpointID: endpoint1.ID,
      Reason: 'Hard Bounce',
      Source: 'Provider Webhook',
      CommunicationSuppressionListID: null,
    });
    const otherListOwned = SeedSuppression(db, {
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-2',
      CommunicationEndpointID: null,
      Reason: 'Admin Block',
      Source: 'Import',
      CommunicationSuppressionListID: OTHER_SUPP_LIST_ID,
    });

    const t1 = new Date('2026-09-01T10:00:00Z');
    const firstSync = await SuppressionListService.SyncList({
      SuppressionListID: SUPP_LIST_ID,
      ContextUser: installed.CallerUser,
      Now: t1,
    });

    expect(firstSync).toMatchObject({
      Success: true,
      ActiveMemberCount: 2,
      AddedCount: 2,
      RevokedCount: 0,
      UnchangedCount: 0,
    });
    expect(SameID(firstSync.SuppressionListID, SUPP_LIST_ID)).toBe(true);
    expect(SameID(firstSync.ListID, LIST_ID)).toBe(true);

    const allSupps = db.Rows(ENTITY.Suppressions);
    const ownedRows = allSupps.filter((s) => SameID(String(s.CommunicationSuppressionListID ?? ''), SUPP_LIST_ID));
    expect(ownedRows).toHaveLength(2);
    expect(ownedRows.map((r) => r.RecordID).sort()).toEqual(['contact-1', 'contact-2']);

    // Idempotent second run changes nothing
    const t2 = new Date('2026-09-01T10:05:00Z');
    const secondSync = await SuppressionListService.Instance.SyncList({
      SuppressionListID: SUPP_LIST_ID,
      ContextUser: installed.CallerUser,
      Now: t2,
    });
    expect(secondSync).toMatchObject({ AddedCount: 0, RevokedCount: 0, UnchangedCount: 2 });

    // Remove contact-2 from List Details by marking Disabled via RunView/Save, and add contact-3
    const d2Row = db.Rows('MJ: List Details').find((r) => SameID(String(r.ID), String(d2.ID)))!;
    d2Row.Status = 'Disabled';
    db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: 'contact-3', Status: 'Active', Sequence: 4 });

    // Persist Disabled via entity Save since db.Rows returns snapshot or live row
    const ldEntity = await db.Provider.GetEntityObject<MJListDetailEntity>('MJ: List Details', installed.CallerUser);
    ldEntity.ID = String(d2Row.ID);
    ldEntity.ListID = LIST_ID;
    ldEntity.RecordID = 'contact-2';
    ldEntity.Status = 'Disabled';
    ldEntity.Sequence = 2;
    await ldEntity.Save();

    const t3 = new Date('2026-09-01T11:00:00Z');
    const thirdSync = await SuppressionListService.SyncList({
      SuppressionListID: SUPP_LIST_ID,
      ContextUser: installed.CallerUser,
      Now: t3,
    });

    expect(thirdSync).toMatchObject({
      Success: true,
      ActiveMemberCount: 2,
      AddedCount: 1,
      RevokedCount: 1,
      UnchangedCount: 1,
    });

    const afterSupps = db.Rows(ENTITY.Suppressions);
    const revokedContact2 = afterSupps.find(
      (s) => s.RecordID === 'contact-2' && SameID(String(s.CommunicationSuppressionListID ?? ''), SUPP_LIST_ID),
    );
    expect(revokedContact2?.Status).toBe('Revoked');
    expect(revokedContact2?.RevokedAt).toEqual(t3);

    // Every unowned / other-list / User Unsubscribe / Hard Bounce / Admin Block row stayed Active!
    for (const untouchedId of [adminManual.ID, userUnsub.ID, hardBounce.ID, otherListOwned.ID]) {
      const row = afterSupps.find((s) => SameID(String(s.ID), String(untouchedId)));
      expect(row?.Status).toBe('Active');
      expect(row?.RevokedAt ?? null).toBeNull();
    }

    const listMeta = db.Rows('MJ: Communication Suppression Lists').find((l) => SameID(String(l.ID), SUPP_LIST_ID));
    expect(listMeta?.LastSyncedAt).toEqual(t3);
  });

  it('skips Paused/Disabled suppression lists without altering suppressions', async () => {
    const slEntity = await db.Provider.GetEntityObject<MJCommunicationSuppressionListEntity>(
      'MJ: Communication Suppression Lists',
      installed.CallerUser,
    );
    slEntity.ID = SUPP_LIST_ID;
    slEntity.Name = 'DNC Sync';
    slEntity.ListID = LIST_ID;
    slEntity.Reason = 'Admin Block';
    slEntity.Status = 'Paused';
    await slEntity.Save();

    db.Seed('MJ: List Details', { ListID: LIST_ID, RecordID: 'contact-1', Status: 'Active', Sequence: 1 });

    const res = await SuppressionListService.SyncList({
      SuppressionListID: SUPP_LIST_ID,
      ContextUser: installed.CallerUser,
    });
    expect(res).toMatchObject({
      Success: true,
      SkippedReason: 'ListNotActive',
      AddedCount: 0,
      RevokedCount: 0,
    });
    expect(db.Rows(ENTITY.Suppressions)).toHaveLength(0);
  });
});
