import { describe, it, expect, vi } from 'vitest';
import { Subject } from 'rxjs';
import {
  GraphQLHandoffClient,
  type HandoffContext,
  type HandoffOfferChange,
  type HandoffOfferInfo,
} from '../graphQLHandoffClient';
import type { GraphQLDataProvider } from '../graphQLDataProvider';

const CONTEXT: HandoffContext = {
  EscalationTrigger: 'billing_dispute',
  Verified: true,
  PersonID: 'person-1',
  OrganizationID: 'org-1',
  ConversationID: 'conv-1',
};

const BASE_OFFER: HandoffOfferInfo = {
  OfferID: 'offer-ctx-1',
  RoomName: 'call-ctx-1',
  Mode: 'warm',
  Summary: 'Customer asked for billing escalation',
  CallerLabel: 'Phone caller ****0123',
  AgentName: 'Sage',
  Status: 'Pending',
  CreatedAt: '2026-10-03T10:00:00.000Z',
  ExpiresAt: '2026-10-03T10:00:45.000Z',
  InteractionID: 'int-123',
};

interface MockHandoffContextWire {
  EscalationTrigger?: string | null;
  Verified?: boolean | null;
  PersonID?: string | null;
  OrganizationID?: string | null;
  ConversationID?: string | null;
}

interface MockHandoffOfferWire extends Omit<HandoffOfferInfo, 'Context'> {
  Context?: HandoffContext | MockHandoffContextWire | null;
}

interface MockHandoffGqlReply {
  MyHandoffOffers?: MockHandoffOfferWire[];
  AcceptHandoffOffer?: {
    Success: boolean;
    ErrorMessage?: string;
    RoomName: string;
    Offer?: MockHandoffOfferWire;
  };
}

interface MockHandoffSubscriptionEvent {
  HandoffOfferChanges?: {
    Kind: HandoffOfferChange['Kind'];
    Offer: MockHandoffOfferWire;
  };
}

interface MockGraphQLCall {
  query: string;
  variables: Record<string, string | number | boolean | null | undefined>;
}

function makeProvider(reply: MockHandoffGqlReply, subscription?: Subject<MockHandoffSubscriptionEvent>) {
  const calls: MockGraphQLCall[] = [];
  const subscribeMock = vi.fn(() => subscription ?? new Subject<MockHandoffSubscriptionEvent>());
  const providerStub: Partial<GraphQLDataProvider> = {
    ExecuteGQL: vi.fn(async (query: string, variables: Record<string, string | number | boolean | null | undefined>) => {
      calls.push({ query, variables });
      return reply;
    }),
    Subscribe: subscribeMock,
  };
  const provider = providerStub as GraphQLDataProvider;
  return { provider, calls, subscribeMock };
}

describe('GraphQLHandoffClient HandoffContext support', () => {
  it('selects optional Context fields in GetMyOffers, AcceptOffer, and ObserveOfferChanges queries', async () => {
    const wire = new Subject<MockHandoffSubscriptionEvent>();
    const { provider, calls, subscribeMock } = makeProvider(
      {
        MyHandoffOffers: [{ ...BASE_OFFER, Context: CONTEXT }],
        AcceptHandoffOffer: { Success: true, RoomName: 'call-ctx-1', Offer: { ...BASE_OFFER, Status: 'Accepted', Context: CONTEXT } },
      },
      wire,
    );
    const client = new GraphQLHandoffClient(provider);

    await client.GetMyOffers();
    await client.AcceptOffer('offer-ctx-1');
    client.ObserveOfferChanges().subscribe();

    const subCall = subscribeMock.mock.calls[0]?.[0] ?? '';
    for (const gqlText of [calls[0].query, calls[1].query, subCall]) {
      expect(gqlText).toContain('Context');
      expect(gqlText).toContain('EscalationTrigger');
      expect(gqlText).toContain('Verified');
      expect(gqlText).toContain('PersonID');
      expect(gqlText).toContain('OrganizationID');
      expect(gqlText).toContain('ConversationID');
    }
  });

  it('returns populated Context alongside top-level Summary and InteractionID across GetMyOffers, AcceptOffer, and ObserveOfferChanges', async () => {
    const wire = new Subject<MockHandoffSubscriptionEvent>();
    const offerWithContext: HandoffOfferInfo = { ...BASE_OFFER, Context: CONTEXT };
    const { provider } = makeProvider(
      {
        MyHandoffOffers: [offerWithContext],
        AcceptHandoffOffer: { Success: true, RoomName: 'call-ctx-1', Offer: { ...offerWithContext, Status: 'Accepted' } },
      },
      wire,
    );
    const client = new GraphQLHandoffClient(provider);

    const offers = await client.GetMyOffers();
    expect(offers).toEqual([offerWithContext]);
    expect(offers[0].Summary).toBe('Customer asked for billing escalation');
    expect(offers[0].InteractionID).toBe('int-123');
    expect(offers[0].Context).toEqual(CONTEXT);

    const accepted = await client.AcceptOffer('offer-ctx-1');
    expect(accepted.Success).toBe(true);
    expect(accepted.Offer?.Context).toEqual(CONTEXT);

    const changes: HandoffOfferChange[] = [];
    client.ObserveOfferChanges().subscribe((c) => changes.push(c));
    wire.next({ HandoffOfferChanges: { Kind: 'offered', Offer: offerWithContext } });
    expect(changes).toHaveLength(1);
    expect(changes[0].Offer.Context).toEqual(CONTEXT);
  });

  it('normalizes GraphQL null Context and null optional Context sub-fields without breaking callers omitting Context', async () => {
    const wire = new Subject<MockHandoffSubscriptionEvent>();
    const { provider } = makeProvider(
      {
        MyHandoffOffers: [
          { ...BASE_OFFER, Context: null },
          {
            ...BASE_OFFER,
            OfferID: 'offer-partial',
            Context: {
              EscalationTrigger: 'manual',
              Verified: null,
              PersonID: null,
              OrganizationID: null,
              ConversationID: 'conv-only',
            },
          },
        ],
      },
      wire,
    );
    const client = new GraphQLHandoffClient(provider);
    const offers = await client.GetMyOffers();

    expect(offers[0]).toEqual(BASE_OFFER);
    expect('Context' in offers[0]).toBe(false);
    expect(offers[1].Context).toEqual({
      EscalationTrigger: 'manual',
      ConversationID: 'conv-only',
    });

    const changes: HandoffOfferChange[] = [];
    client.ObserveOfferChanges().subscribe((c) => changes.push(c));
    wire.next({ HandoffOfferChanges: { Kind: 'updated', Offer: { ...BASE_OFFER, Status: 'Declined', Context: null } } });
    expect('Context' in changes[0].Offer).toBe(false);
  });
});
