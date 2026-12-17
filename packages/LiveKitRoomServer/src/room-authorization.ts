import { BaseSingleton, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { LogError, Metadata, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { LiveKitAgentRoomCoordinator } from './livekit-agent-room-coordinator.js';

export const DEFAULT_SIP_CALL_ROOM_PREFIX = 'call-';
export const SIP_CALL_ROOM_PREFIX = DEFAULT_SIP_CALL_ROOM_PREFIX;

export interface RoomAuthorizationResult {
  Authorized: boolean;
  Reason?: string;
  /** True when the authorized caller is the primary meeting host (`Meeting.HostUserID`). */
  IsMeetingHost?: boolean;
}

export type RoomAuthorizerFn = (
  roomName: string,
  user: UserInfo,
  provider?: IMetadataProvider,
) => Promise<RoomAuthorizationResult>;

/**
 * Decides whether an ANONYMOUS caller owns one of a room's agent sessions. Every anonymous visitor is the ONE shared
 * Anonymous user, so `UserID` cannot tell visitors apart; the per-visitor scope id can, and only the server that
 * stamps it (MJServer: the session conversation's `ExternalID`) can compare it. That server registers this check
 * through {@link RoomAuthorizationService.SetAnonymousSessionOwnerCheck}; this package cannot import it.
 *
 * @param agentSessionIds The agent sessions the room carries (from its interactions, bridges and live roster).
 * @param user The anonymous caller.
 * @returns `true` when the caller owns at least one of them.
 */
export type AnonymousSessionOwnerCheck = (
  agentSessionIds: string[],
  user: UserInfo,
  provider?: IMetadataProvider,
) => Promise<boolean>;

/** Domain-neutral observation and intervention modes evaluated by an observer authorizer hook. */
export type RoomObservationMode = 'observe' | 'whisper' | 'barge';

/** Context supplied to the injectable {@link RoomObserverAuthorizerFn} hook. */
export interface RoomObservationAuthContext {
  /** Target LiveKit room name. */
  RoomName: string;
  /** Authenticated MJ user requesting observation or intervention. */
  User: UserInfo;
  /** Requested observation or intervention mode. */
  Mode: RoomObservationMode;
  /** Optional target participant identity for targeted interventions. */
  TargetParticipantIdentity?: string;
  /** Optional metadata provider for entity lookups inside the authorizer. */
  Provider?: IMetadataProvider;
}

/** Domain-neutral LiveKit token/permission hints returned by an observer authorizer hook. */
export interface RoomObservationGrantedPermissions {
  CanPublish?: boolean;
  CanSubscribe?: boolean;
  CanPublishData?: boolean;
  Hidden?: boolean;
}

/** Authorization result returned by {@link RoomAuthorizationService.AuthorizeRoomObservation}. */
export interface RoomObservationAuthorizationResult extends RoomAuthorizationResult {
  /** Mode evaluated by the authorization check. */
  Mode: RoomObservationMode;
  /** Optional domain-neutral grant permissions returned by the registered authorizer hook. */
  GrantedPermissions?: RoomObservationGrantedPermissions;
}

/** Options accepted by {@link RoomAuthorizationService.AuthorizeRoomObservation}. */
export interface AuthorizeRoomObservationOptions {
  /** Requested observation or intervention mode (defaults to `'observe'`). */
  Mode?: RoomObservationMode;
  /** Optional target participant identity for targeted interventions. */
  TargetParticipantIdentity?: string;
  /** Optional metadata provider passed through to the registered authorizer hook. */
  Provider?: IMetadataProvider;
}

/**
 * Injectable hook that decides whether an authenticated user may observe or intervene in a LiveKit room.
 * Downstream applications register this hook via {@link RoomAuthorizationService.RegisterObserverAuthorizer};
 * when none is registered, {@link RoomAuthorizationService.AuthorizeRoomObservation} fails closed.
 */
export type RoomObserverAuthorizerFn = (
  context: RoomObservationAuthContext,
) => Promise<RoomAuthorizationResult | RoomObservationAuthorizationResult>;

interface MeetingLookupRow {
  ID: string;
  Status: string;
  HostUserID: string;
  AccessPolicy?: string | null;
  WaitingRoomEnabled?: boolean | null;
  LockState?: string | null;
}

interface InteractionLookupRow {
  ID: string;
  Status: string;
  AgentSessionID: string | null;
}

interface OfferLookupRow {
  ID: string;
  Status: string;
  TargetUserID: string;
}

interface BridgeLookupRow {
  ID: string;
  AgentSessionID: string;
}

interface ParticipantLookupRow {
  ID: string;
  InviteStatus: string;
  UserID: string;
  Role?: string | null;
  BannedAt?: string | Date | null;
}

interface AgentSessionLookupRow {
  ID: string;
  UserID: string;
}

/**
 * Service enforcing per-room authorization for LiveKit rooms.
 *
 * Rules:
 * 1. Rooms tied to an `MJ: Meetings` record:
 *    - Cancelled meetings refuse access.
 *    - Host user (`meeting.HostUserID`) is granted access.
 *    - Meeting participants (`MJ: Meeting Participants` where `UserID = user.ID`):
 *      - If `InviteStatus === 'Declined'`, access is refused.
 *      - If `InviteStatus` is `'Invited'`, `'Accepted'`, or `'Tentative'`, access is granted.
 *    - Non-participants are refused access.
 *
 * 2. Rooms tied to an `MJ: Interactions` record OR starting with the SIP call prefix (`call-`):
 *    - Never ad-hoc.
 *    - User who has an `Accepted` offer for this room is granted access.
 *    - User who started it (the Interaction's agent-session owner) is granted access.
 *    - An anonymous visitor is granted access only to a room whose agent session it owns by scope, as the
 *      registered {@link AnonymousSessionOwnerCheck} decides; offers and `UserID` matches never admit one.
 *    - Otherwise access is refused.
 *
 * 3. Rooms tied to an `MJ: Interaction Offers` record:
 *    - User must be the `TargetUserID` AND have `Status === 'Accepted'`.
 *    - Otherwise access is refused.
 *
 * 4. Ad-hoc rooms:
 *    - Only rooms with NO Meeting, NO Interaction, and NO Offer row (and not starting with `call-`)
 *      are ad-hoc and open to authenticated users.
 */
export class RoomAuthorizationService extends BaseSingleton<RoomAuthorizationService> {
  private authorizerOverride?: RoomAuthorizerFn;
  private anonymousSessionOwnerCheck?: AnonymousSessionOwnerCheck;
  private observerAuthorizer?: RoomObserverAuthorizerFn;
  private sipRoomPrefix: string = (process.env.LIVEKIT_SIP_ROOM_PREFIX ?? DEFAULT_SIP_CALL_ROOM_PREFIX).trim() || DEFAULT_SIP_CALL_ROOM_PREFIX;

  public constructor() {
    super();
  }

  public static get Instance(): RoomAuthorizationService {
    return RoomAuthorizationService.getInstance<RoomAuthorizationService>();
  }

  /**
   * Sets an authorizer override for testing or specialized harnesses.
   */
  public SetAuthorizerForTesting(fn?: RoomAuthorizerFn): void {
    this.authorizerOverride = fn;
  }

  /**
   * Registers how an anonymous caller's ownership of an agent session is decided (MJ#6044). With none registered,
   * every anonymous caller is refused the call and agent-session rooms of rule 2 — failing closed.
   */
  public SetAnonymousSessionOwnerCheck(check?: AnonymousSessionOwnerCheck): void {
    this.anonymousSessionOwnerCheck = check;
  }

  /**
   * Registers an application-level authorizer for room observation and intervention requests.
   * With none registered (or when cleared with `undefined`), {@link AuthorizeRoomObservation} fails closed.
   */
  public RegisterObserverAuthorizer(fn?: RoomObserverAuthorizerFn): void {
    this.observerAuthorizer = fn;
  }

  /**
   * Authorizes whether the given user may observe or intervene in the specified LiveKit room.
   * Always fails closed when unauthenticated, anonymous, given an empty room name, when no observer
   * authorizer hook is registered, or when the registered hook denies or throws.
   */
  public async AuthorizeRoomObservation(
    roomName: string,
    user: UserInfo,
    options?: AuthorizeRoomObservationOptions,
  ): Promise<RoomObservationAuthorizationResult> {
    const mode: RoomObservationMode = options?.Mode ?? 'observe';
    if (!user || !user.ID) {
      return { Authorized: false, Mode: mode, Reason: 'User is not authenticated.' };
    }
    if (user.IsMagicLinkAnonymous) {
      return { Authorized: false, Mode: mode, Reason: 'Anonymous callers are not permitted to observe rooms.' };
    }
    const trimmedRoom = roomName.trim();
    if (!trimmedRoom) {
      return { Authorized: false, Mode: mode, Reason: 'Room name cannot be empty.' };
    }
    if (!this.observerAuthorizer) {
      return {
        Authorized: false,
        Mode: mode,
        Reason: 'Room observation is disabled: no observer authorizer is registered.',
      };
    }

    try {
      const decision = await this.observerAuthorizer({
        RoomName: trimmedRoom,
        User: user,
        Mode: mode,
        TargetParticipantIdentity: options?.TargetParticipantIdentity,
        Provider: options?.Provider,
      });
      if (!decision || decision.Authorized !== true) {
        return {
          Authorized: false,
          Mode: mode,
          Reason: decision?.Reason ?? 'Observer authorization denied.',
        };
      }
      const granted = 'GrantedPermissions' in decision ? decision.GrantedPermissions : undefined;
      return {
        Authorized: true,
        Mode: mode,
        Reason: decision.Reason,
        GrantedPermissions: granted,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      LogError(`[RoomAuthorizationService] Observer authorizer failed for room '${trimmedRoom}': ${msg}`);
      return {
        Authorized: false,
        Mode: mode,
        Reason: 'Observer authorization failed.',
      };
    }
  }

  /**
   * Sets or resets the SIP call room prefix (e.g. to match LiveKitSipTelephonyService.roomPrefix).
   */
  public SetSipRoomPrefix(prefix?: string): void {
    this.sipRoomPrefix = (prefix ?? process.env.LIVEKIT_SIP_ROOM_PREFIX ?? DEFAULT_SIP_CALL_ROOM_PREFIX).trim() || DEFAULT_SIP_CALL_ROOM_PREFIX;
  }

  /**
   * Gets the active SIP call room prefix.
   */
  public get SipRoomPrefix(): string {
    return this.sipRoomPrefix;
  }

  /**
   * Authorizes whether the given user may access the specified LiveKit room.
   */
  public async AuthorizeRoomAccess(
    roomName: string,
    user: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<RoomAuthorizationResult> {
    if (!user || !user.ID) {
      return { Authorized: false, Reason: 'User is not authenticated.' };
    }

    if (this.authorizerOverride) {
      return await this.authorizerOverride(roomName, user, provider);
    }

    const trimmedRoom = roomName.trim();
    if (!trimmedRoom) {
      return { Authorized: false, Reason: 'Room name cannot be empty.' };
    }

    const escapedRoom = EscapeSQLString(trimmedRoom);
    const escapedUserID = EscapeSQLString(user.ID);

    const effectiveProvider = provider ?? Metadata.Provider;
    const systemUser = effectiveProvider ? await WellKnownUserSource.Instance.GetSystemUser(effectiveProvider) : null;
    const lookupUser = systemUser ?? user;

    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();

    try {
      // Batch initial lookups for Meetings, Interactions, Interaction Offers, and Agent Session Bridges
      // using the privileged lookupUser so RLS filters (e.g. on MJ: Meetings) never hide an existing
      // meeting and cause authorization to fall through to the ad-hoc room branch.
      const [meetingResult, interactionResult, offerResult, bridgeResult] = await rv.RunViews<
        MeetingLookupRow | InteractionLookupRow | OfferLookupRow | BridgeLookupRow
      >(
        [
          {
            EntityName: 'MJ: Meetings',
            ExtraFilter: `RoomName = '${escapedRoom}'`,
            Fields: ['ID', 'Status', 'HostUserID', 'AccessPolicy', 'WaitingRoomEnabled', 'LockState'],
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Interactions',
            ExtraFilter: `RoomName = '${escapedRoom}'`,
            Fields: ['ID', 'Status', 'AgentSessionID'],
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: Interaction Offers',
            ExtraFilter: `RoomName = '${escapedRoom}'`,
            Fields: ['ID', 'Status', 'TargetUserID'],
            ResultType: 'simple',
          },
          {
            EntityName: 'MJ: AI Agent Session Bridges',
            ExtraFilter: `ExternalConnectionID = '${escapedRoom}' AND Status = 'Active'`,
            Fields: ['ID', 'AgentSessionID'],
            ResultType: 'simple',
          },
        ],
        lookupUser,
      );

      if (!meetingResult.Success) {
        LogError(`[RoomAuthorizationService] Error querying MJ: Meetings for room '${trimmedRoom}': ${meetingResult.ErrorMessage}`);
        return { Authorized: false, Reason: 'Error verifying meeting authorization.' };
      }

      if (!interactionResult.Success) {
        LogError(`[RoomAuthorizationService] Error querying MJ: Interactions for room '${trimmedRoom}': ${interactionResult.ErrorMessage}`);
        return { Authorized: false, Reason: 'Error verifying interaction authorization.' };
      }

      if (!offerResult.Success) {
        LogError(`[RoomAuthorizationService] Error querying MJ: Interaction Offers for room '${trimmedRoom}': ${offerResult.ErrorMessage}`);
        return { Authorized: false, Reason: 'Error verifying interaction offer authorization.' };
      }

      if (!bridgeResult.Success) {
        LogError(`[RoomAuthorizationService] Error querying MJ: AI Agent Session Bridges for room '${trimmedRoom}': ${bridgeResult.ErrorMessage}`);
        return { Authorized: false, Reason: 'Error verifying agent bridge authorization.' };
      }

      const meetings = (meetingResult.Results ?? []) as MeetingLookupRow[];
      const interactions = (interactionResult.Results ?? []) as InteractionLookupRow[];
      const offers = (offerResult.Results ?? []) as OfferLookupRow[];
      const bridges = (bridgeResult.Results ?? []) as BridgeLookupRow[];
      const activeRoster = LiveKitAgentRoomCoordinator.Instance.GetAgentsInRoom(trimmedRoom);

      const agentSessionIDs = new Set<string>();
      for (const i of interactions) {
        if (i.AgentSessionID) agentSessionIDs.add(i.AgentSessionID);
      }
      for (const b of bridges) {
        if (b.AgentSessionID) agentSessionIDs.add(b.AgentSessionID);
      }
      for (const r of activeRoster) {
        if (r.AgentSessionID) agentSessionIDs.add(r.AgentSessionID);
      }

      // 1. Check if room is tied to an MJ: Meetings record
      if (meetings.length > 0) {
        // Anonymous magic-link sessions share the single Anonymous principal and MUST enter meetings
        // exclusively through GuestMeetingResolver (waiting room / passcode / scoped guest token).
        if (user.IsMagicLinkAnonymous) {
          return {
            Authorized: false,
            Reason: 'Anonymous magic-link sessions cannot authorize meeting rooms directly; use guest meeting admission.',
          };
        }

        const meeting = meetings[0];
        if (meeting.Status === 'Cancelled') {
          return { Authorized: false, Reason: 'Meeting is cancelled.' };
        }

        if (UUIDsEqual(meeting.HostUserID, user.ID)) {
          return { Authorized: true, IsMeetingHost: true };
        }

        const participantResult = await rv.RunView<ParticipantLookupRow>(
          {
            EntityName: 'MJ: Meeting Participants',
            ExtraFilter: `MeetingID = '${EscapeSQLString(meeting.ID)}' AND UserID = '${escapedUserID}'`,
            Fields: ['ID', 'InviteStatus', 'UserID', 'Role', 'BannedAt'],
            ResultType: 'simple',
          },
          lookupUser,
        );

        if (!participantResult.Success) {
          LogError(`[RoomAuthorizationService] Error querying MJ: Meeting Participants for meeting '${meeting.ID}': ${participantResult.ErrorMessage}`);
          return { Authorized: false, Reason: 'Error verifying participant authorization.' };
        }

        const participants = (participantResult.Results ?? []) as ParticipantLookupRow[];
        if (participants.length > 0) {
          const participant = participants[0];
          if (participant.BannedAt != null) {
            return { Authorized: false, Reason: 'Participant is banned from this meeting.' };
          }
          if (participant.InviteStatus === 'Declined') {
            return { Authorized: false, Reason: 'User declined the invitation to this meeting.' };
          }
          if (meeting.LockState === 'Locked' && participant.Role !== 'Host' && participant.Role !== 'CoHost') {
            return { Authorized: false, Reason: 'Meeting is locked by the host.' };
          }
          return { Authorized: true };
        }

        if (meeting.LockState === 'Locked') {
          return { Authorized: false, Reason: 'Meeting is locked by the host.' };
        }

        return { Authorized: false, Reason: 'User is not a host or participant in this meeting.' };
      }

      // 2. Check if room is tied to an Interaction, has active agent sessions (e.g. web agent rooms), or has a SIP call prefix (never ad-hoc)
      const isSipCallRoom = trimmedRoom.startsWith(this.sipRoomPrefix);
      if (interactions.length > 0 || isSipCallRoom || agentSessionIDs.size > 0) {
        // An anonymous visitor is decided apart: every one is the ONE shared Anonymous user, so neither an offer's
        // TargetUserID match below nor an owner's UserID match tells visitors apart — either would admit every
        // visitor to every visitor's session room (MJ#6044). Its own agent-session room is still its to join
        // (Explorer's LiveKit room serves an anonymous magic-link invitee too), by the per-visitor scope check.
        if (user.IsMagicLinkAnonymous) {
          return this.authorizeAnonymousOwner(trimmedRoom, [...agentSessionIDs], user, provider);
        }

        // User with an Accepted offer for it
        const hasAcceptedOffer = offers.some(
          (o) => UUIDsEqual(o.TargetUserID, user.ID) && o.Status === 'Accepted',
        );
        if (hasAcceptedOffer) {
          return { Authorized: true };
        }

        // User who started it (the Interaction's or Agent Session's owner).
        if (agentSessionIDs.size > 0) {
          const filter = [...agentSessionIDs].map((id) => `ID = '${EscapeSQLString(id)}'`).join(' OR ');
          const sessionResult = await rv.RunView<AgentSessionLookupRow>(
            {
              EntityName: 'MJ: AI Agent Sessions',
              ExtraFilter: filter,
              Fields: ['ID', 'UserID'],
              ResultType: 'simple',
            },
            lookupUser,
          );

          if (!sessionResult.Success) {
            LogError(`[RoomAuthorizationService] Error querying MJ: AI Agent Sessions for room '${trimmedRoom}': ${sessionResult.ErrorMessage}`);
            return { Authorized: false, Reason: 'Error verifying session authorization.' };
          }

          const sessions = (sessionResult.Results ?? []) as AgentSessionLookupRow[];
          if (sessions.some((s) => UUIDsEqual(s.UserID, user.ID))) {
            return { Authorized: true };
          }
        }

        return { Authorized: false, Reason: 'User is not authorized to access this call or agent session room.' };
      }

      // 3. Rooms tied to an MJ: Interaction Offers record
      if (offers.length > 0) {
        const acceptedOffer = offers.find(
          (o) => UUIDsEqual(o.TargetUserID, user.ID) && o.Status === 'Accepted',
        );
        if (acceptedOffer) {
          return { Authorized: true };
        }
        return { Authorized: false, Reason: 'User has not accepted a handoff offer for this room.' };
      }

      // 4. Ad-hoc rooms: only rooms with no Meeting, no Interaction, no Agent Session, and no Offer row
      return { Authorized: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`[RoomAuthorizationService] Unexpected error authorizing room '${trimmedRoom}': ${msg}`);
      return { Authorized: false, Reason: `Internal authorization error: ${msg}` };
    }
  }

  /**
   * Rule 2 for an anonymous caller. Neither the offer's `TargetUserID` nor a session's `UserID` can tell anonymous
   * visitors apart (each is the shared Anonymous user), so the only grant is owning one of the room's agent
   * sessions by scope, as the registered {@link AnonymousSessionOwnerCheck} decides. No session to own, no check
   * registered, or a check that fails: refused.
   */
  private async authorizeAnonymousOwner(
    roomName: string,
    agentSessionIds: string[],
    user: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<RoomAuthorizationResult> {
    const refused: RoomAuthorizationResult = { Authorized: false, Reason: 'Anonymous visitors may join only the agent session rooms they started.' };
    if (agentSessionIds.length === 0 || !this.anonymousSessionOwnerCheck) {
      return refused;
    }
    try {
      return (await this.anonymousSessionOwnerCheck(agentSessionIds, user, provider)) ? { Authorized: true } : refused;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[RoomAuthorizationService] Anonymous session-owner check failed for room '${roomName}' (visitor ${user.AnonymousVisitorID ?? 'unknown'}): ${message}`);
      return refused;
    }
  }
}
