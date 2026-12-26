import { InboxIdsEqual, NormalizeInboxRecordKey } from './inbox-ids.js';
import type { InboxEntityLinkModel, InboxThreadModel } from '../types/inbox-models.js';

/** Match the canonical record across multiple text anchors without losing the per-message anchors. */
export function InboxRecordKey(link: InboxEntityLinkModel): string {
  const entity = link.EntityID.trim() || link.EntityName.trim();
  return JSON.stringify([entity.toLowerCase(), NormalizeInboxRecordKey(link.RecordID)]);
}

/** Only consume the host's principal-scoped links. Never infer record access from body text. */
export function CollectInboxRecordLinks(thread: InboxThreadModel): InboxEntityLinkModel[] {
  const links = [
    ...thread.EntityLinks,
    ...(thread.RecordLinks ?? []),
    ...(thread.EntityReferences ?? []),
    ...thread.Messages.flatMap(message => [
      ...(message.EntityLinks ?? []),
      ...(message.RecordLinks ?? []),
      ...(message.EntityReferences ?? []),
    ].map(link => link.MessageID ? link : { ...link, MessageID: message.ID })),
  ];
  const scoped = links.filter(link => InboxIdsEqual(link.ThreadID, thread.ID));
  const removed = new Set(scoped.filter(link => link.State === 'Dismissed' || link.State === 'Retracted')
    .map(link => link.ID.toLowerCase()));
  return scoped.filter(link => link.RecordID.trim() && !removed.has(link.ID.toLowerCase()));
}

/** Prefer a confirmed anchor, then the highest confidence match for the same entity and record. */
export function SelectInboxConnectedRecords(links: readonly InboxEntityLinkModel[]): InboxEntityLinkModel[] {
  const unique = new Map<string, InboxEntityLinkModel>();
  for (const link of links) {
    const key = InboxRecordKey(link);
    const prev = unique.get(key);
    if (!prev) {
      unique.set(key, link);
      continue;
    }
    const confirmed = link.State === 'Confirmed';
    const wasConfirmed = prev.State === 'Confirmed';
    const prefer = confirmed !== wasConfirmed ? confirmed : (link.Confidence ?? 0) > (prev.Confidence ?? 0);
    const best = prefer ? link : prev;
    const summary = best.Preview ?? prev.Preview ?? link.Preview;
    unique.set(key, summary ? { ...best, Preview: summary } : best);
  }
  return [...unique.values()];
}
