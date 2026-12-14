import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MessagePayload, RecipientSendTarget, SendingEnvelope } from '@memberjunction/communication-types';
import { Message, MessageRecipient } from '@memberjunction/communication-types';
import { CommunicationEngine } from '../Engine';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { CommunicationSendService } from '../CommunicationSendService';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  InstalledEngine,
  PrincipalDriverState,
  SeedEndpoint,
  SeedPrincipal,
  SeedRun,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb, FakeFieldValue, FakeRow } from './helpers/FakeCommsDb';

/**
 * Repro-first regression suite for the 3 Comms V2 engine bugs in REQ-2.2.1:
 *   1. Per-recipient CorrelationData must merge with Envelope.CorrelationData onto CommunicationLog.CorrelationData.
 *   2. Deferral sweep (tryAtomicClaimLog & claimDueDeferredLogs) must use portable bound UTC Date parameters instead of GETUTCDATE().
 *   3. CommunicationEngine.InitiateDoubleOptIn must issue a verification token, save a Pending preference, and append an audit log.
 */

const PAYLOAD: MessagePayload = { Subject: 'Split Test Launch', Body: 'Hello world', HTMLBody: '<p>Hello world</p>' };

let db: FakeCommsDb;
let fakeProvider: FakeSendProvider;
let sendService: CommunicationSendService;
let installed: InstalledEngine;

function setupDb(platformKey: 'sqlserver' | 'postgresql' = 'sqlserver'): void {
  db = new FakeCommsDb();
  fakeProvider = new FakeSendProvider();
  sendService = new CommunicationSendService();
  PrincipalDriverState.Reset();
  installed = InstallCommsEngine(db);
  // Ensure PlatformKey is explicitly testable for dual-DBMS SQL generation checks
  Object.assign(CommunicationEngineBase.Instance.ProviderToUse, { PlatformKey: platformKey, MJCoreSchemaName: '__mj' });
  SeedSender(db);
  db.Seed(ENTITY.Preferences, {
    ID: IDS.Preference,
    Name: 'Product Updates',
    Status: 'Active',
    MessageClass: 'Marketing',
    DefaultState: 'Opted Out',
    CommunicationSenderID: null,
  });
}

describe('Comms V2 Bug Fixes (REQ-2.2.1)', () => {
  beforeEach(() => {
    setupDb();
  });

  describe('Bug 1: Per-recipient CorrelationData persisted on CommunicationLog.CorrelationData', () => {
    it('merges Envelope.CorrelationData with per-recipient CorrelationData for inline and deferred sends', async () => {
      const alice = SeedEndpoint(db, 'alice@example.com');
      const bob = SeedEndpoint(db, 'bob@example.com');

      const envelope: SendingEnvelope = {
        SenderID: IDS.Sender,
        ChannelID: IDS.ChannelEmail,
        MessageClass: 'Marketing',
        PreferenceID: IDS.Preference,
        CorrelationData: { CampaignID: 'camp-launch-2026', Channel: 'email', SplitTestCellID: 'default-cell' },
      };

      // Opt both in so ComplianceGate allows the Marketing send
      db.Seed(ENTITY.PrincipalPreferences, {
        EntityID: IDS.ContactsEntity,
        RecordID: 'c-alice',
        CommunicationPreferenceID: IDS.Preference,
        CommunicationSenderID: null,
        State: 'Opted In',
        OptInMethod: 'Single',
        ConsentSource: 'Preference Center',
        ConsentAt: new Date('2026-01-01T00:00:00Z'),
      });
      db.Seed(ENTITY.PrincipalPreferences, {
        EntityID: IDS.ContactsEntity,
        RecordID: 'c-bob',
        CommunicationPreferenceID: IDS.Preference,
        CommunicationSenderID: null,
        State: 'Opted In',
        OptInMethod: 'Single',
        ConsentSource: 'Preference Center',
        ConsentAt: new Date('2026-01-01T00:00:00Z'),
      });
      SeedPrincipal(db, 'c-alice', 'alice@example.com', alice);
      SeedPrincipal(db, 'c-bob', 'bob@example.com', bob);

      const recipients: RecipientSendTarget[] = [
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'c-alice' },
          CorrelationData: { SplitTestCellID: 'variant-a', RecipientCohort: 'enterprise' },
        },
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'c-bob' },
          CorrelationData: { SplitTestCellID: 'variant-b', RecipientCohort: 'smb' },
        },
      ];

      const res = await sendService.Send(
        { Envelope: envelope, Payload: PAYLOAD, Recipients: recipients },
        installed.CallerUser,
        () => fakeProvider.AsProvider(),
      );

      expect(res.QueuedCount).toBe(2);
      const logs = db.Rows(ENTITY.Logs);
      expect(logs).toHaveLength(2);

      const aliceLog = logs.find((l) => l.RecipientAddress === 'alice@example.com');
      const bobLog = logs.find((l) => l.RecipientAddress === 'bob@example.com');
      expect(JSON.parse(String(aliceLog?.CorrelationData))).toEqual({
        CampaignID: 'camp-launch-2026',
        Channel: 'email',
        SplitTestCellID: 'variant-a',
        RecipientCohort: 'enterprise',
      });
      expect(JSON.parse(String(bobLog?.CorrelationData))).toEqual({
        CampaignID: 'camp-launch-2026',
        Channel: 'email',
        SplitTestCellID: 'variant-b',
        RecipientCohort: 'smb',
      });
    });

    it('merges PrincipalMessageContext.RequestMutation({ CorrelationData }) onto CommunicationLog.CorrelationData', async () => {
      const carol = SeedPrincipal(db, 'c-carol', 'carol@example.com');
      PrincipalDriverState.PreProcess = (contexts) => {
        for (const ctx of contexts) {
          ctx.RequestMutation({ CorrelationData: { MutatedKey: 'from-hook', Variant: 'B' } });
        }
      };

      await sendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
            CorrelationData: { BaseKey: 'from-envelope', Variant: 'A' },
          },
          Payload: PAYLOAD,
          Recipients: [{ Principal: carol.Ref, CorrelationData: { Variant: 'recipient' } }],
        },
        installed.CallerUser,
        () => fakeProvider.AsProvider(),
      );

      const log = db.Rows(ENTITY.Logs)[0];
      expect(JSON.parse(String(log.CorrelationData))).toEqual({
        BaseKey: 'from-envelope',
        Variant: 'B',
        MutatedKey: 'from-hook',
      });
    });

    it('merges Message.CorrelationData with per-recipient MessageRecipient.CorrelationData in SendMessages', async () => {
      const loadedSpy = vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockReturnValue(true);
      const getProviderSpy = vi
        .spyOn(CommunicationEngine.Instance, 'GetProvider')
        .mockReturnValue(fakeProvider.AsProvider());
      try {
        const msg = new Message();
        msg.From = 'noreply@example.com';
        msg.Subject = 'Direct Batch';
        msg.Body = 'Hello';
        msg.CorrelationData = { CampaignID: 'direct-batch-1', SplitCell: 'default' };

        const r1 = new MessageRecipient();
        r1.To = 'one@example.com';
        r1.CorrelationData = { SplitCell: 'A', RecipientID: 'r1' };

        const r2 = new MessageRecipient();
        r2.To = 'two@example.com';
        r2.CorrelationData = { SplitCell: 'B', RecipientID: 'r2' };

        const results = await CommunicationEngine.Instance.SendMessages(
          'Fake Email Provider',
          'Email',
          msg,
          [r1, r2],
          false,
          undefined,
          installed.CallerUser,
        );
        expect(results.every((r) => r.Success)).toBe(true);

        const logs = db.Rows(ENTITY.Logs);
        expect(logs).toHaveLength(2);
        expect(JSON.parse(String(logs[0].CorrelationData))).toEqual({
          CampaignID: 'direct-batch-1',
          SplitCell: 'A',
          RecipientID: 'r1',
        });
        expect(JSON.parse(String(logs[1].CorrelationData))).toEqual({
          CampaignID: 'direct-batch-1',
          SplitCell: 'B',
          RecipientID: 'r2',
        });
      } finally {
        getProviderSpy.mockRestore();
        loadedSpy.mockRestore();
      }
    });
  });

  describe('Bug 2: Portable UTC timestamp parameter replaces GETUTCDATE() in deferral sweep', () => {
    it('passes bound UTC Date parameters and emits zero GETUTCDATE() or NOW() SQL tokens across SQL Server and PostgreSQL', async () => {
      for (const platformKey of ['sqlserver', 'postgresql'] as const) {
        setupDb(platformKey);
        const alice = SeedEndpoint(db, 'alice@example.com');
        const run = SeedRun(db);
        const fixedNow = new Date('2026-08-15T14:30:00.000Z');
        const pastScheduled = new Date('2026-08-15T14:00:00.000Z');
        const futureScheduled = new Date('2026-08-15T15:00:00.000Z');

        db.Seed(ENTITY.Logs, {
          CommunicationRunID: run.ID,
          CommunicationEndpointID: alice.ID,
          CommunicationProviderID: IDS.Provider,
          CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
          CommunicationSenderID: IDS.Sender,
          RecipientAddress: 'alice@example.com',
          Direction: 'Sending',
          Status: 'Pending',
          MessageClass: 'Operational',
          ScheduledAt: pastScheduled,
          DeferredPayload: JSON.stringify(PAYLOAD),
          MessageDate: new Date('2026-08-15T13:00:00.000Z'),
        });

        const bob = SeedEndpoint(db, 'bob@example.com');
        db.Seed(ENTITY.Logs, {
          CommunicationRunID: run.ID,
          CommunicationEndpointID: bob.ID,
          CommunicationProviderID: IDS.Provider,
          CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
          CommunicationSenderID: IDS.Sender,
          RecipientAddress: 'bob@example.com',
          Direction: 'Sending',
          Status: 'Pending',
          MessageClass: 'Operational',
          ScheduledAt: futureScheduled,
          DeferredPayload: JSON.stringify(PAYLOAD),
          MessageDate: new Date('2026-08-15T13:00:00.000Z'),
        });

        const capturedCalls: Array<{ sql: string; params: FakeFieldValue[]; description?: string }> = [];
        const providerSpy = CommunicationEngineBase.Instance.ProviderToUse as IMetadataProvider & {
          ExecuteSQL: <T>(sql: string, parameters?: FakeFieldValue[], options?: { description?: string }, user?: UserInfo) => Promise<T[]>;
        };
        const origExecuteSql = providerSpy.ExecuteSQL.bind(providerSpy);
        vi.spyOn(providerSpy, 'ExecuteSQL').mockImplementation(async (sql, parameters, options, user) => {
          capturedCalls.push({ sql, params: parameters ?? [], description: options?.description });
          return origExecuteSql(sql, parameters, options, user);
        });

        // Process due scheduled logs using explicit UTC clock 'fixedNow'
        const result = await sendService.ProcessDueScheduledLogs(
          installed.CallerUser,
          () => fakeProvider.AsProvider(),
          50,
          fixedNow,
        );

        expect(result.Sent).toBe(1);
        expect(fakeProvider.Delivered.map((d) => d.To)).toEqual(['alice@example.com']);

        const claimCall = capturedCalls.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        expect(claimCall).toBeDefined();
        expect(claimCall!.sql).not.toMatch(/\bGETUTCDATE\s*\(/i);
        expect(claimCall!.sql).not.toMatch(/\bNOW\s*\(/i);
        expect(claimCall!.params.some((p) => p instanceof Date && p.getTime() === fixedNow.getTime())).toBe(true);
      }
    });
  });

  describe('Bug 3: InitiateDoubleOptIn creates pending preference token and consent audit entry', () => {
    it('creates a Pending Double opt-in preference with UUID ConfirmationToken and logs a consent audit entry', async () => {
      const engine = CommunicationEngine.Instance as CommunicationEngine & {
        InitiateDoubleOptIn?: (input: {
          EntityID: string;
          RecordID: string;
          CommunicationPreferenceID: string;
          CommunicationSenderID?: string | null;
          Source?: string;
          IPAddress?: string;
          UserAgent?: string;
          CommunicationLogID?: string | null;
          ContextUser: UserInfo;
        }) => Promise<{
          Success: boolean;
          ConfirmationToken: string;
          PreferenceID: string;
        }>;
      };

      expect(typeof engine.InitiateDoubleOptIn).toBe('function');
      const res = await engine.InitiateDoubleOptIn!({
        EntityID: IDS.ContactsEntity,
        RecordID: 'contact-double-1',
        CommunicationPreferenceID: IDS.Preference,
        CommunicationSenderID: IDS.Sender,
        Source: 'Signup Form',
        IPAddress: '203.0.113.10',
        UserAgent: 'VitestBrowser/1.0',
        ContextUser: installed.CallerUser,
      });

      expect(res.Success).toBe(true);
      expect(res.ConfirmationToken).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

      const prefRows = db.Rows(ENTITY.PrincipalPreferences);
      expect(prefRows).toHaveLength(1);
      expect(prefRows[0]).toMatchObject({
        RecordID: 'contact-double-1',
        State: 'Pending',
        OptInMethod: 'Double',
        ConsentSource: 'Signup Form',
      });
      expect(String(prefRows[0].ConfirmationToken).toLowerCase()).toBe(res.ConfirmationToken.toLowerCase());

      const auditRows = db.Rows('MJ: Communication Consent Audit Logs');
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]).toMatchObject({
        Action: 'Created',
        Source: 'Signup Form',
        IPAddress: '203.0.113.10',
      });
      expect(JSON.parse(String(auditRows[0].NewValue))).toMatchObject({
        State: 'Pending',
        OptInMethod: 'Double',
      });
    });
  });
});
