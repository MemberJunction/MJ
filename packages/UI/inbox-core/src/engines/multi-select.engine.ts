/**
 * Pure L0 Multi-Select & Cross-Provider Bulk Action Engine.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 * Handles Cmd/Ctrl+Click toggling, Shift+Click contiguous range selection,
 * visible-stream pruning, right-click target resolution, provider capability
 * evaluation across heterogeneous providers, and partial-result feedback.
 */

import type {
  InboxChannelTypeModel,
  InboxThreadActionKind,
  InboxThreadModel,
} from '../types/inbox-models.js';
import {
  ResolveThreadCapabilities,
  type ResolvedInboxChannelCapabilities,
} from './channel-capabilities.engine.js';

/** Bulk action verbs supported across single and heterogeneous multi-provider selections. */
export type InboxBulkActionKind = InboxThreadActionKind | 'AddTag' | 'RemoveTag';

/** Immutable L0 multi-selection state for the thread stream. */
export interface InboxMultiSelectState {
  /** Deduplicated list of selected thread IDs preserving canonical casing. */
  SelectedIDs: ReadonlyArray<string>;
  /** Anchor thread ID used for Shift+Click contiguous range selection. */
  AnchorThreadID: string | null;
}

/** Per-action eligibility computed across a heterogeneous set of selected threads. */
export interface InboxBulkActionEligibility {
  Action: InboxBulkActionKind;
  EligibleThreads: ReadonlyArray<InboxThreadModel>;
  /** Subset of {@link EligibleThreads} that are not already in the requested target state. */
  ActionableThreads: ReadonlyArray<InboxThreadModel>;
  UnsupportedThreads: ReadonlyArray<InboxThreadModel>;
  UnsupportedProviderNames: ReadonlyArray<string>;
  AlreadyInTargetStateCount: number;
  CanExecute: boolean;
  DisabledReason: string | null;
  PartialSupportNote: string | null;
}

/** Tag coverage across the currently selected threads. */
export interface InboxBulkTagOptionState {
  Tag: string;
  AppliedCount: number;
  TotalCount: number;
  Coverage: 'all' | 'some' | 'none';
}

/** High-level summary of a bulk selection across one or more providers. */
export interface InboxBulkSelectionSummary {
  Count: number;
  Threads: ReadonlyArray<InboxThreadModel>;
  ProviderNames: ReadonlyArray<string>;
  IsHeterogeneous: boolean;
  UnreadCount: number;
  ReadCount: number;
  ArchivedCount: number;
  NonArchivedCount: number;
  StarredCount: number;
  UnstarredCount: number;
}

/** Aggregated outcome of executing a bulk action across selected threads. */
export interface InboxBulkActionExecutionResult {
  Action: InboxBulkActionKind;
  TotalRequested: number;
  SucceededCount: number;
  FailedCount: number;
  SkippedUnsupportedCount: number;
  SkippedNoOpCount: number;
  Tag?: string | null;
  SnoozeLabel?: string | null;
  Errors: ReadonlyArray<string>;
}

/** Formatted user-facing toast feedback for a completed bulk action. */
export interface InboxBulkActionFeedback {
  Message: string;
  Tone: 'success' | 'info' | 'warning' | 'error';
}

function normalizeThreadKey(id: string | null | undefined): string {
  return (id ?? '').trim().toLowerCase();
}

function resolveFriendlyProviderLabel(thread: InboxThreadModel): string {
  const display = (thread.ChannelDisplayName ?? '').trim();
  if (display) return display;
  const source = (thread.SourceChannelKind ?? '').trim();
  if (source) return source;
  return thread.ChannelDriverClass || 'Channel';
}

/** Create an empty multi-selection state. */
export function CreateEmptyMultiSelectState(): InboxMultiSelectState {
  return { SelectedIDs: [], AnchorThreadID: null };
}

/** Return `true` when `threadID` is currently included in `state.SelectedIDs`. */
export function IsThreadMultiSelected(
  state: InboxMultiSelectState,
  threadID: string | null | undefined,
): boolean {
  const key = normalizeThreadKey(threadID);
  if (!key) return false;
  return state.SelectedIDs.some((id) => normalizeThreadKey(id) === key);
}

/** Toggle a single thread in or out of multi-selection (checkbox click or Cmd/Ctrl+Click). */
export function ToggleThreadMultiSelect(
  state: InboxMultiSelectState,
  threadID: string,
): InboxMultiSelectState {
  const key = normalizeThreadKey(threadID);
  if (!key) return state;
  const exists = state.SelectedIDs.some((id) => normalizeThreadKey(id) === key);
  if (exists) {
    const nextIds = state.SelectedIDs.filter((id) => normalizeThreadKey(id) !== key);
    const nextAnchor =
      state.AnchorThreadID && normalizeThreadKey(state.AnchorThreadID) === key
        ? (nextIds[nextIds.length - 1] ?? null)
        : state.AnchorThreadID;
    return { SelectedIDs: nextIds, AnchorThreadID: nextAnchor };
  }
  return {
    SelectedIDs: [...state.SelectedIDs, threadID],
    AnchorThreadID: threadID,
  };
}

/**
 * Select a contiguous range of threads from `state.AnchorThreadID` (or `fallbackAnchorID`)
 * to `targetThreadID` within `visibleThreads` (Shift+Click).
 */
export function SelectThreadRange(
  state: InboxMultiSelectState,
  visibleThreads: ReadonlyArray<Pick<InboxThreadModel, 'ID'>>,
  targetThreadID: string,
  fallbackAnchorID?: string | null,
  additive = false,
): InboxMultiSelectState {
  const targetKey = normalizeThreadKey(targetThreadID);
  const targetIdx = visibleThreads.findIndex((t) => normalizeThreadKey(t.ID) === targetKey);
  if (targetIdx < 0) {
    return state;
  }

  const effectiveAnchor = state.AnchorThreadID ?? fallbackAnchorID ?? targetThreadID;
  const anchorKey = normalizeThreadKey(effectiveAnchor);
  const anchorIdx = visibleThreads.findIndex((t) => normalizeThreadKey(t.ID) === anchorKey);
  if (anchorIdx < 0) {
    return {
      SelectedIDs: additive
        ? mergeUniqueThreadIds(state.SelectedIDs, [visibleThreads[targetIdx]!.ID])
        : [visibleThreads[targetIdx]!.ID],
      AnchorThreadID: visibleThreads[targetIdx]!.ID,
    };
  }

  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  const rangeIds = visibleThreads.slice(start, end + 1).map((t) => t.ID);
  const nextIds = additive ? mergeUniqueThreadIds(state.SelectedIDs, rangeIds) : rangeIds;
  return {
    SelectedIDs: nextIds,
    AnchorThreadID: visibleThreads[anchorIdx]!.ID,
  };
}

function mergeUniqueThreadIds(
  base: ReadonlyArray<string>,
  additions: ReadonlyArray<string>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...base, ...additions]) {
    const key = normalizeThreadKey(id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(id);
  }
  return out;
}

/** Select every thread currently visible in the stream. */
export function SelectAllVisibleThreads(
  visibleThreads: ReadonlyArray<Pick<InboxThreadModel, 'ID'>>,
): InboxMultiSelectState {
  if (visibleThreads.length === 0) {
    return CreateEmptyMultiSelectState();
  }
  return {
    SelectedIDs: visibleThreads.map((t) => t.ID),
    AnchorThreadID: visibleThreads[0]!.ID,
  };
}

/** Drop any selected thread IDs that are no longer present in `visibleThreads`. */
export function PruneMultiSelectState(
  state: InboxMultiSelectState,
  visibleThreads: ReadonlyArray<Pick<InboxThreadModel, 'ID'>>,
): InboxMultiSelectState {
  if (state.SelectedIDs.length === 0) {
    return state;
  }
  const visibleKeys = new Set(visibleThreads.map((t) => normalizeThreadKey(t.ID)));
  const nextIds = state.SelectedIDs.filter((id) => visibleKeys.has(normalizeThreadKey(id)));
  if (nextIds.length === state.SelectedIDs.length) {
    return state;
  }
  const nextAnchor =
    state.AnchorThreadID && visibleKeys.has(normalizeThreadKey(state.AnchorThreadID))
      ? state.AnchorThreadID
      : (nextIds[0] ?? null);
  return { SelectedIDs: nextIds, AnchorThreadID: nextAnchor };
}

/**
 * Resolve which threads a right-click context menu should target:
 * - If 2+ threads are selected AND the right-clicked thread is inside that selection, act on the full selection.
 * - Otherwise act solely on the right-clicked thread.
 */
export function ResolveContextMenuTargetThreads(
  rightClickedThread: InboxThreadModel,
  selectedThreads: ReadonlyArray<InboxThreadModel>,
): InboxThreadModel[] {
  const clickedKey = normalizeThreadKey(rightClickedThread.ID);
  if (
    selectedThreads.length > 1 &&
    selectedThreads.some((t) => normalizeThreadKey(t.ID) === clickedKey)
  ) {
    return [...selectedThreads];
  }
  return [rightClickedThread];
}

/** Summarize counts and provider composition for a set of selected threads. */
export function SummarizeBulkThreadSelection(
  threads: ReadonlyArray<InboxThreadModel>,
): InboxBulkSelectionSummary {
  const providers = new Map<string, string>();
  let unreadCount = 0;
  let readCount = 0;
  let archivedCount = 0;
  let nonArchivedCount = 0;
  let starredCount = 0;
  let unstarredCount = 0;

  for (const thread of threads) {
    const label = resolveFriendlyProviderLabel(thread);
    const labelKey = label.toLowerCase();
    if (!providers.has(labelKey)) {
      providers.set(labelKey, label);
    }
    if (thread.IsRead) readCount++;
    else unreadCount++;
    if (thread.Status === 'Archived') archivedCount++;
    else nonArchivedCount++;
    if (thread.IsStarred) starredCount++;
    else unstarredCount++;
  }

  const providerNames = [...providers.values()];
  return {
    Count: threads.length,
    Threads: [...threads],
    ProviderNames: providerNames,
    IsHeterogeneous: providerNames.length > 1,
    UnreadCount: unreadCount,
    ReadCount: readCount,
    ArchivedCount: archivedCount,
    NonArchivedCount: nonArchivedCount,
    StarredCount: starredCount,
    UnstarredCount: unstarredCount,
  };
}

function isActionSupportedByCapabilities(
  caps: ResolvedInboxChannelCapabilities,
  action: InboxBulkActionKind,
): boolean {
  switch (action) {
    case 'Archive':
    case 'Reopen':
      return caps.SupportsArchive;
    case 'Delete':
      return caps.SupportsDelete;
    case 'Restore':
      return caps.SupportsRestoreFromTrash;
    case 'PermanentDelete':
      return caps.SupportsTrash || caps.SupportsDelete;
    case 'Snooze':
      return caps.SupportsSnooze;
    case 'Star':
    case 'Unstar':
      return caps.SupportsStar;
    case 'AddTag':
    case 'RemoveTag':
      return caps.SupportsTags;
    case 'MarkRead':
    case 'MarkUnread':
      return true;
    default:
      return true;
  }
}

function isThreadAlreadyInTargetState(
  thread: InboxThreadModel,
  action: InboxBulkActionKind,
  tag?: string | null,
): boolean {
  switch (action) {
    case 'MarkRead':
      return thread.IsRead;
    case 'MarkUnread':
      return !thread.IsRead;
    case 'Archive':
      return thread.Status === 'Archived';
    case 'Reopen':
      return thread.Status === 'Open';
    case 'Delete':
      return thread.Status === 'Trash';
    case 'Restore':
      return thread.Status !== 'Trash';
    case 'PermanentDelete':
      return false;
    case 'Star':
      return thread.IsStarred;
    case 'Unstar':
      return !thread.IsStarred;
    case 'AddTag': {
      const target = (tag ?? '').trim().toLowerCase();
      return target.length > 0 && (thread.Tags ?? []).some((t) => t.trim().toLowerCase() === target);
    }
    case 'RemoveTag': {
      const target = (tag ?? '').trim().toLowerCase();
      return target.length > 0 && !(thread.Tags ?? []).some((t) => t.trim().toLowerCase() === target);
    }
    case 'Snooze':
    default:
      return false;
  }
}

function formatBulkActionLabel(action: InboxBulkActionKind): string {
  switch (action) {
    case 'MarkRead':
      return 'Mark as Read';
    case 'MarkUnread':
      return 'Mark as Unread';
    case 'Archive':
      return 'Archive';
    case 'Reopen':
      return 'Reopen';
    case 'Delete':
      return 'Delete';
    case 'Restore':
      return 'Restore to Inbox';
    case 'PermanentDelete':
      return 'Delete Permanently';
    case 'Snooze':
      return 'Snooze';
    case 'Star':
      return 'Star';
    case 'Unstar':
      return 'Unstar';
    case 'AddTag':
      return 'Add Tag';
    case 'RemoveTag':
      return 'Remove Tag';
    default:
      return action;
  }
}

/**
 * Evaluate provider capability support for a bulk action across a (potentially heterogeneous)
 * selection of threads strictly from provider capability metadata.
 */
export function EvaluateBulkActionEligibility(
  threads: ReadonlyArray<InboxThreadModel>,
  action: InboxBulkActionKind,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  options?: { HasTagHandler?: boolean; Tag?: string | null },
): InboxBulkActionEligibility {
  if ((action === 'AddTag' || action === 'RemoveTag') && options?.HasTagHandler === false) {
    return {
      Action: action,
      EligibleThreads: [],
      ActionableThreads: [],
      UnsupportedThreads: [...threads],
      UnsupportedProviderNames: [],
      AlreadyInTargetStateCount: 0,
      CanExecute: false,
      DisabledReason: 'Tagging is unavailable in this workspace.',
      PartialSupportNote: null,
    };
  }

  const eligible: InboxThreadModel[] = [];
  const actionable: InboxThreadModel[] = [];
  const unsupported: InboxThreadModel[] = [];
  const unsupportedProviders = new Map<string, string>();
  let alreadyCount = 0;

  for (const thread of threads) {
    const caps = ResolveThreadCapabilities(thread, channelTypes);
    if (!isActionSupportedByCapabilities(caps, action)) {
      unsupported.push(thread);
      const label = resolveFriendlyProviderLabel(thread);
      if (!unsupportedProviders.has(label.toLowerCase())) {
        unsupportedProviders.set(label.toLowerCase(), label);
      }
      continue;
    }
    eligible.push(thread);
    if (isThreadAlreadyInTargetState(thread, action, options?.Tag)) {
      alreadyCount++;
    } else {
      actionable.push(thread);
    }
  }

  const unsupportedProviderNames = [...unsupportedProviders.values()];
  const actionLabel = formatBulkActionLabel(action);
  const disabledReason =
    eligible.length === 0
      ? unsupportedProviderNames.length > 0
        ? `${actionLabel} is not supported by ${unsupportedProviderNames.join(', ')}.`
        : `${actionLabel} is unavailable for the selected threads.`
      : null;
  const partialSupportNote =
    eligible.length > 0 && unsupported.length > 0
      ? `Applies to ${eligible.length} of ${threads.length} (${unsupportedProviderNames.join(', ')} unsupported)`
      : null;

  return {
    Action: action,
    EligibleThreads: eligible,
    ActionableThreads: actionable,
    UnsupportedThreads: unsupported,
    UnsupportedProviderNames: unsupportedProviderNames,
    AlreadyInTargetStateCount: alreadyCount,
    CanExecute: eligible.length > 0,
    DisabledReason: disabledReason,
    PartialSupportNote: partialSupportNote,
  };
}

/**
 * Resolve the primary toggle verb (`Archive` vs `Reopen`, or `Star` vs `Unstar`) strictly from
 * the capability-eligible subset of `threads` so unsupported providers never block `Reopen` or `Unstar`.
 */
export function ResolveBulkToggleAction(
  threads: ReadonlyArray<InboxThreadModel>,
  kind: 'archive' | 'star',
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): InboxThreadActionKind {
  if (kind === 'archive') {
    const capable = EvaluateBulkActionEligibility(threads, 'Archive', channelTypes).EligibleThreads;
    return capable.length > 0 && capable.every((t) => t.Status === 'Archived')
      ? 'Reopen'
      : 'Archive';
  }
  const capable = EvaluateBulkActionEligibility(threads, 'Star', channelTypes).EligibleThreads;
  return capable.length > 0 && capable.every((t) => t.IsStarred) ? 'Unstar' : 'Star';
}

/**
 * Compute tag coverage (`'all' | 'some' | 'none'`) across selected threads for all known tags.
 */
export function CollectBulkTagStates(
  threads: ReadonlyArray<InboxThreadModel>,
  availableTags: ReadonlyArray<string>,
): InboxBulkTagOptionState[] {
  const canonicalByKey = new Map<string, string>();
  for (const raw of availableTags) {
    const cleaned = raw.trim();
    if (cleaned && !canonicalByKey.has(cleaned.toLowerCase())) {
      canonicalByKey.set(cleaned.toLowerCase(), cleaned);
    }
  }
  for (const thread of threads) {
    for (const raw of thread.Tags ?? []) {
      const cleaned = raw.trim();
      if (cleaned && !canonicalByKey.has(cleaned.toLowerCase())) {
        canonicalByKey.set(cleaned.toLowerCase(), cleaned);
      }
    }
  }

  const total = threads.length;
  return [...canonicalByKey.entries()]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([key, label]) => {
      let applied = 0;
      for (const thread of threads) {
        if ((thread.Tags ?? []).some((t) => t.trim().toLowerCase() === key)) {
          applied++;
        }
      }
      const coverage: InboxBulkTagOptionState['Coverage'] =
        total > 0 && applied === total ? 'all' : applied > 0 ? 'some' : 'none';
      return { Tag: label, AppliedCount: applied, TotalCount: total, Coverage: coverage };
    });
}

function formatPastTenseBulkVerb(
  action: InboxBulkActionKind,
  count: number,
  tag?: string | null,
  snoozeLabel?: string | null,
): string {
  const noun = count === 1 ? 'thread' : 'threads';
  switch (action) {
    case 'MarkRead':
      return `Marked ${count} ${noun} as read`;
    case 'MarkUnread':
      return `Marked ${count} ${noun} as unread`;
    case 'Archive':
      return `Archived ${count} ${noun}`;
    case 'Reopen':
      return `Reopened ${count} ${noun}`;
    case 'Delete':
      return `Moved ${count} ${noun} to Deleted`;
    case 'Restore':
      return `Restored ${count} ${noun} to Inbox`;
    case 'PermanentDelete':
      return `Permanently deleted ${count} ${noun}`;
    case 'Snooze':
      return snoozeLabel
        ? `Snoozed ${count} ${noun} until ${snoozeLabel}`
        : `Snoozed ${count} ${noun}`;
    case 'Star':
      return `Starred ${count} ${noun}`;
    case 'Unstar':
      return `Removed star from ${count} ${noun}`;
    case 'AddTag':
      return tag ? `Added tag "${tag}" to ${count} ${noun}` : `Tagged ${count} ${noun}`;
    case 'RemoveTag':
      return tag ? `Removed tag "${tag}" from ${count} ${noun}` : `Removed tag from ${count} ${noun}`;
    default:
      return `Updated ${count} ${noun}`;
  }
}

/** Format a crisp, honest toast message & tone aggregating full or partial bulk results. */
export function FormatBulkActionFeedback(
  result: InboxBulkActionExecutionResult,
): InboxBulkActionFeedback {
  const {
    Action,
    TotalRequested,
    SucceededCount,
    FailedCount,
    SkippedUnsupportedCount,
    SkippedNoOpCount,
    Tag,
    SnoozeLabel,
    Errors,
  } = result;

  if (SucceededCount === 0 && FailedCount > 0) {
    const firstErr = Errors[0]?.trim();
    const label = formatBulkActionLabel(Action).toLowerCase();
    const noun = TotalRequested === 1 ? 'thread' : 'threads';
    return {
      Message: firstErr
        ? `Could not ${label} ${TotalRequested} ${noun}: ${firstErr}`
        : `Could not ${label} ${TotalRequested} ${noun}. Please try again.`,
      Tone: 'error',
    };
  }

  if (SucceededCount === 0 && SkippedNoOpCount > 0) {
    const notes =
      SkippedUnsupportedCount > 0 ? ` (${SkippedUnsupportedCount} unsupported)` : '';
    return {
      Message: `Selected ${SkippedNoOpCount === 1 ? 'thread is' : 'threads are'} already up to date${notes}.`,
      Tone: 'info',
    };
  }

  if (SucceededCount === 0 && SkippedUnsupportedCount > 0) {
    return {
      Message: `${formatBulkActionLabel(Action)} is not supported by the selected provider${TotalRequested === 1 ? '' : 's'}.`,
      Tone: 'info',
    };
  }

  const base = formatPastTenseBulkVerb(Action, SucceededCount, Tag, SnoozeLabel);
  const notes: string[] = [];
  if (SkippedNoOpCount > 0) {
    notes.push(`${SkippedNoOpCount} unchanged`);
  }
  if (SkippedUnsupportedCount > 0) {
    notes.push(`${SkippedUnsupportedCount} unsupported`);
  }
  if (FailedCount > 0) {
    notes.push(`${FailedCount} failed`);
  }
  if (notes.length > 0) {
    return {
      Message: `${base} (${notes.join(', ')}).`,
      Tone: FailedCount > 0 ? 'warning' : 'info',
    };
  }

  return {
    Message: `${base}.`,
    Tone: 'info',
  };
}
