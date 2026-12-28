/**
 * @fileoverview `LocalBrowserChannel` — MemberJunction Channels v2 Client Plugin for the
 * Local Browser Extension.
 *
 * Extends {@link BaseRealtimeChannelClient} from `@memberjunction/realtime-runtime` and registers
 * under `@RegisterClass(BaseRealtimeChannelClient, 'LocalBrowserChannel')` (matching the
 * `LocalBrowser` row in `metadata/ai-agent-channels/.ai-agent-channels.json`).
 *
 * Capabilities:
 * - **Dual-Mode / Adaptive Execution:** Drives any {@link IBrowserControlAdapter} (Mode 1
 *   `ContentScriptBrowserAdapter`, Mode 2 `ChromeDebuggerBrowserAdapter`, or Mode 3
 *   `ExtensionBrowserAdapter` `'auto'` escalation).
 * - **Channels v2 Descriptor & Verbs:** Exposes `Navigate`, `GetPageContext`, `GetPageText`,
 *   `DescribePage`, `ClickElement`, `FillInput`, `HighlightElement`, `ClearHighlights`,
 *   `WaitForUserAction`, and `RunPlaybookStep`.
 * - **Visual Perception (`'pixels'` Exposure):** Implements {@link IChannelFrameProvider} and wires
 *   {@link BaseRealtimeChannelClient.EnableVisualPerception} to `Adapter.CaptureScreenshot()` so
 *   tab screenshots flow through the session's `VideoSourceArbiter` only when `Exposure === 'pixels'`.
 * - **Three-Tier Exposure Ceiling (`none | state | pixels`):** Verbs that return page state/DOM
 *   declare `ReturnsChannelData: 'state'` so they are automatically withheld when the user sets
 *   exposure to `'none'`.
 *
 * @module @memberjunction/browser-extension-core
 */

import type { JSONObject } from '@memberjunction/ai';
import {
    REALTIME_CHANNEL_CONTRACT_VERSION,
    type RealtimeChannelActor,
    type RealtimeChannelDescriptor,
    type RealtimeChannelExposure,
} from '@memberjunction/ai-core-plus';
import type { IChannelFrameProvider } from '@memberjunction/ai-realtime-client';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseRealtimeChannelClient,
    type ChannelExposureSettings,
    type RealtimeChannelVerbResult,
} from '@memberjunction/realtime-runtime';
import type {
    BraidedPageContextPayload,
    BrowserCoachMarkCalloutPosition,
    BrowserExecutionGuard,
    BrowserPageStateSnapshot,
    BrowserPlaybookDefinition,
    BrowserPlaybookStep,
    BrowserPlaybookStepOutcome,
    EnterpriseManagedPolicy,
    ExtensionRunPrivacyMode,
    IBrowserControlAdapter,
    SupportPermissionLevel,
} from '../types/extension-types.js';
import { ControlModeCascade } from '../security/ControlModeCascade.js';
import {
    BuildPreActSupervisorContext,
    type PreActSupervisorHook,
} from '../security/PreActSupervisorHook.js';
import { SensitivePageGuard } from '../security/SensitivePageGuard.js';
import { SupportPermissionLadder } from '../security/SupportPermissionLadder.js';

/**
 * Options passed to {@link IPlaybookStepExecutor.ExecuteStepById} and {@link GuidedPlaybookRunner.ExecuteStep}.
 */
export interface PlaybookStepExecutionOptions {
    /** Execution cancellation and original-tab guard carried down to browser adapter dispatch. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Optional callback interface for running a playbook step from `LocalBrowserChannel`.
 */
export interface IPlaybookStepExecutor {
    ExecuteStepById(
        playbookId: string,
        stepId: string,
        options?: PlaybookStepExecutionOptions
    ): Promise<BrowserPlaybookStepOutcome>;
    /** Optional metadata resolver allowing `LocalBrowserChannel` to enrich `PreActSupervisorHook` context before execution. */
    ResolveStepMetadata?(
        playbookId: string,
        stepId: string
    ): { Playbook: BrowserPlaybookDefinition; Step: BrowserPlaybookStep } | null;
}

/**
 * Name of the canonical `MJ: Templates` record holding the `LocalBrowser` channel instructions.
 */
export const REALTIME_CHANNEL_LOCAL_BROWSER_INSTRUCTIONS_TEMPLATE_NAME =
    'Realtime Channel - Local Browser Instructions';

/**
 * Built-in fallback instructions matching
 * `metadata/templates/templates/realtime-channel-local-browser-instructions.template.md`
 * byte-for-byte for offline initialization and descriptor defaults.
 */
export const FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS =
    'A bidirectional channel connected to the user\'s active browser tab via the Browser Extension. ' +
    'You perceive the current URL, title, interactive DOM elements, and braided workspace CRM/Open App entity context. ' +
    'Prefer HighlightElement + WaitForUserAction to coach the user through sensitive or administrative workflows, ' +
    'or use ClickElement / FillInput / Navigate when the user asks you to act directly on the page. ' +
    'Never ask the user to paste passwords, credit cards, or OAuth client secrets into chat; use guided playbook secret vault capture instead.';

/**
 * Resolves `LocalBrowserChannel` descriptor instructions, preferring a non-empty server-loaded
 * metadata template override and falling back to {@link FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS}.
 */
export function ResolveLocalBrowserChannelInstructions(override?: string | null): string {
    const trimmed = override?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS;
}

/**
 * Full Channels v2 contract descriptor for `LocalBrowserChannel`.
 */
export const LOCAL_BROWSER_CHANNEL_DESCRIPTOR: RealtimeChannelDescriptor = {
    Key: 'LocalBrowser',
    Version: REALTIME_CHANNEL_CONTRACT_VERSION,
    DisplayName: 'Local Browser',
    Instructions: FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS,
    Nouns: [
        {
            Name: 'currentUrl',
            Description: 'The URL of the active browser tab.',
            Schema: { type: 'string' },
        },
        {
            Name: 'pageTitle',
            Description: 'The document title of the active browser tab.',
            Schema: { type: 'string' },
        },
        {
            Name: 'hostname',
            Description: 'Lowercase hostname of the active browser tab.',
            Schema: { type: 'string' },
        },
        {
            Name: 'interactiveElementCount',
            Description: 'Count of visible interactive elements currently indexed on the page.',
            Schema: { type: 'integer' },
        },
        {
            Name: 'activeControlBackend',
            Description: 'Active browser control backend mode (content-script or debugger-cdp).',
            Schema: { type: 'string', enum: ['content-script', 'debugger-cdp'] },
        },
        {
            Name: 'isAuthOrMfaScreen',
            Description: 'True when the active page is a login, password, SSO, or MFA prompt where autonomous clicks pause.',
            Schema: { type: 'boolean' },
        },
        {
            Name: 'braidedAnchorCount',
            Description: 'Number of workspace Anchor Entities matched to the active page.',
            Schema: { type: 'integer' },
        },
        {
            Name: 'braidedFacetCount',
            Description: 'Number of cross-app Entity Facets braided onto the matched Anchor Entities.',
            Schema: { type: 'integer' },
        },
    ],
    Verbs: [
        {
            Name: 'Navigate',
            Description: 'Navigate the active browser tab to the specified URL.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string', description: 'Target https:// or http:// URL to open.' },
                },
                required: ['url'],
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
        {
            Name: 'GetPageContext',
            Description: 'Read the active tab URL, title, interactive DOM element summary, and braided workspace entity context.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    refresh: { type: 'boolean', description: 'When true, re-probes the live DOM before returning.' },
                },
                additionalProperties: false,
            },
            InvokableBy: 'agent',
            ReturnsChannelData: 'state',
            ReadsOnly: true,
        },
        {
            Name: 'GetPageText',
            Description: 'Read the sanitized visible text excerpt from the active browser tab.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    maxChars: { type: 'integer', minimum: 100, maximum: 20000 },
                },
                additionalProperties: false,
            },
            InvokableBy: 'agent',
            ReturnsChannelData: 'state',
            ReadsOnly: true,
        },
        {
            Name: 'DescribePage',
            Description: 'Inspect the active browser tab and return indexed interactive elements and page structure.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    focusQuery: { type: 'string', description: 'Optional filter keyword to match element labels or selectors.' },
                },
                additionalProperties: false,
            },
            InvokableBy: 'agent',
            ReturnsChannelData: 'state',
            ReadsOnly: true,
        },
        {
            Name: 'ClickElement',
            Description: 'Click an interactive element on the active page by its 1-based probe index, CSS selector, or coordinates.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    index: { type: 'integer', minimum: 1 },
                    selector: { type: 'string' },
                    x: { type: 'number' },
                    y: { type: 'number' },
                    requireTrustedInput: { type: 'boolean' },
                },
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
        {
            Name: 'FillInput',
            Description: 'Fill text into an input, textarea, select, or contenteditable element by index or CSS selector.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    index: { type: 'integer', minimum: 1 },
                    selector: { type: 'string' },
                    value: { type: 'string' },
                    clearFirst: { type: 'boolean' },
                    pressEnter: { type: 'boolean' },
                    requireTrustedInput: { type: 'boolean' },
                },
                required: ['value'],
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
        {
            Name: 'HighlightElement',
            Description: 'Draw a pulsing Coach-Mark Spotlight ring and instructional callout badge around a target element on the page.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    index: { type: 'integer', minimum: 1 },
                    selector: { type: 'string' },
                    label: { type: 'string' },
                    stepBadge: { type: 'string' },
                    calloutPosition: { type: 'string', enum: ['top', 'bottom', 'left', 'right', 'auto'] },
                },
                required: ['label'],
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
        {
            Name: 'ClearHighlights',
            Description: 'Remove active Coach-Mark Spotlight overlays from the page.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    highlightId: { type: 'string' },
                },
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
        {
            Name: 'WaitForUserAction',
            Description: 'Pause until the user clicks, types, submits, or navigates on the active page.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    actionKind: { type: 'string', enum: ['click', 'input', 'submit', 'navigation'] },
                    selector: { type: 'string' },
                    urlPattern: { type: 'string' },
                    timeoutMs: { type: 'integer', minimum: 500, maximum: 300000 },
                },
                required: ['actionKind'],
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
        {
            Name: 'RunPlaybookStep',
            Description: 'Execute a registered Guided Playbook step by playbookId and stepId.',
            ParametersSchema: {
                type: 'object',
                properties: {
                    playbookId: { type: 'string' },
                    stepId: { type: 'string' },
                },
                required: ['playbookId', 'stepId'],
                additionalProperties: false,
            },
            InvokableBy: 'both',
        },
    ],
    Events: [
        {
            Name: 'tab_navigated',
            Description: 'The active browser tab navigated to a new URL.',
            PayloadSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string' },
                    title: { type: 'string' },
                    hostname: { type: 'string' },
                },
            },
        },
        {
            Name: 'dom_settled',
            Description: 'The active browser tab DOM settled after navigation or mutation.',
            PayloadSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string' },
                    interactiveElementCount: { type: 'integer' },
                },
            },
        },
        {
            Name: 'coach_mark_shown',
            Description: 'A Coach-Mark Spotlight ring was displayed on the page.',
            PayloadSchema: {
                type: 'object',
                properties: {
                    highlightId: { type: 'string' },
                    label: { type: 'string' },
                },
            },
        },
        {
            Name: 'user_action_completed',
            Description: 'The user completed a awaited page action.',
            PayloadSchema: {
                type: 'object',
                properties: {
                    actionKind: { type: 'string' },
                    triggeredBy: { type: 'string' },
                },
            },
        },
        {
            Name: 'braided_context_updated',
            Description: 'Multi-App Context Braiding resolved anchor entities and cross-app facets for the page.',
            PayloadSchema: {
                type: 'object',
                properties: {
                    url: { type: 'string' },
                    anchorCount: { type: 'integer' },
                    facetCount: { type: 'integer' },
                },
            },
        },
        {
            Name: 'playbook_step_completed',
            Description: 'A Guided Playbook step finished executing.',
            PayloadSchema: {
                type: 'object',
                properties: {
                    playbookId: { type: 'string' },
                    stepId: { type: 'string' },
                    success: { type: 'boolean' },
                },
            },
        },
    ],
    DisplayPolicy: 'open-on-start',
    DefaultAvailability: 'opt-in',
    MaxExposure: 'pixels',
};

/**
 * `LocalBrowserChannel` — Channels v2 Client Plugin for the MemberJunction Browser Extension.
 */
@RegisterClass(BaseRealtimeChannelClient, 'LocalBrowserChannel')
export class LocalBrowserChannel extends BaseRealtimeChannelClient implements IChannelFrameProvider {
    private adapter: IBrowserControlAdapter | null = null;
    private playbookExecutor: IPlaybookStepExecutor | null = null;
    private sensitivePageGuard: SensitivePageGuard = new SensitivePageGuard();
    private lastPageState: BrowserPageStateSnapshot | null = null;
    private lastBraidedContext: BraidedPageContextPayload | null = null;
    private preActSupervisorHook: PreActSupervisorHook | null = null;
    private userRequestedSupportPermission: SupportPermissionLevel = 'ActSupervised';
    private orgSupportPermissionCeiling: SupportPermissionLevel | null = null;
    private managedPolicy: EnterpriseManagedPolicy | null = null;
    private lastExposureSettings: ChannelExposureSettings | null = null;
    private runPrivacyMode: ExtensionRunPrivacyMode = 'EphemeralPayload';
    private visualCaptureGeneration = 0;
    private policyDowngradeEpoch = 0;
    private pageReadSeq = 0;
    private minValidReadSeq = 0;
    private lastCommittedReadSeq = 0;

    private static readonly exposureRank: Readonly<Record<RealtimeChannelExposure, number>> = {
        none: 0,
        state: 1,
        pixels: 2,
    };

    public override get ChannelName(): string {
        return 'LocalBrowser';
    }

    public override get TabTitle(): string {
        return 'Local Browser';
    }

    public override get TabIcon(): string {
        return 'fa-solid fa-compass';
    }

    private instructionsTemplateOverride: string | null = null;

    /**
     * Applies a server-resolved `Realtime Channel - Local Browser Instructions` template override.
     * Passing `null` or whitespace restores {@link FALLBACK_LOCAL_BROWSER_CHANNEL_INSTRUCTIONS}.
     */
    public SetInstructionsTemplate(override: string | null): void {
        this.instructionsTemplateOverride = override;
    }

    public override GetDescriptor(): RealtimeChannelDescriptor {
        const resolvedInstructions = ResolveLocalBrowserChannelInstructions(this.instructionsTemplateOverride);
        if (resolvedInstructions === LOCAL_BROWSER_CHANNEL_DESCRIPTOR.Instructions) {
            return LOCAL_BROWSER_CHANNEL_DESCRIPTOR;
        }
        return {
            ...LOCAL_BROWSER_CHANNEL_DESCRIPTOR,
            Instructions: resolvedInstructions,
        };
    }

    /**
     * Attaches the browser control adapter (Mode 1, Mode 2, or Mode 3 `ExtensionBrowserAdapter`).
     */
    public SetAdapter(adapter: IBrowserControlAdapter): void {
        this.invalidatePendingPageReads();
        this.adapter = adapter;
    }

    /**
     * Returns the currently attached browser control adapter.
     */
    public GetAdapter(): IBrowserControlAdapter | null {
        return this.adapter;
    }

    /**
     * Attaches a Guided Playbook step executor for the `RunPlaybookStep` verb.
     */
    public SetPlaybookExecutor(executor: IPlaybookStepExecutor): void {
        this.playbookExecutor = executor;
    }

    /**
     * Returns the currently attached Guided Playbook step executor, if any.
     */
    public GetPlaybookExecutor(): IPlaybookStepExecutor | null {
        return this.playbookExecutor;
    }

    /**
     * Attaches a custom {@link SensitivePageGuard} (e.g. configured with brand `BlockedDomains`).
     */
    public SetSensitivePageGuard(guard: SensitivePageGuard): void {
        this.sensitivePageGuard = guard;
    }

    /**
     * Registers or clears the zero-DOM, zero-pixel {@link PreActSupervisorHook} invoked before
     * every verb in {@link ApplyVerb}.
     */
    public SetPreActSupervisorHook(hook: PreActSupervisorHook | null): void {
        this.preActSupervisorHook = hook;
    }

    /**
     * Configures the user-requested and organization-enforced {@link SupportPermissionLadder}
     * policy for this channel.
     */
    public SetSupportPermissionPolicy(policy: {
        UserRequestedLevel?: SupportPermissionLevel;
        OrgCeilingLevel?: SupportPermissionLevel | null;
    }): void {
        const prevPermission = this.GetEffectiveSupportPermission();
        const prevCeiling = this.getEffectiveEnterpriseSupportCeiling();
        if (policy.UserRequestedLevel !== undefined) {
            this.userRequestedSupportPermission = SupportPermissionLadder.NormalizeLevel(
                policy.UserRequestedLevel,
                'Disabled'
            );
        }
        if (policy.OrgCeilingLevel !== undefined) {
            this.orgSupportPermissionCeiling =
                policy.OrgCeilingLevel === null
                    ? null
                    : SupportPermissionLadder.NormalizeLevel(policy.OrgCeilingLevel, 'Disabled');
        }
        const nextPermission = this.GetEffectiveSupportPermission();
        const nextCeiling = this.getEffectiveEnterpriseSupportCeiling();
        const ceilingRestricted =
            nextCeiling !== null &&
            (prevCeiling === null ||
                SupportPermissionLadder.RankOf(nextCeiling) < SupportPermissionLadder.RankOf(prevCeiling));
        if (
            nextPermission === 'Disabled' ||
            SupportPermissionLadder.RankOf(nextPermission) < SupportPermissionLadder.RankOf(prevPermission) ||
            ceilingRestricted
        ) {
            this.visualCaptureGeneration += 1;
            this.policyDowngradeEpoch += 1;
            this.invalidatePendingPageReads();
        }
    }

    /**
     * Applies exposure policy while strictly clamping both `Policy` and `User` to any active
     * MDM `LockedExposureCeiling`.
     */
    public override ApplyExposure(settings: ChannelExposureSettings): void {
        const prevExposure = this.Exposure;
        this.lastExposureSettings = {
            Policy: settings.Policy,
            User: settings.User,
            Reasons: settings.Reasons ? [...settings.Reasons] : undefined,
        };
        const rawCeiling = this.managedPolicy?.LockedExposureCeiling;
        const ceiling =
            rawCeiling !== undefined && rawCeiling !== null
                ? ControlModeCascade.NormalizeExposure(rawCeiling, 'none')
                : undefined;
        const clampedPolicy =
            settings.Policy !== undefined
                ? ControlModeCascade.ClampExposureToCeiling(settings.Policy, ceiling)
                : ceiling ?? undefined;
        const clampedUser =
            settings.User !== undefined
                ? ControlModeCascade.ClampExposureToCeiling(settings.User, ceiling)
                : undefined;
        super.ApplyExposure({
            Policy: clampedPolicy,
            User: clampedUser,
            Reasons: settings.Reasons,
        });
        const nextExposure = this.Exposure;
        if (
            nextExposure === 'none' ||
            LocalBrowserChannel.exposureRank[nextExposure] < LocalBrowserChannel.exposureRank[prevExposure]
        ) {
            this.visualCaptureGeneration += 1;
            this.policyDowngradeEpoch += 1;
            this.invalidatePendingPageReads();
        }
    }

    /**
     * Applies an enterprise MDM {@link EnterpriseManagedPolicy} (from `chrome.storage.managed`),
     * enforcing `LockedSupportPermissionCeiling` and `LockedExposureCeiling`.
     * Keeps {@link SetSupportPermissionPolicy} `orgSupportPermissionCeiling` independent so calling
     * `SetManagedPolicy(null)` cleanly restores non-MDM permission ceilings.
     */
    public SetManagedPolicy(policy: EnterpriseManagedPolicy | null): void {
        const prevPermission = this.GetEffectiveSupportPermission();
        const prevExposure = this.Exposure;
        const prevCeiling = this.getEffectiveEnterpriseSupportCeiling();
        if (policy) {
            const sanitized: EnterpriseManagedPolicy = { ...policy };
            if (policy.LockedSupportPermissionCeiling !== undefined && policy.LockedSupportPermissionCeiling !== null) {
                sanitized.LockedSupportPermissionCeiling = SupportPermissionLadder.NormalizeLevel(
                    policy.LockedSupportPermissionCeiling,
                    'Disabled'
                );
            }
            if (policy.LockedExposureCeiling !== undefined && policy.LockedExposureCeiling !== null) {
                sanitized.LockedExposureCeiling = ControlModeCascade.NormalizeExposure(
                    policy.LockedExposureCeiling,
                    'none'
                );
            }
            this.managedPolicy = sanitized;
        } else {
            this.managedPolicy = null;
        }
        if (this.lastExposureSettings !== null) {
            this.ApplyExposure(this.lastExposureSettings);
        } else if (
            this.managedPolicy?.LockedExposureCeiling !== undefined &&
            this.managedPolicy.LockedExposureCeiling !== null
        ) {
            super.ApplyExposure({
                Policy: this.managedPolicy.LockedExposureCeiling,
                User: ControlModeCascade.ClampExposureToCeiling(
                    this.Exposure,
                    this.managedPolicy.LockedExposureCeiling
                ),
            });
        } else {
            super.ApplyExposure({});
        }
        const nextPermission = this.GetEffectiveSupportPermission();
        const nextExposure = this.Exposure;
        const nextCeiling = this.getEffectiveEnterpriseSupportCeiling();
        const ceilingRestricted =
            nextCeiling !== null &&
            (prevCeiling === null ||
                SupportPermissionLadder.RankOf(nextCeiling) < SupportPermissionLadder.RankOf(prevCeiling));
        if (
            nextPermission === 'Disabled' ||
            SupportPermissionLadder.RankOf(nextPermission) < SupportPermissionLadder.RankOf(prevPermission) ||
            ceilingRestricted ||
            nextExposure === 'none' ||
            LocalBrowserChannel.exposureRank[nextExposure] < LocalBrowserChannel.exposureRank[prevExposure]
        ) {
            this.visualCaptureGeneration += 1;
            this.policyDowngradeEpoch += 1;
            this.invalidatePendingPageReads();
        }
    }

    /**
     * Returns the currently active enterprise MDM managed policy, if any.
     */
    public GetManagedPolicy(): EnterpriseManagedPolicy | null {
        return this.managedPolicy;
    }

    private getEffectiveEnterpriseSupportCeiling(): SupportPermissionLevel | null {
        const orgCeiling =
            this.orgSupportPermissionCeiling !== null
                ? SupportPermissionLadder.NormalizeLevel(this.orgSupportPermissionCeiling, 'Disabled')
                : null;
        const rawMdmCeiling = this.managedPolicy?.LockedSupportPermissionCeiling;
        const mdmCeiling =
            rawMdmCeiling !== undefined && rawMdmCeiling !== null
                ? SupportPermissionLadder.NormalizeLevel(rawMdmCeiling, 'Disabled')
                : null;
        if (orgCeiling && mdmCeiling) {
            return SupportPermissionLadder.ClampToCeiling(orgCeiling, mdmCeiling);
        }
        return mdmCeiling ?? orgCeiling;
    }

    /**
     * Returns the effective {@link SupportPermissionLevel} after clamping to any org/MDM ceiling.
     */
    public GetEffectiveSupportPermission(): SupportPermissionLevel {
        return SupportPermissionLadder.Resolve({
            UserRequestedLevel: this.userRequestedSupportPermission,
            EnterpriseCeiling: this.getEffectiveEnterpriseSupportCeiling(),
        }).EffectiveLevel;
    }

    /**
     * Configures the {@link ExtensionRunPrivacyMode} propagated to pre-act supervision and runs.
     */
    public SetRunPrivacyMode(mode: ExtensionRunPrivacyMode): void {
        this.runPrivacyMode = mode;
    }

    /**
     * Returns the active {@link ExtensionRunPrivacyMode} (defaults to `'EphemeralPayload'`).
     */
    public GetRunPrivacyMode(): ExtensionRunPrivacyMode {
        return this.runPrivacyMode;
    }

    /**
     * Updates the cached braided context payload and notifies the realtime session of state change.
     */
    public UpdateBraidedContext(context: BraidedPageContextPayload): void {
        this.invalidatePendingPageReads();
        this.lastBraidedContext = context;
        this.lastPageState = context.PageSnapshot;
        const totalFacets = context.Matches.reduce((sum, m) => sum + m.Facets.length, 0);
        this.EmitChannelEvent('braided_context_updated', {
            url: context.PageSnapshot.Url,
            anchorCount: context.Matches.length,
            facetCount: totalFacets,
        });
        this.RecordChange({ Author: 'system' });
    }

    /**
     * Updates the cached page snapshot and notifies the realtime session of state change & visual frame change.
     */
    public async UpdatePageSnapshot(
        snapshot: BrowserPageStateSnapshot,
        isNavigation = false,
        options?: { SourceReadSeq?: number }
    ): Promise<void> {
        if (this.Exposure === 'none' || this.GetEffectiveSupportPermission() === 'Disabled') {
            this.ClearPageSnapshot();
            return;
        }
        if (
            options?.SourceReadSeq !== undefined &&
            (options.SourceReadSeq <= this.minValidReadSeq ||
                options.SourceReadSeq < this.lastCommittedReadSeq)
        ) {
            return;
        }
        this.invalidatePendingPageReads(options?.SourceReadSeq);
        if (snapshot.IsAuthOrMfaScreen || this.sensitivePageGuard.IsDomainBlocked(snapshot.Url)) {
            this.visualCaptureGeneration += 1;
        }
        this.lastPageState = snapshot;
        if (isNavigation) {
            this.lastBraidedContext = null;
            this.EmitChannelEvent('tab_navigated', {
                url: snapshot.Url,
                title: snapshot.Title,
                hostname: snapshot.Hostname,
            });
        } else {
            this.EmitChannelEvent('dom_settled', {
                url: snapshot.Url,
                interactiveElementCount: snapshot.InteractiveElements.length,
            });
        }
        this.RecordChange({ Author: 'user' });
        await this.NotifyVisualChange();
    }

    /**
     * Clears any cached page snapshot and braided context (e.g. when exposure transitions to `'none'`).
     */
    public ClearPageSnapshot(options?: { SourceReadSeq?: number }): void {
        this.visualCaptureGeneration += 1;
        this.invalidatePendingPageReads(options?.SourceReadSeq);
        this.lastPageState = null;
        this.lastBraidedContext = null;
    }

    private invalidatePendingPageReads(preserveReadSeq?: number): void {
        if (preserveReadSeq !== undefined) {
            this.minValidReadSeq = Math.max(this.minValidReadSeq, preserveReadSeq - 1);
            return;
        }
        this.minValidReadSeq = this.pageReadSeq;
    }

    private beginPageRead(): { ReadSeq: number; Adapter: IBrowserControlAdapter | null } {
        return {
            ReadSeq: ++this.pageReadSeq,
            Adapter: this.adapter,
        };
    }

    private isPageReadValid(
        token: { ReadSeq: number; Adapter: IBrowserControlAdapter | null },
        executionGuard?: BrowserExecutionGuard
    ): boolean {
        if (token.ReadSeq <= this.minValidReadSeq || token.ReadSeq < this.lastCommittedReadSeq) {
            return false;
        }
        if (token.Adapter !== this.adapter) {
            return false;
        }
        if (this.Exposure === 'none' || this.GetEffectiveSupportPermission() === 'Disabled') {
            return false;
        }
        if (executionGuard?.IsCancelled?.()) {
            return false;
        }
        return true;
    }

    private commitPageReadSnapshot(
        token: { ReadSeq: number; Adapter: IBrowserControlAdapter | null },
        snapshot: BrowserPageStateSnapshot,
        executionGuard?: BrowserExecutionGuard
    ): boolean {
        if (!this.isPageReadValid(token, executionGuard)) {
            return false;
        }
        if (token.ReadSeq > this.lastCommittedReadSeq) {
            this.lastCommittedReadSeq = token.ReadSeq;
        }
        this.lastPageState = snapshot;
        return true;
    }

    /**
     * Returns the latest cached sanitized {@link BrowserPageStateSnapshot}, if any.
     */
    public GetLastPageState(): BrowserPageStateSnapshot | null {
        return this.lastPageState;
    }

    /**
     * Evaluates {@link SupportPermissionLadder} and {@link PreActSupervisorHook} for a verb or
     * forwarded tab command before execution. Returns `null` when permitted, or a structured
     * failure {@link RealtimeChannelVerbResult} when denied.
     */
    public async EvaluatePreActPolicy(
        verb: string,
        args: JSONObject,
        actor: RealtimeChannelActor
    ): Promise<RealtimeChannelVerbResult | null> {
        const startDowngradeEpoch = this.policyDowngradeEpoch;
        const initialDenial = this.evaluateLadderDecision(verb, actor);
        if (initialDenial) {
            return initialDenial;
        }

        if (this.preActSupervisorHook) {
            const activeBackend =
                this.lastPageState?.ActiveBackend ??
                (this.adapter?.BackendMode === 'debugger-cdp' ? 'debugger-cdp' : 'content-script');
            const playbookStepMetadata = this.resolvePlaybookStepMetadataForSupervisor(verb, args);
            const supervisorContext = BuildPreActSupervisorContext({
                Verb: verb,
                Args: args,
                Actor: actor,
                SupportPermissionLevel: this.GetEffectiveSupportPermission(),
                Exposure: this.Exposure,
                ActiveBackend: activeBackend,
                IsAuthOrMfaScreen: Boolean(this.lastPageState?.IsAuthOrMfaScreen),
                TenantOrganizationID: this.managedPolicy?.TenantOrganizationID?.trim() || null,
                RunPrivacyMode: this.runPrivacyMode,
                ActiveTabUrl: this.lastPageState?.Url,
                PlaybookStepMetadata: playbookStepMetadata,
            });
            let supervisorDecision: Awaited<ReturnType<PreActSupervisorHook>>;
            try {
                supervisorDecision = await this.preActSupervisorHook(supervisorContext);
            } catch (err: unknown) {
                return {
                    Success: false,
                    ErrorCode: 'supervisor_error',
                    Error:
                        err instanceof Error
                            ? `PreActSupervisorHook threw an error: ${err.message}`
                            : `PreActSupervisorHook threw an error: ${String(err)}`,
                };
            }
            if (supervisorDecision?.Allow !== true) {
                return {
                    Success: false,
                    ErrorCode:
                        typeof supervisorDecision?.ErrorCode === 'string' && supervisorDecision.ErrorCode
                            ? supervisorDecision.ErrorCode
                            : 'supervisor_denied',
                    Error:
                        typeof supervisorDecision?.Reason === 'string' && supervisorDecision.Reason
                            ? supervisorDecision.Reason
                            : `Verb "${verb}" denied by PreActSupervisorHook.`,
                };
            }

            // Revalidate effective SupportPermissionLadder, exposure restrictions, and downgrade epoch immediately after async supervision
            const postDenial = this.evaluateLadderDecision(verb, actor);
            if (postDenial) {
                return postDenial;
            }
            if (actor === 'agent') {
                const declaredVerb = this.GetDescriptor().Verbs.find(
                    (v) => v.Name.toLowerCase() === verb.trim().toLowerCase()
                );
                if (declaredVerb) {
                    const exposureRefusal = this.RefuseVerbForExposure(declaredVerb);
                    if (exposureRefusal) {
                        return {
                            Success: false,
                            ErrorCode: 'exposure_restricted',
                            Error: exposureRefusal,
                        };
                    }
                }
            }
            if (startDowngradeEpoch !== this.policyDowngradeEpoch) {
                return {
                    Success: false,
                    ErrorCode: 'authorization_superseded',
                    Error: `Verb "${verb}" cancelled because permissions or exposure were downgraded during supervision.`,
                };
            }
        }

        return null;
    }

    private evaluateLadderDecision(
        verb: string,
        actor: RealtimeChannelActor
    ): RealtimeChannelVerbResult | null {
        const effectiveSupportLevel = this.GetEffectiveSupportPermission();
        const ladderDecision = SupportPermissionLadder.EvaluateVerb(verb, effectiveSupportLevel, {
            EnterpriseCeiling: this.getEffectiveEnterpriseSupportCeiling(),
            // Only a direct 'user' actor may satisfy explicit approval in ActWithApproval mode;
            // untrusted agent JSON args['approvedByUser'] must never self-approve.
            ApprovedByUser: actor === 'user',
        });
        if (!ladderDecision.Allowed) {
            return {
                Success: false,
                ErrorCode: ladderDecision.ErrorCode ?? 'support_permission_mutating_blocked',
                Error:
                    ladderDecision.Reason ??
                    `Verb "${verb}" blocked by SupportPermissionLadder (${effectiveSupportLevel}).`,
            };
        }
        return null;
    }

    protected override OnInitialize(): void {
        this.EnableVisualPerception(this);
    }

    private resolvePlaybookStepMetadataForSupervisor(
        verb: string,
        args: JSONObject
    ):
        | {
              NavigateUrl?: string;
              ActionKind?: string;
              HasSelector?: boolean;
              HasInputValue?: boolean;
              InputValueLength?: number;
          }
        | undefined {
        if (verb.trim().toLowerCase() !== 'runplaybookstep' || !this.playbookExecutor?.ResolveStepMetadata) {
            return undefined;
        }
        const playbookId = typeof args['playbookId'] === 'string' ? args['playbookId'] : '';
        const stepId = typeof args['stepId'] === 'string' ? args['stepId'] : '';
        if (!playbookId || !stepId) {
            return undefined;
        }
        const resolved = this.playbookExecutor.ResolveStepMetadata(playbookId, stepId);
        if (!resolved?.Step) {
            return undefined;
        }
        const { Playbook: playbook, Step: step } = resolved;
        const navigateUrl =
            step.Kind === 'Navigate'
                ? (step.NavigateUrl ?? playbook.StartUrl)
                : step.NavigateUrl;
        return {
            NavigateUrl: navigateUrl,
            ActionKind: step.Kind,
            HasSelector: typeof step.TargetSelector === 'string' && step.TargetSelector.trim().length > 0,
            HasInputValue: typeof step.InputValue === 'string',
            InputValueLength: typeof step.InputValue === 'string' ? step.InputValue.length : undefined,
        };
    }

    private isCurrentPageSuppressedForVisuals(): boolean {
        if (!this.lastPageState) {
            return false;
        }
        return (
            Boolean(this.lastPageState.IsAuthOrMfaScreen) ||
            (Boolean(this.lastPageState.Url) && this.sensitivePageGuard.IsDomainBlocked(this.lastPageState.Url))
        );
    }

    /**
     * Produces the latest visible tab screenshot as a base64 JPEG for `ChannelInboundVideoBridge` /
     * `VideoSourceArbiter` when `Exposure === 'pixels'`, support permission is not `'Disabled'`,
     * and the active page is neither a blocked domain nor an Auth/MFA screen.
     */
    public async GetLatestFrame(): Promise<string | null> {
        const captureGen = this.visualCaptureGeneration;
        if (
            this.Exposure !== 'pixels' ||
            this.GetEffectiveSupportPermission() === 'Disabled' ||
            !this.adapter ||
            this.isCurrentPageSuppressedForVisuals()
        ) {
            return null;
        }
        const shot = await this.adapter.CaptureScreenshot();
        if (
            captureGen !== this.visualCaptureGeneration ||
            this.Exposure !== 'pixels' ||
            this.GetEffectiveSupportPermission() === 'Disabled' ||
            this.isCurrentPageSuppressedForVisuals() ||
            !shot.Success ||
            !shot.Data?.Base64Jpeg
        ) {
            return null;
        }
        return shot.Data.Base64Jpeg;
    }

    /**
     * Returns the current state snapshot matching `LOCAL_BROWSER_CHANNEL_DESCRIPTOR.Nouns`.
     */
    public override GetState(): JSONObject {
        const snap = this.lastPageState;
        const braided = this.lastBraidedContext;
        const anchorCount = braided ? braided.Matches.length : 0;
        const facetCount = braided ? braided.Matches.reduce((acc, m) => acc + m.Facets.length, 0) : 0;

        return {
            currentUrl: snap?.Url ?? '',
            pageTitle: snap?.Title ?? '',
            hostname: snap?.Hostname ?? '',
            interactiveElementCount: snap?.InteractiveElements.length ?? 0,
            activeControlBackend: snap?.ActiveBackend ?? 'content-script',
            isAuthOrMfaScreen: snap?.IsAuthOrMfaScreen ?? false,
            braidedAnchorCount: anchorCount,
            braidedFacetCount: facetCount,
        };
    }

    /**
     * Executes a Channels v2 verb on the Local Browser channel after enforcing:
     * 1. Channels v2 exposure restrictions (`ReturnsChannelData`)
     * 2. Org-enforced {@link SupportPermissionLadder} deterministic mutating-verb block
     * 3. Zero-DOM, zero-pixel {@link PreActSupervisorHook} supervision
     * 4. Optional pre-dispatch supersession check (`isSuperseded`) after async supervision
     */
    public override async ApplyVerb(
        verb: string,
        args: JSONObject,
        actor: RealtimeChannelActor,
        _instanceId?: string,
        isSuperseded?: () => boolean,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const startDowngradeEpoch = this.policyDowngradeEpoch;
        const declaredVerb = this.GetDescriptor().Verbs.find(
            (v) => v.Name.toLowerCase() === verb.trim().toLowerCase()
        );
        const isCallerCancelled = (): boolean =>
            Boolean(isSuperseded?.() || executionGuard?.IsCancelled?.());
        const isAuthorizationDowngraded = (): boolean =>
            startDowngradeEpoch !== this.policyDowngradeEpoch ||
            this.evaluateLadderDecision(verb, actor) !== null ||
            (actor === 'agent' && declaredVerb !== undefined && this.RefuseVerbForExposure(declaredVerb) !== null);
        const effectiveGuard: BrowserExecutionGuard = {
            IsCancelled: (): boolean => isCallerCancelled() || isAuthorizationDowngraded(),
            IsCompletionCancelled: executionGuard?.IsCompletionCancelled
                ? (): boolean =>
                      Boolean(
                          isSuperseded?.() ||
                              executionGuard.IsCompletionCancelled!() ||
                              isAuthorizationDowngraded()
                      )
                : undefined,
            OnNavigationDispatched: executionGuard?.OnNavigationDispatched,
            ExpectedTabId: executionGuard?.ExpectedTabId,
            ExpectedUrl: executionGuard?.ExpectedUrl,
        };

        if (isCallerCancelled()) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: `Verb "${verb}" was superseded or cancelled before evaluation.`,
            };
        }

        if (declaredVerb && actor === 'agent') {
            const refusal = this.RefuseVerbForExposure(declaredVerb);
            if (refusal) {
                return {
                    Success: false,
                    ErrorCode: 'exposure_restricted',
                    Error: refusal,
                };
            }
        }

        const policyDenial = await this.EvaluatePreActPolicy(verb, args, actor);
        if (policyDenial) {
            return policyDenial;
        }

        if (isCallerCancelled()) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: `Verb "${verb}" was superseded or cancelled before execution.`,
            };
        }

        // Revalidate exposure restrictions and authorization epoch immediately prior to adapter dispatch
        if (declaredVerb && actor === 'agent') {
            const postRefusal = this.RefuseVerbForExposure(declaredVerb);
            if (postRefusal) {
                return {
                    Success: false,
                    ErrorCode: 'exposure_restricted',
                    Error: postRefusal,
                };
            }
        }
        const postLadderDenial = this.evaluateLadderDecision(verb, actor);
        if (postLadderDenial) {
            return postLadderDenial;
        }
        if (startDowngradeEpoch !== this.policyDowngradeEpoch) {
            return {
                Success: false,
                ErrorCode: 'authorization_superseded',
                Error: `Verb "${verb}" cancelled because permissions or exposure were downgraded before dispatch.`,
            };
        }

        if (!this.adapter) {
            return {
                Success: false,
                ErrorCode: 'adapter_not_bound',
                Error: 'No browser control adapter is bound to LocalBrowserChannel.',
            };
        }

        switch (verb) {
            case 'Navigate':
                return this.handleNavigate(args, actor, effectiveGuard);
            case 'GetPageContext':
                return this.handleGetPageContext(args, effectiveGuard);
            case 'GetPageText':
                return this.handleGetPageText(args, effectiveGuard);
            case 'DescribePage':
                return this.handleDescribePage(args, effectiveGuard);
            case 'ClickElement':
                return this.handleClickElement(args, actor, effectiveGuard);
            case 'FillInput':
                return this.handleFillInput(args, actor, effectiveGuard);
            case 'HighlightElement':
                return this.handleHighlightElement(args, effectiveGuard);
            case 'ClearHighlights':
                return this.handleClearHighlights(args, effectiveGuard);
            case 'WaitForUserAction':
                return this.handleWaitForUserAction(args, effectiveGuard);
            case 'RunPlaybookStep':
                return this.handleRunPlaybookStep(args, actor, effectiveGuard);
            default:
                return {
                    Success: false,
                    ErrorCode: 'unknown_verb',
                    Error: `LocalBrowserChannel does not support verb "${verb}".`,
                };
        }
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Verb implementations
    // ──────────────────────────────────────────────────────────────────────────

    private async handleNavigate(
        args: JSONObject,
        actor: RealtimeChannelActor,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const url = typeof args['url'] === 'string' ? args['url'].trim() : '';
        if (!url) {
            return {
                Success: false,
                ErrorCode: 'invalid_params',
                Error: 'Navigate requires a non-empty "url" string.',
            };
        }

        const res = await this.adapter!.Navigate(url, executionGuard);
        const completionBlocked = executionGuard?.IsCompletionCancelled
            ? executionGuard.IsCompletionCancelled()
            : executionGuard?.IsCancelled?.();
        if (completionBlocked) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: `Navigate to "${url}" was superseded or cancelled before completion.`,
            };
        }
        if (!res.Success) {
            return {
                Success: false,
                ErrorCode: res.ErrorCode ?? 'navigate_failed',
                Error: res.ErrorMessage ?? `Failed to navigate to "${url}".`,
            };
        }

        this.invalidatePendingPageReads();
        const postNavReadToken = this.beginPageRead();
        const pageRes = await this.adapter!.GetPageState({
            ChannelReadSeq: postNavReadToken.ReadSeq,
        });
        const postReadBlocked = executionGuard?.IsCompletionCancelled
            ? executionGuard.IsCompletionCancelled()
            : executionGuard?.IsCancelled?.();
        if (postReadBlocked) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: `Navigate to "${url}" was superseded or cancelled after completion.`,
            };
        }
        if (pageRes.Success && pageRes.Data) {
            this.commitPageReadSnapshot(postNavReadToken, pageRes.Data, executionGuard);
        }

        this.EmitChannelEvent('tab_navigated', {
            url,
            title: this.lastPageState?.Title ?? '',
            hostname: this.lastPageState?.Hostname ?? '',
        });
        this.RecordChange({ Author: actor });
        if (actor === 'agent') {
            await this.ConfirmVisualChange();
        } else {
            await this.NotifyVisualChange();
        }

        return {
            Success: true,
            Result: {
                url,
                backendUsed: res.BackendUsed,
            },
        };
    }

    private async handleGetPageContext(
        args: JSONObject,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const refresh = args['refresh'] !== false;
        if (refresh || !this.lastPageState) {
            const readToken = this.beginPageRead();
            const pageRes = await this.adapter!.GetPageState({
                ChannelReadSeq: readToken.ReadSeq,
            });
            if (!this.isPageReadValid(readToken, executionGuard)) {
                return {
                    Success: false,
                    ErrorCode: 'operation_superseded',
                    Error: 'GetPageContext was superseded or downgraded during execution.',
                };
            }
            if (!pageRes.Success || !pageRes.Data) {
                return {
                    Success: false,
                    ErrorCode: pageRes.ErrorCode ?? 'page_state_failed',
                    Error: pageRes.ErrorMessage ?? 'Failed to read page state.',
                };
            }
            if (!this.commitPageReadSnapshot(readToken, pageRes.Data, executionGuard)) {
                return {
                    Success: false,
                    ErrorCode: 'operation_superseded',
                    Error: 'GetPageContext was superseded or downgraded during execution.',
                };
            }
        } else if (
            executionGuard?.IsCancelled?.() ||
            this.Exposure === 'none' ||
            this.GetEffectiveSupportPermission() === 'Disabled'
        ) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: 'GetPageContext was superseded or downgraded before execution.',
            };
        }

        const snap = this.lastPageState;
        const braidedSummary = this.lastBraidedContext
            ? this.lastBraidedContext.Matches.map((m) => ({
                  entityName: m.Anchor.EntityName,
                  recordId: m.Anchor.RecordID,
                  recordDisplayName: m.Anchor.RecordDisplayName,
                  facets: m.Facets.map((f) => ({
                      headerTitle: f.HeaderTitle,
                      entityName: f.EntityName,
                      totalCount: f.TotalCount,
                  })),
              }))
            : [];

        return {
            Success: true,
            Result: {
                url: snap.Url,
                title: snap.Title,
                hostname: snap.Hostname,
                isAuthOrMfaScreen: snap.IsAuthOrMfaScreen,
                activeBackend: snap.ActiveBackend,
                interactiveElementCount: snap.InteractiveElements.length,
                braidedEntities: braidedSummary,
            },
        };
    }

    private async handleGetPageText(
        args: JSONObject,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const readToken = this.beginPageRead();
        const pageRes = await this.adapter!.GetPageState({
            ChannelReadSeq: readToken.ReadSeq,
        });
        if (!this.isPageReadValid(readToken, executionGuard)) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: 'GetPageText was superseded or downgraded during execution.',
            };
        }
        if (!pageRes.Success || !pageRes.Data) {
            return {
                Success: false,
                ErrorCode: pageRes.ErrorCode ?? 'page_text_failed',
                Error: pageRes.ErrorMessage ?? 'Failed to read page text.',
            };
        }
        if (!this.commitPageReadSnapshot(readToken, pageRes.Data, executionGuard)) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: 'GetPageText was superseded or downgraded during execution.',
            };
        }
        if (this.sensitivePageGuard.IsDomainBlocked(pageRes.Data.Url)) {
            return {
                Success: false,
                ErrorCode: 'domain_blocked',
                Error: `Page text reading on "${pageRes.Data.Url}" is blocked by SensitivePageGuard policy.`,
            };
        }
        if (pageRes.Data.IsAuthOrMfaScreen) {
            return {
                Success: true,
                Result: {
                    url: pageRes.Data.Url,
                    title: pageRes.Data.Title,
                    text: '',
                    isAuthOrMfaScreen: true,
                    textSuppressed: true,
                },
            };
        }
        const maxChars = typeof args['maxChars'] === 'number' ? Math.max(100, args['maxChars']) : 8000;
        const text = pageRes.Data.VisibleTextExcerpt.slice(0, maxChars);

        return {
            Success: true,
            Result: {
                url: pageRes.Data.Url,
                title: pageRes.Data.Title,
                text,
            },
        };
    }

    private async handleDescribePage(
        args: JSONObject,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const readToken = this.beginPageRead();
        const pageRes = await this.adapter!.GetPageState({
            ChannelReadSeq: readToken.ReadSeq,
        });
        if (!this.isPageReadValid(readToken, executionGuard)) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: 'DescribePage was superseded or downgraded during execution.',
            };
        }
        if (!pageRes.Success || !pageRes.Data) {
            return {
                Success: false,
                ErrorCode: pageRes.ErrorCode ?? 'describe_page_failed',
                Error: pageRes.ErrorMessage ?? 'Failed to describe page.',
            };
        }
        if (!this.commitPageReadSnapshot(readToken, pageRes.Data, executionGuard)) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: 'DescribePage was superseded or downgraded during execution.',
            };
        }

        const focusQuery = typeof args['focusQuery'] === 'string' ? args['focusQuery'].trim().toLowerCase() : '';
        const elements = pageRes.Data.InteractiveElements.filter((el) => {
            if (!focusQuery) {
                return true;
            }
            return (
                el.Name.toLowerCase().includes(focusQuery) ||
                el.Selector.toLowerCase().includes(focusQuery) ||
                el.Role.toLowerCase().includes(focusQuery)
            );
        }).map((el) => ({
            index: el.Index,
            role: el.Role,
            text: el.Name,
            selector: el.Selector,
            scope: el.Scope ?? null,
            disabled: el.Disabled,
        }));

        return {
            Success: true,
            Result: {
                url: pageRes.Data.Url,
                title: pageRes.Data.Title,
                isAuthOrMfaScreen: pageRes.Data.IsAuthOrMfaScreen,
                elementCount: elements.length,
                elements,
            },
        };
    }

    private async checkLivePageSafetyBeforeAction(
        actor: RealtimeChannelActor,
        operation: string,
        options: { checkAuthOrMfa: boolean },
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult | null> {
        if (this.lastPageState?.Url && this.sensitivePageGuard.IsDomainBlocked(this.lastPageState.Url)) {
            return {
                Success: false,
                ErrorCode: 'domain_blocked',
                Error: `${operation} on "${this.lastPageState.Url}" is blocked by SensitivePageGuard policy.`,
            };
        }
        if (options.checkAuthOrMfa && actor === 'agent' && this.lastPageState?.IsAuthOrMfaScreen) {
            return {
                Success: false,
                ErrorCode: 'auth_screen_paused',
                Error: `Autonomous ${operation} is paused on login/MFA screens. Use HighlightElement and WaitForUserAction instead.`,
            };
        }

        // Re-verify live DOM/adapter state for content-script/auto adapters so dynamically injected
        // login/MFA modals or blocked-domain transitions cannot bypass cached/null lastPageState.
        // Mode 2 (debugger-cdp) enforces live tab metadata + in-session DOM safety directly without
        // paying for a redundant full DOM.getDocument attach/detach cycle.
        if (
            this.adapter &&
            !this.adapter.EnforcesLivePageSafetyOnDispatch &&
            this.adapter.BackendMode !== 'debugger-cdp' &&
            typeof this.adapter.GetPageState === 'function'
        ) {
            try {
                const liveRes = await this.adapter.GetPageState();
                if (executionGuard?.IsCancelled?.()) {
                    return {
                        Success: false,
                        ErrorCode: 'operation_superseded',
                        Error: `${operation} was superseded or cancelled before dispatch.`,
                    };
                }
                if (liveRes?.ErrorCode === 'domain_blocked' || liveRes?.ErrorCode === 'blocked_domain') {
                    return {
                        Success: false,
                        ErrorCode: 'domain_blocked',
                        Error: liveRes.ErrorMessage ?? `${operation} is blocked by SensitivePageGuard policy.`,
                    };
                }
                const liveSnap = liveRes?.Success ? liveRes.Data : undefined;
                if (liveSnap?.Url && this.sensitivePageGuard.IsDomainBlocked(liveSnap.Url)) {
                    return {
                        Success: false,
                        ErrorCode: 'domain_blocked',
                        Error: `${operation} on "${liveSnap.Url}" is blocked by SensitivePageGuard policy.`,
                    };
                }
                if (
                    options.checkAuthOrMfa &&
                    actor === 'agent' &&
                    liveSnap &&
                    (liveSnap.IsAuthOrMfaScreen ||
                        this.sensitivePageGuard.DetectAuthOrMfaScreen({
                            Url: liveSnap.Url,
                            Title: liveSnap.Title,
                            VisibleText: '',
                            HasPasswordInput: false,
                            HasOtpInput: false,
                        }))
                ) {
                    this.lastPageState = liveSnap;
                    return {
                        Success: false,
                        ErrorCode: 'auth_screen_paused',
                        Error: `Autonomous ${operation} is paused on login/MFA screens. Use HighlightElement and WaitForUserAction instead.`,
                    };
                }
            } catch {
                // Fall through to adapter-level checks if GetPageState is unavailable on a minimal mock
            }
        }
        return null;
    }

    private async handleClickElement(
        args: JSONObject,
        actor: RealtimeChannelActor,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const safetyDenial = await this.checkLivePageSafetyBeforeAction(
            actor,
            'ClickElement',
            { checkAuthOrMfa: true },
            executionGuard
        );
        if (safetyDenial) {
            return safetyDenial;
        }

        const res = await this.adapter!.ClickElement({
            Index: typeof args['index'] === 'number' ? args['index'] : undefined,
            Selector: typeof args['selector'] === 'string' ? args['selector'] : undefined,
            X: typeof args['x'] === 'number' ? args['x'] : undefined,
            Y: typeof args['y'] === 'number' ? args['y'] : undefined,
            RequireTrustedInput: args['requireTrustedInput'] === true,
            ExecutionGuard: executionGuard,
        });

        if (!res.Success) {
            return {
                Success: false,
                ErrorCode: res.ErrorCode ?? 'click_failed',
                Error: res.ErrorMessage ?? 'ClickElement failed.',
            };
        }

        this.RecordChange({ Author: actor });
        if (actor === 'agent') {
            await this.ConfirmVisualChange();
        } else {
            await this.NotifyVisualChange();
        }

        return {
            Success: true,
            Result: {
                clickedIndex: res.Data?.ClickedIndex ?? null,
                selector: res.Data?.Selector ?? null,
                healed: res.Data?.Healed ?? false,
                backendUsed: res.BackendUsed,
                escalatedToDebugger: res.EscalatedToDebugger,
            },
        };
    }

    private async handleFillInput(
        args: JSONObject,
        actor: RealtimeChannelActor,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const safetyDenial = await this.checkLivePageSafetyBeforeAction(
            actor,
            'FillInput',
            { checkAuthOrMfa: true },
            executionGuard
        );
        if (safetyDenial) {
            return safetyDenial;
        }

        const value = typeof args['value'] === 'string' ? args['value'] : '';
        const res = await this.adapter!.FillInput({
            Index: typeof args['index'] === 'number' ? args['index'] : undefined,
            Selector: typeof args['selector'] === 'string' ? args['selector'] : undefined,
            Value: value,
            ClearFirst: typeof args['clearFirst'] === 'boolean' ? args['clearFirst'] : true,
            PressEnter: args['pressEnter'] === true,
            RequireTrustedInput: args['requireTrustedInput'] === true,
            ExecutionGuard: executionGuard,
        });

        if (!res.Success) {
            return {
                Success: false,
                ErrorCode: res.ErrorCode ?? 'fill_failed',
                Error: res.ErrorMessage ?? 'FillInput failed.',
            };
        }

        this.RecordChange({ Author: actor });
        if (actor === 'agent') {
            await this.ConfirmVisualChange();
        } else {
            await this.NotifyVisualChange();
        }

        return {
            Success: true,
            Result: {
                filledIndex: res.Data?.FilledIndex ?? null,
                selector: res.Data?.Selector ?? null,
                healed: res.Data?.Healed ?? false,
                backendUsed: res.BackendUsed,
                escalatedToDebugger: res.EscalatedToDebugger,
            },
        };
    }

    private async handleHighlightElement(
        args: JSONObject,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const safetyDenial = await this.checkLivePageSafetyBeforeAction(
            'agent',
            'HighlightElement',
            { checkAuthOrMfa: false },
            executionGuard
        );
        if (safetyDenial) {
            return safetyDenial;
        }
        const label = typeof args['label'] === 'string' ? args['label'] : '';
        const calloutPos = (typeof args['calloutPosition'] === 'string'
            ? args['calloutPosition']
            : 'auto') as BrowserCoachMarkCalloutPosition;

        const res = await this.adapter!.HighlightElement({
            Index: typeof args['index'] === 'number' ? args['index'] : undefined,
            Selector: typeof args['selector'] === 'string' ? args['selector'] : undefined,
            Label: label,
            StepBadge: typeof args['stepBadge'] === 'string' ? args['stepBadge'] : undefined,
            CalloutPosition: calloutPos,
            ExecutionGuard: executionGuard,
        });

        if (!res.Success || !res.Data) {
            return {
                Success: false,
                ErrorCode: res.ErrorCode ?? 'highlight_failed',
                Error: res.ErrorMessage ?? 'HighlightElement failed.',
            };
        }

        this.EmitChannelEvent('coach_mark_shown', {
            highlightId: res.Data.HighlightId,
            label,
        });

        return {
            Success: true,
            Result: {
                highlightId: res.Data.HighlightId,
            },
        };
    }

    private async handleClearHighlights(
        args: JSONObject,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const highlightId = typeof args['highlightId'] === 'string' ? args['highlightId'] : undefined;
        const res = await this.adapter!.ClearHighlights(highlightId, executionGuard);
        if (!res.Success) {
            return {
                Success: false,
                ErrorCode: res.ErrorCode ?? 'clear_highlights_failed',
                Error: res.ErrorMessage ?? 'ClearHighlights failed.',
            };
        }
        return {
            Success: true,
            Result: {
                clearedCount: res.Data?.ClearedCount ?? 0,
            },
        };
    }

    private async handleWaitForUserAction(
        args: JSONObject,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const actionKind = (typeof args['actionKind'] === 'string' ? args['actionKind'] : 'click') as
            | 'click'
            | 'input'
            | 'submit'
            | 'navigation';

        const res = await this.adapter!.WaitForUserAction({
            ActionKind: actionKind,
            Selector: typeof args['selector'] === 'string' ? args['selector'] : undefined,
            UrlPattern: typeof args['urlPattern'] === 'string' ? args['urlPattern'] : undefined,
            TimeoutMs: typeof args['timeoutMs'] === 'number' ? args['timeoutMs'] : undefined,
            ExecutionGuard: executionGuard,
        });

        if (!res.Success || !res.Data) {
            return {
                Success: false,
                ErrorCode: res.ErrorCode ?? 'wait_timeout',
                Error: res.ErrorMessage ?? 'WaitForUserAction timed out.',
            };
        }

        this.EmitChannelEvent('user_action_completed', {
            actionKind,
            triggeredBy: res.Data.TriggeredBy,
        });
        this.RecordChange({ Author: 'user' });
        await this.NotifyVisualChange();

        return {
            Success: true,
            Result: {
                completed: res.Data.Completed,
                triggeredBy: res.Data.TriggeredBy,
            },
        };
    }

    private async handleRunPlaybookStep(
        args: JSONObject,
        actor: RealtimeChannelActor,
        executionGuard?: BrowserExecutionGuard
    ): Promise<RealtimeChannelVerbResult> {
        const safetyDenial = await this.checkLivePageSafetyBeforeAction(
            actor,
            'RunPlaybookStep',
            { checkAuthOrMfa: true },
            executionGuard
        );
        if (safetyDenial) {
            return safetyDenial;
        }
        if (!this.playbookExecutor) {
            return {
                Success: false,
                ErrorCode: 'playbook_executor_not_bound',
                Error: 'No GuidedPlaybookRunner is attached to LocalBrowserChannel.',
            };
        }

        const playbookId = typeof args['playbookId'] === 'string' ? args['playbookId'] : '';
        const stepId = typeof args['stepId'] === 'string' ? args['stepId'] : '';

        const outcome = await this.playbookExecutor.ExecuteStepById(playbookId, stepId, {
            ExecutionGuard: executionGuard,
        });
        const completionBlocked = executionGuard?.IsCompletionCancelled
            ? executionGuard.IsCompletionCancelled()
            : executionGuard?.IsCancelled?.();
        if (completionBlocked) {
            return {
                Success: false,
                ErrorCode: 'operation_superseded',
                Error: `Playbook step "${stepId}" was superseded or cancelled before completion.`,
            };
        }
        this.EmitChannelEvent('playbook_step_completed', {
            playbookId,
            stepId,
            success: outcome.Success,
        });

        if (!outcome.Success) {
            return {
                Success: false,
                ErrorCode: 'playbook_step_failed',
                Error: outcome.ErrorMessage ?? `Playbook step "${stepId}" failed.`,
            };
        }

        return {
            Success: true,
            Result: {
                stepId: outcome.StepId,
                kind: outcome.Kind,
                backendUsed: outcome.BackendUsed,
                escalatedToDebugger: outcome.EscalatedToDebugger,
                healedSelector: outcome.HealedSelector ?? null,
                vaultedFieldName: outcome.VaultedFieldName ?? null,
            },
        };
    }
}

/**
 * Prevents tree-shaking of {@link LocalBrowserChannel}'s `@RegisterClass` decorator.
 * Call once from host startup code.
 */
export function LoadLocalBrowserChannel(): void {
    // Static reference keeping @RegisterClass(BaseRealtimeChannelClient, 'LocalBrowserChannel') alive
}
