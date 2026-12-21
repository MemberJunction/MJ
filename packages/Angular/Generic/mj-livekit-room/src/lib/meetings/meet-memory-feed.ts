import type { MeetMemoryNote, MeetProposedAction } from './meet-memory-drawer.component';

/**
 * The data-channel topic a room agent (or server pipeline) publishes structured AI Memory on: proposed actions awaiting
 * a human's approval, and decisions / notes for the live timeline.
 */
export const MEET_MEMORY_TOPIC = 'mj.meet.memory';

/** One structured AI Memory update parsed from {@link MEET_MEMORY_TOPIC}. */
export type MeetMemoryFeedUpdate =
  | { Kind: 'proposed-action'; Action: MeetProposedAction }
  | { Kind: 'note'; Note: MeetMemoryNote };

/** The wire shape published on {@link MEET_MEMORY_TOPIC} (`Version: 1`). */
interface MeetMemoryFeedWire {
  Version?: number;
  Kind?: string;
  ID?: string;
  Title?: string;
  Detail?: string | null;
  ProposedBy?: string | null;
  Text?: string;
  Author?: string | null;
  At?: string;
}

/**
 * Parses one AI Memory data message. Returns `null` for anything malformed or unknown (never throws): a `proposed-action`
 * needs an `ID` and a `Title`; a `note` / `decision` needs an `ID` and `Text`.
 */
export function ParseMeetMemoryFeedMessage(text: string | null | undefined, fallbackAuthor?: string | null): MeetMemoryFeedUpdate | null {
  let wire: MeetMemoryFeedWire;
  try {
    wire = JSON.parse(text ?? '') as MeetMemoryFeedWire;
  } catch {
    return null;
  }
  if (!wire || typeof wire !== 'object' || (wire.Version !== undefined && wire.Version !== 1)) {
    return null;
  }
  const id = typeof wire.ID === 'string' ? wire.ID.trim() : '';
  if (!id) {
    return null;
  }
  if (wire.Kind === 'proposed-action') {
    const title = typeof wire.Title === 'string' ? wire.Title.trim() : '';
    return title
      ? { Kind: 'proposed-action', Action: { ID: id, Title: title, Detail: wire.Detail ?? null, ProposedBy: wire.ProposedBy ?? fallbackAuthor ?? null } }
      : null;
  }
  if (wire.Kind === 'note' || wire.Kind === 'decision') {
    const body = typeof wire.Text === 'string' ? wire.Text.trim() : '';
    return body
      ? { Kind: 'note', Note: { ID: id, Kind: wire.Kind, Text: body, At: wire.At ?? new Date().toISOString(), Author: wire.Author ?? fallbackAuthor ?? null } }
      : null;
  }
  return null;
}

/** Proposal decisions already made for a meeting (persisted by the host), so a reloaded room never re-offers them. */
export interface MeetProposalDecisions {
  /** Proposal ids whose action was executed. */
  Approved: readonly string[];
  /** Proposal ids the user dismissed. */
  Dismissed: readonly string[];
}

/** Merges proposal lists, first occurrence of each id winning (ids compare case-insensitively). */
export function MergeMeetProposedActions(...lists: ReadonlyArray<readonly MeetProposedAction[]>): MeetProposedAction[] {
  const seen = new Set<string>();
  const merged: MeetProposedAction[] = [];
  for (const list of lists) {
    for (const action of list) {
      const key = action.ID.trim().toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(action);
      }
    }
  }
  return merged;
}
