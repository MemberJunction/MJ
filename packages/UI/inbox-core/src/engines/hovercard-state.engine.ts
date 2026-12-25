/**
 * Pure L0 RLS-verified Entity Hovercard state machine.
 */

import type {
  InboxEntityLinkModel,
  InboxHovercardModel,
} from '../types/inbox-models.js';

/** Hovercard UI state snapshot. */
export interface InboxHovercardState {
  IsOpen: boolean;
  IsLoading: boolean;
  Link: InboxEntityLinkModel | null;
  Data: InboxHovercardModel | null;
  AnchorX: number;
  AnchorY: number;
  ErrorMessage: string | null;
}

/** Create a closed initial hovercard state. */
export function CreateClosedHovercardState(): InboxHovercardState {
  return {
    IsOpen: false,
    IsLoading: false,
    Link: null,
    Data: null,
    AnchorX: 0,
    AnchorY: 0,
    ErrorMessage: null,
  };
}

/** Open the hovercard in loading state for a clicked inline entity link. */
export function OpenHovercardLoading(
  link: InboxEntityLinkModel,
  anchorX: number,
  anchorY: number,
): InboxHovercardState {
  return {
    IsOpen: true,
    IsLoading: true,
    Link: link,
    Data: null,
    AnchorX: anchorX,
    AnchorY: anchorY,
    ErrorMessage: null,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function matchEntityKey(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) {
    return false;
  }
  return left.toLowerCase() === right.toLowerCase();
}

function matchRecordKey(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) {
    return false;
  }
  if (UUID_PATTERN.test(left) && UUID_PATTERN.test(right)) {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

/** Apply an RLS-verified hovercard response only when open and matching the active link's EntityID & RecordID. */
export function ResolveHovercardState(
  current: InboxHovercardState,
  data: InboxHovercardModel,
): InboxHovercardState {
  if (!current.IsOpen || !current.Link) {
    return current;
  }
  if (
    !matchEntityKey(current.Link.EntityID, data.EntityID) ||
    !matchRecordKey(current.Link.RecordID, data.RecordID)
  ) {
    return current;
  }
  return {
    ...current,
    IsLoading: false,
    Data: data,
    ErrorMessage: data.Allowed ? null : (data.Reason ?? 'Access denied by Row-Level Security.'),
  };
}

/** Clamp floating hovercard coordinates inside the viewport. */
export function ClampHovercardPosition(
  anchorX: number,
  anchorY: number,
  viewportWidth: number,
  viewportHeight: number,
  cardWidth: number = 320,
  cardHeight: number = 220,
): { Left: number; Top: number } {
  const margin = 12; // keeps hovercard clear of viewport edges
  const left = Math.max(margin, Math.min(anchorX, Math.max(margin, viewportWidth - cardWidth - margin)));
  const top = Math.max(margin, Math.min(anchorY + 8, Math.max(margin, viewportHeight - cardHeight - margin)));
  return { Left: left, Top: top };
}
