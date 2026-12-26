/**
 * Pure L0 data contracts for Connected Accounts Access & Bindings UX.
 * Zero Angular, React, DOM, or MemberJunction runtime dependencies.
 */

/** Bindable target category inside the Access & Bindings drawer. */
export type BindingTargetKind = 'agent' | 'application';

/** Active tab inside the Access & Bindings drawer. */
export type BindingsDrawerTab = 'agents' | 'apps';

/** Single selectable OAuth/permission scope offered by a connected account type. */
export interface ConnectedAccountScopeItem {
  Scope: string;
  Label: string;
  Description?: string | null;
}

/** Semantic category for a recommendation reason chip shown on unbound targets. */
export type RecommendationReasonKind = 'personal' | 'match';

/** Human-readable reason explaining why an agent is recommended for a connected account. */
export interface RecommendationReason {
  Label: string;
  Kind: RecommendationReasonKind;
}

/** Framework-agnostic descriptor for a bindable AI Agent or Application target. */
export interface BindingTargetDescriptor {
  Id: string;
  Kind: BindingTargetKind;
  Name: string;
  Subtitle?: string | null;
  BadgeLabel?: string | null;
  IsPersonal?: boolean;
  OwnerUserId?: string | null;
  IconClass?: string | null;
  ActionNames?: readonly string[];
  SkillNames?: readonly string[];
  Tags?: readonly string[];
}

/** Framework-agnostic descriptor for a user's connected account. */
export interface ConnectedAccountDescriptor {
  AccountId: string;
  AccountTypeId?: string | null;
  ProviderName: string;
  ProviderCode: string;
  ProviderCategory?: string | null;
  Label?: string | null;
  IdentitySummary: string;
  Status: string;
  IconClass?: string | null;
  LogoUrl?: string | null;
  AvailableScopes: readonly ConnectedAccountScopeItem[];
}

/** Current draft or committed binding state for one target in the Access & Bindings drawer. */
export interface TargetBindingState {
  /** Optional owning connected account ID; when supplied, rows for a different account are ignored during switches. */
  AccountId?: string | null;
  TargetId: string;
  Kind: BindingTargetKind;
  BindingId: string | null;
  IsBound: boolean;
  IsEnabled: boolean;
  /**
   * `null` = All available scopes permitted (default).
   * `string[]` = Explicit custom allowlist (`[]` = zero permitted scopes, fail-closed).
   */
  AllowedScopes: readonly string[] | null;
  /**
   * `true` when persisted `AllowedScopesJSON` failed strict backend validation and is currently
   * denied fail-closed by the backend until explicitly reset or edited by the user.
   */
  HasInvalidScopes?: boolean;
}

/** Current draft or committed binding state for one connected account in the Agent panel. */
export interface AgentAccountBindingRow {
  /** Optional owning agent ID; when supplied, rows belonging to a different agent are ignored during switches. */
  AgentId?: string | null;
  Account: ConnectedAccountDescriptor;
  BindingId: string | null;
  IsBound: boolean;
  IsEnabled: boolean;
  /**
   * `null` = All available scopes permitted (default).
   * `string[]` = Explicit custom allowlist (`[]` = zero permitted scopes, fail-closed).
   */
  AllowedScopes: readonly string[] | null;
  /**
   * `true` when persisted `AllowedScopesJSON` failed strict backend validation and is currently
   * denied fail-closed by the backend until explicitly reset or edited by the user.
   */
  HasInvalidScopes?: boolean;
}

/** Granular persistence action produced by diffing committed vs draft binding state. */
export type BindingChangeAction = 'bind' | 'unbind' | 'update';

/** Single record-level change emitted inside one debounced batch commit. */
export interface BindingChangeOperation {
  /** Stable scoped key matching the entry in the draft map (`<accountId>|<kind>:<targetId>`). */
  Key: string;
  Action: BindingChangeAction;
  Kind: BindingTargetKind;
  AccountId: string;
  TargetId: string;
  BindingId: string | null;
  IsEnabled: boolean;
  AllowedScopes: readonly string[] | null;
  /**
   * `true` when `AllowedScopes` (or invalid-scope repair) changed in this operation.
   * Persistence handlers MUST only write `AllowedScopesJSON` when `ScopesChanged` is `true`
   * so Pause/Resume updates never silently overwrite or widen existing scope JSON.
   */
  ScopesChanged: boolean;
  /** Count of user-visible edits collapsed into this record operation (e.g. 3 scope toggles = 3). */
  DeltaCount: number;
}

/** Lifecycle status of the debounced batch-save engine. */
export type BatchCommitStatus = 'saved' | 'pending' | 'saving' | 'error';

/** Observable snapshot emitted by {@link ConnectedAccountBindingsBatcher}. */
export interface BatcherStatusSnapshot {
  Status: BatchCommitStatus;
  PendingChangeCount: number;
  PendingOperationCount: number;
  RemainingMs: number;
  DebounceMs: number;
  ErrorMessage: string | null;
  LastSavedChangeCount: number;
  BatchesSavedCount: number;
}

/** Result returned by a host commit handler invoked by {@link ConnectedAccountBindingsBatcher}. */
export interface BatchCommitResult {
  Success: boolean;
  ErrorMessage?: string | null;
  /**
   * Optional list of operation keys that succeeded when a batch partially failed.
   * When provided, those keys advance the committed baseline so retrying never re-submits them.
   */
  CommittedOperationKeys?: readonly string[];
  /**
   * Optional map of operation key -> newly persisted `BindingId` (`null` for deleted rows).
   * Reconciled cleanly into both the committed baseline and live draft state.
   */
  UpdatedBindingIds?: ReadonlyMap<string, string | null>;
}

/** Scope summary computed from `AllowedScopes` + `AvailableScopes` + `HasInvalidScopes`. */
export interface ScopeSelectionSummary {
  Mode: 'all' | 'custom' | 'none' | 'invalid';
  SelectedCount: number;
  TotalCount: number;
  BadgeText: string;
}

/** Enriched drawer item combining target metadata, binding state, and recommendation details. */
export interface DrawerTargetItemView {
  Target: BindingTargetDescriptor;
  Binding: TargetBindingState;
  IsRecommended: boolean;
  RecommendationScore: number;
  Reasons: readonly RecommendationReason[];
}

/** 3-tier grouped agents view produced by {@link GroupDrawerAgents}. */
export interface GroupedDrawerAgentsResult {
  Bound: readonly DrawerTargetItemView[];
  Recommended: readonly DrawerTargetItemView[];
  Other: readonly DrawerTargetItemView[];
  TotalCount: number;
  TotalBoundCount: number;
  AllBoundPaused: boolean;
  HasSearchQuery: boolean;
}

/** 2-tier grouped applications view produced by {@link GroupDrawerApplications}. */
export interface GroupedDrawerApplicationsResult {
  Bound: readonly DrawerTargetItemView[];
  Available: readonly DrawerTargetItemView[];
  TotalCount: number;
  TotalBoundCount: number;
  AllBoundPaused: boolean;
  HasSearchQuery: boolean;
}
