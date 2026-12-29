import { describe, expect, it } from 'vitest';
import {
  InspectPublicGuestMeetingGraphQLBody,
  IsMarkedPublicGuestMeetingRequest,
  MarkPublicGuestMeetingRequest,
  NormalizeGraphQLRoutePath,
  PUBLIC_GUEST_MEETING_GRAPHQL_OPERATIONS,
} from '../auth/publicGuestMeetingGate.js';
import { ScopeLimitedPrincipalGuard } from '../auth/scopeLimitedAccess.js';
import type { AppContext } from '../types.js';
import type { Request } from 'express';

describe('Public guest meeting GraphQL AST gate', () => {
  it('allows each of the 5 public guest meeting operations when enabled', () => {
    for (const op of PUBLIC_GUEST_MEETING_GRAPHQL_OPERATIONS) {
      const prefix = op === 'ResolveGuestMeetingPreview' || op === 'PollGuestAdmissionStatus' ? 'query' : 'mutation';
      expect(
        InspectPublicGuestMeetingGraphQLBody(
          { query: `${prefix} PublicGuestOp { ${op} { Success } }` },
          true,
        ),
      ).toBe(true);
    }
  });

  it('rejects all operations when meetingGuestSharing is disabled', () => {
    expect(
      InspectPublicGuestMeetingGraphQLBody(
        { query: 'query { ResolveGuestMeetingPreview(joinCode: "ABC12345") { Success } }' },
        false,
      ),
    ).toBe(false);
  });

  it('rejects host/member operations, batch arrays, aliases smuggling disallowed fields, fragments on root, and introspection', () => {
    const disallowedPayloads: unknown[] = [
      { query: 'query { RunDynamicView(input: { EntityName: "Users" }) { Success } }' },
      { query: 'mutation { CreateInstantMeeting { Success } }' },
      { query: 'mutation { AdmitWaitingRoomEntry(input: { EntryID: "1" }) { Success } }' },
      // Alias smuggling: alias looks public, actual AST Field.name.value is privileged
      { query: 'query { ResolveGuestMeetingPreview: CurrentUser { ID } }' },
      // Mixed root selection smuggling
      { query: 'query { ResolveGuestMeetingPreview(joinCode: "A") { Success } CurrentUser { ID } }' },
      // Introspection smuggling
      { query: 'query { ResolveGuestMeetingPreview(joinCode: "A") { Success } __schema { types { name } } }' },
      { query: 'query { __type(name: "Query") { name } }' },
      // Fragment spread on root
      { query: 'query { ...RootFrag } fragment RootFrag on Query { ResolveGuestMeetingPreview(joinCode: "A") { Success } }' },
      // Subscription
      { query: 'subscription { ResolveGuestMeetingPreview { Success } }' },
      // Batched requests
      [{ query: 'query { ResolveGuestMeetingPreview(joinCode: "A") { Success } }' }],
      // Ambiguous operationName mismatch
      {
        operationName: 'PrivilegedOp',
        query: `
          query GuestOp { ResolveGuestMeetingPreview(joinCode: "A") { Success } }
          query PrivilegedOp { CurrentUser { ID } }
        `,
      },
      // Invalid syntax
      { query: 'query {{{{' },
    ];

    for (const payload of disallowedPayloads) {
      expect(InspectPublicGuestMeetingGraphQLBody(payload, true)).toBe(false);
    }
  });

  it('normalizes GraphQL paths cleanly and uses non-forgeable request symbols', () => {
    expect(NormalizeGraphQLRoutePath('/')).toBe('/');
    expect(NormalizeGraphQLRoutePath('/graphql/?foo=1')).toBe('/graphql');
    expect(NormalizeGraphQLRoutePath('/api/graphql///')).toBe('/api/graphql');

    const req = {} as Request;
    expect(IsMarkedPublicGuestMeetingRequest(req)).toBe(false);
    MarkPublicGuestMeetingRequest(req);
    expect(IsMarkedPublicGuestMeetingRequest(req)).toBe(true);
  });

  it('blocks anonymous guest meeting sessions inside ScopeLimitedPrincipalGuard even when userRecord is absent', async () => {
    const next = async () => 'allowed';
    const ctx: Partial<AppContext> = {
      userPayload: {
        email: '',
        userRecord: undefined,
        sessionId: 'guest-1',
        isAnonymousGuestMeeting: true,
      },
    };
    const info = { parentType: { name: 'Mutation' }, fieldName: 'AdmitWaitingRoomEntry' };
    type GuardArg = Parameters<typeof ScopeLimitedPrincipalGuard>[0];
    await expect(
      ScopeLimitedPrincipalGuard({ context: ctx as GuardArg['context'], info: info as GuardArg['info'], args: {}, root: undefined }, next),
    ).rejects.toThrow(/AdmitWaitingRoomEntry is not available to anonymous guest sessions/);
  });
});
