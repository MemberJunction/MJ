import { beforeEach, describe, expect, it } from 'vitest';
import type { MessagePayload, SendingEnvelope } from '@memberjunction/communication-types';
import { CommunicationEngine } from '../Engine';
import { CommunicationSendService } from '../CommunicationSendService';
import { ComputeEndpointHash } from '../DefaultCommunicationPrincipal';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  InstalledEngine,
  PrincipalDriverState,
  SeedEndpoint,
  SeedSender,
  SeedSuppression,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb } from './helpers/FakeCommsDb';

const AGENT_ENTITY_ID = 'd1111111-1111-4111-8111-111111111111';
const HTML_BODY = '<html><body><p>Hello Agent</p></body></html>';
const PAYLOAD: MessagePayload = { Subject: 'Briefing', Body: 'Hello Agent', HTMLBody: HTML_BODY };

describe('Consent & Agent Endpoints (REQ-2.2.4)', () => {
  let db: FakeCommsDb;
  let fakeProvider: FakeSendProvider;
  let sendService: CommunicationSendService;
  let installed: InstalledEngine;

  beforeEach(() => {
    db = new FakeCommsDb();
    fakeProvider = new FakeSendProvider();
    sendService = new CommunicationSendService();
    PrincipalDriverState.Reset();
    installed = InstallCommsEngine(db);
    SeedSender(db);
    db.Seed(ENTITY.Preferences, {
      ID: IDS.Preference,
      Name: 'Digest',
      Status: 'Active',
      MessageClass: 'Marketing',
      DefaultState: 'Opted In',
      CommunicationSenderID: null,
    });
  });

  describe('BulkImportConsent', () => {
    it('sorts historical consent items in ascending ConsentAt order, writes audit log entries, and enforces recency', async () => {
      const tOld = new Date('2025-01-10T09:00:00Z');
      const tMid = new Date('2025-06-15T12:00:00Z');
      const tNew = new Date('2026-02-20T15:30:00Z');

      // Seed a newer existing consent (tNew) for contact-newer to test historical backfill protection
      db.Seed(ENTITY.PrincipalPreferences, {
        EntityID: IDS.ContactsEntity,
        RecordID: 'contact-newer',
        CommunicationPreferenceID: IDS.Preference,
        CommunicationSenderID: null,
        State: 'Opted In',
        OptInMethod: 'Double',
        ConsentSource: 'Preference Center',
        ConsentAt: tNew,
        ConfirmedAt: tNew,
      });

      const res = await CommunicationEngine.Instance.BulkImportConsent({
        ContextUser: installed.CallerUser,
        Items: [
          // Submitted intentionally out-of-order for contact-history: newest before oldest
          {
            EntityID: IDS.ContactsEntity,
            RecordID: 'contact-history',
            CommunicationPreferenceID: IDS.Preference,
            State: 'Opted Out',
            ConsentAt: tMid,
            Source: 'Import',
          },
          {
            EntityID: IDS.ContactsEntity,
            RecordID: 'contact-history',
            CommunicationPreferenceID: IDS.Preference,
            State: 'Opted In',
            ConsentAt: tOld,
            Source: 'Import',
          },
          // Older historical Opted Out for contact-newer must be audited without downgrading tNew Opted In
          {
            EntityID: IDS.ContactsEntity,
            RecordID: 'contact-newer',
            CommunicationPreferenceID: IDS.Preference,
            State: 'Opted Out',
            ConsentAt: tOld,
            Source: 'Import',
          },
        ],
      });

      expect(res.Success).toBe(true);
      expect(res.TotalCount).toBe(3);
      expect(res.ImportedCount).toBe(2);
      expect(res.AuditEntriesWritten).toBe(3);
      expect(res.SkippedStaleCount).toBe(1);

      const prefs = db.Rows(ENTITY.PrincipalPreferences);
      const historyPref = prefs.find((p) => p.RecordID === 'contact-history');
      expect(historyPref?.State).toBe('Opted Out');
      expect(historyPref?.ConsentAt).toEqual(tMid);

      const newerPref = prefs.find((p) => p.RecordID === 'contact-newer');
      expect(newerPref?.State).toBe('Opted In');
      expect(newerPref?.ConsentAt).toEqual(tNew);

      const audits = db.Rows('MJ: Communication Consent Audit Logs');
      expect(audits).toHaveLength(3);
      const historyAudits = audits.filter((a) => String(a.CommunicationPrincipalPreferenceID) === String(historyPref?.ID));
      expect(historyAudits.map((a) => JSON.parse(String(a.NewValue)).State)).toEqual(['Opted In', 'Opted Out']);
    });
  });

  describe('RecordPublicConsent', () => {
    it('records Opted In / Opted Out cleanly with audit metadata and ignores stale writes', async () => {
      const t1 = new Date('2026-04-01T10:00:00Z');
      const t2 = new Date('2026-04-02T10:00:00Z');
      const tStale = new Date('2026-03-01T10:00:00Z');

      const first = await CommunicationEngine.Instance.RecordPublicConsent({
        EntityID: IDS.ContactsEntity,
        RecordID: 'public-1',
        CommunicationPreferenceID: IDS.Preference,
        State: 'Opted In',
        Source: 'Signup Form',
        OptInMethod: 'Single',
        ConsentText: 'Yes, send me updates',
        IPAddress: '198.51.100.7',
        ConsentAt: t1,
        ContextUser: installed.CallerUser,
      });
      expect(first.Success).toBe(true);
      expect(first.State).toBe('Opted In');

      const second = await CommunicationEngine.Instance.RecordPublicConsent({
        EntityID: IDS.ContactsEntity,
        RecordID: 'public-1',
        CommunicationPreferenceID: IDS.Preference,
        State: 'Opted Out',
        Source: 'Preference Center',
        ConsentAt: t2,
        ContextUser: installed.CallerUser,
      });
      expect(second.State).toBe('Opted Out');

      const stale = await CommunicationEngine.Instance.RecordPublicConsent({
        EntityID: IDS.ContactsEntity,
        RecordID: 'public-1',
        CommunicationPreferenceID: IDS.Preference,
        State: 'Opted In',
        Source: 'Signup Form',
        ConsentAt: tStale,
        ContextUser: installed.CallerUser,
      });
      expect(stale.SkippedAsStale).toBe(true);
      expect(stale.State).toBe('Opted Out');
    });
  });

  describe("EndpointKind = 'Agent' inheritance & dual-format dispatch", () => {
    function seedAgentEndpoint(address: string, overrides: Record<string, unknown> = {}) {
      const normalized = address.trim().toLowerCase();
      return db.Seed(ENTITY.Endpoints, {
        BaseMessageTypeID: IDS.ChannelEmail,
        NormalizedValue: normalized,
        ValueHash: ComputeEndpointHash(normalized),
        Status: 'Active',
        SoftBounceCount: 0,
        EndpointKind: 'Agent',
        AgentProtocol: 'A2A',
        OwnerPrincipalEntityID: IDS.ContactsEntity,
        OwnerPrincipalRecordID: 'owner-alice',
        AgentMetadataJSON: JSON.stringify({
          AgentCardURL: 'https://agent.example.org/.well-known/agent.json',
          SupportedSchemas: ['https://schema.org/CommunicateAction'],
          PreferDualFormat: true,
        }),
        ...overrides,
      });
    }

    it('blocks an Agent endpoint when its OwnerPrincipal has an Admin Block suppression', async () => {
      const agentEp = seedAgentEndpoint('agent-a@agents.example.org');
      SeedSuppression(db, {
        EntityID: IDS.ContactsEntity,
        RecordID: 'owner-alice',
        CommunicationEndpointID: null,
        Reason: 'Admin Block',
        Source: 'Admin',
      });

      const envelope: SendingEnvelope = {
        SenderID: IDS.Sender,
        ChannelID: IDS.ChannelEmail,
        MessageClass: 'Marketing',
        PreferenceID: IDS.Preference,
      };
      const result = await sendService.Send(
        {
          Envelope: envelope,
          Payload: PAYLOAD,
          Recipients: [
            {
              Principal: { EntityID: AGENT_ENTITY_ID, RecordID: 'agent-record-1' },
              Endpoint: { CommunicationEndpointID: agentEp.ID as string },
            },
          ],
        },
        installed.CallerUser,
        () => fakeProvider.AsProvider(),
      );

      expect(result.BlockedCount).toBe(1);
      expect(result.QueuedCount).toBe(0);
      expect(result.Outcomes?.[0]).toMatchObject({ Status: 'Blocked', Reason: 'Admin Block' });
      expect(fakeProvider.Attempts).toHaveLength(0);

      // CheckComplianceGateBatch also honors owner suppression on Agent endpoints
      const directGate = await sendService.CheckComplianceGateBatch(
        IDS.ChannelEmail,
        ['agent-a@agents.example.org'],
        'Marketing',
        installed.CallerUser,
      );
      expect(directGate).toMatchObject({ Allowed: false, Reason: 'Admin Block' });
    });

    it('blocks an Agent endpoint when its OwnerPrincipal is Opted Out of the envelope preference', async () => {
      const agentEp = seedAgentEndpoint('agent-b@agents.example.org');
      db.Seed(ENTITY.PrincipalPreferences, {
        EntityID: IDS.ContactsEntity,
        RecordID: 'owner-alice',
        CommunicationPreferenceID: IDS.Preference,
        CommunicationSenderID: null,
        State: 'Opted Out',
        OptInMethod: 'Single',
        ConsentSource: 'Preference Center',
        ConsentAt: new Date('2026-05-01T00:00:00Z'),
      });

      const result = await sendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Marketing',
            PreferenceID: IDS.Preference,
          },
          Payload: PAYLOAD,
          Recipients: [{ Endpoint: { CommunicationEndpointID: agentEp.ID as string } }],
        },
        installed.CallerUser,
        () => fakeProvider.AsProvider(),
      );

      expect(result.BlockedCount).toBe(1);
      expect(result.Outcomes?.[0]).toMatchObject({ Status: 'Blocked', Reason: 'OptedOut' });
      expect(fakeProvider.Attempts).toHaveLength(0);
    });

    it('dispatches dual-format human HTML + structured JSON-LD & ContextData payload to eligible Agent endpoints', async () => {
      const agentEp = seedAgentEndpoint('agent-ready@agents.example.org');

      const result = await sendService.Send(
        {
          Envelope: {
            SenderID: IDS.Sender,
            ChannelID: IDS.ChannelEmail,
            MessageClass: 'Operational',
          },
          Payload: PAYLOAD,
          Recipients: [{ Endpoint: { CommunicationEndpointID: agentEp.ID as string } }],
        },
        installed.CallerUser,
        () => fakeProvider.AsProvider(),
      );

      expect(result.QueuedCount).toBe(1);
      expect(fakeProvider.Delivered).toHaveLength(1);
      const delivered = fakeProvider.Delivered[0];
      expect(delivered.Headers).toMatchObject({
        'X-MJ-Endpoint-Kind': 'Agent',
        'X-MJ-Agent-Protocol': 'A2A',
        'X-MJ-Agent-Card-URL': 'https://agent.example.org/.well-known/agent.json',
      });
      expect(delivered.ProcessedHTMLBody).toContain('application/ld+json');
      expect(delivered.ProcessedHTMLBody).toContain('data-mj-agent-payload="true"');
      expect(delivered.ProcessedHTMLBody).toContain('<p>Hello Agent</p>');
      const ctxData = delivered.ContextData as Record<string, unknown>;
      expect(ctxData.AgentEndpoint).toMatchObject({
        EndpointKind: 'Agent',
        Protocol: 'A2A',
        PreferDualFormat: true,
      });
      expect(ctxData.StructuredPayload).toMatchObject({
        '@type': 'CommunicateAction',
        Protocol: 'A2A',
        Subject: 'Briefing',
        Recipient: 'agent-ready@agents.example.org',
      });
    });
  });
});
