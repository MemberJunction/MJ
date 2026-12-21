/**
 * Unit tests for BulkImportConsent, RecordPublicConsent, and AI Agent Endpoint
 * (EndpointKind = 'Agent') opt-out/suppression inheritance & dual-format payload dispatch (REQ-2.2.4).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeCommsDb } from './helpers/FakeCommsDb';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  MarketingCompliance,
  PrincipalDriverState,
  SeedEndpoint,
  SeedPrincipal,
  SeedSender,
  SeedSuppression,
  type InstalledEngine,
} from './helpers/CommsDispatchHarness';
import { CommunicationEngine } from '../Engine';
import { CommunicationSendService } from '../CommunicationSendService';
import { CommsActivityWorker } from '../CommsActivityWorker';
import { ComputeEndpointHash, NormalizeEndpointAddress } from '../DefaultCommunicationPrincipal';
import { BulkImportConsent, InitiateDoubleOptIn, RecordPublicConsent, SyncExternalConsent } from '../ConsentService';

describe('BulkImportConsent, RecordPublicConsent & Agent Endpoints (REQ-2.2.4)', () => {
  let db: FakeCommsDb;
  let users: InstalledEngine;
  let provider: FakeSendProvider;
  let sendService: CommunicationSendService;

  beforeEach(() => {
    db = new FakeCommsDb();
    users = InstallCommsEngine(db);
    provider = new FakeSendProvider();
    sendService = new CommunicationSendService();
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

  describe('BulkImportConsent', () => {
    it('ingests out-of-order historical consent in chronological ConsentAt order into CommunicationConsentAuditLog', async () => {
      const t1 = new Date('2025-01-10T09:00:00Z');
      const t2 = new Date('2025-06-15T14:30:00Z');
      const t3 = new Date('2026-02-20T18:00:00Z');

      // Supply intentionally out-of-order timestamps: t3, t1, t2
      const result = await BulkImportConsent(
        {
          Items: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'hist-1' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted In',
              ConsentAt: t3,
              OptInMethod: 'Double',
              ConfirmedAt: t3,
              ConsentSource: 'Import',
              ConsentText: 'Re-subscribed in 2026',
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'hist-1' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted In',
              ConsentAt: t1,
              OptInMethod: 'Single',
              ConsentSource: 'Import',
              ConsentText: 'Initial signup in 2025',
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'hist-1' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted Out',
              ConsentAt: t2,
              ConsentSource: 'Import',
            },
          ],
        },
        users.CallerUser,
      );

      expect(result.Success).toBe(true);
      expect(result.TotalProcessed).toBe(3);
      expect(result.ImportedCount).toBe(3);
      expect(result.AuditEntriesCreated).toBe(3);
      expect(result.SkippedStaleCount).toBe(0);

      // Final live state reflects the latest chronological entry (t3: Opted In / Double)
      const prefs = db.Rows(ENTITY.PrincipalPreferences);
      expect(prefs).toHaveLength(1);
      expect(prefs[0].State).toBe('Opted In');
      expect(prefs[0].OptInMethod).toBe('Double');
      expect((prefs[0].ConsentAt as Date).toISOString()).toBe(t3.toISOString());

      // CommunicationConsentAuditLog rows were written in exact chronological order t1 -> t2 -> t3
      const audits = db.Rows('MJ: Communication Consent Audit Logs');
      expect(audits).toHaveLength(3);
      expect(audits.map((a) => (a.ChangedAt as Date).toISOString())).toEqual([
        t1.toISOString(),
        t2.toISOString(),
        t3.toISOString(),
      ]);
      expect(audits.map((a) => a.Action)).toEqual(['Created', 'Updated', 'Updated']);
    });

    it('enforces recency so an older historical import never overwrites a newer live consent choice', async () => {
      const liveTime = new Date('2026-10-01T00:00:00Z');
      const oldTime = new Date('2024-05-01T00:00:00Z');

      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'hist-2' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentAt: liveTime,
          ConsentSource: 'Preference Center',
        },
        users.CallerUser,
      );

      const res = await CommunicationEngine.Instance.BulkImportConsent(
        {
          Items: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'hist-2' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted In',
              ConsentAt: oldTime,
              ConsentSource: 'Import',
            },
          ],
        },
        users.CallerUser,
      );

      expect(res.Success).toBe(true);
      expect(res.ImportedCount).toBe(0);
      expect(res.SkippedStaleCount).toBe(1);
      expect(res.AuditEntriesCreated).toBe(1);

      // Live state remains Opted Out from liveTime!
      const prefs = db.Rows(ENTITY.PrincipalPreferences);
      expect(prefs).toHaveLength(1);
      expect(prefs[0].State).toBe('Opted Out');
      expect((prefs[0].ConsentAt as Date).toISOString()).toBe(liveTime.toISOString());
    });
  });

  describe('RecordPublicConsent', () => {
    it('records public opt-in and subsequent opt-out cleanly with audit trail', async () => {
      const optInTime = new Date('2026-11-01T10:00:00Z');
      const optOutTime = new Date('2026-11-05T10:00:00Z');

      const optIn = await CommunicationEngine.Instance.RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          ConsentSource: 'Signup Form',
          ConsentText: 'Subscribe me to product updates',
          ConsentAt: optInTime,
          IPAddress: '198.51.100.5',
          UserAgent: 'Mozilla/5.0',
        },
        users.CallerUser,
      );
      expect(optIn.Success).toBe(true);
      expect(optIn.State).toBe('Opted In');
      expect(optIn.AuditLogID).toBeTruthy();

      const optOut = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentSource: 'Preference Center',
          ConsentAt: optOutTime,
          IPAddress: '198.51.100.5',
        },
        users.CallerUser,
      );
      expect(optOut.Success).toBe(true);
      expect(optOut.State).toBe('Opted Out');

      const prefs = db.Rows(ENTITY.PrincipalPreferences);
      expect(prefs).toHaveLength(1);
      expect(prefs[0].State).toBe('Opted Out');

      const audits = db.Rows('MJ: Communication Consent Audit Logs');
      expect(audits).toHaveLength(2);
      expect(audits.map((a) => a.Action)).toEqual(['Created', 'Updated']);
    });

    it('delegates to InitiateDoubleOptIn when RequireDoubleOptIn is true on Opted In', async () => {
      const res = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-doi' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          RequireDoubleOptIn: true,
          ConfirmationBaseURL: 'https://public.example.test',
        },
        users.CallerUser,
      );

      expect(res.Success).toBe(true);
      expect(res.State).toBe('Pending');
      expect(res.ConfirmationToken).toBeTruthy();
      expect(res.ConfirmationURL).toBe(`https://public.example.test/comms/confirm/${res.ConfirmationToken}`);
    });

    it('rejects invalid ConsentAt before any write and rolls back preference if audit persistence fails', async () => {
      const badDate = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-bad-date' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          ConsentAt: new Date('invalid-date'),
        },
        users.CallerUser,
      );
      expect(badDate.Success).toBe(false);
      expect(badDate.ErrorMessage).toMatch(/Invalid ConsentAt/i);
      expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(0);

      db.FailSave('MJ: Communication Consent Audit Logs', { Times: 1, Message: 'Audit write failed' });
      const auditFail = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-audit-fail' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          ConsentAt: new Date('2026-12-01T00:00:00Z'),
        },
        users.CallerUser,
      );
      expect(auditFail.Success).toBe(false);
      expect(db.Rows(ENTITY.PrincipalPreferences)).toHaveLength(0);
    });

    it('always honors public Opted Out even when an existing preference has a newer ConsentAt while still skipping stale Opted In', async () => {
      const futureOptIn = new Date('2026-12-20T12:00:00Z');
      const earlierOptOut = new Date('2026-12-20T11:55:00Z');
      const staleOptIn = new Date('2026-12-20T11:50:00Z');

      const first = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-skew' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          ConsentAt: futureOptIn,
        },
        users.CallerUser,
      );
      expect(first.Success).toBe(true);

      // A stale Opted In is skipped as stale
      const staleIn = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-skew' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          ConsentAt: staleOptIn,
        },
        users.CallerUser,
      );
      expect(staleIn.Success).toBe(true);
      expect(staleIn.SkippedAsStale).toBe(true);

      // A public Opted Out is NEVER silently dropped even if ConsentAt is slightly earlier than existing ConsentAt
      const optOut = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-skew' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
          ConsentAt: earlierOptOut,
          ConsentSource: 'Preference Center',
        },
        users.CallerUser,
      );
      expect(optOut.Success).toBe(true);
      expect(optOut.SkippedAsStale).toBeUndefined();
      expect(optOut.State).toBe('Opted Out');
      expect(optOut.AuditLogID).toBeTruthy();

      const prefs = db.Rows(ENTITY.PrincipalPreferences);
      expect(prefs).toHaveLength(1);
      expect(prefs[0].State).toBe('Opted Out');
    });

    it('clears stale ConfirmationToken when transitioning a Pending preference to Opted In via RecordPublicConsent or non-Pending via BulkImportConsent', async () => {
      const t1 = new Date('2026-11-01T10:00:00Z');
      const t2 = new Date('2026-11-02T10:00:00Z');

      // 1. Pending -> Opted In via RecordPublicConsent clears ConfirmationToken
      const pendingPub = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-clear-token' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          RequireDoubleOptIn: true,
          ConsentAt: t1,
        },
        users.CallerUser,
      );
      expect(pendingPub.State).toBe('Pending');
      expect(pendingPub.ConfirmationToken).toBeTruthy();

      const optedInPub = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pub-clear-token' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          ConsentAt: t2,
        },
        users.CallerUser,
      );
      expect(optedInPub.Success).toBe(true);
      expect(optedInPub.State).toBe('Opted In');
      const pubRow = db
        .Rows(ENTITY.PrincipalPreferences)
        .find((r) => r.RecordID === 'pub-clear-token');
      expect(pubRow?.ConfirmationToken).toBeNull();

      // 2. Pending -> Opted In / Opted Out via BulkImportConsent clears ConfirmationToken
      const pendingBulkIn = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'bulk-clear-in' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          RequireDoubleOptIn: true,
          ConsentAt: t1,
        },
        users.CallerUser,
      );
      expect(pendingBulkIn.ConfirmationToken).toBeTruthy();

      const pendingBulkOut = await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'bulk-clear-out' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          RequireDoubleOptIn: true,
          ConsentAt: t1,
        },
        users.CallerUser,
      );
      expect(pendingBulkOut.ConfirmationToken).toBeTruthy();

      const bulkRes = await BulkImportConsent(
        {
          Items: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'bulk-clear-in' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted In',
              ConsentAt: t2,
              ConfirmedAt: t2,
              OptInMethod: 'Double',
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'bulk-clear-out' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted Out',
              ConsentAt: t2,
            },
          ],
        },
        users.CallerUser,
      );
      expect(bulkRes.Success).toBe(true);

      const bulkInRow = db
        .Rows(ENTITY.PrincipalPreferences)
        .find((r) => r.RecordID === 'bulk-clear-in');
      const bulkOutRow = db
        .Rows(ENTITY.PrincipalPreferences)
        .find((r) => r.RecordID === 'bulk-clear-out');
      expect(bulkInRow?.State).toBe('Opted In');
      expect(bulkInRow?.ConfirmationToken).toBeNull();
      expect(bulkOutRow?.State).toBe('Opted Out');
      expect(bulkOutRow?.ConfirmationToken).toBeNull();
    });
  });

  describe("Agent Endpoints (EndpointKind = 'Agent') opt-out inheritance & dual-format dispatch", () => {
    it("blocks an EndpointKind = 'Agent' endpoint when its OwnerPrincipal has opted out of the preference", async () => {
      // Owner human opted out of Newsletter
      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-human-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
        },
        users.CallerUser,
      );

      const agentEp = SeedEndpoint(db, 'assistant@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'Email',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-human-1',
        AgentMetadataJSON: JSON.stringify({
          AgentCardURL: 'https://agent.example.test/.well-known/agent.json',
          PreferDualFormat: true,
        }),
      });

      const eligibility = await sendService.EvaluateEligibility(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(agentEp.ID) } }],
        },
        users.CallerUser,
      );

      expect(eligibility.Sendable).toHaveLength(0);
      expect(eligibility.Blocked).toHaveLength(1);
      expect(eligibility.Blocked[0].Reason).toBe('OptedOut');
      expect(eligibility.Blocked[0].Detail).toContain('owner principal');
    });

    it("blocks an EndpointKind = 'Agent' endpoint when its OwnerPrincipal has an active suppression", async () => {
      SeedSuppression(db, {
        CommunicationEndpointID: null,
        EntityID: IDS.ContactsEntity,
        RecordID: 'owner-suppressed-2',
        CommunicationSenderID: IDS.Sender,
        Reason: 'Admin Block',
        Source: 'Admin',
        Status: 'Active',
      });

      const agentEp = SeedEndpoint(db, 'bot2@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-suppressed-2',
      });

      const eligibility = await sendService.EvaluateEligibility(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(agentEp.ID) } }],
        },
        users.CallerUser,
      );

      expect(eligibility.Sendable).toHaveLength(0);
      expect(eligibility.Blocked).toHaveLength(1);
      expect(eligibility.Blocked[0].Reason).toBe('Admin Block');
    });

    it("dispatches dual-format human HTML + structured JSON-LD agent payload and headers for EndpointKind = 'Agent'", async () => {
      // Owner human is opted in
      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-opted-in' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
        },
        users.CallerUser,
      );

      const agentEp = SeedEndpoint(db, 'concierge@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-opted-in',
        AgentMetadataJSON: JSON.stringify({
          AgentCardURL: 'https://agent.example.test/.well-known/agent.json',
          SupportedSchemas: ['https://example.test/schemas/offer/v1'],
          PreferDualFormat: true,
        }),
      });

      const sendResult = await sendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
            CorrelationData: { CampaignID: 'camp-agent-1' },
          },
          Payload: {
            Subject: 'New Renewal Offer',
            Body: 'Human plain text summary.',
            HTMLBody: '<html><body><p>Human HTML offer</p></body></html>',
            AgentPayload: {
              Action: 'evaluate-renewal-offer',
              Data: { OfferCode: 'RENEW2026', DiscountPct: 15 },
            },
          },
          Recipients: [
            {
              Endpoint: { CommunicationEndpointID: String(agentEp.ID) },
              CorrelationData: { Arm: 'AgentDualFormat' },
            },
          ],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );

      expect(sendResult.Success).toBe(true);
      expect(sendResult.QueuedCount).toBe(1);
      expect(provider.Delivered).toHaveLength(1);

      const delivered = provider.Delivered[0];
      expect(delivered.Headers?.['X-MJ-Endpoint-Kind']).toBe('Agent');
      expect(delivered.Headers?.['X-MJ-Agent-Protocol']).toBe('A2A');
      expect(delivered.Headers?.['X-MJ-Agent-Schema']).toBe('https://example.test/schemas/offer/v1');

      // Dual-format: human HTML preserved AND structured JSON-LD embedded
      expect(delivered.ProcessedHTMLBody).toContain('<p>Human HTML offer</p>');
      expect(delivered.ProcessedHTMLBody).toContain('application/ld+json');
      expect(delivered.ProcessedHTMLBody).toContain('data-mj-agent-payload="true"');
      expect(delivered.ProcessedHTMLBody).toContain('"action":"evaluate-renewal-offer"');
      expect(delivered.ProcessedHTMLBody).toContain('"OfferCode":"RENEW2026"');

      // Structured agent envelope attached on ContextData for direct A2A/MCP/Webhook providers
      const ctxData = delivered.ContextData as {
        AgentEndpoint?: { EndpointKind: string; AgentProtocol: string };
        AgentPayload?: { action: string; data: { OfferCode: string }; agentCardUrl: string; correlationData?: Record<string, string | number | boolean | null> };
      };
      expect(ctxData?.AgentEndpoint?.EndpointKind).toBe('Agent');
      expect(ctxData?.AgentPayload?.action).toBe('evaluate-renewal-offer');
      expect(ctxData?.AgentPayload?.data?.OfferCode).toBe('RENEW2026');
      expect(ctxData?.AgentPayload?.agentCardUrl).toBe('https://agent.example.test/.well-known/agent.json');
      // Internal Envelope/Recipient CorrelationData MUST NOT leak into the outbound agent envelope
      expect(ctxData?.AgentPayload?.correlationData).toBeUndefined();
      expect(delivered.ProcessedHTMLBody).not.toContain('camp-agent-1');
      expect(delivered.ProcessedHTMLBody).not.toContain('AgentDualFormat');
    });

    it('includes explicit AgentPayload.CorrelationData when opted in and sanitizes X-MJ-Agent-Schema and X-MJ-Agent-Protocol headers against CR/LF and overlong values', async () => {
      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-sanitize' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
        },
        users.CallerUser,
      );

      const agentEp = SeedEndpoint(db, 'sanitize@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-sanitize',
        AgentMetadataJSON: JSON.stringify({
          SupportedSchemas: ['https://evil.example\r\nBcc: leak@evil.example'],
          PreferDualFormat: true,
        }),
      });

      const sendResult = await sendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
            CorrelationData: { InternalSecretCampaign: 'internal-only-123' },
          },
          Payload: {
            Subject: 'Header Safety',
            Body: 'Human text',
            HTMLBody: '<html><body><p>Hello</p></body></html>',
            AgentPayload: {
              Protocol: 'A2A\r\nX-Injected: bad' as never,
              Schema: `https://too-long.example/${'a'.repeat(300)}`,
              Action: 'safe-action',
              Data: { Safe: true },
              CorrelationData: { PublicCorrelationId: 'ext-corr-42' },
            },
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(agentEp.ID) } }],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );

      expect(sendResult.Success).toBe(true);
      const delivered = provider.Delivered[0];
      expect(delivered.Headers?.['X-MJ-Agent-Protocol']).toBe('Email');
      expect(delivered.Headers?.['X-MJ-Agent-Schema']).toBe('https://memberjunction.org/schemas/agent-message/v1');
      expect(delivered.ProcessedHTMLBody).toContain('ext-corr-42');
      expect(delivered.ProcessedHTMLBody).not.toContain('internal-only-123');
    });

    it('preserves required compliance footer and embeds unsubscribe URL + postal address in Agent standalone mode (PreferDualFormat = false)', async () => {
      const complianceDb = new FakeCommsDb();
      const complianceUsers = InstallCommsEngine(complianceDb, { Compliance: MarketingCompliance() });
      const complianceProvider = new FakeSendProvider();
      const complianceSendService = new CommunicationSendService();
      complianceSendService.Configure({
        BaseTrackingURL: 'https://app.example.test',
        TrackingHMACSecret: 'agent-standalone-footer-secret',
      });
      SeedSender(complianceDb, { PostalAddress: '42 Agent Way, Austin TX 78701' });
      complianceDb.Seed(ENTITY.Preferences, {
        ID: IDS.Preference,
        Name: 'Newsletter',
        Status: 'Active',
        MessageClass: 'Marketing',
        DefaultState: 'Opted Out',
        CommunicationSenderID: null,
      });

      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-standalone-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          Provider: complianceUsers.Provider,
        },
        complianceUsers.CallerUser,
      );

      const agentEp = SeedEndpoint(complianceDb, 'standalone@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-standalone-1',
        AgentMetadataJSON: JSON.stringify({
          AgentCardURL: 'https://agent.example.test/.well-known/agent.json',
          SupportedSchemas: ['https://example.test/schemas/offer/v1'],
          PreferDualFormat: false,
        }),
      });

      const sendResult = await complianceSendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
          },
          Payload: {
            Subject: 'Standalone Agent Offer',
            Body: 'Plain text agent notification.',
            AgentPayload: {
              Action: 'sync-offer',
              Data: { OfferId: 'OFF-99' },
            },
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(agentEp.ID) } }],
        },
        complianceUsers.CallerUser,
        () => complianceProvider.AsProvider(),
      );

      expect(sendResult.Success).toBe(true);
      expect(sendResult.QueuedCount).toBe(1);
      expect(sendResult.BlockedCount).toBe(0);
      expect(complianceProvider.Delivered).toHaveLength(1);

      const delivered = complianceProvider.Delivered[0];
      const log = complianceDb.Rows(ENTITY.Logs)[0];
      const expectedUnsubUrl = `https://app.example.test/comms/unsubscribe/${String(log.UnsubscribeToken)}`;

      // Compliance footer preserved verbatim in plain-text body after JSON envelope
      expect(delivered.ProcessedBody).toContain('42 Agent Way, Austin TX 78701');
      expect(delivered.ProcessedBody).toContain(`Unsubscribe: ${expectedUnsubUrl}`);
      expect(delivered.ProcessedBody).toContain('"action":"sync-offer"');

      // Structured envelope also includes compliance metadata (unsubscribeUrl + senderPostalAddress)
      const ctxData = delivered.ContextData as {
        AgentPayload?: {
          compliance?: { unsubscribeUrl?: string; senderPostalAddress?: string };
        };
      };
      expect(ctxData?.AgentPayload?.compliance).toEqual({
        unsubscribeUrl: expectedUnsubUrl,
        senderPostalAddress: '42 Agent Way, Austin TX 78701',
      });
    });

    it('emits standalone structured JSON when PreferDualFormat is false even if Payload has HTMLBody, and embeds structured JSON on plain-text PreferDualFormat=true sends', async () => {
      const matrixDb = new FakeCommsDb();
      const matrixUsers = InstallCommsEngine(matrixDb, { Compliance: MarketingCompliance() });
      const matrixProvider = new FakeSendProvider();
      const matrixSendService = new CommunicationSendService();
      matrixSendService.Configure({
        BaseTrackingURL: 'https://app.example.test',
        TrackingHMACSecret: 'agent-format-matrix-secret',
      });
      SeedSender(matrixDb, { PostalAddress: '42 Agent Way, Austin TX 78701' });
      matrixDb.Seed(ENTITY.Preferences, {
        ID: IDS.Preference,
        Name: 'Newsletter',
        Status: 'Active',
        MessageClass: 'Marketing',
        DefaultState: 'Opted Out',
        CommunicationSenderID: null,
      });
      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-matrix-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          Provider: matrixUsers.Provider,
        },
        matrixUsers.CallerUser,
      );

      const standaloneEp = SeedEndpoint(matrixDb, 'standalone-html@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-matrix-1',
        AgentMetadataJSON: JSON.stringify({ PreferDualFormat: false }),
      });
      const textDualEp = SeedEndpoint(matrixDb, 'text-dual@agent.example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'Email',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-matrix-1',
        AgentMetadataJSON: JSON.stringify({ PreferDualFormat: true }),
      });

      const standaloneRes = await matrixSendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
          },
          Payload: {
            Subject: 'Shared Campaign Payload',
            Body: 'Human fallback text',
            HTMLBody: '<html><body><p>Human HTML campaign</p></body></html>',
            AgentPayload: { Action: 'sync-offer', Data: { OfferCode: 'STANDALONE-WITH-HTML' } },
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(standaloneEp.ID) } }],
        },
        matrixUsers.CallerUser,
        () => matrixProvider.AsProvider(),
      );
      expect(standaloneRes.QueuedCount).toBe(1);
      expect(matrixProvider.Delivered[0].ProcessedHTMLBody).toBe('');
      expect(matrixProvider.Delivered[0].ProcessedBody).toContain('"OfferCode":"STANDALONE-WITH-HTML"');
      expect(matrixProvider.Delivered[0].ProcessedBody).toContain('42 Agent Way, Austin TX 78701');
      // Footer text must not be duplicated inside structuredEnvelope.text
      const standaloneCtx = matrixProvider.Delivered[0].ContextData as {
        AgentPayload?: { text?: string };
      };
      expect(standaloneCtx?.AgentPayload?.text).toBe('Human fallback text');

      const textDualRes = await matrixSendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
          },
          Payload: {
            Subject: 'Plain Text Campaign',
            Body: 'Human plain text summary',
            AgentPayload: { Action: 'notify-text', Data: { OfferCode: 'PLAIN-TEXT-DUAL' } },
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(textDualEp.ID) } }],
        },
        matrixUsers.CallerUser,
        () => matrixProvider.AsProvider(),
      );
      expect(textDualRes.QueuedCount).toBe(1);
      expect(matrixProvider.Delivered[1].ProcessedHTMLBody).toBe('');
      expect(matrixProvider.Delivered[1].ProcessedBody).toContain('Human plain text summary');
      expect(matrixProvider.Delivered[1].ProcessedBody).toContain('"OfferCode":"PLAIN-TEXT-DUAL"');
      expect(matrixProvider.Delivered[1].ProcessedBody).toContain('42 Agent Way, Austin TX 78701');
      const textDualCtx = matrixProvider.Delivered[1].ContextData as {
        AgentPayload?: { text?: string };
      };
      expect(textDualCtx?.AgentPayload?.text).toBe('Human plain text summary');
    });
  });

  describe('CK_CommunicationPrincipalPreference_Pending invariant in SyncExternalConsent & BulkImportConsent', () => {
    it('enforces OptInMethod=Double and ConfirmedAt=null whenever State is Pending', async () => {
      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pending-sync-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
          OptInMethod: 'Single',
          ConsentAt: new Date('2026-11-01T00:00:00Z'),
        },
        users.CallerUser,
      );

      const syncRes = await SyncExternalConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pending-sync-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Pending',
          ConsentAt: new Date('2026-11-02T00:00:00Z'),
          Source: 'Signup Form',
          OriginBridgeKey: 'crm-bridge',
        },
        users.CallerUser,
      );
      expect(syncRes.Success).toBe(true);
      const syncedRow = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === 'pending-sync-1');
      expect(syncedRow?.State).toBe('Pending');
      expect(syncedRow?.OptInMethod).toBe('Double');
      expect(syncedRow?.ConfirmedAt).toBeNull();

      const bulkRes = await BulkImportConsent(
        {
          Items: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pending-bulk-1' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Pending',
              ConsentAt: new Date('2026-11-03T00:00:00Z'),
            },
          ],
        },
        users.CallerUser,
      );
      expect(bulkRes.Success).toBe(true);
      const bulkRow = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === 'pending-bulk-1');
      expect(bulkRow?.State).toBe('Pending');
      expect(bulkRow?.OptInMethod).toBe('Double');
      expect(bulkRow?.ConfirmedAt).toBeNull();
    });

    it('rejects explicit OptInMethod=Single on Pending in SyncExternalConsent & BulkImportConsent, forces ConfirmedAt=null on Pending, and rejects invalid ConfirmedAt/ExpiresAt strings in BulkImportConsent', async () => {
      const badSync = await SyncExternalConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pending-bad-sync' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Pending',
          OptInMethod: 'Single',
          ConsentAt: new Date('2026-11-04T00:00:00Z'),
          Source: 'Signup Form',
          OriginBridgeKey: 'crm-bridge',
        },
        users.CallerUser,
      );
      expect(badSync.Success).toBe(false);
      expect(badSync.Applied).toBe(false);
      expect(badSync.ErrorMessage).toMatch(/Pending.*Double/i);

      const badBulk = await BulkImportConsent(
        {
          Items: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pending-bad-single' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Pending',
              OptInMethod: 'Single',
              ConsentAt: new Date('2026-11-04T00:00:00Z'),
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'bad-confirmed-date' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted In',
              ConsentAt: new Date('2026-11-04T00:00:00Z'),
              ConfirmedAt: 'not-a-valid-date',
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'bad-expires-date' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Opted In',
              ConsentAt: new Date('2026-11-04T00:00:00Z'),
              ExpiresAt: 'also-invalid',
            },
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'pending-with-confirmed-cleared' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Pending',
              ConsentAt: new Date('2026-11-04T00:00:00Z'),
              ConfirmedAt: new Date('2026-11-04T00:00:00Z'),
            },
          ],
        },
        users.CallerUser,
      );
      expect(badBulk.Success).toBe(false);
      expect(badBulk.ErrorCount).toBe(3);
      expect(badBulk.ImportedCount).toBe(1);
      expect(badBulk.Errors.map((e) => e.Index)).toEqual([0, 1, 2]);
      const clearedRow = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === 'pending-with-confirmed-cleared');
      expect(clearedRow?.State).toBe('Pending');
      expect(clearedRow?.OptInMethod).toBe('Double');
      expect(clearedRow?.ConfirmedAt).toBeNull();
    });

    it('clears an existing ConfirmationToken when SyncExternalConsent or BulkImportConsent transitions a previously token-bearing row back to Pending', async () => {
      // 1. Initiate DOI and simulate POST /comms/confirm/:token (Opted In while retaining ConfirmationToken)
      const doi1 = await InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-token-replay-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: new Date('2026-10-01T00:00:00Z'),
        },
        users.CallerUser,
      );
      expect(doi1.ConfirmationToken).toBeTruthy();
      const stored1 = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === 'rec-token-replay-1')!;
      const entity1 = await db.Provider.GetEntityObject('MJ: Communication Principal Preferences', users.CallerUser);
      Object.assign(entity1, stored1, { State: 'Opted In', ConfirmedAt: new Date('2026-10-01T01:00:00Z') });
      await entity1.Save();

      // 2. External system resets the principal to Pending -> old ConfirmationToken MUST NOT remain active
      const syncPending = await SyncExternalConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-token-replay-1' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Pending',
          ConsentAt: new Date('2026-12-01T00:00:00Z'),
          Source: 'Signup Form',
          OriginBridgeKey: 'crm-bridge',
        },
        users.CallerUser,
      );
      expect(syncPending.Success).toBe(true);
      const afterSync = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === 'rec-token-replay-1');
      expect(afterSync?.State).toBe('Pending');
      expect(afterSync?.ConfirmationToken).toBeNull();

      // 3. Same invariant for BulkImportConsent transitioning an existing token-bearing row to Pending
      const doi2 = await InitiateDoubleOptIn(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-token-replay-2' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          ConsentAt: new Date('2026-10-01T00:00:00Z'),
        },
        users.CallerUser,
      );
      expect(doi2.ConfirmationToken).toBeTruthy();
      const bulkPending = await BulkImportConsent(
        {
          Items: [
            {
              Principal: { EntityID: IDS.ContactsEntity, RecordID: 'rec-token-replay-2' },
              PreferenceID: IDS.Preference,
              SenderID: IDS.Sender,
              State: 'Pending',
              ConsentAt: new Date('2026-12-02T00:00:00Z'),
            },
          ],
        },
        users.CallerUser,
      );
      expect(bulkPending.Success).toBe(true);
      const afterBulk = db.Rows(ENTITY.PrincipalPreferences).find((r) => r.RecordID === 'rec-token-replay-2');
      expect(afterBulk?.State).toBe('Pending');
      expect(afterBulk?.ConfirmationToken).toBeNull();
    });
  });

  describe('Deferred scheduled dispatch to URL-addressed AI Agent endpoints', () => {
    it('preserves CommunicationEndpointID during ProcessDueScheduledLogs so non-email Agent URL endpoints resolve and dispatch', async () => {
      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-deferred-agent' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
        },
        users.CallerUser,
      );

      const agentEp = SeedEndpoint(db, 'https://agent.example.test/mcp', {
        Domain: 'agent.example.test',
        EndpointKind: 'Agent',
        AgentProtocol: 'MCP',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-deferred-agent',
        AgentMetadataJSON: JSON.stringify({ PreferDualFormat: false }),
      });

      const future = new Date(Date.now() + 300_000);
      const deferred = await sendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
            ScheduledAt: future,
          },
          Payload: {
            Subject: 'Scheduled Agent Task',
            Body: 'Human fallback',
            AgentPayload: { Action: 'run-audit', Data: { JobID: 'job-77' } },
          },
          Recipients: [{ Endpoint: { CommunicationEndpointID: String(agentEp.ID) } }],
        },
        users.CallerUser,
        () => provider.AsProvider(),
      );
      expect(deferred.Success).toBe(true);
      expect(deferred.DeferredCount).toBe(1);

      const sweep = await sendService.ProcessDueScheduledLogs(
        users.CallerUser,
        () => provider.AsProvider(),
        25,
        new Date(future.getTime() + 1_000),
      );
      expect(sweep.Processed).toBe(1);
      expect(sweep.Sent).toBe(1);
      expect(sweep.Failed).toBe(0);
      expect(provider.Delivered).toHaveLength(1);
      expect(provider.Delivered[0].Headers?.['X-MJ-Endpoint-Kind']).toBe('Agent');
      expect(provider.Delivered[0].Headers?.['X-MJ-Agent-Protocol']).toBe('MCP');
      expect(provider.Delivered[0].ProcessedBody).toContain('"JobID":"job-77"');
    });

    it('falls back to Address resolution when CommunicationEndpointID does not match an existing endpoint row', async () => {
      const seededEp = SeedEndpoint(db, 'fallback-user@example.test');
      const eligibility = await sendService.EvaluateEligibility(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Transactional',
          },
          Recipients: [
            {
              Endpoint: {
                CommunicationEndpointID: '99999999-9999-4999-8999-999999999999',
                Address: 'fallback-user@example.test',
              },
            },
          ],
        },
        users.CallerUser,
      );
      expect(eligibility.Blocked).toHaveLength(0);
      expect(eligibility.Sendable).toHaveLength(1);
      expect(eligibility.Sendable[0].Endpoint.CommunicationEndpointID).toBe(String(seededEp.ID));
      expect(eligibility.Sendable[0].Endpoint.NormalizedValue).toBe('fallback-user@example.test');
    });
  });

  describe('Agent Endpoint principal resolution without optional EndpointEntity', () => {
    it('inherits OwnerPrincipal opt-out and dispatches dual-format Agent payload when ResolveEndpoints omits EndpointEntity', async () => {
      PrincipalDriverState.Reset();
      const localDb = new FakeCommsDb();
      const localProvider = new FakeSendProvider();
      const service = new CommunicationSendService();
      const localUsers = InstallCommsEngine(localDb);
      SeedSender(localDb);
      localDb.Seed(ENTITY.Preferences, {
        ID: IDS.Preference,
        Name: 'Newsletter',
        Status: 'Active',
        MessageClass: 'Marketing',
        DefaultState: 'Opted In',
        CommunicationSenderID: null,
      });

      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-human-opted-out' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted Out',
        },
        localUsers.CallerUser,
      );

      const agentEp = SeedEndpoint(localDb, 'agent-assistant@example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-human-opted-out',
        AgentMetadataJSON: JSON.stringify({ PreferDualFormat: true }),
      });
      const { Ref: agentRef } = SeedPrincipal(localDb, 'agent-principal-1', 'agent-assistant@example.test', agentEp);

      const blockedSend = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
          },
          Payload: {
            Subject: 'Offer',
            Body: 'Text',
            HTMLBody: '<html><body><p>Offer</p></body></html>',
            AgentPayload: { Action: 'eval-offer', Data: { Code: 'X1' } },
          },
          Recipients: [{ Principal: agentRef }],
        },
        localUsers.CallerUser,
        () => localProvider.AsProvider(),
      );
      expect(blockedSend.QueuedCount).toBe(0);
      expect(blockedSend.BlockedCount).toBe(1);

      await RecordPublicConsent(
        {
          Principal: { EntityID: IDS.ContactsEntity, RecordID: 'owner-human-opted-out' },
          PreferenceID: IDS.Preference,
          SenderID: IDS.Sender,
          State: 'Opted In',
        },
        localUsers.CallerUser,
      );
      const allowedSend = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            PreferenceID: IDS.Preference,
            MessageClass: 'Marketing',
          },
          Payload: {
            Subject: 'Offer',
            Body: 'Text',
            HTMLBody: '<html><body><p>Offer</p></body></html>',
            AgentPayload: { Action: 'eval-offer', Data: { Code: 'X1' } },
          },
          Recipients: [{ Principal: agentRef }],
        },
        localUsers.CallerUser,
        () => localProvider.AsProvider(),
      );
      expect(allowedSend.QueuedCount).toBe(1);
      expect(localProvider.Delivered[0].Headers?.['X-MJ-Endpoint-Kind']).toBe('Agent');
      expect(localProvider.Delivered[0].ProcessedHTMLBody).toContain('application/ld+json');
    });

    it('inherits OwnerPrincipal suppression when ResolveEndpoints omits EndpointEntity', async () => {
      PrincipalDriverState.Reset();
      const localDb = new FakeCommsDb();
      const localProvider = new FakeSendProvider();
      const service = new CommunicationSendService();
      const localUsers = InstallCommsEngine(localDb);
      SeedSender(localDb);

      SeedSuppression(localDb, {
        EntityID: IDS.ContactsEntity,
        RecordID: 'owner-human-suppressed',
        Reason: 'Admin Block',
        Source: 'Admin',
      });

      const agentEp = SeedEndpoint(localDb, 'agent-suppressed@example.test', {
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-human-suppressed',
      });
      const { Ref: agentRef } = SeedPrincipal(localDb, 'agent-principal-suppressed', 'agent-suppressed@example.test', agentEp);

      const res = await service.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
          },
          Payload: { Subject: 'Blocked', Body: 'Should not deliver' },
          Recipients: [{ Principal: agentRef }],
        },
        localUsers.CallerUser,
        () => localProvider.AsProvider(),
      );
      expect(res.QueuedCount).toBe(0);
      expect(res.BlockedCount).toBe(1);
      expect(res.Outcomes?.[0]?.Reason).toBe('Admin Block');
      expect(localProvider.Delivered).toHaveLength(0);
    });
  });

  describe('URL-addressed AI Agent endpoint normalization & compliance gate', () => {
    it('preserves URL endpoints without stripping digits and enforces CheckComplianceGate + EraseEndpointPII + ad-hoc Send', async () => {
      const urlA = 'https://Agent-A.Example.test/a2a/v1';
      const urlB = 'https://Agent-B.Other.test/a2a/v1';
      const urlNoDigits = 'https://agent.example.test/mcp';
      const urlCasePath = 'https://Agent-A.Example.test/A2A/V1?Token=AbC#Frag';
      const urlRoot = 'https://Agent-Root.Example.test';
      const urlRootSlash = 'https://Agent-Root.Example.test/';

      const normA = NormalizeEndpointAddress(urlA);
      const normB = NormalizeEndpointAddress(urlB);
      const normNoDigits = NormalizeEndpointAddress(urlNoDigits);
      const normCasePath = NormalizeEndpointAddress(urlCasePath);
      const normRoot = NormalizeEndpointAddress(urlRoot);
      const normRootSlash = NormalizeEndpointAddress(urlRootSlash);

      expect(normA?.NormalizedValue).toBe('https://agent-a.example.test/a2a/v1');
      expect(normA?.Domain).toBe('agent-a.example.test');
      expect(normA?.ValueHash).not.toBe(normB?.ValueHash);
      expect(normNoDigits?.NormalizedValue).toBe('https://agent.example.test/mcp');
      expect(normCasePath?.NormalizedValue).toBe('https://agent-a.example.test/A2A/V1?Token=AbC#Frag');
      expect(normRoot?.NormalizedValue).toBe('https://agent-root.example.test');
      expect(normRootSlash?.NormalizedValue).toBe('https://agent-root.example.test');
      expect(NormalizeEndpointAddress('https://not a valid url')).toBeNull();
      expect(NormalizeEndpointAddress('not-a-url', 'webhook')).toBeNull();

      const localDb = new FakeCommsDb();
      const localUsers = InstallCommsEngine(localDb);
      SeedSender(localDb);
      const agentEpId = '77777777-7777-4777-8777-777777777777';
      const storedUrl = 'https://agent-a.example.test/a2a/v1';
      localDb.Seed(ENTITY.Endpoints, {
        ID: agentEpId,
        BaseMessageTypeID: IDS.ChannelEmail,
        NormalizedValue: storedUrl,
        ValueHash: ComputeEndpointHash(storedUrl),
        Domain: 'agent-a.example.test',
        Status: 'Hard Bounced',
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        SoftBounceCount: 0,
      });
      SeedSuppression(localDb, {
        CommunicationEndpointID: agentEpId,
        Reason: 'Admin Block',
      });

      const svc = new CommunicationSendService();
      const gate = await svc.CheckComplianceGateBatch(
        IDS.ChannelEmail,
        ['https://Agent-A.Example.test/a2a/v1'],
        'Marketing',
        localUsers.CallerUser,
      );
      expect(gate.Allowed).toBe(false);

      // Verify ad-hoc Send() resolves digitless URL endpoint and delivers with per-recipient CorrelationData
      const activeUrlEpId = '77777777-7777-4777-8777-777777777778';
      const activeUrl = 'https://agent.example.test/mcp';
      localDb.Seed(ENTITY.Endpoints, {
        ID: activeUrlEpId,
        BaseMessageTypeID: IDS.ChannelEmail,
        NormalizedValue: activeUrl,
        ValueHash: ComputeEndpointHash(activeUrl),
        Domain: 'agent.example.test',
        Status: 'Active',
        EndpointKind: 'Agent',
        AgentProtocol: 'MCP',
        SoftBounceCount: 0,
      });
      const localProvider = new FakeSendProvider();
      const adHocSend = await svc.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ProviderID: IDS.Provider,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
          },
          Payload: { Subject: 'Agent Ping', Body: 'Ping' },
          Recipients: [
            {
              Endpoint: { Address: 'https://Agent.Example.test/mcp' },
              CorrelationData: { AgentTaskId: 'task-url-1' },
            },
          ],
        },
        localUsers.CallerUser,
        () => localProvider.AsProvider(),
      );
      expect(adHocSend.Success).toBe(true);
      expect(adHocSend.QueuedCount).toBe(1);
      expect(localProvider.Delivered).toHaveLength(1);
      expect(localDb.Rows(ENTITY.Logs)[0]?.CorrelationData).toContain('task-url-1');

      const worker = new CommsActivityWorker();
      const erased = await worker.EraseEndpointPII('https://Agent-A.Example.test/a2a/v1', IDS.ChannelEmail, localUsers.CallerUser);
      expect(erased.Found).toBe(true);
    });
  });
});
