import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { UUIDsEqual } from '@memberjunction/global';
import { FakeCommsDb } from './helpers/FakeCommsDb';
import {
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  SeedEndpoint,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { CommunicationEngine } from '../Engine';
import { SendToAudience } from '../SendToAudience';

describe('SendToAudience -> CommunicationEngine.Send unmocked seam', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('delivers to new RecipientField addresses without EntityCommunicationFields and preserves DB Jurisdiction for GDPR gating', async () => {
    const db = new FakeCommsDb();
    const sendProvider = new FakeSendProvider();
    const users = InstallCommsEngine(db, {
      Compliance: {
        Jurisdictions: [{ ID: 'jur-de', Code: 'DE', Name: 'Germany', Type: 'Country', Status: 'Active' } as never],
        JurisdictionMembers: [],
        ComplianceRuleTypes: [
          { ID: 'rt-cm', Name: 'ConsentModel', DriverClass: 'ConsentModelRuleDriver', Status: 'Active' } as never,
        ],
        ComplianceRegimes: [
          {
            ID: 'reg-gdpr',
            Name: 'GDPR',
            AppliesBy: 'Recipient',
            AppliesWhenJurisdictionUnknown: false,
            Status: 'Active',
          } as never,
        ],
        ComplianceRegimeJurisdictions: [
          { ID: 'rj-de', CommunicationComplianceRegimeID: 'reg-gdpr', JurisdictionID: 'jur-de' } as never,
        ],
        ComplianceRegimeRules: [
          {
            ID: 'r-cm',
            CommunicationComplianceRegimeID: 'reg-gdpr',
            CommunicationComplianceRuleTypeID: 'rt-cm',
            BaseMessageTypeID: null,
            MessageClass: 'Operational',
            Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
            Status: 'Active',
          } as never,
        ],
      },
    });
    SeedSender(db);

    const contactsEntity = new EntityInfo({
      ID: IDS.ContactsEntity,
      Name: 'Contacts',
      Status: 'Active',
      EntityFields: [
        { ID: 'f-id', EntityID: IDS.ContactsEntity, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'f-email', EntityID: IDS.ContactsEntity, Name: 'WorkEmail', IsPrimaryKey: false, Type: 'nvarchar' },
        { ID: 'f-country', EntityID: IDS.ContactsEntity, Name: 'Country', IsPrimaryKey: false, Type: 'nvarchar' },
      ],
    } as never);
    const dbProvider = CommunicationEngineBase.Instance.ProviderToUse;
    Object.assign(dbProvider, {
      Entities: [contactsEntity],
      EntityByName: (n: string) => (n === 'Contacts' ? contactsEntity : undefined),
      EntityByID: (id: string) => (id.toLowerCase() === IDS.ContactsEntity.toLowerCase() ? contactsEntity : undefined),
    });
    vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
      { ID: IDS.ChannelEmail, Type: 'Email' } as never,
    ]);
    vi.spyOn(CommunicationEngineBase.Instance, 'Metadata', 'get').mockReturnValue({
      EntityCommunicationMessageTypes: [],
      EntityCommunicationFields: [],
    } as never);
    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
      {
        ID: 'p-contacts',
        EntityID: IDS.ContactsEntity,
        Status: 'Active',
        DriverClass: 'DefaultCommunicationPrincipal',
        Configuration: JSON.stringify({ Slots: { Jurisdiction: 'Country' } }),
      } as never,
    ]);
    vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(sendProvider.AsProvider());

    const listId = '70000001-aaaa-4aaa-8aaa-000000000099';
    const usId = '80000001-aaaa-4aaa-8aaa-000000000001';
    const deId = '80000001-aaaa-4aaa-8aaa-000000000002';
    db.Seed('Contacts', { ID: usId, WorkEmail: 'new-us@example.test', Country: 'US' });
    db.Seed('Contacts', { ID: deId, WorkEmail: 'seeded-de@example.test', Country: 'DE' });
    SeedEndpoint(db, 'seeded-de@example.test');
    db.Seed('MJ: Lists', { ID: listId, Name: 'Test Audience', EntityID: IDS.ContactsEntity });
    db.Seed('MJ: List Details', { ListID: listId, RecordID: usId, Status: 'Active' });
    db.Seed('MJ: List Details', { ListID: listId, RecordID: deId, Status: 'Active' });

    const res = await SendToAudience({
      Source: { kind: 'list', listId },
      RecipientField: 'WorkEmail',
      Envelope: {
        SenderID: IDS.Sender,
        ProviderID: IDS.Provider,
        ChannelID: IDS.ChannelEmail,
        MessageClass: 'Operational',
      },
      Payload: { Subject: 'Update', Body: 'Hello' },
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });

    // US recipient has no pre-existing endpoint -> must upsert endpoint and send
    // DE recipient has Country='DE' in DB -> must resolve DE jurisdiction and block under GDPR opt-in
    expect(res.SendResult?.QueuedCount).toBe(1);
    expect(res.SendResult?.BlockedCount).toBe(1);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['new-us@example.test']);

    // Verify endpoint and endpoint-principal link were created for the new US address
    const endpoints = db.Rows('MJ: Communication Endpoints');
    expect(endpoints.some((e) => e.NormalizedValue === 'new-us@example.test')).toBe(true);
    const links = db.Rows('MJ: Communication Endpoint Principals');
    expect(links.some((l) => UUIDsEqual(String(l.RecordID), usId))).toBe(true);
    expect(links.some((l) => UUIDsEqual(String(l.RecordID), deId))).toBe(true);
  });

  it('recovers cleanly when concurrent endpoint insert causes duplicate-key save failure', async () => {
    const db = new FakeCommsDb();
    const sendProvider = new FakeSendProvider();
    const users = InstallCommsEngine(db);
    SeedSender(db);

    const contactsEntity = new EntityInfo({
      ID: IDS.ContactsEntity,
      Name: 'Contacts',
      Status: 'Active',
      EntityFields: [
        { ID: 'f-id', EntityID: IDS.ContactsEntity, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'f-email', EntityID: IDS.ContactsEntity, Name: 'WorkEmail', IsPrimaryKey: false, Type: 'nvarchar' },
      ],
    } as never);
    const dbProvider = CommunicationEngineBase.Instance.ProviderToUse;
    Object.assign(dbProvider, {
      Entities: [contactsEntity],
      EntityByName: (n: string) => (n === 'Contacts' ? contactsEntity : undefined),
      EntityByID: (id: string) => (id.toLowerCase() === IDS.ContactsEntity.toLowerCase() ? contactsEntity : undefined),
    });
    vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
      { ID: IDS.ChannelEmail, Type: 'Email' } as never,
    ]);
    vi.spyOn(CommunicationEngineBase.Instance, 'Metadata', 'get').mockReturnValue({
      EntityCommunicationMessageTypes: [],
      EntityCommunicationFields: [],
    } as never);
    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
      {
        ID: 'p-contacts',
        EntityID: IDS.ContactsEntity,
        Status: 'Active',
        DriverClass: 'DefaultCommunicationPrincipal',
        Configuration: null,
      } as never,
    ]);
    vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(sendProvider.AsProvider());

    const listId = '70000001-aaaa-4aaa-8aaa-000000000100';
    const raceId = '80000001-aaaa-4aaa-8aaa-000000000101';
    db.Seed('Contacts', { ID: raceId, WorkEmail: 'race-winner@example.test' });
    db.Seed('MJ: Lists', { ID: listId, Name: 'Race Audience', EntityID: IDS.ContactsEntity });
    db.Seed('MJ: List Details', { ListID: listId, RecordID: raceId, Status: 'Active' });

    // Simulate another worker inserting the same endpoint immediately before SendToAudience saves it.
    db.OnceBeforeSave('MJ: Communication Endpoints', () => {
      SeedEndpoint(db, 'race-winner@example.test');
    });

    const res = await SendToAudience({
      Source: { kind: 'list', listId },
      RecipientField: 'WorkEmail',
      Envelope: {
        SenderID: IDS.Sender,
        ProviderID: IDS.Provider,
        ChannelID: IDS.ChannelEmail,
        MessageClass: 'Operational',
      },
      Payload: { Subject: 'Race', Body: 'Hello' },
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });

    expect(res.SendResult?.QueuedCount).toBe(1);
    expect(res.SendResult?.BlockedCount).toBe(0);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['race-winner@example.test']);
  });
});
