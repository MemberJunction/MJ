/**
 * Unit tests for 100% generic BaseCommunicationConsentBridge with ClassFactory discovery,
 * ComplianceGate / CommunicationEngine integration, OriginBridgeKey loop prevention,
 * timestamp recency enforcement, and zero OpenApp/bizapps-* coupling (REQ-2.2.5).
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  BaseCommunicationConsentBridge,
  CommunicationEngineBase,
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
import '../compliance/rules';
import { ComplianceGate } from '../compliance/ComplianceGate';
import { JurisdictionResolver } from '../compliance/JurisdictionResolver';
import { CommsActivityWorker } from '../CommsActivityWorker';
import {
  DiscoverConsentBridges,
  EvaluateConsentBridges,
  EvaluateConsentBridgesBatch,
  NotifyConsentBridges,
  NotifyConsentBridgesBatch,
  RecordPublicConsent,
  SyncExternalConsent,
} from '../ConsentService';

// Shared mutable test state for the dynamically discovered mock bridges.
interface MockBridgeState {
  BridgeAExternalDecisions: Map<string, ExternalConsentDecision>;
  BridgeAReceivedEvents: ConsentChangeEvent[];
  BridgeBReceivedEvents: ConsentChangeEvent[];
  BridgeAEchoEnabled: boolean;
  BridgeAAppliesCallCount: number;
  BridgeAThrowOnAppliesEntityId: string | null;
  BridgeAEvalDelayMs: number;
  BridgeAHangForever: boolean;
  BridgeAInFlightEvals: number;
  BridgeAMaxConcurrentEvals: number;
  BrokenBridgeMode: 'none' | 'ctor' | 'key';
  BridgeANotifyHangForever: boolean;
  BridgeANotifyDelayMs: number;
  BridgeBNotifyDelayMs: number;
  NotifyInFlight: number;
  MaxConcurrentNotifies: number;
}

const BRIDGE_STATE: MockBridgeState = {
  BridgeAExternalDecisions: new Map(),
  BridgeAReceivedEvents: [],
  BridgeBReceivedEvents: [],
  BridgeAEchoEnabled: false,
  BridgeAAppliesCallCount: 0,
  BridgeAThrowOnAppliesEntityId: null,
  BridgeAEvalDelayMs: 0,
  BridgeAHangForever: false,
  BridgeAInFlightEvals: 0,
  BridgeAMaxConcurrentEvals: 0,
  BrokenBridgeMode: 'none',
  BridgeANotifyHangForever: false,
  BridgeANotifyDelayMs: 0,
  BridgeBNotifyDelayMs: 0,
  NotifyInFlight: 0,
  MaxConcurrentNotifies: 0,
};

@RegisterClass(BaseCommunicationConsentBridge, 'mock-external-bridge-a')
class MockExternalConsentBridgeA extends BaseCommunicationConsentBridge {
  public get BridgeKey(): string {
    return 'mock-external-bridge-a';
  }

  public AppliesToEntity(entityID: string): boolean {
    BRIDGE_STATE.BridgeAAppliesCallCount++;
    if (
      BRIDGE_STATE.BridgeAThrowOnAppliesEntityId &&
      entityID.toLowerCase() === BRIDGE_STATE.BridgeAThrowOnAppliesEntityId.toLowerCase()
    ) {
      throw new Error('Simulated AppliesToEntity metadata lookup crash');
    }
    return entityID.toLowerCase() === IDS.ContactsEntity.toLowerCase();
  }

  public async EvaluateExternalConsent(
    ctx: ExternalConsentEvalContext,
    _contextUser: UserInfo,
  ): Promise<ExternalConsentDecision> {
    BRIDGE_STATE.BridgeAInFlightEvals++;
    if (BRIDGE_STATE.BridgeAInFlightEvals > BRIDGE_STATE.BridgeAMaxConcurrentEvals) {
      BRIDGE_STATE.BridgeAMaxConcurrentEvals = BRIDGE_STATE.BridgeAInFlightEvals;
    }
    try {
      if (BRIDGE_STATE.BridgeAHangForever) {
        return await new Promise<ExternalConsentDecision>(() => {
          // Intentionally never resolves to verify fail-closed timeout protection
        });
      }
      if (BRIDGE_STATE.BridgeAEvalDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, BRIDGE_STATE.BridgeAEvalDelayMs));
      }
      return BRIDGE_STATE.BridgeAExternalDecisions.get(ctx.Principal.RecordID) ?? { State: 'Unknown' };
    } finally {
      BRIDGE_STATE.BridgeAInFlightEvals--;
    }
  }

  public async OnConsentChanged(event: ConsentChangeEvent, contextUser: UserInfo): Promise<void> {
    BRIDGE_STATE.NotifyInFlight++;
    if (BRIDGE_STATE.NotifyInFlight > BRIDGE_STATE.MaxConcurrentNotifies) {
      BRIDGE_STATE.MaxConcurrentNotifies = BRIDGE_STATE.NotifyInFlight;
    }
    try {
      if (BRIDGE_STATE.BridgeANotifyHangForever) {
        await new Promise<void>(() => {
          // Intentionally never resolves to verify NotifyConsentBridges timeout protection
        });
      }
      if (BRIDGE_STATE.BridgeANotifyDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, BRIDGE_STATE.BridgeANotifyDelayMs));
      }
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
    } finally {
      BRIDGE_STATE.NotifyInFlight--;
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
    BRIDGE_STATE.NotifyInFlight++;
    if (BRIDGE_STATE.NotifyInFlight > BRIDGE_STATE.MaxConcurrentNotifies) {
      BRIDGE_STATE.MaxConcurrentNotifies = BRIDGE_STATE.NotifyInFlight;
    }
    try {
      if (BRIDGE_STATE.BridgeBNotifyDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, BRIDGE_STATE.BridgeBNotifyDelayMs));
      }
      BRIDGE_STATE.BridgeBReceivedEvents.push(event);
    } finally {
      BRIDGE_STATE.NotifyInFlight--;
    }
  }
}

@RegisterClass(BaseCommunicationConsentBridge, 'mock-broken-bridge')
class MockBrokenConsentBridge extends BaseCommunicationConsentBridge {
  constructor() {
    super();
    if (BRIDGE_STATE.BrokenBridgeMode === 'ctor') {
      throw new Error('Simulated constructor crash');
    }
  }

  public get BridgeKey(): string {
    if (BRIDGE_STATE.BrokenBridgeMode === 'key') {
      throw new Error('Simulated BridgeKey getter crash');
    }
    return 'mock-broken-bridge';
  }

  public AppliesToEntity(): boolean {
    return false;
  }

  public async EvaluateExternalConsent(): Promise<ExternalConsentDecision> {
    return { State: 'Unknown' };
  }

  public async OnConsentChanged(): Promise<void> {
    // no-op when inactive
  }
}

// Reference all mock classes so bundlers/TS never drop decorator registration.
void MockExternalConsentBridgeA;
void MockExternalConsentBridgeB;
void MockBrokenConsentBridge;

function resetBridgeState(): void {
  BRIDGE_STATE.BridgeAExternalDecisions.clear();
  BRIDGE_STATE.BridgeAReceivedEvents.length = 0;
  BRIDGE_STATE.BridgeBReceivedEvents.length = 0;
  BRIDGE_STATE.BridgeAEchoEnabled = false;
  BRIDGE_STATE.BridgeAAppliesCallCount = 0;
  BRIDGE_STATE.BridgeAThrowOnAppliesEntityId = null;
  BRIDGE_STATE.BridgeAEvalDelayMs = 0;
  BRIDGE_STATE.BridgeAHangForever = false;
  BRIDGE_STATE.BridgeAInFlightEvals = 0;
  BRIDGE_STATE.BridgeAMaxConcurrentEvals = 0;
  BRIDGE_STATE.BrokenBridgeMode = 'none';
  BRIDGE_STATE.BridgeANotifyHangForever = false;
  BRIDGE_STATE.BridgeANotifyDelayMs = 0;
  BRIDGE_STATE.BridgeBNotifyDelayMs = 0;
  BRIDGE_STATE.NotifyInFlight = 0;
  BRIDGE_STATE.MaxConcurrentNotifies = 0;
}

describe('BaseCommunicationConsentBridge ClassFactory discovery, recency & loop prevention (REQ-2.2.5)', () => {
  let db: FakeCommsDb;
  let users: InstalledEngine;
  let sendService: CommunicationSendService;

  beforeEach(() => {
    resetBridgeState();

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
    expect(BRIDGE_STATE.BridgeBReceivedEvents.map((e) => e.OriginBridgeKey)).toEqual(
      expect.arrayContaining(['mock-external-bridge-a', undefined]),
    );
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

  it('caches bridge discovery once per entity across multi-recipient EvaluateEligibility and evaluates recipients concurrently', async () => {
    BRIDGE_STATE.BridgeAEvalDelayMs = 15;
    const recipientList = [];
    for (let i = 1; i <= 5; i++) {
      const email = `batch-${i}@example.test`;
      SeedEndpoint(db, email);
      SeedPrincipal(db, IDS.ContactsEntity, `rec-batch-${i}`, email);
      recipientList.push({
        Principal: { EntityID: IDS.ContactsEntity, RecordID: `rec-batch-${i}` },
        Endpoint: { Address: email },
      });
    }

    const res = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: recipientList,
      },
      users.CallerUser,
    );

    expect(res.Sendable).toHaveLength(5);
    expect(res.Blocked).toHaveLength(0);
    // AppliesToEntity was called once for IDS.ContactsEntity and cached for all 5 recipients
    expect(BRIDGE_STATE.BridgeAAppliesCallCount).toBe(1);
    // Multiple recipients evaluated concurrently rather than strictly one-by-one
    expect(BRIDGE_STATE.BridgeAMaxConcurrentEvals).toBeGreaterThan(1);
  });

  it('catches AppliesToEntity exceptions fail-closed on evaluation without aborting the send, and records them as bridge errors on notify', async () => {
    const throwingEntityId = '77777777-7777-4777-8777-777777777777';
    BRIDGE_STATE.BridgeAThrowOnAppliesEntityId = throwingEntityId;

    SeedEndpoint(db, 'healthy@example.test');
    SeedPrincipal(db, IDS.ContactsEntity, 'rec-healthy', 'healthy@example.test');
    SeedEndpoint(db, 'throwing-entity@example.test');
    SeedPrincipal(db, throwingEntityId, 'rec-throw', 'throwing-entity@example.test');

    // Discovery itself never throws
    expect(() => DiscoverConsentBridges(throwingEntityId)).not.toThrow();

    // Send/EvaluateEligibility does NOT abort: throwing entity recipient fails closed, healthy recipient succeeds
    const evalRes = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: throwingEntityId, RecordID: 'rec-throw' },
            Endpoint: { Address: 'throwing-entity@example.test' },
          },
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-healthy' },
            Endpoint: { Address: 'healthy@example.test' },
          },
        ],
      },
      users.CallerUser,
    );

    expect(evalRes.Blocked).toHaveLength(1);
    expect(evalRes.Blocked[0].Reason).toBe('ExternalOptOut');
    expect(evalRes.Blocked[0].Detail).toContain('AppliesToEntity');
    expect(evalRes.Sendable).toHaveLength(1);
    expect(evalRes.Sendable[0].Principal?.RecordID).toBe('rec-healthy');

    // On NotifyConsentBridges, AppliesToEntity throw is captured in Errors instead of throwing
    const notifyRes = await NotifyConsentBridges(
      {
        Principal: { EntityID: throwingEntityId, RecordID: 'rec-throw' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-01T00:00:00Z'),
        Source: 'API',
      },
      users.CallerUser,
    );
    expect(notifyRes.Errors).toHaveLength(1);
    expect(notifyRes.Errors[0].BridgeKey).toBe('mock-external-bridge-a');
    expect(notifyRes.Errors[0].Message).toContain('AppliesToEntity');
  });

  it('rejects invalid ConsentAt before any DB write and rolls back preference changes if audit log persistence fails in SyncExternalConsent', async () => {
    const invalidRes = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-bad-date' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('not-a-valid-date'),
        Source: 'API',
        OriginBridgeKey: 'mock-external-bridge-a',
      },
      users.CallerUser,
    );
    expect(invalidRes.Success).toBe(false);
    expect(invalidRes.Applied).toBe(false);
    expect(invalidRes.Reason).toBe('InvalidConsentAt');
    expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(0);
    expect(db.Rows('MJ: Communication Consent Audit Logs')).toHaveLength(0);

    // Atomic create rollback: when audit save fails on a new preference, no orphan preference row remains
    db.FailSave('MJ: Communication Consent Audit Logs', { Times: 1, Message: 'Simulated audit insert failure' });
    const createFail = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-audit-fail' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-01T00:00:00Z'),
        Source: 'API',
        OriginBridgeKey: 'mock-external-bridge-a',
      },
      users.CallerUser,
    );
    expect(createFail.Success).toBe(false);
    expect(createFail.Applied).toBe(false);
    expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(0);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(0);

    // Seed an existing Opted In preference, then fail audit save on an Opted Out update -> state is restored
    const initial = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-audit-update-fail' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted In',
        ConsentAt: new Date('2026-12-01T00:00:00Z'),
        Source: 'API',
        OriginBridgeKey: 'mock-external-bridge-a',
      },
      users.CallerUser,
    );
    expect(initial.Success).toBe(true);
    BRIDGE_STATE.BridgeBReceivedEvents.length = 0;

    db.FailSave('MJ: Communication Consent Audit Logs', { Times: 1, Message: 'Simulated audit update failure' });
    const updateFail = await SyncExternalConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-audit-update-fail' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-02T00:00:00Z'),
        Source: 'API',
        OriginBridgeKey: 'mock-external-bridge-a',
      },
      users.CallerUser,
    );
    expect(updateFail.Success).toBe(false);
    expect(updateFail.Applied).toBe(false);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(0);
    const prefs = db.Rows(ENTITY.PrincipalPreferences);
    expect(prefs).toHaveLength(1);
    expect(prefs[0].State).toBe('Opted In');
  });

  it('fails closed with Opted Out and timeout reason when a bridge EvaluateExternalConsent never resolves', async () => {
    BRIDGE_STATE.BridgeAHangForever = true;
    SeedEndpoint(db, 'hung-bridge@example.test');
    SeedPrincipal(db, IDS.ContactsEntity, 'rec-hung', 'hung-bridge@example.test');

    const evalStart = Date.now();
    const directDecisions = await EvaluateConsentBridges(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-hung' },
        ChannelID: IDS.ChannelEmail,
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        MessageClass: 'Marketing',
        Now: new Date('2026-12-10T00:00:00Z'),
      },
      users.CallerUser,
      undefined,
      40,
    );
    expect(Date.now() - evalStart).toBeLessThan(1_000);

    const bridgeADecision = directDecisions.find((d) => d.BridgeKey === 'mock-external-bridge-a');
    expect(bridgeADecision).toBeDefined();
    expect(bridgeADecision?.Decision.State).toBe('Opted Out');
    expect(bridgeADecision?.Decision.Reason).toMatch(/timed out after 40ms/i);

    const batchDecisions = await EvaluateConsentBridgesBatch(
      [
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-hung' },
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          MessageClass: 'Marketing',
          Now: new Date('2026-12-10T00:00:00Z'),
        },
      ],
      users.CallerUser,
      { TimeoutMs: 40 },
    );
    const batchA = Array.from(batchDecisions.values())[0]?.find((d) => d.BridgeKey === 'mock-external-bridge-a');
    expect(batchA?.Decision.State).toBe('Opted Out');
    expect(batchA?.Decision.Reason).toMatch(/timed out after 40ms/i);

    // End-to-end EvaluateEligibility also completes promptly and fails closed
    sendService.Configure({ BridgeEvalTimeoutMs: 40 });
    const eligStart = Date.now();
    const eligRes = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-hung' },
            Endpoint: { Address: 'hung-bridge@example.test' },
          },
        ],
      },
      users.CallerUser,
    );
    expect(Date.now() - eligStart).toBeLessThan(1_000);
    expect(eligRes.Sendable).toHaveLength(0);
    expect(eligRes.Blocked).toHaveLength(1);
    expect(eligRes.Blocked[0].Reason).toBe('ExternalOptOut');
    expect(eligRes.Blocked[0].Detail).toMatch(/timed out after 40ms/i);
  });

  it('catches CreateInstance and BridgeKey exceptions without aborting discovery, evaluation, or notifications', async () => {
    for (const mode of ['ctor', 'key'] as const) {
      resetBridgeState();
      BRIDGE_STATE.BrokenBridgeMode = mode;

      // 1. DiscoverConsentBridges never throws and still returns healthy bridges
      const discovered = DiscoverConsentBridges(IDS.ContactsEntity);
      expect(discovered.map((b) => b.BridgeKey)).toContain('mock-external-bridge-a');
      expect(discovered.map((b) => b.BridgeKey)).toContain('mock-external-bridge-b');
      expect(discovered.map((b) => b.BridgeKey)).not.toContain('mock-broken-bridge');

      // 2. EvaluateConsentBridges records the broken registration fail-closed as Opted Out and still evaluates healthy bridges
      const evalDecisions = await EvaluateConsentBridges(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: `broken-${mode}-rec` },
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          MessageClass: 'Marketing',
          Now: new Date('2026-12-10T00:00:00Z'),
        },
        users.CallerUser,
      );
      const brokenDecision = evalDecisions.find((d) => d.BridgeKey === 'mock-broken-bridge');
      expect(brokenDecision).toBeDefined();
      expect(brokenDecision?.Decision.State).toBe('Opted Out');
      expect(brokenDecision?.Principal).toEqual({
        EntityID: IDS.ContactsEntity,
        RecordID: `broken-${mode}-rec`,
      });
      expect(brokenDecision?.Decision.Reason).toContain(
        mode === 'ctor' ? 'CreateInstance failed' : 'BridgeKey getter failed',
      );
      expect(evalDecisions.some((d) => d.BridgeKey === 'mock-external-bridge-a')).toBe(true);

      // 3. NotifyConsentBridges reports the broken registration in Errors and still notifies healthy bridges
      const notifyRes = await NotifyConsentBridges(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: `broken-${mode}-rec` },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentAt: new Date('2026-12-10T00:00:00Z'),
          Source: 'API',
        },
        users.CallerUser,
      );
      expect(notifyRes.NotifiedBridgeKeys).toContain('mock-external-bridge-a');
      expect(notifyRes.NotifiedBridgeKeys).toContain('mock-external-bridge-b');
      expect(notifyRes.Errors.some((e) => e.BridgeKey === 'mock-broken-bridge')).toBe(true);
    }
  });

  it('applies per-bridge timeouts and concurrent fan-out in NotifyConsentBridges and NotifyConsentBridgesBatch', async () => {
    // 1. Concurrent fan-out: both bridges run in parallel rather than serially
    BRIDGE_STATE.BridgeANotifyDelayMs = 25;
    BRIDGE_STATE.BridgeBNotifyDelayMs = 25;
    const concurrentRes = await NotifyConsentBridges(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-notify-conc' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-10T00:00:00Z'),
        Source: 'API',
      },
      users.CallerUser,
    );
    expect(concurrentRes.Errors).toHaveLength(0);
    expect(concurrentRes.NotifiedBridgeKeys.sort()).toEqual([
      'mock-external-bridge-a',
      'mock-external-bridge-b',
    ]);
    expect(BRIDGE_STATE.MaxConcurrentNotifies).toBeGreaterThanOrEqual(2);

    // 2. Per-bridge timeout: hung BridgeA times out in Errors while healthy BridgeB succeeds
    resetBridgeState();
    BRIDGE_STATE.BridgeANotifyHangForever = true;
    const start = Date.now();
    const timeoutRes = await NotifyConsentBridges(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-notify-timeout' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted Out',
        ConsentAt: new Date('2026-12-10T00:00:00Z'),
        Source: 'API',
      },
      users.CallerUser,
      undefined,
      40,
    );
    expect(Date.now() - start).toBeLessThan(1_000);
    expect(timeoutRes.NotifiedBridgeKeys).toEqual(['mock-external-bridge-b']);
    expect(timeoutRes.Errors).toHaveLength(1);
    expect(timeoutRes.Errors[0].BridgeKey).toBe('mock-external-bridge-a');
    expect(timeoutRes.Errors[0].Message).toMatch(/timed out after 40ms/i);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(1);

    // 3. NotifyConsentBridgesBatch: discovers once per entity, batches multiple events per bridge,
    //    respects per-bridge timeout, and delivers all events to healthy bridges
    resetBridgeState();
    BRIDGE_STATE.BridgeANotifyHangForever = true;
    const batchStart = Date.now();
    const batchRes = await NotifyConsentBridgesBatch(
      [
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-batch-1' },
          PreferenceID: null,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentAt: new Date('2026-12-10T01:00:00Z'),
          Source: 'Preference Center',
        },
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-batch-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentAt: new Date('2026-12-10T01:00:01Z'),
          Source: 'Preference Center',
        },
      ],
      users.CallerUser,
      undefined,
      40,
    );
    expect(Date.now() - batchStart).toBeLessThan(1_000);
    // AppliesToEntity ran ONCE for the shared entity across both batched events
    expect(BRIDGE_STATE.BridgeAAppliesCallCount).toBe(1);
    expect(batchRes.NotifiedBridgeKeys).toEqual(['mock-external-bridge-b']);
    expect(BRIDGE_STATE.BridgeBReceivedEvents).toHaveLength(2);
    expect(BRIDGE_STATE.BridgeBReceivedEvents.map((e) => e.PreferenceID)).toEqual([null, IDS.Preference]);
    expect(batchRes.Errors.length).toBe(2);
    expect(batchRes.Errors.every((e) => e.BridgeKey === 'mock-external-bridge-a' && /timed out after 40ms/i.test(e.Message))).toBe(true);
  });
});

describe('DOI confirm vs mirrored bridge Pending', () => {
  const emptyResolver = new JurisdictionResolver({
    Jurisdictions: [],
    JurisdictionMembers: [],
    ComplianceRuleTypes: [],
    ComplianceRegimes: [],
    ComplianceRegimeJurisdictions: [],
    ComplianceRegimeRules: [],
  });

  it('allows a confirmed double opt-in even though a mirroring bridge still reports Pending at the original ConsentAt', () => {
    const t0 = new Date('2026-12-01T00:00:00Z');
    const confirmedAt = new Date('2026-12-02T00:00:00Z');
    const gate = new ComplianceGate(emptyResolver);
    const res = gate.Evaluate(
      {
        Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as never,
        SenderAncestors: [],
        Endpoint: { ID: 'e1', Status: 'Active', EndpointKind: 'Human' } as never,
        Principal: { EntityID: 'ent-1', RecordID: 'r1' },
        Preference: {
          ID: 'p1',
          Name: 'News',
          Status: 'Active',
          MessageClass: 'Marketing',
          DefaultState: 'Opted Out',
        } as never,
        MessageClass: 'Marketing',
        ChannelID: 'ch1',
        PrincipalPreference: {
          State: 'Opted In',
          OptInMethod: 'Double',
          ConsentAt: t0,
          ConfirmedAt: confirmedAt,
          ConsentSource: 'Signup Form',
          CommunicationLogID: null,
        } as never,
        Now: new Date('2026-12-03T00:00:00Z'),
      },
      {
        Suppressions: [],
        ExternalBridgeDecisions: [{ BridgeKey: 'mirror', Decision: { State: 'Pending', ConsentAt: t0 } }],
      },
    );
    expect(res.Decision).toBe('Allowed');
  });

  it('allows a confirmed double opt-in when ConfirmedAt equals the bridge Pending timestamp, while still blocking a strictly newer external Pending', () => {
    const t0 = new Date('2026-12-01T00:00:00Z');
    const tNewer = new Date('2026-12-05T00:00:00Z');
    const gate = new ComplianceGate(emptyResolver);

    const sameTimestampRes = gate.Evaluate(
      {
        Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as never,
        SenderAncestors: [],
        Endpoint: { ID: 'e1', Status: 'Active', EndpointKind: 'Human' } as never,
        Principal: { EntityID: 'ent-1', RecordID: 'r1' },
        Preference: {
          ID: 'p1',
          Name: 'News',
          Status: 'Active',
          MessageClass: 'Marketing',
          DefaultState: 'Opted Out',
        } as never,
        MessageClass: 'Marketing',
        ChannelID: 'ch1',
        PrincipalPreference: {
          State: 'Opted In',
          OptInMethod: 'Double',
          ConsentAt: t0,
          ConfirmedAt: t0,
          ConsentSource: 'Signup Form',
          CommunicationLogID: null,
        } as never,
        Now: new Date('2026-12-03T00:00:00Z'),
      },
      {
        Suppressions: [],
        ExternalBridgeDecisions: [{ BridgeKey: 'mirror', Decision: { State: 'Pending', ConsentAt: t0 } }],
      },
    );
    expect(sameTimestampRes.Decision).toBe('Allowed');

    const newerExternalPendingRes = gate.Evaluate(
      {
        Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as never,
        SenderAncestors: [],
        Endpoint: { ID: 'e1', Status: 'Active', EndpointKind: 'Human' } as never,
        Principal: { EntityID: 'ent-1', RecordID: 'r1' },
        Preference: {
          ID: 'p1',
          Name: 'News',
          Status: 'Active',
          MessageClass: 'Marketing',
          DefaultState: 'Opted Out',
        } as never,
        MessageClass: 'Marketing',
        ChannelID: 'ch1',
        PrincipalPreference: {
          State: 'Opted In',
          OptInMethod: 'Double',
          ConsentAt: t0,
          ConfirmedAt: new Date('2026-12-02T00:00:00Z'),
          ConsentSource: 'Signup Form',
          CommunicationLogID: null,
        } as never,
        Now: new Date('2026-12-06T00:00:00Z'),
      },
      {
        Suppressions: [],
        ExternalBridgeDecisions: [{ BridgeKey: 'mirror', Decision: { State: 'Pending', ConsentAt: tNewer } }],
      },
    );
    expect(newerExternalPendingRes.Decision).toBe('Blocked');
    expect(newerExternalPendingRes.Reason).toBe('DoubleOptInPending');
  });
});

describe('agent owner external opt-out inheritance', () => {
  const resolver = new JurisdictionResolver({
    Jurisdictions: [],
    JurisdictionMembers: [],
    ComplianceRuleTypes: [],
    ComplianceRegimes: [],
    ComplianceRegimeJurisdictions: [],
    ComplianceRegimeRules: [],
  });

  it('blocks Marketing to an agent endpoint when the OWNER is externally opted out even if the agent principal locally opted in later', () => {
    const t1 = new Date('2026-01-01T00:00:00Z');
    const t2 = new Date('2026-02-01T00:00:00Z');
    const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-1' };
    const gate = new ComplianceGate(resolver);
    const res = gate.Evaluate(
      {
        Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as never,
        SenderAncestors: [],
        Principal: { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-1' },
        Endpoint: {
          ID: 'e1',
          Status: 'Active',
          EndpointKind: 'Agent',
          OwnerPrincipalEntityID: owner.EntityID,
          OwnerPrincipalRecordID: owner.RecordID,
        } as never,
        Preference: {
          ID: 'p1',
          Name: 'News',
          Status: 'Active',
          MessageClass: 'Marketing',
          DefaultState: 'Opted In',
        } as never,
        MessageClass: 'Marketing',
        ChannelID: 'c1',
        PrincipalPreference: {
          State: 'Opted In',
          ConsentAt: t2,
          ConfirmedAt: null,
          OptInMethod: 'Single',
          ConsentSource: 'API',
          CommunicationLogID: null,
        } as never,
        OwnerPrincipal: owner,
        Now: new Date('2026-03-01T00:00:00Z'),
      } as never,
      {
        Suppressions: [],
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Decision: { State: 'Opted Out', ConsentAt: t1, Reason: 'owner DNC' } },
        ],
      },
    );
    expect(res.Decision).toBe('Blocked');
    expect(res.Reason).toBe('ExternalOptOut');
  });

  it('blocks Marketing and Operational when tagged owner decision or OwnerExternalBridgeDecisions is Opted Out or Pending despite newer agent local opt-in', () => {
    const t1 = new Date('2026-01-01T00:00:00Z');
    const t2 = new Date('2026-02-01T00:00:00Z');
    const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-1' };
    const agent = { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-1' };
    const gate = new ComplianceGate(resolver);

    const baseCtx = {
      Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as never,
      SenderAncestors: [],
      Principal: agent,
      Endpoint: {
        ID: 'e1',
        Status: 'Active',
        EndpointKind: 'Agent',
        OwnerPrincipalEntityID: owner.EntityID,
        OwnerPrincipalRecordID: owner.RecordID,
      } as never,
      Preference: {
        ID: 'p1',
        Name: 'News',
        Status: 'Active',
        MessageClass: 'Marketing',
        DefaultState: 'Opted In',
      } as never,
      MessageClass: 'Marketing' as const,
      ChannelID: 'c1',
      PrincipalPreference: {
        State: 'Opted In',
        ConsentAt: t2,
        ConfirmedAt: null,
        OptInMethod: 'Single',
        ConsentSource: 'API',
        CommunicationLogID: null,
      } as never,
      OwnerPrincipal: owner,
      Now: new Date('2026-03-01T00:00:00Z'),
    };

    // Tagged owner decision in ExternalBridgeDecisions
    const taggedOwnerOptOut = gate.Evaluate(baseCtx as never, {
      Suppressions: [],
      ExternalBridgeDecisions: [
        { BridgeKey: 'crm', Principal: owner, Decision: { State: 'Opted Out', ConsentAt: t1, Reason: 'owner DNC' } },
      ],
    });
    expect(taggedOwnerOptOut.Decision).toBe('Blocked');
    expect(taggedOwnerOptOut.Reason).toBe('ExternalOptOut');

    // Separate OwnerExternalBridgeDecisions for Operational
    const ownerPendingOp = gate.Evaluate(
      {
        ...baseCtx,
        Preference: {
          ID: 'p1',
          Name: 'Ops',
          Status: 'Active',
          MessageClass: 'Operational',
          DefaultState: 'Opted In',
        } as never,
        MessageClass: 'Operational',
      } as never,
      {
        Suppressions: [],
        OwnerExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: owner, Decision: { State: 'Pending', ConsentAt: t1, Reason: 'owner DOI pending' } },
        ],
      },
    );
    expect(ownerPendingOp.Decision).toBe('Blocked');
    expect(ownerPendingOp.Reason).toBe('DoubleOptInPending');

    // Same-principal recency still holds: owner's OWN newer local Opted In overrides owner's OWN older external Opted Out
    const ownerSelfOverride = gate.Evaluate(
      {
        ...baseCtx,
        OwnerPrincipalPreference: {
          State: 'Opted In',
          ConsentAt: t2,
          ConfirmedAt: null,
          OptInMethod: 'Single',
          ConsentSource: 'Preference Center',
          CommunicationLogID: null,
        } as never,
      } as never,
      {
        Suppressions: [],
        OwnerExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: owner, Decision: { State: 'Opted Out', ConsentAt: t1, Reason: 'old owner DNC' } },
        ],
      },
    );
    expect(ownerSelfOverride.Decision).toBe('Allowed');
  });

  it('blocks when the agent principal is externally opted out even if the owner principal locally opted in later', () => {
    const t1 = new Date('2026-01-01T00:00:00Z');
    const t2 = new Date('2026-02-01T00:00:00Z');
    const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-1' };
    const agent = { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-1' };
    const gate = new ComplianceGate(resolver);

    const res = gate.Evaluate(
      {
        Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as never,
        SenderAncestors: [],
        Principal: agent,
        Endpoint: {
          ID: 'e1',
          Status: 'Active',
          EndpointKind: 'Agent',
          OwnerPrincipalEntityID: owner.EntityID,
          OwnerPrincipalRecordID: owner.RecordID,
        } as never,
        Preference: {
          ID: 'p1',
          Name: 'News',
          Status: 'Active',
          MessageClass: 'Marketing',
          DefaultState: 'Opted In',
        } as never,
        MessageClass: 'Marketing',
        ChannelID: 'c1',
        PrincipalPreference: undefined,
        OwnerPrincipal: owner,
        OwnerPrincipalPreference: {
          State: 'Opted In',
          ConsentAt: t2,
          ConfirmedAt: null,
          OptInMethod: 'Single',
          ConsentSource: 'API',
          CommunicationLogID: null,
        } as never,
        Now: new Date('2026-03-01T00:00:00Z'),
      } as never,
      {
        Suppressions: [],
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: agent, Decision: { State: 'Opted Out', ConsentAt: t1, Reason: 'agent DNC' } },
        ],
      },
    );
    expect(res.Decision).toBe('Blocked');
    expect(res.Reason).toBe('ExternalOptOut');
  });

  it('enforces per-principal external bridge attribution end-to-end in CommunicationSendService.EvaluateEligibility and ComplianceGate.EvaluateWithBridges', async () => {
    resetBridgeState();
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    const sendService = new CommunicationSendService();
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Newsletter',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });

    const t1 = new Date('2026-01-01T00:00:00Z');
    const t2 = new Date('2026-02-01T00:00:00Z');

    // Scenario A: owner externally opted out at t1, agent principal locally opted in at t2 -> MUST block
    BRIDGE_STATE.BridgeAExternalDecisions.set('owner-e2e-1', {
      State: 'Opted Out',
      ConsentAt: t1,
      Reason: 'Owner external DNC',
    });
    await RecordPublicConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'agent-e2e-1' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted In',
        ConsentAt: t2,
      },
      users.CallerUser,
    );
    const agentEpA = SeedEndpoint(db, 'agent-e2e-1@example.test', {
      EndpointKind: 'Agent',
      AgentProtocol: 'Email',
      OwnerPrincipalEntityID: IDS.ContactsEntity,
      OwnerPrincipalRecordID: 'owner-e2e-1',
    });

    const eligA = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: 'agent-e2e-1' },
            Endpoint: { CommunicationEndpointID: String(agentEpA.ID) },
          },
        ],
      },
      users.CallerUser,
    );
    expect(eligA.Sendable).toHaveLength(0);
    expect(eligA.Blocked).toHaveLength(1);
    expect(eligA.Blocked[0].Reason).toBe('ExternalOptOut');

    // Scenario B: agent externally opted out at t1, owner locally opted in at t2 -> MUST block
    BRIDGE_STATE.BridgeAExternalDecisions.clear();
    BRIDGE_STATE.BridgeAExternalDecisions.set('agent-e2e-2', {
      State: 'Opted Out',
      ConsentAt: t1,
      Reason: 'Agent external DNC',
    });
    await RecordPublicConsent(
      {
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-e2e-2' },
        PreferenceID: IDS.Preference,
        SenderID: IDS.Sender,
        State: 'Opted In',
        ConsentAt: t2,
      },
      users.CallerUser,
    );
    const agentEpB = SeedEndpoint(db, 'agent-e2e-2@example.test', {
      EndpointKind: 'Agent',
      AgentProtocol: 'Email',
      OwnerPrincipalEntityID: IDS.ContactsEntity,
      OwnerPrincipalRecordID: 'owner-e2e-2',
    });

    const eligB = await sendService.EvaluateEligibility(
      {
        Envelope: {
          SenderID: IDS.Sender,
          ChannelID: IDS.ChannelEmail,
          PreferenceID: IDS.Preference,
          MessageClass: 'Marketing',
        },
        Recipients: [
          {
            Principal: { EntityID: IDS.ContactsEntity, RecordID: 'agent-e2e-2' },
            Endpoint: { CommunicationEndpointID: String(agentEpB.ID) },
          },
        ],
      },
      users.CallerUser,
    );
    expect(eligB.Sendable).toHaveLength(0);
    expect(eligB.Blocked).toHaveLength(1);
    expect(eligB.Blocked[0].Reason).toBe('ExternalOptOut');

    // EvaluateWithBridges also blocks Scenario A
    const gate = new ComplianceGate(resolver);
    const senderRow = db.Rows(ENTITY.Senders)[0];
    const prefRow = db.Rows(ENTITY.Preferences)[0];
    BRIDGE_STATE.BridgeAExternalDecisions.clear();
    BRIDGE_STATE.BridgeAExternalDecisions.set('owner-e2e-1', {
      State: 'Opted Out',
      ConsentAt: t1,
      Reason: 'Owner external DNC',
    });
    const gateRes = await gate.EvaluateWithBridges(
      {
        Sender: senderRow as never,
        SenderAncestors: [],
        Principal: { EntityID: IDS.ContactsEntity, RecordID: 'agent-e2e-1' },
        Endpoint: agentEpA as never,
        Preference: prefRow as never,
        MessageClass: 'Marketing',
        ChannelID: IDS.ChannelEmail,
        PrincipalPreference: {
          State: 'Opted In',
          ConsentAt: t2,
          ConfirmedAt: null,
          OptInMethod: 'Single',
          ConsentSource: 'API',
          CommunicationLogID: null,
        } as never,
        OwnerPrincipal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-e2e-1' },
        Now: new Date('2026-03-01T00:00:00Z'),
      },
      { Suppressions: [] },
      users.CallerUser,
    );
    expect(gateRes.Decision).toBe('Blocked');
    expect(gateRes.Reason).toBe('ExternalOptOut');
  });

  it('clears stale ConfirmationToken when SyncExternalConsent transitions a Pending preference to Opted In or Opted Out', async () => {
    resetBridgeState();
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Newsletter',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted Out',
      CommunicationSenderID: null,
    });
    const t1 = new Date('2026-11-01T00:00:00Z');
    const t2 = new Date('2026-11-02T00:00:00Z');

    for (const targetState of ['Opted In', 'Opted Out'] as const) {
      const recId = `sync-clear-token-${targetState.replace(/\s+/g, '-').toLowerCase()}`;
      const pending = await CommunicationEngine.Instance.InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: recId },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: t1,
        },
        users.CallerUser,
      );
      expect(pending.Success).toBe(true);
      expect(pending.ConfirmationToken).toBeTruthy();

      const synced = await SyncExternalConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: recId },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: targetState,
          ConsentAt: t2,
          Source: 'API',
          OriginBridgeKey: 'mock-external-bridge-a',
        },
        users.CallerUser,
      );
      expect(synced.Success).toBe(true);
      expect(synced.Applied).toBe(true);

      const prefRow = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === recId);
      expect(prefRow?.State).toBe(targetState);
      expect(prefRow?.ConfirmationToken).toBeNull();
    }
  });
});

describe('External consent bridge Opted In recency and opt-in regime compatibility', () => {
  const makeGateWithRules = (rules: Array<{
    ID: string;
    RuleTypeID: string;
    RuleTypeName: string;
    DriverClass: string;
    Parameters: string;
  }>) =>
    new ComplianceGate(
      new JurisdictionResolver({
        Jurisdictions: [{ ID: 'jur-ca', Code: 'CA', Name: 'Canada', Type: 'Country', Status: 'Active' }],
        JurisdictionMembers: [],
        ComplianceRuleTypes: rules.map((r) => ({
          ID: r.RuleTypeID,
          Name: r.RuleTypeName,
          DriverClass: r.DriverClass,
          Status: 'Active',
        })),
        ComplianceRegimes: [
          { ID: 'reg-casl', Name: 'CASL', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: true, Status: 'Active' },
        ],
        ComplianceRegimeJurisdictions: [{ ID: 'rj-ca', CommunicationComplianceRegimeID: 'reg-casl', JurisdictionID: 'jur-ca' }],
        ComplianceRegimeRules: rules.map((r) => ({
          ID: r.ID,
          CommunicationComplianceRegimeID: 'reg-casl',
          CommunicationComplianceRuleTypeID: r.RuleTypeID,
          BaseMessageTypeID: null,
          MessageClass: 'Marketing',
          Parameters: r.Parameters,
          Status: 'Active',
        })),
      } as never),
    );

  const caslGate = makeGateWithRules([
    {
      ID: 'r-cm',
      RuleTypeID: 'rt-cm',
      RuleTypeName: 'ConsentModel',
      DriverClass: 'ConsentModelRuleDriver',
      Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
    },
  ]);

  const baseCtx = {
    Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null },
    SenderAncestors: [],
    Principal: { EntityID: '55555555-5555-4555-8555-555555555555', RecordID: 'c-1' },
    Endpoint: { ID: 'ep-1', Status: 'Active', EndpointKind: 'Human' },
    Preference: { ID: 'p1', Name: 'News', Status: 'Active', MessageClass: 'Marketing', DefaultState: 'Opted Out' },
    MessageClass: 'Marketing' as const,
    ChannelID: '11111111-1111-4111-8111-111111111119',
    Now: new Date('2026-06-15T12:00:00Z'),
  };

  it('allows external bridge Opted In under ConsentModel=opt-in when no local row exists and when strictly newer than a stale local Opted Out, while blocking equal-timestamp ties', () => {
    const tOld = new Date('2026-01-01T00:00:00Z');
    const tNew = new Date('2026-06-01T00:00:00Z');

    // 1. External Opted In with no local preference row under CASL opt-in regime
    const externalOnly = caslGate.Evaluate(baseCtx as never, {
      Suppressions: [],
      RecipientJurisdiction: 'CA',
      ExternalBridgeDecisions: [
        { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
      ],
    });
    expect(externalOnly.Decision).toBe('Allowed');

    // 2. Strictly newer external Opted In (tNew > tOld) overrides older local Opted Out
    const newerExternal = caslGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted Out',
          ConsentAt: tOld,
          ConfirmedAt: null,
          OptInMethod: null,
          ConsentSource: 'Preference Center',
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
        ],
      },
    );
    expect(newerExternal.Decision).toBe('Allowed');

    // 3. Equal timestamp tie (tOld === tOld) fails closed as Blocked
    const tieRes = caslGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted Out',
          ConsentAt: tOld,
          ConfirmedAt: null,
          OptInMethod: null,
          ConsentSource: 'Preference Center',
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tOld } },
        ],
      },
    );
    expect(tieRes.Decision).toBe('Blocked');

    // 4. Missing timestamp on external Opted In fails closed against local Opted Out
    const missingTsRes = caslGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted Out',
          ConsentAt: tOld,
          ConfirmedAt: null,
          OptInMethod: null,
          ConsentSource: 'Preference Center',
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In' } },
        ],
      },
    );
    expect(missingTsRes.Decision).toBe('Blocked');
  });

  it('supersedes stale local Pending with strictly newer external Opted In, never bypasses User Unsubscribe suppressions, and enforces TrackingConsent, ConsentExpiry, RequireDoubleOptIn, and ConsentEvidence', () => {
    const tOld = new Date('2026-01-01T00:00:00Z');
    const tNew = new Date('2026-06-01T00:00:00Z');
    const tExpired = new Date('2026-02-01T00:00:00Z');

    // 1. Strictly newer external Opted In supersedes stale local Pending
    const newerOverPending = caslGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Pending',
          ConsentAt: tOld,
          ConfirmedAt: null,
          OptInMethod: 'Double',
          ConsentSource: 'Signup Form',
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
        ],
      },
    );
    expect(newerOverPending.Decision).toBe('Allowed');

    // 2. External Opted In NEVER bypasses a local User Unsubscribe suppression
    const blockedByUnsub = caslGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted Out',
          ConsentAt: tOld,
          ConfirmedAt: null,
          OptInMethod: null,
          ConsentSource: 'Preference Center',
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [
          {
            ID: 'supp-unsub-local',
            Status: 'Active',
            ExpiresAt: null,
            CommunicationEndpointID: null,
            EntityID: baseCtx.Principal.EntityID,
            RecordID: baseCtx.Principal.RecordID,
            CommunicationSenderID: null,
            BaseMessageTypeID: null,
            CommunicationPreferenceID: null,
            Reason: 'User Unsubscribe',
            EffectiveAt: tOld,
          } as never,
        ],
        RecipientJurisdiction: 'CA',
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
        ],
      },
    );
    expect(blockedByUnsub.Decision).toBe('Blocked');
    expect(blockedByUnsub.Reason).toBe('User Unsubscribe');

    // 3. TrackingConsent recognizes external Opted In; ConsentExpiry checks MaxDays against external ConsentAt
    const trackAndExpiryGate = makeGateWithRules([
      {
        ID: 'r-cm',
        RuleTypeID: 'rt-cm',
        RuleTypeName: 'ConsentModel',
        DriverClass: 'ConsentModelRuleDriver',
        Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
      },
      {
        ID: 'r-track',
        RuleTypeID: 'rt-track',
        RuleTypeName: 'TrackingConsent',
        DriverClass: 'TrackingConsentRuleDriver',
        Parameters: JSON.stringify({ openPixel: 'consent-required', clickTracking: 'consent-required' }),
      },
      {
        ID: 'r-exp',
        RuleTypeID: 'rt-exp',
        RuleTypeName: 'ConsentExpiry',
        DriverClass: 'ConsentExpiryRuleDriver',
        Parameters: JSON.stringify({ maxDays: 90 }),
      },
    ]);

    const freshTrackRes = trackAndExpiryGate.Evaluate(baseCtx as never, {
      Suppressions: [],
      RecipientJurisdiction: 'CA',
      ExternalBridgeDecisions: [
        { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
      ],
    });
    expect(freshTrackRes.Decision).toBe('Allowed');
    expect(freshTrackRes.Obligations.AllowOpenPixel).toBe(true);
    expect(freshTrackRes.Obligations.AllowClickTracking).toBe(true);

    const expiredExtRes = trackAndExpiryGate.Evaluate(baseCtx as never, {
      Suppressions: [],
      RecipientJurisdiction: 'CA',
      ExternalBridgeDecisions: [
        { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tExpired } },
      ],
    });
    expect(expiredExtRes.Decision).toBe('Blocked');
    expect(expiredExtRes.Reason).toBe('ComplianceRegime');

    // 4. RequireDoubleOptIn and ConsentEvidence continue to fail closed on external Opted In (no fabricated proof)
    const doiGate = makeGateWithRules([
      {
        ID: 'r-doi',
        RuleTypeID: 'rt-doi',
        RuleTypeName: 'RequireDoubleOptIn',
        DriverClass: 'RequireDoubleOptInRuleDriver',
        Parameters: JSON.stringify({ required: true }),
      },
    ]);
    const doiExtRes = doiGate.Evaluate(baseCtx as never, {
      Suppressions: [],
      RecipientJurisdiction: 'CA',
      ExternalBridgeDecisions: [
        { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
      ],
    });
    expect(doiExtRes.Decision).toBe('Blocked');

    const evidenceGate = makeGateWithRules([
      {
        ID: 'r-ev',
        RuleTypeID: 'rt-ev',
        RuleTypeName: 'ConsentEvidence',
        DriverClass: 'ConsentEvidenceRuleDriver',
        Parameters: JSON.stringify({ requireConsentText: true }),
      },
    ]);
    const evidenceExtRes = evidenceGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted Out',
          ConsentAt: tOld,
          ConfirmedAt: null,
          OptInMethod: null,
          ConsentSource: 'Preference Center',
          ConsentText: 'Old opt-out text that must not count as opt-in evidence',
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        ExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In', ConsentAt: tNew } },
        ],
      },
    );
    expect(evidenceExtRes.Decision).toBe('Blocked');
  });

  it('fails closed under ConsentExpiry maxDays when external opt-in or local PrincipalPreference is missing a valid ConsentAt (direct principal and Agent endpoint owner)', () => {
    const expiryGate = makeGateWithRules([
      {
        ID: 'r-cm-undated',
        RuleTypeID: 'rt-cm',
        RuleTypeName: 'ConsentModel',
        DriverClass: 'ConsentModelRuleDriver',
        Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
      },
      {
        ID: 'r-exp-undated',
        RuleTypeID: 'rt-exp',
        RuleTypeName: 'ConsentExpiry',
        DriverClass: 'ConsentExpiryRuleDriver',
        Parameters: JSON.stringify({ maxDays: 90 }),
      },
    ]);

    // 1. Direct principal with undated external Opted In (ConsentAt omitted) -> MUST block
    const undatedDirect = expiryGate.Evaluate(baseCtx as never, {
      Suppressions: [],
      RecipientJurisdiction: 'CA',
      ExternalBridgeDecisions: [
        { BridgeKey: 'crm', Principal: baseCtx.Principal, Decision: { State: 'Opted In' } },
      ],
    });
    expect(undatedDirect.Decision).toBe('Blocked');
    expect(undatedDirect.Reason).toBe('ComplianceRegime');
    expect(undatedDirect.Detail).toContain('ConsentAt');

    // 2. Direct principal with invalid (NaN) external ConsentAt -> MUST block
    const invalidDateDirect = expiryGate.Evaluate(baseCtx as never, {
      Suppressions: [],
      RecipientJurisdiction: 'CA',
      ExternalBridgeDecisions: [
        {
          BridgeKey: 'crm',
          Principal: baseCtx.Principal,
          Decision: { State: 'Opted In', ConsentAt: new Date('not-a-date') },
        },
      ],
    });
    expect(invalidDateDirect.Decision).toBe('Blocked');
    expect(invalidDateDirect.Reason).toBe('ComplianceRegime');

    // 3. Agent endpoint owner with undated external Opted In (no local owner preference, agent has its own fresh local opt-in) -> MUST block
    const ownerPrincipal = { EntityID: baseCtx.Principal.EntityID, RecordID: 'owner-undated-1' };
    const agentWithFreshSelfAndUndatedOwner = expiryGate.Evaluate(
      {
        ...baseCtx,
        Endpoint: {
          ID: 'ep-agent-undated',
          Status: 'Active',
          EndpointKind: 'Agent',
          OwnerPrincipalEntityID: ownerPrincipal.EntityID,
          OwnerPrincipalRecordID: ownerPrincipal.RecordID,
        },
        PrincipalPreference: {
          State: 'Opted In',
          ConsentAt: new Date('2026-06-01T00:00:00Z'),
          ConfirmedAt: null,
          OptInMethod: 'Single',
          ConsentSource: 'Signup Form',
          ExpiresAt: null,
          CommunicationLogID: null,
        },
        OwnerPrincipal: ownerPrincipal,
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        OwnerExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: ownerPrincipal, Decision: { State: 'Opted In' } },
        ],
      },
    );
    expect(agentWithFreshSelfAndUndatedOwner.Decision).toBe('Blocked');
    expect(agentWithFreshSelfAndUndatedOwner.Reason).toBe('ComplianceRegime');
    expect(agentWithFreshSelfAndUndatedOwner.Detail).toContain('ConsentAt');

    // 4. Agent endpoint without direct principal where owner has undated external Opted In -> MUST block
    const agentOwnerOnlyUndated = expiryGate.Evaluate(
      {
        ...baseCtx,
        Principal: undefined,
        Endpoint: {
          ID: 'ep-agent-owner-only-undated',
          Status: 'Active',
          EndpointKind: 'Agent',
          OwnerPrincipalEntityID: ownerPrincipal.EntityID,
          OwnerPrincipalRecordID: ownerPrincipal.RecordID,
        },
        OwnerPrincipal: ownerPrincipal,
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        OwnerExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: ownerPrincipal, Decision: { State: 'Opted In' } },
        ],
      },
    );
    expect(agentOwnerOnlyUndated.Decision).toBe('Blocked');
    expect(agentOwnerOnlyUndated.Reason).toBe('ComplianceRegime');

    // 5. Local PrincipalPreference missing valid ConsentAt under ConsentExpiry maxDays -> MUST block
    const missingLocalConsentAt = expiryGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted In',
          ConsentAt: null,
          ConfirmedAt: null,
          OptInMethod: null,
          ConsentSource: 'Import',
          ExpiresAt: null,
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
      },
    );
    expect(missingLocalConsentAt.Decision).toBe('Blocked');
    expect(missingLocalConsentAt.Reason).toBe('ComplianceRegime');
    expect(missingLocalConsentAt.Detail).toContain('ConsentAt');

    // 6. ImpliedOnly=true with express consent still passes even if ConsentAt is missing
    const impliedOnlyGate = makeGateWithRules([
      {
        ID: 'r-exp-implied',
        RuleTypeID: 'rt-exp',
        RuleTypeName: 'ConsentExpiry',
        DriverClass: 'ConsentExpiryRuleDriver',
        Parameters: JSON.stringify({ maxDays: 90, impliedOnly: true }),
      },
    ]);
    const expressImpliedOnly = impliedOnlyGate.Evaluate(
      {
        ...baseCtx,
        PrincipalPreference: {
          State: 'Opted In',
          ConsentAt: null,
          ConfirmedAt: null,
          OptInMethod: 'Double',
          ConsentSource: 'Signup Form',
          ExpiresAt: null,
          CommunicationLogID: null,
        },
      } as never,
      {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
      },
    );
    expect(expressImpliedOnly.Decision).toBe('Allowed');
  });
});

const TX_BRIDGE_ENTITY_ID = '55555555-5555-4555-8555-555555555599';
const txBridgeCalls: Array<{ Event: ConsentChangeEvent; InOpenTx: boolean }> = [];
let inOpenTx = false;
let txBridgeThrowOnce = false;

@RegisterClass(BaseCommunicationConsentBridge, 'repro-tx-rollback-bridge')
class ReproTxRollbackBridge extends BaseCommunicationConsentBridge {
  public get BridgeKey(): string {
    return 'repro-tx-rollback-bridge';
  }
  public AppliesToEntity(entityID: string): boolean {
    return entityID.toLowerCase() === TX_BRIDGE_ENTITY_ID.toLowerCase();
  }
  public async EvaluateExternalConsent(): Promise<ExternalConsentDecision> {
    return { State: 'Unknown' };
  }
  public async OnConsentChanged(event: ConsentChangeEvent): Promise<void> {
    txBridgeCalls.push({ Event: event, InOpenTx: inOpenTx });
    if (txBridgeThrowOnce) {
      txBridgeThrowOnce = false;
      throw new Error('Simulated external bridge outage after commit');
    }
  }
}
void ReproTxRollbackBridge;

describe('CommsActivityWorker consent bridge post-commit atomicity', () => {
  it('does not notify external consent bridges inside an open transaction or when event persistence rolls back', async () => {
    txBridgeCalls.length = 0;
    inOpenTx = false;
    txBridgeThrowOnce = false;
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
    const ep = SeedEndpoint(db, 'rollback-unsub@example.test');
    const log = db.Seed(ENTITY.Logs, {
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: String(ep.ID),
      CommunicationPreferenceID: IDS.Preference,
      RecipientAddress: 'rollback-unsub@example.test',
      EntityID: TX_BRIDGE_ENTITY_ID,
      RecordID: 'rec-tx-1',
      MessageClass: 'Marketing',
      Direction: 'Sending',
      Status: 'Complete',
      MessageDate: new Date('2026-12-01T09:00:00Z'),
      IsDryRun: false,
    });

    const baseProvider = CommunicationEngineBase.Instance.ProviderToUse;
    const txProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
      BeginTransaction: vi.fn(async () => {
        inOpenTx = true;
      }),
      CommitTransaction: vi.fn(async () => {
        inOpenTx = false;
      }),
      RollbackTransaction: vi.fn(async () => {
        inOpenTx = false;
      }),
    });
    const providerSpy = vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(txProvider);
    try {
      db.FailSave(ENTITY.Suppressions, { Times: 1, Message: 'Simulated suppression save failure' });
      const worker = new CommsActivityWorker();
      const failedBatch = await worker.ProcessActivityBatch(
        [
          {
            CommunicationProviderID: IDS.Provider,
            CommunicationEndpointID: String(ep.ID),
            CommunicationSenderID: IDS.Sender,
            CommunicationLogID: String(log.ID),
            NormalizedAddress: 'rollback-unsub@example.test',
            Principal: { EntityID: TX_BRIDGE_ENTITY_ID, RecordID: 'rec-tx-1' },
            EventType: 'Unsubscribed',
            OccurredAt: new Date('2026-12-01T10:00:00Z'),
            Source: 'Provider Webhook',
            ProviderEventID: 'evt-rollback-1',
            IsMachineEvent: false,
          },
        ],
        users.CallerUser,
      );

      expect(failedBatch.ErrorCount).toBe(1);
      expect(txProvider.RollbackTransaction).toHaveBeenCalledTimes(1);
      expect(txBridgeCalls).toHaveLength(0);

      const retryBatch = await worker.ProcessActivityBatch(
        [
          {
            CommunicationProviderID: IDS.Provider,
            CommunicationEndpointID: String(ep.ID),
            CommunicationSenderID: IDS.Sender,
            CommunicationLogID: String(log.ID),
            NormalizedAddress: 'rollback-unsub@example.test',
            Principal: { EntityID: TX_BRIDGE_ENTITY_ID, RecordID: 'rec-tx-1' },
            EventType: 'Unsubscribed',
            OccurredAt: new Date('2026-12-01T10:00:00Z'),
            Source: 'Provider Webhook',
            ProviderEventID: 'evt-rollback-2',
            IsMachineEvent: false,
          },
        ],
        users.CallerUser,
      );

      expect(retryBatch.ErrorCount).toBe(0);
      expect(txProvider.CommitTransaction).toHaveBeenCalledTimes(1);
      expect(txBridgeCalls).toHaveLength(1);
      expect(txBridgeCalls[0].InOpenTx).toBe(false);
      expect(UUIDsEqual(txBridgeCalls[0].Event.PreferenceID, IDS.Preference)).toBe(true);
      expect(UUIDsEqual(txBridgeCalls[0].Event.ChannelID, IDS.ChannelEmail)).toBe(true);
    } finally {
      providerSpy.mockRestore();
    }
  });

  it('defers sender-scoped unsubscribe bridge notifications until after CommitTransaction and isolates post-commit bridge errors', async () => {
    txBridgeCalls.length = 0;
    inOpenTx = false;
    txBridgeThrowOnce = false;
    const db = new FakeCommsDb();
    const users = InstallCommsEngine(db);
    SeedSender(db);
    const ep = SeedEndpoint(db, 'sender-unsub-tx@example.test');

    let failNextCommit = true;
    const baseProvider = CommunicationEngineBase.Instance.ProviderToUse;
    const txProvider = Object.assign(Object.create(Object.getPrototypeOf(baseProvider)), baseProvider, {
      BeginTransaction: vi.fn(async () => {
        inOpenTx = true;
      }),
      CommitTransaction: vi.fn(async () => {
        if (failNextCommit) {
          failNextCommit = false;
          throw new Error('Simulated CommitTransaction failure');
        }
        inOpenTx = false;
      }),
      RollbackTransaction: vi.fn(async () => {
        inOpenTx = false;
      }),
    });
    const providerSpy = vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(txProvider);
    try {
      const worker = new CommsActivityWorker();
      // 1. CommitTransaction fails on Rule 2 (no preference) -> bridge MUST NOT be notified
      const commitFailBatch = await worker.ProcessActivityBatch(
        [
          {
            CommunicationProviderID: IDS.Provider,
            CommunicationEndpointID: String(ep.ID),
            CommunicationSenderID: IDS.Sender,
            NormalizedAddress: 'sender-unsub-tx@example.test',
            Principal: { EntityID: TX_BRIDGE_ENTITY_ID, RecordID: 'rec-tx-rule2' },
            EventType: 'Unsubscribed',
            OccurredAt: new Date('2026-12-01T11:00:00Z'),
            Source: 'Provider Webhook',
            ProviderEventID: 'evt-rule2-commit-fail',
            IsMachineEvent: false,
          },
        ],
        users.CallerUser,
      );

      expect(commitFailBatch.ErrorCount).toBe(1);
      expect(txProvider.RollbackTransaction).toHaveBeenCalledTimes(1);
      expect(txBridgeCalls).toHaveLength(0);

      // 2. Retry succeeds and bridge throws during post-commit flush -> committed batch still succeeds (ErrorCount === 0)
      txBridgeThrowOnce = true;
      const retryBatch = await worker.ProcessActivityBatch(
        [
          {
            CommunicationProviderID: IDS.Provider,
            CommunicationEndpointID: String(ep.ID),
            CommunicationSenderID: IDS.Sender,
            NormalizedAddress: 'sender-unsub-tx@example.test',
            Principal: { EntityID: TX_BRIDGE_ENTITY_ID, RecordID: 'rec-tx-rule2' },
            EventType: 'Unsubscribed',
            OccurredAt: new Date('2026-12-01T11:00:00Z'),
            Source: 'Provider Webhook',
            ProviderEventID: 'evt-rule2-commit-ok',
            IsMachineEvent: false,
          },
        ],
        users.CallerUser,
      );

      expect(retryBatch.ProcessedCount).toBe(1);
      expect(retryBatch.ErrorCount).toBe(0);
      expect(txBridgeCalls).toHaveLength(1);
      expect(txBridgeCalls[0].InOpenTx).toBe(false);
      expect(txBridgeCalls[0].Event.PreferenceID).toBeNull();
      expect(UUIDsEqual(txBridgeCalls[0].Event.ChannelID, IDS.ChannelEmail)).toBe(true);
    } finally {
      providerSpy.mockRestore();
    }
  });
});
