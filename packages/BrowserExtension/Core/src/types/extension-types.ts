/**
 * @fileoverview Core type contracts for the MemberJunction Browser Extension architecture.
 *
 * Defines strongly-typed interfaces for:
 * - Dual-mode browser control (`content-script` default, `debugger-cdp` power mode, `auto` adaptive escalation)
 * - 4-layer configuration cascade (`code → brand/app → agent/playbook/domain → user`)
 * - Shadow-DOM Coach-Mark & Spotlight overlays
 * - Multi-App Context Braiding (`BrowserContextEngine`, anchor matches, cross-app facets, field diffs)
 * - Seamless Session Handoff (`ExtensionSessionHandoffPayload`, Topology A & Topology B)
 * - Guided Cross-Site Playbooks & Model-Blind Secret Vault Pipe (`CopySecretToMJVault`)
 * - White-Label Brand Stamping (`ExtensionBrandProfile`)
 *
 * @module @memberjunction/browser-extension-core
 */

import type { RealtimeChannelExposure } from '@memberjunction/ai-core-plus';
import type { BoundingBox, InteractiveElement, TraceTarget } from '@memberjunction/computer-use/browser-probe';

// ─── 1. Dual-Mode Browser Control & Configuration Cascade ────────────────────

/**
 * Browser control execution backend mode:
 * - `'content-script'`: **(Mode 1 — Recommended Default)** MV3 Content Script + shared `INTERACTIVITYPROBE` DOM grounding + Shadow-DOM Coach-Mark Spotlights. Zero Chrome debugger banner.
 * - `'debugger-cdp'`: **(Mode 2 — Power Mode)** `chrome.debugger` CDP 1.3 attach for `isTrusted: true` mouse/keyboard events, closed Shadow DOM piercing, and cross-origin `<iframe>` inspection.
 * - `'auto'`: **(Mode 3 — Adaptive Escalation)** Runs in `'content-script'` by default; escalates to `'debugger-cdp'` only when a step requires trusted input or cross-origin/closed-shadow piercing, then detaches immediately.
 */
export type BrowserControlBackendMode = 'content-script' | 'debugger-cdp' | 'auto';

/**
 * Concrete execution backend active for a single operation (`'content-script'` or `'debugger-cdp'`).
 */
export type ConcreteBrowserControlBackend = 'content-script' | 'debugger-cdp';

/**
 * Human-AI interaction mode inside the Browser Extension Side Panel:
 * - `'ObserveOnly'`: Ambient sidekick; reads page context (subject to exposure policy) and renders braided entities without acting on the DOM.
 * - `'GuideOnly'`: Co-pilot coaching; draws Coach-Mark Spotlights and callout badges around target elements while waiting for the human to click.
 * - `'Collaborative'`: Agent executes clicks, form fills, and navigation for non-destructive steps; human can pause or take over anytime (`Esc` or page click).
 */
export type ExtensionBrowserControlMode = 'ObserveOnly' | 'GuideOnly' | 'Collaborative';

/**
 * Organization-enforced support & browser action permission ladder:
 * - `'Disabled'`: All browser perception, highlights, and actions are refused.
 * - `'SeeOnly'`: Read-only page observation (`GetPageContext`, `GetPageText`, `DescribePage`); all highlights and mutating verbs are refused.
 * - `'CoBrowseHighlight'`: Read-only observation plus non-mutating visual highlights (`HighlightElement`, `ClearHighlights`, `WaitForUserAction`); all mutating verbs (`ClickElement`, `FillInput`, `Navigate`, `RunPlaybookStep`) are deterministically refused.
 * - `'ActWithApproval'`: Permits mutating verbs only when explicitly approved by the user or supervisor gate.
 * - `'ActSupervised'`: Permits supervised mutating verbs subject to {@link PreActSupervisorHook} inspection.
 */
export type SupportPermissionLevel =
    | 'Disabled'
    | 'SeeOnly'
    | 'CoBrowseHighlight'
    | 'ActWithApproval'
    | 'ActSupervised';

/**
 * Privacy mode propagated on extension handoff and chat runs:
 * - `'Standard'`: Normal persistence according to server/agent configuration.
 * - `'EphemeralPayload'`: Treats active page DOM/context payloads as ephemeral and prohibits durable retention.
 */
export type ExtensionRunPrivacyMode = 'Standard' | 'EphemeralPayload';

/**
 * Enterprise MDM policy payload supplied via Chromium `chrome.storage.managed`
 * (`managed-schema.json`) to enforce immutable organization ceilings.
 */
export interface EnterpriseManagedPolicy {
    /** Enforced single MJAPI server URL; overrides user and profile server defaults when set. */
    LockedServerUrl?: string;
    /** Allowlist of permitted MJAPI server URLs when `LockedServerUrl` is unset. */
    AllowedServerUrls?: string[];
    /** Maximum {@link SupportPermissionLevel} allowed on managed devices. */
    LockedSupportPermissionCeiling?: SupportPermissionLevel;
    /** Maximum Channels v2 {@link RealtimeChannelExposure} allowed on managed devices. */
    LockedExposureCeiling?: RealtimeChannelExposure;
    /** Enterprise tenant / organization identifier bound to managed browser sessions. */
    TenantOrganizationID?: string;
}

/**
 * Input layers to the 4-layer configuration cascade for browser control mode, exposure,
 * support permission ladder, and enterprise MDM policy enforcement.
 */
export interface BrowserControlCascadeInput {
    /** Layer 2: Brand Default (`mj-extension-brand.json` / `Application.AgentSettings.BrowserExtension`). */
    BrandDefaultBackend?: BrowserControlBackendMode;
    /** Layer 2b: Agent / Application Default (`IAgentSettings.BrowserExtension.DefaultControlBackend`). */
    AgentDefaultBackend?: BrowserControlBackendMode;
    /** Enterprise Safety Ceiling (`IAgentSettings.BrowserExtension.AllowDebuggerCDP`). When `false`, locks runtime to `'content-script'`. */
    AgentAllowDebuggerCDP?: boolean;
    /**
     * Browser Runtime Capability Gate: whether the active browser runtime exposes `chrome.debugger` CDP.
     * Defaults to `true` when undefined; when `false` (e.g. on Firefox or Safari), immediately locks
     * `EffectiveMode` / `ConfiguredMode` to `'content-script'` with `LockedByLayer: 'browser-runtime'`.
     */
    RuntimeSupportsDebuggerCDP?: boolean;
    /** Layer 3: Domain rule or Playbook preferred backend. */
    DomainRuleBackend?: BrowserControlBackendMode;
    /** Layer 3b: Whether the current Playbook step explicitly requires `isTrusted: true` CDP input. */
    PlaybookRequireTrustedInput?: boolean;
    /** Layer 4: User runtime toggle in the Side Panel Trust Bar (persisted per-domain via `UserInfoEngine`). */
    UserRuntimeOverride?: BrowserControlBackendMode;
    /** Runtime signal from `'auto'` mode indicating the previous Content Script action failed due to synthetic event rejection. */
    LastActionRequiresTrustedInput?: boolean;
    /** Enterprise MDM managed policy loaded from `chrome.storage.managed` (overrides user and profile defaults). */
    ManagedPolicy?: EnterpriseManagedPolicy | null;
    /** Brand default perception exposure level. */
    BrandDefaultExposure?: RealtimeChannelExposure;
    /** User-requested perception exposure level. */
    UserRequestedExposure?: RealtimeChannelExposure;
    /** Brand default support permission level. */
    BrandDefaultSupportPermission?: SupportPermissionLevel;
    /** User-requested support permission level. */
    UserRequestedSupportPermission?: SupportPermissionLevel;
    /** Requested or user-entered server URL to validate against MDM policy. */
    RequestedServerUrl?: string;
    /** Brand default server URL fallback when no requested URL or locked MDM URL applies. */
    BrandDefaultServerUrl?: string;
}

/**
 * Alias for {@link BrowserControlCascadeInput}.
 */
export type ControlModeCascadeInput = BrowserControlCascadeInput;

/**
 * Resolved output of the 4-layer browser control configuration cascade and MDM policy enforcement.
 */
export interface BrowserControlCascadeResolution {
    /** Configured mode after applying layers 1-4 and the `AllowDebuggerCDP` / `RuntimeSupportsDebuggerCDP` gates. */
    ConfiguredMode: BrowserControlBackendMode;
    /** Effective mode after applying all runtime and enterprise safety gates (synonym of `ConfiguredMode`). */
    EffectiveMode: BrowserControlBackendMode;
    /** Concrete backend that will execute the current step (`'content-script'` or `'debugger-cdp'`). */
    ActiveBackend: ConcreteBrowserControlBackend;
    /** Which layer determined `ConfiguredMode`. */
    WinningLayer:
        | 'code-default'
        | 'brand-default'
        | 'agent-default'
        | 'domain-or-playbook-rule'
        | 'user-runtime-override'
        | 'enterprise-safety-ceiling'
        | 'browser-runtime';
    /** When locked by a non-overridable ceiling (`'browser-runtime'` or `'enterprise-safety-ceiling'`), identifies that ceiling. */
    LockedByLayer?: 'browser-runtime' | 'enterprise-safety-ceiling' | null;
    /** Whether `chrome.debugger` CDP attachment is permitted by both browser runtime and enterprise policy. */
    DebuggerPermitted: boolean;
    /** Whether the user or agent may switch to `'debugger-cdp'` in the current runtime and enterprise context. */
    AllowSwitchToDebuggerCDP: boolean;
    /** True when `ConfiguredMode === 'auto'` escalated `ActiveBackend` to `'debugger-cdp'` for this step. */
    EscalatedFromAuto: boolean;
    /** Effective Channels v2 perception exposure after applying MDM `LockedExposureCeiling`. */
    EffectiveExposure: RealtimeChannelExposure;
    /** True when MDM `LockedExposureCeiling` clamped or locked `EffectiveExposure`. */
    ExposureLockedByManagedPolicy: boolean;
    /** Effective support permission level after applying MDM `LockedSupportPermissionCeiling`. */
    EffectiveSupportPermission: SupportPermissionLevel;
    /** True when MDM `LockedSupportPermissionCeiling` clamped or locked `EffectiveSupportPermission`. */
    SupportPermissionLockedByManagedPolicy: boolean;
    /** Effective server URL after enforcing MDM `LockedServerUrl` and `AllowedServerUrls`. */
    EffectiveServerUrl: string | null;
    /** True when the requested server URL is permitted by MDM policy. */
    ServerUrlAllowed: boolean;
    /** True when MDM `LockedServerUrl` prevents changing the server endpoint. */
    ServerUrlLockedByManagedPolicy: boolean;
    /** Tenant organization identifier from MDM policy, or `null` when unmanaged. */
    TenantOrganizationID: string | null;
    /** True when any `chrome.storage.managed` MDM policy constraint is active. */
    ManagedPolicyActive: boolean;
    /** Human-readable explanation of the resolution or safety lock. */
    Reason: string;
}

/**
 * Alias for {@link BrowserControlCascadeResolution}.
 */
export type ControlModeCascadeResolution = BrowserControlCascadeResolution;

/**
 * Per-domain user preferences persisted in `MJ: User Settings` under `mj.browserExtension.domainPolicy.v1` via `UserInfoEngine`.
 */
export interface BrowserExtensionDomainPolicyEntry {
    /** Normalized lowercase domain hostname. */
    Hostname: string;
    /** Saved browser control backend mode. */
    ControlBackend?: BrowserControlBackendMode;
    /** Saved interaction mode. */
    ControlMode?: ExtensionBrowserControlMode;
    /** Saved Channels v2 exposure level. */
    Exposure?: RealtimeChannelExposure;
    /** Saved support permission preference (always clamped to org ceiling at runtime). */
    SupportPermissionLevel?: SupportPermissionLevel;
    /** ISO-8601 timestamp when last updated. */
    UpdatedAtIso: string;
}

// ─── 2. Page State, Coach-Marks & Browser Adapter Contract ───────────────────

/**
 * Extension of {@link InteractiveElement} carrying optional HTML form metadata so
 * {@link SensitivePageGuard.SanitizePageSnapshot} can deterministically redact
 * unlabeled password, credit-card, OTP, and `<textarea>` secret inputs.
 */
export type BrowserInteractiveElement = InteractiveElement & {
    TagName?: string;
    InputType?: string;
    Autocomplete?: string;
    ElementId?: string;
    ElementName?: string;
};

/**
 * Sanitized snapshot of the active browser tab's DOM state, interactive elements, and metadata signals.
 */
export interface BrowserPageStateSnapshot {
    /** Full URL of the active tab. */
    Url: string;
    /** Document title (`document.title`). */
    Title: string;
    /** Lowercase hostname (e.g. `'en.wikipedia.org'`). */
    Hostname: string;
    /** Viewport width in CSS pixels. */
    ViewportWidth: number;
    /** Viewport height in CSS pixels. */
    ViewportHeight: number;
    /** Grounded interactive elements from `INTERACTIVITYPROBE` (with sensitive values masked to `REDACTED_SENTINEL`). */
    InteractiveElements: BrowserInteractiveElement[];
    /** Sanitized visible text excerpt from the page. */
    VisibleTextExcerpt: string;
    /** OpenGraph metadata (`og:title`, `og:site_name`, `og:description`, etc.). */
    OpenGraph: Record<string, string>;
    /** Parsed Schema.org JSON-LD objects found in `<script type="application/ld+json">`. */
    SchemaOrgEntities: Record<string, unknown>[];
    /** Standard `<meta name="...">` tags. */
    MetaTags: Record<string, string>;
    /** Custom DOM selector text/attribute values keyed by selector expression or logical key. */
    CapturedSignals: Record<string, string>;
    /** True when `SensitivePageGuard` detects a login, password, SSO, or MFA challenge screen. */
    IsAuthOrMfaScreen: boolean;
    /** Concrete control backend that produced this snapshot. */
    ActiveBackend: ConcreteBrowserControlBackend;
    /** ISO timestamp when captured. */
    CapturedAtIso: string;
}

/**
 * Callout placement relative to a Coach-Mark Spotlight ring.
 */
export type BrowserCoachMarkCalloutPosition = 'top' | 'bottom' | 'left' | 'right' | 'auto';

/**
 * Execution cancellation and tab-identity guard carried through playbook runner,
 * channel, and browser control adapter to verify a step is still valid right before dispatch.
 */
export interface BrowserExecutionGuard {
    /** Returns `true` when the in-flight execution has been superseded or cancelled. */
    IsCancelled?: () => boolean;
    /** Optional completion check invoked after an intentional navigation dispatch starts. */
    IsCompletionCancelled?: () => boolean;
    /** Optional lifecycle hook invoked immediately before an intentional navigation dispatch begins. */
    OnNavigationDispatched?: (destinationUrl: string) => void;
    /** Original browser tab ID captured when execution started; dispatch aborts if active tab diverges. */
    ExpectedTabId?: number;
    /** Original normalized page URL captured when execution started; dispatch aborts on same-tab navigation. */
    ExpectedUrl?: string;
}

/**
 * Request to draw a Shadow-DOM Coach-Mark Spotlight ring and floating instruction card on the page.
 */
export interface BrowserCoachMarkRequest {
    /** Optional unique identifier for this highlight. */
    HighlightId?: string;
    /** Grounded interactive element index (`[i]` from `INTERACTIVITYPROBE`). */
    Index?: number;
    /** Direct CSS or `xpath=...` selector when highlighting outside the indexed list. */
    Selector?: string;
    /** Optional explicit bounding box when highlighting a region directly. */
    BoundingBox?: BoundingBox;
    /** Primary instruction text shown in the floating callout card. */
    Label: string;
    /** Optional step badge pill text (e.g. `"Step 2 of 4"`). */
    StepBadge?: string;
    /** Preferred callout placement relative to the spotlight ring. Default: `'auto'`. */
    CalloutPosition?: BrowserCoachMarkCalloutPosition;
    /** Optional brand accent color override. */
    AccentColor?: string;
    /** Optional execution cancellation and original-tab guard checked right before dispatch. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Request to click an element on the active page.
 */
export interface BrowserClickRequest {
    /** Grounded interactive element index (`[i]`). */
    Index?: number;
    /** CSS or `xpath=...` selector. */
    Selector?: string;
    /** Optional explicit X viewport coordinate. */
    X?: number;
    /** Optional explicit Y viewport coordinate. */
    Y?: number;
    /** Mouse button (`'left'`, `'right'`, `'middle'`). Default: `'left'`. */
    Button?: 'left' | 'right' | 'middle';
    /** Click count (`1` for single click, `2` for double click). Default: `1`. */
    ClickCount?: number;
    /** Optional recorded target fingerprint used by `ReresolveTarget` healing when the selector moved. */
    ExpectedFingerprint?: Partial<TraceTarget>;
    /** When `true`, requests hardware-trusted (`isTrusted: true`) CDP dispatch in `'auto'` mode. */
    RequireTrustedInput?: boolean;
    /** Optional execution cancellation and original-tab guard checked right before dispatch. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Request to fill text into an input, textarea, select, or contenteditable element.
 */
export interface BrowserFillInputRequest {
    /** Grounded interactive element index (`[i]`). */
    Index?: number;
    /** CSS or `xpath=...` selector. */
    Selector?: string;
    /** Text value to enter. */
    Value: string;
    /** Clear existing input value before typing. Default: `true`. */
    ClearFirst?: boolean;
    /** Dispatch Enter key after filling. Default: `false`. */
    PressEnter?: boolean;
    /** Optional recorded target fingerprint used by `ReresolveTarget` healing. */
    ExpectedFingerprint?: Partial<TraceTarget>;
    /** When `true`, requests hardware-trusted (`isTrusted: true`) CDP key dispatch in `'auto'` mode. */
    RequireTrustedInput?: boolean;
    /** Optional execution cancellation and original-tab guard checked right before dispatch. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Request to scroll the page or a scrollable container.
 */
export interface BrowserScrollRequest {
    Direction: 'up' | 'down' | 'left' | 'right';
    AmountPx?: number;
    Selector?: string;
    /** Optional execution cancellation and original-tab guard checked right before dispatch. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Request to pause and wait for a user action on the page.
 */
export interface BrowserWaitForActionRequest {
    ActionKind: 'click' | 'input' | 'submit' | 'navigation';
    Selector?: string;
    UrlPattern?: string;
    TimeoutMs?: number;
    /** Optional execution cancellation and original-tab guard checked right before dispatch. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Standardized result envelope returned by all browser control adapter operations.
 */
export interface BrowserOperationResult<TData = Record<string, unknown>> {
    Success: boolean;
    BackendUsed: ConcreteBrowserControlBackend;
    EscalatedToDebugger: boolean;
    Data?: TData;
    ErrorCode?: string;
    ErrorMessage?: string;
}

/**
 * Unified interface implemented by `ContentScriptBrowserAdapter` (Mode 1),
 * `ChromeDebuggerBrowserAdapter` (Mode 2), and `ExtensionBrowserAdapter` (Mode 3 Auto).
 */
export interface IBrowserControlAdapter {
    readonly BackendMode: BrowserControlBackendMode;
    /**
     * When `true`, the adapter enforces live blocked-domain and Auth/MFA DOM checks directly
     * inside its mutation methods so `LocalBrowserChannel` does not need a redundant pre-flight
     * `GetPageState()` round-trip before every action.
     */
    readonly EnforcesLivePageSafetyOnDispatch?: boolean;
    Navigate(
        url: string,
        executionGuard?: BrowserExecutionGuard
    ): Promise<BrowserOperationResult<{ Url: string }>>;
    GetPageState(options?: { ChannelReadSeq?: number }): Promise<BrowserOperationResult<BrowserPageStateSnapshot>>;
    ClickElement(request: BrowserClickRequest): Promise<BrowserOperationResult<{
        ClickedIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>>;
    FillInput(request: BrowserFillInputRequest): Promise<BrowserOperationResult<{
        FilledIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>>;
    Scroll(request: BrowserScrollRequest): Promise<BrowserOperationResult<{
        ScrollX: number;
        ScrollY: number;
    }>>;
    HighlightElement(request: BrowserCoachMarkRequest): Promise<BrowserOperationResult<{
        HighlightId: string;
    }>>;
    ClearHighlights(
        highlightId?: string,
        executionGuard?: BrowserExecutionGuard
    ): Promise<BrowserOperationResult<{
        ClearedCount: number;
    }>>;
    WaitForUserAction(request: BrowserWaitForActionRequest): Promise<BrowserOperationResult<{
        Completed: boolean;
        TriggeredBy: string;
    }>>;
    CaptureScreenshot(): Promise<BrowserOperationResult<{ Base64Jpeg: string }>>;
    DetachDebugger(): Promise<void>;
}

/**
 * Content Script DOM execution bridge interface used by `ContentScriptBrowserAdapter` and `ChromeDebuggerBrowserAdapter`.
 */
export interface IContentScriptDomBridge {
    GetPageState(): Promise<BrowserPageStateSnapshot>;
    ClickElement(request: BrowserClickRequest): Promise<BrowserOperationResult<{
        ClickedIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>>;
    FillInput(request: BrowserFillInputRequest): Promise<BrowserOperationResult<{
        FilledIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>>;
    Scroll(request: BrowserScrollRequest): Promise<BrowserOperationResult<{
        ScrollX: number;
        ScrollY: number;
    }>>;
    HighlightElement(request: BrowserCoachMarkRequest): Promise<BrowserOperationResult<{
        HighlightId: string;
    }>>;
    ClearHighlights(highlightId?: string): Promise<BrowserOperationResult<{
        ClearedCount: number;
    }>>;
    WaitForUserAction(request: BrowserWaitForActionRequest): Promise<BrowserOperationResult<{
        Completed: boolean;
        TriggeredBy: string;
    }>>;
    /** Reads a secret value directly from a DOM selector for model-blind vaulting. */
    ExtractSecretValue(selector: string): Promise<string | null>;
}

/**
 * Transport seam for Chrome DevTools Protocol (`chrome.debugger`) used by `ChromeDebuggerBrowserAdapter`.
 */
export interface IChromeDebuggerTransport {
    Attach(tabId: number): Promise<void>;
    Detach(tabId: number): Promise<void>;
    IsAttached(tabId: number): boolean;
    SendCommand<TResult = Record<string, unknown>>(
        tabId: number,
        method: string,
        params?: Record<string, unknown>
    ): Promise<TResult>;
}

// ─── 3. Multi-App Context Braiding (`BrowserContextEngine`) ──────────────────

/**
 * Signal extraction specification inside a {@link BrowserContextRuleSpec}.
 */
export interface BrowserContextSignalSpec {
    /** Optional logical signal key mapped into `SignalsByKey[Key]` for filter interpolation. */
    Key?: string;
    Source:
        | 'FullUrl'
        | 'HostnameRoot'
        | 'UrlParam'
        | 'UrlRegexGroup'
        | 'OpenGraph'
        | 'SchemaOrgJsonLd'
        | 'MetaTag'
        | 'DomCssSelector'
        | 'DomXPath';
    SelectorOrPattern?: string;
    /** Optional HTML attribute name for `DomCssSelector` (`css-attr`) signal extraction. */
    Attribute?: string;
    Normalize?: 'Lowercase' | 'Trim' | 'StripTrailingSlash' | 'HostnameRoot';
}

/**
 * Post-query row validation comparing a normalized field on a returned row against
 * an extracted page signal (e.g. exact LinkedIn handle or registrable website domain)
 * so SQL `LIKE` prefix/substring collisions are rejected before binding.
 */
export interface BrowserContextExactSignalMatchSpec {
    /** Column name on the returned entity row (e.g. `'Value'` or `'Website'`). */
    Field: string;
    /** Signal key in `ExtractedPageSignals.SignalsByKey` to compare against (e.g. `'LinkedInHandle'` or `'HostnameRoot'`). */
    SignalKey: string;
    /** Normalization applied to both the row field value and expected signal value before strict equality comparison. */
    Normalizer?: 'LinkedInHandle' | 'RegistrableDomain' | 'Lowercase';
}

/**
 * Match provenance confidence for a Stage 1 Anchor Entity match.
 * - `'identity'`: matched on a unique canonical identifier (e.g. LinkedIn handle, exact website domain).
 * - `'name-only'`: matched solely on a non-unique display name fallback.
 */
export type BrowserAnchorMatchConfidence = 'identity' | 'name-only';

/**
 * Optional secondary/junction lookup evaluated in Stage 1 alongside a {@link BrowserContextRuleSpec}
 * (for example, matching a LinkedIn profile URL in `MJ_BizApps_Common: Contact Methods` and resolving
 * its `PersonID` to a `MJ_BizApps_Common: People` anchor).
 */
export interface BrowserContextRelatedLookupSpec {
    /** Entity to query (e.g. `'MJ_BizApps_Common: Contact Methods'`). */
    EntityName: string;
    /** Field on the related entity row holding the target anchor record ID (e.g. `'PersonID'`). */
    AnchorIdField: string;
    /** Optional field on the related entity row holding a human display name for the anchor (e.g. `'Person'`). */
    DisplayNameField?: string;
    /** Parameterized SQL filter template using extracted signal placeholders. */
    FilterTemplate: string;
    /** Maximum rows to fetch (defaults to 5). */
    MaxRows?: number;
    /**
     * When `true`, validated related identity matches outrank primary rows, and primary-only
     * rows for the same rule are dropped whenever at least one related match succeeds.
     */
    PreferOverPrimary?: boolean;
    /** Optional post-query exact signal match filter applied to returned related rows. */
    ExactSignalMatch?: BrowserContextExactSignalMatchSpec;
}

/**
 * Declarative Anchor Entity lookup rule (`BrowserContextRuleSpec`) mapping a web page's URL & DOM signals
 * to a MemberJunction Entity record.
 */
export interface BrowserContextRuleSpec {
    Name: string;
    UrlPattern: string;
    /** Optional wildcard URL patterns excluded from matching this rule (e.g. LinkedIn profiles, webmail). */
    ExcludeUrlPatterns?: string[];
    Signals: BrowserContextSignalSpec[];
    TargetEntityName: string;
    LookupFilterTemplate: string;
    /** Optional fallback SQL filter template executed when `LookupFilterTemplate` succeeds with zero rows. */
    FallbackLookupFilterTemplate?: string;
    /** Optional post-query exact signal match filter applied to primary lookup rows. */
    ExactSignalMatch?: BrowserContextExactSignalMatchSpec;
    /** Optional post-query exact signal match filter applied to fallback lookup rows. */
    FallbackExactSignalMatch?: BrowserContextExactSignalMatchSpec;
    /** Optional confidence classification assigned to primary lookup matches (defaults to `'identity'`). */
    PrimaryMatchConfidence?: BrowserAnchorMatchConfidence;
    /** Optional confidence classification assigned to fallback lookup matches (defaults to `PrimaryMatchConfidence ?? 'identity'`). */
    FallbackMatchConfidence?: BrowserAnchorMatchConfidence;
    /**
     * When `true`, primary lookup rows are only auto-bound if exactly one distinct record matches
     * (multiple matches are surfaced as `AmbiguousCandidates` instead of arbitrarily binding `Matches[0]`).
     */
    RequireUniquePrimaryMatch?: boolean;
    /** Optional related/junction entity lookup evaluated in Stage 1 to resolve the target anchor record ID. */
    RelatedLookup?: BrowserContextRelatedLookupSpec;
    /** Maximum rows to fetch in Stage 1 (defaults to 5). */
    MaxRows?: number;
    CustomExtractorClass?: string;
    AllowCreateIfUnmatched?: boolean;
    Priority?: number;
}

/**
 * Optional display format hint for a Stage 2 facet card field rendered in the end-user side panel.
 * - `'text'`: render verbatim text without numeric/date reformatting.
 * - `'date'`: format ISO date / timestamp values as a human-friendly UTC calendar date (e.g. `Jan 31, 2027`).
 * - `'currency'`: format numeric values as a formatted currency string (e.g. `$45,000`).
 */
export type BrowserFacetCardFieldFormat = 'text' | 'date' | 'currency';

/**
 * Optional batched lookup resolved after Stage 2 facet rows return (for example,
 * resolving `ProductID` -> `Name` on `MJ_BizApps_Orders: Event Products` when the facet view
 * exposes only the foreign key ID).
 */
export interface BrowserFacetTitleLookupSpec {
    /** Target entity to query in one batched `IN (...)` lookup (e.g. `'MJ_BizApps_Orders: Event Products'`). */
    EntityName: string;
    /** Column on each Stage 2 facet row holding the lookup key (e.g. `'ProductID'`). */
    RowForeignKeyField: string;
    /** Match column on the target lookup entity (e.g. `'ID'`). */
    LookupKeyField: string;
    /** Field on the target lookup entity containing the human-readable display title (e.g. `'Name'`). */
    LookupTitleField: string;
}

/**
 * Declarative Cross-App Entity Facet (`BrowserEntityFacetSpec`) braided onto a matched Anchor Entity.
 */
export interface BrowserEntityFacetSpec {
    AnchorEntityName: string;
    FacetEntityName: string;
    ForeignKeyField: string;
    ExtraFilter?: string;
    /** Optional client-side row filter applied after Stage 2 RunViews (defense-in-depth alongside ExtraFilter). */
    RowFilter?: (row: Record<string, unknown>) => boolean;
    /** Optional batched lookup to resolve human-readable titles from a foreign key column on Stage 2 rows. */
    TitleLookup?: BrowserFacetTitleLookupSpec;
    OrderBy?: string;
    MaxRecords?: number;
    /** Optional owning context provider key (e.g. `'bizapps-sales'`). */
    ProviderKey?: string;
    /** Optional owning Open App slug (e.g. `'bizapps-sales'`). */
    OpenAppSlug?: string;
    CardTemplate: {
        HeaderTitle: string;
        Icon?: string;
        /** Column on the facet row holding the card title; may be omitted when `TitleLookup` resolves titles. */
        TitleField?: string;
        /** Plain-English fallback title used when neither `TitleLookup` nor `TitleField` yields a value (avoids showing raw GUIDs). */
        FallbackTitle?: string;
        SubtitleField?: string;
        SubtitleFormat?: BrowserFacetCardFieldFormat;
        BadgeField?: string;
        BadgeFormat?: BrowserFacetCardFieldFormat;
        SummaryFields?: string[];
        SummaryFieldFormats?: Record<string, BrowserFacetCardFieldFormat>;
    };
}

/**
 * Anchor Entity record matched in Stage 1 of `BrowserContextEngine`.
 */
export interface BrowserAnchorEntityMatch {
    RuleName: string;
    EntityName: string;
    RecordID: string;
    RecordDisplayName: string;
    RecordFields: Record<string, string | number | boolean | null>;
    ExtractedPageSignals: Record<string, string>;
    /** Match provenance confidence (`'identity'` vs `'name-only'`). */
    MatchConfidence?: BrowserAnchorMatchConfidence;
}

/**
 * Single item card inside a Stage 2 Braided Entity Facet.
 */
export interface BraidedEntityFacetItem {
    RecordID: string;
    Title: string;
    Subtitle?: string;
    Badge?: string;
    SummaryValues: Record<string, string>;
}

/**
 * Stage 2 Braided Entity Facet resolved for an Anchor Entity.
 */
export interface BraidedEntityFacetResult {
    AnchorEntityName: string;
    EntityName: string;
    HeaderTitle: string;
    Icon?: string;
    /** Optional owning context provider key (e.g. `'bizapps-sales'`). */
    ProviderKey?: string;
    /** Optional owning Open App slug (e.g. `'bizapps-sales'`). */
    OpenAppSlug?: string;
    TotalCount: number;
    Items: BraidedEntityFacetItem[];
    /** Populated when the Stage 2 facet view query failed (`Success === false`), distinguishing unavailable facets from confirmed zero rows. */
    ErrorMessage?: string;
}

/**
 * Field-level diff between a web page's extracted signal and an MJ Entity record field.
 */
export interface BrowserEntityFieldDiff {
    FieldName: string;
    FieldLabel: string;
    CurrentEntityValue: string | null;
    ExtractedPageValue: string;
    Status: 'add' | 'update' | 'unchanged';
    SelectedForApply: boolean;
}

/**
 * Combined Stage 1 Anchor + Stage 2 Facets + Field Diffs for a matched entity.
 */
export interface BraidedEntityContextMatch {
    Anchor: BrowserAnchorEntityMatch;
    Facets: BraidedEntityFacetResult[];
    FieldDiffs: BrowserEntityFieldDiff[];
}

/**
 * Unmatched page candidate ready for 1-click record creation when `AllowCreateIfUnmatched` is true.
 */
export interface UnmatchedPageEntityCandidate {
    RuleName: string;
    TargetEntityName: string;
    ProposedFields: BrowserEntityFieldDiff[];
}

/**
 * Error recorded when a Stage 1 Anchor Entity lookup fails (`Success === false`), kept distinct
 * from genuine zero-row unmatched results so callers show an error state rather than prompting
 * duplicate record creation.
 */
export interface BrowserContextLookupError {
    RuleName: string;
    EntityName: string;
    ErrorMessage: string;
}

/**
 * Recorded when a rule requiring a unique primary match returns multiple distinct candidate
 * records without an authoritative identity match, preventing arbitrary auto-binding.
 */
export interface AmbiguousPageEntityMatch {
    RuleName: string;
    EntityName: string;
    CandidateCount: number;
    CandidateDisplayNames: string[];
}

/**
 * Recorded when a Stage 1 or fallback lookup returned a truncated result set
 * (`TotalRowCount > Results.length`) without an exact match, making non-existence
 * inconclusive so callers must not offer duplicate record creation.
 */
export interface TruncatedPageEntityLookup {
    RuleName: string;
    EntityName: string;
    ReturnedCount: number;
    TotalRowCount: number;
}

/**
 * Complete Multi-App Braided Context payload resolved for the active browser tab.
 */
export interface BraidedPageContextPayload {
    PageSnapshot: BrowserPageStateSnapshot;
    Matches: BraidedEntityContextMatch[];
    UnmatchedCandidates: UnmatchedPageEntityCandidate[];
    /** Non-empty when one or more Stage 1 lookups failed (`Success === false`). */
    LookupErrors?: BrowserContextLookupError[];
    /** Non-empty when a name-only lookup matched multiple distinct records without an identity match. */
    AmbiguousCandidates?: AmbiguousPageEntityMatch[];
    /** Non-empty when a Stage 1 or fallback lookup was truncated (`TotalRowCount > Results.length`) without an exact match. */
    TruncatedLookups?: TruncatedPageEntityLookup[];
    ResolvedAtIso: string;
}

// ─── 4. Seamless Session Handoff (Topology A & Topology B) ───────────────────

/**
 * Session continuity topology between MJ web apps and the Extension Side Panel:
 * - `'topology-a-shared-daemon'`: 0ms zero-blip shared session daemon inside the Extension Offscreen/SidePanel host.
 * - `'topology-b-warm-resume'`: Warm mid-session handoff resuming via `LastSessionID` continuity.
 */
export type ExtensionSessionTopology = 'topology-a-shared-daemon' | 'topology-b-warm-resume';

/**
 * Payload sent over `externally_connectable` (`chrome.runtime.sendMessage`) from MJ Central / MJ Explorer.
 */
export interface ExtensionSessionHandoffPayload {
    /** Continuity topology requested for the handoff. */
    Topology: ExtensionSessionTopology;
    /** Active `MJ: AI Agent Sessions` identifier. */
    SessionID: string;
    /** Active `MJ: Conversations` identifier. */
    ConversationID: string;
    /** Active `MJ: AI Agents` identifier. */
    AgentID: string;
    /** Origin URL of the initiating host web portal. */
    HostOrigin: string;
    /** Optional bearer token forwarded during handoff. */
    AuthToken?: string;
    /** Privacy mode propagated to the extension session and agent runs (defaults to `'EphemeralPayload'`). */
    RunPrivacyMode?: ExtensionRunPrivacyMode;
    /** Optional guided playbook state to open upon handoff. */
    ActivePlaybook?: {
        PlaybookID: string;
        StepIndex: number;
        TargetUrl: string;
    };
}

/**
 * Acknowledgment returned by `ExtensionSessionHandoffCoordinator` to the calling MJ web app.
 */
export interface ExtensionSessionHandoffAck {
    /** Whether the extension accepted the handoff request. */
    Accepted: boolean;
    /** Active session topology used for continuity. */
    ActiveTopology: ExtensionSessionTopology;
    /** True when Topology A zero-blip daemon continuity is guaranteed. */
    ZeroBlipGuaranteed: boolean;
    /** Active extension semantic version string. */
    ExtensionVersion: string;
    /** Active white-label brand slug. */
    BrandSlug: string;
    /** Active run privacy mode propagated from the handoff payload. */
    RunPrivacyMode?: ExtensionRunPrivacyMode;
    /** Error message if the handoff was rejected. */
    ErrorMessage?: string;
}

// ─── 5. Guided Cross-Site Playbooks & Model-Blind Secret Vault Pipe ──────────

/**
 * Single step in a Guided Cross-Site Playbook.
 */
export interface BrowserPlaybookStep {
    StepId: string;
    Title: string;
    Instruction: string;
    Kind:
        | 'Navigate'
        | 'HighlightElement'
        | 'WaitForUserAction'
        | 'ClickElement'
        | 'FillInput'
        | 'CopySecretToMJVault';
    NavigateUrl?: string;
    TargetSelector?: string;
    InputValue?: string;
    CalloutPosition?: BrowserCoachMarkCalloutPosition;
    WaitForActionKind?: 'click' | 'input' | 'submit' | 'navigation';
    ExpectedUrlPattern?: string;
    ExpectedFingerprint?: Partial<TraceTarget>;
    RequireTrustedInput?: boolean;
    RequiresConfirmationGate?: boolean;
    VaultCredentialName?: string;
    VaultTargetFieldName?: string;
}

/**
 * Declarative Guided Playbook definition (e.g. HubSpot OAuth setup, Entra ID App Registration).
 */
export interface BrowserPlaybookDefinition {
    Id: string;
    Name: string;
    Description: string;
    StartUrl?: string;
    PreferredBackend?: BrowserControlBackendMode;
    Steps: BrowserPlaybookStep[];
}

/**
 * Execution outcome of a single `BrowserPlaybookStep`.
 */
export interface BrowserPlaybookStepOutcome {
    StepId: string;
    Kind: BrowserPlaybookStep['Kind'];
    Success: boolean;
    BackendUsed: ConcreteBrowserControlBackend;
    EscalatedToDebugger: boolean;
    HealedSelector?: string;
    VaultedFieldName?: string;
    ErrorMessage?: string;
}

/**
 * Request to pipe a secret directly from the DOM into the MJ Credential Vault without entering LLM context.
 */
export interface ModelBlindSecretVaultRequest {
    SourceSelector: string;
    VaultCredentialName: string;
    CredentialTypeName?: string;
    VaultTargetFieldName: string;
    /** Optional execution cancellation and original-tab guard checked right before extraction & write. */
    ExecutionGuard?: BrowserExecutionGuard;
}

/**
 * Model-blind receipt returned after a secret is written to the MJ Credential Vault.
 * Never contains the plaintext secret value.
 */
export interface ModelBlindSecretVaultResult {
    Success: boolean;
    CredentialID?: string;
    VaultTargetFieldName: string;
    SecretByteLength: number;
    RedactedPreview: string;
    ModelBlindVerified: true;
    ErrorMessage?: string;
}

// ─── 6. White-Label Brand Stamping (`ExtensionBrandProfile`) & Multi-Browser ──

/**
 * Supported browser targets for MemberJunction Browser Extension builds:
 * - `'chrome'`: Google Chrome (Chromium MV3 `side_panel` + `service_worker` + `offscreen` + optional `debugger`)
 * - `'edge'`: Microsoft Edge (Chromium MV3 `side_panel` + `service_worker` + `offscreen` + optional `debugger`)
 * - `'firefox'`: Mozilla Firefox 128+ (WebExtensions MV3 `sidebar_action` + `background.scripts` + `browser_specific_settings.gecko`)
 * - `'safari'`: Apple Safari 17+ (WebExtensions MV3 `action.default_popup` + `service_worker` + `safari-extension-metadata.json`)
 */
export type BrowserTarget = 'chrome' | 'edge' | 'firefox' | 'safari';

/**
 * Supported OAuth/OIDC provider types for white-label extension sign-in.
 */
export type ExtensionOAuthProviderKind = 'msal' | 'auth0' | 'okta' | 'cognito' | 'custom-oidc';

/**
 * Browser Extension distribution flavor per Decision D3:
 * - `'public-cws'`: Least-privilege public Chrome Web Store / Edge Add-ons build (no localhost, no offscreen, no debugger, activeTab + optional_host_permissions).
 * - `'enterprise-mdm'`: Managed enterprise rollout preserving org allowlist host permissions and `managed-schema.json`.
 */
export type ExtensionDistributionFlavor = 'public-cws' | 'enterprise-mdm';

/**
 * Strongly typed OAuth 2.0 / OIDC PKCE provider configuration declared in {@link ExtensionBrandProfile.OAuthProviders}.
 */
export interface ExtensionOAuthProviderConfig {
    /** Provider type discriminator (`'msal' | 'auth0' | 'okta' | 'cognito' | 'custom-oidc'`). */
    Type: ExtensionOAuthProviderKind;
    /** Human-readable provider label displayed on the Sign-In button (e.g. `'Microsoft Entra ID'`, `'Okta SSO'`). */
    DisplayName?: string;
    /** Public OAuth 2.0 / OIDC Client ID for PKCE authorization code flow. */
    ClientId: string;
    /** OIDC Authority URL (e.g. `'https://login.microsoftonline.com/<tenant-id>'`). */
    Authority?: string;
    /** OAuth tenant domain (e.g. `'auth.example.com'`). */
    Domain?: string;
    /** Explicit OIDC Issuer URL if distinct from `Authority` or `Domain`. */
    Issuer?: string;
    /** Explicit authorization endpoint URL for custom OIDC providers. */
    AuthorizationEndpoint?: string;
    /** Explicit token endpoint URL for custom OIDC providers. */
    TokenEndpoint?: string;
    /** Requested OAuth scopes (defaults to `['openid', 'profile', 'email']`). */
    Scopes?: string[];
    /** Explicit redirect URI when {@link ExtensionBrandProfile.UseChromeIdentityRedirect} is `false`. */
    RedirectUri?: string;
}

/**
 * Declarative White-Label Brand Profile consumed by `@memberjunction/browser-extension-builder`
 * (`mj-ext-build`) — hydrated either from `MJ: Brand Kits` + `MJ: Applications.AgentSettings.BrowserExtension`
 * metadata rows via `BuildFromMetadata()` or from a brand profile object/file, and hydrated at runtime
 * by `RuntimeBrandKitHydrator`.
 */
export interface ExtensionBrandProfile {
    /** Unique brand slug (`'mj-copilot'`, `'acme-assist'`, `'northwind-portal'`). */
    BrandSlug: string;
    /** Store/package display name (max 45 chars). */
    BrandName: string;
    /** Short name for toolbar/launcher (max 12 chars). */
    ShortName: string;
    /** Chrome MV3 numeric manifest version string (1-4 dot-separated integers 0-65535, not all zero, e.g. `'6.3.0'`). */
    Version: string;
    /** Store/package description (max 132 chars). */
    Description: string;
    /** Assistant persona display name (e.g. `'MJ Agent'`, `'Acme Assist'`, `'Northwind'`). */
    AssistantDisplayName: string;
    /** Brandable label for the conversational agent tab in the Side Panel (defaults to `'Agent'`). */
    AgentTabLabel?: string;
    /** Optional header title rendered in the Side Panel chrome (defaults to `BrandName`). */
    SidePanelHeaderTitle?: string;
    /** White-label display name for the host web portal (e.g. `'MemberJunction Explorer'`, `'Association Central'`). */
    PortalDisplayName?: string;
    /** White-label display name for the backend platform (e.g. `'MemberJunction'`, `'Acme Cloud'`). */
    PlatformDisplayName?: string;
    /** Optional brand logo URL or relative extension asset path rendered in `.mj-brand-mark` with initials fallback. */
    HeaderLogoUrl?: string;
    /** Welcome tagline displayed in the Side Panel header. */
    Tagline: string;
    /** Default API GraphQL URL pre-populated in onboarding (e.g. `'https://api.example.com/graphql'`). */
    DefaultServerUrl?: string;
    /** Default host web portal URL opened when launching the portal from the Side Panel. */
    DefaultPortalUrl?: string;
    /** Default OAuth/OIDC provider key (`'msal' | 'auth0' | 'okta' | 'cognito' | 'custom-oidc'`). */
    DefaultAuthProvider?: ExtensionOAuthProviderKind;
    /** Strongly typed OAuth/OIDC PKCE provider configurations for white-label Sign-In. */
    OAuthProviders?: ExtensionOAuthProviderConfig[];
    /** When `true` (default in packaged extensions), uses `chrome.identity.getRedirectURL()` as the PKCE redirect URI. */
    UseChromeIdentityRedirect?: boolean;
    /** Public privacy policy URL required for Chrome Web Store / Edge Add-ons / AMO store listings. */
    PrivacyPolicyURL?: string;
    /** Public support and helpdesk URL published in store listings and Side Panel help links. */
    SupportURL?: string;
    /** Product homepage URL stamped into `manifest.json` (`homepage_url`) and store listings. */
    HomepageURL?: string;
    /** Minimum Chromium browser version stamped into `manifest.json` (`minimum_chrome_version`). */
    MinimumChromeVersion?: string;
    /** Default run privacy mode (`'Standard' | 'EphemeralPayload'`, defaulting to `'EphemeralPayload'`). */
    RunPrivacyMode?: ExtensionRunPrivacyMode;
    /** Optional keyboard shortcut for toggling the Side Panel (e.g. `'Ctrl+Shift+M'`). */
    KeyboardShortcut?: string;
    /** Optional Firefox Gecko add-on ID (e.g. `'mj-copilot@memberjunction.org'`). */
    FirefoxExtensionID?: string;
    /** Optional macOS/iOS Safari Web Extension bundle identifier (e.g. `'org.memberjunction.copilot.extension'`). */
    SafariBundleIdentifier?: string;
    /** Target browsers supported by this brand build (`['chrome', 'edge', 'firefox', 'safari']`). */
    SupportedBrowsers?: BrowserTarget[];
    /** Optional resolved `MJ: Brand Kits` ID when built from MJ metadata rows. */
    BrandKitID?: string;
    /** Optional Decision D3 distribution flavor (`'public-cws' | 'enterprise-mdm'`). */
    DistributionFlavor?: ExtensionDistributionFlavor;
    /** Default control backend for this brand (`'content-script'` recommended default). */
    DefaultControlBackend: BrowserControlBackendMode;
    /**
     * When `false`, `"debugger"` is omitted from `manifest.json` completely.
     * When `true`, `"debugger"` is placed in `optional_permissions` on Chromium targets so Mode 1 installs cleanly with zero banner.
     */
    IncludeDebuggerPermission: boolean;
    /** Whether Chromium `"offscreen"` permission is included (defaults to `false` under `public-cws` / `enterprise-mdm` D3 builds). */
    IncludeOffscreenPermission?: boolean;
    /** Host permissions placed in `manifest.json`. */
    HostPermissions: string[];
    /** Optional user-approved host permission patterns placed in `optional_host_permissions`. */
    OptionalHostPermissions?: string[];
    /** Origins allowed to connect via `externally_connectable` for zero-blip session handoff. */
    ExternallyConnectableMatches: string[];
    /** Default blocked domain patterns for `SensitivePageGuard`. */
    BlockedDomains: string[];
    /** Optional relative path to a single `.svg` or `.png` master icon rasterized via `@resvg/resvg-js`. */
    SourceIconSvgPath?: string;
    /**
     * Runtime allowlist of enabled context providers enforced by `ExtensionContextProviderRegistry`
     * and the Side Panel's Connected Apps drawer. Accepts canonical `ProviderKey` values
     * (e.g. `'linkedin-person'`, `'company-website-org'`, `'bizapps-sales'`, `'bizapps-events'`,
     * `'inbox-capture'`, `'coach-mark-playbooks'`), `OpenAppSlug` values (e.g. `'bizapps-common'`,
     * `'mj-inbox'`, `'mj-coach-marks'`), custom registered plugin keys, or shorthand aliases
     * (e.g. `'linkedin'`, `'hubspot'`, `'sales'`, `'events'`, `'inbox'`, `'guides'`).
     * When omitted or empty, all providers with `EnabledByDefault: true` are enabled.
     */
    EnabledContextProviders?: string[];
    /** `@memberjunction/theme-engine` brand seeds (`primary`, `accent`, `tertiary`, `neutralChroma`, `vibrancy`, `radius`, `fontFamily`). */
    ThemeSeeds: {
        primary: string;
        accent?: string;
        tertiary?: string;
        neutralChroma?: number;
        vibrancy?: number;
        radius?: number;
        depth?: number;
        fontFamily?: string;
        fontFamilyMono?: string;
    };
    /** Relative icon asset paths in the brand directory. */
    Icons: {
        Icon16: string;
        Icon32: string;
        Icon48: string;
        Icon128: string;
    };
    /** Optional starter prompt chips displayed in the Side Panel. */
    SuggestedPrompts?: string[];
}
