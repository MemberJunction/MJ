import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UUIDMap } from '@memberjunction/global';
import {
  HandoffContextValidationError,
  ValidateHandoffContext,
  type HandoffContext,
  type HandoffOfferEvent,
  type HandoffRequest,
  type RoomHandoffAgentContext,
  type RoomHandoffEvent,
  type StartRoomAgentRequest,
} from '../room-handoff/handoff-types';
import { HandoffOfferRegistry, ToOfferView } from '../room-handoff/handoff-offer-registry';
import { RoomHandoffEngine } from '../room-handoff/room-handoff-engine';

const PERSON = '33333333-3333-3333-3333-333333333333';
const USER = {} as Partial<UserInfo> as UserInfo;
const PROVIDER = {} as Partial<IMetadataProvider> as IMetadataProvider;

function makeAgent(room = 'ctx-room-1') {
  const notes: string[] = [];
  const state = { left: false };
  const agent: RoomHandoffAgentContext & { InteractionID?: string; AgentID?: string } = {
    RoomName: room,
    AgentName: 'Sage',
    CallerLabel: 'Phone caller ****5678',
    ContextUser: USER,
    Provider: PROVIDER,
    InteractionID: 'int-ctx-100',
    AgentID: 'agent-ctx-1',
    LeaveRoom: async () => {
      state.left = true;
    },
    NotifyModel: (note) => notes.push(note),
  };
  return { agent, notes, state };
}

function fullContext(): HandoffContext {
  return {
    EscalationTrigger: 'caller_requested_billing_supervisor',
    Verified: true,
    PersonID: 'person-001',
    OrganizationID: 'org-001',
    ConversationID: 'conv-001',
  };
}

interface FakeOfferRow {
  ID: string;
  InteractionID: string;
  TargetUserID: string;
  Mode: 'Warm' | 'Blind';
  Status: 'Pending' | 'Accepted' | 'Declined' | 'Expired' | 'Cancelled';
  RoomName: string;
  CallerLabel: string;
  Summary: string;
  OfferedAt: Date;
  ExpiresAt: Date;
  RespondedAt?: Date;
}

function createFakeDbOfferProvider(defaultOfferId = 'offer-db-ctx-1') {
  const savedRows = new UUIDMap<FakeOfferRow>();

  class FakeOfferEntity {
    public ID = defaultOfferId;
    public InteractionID = 'int-db-1';
    public TargetUserID = PERSON;
    public OfferedByAgentID: string | null = null;
    public OfferedByAgent = 'Sage';
    public Mode: 'Warm' | 'Blind' = 'Warm';
    public Status: 'Pending' | 'Accepted' | 'Declined' | 'Expired' | 'Cancelled' = 'Pending';
    public RoomName = 'room-db-ctx';
    public CallerLabel = 'Caller ****9999';
    public Summary = 'DB summary';
    public OfferedAt = new Date(1_700_000_000_000);
    public ExpiresAt = new Date(1_700_000_045_000);
    public RespondedAt?: Date;

    async Load(id: string): Promise<boolean> {
      const row = savedRows.Get(id);
      if (!row) return false;
      Object.assign(this, row);
      return true;
    }

    async Save(): Promise<boolean> {
      savedRows.Set(this.ID, {
        ID: this.ID,
        InteractionID: this.InteractionID,
        TargetUserID: this.TargetUserID,
        Mode: this.Mode,
        Status: this.Status,
        RoomName: this.RoomName,
        CallerLabel: this.CallerLabel,
        Summary: this.Summary,
        OfferedAt: this.OfferedAt,
        ExpiresAt: this.ExpiresAt,
        RespondedAt: this.RespondedAt,
      });
      return true;
    }
  }

  const dbProvider = {
    GetEntityObject: async <T>(name: string): Promise<T> => {
      if (name === 'MJ: Interaction Offers') {
        return new FakeOfferEntity() as T;
      }
      throw new Error(`Unexpected entity ${name}`);
    },
    RunView: async (params: { EntityName?: string; ExtraFilter?: string }) => {
      if (params.EntityName !== 'MJ: Interaction Offers') {
        return { Success: true, Results: [] };
      }
      const filter = params.ExtraFilter ?? '';
      const pendingOnly = filter.includes("Status = 'Pending'") && !filter.includes('OR RespondedAt');
      const expiredQuery = filter.includes("ExpiresAt <= '");
      const rows = Array.from(savedRows.Values())
        .filter((row) => {
          if (expiredQuery) return false;
          if (pendingOnly && row.Status !== 'Pending') return false;
          return true;
        })
        .map((row) => Object.assign(new FakeOfferEntity(), row));
      return { Success: true, Results: rows };
    },
  } as Partial<IMetadataProvider> as IMetadataProvider;

  return { dbProvider, savedRows };
}

describe('HandoffContext & ValidateHandoffContext', () => {
  it('returns undefined when Context is omitted', () => {
    expect(ValidateHandoffContext(undefined)).toBeUndefined();
  });

  it('accepts an empty plain object and partial or full non-duplicative HandoffContext', () => {
    expect(ValidateHandoffContext({})).toEqual({});

    const input = fullContext();
    const validated = ValidateHandoffContext(input);
    expect(validated).toEqual(input);
    expect(validated).not.toBe(input);

    // Mutating caller object after validation must not mutate validated copy
    input.EscalationTrigger = 'mutated';
    expect(validated?.EscalationTrigger).toBe('caller_requested_billing_supervisor');

    expect(ValidateHandoffContext({ Verified: false, ConversationID: 'conv-2' })).toEqual({
      Verified: false,
      ConversationID: 'conv-2',
    });
  });

  it('normalizes null optional properties on a Context object without failing', () => {
    expect(
      ValidateHandoffContext({
        EscalationTrigger: 'policy_limit',
        Verified: null,
        PersonID: null,
        OrganizationID: undefined,
        ConversationID: 'conv-99',
      }),
    ).toEqual({
      EscalationTrigger: 'policy_limit',
      ConversationID: 'conv-99',
    });
  });

  it('deterministically rejects raw transcript arrays passed directly or as any field', () => {
    expect(() => ValidateHandoffContext(['user: hi', 'agent: hello'])).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext(['user: hi'])).toThrow(/raw transcript arrays/i);

    for (const key of ['Transcript', 'transcript', 'Messages', 'messages', 'Turns', 'History', 'EscalationTrigger', 'PersonID']) {
      expect(() => ValidateHandoffContext({ [key]: [{ role: 'user', content: 'hi' }] })).toThrowError(HandoffContextValidationError);
      expect(() => ValidateHandoffContext({ [key]: ['line1', 'line2'] })).toThrow(/raw transcript arrays/i);
    }
  });

  it('deterministically rejects duplicated top-level fields Summary and InteractionID', () => {
    expect(() => ValidateHandoffContext({ Summary: 'duplicate summary' })).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext({ Summary: 'duplicate summary' })).toThrow(/Summary.*must not be duplicated/i);

    expect(() => ValidateHandoffContext({ InteractionID: 'int-dup' })).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext({ InteractionID: 'int-dup' })).toThrow(/InteractionID.*must not be duplicated/i);
  });

  it('rejects unsupported fields and wrong field types', () => {
    expect(() => ValidateHandoffContext({ UnexpectedKey: 'val' })).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext({ Verified: 'true' })).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext({ PersonID: 42 })).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext(null)).toThrowError(HandoffContextValidationError);
    expect(() => ValidateHandoffContext('raw transcript string')).toThrowError(HandoffContextValidationError);
  });
});

describe('HandoffOfferRegistry Context propagation & guard', () => {
  let registry: HandoffOfferRegistry;

  beforeEach(() => {
    registry = HandoffOfferRegistry.Instance;
    registry.Clear();
    registry.Configure({ Provider: undefined, ContextUser: undefined, ResolveContextUser: undefined });
    registry.SetClock(() => 1_700_000_000_000);
  });

  it('preserves optional Context across Create, Get, PendingForUser, ListForUser, ForRoom, ResolveForUser, and ToOfferView', async () => {
    const ctx = fullContext();
    const created = (await registry.Create({
      RoomName: 'room-ctx',
      TargetUserID: PERSON,
      Mode: 'warm',
      Summary: 'Top-level summary',
      CallerLabel: 'Caller ****1234',
      AgentName: 'Sage',
      InteractionID: 'int-top-1',
      Context: ctx,
    }))!;

    expect(created.Context).toEqual(ctx);
    expect(ToOfferView(created)).toMatchObject({
      Summary: 'Top-level summary',
      InteractionID: 'int-top-1',
      Context: ctx,
    });
    expect((await registry.Get(created.OfferID))?.Context).toEqual(ctx);
    expect((await registry.PendingForUser(PERSON))[0]?.Context).toEqual(ctx);
    expect((await registry.ListForUser(PERSON))[0]?.Context).toEqual(ctx);
    expect((await registry.ForRoom('room-ctx'))[0]?.Context).toEqual(ctx);

    const resolved = await registry.ResolveForUser(created.OfferID, PERSON, 'Accepted');
    expect(resolved.Ok).toBe(true);
    if (resolved.Ok) {
      expect(resolved.Offer.Context).toEqual(ctx);
      expect(ToOfferView(resolved.Offer).Context).toEqual(ctx);
    }
  });

  it('preserves Context across DB-backed entity reload on Get and ResolveForUser', async () => {
    const { dbProvider } = createFakeDbOfferProvider();

    const ctx = fullContext();
    const created = (await registry.Create({
      RoomName: 'room-db-ctx',
      TargetUserID: PERSON,
      Mode: 'warm',
      Summary: 'DB summary',
      CallerLabel: 'Caller ****9999',
      AgentName: 'Sage',
      InteractionID: 'int-db-1',
      Context: ctx,
      ContextUser: USER,
      Provider: dbProvider,
    }))!;

    expect(created.Context).toEqual(ctx);

    const fetched = await registry.Get(created.OfferID, USER, dbProvider);
    expect(fetched?.Context).toEqual(ctx);

    const resolved = await registry.ResolveForUser(created.OfferID, PERSON, 'Accepted', USER, dbProvider);
    expect(resolved.Ok).toBe(true);
    if (resolved.Ok) {
      expect(resolved.Offer.Context).toEqual(ctx);
      expect(ToOfferView(resolved.Offer).Context).toEqual(ctx);
    }
  });

  it('keeps Context for a DB-backed offer when read by an instance that did not create it', async () => {
    const { dbProvider } = createFakeDbOfferProvider('A1B2C3D4-0000-4000-8000-000000000001');
    const ctx = fullContext();
    const created = (await registry.Create({
      RoomName: 'room-db-ctx',
      TargetUserID: PERSON,
      Mode: 'warm',
      Summary: 'DB summary',
      CallerLabel: 'Caller',
      AgentName: 'Sage',
      InteractionID: 'int-db-1',
      Context: ctx,
      ContextUser: USER,
      Provider: dbProvider,
    }))!;
    const view = ToOfferView(created);
    registry.Clear(); // simulate a peer instance / restart: the DB row survives, process memory does not
    // Simulate SQL Server / PostgreSQL UUID case variation on the replicated wire vs DB reload
    RoomHandoffEngine.Instance.OnRemoteOfferChange({
      Kind: 'offered',
      UserID: PERSON,
      Offer: { ...view, OfferID: view.OfferID.toLowerCase() },
    });

    const fetched = await registry.Get(created.OfferID, USER, dbProvider);
    expect(fetched?.Context).toEqual(ctx);

    const pending = await registry.PendingForUser(PERSON, USER, dbProvider);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.Context).toEqual(ctx);

    const listed = await registry.ListForUser(PERSON, USER, dbProvider);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.Context).toEqual(ctx);

    const byRoom = await registry.ForRoom('room-db-ctx', USER, dbProvider);
    expect(byRoom).toHaveLength(1);
    expect(byRoom[0]?.Context).toEqual(ctx);

    const resolved = await registry.ResolveForUser(created.OfferID, PERSON, 'Accepted', USER, dbProvider);
    expect(resolved.Ok).toBe(true);
    if (resolved.Ok) {
      expect(resolved.Offer.Context).toEqual(ctx);
      expect(ToOfferView(resolved.Offer).Context).toEqual(ctx);
    }
  });

  it('expires remembered Context on the same retention cutoff during Sweep and ignores invalid remote Context', async () => {
    const { dbProvider } = createFakeDbOfferProvider('B1B2C3D4-0000-4000-8000-000000000002');
    const ctx = fullContext();
    const created = (await registry.Create({
      RoomName: 'room-db-expire',
      TargetUserID: PERSON,
      Mode: 'warm',
      Summary: 'DB summary',
      CallerLabel: 'Caller',
      AgentName: 'Sage',
      InteractionID: 'int-db-2',
      Context: ctx,
      ContextUser: USER,
      Provider: dbProvider,
    }))!;
    const view = ToOfferView(created);
    registry.Clear();

    // Invalid remote payload must not poison remembered Context
    const invalidRemoteContext: HandoffContext & { Transcript: string[] } = { Transcript: ['raw'] };
    RoomHandoffEngine.Instance.OnRemoteOfferChange({
      Kind: 'offered',
      UserID: PERSON,
      Offer: { ...view, Context: invalidRemoteContext },
    });
    expect((await registry.Get(created.OfferID, USER, dbProvider))?.Context).toBeUndefined();

    // Valid remote payload seeds remembered Context and survives until past retention cutoff
    RoomHandoffEngine.Instance.OnRemoteOfferChange({ Kind: 'offered', UserID: PERSON, Offer: view });
    const resolved = await registry.ResolveForUser(created.OfferID, PERSON, 'Declined', USER, dbProvider);
    expect(resolved.Ok).toBe(true);
    if (resolved.Ok) {
      expect(resolved.Offer.Context).toEqual(ctx);
    }

    // Past HANDOFF_OFFER_RETENTION_MS (5 minutes), Sweep purges both offers and remembered Context
    registry.SetClock(() => 1_700_000_000_000 + 5 * 60_000 + 1);
    await registry.Sweep(USER, dbProvider);
    const afterRetention = await registry.Get(created.OfferID, USER, dbProvider);
    expect(afterRetention?.Context).toBeUndefined();
  });

  it('rejects raw transcript arrays in HandoffOfferRegistry.Create before storing any offer', async () => {
    const rawTranscriptContext: HandoffContext & { Transcript: string[] } = { Transcript: ['hi'] };
    await expect(
      registry.Create({
        RoomName: 'room-bad',
        TargetUserID: PERSON,
        Mode: 'warm',
        Summary: 'Test',
        CallerLabel: 'Caller',
        AgentName: 'Sage',
        Context: rawTranscriptContext,
      }),
    ).rejects.toThrowError(HandoffContextValidationError);

    expect(await registry.PendingForUser(PERSON)).toHaveLength(0);
  });
});

describe('RoomHandoffEngine Context propagation & runtime guard', () => {
  let engine: RoomHandoffEngine;
  let published: HandoffOfferEvent[];
  let notified: Array<{ Context?: HandoffContext; Summary: string; InteractionID?: string | null }>;
  let handoffEvents: RoomHandoffEvent[];
  let startedAgents: StartRoomAgentRequest[];

  beforeEach(() => {
    vi.useFakeTimers();
    HandoffOfferRegistry.Instance.Clear();
    HandoffOfferRegistry.Instance.Configure({ Provider: undefined, ContextUser: undefined, ResolveContextUser: undefined });
    HandoffOfferRegistry.Instance.SetClock(() => Date.now());
    engine = RoomHandoffEngine.Instance;
    engine.Reset();
    published = [];
    notified = [];
    handoffEvents = [];
    startedAgents = [];
    engine.Configure({
      Presence: { IsParticipantPresent: async () => false },
      Publisher: { Publish: (evt) => published.push(evt) },
      Notifier: {
        NotifyOffer: async (offer) => {
          notified.push({ Context: offer.Context, Summary: offer.Summary, InteractionID: offer.InteractionID });
        },
      },
      AgentStarter: async (req) => {
        startedAgents.push(req);
        return { SessionBridgeID: 'bridge-ctx-2' };
      },
      Observer: {
        OnHandoffEvent: (evt) => {
          handoffEvents.push(evt);
        },
      },
    });
  });

  afterEach(() => {
    engine.Reset();
    vi.useRealTimers();
  });

  it('propagates optional Context end-to-end for user handoffs while reusing top-level Summary and InteractionID', async () => {
    const { agent } = makeAgent();
    const ctx = fullContext();
    const req: HandoffRequest = {
      Mode: 'warm',
      Summary: 'Caller needs account escalation',
      Destination: { Kind: 'user', UserID: PERSON, DisplayName: 'Dana' },
      Context: ctx,
    };

    const result = await engine.RequestHandoff(agent, req);
    await vi.advanceTimersByTimeAsync(0);

    expect(result).toEqual({ Ok: true, Status: 'offered' });
    expect(published[0].Offer.Summary).toBe('Caller needs account escalation');
    expect(published[0].Offer.InteractionID).toBe('int-ctx-100');
    expect(published[0].Offer.Context).toEqual(ctx);
    expect(notified[0]).toEqual({
      Summary: 'Caller needs account escalation',
      InteractionID: 'int-ctx-100',
      Context: ctx,
    });

    const listed = await engine.ListOffersForUser(PERSON);
    expect(listed[0].Context).toEqual(ctx);

    const accepted = await engine.AcceptOffer(listed[0].OfferID, PERSON);
    expect(accepted.Ok).toBe(true);
    if (accepted.Ok) {
      expect(accepted.Offer.Context).toEqual(ctx);
    }

    const offeredEvent = handoffEvents.find((e) => e.EventType === 'Offered');
    expect(offeredEvent?.Details?.Context).toEqual(ctx);
  });

  it('propagates optional Context into StartRoomAgentRequest for agent-to-agent handoffs', async () => {
    const { agent } = makeAgent('ctx-room-agent');
    const ctx = fullContext();
    const result = await engine.RequestHandoff(agent, {
      Mode: 'warm',
      Summary: 'Needs specialist agent',
      Destination: { Kind: 'agent', AgentID: 'agent-2', AgentName: 'Rex' },
      Context: ctx,
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(result).toEqual({ Ok: true, Status: 'agent-joining' });
    expect(startedAgents[0].Context).toEqual(ctx);
  });

  it('rejects requests whose Context contains raw transcript arrays without creating offers or starting flows', async () => {
    const { agent } = makeAgent('ctx-room-reject');
    const rawMessagesContext: HandoffContext & { Messages: Array<{ role: string; text: string }> } = {
      Messages: [{ role: 'user', text: 'raw transcript' }],
    };
    const res = await engine.RequestHandoff(agent, {
      Mode: 'warm',
      Summary: 'Caller wants help',
      Destination: { Kind: 'user', UserID: PERSON, DisplayName: 'Dana' },
      Context: rawMessagesContext,
    });

    expect(res.Ok).toBe(false);
    if (!res.Ok) {
      expect(res.Error).toMatch(/raw transcript arrays/i);
    }
    expect(engine.HasHandoff('ctx-room-reject')).toBe(false);
    expect(published).toHaveLength(0);
    expect(await engine.ListOffersForUser(PERSON)).toHaveLength(0);
  });

  it('preserves backward compatibility when Context is omitted', async () => {
    const { agent } = makeAgent('ctx-room-omitted');
    const result = await engine.RequestHandoff(agent, {
      Mode: 'blind',
      Summary: 'No context passed',
      Destination: { Kind: 'user', UserID: PERSON, DisplayName: 'Dana' },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(result).toEqual({ Ok: true, Status: 'offered' });
    expect(published[0].Offer.Context).toBeUndefined();
    expect('Context' in published[0].Offer).toBe(false);
  });

  it('ignores remote offer changes carrying raw transcript arrays in Context', async () => {
    const { agent } = makeAgent('ctx-room-remote');
    await engine.RequestHandoff(agent, {
      Mode: 'warm',
      Summary: 'Legit offer',
      Destination: { Kind: 'user', UserID: PERSON, DisplayName: 'Dana' },
    });
    const offer = (await engine.ListOffersForUser(PERSON))[0];

    const tamperedContext: HandoffContext & { Transcript: string[] } = { Transcript: ['tampered'] };
    engine.OnRemoteOfferChange({
      Kind: 'updated',
      UserID: PERSON,
      Offer: {
        ...offer,
        Status: 'Accepted',
        Context: tamperedContext,
      },
    });

    // Flow must remain in 'offering' (not transitioned to 'joining')
    expect((await engine.ListOffersForUser(PERSON))[0].Status).toBe('Pending');
  });
});
