import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getMetadataStorage } from 'type-graphql';
import type { UserInfo } from '@memberjunction/core';

const h = vi.hoisted(() => ({
  configure: vi.fn(),
  registryConfigure: vi.fn(),
  getSystemUser: vi.fn(),
  listOffersForUser: vi.fn(),
  acceptOffer: vi.fn(),
  declineOffer: vi.fn(),
  notificationConfig: vi.fn(async () => undefined),
  sendNotification: vi.fn(async () => ({ success: true, deliveryChannels: { inApp: true, email: false, sms: false } })),
}));

vi.mock('@memberjunction/ai-bridge-livekit', () => ({
  LoadLiveKitBridge: vi.fn(),
}));

vi.mock('@memberjunction/livekit-room-server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/livekit-room-server')>();
  return {
    ...actual,
    RoomHandoffEngine: {
      Instance: {
        Configure: h.configure,
        ListOffersForUser: h.listOffersForUser,
        AcceptOffer: h.acceptOffer,
        DeclineOffer: h.declineOffer,
      },
    },
    HandoffOfferRegistry: { Instance: { Configure: h.registryConfigure } },
    LiveKitSipService: class {},
  };
});

vi.mock('@memberjunction/generic-database-provider', () => ({
  UserCache: { Instance: { GetSystemUser: h.getSystemUser } },
}));

vi.mock('@memberjunction/notifications', () => ({
  NotificationEngine: { Instance: { Config: h.notificationConfig, SendNotification: h.sendNotification } },
}));

import {
  HandoffContext as GraphQLHandoffContext,
  HandoffOffer,
  HumanHandoffResolver,
  ParseReplicatedHandoffOfferUpdate,
  PubSubHandoffPublisher,
  SetHandoffOfferPublishHook,
  HANDOFF_OFFER_TOPIC,
} from '../resolvers/HumanHandoffResolver';
import { PubSubManager } from '../generic/PubSubManager.js';
import type { AppContext } from '../types.js';
import type { HandoffContext, HandoffOfferView } from '@memberjunction/livekit-room-server';

class TestableHumanHandoffResolver extends HumanHandoffResolver {
  public user: UserInfo | undefined = { ID: 'U1', Name: 'Dana', Email: 'dana@example.com' } as Partial<UserInfo> as UserInfo;
  protected override GetUserFromPayload(): UserInfo | undefined {
    return this.user;
  }
}

const CONTEXT: HandoffContext = {
  EscalationTrigger: 'vip_escalation',
  Verified: true,
  PersonID: 'person-123',
  OrganizationID: 'org-456',
  ConversationID: 'conv-789',
};

const BASE_VIEW: HandoffOfferView = {
  OfferID: 'offer-ctx-1',
  RoomName: 'call-ctx-1',
  Mode: 'warm',
  Summary: 'Needs billing specialist',
  CallerLabel: 'Phone caller ****4444',
  AgentName: 'Sage',
  Status: 'Pending',
  CreatedAt: '2026-10-03T10:00:00.000Z',
  ExpiresAt: '2026-10-03T10:00:45.000Z',
  InteractionID: 'int-ctx-1',
};

describe('HumanHandoffResolver HandoffContext propagation', () => {
  let resolver: TestableHumanHandoffResolver;
  const ctx = {} as AppContext;

  beforeEach(() => {
    resolver = new TestableHumanHandoffResolver();
    h.listOffersForUser.mockReset();
    h.acceptOffer.mockReset();
    h.declineOffer.mockReset();
  });

  it('registers GraphQL HandoffContext object type with only the 5 non-duplicative fields', () => {
    const metadata = getMetadataStorage();
    const contextFields = metadata.fields.filter((f) => f.target === GraphQLHandoffContext).map((f) => f.name).sort();
    expect(contextFields).toEqual([
      'ConversationID',
      'EscalationTrigger',
      'OrganizationID',
      'PersonID',
      'Verified',
    ]);

    const offerContextField = metadata.fields.find((f) => f.target === HandoffOffer && f.name === 'Context');
    expect(offerContextField).toBeDefined();
    expect(offerContextField?.typeOptions.nullable).toBe(true);
  });

  it('propagates optional Context through MyHandoffOffers, AcceptHandoffOffer, and HandoffOfferChanges', async () => {
    const viewWithContext: HandoffOfferView = { ...BASE_VIEW, Context: CONTEXT };
    h.listOffersForUser.mockResolvedValueOnce([viewWithContext]);

    const offers = await resolver.MyHandoffOffers(ctx);
    expect(offers).toEqual([viewWithContext]);
    expect(offers[0].Context).toEqual(CONTEXT);

    h.acceptOffer.mockResolvedValueOnce({ Ok: true, Offer: { ...viewWithContext, Status: 'Accepted' } });
    const accepted = await resolver.AcceptHandoffOffer('offer-ctx-1', ctx);
    expect(accepted).toEqual({
      Success: true,
      RoomName: 'call-ctx-1',
      Offer: { ...viewWithContext, Status: 'Accepted' },
    });

    const change = resolver.HandoffOfferChanges({ UserID: 'U1', Kind: 'offered', Offer: viewWithContext });
    expect(change).toEqual({ Kind: 'offered', Offer: viewWithContext });
    expect(JSON.stringify(change)).not.toContain('"UserID"');
  });

  it('omits Context cleanly when callers do not supply Context (backward compatibility)', async () => {
    h.listOffersForUser.mockResolvedValueOnce([BASE_VIEW]);
    const offers = await resolver.MyHandoffOffers(ctx);
    expect(offers).toEqual([BASE_VIEW]);
    expect('Context' in offers[0]).toBe(false);
  });

  it('rejects raw transcript arrays in toGraphQLOffer / AcceptHandoffOffer defensively', async () => {
    const corruptedContext: HandoffContext & { Transcript: string[] } = { Transcript: ['user: raw message'] };
    const corruptedOffer: HandoffOfferView = {
      ...BASE_VIEW,
      Context: corruptedContext,
    };
    h.acceptOffer.mockResolvedValueOnce({ Ok: true, Offer: corruptedOffer });
    const accepted = await resolver.AcceptHandoffOffer('offer-ctx-1', ctx);
    expect(accepted.Success).toBe(false);
    expect(accepted.RoomName).toBe('');
  });

  it('forwards Context via PubSubHandoffPublisher and validates replicated payloads in ParseReplicatedHandoffOfferUpdate', () => {
    const publish = vi.spyOn(PubSubManager.Instance, 'Publish').mockImplementation(() => undefined);
    const hook = vi.fn();
    SetHandoffOfferPublishHook(hook);

    const viewWithContext: HandoffOfferView = { ...BASE_VIEW, Context: CONTEXT };
    new PubSubHandoffPublisher().Publish({ UserID: 'U1', Kind: 'offered', Offer: viewWithContext });
    expect(publish).toHaveBeenCalledWith(HANDOFF_OFFER_TOPIC, { UserID: 'U1', Kind: 'offered', Offer: viewWithContext });
    expect(hook).toHaveBeenCalledWith(expect.objectContaining({ Offer: viewWithContext }));

    SetHandoffOfferPublishHook(undefined);
    publish.mockRestore();

    const validParsed = ParseReplicatedHandoffOfferUpdate(
      JSON.stringify({ UserID: 'U1', Kind: 'offered', Offer: viewWithContext, SourceServerId: 'other' }),
      'local',
    );
    expect(validParsed?.Offer.Context).toEqual(CONTEXT);

    const nullContextParsed = ParseReplicatedHandoffOfferUpdate(
      JSON.stringify({ UserID: 'U1', Kind: 'offered', Offer: { ...BASE_VIEW, Context: null }, SourceServerId: 'other' }),
      'local',
    );
    expect(nullContextParsed).not.toBeNull();
    expect(nullContextParsed?.Offer.Context).toBeUndefined();

    // Rolling-upgrade / invalid Context must drop Context while preserving the validated offer Status
    const badMessagesParsed = ParseReplicatedHandoffOfferUpdate(
      JSON.stringify({
        UserID: 'U1',
        Kind: 'updated',
        Offer: { ...BASE_VIEW, Status: 'Accepted', Context: { Messages: ['raw'] } },
        SourceServerId: 'other',
      }),
      'local',
    );
    expect(badMessagesParsed).not.toBeNull();
    expect(badMessagesParsed?.Offer.Status).toBe('Accepted');
    expect(badMessagesParsed?.Offer.Context).toBeUndefined();

    const unknownFieldParsed = ParseReplicatedHandoffOfferUpdate(
      JSON.stringify({
        UserID: 'U1',
        Kind: 'updated',
        Offer: { ...BASE_VIEW, Status: 'Accepted', Context: { FutureVersionField: true } },
        SourceServerId: 'other',
      }),
      'local',
    );
    expect(unknownFieldParsed).not.toBeNull();
    expect(unknownFieldParsed?.Offer.Status).toBe('Accepted');
    expect(unknownFieldParsed?.Offer.Context).toBeUndefined();

    // Unknown Status values must still be rejected rather than cast unchecked
    expect(
      ParseReplicatedHandoffOfferUpdate(
        JSON.stringify({
          UserID: 'U1',
          Kind: 'updated',
          Offer: { ...BASE_VIEW, Status: 'BogusStatus' },
          SourceServerId: 'other',
        }),
        'local',
      ),
    ).toBeNull();
  });
});
