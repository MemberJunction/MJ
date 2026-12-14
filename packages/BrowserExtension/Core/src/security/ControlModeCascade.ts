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

import { BaseSingleton } from '@memberjunction/global';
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

/**
 * Normalizes a server URL string for exact-origin and URL comparison under MDM policy.
 */
function normalizeServerUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return '';
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.origin.toLowerCase() + parsed.pathname.replace(/\/+$/, '');
    } catch {
        return trimmed.replace(/\/+$/, '').toLowerCase();
    }
}

function matchesAllowedServerUrl(candidateUrl: string, allowEntry: string): boolean {
    const normCandidate = normalizeServerUrl(candidateUrl);
    const normAllow = normalizeServerUrl(allowEntry);
    if (!normCandidate || !normAllow) {
        return false;
    }
    if (normCandidate === normAllow) {
        return true;
    }
    try {
        const candidateOrigin = new URL(candidateUrl).origin.toLowerCase();
        const allowOrigin = new URL(allowEntry).origin.toLowerCase();
        return candidateOrigin === allowOrigin && normAllow === allowOrigin;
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
     * Clamps a requested {@link RealtimeChannelExposure} to an MDM or enterprise exposure ceiling.
     */
    public static ClampExposureToCeiling(
        requested: RealtimeChannelExposure,
        ceiling?: RealtimeChannelExposure | null
    ): RealtimeChannelExposure {
        if (!ceiling) {
            return requested;
        }
        return EXPOSURE_RANK[requested] <= EXPOSURE_RANK[ceiling] ? requested : ceiling;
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
        const lockedUrl = managedPolicy?.LockedServerUrl?.trim() || '';
        const allowedUrls = (managedPolicy?.AllowedServerUrls ?? [])
            .map((u) => u.trim())
            .filter(Boolean);
        const requested = requestedServerUrl?.trim() || '';
        const fallback = brandDefaultServerUrl?.trim() || '';

        if (lockedUrl) {
            const isAllowed = !requested || matchesAllowedServerUrl(requested, lockedUrl);
            return {
                EffectiveServerUrl: lockedUrl,
                ServerUrlAllowed: isAllowed,
                ServerUrlLockedByManagedPolicy: true,
            };
        }

        const candidate = requested || fallback;
        if (allowedUrls.length > 0) {
            if (candidate && allowedUrls.some((entry) => matchesAllowedServerUrl(candidate, entry))) {
                return {
                    EffectiveServerUrl: candidate,
                    ServerUrlAllowed: true,
                    ServerUrlLockedByManagedPolicy: false,
                };
            }
            return {
                EffectiveServerUrl: allowedUrls[0],
                ServerUrlAllowed: !candidate,
                ServerUrlLockedByManagedPolicy: false,
            };
        }

        return {
            EffectiveServerUrl: candidate || null,
            ServerUrlAllowed: true,
            ServerUrlLockedByManagedPolicy: false,
        };
    }

    /**
     * Evaluates the 4-layer configuration cascade, Browser Runtime Capability Gate (`RuntimeSupportsDebuggerCDP`),
     * Enterprise Safety Ceiling (`AllowDebuggerCDP`), and `chrome.storage.managed` MDM policies.
     */
    public Resolve(input: BrowserControlCascadeInput): BrowserControlCascadeResolution {
        const managed = input.ManagedPolicy ?? null;
        const tenantOrgId = managed?.TenantOrganizationID?.trim() || null;

        const requestedExposure: RealtimeChannelExposure =
            input.UserRequestedExposure ?? input.BrandDefaultExposure ?? 'pixels';
        const exposureCeiling = managed?.LockedExposureCeiling ?? null;
        const effectiveExposure = ControlModeCascade.ClampExposureToCeiling(
            requestedExposure,
            exposureCeiling
        );
        const exposureLocked =
            exposureCeiling !== null &&
            (EXPOSURE_RANK[effectiveExposure] < EXPOSURE_RANK[requestedExposure] ||
                exposureCeiling === 'none' ||
                exposureCeiling === 'state');

        const supportResolution = SupportPermissionLadder.Resolve({
            BrandDefaultLevel: input.BrandDefaultSupportPermission,
            UserRequestedLevel: input.UserRequestedSupportPermission,
            EnterpriseCeiling: managed?.LockedSupportPermissionCeiling ?? null,
        });
        const supportLocked = Boolean(managed?.LockedSupportPermissionCeiling);

        const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
            input.RequestedServerUrl,
            input.BrandDefaultServerUrl,
            managed
        );

        const managedPolicyActive = Boolean(
            managed &&
                (managed.LockedServerUrl ||
                    (managed.AllowedServerUrls && managed.AllowedServerUrls.length > 0) ||
                    managed.LockedSupportPermissionCeiling ||
                    managed.LockedExposureCeiling ||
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
        if (input.BrandDefaultBackend) {
            configuredMode = input.BrandDefaultBackend;
            winningLayer = 'brand-default';
            reason = `Resolved from Brand default (${configuredMode}).`;
        }

        // Layer 2b: Agent / Application Default
        if (input.AgentDefaultBackend) {
            configuredMode = input.AgentDefaultBackend;
            winningLayer = 'agent-default';
            reason = `Resolved from Application/Agent default (${configuredMode}).`;
        }

        // Layer 3: Domain or Playbook Rule
        if (input.DomainRuleBackend) {
            configuredMode = input.DomainRuleBackend;
            winningLayer = 'domain-or-playbook-rule';
            reason = `Resolved from Domain or Playbook rule (${configuredMode}).`;
        }

        // Layer 4: User Runtime Override in Trust Bar
        if (input.UserRuntimeOverride) {
            configuredMode = input.UserRuntimeOverride;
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
 * Singleton store managing per-domain user preferences via `UserInfoEngine.Instance` (`MJ: User Settings`).
 */
export class DomainPolicyPreferencesStore extends BaseSingleton<DomainPolicyPreferencesStore> {
    private readonly inMemoryCache = new Map<string, BrowserExtensionDomainPolicyEntry>();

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
     * Reads the saved domain policy entry for a hostname.
     */
    public GetDomainPolicy(hostname: string): BrowserExtensionDomainPolicyEntry | null {
        const key = this.normalizeHostname(hostname);
        if (!key) {
            return null;
        }
        this.hydrateFromUserInfoEngine();
        return this.inMemoryCache.get(key) ?? null;
    }

    /**
     * Updates and persists the user's domain policy via `UserInfoEngine.Instance.SetSettingDebounced()`.
     */
    public SetDomainPolicy(
        hostname: string,
        update: {
            ControlBackend?: BrowserControlBackendMode;
            ControlMode?: ExtensionBrowserControlMode;
            Exposure?: RealtimeChannelExposure;
            SupportPermissionLevel?: SupportPermissionLevel;
        }
    ): BrowserExtensionDomainPolicyEntry {
        const key = this.normalizeHostname(hostname);
        this.hydrateFromUserInfoEngine();
        const existing = this.inMemoryCache.get(key);
        const merged: BrowserExtensionDomainPolicyEntry = {
            Hostname: key,
            ControlBackend: update.ControlBackend ?? existing?.ControlBackend,
            ControlMode: update.ControlMode ?? existing?.ControlMode,
            Exposure: update.Exposure ?? existing?.Exposure,
            SupportPermissionLevel:
                update.SupportPermissionLevel ?? existing?.SupportPermissionLevel,
            UpdatedAtIso: new Date().toISOString(),
        };
        this.inMemoryCache.set(key, merged);
        this.persistToUserInfoEngine();
        return merged;
    }

    /**
     * Clears the in-memory cache (for unit tests).
     */
    public ClearCache(): void {
        this.inMemoryCache.clear();
    }

    private hydrateFromUserInfoEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY);
            if (!raw) {
                return;
            }
            const parsed = JSON.parse(raw) as Record<string, BrowserExtensionDomainPolicyEntry>;
            if (parsed && typeof parsed === 'object') {
                for (const [k, v] of Object.entries(parsed)) {
                    if (v && typeof v === 'object') {
                        this.inMemoryCache.set(k.toLowerCase(), v);
                    }
                }
            }
        } catch {
            // UserInfoEngine may not be initialized in standalone unit tests
        }
    }

    private persistToUserInfoEngine(): void {
        try {
            const obj: Record<string, BrowserExtensionDomainPolicyEntry> = {};
            for (const [k, v] of this.inMemoryCache.entries()) {
                obj[k] = v;
            }
            UserInfoEngine.Instance.SetSettingDebounced(
                BROWSER_EXTENSION_DOMAIN_POLICY_SETTING_KEY,
                JSON.stringify(obj)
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
