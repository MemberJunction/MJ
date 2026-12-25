/**
 * @fileoverview Four concrete reference {@link BaseExtensionContextProvider} implementations
 * shipped with `@memberjunction/browser-extension-core`:
 *
 * 1. {@link LinkedInPersonContextProvider} — LinkedIn `/in/*` -> `MJ_BizApps_Common: People` (Priority 10)
 * 2. {@link CompanyWebsiteOrgProvider} — Any company website -> `MJ_BizApps_Common: Organizations` (Priority 50)
 * 3. {@link CoachMarkPlaybookProvider} — Active portal/web walkthrough guides wired to
 *    {@link GuidedPlaybookRunner} & {@link CoachMarkOverlayRenderer}
 * 4. {@link InboxCaptureProvider} — Gmail, Outlook, and any-tab capture into Unified Inbox v3
 *    (`Only Me` / `Share With Team` mode with 10s Undo)
 *
 * @module @memberjunction/browser-extension-core
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type {
    BraidedEntityContextMatch,
    BrowserCoachMarkRequest,
    BrowserContextRuleSpec,
    BrowserEntityFacetSpec,
    BrowserPageStateSnapshot,
    BrowserPlaybookDefinition,
    IBrowserControlAdapter,
} from '../types/extension-types.js';
import { CoachMarkOverlayRenderer } from '../adapters/CoachMarkOverlayRenderer.js';
import { GuidedPlaybookRunner, type PlaybookStepConfirmationGate } from '../playbooks/GuidedPlaybookRunner.js';
import { ModelBlindSecretVaultPipe } from '../playbooks/ModelBlindSecretVaultPipe.js';
import { REFERENCE_BROWSER_PLAYBOOKS } from '../playbooks/ReferencePlaybooks.js';
import { MatchWildcardPattern } from '../security/SensitivePageGuard.js';
import type { BaseBrowserPageExtractor } from './BaseBrowserPageExtractor.js';
import {
    BaseExtensionContextProvider,
    type ExtensionActionExecutionContext,
    type ExtensionQuickAction,
} from './BaseExtensionContextProvider.js';
import { LinkedInPageExtractor, LoadLinkedInPageExtractor } from './LinkedInPageExtractor.js';
import { LoadStandardPageExtractor, StandardPageExtractor } from './StandardPageExtractor.js';

LoadLinkedInPageExtractor();
LoadStandardPageExtractor();

/**
 * LinkedIn person profile URL patterns matched by {@link LinkedInPersonContextProvider}
 * and excluded from {@link CompanyWebsiteOrgProvider}.
 */
export const LINKEDIN_PROFILE_URL_PATTERNS: readonly string[] = [
    '*://*.linkedin.com/in/*',
    '*://linkedin.com/in/*',
];

/**
 * Supported webmail host URL patterns handled by {@link InboxCaptureProvider}
 * and excluded from {@link CompanyWebsiteOrgProvider} so webmail pages never
 * falsely match the webmail vendor's organization record.
 */
export const WEBMAIL_HOST_URL_PATTERNS: readonly string[] = [
    '*://mail.google.com/*',
    '*://outlook.office.com/*',
    '*://outlook.live.com/*',
];

/**
 * Multi-tenant shared social, code, hosting, and cloud workspace hosts that must never
 * be treated as a single organization's website identity by {@link CompanyWebsiteOrgProvider}.
 */
export const MULTI_TENANT_SHARED_HOST_URL_PATTERNS: readonly string[] = [
    // LinkedIn (all paths: /in/*, /company/*, /feed*, /jobs/*, etc.)
    '*://*.linkedin.com/*',
    '*://linkedin.com/*',
    // Shared social & content publishing platforms
    '*://*.facebook.com/*',
    '*://facebook.com/*',
    '*://*.instagram.com/*',
    '*://instagram.com/*',
    '*://*.x.com/*',
    '*://x.com/*',
    '*://*.twitter.com/*',
    '*://twitter.com/*',
    '*://*.youtube.com/*',
    '*://youtube.com/*',
    '*://*.reddit.com/*',
    '*://reddit.com/*',
    '*://*.tiktok.com/*',
    '*://tiktok.com/*',
    '*://*.medium.com/*',
    '*://medium.com/*',
    '*://*.substack.com/*',
    '*://substack.com/*',
    // Shared code, developer, hosting, and multi-tenant SaaS hosts
    '*://*.github.com/*',
    '*://github.com/*',
    '*://*.github.io/*',
    '*://*.gitlab.com/*',
    '*://gitlab.com/*',
    '*://*.bitbucket.org/*',
    '*://bitbucket.org/*',
    '*://*.google.com/*',
    '*://google.com/*',
    '*://*.notion.so/*',
    '*://notion.so/*',
    '*://*.notion.site/*',
    '*://*.slack.com/*',
    '*://slack.com/*',
    '*://*.atlassian.net/*',
    '*://*.vercel.app/*',
    '*://*.netlify.app/*',
    '*://*.herokuapp.com/*',
    '*://*.pages.dev/*',
    '*://*.appspot.com/*',
    '*://*.azurewebsites.net/*',
    '*://*.cloudfront.net/*',
    '*://*.amazonaws.com/*',
    '*://*.wixsite.com/*',
    '*://*.wordpress.com/*',
    '*://*.blogspot.com/*',
    '*://*.squarespace.com/*',
    '*://*.myshopify.com/*',
];

/**
 * Visibility mode for Unified Inbox v3 captures (`'private'` = Only Me, `'shared'` = Share With Team).
 */
export type InboxCaptureVisibilityMode = 'private' | 'shared';

/**
 * Structured Unified Inbox v3 capture draft created by {@link InboxCaptureProvider}.
 */
export interface InboxCaptureDraft {
    /** Stable capture identifier. */
    CaptureID: string;
    /** Source channel label (`'Gmail' | 'Outlook' | 'Web'`). */
    Channel: 'Gmail' | 'Outlook' | 'Web';
    /** Source page URL. */
    SourceUrl: string;
    /** Page or email subject title. */
    Subject: string;
    /** Sender or site hostname display label. */
    SenderOrSite: string;
    /** Optional linked entity name (e.g. `'MJ_BizApps_Common: People'`). */
    LinkedEntityName: string | null;
    /** Optional linked record ID. */
    LinkedRecordID: string | null;
    /** Linked record display name. */
    LinkedRecordDisplayName: string | null;
    /** Privacy visibility (`'private'` = Only Me, `'shared'` = Share With Team). */
    VisibilityMode: InboxCaptureVisibilityMode;
    /** Human-readable visibility label (`'Only Me'` or `'Share With Team'`). */
    VisibilityLabel: 'Only Me' | 'Share With Team';
    /** Underlying Unified Inbox v3 capture payload strategy. */
    PayloadStrategy: 'PrivateLink' | 'SharedSnapshot';
    /** ISO-8601 timestamp when captured. */
    CapturedAtIso: string;
    /** ISO-8601 timestamp when the 10-second Undo window expires. */
    UndoExpiresAtIso: string;
    /** Undo window duration in milliseconds. */
    UndoWindowMs: number;
}

/**
 * Result returned by {@link InboxCaptureProvider.PersistSharedCapture} when a workspace
 * registers a custom team-shared persistence backend for `'shared'` (`Share With Team`) captures.
 */
export interface InboxSharedCapturePersistenceResult {
    Success: boolean;
    RecordID?: string | null;
    ErrorMessage?: string;
}

/**
 * Runtime context passed to {@link InboxCaptureProvider.PersistSharedCapture} and
 * {@link InboxCaptureProvider.FindExistingSharedCapture}.
 */
export interface InboxSharedCapturePersistenceContext {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

/**
 * Result returned by {@link InboxCaptureProvider.FindExistingSharedCapture} during
 * cross-panel crash recovery of a reclaimed `'shared'` capture.
 */
export interface InboxSharedCaptureLookupResult {
    Checked: boolean;
    ExistingRecordID: string | null;
    ErrorMessage?: string;
}

/**
 * Active undoable Unified Inbox v3 capture handle returned by {@link InboxCaptureProvider.CreateUndoableCapture}.
 */
export interface UndoableInboxCaptureHandle {
    /** The created capture draft. */
    Draft: InboxCaptureDraft;
    /** Cancels the capture if still within the 10-second undo window; returns `true` when undone. */
    Undo: () => boolean;
    /** Immediately finalizes a pending capture (e.g. before a second capture or panel teardown). */
    FlushNow: () => void;
    /** Returns `true` if the capture has already been undone. */
    IsUndone: () => boolean;
    /** Returns `true` if the capture has already been finalized. */
    IsFinalized: () => boolean;
    /** Returns `true` if the 10-second undo window is still open and not undone or finalized. */
    CanUndo: () => boolean;
    /** Clears any internal expiration timer cleanly without firing `OnFinalized`. */
    Dispose: () => void;
}

// ─── 1. LinkedInPersonContextProvider ────────────────────────────────────────

/**
 * Reference Provider #1: Resolves LinkedIn profile pages (`https://*.linkedin.com/in/*`)
 * to `MJ_BizApps_Common: People` (Priority 10) using {@link LinkedInPageExtractor}
 * and surfaces calm quick actions (`Log Note`, `Save`, `Attach`, `Full Record`).
 */
@RegisterClass(BaseExtensionContextProvider, 'LinkedInPersonContextProvider')
export class LinkedInPersonContextProvider extends BaseExtensionContextProvider {
    public readonly ProviderKey = 'linkedin-person';
    public readonly OpenAppSlug = 'bizapps-common';
    public readonly FriendlyName = 'Contacts & Organizations';
    public readonly FriendlyDescription = 'Auto-match people on LinkedIn and view their profile details';
    public readonly DisplayName = 'LinkedIn Person Context';
    public readonly Priority = 10;
    public override readonly IconClass = 'fa-solid fa-users';
    public override readonly DriverClassName = 'LinkedInPersonContextProvider';

    private readonly extractor = new LinkedInPageExtractor();

    public override GetContextRules(): BrowserContextRuleSpec[] {
        return [
            {
                Name: 'LinkedIn Person Profile -> MJ_BizApps_Common: People',
                UrlPattern: '*://*.linkedin.com/in/*',
                Signals: [
                    {
                        Source: 'FullUrl',
                        Normalize: 'StripTrailingSlash',
                    },
                ],
                TargetEntityName: 'MJ_BizApps_Common: People',
                LookupFilterTemplate: "DisplayName = '{{DisplayName}}'",
                PrimaryMatchConfidence: 'name-only',
                RequireUniquePrimaryMatch: true,
                RelatedLookup: {
                    EntityName: 'MJ_BizApps_Common: Contact Methods',
                    AnchorIdField: 'PersonID',
                    DisplayNameField: 'Person',
                    FilterTemplate:
                        "ContactType = 'LinkedIn' AND (" +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandle}}' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandle}}/%' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandle}}?%' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandle}}#%' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandleEncoded}}' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandleEncoded}}/%' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandleEncoded}}?%' OR " +
                        "LOWER(Value) LIKE '%/in/{{LinkedInHandleEncoded}}#%'" +
                        ')',
                    MaxRows: 25,
                    PreferOverPrimary: true,
                    ExactSignalMatch: {
                        Field: 'Value',
                        SignalKey: 'LinkedInHandle',
                        Normalizer: 'LinkedInHandle',
                    },
                },
                CustomExtractorClass: 'LinkedInPageExtractor',
                AllowCreateIfUnmatched: true,
                Priority: this.Priority,
            },
        ];
    }

    public override GetEntityFacets(): BrowserEntityFacetSpec[] {
        return [];
    }

    public override GetCustomExtractor(): BaseBrowserPageExtractor {
        return this.extractor;
    }

    public override GetQuickActions(context: {
        Snapshot: BrowserPageStateSnapshot;
        Match: BraidedEntityContextMatch | null;
    }): ExtensionQuickAction[] {
        const recordId = context.Match?.Anchor.RecordID;
        if (!recordId) {
            return [];
        }
        const entityName = context.Match?.Anchor.EntityName ?? 'MJ_BizApps_Common: People';

        return [
            {
                ActionKey: 'log-note',
                Label: 'Log Note',
                Icon: 'fa-solid fa-pen-to-square',
                Tone: 'Primary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    const targetId = execCtx.Match?.Anchor.RecordID ?? recordId;
                    const path = targetId
                        ? `/resource/record/${encodeURIComponent(entityName)}/${encodeURIComponent(targetId)}?action=log-note`
                        : `/resource/view/dynamic/${encodeURIComponent(entityName)}`;
                    await execCtx.OpenPortalUrl(path);
                },
            },
            {
                ActionKey: 'save',
                Label: 'Save',
                Icon: 'fa-solid fa-bookmark',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    await execCtx.OpenInboxCapture({
                        Mode: 'private',
                        EntityName: entityName,
                        RecordID: execCtx.Match?.Anchor.RecordID ?? recordId,
                    });
                },
            },
            {
                ActionKey: 'attach',
                Label: 'Attach',
                Icon: 'fa-solid fa-inbox',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    await execCtx.OpenInboxCapture({
                        Mode: 'private',
                        EntityName: entityName,
                        RecordID: execCtx.Match?.Anchor.RecordID ?? recordId,
                    });
                },
            },
            {
                ActionKey: 'full-record',
                Label: 'Full Record',
                Icon: 'fa-solid fa-arrow-up-right-from-square',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    const targetId = execCtx.Match?.Anchor.RecordID ?? recordId;
                    const targetPath = targetId
                        ? `/resource/record/${encodeURIComponent(entityName)}/${encodeURIComponent(targetId)}`
                        : `/resource/view/dynamic/${encodeURIComponent(entityName)}`;
                    await execCtx.OpenPortalUrl(targetPath);
                },
            },
        ];
    }
}

// ─── 2. CompanyWebsiteOrgProvider ────────────────────────────────────────────

/**
 * Reference Provider #2: Resolves company websites (all web domains) to
 * `MJ_BizApps_Common: Organizations` (Priority 50) via {@link StandardPageExtractor}
 * and braids Stage 2 facets (`Key Contacts`, `Subscriptions & Renewal Health`).
 */
@RegisterClass(BaseExtensionContextProvider, 'CompanyWebsiteOrgProvider')
export class CompanyWebsiteOrgProvider extends BaseExtensionContextProvider {
    public readonly ProviderKey = 'company-website-org';
    public readonly OpenAppSlug = 'bizapps-common';
    public readonly FriendlyName = 'Company Websites';
    public readonly FriendlyDescription = 'Match company websites to organizations, key contacts, and renewals';
    public readonly DisplayName = 'Company Website Organization Context';
    public readonly Priority = 50;
    public override readonly IconClass = 'fa-solid fa-building';
    public override readonly DriverClassName = 'CompanyWebsiteOrgProvider';

    private readonly extractor = new StandardPageExtractor();

    public override GetContextRules(): BrowserContextRuleSpec[] {
        return [
            {
                Name: 'Company Website -> MJ_BizApps_Common: Organizations',
                UrlPattern: '*://*/*',
                ExcludeUrlPatterns: [
                    ...MULTI_TENANT_SHARED_HOST_URL_PATTERNS,
                    ...WEBMAIL_HOST_URL_PATTERNS,
                ],
                Signals: [
                    {
                        Source: 'HostnameRoot',
                        Normalize: 'HostnameRoot',
                    },
                ],
                TargetEntityName: 'MJ_BizApps_Common: Organizations',
                LookupFilterTemplate: "WebsiteDomain = '{{HostnameRoot}}'",
                RequireUniquePrimaryMatch: true,
                FallbackLookupFilterTemplate:
                    "Website LIKE '%://{{HostnameRoot}}%' OR Website LIKE '%.{{HostnameRoot}}%' OR Website LIKE '{{HostnameRoot}}%'",
                FallbackExactSignalMatch: {
                    Field: 'Website',
                    SignalKey: 'HostnameRoot',
                    Normalizer: 'RegistrableDomain',
                },
                CustomExtractorClass: 'StandardPageExtractor',
                AllowCreateIfUnmatched: true,
                Priority: this.Priority,
            },
        ];
    }

    public override GetEntityFacets(): BrowserEntityFacetSpec[] {
        return [
            {
                AnchorEntityName: 'MJ_BizApps_Common: Organizations',
                FacetEntityName: 'MJ_BizApps_Common: People',
                ForeignKeyField: 'CurrentOrganizationID',
                OrderBy: 'DisplayName ASC',
                MaxRecords: 5,
                ProviderKey: this.ProviderKey,
                OpenAppSlug: this.OpenAppSlug,
                CardTemplate: {
                    HeaderTitle: 'Key Contacts',
                    Icon: 'fa-solid fa-address-book',
                    TitleField: 'DisplayName',
                    SubtitleField: 'Title',
                    BadgeField: 'PrimaryJobFunction',
                    SummaryFields: ['PrimaryEmail', 'PrimaryPhone'],
                },
            },
            {
                AnchorEntityName: 'MJ_BizApps_Common: Organizations',
                FacetEntityName: 'MJ_BizApps_Orders: Subscriptions',
                ForeignKeyField: 'HolderOrganizationID',
                OrderBy: 'StartDate DESC',
                MaxRecords: 3,
                ProviderKey: this.ProviderKey,
                OpenAppSlug: this.OpenAppSlug,
                CardTemplate: {
                    HeaderTitle: 'Subscriptions & Renewal Health',
                    Icon: 'fa-solid fa-heart-pulse',
                    TitleField: 'Product',
                    SubtitleField: 'EndDate',
                    SubtitleFormat: 'date',
                    BadgeField: 'Status',
                    SummaryFields: ['SubscriptionType', 'AutoRenew'],
                },
            },
        ];
    }

    public override GetCustomExtractor(): BaseBrowserPageExtractor {
        return this.extractor;
    }

    public override GetQuickActions(context: {
        Snapshot: BrowserPageStateSnapshot;
        Match: BraidedEntityContextMatch | null;
    }): ExtensionQuickAction[] {
        const recordId = context.Match?.Anchor.RecordID;
        if (!recordId) {
            return [];
        }
        const entityName = context.Match?.Anchor.EntityName ?? 'MJ_BizApps_Common: Organizations';

        return [
            {
                ActionKey: 'attach-org',
                Label: 'Attach',
                Icon: 'fa-solid fa-inbox',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    await execCtx.OpenInboxCapture({
                        Mode: 'private',
                        EntityName: entityName,
                        RecordID: execCtx.Match?.Anchor.RecordID ?? recordId,
                    });
                },
            },
            {
                ActionKey: 'full-org-record',
                Label: 'Full Record',
                Icon: 'fa-solid fa-arrow-up-right-from-square',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    const targetId = execCtx.Match?.Anchor.RecordID ?? recordId;
                    const path = targetId
                        ? `/resource/record/${encodeURIComponent(entityName)}/${encodeURIComponent(targetId)}`
                        : `/resource/view/dynamic/${encodeURIComponent(entityName)}`;
                    await execCtx.OpenPortalUrl(path);
                },
            },
        ];
    }
}

// ─── 3. CoachMarkPlaybookProvider ────────────────────────────────────────────

/**
 * Reference Provider #3: Wires active portal and web walkthrough guides to
 * {@link GuidedPlaybookRunner} and {@link CoachMarkOverlayRenderer}.
 */
@RegisterClass(BaseExtensionContextProvider, 'CoachMarkPlaybookProvider')
export class CoachMarkPlaybookProvider extends BaseExtensionContextProvider {
    public readonly ProviderKey = 'coach-mark-playbooks';
    public readonly OpenAppSlug = 'mj-coach-marks';
    public readonly FriendlyName = 'Interactive Guides';
    public readonly FriendlyDescription = 'Show step-by-step walkthroughs and highlights on portals';
    public readonly DisplayName = 'Coach-Mark Playbooks';
    public readonly Priority = 30;
    public override readonly IconClass = 'fa-solid fa-compass';
    public override readonly DriverClassName = 'CoachMarkPlaybookProvider';

    private readonly playbooks: BrowserPlaybookDefinition[] = [...REFERENCE_BROWSER_PLAYBOOKS];

    public override GetContextRules(): BrowserContextRuleSpec[] {
        return [];
    }

    public override GetUrlPatterns(): string[] {
        const patterns = new Set<string>(['*://*/*']);
        for (const pb of this.playbooks) {
            if (pb.StartUrl) {
                try {
                    const parsed = new URL(pb.StartUrl);
                    patterns.add(`*://${parsed.hostname}/*`);
                } catch {
                    // ignore malformed start URL
                }
            }
        }
        return Array.from(patterns);
    }

    public override GetPlaybooks(): BrowserPlaybookDefinition[] {
        return [...this.playbooks];
    }

    /**
     * Registers or replaces a guided walkthrough playbook managed by this provider.
     */
    public RegisterPlaybook(playbook: BrowserPlaybookDefinition): void {
        const existingIdx = this.playbooks.findIndex((p) => p.Id === playbook.Id);
        if (existingIdx >= 0) {
            this.playbooks[existingIdx] = playbook;
        } else {
            this.playbooks.push(playbook);
        }
    }

    /**
     * Returns only the playbooks that strictly match a given browser tab URL by
     * `StartUrl` host or step `ExpectedUrlPattern`. Returns an empty array when
     * no registered playbook matches the URL.
     */
    public GetMatchingPlaybooksForUrl(url: string): BrowserPlaybookDefinition[] {
        if (!url) {
            return [];
        }
        return this.playbooks.filter((pb) => this.doesPlaybookMatchUrl(pb, url));
    }

    /**
     * Returns playbooks matching a given browser tab URL (matching `StartUrl` host or step `ExpectedUrlPattern`),
     * falling back to the full registered guide catalog for the Guide tab when none strictly match.
     * Use {@link GetMatchingPlaybooksForUrl} when strict URL matching is required.
     */
    public GetPlaybooksForUrl(url: string): BrowserPlaybookDefinition[] {
        if (!url) {
            return [...this.playbooks];
        }
        const matched = this.GetMatchingPlaybooksForUrl(url);
        return matched.length > 0 ? matched : [...this.playbooks];
    }

    /**
     * Instantiates a {@link GuidedPlaybookRunner} preloaded with this provider's playbooks.
     */
    public CreateRunner(options: {
        Adapter: IBrowserControlAdapter;
        SecretVaultPipe?: ModelBlindSecretVaultPipe;
        ConfirmationGate?: PlaybookStepConfirmationGate;
        AutoApproveDomMutations?: boolean;
    }): GuidedPlaybookRunner {
        return new GuidedPlaybookRunner({
            Adapter: options.Adapter,
            SecretVaultPipe: options.SecretVaultPipe,
            Playbooks: this.GetPlaybooks(),
            ConfirmationGate: options.ConfirmationGate,
            AutoApproveDomMutations: options.AutoApproveDomMutations,
        });
    }

    /**
     * Builds a Shadow-DOM {@link BrowserCoachMarkRequest} for a given playbook step so callers
     * can render directly via {@link CoachMarkOverlayRenderer}.
     */
    public BuildCoachMarkRequest(
        playbook: BrowserPlaybookDefinition,
        stepIndex: number
    ): BrowserCoachMarkRequest | null {
        const step = playbook.Steps[stepIndex];
        if (!step) {
            return null;
        }
        return {
            HighlightId: `${playbook.Id}:${step.StepId}`,
            Selector: step.TargetSelector,
            Label: step.Instruction,
            StepBadge: `Step ${stepIndex + 1} of ${playbook.Steps.length}`,
            CalloutPosition: step.CalloutPosition ?? 'auto',
        };
    }

    /**
     * Creates a {@link CoachMarkOverlayRenderer} for highlighting walkthrough steps in an isolated Shadow DOM.
     */
    public CreateOverlayRenderer(doc?: Document): CoachMarkOverlayRenderer {
        return new CoachMarkOverlayRenderer({ Document: doc });
    }

    public override GetQuickActions(context: {
        Snapshot: BrowserPageStateSnapshot;
        Match: BraidedEntityContextMatch | null;
    }): ExtensionQuickAction[] {
        const candidates = this.GetMatchingPlaybooksForUrl(context.Snapshot.Url);
        const firstPlaybook = candidates[0];
        if (!firstPlaybook) {
            return [];
        }
        return [
            {
                ActionKey: `launch-playbook-${firstPlaybook.Id}`,
                Label: 'Start Guide',
                Icon: 'fa-solid fa-compass',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    await execCtx.LaunchPlaybook(firstPlaybook.Id, 0);
                },
            },
        ];
    }

    private doesPlaybookMatchUrl(playbook: BrowserPlaybookDefinition, url: string): boolean {
        if (playbook.StartUrl) {
            try {
                const startHost = new URL(playbook.StartUrl).hostname.toLowerCase();
                const currentHost = new URL(url).hostname.toLowerCase();
                if (startHost && startHost === currentHost) {
                    return true;
                }
            } catch {
                // fall through to pattern checks
            }
        }
        return playbook.Steps.some(
            (s) => Boolean(s.ExpectedUrlPattern) && MatchWildcardPattern(s.ExpectedUrlPattern!, url)
        );
    }
}

// ─── 4. InboxCaptureProvider ─────────────────────────────────────────────────

/**
 * Reference Provider #4: Wires Gmail, Outlook, and any-tab capture into Unified Inbox v3
 * with `Only Me` (`'private'`) and `Share With Team` (`'shared'`) modes and a 10-second Undo window.
 */
@RegisterClass(BaseExtensionContextProvider, 'InboxCaptureProvider')
export class InboxCaptureProvider extends BaseExtensionContextProvider {
    /** 10-second Unified Inbox v3 undo hold window before finalization. */
    public static readonly DEFAULT_UNDO_WINDOW_MS = 10_000;

    public readonly ProviderKey = 'inbox-capture';
    public readonly OpenAppSlug = 'mj-inbox';
    public readonly FriendlyName = 'Unified Inbox';
    public readonly FriendlyDescription = 'Save emails and pages directly to records and your inbox';
    public readonly DisplayName = 'Unified Inbox Capture';
    public readonly Priority = 20;
    public override readonly IconClass = 'fa-solid fa-envelope';
    public override readonly DriverClassName = 'InboxCaptureProvider';
    /**
     * Capability flag indicating whether shared team Inbox capture persistence is enabled
     * on the connected workspace. Defaults to `false`. Team sharing fails closed unless
     * BOTH `TeamSharingEnabled === true` AND {@link PersistSharedCapture} is configured.
     */
    public TeamSharingEnabled = false;

    /**
     * Team persistence hook invoked by the Side Panel when committing a `'shared'`
     * (`Share With Team`) capture while {@link TeamSharingEnabled} is `true`.
     *
     * **Fail-closed contract:** Team sharing is available ONLY when `TeamSharingEnabled` is `true`
     * AND `PersistSharedCapture` is a function; shared captures NEVER fall back to per-user
     * `MJ: User Notifications`.
     *
     * **Idempotency contract:** Implementations MUST be idempotent on `draft.CaptureID` (or pair
     * with {@link FindExistingSharedCapture}) because cross-panel crash recovery can re-invoke
     * persistence for a reclaimed capture if the prior panel tore down after remote persistence
     * succeeded but before the local committed tombstone was written.
     */
    public PersistSharedCapture?: (
        draft: InboxCaptureDraft,
        context: InboxSharedCapturePersistenceContext
    ) => Promise<InboxSharedCapturePersistenceResult>;

    /**
     * Optional lookup hook invoked during cross-panel crash recovery of a reclaimed `'shared'`
     * capture to verify whether `captureId` was already persisted to the team backend before
     * re-invoking {@link PersistSharedCapture}. When omitted, recovery skips querying
     * `MJ: User Notifications` and relies on {@link PersistSharedCapture} being idempotent on
     * `draft.CaptureID`.
     */
    public FindExistingSharedCapture?: (
        captureId: string,
        context: InboxSharedCapturePersistenceContext
    ) => Promise<InboxSharedCaptureLookupResult>;

    /**
     * Returns `true` only when team sharing is explicitly enabled (`TeamSharingEnabled === true`)
     * AND a {@link PersistSharedCapture} hook is configured. Fails closed so shared captures can
     * never silently write to a single user's private notifications.
     */
    public get IsTeamSharingAvailable(): boolean {
        return Boolean(this.TeamSharingEnabled && typeof this.PersistSharedCapture === 'function');
    }

    private captureCounter = 0;

    public override GetContextRules(): BrowserContextRuleSpec[] {
        return [];
    }

    public override GetUrlPatterns(): string[] {
        return [...WEBMAIL_HOST_URL_PATTERNS, '*://*/*'];
    }

    /**
     * Detects whether a URL belongs to a supported webmail client (`'Gmail'` | `'Outlook'`) or `'Web'`.
     */
    public DetectChannel(url: string): 'Gmail' | 'Outlook' | 'Web' {
        const lower = (url || '').toLowerCase();
        if (lower.includes('mail.google.com')) {
            return 'Gmail';
        }
        if (lower.includes('outlook.office.com') || lower.includes('outlook.live.com')) {
            return 'Outlook';
        }
        return 'Web';
    }

    /**
     * Builds a strongly-typed Unified Inbox v3 capture draft from the active tab snapshot and match.
     */
    public CreateCaptureDraft(options: {
        Snapshot: BrowserPageStateSnapshot;
        Mode: InboxCaptureVisibilityMode;
        Match?: BraidedEntityContextMatch | null;
        SubjectOverride?: string;
        UndoWindowMs?: number;
        NowMs?: number;
    }): InboxCaptureDraft {
        const nowMs = options.NowMs ?? Date.now();
        const undoWindowMs = options.UndoWindowMs ?? InboxCaptureProvider.DEFAULT_UNDO_WINDOW_MS;
        const channel = this.DetectChannel(options.Snapshot.Url);
        const isShared = options.Mode === 'shared';
        this.captureCounter += 1;

        const subject =
            options.SubjectOverride?.trim() ||
            options.Snapshot.Title?.trim() ||
            options.Snapshot.Hostname ||
            'Captured Page';

        return {
            CaptureID: `inbox-cap-${nowMs}-${this.captureCounter}`,
            Channel: channel,
            SourceUrl: options.Snapshot.Url,
            Subject: subject,
            SenderOrSite: options.Match?.Anchor.RecordDisplayName || options.Snapshot.Hostname || 'Web',
            LinkedEntityName: options.Match?.Anchor.EntityName ?? null,
            LinkedRecordID: options.Match?.Anchor.RecordID ?? null,
            LinkedRecordDisplayName: options.Match?.Anchor.RecordDisplayName ?? null,
            VisibilityMode: options.Mode,
            VisibilityLabel: isShared ? 'Share With Team' : 'Only Me',
            PayloadStrategy: isShared ? 'SharedSnapshot' : 'PrivateLink',
            CapturedAtIso: new Date(nowMs).toISOString(),
            UndoExpiresAtIso: new Date(nowMs + undoWindowMs).toISOString(),
            UndoWindowMs: undoWindowMs,
        };
    }

    /**
     * Creates an undoable Unified Inbox v3 capture handle enforcing the 10-second Undo hold window.
     */
    public CreateUndoableCapture(
        draft: InboxCaptureDraft,
        callbacks?: {
            OnUndo?: (draft: InboxCaptureDraft) => void;
            OnFinalized?: (draft: InboxCaptureDraft) => void;
        }
    ): UndoableInboxCaptureHandle {
        const expiresAtMs = Date.parse(draft.UndoExpiresAtIso);
        let undone = false;
        let finalized = false;

        const remainingMs = Math.max(0, expiresAtMs - Date.now());
        const timer: ReturnType<typeof setTimeout> | null =
            callbacks?.OnFinalized
                ? setTimeout(() => {
                      if (!undone && !finalized) {
                          finalized = true;
                          callbacks.OnFinalized?.(draft);
                      }
                  }, remainingMs)
                : null;

        const clearPendingTimer = (): void => {
            if (timer !== null) {
                clearTimeout(timer);
            }
        };

        const finalizeOnce = (): void => {
            if (undone || finalized) {
                return;
            }
            finalized = true;
            clearPendingTimer();
            callbacks?.OnFinalized?.(draft);
        };

        return {
            Draft: draft,
            Undo: (): boolean => {
                if (undone || finalized || Date.now() > expiresAtMs) {
                    return false;
                }
                undone = true;
                clearPendingTimer();
                callbacks?.OnUndo?.(draft);
                return true;
            },
            FlushNow: (): void => {
                finalizeOnce();
            },
            IsUndone: (): boolean => undone,
            IsFinalized: (): boolean => finalized,
            CanUndo: (): boolean => !undone && !finalized && Date.now() <= expiresAtMs,
            Dispose: (): void => {
                clearPendingTimer();
            },
        };
    }

    public override GetQuickActions(context: {
        Snapshot: BrowserPageStateSnapshot;
        Match: BraidedEntityContextMatch | null;
    }): ExtensionQuickAction[] {
        const entityName = context.Match?.Anchor.EntityName;
        const recordId = context.Match?.Anchor.RecordID;

        const actions: ExtensionQuickAction[] = [
            {
                ActionKey: 'inbox-save-private',
                Label: 'Save to Inbox (Only Me)',
                Icon: 'fa-solid fa-lock',
                Tone: 'Primary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    await execCtx.OpenInboxCapture({
                        Mode: 'private',
                        EntityName: execCtx.Match?.Anchor.EntityName ?? entityName,
                        RecordID: execCtx.Match?.Anchor.RecordID ?? recordId,
                    });
                },
            },
        ];

        if (this.IsTeamSharingAvailable) {
            actions.push({
                ActionKey: 'inbox-share-team',
                Label: 'Share With Team',
                Icon: 'fa-solid fa-users',
                Tone: 'Secondary',
                Execute: async (execCtx: ExtensionActionExecutionContext) => {
                    await execCtx.OpenInboxCapture({
                        Mode: 'shared',
                        EntityName: execCtx.Match?.Anchor.EntityName ?? entityName,
                        RecordID: execCtx.Match?.Anchor.RecordID ?? recordId,
                    });
                },
            });
        }

        return actions;
    }
}

// ─── 5. SalesDealsFacetProvider & 6. EventsRegistrationsFacetProvider ──────────

/**
 * Stage 2 Facet Provider: Braids open CRM Deals onto matched People and Organizations records.
 */
@RegisterClass(BaseExtensionContextProvider, 'SalesDealsFacetProvider')
export class SalesDealsFacetProvider extends BaseExtensionContextProvider {
    public readonly ProviderKey = 'bizapps-sales';
    public readonly OpenAppSlug = 'bizapps-sales';
    public readonly FriendlyName = 'Sales & Deals';
    public readonly FriendlyDescription = 'Show active deals, values, and close dates';
    public readonly DisplayName = 'Sales & Deals Facets';
    public readonly Priority = 40;
    public override readonly IconClass = 'fa-solid fa-briefcase';
    public override readonly DriverClassName = 'SalesDealsFacetProvider';

    public override GetContextRules(): BrowserContextRuleSpec[] {
        return [];
    }

    public override GetEntityFacets(): BrowserEntityFacetSpec[] {
        return [
            {
                AnchorEntityName: 'MJ_BizApps_Common: People',
                FacetEntityName: 'MJ_BizApps_Sales: Deals',
                // MJ_BizApps_Sales: Sales Contacts shares its primary key 1:1 with MJ_BizApps_Common: People (vwPeople.ID)
                ForeignKeyField: 'PrimaryContactID',
                ExtraFilter: 'ClosedAt IS NULL',
                OrderBy: 'ExpectedCloseDate ASC',
                MaxRecords: 5,
                ProviderKey: this.ProviderKey,
                OpenAppSlug: this.OpenAppSlug,
                CardTemplate: {
                    HeaderTitle: 'Deals',
                    Icon: 'fa-solid fa-handshake',
                    TitleField: 'Name',
                    SubtitleField: 'PipelineStage',
                    BadgeField: 'Amount',
                    BadgeFormat: 'currency',
                    SummaryFields: ['ExpectedCloseDate', 'DealStatusType'],
                    SummaryFieldFormats: { ExpectedCloseDate: 'date' },
                },
            },
            {
                AnchorEntityName: 'MJ_BizApps_Common: Organizations',
                FacetEntityName: 'MJ_BizApps_Sales: Deals',
                // MJ_BizApps_Sales: Sales Accounts shares its primary key 1:1 with MJ_BizApps_Common: Organizations (vwOrganizations.ID)
                ForeignKeyField: 'AccountID',
                ExtraFilter: 'ClosedAt IS NULL',
                OrderBy: 'ExpectedCloseDate ASC',
                MaxRecords: 5,
                ProviderKey: this.ProviderKey,
                OpenAppSlug: this.OpenAppSlug,
                CardTemplate: {
                    HeaderTitle: 'Deals',
                    Icon: 'fa-solid fa-handshake',
                    TitleField: 'Name',
                    SubtitleField: 'PipelineStage',
                    BadgeField: 'Amount',
                    BadgeFormat: 'currency',
                    SummaryFields: ['ExpectedCloseDate', 'DealStatusType'],
                    SummaryFieldFormats: { ExpectedCloseDate: 'date' },
                },
            },
        ];
    }
}

const ISO_DATE_ONLY_PATTERN = /^(\d{4}-\d{2}-\d{2})$/;
const ISO_MIDNIGHT_UTC_PATTERN = /^(\d{4}-\d{2}-\d{2})[T ]00:00:00(?:\.0+)?(?:Z|\+00:?00)$/i;

type ParsedEventServiceBoundary =
    | { Kind: 'calendar-date'; IsoDate: string }
    | { Kind: 'instant'; EpochMs: number };

function isValidIsoCalendarDate(isoDate: string): boolean {
    const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === isoDate;
}

/**
 * Extracts either a timezone-free calendar date (`YYYY-MM-DD`) or an exact epoch instant
 * from an Event Order Line boundary field. SQL `DATE` columns arrive as date-only ISO
 * strings (`YYYY-MM-DD`), midnight-UTC ISO strings (`YYYY-MM-DDT00:00:00.000Z`), or
 * midnight-UTC `Date` instances and are compared against the user's local calendar day
 * so same-day events remain upcoming through local evening hours in all time zones.
 */
function parseEventServiceBoundary(raw: unknown): ParsedEventServiceBoundary | null {
    if (raw instanceof Date) {
        const ms = raw.getTime();
        if (!Number.isFinite(ms)) {
            return null;
        }
        const isMidnightUtc =
            raw.getUTCHours() === 0 &&
            raw.getUTCMinutes() === 0 &&
            raw.getUTCSeconds() === 0 &&
            raw.getUTCMilliseconds() === 0;
        if (isMidnightUtc) {
            const year = String(raw.getUTCFullYear()).padStart(4, '0');
            const month = String(raw.getUTCMonth() + 1).padStart(2, '0');
            const day = String(raw.getUTCDate()).padStart(2, '0');
            return { Kind: 'calendar-date', IsoDate: `${year}-${month}-${day}` };
        }
        return { Kind: 'instant', EpochMs: ms };
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        return { Kind: 'instant', EpochMs: raw };
    }
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    const dateOnlyMatch = ISO_DATE_ONLY_PATTERN.exec(trimmed);
    if (dateOnlyMatch && isValidIsoCalendarDate(dateOnlyMatch[1])) {
        return { Kind: 'calendar-date', IsoDate: dateOnlyMatch[1] };
    }
    const midnightMatch = ISO_MIDNIGHT_UTC_PATTERN.exec(trimmed);
    if (midnightMatch && isValidIsoCalendarDate(midnightMatch[1])) {
        return { Kind: 'calendar-date', IsoDate: midnightMatch[1] };
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? { Kind: 'instant', EpochMs: ms } : null;
}

function formatLocalCalendarDate(nowMs: number, timeZone?: string): string | null {
    if (!Number.isFinite(nowMs)) {
        return null;
    }
    const date = new Date(nowMs);
    if (timeZone) {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
        }).formatToParts(date);
        const year = parts.find((p) => p.type === 'year')?.value;
        const month = parts.find((p) => p.type === 'month')?.value;
        const day = parts.find((p) => p.type === 'day')?.value;
        if (year && month && day) {
            return `${year}-${month}-${day}`;
        }
        return null;
    }
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function isEventServiceBoundaryUpcoming(
    boundary: ParsedEventServiceBoundary,
    nowMs: number,
    timeZone?: string
): boolean {
    if (boundary.Kind === 'calendar-date') {
        const localTodayIso = formatLocalCalendarDate(nowMs, timeZone);
        return localTodayIso !== null && boundary.IsoDate >= localTodayIso;
    }
    return boundary.EpochMs >= nowMs;
}

/**
 * Returns `true` when an `MJ_BizApps_Orders: Event Order Lines` row represents an event
 * whose service period has not yet ended (`ServicePeriodEnd`, or `ServicePeriodStart` when
 * `ServicePeriodEnd` is absent). Date-only and midnight-UTC values are compared against
 * the user's local calendar date (or explicit IANA `timeZone`) so same-day events stay
 * visible throughout the event day in every time zone.
 */
export function IsUpcomingEventOrderLineRow(
    row: Record<string, unknown>,
    nowMs: number = Date.now(),
    timeZone?: string
): boolean {
    const endBoundary = parseEventServiceBoundary(row['ServicePeriodEnd']);
    if (endBoundary !== null) {
        return isEventServiceBoundaryUpcoming(endBoundary, nowMs, timeZone);
    }
    const startBoundary = parseEventServiceBoundary(row['ServicePeriodStart']);
    if (startBoundary !== null) {
        return isEventServiceBoundaryUpcoming(startBoundary, nowMs, timeZone);
    }
    return false;
}

/**
 * Stage 2 Facet Provider: Braids upcoming Event Order Lines and badge statuses onto matched People.
 */
@RegisterClass(BaseExtensionContextProvider, 'EventsRegistrationsFacetProvider')
export class EventsRegistrationsFacetProvider extends BaseExtensionContextProvider {
    public readonly ProviderKey = 'bizapps-events';
    public readonly OpenAppSlug = 'bizapps-events';
    public readonly FriendlyName = 'Events & Badges';
    public readonly FriendlyDescription = 'Show event registrations, badges, and sessions';
    public readonly DisplayName = 'Events & Registrations Facets';
    public readonly Priority = 45;
    public override readonly IconClass = 'fa-solid fa-calendar-check';
    public override readonly DriverClassName = 'EventsRegistrationsFacetProvider';

    public override GetContextRules(): BrowserContextRuleSpec[] {
        return [];
    }

    public override GetEntityFacets(): BrowserEntityFacetSpec[] {
        return [
            {
                AnchorEntityName: 'MJ_BizApps_Common: People',
                FacetEntityName: 'MJ_BizApps_Orders: Event Order Lines',
                ForeignKeyField: 'PersonID',
                // Widen SQL date cutoff by 1 day so UTC-hosted databases never drop same-day
                // local events for users in western time zones; RowFilter makes the exact local decision.
                ExtraFilter:
                    '(ServicePeriodEnd >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE) OR (ServicePeriodEnd IS NULL AND ServicePeriodStart >= CAST(DATEADD(day, -1, CURRENT_TIMESTAMP) AS DATE)))',
                RowFilter: (row: Record<string, unknown>) => IsUpcomingEventOrderLineRow(row),
                TitleLookup: {
                    EntityName: 'MJ_BizApps_Orders: Event Products',
                    RowForeignKeyField: 'ProductID',
                    LookupKeyField: 'ID',
                    LookupTitleField: 'Name',
                },
                OrderBy: 'ServicePeriodStart ASC',
                MaxRecords: 5,
                ProviderKey: this.ProviderKey,
                OpenAppSlug: this.OpenAppSlug,
                CardTemplate: {
                    HeaderTitle: 'Upcoming Events',
                    Icon: 'fa-solid fa-calendar-check',
                    FallbackTitle: 'Event registration',
                    SubtitleField: 'TicketTier',
                    BadgeField: 'AttendanceStatus',
                    SummaryFields: ['ServicePeriodStart', 'BadgeName'],
                    SummaryFieldFormats: { ServicePeriodStart: 'date' },
                },
            },
        ];
    }
}

/**
 * Prevents tree-shaking of all built-in reference {@link BaseExtensionContextProvider}
 * `@RegisterClass` registrations.
 */
export function LoadReferenceExtensionContextProviders(): void {
    // Static references ensure ClassFactory registration decorators execute when bundled
    void LinkedInPersonContextProvider;
    void CompanyWebsiteOrgProvider;
    void CoachMarkPlaybookProvider;
    void InboxCaptureProvider;
    void SalesDealsFacetProvider;
    void EventsRegistrationsFacetProvider;
}
