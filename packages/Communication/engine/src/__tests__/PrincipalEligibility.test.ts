import { afterEach, describe, expect, it, vi } from 'vitest';
import * as core from '@memberjunction/core';
import { EntityInfo, Metadata } from '@memberjunction/core';
import {
  BaseCommunicationConsentBridge,
  BaseCommunicationPrincipal,
  CommunicationEngineBase,
  Message,
  type ExternalConsentDecision,
  type ExternalConsentEvalContext,
  type PrincipalAttributes,
  type PrincipalEligibilityContext,
  type PrincipalEligibilityDecision,
  type PrincipalRecordRef,
  type ResolvedEndpoint,
} from '@memberjunction/communication-types';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import { AudienceResolver } from '@memberjunction/lists';

import { ComplianceGate } from '../compliance/ComplianceGate';
import { CommunicationEngine } from '../Engine';
import { CommunicationSendService } from '../CommunicationSendService';
import { DefaultCommunicationPrincipal, PrincipalRecordKey } from '../DefaultCommunicationPrincipal';
import {
  PRINCIPAL_DRIVER_UNREGISTERED_DETAIL,
  PRINCIPAL_ELIGIBILITY_ERROR_DETAIL,
  PrincipalEligibilityCheckError,
} from '../PrincipalEligibility';
import { SendToAudience } from '../SendToAudience';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  SeedEndpoint,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb, type FakeRow } from './helpers/FakeCommsDb';

function toResolvedEndpoint(ep: FakeRow): ResolvedEndpoint {
  return {
    CommunicationEndpointID: String(ep.ID),
    ChannelID: IDS.ChannelEmail,
    NormalizedValue: String(ep.NormalizedValue),
    ValueHash: String(ep.ValueHash),
    RawValue: String(ep.NormalizedValue),
    Domain: ep.Domain === null ? undefined : String(ep.Domain),
  };
}

const TEST_DRIVER_KEY = 'TestPrincipalEligibilityDriver';
const HEALTHY_SECOND_DRIVER_KEY = 'TestHealthySecondPrincipalDriver';
const TEST_BRIDGE_KEY = 'test-eligibility-consent-bridge';
const SECOND_ENTITY_ID = '99999999-2222-4222-8222-222222222222';
const UNREGISTERED_ENTITY_ID = '88888888-3333-4333-8333-333333333333';
const UNREGISTERED_DRIVER_KEY = 'NonExistentSplitDeploymentPrincipalDriver';

const EligibilityTestState = {
  Decisions: new Map<string, PrincipalEligibilityDecision>(),
  CustomCheck: undefined as
    | ((records: PrincipalRecordRef[], context: PrincipalEligibilityContext) => unknown)
    | undefined,
  ThrowOnCheck: undefined as Error | undefined,
  ResolveEndpointsCalls: [] as PrincipalRecordRef[][],
  ResolveAttributesCalls: [] as PrincipalRecordRef[][],
  ResolveJurisdictionCalls: [] as PrincipalRecordRef[][],
  CheckEligibilityCalls: [] as Array<{ records: PrincipalRecordRef[]; context: PrincipalEligibilityContext }>,
  Endpoints: new Map<string, ResolvedEndpoint[]>(),
  BridgeEvalCalls: [] as ExternalConsentEvalContext[],
  Reset(): void {
    this.Decisions.clear();
    this.CustomCheck = undefined;
    this.ThrowOnCheck = undefined;
    this.ResolveEndpointsCalls = [];
    this.ResolveAttributesCalls = [];
    this.ResolveJurisdictionCalls = [];
    this.CheckEligibilityCalls = [];
    this.Endpoints.clear();
    this.BridgeEvalCalls = [];
  },
};

@RegisterClass(BaseCommunicationPrincipal, TEST_DRIVER_KEY)
class TestPrincipalEligibilityDriver extends BaseCommunicationPrincipal {
  public override async CheckEligibility(
    records: PrincipalRecordRef[],
    context: PrincipalEligibilityContext,
  ): Promise<Map<string, PrincipalEligibilityDecision>> {
    EligibilityTestState.CheckEligibilityCalls.push({ records: [...records], context });
    if (EligibilityTestState.ThrowOnCheck) {
      throw EligibilityTestState.ThrowOnCheck;
    }
    if (EligibilityTestState.CustomCheck) {
      return EligibilityTestState.CustomCheck(records, context) as Map<string, PrincipalEligibilityDecision>;
    }
    const out = new Map<string, PrincipalEligibilityDecision>();
    for (const ref of records) {
      const key = PrincipalRecordKey(ref);
      const dec = EligibilityTestState.Decisions.get(key);
      if (dec) {
        out.set(key, dec);
      }
    }
    return out;
  }

  public async ResolveEndpoints(records: PrincipalRecordRef[]): Promise<Map<string, ResolvedEndpoint[]>> {
    EligibilityTestState.ResolveEndpointsCalls.push([...records]);
    const out = new Map<string, ResolvedEndpoint[]>();
    for (const ref of records) {
      const key = PrincipalRecordKey(ref);
      const eps = EligibilityTestState.Endpoints.get(key);
      if (eps) {
        out.set(key, eps);
      }
    }
    return out;
  }

  public async ResolveJurisdiction(records: PrincipalRecordRef[]): Promise<Map<string, string | null>> {
    EligibilityTestState.ResolveJurisdictionCalls.push([...records]);
    return new Map();
  }

  public async ResolveAttributes(records: PrincipalRecordRef[]): Promise<Map<string, PrincipalAttributes>> {
    EligibilityTestState.ResolveAttributesCalls.push([...records]);
    return new Map();
  }
}

@RegisterClass(BaseCommunicationPrincipal, HEALTHY_SECOND_DRIVER_KEY)
class TestHealthySecondPrincipalDriver extends BaseCommunicationPrincipal {
  public async ResolveEndpoints(records: PrincipalRecordRef[]): Promise<Map<string, ResolvedEndpoint[]>> {
    const out = new Map<string, ResolvedEndpoint[]>();
    for (const ref of records) {
      const key = PrincipalRecordKey(ref);
      const eps = EligibilityTestState.Endpoints.get(key);
      if (eps) {
        out.set(key, eps);
      }
    }
    return out;
  }

  public async ResolveJurisdiction(): Promise<Map<string, string | null>> {
    return new Map();
  }

  public async ResolveAttributes(): Promise<Map<string, PrincipalAttributes>> {
    return new Map();
  }
}

@RegisterClass(BaseCommunicationConsentBridge, TEST_BRIDGE_KEY)
class TestEligibilityConsentBridge extends BaseCommunicationConsentBridge {
  public get BridgeKey(): string {
    return TEST_BRIDGE_KEY;
  }

  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase();
  }

  public async EvaluateExternalConsent(ctx: ExternalConsentEvalContext): Promise<ExternalConsentDecision> {
    EligibilityTestState.BridgeEvalCalls.push(ctx);
    return { State: 'Unknown' };
  }
}

// Keep classes referenced so bundlers/tree-shakers preserve @RegisterClass registrations.
void TestPrincipalEligibilityDriver;
void TestHealthySecondPrincipalDriver;
void TestEligibilityConsentBridge;

function setupContactsHarness(
  driverClass: string | null = TEST_DRIVER_KEY,
  enforcementMode: 'Enforce' | 'Shadow' | 'Off' = 'Enforce',
  extraPrincipals: Array<{ ID: string; EntityID: string; DriverClass: string | null; Status: string }> = [],
) {
  EligibilityTestState.Reset();
  const db = new FakeCommsDb();
  const sendProvider = new FakeSendProvider();
  const users = InstallCommsEngine(db);
  SeedSender(db, { EnforcementMode: enforcementMode });
  db.Seed(ENTITY.Preferences, {
    ID: IDS.Preference,
    Name: 'Newsletter',
    Status: 'Active',
    MessageClass: 'Marketing',
    DefaultState: 'Opted In',
    CommunicationSenderID: null,
  });

  const contactsEntity = new EntityInfo({
    ID: IDS.ContactsEntity,
    Name: 'Contacts',
    Status: 'Active',
    EntityFields: [
      { ID: 'f-id', EntityID: IDS.ContactsEntity, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
      { ID: 'f-email', EntityID: IDS.ContactsEntity, Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
      { ID: 'f-name', EntityID: IDS.ContactsEntity, Name: 'FullName', IsPrimaryKey: false, Type: 'nvarchar' },
    ],
  } as never);
  const secondEntity = new EntityInfo({
    ID: SECOND_ENTITY_ID,
    Name: 'Members',
    Status: 'Active',
    EntityFields: [
      { ID: 'f2-id', EntityID: SECOND_ENTITY_ID, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
      { ID: 'f2-email', EntityID: SECOND_ENTITY_ID, Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
    ],
  } as never);
  const caseSensitiveEntityId = '77777777-4444-4444-8444-444444444444';
  const caseSensitiveEntity = new EntityInfo({
    ID: caseSensitiveEntityId,
    Name: 'CaseSensitiveCodes',
    Status: 'Active',
    EntityFields: [
      { ID: 'f3-code', EntityID: caseSensitiveEntityId, Name: 'Code', IsPrimaryKey: true, Type: 'nvarchar' },
      { ID: 'f3-email', EntityID: caseSensitiveEntityId, Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
    ],
  } as never);
  const dbProvider = CommunicationEngineBase.Instance.ProviderToUse;
  Object.assign(dbProvider, {
    Entities: [...(dbProvider.Entities ?? []), contactsEntity, secondEntity, caseSensitiveEntity],
    EntityByName: (n: string) =>
      n === 'Contacts'
        ? contactsEntity
        : n === 'Members'
          ? secondEntity
          : n === 'CaseSensitiveCodes'
            ? caseSensitiveEntity
            : undefined,
    EntityByID: (id: string) =>
      id.toLowerCase() === IDS.ContactsEntity.toLowerCase()
        ? contactsEntity
        : id.toLowerCase() === SECOND_ENTITY_ID.toLowerCase()
          ? secondEntity
          : id.toLowerCase() === caseSensitiveEntityId.toLowerCase()
            ? caseSensitiveEntity
            : undefined,
  });
  Metadata.Provider = dbProvider;

  // Update the default seeded Contacts principal row in FakeCommsDb so ProcessDueScheduledLogs
  // -> refreshStalePrincipals sees exact parity with CommunicationEngineBase.Instance.Principals.
  db.WriteRows(ENTITY.Principals, {
    DriverClass: driverClass,
    Status: driverClass !== null ? 'Active' : 'Disabled',
  });
  const seededContactsPrincipal = db.Rows(ENTITY.Principals)[0];
  const addedPrincipals = [
    {
      ID: 'principal-second-healthy',
      EntityID: SECOND_ENTITY_ID,
      DriverClass: HEALTHY_SECOND_DRIVER_KEY,
      Status: 'Active',
    },
    ...extraPrincipals,
  ];
  for (const row of addedPrincipals) {
    db.Seed(ENTITY.Principals, row);
  }
  const principalRows = [
    {
      ID: String(seededContactsPrincipal['ID']),
      EntityID: String(seededContactsPrincipal['EntityID']),
      DriverClass: (seededContactsPrincipal['DriverClass'] as string | null) ?? null,
      Status: String(seededContactsPrincipal['Status']),
      Configuration: null,
    },
    ...addedPrincipals.map((p) => ({ ...p, Configuration: null })),
  ];

  vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockReturnValue(true);
  vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue(principalRows as never);
  vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
    { ID: IDS.ChannelEmail, Type: 'Email' } as never,
  ]);
  vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);

  const service = new CommunicationSendService({
    InstanceEnforcementMode: enforcementMode,
  });
  const resolveProvider = () => sendProvider.AsProvider();
  vi.spyOn(CommunicationEngine.Instance, 'Send').mockImplementation((params, user) =>
    service.Send(params, user, resolveProvider),
  );

  return { db, sendProvider, users, service, resolveProvider, contactsEntity, dbProvider };
}

describe('BaseCommunicationPrincipal.CheckEligibility', () => {
  afterEach(() => {
    EligibilityTestState.Reset();
    vi.restoreAllMocks();
  });

  it('blocks PrincipalIneligible in EvaluateEligibility & Send even when explicit Endpoint is given, creating zero endpoint rows, zero consent-bridge reads, and zero ComplianceGate evaluations', async () => {
    const { db, sendProvider, users, service, resolveProvider } = setupContactsHarness();
    const activeId = '10000001-1111-4111-8111-111111111111';
    const archivedId = '10000002-1111-4111-8111-111111111111';

    const activeEp = SeedEndpoint(db, 'active@example.test', { ID: 'ep-active-1' });
    const archivedEp = SeedEndpoint(db, 'archived@example.test', { ID: 'ep-archived-1' });
    const endpointCountBefore = db.Rows(ENTITY.Endpoints).length;

    const activeRef: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: activeId };
    const archivedRef: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: archivedId };
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(activeRef), [toResolvedEndpoint(activeEp)]);
    EligibilityTestState.Decisions.set(PrincipalRecordKey(archivedRef), {
      Eligible: false,
      ReasonCode: 'PrincipalArchived',
      Detail: 'Record is archived and cannot receive communications',
    });

    const gateEvaluateSpy = vi.spyOn(ComplianceGate.prototype, 'Evaluate');

    const evalRes = await service.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          MessageClass: 'Marketing',
          PreferenceID: IDS.Preference,
        },
        Recipients: [
          { Principal: activeRef },
          // Explicit endpoints supplied alongside Principal — must STILL be blocked without creating ad-hoc endpoints
          { Principal: archivedRef, Endpoint: { CommunicationEndpointID: String(archivedEp.ID) } },
          { Principal: archivedRef, Endpoint: { Address: 'brand-new-archived@example.test' } },
        ],
      },
      users.CallerUser,
    );

    expect(evalRes.Sendable).toHaveLength(1);
    expect(evalRes.Sendable[0].Principal?.RecordID).toBe(activeId);

    expect(evalRes.Blocked).toHaveLength(2);
    for (const blk of evalRes.Blocked) {
      expect(blk.Reason).toBe('PrincipalIneligible');
      expect(blk.Detail).toBe('Record is archived and cannot receive communications');
      expect(blk.Principal?.RecordID).toBe(archivedId);
    }

    // Zero new endpoint rows created for the ineligible principal (brand-new-archived@example.test never upserted)
    expect(db.Rows(ENTITY.Endpoints)).toHaveLength(endpointCountBefore);
    expect(db.Rows(ENTITY.Endpoints).some((r) => r['NormalizedValue'] === 'brand-new-archived@example.test')).toBe(false);

    // ComplianceGate.Evaluate ran ONLY for activeId, never for archivedId
    expect(gateEvaluateSpy).toHaveBeenCalledTimes(1);
    expect(gateEvaluateSpy.mock.calls[0][0].Principal?.RecordID).toBe(activeId);

    // Ineligible principal never reached ResolveEndpoints, ResolveAttributes, ResolveJurisdiction, or ConsentBridge
    expect(EligibilityTestState.ResolveEndpointsCalls.flat().map((r) => r.RecordID)).toEqual([activeId]);
    expect(EligibilityTestState.ResolveAttributesCalls.flat().map((r) => r.RecordID)).toEqual([activeId]);
    expect(EligibilityTestState.ResolveJurisdictionCalls.flat().map((r) => r.RecordID)).toEqual([activeId]);
    expect(EligibilityTestState.BridgeEvalCalls.map((c) => c.Principal.RecordID)).toEqual([activeId]);

    // Send() enforces the exact same block
    const sendRes = await service.Send(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          MessageClass: 'Marketing',
          PreferenceID: IDS.Preference,
        },
        Payload: { Subject: 'Hello', Body: 'Test body' },
        Recipients: [
          { Principal: activeRef },
          { Principal: archivedRef, Endpoint: { CommunicationEndpointID: String(archivedEp.ID) } },
        ],
      },
      users.CallerUser,
      resolveProvider,
    );
    expect(sendRes.Success).toBe(true);
    expect(sendRes.QueuedCount).toBe(1);
    expect(sendRes.BlockedCount).toBe(1);
    expect(sendRes.Outcomes?.find((o) => o.Status === 'Blocked')?.Reason).toBe('PrincipalIneligible');
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['active@example.test']);
  });

  it('hard-blocks PrincipalIneligible in Shadow and Off enforcement modes alike', async () => {
    for (const mode of ['Shadow', 'Off'] as const) {
      const { db, users, service } = setupContactsHarness(TEST_DRIVER_KEY, mode);
      const inactiveId = '10000003-1111-4111-8111-111111111111';
      const ep = SeedEndpoint(db, 'inactive@example.test', { ID: `ep-shadow-${mode}` });
      const inactiveRef: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: inactiveId };
      EligibilityTestState.Decisions.set(PrincipalRecordKey(inactiveRef), {
        Eligible: false,
        ReasonCode: 'PrincipalInactive',
        Detail: 'Inactive record',
      });

      const res = await service.EvaluateEligibility(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Marketing',
            PreferenceID: IDS.Preference,
          },
          Recipients: [{ Principal: inactiveRef, Endpoint: { CommunicationEndpointID: String(ep.ID) } }],
        },
        users.CallerUser,
      );

      expect(res.Sendable).toHaveLength(0);
      expect(res.Blocked).toHaveLength(1);
      expect(res.Blocked[0].Reason).toBe('PrincipalIneligible');
      expect(EligibilityTestState.BridgeEvalCalls).toHaveLength(0);
    }
  });

  it('supports per-MessageClass eligibility: refuses Marketing while allowing Transactional for the same principal', async () => {
    const { db, users, service } = setupContactsHarness();
    const recId = '10000004-1111-4111-8111-111111111111';
    const ref: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: recId };
    const ep = SeedEndpoint(db, 'txonly@example.test', { ID: 'ep-msgclass-1' });
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(ref), [toResolvedEndpoint(ep)]);
    EligibilityTestState.CustomCheck = (records, context) => {
      const map = new Map<string, PrincipalEligibilityDecision>();
      if (context.MessageClass === 'Marketing') {
        for (const r of records) {
          map.set(PrincipalRecordKey(r), {
            Eligible: false,
            ReasonCode: 'PrincipalMarketingRestricted',
            Detail: 'Restricted from marketing messages',
          });
        }
      }
      return map;
    };

    const mktRes = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Marketing', PreferenceID: IDS.Preference },
        Recipients: [{ Principal: ref }],
      },
      users.CallerUser,
    );
    expect(mktRes.Sendable).toHaveLength(0);
    expect(mktRes.Blocked[0]?.Reason).toBe('PrincipalIneligible');

    const txRes = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Transactional' },
        Recipients: [{ Principal: ref }],
      },
      users.CallerUser,
    );
    expect(txRes.Sendable).toHaveLength(1);
    expect(txRes.Blocked).toHaveLength(0);
  });

  it('isolates driver throws per entity group under PrincipalEligibilityError with sanitized Detail, throws in Send() for queue retry, and preserves DeferredPayload in ProcessDueScheduledLogs', async () => {
    const { db, users, service, resolveProvider } = setupContactsHarness();
    const failA = '10000005-1111-4111-8111-111111111111';
    const failB = '10000006-1111-4111-8111-111111111111';
    const healthyMemberId = '40000001-1111-4111-8111-111111111111';

    const refFailA: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: failA };
    const refFailB: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: failB };
    const refHealthy: PrincipalRecordRef = { EntityID: SECOND_ENTITY_ID, RecordID: healthyMemberId };

    const epA = SeedEndpoint(db, 'throw-a@example.test', { ID: 'ep-throw-a' });
    const epB = SeedEndpoint(db, 'throw-b@example.test', { ID: 'ep-throw-b' });
    const epHealthy = SeedEndpoint(db, 'healthy-member@example.test', { ID: 'ep-healthy-m' });
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(refHealthy), [toResolvedEndpoint(epHealthy)]);
    EligibilityTestState.ThrowOnCheck = new Error('transient eligibility backend timeout: secret host 10.0.0.9');

    const logErrorSpy = vi.spyOn(core, 'LogError').mockImplementation(() => undefined);

    // 1. EvaluateEligibility: failing entity group (2 recipients) blocked with PrincipalEligibilityError
    //    and sanitized Detail, while healthy second entity group still succeeds!
    const evalRes = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Recipients: [
          { Principal: refFailA, Endpoint: { CommunicationEndpointID: String(epA.ID) } },
          { Principal: refFailB, Endpoint: { CommunicationEndpointID: String(epB.ID) } },
          { Principal: refHealthy },
        ],
      },
      users.CallerUser,
    );

    expect(evalRes.Sendable).toHaveLength(1);
    expect(evalRes.Sendable[0].Principal?.RecordID).toBe(healthyMemberId);
    expect(evalRes.Blocked).toHaveLength(2);
    for (const blk of evalRes.Blocked) {
      expect(blk.Reason).toBe('PrincipalEligibilityError');
      expect(blk.Detail).toBe(PRINCIPAL_ELIGIBILITY_ERROR_DETAIL);
      expect(blk.Detail).not.toContain('10.0.0.9');
      expect(blk.Detail).not.toContain('transient eligibility backend timeout');
    }
    expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('transient eligibility backend timeout'));
    expect(EligibilityTestState.ResolveEndpointsCalls).toHaveLength(0);
    expect(EligibilityTestState.BridgeEvalCalls).toHaveLength(0);

    // 2. Send(): throws PrincipalEligibilityCheckError so work-queue chunks retry instead of dropping messages
    await expect(
      service.Send(
        {
          Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
          Payload: { Subject: 'Hello', Body: 'Body' },
          Recipients: [{ Principal: refFailA, Endpoint: { CommunicationEndpointID: String(epA.ID) } }],
        },
        users.CallerUser,
        resolveProvider,
      ),
    ).rejects.toThrow(PrincipalEligibilityCheckError);

    // 3. ProcessDueScheduledLogs: transient error marks Failed WITHOUT clearing DeferredPayload,
    //    whereas permanent PrincipalIneligible clears DeferredPayload = null!
    const pastDate = new Date(Date.now() - 60_000);
    const deferredJson = JSON.stringify({ Subject: 'Deferred', Body: 'Keep me on transient error' });
    db.Seed(ENTITY.Logs, {
      ID: 'log-deferred-transient',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: epA.ID,
      RecipientAddress: 'throw-a@example.test',
      EntityID: IDS.ContactsEntity,
      RecordID: failA,
      MessageClass: 'Operational',
      Status: 'Pending',
      ScheduledAt: pastDate,
      MessageDate: pastDate,
      DeferredPayload: deferredJson,
      Direction: 'Sending',
      IsDryRun: false,
    });

    const sweepTransient = await service.ProcessDueScheduledLogs(users.SystemUser, resolveProvider, 10);
    expect(sweepTransient.Failed).toBe(1);
    const logAfterTransient = db.Rows(ENTITY.Logs).find((r) => r['ID'] === 'log-deferred-transient');
    expect(logAfterTransient?.['Status']).toBe('Failed');
    expect(logAfterTransient?.['DeferredPayload']).toBe(deferredJson);
    expect(String(logAfterTransient?.['ErrorMessage'] ?? '')).toBe(PRINCIPAL_ELIGIBILITY_ERROR_DETAIL);

    // Now test permanent PrincipalIneligible clearing DeferredPayload
    EligibilityTestState.ThrowOnCheck = undefined;
    EligibilityTestState.Decisions.set(PrincipalRecordKey(refFailB), {
      Eligible: false,
      ReasonCode: 'PrincipalArchived',
      Detail: 'Archived permanently',
    });
    db.Seed(ENTITY.Logs, {
      ID: 'log-deferred-permanent',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: epB.ID,
      RecipientAddress: 'throw-b@example.test',
      EntityID: IDS.ContactsEntity,
      RecordID: failB,
      MessageClass: 'Operational',
      Status: 'Pending',
      ScheduledAt: pastDate,
      MessageDate: pastDate,
      DeferredPayload: deferredJson,
      Direction: 'Sending',
      IsDryRun: false,
    });
    const sweepPerm = await service.ProcessDueScheduledLogs(users.SystemUser, resolveProvider, 10);
    expect(sweepPerm.Failed).toBe(1);
    const logAfterPerm = db.Rows(ENTITY.Logs).find((r) => r['ID'] === 'log-deferred-permanent');
    expect(logAfterPerm?.['Status']).toBe('Failed');
    expect(logAfterPerm?.['DeferredPayload']).toBeNull();
    expect(logAfterPerm?.['ErrorMessage']).toBe('Archived permanently');
  });

  it('handles unregistered custom principal drivers across EvaluateEligibility, Send (direct + Agent owner), ProcessDueScheduledLogs (Agent owner stays Pending), and SendToAudience', async () => {
    const { db, sendProvider, users, service, resolveProvider, dbProvider } = setupContactsHarness(TEST_DRIVER_KEY, 'Enforce', [
      {
        ID: 'principal-unregistered',
        EntityID: UNREGISTERED_ENTITY_ID,
        DriverClass: UNREGISTERED_DRIVER_KEY,
        Status: 'Active',
      },
    ]);
    vi.spyOn(core, 'LogError').mockImplementation(() => undefined);

    const unregId = '50000001-1111-4111-8111-111111111111';
    const healthyId = '50000002-1111-4111-8111-111111111111';
    const unregRef: PrincipalRecordRef = { EntityID: UNREGISTERED_ENTITY_ID, RecordID: unregId };
    const healthyRef: PrincipalRecordRef = { EntityID: SECOND_ENTITY_ID, RecordID: healthyId };
    const healthyEp = SeedEndpoint(db, 'healthy-split@example.test', { ID: 'ep-healthy-split' });
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(healthyRef), [toResolvedEndpoint(healthyEp)]);

    // 1. EvaluateEligibility: isolates unregistered entity group while healthy entity succeeds
    const evalRes = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Recipients: [{ Principal: unregRef }, { Principal: healthyRef }],
      },
      users.CallerUser,
    );
    expect(evalRes.Sendable).toHaveLength(1);
    expect(evalRes.Sendable[0].Principal?.RecordID).toBe(healthyId);
    expect(evalRes.Blocked).toHaveLength(1);
    expect(evalRes.Blocked[0].Reason).toBe('PrincipalEligibilityError');
    expect(evalRes.Blocked[0].Detail).toBe(PRINCIPAL_DRIVER_UNREGISTERED_DETAIL);

    // 2. Send() direct principal with unregistered driver throws PrincipalEligibilityCheckError
    await expect(
      service.Send(
        {
          Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
          Payload: { Subject: 'Direct', Body: 'Body' },
          Recipients: [{ Principal: unregRef }],
        },
        users.CallerUser,
        resolveProvider,
      ),
    ).rejects.toThrow(PrincipalEligibilityCheckError);

    // 3. Send() with Agent endpoint whose OwnerPrincipal has an unregistered driver:
    //    fails closed with Blocked (PrincipalEligibilityError) without crashing the healthy recipient!
    const agentEp = SeedEndpoint(db, 'agent-unreg-owner@example.test', {
      ID: 'ep-agent-unreg',
      EndpointKind: 'Agent',
      OwnerPrincipalEntityID: UNREGISTERED_ENTITY_ID,
      OwnerPrincipalRecordID: unregId,
    });
    const sendAgentBatch = await service.Send(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Payload: { Subject: 'Mixed', Body: 'Body' },
        Recipients: [
          { Endpoint: { CommunicationEndpointID: String(agentEp.ID) } },
          { Principal: healthyRef },
        ],
      },
      users.CallerUser,
      resolveProvider,
    );
    expect(sendAgentBatch.Success).toBe(true);
    expect(sendAgentBatch.QueuedCount).toBe(1);
    expect(sendAgentBatch.BlockedCount).toBe(1);
    const agentOutcome = sendAgentBatch.Outcomes?.find((o) => o.Status === 'Blocked');
    expect(agentOutcome?.Reason).toBe('PrincipalEligibilityError');
    expect(agentOutcome?.Detail).toBe(PRINCIPAL_DRIVER_UNREGISTERED_DETAIL);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['healthy-split@example.test']);

    // 4. ProcessDueScheduledLogs for Agent endpoint whose OwnerPrincipal has unregistered driver:
    //    leaves log Pending with DeferredPayload intact and increments Redeferred (never permanently Failed)!
    const deferredJson = JSON.stringify({ Subject: 'Deferred Agent', Body: 'Retry on owner server' });
    const pastAgentDate = new Date(Date.now() - 60_000);
    db.Seed(ENTITY.Logs, {
      ID: 'log-deferred-agent-unreg',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: agentEp.ID,
      RecipientAddress: 'agent-unreg-owner@example.test',
      EntityID: null,
      RecordID: null,
      MessageClass: 'Operational',
      Status: 'Pending',
      ScheduledAt: pastAgentDate,
      MessageDate: pastAgentDate,
      DeferredPayload: deferredJson,
      Direction: 'Sending',
      IsDryRun: false,
    });
    const sweepAgent = await service.ProcessDueScheduledLogs(users.SystemUser, resolveProvider, 10);
    expect(sweepAgent.Redeferred).toBe(1);
    expect(sweepAgent.Failed).toBe(0);
    const logAfterAgent = db.Rows(ENTITY.Logs).find((r) => r['ID'] === 'log-deferred-agent-unreg');
    expect(logAfterAgent?.['Status']).toBe('Pending');
    expect(logAfterAgent?.['DeferredPayload']).toBe(deferredJson);

    // 5. SendToAudience for an entity with unregistered custom driver fails closed (throws) with zero endpoints created
    const unregEntity = new EntityInfo({
      ID: UNREGISTERED_ENTITY_ID,
      Name: 'UnregisteredRecords',
      Status: 'Active',
      EntityFields: [
        { ID: 'fu-id', EntityID: UNREGISTERED_ENTITY_ID, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'fu-email', EntityID: UNREGISTERED_ENTITY_ID, Name: 'Email', IsPrimaryKey: false, Type: 'nvarchar' },
      ],
    } as never);
    Object.assign(dbProvider, {
      Entities: [...(dbProvider.Entities ?? []), unregEntity],
      EntityByName: (n: string) => (n === 'UnregisteredRecords' ? unregEntity : undefined),
    });
    vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
      EntityName: 'UnregisteredRecords',
      RecordIds: [unregId],
    });
    const epsBefore = db.Rows(ENTITY.Endpoints).length;
    await expect(
      SendToAudience({
        Source: { Kind: 'Ids', EntityName: 'UnregisteredRecords', RecordIds: [unregId] },
        RecipientField: 'Email',
        PreviewOnly: true,
        ContextUser: users.CallerUser,
        Provider: dbProvider,
      }),
    ).rejects.toThrow(PrincipalEligibilityCheckError);
    expect(db.Rows(ENTITY.Endpoints)).toHaveLength(epsBefore);
  });

  it('matches uppercase SQL Server UUID keys returned by a driver and logs a warning on unmatched decision keys', async () => {
    const { db, users, service } = setupContactsHarness();
    const recId = 'abcdef01-2345-4678-89ab-cdef01234567';
    const ref: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: recId };
    const ep = SeedEndpoint(db, 'upper-uuid@example.test', { ID: 'ep-upper-uuid' });
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(ref), [toResolvedEndpoint(ep)]);

    EligibilityTestState.CustomCheck = () => {
      const m = new Map<string, PrincipalEligibilityDecision>();
      // Uppercase SQL Server UUID on BOTH entity and record sides
      m.set(`${IDS.ContactsEntity.toUpperCase()}:${recId.toUpperCase()}`, {
        Eligible: false,
        ReasonCode: 'PrincipalArchived',
        Detail: 'Matched via uppercase UUID',
      });
      // Extra unmatched key (wrong format / unknown record) -> must trigger LogError warning
      m.set('bad-key-format', { Eligible: false, ReasonCode: 'Ignored' });
      return m;
    };

    const logErrorSpy = vi.spyOn(core, 'LogError').mockImplementation(() => undefined);
    const res = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Recipients: [{ Principal: ref }],
      },
      users.CallerUser,
    );

    expect(res.Sendable).toHaveLength(0);
    expect(res.Blocked).toHaveLength(1);
    expect(res.Blocked[0].Reason).toBe('PrincipalIneligible');
    expect(res.Blocked[0].Detail).toBe('Matched via uppercase UUID');
    expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('unmatched decision key(s)'));
    expect(logErrorSpy).not.toHaveBeenCalledWith(expect.stringContaining('malformed decision'));
  });

  it('fails closed identically across EvaluateEligibility, Send, and SendToAudience when a driver returns a non-Map value', async () => {
    const { db, users, service, resolveProvider, dbProvider } = setupContactsHarness();
    const recId = '60000001-1111-4111-8111-111111111111';
    const ref: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: recId };
    const ep = SeedEndpoint(db, 'nonmap@example.test', { ID: 'ep-nonmap' });
    vi.spyOn(core, 'LogError').mockImplementation(() => undefined);

    for (const malformed of [null, undefined, { bad: true }] as const) {
      EligibilityTestState.CustomCheck = () => malformed;

      const evalRes = await service.EvaluateEligibility(
        {
          Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
          Recipients: [{ Principal: ref, Endpoint: { CommunicationEndpointID: String(ep.ID) } }],
        },
        users.CallerUser,
      );
      expect(evalRes.Sendable).toHaveLength(0);
      expect(evalRes.Blocked[0]?.Reason).toBe('PrincipalEligibilityError');
      expect(evalRes.Blocked[0]?.Detail).toBe(PRINCIPAL_ELIGIBILITY_ERROR_DETAIL);

      await expect(
        service.Send(
          {
            Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
            Payload: { Subject: 'Hi', Body: 'Body' },
            Recipients: [{ Principal: ref, Endpoint: { CommunicationEndpointID: String(ep.ID) } }],
          },
          users.CallerUser,
          resolveProvider,
        ),
      ).rejects.toThrow(PrincipalEligibilityCheckError);

      vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
        EntityName: 'Contacts',
        RecordIds: [recId],
      });
      await expect(
        SendToAudience({
          Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [recId] },
          RecipientField: 'Email',
          PreviewOnly: true,
          ContextUser: users.CallerUser,
          Provider: dbProvider,
        }),
      ).rejects.toThrow(PrincipalEligibilityCheckError);
    }
  });

  it('auto-loads CommunicationEngineBase in SendToAudience when not yet loaded so custom principal eligibility is never bypassed', async () => {
    const { db, users, dbProvider } = setupContactsHarness();
    const recId = '70000001-1111-4111-8111-111111111111';
    const ref: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: recId };
    EligibilityTestState.Decisions.set(PrincipalRecordKey(ref), {
      Eligible: false,
      ReasonCode: 'PrincipalInactive',
      Detail: 'Blocked after auto-config',
    });
    db.Seed('Contacts', { ID: recId, Email: 'autoload@example.test', FullName: 'Auto Load' });

    let isLoaded = false;
    vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockImplementation(() => isLoaded);
    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockImplementation(() =>
      isLoaded
        ? ([
            {
              ID: 'principal-contacts-elig',
              EntityID: IDS.ContactsEntity,
              DriverClass: TEST_DRIVER_KEY,
              Status: 'Active',
              Configuration: null,
            },
          ] as never)
        : ([] as never),
    );
    const configSpy = vi
      .spyOn(CommunicationEngineBase.Instance, 'Config')
      .mockImplementation(async () => {
        isLoaded = true;
      });
    vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
      EntityName: 'Contacts',
      RecordIds: [recId],
    });

    const previewRes = await SendToAudience({
      Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [recId] },
      RecipientField: 'Email',
      PreviewOnly: true,
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });

    expect(configSpy).toHaveBeenCalledTimes(1);
    expect(previewRes.WillReceiveCount).toBe(0);
    expect(previewRes.Skipped).toEqual([
      { RecordID: recId, Reason: 'PRINCIPAL_INELIGIBLE', Message: 'Blocked after auto-config' },
    ]);
  });

  it('blocks an Agent endpoint when its OwnerPrincipal is ineligible (even in Shadow mode) without calling consent bridges for the owner', async () => {
    const { db, users, service } = setupContactsHarness(TEST_DRIVER_KEY, 'Shadow');
    const ownerId = '10000007-1111-4111-8111-111111111111';
    const ownerRef: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: ownerId };
    const agentEp = SeedEndpoint(db, 'agent-bot@example.test', {
      ID: 'ep-agent-1',
      EndpointKind: 'Agent',
      OwnerPrincipalEntityID: IDS.ContactsEntity,
      OwnerPrincipalRecordID: ownerId,
    });

    EligibilityTestState.Decisions.set(PrincipalRecordKey(ownerRef), {
      Eligible: false,
      ReasonCode: 'PrincipalMerged',
      Detail: 'Owner record was merged and is inactive',
    });

    const res = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Recipients: [{ Endpoint: { CommunicationEndpointID: String(agentEp.ID) } }],
      },
      users.CallerUser,
    );

    expect(res.Sendable).toHaveLength(0);
    expect(res.Blocked).toHaveLength(1);
    expect(res.Blocked[0].Reason).toBe('PrincipalIneligible');
    expect(res.Blocked[0].Detail).toBe('Owner record was merged and is inactive');
    expect(EligibilityTestState.BridgeEvalCalls).toHaveLength(0);
  });

  it('SendToAudience skips PRINCIPAL_INELIGIBLE across PreviewOnly, Compliance V2 (zero endpoints upserted), and Classic SendMessages', async () => {
    const { db, sendProvider, users, dbProvider } = setupContactsHarness();
    const eligibleId = '20000001-1111-4111-8111-111111111111';
    const ineligibleId = '20000002-1111-4111-8111-111111111111';
    const ineligibleRef: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: ineligibleId };

    EligibilityTestState.Decisions.set(PrincipalRecordKey(ineligibleRef), {
      Eligible: false,
      ReasonCode: 'PrincipalInactive',
      Detail: 'Contact is inactive',
    });

    db.Seed('Contacts', { ID: eligibleId, Email: 'eligible@example.test', FullName: 'Eligible User' });
    db.Seed('Contacts', { ID: ineligibleId, Email: 'ineligible@example.test', FullName: 'Ineligible User' });

    vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
      EntityName: 'Contacts',
      RecordIds: [eligibleId, ineligibleId],
    });

    // 1. PreviewOnly
    const previewRes = await SendToAudience({
      Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [eligibleId, ineligibleId] },
      RecipientField: 'Email',
      FullNameField: 'FullName',
      PreviewOnly: true,
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });
    expect(previewRes.TotalAudienceSize).toBe(2);
    expect(previewRes.WillReceiveCount).toBe(1);
    expect(previewRes.SkippedCount).toBe(1);
    expect(previewRes.Skipped).toEqual([
      { RecordID: ineligibleId, Reason: 'PRINCIPAL_INELIGIBLE', Message: 'Contact is inactive' },
    ]);
    expect(previewRes.PreviewRecipients?.map((r) => r.RecordID)).toEqual([eligibleId]);
    expect(db.Rows(ENTITY.Endpoints)).toHaveLength(0);

    // 2. Compliance V2 (Envelope)
    const v2Res = await SendToAudience({
      Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [eligibleId, ineligibleId] },
      RecipientField: 'Email',
      FullNameField: 'FullName',
      Envelope: {
        SenderID: IDS.Sender,
        ChannelID: IDS.ChannelEmail,
        MessageClass: 'Operational',
      },
      Payload: { Subject: 'Update', Body: 'Body text' },
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });
    expect(v2Res.WillReceiveCount).toBe(1);
    expect(v2Res.Skipped).toEqual([
      { RecordID: ineligibleId, Reason: 'PRINCIPAL_INELIGIBLE', Message: 'Contact is inactive' },
    ]);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['eligible@example.test']);
    const endpointsAfterV2 = db.Rows(ENTITY.Endpoints);
    expect(endpointsAfterV2.some((e) => e['NormalizedValue'] === 'eligible@example.test')).toBe(true);
    expect(endpointsAfterV2.some((e) => e['NormalizedValue'] === 'ineligible@example.test')).toBe(false);

    // 3. Classic path (ProviderName + SendMessages)
    const sendMessagesSpy = vi.spyOn(CommunicationEngine.Instance, 'SendMessages').mockResolvedValue([]);
    const endpointsBeforeClassic = db.Rows(ENTITY.Endpoints).length;
    const classicMsg = new Message();
    classicMsg.From = 'sender@example.test';
    classicMsg.Subject = 'Classic';
    classicMsg.Body = 'Classic body';

    const classicRes = await SendToAudience({
      Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [eligibleId, ineligibleId] },
      RecipientField: 'Email',
      ProviderName: 'Fake Email Provider',
      ProviderMessageTypeName: 'Email',
      Message: classicMsg,
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });
    expect(classicRes.WillReceiveCount).toBe(1);
    expect(classicRes.Skipped).toEqual([
      { RecordID: ineligibleId, Reason: 'PRINCIPAL_INELIGIBLE', Message: 'Contact is inactive' },
    ]);
    expect(sendMessagesSpy).toHaveBeenCalledTimes(1);
    expect(sendMessagesSpy.mock.calls[0][3].map((r) => r.To)).toEqual(['eligible@example.test']);
    expect(db.Rows(ENTITY.Endpoints)).toHaveLength(endpointsBeforeClassic);

    // 4. Classic path when ALL candidates are ineligible: SendMessages is never called
    sendMessagesSpy.mockClear();
    vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
      EntityName: 'Contacts',
      RecordIds: [ineligibleId],
    });
    const allIneligibleClassic = await SendToAudience({
      Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [ineligibleId] },
      RecipientField: 'Email',
      ProviderName: 'Fake Email Provider',
      ProviderMessageTypeName: 'Email',
      Message: classicMsg,
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });
    expect(allIneligibleClassic.WillReceiveCount).toBe(0);
    expect(allIneligibleClassic.SkippedCount).toBe(1);
    expect(sendMessagesSpy).not.toHaveBeenCalled();
  });

  it('SendToAudience throws sanitized PrincipalEligibilityCheckError when CheckEligibility throws, creating zero endpoints and sending zero messages', async () => {
    const { db, sendProvider, users, dbProvider } = setupContactsHarness();
    const recId = '20000003-1111-4111-8111-111111111111';
    EligibilityTestState.ThrowOnCheck = new Error('eligibility store unavailable: secret-dsn');
    vi.spyOn(core, 'LogError').mockImplementation(() => undefined);
    db.Seed('Contacts', { ID: recId, Email: 'c@example.test', FullName: 'C User' });
    vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
      EntityName: 'Contacts',
      RecordIds: [recId],
    });

    await expect(
      SendToAudience({
        Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [recId] },
        RecipientField: 'Email',
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          MessageClass: 'Operational',
        },
        Payload: { Subject: 'Update', Body: 'Body text' },
        ContextUser: users.CallerUser,
        Provider: dbProvider,
      }),
    ).rejects.toMatchObject({
      name: 'PrincipalEligibilityCheckError',
      Kind: 'DriverThrow',
      message: expect.stringContaining(PRINCIPAL_ELIGIBILITY_ERROR_DETAIL),
    });

    expect(db.Rows(ENTITY.Endpoints)).toHaveLength(0);
    expect(sendProvider.Delivered).toHaveLength(0);
  });

  it('zero-regression default: real DefaultCommunicationPrincipal blocks nothing when an entity has no custom principal row', async () => {
    const { db, users, service } = setupContactsHarness(null);
    const recId = '30000001-1111-4111-8111-111111111111';
    const ref: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: recId };
    const ep = SeedEndpoint(db, 'default@example.test', { ID: 'ep-default-1' });

    const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseCommunicationPrincipal>(
      BaseCommunicationPrincipal,
      'DefaultCommunicationPrincipal',
    );
    expect(driver).toBeInstanceOf(DefaultCommunicationPrincipal);
    const defaultResult = await driver!.CheckEligibility([ref], { MessageClass: 'Marketing' }, users.CallerUser);
    expect(defaultResult.size).toBe(0);

    const evalRes = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Recipients: [{ Principal: ref, Endpoint: { CommunicationEndpointID: String(ep.ID) } }],
      },
      users.CallerUser,
    );
    expect(evalRes.Sendable).toHaveLength(1);
    expect(evalRes.Blocked).toHaveLength(0);
  });

  it('pushes ScheduledAt forward when re-deferring stuck Agent-owner logs so later due logs still dispatch across sweeps', async () => {
    const { db, sendProvider, users, service, resolveProvider } = setupContactsHarness(TEST_DRIVER_KEY, 'Enforce', [
      {
        ID: 'principal-unregistered-starve',
        EntityID: UNREGISTERED_ENTITY_ID,
        DriverClass: UNREGISTERED_DRIVER_KEY,
        Status: 'Active',
      },
    ]);
    vi.spyOn(core, 'LogError').mockImplementation(() => undefined);

    const ownerId = '51000001-1111-4111-8111-111111111111';
    const healthyId = '51000002-1111-4111-8111-111111111111';
    const agentEp = SeedEndpoint(db, 'agent-starve@example.test', {
      ID: 'ep-agent-starve',
      EndpointKind: 'Agent',
      OwnerPrincipalEntityID: UNREGISTERED_ENTITY_ID,
      OwnerPrincipalRecordID: ownerId,
    });
    const healthyEp = SeedEndpoint(db, 'healthy-after-stuck@example.test', {
      ID: 'ep-healthy-after-stuck',
    });

    const asOf = new Date('2026-12-31T22:00:00.000Z');
    const deferredAgentPayload = JSON.stringify({ Subject: 'Agent Stuck', Body: 'Wait for owner server' });
    const deferredHealthyPayload = JSON.stringify({ Subject: 'Healthy Due', Body: 'Must go out' });

    // Seed 3 stuck Agent-owner logs older than the healthy log, and run sweeps with batchSize = 2.
    for (let i = 1; i <= 3; i++) {
      const scheduledAt = new Date(asOf.getTime() - (10 - i) * 60_000);
      db.Seed(ENTITY.Logs, {
        ID: `log-stuck-agent-${i}`,
        CommunicationProviderID: IDS.Provider,
        CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
        CommunicationSenderID: IDS.Sender,
        CommunicationEndpointID: agentEp.ID,
        RecipientAddress: 'agent-starve@example.test',
        EntityID: null,
        RecordID: null,
        MessageClass: 'Operational',
        Status: 'Pending',
        ScheduledAt: scheduledAt,
        MessageDate: scheduledAt,
        DeferredPayload: deferredAgentPayload,
        Direction: 'Sending',
        IsDryRun: false,
      });
    }
    const healthyDueAt = new Date(asOf.getTime() - 60_000);
    db.Seed(ENTITY.Logs, {
      ID: 'log-healthy-queued-behind',
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: healthyEp.ID,
      RecipientAddress: 'healthy-after-stuck@example.test',
      EntityID: SECOND_ENTITY_ID,
      RecordID: healthyId,
      MessageClass: 'Operational',
      Status: 'Pending',
      ScheduledAt: healthyDueAt,
      MessageDate: healthyDueAt,
      DeferredPayload: deferredHealthyPayload,
      Direction: 'Sending',
      IsDryRun: false,
    });

    // Sweep 1 (batchSize = 2): claims stuck logs 1 and 2, keeps them Pending, and moves ScheduledAt > asOf.
    const sweep1 = await service.ProcessDueScheduledLogs(users.SystemUser, resolveProvider, 2, asOf);
    expect(sweep1.Redeferred).toBe(2);
    expect(sweep1.Sent).toBe(0);
    expect(sweep1.Failed).toBe(0);

    for (const id of ['log-stuck-agent-1', 'log-stuck-agent-2']) {
      const row = db.Rows(ENTITY.Logs).find((r) => r['ID'] === id);
      expect(row?.['Status']).toBe('Pending');
      expect(row?.['DeferredPayload']).toBe(deferredAgentPayload);
      expect((row?.['ScheduledAt'] as Date).getTime()).toBeGreaterThan(asOf.getTime());
    }

    // Sweep 2 (batchSize = 2, 10s later): stuck logs 1 and 2 are no longer due, so stuck log 3 is
    // re-deferred AND the healthy log behind them is delivered!
    const asOf2 = new Date(asOf.getTime() + 10_000);
    const sweep2 = await service.ProcessDueScheduledLogs(users.SystemUser, resolveProvider, 2, asOf2);
    expect(sweep2.Redeferred).toBe(1);
    expect(sweep2.Sent).toBe(1);
    expect(sweep2.Failed).toBe(0);
    expect(sendProvider.Delivered.map((m) => m.To)).toEqual(['healthy-after-stuck@example.test']);

    const stuck3 = db.Rows(ENTITY.Logs).find((r) => r['ID'] === 'log-stuck-agent-3');
    expect(stuck3?.['Status']).toBe('Pending');
    expect((stuck3?.['ScheduledAt'] as Date).getTime()).toBeGreaterThan(asOf2.getTime());
  });

  it('preserves case sensitivity for non-UUID record IDs (aB1 vs Ab1) while still matching uppercase UUIDs', async () => {
    const caseSensitiveEntityId = '77777777-4444-4444-8444-444444444444';
    const { db, users, service, dbProvider } = setupContactsHarness(TEST_DRIVER_KEY, 'Enforce', [
      {
        ID: 'principal-case-sensitive',
        EntityID: caseSensitiveEntityId,
        DriverClass: TEST_DRIVER_KEY,
        Status: 'Active',
      },
    ]);

    const refLowerFirst: PrincipalRecordRef = { EntityID: caseSensitiveEntityId, RecordID: 'aB1' };
    const refUpperFirst: PrincipalRecordRef = { EntityID: caseSensitiveEntityId, RecordID: 'Ab1' };
    const uuidRecId = 'abcdef12-3456-4789-8abc-def012345678';
    const refUuid: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: uuidRecId };

    const epLowerFirst = SeedEndpoint(db, 'ab1-lower@example.test', { ID: 'ep-cs-1' });
    const epUpperFirst = SeedEndpoint(db, 'ab1-upper@example.test', { ID: 'ep-cs-2' });
    const epUuid = SeedEndpoint(db, 'uuid-case@example.test', { ID: 'ep-cs-uuid' });
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(refLowerFirst, dbProvider), [toResolvedEndpoint(epLowerFirst)]);
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(refUpperFirst, dbProvider), [toResolvedEndpoint(epUpperFirst)]);
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(refUuid, dbProvider), [toResolvedEndpoint(epUuid)]);

    EligibilityTestState.CustomCheck = (records) => {
      const m = new Map<string, PrincipalEligibilityDecision>();
      for (const r of records) {
        if (r.EntityID.toLowerCase() === caseSensitiveEntityId.toLowerCase() && r.RecordID === 'aB1') {
          // Refuse ONLY exact-case 'aB1' (even if entity UUID is uppercase)
          m.set(`${caseSensitiveEntityId.toUpperCase()}:aB1`, {
            Eligible: false,
            ReasonCode: 'PrincipalInactive',
            Detail: 'Refused exact aB1',
          });
        }
        if (r.EntityID.toLowerCase() === IDS.ContactsEntity.toLowerCase()) {
          // UUID record ID returned uppercase must still match lowercase request
          m.set(`${IDS.ContactsEntity.toUpperCase()}:${uuidRecId.toUpperCase()}`, {
            Eligible: false,
            ReasonCode: 'PrincipalArchived',
            Detail: 'Refused uppercase UUID',
          });
        }
      }
      return m;
    };

    const res = await service.EvaluateEligibility(
      {
        Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
        Recipients: [{ Principal: refLowerFirst }, { Principal: refUpperFirst }, { Principal: refUuid }],
      },
      users.CallerUser,
    );

    // Ab1 MUST be sendable; aB1 and the uppercase-matched UUID MUST be blocked!
    expect(res.Sendable.map((s) => s.Principal?.RecordID)).toEqual(['Ab1']);
    expect(res.Blocked).toHaveLength(2);
    expect(res.Blocked.find((b) => b.Principal?.RecordID === 'aB1')).toMatchObject({
      Reason: 'PrincipalIneligible',
      Detail: 'Refused exact aB1',
    });
    expect(res.Blocked.find((b) => b.Principal?.RecordID === uuidRecId)).toMatchObject({
      Reason: 'PrincipalIneligible',
      Detail: 'Refused uppercase UUID',
    });
  });

  it('fails closed as InvalidReturn (clearing partial decisions and preserving Kind in Send) when a driver returns null or non-boolean Eligible for a requested record, with distinct log text from unmatched keys', async () => {
    const { db, users, service, resolveProvider } = setupContactsHarness();
    const okId = '61000001-1111-4111-8111-111111111111';
    const badId = '61000002-1111-4111-8111-111111111111';
    const refOk: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: okId };
    const refBad: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: badId };
    const epOk = SeedEndpoint(db, 'ok-partial@example.test', { ID: 'ep-malformed-ok' });
    const epBad = SeedEndpoint(db, 'bad-decision@example.test', { ID: 'ep-malformed-bad' });

    const malformedDecisions: unknown[] = [null, { Eligible: 'false' }, { ReasonCode: 'MissingBoolean' }];

    for (const badVal of malformedDecisions) {
      const logErrorSpy = vi.spyOn(core, 'LogError').mockImplementation(() => undefined);
      EligibilityTestState.CustomCheck = () => {
        const m = new Map<string, unknown>();
        // Earlier valid decision in the same entity group must also be cleared when badId fails
        m.set(PrincipalRecordKey(refOk), { Eligible: true });
        m.set(PrincipalRecordKey(refBad), badVal);
        return m;
      };

      const evalRes = await service.EvaluateEligibility(
        {
          Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
          Recipients: [
            { Principal: refOk, Endpoint: { CommunicationEndpointID: String(epOk.ID) } },
            { Principal: refBad, Endpoint: { CommunicationEndpointID: String(epBad.ID) } },
          ],
        },
        users.CallerUser,
      );

      expect(evalRes.Sendable).toHaveLength(0);
      expect(evalRes.Blocked).toHaveLength(2);
      for (const blk of evalRes.Blocked) {
        expect(blk.Reason).toBe('PrincipalEligibilityError');
        expect(blk.EligibilityErrorKind).toBe('InvalidReturn');
        expect(blk.Detail).toBe(PRINCIPAL_ELIGIBILITY_ERROR_DETAIL);
      }

      // Log message is specific to malformed decisions, NOT the unmatched-key warning
      expect(logErrorSpy).toHaveBeenCalledWith(expect.stringContaining('malformed decision'));
      expect(logErrorSpy).not.toHaveBeenCalledWith(expect.stringContaining('unmatched decision key(s)'));

      // Send() preserves Kind: 'InvalidReturn' (not DriverThrow)
      await expect(
        service.Send(
          {
            Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
            Payload: { Subject: 'Hi', Body: 'Body' },
            Recipients: [{ Principal: refBad, Endpoint: { CommunicationEndpointID: String(epBad.ID) } }],
          },
          users.CallerUser,
          resolveProvider,
        ),
      ).rejects.toMatchObject({
        name: 'PrincipalEligibilityCheckError',
        Kind: 'InvalidReturn',
      });

      logErrorSpy.mockRestore();
    }
  });

  it('lets Eligible: false win when duplicate driver keys resolve to the same requested record and disagree in either order', async () => {
    const { db, users, service } = setupContactsHarness();
    const recId = 'abcdef62-2345-4678-89ab-cdef01234567';
    const ref: PrincipalRecordRef = { EntityID: IDS.ContactsEntity, RecordID: recId };
    const ep = SeedEndpoint(db, 'dup-keys@example.test', { ID: 'ep-dup-keys' });
    EligibilityTestState.Endpoints.set(PrincipalRecordKey(ref), [toResolvedEndpoint(ep)]);

    const lowerKey = `${IDS.ContactsEntity.toLowerCase()}:${recId.toLowerCase()}`;
    const upperKey = `${IDS.ContactsEntity.toUpperCase()}:${recId.toUpperCase()}`;
    expect(lowerKey).not.toBe(upperKey);

    const orders: Array<Array<[string, PrincipalEligibilityDecision]>> = [
      [
        [lowerKey, { Eligible: true }],
        [upperKey, { Eligible: false, ReasonCode: 'PrincipalArchived', Detail: 'Conflict true then false' }],
      ],
      [
        [lowerKey, { Eligible: false, ReasonCode: 'PrincipalArchived', Detail: 'Conflict false then true' }],
        [upperKey, { Eligible: true }],
      ],
    ];

    for (const entries of orders) {
      EligibilityTestState.CustomCheck = () => new Map(entries);
      const res = await service.EvaluateEligibility(
        {
          Envelope: { SenderID: IDS.Sender, ChannelID: IDS.ChannelEmail, MessageClass: 'Operational' },
          Recipients: [{ Principal: ref }],
        },
        users.CallerUser,
      );
      expect(res.Sendable).toHaveLength(0);
      expect(res.Blocked).toHaveLength(1);
      expect(res.Blocked[0].Reason).toBe('PrincipalIneligible');
    }
  });

  it('forwards Message.MessageClass to CheckEligibility on classic SendToAudience sends when Envelope is omitted', async () => {
    const { db, users, dbProvider } = setupContactsHarness();
    const recId = '63000001-1111-4111-8111-111111111111';
    db.Seed('Contacts', { ID: recId, Email: 'classic-mkt@example.test', FullName: 'Classic Mkt' });
    vi.spyOn(AudienceResolver.prototype, 'Resolve').mockResolvedValue({
      EntityName: 'Contacts',
      RecordIds: [recId],
    });
    const sendMessagesSpy = vi.spyOn(CommunicationEngine.Instance, 'SendMessages').mockResolvedValue([]);

    // Driver refuses ONLY Marketing messages
    EligibilityTestState.CustomCheck = (records, context) => {
      const m = new Map<string, PrincipalEligibilityDecision>();
      if (context.MessageClass === 'Marketing') {
        for (const r of records) {
          m.set(PrincipalRecordKey(r), {
            Eligible: false,
            ReasonCode: 'PrincipalMarketingRestricted',
            Detail: 'No marketing on classic path',
          });
        }
      }
      return m;
    };

    const classicMarketingMsg = new Message();
    classicMarketingMsg.From = 'sender@example.test';
    classicMarketingMsg.Subject = 'Promo';
    classicMarketingMsg.Body = 'Promo body';
    classicMarketingMsg.MessageClass = 'Marketing';

    const res = await SendToAudience({
      Source: { Kind: 'Ids', EntityName: 'Contacts', RecordIds: [recId] },
      RecipientField: 'Email',
      ProviderName: 'Fake Email Provider',
      ProviderMessageTypeName: 'Email',
      Message: classicMarketingMsg,
      ContextUser: users.CallerUser,
      Provider: dbProvider,
    });

    expect(EligibilityTestState.CheckEligibilityCalls).toHaveLength(1);
    expect(EligibilityTestState.CheckEligibilityCalls[0].context.MessageClass).toBe('Marketing');
    expect(res.WillReceiveCount).toBe(0);
    expect(res.Skipped).toEqual([
      { RecordID: recId, Reason: 'PRINCIPAL_INELIGIBLE', Message: 'No marketing on classic path' },
    ]);
    expect(sendMessagesSpy).not.toHaveBeenCalled();
  });
});
