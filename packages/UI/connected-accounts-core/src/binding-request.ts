/**
 * Pure L0 Smart 4+1 State Machine, Scope Risk Classifier, and Scope Resolution
 * for MemberJunction's Universal Binding Request Card.
 *
 * Zero Angular, React, DOM, or MemberJunction runtime dependencies.
 */

import {
  BuildDisplayScopeCatalog,
  MAX_BINDING_SCOPES,
  ValidateAllowedScopes,
} from './scopes.js';
import type {
  BindingTargetDescriptor,
  ConnectedAccountDescriptor,
  ConnectedAccountScopeItem,
  TargetBindingState,
} from './types.js';

/** Smart 4+1 remediation states for a single binding request. */
export type BindingRequestPhase =
  | 'ready_to_bind'
  | 'expand_scopes'
  | 'reconnect_required'
  | 'connect_and_bind'
  | 'org_disabled'
  | 'bound';

/** Visual presentation surface for the single L1 Binding Request Card primitive. */
export type BindingRequestPresentation = 'inline' | 'dialog-body' | 'drawer-header';

/** Risk level for an OAuth permission scope. */
export type BindingRequestScopeRisk = 'read' | 'elevated';

/** Visual badge tone matching MJ semantic status tokens. */
export type BindingRequestBadgeTone = 'info' | 'warning' | 'brand' | 'error' | 'success';

/** Provider catalog descriptor supplied to the Binding Request Card. */
export interface BindingRequestProviderInfo {
  AccountTypeId?: string | null;
  ProviderCode: string;
  ProviderName: string;
  IconClass?: string | null;
  LogoUrl?: string | null;
  /** `false` when the provider is disabled at the organization level. */
  IsEnabledForOrg: boolean;
  /** Canonical scopes offered by this provider. */
  AvailableScopes: readonly ConnectedAccountScopeItem[];
}

/** Existing user connected account enriched with token-level granted scopes and health metadata. */
export interface BindingRequestAccountInfo extends ConnectedAccountDescriptor {
  /** OAuth scopes actually granted on the stored token, when known. `null`/`undefined` means unknown. */
  GrantedScopes?: readonly string[] | null;
  /** Sanitized / redacted connection error detail when status is Expired/Revoked/Error. */
  LastError?: string | null;
}

/** Server-stamped cross-principal warning when Agent A requests binding for Agent B or App C. */
export interface BindingRequestCrossPrincipalWarning {
  RequestingAgentName: string;
}

/** Input model consumed by {@link ComputeBindingRequestState} and {@link MJBindingRequestCardController}. */
export interface BindingRequestCardModel {
  Principal: BindingTargetDescriptor;
  Provider: BindingRequestProviderInfo;
  ExistingAccount: BindingRequestAccountInfo | null;
  ExistingBinding: TargetBindingState | null;
  RequestedScopes: readonly string[];
  Reason?: string | null;
  CurrentUserIsOrgAdmin?: boolean;
  CrossPrincipalWarning?: BindingRequestCrossPrincipalWarning | null;
  ContinueLabel?: string | null;
  FallbackTitle?: string | null;
}

/** Per-scope row projection rendered inside the Binding Request Card scope checklist. */
export interface BindingRequestScopeItemView {
  Scope: string;
  Label: string;
  Description: string | null;
  Risk: BindingRequestScopeRisk;
  IsRequested: boolean;
  IsAlreadyBound: boolean;
  IsAlreadyGrantedOnToken: boolean;
  IsMissingFromBinding: boolean;
  IsMissingFromToken: boolean;
  IsSelected: boolean;
  ReadOnly: boolean;
}

/** Complete deterministic state projection computed from {@link BindingRequestCardModel}. */
export interface BindingRequestResolvedState {
  Phase: BindingRequestPhase;
  NeedsOAuthConsent: boolean;
  CanPrimaryAct: boolean;
  PrimaryActionLabel: string;
  StatusBadgeLabel: string;
  StatusBadgeTone: BindingRequestBadgeTone;
  Scopes: readonly BindingRequestScopeItemView[];
  SelectedScopes: readonly string[];
  MissingBindingScopes: readonly string[];
  MissingTokenScopes: readonly string[];
  HasElevatedScopeSelected: boolean;
  ZeroScopesSelected: boolean;
}

/** Matches write/send/delete/modify/admin OAuth scope tokens (case-insensitive boundary match). */
const ELEVATED_SCOPE_PATTERN = /(^|[.:_/-])(send|write|readwrite|modify|delete|manage|admin|post)($|[.:_/-])/i;

/** Status values indicating an account exists but requires OAuth reconnection. */
const RECONNECT_STATUSES: ReadonlySet<string> = new Set(['expired', 'revoked', 'error']);

/** Status values treated as disconnected (equivalent to no active account). */
const DISCONNECTED_STATUSES: ReadonlySet<string> = new Set(['disconnected', 'deleted', 'inactive']);

/** Maximum display length for plain-text reason strings rendered on the card. */
export const MAX_BINDING_REQUEST_REASON_LENGTH = 240; // Caps LLM-authored reason copy to prevent card bloat or phishing text walls

function normalizeToken(scope: string): string {
  return scope.trim().toLowerCase();
}

/**
 * Deterministically classifies an OAuth scope token as `'read'` or `'elevated'` (write/send/delete/admin).
 */
export function ClassifyScopeRisk(scope: string): BindingRequestScopeRisk {
  const trimmed = scope.trim();
  if (!trimmed) {
    return 'read';
  }
  return ELEVATED_SCOPE_PATTERN.test(trimmed) ? 'elevated' : 'read';
}

/**
 * Sanitizes and deduplicates requested scopes against strict backend validation rules
 * and the provider's canonical catalog (when available).
 */
export function SanitizeRequestedScopes(
  requestedScopes: readonly string[],
  availableScopes: readonly ConnectedAccountScopeItem[],
): string[] {
  const catalogByLower = new Map<string, string>();
  for (const item of availableScopes) {
    const trimmed = item.Scope.trim();
    if (trimmed) {
      catalogByLower.set(normalizeToken(trimmed), trimmed);
    }
  }

  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of requestedScopes) {
    if (typeof raw !== 'string') {
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const validation = ValidateAllowedScopes([trimmed]);
    if (!validation.Valid) {
      continue;
    }
    const lower = normalizeToken(trimmed);
    const canonical = catalogByLower.get(lower);
    // When a provider catalog exists, intersect fail-closed so arbitrary invented scopes are stripped.
    if (catalogByLower.size > 0 && !canonical) {
      continue;
    }
    const finalScope = canonical ?? trimmed;
    const finalLower = normalizeToken(finalScope);
    if (!seen.has(finalLower) && clean.length < MAX_BINDING_SCOPES) {
      seen.add(finalLower);
      clean.push(finalScope);
    }
  }
  return clean;
}

/**
 * Computes the effective default selected scopes for a binding request (existing bound scopes
 * unioned with sanitized requested scopes, or all available scopes when requested list is empty).
 */
export function BuildDefaultBindingRequestScopes(model: BindingRequestCardModel): string[] {
  const catalog = BuildDisplayScopeCatalog(model.RequestedScopes, model.Provider.AvailableScopes);
  const sanitizedRequested = SanitizeRequestedScopes(model.RequestedScopes, model.Provider.AvailableScopes);

  const existingBound = resolveBoundScopesSet(model.ExistingBinding, catalog);
  const combined: string[] = [];
  const seen = new Set<string>();

  for (const item of catalog) {
    const lower = normalizeToken(item.Scope);
    if (existingBound.has(lower) || sanitizedRequested.some((s) => normalizeToken(s) === lower)) {
      if (!seen.has(lower)) {
        seen.add(lower);
        combined.push(item.Scope);
      }
    }
  }

  if (combined.length > 0) {
    return combined;
  }
  // If no scopes were requested and none were bound, pre-select read-only scopes first (least privilege),
  // falling back to all catalog scopes if none classify as read-only.
  const readOnly = catalog.filter((item) => ClassifyScopeRisk(item.Scope) === 'read').map((item) => item.Scope);
  if (readOnly.length > 0) {
    return readOnly;
  }
  return catalog.map((item) => item.Scope);
}

/**
 * Resolves the user's current checkbox selection against strict validation and catalog rules.
 */
export function ResolveEffectiveSelectedScopes(
  model: BindingRequestCardModel,
  userSelectedScopes: readonly string[] | null | undefined,
): string[] {
  if (userSelectedScopes === null || userSelectedScopes === undefined) {
    return BuildDefaultBindingRequestScopes(model);
  }
  return SanitizeRequestedScopes(userSelectedScopes, model.Provider.AvailableScopes);
}

function resolveBoundScopesSet(
  binding: TargetBindingState | null,
  catalog: readonly ConnectedAccountScopeItem[],
): Set<string> {
  const set = new Set<string>();
  if (!binding || !binding.IsBound || !binding.IsEnabled || binding.HasInvalidScopes) {
    return set;
  }
  if (binding.AllowedScopes === null) {
    for (const item of catalog) {
      set.add(normalizeToken(item.Scope));
    }
    return set;
  }
  for (const scope of binding.AllowedScopes) {
    const lower = normalizeToken(scope);
    if (lower) {
      set.add(lower);
    }
  }
  return set;
}

function resolveTokenGrantedScopesSet(
  account: BindingRequestAccountInfo | null,
  catalog: readonly ConnectedAccountScopeItem[],
): { Known: boolean; Scopes: Set<string> } {
  const set = new Set<string>();
  if (!account) {
    return { Known: false, Scopes: set };
  }
  if (account.GrantedScopes === null || account.GrantedScopes === undefined) {
    // Unknown token grants: treat catalog scopes as granted unless account is broken
    for (const item of catalog) {
      set.add(normalizeToken(item.Scope));
    }
    return { Known: false, Scopes: set };
  }
  for (const scope of account.GrantedScopes) {
    const lower = normalizeToken(scope);
    if (lower) {
      set.add(lower);
    }
  }
  return { Known: true, Scopes: set };
}

function resolveAccountHealth(account: BindingRequestAccountInfo | null): 'none' | 'connected' | 'reconnect' {
  if (!account) {
    return 'none';
  }
  const status = (account.Status ?? '').trim().toLowerCase();
  if (!status || DISCONNECTED_STATUSES.has(status)) {
    return 'none';
  }
  if (RECONNECT_STATUSES.has(status)) {
    return 'reconnect';
  }
  return 'connected';
}

function resolvePhase(params: {
  IsEnabledForOrg: boolean;
  AccountHealth: 'none' | 'connected' | 'reconnect';
  HasActiveBinding: boolean;
  MissingBindingScopes: readonly string[];
  MissingTokenScopes: readonly string[];
}): BindingRequestPhase {
  if (!params.IsEnabledForOrg) {
    return 'org_disabled';
  }
  if (params.AccountHealth === 'none') {
    return 'connect_and_bind';
  }
  if (params.AccountHealth === 'reconnect') {
    return 'reconnect_required';
  }
  if (!params.HasActiveBinding) {
    return 'ready_to_bind';
  }
  if (params.MissingBindingScopes.length > 0 || params.MissingTokenScopes.length > 0) {
    return 'expand_scopes';
  }
  return 'bound';
}

function buildPhasePresentation(params: {
  Phase: BindingRequestPhase;
  ProviderName: string;
  NeedsOAuthConsent: boolean;
  CurrentUserIsOrgAdmin: boolean;
  ContinueLabel: string | null;
  PrincipalName: string;
}): {
  PrimaryActionLabel: string;
  StatusBadgeLabel: string;
  StatusBadgeTone: BindingRequestBadgeTone;
} {
  switch (params.Phase) {
    case 'org_disabled':
      return {
        PrimaryActionLabel: params.CurrentUserIsOrgAdmin
          ? 'Enable for Organization'
          : 'Admin Required',
        StatusBadgeLabel: 'Disabled by Organization',
        StatusBadgeTone: 'error',
      };
    case 'connect_and_bind':
      return {
        PrimaryActionLabel: `Connect ${params.ProviderName} & Bind`,
        StatusBadgeLabel: 'Account Not Connected',
        StatusBadgeTone: 'brand',
      };
    case 'reconnect_required':
      return {
        PrimaryActionLabel: `Reconnect ${params.ProviderName}`,
        StatusBadgeLabel: 'Reconnect Required',
        StatusBadgeTone: 'warning',
      };
    case 'ready_to_bind':
      return {
        PrimaryActionLabel: 'Approve & Bind',
        StatusBadgeLabel: 'Ready to Bind',
        StatusBadgeTone: 'info',
      };
    case 'expand_scopes':
      return {
        PrimaryActionLabel: params.NeedsOAuthConsent ? 'Grant & Expand Scopes' : 'Expand Scopes',
        StatusBadgeLabel: 'Additional Scopes Needed',
        StatusBadgeTone: 'warning',
      };
    case 'bound':
      return {
        PrimaryActionLabel: params.ContinueLabel?.trim() || `Continue with ${params.PrincipalName}`,
        StatusBadgeLabel: 'Bound',
        StatusBadgeTone: 'success',
      };
  }
}

/**
 * Pure 4+1 Smart State Machine computing the complete view-model for a Binding Request Card.
 */
export function ComputeBindingRequestState(
  model: BindingRequestCardModel,
  userSelectedScopes?: readonly string[] | null,
): BindingRequestResolvedState {
  const sanitizedRequested = SanitizeRequestedScopes(model.RequestedScopes, model.Provider.AvailableScopes);
  const requestedSet = new Set(sanitizedRequested.map(normalizeToken));
  const fullCatalog = BuildDisplayScopeCatalog(sanitizedRequested, model.Provider.AvailableScopes);

  const boundSet = resolveBoundScopesSet(model.ExistingBinding, fullCatalog);
  const tokenGrants = resolveTokenGrantedScopesSet(model.ExistingAccount, fullCatalog);
  const accountHealth = resolveAccountHealth(model.ExistingAccount);
  const hasActiveBinding = Boolean(
    model.ExistingBinding &&
      model.ExistingBinding.IsBound &&
      model.ExistingBinding.IsEnabled &&
      !model.ExistingBinding.HasInvalidScopes,
  );

  // Determine missing requested scopes (for phase detection)
  const missingBindingScopes: string[] = [];
  const missingTokenScopes: string[] = [];
  for (const scope of sanitizedRequested) {
    const lower = normalizeToken(scope);
    if (!boundSet.has(lower)) {
      missingBindingScopes.push(scope);
    }
    if (tokenGrants.Known && !tokenGrants.Scopes.has(lower)) {
      missingTokenScopes.push(scope);
    }
  }

  const phase = resolvePhase({
    IsEnabledForOrg: model.Provider.IsEnabledForOrg,
    AccountHealth: accountHealth,
    HasActiveBinding: hasActiveBinding,
    MissingBindingScopes: missingBindingScopes,
    MissingTokenScopes: missingTokenScopes,
  });

  const selectedScopes = ResolveEffectiveSelectedScopes(model, userSelectedScopes);
  const selectedSet = new Set(selectedScopes.map(normalizeToken));

  // Build visible scope rows: all requested scopes + any already-bound scopes (or full catalog when requested is empty)
  const visibleCatalog =
    sanitizedRequested.length > 0
      ? fullCatalog.filter(
          (item) =>
            requestedSet.has(normalizeToken(item.Scope)) ||
            boundSet.has(normalizeToken(item.Scope)) ||
            selectedSet.has(normalizeToken(item.Scope)),
        )
      : fullCatalog;

  const isReadOnlyList = phase === 'org_disabled' || phase === 'bound';
  const scopes: BindingRequestScopeItemView[] = visibleCatalog.map((item) => {
    const lower = normalizeToken(item.Scope);
    const isAlreadyBound = boundSet.has(lower);
    const isAlreadyGrantedOnToken = !tokenGrants.Known || tokenGrants.Scopes.has(lower);
    const isRequested = requestedSet.has(lower);
    return {
      Scope: item.Scope,
      Label: item.Label,
      Description: item.Description ?? null,
      Risk: ClassifyScopeRisk(item.Scope),
      IsRequested: isRequested,
      IsAlreadyBound: isAlreadyBound,
      IsAlreadyGrantedOnToken: isAlreadyGrantedOnToken,
      IsMissingFromBinding: isRequested && !isAlreadyBound,
      IsMissingFromToken: isRequested && !isAlreadyGrantedOnToken,
      IsSelected: selectedSet.has(lower),
      ReadOnly: isReadOnlyList,
    };
  });

  // Check if any currently selected scope requires OAuth incremental consent
  const selectedMissingFromToken = selectedScopes.some(
    (s) => tokenGrants.Known && !tokenGrants.Scopes.has(normalizeToken(s)),
  );
  const needsOAuthConsent =
    phase === 'connect_and_bind' ||
    phase === 'reconnect_required' ||
    (phase === 'expand_scopes' && selectedMissingFromToken) ||
    (phase === 'ready_to_bind' && selectedMissingFromToken);

  const isOrgAdmin = Boolean(model.CurrentUserIsOrgAdmin);
  const zeroScopesSelected = selectedScopes.length === 0 && scopes.length > 0;

  let canPrimaryAct = true;
  if (phase === 'org_disabled') {
    canPrimaryAct = isOrgAdmin;
  } else if (phase !== 'bound' && zeroScopesSelected) {
    canPrimaryAct = false;
  }

  const presentation = buildPhasePresentation({
    Phase: phase,
    ProviderName: model.Provider.ProviderName,
    NeedsOAuthConsent: needsOAuthConsent,
    CurrentUserIsOrgAdmin: isOrgAdmin,
    ContinueLabel: model.ContinueLabel ?? null,
    PrincipalName: model.Principal.Name,
  });

  const hasElevatedScopeSelected = scopes.some(
    (row) => row.IsSelected && row.Risk === 'elevated',
  );

  return {
    Phase: phase,
    NeedsOAuthConsent: needsOAuthConsent,
    CanPrimaryAct: canPrimaryAct,
    PrimaryActionLabel: presentation.PrimaryActionLabel,
    StatusBadgeLabel: presentation.StatusBadgeLabel,
    StatusBadgeTone: presentation.StatusBadgeTone,
    Scopes: scopes,
    SelectedScopes: selectedScopes,
    MissingBindingScopes: missingBindingScopes,
    MissingTokenScopes: missingTokenScopes,
    HasElevatedScopeSelected: hasElevatedScopeSelected,
    ZeroScopesSelected: zeroScopesSelected,
  };
}
