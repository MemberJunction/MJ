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
import { CommunicationEngineBase, Message } from '@memberjunction/communication-types';
import { ProcessedMessageServer } from '../BaseProvider';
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

    it('persists CorrelationData during StartLog on the classic SendSingleMessage/SendMessages path', async () => {
      const base = CommunicationEngineBase.Instance;
      const run = await base.StartRun(users.CallerUser);
      const msg = new Message();
      msg.From = 'sender@example.test';
      msg.To = 'classic@example.test';
      msg.Subject = 'Classic';
      msg.Body = 'Body';
      msg.MessageType = {
        ID: IDS.ProviderMessageType,
        CommunicationProviderID: IDS.Provider,
      } as never;
      msg.CorrelationData = { CampaignID: 'classic-camp-1', Arm: 'A' };
      const processed = new ProcessedMessageServer(msg);
      processed.ProcessedSubject = 'Classic';
      processed.ProcessedBody = 'Body';
      processed.ProcessedHTMLBody = '';

      const log = await base.StartLog(processed, run, users.CallerUser);
      expect(log).toBeTruthy();
      expect(JSON.parse(String(log.CorrelationData))).toEqual({
        CampaignID: 'classic-camp-1',
        Arm: 'A',
      });
    });

    it('preserves CorrelationData and PayloadOverride when CommunicationEndpointID misses and falls back to Address', async () => {
      SeedEndpoint(db, 'fallback-corr@example.test');

      const res = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
          },
          Payload: { Subject: 'Hi', Body: 'Body' },
          Recipients: [
            {
              Endpoint: {
                CommunicationEndpointID: '99999999-9999-4999-8999-999999999999',
                Address: 'fallback-corr@example.test',
              },
              PayloadOverride: { Subject: 'Fallback Subject' },
              CorrelationData: { Arm: 'FallbackArm' },
            },
          ],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );
      expect(res.QueuedCount).toBe(1);
      const log = db.Rows(ENTITY.Logs)[0];
      expect(JSON.parse(String(log.CorrelationData))).toEqual({ Arm: 'FallbackArm' });
      expect(provider.Delivered[0].ProcessedSubject).toBe('Fallback Subject');
    });

    it('isolates per-recipient CorrelationData and PayloadOverride across multi-endpoint same-principal and mixed principal/ad-hoc batches', async () => {
      const epA = SeedEndpoint(db, 'multi-a@example.test');
      const epB = SeedEndpoint(db, 'multi-b@example.test');
      const epAdHoc = SeedEndpoint(db, 'adhoc-only@example.test');
      const sharedPrincipal = { EntityID: IDS.ContactsEntity, RecordID: 'contact-multi' };

      const res = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
          },
          Payload: { Subject: 'Default', Body: 'Body' },
          Recipients: [
            {
              Principal: sharedPrincipal,
              Endpoint: { CommunicationEndpointID: String(epA.ID) },
              PayloadOverride: { Subject: 'Subject A' },
              CorrelationData: { Slot: 'Principal-A' },
            },
            {
              Principal: sharedPrincipal,
              Endpoint: { Address: 'multi-b@example.test' },
              PayloadOverride: { Subject: 'Subject B' },
              CorrelationData: { Slot: 'Principal-B' },
            },
            {
              Endpoint: { CommunicationEndpointID: String(epAdHoc.ID) },
              PayloadOverride: { Subject: 'Subject AdHoc' },
              CorrelationData: { Slot: 'AdHoc' },
            },
          ],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );

      expect(res.QueuedCount).toBe(3);
      const logs = db.Rows(ENTITY.Logs);
      const logA = logs.find((l) => l.RecipientAddress === 'multi-a@example.test');
      const logB = logs.find((l) => l.RecipientAddress === 'multi-b@example.test');
      const logAdHoc = logs.find((l) => l.RecipientAddress === 'adhoc-only@example.test');

      expect(JSON.parse(String(logA?.CorrelationData))).toEqual({ Slot: 'Principal-A' });
      expect(JSON.parse(String(logB?.CorrelationData))).toEqual({ Slot: 'Principal-B' });
      expect(JSON.parse(String(logAdHoc?.CorrelationData))).toEqual({ Slot: 'AdHoc' });

      expect(provider.Delivered.find((m) => m.To === 'multi-a@example.test')?.ProcessedSubject).toBe('Subject A');
      expect(provider.Delivered.find((m) => m.To === 'multi-b@example.test')?.ProcessedSubject).toBe('Subject B');
      expect(provider.Delivered.find((m) => m.To === 'adhoc-only@example.test')?.ProcessedSubject).toBe('Subject AdHoc');
    });
  });

  describe('Bug 2: Portable UTC timestamp parameter replacing GETUTCDATE() in deferral sweep', () => {
    it('never emits GETUTCDATE() in deferral sweep SQL and passes a portable UTC timestamp parameter on SQL Server and PostgreSQL', async () => {
      for (const platformKey of ['sqlserver', 'postgresql'] as const) {
        const db = new FakeCommsDb();
        db.PlatformKey = platformKey;
        const provider = new FakeSendProvider();
        const service = new CommunicationSendService();
        const users = InstallCommsEngine(db);
        SeedSender(db);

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

        const claimCall = db.ExecuteSQLTrace.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        expect(claimCall, `Expected claimDueDeferredLogs call for ${platformKey}`).toBeDefined();
        expect(claimCall!.sql.toUpperCase()).not.toContain('GETUTCDATE');
        expect(claimCall!.sql.toUpperCase()).not.toContain('NOW()');
        expect(claimCall!.params.length).toBeGreaterThanOrEqual(2);
        const utcParam = claimCall!.params[1];
        const parsedMs = utcParam instanceof Date ? utcParam.getTime() : Date.parse(String(utcParam));
        expect(Number.isFinite(parsedMs)).toBe(true);
        if (platformKey === 'postgresql') {
          expect(claimCall!.sql).toContain('$2::timestamptz');
          expect(claimCall!.sql).toContain('FOR UPDATE SKIP LOCKED');
          expect(claimCall!.sql).toContain('target."Status" = \'Pending\'');
          expect(claimCall!.sql).toContain('RETURNING target."ID"');
        } else {
          expect(claimCall!.sql).toContain('WITH (UPDLOCK, READPAST)');
          expect(claimCall!.sql).toContain("WHERE target.Status = 'Pending'");
          expect(claimCall!.sql).toContain('CAST(@p1 AS DATETIMEOFFSET(7))');
        }
      }
    });

    it('uses the database clock in tryAtomicClaimLog stale-reclaim SQL on both SQL Server and PostgreSQL without GETUTCDATE()', async () => {
      for (const platformKey of ['sqlserver', 'postgresql'] as const) {
        const db = new FakeCommsDb();
        db.PlatformKey = platformKey;
        const provider = new FakeSendProvider();
        const service = new CommunicationSendService();
        const users = InstallCommsEngine(db);
        SeedSender(db);

        const run = SeedRun(db);
        const endpoint = SeedEndpoint(db, 'stale-claim@example.test');
        const staleLog = db.Seed(ENTITY.Logs, {
          CommunicationRunID: run.ID,
          CommunicationProviderID: IDS.Provider,
          CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
          CommunicationSenderID: IDS.Sender,
          CommunicationEndpointID: endpoint.ID,
          RecipientAddress: 'stale-claim@example.test',
          MessageClass: 'Operational',
          Direction: 'Sending',
          Status: 'In-Progress',
          ProviderMessageID: null,
          MessageDate: new Date(Date.now() - 30 * 60_000),
          __mj_UpdatedAt: new Date(Date.now() - 30 * 60_000),
          IsDryRun: false,
        });

        const sendRes = await service.Send(
          {
            Envelope: {
              SenderID: IDS.Sender,
              ProviderID: IDS.Provider,
              ChannelID: IDS.ChannelEmail,
              MessageClass: 'Operational',
              DeliveryGuarantee: 'At Least Once',
            },
            Payload: { Subject: 'Reclaimed', Body: 'Reclaimed body' },
            Recipients: [{ Endpoint: { CommunicationEndpointID: String(endpoint.ID) } }],
            CommunicationRunID: String(run.ID),
          },
          users.CallerUser,
          () => provider.AsProvider(),
        );
        expect(sendRes.Success).toBe(true);
        expect(sendRes.QueuedCount).toBe(1);

        const claimCall = db.ExecuteSQLTrace.find((c) => c.description === 'CommunicationSendService.tryAtomicClaimLog');
        expect(claimCall).toBeDefined();
        expect(claimCall!.sql.toUpperCase()).not.toContain('GETUTCDATE');
        if (platformKey === 'postgresql') {
          expect(claimCall!.sql).toContain('CURRENT_TIMESTAMP');
          expect(claimCall!.sql).toContain("CURRENT_TIMESTAMP - ($3 * INTERVAL '1 minute')");
          expect(claimCall!.sql).toContain('RETURNING "ID"');
        } else {
          expect(claimCall!.sql).toContain('SYSDATETIMEOFFSET()');
          expect(claimCall!.sql).toContain('DATEADD(MINUTE, -@p2, SYSDATETIMEOFFSET())');
          expect(claimCall!.sql).toContain('OUTPUT INSERTED.ID INTO @Claimed');
        }
        expect(claimCall!.params).toEqual([String(staleLog.ID), 1, 15]);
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
      const engine = CommunicationEngine.Instance;

      expect(typeof engine.InitiateDoubleOptIn).toBe('function');

      const res = await engine.InitiateDoubleOptIn(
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

    it('leaves existing Single or Double Opted In unchanged and enforces recency unless Force is true', async () => {
      const engine = CommunicationEngine.Instance;
      const t1 = new Date('2026-10-01T00:00:00Z');
      const t2 = new Date('2026-11-01T00:00:00Z');
      const t3 = new Date('2026-12-01T00:00:00Z');

      // 1. Existing Single Opted In MUST NOT be downgraded to Pending unless Force is true
      const singleOptIn = await engine.RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-single-opted-in' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          OptInMethod: 'Single',
          ConsentAt: t1,
        },
        users.CallerUser,
      );
      expect(singleOptIn.Success).toBe(true);

      const noDowngrade = await engine.InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-single-opted-in' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: t2,
        },
        users.CallerUser,
      );
      expect(noDowngrade.Success).toBe(true);
      expect(noDowngrade.State).toBe('Opted In');
      expect(noDowngrade.AlreadyConfirmed).toBe(true);
      expect(noDowngrade.AuditLogID).toBeUndefined();

      const prefSingle = db
        .Rows(ENTITY.PrincipalPreferences)
        .find((r) => r.RecordID === 'contact-single-opted-in');
      expect(prefSingle?.State).toBe('Opted In');
      expect(prefSingle?.OptInMethod).toBe('Single');

      // With Force: true, re-initiation is explicitly allowed
      const forced = await engine.InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-single-opted-in' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: t3,
          Force: true,
        },
        users.CallerUser,
      );
      expect(forced.Success).toBe(true);
      expect(forced.State).toBe('Pending');
      expect(forced.ConfirmationToken).toMatch(UUID_V4_REGEX);

      // 2. Stale InitiateDoubleOptIn MUST NOT overwrite a strictly newer Opted Out unless Force is true
      await engine.RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-newer-optout' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentAt: t2,
        },
        users.CallerUser,
      );

      const staleDoi = await engine.InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-newer-optout' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: t1,
        },
        users.CallerUser,
      );
      expect(staleDoi.Success).toBe(true);
      expect(staleDoi.SkippedAsStale).toBe(true);
      expect(staleDoi.State).toBe('Opted Out');
      expect(staleDoi.AuditLogID).toBeUndefined();

      const prefOptOut = db
        .Rows(ENTITY.PrincipalPreferences)
        .find((r) => r.RecordID === 'contact-newer-optout');
      expect(prefOptOut?.State).toBe('Opted Out');

      // Newer InitiateDoubleOptIn (t3 > t2) succeeds cleanly
      const newerDoi = await engine.InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'contact-newer-optout' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: t3,
        },
        users.CallerUser,
      );
      expect(newerDoi.Success).toBe(true);
      expect(newerDoi.SkippedAsStale).toBeUndefined();
      expect(newerDoi.State).toBe('Pending');
      expect(newerDoi.ConfirmationToken).toMatch(UUID_V4_REGEX);
    });
  });
});
