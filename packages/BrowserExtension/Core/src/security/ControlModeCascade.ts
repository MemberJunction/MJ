/**
 * @fileoverview 4-Layer Configuration Cascade for Browser Control Mode & Per-Domain Policy Persistence.
 *
 * Implements the cascade defined in `plans/browser-extension-architecture.md` §3.3:
 * ```
 * 1. Code Default ('content-script')
 *    ↓ overridden by
 * 2. Brand / Application Default (mj-extension-brand.json / Application.AgentSettings.BrowserExtension)
 *    ↓ overridden by
 * 3. Agent / Playbook / Domain Rule (BrowserContextRule.PreferredControlBackend / Playbook step)
 *    ↓ overridden by (within policy ceiling)
 * 4. User Runtime Toggle in the Side Panel Trust Bar (persisted per-domain via UserInfoEngine)
 * ```
 *
 * Per MJ Critical Rule 9, user preferences are persisted exclusively through `UserInfoEngine.Instance`
 * (`MJ: User Settings` key `mj.browserExtension.domainPolicy.v1`) — **never** `window.localStorage`.
 *
 * @module @memberjunction/browser-extension-core
 */

import { BaseSingleton, UUIDsEqual } from '@memberjunction/global';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { RealtimeChannelExposure } from '@memberjunction/ai-core-plus';
import type {
    BrowserControlBackendMode,
    BrowserControlCascadeInput,
    BrowserControlCascadeResolution,
    BrowserExtensionDomainPolicyEntry,
    ConcreteBrowserControlBackend,
    EnterpriseManagedPolicy,
    ExtensionBrowserControlMode,
    SupportPermissionLevel,
} from '../types/extension-types.js';
import { SupportPermissionLadder } from './SupportPermissionLadder.js';

/**
 * `MJ: User Settings` key storing per-domain control backend, collaboration mode, and exposure preferences.
 */
export const BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY = 'mj.browserExtension.domainPolicy.v1';

const EXPOSURE_RANK: Readonly<Record<RealtimeChannelExposure, number>> = {
    none: 0,
    state: 1,
    pixels: 2,
};

const ROOT_ORIGIN_ALLOWED_PATHS: ReadonlySet<string> = new Set(['/', '/graphql', '/api/graphql']);

/**
 * Parses and sanitizes an `http://` or `https://` server URL, stripping query strings,
 * hashes, and userinfo (`username`/`password`). Returns `null` for invalid or non-HTTP(S) URLs.
 */
function sanitizeEffectiveServerUrl(rawUrl: unknown): string | null {
    if (typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        const cleanPath = parsed.pathname.replace(/\/+$/, '');
        return `${parsed.origin}${cleanPath}`;
    } catch {
        return null;
    }
}

function hasDisallowedPathTraversal(pathname: string): boolean {
    const lower = pathname.toLowerCase();
    if (lower.includes('%2e') || lower.includes('\\')) {
        return true;
    }
    return pathname.split('/').some((seg) => seg === '..');
}

function matchesAllowedServerUrl(candidateUrl: string, allowEntry: string): boolean {
    const trimmedCandidate = candidateUrl.trim();
    const trimmedAllow = allowEntry.trim();
    if (!trimmedCandidate || !trimmedAllow) {
        return false;
    }
    try {
        const parsedCandidate = new URL(trimmedCandidate);
        const parsedAllow = new URL(trimmedAllow);
        if (
            (parsedCandidate.protocol !== 'http:' && parsedCandidate.protocol !== 'https:') ||
            (parsedAllow.protocol !== 'http:' && parsedAllow.protocol !== 'https:')
        ) {
            return false;
        }
        if (parsedCandidate.username || parsedCandidate.password) {
            return false;
        }
        if (hasDisallowedPathTraversal(parsedCandidate.pathname)) {
            return false;
        }
        const candidateOrigin = parsedCandidate.origin.toLowerCase();
        const allowOrigin = parsedAllow.origin.toLowerCase();
        if (candidateOrigin !== allowOrigin) {
            return false;
        }
        const candPath = parsedCandidate.pathname.replace(/\/+$/, '') || '/';
        const allowPath = parsedAllow.pathname.replace(/\/+$/, '') || '/';
        if (candPath === allowPath) {
            return true;
        }
        // Root-origin allowlist entries permit only canonical API root/GraphQL endpoints
        // (never arbitrary paths such as /open-redirect?...)
        if (allowPath === '/') {
            return (
                !parsedCandidate.search &&
                !parsedCandidate.hash &&
                ROOT_ORIGIN_ALLOWED_PATHS.has(candPath.toLowerCase())
            );
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * 4-Layer Configuration Cascade resolver for Browser Control Mode (`content-script`, `debugger-cdp`, `auto`),
 * enforcing the Browser Runtime Capability Gate (`RuntimeSupportsDebuggerCDP`), the Enterprise
 * Safety Ceiling (`AgentAllowDebuggerCDP`), and `chrome.storage.managed` MDM policies
 * (`LockedServerUrl`, `AllowedServerUrls`, `LockedSupportPermissionCeiling`, `LockedExposureCeiling`,
 * and `TenantOrganizationID`).
 */
export class ControlModeCascade {
    /**
     * Detects whether a given browser runtime global exposes the Chromium `chrome.debugger` CDP namespace.
     * Returns `false` on Firefox and Safari runtimes where `chrome.debugger` is absent.
     */
    public static DetectRuntimeDebuggerSupport(runtimeGlobal?: Record<string, unknown>): boolean {
        const g = runtimeGlobal ?? (globalThis as Record<string, unknown>);
        const chromeNamespace = g['chrome'] as Record<string, unknown> | undefined;
        return Boolean(chromeNamespace && chromeNamespace['debugger']);
    }

    /**
     * Type guard checking whether a runtime value is a valid {@link RealtimeChannelExposure}.
     */
    public static IsValidExposure(value: unknown): value is RealtimeChannelExposure {
        return value === 'none' || value === 'state' || value === 'pixels';
    }

    /**
     * Normalizes an untrusted or persisted {@link RealtimeChannelExposure}, failing closed to
     * `fallback` (default `'none'`) for unrecognized values.
     */
    public static NormalizeExposure(
        value: unknown,
        fallback: RealtimeChannelExposure = 'none'
    ): RealtimeChannelExposure {
        return this.IsValidExposure(value) ? value : fallback;
    }

    /**
     * Type guard checking whether a runtime value is a valid {@link BrowserControlBackendMode}.
     */
    public static IsValidBackendMode(value: unknown): value is BrowserControlBackendMode {
        return value === 'content-script' || value === 'debugger-cdp' || value === 'auto';
    }

    /**
     * Normalizes an untrusted or persisted {@link BrowserControlBackendMode}, failing closed to
     * `fallback` (default `'content-script'`) for unrecognized values.
     */
    public static NormalizeBackendMode(
        value: unknown,
        fallback: BrowserControlBackendMode = 'content-script'
    ): BrowserControlBackendMode {
        return this.IsValidBackendMode(value) ? value : fallback;
    }

    /**
     * Type guard checking whether a runtime value is a valid {@link ExtensionBrowserControlMode}.
     */
    public static IsValidControlMode(value: unknown): value is ExtensionBrowserControlMode {
        return value === 'ObserveOnly' || value === 'GuideOnly' || value === 'Collaborative';
    }

    /**
     * Clamps a requested {@link RealtimeChannelExposure} to an MDM or enterprise exposure ceiling.
     * Unrecognized exposure or ceiling values fail closed to `'none'`.
     */
    public static ClampExposureToCeiling(
        requested: RealtimeChannelExposure,
        ceiling?: RealtimeChannelExposure | null
    ): RealtimeChannelExposure {
        const safeRequested = this.NormalizeExposure(requested, 'none');
        if (ceiling === undefined || ceiling === null) {
            return safeRequested;
        }
        const safeCeiling = this.NormalizeExposure(ceiling, 'none');
        return EXPOSURE_RANK[safeRequested] <= EXPOSURE_RANK[safeCeiling] ? safeRequested : safeCeiling;
    }

    /**
     * Resolves the effective server URL and allowlist compliance under MDM `LockedServerUrl` and
     * `AllowedServerUrls` policies.
     */
    public static ResolveManagedServerUrlPolicy(
        requestedServerUrl: string | undefined,
        brandDefaultServerUrl: string | undefined,
        managedPolicy?: EnterpriseManagedPolicy | null
    ): {
        EffectiveServerUrl: string | null;
        ServerUrlAllowed: boolean;
        ServerUrlLockedByManagedPolicy: boolean;
    } {
        const hasLockedField =
            managedPolicy?.LockedServerUrl !== undefined && managedPolicy.LockedServerUrl !== null;
        const lockedRaw =
            typeof managedPolicy?.LockedServerUrl === 'string'
                ? managedPolicy.LockedServerUrl.trim()
                : '';
        const lockedUrl = lockedRaw ? sanitizeEffectiveServerUrl(lockedRaw) : null;

        const hasAllowedField =
            managedPolicy?.AllowedServerUrls !== undefined &&
            managedPolicy.AllowedServerUrls !== null;
        const requestedRaw =
            typeof requestedServerUrl === 'string' ? requestedServerUrl.trim() : '';
        const fallbackRaw =
            typeof brandDefaultServerUrl === 'string' ? brandDefaultServerUrl.trim() : '';

        if (hasLockedField) {
            if (!lockedUrl) {
                return {
                    EffectiveServerUrl: null,
                    ServerUrlAllowed: false,
                    ServerUrlLockedByManagedPolicy: true,
                };
            }
            const isAllowed = !requestedRaw || matchesAllowedServerUrl(requestedRaw, lockedUrl);
            return {
                EffectiveServerUrl: lockedUrl,
                ServerUrlAllowed: isAllowed,
                ServerUrlLockedByManagedPolicy: true,
            };
        }

        const candidateRaw = requestedRaw || fallbackRaw;
        if (hasAllowedField) {
            if (!Array.isArray(managedPolicy?.AllowedServerUrls)) {
                return {
                    EffectiveServerUrl: null,
                    ServerUrlAllowed: false,
                    ServerUrlLockedByManagedPolicy: false,
                };
            }
            const allowedUrls = managedPolicy.AllowedServerUrls
                .map((u) => sanitizeEffectiveServerUrl(u))
                .filter((u): u is string => u !== null);
            // Fail closed when AllowedServerUrls is explicitly specified as [] or contains no valid URLs
            if (allowedUrls.length === 0) {
                return {
                    EffectiveServerUrl: null,
                    ServerUrlAllowed: false,
                    ServerUrlLockedByManagedPolicy: false,
                };
            }
            if (
                candidateRaw &&
                allowedUrls.some((entry) => matchesAllowedServerUrl(candidateRaw, entry))
            ) {
                return {
                    EffectiveServerUrl: sanitizeEffectiveServerUrl(candidateRaw),
                    ServerUrlAllowed: true,
                    ServerUrlLockedByManagedPolicy: false,
                };
            }
            return {
                EffectiveServerUrl: allowedUrls[0],
                ServerUrlAllowed: !candidateRaw,
                ServerUrlLockedByManagedPolicy: false,
            };
        }

        const sanitizedCandidate = candidateRaw ? sanitizeEffectiveServerUrl(candidateRaw) : null;
        return {
            EffectiveServerUrl: sanitizedCandidate,
            ServerUrlAllowed: !candidateRaw || sanitizedCandidate !== null,
            ServerUrlLockedByManagedPolicy: false,
        };
    }

    /**
     * Evaluates the 4-layer configuration cascade, Browser Runtime Capability Gate (`RuntimeSupportsDebuggerCDP`),
     * Enterprise Safety Ceiling (`AllowDebuggerCDP`), and `chrome.storage.managed` MDM policies.
     */
    public Resolve(input: BrowserControlCascadeInput): BrowserControlCascadeResolution {
        const managed = input.ManagedPolicy ?? null;
        const tenantOrgId =
            typeof managed?.TenantOrganizationID === 'string'
                ? managed.TenantOrganizationID.trim() || null
                : null;

        const hasUserExposure =
            input.UserRequestedExposure !== undefined && input.UserRequestedExposure !== null;
        const hasBrandExposure =
            input.BrandDefaultExposure !== undefined && input.BrandDefaultExposure !== null;
        const requestedExposure: RealtimeChannelExposure = hasUserExposure
            ? ControlModeCascade.NormalizeExposure(input.UserRequestedExposure, 'none')
            : hasBrandExposure
              ? ControlModeCascade.NormalizeExposure(input.BrandDefaultExposure, 'none')
              : 'pixels';
        const hasExposureCeiling =
            managed?.LockedExposureCeiling !== undefined && managed.LockedExposureCeiling !== null;
        const exposureCeiling: RealtimeChannelExposure | null = hasExposureCeiling
            ? ControlModeCascade.NormalizeExposure(managed!.LockedExposureCeiling, 'none')
            : null;
        const effectiveExposure = ControlModeCascade.ClampExposureToCeiling(
            requestedExposure,
            exposureCeiling
        );
        const exposureLocked =
            exposureCeiling !== null &&
            (EXPOSURE_RANK[effectiveExposure] < EXPOSURE_RANK[requestedExposure] ||
                exposureCeiling === 'none' ||
                exposureCeiling === 'state');

        const hasSupportCeiling =
            managed?.LockedSupportPermissionCeiling !== undefined &&
            managed.LockedSupportPermissionCeiling !== null;
        const supportCeiling: SupportPermissionLevel | null = hasSupportCeiling
            ? SupportPermissionLadder.NormalizeLevel(managed!.LockedSupportPermissionCeiling, 'Disabled')
            : null;
        const supportResolution = SupportPermissionLadder.Resolve({
            BrandDefaultLevel: input.BrandDefaultSupportPermission,
            UserRequestedLevel: input.UserRequestedSupportPermission,
            EnterpriseCeiling: supportCeiling,
        });
        const supportLocked = hasSupportCeiling;

        const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
            input.RequestedServerUrl,
            input.BrandDefaultServerUrl,
            managed
        );

        const managedPolicyActive = Boolean(
            managed &&
                ((managed.LockedServerUrl !== undefined && managed.LockedServerUrl !== null) ||
                    (managed.AllowedServerUrls !== undefined && managed.AllowedServerUrls !== null) ||
                    hasSupportCeiling ||
                    hasExposureCeiling ||
                    tenantOrgId)
        );

        const runtimeSupportsDebugger = input.RuntimeSupportsDebuggerCDP !== false;

        // Browser Runtime Capability Gate: when running on Firefox or Safari (where chrome.debugger CDP is absent),
        // immediately lock to 'content-script' and forbid switching to debugger-cdp.
        if (!runtimeSupportsDebugger) {
            return {
                ConfiguredMode: 'content-script',
                EffectiveMode: 'content-script',
                ActiveBackend: 'content-script',
                WinningLayer: 'browser-runtime',
                LockedByLayer: 'browser-runtime',
                DebuggerPermitted: false,
                AllowSwitchToDebuggerCDP: false,
                EscalatedFromAuto: false,
                EffectiveExposure: effectiveExposure,
                ExposureLockedByManagedPolicy: exposureLocked,
                EffectiveSupportPermission: supportResolution.EffectiveLevel,
                SupportPermissionLockedByManagedPolicy: supportLocked,
                EffectiveServerUrl: serverPolicy.EffectiveServerUrl,
                ServerUrlAllowed: serverPolicy.ServerUrlAllowed,
                ServerUrlLockedByManagedPolicy: serverPolicy.ServerUrlLockedByManagedPolicy,
                TenantOrganizationID: tenantOrgId,
                ManagedPolicyActive: managedPolicyActive,
                Reason: 'Current browser runtime does not expose chrome.debugger CDP (e.g. Firefox or Safari); locked to content-script mode.',
            };
        }

        const debuggerPermitted = input.AgentAllowDebuggerCDP !== false;

        let configuredMode: BrowserControlBackendMode = 'content-script';
        let winningLayer: BrowserControlCascadeResolution['WinningLayer'] = 'code-default';
        let lockedByLayer: BrowserControlCascadeResolution['LockedByLayer'] = null;
        let reason = 'Defaulted to Mode 1 (content-script) browser control.';

        // Layer 2a: Brand Default
        if (input.BrandDefaultBackend !== undefined && input.BrandDefaultBackend !== null) {
            configuredMode = ControlModeCascade.NormalizeBackendMode(input.BrandDefaultBackend, 'content-script');
            winningLayer = 'brand-default';
            reason = `Resolved from Brand default (${configuredMode}).`;
        }

        // Layer 2b: Agent / Application Default
        if (input.AgentDefaultBackend !== undefined && input.AgentDefaultBackend !== null) {
            configuredMode = ControlModeCascade.NormalizeBackendMode(input.AgentDefaultBackend, 'content-script');
            winningLayer = 'agent-default';
            reason = `Resolved from Application/Agent default (${configuredMode}).`;
        }

        // Layer 3: Domain or Playbook Rule
        if (input.DomainRuleBackend !== undefined && input.DomainRuleBackend !== null) {
            configuredMode = ControlModeCascade.NormalizeBackendMode(input.DomainRuleBackend, 'content-script');
            winningLayer = 'domain-or-playbook-rule';
            reason = `Resolved from Domain or Playbook rule (${configuredMode}).`;
        }

        // Layer 4: User Runtime Override in Trust Bar
        if (input.UserRuntimeOverride !== undefined && input.UserRuntimeOverride !== null) {
            configuredMode = ControlModeCascade.NormalizeBackendMode(input.UserRuntimeOverride, 'content-script');
            winningLayer = 'user-runtime-override';
            reason = `Resolved from User runtime override (${configuredMode}).`;
        }

        // Enterprise Safety Ceiling: AllowDebuggerCDP === false clamps to 'content-script'
        if (!debuggerPermitted) {
            lockedByLayer = 'enterprise-safety-ceiling';
            if (configuredMode === 'debugger-cdp' || configuredMode === 'auto') {
                configuredMode = 'content-script';
                winningLayer = 'enterprise-safety-ceiling';
                reason =
                    'Enterprise policy (AllowDebuggerCDP: false) forbids chrome.debugger CDP attach; locked to content-script mode.';
            }
        }

        // Resolve Concrete Active Backend ('content-script' vs 'debugger-cdp')
        let activeBackend: ConcreteBrowserControlBackend = 'content-script';
        let escalatedFromAuto = false;

        if (configuredMode === 'debugger-cdp') {
            activeBackend = 'debugger-cdp';
        } else if (configuredMode === 'auto') {
            const shouldEscalate =
                debuggerPermitted &&
                (input.PlaybookRequireTrustedInput === true ||
                    input.LastActionRequiresTrustedInput === true);
            if (shouldEscalate) {
                activeBackend = 'debugger-cdp';
                escalatedFromAuto = true;
            } else {
                activeBackend = 'content-script';
            }
        }

        return {
            ConfiguredMode: configuredMode,
            EffectiveMode: configuredMode,
            ActiveBackend: activeBackend,
            WinningLayer: winningLayer,
            LockedByLayer: lockedByLayer,
            DebuggerPermitted: debuggerPermitted,
            AllowSwitchToDebuggerCDP: debuggerPermitted,
            EscalatedFromAuto: escalatedFromAuto,
            EffectiveExposure: effectiveExposure,
            ExposureLockedByManagedPolicy: exposureLocked,
            EffectiveSupportPermission: supportResolution.EffectiveLevel,
            SupportPermissionLockedByManagedPolicy: supportLocked,
            EffectiveServerUrl: serverPolicy.EffectiveServerUrl,
            ServerUrlAllowed: serverPolicy.ServerUrlAllowed,
            ServerUrlLockedByManagedPolicy: serverPolicy.ServerUrlLockedByManagedPolicy,
            TenantOrganizationID: tenantOrgId,
            ManagedPolicyActive: managedPolicyActive,
            Reason: reason,
        };
    }
}

/**
 * Provider context shape required to scope per-domain preferences by active user session.
 */
export type DomainPolicyProviderContext = Pick<IMetadataProvider, 'CurrentUser'>;

interface DomainPolicyScopeState {
    Entries: Map<string, BrowserExtensionDomainPolicyEntry>;
    PendingWrites: Map<string, BrowserExtensionDomainPolicyEntry>;
    LastAuthoritativeRaw: string | undefined;
    LastPersistedPayload: string | undefined;
    HasLoadedAuthoritativeSetting: boolean;
}

interface DomainPolicyScopeContext {
    ScopeKey: string;
    UserKey: string;
    ProviderKey: string;
    Engine: UserInfoEngine;
    ContextUser: UserInfo | undefined;
    ExplicitProvider: DomainPolicyProviderContext | undefined;
    IsUnauthenticated: boolean;
}

/**
 * Singleton store managing per-domain user preferences via `UserInfoEngine.Instance` (`MJ: User Settings`),
 * scoped by active user and metadata provider with authoritative setting reconciliation.
 */
export class DomainPolicyPreferencesStore extends BaseSingleton<DomainPolicyPreferencesStore> {
    private readonly scopedCaches = new Map<string, DomainPolicyScopeState>();
    private readonly providerIds = new WeakMap<object, number>();
    private nextProviderId = 1;

    protected constructor() {
        super();
    }

    /**
     * Global singleton instance of `DomainPolicyPreferencesStore`.
     */
    public static get Instance(): DomainPolicyPreferencesStore {
        return super.getInstance<DomainPolicyPreferencesStore>();
    }

    /**
     * Reads the saved domain policy entry for a hostname scoped to the active user and provider.
     * Explicit `null` for `provider` or `contextUser` resolves an isolated unauthenticated scope that
     * never reads from `UserInfoEngine.Instance`, and `UserInfoEngine` reads are gated to matching
     * `LoadedForUserId` and `ProviderToUse` identities.
     */
    public GetDomainPolicy(
        hostname: string,
        provider?: DomainPolicyProviderContext | null,
        contextUser?: UserInfo | null
    ): BrowserExtensionDomainPolicyEntry | null {
        const key = this.normalizeHostname(hostname);
        if (!key) {
            return null;
        }
        const scope = this.resolveScopeContext(provider, contextUser);
        const state = this.hydrateFromUserInfoEngine(scope);
        return state.Entries.get(key) ?? null;
    }

    /**
     * Updates and persists the user's domain policy via `UserInfoEngine.Instance.SetSettingDebounced()`.
     * Explicit `null` for `provider` or `contextUser` stays strictly in-memory under an isolated
     * unauthenticated scope, and `UserInfoEngine` writes are skipped unless `LoadedForUserId` and
     * `ProviderToUse` match the caller's scope.
     */
    public SetDomainPolicy(
        hostname: string,
        update: {
            ControlBackend?: BrowserControlBackendMode;
            ControlMode?: ExtensionBrowserControlMode;
            Exposure?: RealtimeChannelExposure;
            SupportPermissionLevel?: SupportPermissionLevel;
        },
        provider?: DomainPolicyProviderContext | null,
        contextUser?: UserInfo | null
    ): BrowserExtensionDomainPolicyEntry {
        const key = this.normalizeHostname(hostname);
        const scope = this.resolveScopeContext(provider, contextUser);
        const state = this.hydrateFromUserInfoEngine(scope);
        const existing = state.Entries.get(key);
        const merged: BrowserExtensionDomainPolicyEntry = this.sanitizeEntry(key, {
            Hostname: key,
            ControlBackend: update.ControlBackend ?? existing?.ControlBackend,
            ControlMode: update.ControlMode ?? existing?.ControlMode,
            Exposure: update.Exposure ?? existing?.Exposure,
            SupportPermissionLevel:
                update.SupportPermissionLevel ?? existing?.SupportPermissionLevel,
            UpdatedAtIso: new Date().toISOString(),
        });
        state.Entries.set(key, merged);
        if (this.canUseUserInfoEngine(scope)) {
            state.PendingWrites.set(key, merged);
            this.persistToUserInfoEngine(scope, state);
        }
        return merged;
    }

    /**
     * Invalidates all cached domain preferences (e.g. on sign-out or session transition).
     */
    public InvalidateSession(): void {
        this.scopedCaches.clear();
    }

    /**
     * Reconciles cached entries against authoritative `UserInfoEngine` settings while preserving
     * any active pending debounced writes.
     */
    public ReconcileFromEngine(
        provider?: DomainPolicyProviderContext | null,
        contextUser?: UserInfo | null
    ): void {
        const scope = this.resolveScopeContext(provider, contextUser);
        this.hydrateFromUserInfoEngine(scope);
    }

    /**
     * Clears the in-memory cache (for unit tests and session resets).
     */
    public ClearCache(
        provider?: DomainPolicyProviderContext | null,
        contextUser?: UserInfo | null
    ): void {
        if (provider !== undefined || contextUser !== undefined) {
            const scope = this.resolveScopeContext(provider, contextUser);
            this.scopedCaches.delete(scope.ScopeKey);
            return;
        }
        this.scopedCaches.clear();
    }

    private resolveScopeContext(
        provider?: DomainPolicyProviderContext | null,
        contextUser?: UserInfo | null
    ): DomainPolicyScopeContext {
        const engine = UserInfoEngine.Instance;
        if (
            provider === null ||
            contextUser === null ||
            (provider !== undefined && contextUser === undefined && provider.CurrentUser === null)
        ) {
            return {
                ScopeKey: 'none::anonymous',
                UserKey: 'anonymous',
                ProviderKey: 'none',
                Engine: engine,
                ContextUser: undefined,
                ExplicitProvider: undefined,
                IsUnauthenticated: true,
            };
        }

        let engineProvider: DomainPolicyProviderContext | undefined;
        try {
            engineProvider = engine.ProviderToUse;
        } catch {
            engineProvider = undefined;
        }
        const resolvedProvider = provider !== undefined ? provider : (engineProvider ?? null);
        const providerKey = this.getProviderScopeKey(resolvedProvider);
        const resolvedContextUser =
            contextUser !== undefined
                ? contextUser
                : (resolvedProvider?.CurrentUser ?? undefined);
        const rawUserId =
            resolvedContextUser?.ID ||
            (provider === undefined && contextUser === undefined ? engine.LoadedForUserId : '') ||
            '';
        const userKey = rawUserId ? rawUserId.trim().toLowerCase() : 'anonymous';
        return {
            ScopeKey: `${providerKey}::${userKey}`,
            UserKey: userKey,
            ProviderKey: providerKey,
            Engine: engine,
            ContextUser: resolvedContextUser,
            ExplicitProvider: provider,
            IsUnauthenticated: false,
        };
    }

    private canUseUserInfoEngine(scope: DomainPolicyScopeContext): boolean {
        if (scope.IsUnauthenticated) {
            return false;
        }
        let engineProvider: DomainPolicyProviderContext | undefined;
        try {
            engineProvider = scope.Engine.ProviderToUse;
        } catch {
            engineProvider = undefined;
        }
        const loadedForUserId = scope.Engine.LoadedForUserId;
        const userMatches =
            !loadedForUserId ||
            !scope.ContextUser?.ID ||
            UUIDsEqual(loadedForUserId, scope.ContextUser.ID);
        const providerMatches =
            scope.ExplicitProvider === undefined ||
            !engineProvider ||
            engineProvider === scope.ExplicitProvider;
        return userMatches && providerMatches;
    }

    private getProviderScopeKey(provider: DomainPolicyProviderContext | null | undefined): string {
        if (!provider || typeof provider !== 'object') {
            return 'none';
        }
        let id = this.providerIds.get(provider);
        if (id === undefined) {
            id = this.nextProviderId++;
            this.providerIds.set(provider, id);
        }
        return `provider:${id}`;
    }

    private getOrCreateScopeState(scopeKey: string): DomainPolicyScopeState {
        let state = this.scopedCaches.get(scopeKey);
        if (!state) {
            state = {
                Entries: new Map<string, BrowserExtensionDomainPolicyEntry>(),
                PendingWrites: new Map<string, BrowserExtensionDomainPolicyEntry>(),
                LastAuthoritativeRaw: undefined,
                LastPersistedPayload: undefined,
                HasLoadedAuthoritativeSetting: false,
            };
            this.scopedCaches.set(scopeKey, state);
        }
        return state;
    }

    private sanitizeEntry(
        hostname: string,
        raw: Record<string, unknown>
    ): BrowserExtensionDomainPolicyEntry {
        const entry: BrowserExtensionDomainPolicyEntry = {
            Hostname: hostname,
            UpdatedAtIso:
                typeof raw['UpdatedAtIso'] === 'string' && raw['UpdatedAtIso']
                    ? raw['UpdatedAtIso']
                    : new Date().toISOString(),
        };
        if (raw['ControlBackend'] !== undefined && raw['ControlBackend'] !== null) {
            entry.ControlBackend = ControlModeCascade.NormalizeBackendMode(
                raw['ControlBackend'],
                'content-script'
            );
        }
        if (raw['ControlMode'] !== undefined && raw['ControlMode'] !== null) {
            entry.ControlMode = ControlModeCascade.IsValidControlMode(raw['ControlMode'])
                ? raw['ControlMode']
                : 'ObserveOnly';
        }
        if (raw['Exposure'] !== undefined && raw['Exposure'] !== null) {
            entry.Exposure = ControlModeCascade.NormalizeExposure(raw['Exposure'], 'none');
        }
        if (raw['SupportPermissionLevel'] !== undefined && raw['SupportPermissionLevel'] !== null) {
            entry.SupportPermissionLevel = SupportPermissionLadder.NormalizeLevel(
                raw['SupportPermissionLevel'],
                'Disabled'
            );
        }
        return entry;
    }

    private hydrateFromUserInfoEngine(scope: DomainPolicyScopeContext): DomainPolicyScopeState {
        const state = this.getOrCreateScopeState(scope.ScopeKey);
        if (!this.canUseUserInfoEngine(scope)) {
            return state;
        }
        try {
            const raw = scope.Engine.GetSetting(
                BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY,
                scope.ContextUser
            );
            const hasPendingEngineWrite =
                typeof scope.Engine.PendingSettingsCount === 'number' &&
                scope.Engine.PendingSettingsCount > 0;

            if (typeof raw === 'string' && raw.length > 0) {
                const parsed = JSON.parse(raw) as Record<string, unknown>;
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    state.Entries.clear();
                    for (const [k, v] of Object.entries(parsed)) {
                        if (v && typeof v === 'object' && !Array.isArray(v)) {
                            const normalizedHost = this.normalizeHostname(k);
                            if (normalizedHost) {
                                state.Entries.set(
                                    normalizedHost,
                                    this.sanitizeEntry(normalizedHost, v as Record<string, unknown>)
                                );
                            }
                        }
                    }
                    state.HasLoadedAuthoritativeSetting = true;
                    state.LastAuthoritativeRaw = raw;

                    if (raw === state.LastPersistedPayload) {
                        if (!hasPendingEngineWrite) {
                            state.PendingWrites.clear();
                        }
                    } else if (hasPendingEngineWrite && state.PendingWrites.size > 0) {
                        for (const [k, v] of state.PendingWrites.entries()) {
                            state.Entries.set(k, v);
                        }
                    } else {
                        state.PendingWrites.clear();
                    }
                }
                return state;
            }

            if (
                state.HasLoadedAuthoritativeSetting ||
                state.LastAuthoritativeRaw !== undefined ||
                scope.UserKey !== 'anonymous' ||
                scope.ProviderKey !== 'none'
            ) {
                state.Entries.clear();
                if (hasPendingEngineWrite && state.PendingWrites.size > 0) {
                    for (const [k, v] of state.PendingWrites.entries()) {
                        state.Entries.set(k, v);
                    }
                } else {
                    state.PendingWrites.clear();
                }
                state.LastAuthoritativeRaw = raw ?? undefined;
            } else if (hasPendingEngineWrite && state.PendingWrites.size > 0) {
                state.Entries.clear();
                for (const [k, v] of state.PendingWrites.entries()) {
                    state.Entries.set(k, v);
                }
            }
        } catch {
            // UserInfoEngine may not be initialized in standalone unit tests
        }
        return state;
    }

    private persistToUserInfoEngine(
        scope: DomainPolicyScopeContext,
        state: DomainPolicyScopeState
    ): void {
        if (!this.canUseUserInfoEngine(scope)) {
            return;
        }
        try {
            const obj: Record<string, BrowserExtensionDomainPolicyEntry> = {};
            for (const [k, v] of state.Entries.entries()) {
                obj[k] = v;
            }
            const serialized = JSON.stringify(obj);
            state.LastPersistedPayload = serialized;
            scope.Engine.SetSettingDebounced(
                BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY,
                serialized,
                scope.ContextUser
            );
        } catch {
            // Ignore when UserInfoEngine is not connected to a server
        }
    }

    private normalizeHostname(hostnameOrUrl: string): string {
        const trimmed = (hostnameOrUrl ?? '').trim().toLowerCase();
        if (!trimmed) {
            return '';
        }
        if (trimmed.includes('://')) {
            try {
                return new URL(trimmed).hostname.toLowerCase();
            } catch {
                return trimmed;
            }
        }
        return trimmed.split('/')[0];
    }
}
