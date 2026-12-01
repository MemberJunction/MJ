/**
 * @fileoverview Who may get a token for a live (LiveKit) room.
 *
 * Line-specific version of next's `RoomAuthorizationService` (#5042). This line has no Meetings,
 * Interactions or Interaction Offers, so a room is tied to people only through agent sessions and
 * 'Live Room Invite' notifications:
 *
 * - A room with no live agent bridge is ad-hoc and open, as on next.
 * - A room with a live agent bridge admits the owner of an agent session in it, and any user who
 *   holds a 'Live Room Invite' notification for it.
 * - Any lookup failure denies.
 *
 * Lookups run as the system user so a caller's own read permissions cannot hide the rows the
 * decision depends on.
 *
 * @module @memberjunction/server/resolvers/roomAccess
 */

import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';

export interface RoomAccessResult {
  Authorized: boolean;
  Reason?: string;
}

/** Bridge statuses during which an agent holds the room. */
const LIVE_BRIDGE_STATUSES = ['Pending', 'Connecting', 'Connected'];

/** Notification type the invite mutation sends; its ResourceConfiguration is `{ type: 'meet-room', room }`. */
export const LIVE_ROOM_INVITE_TYPE = 'Live Room Invite';

/** Newest invites read per check. ponytail: a user with more live-room invites than this re-invites to join. */
const MAX_INVITES_READ = 500;

/** True when a notification's ResourceConfiguration JSON names `roomName` as a meet-room. Pure. */
export function IsInviteForRoom(resourceConfiguration: string | null, roomName: string): boolean {
  if (!resourceConfiguration) {
    return false;
  }
  try {
    const config = JSON.parse(resourceConfiguration) as { type?: unknown; room?: unknown };
    return config.type === 'meet-room' && config.room === roomName;
  } catch {
    return false; // not JSON, so not an invite this check can honour
  }
}

/**
 * The access decision from the looked-up facts. Pure.
 *
 * @param userId the caller
 * @param hasLiveAgent whether a live agent bridge holds the room
 * @param sessionOwnerIds owners of the agent sessions in the room
 * @param invited whether the caller holds an invite for the room
 */
export function DecideRoomAccess(userId: string, hasLiveAgent: boolean, sessionOwnerIds: readonly string[], invited: boolean): RoomAccessResult {
  if (!hasLiveAgent) {
    return { Authorized: true };
  }
  if (sessionOwnerIds.some((id) => UUIDsEqual(id, userId))) {
    return { Authorized: true };
  }
  if (invited) {
    return { Authorized: true };
  }
  return { Authorized: false, Reason: 'You are not a participant in this room.' };
}

/** Agent session ids of the live bridges in a room, or null when the lookup fails. */
async function liveAgentSessionIds(rv: RunView, roomName: string, systemUser: UserInfo): Promise<string[] | null> {
  const statuses = LIVE_BRIDGE_STATUSES.map((s) => `'${s}'`).join(',');
  const res = await rv.RunView<{ AgentSessionID: string }>(
    {
      EntityName: 'MJ: AI Agent Session Bridges',
      ExtraFilter: `ExternalConnectionID = '${EscapeSQLString(roomName)}' AND Status IN (${statuses})`,
      Fields: ['AgentSessionID'],
      ResultType: 'simple',
    },
    systemUser,
  );
  if (!res.Success) {
    LogError(`[RoomAccess] Could not read agent bridges for room '${roomName}': ${res.ErrorMessage ?? 'unknown'}`);
    return null;
  }
  return (res.Results ?? []).map((r) => r.AgentSessionID).filter((id) => !!id);
}

/** Owners of the given agent sessions, or null when the lookup fails. */
async function sessionOwnerIds(rv: RunView, sessionIds: readonly string[], systemUser: UserInfo): Promise<string[] | null> {
  const ids = sessionIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
  const res = await rv.RunView<{ UserID: string }>(
    { EntityName: 'MJ: AI Agent Sessions', ExtraFilter: `ID IN (${ids})`, Fields: ['UserID'], ResultType: 'simple' },
    systemUser,
  );
  if (!res.Success) {
    LogError(`[RoomAccess] Could not read agent sessions: ${res.ErrorMessage ?? 'unknown'}`);
    return null;
  }
  return (res.Results ?? []).map((r) => r.UserID);
}

/** Whether the user holds a live-room invite for the room, or null when the lookup fails. */
async function holdsInvite(rv: RunView, roomName: string, user: UserInfo, systemUser: UserInfo): Promise<boolean | null> {
  const res = await rv.RunView<{ ResourceConfiguration: string | null }>(
    {
      EntityName: 'MJ: User Notifications',
      ExtraFilter: `UserID = '${EscapeSQLString(user.ID)}' AND NotificationType = '${EscapeSQLString(LIVE_ROOM_INVITE_TYPE)}'`,
      Fields: ['ResourceConfiguration'],
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: MAX_INVITES_READ,
      ResultType: 'simple',
    },
    systemUser,
  );
  if (!res.Success) {
    LogError(`[RoomAccess] Could not read live-room invites for user ${user.ID}: ${res.ErrorMessage ?? 'unknown'}`);
    return null;
  }
  return (res.Results ?? []).some((n) => IsInviteForRoom(n.ResourceConfiguration, roomName));
}

/** Decides whether `user` may get a token for, start an agent in, or invite people to `roomName`. */
export async function AuthorizeRoomAccess(roomName: string, user: UserInfo | undefined, provider: IMetadataProvider): Promise<RoomAccessResult> {
  if (!user?.ID) {
    return { Authorized: false, Reason: 'User is not authenticated.' };
  }
  const room = roomName?.trim();
  if (!room) {
    return { Authorized: false, Reason: 'Room name cannot be empty.' };
  }
  const systemUser = UserCache.Instance.GetSystemUser();
  if (!systemUser) {
    LogError('[RoomAccess] System user not found; denying room access.');
    return { Authorized: false, Reason: 'Room access could not be verified.' };
  }
  const denied: RoomAccessResult = { Authorized: false, Reason: 'Room access could not be verified.' };
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const sessionIds = await liveAgentSessionIds(rv, room, systemUser);
    if (sessionIds === null) {
      return denied;
    }
    if (sessionIds.length === 0) {
      return DecideRoomAccess(user.ID, false, [], false);
    }
    const owners = await sessionOwnerIds(rv, sessionIds, systemUser);
    if (owners === null) {
      return denied;
    }
    if (owners.some((id) => UUIDsEqual(id, user.ID))) {
      return DecideRoomAccess(user.ID, true, owners, false);
    }
    const invited = await holdsInvite(rv, room, user, systemUser);
    if (invited === null) {
      return denied;
    }
    return DecideRoomAccess(user.ID, true, owners, invited);
  } catch (e) {
    LogError(`[RoomAccess] Unexpected error checking room '${room}': ${e instanceof Error ? e.message : String(e)}`);
    return denied;
  }
}
