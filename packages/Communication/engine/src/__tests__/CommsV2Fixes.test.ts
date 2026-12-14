/**
 * Regression tests for the four Comms V2 bug fixes (REQ-2.2.1):
 * 1. Per-recipient CorrelationData merged over Envelope.CorrelationData and persisted on CommunicationLog.CorrelationData
 *    (for inline sends, deferred sends, and PreProcess/PostProcess RequestMutation).
 * 2. Portable UTC timestamp parameter replacing SQL-Server-only GETUTCDATE() in deferral sweep & atomic claim SQL
 *    across both SQL Server and PostgreSQL PlatformKeys.
 * 3. InitiateDoubleOptIn API issuing a UUIDv4 ConfirmationToken, setting Pending/Double state, and writing a pending
 *    CommunicationConsentAuditLog entry.
 * (Bug 4 — pluggable /comms/webhooks/:provider router via ApiRoute() — is tested in MJServer's CommsWebhookRouter.test.ts.)
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { UUIDsEqual } from '@memberjunction/global';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { FakeCommsDb } from './helpers/FakeCommsDb';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  SeedEndpoint,
  SeedPrincipal,
  SeedRun,
  SeedSender,
  type InstalledEngine,
} from './helpers/CommsDispatchHarness';
import { CommunicationSendService } from '../CommunicationSendService';
import { CommunicationEngine } from '../Engine';

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('Comms V2 Bug Fixes (REQ-2.2.1)', () => {
  describe('Bug 1: Per-recipient CorrelationData persisted on CommunicationLog.CorrelationData', () => {
    let db: FakeCommsDb;
    let provider: FakeSendProvider;
    let service: CommunicationSendService;
    let users: InstalledEngine;

    beforeEach(() => {
      db = new FakeCommsDb();
      provider = new FakeSendProvider();
      service = new CommunicationSendService();
      users = InstallCommsEngine(db);
      SeedSender(db);
      service.Configure({
        BaseTrackingURL: 'https://track.example.test',
        TrackingHMACSecret: 'test-hmac-secret-for-correlation-data',
      });
    });

    it('merges RecipientSendTarget.CorrelationData over Envelope.CorrelationData on each CommunicationLog', async () => {
      SeedEndpoint(db, 'alice@example.test');
      SeedEndpoint(db, 'bob@example.test');
      SeedPrincipal(db, IDS.ContactsEntity, 'contact-a', 'alice@example.test');
      SeedPrincipal(db, IDS.ContactsEntity, 'contact-b', 'bob@example.test');

      const result = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
            CorrelationData: {
              CampaignID: 'camp-001',
              Variant: 'default',
            },
          },
          Payload: {
            Subject: 'Hello',
            Body: 'Hello body',
          },
          Recipients: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-a' },
              Endpoint: { Address: 'alice@example.test' },
              CorrelationData: {
                SplitTestArmID: 'arm-control',
                Variant: 'A',
              },
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-b' },
              Endpoint: { Address: 'bob@example.test' },
              CorrelationData: {
                SplitTestArmID: 'arm-treatment',
                Variant: 'B',
              },
            },
          ],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );

      expect(result.Success).toBe(true);
      expect(result.QueuedCount).toBe(2);

      const logs = db.Rows(ENTITY.Logs);
      expect(logs).toHaveLength(2);

      const aliceLog = logs.find((l) => l.RecipientAddress === 'alice@example.test');
      const bobLog = logs.find((l) => l.RecipientAddress === 'bob@example.test');
      expect(aliceLog?.CorrelationData).toBeTruthy();
      expect(bobLog?.CorrelationData).toBeTruthy();

      expect(JSON.parse(String(aliceLog!.CorrelationData))).toEqual({
        CampaignID: 'camp-001',
        SplitTestArmID: 'arm-control',
        Variant: 'A',
      });
      expect(JSON.parse(String(bobLog!.CorrelationData))).toEqual({
        CampaignID: 'camp-001',
        SplitTestArmID: 'arm-treatment',
        Variant: 'B',
      });
    });

    it('persists per-recipient CorrelationData on deferred/scheduled Pending logs as well', async () => {
      SeedEndpoint(db, 'deferred@example.test');
      SeedPrincipal(db, IDS.ContactsEntity, 'contact-deferred', 'deferred@example.test');
      const future = new Date(Date.now() + 3_600_000);

      const result = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
            ScheduledAt: future,
            CorrelationData: { BatchID: 'batch-99' },
          },
          Payload: { Subject: 'Scheduled', Body: 'Later' },
          Recipients: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-deferred' },
              Endpoint: { Address: 'deferred@example.test' },
              CorrelationData: { RecipientToken: 'tok-deferred-1' },
            },
          ],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );

      expect(result.Success).toBe(true);
      expect(result.DeferredCount).toBe(1);

      const logs = db.Rows(ENTITY.Logs);
      expect(logs).toHaveLength(1);
      expect(JSON.parse(String(logs[0].CorrelationData))).toEqual({
        BatchID: 'batch-99',
        RecipientToken: 'tok-deferred-1',
      });
    });
  });

  describe('Bug 2: Portable UTC timestamp parameter replacing GETUTCDATE() in deferral sweep', () => {
    it('never emits GETUTCDATE() in deferral sweep SQL and passes a portable UTC timestamp parameter on SQL Server and PostgreSQL', async () => {
      for (const platformKey of ['sqlserver', 'postgresql'] as const) {
        const db = new FakeCommsDb();
        const provider = new FakeSendProvider();
        const service = new CommunicationSendService();
        const users = InstallCommsEngine(db);
        SeedSender(db);

        const capturedSql: Array<{ sql: string; params: unknown[]; description?: string }> = [];
        const baseProvider = CommunicationEngineBase.Instance.ProviderToUse as unknown as {
          PlatformKey: string;
          ExecuteSQL: (sql: string, params?: unknown[], opts?: { description?: string }) => Promise<unknown>;
        };
        const origExecuteSQL = baseProvider.ExecuteSQL.bind(baseProvider);
        baseProvider.PlatformKey = platformKey;
        baseProvider.ExecuteSQL = async (sql: string, params: unknown[] = [], opts?: { description?: string }) => {
          capturedSql.push({ sql, params, description: opts?.description });
          return origExecuteSQL(sql, params, opts);
        };

        const past = new Date(Date.now() - 60_000);
        const run = SeedRun(db);
        const endpoint = SeedEndpoint(db, 'sweep@example.test');
        SeedPrincipal(db, IDS.ContactsEntity, 'c-sweep', 'sweep@example.test');
        db.Seed(ENTITY.Logs, {
          CommunicationRunID: run.ID,
          CommunicationProviderID: IDS.Provider,
          CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
          CommunicationSenderID: IDS.Sender,
          CommunicationEndpointID: endpoint.ID,
          RecipientAddress: 'sweep@example.test',
          EntityID: IDS.ContactsEntity,
          RecordID: 'c-sweep',
          MessageClass: 'Operational',
          Direction: 'Sending',
          Status: 'Pending',
          ScheduledAt: past,
          DeferredPayload: JSON.stringify({ Subject: 'Due', Body: 'Send now' }),
          MessageDate: past,
          IsDryRun: false,
        });

        const sweep = await service.ProcessDueScheduledLogs(
          users.CallerUser,
          () => provider.AsProvider(),
          25,
        );

        expect(sweep.Processed).toBe(1);
        expect(sweep.Sent).toBe(1);

        const claimCall = capturedSql.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        expect(claimCall, `Expected claimDueDeferredLogs call for ${platformKey}`).toBeDefined();
        expect(claimCall!.sql.toUpperCase()).not.toContain('GETUTCDATE');
        expect(claimCall!.sql.toUpperCase()).not.toContain('NOW()');
        expect(claimCall!.params.length).toBeGreaterThanOrEqual(2);
        const utcParam = claimCall!.params[1];
        const parsedMs = utcParam instanceof Date ? utcParam.getTime() : Date.parse(String(utcParam));
        expect(Number.isFinite(parsedMs)).toBe(true);
      }
    });
  });

  describe('Bug 3: InitiateDoubleOptIn verification token & pending consent audit API', () => {
    let db: FakeCommsDb;
    let users: InstalledEngine;

    beforeEach(() => {
      db = new FakeCommsDb();
      users = InstallCommsEngine(db);
      SeedSender(db);
      db.Seed(ENTITY.Preferences, {
        ID: IDS.Preference,
        Name: 'Newsletter',
        Status: 'Active',
        MessageClass: 'Marketing',
        DefaultState: 'Opted Out',
        CommunicationSenderID: null,
      });
    });

    it('creates a Pending Double opt-in PrincipalPreference with a UUIDv4 ConfirmationToken and appends CommunicationConsentAuditLog', async () => {
      const engine = CommunicationEngine.Instance as unknown as {
        InitiateDoubleOptIn?: (
          params: {
            Principal: { EntityID: string; RecordID: string };
            PreferenceID: string;
            SenderID?: string | null;
            ConsentSource?: 'Signup Form' | 'Preference Center' | 'API';
            ConsentText?: string;
            IPAddress?: string;
            UserAgent?: string;
            ConfirmationBaseURL?: string;
          },
          contextUser: unknown,
        ) => Promise<{
          Success: boolean;
          PrincipalPreferenceID?: string;
          ConfirmationToken?: string;
          ConfirmationURL?: string;
          State?: string;
          AuditLogID?: string;
        }>;
      };

      expect(typeof engine.InitiateDoubleOptIn).toBe('function');

      const res = await engine.InitiateDoubleOptIn!(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-doi-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentSource: 'Signup Form',
          ConsentText: 'I agree to receive the monthly newsletter.',
          IPAddress: '203.0.113.10',
          UserAgent: 'TestAgent/1.0',
          ConfirmationBaseURL: 'https://api.example.test',
        },
        users.CallerUser,
      );

      expect(res.Success).toBe(true);
      expect(res.State).toBe('Pending');
      expect(res.ConfirmationToken).toMatch(UUID_V4_REGEX);
      expect(res.ConfirmationURL).toBe(`https://api.example.test/comms/confirm/${res.ConfirmationToken}`);
      expect(res.PrincipalPreferenceID).toBeTruthy();
      expect(res.AuditLogID).toBeTruthy();

      const prefs = db.Rows(ENTITY.PrincipalPreferences);
      expect(prefs).toHaveLength(1);
      expect(prefs[0].State).toBe('Pending');
      expect(prefs[0].OptInMethod).toBe('Double');
      expect(UUIDsEqual(String(prefs[0].ConfirmationToken), res.ConfirmationToken)).toBe(true);
      expect(prefs[0].ConfirmedAt).toBeNull();
      expect(prefs[0].ConsentText).toBe('I agree to receive the monthly newsletter.');

      const audits = db.Rows('MJ: Communication Consent Audit Logs');
      expect(audits).toHaveLength(1);
      expect(audits[0].CommunicationPrincipalPreferenceID).toBe(prefs[0].ID);
      expect(audits[0].Action).toBe('Created');
      expect(audits[0].Source).toBe('Signup Form');
    });
  });
});
