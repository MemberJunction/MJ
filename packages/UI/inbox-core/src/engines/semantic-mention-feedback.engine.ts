import { CollectInboxRecordLinks, InboxRecordKey } from './connected-records.engine.js';
import { InboxIdsEqual } from './inbox-ids.js';
import type { InboxEntityLinkModel, InboxThreadModel } from '../types/inbox-models.js';

export type InboxMentionFeedback = 'Confirm' | 'Dismiss';

/** Immutable snapshots let a failed request restore just its own occurrence. */
export function BeginInboxMentionFeedback(link: InboxEntityLinkModel, feedback: InboxMentionFeedback) {
  const next: InboxEntityLinkModel = {
    ...link, State: feedback === 'Confirm' ? 'Confirmed' : 'Dismissed', IsConfirmed: feedback === 'Confirm',
  };
  return { Previous: link, Next: next };
}

export function RollbackInboxMentionFeedback(change: ReturnType<typeof BeginInboxMentionFeedback>): InboxEntityLinkModel {
  return change.Previous;
}

export function IsInboxFeedbackSibling(target: InboxEntityLinkModel, link: InboxEntityLinkModel): boolean {
  if (!InboxIdsEqual(target.ThreadID, link.ThreadID) || link.State === 'Dismissed' || link.State === 'Retracted') return false;
  if (InboxIdsEqual(target.ID, link.ID)) return true;
  return target.SourceOrigin === 'SemanticSpan' && link.SourceOrigin === 'SemanticSpan' &&
    (link.State === 'Active' || link.State === 'Confirmed') && InboxRecordKey(link) === InboxRecordKey(target);
}

export function ApplyInboxMentionFeedback(
  thread: InboxThreadModel, linkID: string, feedback: InboxMentionFeedback,
): InboxThreadModel {
  const target = CollectInboxRecordLinks(thread).find(link => InboxIdsEqual(link.ID, linkID));
  if (!target) return thread;
  return ApplyInboxTargetFeedback(thread, target, feedback);
}

export function ApplyInboxTargetFeedback(
  thread: InboxThreadModel, target: InboxEntityLinkModel, feedback: InboxMentionFeedback,
): InboxThreadModel {
  const update = (link: InboxEntityLinkModel) =>
    IsInboxFeedbackSibling(target, link) ? BeginInboxMentionFeedback(link, feedback).Next : link;
  return {
    ...thread,
    EntityLinks: thread.EntityLinks.map(update),
    RecordLinks: thread.RecordLinks?.map(update),
    EntityReferences: thread.EntityReferences?.map(update),
    Messages: thread.Messages.map(message => ({
      ...message,
      EntityLinks: message.EntityLinks?.map(update),
      RecordLinks: message.RecordLinks?.map(update),
      EntityReferences: message.EntityReferences?.map(update),
    })),
  };
}
