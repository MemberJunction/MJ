import { beforeEach, describe, expect, it } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseCommunicationConsentBridge,
  type ConsentBridgeEvaluationContext,
  type ConsentChangedNotification,
  type ExternalConsentEvaluationResult,
} from '@memberjunction/communication-types';
import { CommunicationEngine } from '../Engine';
import { CommunicationSendService } from '../CommunicationSendService';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  InstalledEngine,
  PrincipalDriverState,
  SeedPrincipal,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb } from './helpers/FakeCommsDb';

const BridgeState = {
  EvalA: { HasExternalRecord: false } as ExternalConsentEvaluationResult,
  CallsA: [] as string[],
  CallsB: [] as string[],
  NotifiedA: [] as ConsentChangedNotification[],
  NotifiedB: [] as ConsentChangedNotification[],
  Reset(): void {
    this.EvalA = { HasExternalRecord: false };
    this.CallsA = [];
    this.CallsB = [];
    this.NotifiedA = [];
    this.NotifiedB = [];
  },
};

@RegisterClass(BaseCommunicationConsentBridge, 'MockExternalBridgeA')
class MockExternalBridgeA extends BaseCommunicationConsentBridge {
  public readonly BridgeKey = 'MockExternalBridgeA';

  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase();
  }

  public async EvaluateExternalConsent(
    context: ConsentBridgeEvaluationContext,
  ): Promise<ExternalConsentEvaluationResult> {
    BridgeState.CallsA.push(context.Principal.RecordID);
    return BridgeState.EvalA;
  }

  public async OnConsentChanged(notification: ConsentChangedNotification): Promise<void> {
    BridgeState.NotifiedA.push(notification);
  }
}

@RegisterClass(BaseCommunicationConsentBridge, 'MockMirrorBridgeB')
class MockMirrorBridgeB extends BaseCommunicationConsentBridge {
  public readonly BridgeKey = 'MockMirrorBridgeB';

  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase();
  }

  public async EvaluateExternalConsent(
    context: ConsentBridgeEvaluationContext,
  ): Promise<ExternalConsentEvaluationResult> {
    BridgeState.CallsB.push(context.Principal.RecordID);
    return { HasExternalRecord: false };
  }

  public async OnConsentChanged(notification: ConsentChangedNotification): Promise<void> {
    BridgeState.NotifiedB.push(notification);
  }
}

describe('Generic BaseCommunicationConsentBridge (REQ-2.2.5)', () => {
  let db: FakeCommsDb;
  let fakeProvider: FakeSendProvider;
  let sendService: CommunicationSendService;
  let installed: InstalledEngine;

  beforeEach(() => {
    db = new FakeCommsDb();
    fakeProvider = new FakeSendProvider();
    sendService = new CommunicationSendService();
    PrincipalDriverState.Reset();
    BridgeState.Reset();
    installed = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Updates',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });
    // Reference classes to keep them retained
    expect(MockExternalBridgeA).toBeDefined();
    expect(MockMirrorBridgeB).toBeDefined();
  });

  it('discovers bridges dynamically via ClassFactory and blocks sends when external consent is newer Opted Out', async () => {
    const discovered = CommunicationEngine.Instance.DiscoverConsentBridges(IDS.ContactsEntity);
    expect(discovered.map((b) => b.BridgeKey)).toEqual(
      expect.arrayContaining(['MockExternalBridgeA', 'MockMirrorBridgeB']),
    );

    const alice = SeedPrincipal(db, 'contact-ext-1', 'alice@example.com');
    const localOlder = new Date('2026-01-01T00:00:00Z');
    const externalNewer = new Date('2026-06-01T00:00:00Z');

    db.Seed(ENTITY.PrincipalPreferences, {
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-ext-1',
      CommunicationPreferenceID: IDS.Preference,
      CommunicationSenderID: null,
      State: 'Opted In',
      OptInMethod: 'Single',
      ConsentSource: 'Signup Form',
      ConsentAt: localOlder,
    });

    BridgeState.EvalA = {
      HasExternalRecord: true,
      State: 'Opted Out',
      ConsentAt: externalNewer,
      Reason: 'ExternalOptOut',
      Detail: 'External CRM global opt-out at 2026-06-01',
    };

    const blockedRes = await sendService.Send(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          MessageClass: 'Marketing',
          PreferenceID: IDS.Preference,
        },
        Payload: { Subject: 'Promo', Body: 'Hi', HTMLBody: '<p>Hi</p>' },
        Recipients: [{ Principal: alice.Ref }],
      },
      installed.CallerUser,
      () => fakeProvider.AsProvider(),
    );

    expect(BridgeState.CallsA).toContain('contact-ext-1');
    expect(blockedRes.BlockedCount).toBe(1);
    expect(blockedRes.Outcomes?.[0]).toMatchObject({ Status: 'Blocked', Reason: 'ExternalOptOut' });
    expect(fakeProvider.Attempts).toHaveLength(0);
  });

  it('enforces recency: newer local Opted In overrides an older external Opted Out', async () => {
    const bob = SeedPrincipal(db, 'contact-recency-1', 'bob@example.com');
    const externalOlder = new Date('2026-01-01T00:00:00Z');
    const localNewer = new Date('2026-07-15T12:00:00Z');

    db.Seed(ENTITY.PrincipalPreferences, {
      EntityID: IDS.ContactsEntity,
      RecordID: 'contact-recency-1',
      CommunicationPreferenceID: IDS.Preference,
      CommunicationSenderID: null,
      State: 'Opted In',
      OptInMethod: 'Single',
      ConsentSource: 'Preference Center',
      ConsentAt: localNewer,
    });

    BridgeState.EvalA = {
      HasExternalRecord: true,
      State: 'Opted Out',
      ConsentAt: externalOlder,
      Reason: 'ExternalOptOut',
      Detail: 'Stale external opt-out',
    };

    const allowedRes = await sendService.Send(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          MessageClass: 'Marketing',
          PreferenceID: IDS.Preference,
        },
        Payload: { Subject: 'Promo', Body: 'Hi', HTMLBody: '<p>Hi</p>' },
        Recipients: [{ Principal: bob.Ref }],
      },
      installed.CallerUser,
      () => fakeProvider.AsProvider(),
    );

    expect(allowedRes.QueuedCount).toBe(1);
    expect(fakeProvider.Delivered).toHaveLength(1);
  });

  it('prevents bidirectional echo loops via OriginBridgeKey in SyncExternalConsent & RecordPublicConsent', async () => {
    const tSync = new Date('2026-08-01T10:00:00Z');
    BridgeState.EvalA = {
      HasExternalRecord: true,
      State: 'Opted Out',
      ConsentAt: tSync,
      ExternalRecordID: 'ext-pref-99',
    };

    const inboundRes = await CommunicationEngine.Instance.SyncExternalConsent({
      Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-sync-1' },
      CommunicationPreferenceID: IDS.Preference,
      CommunicationSenderID: null,
      ChannelID: IDS.ChannelEmail,
      Direction: 'Inbound',
      ContextUser: installed.CallerUser,
    });

    expect(inboundRes.Success).toBe(true);
    expect(inboundRes.AppliedExternalChanges).toBe(1);
    // MockExternalBridgeA originated the change, so OnConsentChanged must NEVER echo back to A,
    // whereas peer MockMirrorBridgeB MUST receive the propagated change!
    expect(BridgeState.NotifiedA).toHaveLength(0);
    expect(BridgeState.NotifiedB).toHaveLength(1);
    expect(BridgeState.NotifiedB[0].OriginBridgeKey).toBe('MockExternalBridgeA');
    expect(BridgeState.NotifiedB[0].State).toBe('Opted Out');

    const stored = db.Rows(ENTITY.PrincipalPreferences).find((p) => p.RecordID === 'contact-sync-1');
    expect(stored?.State).toBe('Opted Out');

    // Outbound propagation with OriginBridgeKey = 'MockMirrorBridgeB' skips B and notifies A
    BridgeState.Reset();
    const outboundRes = await CommunicationEngine.Instance.SyncExternalConsent({
      Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-sync-1' },
      Direction: 'Outbound',
      Notification: {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-sync-1' },
        State: 'Opted In',
        CommunicationPreferenceID: IDS.Preference,
        ChangedAt: new Date('2026-08-02T10:00:00Z'),
        OriginBridgeKey: 'MockMirrorBridgeB',
        ContextUser: installed.CallerUser,
      },
      ContextUser: installed.CallerUser,
    });

    expect(outboundRes.NotifiedBridges).toEqual(['MockExternalBridgeA']);
    expect(BridgeState.NotifiedA).toHaveLength(1);
    expect(BridgeState.NotifiedB).toHaveLength(0);
  });
});
