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
  WorkspaceMode: 'inbox' | 'calendar' | 'scheduling';
  SchedulingSubView: 'team' | 'booking' | null;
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
  scheduling?: { Open: boolean; SubView: 'team' | 'booking' },
): InboxAgentContextSnapshot {
  const isScheduling = Boolean(scheduling?.Open);
  const workspaceMode: 'inbox' | 'calendar' | 'scheduling' = isScheduling
    ? 'scheduling'
    : view === 'calendar'
      ? 'calendar'
      : 'inbox';
  return {
    WorkspaceMode: workspaceMode,
    SchedulingSubView: isScheduling ? (scheduling?.SubView ?? 'team') : null,
    ActiveView: view,
    ActiveChannelID: isScheduling ? null : channelID,
    SelectedThreadID: isScheduling || view === 'calendar' ? null : selectedThreadID,
    ConnectedAccountCount: data.Accounts.length,
    ChannelTypeCount: data.ChannelTypes.length,
    TotalThreadCount: data.Threads.length,
    UnreadThreadCount: data.Threads.filter((t) => !t.IsRead).length,
    RuleCount: data.Rules.length,
    ActiveAgentSlotCount: data.SlotContributions.length,
  };
}
