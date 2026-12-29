/**
 * @fileoverview Strongly-typed Side Panel domain models for the standalone Angular 21
 * MemberJunction Browser Extension Side Panel application.
 *
 * Strictly adheres to MemberJunction strong-typing and PascalCase naming rules (zero `any` types).
 */

/**
 * Authenticated session credentials cached in `chrome.storage.local` for Side Panel reload continuity.
 */
export interface PersistedAuthSession {
  Provider: string;
  IdToken: string;
  AccessToken?: string;
  UserName?: string;
  Email?: string;
  GraphQLUrl?: string;
  ExplorerOrigin?: string;
  ActiveConversationId?: string;
}

/**
 * Host web-portal session state extracted from an open MemberJunction Explorer tab.
 */
export interface MjHostSessionExtractResult {
  Success: boolean;
  HasHostSession: boolean;
  IdToken: string | null;
  GraphQLUrl: string | null;
  ConversationID: string | null;
  LastSessionID: string | null;
  Origin: string;
  Url: string;
  UserName?: string | null;
  UserEmail?: string | null;
}

/**
 * Single cross-application facet record card displayed inside the Side Panel context dossier.
 */
export interface LiveBraidedFacetItem {
  RecordID: string;
  EntityName: string;
  Title: string;
  Subtitle: string;
  Badge: string;
}

/**
 * Grouped cross-application facet section associated with a matched entity record.
 */
export interface LiveBraidedFacetGroup {
  App: string;
  Header: string;
  Badge: string;
  ProviderKey?: string;
  OpenAppSlug?: string;
  /** Optional metadata facet key (e.g. `'sales.active-deals'`, `'tasks.open-followups'`) for Connected Apps and allowlist resolution. */
  FacetKey?: string;
  /** Optional source application identifier from metadata (`MJ: Applications.Name` or `EntityFacet.SourceApp`). */
  SourceApp?: string;
  /** True when metadata explicitly declared `SourceApp` (preventing fallback to key/entity ownership). */
  HasExplicitSourceApp?: boolean;
  /** Optional queried facet entity name (preserved even when `Items` is empty, e.g. failed Stage 2 query). */
  FacetEntityName?: string;
  /** Populated when the Stage 2 facet query failed, rendering an unavailable state distinct from zero rows. */
  ErrorMessage?: string;
  Items: LiveBraidedFacetItem[];
}

/**
 * Live page context dossier combining DOM-extracted signals with matched backend entity records and facets.
 */
export interface LivePageContextDossier {
  EntityType: string;
  RuleName: string;
  TargetEntityName: string;
  LookupFilter: string;
  SearchQuery: string;
  DisplayName: string;
  Subtitle: string;
  BadgeText: string;
  MatchedInMJ: boolean;
  MatchedRecordID: string | null;
  MatchedEntityName: string | null;
  /** Match provenance confidence (`'identity'` vs `'name-only'`). */
  MatchConfidence?: 'identity' | 'name-only';
  /** Number of ambiguous candidate records when a name-only lookup matched multiple people without an identity match. */
  AmbiguousMatchCount?: number;
  /** Non-null when Stage 1 entity lookup failed (`Success === false`), distinct from unmatched. */
  LookupError?: string | null;
  /** True when a Stage 1 or fallback lookup was truncated without an exact match, making non-existence inconclusive. */
  LookupTruncated?: boolean;
  /** True while a signed-in record lookup has not yet completed for this dossier. */
  LookupPending?: boolean;
  Fields: Record<string, string>;
  FieldEntries: Array<{ Key: string; Value: string }>;
  Facets: LiveBraidedFacetGroup[];
}

/**
 * Normalized OAuth/OIDC provider entry discovered from MJAPI `/auth/providers` or `BrandProfile.OAuthProviders`.
 */
export interface DiscoveredAuthProviderCatalogEntry {
  Name: string;
  DisplayName?: string;
  Type: string;
  ClientId?: string;
  Domain?: string;
  Issuer?: string;
  AuthorizationEndpoint?: string;
  TokenEndpoint?: string;
  RedirectUri?: string;
  Scopes?: string[];
  Authority?: string;
}

/**
 * Lightweight conversation message rendered before full `ConversationEngine` metadata hydration completes.
 */
export interface SyncedConversationMessage {
  ID: string;
  Role: string;
  Message: string;
}

/**
 * Role filter tabs for the interactive DOM elements list in the Side Panel Actions view.
 */
export type InteractiveElementRoleFilter = 'all' | 'button' | 'link' | 'input';

/**
 * Contextual quick action rendered in the Side Panel Context tab for the active web page.
 */
export interface ContextualQuickActionItem {
  Id: string;
  Label: string;
  IconClass: string;
  Kind: 'agent-prompt' | 'open-in-explorer' | 'spotlight-page';
  Prompt?: string;
  Badge?: string;
}

/**
 * Connected workspace app / context provider entry shown in the Level 2 Connected Apps drawer
 * with Level 3 technical metadata hidden unless Under the Hood is explicitly enabled.
 */
export interface ConnectedAppProviderItem {
  Key: string;
  ProviderKeys: string[];
  AllowedProviderKeys?: string[];
  /** False when the brand's `EnabledContextProviders` allowlist excludes this app. */
  AllowedByPolicy: boolean;
  OpenAppSlug: string;
  FriendlyName: string;
  FriendlyDescription: string;
  IconClass: string;
  DriverClassName: string;
  PriorityLabel: string;
  UrlPatternSummary: string;
  Enabled: boolean;
}

/**
 * Quick note logged inline from the Side Panel Overview Hero Card.
 */
export interface SidePanelRecentNote {
  Id: string;
  CreatedAtLabel?: string;
  CreatedAtIso?: string;
  Text: string;
  EntityLabel: string;
  EntityName?: string | null;
  RecordID?: string | null;
  PageUrl?: string;
}

/**
 * Captured Unified Inbox v3 item displayed in the Side Panel Inbox tab.
 */
export interface SidePanelInboxCaptureItem {
  CaptureID: string;
  Channel: 'Gmail' | 'Outlook' | 'Web';
  TimeLabel: string;
  Subject: string;
  SenderOrSite: string;
  EntityLabel: string;
  VisibilityLabel: 'Only Me' | 'Share With Team';
  VisibilityMode: 'private' | 'shared';
  Status?: 'pending' | 'saved' | 'failed';
  PersistedRecordID?: string | null;
}

/**
 * Active Side Panel color theme (`'dark'` or `'light'`).
 */
export type SidePanelColorTheme = 'dark' | 'light';

/**
 * Active MJ user returned by localhost MJAPI `GET /auth/dev-users`
 * for one-click Local Dev Quick Sign-In inside Advanced connection options.
 */
export interface LocalDevAuthUser {
  Id: string;
  Email: string;
  Name: string;
  Type: string;
  Roles: string[];
}
