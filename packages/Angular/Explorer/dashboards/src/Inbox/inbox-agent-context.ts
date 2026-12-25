import type { InboxViewKey, InboxWorkspaceData } from '@memberjunction/inbox-core';

/**
 * Safe, read-only agent context snapshot published by `InboxDashboardResourceComponent`.
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Never exposes message bodies, credentials, OAuth tokens, raw provider URLs, or personal PII.
 * Exposes ONLY view counts, active view/channel selection, connected account count, and
 * non-sensitive thread metadata counts.
 */
export interface InboxAgentContextSnapshot {
  ActiveView: InboxViewKey;
  ActiveChannelID: string | null;
  SelectedThreadID: string | null;
  ConnectedAccountCount: number;
  ChannelTypeCount: number;
  TotalThreadCount: number;
  UnreadThreadCount: number;
  RuleCount: number;
  ActiveAgentSlotCount: number;
}

/** Build the read-only agent context snapshot for the Inbox Explorer surface. */
export function BuildInboxAgentContext(
  view: InboxViewKey,
  channelID: string | null,
  selectedThreadID: string | null,
  data: InboxWorkspaceData,
): InboxAgentContextSnapshot {
  return {
    ActiveView: view,
    ActiveChannelID: channelID,
    SelectedThreadID: selectedThreadID,
    ConnectedAccountCount: data.Accounts.length,
    ChannelTypeCount: data.ChannelTypes.length,
    TotalThreadCount: data.Threads.length,
    UnreadThreadCount: data.Threads.filter((t) => !t.IsRead).length,
    RuleCount: data.Rules.length,
    ActiveAgentSlotCount: data.SlotContributions.length,
  };
}
