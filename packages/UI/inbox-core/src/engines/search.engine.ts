/**
 * Pure L0 Unified `⌘K` search engine across threads, messages, channels, and linked MJ records.
 */

import type {
  InboxChannelTypeModel,
  InboxSearchResultItem,
  InboxThreadModel,
} from '../types/inbox-models.js';

/** Default maximum results returned for a single `⌘K` search query. */
export const DEFAULT_SEARCH_RESULT_LIMIT = 20; // keeps command-palette results fast and scannable

/** Execute unified client-side search across threads, linked entities, and channels. */
export function SearchInboxWorkspace(
  query: string,
  threads: ReadonlyArray<InboxThreadModel>,
  channelTypes: ReadonlyArray<InboxChannelTypeModel>,
  limit: number = DEFAULT_SEARCH_RESULT_LIMIT,
): InboxSearchResultItem[] {
  const needle = query.trim().toLowerCase();
  const results: InboxSearchResultItem[] = [];
  const seenEntities = new Set<string>();

  for (const thread of threads) {
    const matchesThread =
      !needle ||
      thread.Subject.toLowerCase().includes(needle) ||
      thread.SenderName.toLowerCase().includes(needle) ||
      thread.SenderAddress.toLowerCase().includes(needle) ||
      thread.Snippet.toLowerCase().includes(needle) ||
      thread.ChannelDisplayName.toLowerCase().includes(needle) ||
      thread.Tags.some((tag) => tag.toLowerCase().includes(needle));

    if (matchesThread) {
      results.push({
        Kind: 'Thread',
        ID: `thread:${thread.ID}`,
        Title: thread.Subject,
        Subtitle: `${thread.SenderName} · ${thread.Snippet}`,
        MetaLabel: thread.ChannelDisplayName,
        ThreadID: thread.ID,
      });
    }

    for (const link of thread.EntityLinks) {
      if (link.State === 'Dismissed' || link.State === 'Retracted') continue;
      const entityKey = `${link.EntityName}:${link.RecordID}`.toLowerCase();
      if (seenEntities.has(entityKey)) continue;
      const matchesEntity =
        !needle ||
        link.DisplayName.toLowerCase().includes(needle) ||
        link.EntityName.toLowerCase().includes(needle) ||
        link.MatchedText.toLowerCase().includes(needle);
      if (matchesEntity) {
        seenEntities.add(entityKey);
        const friendlyEntity = link.EntityName.replace(/^MJ(?:_[A-Za-z0-9_]+)?\s*:\s*/i, '').trim() || link.EntityName;
        results.push({
          Kind: 'EntityRecord',
          ID: `entity:${entityKey}`,
          Title: link.DisplayName,
          Subtitle: `${friendlyEntity} · Linked in "${thread.Subject}"`,
          MetaLabel: friendlyEntity,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
        });
      }
    }
  }

  for (const channel of channelTypes) {
    const matchesChannel =
      !needle ||
      channel.DisplayName.toLowerCase().includes(needle) ||
      channel.DriverClass.toLowerCase().includes(needle);
    if (matchesChannel) {
      results.push({
        Kind: 'Channel',
        ID: `channel:${channel.ID}`,
        Title: channel.DisplayName,
        Subtitle: `${channel.Category} · ${channel.DriverClass}`,
        MetaLabel: channel.AuthMode,
      });
    }
  }

  return results.slice(0, Math.max(1, limit));
}
