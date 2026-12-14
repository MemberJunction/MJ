/**
 * @fileoverview Side Panel Bootstrap Controller (`sidepanel-bootstrap.ts`) for the
 * MemberJunction Browser Extension.
 *
 * Wires together:
 * - {@link RuntimeBrandKitHydrator} (hydrates `--mj-*` CSS design tokens for `mj-copilot`, `betty`, `sidecar`)
 * - {@link LocalBrowserChannel} (Channels v2 contract + `EnableVisualPerception`)
 * - {@link BrowserContextEngine} (2-stage batched `RunViews()` Multi-App Context Braiding)
 * - {@link GuidedPlaybookRunner} (cross-site playbooks + Model-Blind Secret Vault Pipe)
 */

import { RealtimeChannelExposure } from '@memberjunction/ai-core-plus';
import {
    BraidedPageContextPayload,
    BrowserContextEngine,
    BrowserControlBackendMode,
    BrowserControlCascadeResolution,
    BrowserPageStateSnapshot,
    ControlModeCascade,
    EnterpriseManagedPolicy,
    ExtensionBrandProfile,
    ExtensionRunPrivacyMode,
    HydratedExtensionBrandTheme,
    LocalBrowserChannel,
    type PreActSupervisorHook,
    RuntimeBrandKitHydrator,
    SupportPermissionLadder,
    SupportPermissionLevel,
} from '@memberjunction/browser-extension-core';

/**
 * Controller managing the Extension Side Panel runtime lifecycle, MDM policy precedence,
 * {@link SupportPermissionLadder}, {@link PreActSupervisorHook}, and {@link ExtensionRunPrivacyMode}.
 */
export class ExtensionSidePanelController {
    public readonly Channel: LocalBrowserChannel;
    public readonly Hydrator: RuntimeBrandKitHydrator;
    private readonly cascade = new ControlModeCascade();
    private activeBrand: ExtensionBrandProfile;
    private hydratedTheme: HydratedExtensionBrandTheme | null = null;
    private latestContext: BraidedPageContextPayload | null = null;
    private controlMode: BrowserControlBackendMode = 'content-script';
    private managedPolicy: EnterpriseManagedPolicy | null = null;
    private supportPermissionLevel: SupportPermissionLevel = 'ActSupervised';
    private runPrivacyMode: ExtensionRunPrivacyMode = 'EphemeralPayload';
    private contextResolutionGeneration = 0;

    public constructor(brandProfile: ExtensionBrandProfile) {
        this.activeBrand = brandProfile;
        this.controlMode = brandProfile.DefaultControlBackend;
        this.runPrivacyMode = brandProfile.RunPrivacyMode ?? 'EphemeralPayload';
        this.Channel = new LocalBrowserChannel();
        this.Channel.SetRunPrivacyMode(this.runPrivacyMode);
        this.Hydrator = new RuntimeBrandKitHydrator();
    }

    /**
     * Hydrate the brand theme into `doc` and mount the Side Panel shell into `#mj-extension-sidepanel-root`.
     */
    public Mount(doc: Document = document): HydratedExtensionBrandTheme {
        this.hydratedTheme = this.Hydrator.HydrateFromBrandProfile(this.activeBrand);
        this.Hydrator.ApplyThemeToDocument(doc, this.hydratedTheme);

        const root = doc.getElementById('mj-extension-sidepanel-root');
        if (root) {
            root.setAttribute('data-brand-slug', this.activeBrand.BrandSlug);
            root.setAttribute('data-assistant-name', this.activeBrand.AssistantDisplayName);
            root.innerHTML = `
                <div class="mj-sidepanel-mounted-shell">
                    <header class="mj-sidepanel-brand-header">
                        <h1 class="mj-sidepanel-assistant-name">${this.escapeHtml(this.activeBrand.AssistantDisplayName)}</h1>
                        <p class="mj-sidepanel-tagline">${this.escapeHtml(this.activeBrand.Tagline)}</p>
                    </header>
                    <div class="mj-sidepanel-status" data-exposure="${this.Channel.Exposure}" data-control-mode="${this.controlMode}">
                        Perception: ${this.Channel.Exposure} | Mode: ${this.controlMode}
                    </div>
                </div>
            `;
        }
        return this.hydratedTheme;
    }

    /**
     * Resolve Multi-App Braided Context for a page state snapshot using `BrowserContextEngine.Instance`.
     * Discards in-flight results if permission, exposure, or a newer refresh supersedes this request.
     */
    public async RefreshPageContext(
        snapshot: BrowserPageStateSnapshot
    ): Promise<BraidedPageContextPayload | null> {
        const generation = ++this.contextResolutionGeneration;
        if (this.isPerceptionSuppressed()) {
            this.clearPerceptionState();
            return null;
        }
        const resolved = await BrowserContextEngine.Instance.ResolveBraidedContext(snapshot);
        if (generation !== this.contextResolutionGeneration || this.isPerceptionSuppressed()) {
            if (this.isPerceptionSuppressed()) {
                this.clearPerceptionState();
            }
            return null;
        }
        this.latestContext = resolved;
        return this.latestContext;
    }

    /**
     * Applies an enterprise MDM {@link EnterpriseManagedPolicy} (e.g. from `chrome.storage.managed`),
     * enforcing `LockedExposureCeiling`, `LockedSupportPermissionCeiling`, `LockedServerUrl`, and
     * `TenantOrganizationID` over user and brand defaults.
     */
    public ApplyManagedPolicy(policy: EnterpriseManagedPolicy | null): BrowserControlCascadeResolution {
        const sanitizedPolicy: EnterpriseManagedPolicy | null = policy ? { ...policy } : null;
        if (sanitizedPolicy) {
            if (
                sanitizedPolicy.LockedSupportPermissionCeiling !== undefined &&
                sanitizedPolicy.LockedSupportPermissionCeiling !== null
            ) {
                sanitizedPolicy.LockedSupportPermissionCeiling = SupportPermissionLadder.NormalizeLevel(
                    sanitizedPolicy.LockedSupportPermissionCeiling,
                    'Disabled'
                );
            }
            if (
                sanitizedPolicy.LockedExposureCeiling !== undefined &&
                sanitizedPolicy.LockedExposureCeiling !== null
            ) {
                sanitizedPolicy.LockedExposureCeiling = ControlModeCascade.NormalizeExposure(
                    sanitizedPolicy.LockedExposureCeiling,
                    'none'
                );
            }
        }
        this.contextResolutionGeneration += 1;
        this.managedPolicy = sanitizedPolicy;
        this.Channel.SetManagedPolicy(sanitizedPolicy);
        const resolution = this.cascade.Resolve({
            BrandDefaultBackend: this.activeBrand.DefaultControlBackend,
            UserRuntimeOverride: this.controlMode,
            AgentAllowDebuggerCDP: this.activeBrand.IncludeDebuggerPermission,
            ManagedPolicy: sanitizedPolicy,
            UserRequestedExposure: this.Channel.Exposure,
            UserRequestedSupportPermission: this.supportPermissionLevel,
            BrandDefaultServerUrl: this.activeBrand.DefaultServerUrl,
        });
        this.controlMode = resolution.EffectiveMode;
        this.supportPermissionLevel = resolution.EffectiveSupportPermission;
        this.Channel.ApplyExposure({ User: resolution.EffectiveExposure });
        this.Channel.SetSupportPermissionPolicy({
            UserRequestedLevel: this.supportPermissionLevel,
            OrgCeilingLevel: sanitizedPolicy?.LockedSupportPermissionCeiling ?? null,
        });
        if (this.isPerceptionSuppressed()) {
            this.clearPerceptionState();
        }
        return resolution;
    }

    /**
     * Registers a zero-DOM {@link PreActSupervisorHook} on {@link Channel}.
     */
    public SetPreActSupervisorHook(hook: PreActSupervisorHook | null): void {
        this.Channel.SetPreActSupervisorHook(hook);
    }

    /**
     * Updates the user's {@link SupportPermissionLevel}, always clamped to any active MDM ceiling.
     */
    public SetSupportPermissionLevel(level: SupportPermissionLevel): SupportPermissionLevel {
        this.contextResolutionGeneration += 1;
        const resolved = SupportPermissionLadder.Resolve({
            UserRequestedLevel: level,
            EnterpriseCeiling: this.managedPolicy?.LockedSupportPermissionCeiling ?? null,
        });
        this.supportPermissionLevel = resolved.EffectiveLevel;
        this.Channel.SetSupportPermissionPolicy({
            UserRequestedLevel: this.supportPermissionLevel,
            OrgCeilingLevel: this.managedPolicy?.LockedSupportPermissionCeiling ?? null,
        });
        if (this.isPerceptionSuppressed()) {
            this.clearPerceptionState();
        }
        return this.supportPermissionLevel;
    }

    /**
     * Update the user's Channels v2 exposure level (`'none' | 'state' | 'pixels'`),
     * clamped to any active MDM `LockedExposureCeiling`.
     */
    public SetExposure(exposure: RealtimeChannelExposure): RealtimeChannelExposure {
        this.contextResolutionGeneration += 1;
        const clamped = ControlModeCascade.ClampExposureToCeiling(
            exposure,
            this.managedPolicy?.LockedExposureCeiling
        );
        this.Channel.ApplyExposure({ User: clamped });
        if (this.isPerceptionSuppressed()) {
            this.clearPerceptionState();
        }
        return this.Channel.Exposure;
    }

    /**
     * Update the user's active browser control mode (`'content-script' | 'debugger-cdp' | 'auto'`).
     */
    public SetControlMode(mode: BrowserControlBackendMode): BrowserControlBackendMode {
        const resolution = this.cascade.Resolve({
            BrandDefaultBackend: this.activeBrand.DefaultControlBackend,
            UserRuntimeOverride: mode,
            AgentAllowDebuggerCDP: this.activeBrand.IncludeDebuggerPermission,
            ManagedPolicy: this.managedPolicy,
        });
        this.controlMode = resolution.EffectiveMode;
        return this.controlMode;
    }

    /**
     * Returns the active {@link ExtensionRunPrivacyMode} propagated to runs.
     */
    public get RunPrivacyMode(): ExtensionRunPrivacyMode {
        return this.runPrivacyMode;
    }

    /**
     * Returns the effective {@link SupportPermissionLevel}.
     */
    public get SupportPermissionLevel(): SupportPermissionLevel {
        return this.Channel.GetEffectiveSupportPermission();
    }

    /**
     * Get the latest resolved braided context.
     */
    public get LatestBraidedContext(): BraidedPageContextPayload | null {
        return this.latestContext;
    }

    /**
     * Get the currently hydrated brand theme.
     */
    public get HydratedTheme(): HydratedExtensionBrandTheme | null {
        return this.hydratedTheme;
    }

    private isPerceptionSuppressed(): boolean {
        return this.SupportPermissionLevel === 'Disabled' || this.Channel.Exposure === 'none';
    }

    private clearPerceptionState(): void {
        this.latestContext = null;
        this.Channel.ClearPageSnapshot();
    }

    private escapeHtml(text: string): string {
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
}
