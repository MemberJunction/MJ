/**
 * The one convention for associating a saved MJ Meet whiteboard artifact with its meeting.
 *
 * The save side (`MJLiveKitRoomComponent`) writes the meeting id in two places:
 * - **Structured**: the `MJ: Artifact Versions.Configuration` JSON, under
 *   {@link WHITEBOARD_ARTIFACT_MEETING_ID_KEY} / {@link WHITEBOARD_ARTIFACT_ROOM_NAME_KEY}.
 * - **Queryable**: a stable marker token in `MJ: Artifacts.Description`
 *   ({@link BuildWhiteboardArtifactMeetingMarker}) so the recap can find a meeting's boards with one
 *   artifact query instead of parsing JSON server-side.
 *
 * The read side (`MJMeetingReplayComponent`) queries by the marker first and falls back to the legacy
 * `Whiteboard snapshot from room <name>` description for boards saved before the marker existed.
 *
 * The marker deliberately avoids `[`, `%` and `_` so it is a literal under both SQL Server and
 * PostgreSQL `LIKE`, and is lower-cased because PostgreSQL `LIKE` is case-sensitive while SQL Server
 * returns UUIDs upper-case.
 */

/**
 * The canonical `MJ: Artifact Types.ID` of the Whiteboard artifact type (`metadata/artifact-types/.artifact-types.json`).
 * The ONE constant both the save side and the recap lookup use, so they can never filter different types.
 */
export const MJ_WHITEBOARD_ARTIFACT_TYPE_ID = 'D37C0785-C5FD-42B4-9442-D48B076E2BA4';

/** `Configuration` JSON key holding the meeting id on a whiteboard artifact version. */
export const WHITEBOARD_ARTIFACT_MEETING_ID_KEY = 'meetMeetingID';
/** `Configuration` JSON key holding the LiveKit room name on a whiteboard artifact version. */
export const WHITEBOARD_ARTIFACT_ROOM_NAME_KEY = 'meetRoomName';
/** Prefix of the queryable meeting marker embedded in the artifact description. */
export const WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX = 'meet-meeting-id:';

/** Builds the queryable meeting marker (`meet-meeting-id:<lower-case id>`), or `null` for a blank id. */
export function BuildWhiteboardArtifactMeetingMarker(meetingId: string | null | undefined): string | null {
  const id = (meetingId ?? '').trim().toLowerCase();
  return id ? `${WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX}${id}` : null;
}

/** Builds the artifact description for a meeting whiteboard snapshot (legacy room phrase + marker). */
export function BuildWhiteboardArtifactDescription(
  roomName: string | null | undefined,
  meetingId: string | null | undefined,
): string {
  const base = BuildLegacyWhiteboardArtifactDescription(roomName) ?? 'Meeting whiteboard snapshot';
  const marker = BuildWhiteboardArtifactMeetingMarker(meetingId);
  return marker ? `${base} (${marker})` : base;
}

/** Structured association written into the artifact version `Configuration` JSON. */
export interface WhiteboardArtifactMeetingAssociation {
  meetMeetingID?: string;
  meetRoomName?: string;
}

/** Builds the structured association object for the version `Configuration` JSON (omits blank values). */
export function BuildWhiteboardArtifactAssociation(
  meetingId: string | null | undefined,
  roomName: string | null | undefined,
): WhiteboardArtifactMeetingAssociation {
  const association: WhiteboardArtifactMeetingAssociation = {};
  const id = (meetingId ?? '').trim();
  const room = (roomName ?? '').trim();
  if (id) {
    association.meetMeetingID = id;
  }
  if (room) {
    association.meetRoomName = room;
  }
  return association;
}

/** Extracts the meeting id from an artifact description marker, or `null` when absent. */
export function ParseWhiteboardArtifactMeetingMarker(description: string | null | undefined): string | null {
  const text = (description ?? '').toLowerCase();
  const start = text.indexOf(WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX);
  if (start < 0) {
    return null;
  }
  const rest = text.slice(start + WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX.length);
  let end = 0;
  while (end < rest.length && /[0-9a-f-]/.test(rest[end])) {
    end++;
  }
  return end > 0 ? rest.slice(0, end) : null;
}

/**
 * The exact description boards were saved with before the meeting marker existed (`Whiteboard snapshot from room
 * <name>`), or `null` for a blank room name.
 */
export function BuildLegacyWhiteboardArtifactDescription(roomName: string | null | undefined): string | null {
  const room = (roomName ?? '').trim();
  return room ? `Whiteboard snapshot from room ${room}` : null;
}

/**
 * Whether a saved whiteboard artifact belongs to a meeting. A marked artifact belongs only to the meeting its marker
 * names. An UNMARKED artifact (saved before the marker existed) belongs only when its description is exactly the
 * legacy phrase for this meeting's room, so a board from another room whose name merely contains this one, or one
 * already associated with another meeting, never leaks into this recap.
 */
export function IsWhiteboardArtifactForMeeting(
  description: string | null | undefined,
  meetingId: string | null | undefined,
  roomName: string | null | undefined,
): boolean {
  const marked = ParseWhiteboardArtifactMeetingMarker(description);
  if (marked) {
    const id = (meetingId ?? '').trim().toLowerCase();
    return Boolean(id) && marked === id;
  }
  const legacy = BuildLegacyWhiteboardArtifactDescription(roomName);
  return legacy !== null && (description ?? '').trim() === legacy;
}
