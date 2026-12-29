/**
 * Regression tests for UUID RecordID case-mismatch security bugs across SendToAudience,
 * SuppressionListService.SyncList, RecordPublicConsent, CommunicationSendService,
 * ComplianceGate, and Agent owner opt-out inheritance, plus non-UUID case-sensitive PK
 * isolation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import {
  BaseCommunicationConsentBridge,
  CommunicationEngineBase,
  type ConsentChangeEvent,
  type ExternalConsentDecision,
  type ExternalConsentEvalContext,
} from '@memberjunction/communication-types';
import { RegisterClass } from '@memberjunction/global';
import { FakeCommsDb } from './helpers/FakeCommsDb';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  SeedEndpoint,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { CommsActivityWorker } from '../CommsActivityWorker';
import { CommunicationEngine } from '../Engine';
import { CommunicationSendService } from '../CommunicationSendService';
import { ComplianceGate } from '../compliance/ComplianceGate';
import {
  BulkImportConsent,
  InitiateDoubleOptIn,
  RecordPublicConsent,
  SyncExternalConsent,
} from '../ConsentService';
import {
  BuildPrincipalRecordIdSqlFilter,
  BuildPrincipalRecordIdSqlInList,
  NormalizePrincipalRecordID,
  PrincipalRecordIdsEqual,
  PrincipalRecordKey,
} from '../DefaultCommunicationPrincipal';
import { SendToAudience } from '../SendToAudience';
import { SuppressionListService } from '../SuppressionListService';

const NON_UUID_ENTITY_ID = '55555555-5555-4555-8555-5555555555aa';
const SUPP_SOURCE_LIST_ID = '71000001-aaaa-4aaa-8aaa-000000000001';
const SUPP_LIST_CONFIG_ID = '71000001-aaaa-4aaa-8aaa-000000000002';
const AUDIENCE_LIST_ID = '71000001-aaaa-4aaa-8aaa-000000000003';
const NON_UUID_AUDIENCE_LIST_ID = '71000001-aaaa-4aaa-8aaa-000000000004';
const NON_UUID_SUPP_SOURCE_LIST_ID = '71000001-aaaa-4aaa-8aaa-000000000005';
const NON_UUID_SUPP_LIST_CONFIG_ID = '71000001-aaaa-4aaa-8aaa-000000000006';

const SUPPRESSED_CONTACT_LOWER = 'a1b2c3d4-e5f6-4789-abcd-ef1234567801';
const OPTED_OUT_CONTACT_LOWER = 'a1b2c3d4-e5f6-4789-abcd-ef1234567802';
const ALLOWED_CONTACT_LOWER = 'a1b2c3d4-e5f6-4789-abcd-ef1234567803';
const AGENT_OWNER_LOWER = 'a1b2c3d4-e5f6-4789-abcd-ef1234567804';
const AGENT_OWNER_UPPER = AGENT_OWNER_LOWER.toUpperCase();
const AGENT_SELF_LOWER = 'a1b2c3d4-e5f6-4789-abcd-ef1234567805';

function makeContactsEntity(): EntityInfo {
  return new EntityInfo({
    ID: IDS.ContactsEntity,
    Name: 'Contacts',
    Status: 'Active',
    EntityFields: [
      { ID: 'f-id', EntityID: IDS.ContactsEntity, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
      { ID: 'f-email', EntityID: IDS.ContactsEntity, Name: 'WorkEmail', IsPrimaryKey: false, Type: 'nvarchar' },
    ],
  } as never);
}

function makeNonUuidAccountsEntity(): EntityInfo {
  return new EntityInfo({
    ID: NON_UUID_ENTITY_ID,
    Name: 'CaseSensitiveAccounts',
    Status: 'Active',
    EntityFields: [
      { ID: 'f-code', EntityID: NON_UUID_ENTITY_ID, Name: 'AccountCode', IsPrimaryKey: true, Type: 'nvarchar' },
      { ID: 'f-acct-email', EntityID: NON_UUID_ENTITY_ID, Name: 'WorkEmail', IsPrimaryKey: false, Type: 'nvarchar' },
    ],
  } as never);
}

function installEntitiesOnProvider(
  dbProvider: IMetadataProvider,
  entities: EntityInfo[],
): IMetadataProvider {
  Object.assign(dbProvider, {
    Entities: entities,
    EntityByName: (name: string) =>
      entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
    EntityByID: (id: string) =>
      entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
  });
  return dbProvider;
}

describe('Principal RecordID UUID casing consistency across Comms compliance pipeline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('enforces SuppressionListService.SyncList suppressions and RecordPublicConsent opt-outs in SendToAudience despite uppercase source PK vs lowercase RecordID', async () => {
    const db = new FakeCommsDb();
    const sendProvider = new FakeSendProvider();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Product Updates',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const contactsEntity = makeContactsEntity();
    const dbProvider = installEntitiesOnProvider(CommunicationEngineBase.Instance.ProviderToUse, [
      contactsEntity,
    ]);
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

    // FakeCommsDb normalizes `ID` (uniqueidentifier) to UPPERCASE, mirroring SQL Server,
    // while `RecordID` (nvarchar) keeps its exact stored casing.
    db.Seed('Contacts', { ID: SUPPRESSED_CONTACT_LOWER, WorkEmail: 'suppressed@example.test' });
    db.Seed('Contacts', { ID: OPTED_OUT_CONTACT_LOWER, WorkEmail: 'optedout@example.test' });
    db.Seed('Contacts', { ID: ALLOWED_CONTACT_LOWER, WorkEmail: 'allowed@example.test' });

    // 1. Sync a suppression list whose MJ: List Details stores the lowercase UUID
    db.Seed('MJ: Lists', {
      ID: SUPP_SOURCE_LIST_ID,
      Name: 'Do Not Email',
      EntityID: IDS.ContactsEntity,
    });
    db.Seed('MJ: List Details', {
      ListID: SUPP_SOURCE_LIST_ID,
      RecordID: SUPPRESSED_CONTACT_LOWER,
      Status: 'Active',
    });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: SUPP_LIST_CONFIG_ID,
      Name: 'Managed DNS',
      ListID: SUPP_SOURCE_LIST_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      AutoSync: true,
      Status: 'Active',
    });
    const syncRes = await SuppressionListService.Instance.SyncList(
      SUPP_LIST_CONFIG_ID,
      users.CallerUser,
      { Provider: dbProvider },
    );
    expect(syncRes.Success).toBe(true);
    expect(syncRes.AddedCount).toBe(1);

    // 2. Record a public opt-out with lowercase UUID (and verify uppercase re-write hits the same row)
    const optOutRes = await RecordPublicConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: OPTED_OUT_CONTACT_LOWER },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-01T10:00:00Z'),
        Provider: dbProvider,
      },
      users.CallerUser,
    );
    expect(optOutRes.Success).toBe(true);

    // 3. Seed audience list referencing uppercase UUIDs (as SQL Server source query returns)
    db.Seed('MJ: Lists', {
      ID: AUDIENCE_LIST_ID,
      Name: 'Campaign Audience',
      EntityID: IDS.ContactsEntity,
    });
    db.Seed('MJ: List Details', {
      ListID: AUDIENCE_LIST_ID,
      RecordID: SUPPRESSED_CONTACT_LOWER.toUpperCase(),
      Status: 'Active',
    });
    db.Seed('MJ: List Details', {
      ListID: AUDIENCE_LIST_ID,
      RecordID: OPTED_OUT_CONTACT_LOWER.toUpperCase(),
      Status: 'Active',
    });
    db.Seed('MJ: List Details', {
      ListID: AUDIENCE_LIST_ID,
      RecordID: ALLOWED_CONTACT_LOWER.toUpperCase(),
      Status: 'Active',
    });

    // Capture SQL ExtraFilters emitted to RunView to verify dual-DBMS (lowercase + uppercase) expansion
    const capturedFilters: Array<{ EntityName: string; ExtraFilter?: string }> = [];
    const origRunView = dbProvider.RunView.bind(dbProvider);
    vi.spyOn(dbProvider, 'RunView').mockImplementation(async (params: RunViewParams, contextUser) => {
      capturedFilters.push({
        EntityName: params.EntityName ?? '',
        ExtraFilter: params.ExtraFilter,
      });
      return origRunView(params, contextUser);
    });

    const res = await SendToAudience({
      Source: { kind: 'list', listId: AUDIENCE_LIST_ID },
      RecipientField: 'WorkEmail',
      Envelope: {
        SenderID: IDS.Sender,
        ProviderID: IDS.Provider,
        ChannelID: IDS.ChannelEmail,
        PreferenceID: IDS.Preference,
        MessageClass: 'Marketing',
      },
      Payload: { Subject: 'Monthly Update', Body: 'Hello!' },
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });

    // ONLY the allowed contact should be delivered; suppressed + opted-out MUST be blocked!
    expect(res.SendResult?.QueuedCount).toBe(1);
    expect(res.SendResult?.BlockedCount).toBe(2);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['allowed@example.test']);

    // Verify SQL RecordID IN (...) filters expanded both lowercase and uppercase UUIDs for PostgreSQL VARCHAR safety
    const suppFilter = capturedFilters.find(
      (f) => f.EntityName === ENTITY.Suppressions && f.ExtraFilter?.includes('RecordID IN'),
    )?.ExtraFilter;
    expect(suppFilter).toContain(`'${SUPPRESSED_CONTACT_LOWER}'`);
    expect(suppFilter).toContain(`'${SUPPRESSED_CONTACT_LOWER.toUpperCase()}'`);

    const prefFilter = capturedFilters.find(
      (f) => f.EntityName === ENTITY.PrincipalPreferences && f.ExtraFilter?.includes('RecordID IN'),
    )?.ExtraFilter;
    expect(prefFilter).toContain(`'${OPTED_OUT_CONTACT_LOWER}'`);
    expect(prefFilter).toContain(`'${OPTED_OUT_CONTACT_LOWER.toUpperCase()}'`);
  });

  it('enforces Agent endpoint owner opt-out inheritance and owner suppressions when owner UUID casing differs', async () => {
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Agent Digests',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const contactsEntity = makeContactsEntity();
    const dbProvider = installEntitiesOnProvider(CommunicationEngineBase.Instance.ProviderToUse, [
      contactsEntity,
    ]);

    // Owner opted out using LOWERCASE UUID
    await RecordPublicConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: AGENT_OWNER_LOWER },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-01T10:00:00Z'),
        Provider: dbProvider,
      },
      users.CallerUser,
    );

    // Agent endpoint stores OwnerPrincipalRecordID in UPPERCASE UUID
    const agentEp = SeedEndpoint(db, 'agent-case-test@example.test', {
      EndpointKind: 'Agent',
      AgentProtocol: 'Email',
      OwnerPrincipalEntityID: IDS.ContactsEntity,
      OwnerPrincipalRecordID: AGENT_OWNER_UPPER,
    });

    const sendService = new CommunicationSendService();
    const eligibility = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: AGENT_SELF_LOWER.toUpperCase() },
            Endpoint: { CommunicationEndpointID: String(agentEp.ID), Address: 'agent-case-test@example.test' },
          },
        ],
      },
      users.CallerUser,
    );

    expect(eligibility.Sendable).toHaveLength(0);
    expect(eligibility.Blocked).toHaveLength(1);
    expect(eligibility.Blocked[0].Reason).toBe('OptedOut');
    expect(eligibility.Blocked[0].Detail).toContain('owner principal');
  });

  it('keeps non-UUID primary keys strictly case-sensitive so distinct records never collide across suppressions or opt-outs', async () => {
    const db = new FakeCommsDb();
    const sendProvider = new FakeSendProvider();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Account Notices',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const accountsEntity = makeNonUuidAccountsEntity();
    const dbProvider = installEntitiesOnProvider(CommunicationEngineBase.Instance.ProviderToUse, [
      accountsEntity,
    ]);
    vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
      { ID: IDS.ChannelEmail, Type: 'Email' } as never,
    ]);
    vi.spyOn(CommunicationEngineBase.Instance, 'Metadata', 'get').mockReturnValue({
      EntityCommunicationMessageTypes: [],
      EntityCommunicationFields: [],
    } as never);
    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
      {
        ID: 'p-accounts',
        EntityID: NON_UUID_ENTITY_ID,
        Status: 'Active',
        DriverClass: 'DefaultCommunicationPrincipal',
        Configuration: null,
      } as never,
    ]);
    vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(sendProvider.AsProvider());

    // Two distinct non-UUID PK accounts differing only by case: 'Acct-ABC' vs 'acct-abc'
    db.Seed('CaseSensitiveAccounts', { AccountCode: 'Acct-ABC', WorkEmail: 'upper-acct@example.test' });
    db.Seed('CaseSensitiveAccounts', { AccountCode: 'acct-abc', WorkEmail: 'lower-acct@example.test' });

    // Suppress ONLY 'Acct-ABC' via SuppressionListService.SyncList
    db.Seed('MJ: Lists', {
      ID: NON_UUID_SUPP_SOURCE_LIST_ID,
      Name: 'Non-UUID DNS',
      EntityID: NON_UUID_ENTITY_ID,
    });
    db.Seed('MJ: List Details', {
      ListID: NON_UUID_SUPP_SOURCE_LIST_ID,
      RecordID: 'Acct-ABC',
      Status: 'Active',
    });
    db.Seed('MJ: Communication Suppression Lists', {
      ID: NON_UUID_SUPP_LIST_CONFIG_ID,
      Name: 'Non-UUID Managed DNS',
      ListID: NON_UUID_SUPP_SOURCE_LIST_ID,
      Reason: 'Admin Block',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: IDS.ChannelEmail,
      AutoSync: true,
      Status: 'Active',
    });
    const syncRes = await SuppressionListService.Instance.SyncList(
      NON_UUID_SUPP_LIST_CONFIG_ID,
      users.CallerUser,
      { Provider: dbProvider },
    );
    expect(syncRes.Success).toBe(true);
    expect(syncRes.AddedCount).toBe(1);
    expect(db.Rows(ENTITY.Suppressions)[0].RecordID).toBe('Acct-ABC');

    // Also opt out 'Acct-ABC' via RecordPublicConsent (preserving exact case)
    await RecordPublicConsent(
      {
        Principal: { EntityID: NON_UUID_ENTITY_ID, RecordID: 'Acct-ABC' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-01T10:00:00Z'),
        Provider: dbProvider,
      },
      users.CallerUser,
    );

    db.Seed('MJ: Lists', {
      ID: NON_UUID_AUDIENCE_LIST_ID,
      Name: 'Accounts Audience',
      EntityID: NON_UUID_ENTITY_ID,
    });
    db.Seed('MJ: List Details', {
      ListID: NON_UUID_AUDIENCE_LIST_ID,
      RecordID: 'Acct-ABC',
      Status: 'Active',
    });
    db.Seed('MJ: List Details', {
      ListID: NON_UUID_AUDIENCE_LIST_ID,
      RecordID: 'acct-abc',
      Status: 'Active',
    });

    const res = await SendToAudience({
      Source: { kind: 'list', listId: NON_UUID_AUDIENCE_LIST_ID },
      RecipientField: 'WorkEmail',
      Envelope: {
        SenderID: IDS.Sender,
        ProviderID: IDS.Provider,
        ChannelID: IDS.ChannelEmail,
        PreferenceID: IDS.Preference,
        MessageClass: 'Marketing',
      },
      Payload: { Subject: 'Account Notice', Body: 'Hello!' },
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });

    // 'Acct-ABC' is blocked, while 'acct-abc' MUST STILL RECEIVE because non-UUID PKs are case-sensitive!
    expect(res.SendResult?.QueuedCount).toBe(1);
    expect(res.SendResult?.BlockedCount).toBe(1);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['lower-acct@example.test']);
  });

  it('canonicalizes single-UUID RecordIDs in helpers, ComplianceGate, InitiateDoubleOptIn, BulkImportConsent, and SyncExternalConsent while keeping non-UUID and composite PKs strictly case-sensitive', async () => {
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Newsletter',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const compositeEntityId = '55555555-5555-4555-8555-5555555555bb';
    const compositeEntity = new EntityInfo({
      ID: compositeEntityId,
      Name: 'CompositeRecords',
      Status: 'Active',
      EntityFields: [
        { ID: 'f-c1', EntityID: compositeEntityId, Name: 'TenantID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'f-c2', EntityID: compositeEntityId, Name: 'MemberID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
      ],
    } as never);
    const contactsEntity = makeContactsEntity();
    const accountsEntity = makeNonUuidAccountsEntity();
    const dbProvider = installEntitiesOnProvider(CommunicationEngineBase.Instance.ProviderToUse, [
      contactsEntity,
      accountsEntity,
      compositeEntity,
    ]);

    const lowerUuid = 'd1e2f3a4-b5c6-4789-abcd-ef1234567890';
    const upperUuid = lowerUuid.toUpperCase();

    // 1. Single-UUID entity normalizes and expands SQL filters to both casings
    expect(NormalizePrincipalRecordID(IDS.ContactsEntity, upperUuid, dbProvider)).toBe(lowerUuid);
    expect(PrincipalRecordIdsEqual(IDS.ContactsEntity, upperUuid, lowerUuid, dbProvider)).toBe(true);
    expect(PrincipalRecordKey({ EntityID: IDS.ContactsEntity.toUpperCase(), RecordID: upperUuid }, dbProvider)).toBe(
      `${IDS.ContactsEntity}:${lowerUuid}`,
    );
    expect(BuildPrincipalRecordIdSqlFilter('RecordID', IDS.ContactsEntity, upperUuid, dbProvider)).toBe(
      `RecordID IN ('${lowerUuid}','${upperUuid}')`,
    );
    expect(
      BuildPrincipalRecordIdSqlInList([{ EntityID: IDS.ContactsEntity, RecordID: upperUuid }], dbProvider),
    ).toBe(`'${lowerUuid}','${upperUuid}'`);

    // 2. Non-UUID PK entity preserves case strictly even for UUID-shaped values
    expect(NormalizePrincipalRecordID(NON_UUID_ENTITY_ID, upperUuid, dbProvider)).toBe(upperUuid);
    expect(PrincipalRecordIdsEqual(NON_UUID_ENTITY_ID, upperUuid, lowerUuid, dbProvider)).toBe(false);
    expect(BuildPrincipalRecordIdSqlFilter('RecordID', NON_UUID_ENTITY_ID, 'Acct-ABC', dbProvider)).toBe(
      `RecordID='Acct-ABC'`,
    );

    // 3. Composite PK entity preserves case strictly
    expect(NormalizePrincipalRecordID(compositeEntityId, upperUuid, dbProvider)).toBe(upperUuid);
    expect(PrincipalRecordIdsEqual(compositeEntityId, upperUuid, lowerUuid, dbProvider)).toBe(false);

    // 4. Standalone harness without EntityInfo normalizes valid UUIDs and preserves non-UUID strings
    const unknownEntityId = '99999999-9999-4999-8999-999999999999';
    expect(PrincipalRecordIdsEqual(unknownEntityId, upperUuid, lowerUuid, dbProvider)).toBe(true);
    expect(PrincipalRecordIdsEqual(unknownEntityId, 'Acct-ABC', 'acct-abc', dbProvider)).toBe(false);

    // 5. ComplianceGate matches mixed-case UUID principal suppressions and rejects non-UUID case mismatch
    const gate = new ComplianceGate();
    const senderRow = db.Rows(ENTITY.Senders)[0];
    const epRow = SeedEndpoint(db, 'gate-uuid-case@example.test');
    const prefRow = db.Rows(ENTITY.Preferences)[0];
    const uuidSuppBlocked = gate.Evaluate(
      {
        Sender: senderRow as never,
        SenderAncestors: [],
        Principal: { EntityID: IDS.ContactsEntity, RecordID: upperUuid },
        Endpoint: epRow as never,
        Preference: prefRow as never,
        MessageClass: 'Marketing',
        ChannelID: IDS.ChannelEmail,
        Now: new Date('2026-12-15T00:00:00Z'),
      },
      {
        Suppressions: [
          {
            ID: 'supp-uuid-case',
            Status: 'Active',
            ExpiresAt: null,
            CommunicationEndpointID: null,
            EntityID: IDS.ContactsEntity,
            RecordID: lowerUuid,
            CommunicationSenderID: null,
            BaseMessageTypeID: null,
            CommunicationPreferenceID: null,
            Reason: 'Admin Block',
            EffectiveAt: new Date('2026-12-01T00:00:00Z'),
          } as never,
        ],
      },
    );
    expect(uuidSuppBlocked.Decision).toBe('Blocked');
    expect(uuidSuppBlocked.Reason).toBe('Admin Block');

    const nonUuidNotBlocked = gate.Evaluate(
      {
        Sender: senderRow as never,
        SenderAncestors: [],
        Principal: { EntityID: NON_UUID_ENTITY_ID, RecordID: 'acct-abc' },
        Endpoint: epRow as never,
        Preference: prefRow as never,
        MessageClass: 'Marketing',
        ChannelID: IDS.ChannelEmail,
        Now: new Date('2026-12-15T00:00:00Z'),
      },
      {
        Suppressions: [
          {
            ID: 'supp-nonuuid-case',
            Status: 'Active',
            ExpiresAt: null,
            CommunicationEndpointID: null,
            EntityID: NON_UUID_ENTITY_ID,
            RecordID: 'Acct-ABC',
            CommunicationSenderID: null,
            BaseMessageTypeID: null,
            CommunicationPreferenceID: null,
            Reason: 'Admin Block',
            EffectiveAt: new Date('2026-12-01T00:00:00Z'),
          } as never,
        ],
      },
    );
    expect(nonUuidNotBlocked.Decision).toBe('Allowed');

    // 6. ConsentService writers canonicalize single-UUID RecordIDs and collapse mixed-case updates to one row
    const doi = await InitiateDoubleOptIn(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: upperUuid },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        ConsentAt: new Date('2026-12-01T00:00:00Z'),
        Provider: dbProvider,
      },
      users.CallerUser,
    );
    expect(doi.Success).toBe(true);
    expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(1);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].RecordID).toBe(lowerUuid);

    const bulk = await BulkImportConsent(
      {
        Items: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: upperUuid },
            PreferenceID: IDS.Preference,
            SenderID: IDS.Sender,
            State: 'Opted In',
            ConsentAt: new Date('2026-12-02T00:00:00Z'),
          },
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: lowerUuid },
            PreferenceID: IDS.Preference,
            SenderID: IDS.Sender,
            State: 'Opted Out',
            ConsentAt: new Date('2026-12-03T00:00:00Z'),
          },
        ],
        NotifyBridges: false,
        Provider: dbProvider,
      },
      users.CallerUser,
    );
    expect(bulk.Success).toBe(true);
    expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(1);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].RecordID).toBe(lowerUuid);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].State).toBe('Opted Out');

    const synced = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: upperUuid },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted In',
        ConsentAt: new Date('2026-12-04T00:00:00Z'),
        Source: 'API',
        OriginBridgeKey: 'external-crm',
      },
      users.CallerUser,
      { Provider: dbProvider },
    );
    expect(synced.Success).toBe(true);
    expect(synced.Applied).toBe(true);
    expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(1);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].RecordID).toBe(lowerUuid);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].State).toBe('Opted In');
  });
});

const activityUuidCaseBridgeEvents: ConsentChangeEvent[] = [];
let activityUuidCaseBridgeEnabled = false;

@RegisterClass(BaseCommunicationConsentBridge, 'activity-uuid-case-repro-bridge')
class ActivityUuidCaseReproBridge extends BaseCommunicationConsentBridge {
  public get BridgeKey(): string {
    return 'activity-uuid-case-repro-bridge';
  }

  public AppliesToEntity(entityID: string): boolean {
    return (
      activityUuidCaseBridgeEnabled &&
      (entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase() ||
        entityID.toLowerCase() === NON_UUID_ENTITY_ID.toLowerCase())
    );
  }

  public async EvaluateExternalConsent(_ctx: ExternalConsentEvalContext): Promise<ExternalConsentDecision> {
    return { State: 'Unknown' };
  }

  public async OnConsentChanged(ev: ConsentChangeEvent): Promise<void> {
    activityUuidCaseBridgeEvents.push(ev);
  }
}
void ActivityUuidCaseReproBridge;

describe('CommsActivityWorker UUID RecordID canonicalization & token clearing', () => {
  afterEach(() => {
    activityUuidCaseBridgeEnabled = false;
    activityUuidCaseBridgeEvents.length = 0;
    vi.restoreAllMocks();
  });

  it('canonicalizes uppercase UUID RecordID, queries both casings via IN (...), clears ConfirmationToken & ConfirmedAt, and emits canonical bridge events', async () => {
    activityUuidCaseBridgeEnabled = true;
    activityUuidCaseBridgeEvents.length = 0;
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    const ep = SeedEndpoint(db, 'unsub-case@example.test');
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'News',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const contactsEntity = makeContactsEntity();
    const dbProvider = installEntitiesOnProvider(CommunicationEngineBase.Instance.ProviderToUse, [
      contactsEntity,
    ]);

    const lowerUuid = 'd1e2f3a4-b5c6-4789-abcd-ef1234567890';
    const upperUuid = lowerUuid.toUpperCase();
    await InitiateDoubleOptIn(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: lowerUuid },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        Provider: dbProvider,
      },
      users.CallerUser,
    );

    db.Seed(ENTITY.Logs, {
      ID: '88888888-8888-4888-8888-888888888888',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      Status: 'Complete',
      Direction: 'Sending',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: IDS.Preference,
      CommunicationEndpointID: ep.ID,
      EntityID: IDS.ContactsEntity,
      RecordID: upperUuid,
      UnsubscribeToken: '99999999-9999-4999-8999-999999999999',
    });

    const callsBeforeWorker = db.RunViewCalls.length;
    const worker = new CommsActivityWorker();
    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: IDS.Provider,
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-12-10T00:00:00Z'),
          UnsubscribeToken: '99999999-9999-4999-8999-999999999999',
          Source: 'One-Click Header',
          IsMachineEvent: false,
        },
      ],
      users.CallerUser,
      { PersistActivity: false },
    );

    const workerCalls = db.RunViewCalls.slice(callsBeforeWorker);
    const prefLookup = workerCalls.find(
      (c) => c.EntityName === ENTITY.PrincipalPreferences && String(c.ExtraFilter).includes(upperUuid),
    );
    expect(String(prefLookup?.ExtraFilter)).toContain(`IN ('${lowerUuid}','${upperUuid}')`);
    expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(1);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].RecordID).toBe(lowerUuid);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].State).toBe('Opted Out');
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].ConfirmationToken).toBeNull();
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].ConfirmedAt).toBeNull();

    const suppLookup = workerCalls.find(
      (c) => c.EntityName === ENTITY.Suppressions && String(c.ExtraFilter).includes(upperUuid),
    );
    expect(String(suppLookup?.ExtraFilter)).toContain(`IN ('${lowerUuid}','${upperUuid}')`);
    expect(db.Rows(ENTITY.Suppressions)).toHaveLength(1);
    expect(db.Rows(ENTITY.Suppressions)[0].RecordID).toBe(lowerUuid);
    expect(activityUuidCaseBridgeEvents[0]?.Principal.RecordID).toBe(lowerUuid);
  });

  it('canonicalizes a legacy uppercase PrincipalPreference row in-place and preserves exact casing for non-UUID entities', async () => {
    activityUuidCaseBridgeEnabled = true;
    activityUuidCaseBridgeEvents.length = 0;
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    const epUuid = SeedEndpoint(db, 'legacy-upper@example.test');
    const epNonUuid = SeedEndpoint(db, 'nonuuid-case@example.test');
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'News',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const contactsEntity = makeContactsEntity();
    const accountsEntity = makeNonUuidAccountsEntity();
    installEntitiesOnProvider(CommunicationEngineBase.Instance.ProviderToUse, [
      contactsEntity,
      accountsEntity,
    ]);

    const lowerUuid = 'e2f3a4b5-c6d7-4890-abcd-ef1234567891';
    const upperUuid = lowerUuid.toUpperCase();
    db.Seed(ENTITY.PrincipalPreferences, {
      ID: '11112222-3333-4444-8555-666677778888',
      EntityID: IDS.ContactsEntity,
      RecordID: upperUuid,
      CommunicationPreferenceID: IDS.Preference,
      CommunicationSenderID: IDS.Sender,
      State: 'Opted In',
      OptInMethod: 'Double',
      ConfirmationToken: 'stale-confirmed-token',
      ConfirmedAt: new Date('2026-11-01T00:00:00Z'),
      ConsentSource: 'Signup Form',
      ConsentAt: new Date('2026-11-01T00:00:00Z'),
    });
    db.Seed(ENTITY.Logs, {
      ID: '88888888-8888-4888-8888-888888888889',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      Status: 'Complete',
      Direction: 'Sending',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: IDS.Preference,
      CommunicationEndpointID: epUuid.ID,
      EntityID: IDS.ContactsEntity,
      RecordID: lowerUuid,
      UnsubscribeToken: '99999999-9999-4999-8999-999999999991',
    });
    db.Seed(ENTITY.Logs, {
      ID: '88888888-8888-4888-8888-888888888890',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      Status: 'Complete',
      Direction: 'Sending',
      CommunicationSenderID: IDS.Sender,
      CommunicationPreferenceID: IDS.Preference,
      CommunicationEndpointID: epNonUuid.ID,
      EntityID: NON_UUID_ENTITY_ID,
      RecordID: 'Acct-ABC',
      UnsubscribeToken: '99999999-9999-4999-8999-999999999992',
    });

    const worker = new CommsActivityWorker();
    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: IDS.Provider,
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-12-10T01:00:00Z'),
          UnsubscribeToken: '99999999-9999-4999-8999-999999999991',
          Source: 'One-Click Header',
          IsMachineEvent: false,
        },
        {
          CommunicationProviderID: IDS.Provider,
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-12-10T01:05:00Z'),
          UnsubscribeToken: '99999999-9999-4999-8999-999999999992',
          Source: 'One-Click Header',
          IsMachineEvent: false,
        },
      ],
      users.CallerUser,
      { PersistActivity: false },
    );

    const uuidPref = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.EntityID.toLowerCase() === IDS.ContactsEntity.toLowerCase());
    expect(uuidPref?.RecordID).toBe(lowerUuid);
    expect(uuidPref?.State).toBe('Opted Out');
    expect(uuidPref?.ConfirmationToken).toBeNull();
    expect(uuidPref?.ConfirmedAt).toBeNull();

    const nonUuidPref = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.EntityID.toLowerCase() === NON_UUID_ENTITY_ID.toLowerCase());
    expect(nonUuidPref?.RecordID).toBe('Acct-ABC');
    expect(activityUuidCaseBridgeEvents.map((e) => e.Principal.RecordID)).toEqual([lowerUuid, 'Acct-ABC']);
  });
});
