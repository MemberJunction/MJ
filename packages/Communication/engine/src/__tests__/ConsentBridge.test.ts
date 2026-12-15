/**
 * Unit tests for 100% generic BaseCommunicationConsentBridge with ClassFactory discovery,
 * ComplianceGate / CommunicationEngine integration, OriginBridgeKey loop prevention,
 * timestamp recency enforcement, and zero OpenApp/bizapps-* coupling (REQ-2.2.5).
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import {
  BaseCommunicationConsentBridge,
  type ConsentChangeEvent,
  type ExternalConsentDecision,
  type ExternalConsentEvalContext,
} from '@memberjunction/communication-types';
import { FakeCommsDb } from './helpers/FakeCommsDb';
import {
  ENTITY,
  IDS,
  InstallCommsEngine,
  SeedEndpoint,
  SeedPrincipal,
  SeedSender,
  type InstalledEngine,
} from './helpers/CommsDispatchHarness';
import { CommunicationEngine } from '../Engine';
import { CommunicationSendService } from '../CommunicationSendService';
import { ComplianceGate } from '../compliance/ComplianceGate';
import { CommsActivityWorker } from '../CommsActivityWorker';
import {
  DiscoverConsentBridges,
  RecordPublicConsent,
  SyncExternalConsent,
} from '../ConsentService';

// Shared mutable test state for the two dynamically discovered mock bridges.
interface MockBridgeState {
  BridgeAExternalDecisions: Map<string, ExternalConsentDecision>;
  BridgeAReceivedEvents: ConsentChangeEvent[];
  BridgeBReceivedEvents: ConsentChangeEvent[];
  BridgeAEchoEnabled: boolean;
}

const BRIDGE_STATE: MockBridgeState = {
  BridgeAExternalDecisions: new Map(),
  BridgeAReceivedEvents: [],
  BridgeBReceivedEvents: [],
  BridgeAEchoEnabled: false,
};

@RegisterClass(BaseCommunicationConsentBridge, 'mock-external-bridge-a')
class MockExternalConsentBridgeA extends BaseCommunicationConsentBridge {
  public get BridgeKey(): string {
    return 'mock-external-bridge-a';
  }

  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase();
  }

  public async EvaluateExternalConsent(
    ctx: ExternalConsentEvalContext,
    _contextUser: UserInfo,
  ): Promise<ExternalConsentDecision> {
    return BRIDGE_STATE.BridgeAExternalDecisions.get(ctx.Principal.RecordID) ?? { State: 'Unknown' };
  }

  public async OnConsentChanged(event: ConsentChangeEvent, contextUser: UserInfo): Promise<void> {
    BRIDGE_STATE.BridgeAReceivedEvents.push(event);
    // Simulate a bridge that echoes back into MJ with a newer timestamp and its own OriginBridgeKey:
    // loop prevention MUST stop re-notifying BridgeA while still allowing peer notification!
    if (BRIDGE_STATE.BridgeAEchoEnabled && event.PreferenceID) {
      await SyncExternalConsent(
        {
          ...event,
          ConsentAt: new Date(event.ConsentAt.getTime() + 1_000),
          OriginBridgeKey: this.BridgeKey,
        },
        contextUser,
      );
    }
  }
}

@RegisterClass(BaseCommunicationConsentBridge, 'mock-external-bridge-b')
class MockExternalConsentBridgeB extends BaseCommunicationConsentBridge {
  public get BridgeKey(): string {
    return 'mock-external-bridge-b';
  }

  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase();
  }

  public async EvaluateExternalConsent(
    _ctx: ExternalConsentEvalContext,
    _contextUser: UserInfo,
  ): Promise<ExternalConsentDecision> {
    return { State: 'Unknown' };
  }

  public async OnConsentChanged(event: ConsentChangeEvent, _contextUser: UserInfo): Promise<void> {
    BRIDGE_STATE.BridgeBReceivedEvents.push(event);
  }
}

// Reference both classes so bundlers/TS never drop decorator registration.
void MockExternalConsentBridgeA;
void MockExternalConsentBridgeB;

describe('BaseCommunicationConsentBridge ClassFactory discovery, recency & loop prevention (REQ-2.2.5)', () => {
  let db: FakeCommsDb;
  let users: InstalledEngine;
  let sendService: CommunicationSendService;

  beforeEach(() => {
    BRIDGE_STATE.BridgeAExternalDecisions.clear();
    BRIDGE_STATE.BridgeAReceivedEvents.length = 0;
    BRIDGE_STATE.BridgeBReceivedEvents.length = 0;
    BRIDGE_STATE.BridgeAEchoEnabled = false;

    db = new FakeCommsDb();
    users = InstallCommsEngine(db);
    sendService = new CommunicationSendService();
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Newsletter',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });
  });

  it('discovers registered bridges dynamically via ClassFactory and filters by AppliesToEntity', () => {
    const contactBridges = DiscoverConsentBridges(IDS.ContactsEntity);
    const keys = contactBridges.map((b) => b.BridgeKey).sort();
    expect(keys).toContain('mock-external-bridge-a');
    expect(keys).toContain('mock-external-bridge-b');

    const unrelatedBridges = DiscoverConsentBridges('99999999-9999-4999-8999-999999999999', 'UnrelatedEntity');
    expect(unrelatedBridges.map((b) => b.BridgeKey)).not.toContain('mock-external-bridge-a');
    expect(unrelatedBridges.map((b) => b.BridgeKey)).not.toContain('mock-external-bridge-b');

    // Confirm ClassFactory holds the registrations directly
    const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCommunicationConsentBridge);
    expect(regs.length).toBeGreaterThanOrEqual(2);
  });

  it('blocks sends in CommunicationSendService.EvaluateEligibility and ComplianceGate.EvaluateWithBridges when a bridge returns Opted Out, and respects recency', async () => {
    SeedEndpoint(db, 'ext-blocked@example.test');
    SeedPrincipal(db, IDS.ContactsEntity, 'rec-ext-blocked', 'ext-blocked@example.test');

    const externalOptOutTime = new Date('2026-11-10T10:00:00Z');
    BRIDGE_STATE.BridgeAExternalDecisions.set('rec-ext-blocked', {
      State: 'Opted Out',
      ConsentAt: externalOptOutTime,
      Reason: 'External CRM DNC flag',
      Source: 'ExternalCRM',
    });

    const blocked = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-ext-blocked' },
            Endpoint: { Address: 'ext-blocked@example.test' },
          },
        ],
      },
      users.CallerUser,
    );

    expect(blocked.Sendable).toHaveLength(0);
    expect(blocked.Blocked).toHaveLength(1);
    expect(blocked.Blocked[0].Reason).toBe('ExternalOptOut');
    expect(blocked.Blocked[0].Detail).toContain('External CRM DNC flag');

    // Recency enforcement: a STRICTLY NEWER local Opted In overrides the older external Opted Out
    const newerOptInTime = new Date('2026-11-15T10:00:00Z');
    await RecordPublicConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-ext-blocked' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted In',
        ConsentAt: newerOptInTime,
      },
      users.CallerUser,
    );

    const allowedByRecency = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-ext-blocked' },
            Endpoint: { Address: 'ext-blocked@example.test' },
          },
        ],
      },
      users.CallerUser,
    );

    expect(allowedByRecency.Blocked).toHaveLength(0);
    expect(allowedByRecency.Sendable).toHaveLength(1);
    expect(allowedByRecency.Sendable[0].AuditSnapshot?.ExternalBridgeDecisions).toBeDefined();

    // Direct ComplianceGate.EvaluateWithBridges also discovers bridges dynamically
    const gate = new ComplianceGate();
    const senderRow = db.Rows(ENTITY.Senders)[0];
    const endpointRow = db.Rows(ENTITY.Endpoints)[0];
    const prefRow = db.Rows(ENTITY.Preferences)[0];
    const directRes = await gate.EvaluateWithBridges(
      {
        Sender: senderRow as never,
        SenderAncestors: [],
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-ext-blocked' },
        Endpoint: endpointRow as never,
        Preference: prefRow as never,
        MessageClass: 'Marketing',
        ChannelID: IDS.ChannelEmail,
        Now: new Date('2026-11-12T00:00:00Z'),
      },
      { Suppressions: [] },
      users.CallerUser,
    );
    expect(directRes.Decision).toBe('Blocked');
    expect(directRes.Reason).toBe('ExternalOptOut');

    // When an Agent endpoint's OwnerPrincipal matches ctx.Principal, EvaluateWithBridges deduplicates bridge evaluations
    const samePrincipalAgentEp = SeedEndpoint(db, 'same-owner-agent@example.test', {
      EndpointKind: 'Agent',
      AgentProtocol: 'Email',
      OwnerPrincipalEntityID: IDS.ContactsEntity,
      OwnerPrincipalRecordID: 'rec-ext-blocked',
    });
    const dedupRes = await gate.EvaluateWithBridges(
      {
        Sender: senderRow as never,
        SenderAncestors: [],
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-ext-blocked' },
        Endpoint: samePrincipalAgentEp as never,
        Preference: prefRow as never,
        MessageClass: 'Marketing',
        ChannelID: IDS.ChannelEmail,
        Now: new Date('2026-11-12T00:00:00Z'),
      },
      { Suppressions: [] },
      users.CallerUser,
    );
    expect(dedupRes.Decision).toBe('Blocked');
    const bridgeADecisions = (dedupRes.AuditSnapshot.ExternalBridgeDecisions ?? []).filter(
      (d) => d.BridgeKey === 'mock-external-bridge-a',
    );
    expect(bridgeADecisions).toHaveLength(1);
  });

  it('prevents infinite echo loops via OriginBridgeKey in SyncExternalConsent while still notifying peer bridges and enforcing recency', async () => {
    const t1 = new Date('2026-11-20T12:00:00Z');
    const staleEarlier = new Date('2026-11-19T12:00:00Z');

    // Sync from Bridge A -> MJ persists and fans out to Bridge B ONLY (never echoes back to Bridge A!)
    const syncRes = await CommunicationEngine.Instance.SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'sync-contact-1' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: t1,
        Source: 'API',
        OriginBridgeKey: 'mock-external-bridge-a',
      },
      users.CallerUser,
    );

    expect(syncRes.Success).toBe(true);
    expect(syncRes.Applied).toBe(true);
    expect(syncRes.SkippedOriginBridgeKey).toBe('mock-external-bridge-a');
    expect(syncRes.NotifiedBridgeKeys).toContain('mock-external-bridge-b');
    expect(syncRes.NotifiedBridgeKeys).not.toContain('mock-external-bridge-a');
    expect(BRIDGE_STATE.BridgeAReceivedEvents).toHaveLength(0);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(1);
    expect(BRIDGE_STATE.BridgeBReceivedEvents[0].OriginBridgeKey).toBe('mock-external-bridge-a');

    // Stale external sync from Bridge B with older timestamp is rejected without overwriting or notifying
    const staleRes = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'sync-contact-1' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted In',
        ConsentAt: staleEarlier,
        Source: 'API',
        OriginBridgeKey: 'mock-external-bridge-b',
      },
      users.CallerUser,
    );

    expect(staleRes.Success).toBe(true);
    expect(staleRes.Applied).toBe(false);
    expect(staleRes.Reason).toBe('StaleTimestamp');
    expect(BRIDGE_STATE.BridgeAReceivedEvents).toHaveLength(0);
    expect(db.Rows(ENTITY.PrincipalPreferences)[0].State).toBe('Opted Out');

    // Missing OriginBridgeKey is refused fail-closed
    const missingOrigin = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'sync-contact-1' },
        PreferenceID: IDS.Preference,
        State: 'Opted In',
        ConsentAt: new Date('2026-12-01T00:00:00Z'),
        Source: 'API',
      },
      users.CallerUser,
    );
    expect(missingOrigin.Success).toBe(false);
    expect(missingOrigin.Reason).toBe('MissingOriginBridgeKey');
  });

  it('notifies bridges on inbound webhook unsubscribe without infinite recursion even when a bridge echoes back', async () => {
    BRIDGE_STATE.BridgeAEchoEnabled = true;
    const ep = SeedEndpoint(db, 'unsub-loop@example.test');
    const worker = new CommsActivityWorker();
    const eventTime = new Date('2026-12-01T10:00:00Z');

    const batch = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: IDS.Provider,
          CommunicationEndpointID: String(ep.ID),
          CommunicationSenderID: IDS.Sender,
          NormalizedAddress: 'unsub-loop@example.test',
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'loop-rec-1' },
          EventType: 'Unsubscribed',
          OccurredAt: eventTime,
          Source: 'Provider Webhook',
          ProviderEventID: 'evt-unsub-loop-1',
          IsMachineEvent: false,
        },
      ],
      users.CallerUser,
    );

    expect(batch.ErrorCount).toBe(0);
    // Both bridges received the webhook unsubscribe exactly once — no infinite loop!
    expect(BRIDGE_STATE.BridgeAReceivedEvents).toHaveLength(1);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(1);

    // Preference-scoped unsubscribe triggers BridgeA's active echo-back via SyncExternalConsent
    // with a strictly newer timestamp — OriginBridgeKey still prevents re-notifying BridgeA!
    BRIDGE_STATE.BridgeAReceivedEvents.length = 0;
    BRIDGE_STATE.BridgeBReceivedEvents.length = 0;
    const seededLog = db.Seed(ENTITY.Logs, {
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: String(ep.ID),
      CommunicationPreferenceID: IDS.Preference,
      RecipientAddress: 'unsub-loop@example.test',
      EntityID: IDS.ContactsEntity,
      RecordID: 'loop-rec-pref-1',
      MessageClass: 'Marketing',
      Direction: 'Sending',
      Status: 'Complete',
      MessageDate: new Date('2026-12-01T09:00:00Z'),
      IsDryRun: false,
    });

    const prefBatch = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: IDS.Provider,
          CommunicationEndpointID: String(ep.ID),
          CommunicationSenderID: IDS.Sender,
          CommunicationLogID: String(seededLog.ID),
          NormalizedAddress: 'unsub-loop@example.test',
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'loop-rec-pref-1' },
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-12-01T11:00:00Z'),
          Source: 'Provider Webhook',
          ProviderEventID: 'evt-unsub-pref-loop-1',
          IsMachineEvent: false,
        },
      ],
      users.CallerUser,
    );

    expect(prefBatch.ErrorCount).toBe(0);
    // BridgeA received the webhook event once and echoed back with OriginBridgeKey='mock-external-bridge-a';
    // loop prevention ensured BridgeA was NOT re-notified (length === 1), while BridgeB received both
    // the nested echo-sync (OriginBridgeKey='mock-external-bridge-a') and the original webhook fan-out.
    expect(BRIDGE_STATE.BridgeAReceivedEvents).toHaveLength(1);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(2);
    expect(BRIDGE_STATE.BridgeBReceivedEvents.map((e) => e.OriginBridgeKey)).toEqual([
      'mock-external-bridge-a',
      undefined,
    ]);
  });

  it('contains ZERO bizapps-* references anywhere in Communication base-types or engine source', () => {
    const dirsToScan = [
      path.resolve(process.cwd(), '../base-types/src'),
      path.resolve(process.cwd(), 'src'),
    ];
    const offending: string[] = [];

    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith('.ts')) {
          const text = fs.readFileSync(full, 'utf8');
          if (/bizapps[-_]/i.test(text)) {
            offending.push(full);
          }
        }
      }
    };

    for (const dir of dirsToScan) {
      walk(dir);
    }
    expect(offending).toEqual([]);
  });
});
