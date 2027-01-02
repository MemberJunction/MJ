/**
 * Typed JSON configuration for `MJ: Inbox Channel Types.Configuration`.
 * CodeGen emits a typed `ConfigurationObject` accessor on `MJInboxChannelTypeEntity`.
 */
export interface InboxChannelTypeConfiguration {
  /** Optional ClassFactory driver class key implementing `BaseInboxClientOpenDriver` (Tier 1 native-client resolver). */
  ClientOpenDriverClassKey?: string;
  /** Declarative native URI template fallback (Tier 2), e.g. `msteams:/l/message/{{channelId}}/{{rootMessageId}}?groupId={{teamId}}`. */
  NativeOpenUrlTemplate?: string;
  /** Declarative HTTPS web URL template fallback (Tier 2), e.g. `https://app.slack.com/client/{{teamId}}/{{channelId}}`. */
  WebOpenUrlTemplate?: string;
  /** Short user-facing client label displayed on the Open button, e.g. `"Teams"`, `"Outlook"`, `"Slack"`, `"Gmail"`, `"Google Chat"`. */
  ClientOpenLabel?: string;
  /** When true (default when a native URI resolves), primary click prefers opening the native client over the browser. */
  PreferNativeClient?: boolean;
}
