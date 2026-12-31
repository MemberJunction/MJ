import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type {
  DelegatedSenderTokenRequest,
  DelegatedSenderTokenResult,
  MessagePayload,
  RecipientSendTarget,
  SendingEnvelope,
} from '@memberjunction/communication-types';
import { CredentialEngine } from '@memberjunction/credentials';
import { CommunicationSendService } from '../CommunicationSendService';
import {
  ENTITY,
  FakeSendProvider,
  IDS,
  InstallCommsEngine,
  InstalledEngine,
  SeedEndpoint,
  SeedRun,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb, FakeRow } from './helpers/FakeCommsDb';

const PAYLOAD: MessagePayload = {
  Subject: 'Follow up',
  Body: 'Plain body',
  HTMLBody: '<p>Hello there</p>',
};

const OTHER_USER_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const AGENT_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const CONNECTED_ACCOUNT_ID = 'cccccccc-3333-4333-8333-333333333333';

function registerSystemUserSource(systemUser: UserInfo): () => void {
  const original = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
  const spy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key, ...args) => {
    if (baseClass === WellKnownUserSource) {
      return {
        IsSystemUser: (u: UserInfo | null | undefined) => Boolean(u && u.ID === systemUser.ID),
        GetSystemUser: async () => systemUser,
      } as unknown as WellKnownUserSource;
    }
    return original(baseClass, key, ...args);
  });
  WellKnownUserSource.ResetInstance();
  return () => {
    spy.mockRestore();
    WellKnownUserSource.ResetInstance();
  };
}

describe('CommunicationSendService DelegatedSender', () => {
  let db: FakeCommsDb;
  let provider: FakeSendProvider;
  let service: CommunicationSendService;
  let users: InstalledEngine;
  let restoreWellKnown: (() => void) | undefined;

  function setup(): void {
    db = new FakeCommsDb();
    provider = new FakeSendProvider();
    service = new CommunicationSendService();
    users = InstallCommsEngine(db);
    SeedSender(db);
    restoreWellKnown = registerSystemUserSource(users.SystemUser);
  }

  afterEach(() => {
    restoreWellKnown?.();
    restoreWellKnown = undefined;
    vi.restoreAllMocks();
  });

  function baseEnvelope(overrides: Partial<SendingEnvelope> = {}): SendingEnvelope {
    return {
      SenderID: IDS.Sender,
      ChannelID: IDS.ChannelEmail,
      MessageClass: 'Operational',
      ...overrides,
    };
  }

  function to(address: string): RecipientSendTarget {
    return { Endpoint: { Address: address } };
  }

  it('allows self-send with delegated token, overrides From/FromName, forwards saveToSentItems, stamps delegated marker, and never touches org credentials', async () => {
    setup();
    SeedEndpoint(db, 'recipient@example.org');
    SeedEndpoint(db, 'recipient2@example.org');
    const orgCredSpy = vi.spyOn(CredentialEngine.Instance, 'GetCredential');
    const resolverSpy = vi.fn(
      async (_req: DelegatedSenderTokenRequest): Promise<DelegatedSenderTokenResult> => ({
        Status: 'resolved',
        AccessToken: 'delegated-jwt-token',
        ExternalEmail: 'alice.personal@example.org',
        DisplayName: 'Alice Rep',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    );
    service.Configure({ ResolveDelegatedToken: resolverSpy });

    const res = await service.Send(
      {
        Envelope: baseEnvelope({
          DelegatedSender: {
            UserID: users.CallerUser.ID,
            RequiredScopes: ['Mail.Send'],
          },
          CorrelationData: { customKey: 'v1' },
        }),
        Payload: PAYLOAD,
        Recipients: [to('recipient@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );

    expect(res.Success).toBe(true);
    expect(res.QueuedCount).toBe(1);
    expect(orgCredSpy).not.toHaveBeenCalled();
    expect(resolverSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        UserID: users.CallerUser.ID,
        RequiredScopes: ['Mail.Send'],
        RequireExplicitBinding: false,
      }),
    );

    expect(provider.Attempts).toHaveLength(1);
    const sent = provider.Attempts[0];
    expect(sent.Message.From).toBe('alice.personal@example.org');
    expect(sent.Message.FromName).toBe('Alice Rep');
    expect(sent.Message.ContextData).toEqual({ saveToSentItems: true });
    expect(sent.Credentials).toEqual({
      delegatedAccessToken: 'delegated-jwt-token',
      allowDelegatedSend: true,
      disableEnvironmentFallback: true,
    });

    const log = db.Rows(ENTITY.Logs)[0];
    // CorrelationData stays 100% caller-only (zero internal user/account IDs leaked to activities/webhooks)
    expect(JSON.parse(String(log.CorrelationData))).toEqual({ customKey: 'v1' });
    // Delegated non-replay marker lives in server-stamped ComplianceDecision
    const parsedDecision = JSON.parse(String(log.ComplianceDecision));
    expect(parsedDecision.DelegatedSender).toEqual({
      UserID: users.CallerUser.ID,
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
    });

    // Explicit SaveToSentItems: false is respected
    provider.Attempts.length = 0;
    const resNoSentItems = await service.Send(
      {
        Envelope: baseEnvelope({
          DelegatedSender: {
            UserID: users.CallerUser.ID,
            SaveToSentItems: false,
          },
        }),
        Payload: PAYLOAD,
        Recipients: [to('recipient2@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(resNoSentItems.Success).toBe(true);
    expect(provider.Attempts[0].Message.ContextData).toEqual({ saveToSentItems: false });
  });

  it('permits System caller acting for another user ONLY with an explicit AgentID (and sets RequireExplicitBinding: true)', async () => {
    setup();
    SeedEndpoint(db, 'target@example.org');
    const resolverSpy = vi.fn(
      async (_req: DelegatedSenderTokenRequest): Promise<DelegatedSenderTokenResult> => ({
        Status: 'resolved',
        AccessToken: 'system-delegated-token',
        ExternalEmail: 'sender@example.org',
        DisplayName: 'Sender One',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    );
    service.Configure({ ResolveDelegatedToken: resolverSpy });

    // Missing AgentID -> refused
    const withoutAgent = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: OTHER_USER_ID } }),
        Payload: PAYLOAD,
        Recipients: [to('target@example.org')],
      },
      users.SystemUser,
      () => provider.AsProvider(),
    );
    expect(withoutAgent.Success).toBe(false);
    expect(withoutAgent.ErrorMessage).toContain('System caller with an explicit AgentID');
    expect(provider.Attempts).toHaveLength(0);

    // With explicit AgentID -> allowed
    const withAgent = await service.Send(
      {
        Envelope: baseEnvelope({
          DelegatedSender: { UserID: OTHER_USER_ID, AgentID: AGENT_ID, RequiredScopes: ['Mail.Send'] },
        }),
        Payload: PAYLOAD,
        Recipients: [to('target@example.org')],
      },
      users.SystemUser,
      () => provider.AsProvider(),
    );
    expect(withAgent.Success).toBe(true);
    expect(resolverSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        UserID: OTHER_USER_ID,
        AgentID: AGENT_ID,
        RequireExplicitBinding: true,
      }),
    );
    expect(provider.Attempts).toHaveLength(1);
  });

  it('refuses a human Owner user impersonating another user even when AgentID is supplied', async () => {
    setup();
    const resolverSpy = vi.fn();
    service.Configure({ ResolveDelegatedToken: resolverSpy });

    const humanOwner = new UserInfo(undefined, {
      ID: 'dddddddd-4444-4444-8444-444444444444',
      Name: 'Human Owner',
      Email: 'owner@example.org',
      Type: 'Owner',
      UserRoles: [],
    });

    const res = await service.Send(
      {
        Envelope: baseEnvelope({
          DelegatedSender: { UserID: OTHER_USER_ID, AgentID: AGENT_ID },
        }),
        Payload: PAYLOAD,
        Recipients: [to('target@example.org')],
      },
      humanOwner,
      () => provider.AsProvider(),
    );

    expect(res.Success).toBe(false);
    expect(res.ErrorMessage).toContain('System caller with an explicit AgentID');
    expect(resolverSpy).not.toHaveBeenCalled();
    expect(provider.Attempts).toHaveLength(0);
  });

  it('fails closed without falling back to org credentials when resolver is unconfigured, denies, lacks ExternalEmail, or throws', async () => {
    setup();
    const orgCredSpy = vi.spyOn(CredentialEngine.Instance, 'GetCredential');

    // 1. Unconfigured
    const unconfigured = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('a@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(unconfigured.Success).toBe(false);
    expect(unconfigured.ErrorMessage).toContain('ResolveDelegatedToken is unset');

    // 2. Denied
    service.Configure({
      ResolveDelegatedToken: async () => ({ Status: 'denied', Reason: 'binding_missing' }),
    });
    const denied = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('a@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(denied.Success).toBe(false);
    expect(denied.ErrorMessage).toContain('binding_missing');

    // 3. Missing ExternalEmail
    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok',
        ExternalEmail: null,
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });
    const noEmail = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('a@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(noEmail.Success).toBe(false);
    expect(noEmail.ErrorMessage).toContain('no connected mailbox email address');

    // 4. Throws
    service.Configure({
      ResolveDelegatedToken: async () => {
        throw new Error('vault unreachable');
      },
    });
    const threw = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('a@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(threw.Success).toBe(false);
    expect(threw.ErrorMessage).toContain('vault unreachable');

    expect(orgCredSpy).not.toHaveBeenCalled();
    expect(provider.Attempts).toHaveLength(0);
  });

  it('refuses future ScheduledAt and converts quiet-hours deferral into Blocked/DelegatedDeferralUnsupported with zero Pending logs', async () => {
    setup();
    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });

    // Future ScheduledAt refused upfront
    const scheduled = await service.Send(
      {
        Envelope: baseEnvelope({
          ScheduledAt: new Date(Date.now() + 3600_000),
          DelegatedSender: { UserID: users.CallerUser.ID },
        }),
        Payload: PAYLOAD,
        Recipients: [to('a@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(scheduled.Success).toBe(false);
    expect(scheduled.ErrorMessage).toContain('ScheduledAt is not supported with DelegatedSender');
    expect(db.Rows(ENTITY.Logs)).toHaveLength(0);

    // Quiet-hours deferral returns Blocked / DelegatedDeferralUnsupported
    vi.spyOn(service, 'EvaluateEligibility').mockResolvedValue({
      Blocked: [],
      Sendable: [
        {
          Endpoint: {
            CommunicationEndpointID: 'eeeeeeee-5555-4555-8555-555555555555',
            ChannelID: IDS.ChannelEmail,
            NormalizedValue: 'quiet@example.org',
            ValueHash: 'hash-quiet',
            RawValue: 'quiet@example.org',
            Status: 'Active',
            IsOptedIn: true,
          },
          Decision: 'Deferred',
          DeferUntil: new Date(Date.now() + 7200_000),
          Obligations: {},
        },
      ],
    });
    const quiet = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('quiet@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(quiet.Success).toBe(true);
    expect(quiet.DeferredCount).toBe(0);
    expect(quiet.BlockedCount).toBe(1);
    expect(quiet.Outcomes?.[0]).toMatchObject({
      Status: 'Blocked',
      Reason: 'DelegatedDeferralUnsupported',
    });
    expect(db.Rows(ENTITY.Logs)).toHaveLength(0);
    expect(provider.Attempts).toHaveLength(0);
  });

  it('never re-claims or resends a Failed or stale In-Progress delegated log under org OR delegated credentials, and ProcessDueScheduledLogs refuses delegated logs', async () => {
    setup();
    const orgCredSpy = vi.spyOn(CredentialEngine.Instance, 'GetCredential');
    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });

    const run = SeedRun(db);
    const epFailed = SeedEndpoint(db, 'failed@example.org');
    const epStale = SeedEndpoint(db, 'stale@example.org');
    const epPending = SeedEndpoint(db, 'pending@example.org');

    const delegatedDecision = JSON.stringify({
      Decision: 'Allowed',
      DelegatedSender: { UserID: users.CallerUser.ID, ConnectedAccountID: CONNECTED_ACCOUNT_ID },
    });

    // Seed Failed delegated log
    db.Seed(ENTITY.Logs, {
      CommunicationRunID: run.ID,
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: epFailed.ID,
      RecipientAddress: 'failed@example.org',
      Direction: 'Sending',
      Status: 'Failed',
      ProviderMessageID: null,
      ComplianceDecision: delegatedDecision,
    } as FakeRow);

    // Seed stale In-Progress delegated log (30 min old, no ProviderMessageID)
    db.Seed(ENTITY.Logs, {
      CommunicationRunID: run.ID,
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: epStale.ID,
      RecipientAddress: 'stale@example.org',
      Direction: 'Sending',
      Status: 'In-Progress',
      ProviderMessageID: null,
      __mj_UpdatedAt: new Date(Date.now() - 30 * 60_000),
      ComplianceDecision: delegatedDecision,
    } as FakeRow);

    // 1. Retry Failed + stale In-Progress under org credentials with At Least Once -> both refused
    const orgRetry = await service.Send(
      {
        CommunicationRunID: String(run.ID),
        Envelope: baseEnvelope({ DeliveryGuarantee: 'At Least Once' }),
        Payload: PAYLOAD,
        Recipients: [to('failed@example.org'), to('stale@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(orgRetry.Outcomes?.find((o) => o.Endpoint?.NormalizedValue === 'failed@example.org')).toMatchObject({
      Status: 'Failed',
      Reason: 'DelegatedLogCannotBeReclaimed',
    });
    expect(orgRetry.Outcomes?.find((o) => o.Endpoint?.NormalizedValue === 'stale@example.org')).toMatchObject({
      Status: 'Failed',
      Reason: 'OutcomeUnknown',
    });
    expect(provider.Attempts).toHaveLength(0);

    // 2. Retry Failed + stale In-Progress under delegated credentials with At Least Once -> both refused
    const delegatedRetry = await service.Send(
      {
        CommunicationRunID: String(run.ID),
        Envelope: baseEnvelope({
          DeliveryGuarantee: 'At Least Once',
          DelegatedSender: { UserID: users.CallerUser.ID },
        }),
        Payload: PAYLOAD,
        Recipients: [to('failed@example.org'), to('stale@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(delegatedRetry.Outcomes?.find((o) => o.Endpoint?.NormalizedValue === 'failed@example.org')).toMatchObject({
      Status: 'Failed',
      Reason: 'DelegatedLogCannotBeReclaimed',
    });
    expect(delegatedRetry.Outcomes?.find((o) => o.Endpoint?.NormalizedValue === 'stale@example.org')).toMatchObject({
      Status: 'Failed',
      Reason: 'OutcomeUnknown',
    });
    expect(provider.Attempts).toHaveLength(0);

    // 3. ResolveDeliveryGuarantee always forces At Most Once for DelegatedSender
    const senderEntity = db.Rows(ENTITY.Senders)[0] as unknown as Parameters<CommunicationSendService['ResolveDeliveryGuarantee']>[2];
    const guarantee = await service.ResolveDeliveryGuarantee(
      baseEnvelope({ DeliveryGuarantee: 'At Least Once', DelegatedSender: { UserID: users.CallerUser.ID } }),
      String(run.ID),
      senderEntity,
      IDS.Provider,
      users.CallerUser,
    );
    expect(guarantee).toBe('At Most Once');

    // 4. Defense-in-depth: ProcessDueScheduledLogs refuses any Pending log stamped as delegated
    const pendingLog = db.Seed(ENTITY.Logs, {
      CommunicationRunID: run.ID,
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: epPending.ID,
      RecipientAddress: 'pending@example.org',
      Direction: 'Sending',
      Status: 'Pending',
      ScheduledAt: new Date(Date.now() - 60_000),
      DeferredPayload: JSON.stringify(PAYLOAD),
      ComplianceDecision: delegatedDecision,
    } as FakeRow);

    orgCredSpy.mockClear();
    const sweepRes = await service.ProcessDueScheduledLogs(
      users.SystemUser,
      () => provider.AsProvider(),
    );
    expect(sweepRes.Sent).toBe(0);
    expect(sweepRes.Failed).toBe(1);
    const updatedPendingLog = db.Rows(ENTITY.Logs).find((l) => l.ID === pendingLog.ID);
    expect(updatedPendingLog?.Status).toBe('Failed');
    expect(String(updatedPendingLog?.ErrorMessage)).toContain('Delegated communication logs cannot be dispatched');
    expect(orgCredSpy).not.toHaveBeenCalled();
    expect(provider.Attempts).toHaveLength(0);
  });

  it('refuses asynchronous work-queue fan-out when DelegatedSender recipient count exceeds AsyncThreshold', async () => {
    setup();
    SeedEndpoint(db, 'r1@example.org');
    SeedEndpoint(db, 'r2@example.org');
    SeedEndpoint(db, 'r3@example.org');
    const enqueueSpy = vi.fn(async () => undefined);
    service.Configure({
      AsyncThreshold: 2,
      ChunkSize: 2,
      EnqueueWork: enqueueSpy,
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });

    const res = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('r1@example.org'), to('r2@example.org'), to('r3@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );

    expect(res.Success).toBe(false);
    expect(res.IsAsyncRun).toBe(false);
    expect(res.ErrorMessage).toContain('Asynchronous work-queue dispatch is not supported with DelegatedSender');
    expect(enqueueSpy).not.toHaveBeenCalled();
    expect(provider.Attempts).toHaveLength(0);
  });

  it('keeps CorrelationData purely caller-owned on both delegated and non-delegated sends', async () => {
    setup();
    SeedEndpoint(db, 'normal@example.org');
    const res = await service.Send(
      {
        Envelope: baseEnvelope({
          CorrelationData: {
            legitimate: 'yes',
          },
        }),
        Payload: PAYLOAD,
        Recipients: [to('normal@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );

    expect(res.Success).toBe(true);
    const log = db.Rows(ENTITY.Logs)[0];
    expect(JSON.parse(String(log.CorrelationData))).toEqual({ legitimate: 'yes' });
    expect(JSON.parse(String(log.ComplianceDecision))).not.toHaveProperty('DelegatedSender');
  });

  it('refuses a delegated send attempting to re-claim an existing non-delegated log (DelegatedLogMismatch)', async () => {
    setup();
    const ep = SeedEndpoint(db, 'mismatch@example.org');
    const run = db.Seed(ENTITY.Runs, { UserID: users.CallerUser.ID, Status: 'In-Progress', Direction: 'Sending', StartedAt: new Date() });
    db.Seed(ENTITY.Logs, {
      CommunicationRunID: run.ID,
      CommunicationProviderID: IDS.Provider,
      CommunicationProviderMessageTypeID: IDS.ProviderMessageType,
      CommunicationSenderID: IDS.Sender,
      CommunicationEndpointID: ep.ID,
      RecipientAddress: 'mismatch@example.org',
      Direction: 'Sending',
      Status: 'Failed',
      ComplianceDecision: JSON.stringify({ Decision: 'Allowed' }),
    } as FakeRow);

    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok-mismatch',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });

    const res = await service.Send(
      {
        CommunicationRunID: String(run.ID),
        Envelope: baseEnvelope({
          DeliveryGuarantee: 'At Least Once',
          DelegatedSender: { UserID: users.CallerUser.ID },
        }),
        Payload: PAYLOAD,
        Recipients: [to('mismatch@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );

    expect(res.Outcomes?.[0]).toMatchObject({
      Status: 'Failed',
      Reason: 'DelegatedLogMismatch',
    });
    expect(provider.Attempts).toHaveLength(0);
  });

  it('refuses invalid UUIDs, empty access token, and supports case-insensitive UUID self-send comparison', async () => {
    setup();
    SeedEndpoint(db, 'uuid-check@example.org');

    // 1. Invalid UserID UUID -> refused
    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok-ok',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });
    const badUser = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: 'not-a-uuid' } }),
        Payload: PAYLOAD,
        Recipients: [to('uuid-check@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(badUser.Success).toBe(false);
    expect(badUser.ErrorMessage).toContain('valid UUID');

    // 2. Invalid AgentID UUID -> refused
    const badAgent = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: OTHER_USER_ID, AgentID: 'bad-agent-id' } }),
        Payload: PAYLOAD,
        Recipients: [to('uuid-check@example.org')],
      },
      users.SystemUser,
      () => provider.AsProvider(),
    );
    expect(badAgent.Success).toBe(false);
    expect(badAgent.ErrorMessage).toContain('valid UUID');

    // 3. Empty/whitespace AccessToken from resolver -> refused fail-closed
    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: '   ',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });
    const emptyTok = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID } }),
        Payload: PAYLOAD,
        Recipients: [to('uuid-check@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(emptyTok.Success).toBe(false);
    expect(emptyTok.ErrorMessage).toContain('empty access token');
    expect(provider.Attempts).toHaveLength(0);

    // 4. Case-insensitive UUID self-send (UPPERCASE vs lowercase) -> allowed
    service.Configure({
      ResolveDelegatedToken: async () => ({
        Status: 'resolved',
        AccessToken: 'tok-case-ok',
        ExternalEmail: 'alice@example.org',
        ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      }),
    });
    const upperSelf = await service.Send(
      {
        Envelope: baseEnvelope({ DelegatedSender: { UserID: users.CallerUser.ID.toUpperCase() } }),
        Payload: PAYLOAD,
        Recipients: [to('uuid-check@example.org')],
      },
      users.CallerUser,
      () => provider.AsProvider(),
    );
    expect(upperSelf.Success).toBe(true);
    expect(provider.Attempts).toHaveLength(1);
  });
});
