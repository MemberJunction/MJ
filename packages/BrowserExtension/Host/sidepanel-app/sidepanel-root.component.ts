/**
 * @fileoverview Standalone Angular 21 Root Component for the MemberJunction Browser Extension
 * Side Panel (`<mj-extension-sidepanel-app>`).
 *
 * Architecture:
 * - Runs natively inside `chrome-extension://<id>/sidepanel.html` (zero `<iframe>`, zero `MJExplorer` shell).
 * - Connects directly to `MJAPI` via `SetupGraphQLClient` (`@memberjunction/graphql-dataprovider`).
 * - Mounts `@memberjunction/ng-conversations` (`<mj-conversation-chat-area [overlayMode]="true">`)
 *   for standard MemberJunction agent chat, markdown, artifacts, `@` mentions, `/` skills, and realtime voice.
 * - Mounts `@memberjunction/ng-browser-extension` (`<mj-extension-playbook-stepper>`) for guided actions.
 * - Executes live 2-stage `RunViews` context braiding against real business entities only (zero mock data)
 *   and isolates DOM inspection to `frameId: 0` (blocking third-party ad/tracker iframes).
 */

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  NgZone,
  OnDestroy,
  OnInit,
  inject,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EscapeSQLString, GroupByUUID, IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
  CompositeKey,
  type EntityInfo,
  RunView,
  SetProvider,
  UserInfo,
} from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ConversationEngine,
  MJConversationEntity,
  MJCredentialEntity,
  MJCredentialTypeEntity,
  MJEnvironmentEntityExtended,
  MJUserFavoriteEntity,
  MJUserNotificationEntity,
  MJUserSettingEntity,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  BuildAppContextSnapshot,
  ParseAgentSettings,
  type AppContextSnapshot,
  type ClientToolMetadata,
  type RealtimeChannelExposure,
} from '@memberjunction/ai-core-plus';
import type { InteractiveElement } from '@memberjunction/computer-use/browser-probe';
import {
  GraphQLDataProvider,
  GraphQLProviderConfigData,
  SetupGraphQLClient,
} from '@memberjunction/graphql-dataprovider';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import {
  ConversationChatAreaComponent,
  ConversationsModule,
  RealtimeSessionService,
} from '@memberjunction/ng-conversations';
import {
  MJExtensionPlaybookStepperComponent,
  PlaybookStepExecuteEvent,
} from '@memberjunction/ng-browser-extension';
import {
  BaseExtensionContextProvider,
  type BraidedEntityContextMatch,
  type BrowserAnchorMatchConfidence,
  BrowserContextEngine,
  type BrowserContextRuleSpec,
  type BrowserContextSignalSpec,
  BrowserControlBackendMode,
  type BrowserEntityPrimaryKeyPair,
  type BrowserExecutionGuard,
  BrowserPageStateSnapshot,
  BrowserPlaybookDefinition,
  BuildProviderQuickActionCompositeKey,
  ChromeDebuggerBrowserAdapter,
  CoachMarkPlaybookProvider,
  ControlModeCascade,
  DomainPolicyPreferencesStore,
  EnterpriseManagedPolicy,
  type ExtensionActionExecutionContext,
  ExtensionBrandProfile,
  ExtensionBrowserAdapter,
  ExtensionContextProviderRegistry,
  ExtensionOAuthProviderConfig,
  ExtensionOAuthProviderKind,
  type ExtensionQuickAction,
  ExtensionRunPrivacyMode,
  FormatBrowserFacetFieldValue,
  GuidedPlaybookRunner,
  type IBrowserControlAdapter,
  type IChromeDebuggerTransport,
  type IContentScriptDomBridge,
  type IMJCredentialVaultWriter,
  InboxCaptureProvider,
  type InboxCaptureDraft,
  type InboxCaptureVisibilityMode,
  IsAllowedNavigationUrlScheme,
  IsEntityNotFoundInMetadataError,
  LoadReferenceExtensionContextProviders,
  LocalBrowserChannel,
  MatchesBrowserContextRuleUrl,
  MatchesExternallyConnectable,
  MatchWildcardPattern,
  ModelBlindSecretVaultPipe,
  MULTI_TENANT_SHARED_HOST_URL_PATTERNS,
  type PreActSupervisorContext,
  type PreActSupervisorHook,
  ResolveContextProviderAllowlistKeys,
  ResolveRecordKeyFromRow,
  RuntimeBrandKitHydrator,
  type RuntimeLoginScreenLogos,
  SensitivePageGuard,
  SupportPermissionLadder,
  SupportPermissionLevel,
  type UndoableInboxCaptureHandle,
  WEBMAIL_HOST_URL_PATTERNS,
} from '@memberjunction/browser-extension-core';
import type {
  ChromeExtensionNamespace,
  ChromeStorageAreaApi,
  ChromeStorageItems,
  ChromeWindowCreateResult,
  PersistedHandoffSession,
  PersistedInboxCaptureResolution,
  PersistedPendingInboxCapture,
  SidePanelWindowGlobals,
} from './chrome-extension-ambient';
import type {
  ConnectedAppProviderItem,
  ContextualQuickActionItem,
  DiscoveredAuthProviderCatalogEntry,
  InteractiveElementRoleFilter,
  LiveBraidedFacetGroup,
  LivePageContextDossier,
  LocalDevAuthUser,
  MjHostSessionExtractResult,
  PersistedAuthSession,
  SidePanelColorTheme,
  SidePanelInboxCaptureItem,
  SidePanelRecentNote,
  SyncedConversationMessage,
} from './chrome-extension-types';

let pendingInboxInProcessLockChain: Promise<void> = Promise.resolve();

/**
 * Serializes read-modify-write claim operations on shared `chrome.storage.session`
 * pending inbox captures using `navigator.locks` when available (cross-window mutual exclusion)
 * and an in-process promise queue fallback for single-process environments.
 */
async function withPendingInboxCaptureLock<T>(operation: () => Promise<T>): Promise<T> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const nativeLocks = nav && 'locks' in nav ? nav.locks : undefined;
  if (nativeLocks && typeof nativeLocks.request === 'function') {
    return nativeLocks.request('mj_ext_pending_inbox_captures_lock', async () => operation());
  }
  let release!: () => void;
  const prev = pendingInboxInProcessLockChain;
  pendingInboxInProcessLockChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await operation();
  } finally {
    release();
  }
}

type SidePanelTabId = 'overview' | 'chat' | 'inbox' | 'guide';
type SidePanelTabInput = SidePanelTabId | 'context' | 'playbooks';

type PendingInboxClaimResult =
  | { Status: 'claimed'; ReclaimedFromOtherPanel: boolean }
  | { Status: 'already-claimed'; ClaimedAtIso: string }
  | { Status: 'resolved'; Resolution: 'undone' | 'committed' | 'failed' }
  | { Status: 'not-found' }
  | { Status: 'no-storage' };

LoadReferenceExtensionContextProviders();

/** Name of the canonical `MJ: Templates` record holding active Side Panel instructions. */
export const BROWSER_EXTENSION_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE_NAME =
  'Browser Extension - Side Panel Active Instructions';

/** Name of the canonical `MJ: Templates` record holding suppressed Side Panel instructions. */
export const BROWSER_EXTENSION_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE_NAME =
  'Browser Extension - Side Panel Suppressed Instructions';

/**
 * Built-in fallback matching
 * `metadata/templates/templates/browser-extension-sidepanel-active-instructions.template.md`
 * byte-for-byte for offline initialization and unit tests.
 */
export const FALLBACK_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE =
  'You are {{ assistantDisplayName }}, operating inside the {{ brandName }} Side Panel alongside the user\'s active web browser tab. ' +
  'Use ActiveBrowserTab, ExtractedPageSignals, TopGroundedElements, and {{ matchedRecordContextKey }} below directly without asking the user what URL or page they are looking at. ' +
  'Use Browser Extension client tools (GetActiveTabPageState, HighlightElementOnPage, ClearPageHighlights, ClickElementOnPage, FillInputOnPage) to inspect fresh DOM state, spotlight elements with Shadow-DOM Coach-Marks, click elements, or fill inputs; confirm with the user before destructive clicks or form submissions.';

/**
 * Built-in fallback matching
 * `metadata/templates/templates/browser-extension-sidepanel-suppressed-instructions.template.md`
 * byte-for-byte for offline initialization and unit tests.
 */
export const FALLBACK_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE =
  'You are {{ assistantDisplayName }}, operating inside the {{ brandName }} Side Panel. {{ reasonSentence }}';

/** Optional server-resolved template overrides for Side Panel base agent instructions. */
export interface SidePanelInstructionTemplateOverrides {
  ActiveTemplate?: string | null;
  SuppressedTemplate?: string | null;
}

/** Inputs substituted into the Side Panel base instruction template. */
export interface SidePanelBaseInstructionParams {
  PerceptionSuppressed: boolean;
  AssistantDisplayName: string;
  BrandName: string;
  MatchedRecordContextKey: string;
  DisabledByPolicy: boolean;
  DynamicInstructions?: readonly string[];
}

function renderSimpleMustache(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => values[key] ?? '');
}

/**
 * Renders the Side Panel base agent instructions using optional server-loaded `MJ: Templates`
 * overrides, falling back to the parity-tested built-in templates when absent or blank.
 */
export function RenderSidePanelBasePromptInstructions(
  params: SidePanelBaseInstructionParams,
  overrides?: SidePanelInstructionTemplateOverrides
): string {
  const dynamicParts = params.DynamicInstructions ?? [];
  if (params.PerceptionSuppressed) {
    const trimmed = overrides?.SuppressedTemplate?.trim();
    const template = trimmed && trimmed.length > 0 ? trimmed : FALLBACK_SIDEPANEL_SUPPRESSED_INSTRUCTIONS_TEMPLATE;
    const reasonSentence = params.DisabledByPolicy
      ? 'Browser tab perception and tools are currently disabled by Support Permission policy.'
      : 'Browser tab perception and tools are currently paused by the user (Exposure: none).';
    const rendered = renderSimpleMustache(template, {
      assistantDisplayName: params.AssistantDisplayName,
      brandName: params.BrandName,
      reasonSentence,
    });
    return [rendered, ...dynamicParts].join(' ');
  }

  const trimmed = overrides?.ActiveTemplate?.trim();
  const template = trimmed && trimmed.length > 0 ? trimmed : FALLBACK_SIDEPANEL_ACTIVE_INSTRUCTIONS_TEMPLATE;
  const rendered = renderSimpleMustache(template, {
    assistantDisplayName: params.AssistantDisplayName,
    brandName: params.BrandName,
    matchedRecordContextKey: params.MatchedRecordContextKey,
  });
  return [rendered, ...dynamicParts].join(' ');
}

interface PendingOAuthPkceFlow {
  provider: ExtensionOAuthProviderKind;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  tokenEndpoint: string;
  state: string;
  windowId: number | null;
  tabId: number | null;
  signOutEpoch: number;
}

interface DynamicContextRuleEntry {
  Key?: string;
  RuleName?: string;
  Name?: string;
  SourceApp?: string;
  Priority?: number;
  IsActive?: boolean;
  UrlMatch?: {
    IncludePatterns?: string[];
    ExcludePatterns?: string[];
  };
  Extractor?: {
    DriverClass?: string;
    Selectors?: Record<
      string,
      {
        Source:
          | 'url-param'
          | 'url-regex'
          | 'hostname-root'
          | 'meta'
          | 'json-ld'
          | 'css-text'
          | 'css-attr';
        Expression: string;
        Attribute?: string;
      }
    >;
  };
  EntityName?: string;
  EntityResolution?: {
    EntityName?: string;
    FilterTemplate?: string;
    FallbackFilterTemplate?: string;
    MaxRows?: number;
  };
  CandidateFieldMapping?: Record<string, string>;
}

interface DynamicEntityFacetEntry {
  Key?: string;
  ApplicationName?: string;
  SourceApp?: string;
  /** True when metadata explicitly declared `SourceApp` (suppresses key/entity ownership fallbacks). */
  HasExplicitSourceApp?: boolean;
  AnchorEntityName?: string;
  ParentEntityName?: string;
  HeaderLabel?: string;
  Title?: string;
  FacetEntityName?: string;
  RelatedEntityName?: string;
  ForeignKeyField?: string;
  ForeignKeyFilterTemplate?: string;
  OrderBy?: string;
  MaxRecords?: number;
  TitleField?: string;
  SubtitleField?: string;
  BadgeField?: string;
  Query?: {
    EntityName?: string;
    FilterTemplate?: string;
    OrderBy?: string;
    MaxRows?: number;
  };
  QuickActions?: Array<{
    Label?: string;
    IconClass?: string;
    Kind?: 'agent-prompt' | 'remote-operation' | 'open-in-explorer' | 'create-related-record';
    Target?: string;
  }>;
}

interface DynamicPlaybookEntry extends BrowserPlaybookDefinition {
  UrlPatterns?: string[];
  SourceApp?: string;
  ApplicationName?: string;
  HasExplicitSourceApp?: boolean;
}

interface DynamicAgentPromptInstructionEntry {
  Instruction: string;
  SourceApp?: string;
  ApplicationName?: string;
  HasExplicitSourceApp?: boolean;
}

const BROWSER_EXTENSION_TOOL_MANIFEST: ClientToolMetadata[] = [
  {
    Name: 'GetActiveTabPageState',
    Description:
      'Reads the active browser tab URL, title, hostname, OpenGraph metadata, visible text excerpt, and grounded interactive elements.',
    Category: 'Browser Extension',
    InputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    Name: 'HighlightElementOnPage',
    Description:
      'Draws a non-intrusive Shadow-DOM Coach-Mark Spotlight ring and floating instruction callout around an element on the active browser tab.',
    Category: 'Browser Extension',
    InputSchema: {
      type: 'object',
      properties: {
        Selector: {
          type: 'string',
          description: 'CSS selector or xpath=... expression of the element to highlight.',
        },
        Index: {
          type: 'number',
          description: 'Grounded interactive element index from GetActiveTabPageState or TopGroundedElements.',
        },
        Label: {
          type: 'string',
          description: 'Instruction text shown in the floating Coach-Mark callout.',
        },
        StepBadge: {
          type: 'string',
          description: 'Optional step badge pill text (e.g. "Step 1 of 3").',
        },
      },
      required: ['Label'],
    },
  },
  {
    Name: 'ClearPageHighlights',
    Description: 'Clears all Coach-Mark Spotlight rings and callouts on the active browser tab.',
    Category: 'Browser Extension',
    InputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    Name: 'ClickElementOnPage',
    Description: 'Clicks a grounded interactive element on the active browser tab by Selector or Index.',
    Category: 'Browser Extension',
    InputSchema: {
      type: 'object',
      properties: {
        Selector: {
          type: 'string',
          description: 'CSS selector or xpath=... expression of the element to click.',
        },
        Index: {
          type: 'number',
          description: 'Grounded interactive element index from GetActiveTabPageState or TopGroundedElements.',
        },
      },
    },
  },
  {
    Name: 'FillInputOnPage',
    Description: 'Fills text into an input or textarea on the active browser tab by Selector or Index.',
    Category: 'Browser Extension',
    InputSchema: {
      type: 'object',
      properties: {
        Selector: {
          type: 'string',
          description: 'CSS selector or xpath=... expression of the input element.',
        },
        Index: {
          type: 'number',
          description: 'Grounded interactive element index from GetActiveTabPageState or TopGroundedElements.',
        },
        Value: {
          type: 'string',
          description: 'Text value to enter into the input.',
        },
        PressEnter: {
          type: 'boolean',
          description: 'Whether to press Enter after filling the input.',
        },
      },
      required: ['Value'],
    },
  },
];

interface GraphQLRunViewBatchItem {
  Success: boolean;
  TotalRowCount: number;
  ErrorMessage?: string;
  Results: Array<Record<string, string | number | boolean | null | undefined>>;
  RowPrimaryKeys?: Array<readonly BrowserEntityPrimaryKeyPair[] | null>;
}

const DEFAULT_BRAND_PROFILE: ExtensionBrandProfile = {
  BrandSlug: 'extension-agent',
  BrandName: 'Browser Agent',
  ShortName: 'Agent',
  Version: '1.0.0',
  Description: 'Enterprise AI Browser Agent with multi-app context braiding and guided playbooks.',
  AssistantDisplayName: 'Agent',
  AgentTabLabel: 'Agent',
  SidePanelHeaderTitle: 'Browser Agent',
  PortalDisplayName: 'Web Portal',
  PlatformDisplayName: 'Workspace',
  Tagline: 'Enterprise AI Browser Agent',
  DefaultServerUrl: 'http://localhost:4000/graphql',
  DefaultAuthProvider: 'msal',
  UseChromeIdentityRedirect: true,
  RunPrivacyMode: 'EphemeralPayload',
  DefaultControlBackend: 'content-script',
  IncludeDebuggerPermission: true,
  HostPermissions: ['<all_urls>'],
  ExternallyConnectableMatches: ['http://localhost:*/*'],
  BlockedDomains: ['*.1password.com', '*.lastpass.com', '*.bitwarden.com', '*.dashlane.com'],
  ThemeSeeds: {
    primary: '#0076B6',
    accent: '#5CC0ED',
    tertiary: '#092340',
    radius: 8,
  },
  Icons: {
    Icon16: 'icons/icon-16.png',
    Icon32: 'icons/icon-32.png',
    Icon48: 'icons/icon-48.png',
    Icon128: 'icons/icon-128.png',
  },
};

/**
 * Self-contained `MAIN`-world session extractor injected via `chrome.scripting.executeScript`.
 *
 * IMPORTANT: This function MUST NOT use `async` / `await` syntax and MUST NOT reference
 * outer-scope closures or module imports. Angular/esbuild downlevels `async` functions into
 * `__async(...)` helpers that do not exist in the target tab's `MAIN` world when Chrome
 * serializes `func.toString()`, causing a silent `ReferenceError: __async is not defined`.
 * Chrome MV3 natively awaits a returned `Promise` when near-expiry token refresh is invoked.
 */
export function ExtractHostSessionInMainWorld():
  | MjHostSessionExtractResult
  | Promise<MjHostSessionExtractResult | null>
  | null {
  interface InPageProviderCandidate {
    ConfigData?: {
      Token?: string;
      URL?: string;
      WSURL?: string;
      RefreshTokenFunction?: () => Promise<string>;
    };
    CurrentUser?: {
      Name?: string;
      Email?: string;
    };
  }
  interface InPageGlobalStore {
    ___SINGLETON__GraphQLDataProvider?: InPageProviderCandidate;
    MJ_MetadataProvider?: InPageProviderCandidate;
    MJ_RunViewProvider?: InPageProviderCandidate;
    MJ_BaseEntityProvider?: InPageProviderCandidate;
    MJ_RunQueryProvider?: InPageProviderCandidate;
  }

  const decodeJwtExpMs = (jwt: string): number | null => {
    const segs = jwt.split('.');
    if (segs.length < 2) {
      return null;
    }
    try {
      const b64 = segs[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const parsed = JSON.parse(atob(padded)) as { exp?: number };
      return typeof parsed.exp === 'number' ? parsed.exp * 1000 : null;
    } catch {
      return null;
    }
  };

  const isFreshJwt = (jwt: string): boolean => {
    if (!jwt || jwt.split('.').length !== 3) {
      return false;
    }
    const expMs = decodeJwtExpMs(jwt);
    return expMs === null || expMs > Date.now() + 15_000;
  };

  const readTokenFromStorage = (): string => {
    let fallbackExpired = '';
    const directCandidates: Array<{ storage: Storage | undefined; key: string }> = [
      { storage: typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, key: 'mj_local_dev_token' },
      { storage: typeof localStorage !== 'undefined' ? localStorage : undefined, key: 'mj_local_dev_token' },
      { storage: typeof localStorage !== 'undefined' ? localStorage : undefined, key: 'mj_local_auth_token' },
      { storage: typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, key: 'mj_local_auth_token' },
      { storage: typeof sessionStorage !== 'undefined' ? sessionStorage : undefined, key: 'mj_magic_link_token' },
      { storage: typeof localStorage !== 'undefined' ? localStorage : undefined, key: 'mj_magic_link_token' },
    ];
    for (const item of directCandidates) {
      try {
        const val = item.storage?.getItem(item.key) || '';
        if (val && val.split('.').length === 3) {
          if (isFreshJwt(val)) {
            return val;
          }
          if (!fallbackExpired) {
            fallbackExpired = val;
          }
        }
      } catch {
        // Ignore restricted storage contexts
      }
    }
    try {
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i) || '';
          const rawVal = localStorage.getItem(key) || '';
          if (!rawVal) {
            continue;
          }
          if (rawVal.includes('"credentialType":"IdToken"')) {
            try {
              const parsed = JSON.parse(rawVal) as { secret?: string };
              if (typeof parsed.secret === 'string' && parsed.secret.split('.').length === 3) {
                if (isFreshJwt(parsed.secret)) {
                  return parsed.secret;
                }
                if (!fallbackExpired) {
                  fallbackExpired = parsed.secret;
                }
              }
            } catch {
              // Ignore malformed MSAL entry
            }
          } else if (key.startsWith('@@auth0spajs@@')) {
            try {
              const parsed = JSON.parse(rawVal) as { body?: { id_token?: string; access_token?: string } };
              const candidate = parsed.body?.id_token || parsed.body?.access_token || '';
              if (candidate && candidate.split('.').length === 3) {
                if (isFreshJwt(candidate)) {
                  return candidate;
                }
                if (!fallbackExpired) {
                  fallbackExpired = candidate;
                }
              }
            } catch {
              // Ignore malformed Auth0 entry
            }
          }
        }
      }
    } catch {
      // Ignore restricted localStorage contexts
    }
    return fallbackExpired;
  };

  const win: Window & InPageGlobalStore = window;
  const providerCandidates: Array<InPageProviderCandidate | undefined> = [
    win.___SINGLETON__GraphQLDataProvider,
    win.MJ_MetadataProvider,
    win.MJ_RunViewProvider,
    win.MJ_BaseEntityProvider,
    win.MJ_RunQueryProvider,
  ];
  let provider: InPageProviderCandidate | undefined;
  for (const candidate of providerCandidates) {
    if (candidate?.ConfigData?.Token) {
      provider = candidate;
      break;
    }
    if (!provider && candidate?.ConfigData) {
      provider = candidate;
    }
  }

  let token = provider?.ConfigData?.Token || '';
  if (!token) {
    token = readTokenFromStorage();
  }

  const buildResult = (resolvedToken: string): MjHostSessionExtractResult | null => {
    if (!resolvedToken) {
      return null;
    }
    let convId =
      (document.documentElement &&
        document.documentElement.getAttribute('data-mj-active-conversation-id')) ||
      '';
    if (!convId) {
      try {
        const u = new URL(window.location.href);
        convId = u.searchParams.get('conversationId') || u.searchParams.get('ConversationID') || '';
      } catch {
        convId = '';
      }
    }
    return {
      Success: true,
      HasHostSession: true,
      IdToken: resolvedToken,
      GraphQLUrl: provider?.ConfigData?.URL || null,
      ConversationID: convId || null,
      LastSessionID: null,
      Origin: window.location.origin,
      Url: window.location.href,
      UserName: provider?.CurrentUser?.Name || null,
      UserEmail: provider?.CurrentUser?.Email || null,
    };
  };

  const refreshFn = provider?.ConfigData?.RefreshTokenFunction;
  const expMs = token ? decodeJwtExpMs(token) : null;
  const needsRefresh =
    typeof refreshFn === 'function' &&
    (!token || (expMs !== null && expMs < Date.now() + 120_000));

  if (needsRefresh && refreshFn) {
    try {
      return Promise.resolve(refreshFn())
        .then((refreshed) => buildResult(refreshed || token))
        .catch(() => buildResult(token));
    } catch {
      return buildResult(token);
    }
  }

  return buildResult(token);
}

/**
 * Root Angular standalone component for the Chrome side panel shell.
 * Hydrates runtime branding, authenticates via typed OAuthProviders or MJAPI discovery,
 * enforces MDM policy and SupportPermissionLadder bounds, and hosts chat/context/playbook tabs.
 */
@Component({
  selector: 'mj-extension-sidepanel-app',
  standalone: true,
  imports: [ConversationsModule, MJExtensionPlaybookStepperComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      id="mj-extension-sidepanel-root"
      class="mj-sidepanel-shell"
      [attr.data-brand-slug]="BrandProfile.BrandSlug"
      [attr.data-assistant-name]="BrandProfile.AssistantDisplayName"
      [attr.data-agent-tab-label]="AgentTabLabel"
      [attr.data-theme]="ActiveTheme"
      [attr.data-under-the-hood]="UnderTheHoodEnabled ? 'true' : 'false'"
      [attr.data-ready]="IsBootstrapped ? 'true' : null"
      [attr.data-default-backend]="BrandProfile.DefaultControlBackend"
      [attr.data-last-oauth-url]="LastOAuthUrl"
      [attr.data-last-oauth-provider]="LastOAuthProvider"
      [attr.data-app-context-app]="AgentAppContext.App.Name"
      [attr.data-app-context-resource-type]="AgentAppContext.ActiveNavItem ? AgentAppContext.ActiveNavItem.ResourceType : null"
      [attr.data-app-context-tools]="AgentAppContext.Capabilities?.Tools?.length ?? 0"
      [attr.data-app-context-has-instructions]="AgentAppContext.AdditionalContext?.['SpecialAgentInstructions'] ? 'true' : 'false'"
    >
      <!-- Top Brand & Connection Header -->
      <header class="mj-sidepanel-header">
        <div class="mj-brand-identity">
          <div class="mj-brand-mark" [attr.aria-label]="BrandProfile.AssistantDisplayName">
            @if (ResolvedHeaderLogoUrl && !HeaderLogoLoadFailed) {
              <img
                class="mj-brand-mark-img"
                [src]="ResolvedHeaderLogoUrl"
                [alt]="BrandProfile.AssistantDisplayName"
                (error)="OnHeaderLogoError()"
              />
            } @else {
              <span aria-hidden="true">{{ BrandInitials }}</span>
            }
          </div>
          <div class="mj-brand-copy">
            <div class="mj-brand-title-row">
              <h1 class="mj-sidepanel-title">{{ BrandProfile.AssistantDisplayName }}</h1>
              @if (UnderTheHoodEnabled) {
                <span id="mj-tech-header-chip" class="mj-tech-chip">MV3 Side Panel · Live RLS</span>
              }
            </div>
            <p class="mj-sidepanel-tagline">{{ ActiveHostLabel }}</p>
          </div>
        </div>
        <div class="mj-header-actions">
          <button
            id="mj-btn-toggle-theme"
            type="button"
            class="mj-icon-btn"
            [title]="ActiveTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
            [attr.aria-label]="ActiveTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'"
            [attr.aria-pressed]="ActiveTheme === 'dark'"
            (click)="OnToggleTheme()"
          >
            @if (ActiveTheme === 'dark') {
              <i class="fa-solid fa-sun" aria-hidden="true"></i>
            } @else {
              <i class="fa-solid fa-moon" aria-hidden="true"></i>
            }
          </button>
          <button
            id="mj-btn-toggle-auth"
            type="button"
            class="mj-auth-pill"
            [class.connected]="IsSignedIn"
            title="Account &amp; Connection Status"
            (click)="OnToggleAuthDrawer()"
          >
            @if (IsSignedIn) {
              <span class="mj-status-dot" aria-hidden="true"></span>
              <span class="mj-auth-pill-name">{{ SignedInUserDisplay }}</span>
            } @else {
              <i class="fa-solid fa-plug" aria-hidden="true"></i>
              <span>Sign In</span>
            }
          </button>
          <button
            id="mj-btn-resume-in-explorer"
            type="button"
            class="mj-icon-btn"
            [title]="'Open in ' + PortalDisplayName"
            [attr.aria-label]="'Open in ' + PortalDisplayName"
            (click)="OnResumeConversationInExplorer()"
          >
            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
          </button>
          <button
            id="mj-btn-toggle-settings"
            type="button"
            class="mj-icon-btn mj-settings-gear-btn"
            [class.active]="SettingsDrawerOpen"
            title="Connected Apps &amp; Settings"
            aria-label="Connected Apps and Settings"
            [attr.aria-expanded]="SettingsDrawerOpen"
            (click)="OnToggleSettingsDrawer()"
          >
            <i class="fa-solid fa-gear" aria-hidden="true"></i>
            @if (UnderTheHoodEnabled) {
              <span class="mj-icon-active-dot" aria-hidden="true"></span>
            }
          </button>
        </div>
      </header>

      <!-- Collapsible Sign-In Drawer -->
      <section
        id="mj-auth-drawer"
        class="mj-drawer"
        [class.open]="AuthDrawerOpen"
        [attr.aria-label]="PlatformDisplayName + ' Sign-In'"
      >
        <div class="mj-drawer-header">
          <strong class="mj-drawer-title">Connect to {{ PlatformDisplayName }}</strong>
          <span
            id="mj-auth-mode-badge"
            class="mj-badge"
            [class.mj-badge-success]="IsSignedIn"
            [class.mj-badge-warn]="!IsSignedIn"
          >
            @if (IsSignedIn) {
              Signed In ({{ AuthProviderLabel }})
            } @else if (IsConnectingProvider) {
              Connecting...
            } @else {
              Not Signed In
            }
          </span>
        </div>

        @if (!IsSignedIn) {
          <p class="mj-drawer-copy">
            Sign in once to chat and talk with <strong>{{ BrandProfile.AssistantDisplayName }}</strong> right alongside any tab.
          </p>
        } @else {
          <div id="mj-signed-in-user-bar" class="mj-signed-in-bar">
            <span id="mj-signed-in-user-label" class="mj-signed-in-label">
              <span class="mj-status-dot" aria-hidden="true"></span>
              {{ SignedInUserDisplay }}@if (SignedInUserEmail) { ({{ SignedInUserEmail }}) }
            </span>
            <button id="mj-btn-sign-out" type="button" class="mj-ext-btn mj-ext-btn-xs" (click)="OnSignOut()">
              Sign Out
            </button>
          </div>
        }

        <button
          id="mj-btn-sync-explorer-tab"
          type="button"
          class="mj-ext-btn mj-ext-btn-primary mj-ext-btn-hero"
          [disabled]="IsConnectingProvider"
          (click)="OnSyncFromMjExplorerTab()"
        >
          <i class="fa-solid fa-bolt" aria-hidden="true"></i>
          <span>{{ IsSignedIn ? 'Refresh Session from ' + PortalDisplayName : 'Sign In via ' + PortalDisplayName }}</span>
        </button>

        @if (EffectiveOAuthProviders.length > 0 || AdditionalDiscoveredProviders.length > 0) {
          <div id="mj-provider-catalog-list" class="mj-catalog-list">
            @for (prov of EffectiveOAuthProviders; track prov.Type + ':' + prov.ClientId) {
              <button
                type="button"
                class="mj-ext-btn mj-ext-btn-primary"
                [attr.data-oauth-provider]="prov.Type"
                (click)="OnLaunchOAuthProvider(prov)"
              >
                🔐 Sign In with {{ prov.DisplayName || prov.Type.toUpperCase() }}
              </button>
            }
            @for (entry of AdditionalDiscoveredProviders; track entry.Type + ':' + (entry.ClientId || entry.Name)) {
              <button
                type="button"
                class="mj-ext-btn mj-ext-btn-primary"
                [attr.data-discovered-provider]="entry.Type"
                (click)="OnLaunchCatalogProvider(entry)"
              >
                🔐 Sign In with {{ entry.DisplayName || entry.Name || entry.Type.toUpperCase() }}
              </button>
            }
          </div>
        }

        <details
          id="mj-auth-advanced-details"
          class="mj-advanced-details"
          (toggle)="OnAdvancedAuthDetailsToggle($event)"
        >
          <summary class="mj-advanced-summary">Advanced connection options</summary>
          <div class="mj-advanced-body">
            @if (IsLocalDevQuickSignInAvailable) {
              <div id="mj-local-dev-signin-box" class="mj-local-dev-box">
                <div class="mj-local-dev-header">
                  <label class="mj-field-label" for="mj-select-local-dev-user">Local Dev Quick Sign-In</label>
                  <span class="mj-badge mj-badge-info">localhost</span>
                </div>
                <div class="mj-local-dev-row">
                  <select
                    id="mj-select-local-dev-user"
                    class="mj-select"
                    [value]="SelectedLocalDevUserEmail"
                    (change)="OnLocalDevUserSelected($event)"
                    aria-label="Select local dev user"
                  >
                    @for (devUser of LocalDevUsers; track devUser.Email) {
                      <option [value]="devUser.Email">{{ devUser.Name }} ({{ devUser.Email }})</option>
                    }
                  </select>
                  <button
                    id="mj-btn-local-dev-signin"
                    type="button"
                    class="mj-ext-btn mj-ext-btn-primary"
                    [disabled]="IsConnectingProvider || IsLocalDevSigningIn || !SelectedLocalDevUserEmail"
                    (click)="OnLocalDevQuickSignIn()"
                  >
                    {{ IsLocalDevSigningIn ? 'Signing in...' : 'Sign In' }}
                  </button>
                </div>
              </div>
            }

            <div class="mj-toolbar-actions">
              <button id="mj-btn-discover-catalog" type="button" class="mj-ext-btn" (click)="OnDiscoverAuthProviders()">
                {{ UnderTheHoodEnabled ? '🔄 Discover /auth/providers' : '🔄 Check sign-in options' }}
              </button>
            </div>

            <label class="mj-field-label" for="mj-input-api-url">
              API GraphQL Endpoint URL
              @if (IsServerUrlLocked) {
                <span class="mj-badge mj-badge-info">{{ UnderTheHoodEnabled ? 'MDM Locked' : 'Managed by org' }}</span>
              }
            </label>
            <input
              id="mj-input-api-url"
              class="mj-input"
              type="url"
              [value]="ConnectedServerUrl"
              [disabled]="IsServerUrlLocked"
              (input)="OnServerUrlInput($event)"
              placeholder="https://api.example.com/graphql"
            />

            <label class="mj-field-label" for="mj-input-api-token">Bearer Token (auto-filled from {{ PortalDisplayName }})</label>
            <input
              id="mj-input-api-token"
              class="mj-input"
              type="password"
              [value]="ApiTokenInput"
              (input)="OnApiTokenInput($event)"
              [placeholder]="'Auto-populated via ' + PortalDisplayName + ' or OAuth PKCE...'"
            />

            <div class="mj-toolbar-actions">
              <button id="mj-btn-save-auth" type="button" class="mj-ext-btn mj-ext-btn-primary" (click)="OnSaveAndConnectAuth()">
                Save &amp; Connect
              </button>
              <button id="mj-btn-open-explorer" type="button" class="mj-ext-btn" (click)="OnOpenMjExplorer()">
                Open {{ PortalDisplayName }}
              </button>
            </div>
          </div>
        </details>
      </section>

      <!-- Level 2 / Level 3 Connected Apps & Settings Drawer -->
      <section
        id="mj-settings-drawer"
        class="mj-drawer mj-connected-apps-drawer"
        [class.open]="SettingsDrawerOpen"
        aria-label="Connected Apps and Settings"
      >
        <div class="mj-drawer-header">
          <div class="mj-drawer-title-group">
            <button
              id="mj-btn-close-settings"
              type="button"
              class="mj-icon-btn"
              aria-label="Close Connected Apps"
              (click)="OnToggleSettingsDrawer()"
            >
              <i class="fa-solid fa-arrow-left" aria-hidden="true"></i>
            </button>
            <strong class="mj-drawer-title">
              Connected Apps
              @if (ManagedPolicyActive) {
                <span id="mj-mdm-enforced-badge" class="mj-badge mj-badge-info">Managed by IT</span>
              }
            </strong>
          </div>
          <span id="mj-active-apps-count" class="mj-badge mj-badge-neutral">
            {{ ActiveConnectedAppCount }} of {{ ConnectedApps.length }} active
          </span>
        </div>

        <p class="mj-drawer-copy">
          Choose which workspace apps enrich the pages you visit. Changes take effect immediately.
        </p>

        <div class="mj-connected-apps-list">
          @for (app of ConnectedApps; track app.Key) {
            <div class="mj-app-row-card">
              <div class="mj-app-row-main">
                <div class="mj-app-icon-box" aria-hidden="true">
                  <i [class]="app.IconClass"></i>
                </div>
                <div class="mj-app-row-copy">
                  <div class="mj-app-friendly-name">
                    <span>{{ app.FriendlyName }}</span>
                    @if (!app.AllowedByPolicy) {
                      <span class="mj-app-policy-badge">Managed</span>
                    }
                  </div>
                  <div class="mj-app-friendly-desc">{{ app.FriendlyDescription }}</div>
                  @if (UnderTheHoodEnabled) {
                    <div class="mj-app-tech-meta">
                      <div class="mj-mono-code">{{ app.DriverClassName }}</div>
                      <div class="mj-app-tech-sub">{{ app.OpenAppSlug }} · {{ app.PriorityLabel }} · {{ app.UrlPatternSummary }}</div>
                    </div>
                  }
                </div>
              </div>
              <button
                type="button"
                class="mj-switch-btn"
                role="switch"
                [disabled]="!app.AllowedByPolicy"
                [attr.aria-disabled]="!app.AllowedByPolicy ? 'true' : null"
                [attr.aria-checked]="app.Enabled ? 'true' : 'false'"
                [attr.aria-label]="'Toggle ' + app.FriendlyName"
                [attr.data-toggle-app]="app.Key"
                (click)="OnToggleConnectedApp(app.Key)"
              >
                <span class="mj-switch-thumb" aria-hidden="true"></span>
              </button>
            </div>
          }
        </div>

        <div class="mj-drawer-section-label">Page Access &amp; Permissions</div>
        <div class="mj-trust-row">
          <select
            id="mj-select-exposure"
            class="mj-select"
            aria-label="What the assistant can see on this tab"
            [value]="ExposureMode"
            (change)="OnExposureChange($event)"
          >
            <option value="state" [selected]="ExposureMode === 'state'" [disabled]="IsExposureOptionRestricted('state')">Read this page</option>
            <option value="pixels" [selected]="ExposureMode === 'pixels'" [disabled]="IsExposureOptionRestricted('pixels')">See &amp; read this page</option>
            <option value="none" [selected]="ExposureMode === 'none'">Paused (don't read)</option>
          </select>
        </div>
        <div class="mj-permission-row">
          <label class="mj-field-label" for="mj-select-support-permission">How the assistant can help</label>
          <select
            id="mj-select-support-permission"
            class="mj-select"
            aria-label="How the assistant can help"
            [value]="SupportPermissionLevel"
            (change)="OnSupportPermissionChange($event)"
          >
            @for (tier of SupportPermissionOptions; track tier.Value) {
              <option
                [value]="tier.Value"
                [selected]="tier.Value === SupportPermissionLevel"
                [disabled]="IsSupportPermissionOptionRestricted(tier.Value)"
              >
                {{ tier.Label }}
              </option>
            }
          </select>
        </div>
        <div class="mj-toolbar-actions">
          <button id="mj-btn-scan-tab" type="button" class="mj-ext-btn mj-ext-btn-primary" (click)="ScanActiveTab()">
            <i class="fa-solid fa-rotate" aria-hidden="true"></i> Refresh Page
          </button>
          <button id="mj-btn-spotlight-main" type="button" class="mj-ext-btn" (click)="OnSpotlightPrimaryElement()">
            <i class="fa-solid fa-bullseye" aria-hidden="true"></i> Highlight
          </button>
          <button id="mj-btn-clear-spotlight" type="button" class="mj-ext-btn" (click)="OnClearSpotlights()">
            Clear
          </button>
        </div>

        <div class="mj-drawer-section-label">Advanced</div>
        <div class="mj-app-row-card" [class.mj-app-row-dashed]="UnderTheHoodEnabled">
          <div class="mj-app-row-main">
            <div class="mj-app-icon-box" aria-hidden="true">
              <i class="fa-solid fa-code"></i>
            </div>
            <div class="mj-app-row-copy">
              <div class="mj-app-friendly-name">Technical Details (Under the Hood)</div>
              <div class="mj-app-friendly-desc">
                Show provider driver classes, priority rules, security scopes &amp; package slugs for admins
              </div>
            </div>
          </div>
          <button
            id="mj-switch-under-the-hood"
            type="button"
            class="mj-switch-btn"
            role="switch"
            [attr.aria-checked]="UnderTheHoodEnabled ? 'true' : 'false'"
            aria-label="Toggle Technical Details (Under the Hood)"
            (click)="OnToggleUnderTheHood()"
          >
            <span class="mj-switch-thumb" aria-hidden="true"></span>
          </button>
        </div>

        @if (UnderTheHoodEnabled) {
          <div id="mj-drawer-tech-inspector" class="mj-tech-inspector" aria-label="Technical Registry Inspector">
            <div class="mj-tech-inspector-head">
              <span>&#64;RegisterClass Registry</span>
              <span class="mj-mono-code">BaseExtensionContextProvider</span>
            </div>
            <div class="mj-tech-kv">
              <span class="mj-tech-k">Permission Mode</span>
              <span class="mj-mono-code">CWS activeTab + Optional Hosts</span>
            </div>
            <div class="mj-tech-kv">
              <span class="mj-tech-k">Data Security</span>
              <span class="mj-mono-code">User-Scoped Live RLS / FLS</span>
            </div>
            <div class="mj-tech-kv">
              <span class="mj-tech-k">Detected Elements</span>
              <strong id="mj-el-count" class="mj-mono-code">{{ GroundedElementCount }}</strong>
            </div>
            <label class="mj-field-label mj-top-gap" for="mj-select-backend">Browser action engine</label>
            <select
              id="mj-select-backend"
              class="mj-select"
              aria-label="Browser Control Backend Mode"
              [value]="ControlBackendMode"
              (change)="OnBackendModeChange($event)"
            >
              <option value="content-script" [selected]="ControlBackendMode === 'content-script'">Standard (In-Page)</option>
              <option value="auto" [selected]="ControlBackendMode === 'auto'" [disabled]="!AllowDebuggerCDP">Automatic</option>
              @if (BrandProfile.IncludeDebuggerPermission && AllowDebuggerCDP) {
                <option value="debugger-cdp" [selected]="ControlBackendMode === 'debugger-cdp'">Deep Browser Control (CDP)</option>
              }
            </select>
          </div>
        }
      </section>

      <!-- Status Toast (with optional 10s Undo button for Unified Inbox captures) -->
      @if (ToastMessage) {
        <div id="mj-status-toast" class="mj-status-toast visible" role="status" aria-live="polite">
          <span class="mj-toast-copy">{{ ToastMessage }}</span>
          @if (ToastUndoLabel && ToastUndoCallback) {
            <button
              id="mj-btn-toast-undo"
              type="button"
              class="mj-ext-btn mj-ext-btn-xs mj-ext-btn-primary"
              (click)="OnToastUndo()"
            >
              {{ ToastUndoLabel }}
            </button>
          }
        </div>
      }

      <!-- Optional Host Permission Prompt (Decision D3 public-cws flow) -->
      @if (PendingHostPermissionOrigin) {
        <div id="mj-host-permission-banner" class="mj-host-permission-banner" role="alert">
          <span class="mj-host-permission-copy">
            Site access needed for <strong>{{ PendingHostPermissionHostLabel }}</strong> to read or assist on this page.
          </span>
          <button
            id="mj-btn-grant-host-permission"
            type="button"
            class="mj-ext-btn mj-ext-btn-xs mj-ext-btn-primary"
            [disabled]="IsRequestingHostPermission"
            (click)="RequestActiveSiteHostPermission()"
          >
            {{ IsRequestingHostPermission ? 'Requesting…' : 'Allow Site' }}
          </button>
        </div>
      } @else if (UnsupportedHostPermissionMessage) {
        <div
          id="mj-host-permission-unsupported-banner"
          class="mj-host-permission-banner mj-host-permission-banner-muted"
          role="status"
        >
          <span class="mj-host-permission-copy">
            {{ UnsupportedHostPermissionMessage }}
          </span>
        </div>
      }

      <!-- Primary 4-Tab Bar (Level 1 Calm Glance: Overview · Chat · Inbox · Guide) -->
      <nav class="mj-nav-tabs" role="tablist" aria-label="Side Panel Views">
        <button
          type="button"
          role="tab"
          class="mj-nav-tab"
          [class.active]="ActiveTab === 'overview'"
          [attr.aria-selected]="ActiveTab === 'overview' ? 'true' : 'false'"
          data-tab="overview"
          (click)="SwitchTab('overview')"
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          class="mj-nav-tab"
          [class.active]="ActiveTab === 'chat'"
          [attr.aria-selected]="ActiveTab === 'chat' ? 'true' : 'false'"
          data-tab="chat"
          (click)="SwitchTab('chat')"
        >
          Chat
        </button>
        <button
          type="button"
          role="tab"
          class="mj-nav-tab"
          [class.active]="ActiveTab === 'inbox'"
          [attr.aria-selected]="ActiveTab === 'inbox' ? 'true' : 'false'"
          data-tab="inbox"
          (click)="SwitchTab('inbox')"
        >
          Inbox
        </button>
        <button
          type="button"
          role="tab"
          class="mj-nav-tab"
          [class.active]="ActiveTab === 'guide'"
          [attr.aria-selected]="ActiveTab === 'guide' ? 'true' : 'false'"
          data-tab="guide"
          (click)="SwitchTab('guide')"
        >
          Guide
        </button>
      </nav>

      <!-- Main Viewport -->
      <main id="mj-sidepanel-context-view" class="mj-main-viewport" [class.mj-chat-active]="ActiveTab === 'chat'">
        <!-- TAB 1: OVERVIEW (Level 1 Calm Glance + Level 2 Disclosures + Level 3 Opt-In Inspector) -->
        @if (ActiveTab === 'overview') {
          <div class="mj-tab-scroll">
            @if (PageSnapshot?.IsAuthOrMfaScreen) {
              <div class="mj-sensitive-banner" role="alert">
                <i class="fa-solid fa-lock" aria-hidden="true"></i>
                <strong>Sensitive Login / MFA Screen Detected</strong> — Password, OTP, and payment inputs are automatically protected before context leaves the page.
              </div>
            }

            @if (!HasAnyEnabledContextMatchingProvider) {
              <section class="mj-card mj-paused-card">
                <strong class="mj-card-kicker">Auto-matching is paused</strong>
                @if (IsConnectedAppAllowedByPolicy('bizapps-common')) {
                  <p class="mj-card-body-copy">
                    Turn on <strong>Contacts &amp; Organizations</strong> in Connected Apps to automatically see records while you browse.
                  </p>
                  <div class="mj-top-gap">
                    <button
                      id="mj-btn-enable-contacts-app"
                      type="button"
                      class="mj-ext-btn mj-ext-btn-primary mj-ext-btn-hero"
                      (click)="OnEnableConnectedApp('bizapps-common')"
                    >
                      Turn On Contacts &amp; Organizations
                    </button>
                  </div>
                } @else {
                  <p class="mj-card-body-copy">
                    Automatic page matching is disabled by your workspace configuration.
                  </p>
                }
              </section>
            } @else {
              <!-- Level 1: Airy Hero Record Card -->
              <article class="mj-card mj-hero-card">
                <div class="mj-entity-hero">
                  <div class="mj-entity-avatar" aria-hidden="true">
                    {{ GetInitials(PageDossier?.DisplayName || BrandProfile.AssistantDisplayName) }}
                  </div>
                  <div class="mj-entity-hero-body">
                    <div class="mj-entity-title-row">
                      <h2 class="mj-entity-name">{{ PageDossier?.DisplayName || BrandProfile.AssistantDisplayName }}</h2>
                      @if (PageDossier?.LookupPending) {
                        <span class="mj-badge mj-badge-neutral">Checking…</span>
                      } @else if (PageDossier?.LookupError) {
                        <span class="mj-badge mj-badge-warn">Lookup Error</span>
                      } @else if (PageDossier?.MatchedInMJ) {
                        <span class="mj-badge mj-badge-success">{{ HeroMatchedEntityLabel }}</span>
                      } @else if (PageDossier && (PageDossier.AmbiguousMatchCount ?? 0) > 1) {
                        <span class="mj-badge mj-badge-warn">Multiple matches</span>
                      } @else if (PageDossier?.LookupTruncated) {
                        <span class="mj-badge mj-badge-neutral">Could not confirm</span>
                      } @else if (PageDossier && IsSignedIn) {
                        <span class="mj-badge mj-badge-neutral">Not in {{ PlatformDisplayName }}</span>
                      } @else if (PageDossier) {
                        <span class="mj-badge mj-badge-warn">Not in {{ PlatformDisplayName }}</span>
                      } @else {
                        <span class="mj-badge mj-badge-info">Ready</span>
                      }
                    </div>
                    <p class="mj-entity-sub">{{ PageDossier?.Subtitle || BrandProfile.Tagline }}</p>
                    <div class="mj-sync-status">
                      <span class="mj-sync-dot" aria-hidden="true"></span>
                      <span>{{ HeroSyncStatusLabel }}</span>
                    </div>
                  </div>
                </div>

                <!-- 2 High-Signal Metric Tiles -->
                <div class="mj-metric-strip">
                  <div class="mj-metric-box">
                    <div class="mj-metric-label">{{ HeroPrimaryMetric.Label }}</div>
                    <div class="mj-metric-val">{{ HeroPrimaryMetric.Value }}</div>
                    <div class="mj-metric-sub">{{ HeroPrimaryMetric.Sub }}</div>
                  </div>
                  <div class="mj-metric-box">
                    <div class="mj-metric-label">{{ HeroSecondaryMetric.Label }}</div>
                    <div class="mj-metric-val">{{ HeroSecondaryMetric.Value }}</div>
                    <div class="mj-metric-sub">{{ HeroSecondaryMetric.Sub }}</div>
                  </div>
                </div>

                <!-- 1 Clear Primary CTA -->
                <button
                  id="mj-btn-log-note"
                  type="button"
                  class="mj-ext-btn mj-ext-btn-primary mj-ext-btn-hero"
                  (click)="OnToggleLogNote()"
                >
                  <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
                  <span>Log Note</span>
                </button>

                <!-- Compact 3-Button Secondary Row -->
                <div class="mj-quick-action-row">
                  <button
                    id="mj-btn-quick-save"
                    type="button"
                    class="mj-ext-btn mj-ext-btn-compact mj-secondary-action"
                    [class.active]="IsCurrentRecordSaved"
                    [disabled]="!CanSaveCurrentRecord || IsSavingFavorite"
                    [title]="CanSaveCurrentRecord ? (IsCurrentRecordSaved ? 'Remove from Favorites' : 'Save record to Favorites') : 'Sign in and match a record to save'"
                    (click)="OnToggleSaveCurrentRecord()"
                  >
                    <i class="fa-solid fa-bookmark" aria-hidden="true"></i>
                    <span>{{ IsCurrentRecordSaved ? 'Saved' : 'Save' }}</span>
                  </button>
                  <button
                    id="mj-btn-quick-attach"
                    type="button"
                    class="mj-ext-btn mj-ext-btn-compact mj-secondary-action"
                    (click)="SwitchTab('inbox')"
                  >
                    <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                    <span>Attach</span>
                  </button>
                  <button
                    id="mj-btn-quick-full-record"
                    type="button"
                    class="mj-ext-btn mj-ext-btn-compact mj-secondary-action"
                    (click)="OnOpenHeroFullRecord()"
                  >
                    <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                    <span>Full Record</span>
                  </button>
                </div>

                <!-- Provider-Contributed Contextual Quick Actions -->
                @if (VisibleProviderQuickActions.length > 0) {
                  <div id="mj-provider-quick-actions" class="mj-provider-actions-row">
                    @for (action of VisibleProviderQuickActions; track GetProviderQuickActionKey(action)) {
                      <button
                        type="button"
                        class="mj-ext-btn mj-ext-btn-compact mj-provider-action-btn"
                        [class.mj-ext-btn-primary]="action.Tone === 'Primary'"
                        [class.mj-ext-btn-danger]="action.Tone === 'Destructive'"
                        [class.mj-secondary-action]="action.Tone === 'Secondary'"
                        [attr.data-provider-key]="action.ProviderKey || null"
                        [attr.data-provider-action]="action.ActionKey"
                        [disabled]="ExecutingProviderActionKey === GetProviderQuickActionKey(action)"
                        (click)="OnExecuteProviderQuickAction(action)"
                      >
                        <i [class]="action.Icon" aria-hidden="true"></i>
                        <span>{{ action.Label }}</span>
                      </button>
                    }
                  </div>
                }

                <!-- Inline Log Note Composer (Private Panel Notes) -->
                @if (LogNoteOpen) {
                  <form id="mj-inline-note-form" class="mj-inline-note-form" (submit)="OnSubmitInlineNote($event)">
                    <input
                      id="mj-input-inline-note"
                      type="text"
                      class="mj-input"
                      [value]="InlineNoteDraft"
                      [disabled]="!CanPersistWorkspaceActions || IsSavingNote"
                      (input)="OnInlineNoteInput($event)"
                      [placeholder]="CanPersistWorkspaceActions ? 'Add a private note (only visible to you in this panel)…' : 'Sign in to save private notes…'"
                    />
                    <button
                      id="mj-btn-save-inline-note"
                      type="submit"
                      class="mj-ext-btn mj-ext-btn-primary"
                      [disabled]="!CanPersistWorkspaceActions || IsSavingNote || !InlineNoteDraft.trim()"
                    >
                      {{ IsSavingNote ? 'Saving…' : 'Save' }}
                    </button>
                  </form>
                  @if (CanPersistWorkspaceActions) {
                    <p id="mj-inline-note-privacy-hint" class="mj-card-body-copy mj-top-gap">
                      Private to you — saved in your personal panel notes, not posted on the shared record.
                    </p>
                  } @else {
                    <p class="mj-card-body-copy mj-top-gap">
                      Sign in to {{ PlatformDisplayName }} to save private notes in this panel.
                    </p>
                  }
                }

                @if (CanCreateFromPage && IsSignedIn) {
                  <div class="mj-top-gap">
                    <button
                      id="mj-btn-create-in-platform"
                      type="button"
                      class="mj-ext-btn mj-ext-btn-compact"
                      (click)="OnCaptureCandidateToMj(PageDossier!)"
                    >
                      <i class="fa-solid fa-plus" aria-hidden="true"></i>
                      <span>Create in {{ PlatformDisplayName }}</span>
                    </button>
                  </div>
                }
              </article>

              <!-- Level 2: On-Demand Collapsible <details> Facet Disclosures (Collapsed by Default) -->
              <div class="mj-disclosure-stack">
                @if (VisibleDossierFacets.length > 0) {
                  @for (facet of VisibleDossierFacets; track facet.Header) {
                    <details
                      class="mj-sp-disclosure"
                      [attr.data-disclosure-facet]="facet.Header"
                      [attr.data-facet-unavailable]="facet.ErrorMessage ? 'true' : null"
                    >
                      <summary>
                        <span class="mj-disc-title">
                          <span>{{ facet.Header }}</span>
                          @if (facet.ErrorMessage) {
                            <span class="mj-disc-count">(Unavailable)</span>
                          } @else {
                            <span class="mj-disc-count">({{ facet.Items.length }})</span>
                          }
                          @if (UnderTheHoodEnabled) {
                            <span class="mj-disc-slug">{{ facet.OpenAppSlug || facet.App }}</span>
                          }
                        </span>
                        <span class="mj-disc-preview">
                          {{ facet.ErrorMessage ? 'Temporarily unavailable' : (facet.Badge || (facet.Items[0]?.Title ?? '')) }}
                        </span>
                      </summary>
                      <div class="mj-disc-body">
                        @if (facet.ErrorMessage) {
                          <p class="mj-card-body-copy" role="status">
                            Unavailable right now — could not load {{ facet.Header }}.
                          </p>
                        } @else {
                          @for (item of facet.Items; track item.RecordID) {
                            <div class="mj-facet-item">
                              <div class="mj-facet-item-main">
                                <div class="mj-facet-item-title">{{ item.Title }}</div>
                                <div class="mj-facet-item-sub">{{ item.Subtitle }}</div>
                              </div>
                              <span class="mj-badge mj-badge-success">{{ item.Badge }}</span>
                            </div>
                          }
                        }
                      </div>
                    </details>
                  }
                } @else {
                  @if (IsConnectedAppEnabled('bizapps-sales') && IsProviderFacetInstalled('bizapps-sales')) {
                    <details class="mj-sp-disclosure" data-disclosure="deals">
                      <summary>
                        <span class="mj-disc-title">
                          <span>Deals</span>
                          <span class="mj-disc-count">(0)</span>
                          @if (UnderTheHoodEnabled) {
                            <span class="mj-disc-slug">bizapps-sales</span>
                          }
                        </span>
                        <span class="mj-disc-preview">{{ IsSignedIn ? 'No open deals' : 'Sign in to view' }}</span>
                      </summary>
                      <div class="mj-disc-body">
                        <p class="mj-card-body-copy">
                          {{ IsSignedIn ? 'No active deals are linked to this page yet.' : ('Sign in to ' + PlatformDisplayName + ' to view open deals for matched records.') }}
                        </p>
                      </div>
                    </details>
                  }

                  @if (IsConnectedAppEnabled('bizapps-events') && IsProviderFacetInstalled('bizapps-events')) {
                    <details class="mj-sp-disclosure" data-disclosure="events">
                      <summary>
                        <span class="mj-disc-title">
                          <span>Upcoming Events</span>
                          <span class="mj-disc-count">(0)</span>
                          @if (UnderTheHoodEnabled) {
                            <span class="mj-disc-slug">bizapps-events</span>
                          }
                        </span>
                        <span class="mj-disc-preview">{{ IsSignedIn ? 'None scheduled' : 'Sign in to view' }}</span>
                      </summary>
                      <div class="mj-disc-body">
                        <p class="mj-card-body-copy">
                          {{ IsSignedIn ? 'No upcoming event registrations found for this record.' : ('Sign in to ' + PlatformDisplayName + ' to view event registrations and badges.') }}
                        </p>
                      </div>
                    </details>
                  }

                  @if (IsConnectedAppEnabled('bizapps-common') && IsProviderFacetInstalled('bizapps-common', 'Key Contacts')) {
                    <details class="mj-sp-disclosure" data-disclosure="contacts">
                      <summary>
                        <span class="mj-disc-title">
                          <span>Key Contacts</span>
                          <span class="mj-disc-count">(0)</span>
                          @if (UnderTheHoodEnabled) {
                            <span class="mj-disc-slug">bizapps-common</span>
                          }
                        </span>
                        <span class="mj-disc-preview">{{ IsSignedIn ? 'Auto-matched on sites' : 'Sign in to view' }}</span>
                      </summary>
                      <div class="mj-disc-body">
                        <p class="mj-card-body-copy">
                          {{ IsSignedIn ? 'Browse a company website or profile to view related contacts here.' : ('Sign in to ' + PlatformDisplayName + ' to see key contacts for matched organizations.') }}
                        </p>
                      </div>
                    </details>
                  }
                }

                <details
                  class="mj-sp-disclosure"
                  data-disclosure="notes"
                  [attr.open]="RecentNotesExpanded ? '' : null"
                >
                  <summary>
                    <span class="mj-disc-title">
                      <span>Recent Notes</span>
                      <span class="mj-disc-count">({{ CurrentContextRecentNotes.length }})</span>
                    </span>
                    <span class="mj-disc-preview">{{ CurrentContextRecentNotes[0] ? ('Private · ' + GetRecentNoteTimestampLabel(CurrentContextRecentNotes[0])) : 'Private to you' }}</span>
                  </summary>
                  <div class="mj-disc-body">
                    @if (CurrentContextRecentNotes.length === 0) {
                      <p class="mj-card-body-copy">
                        No private notes saved here yet. Notes logged with <strong>Log Note</strong> are private to you and only visible in this panel.
                      </p>
                    } @else {
                      <p class="mj-card-body-copy">
                        Private notes — visible only to you in this panel.
                      </p>
                      @for (note of CurrentContextRecentNotes; track note.Id) {
                        <div class="mj-disc-item">
                          <div class="mj-note-meta">{{ GetRecentNoteTimestampLabel(note) }} · {{ note.EntityLabel }} · Private</div>
                          <div class="mj-note-text">{{ note.Text }}</div>
                        </div>
                      }
                    }
                  </div>
                </details>

                @if (PageDossier && PageDossier.FieldEntries.length > 0) {
                  <details class="mj-sp-disclosure" data-disclosure="page-details">
                    <summary>
                      <span class="mj-disc-title">
                        <span>Page Details</span>
                        <span class="mj-disc-count">({{ PageDossier.FieldEntries.length }})</span>
                      </span>
                      <span class="mj-disc-preview">{{ ActiveHostLabel }}</span>
                    </summary>
                    <div class="mj-disc-body">
                      @for (entry of PageDossier.FieldEntries; track entry.Key) {
                        <div class="mj-signal-line">
                          <span>{{ entry.Key }}</span>
                          <code>{{ entry.Value }}</code>
                        </div>
                      }
                    </div>
                  </details>
                }
              </div>

              <!-- Level 3: Opt-In Under the Hood Technical Inspector (STRICTLY OFF by Default) -->
              @if (UnderTheHoodEnabled) {
                <section id="mj-overview-tech-inspector" class="mj-tech-inspector" aria-label="Technical Architecture Details">
                  <div class="mj-tech-inspector-head">
                    <span><i class="fa-solid fa-code" aria-hidden="true"></i> Under the Hood</span>
                    <span class="mj-mono-code">Live RLS</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Provider</span>
                    <span class="mj-mono-code">{{ ActiveTechnicalProviderSummary.DriverClassName }}</span>
                  </div>
                  @if (PageDossier?.MatchedEntityName) {
                    <div class="mj-tech-kv">
                      <span class="mj-tech-k">Entity</span>
                      <span class="mj-mono-code">{{ PageDossier?.MatchedEntityName }}</span>
                    </div>
                  }
                  @if (PageDossier?.LookupError) {
                    <div class="mj-tech-kv">
                      <span class="mj-tech-k">Lookup Error</span>
                      <span class="mj-mono-code">{{ PageDossier?.LookupError }}</span>
                    </div>
                  }
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Rule</span>
                    <span class="mj-mono-code">{{ ActiveTechnicalProviderSummary.RuleSummary }}</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Contract</span>
                    <span class="mj-mono-code">BaseExtensionContextProvider</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Packages</span>
                    <span class="mj-mono-code">{{ ActiveTechnicalPackageSlugs }}</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Permissions</span>
                    <span class="mj-mono-code">CWS activeTab · User RLS</span>
                  </div>
                </section>
              }
            }
          </div>
        }

        <!-- TAB 2: AGENT (Mounts standard @memberjunction/ng-conversations directly — ZERO iframe, ZERO MJExplorer shell) -->
        <div class="mj-agent-pane" [hidden]="ActiveTab !== 'chat'">
          <!-- Compact Page Context & Handoff Strip -->
          <div class="mj-agent-context-strip">
            <div class="mj-agent-context-meta">
              <span
                class="mj-agent-context-dot"
                [class.paused]="ExposureMode === 'none'"
                aria-hidden="true"
              ></span>
              <span class="mj-agent-context-label" [title]="ActiveTabUrl">
                @if (ExposureMode === 'none') {
                  <strong>Paused</strong>
                  <span class="mj-agent-tools-count"> · Not viewing this tab</span>
                } @else {
                  <strong>Viewing: {{ PageDossier?.DisplayName || ActiveHostLabel }}</strong>
                  @if (PageDossier?.MatchedInMJ) {
                    <span class="mj-agent-tools-count"> · Linked</span>
                  }
                }
              </span>
            </div>
            <div class="mj-agent-context-actions">
              @if (IsProviderReady) {
                <button
                  type="button"
                  class="mj-strip-btn"
                  title="Start a new conversation"
                  (click)="OnStartNewConversation()"
                >
                  <i class="fa-solid fa-plus" aria-hidden="true"></i>
                  <span>New</span>
                </button>
              }
              <button
                type="button"
                class="mj-strip-btn"
                [title]="'Open in ' + PortalDisplayName"
                (click)="OnResumeConversationInExplorer()"
              >
                <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
                <span>{{ PortalDisplayName }}</span>
              </button>
            </div>
          </div>

          @if (IsProviderReady && CurrentUser) {
            <div class="mj-conversations-host">
              <mj-conversation-chat-area
                [Provider]="Provider"
                [environmentId]="EnvironmentId"
                [currentUser]="CurrentUser"
                [conversationId]="ActiveConversationId"
                [conversation]="ActiveConversation"
                [isNewConversation]="IsNewConversation"
                [pendingMessage]="PendingMessage"
                [pendingAttachments]="PendingAttachments"
                [pendingMessageConversationId]="PendingMessageConversationId"
                [linkedEntityId]="MatchedEntityId"
                [linkedRecordId]="PageDossier?.MatchedRecordID ?? null"
                [overlayMode]="true"
                [showExportButton]="false"
                [showShareButton]="false"
                [showArtifactIndicator]="true"
                [assistantDisplayName]="BrandProfile.AssistantDisplayName"
                [appContext]="AgentAppContext"
                [emptyStateGreeting]="EmptyStateGreeting"
                (conversationCreated)="OnConversationCreated($event)"
                (conversationRenamed)="OnConversationRenamed($event)"
                (pendingMessageConsumed)="OnPendingMessageConsumed()"
                (openEntityRecord)="OnOpenEntityRecordFromChat($event)"
              ></mj-conversation-chat-area>
            </div>
          } @else if (IsConnectingProvider) {
            <div class="mj-agent-placeholder">
              <div class="mj-spinner" aria-hidden="true"></div>
              <strong>Connecting {{ BrandProfile.AssistantDisplayName }} to {{ PlatformDisplayName }}...</strong>
              <p>Loading entity metadata and conversation workspace from {{ ConnectedServerUrl }}.</p>
            </div>
          } @else if (IsSignedIn && SyncedLightweightMessages.length > 0) {
            <!-- Lightweight RunViews-only mode (used when connected to a minimal RunViews test endpoint without full GetAllMetadata) -->
            <div class="mj-tab-scroll">
              <section class="mj-card">
                <div class="mj-facet-header">
                  <div>
                    <div class="mj-facet-app">Synced {{ PortalDisplayName }} Conversation</div>
                    <h3 class="mj-facet-title">{{ ActiveConversationName || 'Active Conversation' }}</h3>
                  </div>
                  <span class="mj-badge mj-badge-success">Live Sync</span>
                </div>
                <div class="mj-synced-messages">
                  @for (msg of SyncedLightweightMessages; track msg.ID) {
                    <div class="mj-synced-bubble" [class.mj-synced-user]="msg.Role === 'User'">
                      <div class="mj-synced-role">{{ msg.Role === 'User' ? 'You' : BrandProfile.AssistantDisplayName }}</div>
                      <div class="mj-synced-text">{{ msg.Message }}</div>
                    </div>
                  }
                </div>
              </section>
            </div>
          } @else if (IsSignedIn) {
            <div class="mj-agent-placeholder">
              <i class="fa-solid fa-rotate mj-placeholder-icon" aria-hidden="true"></i>
              <strong>Reconnect {{ BrandProfile.AssistantDisplayName }} Workspace</strong>
              <p>
                {{ ProviderConnectionError || ('Your saved token expired or the server restarted. Refresh your active session from ' + PortalDisplayName + '.') }}
              </p>
              <button
                type="button"
                class="mj-ext-btn mj-ext-btn-primary"
                (click)="OnSyncFromMjExplorerTab()"
              >
                <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                <span>Refresh Session from {{ PortalDisplayName }}</span>
              </button>
            </div>
          } @else {
            <div class="mj-agent-placeholder">
              <i class="fa-solid fa-comments mj-placeholder-icon" aria-hidden="true"></i>
              <strong>Meet {{ BrandProfile.AssistantDisplayName }}</strong>
              <p>
                Sign in once to chat or talk by voice right alongside any webpage.
              </p>
              <button
                type="button"
                class="mj-ext-btn mj-ext-btn-primary"
                (click)="OnSyncFromMjExplorerTab()"
              >
                <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                <span>Sign In via {{ PortalDisplayName }}</span>
              </button>
            </div>
          }
        </div>

        <!-- TAB 3: INBOX (Unified Inbox v3 Capture with Only Me / Share With Team + 10s Undo) -->
        @if (ActiveTab === 'inbox') {
          <div class="mj-tab-scroll">
            @if (!IsConnectedAppEnabled('mj-inbox')) {
              <section class="mj-card mj-paused-card">
                <strong class="mj-card-kicker">Unified Inbox is paused</strong>
                @if (IsConnectedAppAllowedByPolicy('mj-inbox')) {
                  <p class="mj-card-body-copy">
                    Turn on <strong>Unified Inbox</strong> in Connected Apps to save emails and web pages directly to your records.
                  </p>
                  <div class="mj-top-gap">
                    <button
                      type="button"
                      class="mj-ext-btn mj-ext-btn-primary mj-ext-btn-hero"
                      (click)="OnEnableConnectedApp('mj-inbox')"
                    >
                      Turn On Unified Inbox
                    </button>
                  </div>
                } @else {
                  <p class="mj-card-body-copy">
                    Unified Inbox is disabled by your workspace configuration.
                  </p>
                }
              </section>
            } @else {
              <section id="mj-inbox-capture-card" class="mj-card">
                <div class="mj-facet-header">
                  <span class="mj-inbox-kicker">{{ InboxCaptureHeading }}</span>
                  <span id="mj-inbox-target-badge" class="mj-badge mj-badge-success">{{ InboxCaptureTargetLabel }}</span>
                </div>
                <div class="mj-inbox-subject">{{ InboxCaptureSubject }}</div>
                @if (PendingInboxCaptureTarget) {
                  <p id="mj-inbox-target-hint" class="mj-card-body-copy">
                    Linked record: <strong>{{ InboxCaptureTargetLabel }}</strong>
                  </p>
                }

                <div class="mj-inline-seg" role="group" aria-label="Capture Visibility">
                  <button
                    type="button"
                    class="mj-inline-seg-btn"
                    data-capture-mode="private"
                    [attr.aria-pressed]="InboxCaptureMode === 'private' ? 'true' : 'false'"
                    (click)="SetInboxCaptureMode('private')"
                  >
                    Only Me
                  </button>
                  <button
                    type="button"
                    class="mj-inline-seg-btn"
                    [class.mj-inline-seg-unavailable]="!IsTeamInboxSharingAvailable"
                    data-capture-mode="shared"
                    [disabled]="!IsTeamInboxSharingAvailable"
                    [attr.aria-disabled]="!IsTeamInboxSharingAvailable ? 'true' : null"
                    [title]="IsTeamInboxSharingAvailable ? 'Share this capture with your workspace team' : 'Team sharing is not yet available on this workspace'"
                    [attr.aria-pressed]="InboxCaptureMode === 'shared' ? 'true' : 'false'"
                    (click)="SetInboxCaptureMode('shared')"
                  >
                    <span>Share With Team</span>
                    @if (!IsTeamInboxSharingAvailable) {
                      <span class="mj-seg-unavailable-tag">Unavailable</span>
                    }
                  </button>
                </div>

                <button
                  id="mj-btn-inbox-capture"
                  type="button"
                  class="mj-ext-btn mj-ext-btn-primary mj-ext-btn-hero"
                  [disabled]="!CanCaptureToInbox"
                  (click)="OnCaptureCurrentPageToInbox()"
                >
                  <i class="fa-solid fa-inbox" aria-hidden="true"></i>
                  <span>Save to Record &amp; Inbox</span>
                </button>
                @if (!CanPersistWorkspaceActions) {
                  <p id="mj-inbox-auth-hint" class="mj-card-body-copy mj-top-gap">
                    Sign in to {{ PlatformDisplayName }} to save pages to your Unified Inbox.
                  </p>
                } @else if (InboxCaptureMode === 'shared' && !IsTeamInboxSharingAvailable) {
                  <p id="mj-inbox-shared-hint" class="mj-card-body-copy mj-top-gap">
                    Team sharing is not yet enabled on this workspace. Switch to <strong>Only Me</strong> to save to your Inbox.
                  </p>
                } @else if (!HasCapturablePage) {
                  <p id="mj-inbox-no-page-hint" class="mj-card-body-copy mj-top-gap">
                    {{ InboxNoPageHint }}
                  </p>
                }
              </section>

              <div class="mj-drawer-section-label">
                Recent Captures ({{ CapturedInboxItems.length }})
              </div>

              @if (CapturedInboxItems.length === 0) {
                <section class="mj-card mj-muted-card">
                  <p class="mj-card-body-copy">
                    Save an email thread or webpage above. Every capture supports a 10-second undo.
                  </p>
                </section>
              } @else {
                @for (item of CapturedInboxItems; track item.CaptureID) {
                  <article class="mj-card mj-inbox-item-card">
                    <div class="mj-inbox-item-head">
                      <span class="mj-inbox-sender">{{ item.SenderOrSite }}</span>
                      <span class="mj-inbox-time">{{ item.TimeLabel }}</span>
                    </div>
                    <div class="mj-inbox-item-subject">{{ item.Subject }}</div>
                    <div class="mj-inbox-item-foot">
                      <div class="mj-inbox-pills">
                        <span class="mj-badge mj-badge-neutral">{{ item.Channel }}</span>
                        <span class="mj-badge mj-badge-info">{{ item.EntityLabel }}</span>
                      </div>
                      @if (CanUndoInboxCaptureItem(item.CaptureID)) {
                        <button
                          type="button"
                          class="mj-ext-btn mj-ext-btn-xs mj-ext-btn-primary"
                          [attr.data-undo-capture]="item.CaptureID"
                          (click)="OnUndoInboxCapture(item.CaptureID)"
                        >
                          Undo
                        </button>
                      } @else {
                        <span class="mj-inbox-vis">{{ item.VisibilityLabel }}</span>
                      }
                    </div>
                  </article>
                }
              }

              @if (UnderTheHoodEnabled) {
                <section class="mj-tech-inspector" aria-label="Inbox Technical Details">
                  <div class="mj-tech-inspector-head">
                    <span><i class="fa-solid fa-code" aria-hidden="true"></i> Under the Hood</span>
                    <span class="mj-mono-code">Live RLS</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Provider</span>
                    <span class="mj-mono-code">InboxCaptureProvider</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Capture Payload</span>
                    <span class="mj-mono-code">{{ InboxCaptureMode === 'private' ? 'PrivateLink' : 'SharedSnapshot' }}</span>
                  </div>
                  <div class="mj-tech-kv">
                    <span class="mj-tech-k">Undo Window</span>
                    <span class="mj-mono-code">10s Undo Hold</span>
                  </div>
                </section>
              }
            }
          </div>
        }

        <!-- TAB 4: GUIDE (Friendly Step-by-Step Walkthroughs & Interactive Guides) -->
        @if (ActiveTab === 'guide') {
          <div class="mj-tab-scroll">
            @if (!IsConnectedAppEnabled('mj-coach-marks')) {
              <section class="mj-card mj-paused-card">
                <strong class="mj-card-kicker">Interactive Guides are paused</strong>
                @if (IsConnectedAppAllowedByPolicy('mj-coach-marks')) {
                  <p class="mj-card-body-copy">
                    Turn on <strong>Interactive Guides</strong> in Connected Apps for step-by-step walkthroughs on web portals.
                  </p>
                  <div class="mj-top-gap">
                    <button
                      type="button"
                      class="mj-ext-btn mj-ext-btn-primary mj-ext-btn-hero"
                      (click)="OnEnableConnectedApp('mj-coach-marks')"
                    >
                      Turn On Interactive Guides
                    </button>
                  </div>
                } @else {
                  <p class="mj-card-body-copy">
                    Interactive Guides are disabled by your workspace configuration.
                  </p>
                }
              </section>
            } @else {
              <!-- Friendly Step-by-Step Walkthrough Card -->
              <section id="mj-guided-playbooks-card" class="mj-card mj-playbook-picker-card">
                @if (EffectiveGuidePlaybooks.length > 1) {
                  <div class="mj-playbook-tabs">
                    @for (pb of EffectiveGuidePlaybooks; track pb.Id) {
                      <button
                        type="button"
                        class="mj-ext-btn mj-ext-btn-xs"
                        [class.mj-ext-btn-primary]="EffectiveSelectedPlaybook?.Id === pb.Id"
                        (click)="SelectPlaybook(pb)"
                      >
                        {{ pb.Name }}
                      </button>
                    }
                  </div>
                }
                <mj-extension-playbook-stepper
                  [Provider]="Provider"
                  [Playbook]="EffectiveSelectedPlaybook"
                  [HostLabel]="ActiveHostLabel"
                  [PlatformDisplayName]="PlatformDisplayName"
                  [ActiveStepIndex]="ActivePlaybookStepIndex"
                  (ExecuteStep)="OnExecutePlaybookStep($event)"
                ></mj-extension-playbook-stepper>
              </section>

              <!-- Contextual Quick Actions -->
              <section id="mj-contextual-actions-card" class="mj-card">
                <div class="mj-facet-header">
                  <div>
                    <div class="mj-facet-app">{{ PlatformDisplayName }}</div>
                    <h2 class="mj-facet-title">Quick Actions</h2>
                  </div>
                  <span class="mj-badge mj-badge-info">{{ ActiveHostLabel }}</span>
                </div>
                <div class="mj-toolbar-actions mj-top-gap">
                  @for (act of ContextualQuickActions; track act.Id) {
                    <button
                      type="button"
                      class="mj-ext-btn mj-ext-btn-compact"
                      [class.mj-ext-btn-primary]="act.Id === 'summarize-page'"
                      (click)="OnRunContextualQuickAction(act)"
                    >
                      <i [class]="act.IconClass" aria-hidden="true"></i>
                      <span>{{ act.Label }}</span>
                    </button>
                  }
                </div>
              </section>

              <!-- Level 3 ONLY: Grounded Interactive Elements Inspector -->
              @if (UnderTheHoodEnabled) {
                <section id="mj-grounded-elements-card" class="mj-card">
                  <div class="mj-facet-header">
                    <div>
                      <div class="mj-facet-app">CoachMarkPlaybookProvider · Priority 30</div>
                      <h2 class="mj-facet-title">Grounded Elements on {{ ActiveHostLabel }}</h2>
                    </div>
                    <span class="mj-badge mj-badge-neutral">
                      {{ FilteredInteractiveElements.length }} / {{ GroundedElementCount }}
                    </span>
                  </div>

                  <div class="mj-toolbar-actions">
                    <button type="button" class="mj-ext-btn mj-ext-btn-xs mj-ext-btn-primary" (click)="ScanActiveTab()">
                      <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                      <span>Rescan Tab</span>
                    </button>
                    <button type="button" class="mj-ext-btn mj-ext-btn-xs" (click)="OnSpotlightPrimaryElement()">
                      <i class="fa-solid fa-bullseye" aria-hidden="true"></i>
                      <span>Spotlight #0</span>
                    </button>
                    <button type="button" class="mj-ext-btn mj-ext-btn-xs" (click)="OnClearSpotlights()">
                      <i class="fa-solid fa-eraser" aria-hidden="true"></i>
                      <span>Clear Highlights</span>
                    </button>
                  </div>

                  @if (ExposureMode === 'none') {
                    <p class="mj-card-body-copy mj-top-gap">
                      Page perception is paused. Re-enable page reading in Connected Apps &amp; Settings to inspect elements.
                    </p>
                  } @else if (GroundedElementCount === 0) {
                    <p class="mj-card-body-copy mj-top-gap">
                      No interactive elements captured yet. Focus a webpage tab and click <strong>Rescan Tab</strong>.
                    </p>
                  } @else {
                    <search class="mj-elements-search mj-top-gap">
                      <label class="mj-field-label" for="mj-filter-elements-input">
                        Filter elements on {{ ActiveHostLabel }}
                      </label>
                      <input
                        id="mj-filter-elements-input"
                        name="elementFilter"
                        type="search"
                        class="mj-input"
                        [value]="ElementSearchQuery"
                        (input)="OnElementSearchInput($event)"
                        placeholder="Search buttons, links, inputs..."
                        autocorrect="off"
                        autocapitalize="off"
                        spellcheck="false"
                      />
                      <div class="mj-role-filter-row" role="group" aria-label="Filter by element role">
                        <button
                          type="button"
                          class="mj-ext-btn mj-ext-btn-xs"
                          [class.mj-ext-btn-primary]="ElementRoleFilter === 'all'"
                          (click)="SetElementRoleFilter('all')"
                        >
                          All ({{ GroundedElementCount }})
                        </button>
                        <button
                          type="button"
                          class="mj-ext-btn mj-ext-btn-xs"
                          [class.mj-ext-btn-primary]="ElementRoleFilter === 'button'"
                          (click)="SetElementRoleFilter('button')"
                        >
                          Buttons
                        </button>
                        <button
                          type="button"
                          class="mj-ext-btn mj-ext-btn-xs"
                          [class.mj-ext-btn-primary]="ElementRoleFilter === 'link'"
                          (click)="SetElementRoleFilter('link')"
                        >
                          Links
                        </button>
                        <button
                          type="button"
                          class="mj-ext-btn mj-ext-btn-xs"
                          [class.mj-ext-btn-primary]="ElementRoleFilter === 'input'"
                          (click)="SetElementRoleFilter('input')"
                        >
                          Inputs
                        </button>
                      </div>
                    </search>

                    @if (FilteredInteractiveElements.length === 0) {
                      <p class="mj-card-body-copy mj-top-gap">
                        No elements match "{{ ElementSearchQuery }}" in filter <code>{{ ElementRoleFilter }}</code>.
                      </p>
                    } @else {
                      <ul class="mj-grounded-element-list">
                        @for (el of FilteredInteractiveElements; track el.Index) {
                          <li class="mj-grounded-element-item">
                            <div class="mj-grounded-element-info">
                              <div class="mj-grounded-element-header">
                                <span class="mj-el-idx-pill">#{{ el.Index }}</span>
                                <span class="mj-el-role-pill">{{ el.Role }}</span>
                                @if (el.Scope) {
                                  <span class="mj-el-scope-text">{{ el.Scope }}</span>
                                }
                              </div>
                              <div class="mj-grounded-element-name">{{ GetElementDisplayLabel(el) }}</div>
                            </div>
                            <div class="mj-grounded-element-actions">
                              <button
                                type="button"
                                class="mj-ext-btn mj-ext-btn-xs"
                                title="Highlight element on page"
                                (click)="OnSpotlightElement(el)"
                              >
                                Spotlight
                              </button>
                              <button
                                type="button"
                                class="mj-ext-btn mj-ext-btn-xs"
                                [disabled]="el.Disabled"
                                title="Click element on active tab"
                                (click)="OnClickGroundedElement(el)"
                              >
                                Click
                              </button>
                              <button
                                type="button"
                                class="mj-ext-btn mj-ext-btn-xs"
                                title="Ask assistant about this element"
                                (click)="OnAskAgentAboutElement(el)"
                              >
                                Ask
                              </button>
                            </div>
                          </li>
                        }
                      </ul>
                    }
                  }
                </section>
              }
            }
          </div>
        }
      </main>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        height: 100%;
        font-family: var(
          --mj-font-family,
          Inter,
          -apple-system,
          BlinkMacSystemFont,
          'Segoe UI',
          Roboto,
          system-ui,
          sans-serif
        );
      }
      button,
      input,
      select,
      textarea {
        font-family: inherit;
      }
      .mj-sidepanel-shell {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100vh;
        overflow: hidden;
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-family: var(
          --mj-font-family,
          Inter,
          -apple-system,
          BlinkMacSystemFont,
          'Segoe UI',
          Roboto,
          system-ui,
          sans-serif
        );
      }
      .mj-sidepanel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 12px;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-card);
        flex-shrink: 0;
      }
      .mj-brand-identity {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }
      .mj-brand-mark {
        width: 28px;
        height: 28px;
        border-radius: 7px;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
        font-size: 11px;
        font-weight: 800;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        overflow: hidden;
      }
      .mj-brand-mark-img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        display: block;
      }
      .mj-brand-copy {
        min-width: 0;
        flex: 1;
      }
      .mj-brand-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        overflow: hidden;
      }
      .mj-sidepanel-title {
        margin: 0;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: -0.01em;
        white-space: nowrap;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        flex-shrink: 1;
      }
      .mj-sidepanel-tagline {
        margin: 1px 0 0;
        font-size: 10.5px;
        color: var(--mj-text-secondary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mj-host-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 600;
        padding: 1.5px 6px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-brand-primary);
        max-width: 110px;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mj-header-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
      }
      .mj-status-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: var(--mj-status-success);
        display: inline-block;
        flex-shrink: 0;
      }
      .mj-auth-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11px;
        font-weight: 600;
        line-height: 1.2;
        padding: 4px 9px;
        border-radius: 999px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-primary);
        cursor: pointer;
        max-width: 132px;
        white-space: nowrap;
        overflow: hidden;
      }
      .mj-auth-pill-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-auth-pill.connected {
        background: var(--mj-status-success-bg);
        border-color: var(--mj-status-success);
        color: var(--mj-status-success-text);
      }
      .mj-icon-btn {
        width: 27px;
        height: 27px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-secondary);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11.5px;
        padding: 0;
        flex-shrink: 0;
        transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
      }
      .mj-icon-btn:hover {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
      }
      .mj-drawer {
        display: none;
        flex-direction: column;
        gap: 8px;
        padding: 10px 12px;
        background: var(--mj-bg-surface-sunken);
        border-bottom: 1px solid var(--mj-border-default);
        flex-shrink: 0;
      }
      .mj-drawer.open {
        display: flex;
      }
      .mj-drawer-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 8px;
      }
      .mj-drawer-title {
        font-size: 12px;
      }
      .mj-drawer-copy {
        margin: 0;
        font-size: 11px;
        line-height: 1.4;
        color: var(--mj-text-secondary);
      }
      .mj-signed-in-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 6px;
        background: var(--mj-status-success-bg);
        border: 1px solid var(--mj-status-success);
        color: var(--mj-status-success-text);
        font-size: 11px;
      }
      .mj-signed-in-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-catalog-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .mj-oauth-section {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-oauth-buttons {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .mj-oauth-divider {
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-mdm-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 6px;
        font-size: 11px;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info);
      }
      .mj-permission-row {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .mj-advanced-details {
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-advanced-summary {
        cursor: pointer;
        font-weight: 600;
        user-select: none;
      }
      .mj-advanced-body {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 8px;
      }
      .mj-local-dev-box {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px;
        border-radius: 8px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
      }
      .mj-local-dev-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .mj-local-dev-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 6px;
        align-items: center;
      }
      .mj-field-label {
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }
      .mj-input,
      .mj-select {
        width: 100%;
        min-width: 0;
        max-width: 100%;
        font-family: inherit;
        font-size: 12px;
        padding: 6px 8px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
      }
      .mj-trust-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 6px;
      }
      .mj-el-counter {
        font-size: 10px;
        color: var(--mj-text-secondary);
      }
      .mj-nav-tabs {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 4px;
        padding: 5px 10px;
        background: var(--mj-bg-surface-sunken);
        border-bottom: 1px solid var(--mj-border-default);
        flex-shrink: 0;
      }
      .mj-nav-tab {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 6px 4px;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        text-align: center;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--mj-text-secondary);
        cursor: pointer;
      }
      .mj-nav-tab.active {
        background: var(--mj-bg-surface);
        color: var(--mj-brand-primary);
        border-color: var(--mj-border-default);
        box-shadow: var(--mj-shadow-sm);
      }
      .mj-main-viewport {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .mj-tab-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .mj-agent-pane {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .mj-agent-context-strip {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
        font-size: 11.5px;
        line-height: 1.3;
        flex-shrink: 0;
      }
      .mj-agent-context-meta {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1;
      }
      .mj-agent-context-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: var(--mj-status-success);
        flex-shrink: 0;
      }
      .mj-agent-context-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--mj-text-primary);
        font-weight: 500;
      }
      .mj-agent-tools-count {
        color: var(--mj-text-secondary);
        font-weight: 400;
        font-size: 11px;
      }
      .mj-agent-context-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
      }
      .mj-strip-btn {
        font-family: inherit;
        font-size: 11px;
        font-weight: 600;
        line-height: 1.2;
        letter-spacing: -0.005em;
        padding: 4px 8px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        white-space: nowrap;
        transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
      }
      .mj-strip-btn i {
        font-size: 10px;
        color: var(--mj-brand-primary);
      }
      .mj-strip-btn:hover {
        background: var(--mj-bg-surface-sunken);
        border-color: var(--mj-brand-primary);
        color: var(--mj-brand-primary);
      }
      .mj-conversations-host {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .mj-conversations-host ::ng-deep mj-conversation-chat-area {
        flex: 1;
        min-height: 0;
        height: 100%;
        display: flex;
        flex-direction: column;
      }
      .mj-agent-placeholder {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 10px;
        padding: 24px 18px;
        color: var(--mj-text-secondary);
        font-size: 12px;
        line-height: 1.45;
      }
      .mj-placeholder-icon {
        font-size: 28px;
        color: var(--mj-brand-primary);
      }
      .mj-spinner {
        width: 22px;
        height: 22px;
        border-radius: 999px;
        border: 2.5px solid var(--mj-border-default);
        border-top-color: var(--mj-brand-primary);
        animation: mj-spin 0.8s linear infinite;
      }
      @keyframes mj-spin {
        to {
          transform: rotate(360deg);
        }
      }
      .mj-card {
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md, 10px);
        padding: 12px;
        background: var(--mj-bg-surface-card);
      }
      .mj-muted-card {
        background: var(--mj-bg-surface-sunken);
      }
      .mj-card-kicker {
        display: block;
        font-size: 12px;
        color: var(--mj-text-primary);
      }
      .mj-card-body-copy {
        margin: 4px 0 0;
        font-size: 11px;
        line-height: 1.45;
        color: var(--mj-text-secondary);
      }
      .mj-entity-hero {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin-bottom: 8px;
      }
      .mj-entity-avatar {
        width: 36px;
        height: 36px;
        border-radius: 9px;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
        font-weight: 800;
        font-size: 13px;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .mj-entity-hero-body {
        min-width: 0;
        flex: 1;
      }
      .mj-entity-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .mj-entity-name {
        margin: 0;
        font-size: 14px;
        font-weight: 700;
      }
      .mj-entity-sub {
        margin: 2px 0 0;
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-kv-row {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        padding: 4px 0;
        border-bottom: 1px dashed var(--mj-border-default);
      }
      .mj-kv-key {
        color: var(--mj-text-secondary);
        flex-shrink: 0;
      }
      .mj-kv-val {
        font-weight: 600;
        text-align: right;
        word-break: break-word;
      }
      .mj-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10px;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 999px;
      }
      .mj-badge-success {
        background: var(--mj-status-success-bg);
        color: var(--mj-status-success-text);
      }
      .mj-badge-info {
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
      }
      .mj-badge-warn {
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
      }
      .mj-badge-neutral {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }
      .mj-ext-btn {
        font-family: inherit;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.25;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .mj-ext-btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .mj-ext-btn-compact {
        padding: 4px 7px;
        font-size: 11px;
      }
      .mj-ext-btn-xs {
        padding: 3px 7px;
        font-size: 11px;
      }
      .mj-ext-btn-primary {
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
        border-color: var(--mj-brand-primary);
      }
      .mj-ext-btn-hero {
        width: 100%;
        justify-content: center;
        padding: 8px 12px;
        font-size: 12.5px;
        font-weight: 700;
      }
      .mj-toolbar-actions {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
      }
      .mj-top-gap {
        margin-top: 10px;
      }
      .mj-facet-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 6px;
      }
      .mj-facet-app {
        font-size: 10px;
        font-weight: 700;
        color: var(--mj-text-secondary);
        text-transform: uppercase;
      }
      .mj-facet-title {
        margin: 0;
        font-size: 13px;
        font-weight: 700;
      }
      .mj-facet-item {
        padding: 7px 9px;
        border-radius: 7px;
        background: var(--mj-bg-surface-sunken);
        margin-top: 6px;
        font-size: 12px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
      }
      .mj-facet-item-title {
        font-weight: 600;
      }
      .mj-facet-item-sub {
        font-size: 11px;
        color: var(--mj-text-secondary);
      }
      .mj-signals-details {
        font-size: 12px;
      }
      .mj-signals-summary {
        cursor: pointer;
        font-weight: 600;
        color: var(--mj-brand-primary);
      }
      .mj-signals-list {
        margin-top: 8px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .mj-signal-line {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
        min-width: 0;
      }
      .mj-signal-line code {
        overflow-wrap: anywhere;
        text-align: right;
      }
      .mj-sensitive-banner {
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
        font-size: 11px;
        border: 1px solid var(--mj-status-warning);
      }
      .mj-status-toast {
        margin: 6px 12px 0;
        padding: 7px 10px;
        border-radius: 6px;
        font-size: 11px;
        background: var(--mj-status-info-bg);
        color: var(--mj-status-info-text);
        border: 1px solid var(--mj-status-info);
        flex-shrink: 0;
      }
      .mj-host-permission-banner {
        margin: 6px 12px 0;
        padding: 8px 10px;
        border-radius: 8px;
        font-size: 11px;
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
        border: 1px solid var(--mj-status-warning);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-shrink: 0;
      }
      .mj-host-permission-banner-muted {
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        border: 1px solid var(--mj-border-default);
      }
      .mj-host-permission-copy {
        flex: 1;
        min-width: 0;
        line-height: 1.35;
      }
      .mj-playbook-picker-card {
        padding: 0;
        overflow: hidden;
      }
      .mj-playbook-tabs {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        padding: 10px 12px;
        border-bottom: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
      }
      .mj-synced-messages {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 8px;
      }
      .mj-synced-bubble {
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--mj-bg-surface-sunken);
        font-size: 12px;
      }
      .mj-synced-bubble.mj-synced-user {
        background: var(--mj-brand-accent-subtle);
      }
      .mj-synced-role {
        font-size: 10px;
        font-weight: 700;
        color: var(--mj-text-secondary);
        margin-bottom: 2px;
      }
      .mj-synced-text {
        white-space: pre-wrap;
      }
      .mj-agent-context-dot.paused {
        background: var(--mj-text-muted);
      }
      .mj-elements-search {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-role-filter-row {
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
      }
      .mj-grounded-element-list {
        list-style: none;
        margin: 8px 0 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 290px;
        overflow-y: auto;
      }
      .mj-grounded-element-item {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 8px 9px;
        border-radius: 7px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface-sunken);
      }
      .mj-grounded-element-info {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .mj-grounded-element-header {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .mj-el-idx-pill {
        font-size: 10px;
        font-weight: 700;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
      }
      .mj-el-role-pill {
        font-size: 10px;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 4px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
      }
      .mj-el-scope-text {
        font-size: 10px;
        color: var(--mj-text-secondary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 150px;
      }
      .mj-grounded-element-name {
        font-size: 11.5px;
        font-weight: 600;
        color: var(--mj-text-primary);
        word-break: break-word;
      }
      .mj-grounded-element-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: wrap;
      }
      .mj-settings-gear-btn {
        position: relative;
      }
      .mj-settings-gear-btn.active {
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
        color: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
      }
      .mj-icon-active-dot {
        position: absolute;
        top: 3px;
        right: 3px;
        width: 5px;
        height: 5px;
        border-radius: 999px;
        background: var(--mj-brand-primary);
      }
      .mj-tech-chip {
        font-family: var(--mj-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 9.5px;
        font-weight: 700;
        padding: 1.5px 6px;
        border-radius: 5px;
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
        color: var(--mj-brand-primary);
        border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 38%, transparent);
        white-space: nowrap;
        flex-shrink: 0;
      }
      .mj-connected-apps-drawer {
        max-height: 76vh;
        overflow-y: auto;
      }
      .mj-drawer-title-group {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .mj-connected-apps-list {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .mj-app-row-card {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 11px;
        border-radius: 10px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
      }
      .mj-app-row-dashed {
        border-style: dashed;
        border-color: var(--mj-brand-primary);
      }
      .mj-app-row-main {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        min-width: 0;
        flex: 1;
      }
      .mj-app-icon-box {
        width: 28px;
        height: 28px;
        border-radius: 7px;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-brand-primary);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        flex-shrink: 0;
      }
      .mj-app-row-copy {
        min-width: 0;
        flex: 1;
      }
      .mj-app-friendly-name {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--mj-text-primary);
        line-height: 1.3;
      }
      .mj-app-friendly-desc {
        font-size: 11px;
        color: var(--mj-text-secondary);
        line-height: 1.35;
        margin-top: 2px;
      }
      .mj-app-tech-meta {
        margin-top: 6px;
        padding-top: 6px;
        border-top: 1px dashed var(--mj-border-default);
      }
      .mj-app-tech-sub {
        font-size: 10px;
        color: var(--mj-text-muted);
        margin-top: 2px;
        word-break: break-word;
      }
      .mj-drawer-section-label {
        font-size: 11px;
        font-weight: 700;
        color: var(--mj-text-muted);
        margin: 6px 2px 2px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .mj-switch-btn {
        width: 36px;
        height: 20px;
        border-radius: 999px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-strong, var(--mj-border-default));
        position: relative;
        flex-shrink: 0;
        padding: 0;
        cursor: pointer;
        transition: background 0.16s ease, border-color 0.16s ease;
      }
      .mj-switch-btn[aria-checked='true'] {
        background: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
      }
      .mj-switch-thumb {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--mj-brand-on-primary);
        transition: transform 0.16s ease;
      }
      .mj-switch-btn[aria-checked='true'] .mj-switch-thumb {
        transform: translateX(16px);
      }
      .mj-hero-card {
        padding: 14px;
      }
      .mj-paused-card {
        text-align: center;
        padding: 20px 14px;
      }
      .mj-sync-status {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 500;
        color: var(--mj-text-muted);
        margin-top: 5px;
      }
      .mj-sync-dot {
        width: 6px;
        height: 6px;
        border-radius: 999px;
        background: var(--mj-status-success);
        flex-shrink: 0;
      }
      .mj-metric-strip {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 8px;
        margin: 10px 0 12px;
      }
      .mj-metric-box {
        padding: 9px 10px;
        border-radius: 9px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
        min-width: 0;
      }
      .mj-metric-label {
        font-size: 10.5px;
        font-weight: 500;
        color: var(--mj-text-muted);
        margin-bottom: 2px;
      }
      .mj-metric-val {
        font-size: 12.5px;
        font-weight: 700;
        color: var(--mj-text-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-metric-sub {
        font-size: 10.5px;
        color: var(--mj-text-secondary);
        margin-top: 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-quick-action-row {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
        margin-top: 8px;
      }
      .mj-secondary-action {
        justify-content: center;
        white-space: nowrap;
      }
      .mj-secondary-action.active {
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
        color: var(--mj-brand-primary);
        border-color: var(--mj-brand-primary);
      }
      .mj-provider-actions-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 8px;
      }
      .mj-provider-action-btn {
        flex: 1 1 auto;
        justify-content: center;
        white-space: nowrap;
      }
      .mj-ext-btn-danger {
        background: var(--mj-status-error-bg);
        color: var(--mj-status-error-text);
        border-color: var(--mj-status-error-border);
      }
      .mj-app-policy-badge {
        display: inline-flex;
        align-items: center;
        margin-left: 6px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 9.5px;
        font-weight: 600;
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-muted);
        border: 1px solid var(--mj-border-default);
      }
      .mj-switch-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .mj-inline-note-form {
        display: flex;
        gap: 6px;
        margin-top: 10px;
      }
      .mj-disclosure-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      details.mj-sp-disclosure {
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        border-radius: 11px;
        overflow: hidden;
      }
      details.mj-sp-disclosure > summary {
        list-style: none;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px;
        cursor: pointer;
        user-select: none;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      details.mj-sp-disclosure > summary::-webkit-details-marker {
        display: none;
      }
      details.mj-sp-disclosure > summary:hover {
        background: var(--mj-bg-surface-sunken);
      }
      .mj-disc-title {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .mj-disc-count {
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-text-muted);
      }
      .mj-disc-slug {
        font-family: var(--mj-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 10px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
        padding: 1px 6px;
        border-radius: 5px;
      }
      .mj-disc-preview {
        margin-left: auto;
        font-size: 11px;
        font-weight: 500;
        color: var(--mj-text-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mj-disc-body {
        padding: 8px 12px 11px;
        border-top: 1px solid var(--mj-border-default);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .mj-disc-item {
        padding-bottom: 6px;
        border-bottom: 1px solid var(--mj-border-default);
      }
      .mj-disc-item:last-child {
        padding-bottom: 0;
        border-bottom: none;
      }
      .mj-note-meta {
        font-size: 10.5px;
        font-weight: 600;
        color: var(--mj-text-muted);
      }
      .mj-note-text {
        font-size: 12px;
        color: var(--mj-text-primary);
        margin-top: 2px;
        line-height: 1.4;
      }
      .mj-tech-inspector {
        padding: 11px 12px;
        border-radius: 10px;
        background: color-mix(in srgb, var(--mj-brand-primary) 7%, var(--mj-bg-surface-card));
        border: 1px dashed color-mix(in srgb, var(--mj-brand-primary) 45%, transparent);
        font-size: 11px;
      }
      .mj-tech-inspector-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 7px;
        font-weight: 700;
        color: var(--mj-brand-primary);
      }
      .mj-tech-kv {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 0;
        border-bottom: 1px solid var(--mj-border-default);
      }
      .mj-tech-kv:last-child {
        border-bottom: none;
        padding-bottom: 0;
      }
      .mj-tech-k {
        color: var(--mj-text-muted);
        flex-shrink: 0;
      }
      .mj-mono-code {
        font-family: var(--mj-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
        font-size: 10.5px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        text-align: right;
        word-break: break-word;
      }
      .mj-status-toast {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .mj-toast-copy {
        flex: 1;
        min-width: 0;
      }
      .mj-inbox-kicker {
        font-size: 12px;
        font-weight: 700;
        color: var(--mj-brand-primary);
      }
      .mj-inbox-subject {
        font-size: 13px;
        font-weight: 600;
        line-height: 1.35;
        margin-bottom: 10px;
        color: var(--mj-text-primary);
      }
      .mj-inline-seg {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        padding: 3px;
        border-radius: 9px;
        background: var(--mj-bg-surface-sunken);
        border: 1px solid var(--mj-border-default);
        margin-bottom: 10px;
      }
      .mj-inline-seg-btn {
        height: 29px;
        border-radius: 7px;
        border: none;
        background: transparent;
        font-size: 11.5px;
        font-weight: 600;
        color: var(--mj-text-secondary);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
      }
      .mj-inline-seg-btn[aria-pressed='true'] {
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        box-shadow: var(--mj-shadow-sm);
      }
      .mj-inline-seg-btn.mj-inline-seg-unavailable,
      .mj-inline-seg-btn:disabled {
        color: var(--mj-text-disabled);
        cursor: not-allowed;
        opacity: 0.78;
      }
      .mj-seg-unavailable-tag {
        font-size: 9.5px;
        font-weight: 600;
        padding: 1px 5px;
        border-radius: 999px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-subtle);
        color: var(--mj-text-muted);
      }
      .mj-inbox-item-card {
        padding: 10px 12px;
      }
      .mj-inbox-item-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        margin-bottom: 4px;
      }
      .mj-inbox-sender {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mj-inbox-time {
        font-size: 10.5px;
        color: var(--mj-text-muted);
      }
      .mj-inbox-item-subject {
        font-size: 11.5px;
        color: var(--mj-text-secondary);
        line-height: 1.38;
        margin-bottom: 7px;
      }
      .mj-inbox-item-foot {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 6px;
      }
      .mj-inbox-pills {
        display: flex;
        align-items: center;
        gap: 5px;
      }
      .mj-inbox-vis {
        font-size: 10.5px;
        color: var(--mj-text-muted);
      }
    `,
  ],
})
export class ExtensionSidePanelRootComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly ngZone = inject(NgZone, { optional: true });
  private readonly realtimeSession = inject(RealtimeSessionService);
  private readonly agentClient = inject(AgentClientService);
  private readonly brandHydrator = new RuntimeBrandKitHydrator();
  private readonly cascade = new ControlModeCascade();
  private readonly browserChannel = new LocalBrowserChannel();
  private activeBrowserAdapter: IBrowserControlAdapter | null = null;
  private secretVaultPipe: ModelBlindSecretVaultPipe | null = null;
  private sensitivePageGuard = new SensitivePageGuard({
    ExtraBlockedDomains: DEFAULT_BRAND_PROFILE.BlockedDomains ?? [],
  });

  public BrandProfile: ExtensionBrandProfile = DEFAULT_BRAND_PROFILE;
  public IsBootstrapped = false;
  public ActiveTab: SidePanelTabId = 'overview';

  // 3-Level Progressive-Disclosure UX, Dark/Light Theme & Runtime BrandKit State
  private static readonly RECORD_NOTES_SETTING_KEY = 'mj.browserExtension.recordNotes.v1';
  private static readonly CONNECTED_APPS_SETTING_KEY = 'mj.browserExtension.connectedApps.v1';
  private static readonly PENDING_INBOX_CLAIM_STALE_MS = 60_000; // 60s timeout before an abandoned cross-panel commit claim can be reclaimed
  private static readonly PENDING_INBOX_CLAIM_RETRY_MIN_DELAY_MS = 50; // Minimum retry backoff after a stale claim deadline
  private static readonly PENDING_INBOX_CLAIM_RETRY_SKEW_MS = 25; // Clock-skew buffer past the 60s stale claim deadline
  private static readonly PENDING_INBOX_DEDUPE_RETRY_BASE_MS = 2_000; // 2s initial retry backoff after a transient server dedupe lookup failure
  private static readonly PENDING_INBOX_DEDUPE_RETRY_MAX_MS = 60_000; // 60s backoff ceiling between transient server dedupe lookup retries
  private static readonly RESOLVED_INBOX_TOMBSTONE_TTL_MS = 10 * 60_000; // 10m tombstone retention for explicit cross-panel undo/commit/failure signals
  private static readonly LAUNCH_PLAYBOOK_ACTION_PREFIX = 'launch-playbook-';
  private static readonly HERO_NATIVE_ACTION_COMPOSITE_KEYS: ReadonlySet<string> = new Set([
    BuildProviderQuickActionCompositeKey('linkedin-person', 'log-note'),
    BuildProviderQuickActionCompositeKey('linkedin-person', 'save'),
    BuildProviderQuickActionCompositeKey('linkedin-person', 'attach'),
    BuildProviderQuickActionCompositeKey('linkedin-person', 'full-record'),
    BuildProviderQuickActionCompositeKey('company-website-org', 'attach-org'),
    BuildProviderQuickActionCompositeKey('company-website-org', 'full-org-record'),
    BuildProviderQuickActionCompositeKey('inbox-capture', 'inbox-save-private'),
  ]);
  private static readonly WEBMAIL_DEEP_LINK_HOSTS: ReadonlySet<string> = new Set([
    'mail.google.com',
    'outlook.office.com',
    'outlook.live.com',
    'outlook.office365.com',
  ]);
  private static readonly SAFE_WEBMAIL_ROUTE_FRAGMENT_PATTERN =
    /^#(?:inbox|sent|drafts|all|starred|snoozed|imp|label\/|mail\/|category\/|folder\/)[a-zA-Z0-9/_-]*$/i;
  private static readonly GMAIL_SEARCH_THREAD_ID_PATTERN =
    /^(?:(?:FMfcg|KtbxL|WhctK|QgrcJ)[a-zA-Z0-9_-]{4,64}|[0-9a-f]{16})$/;
  public ActiveTheme: SidePanelColorTheme = 'light';
  public UnderTheHoodEnabled = false;
  public ConnectedApps: ConnectedAppProviderItem[] = [];
  public LogNoteOpen = false;
  public InlineNoteDraft = '';
  public IsSavingNote = false;
  public IsSavingFavorite = false;
  public RecentNotes: SidePanelRecentNote[] = [];
  public RecentNotesExpanded = false;
  public InboxCaptureMode: InboxCaptureVisibilityMode = 'private';
  public PendingInboxCaptureTarget: {
    EntityName: string;
    RecordID: string;
    DisplayName: string;
  } | null = null;
  public CapturedInboxItems: SidePanelInboxCaptureItem[] = [];
  public ActiveProviderQuickActions: ExtensionQuickAction[] = [];
  public ExecutingProviderActionKey: string | null = null;
  public ToastUndoLabel = '';
  public ToastUndoCallback: (() => void) | null = null;
  private readonly savedFavoriteIdsByRecordKey = new Map<string, string>();
  private readonly inboxCaptureProvider = new InboxCaptureProvider();
  private readonly coachMarkPlaybookProvider = new CoachMarkPlaybookProvider();
  private readonly panelInstanceId = `panel-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  private readonly pendingRecoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly dedupeRetryAttemptsByCaptureId = new Map<string, number>();
  private readonly pendingInboxEnqueuePromises = new Map<string, Promise<void>>();
  private readonly locallyQueuedCaptureIds = new Set<string>();
  private readonly locallyUndoneCaptureIds = new Set<string>();
  private activeUndoCaptureHandle: UndoableInboxCaptureHandle | null = null;
  private lastHydratedWorkspaceScopeKey: string | null = null;
  private connectedSessionServerUrl: string | null = null;
  private lastSessionIdentityHint: { ServerUrl: string; Email: string; Sub: string } | null = null;
  private userWorkspaceEpoch = 0;
  private runtimeHydratedLogos: RuntimeLoginScreenLogos | null = null;
  private brandHydrationSeq = 0;
  private userOverrodeTheme = false;
  private themeMediaQueryList: MediaQueryList | null = null;
  private boundThemeMediaListener: ((ev: MediaQueryListEvent) => void) | null = null;
  private boundPageHideListener: (() => void) | null = null;
  private connectedAppsLocalRestorePromise: Promise<void> | null = null;
  private userToggledConnectedAppsThisSession = false;

  // Enterprise MDM & Support Permission Ladder state (enforced via chrome.storage.managed + ControlModeCascade)
  public ManagedPolicy: EnterpriseManagedPolicy | null = null;
  public ManagedPolicyActive = false;
  public IsServerUrlLocked = false;
  public SupportPermissionLevel: SupportPermissionLevel = 'ActSupervised';
  public SupportPermissionCeiling: SupportPermissionLevel | null = null;
  public ExposureCeiling: RealtimeChannelExposure | null = null;
  public AllowDebuggerCDP = true;
  public RunPrivacyMode: ExtensionRunPrivacyMode = 'EphemeralPayload';
  public HeaderLogoLoadFailed = false;

  // Connection & Auth state
  public AuthDrawerOpen = false;
  public SettingsDrawerOpen = false;
  public IsSignedIn = false;
  public IsConnectingProvider = false;
  public IsProviderReady = false;
  public ProviderConnectionError: string | null = null;
  public ConnectedServerUrl: string = DEFAULT_BRAND_PROFILE.DefaultServerUrl || 'http://localhost:4000/graphql';
  public ApiTokenInput = '';
  public SignedInUserDisplay = '';
  public SignedInUserEmail = '';
  public AuthProviderLabel = DEFAULT_BRAND_PROFILE.PortalDisplayName || 'Web Portal';
  public LastOAuthUrl: string | null = null;
  public LastOAuthProvider: string | null = null;
  public DiscoveredProviders: DiscoveredAuthProviderCatalogEntry[] = [];
  public LocalDevUsers: LocalDevAuthUser[] = [];
  public SelectedLocalDevUserEmail = '';
  public IsLocalDevSigningIn = false;
  private localDevDiscoverySeq = 0;
  private lastLocalDevDiscoveryKey = '';

  public get IsLocalDevQuickSignInAvailable(): boolean {
    return this.LocalDevUsers.length > 0 && this.resolveLocalhostApiBaseUrl() !== null;
  }

  // MemberJunction GraphQL Provider & Conversations state
  public GraphQLProvider: GraphQLDataProvider | null = null;
  public CurrentUser: UserInfo | null = null;
  public EnvironmentId: string = MJEnvironmentEntityExtended.DefaultEnvironmentID;
  public ActiveConversationId: string | null = null;
  public ActiveConversationName: string | null = null;
  public ActiveConversation: MJConversationEntity | null = null;
  public IsNewConversation = true;
  public PendingMessage: string | null = null;
  public PendingAttachments: ConversationChatAreaComponent['PendingAttachments'] = null;
  public PendingMessageConversationId: string | null = null;
  public SyncedLightweightMessages: SyncedConversationMessage[] = [];

  // Active Browser Tab & Braided Context state
  public ActiveTabId: number | null = null;
  public ActiveTabUrl = '';
  public ActiveHostLabel = 'Ready';
  public ExplorerTabId: number | null = null;
  public ExplorerOrigin = DEFAULT_BRAND_PROFILE.DefaultPortalUrl || 'http://localhost:4201';
  public PageSnapshot: BrowserPageStateSnapshot | null = null;
  public PageDossier: LivePageContextDossier | null = null;
  public ExposureMode: RealtimeChannelExposure = 'state';
  public ControlBackendMode: BrowserControlBackendMode = 'content-script';

  // Actions Tab: Grounded Elements & Metadata-Driven Guided Playbooks (zero hardcoded playbooks)
  public ElementSearchQuery = '';
  public ElementRoleFilter: InteractiveElementRoleFilter = 'all';
  public ContextualQuickActions: ContextualQuickActionItem[] = [];
  public AvailablePlaybooks: BrowserPlaybookDefinition[] = [];
  public SelectedPlaybook: BrowserPlaybookDefinition | null = null;
  public ActivePlaybookStepIndex = 0;

  // Canonical AppContextSnapshot & Linked Entity Context for <mj-conversation-chat-area> + Realtime Voice
  public MatchedEntityId: string | null = null;
  public AgentAppContext: AppContextSnapshot = BuildAppContextSnapshot({
    App: {
      Name: DEFAULT_BRAND_PROFILE.BrandName,
      Description: DEFAULT_BRAND_PROFILE.Description,
    },
    Capabilities: { Tools: BROWSER_EXTENSION_TOOL_MANIFEST },
  });

  // Toast feedback & Decision D3 optional host permission prompt
  public ToastMessage = '';
  public PendingHostPermissionOrigin: string | null = null;
  public PendingHostPermissionHostLabel: string | null = null;
  public UnsupportedHostPermissionMessage: string | null = null;
  public IsRequestingHostPermission = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Dynamic Open App context rules, entity facets, prompt instructions & playbooks
  private installedAppNames: string[] = [];
  private dynamicContextRules: DynamicContextRuleEntry[] = [];
  private dynamicEntityFacets: DynamicEntityFacetEntry[] = [];
  private dynamicAgentPromptInstructions: DynamicAgentPromptInstructionEntry[] = [];
  private instructionTemplateOverrides: SidePanelInstructionTemplateOverrides = {};

  /**
   * Applies optional server-resolved `MJ: Templates` overrides for Side Panel base instructions.
   * Passing `null` or whitespace for either template restores its parity-tested built-in fallback.
   */
  public SetInstructionTemplateOverrides(overrides: SidePanelInstructionTemplateOverrides): void {
    this.instructionTemplateOverrides = {
      ActiveTemplate: overrides.ActiveTemplate ?? null,
      SuppressedTemplate: overrides.SuppressedTemplate ?? null,
    };
  }
  private allConfiguredPlaybooks: DynamicPlaybookEntry[] = [];
  private pendingOAuthFlow: PendingOAuthPkceFlow | null = null;
  private boundForwardListener: ((ev: Event) => void) | null = null;
  private activeScanSeq = 0;
  private activePageReadSeq = 0;
  private activeInFlightBraidingScanSeq: number | null = null;
  private pendingDossierResolutionForPageRead = false;
  private activeDomainHostname: string | null = null;
  private committedSnapshotTabId: number | null = null;
  private committedSnapshotUrl: string | null = null;
  private committedSnapshotSignalSelectorKeys: Set<string> = new Set<string>();
  private activeWindowId: number | null = null;
  private tabActivatedEpoch = 0;
  private pageNavigationEpoch = 0;
  private policyChangeEpoch = 0;
  private readonly activeTabNavObservers = new Set<
    (info: { TabId: number | null; Url: string | null }) => void
  >();
  private domainPreferenceWriteSeqByField: {
    Exposure: number;
    ControlBackend: number;
    SupportPermissionLevel: number;
  } = {
    Exposure: 0,
    ControlBackend: 0,
    SupportPermissionLevel: 0,
  };
  private pendingDomainPreferences: {
    Exposure?: {
      Seq: number;
      Value: RealtimeChannelExposure;
      StartTabActivatedEpoch: number;
      StartActiveTabId: number | null;
      StartDomainHostname: string | null;
    };
    ControlBackend?: {
      Seq: number;
      Value: BrowserControlBackendMode;
      StartTabActivatedEpoch: number;
      StartActiveTabId: number | null;
      StartDomainHostname: string | null;
    };
    SupportPermissionLevel?: {
      Seq: number;
      Value: SupportPermissionLevel;
      StartTabActivatedEpoch: number;
      StartActiveTabId: number | null;
      StartDomainHostname: string | null;
    };
  } = {};
  private playbookRunner: GuidedPlaybookRunner | null = null;
  private playbookExecutionSeq = 0;
  private pendingPlaybookStepKey: string | null = null;
  private approvedPlaybookStepKey: string | null = null;
  private hasTemporarySnapshotInvalidation = false;
  private expectedPlaybookNavigation: {
    PlaybookId: string;
    TabId: number | null;
    DestinationUrl: string | null;
  } | null = null;
  private authDiscoverySeq = 0;
  private lastAppliedDiscoveryKey = '';
  private sessionHydrationSeq = 0;
  private manualAuthSessionSeq = 0;
  private signOutEpoch = 0;
  private handoffMetadataSeq = 0;
  private unversionedHandoffSeq = 0;
  private lastCommittedHandoffGeneration = 0;
  private lastHandoffManualAuthSeq = 0;
  private lastSignedOutAuthToken: string | null = null;
  private readonly rolledBackHandoffGenerations = new Set<number>();
  private suppressedExpiredAuthToken: string | null = null;
  private conversationLoadSeq = 0;
  private inFlightConversationLoad: { AuthSeq: number; ConversationID: string; Seq: number } | null = null;
  private loadedConversationKey: string | null = null;
  private managedPolicyLoadSeq = 0;
  private readonly defaultExposureMode: RealtimeChannelExposure = 'state';
  private readonly defaultSupportPermissionLevel: SupportPermissionLevel = 'ActSupervised';
  private domainRequestedContextHostname: string | null = null;
  private requestedExposureMode: RealtimeChannelExposure | null = null;
  private requestedSupportPermissionLevel: SupportPermissionLevel | null = null;
  private requestedControlBackendMode: BrowserControlBackendMode | null = null;

  private get defaultControlBackendMode(): BrowserControlBackendMode {
    return this.BrandProfile.DefaultControlBackend || 'content-script';
  }

  private resetDomainRequestedPreferences(hostname: string | null): void {
    this.domainRequestedContextHostname = hostname;
    this.requestedExposureMode = null;
    this.requestedSupportPermissionLevel = null;
    this.requestedControlBackendMode = null;
  }

  public get AgentTabLabel(): string {
    return this.BrandProfile.AgentTabLabel || 'Agent';
  }

  public get PortalDisplayName(): string {
    return this.BrandProfile.PortalDisplayName || 'Web Portal';
  }

  public get PlatformDisplayName(): string {
    return this.BrandProfile.PlatformDisplayName || this.BrandProfile.PortalDisplayName || 'Workspace';
  }

  public get BrandInitials(): string {
    return (this.BrandProfile.ShortName || this.BrandProfile.AssistantDisplayName || 'AI')
      .slice(0, 2)
      .toUpperCase();
  }

  public get ResolvedHeaderLogoUrl(): string | null {
    const runtimeLogo =
      this.ActiveTheme === 'dark'
        ? this.runtimeHydratedLogos?.DarkMarkURL || this.runtimeHydratedLogos?.LightMarkURL
        : this.runtimeHydratedLogos?.LightMarkURL || this.runtimeHydratedLogos?.DarkMarkURL;
    if (runtimeLogo) {
      return runtimeLogo;
    }
    const raw = this.BrandProfile.HeaderLogoUrl?.trim();
    if (!raw) {
      return null;
    }
    if (!raw.startsWith('/') && !/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(raw)) {
      const normalizedRel = raw.replace(/^(?:\.\/)+/, '');
      const chromeApi = this.getChromeApi();
      return chromeApi?.runtime?.getURL ? chromeApi.runtime.getURL(normalizedRel) : `../${normalizedRel}`;
    }
    return raw;
  }

  public get ActiveConnectedAppCount(): number {
    return this.ConnectedApps.filter((a) => a.Enabled).length;
  }

  public get HeroMatchedEntityLabel(): string {
    return this.GetFriendlyEntityLabel(this.PageDossier?.MatchedEntityName);
  }

  public GetFriendlyEntityLabel(rawEntityName: string | null | undefined): string {
    const raw = (rawEntityName || '').trim();
    if (!raw) {
      return 'Synced';
    }
    let candidate = raw;
    try {
      const entityInfo = this.ProviderToUse?.EntityByName(raw);
      if (entityInfo?.DisplayName && entityInfo.DisplayName.trim().length > 0) {
        candidate = entityInfo.DisplayName.trim();
      }
    } catch {
      // Provider metadata may not be initialized in unit or pre-auth contexts
    }
    const stripped = candidate.replace(/^[A-Za-z0-9_]+:\s*/, '').trim() || candidate;
    const singularMap: Record<string, string> = {
      people: 'Person',
      organizations: 'Organization',
      deals: 'Deal',
      contacts: 'Contact',
      'event registrations': 'Event Registration',
      memberships: 'Membership',
      accounts: 'Account',
      tasks: 'Task',
      companies: 'Company',
    };
    return singularMap[stripped.toLowerCase()] ?? stripped;
  }

  public get HeroSyncStatusLabel(): string {
    if (this.PageDossier?.LookupPending) {
      return 'Checking…';
    }
    if (this.PageDossier?.LookupError) {
      return 'Could not check workspace records';
    }
    const host = (this.PageSnapshot?.Hostname || '').toLowerCase();
    if (this.PageDossier?.MatchedInMJ) {
      if (this.PageDossier.MatchConfidence === 'name-only') {
        return 'Possible name match · Verify';
      }
      if (host.includes('linkedin.com')) {
        return 'Matched on LinkedIn · Synced';
      }
      if (host.includes('mail.google.com')) {
        return 'Matched from Gmail · Synced';
      }
      return 'Matched from website · Synced';
    }
    if (this.PageDossier && (this.PageDossier.AmbiguousMatchCount ?? 0) > 1) {
      return `Multiple matching records (${this.PageDossier.AmbiguousMatchCount}) · Verify in workspace`;
    }
    if (this.PageDossier?.LookupTruncated) {
      return 'Could not confirm match · Search in workspace';
    }
    if (this.PageDossier) {
      return this.IsSignedIn ? 'Live page detected · Ready to link' : 'Page detected · Sign in to sync';
    }
    return this.IsSignedIn ? 'Connected · Ready on this page' : 'Ready on this page';
  }

  public get HeroPrimaryMetric(): { Label: string; Value: string; Sub: string } {
    if (this.PageDossier?.LookupPending) {
      return {
        Label: 'Record Status',
        Value: 'Checking…',
        Sub: 'Checking workspace records',
      };
    }
    if (this.PageDossier?.LookupError) {
      return {
        Label: 'Record Status',
        Value: 'Check failed',
        Sub: 'Try refreshing',
      };
    }
    if (this.PageDossier?.MatchedInMJ) {
      return {
        Label: 'Record Status',
        Value: this.PageDossier.MatchConfidence === 'name-only' ? 'Name match' : 'Synced',
        Sub: this.HeroMatchedEntityLabel,
      };
    }
    if (this.PageDossier && (this.PageDossier.AmbiguousMatchCount ?? 0) > 1) {
      return {
        Label: 'Record Status',
        Value: 'Multiple matches',
        Sub: 'Verify in workspace',
      };
    }
    if (this.PageDossier?.LookupTruncated) {
      return {
        Label: 'Record Status',
        Value: 'Could not confirm',
        Sub: 'Verify in workspace',
      };
    }
    return {
      Label: 'Current Site',
      Value: this.ActiveHostLabel || 'Ready',
      Sub: this.IsSignedIn ? 'Connected' : 'Local preview',
    };
  }

  public GetProviderQuickActionKey(action: ExtensionQuickAction): string {
    return BuildProviderQuickActionCompositeKey(action.ProviderKey, action.ActionKey);
  }

  private getActiveInboxCaptureProvider(): InboxCaptureProvider | null {
    if (this.ConnectedApps.length > 0 && !this.IsConnectedAppEnabled('mj-inbox')) {
      return null;
    }
    const explicit = ExtensionContextProviderRegistry.Instance.GetExplicitlyRegisteredProvider('inbox-capture');
    if (explicit instanceof InboxCaptureProvider) {
      return explicit;
    }
    const activeProviders = BrowserContextEngine.Instance.GetActiveContextProviders();
    const activeMatch = activeProviders.find(
      (p): p is InboxCaptureProvider => p instanceof InboxCaptureProvider
    );
    if (activeMatch) {
      return activeMatch;
    }
    return this.inboxCaptureProvider;
  }

  /**
   * Real capability flag resolved from the active {@link InboxCaptureProvider} indicating whether
   * shared team Inbox persistence is supported on the connected workspace. Fails closed: returns
   * `true` ONLY when `TeamSharingEnabled === true` AND `PersistSharedCapture` is a function.
   */
  public get IsTeamInboxSharingAvailable(): boolean {
    const active = this.getActiveInboxCaptureProvider();
    return Boolean(active?.TeamSharingEnabled && typeof active.PersistSharedCapture === 'function');
  }

  public get VisibleProviderQuickActions(): ExtensionQuickAction[] {
    return this.ActiveProviderQuickActions.filter((action) => {
      const compositeKey = this.GetProviderQuickActionKey(action);
      if (ExtensionSidePanelRootComponent.HERO_NATIVE_ACTION_COMPOSITE_KEYS.has(compositeKey)) {
        return false;
      }
      if (
        !this.IsTeamInboxSharingAvailable &&
        compositeKey === BuildProviderQuickActionCompositeKey('inbox-capture', 'inbox-share-team')
      ) {
        return false;
      }
      if (
        action.ActionKey.startsWith(
          ExtensionSidePanelRootComponent.LAUNCH_PLAYBOOK_ACTION_PREFIX
        )
      ) {
        const playbookId = action.ActionKey.slice(
          ExtensionSidePanelRootComponent.LAUNCH_PLAYBOOK_ACTION_PREFIX.length
        );
        if (!playbookId || !this.AvailablePlaybooks.some((pb) => pb.Id === playbookId)) {
          return false;
        }
      }
      return true;
    });
  }

  public get CanPersistWorkspaceActions(): boolean {
    return Boolean(this.IsSignedIn && this.IsProviderReady && this.CurrentUser && this.GraphQLProvider);
  }

  /**
   * True only when the current page dossier is definitively unmatched (lookup has completed,
   * no existing match, no lookup failure, no truncated inconclusive lookup, and no ambiguous
   * multi-record collision), making record creation safe.
   */
  public get CanCreateFromPage(): boolean {
    return Boolean(
      this.PageDossier &&
      !this.PageDossier.LookupPending &&
      !this.PageDossier.MatchedInMJ &&
      !this.PageDossier.LookupError &&
      !this.PageDossier.LookupTruncated &&
      (this.PageDossier.AmbiguousMatchCount ?? 0) <= 1
    );
  }

  public get CurrentRecordKey(): string | null {
    if (!this.PageDossier?.MatchedInMJ || !this.PageDossier.MatchedRecordID) {
      return null;
    }
    const entityKey = this.MatchedEntityId
      ? NormalizeUUID(this.MatchedEntityId)
      : (this.PageDossier.MatchedEntityName || '').trim().toLowerCase();
    if (!entityKey) {
      return null;
    }
    return `${entityKey}:${this.PageDossier.MatchedRecordID}`;
  }

  public get CanSaveCurrentRecord(): boolean {
    return Boolean(
      this.CanPersistWorkspaceActions &&
      this.PageDossier?.MatchedInMJ &&
      this.PageDossier.MatchedRecordID &&
      this.MatchedEntityId
    );
  }

  public get IsCurrentRecordSaved(): boolean {
    const key = this.CurrentRecordKey;
    return key !== null && this.savedFavoriteIdsByRecordKey.has(key);
  }

  private getCapturablePageUrl(): string | null {
    const candidate = (this.PageSnapshot?.Url || this.ActiveTabUrl || '').trim();
    if (!candidate) {
      return null;
    }
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      if (!parsed.hostname) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  private isCurrentPageAuthOrMfaScreen(): boolean {
    if (this.PageSnapshot?.IsAuthOrMfaScreen) {
      return true;
    }
    const url = this.getCapturablePageUrl();
    if (!url) {
      return false;
    }
    return this.sensitivePageGuard.DetectAuthOrMfaScreen({
      Url: url,
      Title: this.PageSnapshot?.Title ?? '',
      VisibleText: '',
      HasPasswordInput: false,
      HasOtpInput: false,
    });
  }

  public get HasCapturablePage(): boolean {
    if (this.isPerceptionSuppressed()) {
      return false;
    }
    const url = this.getCapturablePageUrl();
    if (!url) {
      return false;
    }
    if (this.sensitivePageGuard.IsDomainBlocked(url)) {
      return false;
    }
    if (this.isCurrentPageAuthOrMfaScreen()) {
      return false;
    }
    return true;
  }

  public get InboxNoPageHint(): string {
    if (this.isPerceptionSuppressed()) {
      return 'Page access is paused. Turn page reading back on in Connected Apps to save this page.';
    }
    const url = this.getCapturablePageUrl();
    if (url && this.sensitivePageGuard.IsDomainBlocked(url)) {
      return 'This site is restricted by privacy policy and cannot be saved to your Inbox.';
    }
    if (this.isCurrentPageAuthOrMfaScreen()) {
      return 'Sign-in, password reset, and verification pages cannot be saved to your Inbox.';
    }
    return 'Open a webpage to save it to your Unified Inbox.';
  }

  public get CanCaptureToInbox(): boolean {
    return (
      this.CanPersistWorkspaceActions &&
      (this.InboxCaptureMode === 'private' || this.IsTeamInboxSharingAvailable) &&
      this.HasCapturablePage
    );
  }

  private normalizePageUrlForNoteScope(rawUrl: string | null | undefined): string {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) {
      return '';
    }
    try {
      const parsed = new URL(trimmed);
      const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
      return `${parsed.origin.toLowerCase()}${cleanPath}`;
    } catch {
      return trimmed.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '');
    }
  }

  public get CurrentContextRecentNotes(): SidePanelRecentNote[] {
    const matchedRecordId = this.PageDossier?.MatchedInMJ ? this.PageDossier.MatchedRecordID : null;
    const matchedEntityName = this.PageDossier?.MatchedInMJ
      ? (this.PageDossier.MatchedEntityName || this.PageDossier.TargetEntityName || '').trim().toLowerCase()
      : '';

    if (matchedRecordId) {
      return this.RecentNotes.filter((note) => {
        if (!note.RecordID || !UUIDsEqual(note.RecordID, matchedRecordId)) {
          return false;
        }
        if (matchedEntityName && note.EntityName) {
          return note.EntityName.trim().toLowerCase() === matchedEntityName;
        }
        return true;
      });
    }

    const currentUrlKey = this.normalizePageUrlForNoteScope(
      this.PageSnapshot?.Url || this.ActiveTabUrl
    );
    if (!currentUrlKey) {
      return [];
    }
    return this.RecentNotes.filter(
      (note) =>
        !note.RecordID &&
        this.normalizePageUrlForNoteScope(note.PageUrl) === currentUrlKey
    );
  }

  public get HasAnyEnabledContextMatchingProvider(): boolean {
    if (this.ConnectedApps.length === 0) {
      return true;
    }
    return BrowserContextEngine.Instance.GetContextRules().length > 0;
  }

  public get VisibleDossierFacets(): LiveBraidedFacetGroup[] {
    if (!this.PageDossier?.Facets?.length) {
      return [];
    }
    return this.PageDossier.Facets.filter((facet) => this.isFacetEnabledByConnectedApps(facet));
  }

  public get HeroSecondaryMetric(): { Label: string; Value: string; Sub: string } {
    const visibleFacets = this.VisibleDossierFacets;
    if (visibleFacets.length > 0) {
      const availableFacets = visibleFacets.filter((f) => !f.ErrorMessage);
      const unavailableCount = visibleFacets.length - availableFacets.length;
      if (availableFacets.length === 0) {
        return {
          Label: 'Related Items',
          Value: 'Unavailable',
          Sub: `${unavailableCount} view${unavailableCount === 1 ? '' : 's'} unavailable`,
        };
      }
      const totalItems = availableFacets.reduce((sum, f) => sum + f.Items.length, 0);
      return {
        Label: 'Related Items',
        Value: `${totalItems}`,
        Sub:
          unavailableCount > 0
            ? `${availableFacets.length} loaded · ${unavailableCount} unavailable`
            : `${availableFacets.length} connected views`,
      };
    }
    return {
      Label: 'Connected Apps',
      Value: `${this.ActiveConnectedAppCount} of ${this.ConnectedApps.length}`,
      Sub: 'Active on this page',
    };
  }

  public get InboxCaptureHeading(): string {
    const provider = this.getActiveInboxCaptureProvider() ?? this.inboxCaptureProvider;
    const channel = provider.DetectChannel(this.ActiveTabUrl);
    return channel === 'Gmail' || channel === 'Outlook' ? 'Save This Thread' : 'Save Current Page';
  }

  public get InboxCaptureTargetLabel(): string {
    if (this.PendingInboxCaptureTarget) {
      const entityLabel = this.GetFriendlyEntityLabel(this.PendingInboxCaptureTarget.EntityName);
      const displayName = this.PendingInboxCaptureTarget.DisplayName;
      if (displayName.toLowerCase().startsWith(entityLabel.toLowerCase())) {
        return displayName;
      }
      return `${entityLabel} · ${displayName}`;
    }
    return this.PageDossier?.DisplayName || this.ActiveHostLabel;
  }

  public get InboxCaptureSubject(): string {
    return (
      this.PageSnapshot?.Title?.trim() ||
      this.PageDossier?.DisplayName ||
      this.ActiveHostLabel ||
      'Current Browser Tab'
    );
  }

  public get EffectiveGuidePlaybooks(): BrowserPlaybookDefinition[] {
    return this.AvailablePlaybooks;
  }

  public get EffectiveSelectedPlaybook(): BrowserPlaybookDefinition | null {
    return this.SelectedPlaybook;
  }

  public get ActiveTechnicalProviderSummary(): { DriverClassName: string; RuleSummary: string } {
    const url = this.PageSnapshot?.Url || this.ActiveTabUrl || '';
    const activeProviders = BrowserContextEngine.Instance.GetActiveContextProviders();
    const safeHasContextRules = (p: BaseExtensionContextProvider): boolean => {
      try {
        return p.GetContextRules().length > 0;
      } catch (err: unknown) {
        console.warn(`[ExtensionSidePanel] Provider "${p.ProviderKey}" failed in GetContextRules:`, err);
        return false;
      }
    };
    const safeMatchesUrl = (p: BaseExtensionContextProvider, targetUrl: string): boolean => {
      try {
        return p.MatchesUrl(targetUrl);
      } catch (err: unknown) {
        console.warn(`[ExtensionSidePanel] Provider "${p.ProviderKey}" failed in MatchesUrl:`, err);
        return false;
      }
    };
    const matchedProvider = url
      ? activeProviders.find((p) => safeHasContextRules(p) && safeMatchesUrl(p, url)) ??
        activeProviders.find((p) => safeMatchesUrl(p, url))
      : activeProviders.find((p) => safeHasContextRules(p)) ?? activeProviders[0];
    if (matchedProvider) {
      try {
        const desc = matchedProvider.GetDescriptor();
        const pattern = desc.UrlPatterns[0] || '*://*/*';
        return {
          DriverClassName: desc.DriverClassName,
          RuleSummary: `Priority ${desc.Priority} · ${pattern}`,
        };
      } catch (err: unknown) {
        console.warn(
          `[ExtensionSidePanel] Provider "${matchedProvider.ProviderKey}" failed in GetDescriptor:`,
          err
        );
        return {
          DriverClassName: matchedProvider.GetDriverClassName(),
          RuleSummary: `Priority ${matchedProvider.Priority} · *://*/*`,
        };
      }
    }
    return {
      DriverClassName: 'None active',
      RuleSummary: 'No enabled provider matches this page',
    };
  }

  public get ActiveTechnicalPackageSlugs(): string {
    const enabledSlugs = Array.from(
      new Set(this.ConnectedApps.filter((a) => a.Enabled).map((a) => a.OpenAppSlug))
    );
    return enabledSlugs.length > 0 ? enabledSlugs.join(', ') : 'none';
  }

  public IsConnectedAppEnabled(appKey: string): boolean {
    const found = this.ConnectedApps.find((a) => a.Key === appKey);
    return found ? found.Enabled : true;
  }

  public IsConnectedAppAllowedByPolicy(appKey: string): boolean {
    const found = this.ConnectedApps.find((a) => a.Key === appKey);
    return found ? found.AllowedByPolicy : true;
  }

  private isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private readValidatedOptionalString(value: unknown): { Valid: boolean; Value?: string } {
    if (value === undefined || value === null) {
      return { Valid: true, Value: undefined };
    }
    if (typeof value !== 'string') {
      return { Valid: false };
    }
    const trimmed = value.trim();
    return { Valid: true, Value: trimmed || undefined };
  }

  private readValidatedConfigString(
    cfg: Record<string, unknown> | undefined,
    ...keys: string[]
  ): { Valid: boolean; Value?: string } {
    if (!cfg) {
      return { Valid: true, Value: undefined };
    }
    let firstValidValue: string | undefined;
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(cfg, key)) {
        continue;
      }
      const res = this.readValidatedOptionalString(cfg[key]);
      if (!res.Valid) {
        return { Valid: false };
      }
      if (firstValidValue === undefined && res.Value !== undefined) {
        firstValidValue = res.Value;
      }
    }
    return { Valid: true, Value: firstValidValue };
  }

  private validateOAuthScopes(rawScopes: unknown): { Valid: boolean; Value?: string[] } {
    if (rawScopes === undefined || rawScopes === null) {
      return { Valid: true, Value: undefined };
    }
    if (!Array.isArray(rawScopes)) {
      return { Valid: false };
    }
    const cleaned: string[] = [];
    for (const entry of rawScopes) {
      if (typeof entry !== 'string') {
        return { Valid: false };
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        return { Valid: false };
      }
      cleaned.push(trimmed);
    }
    return { Valid: true, Value: cleaned };
  }

  private isLoopbackHostname(hostname: string): boolean {
    const lower = hostname.trim().toLowerCase();
    return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
  }

  private isValidOAuthEndpointUrl(rawUrl: string): boolean {
    if (!rawUrl || !rawUrl.trim()) {
      return false;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.username || parsed.password || !parsed.hostname) {
        return false;
      }
      if (parsed.protocol === 'https:') {
        return true;
      }
      if (parsed.protocol === 'http:') {
        return this.isLoopbackHostname(parsed.hostname);
      }
      return false;
    } catch {
      return false;
    }
  }

  private isValidOAuthRedirectUrl(rawUrl: string): boolean {
    if (this.isValidOAuthEndpointUrl(rawUrl)) {
      return true;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      return (
        parsed.protocol === 'chrome-extension:' ||
        parsed.protocol === 'moz-extension:' ||
        parsed.protocol === 'safari-web-extension:'
      );
    } catch {
      return false;
    }
  }

  private validateProviderEndpointFields(candidate: {
    Type?: string;
    Name?: string;
    DisplayName?: string;
    ClientId?: string;
    Authority?: string;
    Domain?: string;
    Issuer?: string;
    AuthorizationEndpoint?: string;
    TokenEndpoint?: string;
    RedirectUri?: string;
  }): boolean {
    if (candidate.RedirectUri !== undefined && !this.isValidOAuthRedirectUrl(candidate.RedirectUri)) {
      return false;
    }
    if (candidate.AuthorizationEndpoint !== undefined && !this.isValidOAuthEndpointUrl(candidate.AuthorizationEndpoint)) {
      return false;
    }
    if (candidate.TokenEndpoint !== undefined && !this.isValidOAuthEndpointUrl(candidate.TokenEndpoint)) {
      return false;
    }
    if (candidate.Authority !== undefined && !this.normalizeOAuthBaseUrl(candidate.Authority)) {
      return false;
    }
    if (candidate.Domain !== undefined && !this.normalizeOAuthBaseUrl(candidate.Domain)) {
      return false;
    }
    if (candidate.Issuer !== undefined && !this.normalizeOAuthBaseUrl(candidate.Issuer.replace(/\/v2\.0\/?$/, ''))) {
      return false;
    }
    return true;
  }

  private sanitizeCatalogEntry(rawEntry: unknown): DiscoveredAuthProviderCatalogEntry | null {
    if (!this.isPlainRecord(rawEntry)) {
      return null;
    }
    const typeRes = this.readValidatedOptionalString(rawEntry['Type']);
    const nameRes = this.readValidatedOptionalString(rawEntry['Name']);
    const displayNameRes = this.readValidatedOptionalString(rawEntry['DisplayName']);
    const clientIdRes = this.readValidatedOptionalString(rawEntry['ClientId']);
    const domainRes = this.readValidatedOptionalString(rawEntry['Domain']);
    const issuerRes = this.readValidatedOptionalString(rawEntry['Issuer']);
    const authorityRes = this.readValidatedOptionalString(rawEntry['Authority']);
    const authEpRes = this.readValidatedOptionalString(rawEntry['AuthorizationEndpoint']);
    const tokenEpRes = this.readValidatedOptionalString(rawEntry['TokenEndpoint']);
    const redirectRes = this.readValidatedOptionalString(rawEntry['RedirectUri']);
    const scopesRes = this.validateOAuthScopes(rawEntry['Scopes']);
    if (
      !typeRes.Valid ||
      !typeRes.Value ||
      !nameRes.Valid ||
      !nameRes.Value ||
      !displayNameRes.Valid ||
      !clientIdRes.Valid ||
      !clientIdRes.Value ||
      !domainRes.Valid ||
      !issuerRes.Valid ||
      !authorityRes.Valid ||
      !authEpRes.Valid ||
      !tokenEpRes.Valid ||
      !redirectRes.Valid ||
      !scopesRes.Valid
    ) {
      return null;
    }
    const kind = this.normalizeOAuthProviderKind(typeRes.Value);
    const normalized: DiscoveredAuthProviderCatalogEntry = {
      Name: nameRes.Value,
      DisplayName: displayNameRes.Value || nameRes.Value,
      Type: kind,
      ClientId: clientIdRes.Value,
      Domain: domainRes.Value,
      Issuer: issuerRes.Value,
      Authority: authorityRes.Value,
      AuthorizationEndpoint: authEpRes.Value,
      TokenEndpoint: tokenEpRes.Value,
      RedirectUri: redirectRes.Value,
      Scopes: scopesRes.Value,
    };
    if (!this.validateProviderEndpointFields(normalized)) {
      return null;
    }
    const resolved = this.resolveOAuthProviderEndpoints(kind, normalized, null);
    if (resolved.ErrorMessage || !resolved.AuthorizationEndpoint || !resolved.TokenEndpoint) {
      return null;
    }
    return normalized;
  }

  private sanitizeDiscoveredCatalogItem(rawItem: unknown): DiscoveredAuthProviderCatalogEntry | null {
    if (!this.isPlainRecord(rawItem)) {
      return null;
    }
    const nameRes = this.readValidatedOptionalString(rawItem['name']);
    const driverClassRes = this.readValidatedOptionalString(rawItem['driverClass']);
    const displayNameRes = this.readValidatedOptionalString(rawItem['displayName']);
    const topClientIdRes = this.readValidatedOptionalString(rawItem['clientId']);
    const topDomainRes = this.readValidatedOptionalString(rawItem['domain']);
    const topIssuerRes = this.readValidatedOptionalString(rawItem['issuer']);
    const topScopesRes = this.validateOAuthScopes(rawItem['scopes']);
    const rawCfg = rawItem['clientConfiguration'];
    if (rawCfg !== undefined && rawCfg !== null && !this.isPlainRecord(rawCfg)) {
      return null;
    }
    const cfg = this.isPlainRecord(rawCfg) ? rawCfg : undefined;
    const cfgClientIdRes = this.readValidatedConfigString(cfg, 'clientId', 'clientID');
    const cfgDomainRes = this.readValidatedConfigString(cfg, 'domain', 'tenantDomain');
    const cfgIssuerRes = this.readValidatedConfigString(cfg, 'issuer', 'issuerUrl');
    const cfgRedirectRes = this.readValidatedConfigString(cfg, 'redirectUri', 'redirectURI');
    const cfgTokenEpRes = this.readValidatedConfigString(cfg, 'tokenEndpoint', 'tokenUrl');
    const cfgAuthEpRes = this.readValidatedConfigString(
      cfg,
      'authorizationEndpoint',
      'authorizeUrl',
      'authorizationUrl'
    );
    const cfgAuthorityRes = this.readValidatedConfigString(cfg, 'authority');
    const cfgScopesRes = this.validateOAuthScopes(cfg ? cfg['scopes'] : undefined);
    if (
      !nameRes.Valid ||
      !nameRes.Value ||
      !driverClassRes.Valid ||
      !driverClassRes.Value ||
      !displayNameRes.Valid ||
      !topClientIdRes.Valid ||
      !topDomainRes.Valid ||
      !topIssuerRes.Valid ||
      !topScopesRes.Valid ||
      !cfgClientIdRes.Valid ||
      !cfgDomainRes.Valid ||
      !cfgIssuerRes.Valid ||
      !cfgRedirectRes.Valid ||
      !cfgTokenEpRes.Valid ||
      !cfgAuthEpRes.Valid ||
      !cfgAuthorityRes.Valid ||
      !cfgScopesRes.Valid
    ) {
      return null;
    }

    const clientId = topClientIdRes.Value || cfgClientIdRes.Value || '';
    if (!clientId) {
      return null;
    }
    const domain = topDomainRes.Value || cfgDomainRes.Value;
    const issuer = topIssuerRes.Value || cfgIssuerRes.Value;
    const kind = this.mapDriverClassToProviderKind(driverClassRes.Value, {
      ClientId: clientId,
      Issuer: issuer,
      Domain: domain,
      Authority: cfgAuthorityRes.Value,
      AuthorizationEndpoint: cfgAuthEpRes.Value,
    });
    if (!kind) {
      return null;
    }
    const candidate: DiscoveredAuthProviderCatalogEntry = {
      Name: nameRes.Value,
      DisplayName: displayNameRes.Value || nameRes.Value,
      Type: kind,
      ClientId: clientId,
      Domain: domain,
      Issuer: issuer,
      Scopes: topScopesRes.Value ?? cfgScopesRes.Value,
      RedirectUri: cfgRedirectRes.Value,
      TokenEndpoint: cfgTokenEpRes.Value,
      AuthorizationEndpoint: cfgAuthEpRes.Value,
      Authority: cfgAuthorityRes.Value,
    };
    if (!this.validateProviderEndpointFields(candidate)) {
      return null;
    }
    const resolved = this.resolveOAuthProviderEndpoints(kind, candidate, null);
    if (resolved.ErrorMessage || !resolved.AuthorizationEndpoint || !resolved.TokenEndpoint) {
      return null;
    }
    return candidate;
  }

  private normalizeOAuthProviderKind(rawType: unknown): ExtensionOAuthProviderKind {
    const lowerType = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
    if (
      lowerType === 'msal' ||
      lowerType === 'auth0' ||
      lowerType === 'okta' ||
      lowerType === 'cognito' ||
      lowerType === 'custom-oidc'
    ) {
      return lowerType;
    }
    return 'custom-oidc';
  }

  public get EffectiveOAuthProviders(): ExtensionOAuthProviderConfig[] {
    const validProviders: ExtensionOAuthProviderConfig[] = [];
    for (const p of this.BrandProfile.OAuthProviders ?? []) {
      if (!this.isPlainRecord(p)) {
        continue;
      }
      const clientIdRes = this.readValidatedOptionalString(p['ClientId']);
      const displayNameRes = this.readValidatedOptionalString(p['DisplayName']);
      const authorityRes = this.readValidatedOptionalString(p['Authority']);
      const domainRes = this.readValidatedOptionalString(p['Domain']);
      const issuerRes = this.readValidatedOptionalString(p['Issuer']);
      const authEpRes = this.readValidatedOptionalString(p['AuthorizationEndpoint']);
      const tokenEpRes = this.readValidatedOptionalString(p['TokenEndpoint']);
      const redirectRes = this.readValidatedOptionalString(p['RedirectUri']);
      const scopesRes = this.validateOAuthScopes(p['Scopes']);
      if (
        !clientIdRes.Valid ||
        !clientIdRes.Value ||
        !displayNameRes.Valid ||
        !authorityRes.Valid ||
        !domainRes.Valid ||
        !issuerRes.Valid ||
        !authEpRes.Valid ||
        !tokenEpRes.Valid ||
        !redirectRes.Valid ||
        !scopesRes.Valid
      ) {
        continue;
      }
      const kind = this.normalizeOAuthProviderKind(p['Type']);
      const normalized: ExtensionOAuthProviderConfig = {
        Type: kind,
        ClientId: clientIdRes.Value,
        DisplayName: displayNameRes.Value,
        Authority: authorityRes.Value,
        Domain: domainRes.Value,
        Issuer: issuerRes.Value,
        AuthorizationEndpoint: authEpRes.Value,
        TokenEndpoint: tokenEpRes.Value,
        RedirectUri: redirectRes.Value,
        Scopes: scopesRes.Value,
      };
      if (!this.validateProviderEndpointFields({ ...normalized, Name: normalized.DisplayName })) {
        continue;
      }
      const resolved = this.resolveOAuthProviderEndpoints(normalized.Type, null, normalized);
      if (resolved.ErrorMessage || !resolved.AuthorizationEndpoint || !resolved.TokenEndpoint) {
        continue;
      }
      validProviders.push(normalized);
    }
    return validProviders;
  }

  public get AdditionalDiscoveredProviders(): DiscoveredAuthProviderCatalogEntry[] {
    const configuredKeys = new Set(
      this.EffectiveOAuthProviders.map((p) => `${p.Type}:${p.ClientId}`)
    );
    const results: DiscoveredAuthProviderCatalogEntry[] = [];
    for (const raw of this.DiscoveredProviders ?? []) {
      const sanitized = this.sanitizeCatalogEntry(raw);
      if (!sanitized || configuredKeys.has(`${sanitized.Type}:${sanitized.ClientId}`)) {
        continue;
      }
      results.push(sanitized);
    }
    return results;
  }

  public get SupportPermissionOptions(): Array<{ Value: SupportPermissionLevel; Label: string }> {
    if (this.UnderTheHoodEnabled) {
      return [
        { Value: 'Disabled', Label: '0. Disabled (No Extension Access)' },
        { Value: 'SeeOnly', Label: '1. See Only (Read-Only Perception)' },
        { Value: 'CoBrowseHighlight', Label: '2. Co-Browse Highlight (Non-Mutating)' },
        { Value: 'ActWithApproval', Label: '3. Act With Approval (Supervised)' },
        { Value: 'ActSupervised', Label: '4. Act Supervised (Full Pre-Act Hook)' },
      ];
    }
    return [
      { Value: 'Disabled', Label: 'Off (No page access)' },
      { Value: 'SeeOnly', Label: 'View only (Read page info)' },
      { Value: 'CoBrowseHighlight', Label: 'Highlight & guide on page' },
      { Value: 'ActWithApproval', Label: 'Ask me before taking actions' },
      { Value: 'ActSupervised', Label: 'Assist automatically with safeguards' },
    ];
  }

  public IsExposureOptionRestricted(exposure: RealtimeChannelExposure): boolean {
    if (!this.ExposureCeiling) {
      return false;
    }
    return ControlModeCascade.ClampExposureToCeiling(exposure, this.ExposureCeiling) !== exposure;
  }

  public IsSupportPermissionOptionRestricted(level: SupportPermissionLevel): boolean {
    if (!this.SupportPermissionCeiling) {
      return false;
    }
    if (!SupportPermissionLadder.IsValidLevel(level)) {
      return true;
    }
    return (
      SupportPermissionLadder.RankOf(level) >
      SupportPermissionLadder.RankOf(
        SupportPermissionLadder.NormalizeLevel(this.SupportPermissionCeiling, 'Disabled')
      )
    );
  }

  public OnHeaderLogoError(): void {
    this.HeaderLogoLoadFailed = true;
    this.cdr.markForCheck();
  }

  /**
   * Registers an optional pre-action supervisor hook on the internal {@link LocalBrowserChannel}
   * so enterprise governance policies can inspect strictly zero-DOM metadata before any verb executes.
   */
  public SetPreActSupervisorHook(hook: PreActSupervisorHook | null): void {
    this.browserChannel.SetPreActSupervisorHook(hook);
  }

  public get GroundedElementCount(): number {
    return this.PageSnapshot?.InteractiveElements?.length ?? 0;
  }

  public get FilteredInteractiveElements(): InteractiveElement[] {
    const all = this.PageSnapshot?.InteractiveElements ?? [];
    const q = this.ElementSearchQuery.trim().toLowerCase();
    return all
      .filter((el) => {
        const role = (el.Role || '').toLowerCase();
        if (this.ElementRoleFilter === 'button' && !role.includes('button') && role !== 'tab' && role !== 'menuitem') {
          return false;
        }
        if (this.ElementRoleFilter === 'link' && !role.includes('link')) {
          return false;
        }
        if (
          this.ElementRoleFilter === 'input' &&
          !['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'spinbutton', 'slider'].includes(role)
        ) {
          return false;
        }
        if (!q) {
          return true;
        }
        const hay = `${el.Name || ''} ${el.Role || ''} ${el.Scope || ''} ${el.Value || ''} #${el.Index}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 40);
  }

  public get EmptyStateGreeting(): string {
    const target = this.PageDossier?.DisplayName;
    return target
      ? `Ask ${this.BrandProfile.AssistantDisplayName} about ${target}`
      : `How can ${this.BrandProfile.AssistantDisplayName} help with this page?`;
  }

  public ngOnInit(): void {
    this.hydrateBrandProfile();
    this.initializeConnectedApps();
    this.connectedAppsLocalRestorePromise = this.restoreConnectedAppsFromLocalStorage();
    this.initializeColorTheme();
    this.configureBrowserChannelAdapter();
    this.registerSidePanelSupervisorHostHook();
    this.rebuildAgentAppContext();
    this.wireInProcessBrowserToolBridge();
    this.wireChromeExtensionListeners();
    if (typeof window !== 'undefined') {
      this.boundPageHideListener = (): void => {
        if (this.activeUndoCaptureHandle) {
          this.activeUndoCaptureHandle.FlushNow();
          this.activeUndoCaptureHandle = null;
        }
      };
      window.addEventListener('pagehide', this.boundPageHideListener);
    }
    void this.captureCurrentWindowId();
    void this.initializeMdmAndSession();
  }

  private async initializeMdmAndSession(): Promise<void> {
    const initSeq = ++this.sessionHydrationSeq;
    if (this.connectedAppsLocalRestorePromise) {
      await this.connectedAppsLocalRestorePromise;
    }
    const applied = await this.loadManagedPolicyFromChromeStorage();
    if (applied) {
      this.applyMdmPolicyPrecedence();
    }
    if (initSeq !== this.sessionHydrationSeq) {
      this.IsBootstrapped = true;
      this.cdr.markForCheck();
      return;
    }
    void this.HydrateRuntimeBrandKit({ bootProbe: true });
    await this.initializeSessionAndScan(initSeq);
  }

  public ngOnDestroy(): void {
    this.tabActivatedEpoch += 1;
    this.pageNavigationEpoch += 1;
    this.managedPolicyLoadSeq += 1;
    this.brandHydrationSeq += 1;
    this.invalidatePendingPlaybookExecutions();
    this.domainPreferenceWriteSeqByField.Exposure += 1;
    this.domainPreferenceWriteSeqByField.ControlBackend += 1;
    this.domainPreferenceWriteSeqByField.SupportPermissionLevel += 1;
    this.pendingDomainPreferences = {};
    if (this.boundForwardListener && typeof document !== 'undefined') {
      document.removeEventListener('mj-ext-command', this.boundForwardListener);
      this.boundForwardListener = null;
    }
    if (this.boundPageHideListener && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.boundPageHideListener);
      this.boundPageHideListener = null;
    }
    if (this.themeMediaQueryList && this.boundThemeMediaListener) {
      this.themeMediaQueryList.removeEventListener('change', this.boundThemeMediaListener);
      this.boundThemeMediaListener = null;
    }
    if (this.activeUndoCaptureHandle) {
      this.activeUndoCaptureHandle.FlushNow();
      this.activeUndoCaptureHandle = null;
    }
    this.clearPendingInboxRecoveryTimers();
    this.unregisterSidePanelSupervisorHostHook();
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  public SwitchTab(tab: SidePanelTabInput): void {
    const normalized: SidePanelTabId =
      tab === 'context' ? 'overview' : tab === 'playbooks' ? 'guide' : tab;
    this.PendingInboxCaptureTarget = null;
    this.ActiveTab = normalized;
    this.SettingsDrawerOpen = false;
    this.cdr.markForCheck();
  }

  public OnToggleTheme(): void {
    this.userOverrodeTheme = true;
    const nextTheme: SidePanelColorTheme = this.ActiveTheme === 'dark' ? 'light' : 'dark';
    this.ApplyColorTheme(nextTheme);
    const chromeApi = this.getChromeApi();
    chromeApi?.storage?.local?.set({ mj_ext_theme_preference: nextTheme });
    this.cdr.markForCheck();
  }

  public ApplyColorTheme(theme: SidePanelColorTheme): void {
    this.ActiveTheme = theme;
    if (typeof document !== 'undefined') {
      document.documentElement?.setAttribute('data-theme', theme);
      let meta = document.querySelector('meta[name="color-scheme"]');
      if (!meta && document.head) {
        meta = document.createElement('meta');
        meta.setAttribute('name', 'color-scheme');
        document.head.appendChild(meta);
      }
      meta?.setAttribute('content', theme);
    }
  }

  public OnToggleConnectedApp(appKey: string): void {
    const app = this.ConnectedApps.find((a) => a.Key === appKey);
    if (!app) {
      return;
    }
    if (!app.AllowedByPolicy || (app.AllowedProviderKeys !== undefined && app.AllowedProviderKeys.length === 0)) {
      app.Enabled = false;
      this.showToast(`${app.FriendlyName} is restricted by your workspace policy.`);
      this.cdr.markForCheck();
      return;
    }
    app.Enabled = !app.Enabled;
    this.userToggledConnectedAppsThisSession = true;
    this.persistConnectedAppPreferences();
    this.handleConnectedAppStateChanged(`${app.FriendlyName} ${app.Enabled ? 'turned on' : 'turned off'}.`);
  }

  public OnEnableConnectedApp(appKey: string): void {
    const app = this.ConnectedApps.find((a) => a.Key === appKey);
    if (!app) {
      return;
    }
    if (!app.AllowedByPolicy || (app.AllowedProviderKeys !== undefined && app.AllowedProviderKeys.length === 0)) {
      app.Enabled = false;
      this.showToast(`${app.FriendlyName} is restricted by your workspace policy.`);
      this.cdr.markForCheck();
      return;
    }
    if (app.Enabled) {
      return;
    }
    app.Enabled = true;
    this.userToggledConnectedAppsThisSession = true;
    this.persistConnectedAppPreferences();
    this.handleConnectedAppStateChanged(`${app.FriendlyName} turned on.`);
  }

  private handleConnectedAppStateChanged(toastMessage: string): void {
    this.invalidateInFlightScans();
    this.syncEnabledProvidersToContextEngine();
    const activeUrl = this.PageSnapshot?.Url || this.ActiveTabUrl;
    const willRescanFreshDomSignals =
      !this.isPerceptionSuppressed() &&
      Boolean(this.PageSnapshot) &&
      this.hasAnyEnabledContextRuleMatchingUrl(this.PageSnapshot!.Url) &&
      Boolean(this.getChromeApi()?.tabs) &&
      this.needsFreshDomSignalScanForSnapshot(this.PageSnapshot!.Url);
    if (!this.hasAnyEnabledContextRuleMatchingUrl(activeUrl)) {
      this.PageDossier = null;
      this.MatchedEntityId = null;
    } else if (this.PageDossier) {
      this.PageDossier = {
        ...this.PageDossier,
        ...(this.IsSignedIn && !this.PageDossier.MatchedInMJ ? { LookupPending: true } : {}),
        Facets: this.PageDossier.Facets.filter((f) => this.isFacetEnabledByConnectedApps(f)),
      };
    } else if (!this.isPerceptionSuppressed() && this.PageSnapshot && !(this.IsSignedIn && willRescanFreshDomSignals)) {
      this.PageDossier = this.extractLivePageSignals(this.PageSnapshot);
    }
    this.rebuildAgentAppContext();
    this.showToast(toastMessage);
    if (!this.isPerceptionSuppressed()) {
      if (this.PageSnapshot) {
        if (this.hasAnyEnabledContextRuleMatchingUrl(this.PageSnapshot.Url)) {
          void this.reResolveCurrentSnapshotForProviderToggle();
        }
      } else {
        void this.ScanActiveTab();
      }
    }
    this.cdr.markForCheck();
  }

  private async reResolveCurrentSnapshotForProviderToggle(): Promise<void> {
    if (!this.PageSnapshot || this.isPerceptionSuppressed()) {
      return;
    }
    const scanSeq = ++this.activeScanSeq;
    if (
      this.needsFreshDomSignalScanForSnapshot(this.PageSnapshot.Url) &&
      this.getChromeApi()?.tabs
    ) {
      const pageReadSeq = ++this.activePageReadSeq;
      this.pendingDossierResolutionForPageRead = true;
      const liveTabTarget = await this.resolveCurrentWindowActiveWebTabTarget();
      if (this.isScanStaleOrPaused(scanSeq) || pageReadSeq !== this.activePageReadSeq) {
        if (this.isPerceptionSuppressed()) {
          this.pendingDossierResolutionForPageRead = false;
        }
        return;
      }
      if (liveTabTarget) {
        await this.scanActiveTabInternal(scanSeq, pageReadSeq);
        return;
      }
      this.pendingDossierResolutionForPageRead = false;
    }
    await this.resolveDossierForSnapshot(this.PageSnapshot, scanSeq, {
      commitBaseDossierImmediately: false,
    });
  }

  public OnToggleUnderTheHood(): void {
    this.UnderTheHoodEnabled = !this.UnderTheHoodEnabled;
    this.showToast(
      this.UnderTheHoodEnabled ? 'Technical Details enabled.' : 'Returned to calm end-user view.'
    );
    this.cdr.markForCheck();
  }

  public OnToggleLogNote(): void {
    this.LogNoteOpen = !this.LogNoteOpen;
    this.cdr.markForCheck();
  }

  public OnInlineNoteInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.InlineNoteDraft = input?.value ?? '';
  }

  public async OnSubmitInlineNote(event: Event): Promise<boolean> {
    event.preventDefault();
    const text = this.InlineNoteDraft.trim();
    if (!text) {
      return false;
    }
    if (!this.CanPersistWorkspaceActions || !this.GraphQLProvider || !this.CurrentUser) {
      this.showToast(`Sign in to ${this.PlatformDisplayName} to save private notes in this panel.`);
      this.cdr.markForCheck();
      return false;
    }
    if (this.IsSavingNote) {
      return false;
    }

    const entityLabel = this.PageDossier?.DisplayName || this.ActiveHostLabel || 'Workspace';
    const normalizedNotePageUrl = this.normalizePageUrlForNoteScope(
      this.PageSnapshot?.Url || this.ActiveTabUrl
    );
    const createdAtIso = new Date().toISOString();
    const note: SidePanelRecentNote = {
      Id: `note-${Date.now()}`,
      CreatedAtLabel: this.FormatNoteTimestamp(createdAtIso),
      CreatedAtIso: createdAtIso,
      Text: text,
      EntityLabel: entityLabel,
      EntityName: this.PageDossier?.MatchedEntityName ?? null,
      RecordID: this.PageDossier?.MatchedRecordID ?? null,
      PageUrl: normalizedNotePageUrl || undefined,
    };

    this.IsSavingNote = true;
    this.cdr.markForCheck();
    const startSignOutEpoch = this.signOutEpoch;
    const startWorkspaceEpoch = this.userWorkspaceEpoch;
    try {
      const result = await this.persistRecordNoteToMJ(
        note,
        this.GraphQLProvider,
        this.CurrentUser
      );
      if (startSignOutEpoch !== this.signOutEpoch || startWorkspaceEpoch !== this.userWorkspaceEpoch) {
        return false;
      }
      if (!result.Success) {
        this.showToast(`Note save failed: ${result.ErrorMessage || 'Unable to save note.'}`);
        return false;
      }
      this.RecentNotes = [note, ...this.RecentNotes];
      this.InlineNoteDraft = '';
      this.LogNoteOpen = false;
      this.RecentNotesExpanded = true;
      this.showToast(`Private note saved for ${entityLabel} (only visible to you in this panel).`);
      return true;
    } finally {
      if (startSignOutEpoch === this.signOutEpoch && startWorkspaceEpoch === this.userWorkspaceEpoch) {
        this.IsSavingNote = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async OnToggleSaveCurrentRecord(): Promise<boolean> {
    if (
      !this.CanSaveCurrentRecord ||
      !this.GraphQLProvider ||
      !this.CurrentUser ||
      !this.MatchedEntityId ||
      !this.PageDossier?.MatchedRecordID
    ) {
      this.showToast(`Sign in and match a ${this.PlatformDisplayName} record to save it to Favorites.`);
      this.cdr.markForCheck();
      return false;
    }
    if (this.IsSavingFavorite) {
      return false;
    }

    const recordKey = this.CurrentRecordKey!;
    const target = this.PageDossier.DisplayName || this.ActiveHostLabel || 'record';
    const existingFavoriteId = this.savedFavoriteIdsByRecordKey.get(recordKey);
    const startSignOutEpoch = this.signOutEpoch;
    const startWorkspaceEpoch = this.userWorkspaceEpoch;

    this.IsSavingFavorite = true;
    this.cdr.markForCheck();
    try {
      if (existingFavoriteId) {
        const fav = await this.GraphQLProvider.GetEntityObject<MJUserFavoriteEntity>(
          'MJ: User Favorites',
          this.CurrentUser
        );
        const loaded = await fav.Load(existingFavoriteId);
        if (startSignOutEpoch !== this.signOutEpoch || startWorkspaceEpoch !== this.userWorkspaceEpoch) {
          return false;
        }
        if (!loaded) {
          this.showToast(
            `Remove failed: ${fav.LatestResult?.CompleteMessage || 'Could not load favorite record.'}`
          );
          return false;
        }
        const deleted = await fav.Delete();
        if (startSignOutEpoch !== this.signOutEpoch || startWorkspaceEpoch !== this.userWorkspaceEpoch) {
          return false;
        }
        if (!deleted) {
          this.showToast(
            `Remove failed: ${fav.LatestResult?.CompleteMessage || 'Could not remove favorite.'}`
          );
          return false;
        }
        this.savedFavoriteIdsByRecordKey.delete(recordKey);
        this.showToast(`Removed ${target} from Favorites.`);
        return true;
      }

      const fav = await this.GraphQLProvider.GetEntityObject<MJUserFavoriteEntity>(
        'MJ: User Favorites',
        this.CurrentUser
      );
      fav.NewRecord();
      fav.UserID = this.CurrentUser.ID;
      fav.EntityID = this.MatchedEntityId;
      fav.RecordID = this.PageDossier.MatchedRecordID;
      const saved = await fav.Save();
      if (startSignOutEpoch !== this.signOutEpoch || startWorkspaceEpoch !== this.userWorkspaceEpoch) {
        return false;
      }
      if (!saved) {
        this.showToast(
          `Save failed: ${fav.LatestResult?.CompleteMessage || 'Could not save favorite.'}`
        );
        return false;
      }
      this.savedFavoriteIdsByRecordKey.set(recordKey, fav.ID);
      this.showToast(`Saved ${target} to Favorites.`);
      return true;
    } catch (err) {
      if (startSignOutEpoch === this.signOutEpoch && startWorkspaceEpoch === this.userWorkspaceEpoch) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showToast(`Save failed: ${msg}`);
      }
      return false;
    } finally {
      if (startSignOutEpoch === this.signOutEpoch && startWorkspaceEpoch === this.userWorkspaceEpoch) {
        this.IsSavingFavorite = false;
        this.cdr.markForCheck();
      }
    }
  }

  public OnOpenHeroFullRecord(): void {
    if (this.PageDossier?.MatchedInMJ && this.PageDossier.MatchedRecordID) {
      this.OnOpenMatchedRecordInExplorer(this.PageDossier);
      return;
    }
    this.OnOpenMjExplorer();
  }

  /**
   * Builds the host {@link ExtensionActionExecutionContext} passed to provider-contributed
   * {@link ExtensionQuickAction.Execute} callbacks (`OpenPortalUrl`, `OpenInboxCapture`, `LaunchPlaybook`).
   */
  public BuildProviderActionExecutionContext(): ExtensionActionExecutionContext {
    const snapshot = this.PageSnapshot ?? this.buildFallbackPageSnapshot();
    const match = this.buildMatchFromCurrentDossier();
    return {
      Snapshot: snapshot,
      Match: match,
      ContextUser: this.CurrentUser ?? undefined,
      OpenPortalUrl: async (relativePathOrUrl: string): Promise<void> => {
        const targetUrl = this.resolvePortalActionUrl(relativePathOrUrl);
        if (!targetUrl) {
          this.showToast('Unable to open portal URL: unsupported address.');
          this.cdr.markForCheck();
          return;
        }
        const chromeApi = this.getChromeApi();
        if (chromeApi?.tabs?.create) {
          await chromeApi.tabs.create({ url: targetUrl });
        } else if (typeof window !== 'undefined') {
          window.open(targetUrl, '_blank', 'noopener');
        }
      },
      OpenInboxCapture: async (options): Promise<void> => {
        if (options?.Mode === 'private' || options?.Mode === 'shared') {
          this.InboxCaptureMode = options.Mode;
        }
        const targetEntity = (options?.EntityName ?? '').trim();
        const targetRecordId = (options?.RecordID ?? '').trim();
        this.SwitchTab('inbox');
        if (targetEntity && targetRecordId) {
          this.PendingInboxCaptureTarget = {
            EntityName: targetEntity,
            RecordID: targetRecordId,
            DisplayName: this.resolveInboxTargetDisplayName(targetEntity, targetRecordId),
          };
          this.cdr.markForCheck();
        }
      },
      LaunchPlaybook: async (playbookId: string, stepIndex?: number): Promise<void> => {
        const allCandidates =
          this.AvailablePlaybooks.length > 0 || this.allConfiguredPlaybooks.length > 0
            ? this.AvailablePlaybooks
            : this.collectEnabledProviderPlaybooks(this.PageSnapshot?.Url || this.ActiveTabUrl);
        const found = allCandidates.find((pb) => pb.Id === playbookId);
        if (!found) {
          this.showToast('That interactive guide is not currently available.');
          this.cdr.markForCheck();
          return;
        }
        if (this.AvailablePlaybooks.length === 0) {
          this.AvailablePlaybooks = allCandidates;
        }
        this.SelectedPlaybook = found;
        this.ActivePlaybookStepIndex =
          typeof stepIndex === 'number' && stepIndex >= 0 && stepIndex < found.Steps.length
            ? stepIndex
            : 0;
        this.SwitchTab('guide');
      },
    };
  }

  /**
   * Executes a provider-contributed {@link ExtensionQuickAction} safely, catching any synchronous
   * throw or rejected promise and surfacing a user-friendly toast notification.
   */
  public async OnExecuteProviderQuickAction(action: ExtensionQuickAction): Promise<boolean> {
    const compositeKey = this.GetProviderQuickActionKey(action);
    if (this.ExecutingProviderActionKey === compositeKey) {
      return false;
    }
    this.ExecutingProviderActionKey = compositeKey;
    this.cdr.markForCheck();
    try {
      const execCtx = this.BuildProviderActionExecutionContext();
      await Promise.resolve(action.Execute(execCtx));
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showToast(`Action "${action.Label}" failed: ${msg}`);
      return false;
    } finally {
      if (this.ExecutingProviderActionKey === compositeKey) {
        this.ExecutingProviderActionKey = null;
      }
      this.cdr.markForCheck();
    }
  }

  private resolvePortalActionUrl(relativePathOrUrl: string): string | null {
    const trimmed = (relativePathOrUrl || '').trim();
    if (!trimmed) {
      return null;
    }
    const base = this.ExplorerOrigin.replace(/\/+$/, '');
    const candidate = trimmed.startsWith('/') ? `${base}${trimmed}` : trimmed;
    return IsAllowedNavigationUrlScheme(candidate) ? candidate : null;
  }

  private buildExplorerRecordUrl(entityName: string, recordId: string): string | null {
    const entity = (entityName || '').trim();
    const id = (recordId || '').trim();
    if (!entity || !id) {
      return null;
    }
    return this.resolvePortalActionUrl(
      `/resource/record/${encodeURIComponent(entity)}/${encodeURIComponent(id)}`
    );
  }

  private resolveInboxTargetDisplayName(entityName: string, recordId: string): string {
    if (
      this.PageDossier?.MatchedInMJ &&
      this.PageDossier.MatchedRecordID &&
      UUIDsEqual(this.PageDossier.MatchedRecordID, recordId) &&
      (this.PageDossier.MatchedEntityName || '').trim().toLowerCase() === entityName.toLowerCase()
    ) {
      return this.PageDossier.DisplayName;
    }
    const allFacetItems = (this.PageDossier?.Facets ?? []).flatMap((f) => f.Items);
    const matchingItems = GroupByUUID(allFacetItems, (item) => item.RecordID).Get(recordId) ?? [];
    const matchedItem = matchingItems.find(
      (item) => item.EntityName.trim().toLowerCase() === entityName.toLowerCase()
    );
    if (matchedItem?.Title) {
      return matchedItem.Title;
    }
    return `${this.GetFriendlyEntityLabel(entityName)} (${recordId})`;
  }

  public CanUndoInboxCaptureItem(captureId: string): boolean {
    return Boolean(
      this.activeUndoCaptureHandle &&
        this.activeUndoCaptureHandle.Draft.CaptureID === captureId &&
        this.activeUndoCaptureHandle.CanUndo()
    );
  }

  public OnUndoInboxCapture(captureId: string): boolean {
    if (!this.CanUndoInboxCaptureItem(captureId)) {
      return false;
    }
    return this.activeUndoCaptureHandle?.Undo() ?? false;
  }

  private buildFallbackPageSnapshot(capturableUrl?: string): BrowserPageStateSnapshot {
    const resolvedUrl = (capturableUrl ?? this.getCapturablePageUrl() ?? '').trim();
    let hostname = this.ActiveHostLabel || '';
    if (resolvedUrl) {
      try {
        hostname = new URL(resolvedUrl).hostname || hostname;
      } catch {
        // keep existing hostname label
      }
    }
    return {
      Url: resolvedUrl,
      Title: this.InboxCaptureSubject,
      Hostname: hostname || '',
      ViewportWidth: 420,
      ViewportHeight: 840,
      InteractiveElements: [],
      VisibleTextExcerpt: '',
      OpenGraph: {},
      SchemaOrgEntities: [],
      MetaTags: {},
      CapturedSignals: {},
      IsAuthOrMfaScreen: false,
      ActiveBackend: 'content-script',
      CapturedAtIso: new Date().toISOString(),
    };
  }

  public SetInboxCaptureMode(mode: InboxCaptureVisibilityMode): void {
    this.InboxCaptureMode = mode;
    this.cdr.markForCheck();
  }

  public OnCaptureCurrentPageToInbox(): boolean {
    if (!this.CanPersistWorkspaceActions || !this.GraphQLProvider || !this.CurrentUser) {
      this.showToast(`Sign in to ${this.PlatformDisplayName} to save pages to your Unified Inbox.`);
      this.cdr.markForCheck();
      return false;
    }
    if (this.InboxCaptureMode === 'shared' && !this.IsTeamInboxSharingAvailable) {
      this.showToast(
        'Team sharing is not yet enabled on this workspace. Switch to Only Me to save to your Inbox.'
      );
      this.cdr.markForCheck();
      return false;
    }
    const capturableUrl = this.getCapturablePageUrl();
    if (!this.HasCapturablePage || !capturableUrl) {
      this.showToast(this.InboxNoPageHint);
      this.cdr.markForCheck();
      return false;
    }

    // Flush any pending prior capture so rapid second captures commit instead of being silently dropped
    if (this.activeUndoCaptureHandle) {
      this.activeUndoCaptureHandle.FlushNow();
      this.activeUndoCaptureHandle = null;
    }

    const rawSnapshot: BrowserPageStateSnapshot =
      this.PageSnapshot && this.PageSnapshot.Url?.trim()
        ? this.PageSnapshot
        : this.buildFallbackPageSnapshot(capturableUrl);
    const sanitizedSourceUrl = this.sanitizeInboxCaptureUrlForPrivacy(rawSnapshot.Url);
    const snapshot: BrowserPageStateSnapshot = {
      ...rawSnapshot,
      Url: sanitizedSourceUrl,
    };
    const requestedTarget = this.PendingInboxCaptureTarget;
    this.PendingInboxCaptureTarget = null;
    const matchForDraft: BraidedEntityContextMatch | null = requestedTarget
      ? {
          Anchor: {
            RuleName: 'provider.inbox.target',
            EntityName: requestedTarget.EntityName,
            RecordID: requestedTarget.RecordID,
            RecordDisplayName: requestedTarget.DisplayName,
            RecordFields: {},
            ExtractedPageSignals: {},
            MatchConfidence: 'identity',
          },
          Facets: [],
          FieldDiffs: [],
        }
      : this.buildMatchFromCurrentDossier();
    const activeInboxProvider = this.getActiveInboxCaptureProvider() ?? this.inboxCaptureProvider;
    const draft = activeInboxProvider.CreateCaptureDraft({
      Snapshot: snapshot,
      Mode: this.InboxCaptureMode,
      Match: matchForDraft,
      SubjectOverride: this.InboxCaptureSubject,
    });

    const item: SidePanelInboxCaptureItem = {
      CaptureID: draft.CaptureID,
      Channel: draft.Channel,
      TimeLabel: 'Saving in 10s…',
      Subject: draft.Subject,
      SenderOrSite: draft.SenderOrSite,
      EntityLabel:
        requestedTarget?.DisplayName ||
        this.PageDossier?.DisplayName ||
        this.ActiveHostLabel ||
        this.PlatformDisplayName,
      VisibilityLabel: draft.VisibilityLabel,
      VisibilityMode: draft.VisibilityMode,
      Status: 'pending',
      PersistedRecordID: null,
    };
    this.CapturedInboxItems = [item, ...this.CapturedInboxItems];

    const captureSignOutEpoch = this.signOutEpoch;
    const captureWorkspaceEpoch = this.userWorkspaceEpoch;
    const captureProvider = this.GraphQLProvider;
    const captureUser = this.CurrentUser;
    const captureWorkspaceScopeKey = this.buildActiveWorkspaceScopeKey(captureUser.ID);

    // Track locally queued capture and persist the pending draft durably under the shared lock
    // BEFORE starting the 10-second undo timer so closing the Side Panel mid-window never loses it.
    this.locallyQueuedCaptureIds.add(draft.CaptureID);
    this.locallyUndoneCaptureIds.delete(draft.CaptureID);
    void this.enqueueDurablePendingInboxCapture(
      captureUser.ID,
      captureWorkspaceScopeKey,
      draft,
      captureSignOutEpoch,
      captureWorkspaceEpoch
    );

    const undoHandle = activeInboxProvider.CreateUndoableCapture(draft, {
      OnUndo: (undoneDraft) => {
        if (this.activeUndoCaptureHandle === undoHandle) {
          this.activeUndoCaptureHandle = null;
        }
        this.locallyUndoneCaptureIds.add(undoneDraft.CaptureID);
        this.dedupeRetryAttemptsByCaptureId.delete(undoneDraft.CaptureID);
        void this.removeDurablePendingInboxCapture(
          undoneDraft.CaptureID,
          captureUser.ID,
          captureWorkspaceScopeKey,
          'undone'
        );
        this.CapturedInboxItems = this.CapturedInboxItems.filter(
          (existing) => existing.CaptureID !== undoneDraft.CaptureID
        );
        this.showToast('Capture undone.');
        this.cdr.markForCheck();
      },
      OnFinalized: (finalizedDraft) => {
        if (this.activeUndoCaptureHandle === undoHandle) {
          this.activeUndoCaptureHandle = null;
          if (this.ToastUndoLabel) {
            this.ToastUndoLabel = '';
            this.ToastUndoCallback = null;
            this.cdr.markForCheck();
          }
        }
        void this.claimAndCommitInboxCapture(
          finalizedDraft,
          captureProvider,
          captureUser,
          captureWorkspaceScopeKey,
          captureSignOutEpoch,
          captureWorkspaceEpoch,
          { LocallyQueued: true }
        );
      },
    });
    this.activeUndoCaptureHandle = undoHandle;
    this.showToast(`Queued for Inbox (${draft.VisibilityLabel}) · Undo within 10s`, {
      UndoLabel: 'Undo',
      OnUndo: () => {
        undoHandle.Undo();
      },
      DurationMs: InboxCaptureProvider.DEFAULT_UNDO_WINDOW_MS,
    });
    this.cdr.markForCheck();
    return true;
  }

  private getPendingInboxStorageArea() {
    const chromeApi = this.getChromeApi();
    return chromeApi?.storage?.session ?? chromeApi?.storage?.local ?? null;
  }

  private pruneResolvedInboxCaptures(
    entries: PersistedInboxCaptureResolution[]
  ): PersistedInboxCaptureResolution[] {
    const cutoffMs = Date.now() - ExtensionSidePanelRootComponent.RESOLVED_INBOX_TOMBSTONE_TTL_MS;
    return entries.filter((entry) => {
      const ts = Date.parse(entry.ResolvedAtIso);
      return Number.isFinite(ts) && ts >= cutoffMs;
    });
  }

  private enqueueDurablePendingInboxCapture(
    userId: string,
    workspaceScopeKey: string,
    draft: InboxCaptureDraft,
    expectedSignOutEpoch: number,
    expectedWorkspaceEpoch: number
  ): Promise<void> {
    const area = this.getPendingInboxStorageArea();
    if (!area?.get || !area?.set || !workspaceScopeKey) {
      return Promise.resolve();
    }
    const enqueuePromise = withPendingInboxCaptureLock(async () => {
      if (
        expectedSignOutEpoch !== this.signOutEpoch ||
        expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
        this.locallyUndoneCaptureIds.has(draft.CaptureID)
      ) {
        return;
      }
      const { Pending: existing, Resolved: resolved } = await this.readPendingInboxStateFromArea(area);
      if (
        resolved.some(
          (r) =>
            r.CaptureID === draft.CaptureID &&
            UUIDsEqual(r.UserID, userId) &&
            r.WorkspaceScopeKey === workspaceScopeKey
        )
      ) {
        return;
      }
      const deduped = existing.filter(
        (e) => !(e.Draft.CaptureID === draft.CaptureID && e.WorkspaceScopeKey === workspaceScopeKey)
      );
      const sanitizedDraft: InboxCaptureDraft = {
        ...draft,
        SourceUrl: this.sanitizeInboxCaptureUrlForPrivacy(draft.SourceUrl),
      };
      deduped.push({ UserID: userId, WorkspaceScopeKey: workspaceScopeKey, Draft: sanitizedDraft });
      await this.writePendingInboxStateToArea(area, deduped);
    })
      .catch(() => {
        // Non-extension test contexts without storage ignore cleanly
      })
      .finally(() => {
        if (this.pendingInboxEnqueuePromises.get(draft.CaptureID) === enqueuePromise) {
          this.pendingInboxEnqueuePromises.delete(draft.CaptureID);
        }
      });
    this.pendingInboxEnqueuePromises.set(draft.CaptureID, enqueuePromise);
    return enqueuePromise;
  }

  private async waitForPendingInboxEnqueue(captureId: string): Promise<void> {
    const pending = this.pendingInboxEnqueuePromises.get(captureId);
    if (pending) {
      await pending;
    }
  }

  private removeDurablePendingInboxCapture(
    captureId: string,
    userId: string | null | undefined,
    workspaceScopeKey: string,
    resolution?: 'undone' | 'committed' | 'failed'
  ): Promise<void> {
    const area = this.getPendingInboxStorageArea();
    if (!area?.get || !area?.set || !workspaceScopeKey) {
      return Promise.resolve();
    }
    return withPendingInboxCaptureLock(async () => {
      const { Pending: existing, Resolved: resolved } = await this.readPendingInboxStateFromArea(area);
      const matchesEntry = (entry: PersistedPendingInboxCapture): boolean =>
        entry.Draft.CaptureID === captureId &&
        entry.WorkspaceScopeKey === workspaceScopeKey &&
        (!userId || UUIDsEqual(entry.UserID, userId));
      const removedEntry = existing.find(matchesEntry);
      const remaining = existing.filter((entry) => !matchesEntry(entry));
      const resolvedUserId = userId ?? removedEntry?.UserID ?? null;
      let nextResolved: PersistedInboxCaptureResolution[] | undefined;
      if (resolution && resolvedUserId) {
        const dedupedResolved = resolved.filter(
          (r) =>
            !(
              r.CaptureID === captureId &&
              UUIDsEqual(r.UserID, resolvedUserId) &&
              r.WorkspaceScopeKey === workspaceScopeKey
            )
        );
        dedupedResolved.push({
          CaptureID: captureId,
          UserID: resolvedUserId,
          WorkspaceScopeKey: workspaceScopeKey,
          Resolution: resolution,
          ResolvedAtIso: new Date().toISOString(),
        });
        nextResolved = dedupedResolved;
      }
      if (remaining.length !== existing.length || nextResolved !== undefined) {
        await this.writePendingInboxStateToArea(area, remaining, nextResolved);
      }
    }).catch(() => {
      // Ignore storage errors
    });
  }

  private clearDurablePendingInboxCapturesForScope(
    userId: string | null | undefined,
    workspaceScopeKey: string | null | undefined
  ): Promise<void> {
    if (!userId || !workspaceScopeKey) {
      return Promise.resolve();
    }
    const area = this.getPendingInboxStorageArea();
    if (!area?.get || !area?.set) {
      return Promise.resolve();
    }
    return withPendingInboxCaptureLock(async () => {
      const { Pending: existing, Resolved: resolved } = await this.readPendingInboxStateFromArea(area);
      const matchesScope = (entry: PersistedPendingInboxCapture): boolean =>
        UUIDsEqual(entry.UserID, userId) && entry.WorkspaceScopeKey === workspaceScopeKey;
      const removed = existing.filter(matchesScope);
      const remaining = existing.filter((entry) => !matchesScope(entry));
      if (removed.length === 0) {
        return;
      }
      const nowIso = new Date().toISOString();
      const removedIds = new Set(removed.map((e) => e.Draft.CaptureID));
      const nextResolved: PersistedInboxCaptureResolution[] = [
        ...resolved.filter(
          (r) =>
            !(
              removedIds.has(r.CaptureID) &&
              UUIDsEqual(r.UserID, userId) &&
              r.WorkspaceScopeKey === workspaceScopeKey
            )
        ),
        ...removed.map(
          (entry): PersistedInboxCaptureResolution => ({
            CaptureID: entry.Draft.CaptureID,
            UserID: entry.UserID,
            WorkspaceScopeKey: entry.WorkspaceScopeKey,
            Resolution: 'undone',
            ResolvedAtIso: nowIso,
          })
        ),
      ];
      await this.writePendingInboxStateToArea(area, remaining, nextResolved);
    }).catch(() => {
      // Ignore storage errors
    });
  }

  private readPendingInboxStateFromArea(area: ChromeStorageAreaApi): Promise<{
    Pending: PersistedPendingInboxCapture[];
    Resolved: PersistedInboxCaptureResolution[];
  }> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (items?: ChromeStorageItems): void => {
        if (settled) {
          return;
        }
        settled = true;
        const pending = Array.isArray(items?.mj_ext_pending_inbox_captures)
          ? items.mj_ext_pending_inbox_captures.filter(
              (entry): entry is PersistedPendingInboxCapture =>
                Boolean(
                  entry &&
                    typeof entry.UserID === 'string' &&
                    typeof entry.WorkspaceScopeKey === 'string' &&
                    entry.WorkspaceScopeKey.length > 0 &&
                    entry.Draft?.CaptureID
                )
            )
          : [];
        const resolved = Array.isArray(items?.mj_ext_resolved_inbox_captures)
          ? items.mj_ext_resolved_inbox_captures.filter(
              (entry): entry is PersistedInboxCaptureResolution =>
                Boolean(
                  entry &&
                    typeof entry.CaptureID === 'string' &&
                    typeof entry.UserID === 'string' &&
                    typeof entry.WorkspaceScopeKey === 'string' &&
                    entry.WorkspaceScopeKey.length > 0 &&
                    (entry.Resolution === 'undone' ||
                      entry.Resolution === 'committed' ||
                      entry.Resolution === 'failed') &&
                    typeof entry.ResolvedAtIso === 'string'
                )
            )
          : [];
        resolve({ Pending: pending, Resolved: this.pruneResolvedInboxCaptures(resolved) });
      };
      try {
        const maybePromise = area.get(
          ['mj_ext_pending_inbox_captures', 'mj_ext_resolved_inbox_captures'],
          (items) => finish(items)
        ) as unknown;
        if (maybePromise && typeof (maybePromise as Promise<ChromeStorageItems>).then === 'function') {
          void (maybePromise as Promise<ChromeStorageItems>).then(
            (items) => finish(items),
            () => finish(undefined)
          );
        }
      } catch {
        finish(undefined);
      }
    });
  }

  private writePendingInboxStateToArea(
    area: ChromeStorageAreaApi,
    entries: PersistedPendingInboxCapture[],
    resolved?: PersistedInboxCaptureResolution[]
  ): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      try {
        const payload: ChromeStorageItems = {
          mj_ext_pending_inbox_captures: entries,
        };
        if (resolved !== undefined) {
          payload.mj_ext_resolved_inbox_captures = this.pruneResolvedInboxCaptures(resolved);
        }
        const maybePromise = area.set(payload, done) as unknown;
        if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
          void (maybePromise as Promise<void>).then(done, done);
        }
      } catch {
        done();
      }
    });
  }

  private async readDurablePendingInboxCaptures(): Promise<PersistedPendingInboxCapture[]> {
    const area = this.getPendingInboxStorageArea();
    if (!area?.get) {
      return [];
    }
    const state = await this.readPendingInboxStateFromArea(area);
    return state.Pending;
  }

  private async tryClaimDurablePendingInboxCapture(
    captureId: string,
    userId: string,
    workspaceScopeKey: string
  ): Promise<PendingInboxClaimResult> {
    const area = this.getPendingInboxStorageArea();
    if (!area?.get || !area?.set) {
      return { Status: 'no-storage' };
    }
    return withPendingInboxCaptureLock(async (): Promise<PendingInboxClaimResult> => {
      const { Pending: entries, Resolved: resolved } = await this.readPendingInboxStateFromArea(area);
      const tombstone = resolved.find(
        (r) =>
          r.CaptureID === captureId &&
          UUIDsEqual(r.UserID, userId) &&
          r.WorkspaceScopeKey === workspaceScopeKey
      );
      if (tombstone) {
        return { Status: 'resolved', Resolution: tombstone.Resolution };
      }
      const targetIndex = entries.findIndex(
        (e) =>
          e.Draft.CaptureID === captureId &&
          UUIDsEqual(e.UserID, userId) &&
          e.WorkspaceScopeKey === workspaceScopeKey
      );
      if (targetIndex < 0) {
        return { Status: 'not-found' };
      }
      const target = entries[targetIndex];
      let reclaimedFromOtherPanel = false;
      if (target.ClaimedByInstanceId && target.ClaimedByInstanceId !== this.panelInstanceId) {
        const claimedAtMs = target.ClaimedAtIso ? Date.parse(target.ClaimedAtIso) : NaN;
        const isStillFresh =
          Number.isFinite(claimedAtMs) &&
          Date.now() - claimedAtMs < ExtensionSidePanelRootComponent.PENDING_INBOX_CLAIM_STALE_MS;
        if (isStillFresh) {
          return { Status: 'already-claimed', ClaimedAtIso: target.ClaimedAtIso! };
        }
        reclaimedFromOtherPanel = true;
      }
      const updated = entries.map((entry, idx) =>
        idx === targetIndex
          ? {
              ...entry,
              ClaimedByInstanceId: this.panelInstanceId,
              ClaimedAtIso: new Date().toISOString(),
            }
          : entry
      );
      await this.writePendingInboxStateToArea(area, updated);
      return { Status: 'claimed', ReclaimedFromOtherPanel: reclaimedFromOtherPanel };
    });
  }

  private async releaseDurablePendingInboxClaim(
    captureId: string,
    workspaceScopeKey: string
  ): Promise<void> {
    const area = this.getPendingInboxStorageArea();
    if (!area?.get || !area?.set || !workspaceScopeKey) {
      return;
    }
    await withPendingInboxCaptureLock(async () => {
      const { Pending: entries } = await this.readPendingInboxStateFromArea(area);
      let changed = false;
      const updated = entries.map((entry) => {
        if (
          entry.Draft.CaptureID === captureId &&
          entry.WorkspaceScopeKey === workspaceScopeKey &&
          entry.ClaimedByInstanceId === this.panelInstanceId
        ) {
          changed = true;
          const { ClaimedByInstanceId: _c, ClaimedAtIso: _t, ...rest } = entry;
          return rest;
        }
        return entry;
      });
      if (changed) {
        await this.writePendingInboxStateToArea(area, updated);
      }
    });
  }

  private clearPendingInboxRecoveryTimers(): void {
    for (const timer of this.pendingRecoveryTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingRecoveryTimers.clear();
    this.dedupeRetryAttemptsByCaptureId.clear();
  }

  private computeNextDedupeRetryDelayMs(captureId: string): number {
    const attempt = this.dedupeRetryAttemptsByCaptureId.get(captureId) ?? 0;
    this.dedupeRetryAttemptsByCaptureId.set(captureId, attempt + 1);
    const delayMs = ExtensionSidePanelRootComponent.PENDING_INBOX_DEDUPE_RETRY_BASE_MS * Math.pow(2, attempt);
    return Math.min(ExtensionSidePanelRootComponent.PENDING_INBOX_DEDUPE_RETRY_MAX_MS, delayMs);
  }

  private schedulePendingInboxRecoveryTimer(
    draft: InboxCaptureDraft,
    provider: GraphQLDataProvider,
    user: UserInfo,
    workspaceScopeKey: string,
    expectedSignOutEpoch: number,
    expectedWorkspaceEpoch: number,
    delayMs: number,
    options?: {
      ForceServerDedupeCheck?: boolean;
    }
  ): void {
    const captureId = draft.CaptureID;
    if (this.pendingRecoveryTimers.has(captureId)) {
      return;
    }
    const safeDelayMs = Math.max(0, delayMs);
    const timer = setTimeout(() => {
      this.pendingRecoveryTimers.delete(captureId);
      if (
        expectedSignOutEpoch !== this.signOutEpoch ||
        expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
        this.activeUndoCaptureHandle?.Draft.CaptureID === captureId ||
        this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
      ) {
        return;
      }
      void this.claimAndCommitInboxCapture(
        draft,
        provider,
        user,
        workspaceScopeKey,
        expectedSignOutEpoch,
        expectedWorkspaceEpoch,
        {
          LocallyQueued: this.locallyQueuedCaptureIds.has(captureId),
          ForceServerDedupeCheck: options?.ForceServerDedupeCheck,
        }
      );
    }, safeDelayMs);
    this.pendingRecoveryTimers.set(captureId, timer);
  }

  private async findExistingInboxNotificationId(
    captureId: string,
    provider: GraphQLDataProvider,
    user: UserInfo
  ): Promise<{ Checked: boolean; ExistingRecordID: string | null; ErrorMessage?: string }> {
    try {
      const rv = new RunView(provider);
      const safeUserId = EscapeSQLString(user.ID);
      const safeCaptureId = EscapeSQLString(captureId);
      const res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: 'MJ: User Notifications',
          ExtraFilter: `UserID = '${safeUserId}' AND ResourceConfiguration LIKE '%"CaptureID":"${safeCaptureId}"%'`,
          Fields: ['ID', 'ResourceConfiguration'],
          MaxRows: 5,
          ResultType: 'simple',
        },
        user
      );
      if (!res.Success) {
        return {
          Checked: false,
          ExistingRecordID: null,
          ErrorMessage: res.ErrorMessage || 'Failed to verify existing inbox notifications.',
        };
      }
      for (const row of res.Results) {
        const cfgRaw = row['ResourceConfiguration'];
        if (typeof cfgRaw !== 'string') {
          continue;
        }
        try {
          const cfg = JSON.parse(cfgRaw) as Record<string, unknown>;
          if (cfg['CaptureID'] === captureId) {
            const rowId = typeof row['ID'] === 'string' ? row['ID'] : null;
            return { Checked: true, ExistingRecordID: rowId ?? 'existing' };
          }
        } catch {
          // Skip malformed notification config rows
        }
      }
      return { Checked: true, ExistingRecordID: null };
    } catch (err) {
      return {
        Checked: false,
        ExistingRecordID: null,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async findExistingInboxCaptureId(
    draft: InboxCaptureDraft,
    provider: GraphQLDataProvider,
    user: UserInfo
  ): Promise<{ Checked: boolean; ExistingRecordID: string | null; ErrorMessage?: string }> {
    if (draft.VisibilityMode === 'shared') {
      const activeInboxProvider = this.getActiveInboxCaptureProvider();
      if (typeof activeInboxProvider?.FindExistingSharedCapture === 'function') {
        try {
          const res = await activeInboxProvider.FindExistingSharedCapture(draft.CaptureID, {
            Provider: provider,
            ContextUser: user,
          });
          return {
            Checked: Boolean(res.Checked),
            ExistingRecordID: res.ExistingRecordID ?? null,
            ErrorMessage: res.ErrorMessage,
          };
        } catch (err) {
          return {
            Checked: false,
            ExistingRecordID: null,
            ErrorMessage: err instanceof Error ? err.message : String(err),
          };
        }
      }
      // Shared captures are never stored in per-user MJ: User Notifications; rely on
      // PersistSharedCapture being idempotent on draft.CaptureID when FindExistingSharedCapture is omitted.
      return { Checked: true, ExistingRecordID: null };
    }
    return this.findExistingInboxNotificationId(draft.CaptureID, provider, user);
  }

  private ensurePendingInboxItemInList(draft: InboxCaptureDraft): void {
    if (!this.CapturedInboxItems.some((item) => item.CaptureID === draft.CaptureID)) {
      this.CapturedInboxItems = [
        {
          CaptureID: draft.CaptureID,
          Channel: draft.Channel,
          TimeLabel: 'Saving…',
          Subject: draft.Subject,
          SenderOrSite: draft.SenderOrSite,
          EntityLabel: draft.LinkedRecordDisplayName || draft.SenderOrSite || this.PlatformDisplayName,
          VisibilityLabel: draft.VisibilityLabel,
          VisibilityMode: draft.VisibilityMode,
          Status: 'pending',
          PersistedRecordID: null,
        },
        ...this.CapturedInboxItems,
      ];
    }
  }

  private async claimAndCommitInboxCapture(
    draft: InboxCaptureDraft,
    provider: GraphQLDataProvider,
    user: UserInfo,
    workspaceScopeKey: string,
    expectedSignOutEpoch: number,
    expectedWorkspaceEpoch: number,
    options?: {
      LocallyQueued?: boolean;
      ForceServerDedupeCheck?: boolean;
    }
  ): Promise<boolean> {
    if (
      expectedSignOutEpoch !== this.signOutEpoch ||
      expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
      this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
    ) {
      return false;
    }
    if (this.locallyUndoneCaptureIds.has(draft.CaptureID)) {
      this.CapturedInboxItems = this.CapturedInboxItems.filter(
        (item) => !(item.CaptureID === draft.CaptureID && item.Status === 'pending')
      );
      this.cdr.markForCheck();
      return false;
    }

    // Wait for this capture's own durable enqueue to complete before claiming so rapid
    // back-to-back captures can never outrun their own storage write.
    await this.waitForPendingInboxEnqueue(draft.CaptureID);
    if (
      expectedSignOutEpoch !== this.signOutEpoch ||
      expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
      this.locallyUndoneCaptureIds.has(draft.CaptureID) ||
      this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
    ) {
      return false;
    }

    const claimResult = await this.tryClaimDurablePendingInboxCapture(
      draft.CaptureID,
      user.ID,
      workspaceScopeKey
    );
    if (
      expectedSignOutEpoch !== this.signOutEpoch ||
      expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
      this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
    ) {
      if (claimResult.Status === 'claimed') {
        await this.releaseDurablePendingInboxClaim(draft.CaptureID, workspaceScopeKey);
      }
      return false;
    }
    if (claimResult.Status === 'resolved') {
      this.dedupeRetryAttemptsByCaptureId.delete(draft.CaptureID);
      this.locallyQueuedCaptureIds.delete(draft.CaptureID);
      if (claimResult.Resolution === 'undone') {
        this.CapturedInboxItems = this.CapturedInboxItems.filter(
          (item) => !(item.CaptureID === draft.CaptureID && item.Status === 'pending')
        );
      } else if (claimResult.Resolution === 'failed') {
        this.updateInboxCaptureItemStatus(draft.CaptureID, 'failed', 'Save failed', null);
      } else {
        this.updateInboxCaptureItemStatus(draft.CaptureID, 'saved', 'Saved', null);
      }
      this.cdr.markForCheck();
      return false;
    }
    if (claimResult.Status === 'already-claimed') {
      // Another panel holds a fresh commit claim; schedule a retry for when that claim goes stale
      // so closing the owning panel mid-commit never strands the capture.
      const claimedAtMs = Date.parse(claimResult.ClaimedAtIso);
      const claimExpiryMs = Number.isFinite(claimedAtMs)
        ? claimedAtMs + ExtensionSidePanelRootComponent.PENDING_INBOX_CLAIM_STALE_MS
        : Date.now() + ExtensionSidePanelRootComponent.PENDING_INBOX_CLAIM_STALE_MS;
      const retryDelayMs = Math.max(
        ExtensionSidePanelRootComponent.PENDING_INBOX_CLAIM_RETRY_MIN_DELAY_MS,
        claimExpiryMs - Date.now() + ExtensionSidePanelRootComponent.PENDING_INBOX_CLAIM_RETRY_SKEW_MS
      );
      this.schedulePendingInboxRecoveryTimer(
        draft,
        provider,
        user,
        workspaceScopeKey,
        expectedSignOutEpoch,
        expectedWorkspaceEpoch,
        retryDelayMs,
        { ForceServerDedupeCheck: true }
      );
      return false;
    }

    const wasLocallyQueued =
      Boolean(options?.LocallyQueued) || this.locallyQueuedCaptureIds.has(draft.CaptureID);
    if (claimResult.Status === 'not-found') {
      if (!wasLocallyQueued || this.locallyUndoneCaptureIds.has(draft.CaptureID)) {
        this.CapturedInboxItems = this.CapturedInboxItems.filter(
          (item) => !(item.CaptureID === draft.CaptureID && item.Status === 'pending')
        );
        this.cdr.markForCheck();
        return false;
      }
      // Never silently drop a capture queued by this panel without an explicit undo/commit tombstone.
    }

    this.ensurePendingInboxItemInList(draft);

    const needsServerDedupeCheck =
      Boolean(options?.ForceServerDedupeCheck) ||
      (claimResult.Status === 'claimed' && claimResult.ReclaimedFromOtherPanel) ||
      claimResult.Status === 'not-found';
    if (needsServerDedupeCheck) {
      const dedupe = await this.findExistingInboxCaptureId(draft, provider, user);
      if (
        expectedSignOutEpoch !== this.signOutEpoch ||
        expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
        this.locallyUndoneCaptureIds.has(draft.CaptureID) ||
        this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
      ) {
        if (claimResult.Status === 'claimed') {
          await this.releaseDurablePendingInboxClaim(draft.CaptureID, workspaceScopeKey);
        }
        return false;
      }
      if (!dedupe.Checked) {
        // Dedupe lookup failed transiently before any save was attempted: release the claim,
        // keep the draft queued so neither panel loses it or duplicates an earlier save,
        // display 'Will retry', and schedule another attempt with ForceServerDedupeCheck.
        if (claimResult.Status === 'claimed') {
          await this.releaseDurablePendingInboxClaim(draft.CaptureID, workspaceScopeKey);
        }
        if (
          expectedSignOutEpoch !== this.signOutEpoch ||
          expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
          this.locallyUndoneCaptureIds.has(draft.CaptureID) ||
          this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
        ) {
          return false;
        }
        const retryDelayMs = this.computeNextDedupeRetryDelayMs(draft.CaptureID);
        this.updateInboxCaptureItemStatus(draft.CaptureID, 'pending', 'Will retry', null);
        this.schedulePendingInboxRecoveryTimer(
          draft,
          provider,
          user,
          workspaceScopeKey,
          expectedSignOutEpoch,
          expectedWorkspaceEpoch,
          retryDelayMs,
          { ForceServerDedupeCheck: true }
        );
        this.cdr.markForCheck();
        return false;
      }
      this.dedupeRetryAttemptsByCaptureId.delete(draft.CaptureID);
      if (dedupe.ExistingRecordID !== null) {
        this.locallyQueuedCaptureIds.delete(draft.CaptureID);
        await this.removeDurablePendingInboxCapture(
          draft.CaptureID,
          user.ID,
          workspaceScopeKey,
          'committed'
        );
        this.updateInboxCaptureItemStatus(draft.CaptureID, 'saved', 'Saved', dedupe.ExistingRecordID);
        this.cdr.markForCheck();
        return true;
      }
    }

    const saved = await this.commitInboxCaptureToMJ(
      draft,
      provider,
      user,
      workspaceScopeKey,
      expectedSignOutEpoch,
      expectedWorkspaceEpoch
    );
    if (!saved && claimResult.Status === 'claimed') {
      await this.releaseDurablePendingInboxClaim(draft.CaptureID, workspaceScopeKey);
    }
    return saved;
  }

  private async persistRecordNoteToMJ(
    note: SidePanelRecentNote,
    provider: GraphQLDataProvider,
    user: UserInfo
  ): Promise<{ Success: boolean; ErrorMessage?: string }> {
    try {
      const rv = new RunView(provider);
      const safeUserId = EscapeSQLString(user.ID);
      const safeKey = EscapeSQLString(ExtensionSidePanelRootComponent.RECORD_NOTES_SETTING_KEY);
      const existingRes = await rv.RunView<MJUserSettingEntity>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${safeUserId}' AND Setting = '${safeKey}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user
      );

      if (!existingRes.Success) {
        return {
          Success: false,
          ErrorMessage: existingRes.ErrorMessage || 'Failed to read existing notes from user settings.',
        };
      }

      let settingEntity: MJUserSettingEntity;
      let existingNotes: SidePanelRecentNote[] = [];
      if (existingRes.Results.length > 0) {
        settingEntity = existingRes.Results[0];
        existingNotes = this.parsePersistedNotesJson(settingEntity.Value);
      } else {
        settingEntity = await provider.GetEntityObject<MJUserSettingEntity>(
          'MJ: User Settings',
          user
        );
        settingEntity.NewRecord();
        settingEntity.UserID = user.ID;
        settingEntity.Setting = ExtensionSidePanelRootComponent.RECORD_NOTES_SETTING_KEY;
      }

      const updatedNotes = [note, ...existingNotes.filter((n) => n.Id !== note.Id)];
      const serializedNotes = updatedNotes.map((entry) => ({
        Id: entry.Id,
        CreatedAtIso: entry.CreatedAtIso,
        Text: entry.Text,
        EntityLabel: entry.EntityLabel,
        ...(entry.EntityName !== undefined ? { EntityName: entry.EntityName } : {}),
        ...(entry.RecordID !== undefined ? { RecordID: entry.RecordID } : {}),
        ...(entry.PageUrl !== undefined ? { PageUrl: entry.PageUrl } : {}),
      }));
      settingEntity.Value = JSON.stringify(serializedNotes);
      const saved = await settingEntity.Save();
      if (!saved) {
        return {
          Success: false,
          ErrorMessage:
            settingEntity.LatestResult?.CompleteMessage || 'Failed to save note to user settings.',
        };
      }
      return { Success: true };
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async commitInboxCaptureToMJ(
    draft: InboxCaptureDraft,
    provider: GraphQLDataProvider,
    user: UserInfo,
    workspaceScopeKey: string,
    expectedSignOutEpoch: number,
    expectedWorkspaceEpoch: number = this.userWorkspaceEpoch
  ): Promise<boolean> {
    if (
      expectedSignOutEpoch !== this.signOutEpoch ||
      expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
      this.buildActiveWorkspaceScopeKey(user.ID) !== workspaceScopeKey
    ) {
      return false;
    }
    try {
      const safeSourceUrl = this.sanitizeInboxCaptureUrlForPrivacy(draft.SourceUrl);
      if (draft.VisibilityMode === 'shared') {
        const activeInboxProvider = this.getActiveInboxCaptureProvider();
        if (
          !activeInboxProvider?.TeamSharingEnabled ||
          typeof activeInboxProvider.PersistSharedCapture !== 'function'
        ) {
          this.locallyQueuedCaptureIds.delete(draft.CaptureID);
          await this.removeDurablePendingInboxCapture(
            draft.CaptureID,
            user.ID,
            workspaceScopeKey,
            'failed'
          );
          this.updateInboxCaptureItemStatus(draft.CaptureID, 'failed', 'Save failed', null);
          this.showToast('Inbox save failed: Team sharing is not configured on this workspace.');
          this.cdr.markForCheck();
          return false;
        }
        const sanitizedDraft: InboxCaptureDraft = {
          ...draft,
          SourceUrl: safeSourceUrl,
        };
        const sharedRes = await activeInboxProvider.PersistSharedCapture(sanitizedDraft, {
          Provider: provider,
          ContextUser: user,
        });
        this.locallyQueuedCaptureIds.delete(draft.CaptureID);
        await this.removeDurablePendingInboxCapture(
          draft.CaptureID,
          user.ID,
          workspaceScopeKey,
          sharedRes.Success ? 'committed' : 'failed'
        );
        if (
          expectedSignOutEpoch !== this.signOutEpoch ||
          expectedWorkspaceEpoch !== this.userWorkspaceEpoch
        ) {
          return sharedRes.Success;
        }
        if (!sharedRes.Success) {
          const errMsg = sharedRes.ErrorMessage || 'Failed to share item with team Inbox.';
          this.updateInboxCaptureItemStatus(draft.CaptureID, 'failed', 'Save failed', null);
          this.showToast(`Inbox save failed: ${errMsg}`);
          this.cdr.markForCheck();
          return false;
        }
        this.updateInboxCaptureItemStatus(
          draft.CaptureID,
          'saved',
          'Saved',
          sharedRes.RecordID ?? null
        );
        this.showToast(`Saved to Unified Inbox (${draft.VisibilityLabel}).`);
        this.cdr.markForCheck();
        return true;
      }
      const notification = await provider.GetEntityObject<MJUserNotificationEntity>(
        'MJ: User Notifications',
        user
      );
      notification.NewRecord();
      notification.UserID = user.ID;
      notification.Title = draft.Subject.slice(0, 255);
      notification.Message = [
        `Captured via ${draft.Channel} (${draft.VisibilityLabel})`,
        draft.LinkedRecordDisplayName
          ? `Linked record: ${draft.LinkedRecordDisplayName}${draft.LinkedEntityName ? ` (${draft.LinkedEntityName})` : ''}`
          : null,
        safeSourceUrl,
      ]
        .filter((line): line is string => Boolean(line))
        .join('\n');
      if (draft.LinkedRecordID && IsValidUUID(draft.LinkedRecordID)) {
        notification.ResourceRecordID = draft.LinkedRecordID;
      }
      notification.ResourceConfiguration = JSON.stringify({
        Source: 'BrowserExtension',
        CaptureID: draft.CaptureID,
        Channel: draft.Channel,
        SourceUrl: safeSourceUrl,
        VisibilityMode: draft.VisibilityMode,
        PayloadStrategy: draft.PayloadStrategy,
        LinkedEntityName: draft.LinkedEntityName,
        LinkedRecordID: draft.LinkedRecordID,
        LinkedRecordDisplayName: draft.LinkedRecordDisplayName,
      });
      notification.Unread = true;

      const saved = await notification.Save();
      this.locallyQueuedCaptureIds.delete(draft.CaptureID);
      await this.removeDurablePendingInboxCapture(
        draft.CaptureID,
        user.ID,
        workspaceScopeKey,
        saved ? 'committed' : 'failed'
      );
      if (
        expectedSignOutEpoch !== this.signOutEpoch ||
        expectedWorkspaceEpoch !== this.userWorkspaceEpoch
      ) {
        return saved;
      }
      if (!saved) {
        const errMsg =
          notification.LatestResult?.CompleteMessage || 'Failed to save item to Unified Inbox.';
        this.updateInboxCaptureItemStatus(draft.CaptureID, 'failed', 'Save failed', null);
        this.showToast(`Inbox save failed: ${errMsg}`);
        this.cdr.markForCheck();
        return false;
      }

      this.updateInboxCaptureItemStatus(draft.CaptureID, 'saved', 'Saved', notification.ID);
      this.showToast(`Saved to Unified Inbox (${draft.VisibilityLabel}).`);
      this.cdr.markForCheck();
      return true;
    } catch (err) {
      this.locallyQueuedCaptureIds.delete(draft.CaptureID);
      await this.removeDurablePendingInboxCapture(
        draft.CaptureID,
        user.ID,
        workspaceScopeKey,
        'failed'
      );
      if (
        expectedSignOutEpoch === this.signOutEpoch &&
        expectedWorkspaceEpoch === this.userWorkspaceEpoch
      ) {
        const msg = err instanceof Error ? err.message : String(err);
        this.updateInboxCaptureItemStatus(draft.CaptureID, 'failed', 'Save failed', null);
        this.showToast(`Inbox save failed: ${msg}`);
        this.cdr.markForCheck();
      }
      return false;
    }
  }

  private updateInboxCaptureItemStatus(
    captureId: string,
    status: 'pending' | 'saved' | 'failed',
    timeLabel: string,
    persistedRecordId: string | null
  ): void {
    this.CapturedInboxItems = this.CapturedInboxItems.map((item) =>
      item.CaptureID === captureId
        ? {
            ...item,
            Status: status,
            TimeLabel: timeLabel,
            PersistedRecordID: persistedRecordId,
          }
        : item
    );
  }

  /**
   * Formats a note's ISO-8601 `CreatedAtIso` timestamp into a relative time string (`Just now`,
   * `5m ago`, `2h ago`, `3d ago`) or a local calendar date for older notes. Returns `'Saved'`
   * when the timestamp is missing or unparseable.
   */
  public FormatNoteTimestamp(createdAtIso: string | undefined, nowMs: number = Date.now()): string {
    if (!createdAtIso || typeof createdAtIso !== 'string') {
      return 'Saved';
    }
    const ts = Date.parse(createdAtIso);
    if (!Number.isFinite(ts)) {
      return 'Saved';
    }
    const diffMs = nowMs - ts;
    const msPerMinute = 60_000;
    const msPerHour = 60 * msPerMinute;
    const msPerDay = 24 * msPerHour;
    const relativeDaysCutoff = 7 * msPerDay;

    if (diffMs >= -msPerMinute && diffMs < msPerMinute) {
      return 'Just now';
    }
    if (diffMs >= msPerMinute && diffMs < msPerHour) {
      return `${Math.floor(diffMs / msPerMinute)}m ago`;
    }
    if (diffMs >= msPerHour && diffMs < msPerDay) {
      return `${Math.floor(diffMs / msPerHour)}h ago`;
    }
    if (diffMs >= msPerDay && diffMs < relativeDaysCutoff) {
      return `${Math.floor(diffMs / msPerDay)}d ago`;
    }
    const noteDate = new Date(ts);
    const nowDate = new Date(nowMs);
    const sameYear = noteDate.getFullYear() === nowDate.getFullYear();
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
    }).format(noteDate);
  }

  /**
   * Returns the dynamically formatted timestamp label for a {@link SidePanelRecentNote},
   * derived strictly from `CreatedAtIso` (never trusting stale persisted display strings).
   */
  public GetRecentNoteTimestampLabel(note: SidePanelRecentNote): string {
    return this.FormatNoteTimestamp(note.CreatedAtIso);
  }

  private parsePersistedNotesJson(raw: string | null | undefined): SidePanelRecentNote[] {
    if (!raw || !raw.trim()) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      const notes: SidePanelRecentNote[] = [];
      for (const entry of parsed) {
        if (!this.isPlainRecord(entry)) {
          continue;
        }
        const id = typeof entry['Id'] === 'string' ? entry['Id'] : '';
        const text = typeof entry['Text'] === 'string' ? entry['Text'] : '';
        const entityLabel = typeof entry['EntityLabel'] === 'string' ? entry['EntityLabel'] : 'Workspace';
        const createdAtIso =
          typeof entry['CreatedAtIso'] === 'string' && entry['CreatedAtIso'].trim().length > 0
            ? entry['CreatedAtIso'].trim()
            : undefined;
        if (id && text) {
          notes.push({
            Id: id,
            Text: text,
            EntityLabel: entityLabel,
            CreatedAtLabel: this.FormatNoteTimestamp(createdAtIso),
            CreatedAtIso: createdAtIso,
            EntityName: typeof entry['EntityName'] === 'string' ? entry['EntityName'] : null,
            RecordID: typeof entry['RecordID'] === 'string' ? entry['RecordID'] : null,
            PageUrl: typeof entry['PageUrl'] === 'string' ? entry['PageUrl'] : undefined,
          });
        }
      }
      return notes;
    } catch {
      return [];
    }
  }

  private normalizeServerUrlForScope(rawUrl: string | null | undefined): string {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) {
      return '';
    }
    try {
      const parsed = new URL(trimmed);
      const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
      return `${parsed.origin.toLowerCase()}${cleanPath}`;
    } catch {
      return trimmed.toLowerCase().replace(/\/+$/, '');
    }
  }

  private buildWorkspaceScopeKey(userId: string, serverUrl: string): string {
    return `${NormalizeUUID(userId)}@${this.normalizeServerUrlForScope(serverUrl)}`;
  }

  private getActiveConnectedServerUrl(): string {
    return this.connectedSessionServerUrl || this.ConnectedServerUrl;
  }

  private buildActiveWorkspaceScopeKey(userId: string): string {
    return this.buildWorkspaceScopeKey(userId, this.getActiveConnectedServerUrl());
  }

  private resetUserScopedWorkspaceState(): void {
    this.userWorkspaceEpoch += 1;
    this.clearPendingInboxRecoveryTimers();
    this.pendingInboxEnqueuePromises.clear();
    this.locallyQueuedCaptureIds.clear();
    this.locallyUndoneCaptureIds.clear();
    if (this.activeUndoCaptureHandle) {
      this.activeUndoCaptureHandle.Dispose();
      this.activeUndoCaptureHandle = null;
    }
    this.clearToastState();
    this.RecentNotes = [];
    this.RecentNotesExpanded = false;
    this.InlineNoteDraft = '';
    this.LogNoteOpen = false;
    this.IsSavingNote = false;
    this.IsSavingFavorite = false;
    this.savedFavoriteIdsByRecordKey.clear();
    this.CapturedInboxItems = [];
    this.InboxCaptureMode = 'private';
    this.PendingInboxCaptureTarget = null;
    this.userToggledConnectedAppsThisSession = false;
  }

  private async hydrateUserExtensionWorkspaceData(
    provider: GraphQLDataProvider,
    user: UserInfo,
    expectedHydrationSeq: number,
    connectedServerUrl?: string
  ): Promise<void> {
    if (expectedHydrationSeq !== this.sessionHydrationSeq) {
      return;
    }
    const effectiveServerUrl = connectedServerUrl ?? this.ConnectedServerUrl;
    this.connectedSessionServerUrl = effectiveServerUrl;
    const nextScopeKey = this.buildWorkspaceScopeKey(user.ID, effectiveServerUrl);
    if (this.lastHydratedWorkspaceScopeKey !== null && this.lastHydratedWorkspaceScopeKey !== nextScopeKey) {
      this.resetUserScopedWorkspaceState();
    }
    this.lastHydratedWorkspaceScopeKey = nextScopeKey;
    const expectedWorkspaceEpoch = this.userWorkspaceEpoch;

    try {
      const favorites = UserInfoEngine.Instance.UserFavorites ?? [];
      this.savedFavoriteIdsByRecordKey.clear();
      for (const fav of favorites) {
        if (fav.EntityID && fav.RecordID && fav.ID) {
          const key = `${NormalizeUUID(fav.EntityID)}:${fav.RecordID}`;
          this.savedFavoriteIdsByRecordKey.set(key, fav.ID);
        }
      }
    } catch {
      // UserFavorites may be unavailable or permission-constrained on minimal providers
    }

    let restoredConnectedAppsFromEngine = false;
    try {
      if (UserInfoEngine.Instance.Loaded) {
        const enginePrefsRaw = UserInfoEngine.Instance.GetSetting(
          ExtensionSidePanelRootComponent.CONNECTED_APPS_SETTING_KEY,
          user
        );
        const parsedEnginePrefs = this.parseConnectedAppsPrefsJson(enginePrefsRaw);
        if (parsedEnginePrefs && !this.userToggledConnectedAppsThisSession) {
          this.applyPersistedConnectedAppPrefs(parsedEnginePrefs);
          restoredConnectedAppsFromEngine = true;
        }
      }
    } catch {
      // UserInfoEngine settings may be unavailable on minimal mock providers
    }

    const persistedCaptureIds = new Set<string>();
    try {
      const rv = new RunView(provider);
      const safeUserId = EscapeSQLString(user.ID);
      const safeNotesKey = EscapeSQLString(ExtensionSidePanelRootComponent.RECORD_NOTES_SETTING_KEY);
      const safeAppsKey = EscapeSQLString(ExtensionSidePanelRootComponent.CONNECTED_APPS_SETTING_KEY);
      const results = await rv.RunViews([
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${safeUserId}' AND Setting IN ('${safeNotesKey}', '${safeAppsKey}')`,
          Fields: ['ID', 'Setting', 'Value'],
          MaxRows: 5,
          ResultType: 'simple',
        },
        {
          EntityName: 'MJ: User Notifications',
          ExtraFilter: `UserID = '${safeUserId}' AND ResourceConfiguration LIKE '%"Source":"BrowserExtension"%'`,
          Fields: ['ID', 'Title', 'ResourceConfiguration', '__mj_CreatedAt'],
          OrderBy: '__mj_CreatedAt DESC',
          MaxRows: 15,
          ResultType: 'simple',
        },
      ], user);
      if (
        expectedHydrationSeq !== this.sessionHydrationSeq ||
        expectedWorkspaceEpoch !== this.userWorkspaceEpoch
      ) {
        return;
      }
      const settingsRes = results[0];
      if (settingsRes?.Success) {
        let foundNotesSetting = false;
        for (const row of settingsRes.Results as Array<Record<string, unknown>>) {
          const settingName = typeof row['Setting'] === 'string' ? row['Setting'] : '';
          const rawVal = typeof row['Value'] === 'string' ? row['Value'] : null;
          if (settingName === ExtensionSidePanelRootComponent.RECORD_NOTES_SETTING_KEY) {
            this.RecentNotes = rawVal ? this.parsePersistedNotesJson(rawVal) : [];
            foundNotesSetting = true;
          } else if (
            settingName === ExtensionSidePanelRootComponent.CONNECTED_APPS_SETTING_KEY &&
            rawVal &&
            !restoredConnectedAppsFromEngine &&
            !this.userToggledConnectedAppsThisSession
          ) {
            const parsedPrefs = this.parseConnectedAppsPrefsJson(rawVal);
            if (parsedPrefs) {
              this.applyPersistedConnectedAppPrefs(parsedPrefs);
            }
          }
        }
        if (!foundNotesSetting) {
          this.RecentNotes = [];
        }
      }
      const inboxRes = results[1];
      if (inboxRes?.Success) {
        const hydratedCaptures: SidePanelInboxCaptureItem[] = [];
        for (const row of inboxRes.Results as Array<Record<string, unknown>>) {
          const cfgRaw = row['ResourceConfiguration'];
          if (typeof cfgRaw !== 'string') {
            continue;
          }
          try {
            const cfg = JSON.parse(cfgRaw) as Record<string, unknown>;
            if (cfg['Source'] !== 'BrowserExtension') {
              continue;
            }
            const channelVal = cfg['Channel'];
            const channel: 'Gmail' | 'Outlook' | 'Web' =
              channelVal === 'Gmail' || channelVal === 'Outlook' ? channelVal : 'Web';
            const modeVal = cfg['VisibilityMode'] === 'shared' ? 'shared' : 'private';
            const captureId =
              typeof cfg['CaptureID'] === 'string' ? cfg['CaptureID'] : String(row['ID'] ?? '');
            if (captureId) {
              persistedCaptureIds.add(captureId);
            }
            hydratedCaptures.push({
              CaptureID: captureId,
              Channel: channel,
              TimeLabel: 'Saved',
              Subject: typeof row['Title'] === 'string' ? row['Title'] : 'Captured Page',
              SenderOrSite:
                typeof cfg['LinkedRecordDisplayName'] === 'string'
                  ? cfg['LinkedRecordDisplayName']
                  : 'Web',
              EntityLabel:
                typeof cfg['LinkedRecordDisplayName'] === 'string'
                  ? cfg['LinkedRecordDisplayName']
                  : this.PlatformDisplayName,
              VisibilityLabel: modeVal === 'shared' ? 'Share With Team' : 'Only Me',
              VisibilityMode: modeVal,
              Status: 'saved',
              PersistedRecordID: typeof row['ID'] === 'string' ? row['ID'] : null,
            });
          } catch {
            // Skip malformed notification config rows
          }
        }
        const activeCaptureId = this.activeUndoCaptureHandle?.Draft.CaptureID ?? null;
        const preservedActivePending =
          activeCaptureId && !hydratedCaptures.some((c) => c.CaptureID === activeCaptureId)
            ? this.CapturedInboxItems.find((item) => item.CaptureID === activeCaptureId) ?? null
            : null;
        this.CapturedInboxItems = preservedActivePending
          ? [preservedActivePending, ...hydratedCaptures]
          : hydratedCaptures;
      }
    } catch {
      // Minimal mock providers without RunViews support degrade cleanly
    }

    // Recover and commit any pending durable Inbox captures left over from a prior panel close
    // once their 10-second undo window expires (strictly scoped to the currently signed-in user AND server).
    await this.recoverDurablePendingInboxCaptures(
      provider,
      user,
      nextScopeKey,
      persistedCaptureIds,
      expectedHydrationSeq,
      expectedWorkspaceEpoch
    );
  }

  private async recoverDurablePendingInboxCaptures(
    provider: GraphQLDataProvider,
    user: UserInfo,
    workspaceScopeKey: string,
    alreadyPersistedCaptureIds: ReadonlySet<string>,
    expectedHydrationSeq: number,
    expectedWorkspaceEpoch: number
  ): Promise<void> {
    const pendingEntries = await this.readDurablePendingInboxCaptures();
    if (
      expectedHydrationSeq !== this.sessionHydrationSeq ||
      expectedWorkspaceEpoch !== this.userWorkspaceEpoch ||
      pendingEntries.length === 0
    ) {
      return;
    }
    const startSignOutEpoch = this.signOutEpoch;
    const scopedEntries = pendingEntries.filter(
      (e) => UUIDsEqual(e.UserID, user.ID) && e.WorkspaceScopeKey === workspaceScopeKey
    );
    for (const entry of scopedEntries) {
      if (
        expectedHydrationSeq !== this.sessionHydrationSeq ||
        expectedWorkspaceEpoch !== this.userWorkspaceEpoch
      ) {
        return;
      }
      const draft = entry.Draft;
      if (alreadyPersistedCaptureIds.has(draft.CaptureID)) {
        await this.removeDurablePendingInboxCapture(
          draft.CaptureID,
          user.ID,
          workspaceScopeKey,
          'committed'
        );
        continue;
      }
      // F-3: Never prematurely commit a capture currently owned by this panel's live undo handle
      if (this.activeUndoCaptureHandle?.Draft.CaptureID === draft.CaptureID) {
        continue;
      }
      if (this.pendingRecoveryTimers.has(draft.CaptureID)) {
        continue;
      }

      const expiresAtMs = Date.parse(draft.UndoExpiresAtIso);
      const remainingMs = Number.isFinite(expiresAtMs) ? expiresAtMs - Date.now() : 0;
      if (remainingMs > 0) {
        // F-3: Wait until the 10-second undo window elapses, then re-read and claim atomically
        this.schedulePendingInboxRecoveryTimer(
          draft,
          provider,
          user,
          workspaceScopeKey,
          startSignOutEpoch,
          expectedWorkspaceEpoch,
          remainingMs
        );
        continue;
      }

      await this.claimAndCommitInboxCapture(
        draft,
        provider,
        user,
        workspaceScopeKey,
        startSignOutEpoch,
        expectedWorkspaceEpoch
      );
    }
  }

  public OnToastUndo(): void {
    const cb = this.ToastUndoCallback;
    this.clearToastState();
    if (cb) {
      cb();
    }
    this.cdr.markForCheck();
  }

  private initializeConnectedApps(): void {
    const registered = ExtensionContextProviderRegistry.Instance.DiscoverRegisteredProviders();
    const enabledConfigKeys = this.BrandProfile.EnabledContextProviders;
    const hasAllowlist = Boolean(enabledConfigKeys && enabledConfigKeys.length > 0);
    const allowSet = hasAllowlist ? ResolveContextProviderAllowlistKeys(enabledConfigKeys!) : null;

    const isProviderAllowedByConfig = (provider: BaseExtensionContextProvider): boolean => {
      if (!allowSet) {
        return provider.EnabledByDefault;
      }
      return (
        allowSet.has(provider.ProviderKey.toLowerCase()) ||
        allowSet.has(provider.OpenAppSlug.toLowerCase())
      );
    };

    const items: ConnectedAppProviderItem[] = [];
    const commonProviders = registered.filter(
      (p) =>
        p.OpenAppSlug.toLowerCase() === 'bizapps-common' &&
        (p.ProviderKey === 'linkedin-person' || p.ProviderKey === 'company-website-org')
    );
    const otherProviders = registered.filter((p) => !commonProviders.includes(p));

    const safeGetDescriptor = (provider: BaseExtensionContextProvider) => {
      try {
        return provider.GetDescriptor();
      } catch (err: unknown) {
        console.warn(
          `[ExtensionSidePanel] Provider "${provider.ProviderKey}" failed in GetDescriptor:`,
          err
        );
        return {
          ProviderKey: provider.ProviderKey,
          OpenAppSlug: provider.OpenAppSlug,
          FriendlyName: provider.FriendlyName,
          FriendlyDescription: provider.FriendlyDescription,
          DisplayName: provider.DisplayName,
          Priority: provider.Priority,
          UrlPatterns: [] as string[],
          EnabledByDefault: provider.EnabledByDefault,
          IconClass: provider.IconClass,
          DriverClassName: provider.GetDriverClassName(),
        };
      }
    };

    if (commonProviders.length > 0) {
      const descriptors = commonProviders.map((p) => safeGetDescriptor(p));
      const allowedSubKeys = commonProviders
        .filter((p) => isProviderAllowedByConfig(p))
        .map((p) => p.ProviderKey);
      const allPatterns = Array.from(new Set(descriptors.flatMap((d) => d.UrlPatterns)));
      items.push({
        Key: 'bizapps-common',
        ProviderKeys: commonProviders.map((p) => p.ProviderKey),
        AllowedProviderKeys: hasAllowlist ? allowedSubKeys : undefined,
        AllowedByPolicy: !hasAllowlist || allowedSubKeys.length > 0,
        OpenAppSlug: 'bizapps-common',
        FriendlyName: 'Contacts & Organizations',
        FriendlyDescription: 'Auto-match people on LinkedIn and company websites',
        IconClass: 'fa-solid fa-users',
        DriverClassName: descriptors.map((d) => d.DriverClassName).join(' · '),
        PriorityLabel: `Priority ${descriptors.map((d) => d.Priority).join(' / ')}`,
        UrlPatternSummary: allPatterns.join(' · ') || 'linkedin.com/in/* · company domains',
        Enabled: hasAllowlist ? allowedSubKeys.length > 0 : commonProviders.some((p) => p.EnabledByDefault),
      });
    }

    const builtInSlugToKey: Record<string, string> = {
      'bizapps-sales': 'bizapps-sales',
      'bizapps-events': 'bizapps-events',
      'mj-inbox': 'mj-inbox',
      'mj-coach-marks': 'mj-coach-marks',
    };
    const usedKeys = new Set<string>(items.map((i) => i.Key));

    for (const provider of otherProviders) {
      const desc = safeGetDescriptor(provider);
      const preferredKey = builtInSlugToKey[desc.OpenAppSlug.toLowerCase()];
      const itemKey =
        preferredKey && !usedKeys.has(preferredKey) ? preferredKey : desc.ProviderKey;
      usedKeys.add(itemKey);
      let ruleCount = 0;
      let facetCount = 0;
      try {
        ruleCount = provider.GetContextRules().length;
      } catch (err: unknown) {
        console.warn(
          `[ExtensionSidePanel] Provider "${provider.ProviderKey}" failed in GetContextRules:`,
          err
        );
      }
      try {
        facetCount = provider.GetEntityFacets().length;
      } catch (err: unknown) {
        console.warn(
          `[ExtensionSidePanel] Provider "${provider.ProviderKey}" failed in GetEntityFacets:`,
          err
        );
      }
      const isFacetOnly = ruleCount === 0 && facetCount > 0;
      const patternSummary =
        desc.UrlPatterns.length > 0
          ? desc.UrlPatterns.join(' · ')
          : isFacetOnly
            ? 'Braids onto People & Organizations'
            : 'All active tabs';
      const allowedForProvider = isProviderAllowedByConfig(provider);
      items.push({
        Key: itemKey,
        ProviderKeys: [desc.ProviderKey],
        AllowedProviderKeys: hasAllowlist ? (allowedForProvider ? [desc.ProviderKey] : []) : undefined,
        AllowedByPolicy: !hasAllowlist || allowedForProvider,
        OpenAppSlug: desc.OpenAppSlug,
        FriendlyName: desc.FriendlyName,
        FriendlyDescription: desc.FriendlyDescription,
        IconClass: desc.IconClass || 'fa-solid fa-plug',
        DriverClassName: desc.DriverClassName,
        PriorityLabel: isFacetOnly ? 'Stage 2 Facet' : `Priority ${desc.Priority}`,
        UrlPatternSummary: patternSummary,
        Enabled: allowedForProvider,
      });
    }

    const canonicalOrder: Record<string, number> = {
      'bizapps-common': 0,
      'bizapps-sales': 1,
      'bizapps-events': 2,
      'mj-inbox': 3,
      'mj-coach-marks': 4,
    };
    items.sort((a, b) => {
      const rankA = canonicalOrder[a.Key] ?? 100;
      const rankB = canonicalOrder[b.Key] ?? 100;
      if (rankA !== rankB) {
        return rankA - rankB;
      }
      return a.FriendlyName.localeCompare(b.FriendlyName);
    });

    this.ConnectedApps = items;
    this.syncEnabledProvidersToContextEngine();
  }

  private restoreConnectedAppsFromLocalStorage(): Promise<void> {
    const chromeApi = this.getChromeApi();
    if (!chromeApi?.storage?.local?.get) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      try {
        chromeApi.storage!.local!.get(['mj_ext_connected_apps_prefs'], (items) => {
          const saved = items?.mj_ext_connected_apps_prefs;
          if (saved && this.isPlainRecord(saved) && !this.userToggledConnectedAppsThisSession) {
            const normalized: Record<string, boolean> = {};
            for (const [key, val] of Object.entries(saved)) {
              if (typeof val === 'boolean') {
                normalized[key] = val;
              }
            }
            this.applyPersistedConnectedAppPrefs(normalized);
            this.cdr.markForCheck();
          }
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  private applyPersistedConnectedAppPrefs(prefs: Readonly<Record<string, boolean>>): void {
    for (const app of this.ConnectedApps) {
      if (!app.AllowedByPolicy || (app.AllowedProviderKeys !== undefined && app.AllowedProviderKeys.length === 0)) {
        app.Enabled = false;
        continue;
      }
      if (typeof prefs[app.Key] === 'boolean') {
        app.Enabled = prefs[app.Key];
      }
    }
    this.syncEnabledProvidersToContextEngine();
  }

  private parseConnectedAppsPrefsJson(raw: string | null | undefined): Record<string, boolean> | null {
    if (!raw || !raw.trim()) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!this.isPlainRecord(parsed)) {
        return null;
      }
      const out: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'boolean') {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  private persistConnectedAppPreferences(): void {
    const prefs: Record<string, boolean> = {};
    for (const app of this.ConnectedApps) {
      prefs[app.Key] = app.AllowedByPolicy ? app.Enabled : false;
    }
    const chromeApi = this.getChromeApi();
    try {
      chromeApi?.storage?.local?.set({ mj_ext_connected_apps_prefs: prefs });
    } catch {
      // Ignore storage errors in non-extension contexts
    }
    if (this.CanPersistWorkspaceActions && this.GraphQLProvider && this.CurrentUser) {
      void this.persistConnectedAppPreferencesToMJ(
        prefs,
        this.GraphQLProvider,
        this.CurrentUser,
        this.signOutEpoch
      );
    }
  }

  private async persistConnectedAppPreferencesToMJ(
    prefs: Record<string, boolean>,
    provider: GraphQLDataProvider,
    user: UserInfo,
    expectedSignOutEpoch: number
  ): Promise<void> {
    if (expectedSignOutEpoch !== this.signOutEpoch) {
      return;
    }
    const serialized = JSON.stringify(prefs);
    try {
      if (UserInfoEngine.Instance.Loaded && typeof UserInfoEngine.Instance.SetSetting === 'function') {
        const engineSaved = await UserInfoEngine.Instance.SetSetting(
          ExtensionSidePanelRootComponent.CONNECTED_APPS_SETTING_KEY,
          serialized,
          user
        );
        if (engineSaved) {
          return;
        }
      }
    } catch {
      // Fall back to direct MJ: User Settings save below when UserInfoEngine is unconfigured
    }
    try {
      const rv = new RunView(provider);
      const safeUserId = EscapeSQLString(user.ID);
      const safeKey = EscapeSQLString(ExtensionSidePanelRootComponent.CONNECTED_APPS_SETTING_KEY);
      const existingRes = await rv.RunView<MJUserSettingEntity>(
        {
          EntityName: 'MJ: User Settings',
          ExtraFilter: `UserID = '${safeUserId}' AND Setting = '${safeKey}'`,
          MaxRows: 1,
          ResultType: 'entity_object',
        },
        user
      );
      if (expectedSignOutEpoch !== this.signOutEpoch) {
        return;
      }
      if (!existingRes.Success) {
        return;
      }
      let settingEntity: MJUserSettingEntity;
      if (existingRes.Results.length > 0) {
        settingEntity = existingRes.Results[0];
      } else {
        settingEntity = await provider.GetEntityObject<MJUserSettingEntity>(
          'MJ: User Settings',
          user
        );
        settingEntity.NewRecord();
        settingEntity.UserID = user.ID;
        settingEntity.Setting = ExtensionSidePanelRootComponent.CONNECTED_APPS_SETTING_KEY;
      }
      settingEntity.Value = serialized;
      await settingEntity.Save();
    } catch {
      // Ignore persistence failures on minimal mock providers
    }
  }

  private syncEnabledProvidersToContextEngine(): void {
    const enabledKeys: string[] = [];
    for (const app of this.ConnectedApps) {
      if (!app.Enabled || !app.AllowedByPolicy) {
        continue;
      }
      const keysToUse =
        app.AllowedProviderKeys !== undefined ? app.AllowedProviderKeys : app.ProviderKeys;
      enabledKeys.push(...keysToUse);
    }
    const { Rules: dynamicRules, OverriddenProviderKeys } =
      this.convertDynamicContextRulesToEngineRules(enabledKeys);
    const effectiveEnabledKeys =
      OverriddenProviderKeys.size > 0
        ? enabledKeys.filter((k) => !OverriddenProviderKeys.has(k.toLowerCase()))
        : enabledKeys;
    BrowserContextEngine.Instance.ConfigureFromProviders({
      EnabledProviderKeys: effectiveEnabledKeys,
      ExactProviderKeys: true,
      AdditionalContextRules: dynamicRules,
    });
  }

  private normalizeDynamicRuleSourceAppCandidates(rawSourceApp: string | undefined): Set<string> {
    const seeds: string[] = [];
    const lower = (rawSourceApp ?? '').trim().toLowerCase();
    if (!lower) {
      return new Set<string>();
    }
    seeds.push(lower);
    if (lower.startsWith('@mj-biz-apps/')) {
      const suffix = lower.slice('@mj-biz-apps/'.length);
      if (suffix) {
        seeds.push(suffix, `bizapps-${suffix}`, `mj-biz-apps-${suffix}`);
      }
    } else if (lower.startsWith('@memberjunction/')) {
      const suffix = lower.slice('@memberjunction/'.length);
      if (suffix) {
        seeds.push(suffix, `mj-${suffix}`);
      }
    } else if (lower.startsWith('@') && lower.includes('/')) {
      const slashIdx = lower.indexOf('/');
      const scope = lower.slice(1, slashIdx);
      const pkg = lower.slice(slashIdx + 1);
      if (pkg) {
        seeds.push(pkg);
        if (scope) {
          seeds.push(`${scope}-${pkg}`);
        }
      }
    }
    return ResolveContextProviderAllowlistKeys(seeds);
  }

  private findConnectedAppForDynamicRule(
    entry: DynamicContextRuleEntry,
    ruleKeyLower: string,
    sourceCandidates: ReadonlySet<string>
  ): ConnectedAppProviderItem | null {
    const candidates = new Set<string>(sourceCandidates);
    // Only infer ownership from ruleKey prefix when SourceApp is omitted so explicit
    // third-party overrides (e.g. Key 'common.organization.by-domain', SourceApp 'custom-crm')
    // are not misattributed to bizapps-common.
    if (candidates.size === 0 && ruleKeyLower) {
      if (ruleKeyLower.startsWith('common.')) {
        candidates.add('bizapps-common');
      } else if (ruleKeyLower.startsWith('sales.')) {
        candidates.add('bizapps-sales');
      } else if (ruleKeyLower.startsWith('events.')) {
        candidates.add('bizapps-events');
      } else if (ruleKeyLower.startsWith('inbox.')) {
        candidates.add('mj-inbox');
      } else if (ruleKeyLower.startsWith('coach-marks.') || ruleKeyLower.startsWith('playbook.')) {
        candidates.add('mj-coach-marks');
      }
    }
    if (candidates.size === 0) {
      return null;
    }
    for (const app of this.ConnectedApps) {
      if (
        candidates.has(app.Key.toLowerCase()) ||
        candidates.has(app.OpenAppSlug.toLowerCase()) ||
        app.ProviderKeys.some((pk) => candidates.has(pk.toLowerCase()))
      ) {
        return app;
      }
    }
    return null;
  }

  private isDynamicRulePermittedByConnectedAppsAndPolicy(
    entry: DynamicContextRuleEntry,
    ruleKeyLower: string,
    enabledProviderKeySet: ReadonlySet<string>,
    allowSet: ReadonlySet<string> | null
  ): boolean {
    const isCommonPersonKey = ruleKeyLower === 'common.person.linkedin';
    const isCommonOrgKey = ruleKeyLower === 'common.organization.by-domain';
    const sourceCandidates = this.normalizeDynamicRuleSourceAppCandidates(entry.SourceApp);
    const ownerApp = this.findConnectedAppForDynamicRule(entry, ruleKeyLower, sourceCandidates);

    if (ownerApp) {
      if (!ownerApp.AllowedByPolicy || !ownerApp.Enabled) {
        return false;
      }
      if (ownerApp.Key === 'bizapps-common') {
        if (isCommonPersonKey && !enabledProviderKeySet.has('linkedin-person')) {
          return false;
        }
        if (isCommonOrgKey && !enabledProviderKeySet.has('company-website-org')) {
          return false;
        }
      }
      return true;
    }

    // Unrecognized SourceApp (not mapped to any registered ConnectedApps entry):
    // 1. Common override keys still honor Contacts & Organizations + sub-provider enablement.
    if (isCommonPersonKey && (!this.IsConnectedAppEnabled('bizapps-common') || !enabledProviderKeySet.has('linkedin-person'))) {
      return false;
    }
    if (isCommonOrgKey && (!this.IsConnectedAppEnabled('bizapps-common') || !enabledProviderKeySet.has('company-website-org'))) {
      return false;
    }
    // 2. When a brand EnabledContextProviders allowlist is active, unrecognized SourceApps fail closed
    //    unless explicitly permitted by SourceApp candidate or RuleKey; without an allowlist, preserve
    //    existing third-party Open App rules (e.g. custom-crm overrides).
    if (allowSet) {
      const explicitlyAllowedBySource = Array.from(sourceCandidates).some((c) => allowSet.has(c));
      const explicitlyAllowedByKey = Boolean(ruleKeyLower) && allowSet.has(ruleKeyLower);
      return explicitlyAllowedBySource || explicitlyAllowedByKey;
    }
    return true;
  }

  private convertDynamicContextRulesToEngineRules(
    enabledProviderKeys: readonly string[]
  ): {
    Rules: BrowserContextRuleSpec[];
    OverriddenProviderKeys: Set<string>;
  } {
    const overriddenProviderKeys = new Set<string>();
    if (this.dynamicContextRules.length === 0) {
      return { Rules: [], OverriddenProviderKeys: overriddenProviderKeys };
    }
    const converted: BrowserContextRuleSpec[] = [];
    const enabledProviderKeySet = new Set(
      enabledProviderKeys.map((k) => k.trim().toLowerCase()).filter(Boolean)
    );
    const enabledConfigKeys = this.BrandProfile.EnabledContextProviders;
    const allowSet =
      enabledConfigKeys && enabledConfigKeys.length > 0
        ? ResolveContextProviderAllowlistKeys(enabledConfigKeys)
        : null;

    for (const entry of this.dynamicContextRules) {
      if (entry.IsActive === false) {
        continue;
      }
      const ruleKey = (entry.Key || entry.RuleName || '').trim();
      const ruleKeyLower = ruleKey.toLowerCase();
      const sourceCandidates = this.normalizeDynamicRuleSourceAppCandidates(entry.SourceApp);
      const isCommonPersonKey = ruleKeyLower === 'common.person.linkedin';
      const isCommonOrgKey = ruleKeyLower === 'common.organization.by-domain';
      const isCommonRule =
        ruleKeyLower.startsWith('common.') || sourceCandidates.has('bizapps-common');

      if (!this.isDynamicRulePermittedByConnectedAppsAndPolicy(entry, ruleKeyLower, enabledProviderKeySet, allowSet)) {
        continue;
      }

      const targetEntity = (entry.EntityResolution?.EntityName || entry.EntityName || '').trim();
      if (!targetEntity) {
        continue;
      }

      const isDefaultCommonPeople = targetEntity.toLowerCase() === 'mj_bizapps_common: people';
      const isDefaultCommonOrg = targetEntity.toLowerCase() === 'mj_bizapps_common: organizations';
      if (isCommonRule && isDefaultCommonPeople && !enabledProviderKeySet.has('linkedin-person')) {
        continue;
      }
      if (isCommonRule && isDefaultCommonOrg && !enabledProviderKeySet.has('company-website-org')) {
        continue;
      }

      const filterTemplate = (entry.EntityResolution?.FilterTemplate || '').trim();
      if (
        (isCommonPersonKey && isDefaultCommonPeople) ||
        (isCommonOrgKey && isDefaultCommonOrg) ||
        (isDefaultCommonPeople && /\bLinkedInURL\b/i.test(filterTemplate)) ||
        (isDefaultCommonOrg && /\bDomain\b/i.test(filterTemplate))
      ) {
        // Built-in schema-verified providers already handle MJ_BizApps_Common: People & Organizations
        // with exact signal verification, unique-match enforcement, and multi-tenant/webmail exclusions.
        continue;
      }

      const defaultPatterns = isCommonPersonKey
        ? ['*://*.linkedin.com/in/*']
        : isCommonOrgKey
          ? ['*://*/*']
          : ['*://*/*'];
      const includePatterns =
        entry.UrlMatch?.IncludePatterns && entry.UrlMatch.IncludePatterns.length > 0
          ? entry.UrlMatch.IncludePatterns
          : defaultPatterns;

      const resolvedFilter =
        filterTemplate ||
        (isCommonPersonKey
          ? "DisplayName = '{{DisplayName}}'"
          : "Website LIKE '%{{HostnameRoot}}%'");
      const fallbackFilterTemplate =
        entry.EntityResolution?.FallbackFilterTemplate?.trim() || undefined;
      const signals = this.convertDynamicRuleSignals(entry, ruleKey);
      const exactSignalMatch = this.inferDynamicRuleExactSignalMatch(resolvedFilter, signals);
      const fallbackExactSignalMatch = fallbackFilterTemplate
        ? this.inferDynamicRuleExactSignalMatch(fallbackFilterTemplate, signals)
        : undefined;
      const referencesHostnameRoot =
        exactSignalMatch?.Normalizer === 'RegistrableDomain' ||
        fallbackExactSignalMatch?.Normalizer === 'RegistrableDomain' ||
        this.templateReferencesHostnameRoot(resolvedFilter, signals) ||
        this.templateReferencesHostnameRoot(fallbackFilterTemplate, signals);
      if (
        (exactSignalMatch?.SignalKey === 'HostnameRoot' ||
          fallbackExactSignalMatch?.SignalKey === 'HostnameRoot' ||
          this.templateContainsPlaceholder(resolvedFilter, 'HostnameRoot') ||
          this.templateContainsPlaceholder(fallbackFilterTemplate, 'HostnameRoot')) &&
        !signals.some((s) => s.Key === 'HostnameRoot' || s.Source === 'HostnameRoot')
      ) {
        signals.push({ Key: 'HostnameRoot', Source: 'HostnameRoot', Normalize: 'HostnameRoot' });
      }

      const hasWildcardPattern = includePatterns.some(
        (p) => p === '*://*/*' || p === 'https://*/*' || p === 'http://*/*'
      );
      const isWildcardOrgDomainRule =
        isCommonOrgKey || (hasWildcardPattern && referencesHostnameRoot);
      const excludePatterns = isWildcardOrgDomainRule
        ? Array.from(
            new Set([
              ...MULTI_TENANT_SHARED_HOST_URL_PATTERNS,
              ...WEBMAIL_HOST_URL_PATTERNS,
              ...(entry.UrlMatch?.ExcludePatterns ?? []),
            ])
          )
        : entry.UrlMatch?.ExcludePatterns;

      const isNameOnlyPrimaryFilter = this.isNameOnlyPrimaryFilter(
        resolvedFilter,
        signals,
        Boolean(filterTemplate),
        isCommonPersonKey
      );
      const isUnverifiedLikePrimaryFilter = /\bI?LIKE\b/i.test(resolvedFilter) && !exactSignalMatch;
      const primaryMatchConfidence: BrowserAnchorMatchConfidence =
        isNameOnlyPrimaryFilter || isUnverifiedLikePrimaryFilter ? 'name-only' : 'identity';
      const isCustomPersonOverride = isCommonPersonKey && !isDefaultCommonPeople;
      const isCustomOrgOverride = isCommonOrgKey && !isDefaultCommonOrg;
      if (isCustomPersonOverride) {
        overriddenProviderKeys.add('linkedin-person');
      }
      if (isCustomOrgOverride) {
        overriddenProviderKeys.add('company-website-org');
      }
      const isCustomOverrideForCommonKey = isCustomPersonOverride || isCustomOrgOverride;
      const basePriority = typeof entry.Priority === 'number' ? entry.Priority : 40;
      const effectivePriority = isCustomOverrideForCommonKey
        ? Math.min(basePriority, 5)
        : basePriority;

      for (const pattern of includePatterns) {
        converted.push({
          Name: entry.Name || ruleKey || `${targetEntity} Rule`,
          UrlPattern: pattern,
          ExcludeUrlPatterns: excludePatterns,
          Signals: signals,
          TargetEntityName: targetEntity,
          LookupFilterTemplate: resolvedFilter,
          ExactSignalMatch: exactSignalMatch,
          FallbackLookupFilterTemplate: fallbackFilterTemplate,
          FallbackExactSignalMatch: fallbackExactSignalMatch,
          PrimaryMatchConfidence: primaryMatchConfidence,
          FallbackMatchConfidence: fallbackFilterTemplate ? 'name-only' : undefined,
          RequireUniquePrimaryMatch: true,
          MaxRows: entry.EntityResolution?.MaxRows,
          CustomExtractorClass:
            entry.Extractor?.DriverClass ||
            (isCommonPersonKey ? 'LinkedInPageExtractor' : 'StandardPageExtractor'),
          AllowCreateIfUnmatched: true,
          Priority: effectivePriority,
        });
      }
    }
    return { Rules: converted, OverriddenProviderKeys: overriddenProviderKeys };
  }

  private unwrapBalancedOuterParens(input: string): string {
    let current = input.trim();
    while (current.startsWith('(') && current.endsWith(')')) {
      let depth = 0;
      let inSingleQuote = false;
      let wrapsWhole = true;
      for (let i = 0; i < current.length; i += 1) {
        const ch = current[i];
        if (ch === "'") {
          if (inSingleQuote && current[i + 1] === "'") {
            i += 1;
            continue;
          }
          inSingleQuote = !inSingleQuote;
          continue;
        }
        if (inSingleQuote) {
          continue;
        }
        if (ch === '(') {
          depth += 1;
        } else if (ch === ')') {
          depth -= 1;
          if (depth === 0 && i < current.length - 1) {
            wrapsWhole = false;
            break;
          }
        }
      }
      if (!wrapsWhole || depth !== 0) {
        break;
      }
      current = current.slice(1, -1).trim();
    }
    return current;
  }

  private extractTemplatePlaceholders(filterTemplate: string | undefined): string[] {
    if (!filterTemplate) {
      return [];
    }
    const keys: string[] = [];
    const regex = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
    let match: RegExpExecArray | null = regex.exec(filterTemplate);
    while (match !== null) {
      keys.push(match[1]);
      match = regex.exec(filterTemplate);
    }
    return keys;
  }

  private splitTopLevelSqlOrBranches(filterTemplate: string): string[] {
    const branches: string[] = [];
    let depth = 0;
    let inSingleQuote = false;
    let start = 0;
    const len = filterTemplate.length;
    for (let i = 0; i < len; i += 1) {
      const ch = filterTemplate[i];
      if (ch === "'") {
        if (inSingleQuote && filterTemplate[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingleQuote = !inSingleQuote;
        continue;
      }
      if (inSingleQuote) {
        continue;
      }
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth = Math.max(0, depth - 1);
      } else if (depth === 0 && (ch === 'O' || ch === 'o')) {
        const next = filterTemplate[i + 1];
        const prev = i > 0 ? filterTemplate[i - 1] : ' ';
        const after = i + 2 < len ? filterTemplate[i + 2] : ' ';
        if (
          (next === 'R' || next === 'r') &&
          !/[A-Za-z0-9_]/.test(prev) &&
          !/[A-Za-z0-9_]/.test(after)
        ) {
          branches.push(filterTemplate.slice(start, i).trim());
          start = i + 2;
          i += 1;
        }
      }
    }
    const tail = filterTemplate.slice(start).trim();
    if (tail) {
      branches.push(tail);
    }
    return branches.length > 0 ? branches : [filterTemplate];
  }

  private resolveSignalForPlaceholder(
    placeholderKey: string,
    signals: readonly BrowserContextSignalSpec[]
  ): BrowserContextSignalSpec | undefined {
    const keyLower = placeholderKey.toLowerCase();
    const byKey = signals.find((s) => s.Key?.toLowerCase() === keyLower);
    if (byKey) {
      return byKey;
    }
    const indexedMatch = /^signal_(\d+)$/.exec(keyLower);
    if (indexedMatch) {
      return signals[Number(indexedMatch[1])];
    }
    return signals.find((s) => s.Source.toLowerCase() === keyLower);
  }

  private isCanonicalIdentifierPlaceholder(
    placeholderKey: string,
    signals: readonly BrowserContextSignalSpec[]
  ): boolean {
    const keyLower = placeholderKey.toLowerCase();
    const canonicalKeys = new Set([
      'hostnameroot',
      'linkedinhandle',
      'linkedinhandleencoded',
      'fullurl',
      'url',
      'canonicalurl',
      'linkedinurl',
      'domain',
      'websitedomain',
      'email',
      'primaryemail',
      'emailaddress',
      'workemail',
      'personalemail',
      'id',
      'recordid',
      'externalid',
      'externalcode',
      'handle',
      'slug',
      'username',
      'phone',
      'phonenumber',
    ]);
    if (canonicalKeys.has(keyLower)) {
      return true;
    }
    if (
      /(?:email|url|domain|handle|slug|uuid|guid|phone|externalcode)$/i.test(placeholderKey) ||
      /(?:^|_)id$/i.test(placeholderKey) ||
      /[a-z]Id$|[a-z]ID$/.test(placeholderKey)
    ) {
      return true;
    }

    const signal = this.resolveSignalForPlaceholder(placeholderKey, signals);
    if (!signal) {
      return false;
    }
    if (signal.Source === 'HostnameRoot' || signal.Source === 'FullUrl') {
      return true;
    }
    if (signal.Source === 'UrlParam' || signal.Source === 'UrlRegexGroup') {
      return !this.isNameOrTitleKey(placeholderKey);
    }
    const expr = (signal.SelectorOrPattern ?? '').trim().toLowerCase();
    if (signal.Source === 'OpenGraph' || signal.Source === 'MetaTag') {
      return /(?:^|:)(?:url|canonical|email|id)$/.test(expr);
    }
    if (signal.Source === 'SchemaOrgJsonLd') {
      const prop = expr.includes('.') ? expr.slice(expr.lastIndexOf('.') + 1) : expr;
      return /^(?:url|email|sameas|identifier|telephone|sku|isbn|gtin|taxid)$/.test(prop);
    }
    if (signal.Source === 'DomCssSelector') {
      const attr = (signal.Attribute ?? '').trim().toLowerCase();
      return attr === 'href' || attr === 'itemid' || /^data-.*id$/.test(attr);
    }
    return false;
  }

  private isNameOrTitleKey(placeholderKey: string): boolean {
    const keyLower = placeholderKey.toLowerCase();
    const nameKeys = new Set([
      'displayname',
      'fullname',
      'firstname',
      'lastname',
      'orgtitle',
      'primaryheading',
      'name',
      'title',
      'headline',
      'heading',
      'company',
      'companyname',
      'organization',
      'organizationname',
      'orgname',
      'personname',
      'contactname',
      'accountname',
      'pagetitle',
      'sitetitle',
      'sitename',
      'h1',
    ]);
    if (nameKeys.has(keyLower)) {
      return true;
    }
    if (keyLower === 'username' || keyLower === 'hostname' || keyLower === 'domainname') {
      return false;
    }
    return /(?:name|title|heading|headline)$/i.test(placeholderKey);
  }

  private isNameOrTitlePlaceholder(
    placeholderKey: string,
    signals: readonly BrowserContextSignalSpec[]
  ): boolean {
    if (this.isCanonicalIdentifierPlaceholder(placeholderKey, signals)) {
      return false;
    }
    if (this.isNameOrTitleKey(placeholderKey)) {
      return true;
    }
    const signal = this.resolveSignalForPlaceholder(placeholderKey, signals);
    if (!signal) {
      return false;
    }
    const expr = (signal.SelectorOrPattern ?? '').trim().toLowerCase();
    if (signal.Source === 'OpenGraph' || signal.Source === 'MetaTag') {
      return /title|name|author|headline|heading/.test(expr);
    }
    if (signal.Source === 'SchemaOrgJsonLd') {
      const prop = expr.includes('.') ? expr.slice(expr.lastIndexOf('.') + 1) : expr;
      return !prop || /^(?:name|givenname|familyname|alternatename|legalname|title|headline)$/.test(prop);
    }
    if (signal.Source === 'DomCssSelector') {
      return (
        /(?:^|[\s>+~,])(?:h[1-6]|title)(?:$|[.#:\[\s>+~,])/i.test(expr) ||
        /title|name|heading|headline/i.test(expr)
      );
    }
    return false;
  }

  private isNameOnlyPrimaryFilter(
    filterTemplate: string,
    signals: readonly BrowserContextSignalSpec[],
    hasExplicitFilterTemplate: boolean,
    isCommonPersonKey: boolean
  ): boolean {
    if (!hasExplicitFilterTemplate && isCommonPersonKey) {
      return true;
    }
    const unwrapped = this.unwrapBalancedOuterParens(filterTemplate);
    const allPlaceholders = this.extractTemplatePlaceholders(unwrapped);
    if (allPlaceholders.length === 0) {
      return false;
    }
    const orBranches = this.splitTopLevelSqlOrBranches(unwrapped);
    for (const branch of orBranches) {
      const branchPlaceholders = this.extractTemplatePlaceholders(branch);
      if (branchPlaceholders.length === 0) {
        continue;
      }
      const allNameOrTitle = branchPlaceholders.every((key) =>
        this.isNameOrTitlePlaceholder(key, signals)
      );
      const hasCanonicalIdentifier = branchPlaceholders.some((key) =>
        this.isCanonicalIdentifierPlaceholder(key, signals)
      );
      if (allNameOrTitle || !hasCanonicalIdentifier) {
        return true;
      }
    }
    return false;
  }

  private templateContainsPlaceholder(
    filterTemplate: string | undefined,
    placeholderName: string
  ): boolean {
    if (!filterTemplate) {
      return false;
    }
    const targetLower = placeholderName.toLowerCase();
    const regex = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
    let match: RegExpExecArray | null = regex.exec(filterTemplate);
    while (match !== null) {
      if (match[1].toLowerCase() === targetLower) {
        return true;
      }
      match = regex.exec(filterTemplate);
    }
    return false;
  }

  private templateReferencesHostnameRoot(
    filterTemplate: string | undefined,
    signals: readonly BrowserContextSignalSpec[]
  ): boolean {
    if (!filterTemplate) {
      return false;
    }
    const hostnameSignalKeys = new Set(
      signals
        .filter((s) => s.Source === 'HostnameRoot' && s.Key)
        .map((s) => s.Key!.toLowerCase())
    );
    const regex = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
    let match: RegExpExecArray | null = regex.exec(filterTemplate);
    while (match !== null) {
      const keyLower = match[1].toLowerCase();
      if (keyLower === 'hostnameroot' || hostnameSignalKeys.has(keyLower)) {
        return true;
      }
      match = regex.exec(filterTemplate);
    }
    return false;
  }

  private inferDynamicRuleExactSignalMatch(
    filterTemplate: string,
    signals: readonly BrowserContextSignalSpec[]
  ): BrowserContextRuleSpec['ExactSignalMatch'] {
    const unwrapped = this.unwrapBalancedOuterParens(filterTemplate);
    // Only infer ExactSignalMatch when the ENTIRE trimmed template is a single LIKE predicate on
    // one column; compound predicates (OR/AND/multiple clauses) return undefined so valid matches
    // from other branches are never dropped and unverified LIKE filters stay 'name-only'.
    const singleLikeMatch = unwrapped.match(
      /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))\s+I?LIKE\s+'[^'{}]*\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}[^'{}]*'(?:\s+ESCAPE\s+'(?:[^']|'')+')?$/i
    );
    if (!singleLikeMatch) {
      return undefined;
    }
    const fieldName = singleLikeMatch[1] || singleLikeMatch[2] || singleLikeMatch[3];
    const signalKey = singleLikeMatch[4];
    const isHostnameRootSignal =
      signalKey.toLowerCase() === 'hostnameroot' ||
      signals.some((s) => s.Key === signalKey && s.Source === 'HostnameRoot');
    if (isHostnameRootSignal) {
      return {
        Field: fieldName,
        SignalKey: signalKey,
        Normalizer: 'RegistrableDomain',
      };
    }
    if (signalKey.toLowerCase() === 'linkedinhandle') {
      return {
        Field: fieldName,
        SignalKey: signalKey,
        Normalizer: 'LinkedInHandle',
      };
    }
    return undefined;
  }

  private convertDynamicRuleSignals(
    entry: DynamicContextRuleEntry,
    ruleKey: string
  ): BrowserContextSignalSpec[] {
    const signals: BrowserContextSignalSpec[] = [];
    const selectors = entry.Extractor?.Selectors;
    const hasDeclaredSelectors = Boolean(selectors && Object.keys(selectors).length > 0);
    if (selectors) {
      for (const [key, sel] of Object.entries(selectors)) {
        if (!sel) {
          continue;
        }
        switch (sel.Source) {
          case 'hostname-root':
            signals.push({ Key: key, Source: 'HostnameRoot', Normalize: 'HostnameRoot' });
            break;
          case 'url-param':
            signals.push({ Key: key, Source: 'UrlParam', SelectorOrPattern: sel.Expression });
            break;
          case 'meta':
            signals.push({ Key: key, Source: 'OpenGraph', SelectorOrPattern: sel.Expression });
            break;
          case 'json-ld':
            signals.push({ Key: key, Source: 'SchemaOrgJsonLd', SelectorOrPattern: sel.Expression });
            break;
          case 'url-regex':
            signals.push({ Key: key, Source: 'UrlRegexGroup', SelectorOrPattern: sel.Expression });
            break;
          case 'css-text':
            signals.push({ Key: key, Source: 'DomCssSelector', SelectorOrPattern: sel.Expression });
            break;
          case 'css-attr':
            signals.push({
              Key: key,
              Source: 'DomCssSelector',
              SelectorOrPattern: sel.Expression,
              Attribute: sel.Attribute,
            });
            break;
          default:
            // Unknown selector source yields no signal rather than falling through to FullUrl
            break;
        }
      }
    }
    if (signals.length === 0 && !hasDeclaredSelectors) {
      signals.push(
        ruleKey === 'common.person.linkedin'
          ? { Source: 'FullUrl', Normalize: 'StripTrailingSlash' }
          : { Source: 'HostnameRoot', Normalize: 'HostnameRoot' }
      );
    }
    return signals;
  }

  private hasAnyEnabledContextRuleMatchingUrl(url: string | null | undefined): boolean {
    if (this.ConnectedApps.length === 0) {
      return true;
    }
    const rules = BrowserContextEngine.Instance.GetContextRules();
    if (rules.length === 0) {
      return false;
    }
    if (!url) {
      return true;
    }
    return rules.some((rule) => MatchesBrowserContextRuleUrl(url, rule));
  }

  private getActiveBrandProviderAllowlist(): Set<string> | null {
    const enabledConfigKeys = this.BrandProfile.EnabledContextProviders;
    return enabledConfigKeys && enabledConfigKeys.length > 0
      ? ResolveContextProviderAllowlistKeys(enabledConfigKeys)
      : null;
  }

  private normalizeApplicationNameCandidates(rawAppName: string | undefined): Set<string> {
    const seeds: string[] = [];
    const trimmed = (rawAppName ?? '').trim().toLowerCase();
    if (!trimmed) {
      return new Set<string>();
    }
    seeds.push(trimmed);
    const slugified = trimmed.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (slugified && slugified !== trimmed) {
      seeds.push(slugified);
    }
    // Split paired labels like "CRM / Sales" or "Events & Badges" on delimiters (not spaces inside brand names)
    if (/[\/&,]/.test(trimmed)) {
      for (const segment of trimmed.split(/[\/&,]+/)) {
        const cleaned = segment.trim();
        if (cleaned) {
          seeds.push(cleaned);
        }
      }
    }
    return ResolveContextProviderAllowlistKeys(seeds);
  }

  private collectFacetEntityOwnershipCandidates(rawEntityName: string | undefined): Set<string> {
    const seeds: string[] = [];
    const entityLower = (rawEntityName ?? '').trim().toLowerCase();
    if (!entityLower) {
      return new Set<string>();
    }
    const colonIdx = entityLower.indexOf(':');
    if (colonIdx > 0) {
      const prefix = entityLower.slice(0, colonIdx).trim();
      const suffix = entityLower.slice(colonIdx + 1).trim();
      if (prefix === 'mj_bizapps_sales') {
        seeds.push('bizapps-sales');
      } else if (prefix === 'mj_bizapps_events') {
        seeds.push('bizapps-events');
      } else if (prefix === 'mj_bizapps_common') {
        seeds.push('bizapps-common');
      } else if (prefix === 'mj_bizapps_orders') {
        if (suffix.includes('event')) {
          seeds.push('bizapps-events');
        } else if (suffix.includes('subscription')) {
          seeds.push('bizapps-common');
        }
      } else if (prefix !== 'mj') {
        seeds.push(prefix);
      }
    } else if (entityLower === 'deals') {
      seeds.push('bizapps-sales');
    } else if (entityLower === 'people' || entityLower === 'organizations') {
      seeds.push('bizapps-common');
    } else if (
      entityLower === 'events' ||
      entityLower === 'event registrations' ||
      entityLower === 'event order lines'
    ) {
      seeds.push('bizapps-events');
    }
    return ResolveContextProviderAllowlistKeys(seeds);
  }

  private collectFacetKeyOwnershipCandidates(rawKey: string | undefined): Set<string> {
    const seeds: string[] = [];
    const keyLower = (rawKey ?? '').trim().toLowerCase();
    if (!keyLower) {
      return new Set<string>();
    }
    seeds.push(keyLower);
    const dotIdx = keyLower.indexOf('.');
    const prefix = dotIdx > 0 ? keyLower.slice(0, dotIdx) : keyLower;
    if (prefix === 'common') {
      seeds.push('bizapps-common');
    } else if (prefix === 'sales') {
      seeds.push('bizapps-sales');
    } else if (prefix === 'events') {
      seeds.push('bizapps-events');
    } else if (prefix === 'inbox') {
      seeds.push('mj-inbox');
    } else if (prefix === 'coach-marks' || prefix === 'playbook') {
      seeds.push('mj-coach-marks');
    } else if (prefix) {
      seeds.push(prefix);
    }
    return ResolveContextProviderAllowlistKeys(seeds);
  }

  private findConnectedAppByCandidates(candidates: ReadonlySet<string>): ConnectedAppProviderItem | null {
    if (candidates.size === 0) {
      return null;
    }
    for (const app of this.ConnectedApps) {
      if (
        candidates.has(app.Key.toLowerCase()) ||
        candidates.has(app.OpenAppSlug.toLowerCase()) ||
        app.ProviderKeys.some((pk) => candidates.has(pk.toLowerCase()))
      ) {
        return app;
      }
    }
    return null;
  }

  private isFacetOwnershipPermittedByConnectedAppsAndPolicy(descriptor: {
    ProviderKey?: string;
    OpenAppSlug?: string;
    FacetKey?: string;
    ApplicationName?: string;
    SourceApp?: string;
    HasExplicitSourceApp?: boolean;
    EntityName?: string;
  }): boolean {
    const allowSet = this.getActiveBrandProviderAllowlist();
    if (this.ConnectedApps.length === 0 && !allowSet) {
      return true;
    }

    const explicitProviderCandidates = new Set<string>();
    const normalizedProviderKey = (descriptor.ProviderKey ?? '').trim().toLowerCase();
    const normalizedOpenAppSlug = (descriptor.OpenAppSlug ?? '').trim().toLowerCase();
    if (normalizedProviderKey) {
      for (const c of this.normalizeDynamicRuleSourceAppCandidates(normalizedProviderKey)) {
        explicitProviderCandidates.add(c);
      }
    }
    if (normalizedOpenAppSlug) {
      for (const c of this.normalizeDynamicRuleSourceAppCandidates(normalizedOpenAppSlug)) {
        explicitProviderCandidates.add(c);
      }
    }

    const sourceCandidates = new Set<string>([
      ...this.normalizeDynamicRuleSourceAppCandidates(descriptor.SourceApp),
      ...this.normalizeApplicationNameCandidates(descriptor.SourceApp),
    ]);
    const hasExplicitSource =
      descriptor.HasExplicitSourceApp !== undefined
        ? descriptor.HasExplicitSourceApp
        : Boolean((descriptor.SourceApp ?? '').trim());
    // Only use application-name, key, and entity ownership fallbacks when metadata did NOT declare
    // an explicit SourceApp (maintaining strict fail-closed parity with dynamic context rules).
    const appNameCandidates = hasExplicitSource
      ? new Set<string>()
      : this.normalizeApplicationNameCandidates(descriptor.ApplicationName);
    const keyCandidates = hasExplicitSource
      ? new Set<string>()
      : this.collectFacetKeyOwnershipCandidates(descriptor.FacetKey);
    const entityCandidates = hasExplicitSource
      ? new Set<string>()
      : this.collectFacetEntityOwnershipCandidates(descriptor.EntityName);

    const ownerApp =
      this.findConnectedAppByCandidates(explicitProviderCandidates) ??
      this.findConnectedAppByCandidates(sourceCandidates) ??
      this.findConnectedAppByCandidates(appNameCandidates) ??
      this.findConnectedAppByCandidates(keyCandidates) ??
      this.findConnectedAppByCandidates(entityCandidates);

    if (ownerApp) {
      if (!ownerApp.AllowedByPolicy || !ownerApp.Enabled) {
        return false;
      }
      if (normalizedProviderKey && ownerApp.AllowedProviderKeys !== undefined) {
        return ownerApp.AllowedProviderKeys.some(
          (allowedKey) => allowedKey.toLowerCase() === normalizedProviderKey
        );
      }
      return true;
    }

    if (allowSet) {
      const allAllowlistCandidates = new Set<string>([
        ...explicitProviderCandidates,
        ...sourceCandidates,
        ...appNameCandidates,
        ...keyCandidates,
        ...entityCandidates,
      ]);
      return Array.from(allAllowlistCandidates).some((candidate) => allowSet.has(candidate));
    }

    return true;
  }

  private isDynamicEntityFacetPermittedByConnectedAppsAndPolicy(
    facet: DynamicEntityFacetEntry
  ): boolean {
    const entityName =
      facet.Query?.EntityName || facet.FacetEntityName || facet.RelatedEntityName || undefined;
    return this.isFacetOwnershipPermittedByConnectedAppsAndPolicy({
      FacetKey: facet.Key,
      ApplicationName: facet.ApplicationName,
      SourceApp: facet.SourceApp,
      HasExplicitSourceApp: facet.HasExplicitSourceApp,
      EntityName: entityName,
    });
  }

  private isFacetEnabledByConnectedApps(facet: LiveBraidedFacetGroup): boolean {
    return this.isFacetOwnershipPermittedByConnectedAppsAndPolicy({
      ProviderKey: facet.ProviderKey,
      OpenAppSlug: facet.OpenAppSlug,
      FacetKey: facet.FacetKey,
      ApplicationName: facet.App,
      SourceApp: facet.SourceApp ?? facet.App,
      HasExplicitSourceApp: facet.HasExplicitSourceApp,
      EntityName: facet.FacetEntityName ?? facet.Items[0]?.EntityName,
    });
  }

  private buildMatchFromCurrentDossier(): BraidedEntityContextMatch | null {
    if (!this.PageDossier?.MatchedInMJ || !this.PageDossier.MatchedRecordID || !this.PageDossier.MatchedEntityName) {
      return null;
    }
    return {
      Anchor: {
        RuleName: this.PageDossier.RuleName,
        EntityName: this.PageDossier.MatchedEntityName,
        RecordID: this.PageDossier.MatchedRecordID,
        RecordDisplayName: this.PageDossier.DisplayName,
        RecordFields: { ...this.PageDossier.Fields },
        ExtractedPageSignals: { ...this.PageDossier.Fields },
        MatchConfidence: this.PageDossier.MatchConfidence ?? 'identity',
      },
      Facets: [],
      FieldDiffs: [],
    };
  }

  private restoreBuildStampedBrandTheme(): void {
    this.runtimeHydratedLogos = null;
    this.HeaderLogoLoadFailed = false;
    if (typeof document !== 'undefined') {
      const hydrated = this.brandHydrator.HydrateFromBrandProfile(this.BrandProfile);
      this.brandHydrator.ApplyThemeToDocument(document, hydrated);
    }
  }

  private initializeColorTheme(): void {
    const prefersDark =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches;
    this.ApplyColorTheme(prefersDark ? 'dark' : 'light');

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      this.themeMediaQueryList = window.matchMedia('(prefers-color-scheme: dark)');
      this.boundThemeMediaListener = (ev: MediaQueryListEvent): void => {
        if (!this.userOverrodeTheme) {
          this.ApplyColorTheme(ev.matches ? 'dark' : 'light');
          this.cdr.markForCheck();
        }
      };
      this.themeMediaQueryList.addEventListener('change', this.boundThemeMediaListener);
    }

    const chromeApi = this.getChromeApi();
    if (chromeApi?.storage?.local?.get) {
      try {
        chromeApi.storage.local.get(['mj_ext_theme_preference'], (items) => {
          const saved = items?.mj_ext_theme_preference;
          if ((saved === 'dark' || saved === 'light') && !this.userOverrodeTheme) {
            this.userOverrodeTheme = true;
            this.ApplyColorTheme(saved);
            this.cdr.markForCheck();
          }
        });
      } catch {
        // Ignore storage read errors in non-extension contexts
      }
    }
  }

  /**
   * Hydrates runtime BrandKit tokens and logos from `GET /auth/login-screen?appSlug=<slug>`
   * via {@link RuntimeBrandKitHydrator.FetchAndHydrateFromLoginScreen} with offline fallback
   * to the build-stamped {@link BrandProfile}.
   */
  public async HydrateRuntimeBrandKit(options?: {
    ServerUrl?: string;
    FetchImpl?: typeof fetch;
    bootProbe?: boolean;
  }): Promise<boolean> {
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      options?.ServerUrl ?? this.ConnectedServerUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    const targetServerUrl = serverPolicy.EffectiveServerUrl;
    if (options?.bootProbe && !options.FetchImpl && typeof window !== 'undefined' && targetServerUrl) {
      const protocol = (window.location?.protocol ?? '').toLowerCase();
      const isExtensionOrigin =
        protocol === 'chrome-extension:' ||
        protocol === 'moz-extension:' ||
        protocol === 'safari-web-extension:';
      const targetOrigin = this.extractOriginSafe(targetServerUrl);
      const currentOrigin = this.extractOriginSafe(window.location?.href);
      const isSameOrigin = Boolean(targetOrigin && currentOrigin && targetOrigin === currentOrigin);
      if (!isExtensionOrigin && !isSameOrigin) {
        return false;
      }
    }
    const seq = ++this.brandHydrationSeq;
    if (!targetServerUrl || !serverPolicy.ServerUrlAllowed) {
      this.restoreBuildStampedBrandTheme();
      this.cdr.markForCheck();
      return false;
    }
    const result = await this.brandHydrator.FetchAndHydrateFromLoginScreen(
      this.BrandProfile,
      targetServerUrl,
      {
        AppSlug: this.BrandProfile.BrandSlug,
        FetchImpl: options?.FetchImpl,
      }
    );
    if (seq !== this.brandHydrationSeq) {
      return false;
    }
    this.runtimeHydratedLogos = result.Source === 'remote' ? (result.Logos ?? null) : null;
    this.HeaderLogoLoadFailed = false;
    if (typeof document !== 'undefined') {
      this.brandHydrator.ApplyThemeToDocument(document, result.Theme);
    }
    this.cdr.markForCheck();
    return result.Source === 'remote';
  }

  public OnToggleAuthDrawer(): void {
    this.AuthDrawerOpen = !this.AuthDrawerOpen;
    if (this.AuthDrawerOpen) {
      this.SettingsDrawerOpen = false;
      if (this.EffectiveOAuthProviders.length === 0 && this.DiscoveredProviders.length === 0) {
        void this.OnDiscoverAuthProviders();
      }
      void this.probeLocalDevUsers();
    }
    this.cdr.markForCheck();
  }

  public OnAdvancedAuthDetailsToggle(event: Event): void {
    const details = event.target as HTMLDetailsElement | null;
    if (details?.open) {
      void this.probeLocalDevUsers();
    }
  }

  public OnToggleSettingsDrawer(): void {
    this.SettingsDrawerOpen = !this.SettingsDrawerOpen;
    if (this.SettingsDrawerOpen) {
      this.AuthDrawerOpen = false;
    }
    this.cdr.markForCheck();
  }

  public OnServerUrlInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (this.IsServerUrlLocked) {
      if (input && input.value !== this.ConnectedServerUrl) {
        input.value = this.ConnectedServerUrl;
      }
      return;
    }
    if (input) {
      const nextUrl = input.value.trim();
      if (nextUrl !== this.ConnectedServerUrl) {
        if (this.IsSignedIn && this.GraphQLProvider && !this.connectedSessionServerUrl) {
          this.connectedSessionServerUrl = this.ConnectedServerUrl;
        }
        this.ConnectedServerUrl = nextUrl;
        this.authDiscoverySeq += 1;
        this.lastAppliedDiscoveryKey = this.getEffectiveServerDiscoveryKey();
        this.DiscoveredProviders = [];
        this.localDevDiscoverySeq += 1;
        this.lastLocalDevDiscoveryKey = '';
        this.LocalDevUsers = [];
        this.SelectedLocalDevUserEmail = '';
        this.cdr.markForCheck();
      }
    }
  }

  public OnApiTokenInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (input) {
      this.ApiTokenInput = input.value.trim();
    }
  }

  public OnExposureChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    const val = select?.value;
    if (val === 'state' || val === 'pixels' || val === 'none') {
      const prevRequestedExposure = this.requestedExposureMode;
      this.domainRequestedContextHostname = this.resolveCurrentDomainHostname();
      this.requestedExposureMode = val;
      const clamped = ControlModeCascade.ClampExposureToCeiling(val, this.ExposureCeiling);
      if (clamped !== this.ExposureMode) {
        this.policyChangeEpoch += 1;
      }
      this.ExposureMode = clamped;
      if (select && select.value !== clamped) {
        select.value = clamped;
      }
      this.browserChannel.ApplyExposure({
        User: clamped,
      });
      const prefPromise = this.persistDomainPreferences(
        { Exposure: clamped },
        { Exposure: prevRequestedExposure }
      );
      if (this.isPerceptionSuppressed()) {
        this.invalidateInFlightScans();
        this.invalidatePendingPlaybookExecutions();
        this.clearPagePerceptionState({ keepDomainHostname: true });
        this.rebuildAgentAppContext();
      } else {
        const triggerScanSeq = ++this.activeScanSeq;
        void prefPromise.then((persisted) => {
          if (persisted && triggerScanSeq === this.activeScanSeq) {
            return this.scanActiveTabInternal(triggerScanSeq);
          }
          return;
        });
      }
      if (clamped !== val) {
        this.showToast(
          `Organization policy locks exposure ceiling to "${clamped}".`
        );
      } else {
        this.showToast(`Perception exposure set to "${clamped}".`);
      }
      this.cdr.markForCheck();
    }
  }

  public OnBackendModeChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    const val = select?.value;
    if (val === 'content-script' || val === 'auto' || val === 'debugger-cdp') {
      const prevRequestedBackend = this.requestedControlBackendMode;
      this.domainRequestedContextHostname = this.resolveCurrentDomainHostname();
      this.requestedControlBackendMode = val;
      const resolution = this.cascade.Resolve({
        BrandDefaultBackend: this.defaultControlBackendMode,
        UserRuntimeOverride: val,
        AgentAllowDebuggerCDP: this.AllowDebuggerCDP,
        RuntimeSupportsDebuggerCDP: ControlModeCascade.DetectRuntimeDebuggerSupport(),
        ManagedPolicy: this.ManagedPolicy,
        UserRequestedExposure: this.ExposureMode,
        UserRequestedSupportPermission: this.SupportPermissionLevel,
        BrandDefaultServerUrl: this.BrandProfile.DefaultServerUrl,
      });
      this.ControlBackendMode = resolution.EffectiveMode;
      if (select && select.value !== resolution.EffectiveMode) {
        select.value = resolution.EffectiveMode;
      }
      void this.persistDomainPreferences(
        { ControlBackend: resolution.EffectiveMode },
        { ControlBackend: prevRequestedBackend }
      );
      this.rebuildAgentAppContext();
      if (resolution.LockedByLayer === 'enterprise-safety-ceiling') {
        this.showToast(
          `Organization safety ceiling downgraded control mode to "${resolution.EffectiveMode}".`
        );
      } else {
        this.showToast(`Browser control mode set to "${resolution.EffectiveMode}".`);
      }
      this.cdr.markForCheck();
    }
  }

  public OnSupportPermissionChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    const requested = select?.value as SupportPermissionLevel | undefined;
    if (
      requested === 'Disabled' ||
      requested === 'SeeOnly' ||
      requested === 'CoBrowseHighlight' ||
      requested === 'ActWithApproval' ||
      requested === 'ActSupervised'
    ) {
      const prevSuppressed = this.isPerceptionSuppressed();
      const prevRequestedSupportPermission = this.requestedSupportPermissionLevel;
      this.domainRequestedContextHostname = this.resolveCurrentDomainHostname();
      this.requestedSupportPermissionLevel = requested;
      const resolved = SupportPermissionLadder.Resolve({
        UserRequestedLevel: requested,
        EnterpriseCeiling: this.SupportPermissionCeiling,
      });
      if (resolved.EffectiveLevel !== this.SupportPermissionLevel) {
        this.policyChangeEpoch += 1;
      }
      this.SupportPermissionLevel = resolved.EffectiveLevel;
      if (select && select.value !== resolved.EffectiveLevel) {
        select.value = resolved.EffectiveLevel;
      }
      this.browserChannel.SetSupportPermissionPolicy({
        UserRequestedLevel: requested,
        OrgCeilingLevel: this.SupportPermissionCeiling,
      });
      const prefPromise = this.persistDomainPreferences(
        { SupportPermissionLevel: resolved.EffectiveLevel },
        { SupportPermissionLevel: prevRequestedSupportPermission }
      );
      if (this.isPerceptionSuppressed()) {
        this.invalidateInFlightScans();
        this.invalidatePendingPlaybookExecutions();
        this.clearPagePerceptionState({ keepDomainHostname: true });
        this.rebuildAgentAppContext();
      } else if (prevSuppressed) {
        const triggerScanSeq = ++this.activeScanSeq;
        this.rebuildAgentAppContext();
        void prefPromise.then((persisted) => {
          if (persisted && triggerScanSeq === this.activeScanSeq) {
            return this.scanActiveTabInternal(triggerScanSeq);
          }
          return;
        });
      } else {
        this.rebuildAgentAppContext();
      }
      if (resolved.ClampedByOrgCeiling) {
        this.showToast(
          `Organization MDM policy clamps support permission to "${resolved.EffectiveLevel}".`
        );
      } else {
        this.showToast(`Support permission set to "${resolved.EffectiveLevel}".`);
      }
      this.cdr.markForCheck();
    }
  }

  public GetInitials(label: string): string {
    const cleaned = (label || this.BrandInitials).trim();
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }

  public async OnSyncFromMjExplorerTab(): Promise<void> {
    const synced = await this.syncWithOpenMjExplorerTab(false);
    this.runInAngularZone(() => {
      if (!synced) {
        this.cdr.markForCheck();
      }
    });
  }

  public OnLocalDevUserSelected(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (select) {
      this.SelectedLocalDevUserEmail = select.value.trim();
      this.cdr.markForCheck();
    }
  }

  public async OnLocalDevQuickSignIn(): Promise<void> {
    const target = this.resolveLocalhostApiBaseUrl();
    if (!target) {
      this.showToast('Local Dev Quick Sign-In is only available for localhost servers.');
      return;
    }
    const email = this.SelectedLocalDevUserEmail.trim();
    if (!email) {
      this.showToast('Select a local dev user to sign in.');
      return;
    }
    this.IsLocalDevSigningIn = true;
    this.cdr.markForCheck();
    try {
      const resp = await fetch(`${target.ApiBaseUrl}/auth/dev-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const body: unknown = await resp.json().catch(() => null);
      if (!resp.ok || !this.isPlainRecord(body) || body['success'] !== true || typeof body['token'] !== 'string') {
        const errMsg =
          this.isPlainRecord(body) && typeof body['error'] === 'string'
            ? body['error']
            : `HTTP ${resp.status}`;
        this.showToast(`Local Dev sign-in failed: ${errMsg}`, { DurationMs: 5500 });
        return;
      }
      const token = body['token'];
      if (!token || this.isJwtExpired(token)) {
        this.showToast('Local Dev sign-in returned an expired or invalid token.', { DurationMs: 5500 });
        return;
      }
      const userObj = this.isPlainRecord(body['user']) ? body['user'] : null;
      const claims = this.decodeJwtClaims(token);
      const displayName =
        (userObj && typeof userObj['name'] === 'string' && userObj['name'].trim()) ||
        claims.name ||
        email;
      const resolvedEmail =
        (userObj && typeof userObj['email'] === 'string' && userObj['email'].trim()) ||
        claims.email ||
        email;
      this.manualAuthSessionSeq += 1;
      this.sessionHydrationSeq += 1;
      await this.applyAuthenticatedSession({
        Provider: 'Local Dev',
        IdToken: token,
        UserName: displayName,
        Email: resolvedEmail,
        GraphQLUrl: target.GraphQLUrl,
        ExplorerOrigin: this.ExplorerOrigin,
        ActiveConversationId: this.ActiveConversationId ?? undefined,
      });
      this.showToast(`Signed in as ${displayName} via Local Dev!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.showToast(`Local Dev sign-in failed: ${msg}`, { DurationMs: 5500 });
    } finally {
      this.runInAngularZone(() => {
        this.IsLocalDevSigningIn = false;
        this.cdr.markForCheck();
      });
    }
  }

  private resolveLocalhostApiBaseUrl(): { ApiBaseUrl: string; GraphQLUrl: string } | null {
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      this.ConnectedServerUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    const candidate = (serverPolicy.EffectiveServerUrl || this.ConnectedServerUrl || '').trim();
    if (!candidate || !this.isValidHttpUrl(candidate) || !this.isServerUrlAllowedByMdm(candidate)) {
      return null;
    }
    const hostname = this.extractHostnameFromUrlSafe(candidate);
    if (!hostname || !this.isLoopbackHostname(hostname)) {
      return null;
    }
    const apiBaseUrl = candidate.replace(/\/graphql\/?$/i, '').replace(/\/+$/, '');
    return { ApiBaseUrl: apiBaseUrl, GraphQLUrl: candidate };
  }

  private parseLocalDevUsersPayload(body: unknown): LocalDevAuthUser[] {
    if (!this.isPlainRecord(body) || body['success'] !== true || !Array.isArray(body['users'])) {
      return [];
    }
    const users: LocalDevAuthUser[] = [];
    for (const raw of body['users']) {
      if (!this.isPlainRecord(raw)) {
        continue;
      }
      const email = typeof raw['email'] === 'string' ? raw['email'].trim() : '';
      if (!email) {
        continue;
      }
      const id = typeof raw['id'] === 'string' ? raw['id'].trim() : email;
      const name = typeof raw['name'] === 'string' && raw['name'].trim() ? raw['name'].trim() : email;
      const type = typeof raw['type'] === 'string' ? raw['type'].trim() : '';
      const roles = Array.isArray(raw['roles'])
        ? raw['roles'].filter((r): r is string => typeof r === 'string')
        : [];
      users.push({ Id: id, Email: email, Name: name, Type: type, Roles: roles });
    }
    users.sort((a, b) => {
      const aOwner = a.Type.toLowerCase() === 'owner' ? 0 : 1;
      const bOwner = b.Type.toLowerCase() === 'owner' ? 0 : 1;
      if (aOwner !== bOwner) {
        return aOwner - bOwner;
      }
      return a.Name.localeCompare(b.Name);
    });
    return users;
  }

  private async probeLocalDevUsers(force = false): Promise<void> {
    const target = this.resolveLocalhostApiBaseUrl();
    if (!target) {
      if (this.LocalDevUsers.length > 0 || this.SelectedLocalDevUserEmail) {
        this.runInAngularZone(() => {
          this.LocalDevUsers = [];
          this.SelectedLocalDevUserEmail = '';
          this.lastLocalDevDiscoveryKey = '';
          this.cdr.markForCheck();
        });
      }
      return;
    }
    if (!force && this.lastLocalDevDiscoveryKey === target.ApiBaseUrl && this.LocalDevUsers.length > 0) {
      return;
    }
    const seq = ++this.localDevDiscoverySeq;
    const expectedBase = target.ApiBaseUrl;
    try {
      const resp = await fetch(`${expectedBase}/auth/dev-users`);
      if (seq !== this.localDevDiscoverySeq) {
        return;
      }
      if (!resp.ok) {
        this.runInAngularZone(() => {
          this.LocalDevUsers = [];
          this.SelectedLocalDevUserEmail = '';
          this.lastLocalDevDiscoveryKey = expectedBase;
          this.cdr.markForCheck();
        });
        return;
      }
      const body: unknown = await resp.json().catch(() => null);
      if (seq !== this.localDevDiscoverySeq) {
        return;
      }
      const users = this.parseLocalDevUsersPayload(body);
      this.runInAngularZone(() => {
        this.LocalDevUsers = users;
        this.lastLocalDevDiscoveryKey = expectedBase;
        if (users.length > 0 && !users.some((u) => u.Email === this.SelectedLocalDevUserEmail)) {
          this.SelectedLocalDevUserEmail = users[0].Email;
        } else if (users.length === 0) {
          this.SelectedLocalDevUserEmail = '';
        }
        this.cdr.markForCheck();
      });
    } catch {
      if (seq !== this.localDevDiscoverySeq) {
        return;
      }
      this.runInAngularZone(() => {
        this.LocalDevUsers = [];
        this.SelectedLocalDevUserEmail = '';
        this.cdr.markForCheck();
      });
    }
  }

  public async OnSaveAndConnectAuth(): Promise<void> {
    const token = this.ApiTokenInput.trim();
    const requestedUrl = this.ConnectedServerUrl.trim() || this.BrandProfile.DefaultServerUrl || 'http://localhost:4000/graphql';
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      requestedUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    if (!serverPolicy.ServerUrlAllowed && serverPolicy.EffectiveServerUrl) {
      this.ConnectedServerUrl = serverPolicy.EffectiveServerUrl;
      this.showToast(`Server URL rejected by MDM policy — locked to ${serverPolicy.EffectiveServerUrl}.`);
      return;
    }
    const url = serverPolicy.EffectiveServerUrl || requestedUrl;
    if (!token) {
      this.showToast(`Provide a Bearer Token or click "Sign In via ${this.PortalDisplayName}".`);
      return;
    }
    const claims = this.decodeJwtClaims(token);
    this.manualAuthSessionSeq += 1;
    this.sessionHydrationSeq += 1;
    await this.applyAuthenticatedSession({
      Provider: 'Bearer Token',
      IdToken: token,
      UserName: claims.name || claims.preferred_username || 'Authenticated User',
      Email: claims.email || '',
      GraphQLUrl: url,
      ExplorerOrigin: this.ExplorerOrigin,
      ActiveConversationId: this.ActiveConversationId ?? undefined,
    });
  }

  private clearLocalSessionState(options?: { showSignOutToast?: boolean; skipRescan?: boolean }): void {
    this.agentClient.StopSession();
    if (typeof this.realtimeSession?.EndRealtimeSession === 'function') {
      void Promise.resolve(this.realtimeSession.EndRealtimeSession()).catch(() => {});
    }
    if (typeof ConversationEngine.Instance?.ClearCache === 'function') {
      ConversationEngine.Instance.ClearCache();
    }
    const pendingWinId = this.pendingOAuthFlow?.windowId ?? null;
    this.pendingOAuthFlow = null;
    if (pendingWinId !== null) {
      const chromeApi = this.getChromeApi();
      if (chromeApi?.windows?.remove) {
        void chromeApi.windows.remove(pendingWinId).catch(() => {});
      }
    }
    const signOutScopeKey =
      this.lastHydratedWorkspaceScopeKey ??
      (this.CurrentUser?.ID
        ? this.buildActiveWorkspaceScopeKey(this.CurrentUser.ID)
        : null);
    if (this.activeUndoCaptureHandle) {
      const activeDraftId = this.activeUndoCaptureHandle.Draft.CaptureID;
      this.locallyUndoneCaptureIds.add(activeDraftId);
      if (signOutScopeKey) {
        void this.removeDurablePendingInboxCapture(
          activeDraftId,
          this.CurrentUser?.ID,
          signOutScopeKey,
          'undone'
        );
      }
      this.activeUndoCaptureHandle.Dispose();
      this.activeUndoCaptureHandle = null;
    }
    this.clearPendingInboxRecoveryTimers();
    this.pendingInboxEnqueuePromises.clear();
    this.locallyQueuedCaptureIds.clear();
    this.locallyUndoneCaptureIds.clear();
    void this.clearDurablePendingInboxCapturesForScope(this.CurrentUser?.ID, signOutScopeKey);
    this.lastHydratedWorkspaceScopeKey = null;
    this.connectedSessionServerUrl = null;
    this.lastSessionIdentityHint = null;
    this.userWorkspaceEpoch += 1;
    this.clearToastState();
    this.RecentNotes = [];
    this.RecentNotesExpanded = false;
    this.InlineNoteDraft = '';
    this.LogNoteOpen = false;
    this.IsSavingNote = false;
    this.IsSavingFavorite = false;
    this.savedFavoriteIdsByRecordKey.clear();
    this.CapturedInboxItems = [];
    this.InboxCaptureMode = 'private';
    this.PendingInboxCaptureTarget = null;
    this.ActiveProviderQuickActions = [];
    this.ExecutingProviderActionKey = null;
    this.userToggledConnectedAppsThisSession = false;
    this.brandHydrationSeq += 1;
    this.restoreBuildStampedBrandTheme();
    this.IsSignedIn = false;
    this.IsProviderReady = false;
    this.GraphQLProvider = null;
    this.Provider = null;
    this.CurrentUser = null;
    this.ApiTokenInput = '';
    this.SignedInUserDisplay = '';
    this.SignedInUserEmail = '';
    const resetServerPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      undefined,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    this.ConnectedServerUrl =
      resetServerPolicy.EffectiveServerUrl ||
      (resetServerPolicy.ServerUrlAllowed ? this.BrandProfile.DefaultServerUrl || 'http://localhost:4000/graphql' : '');
    this.ExplorerOrigin = this.BrandProfile.DefaultPortalUrl || 'http://localhost:4201';
    this.ExplorerTabId = null;
    this.setActiveConversationSelection(null, { forceInvalidate: true });
    this.installedAppNames = [];
    this.dynamicContextRules = [];
    this.dynamicEntityFacets = [];
    this.dynamicAgentPromptInstructions = [];
    this.allConfiguredPlaybooks = [];
    this.AvailablePlaybooks = [];
    this.SelectedPlaybook = null;
    this.AuthDrawerOpen = true;
    this.invalidateInFlightScans();
    this.pendingDossierResolutionForPageRead = false;
    this.authDiscoverySeq += 1;
    this.signOutEpoch += 1;
    this.manualAuthSessionSeq += 1;
    this.sessionHydrationSeq += 1;
    this.handoffMetadataSeq += 1;
    this.unversionedHandoffSeq += 1;
    this.policyChangeEpoch += 1;
    this.hasTemporarySnapshotInvalidation = false;
    this.expectedPlaybookNavigation = null;
    this.approvedPlaybookStepKey = null;
    this.invalidatePendingPlaybookExecutions();
    DomainPolicyPreferencesStore.Instance.InvalidateSession();
    this.tabActivatedEpoch += 1;
    this.pageNavigationEpoch += 1;
    this.domainPreferenceWriteSeqByField.Exposure += 1;
    this.domainPreferenceWriteSeqByField.ControlBackend += 1;
    this.domainPreferenceWriteSeqByField.SupportPermissionLevel += 1;
    this.pendingDomainPreferences = {};
    this.IsConnectingProvider = false;
    this.DiscoveredProviders = [];
    this.clearPagePerceptionState({ keepDomainHostname: false });
    this.ActiveTabId = null;
    const defaultPrivacyMode: ExtensionRunPrivacyMode =
      this.BrandProfile.RunPrivacyMode ?? 'EphemeralPayload';
    this.RunPrivacyMode = defaultPrivacyMode;
    this.browserChannel.SetRunPrivacyMode(defaultPrivacyMode);
    this.rebuildAgentAppContext();
    if (!options?.skipRescan) {
      void this.ScanActiveTab();
    }
    if (options?.showSignOutToast) {
      this.showToast(`Signed out of ${this.PlatformDisplayName}.`);
    }
    this.cdr.markForCheck();
  }

  public OnSignOut(): void {
    this.suppressedExpiredAuthToken = null;
    this.lastSignedOutAuthToken = this.ApiTokenInput || null;
    this.clearLocalSessionState({ showSignOutToast: true });
    const chromeApi = this.getChromeApi();
    chromeApi?.storage?.local?.remove([
      'mj_ext_auth_session',
      'mj_ext_handoff_session',
      'mj_ext_connected_apps_prefs',
    ]);
    this.initializeConnectedApps();
    chromeApi?.storage?.session?.remove(['mj_ext_auth_session', 'mj_ext_handoff_session']);
    if (typeof chromeApi?.runtime?.sendMessage === 'function') {
      Promise.resolve(chromeApi.runtime.sendMessage({ Type: 'MJ_EXT_SIGN_OUT' })).catch(() => {});
    }
  }

  public OnOpenMjExplorer(): void {
    const chromeApi = this.getChromeApi();
    const targetUrl = this.ExplorerOrigin || this.BrandProfile.DefaultPortalUrl || 'http://localhost:4201';
    if (chromeApi?.tabs) {
      void chromeApi.tabs.create({ url: targetUrl });
    } else if (typeof window !== 'undefined') {
      window.open(targetUrl, '_blank', 'noopener');
    }
  }

  public async OnResumeConversationInExplorer(): Promise<void> {
    await this.syncWithOpenMjExplorerTab(true);
    const chromeApi = this.getChromeApi();
    if (chromeApi?.tabs) {
      if (this.ExplorerTabId) {
        try {
          await chromeApi.tabs.update(this.ExplorerTabId, { active: true });
          if (this.ActiveConversationId) {
            await chromeApi.tabs.sendMessage(
              this.ExplorerTabId,
              {
                Type: 'MJ_CS_RESUME_CONVERSATION',
                Payload: { ConversationID: this.ActiveConversationId },
              },
              { frameId: 0 }
            );
            this.showToast(`Switched to ${this.PortalDisplayName} & resumed conversation!`);
            return;
          }
        } catch {
          // Fall through to opening a fresh portal tab
        }
      }
      const targetUrl = this.ActiveConversationId
        ? `${this.ExplorerOrigin}/?conversationId=${encodeURIComponent(this.ActiveConversationId)}`
        : this.ExplorerOrigin;
      await chromeApi.tabs.create({ url: targetUrl });
    }
  }

  private getEffectiveServerDiscoveryKey(): string {
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      this.ConnectedServerUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    return JSON.stringify({
      effective: serverPolicy.EffectiveServerUrl || this.ConnectedServerUrl.trim(),
      connected: this.ConnectedServerUrl.trim(),
      locked: this.ManagedPolicy?.LockedServerUrl?.trim() || '',
      allowed: this.ManagedPolicy?.AllowedServerUrls ?? [],
    });
  }

  private mapDriverClassToProviderKind(
    driverClass: string,
    item: {
      ClientId?: string;
      Issuer?: string;
      Domain?: string;
      Authority?: string;
      AuthorizationEndpoint?: string;
    }
  ): ExtensionOAuthProviderKind | null {
    const lower = (typeof driverClass === 'string' ? driverClass : '').trim().toLowerCase();
    if (!lower) {
      return null;
    }
    if (lower === 'msal' || lower.includes('msal') || lower.includes('azure') || lower.includes('entra')) {
      return 'msal';
    }
    if (lower === 'auth0' || lower.includes('auth0')) {
      return 'auth0';
    }
    if (lower === 'okta' || lower.includes('okta')) {
      return 'okta';
    }
    if (lower === 'cognito' || lower.includes('cognito')) {
      return 'cognito';
    }
    if (lower === 'custom-oidc' || lower === 'oidc') {
      return 'custom-oidc';
    }
    if (lower === 'local' || lower === 'magic-link' || lower === 'host-identity') {
      return null;
    }
    if (
      item.ClientId ||
      item.Issuer ||
      item.Domain ||
      item.Authority ||
      item.AuthorizationEndpoint
    ) {
      return 'custom-oidc';
    }
    return null;
  }

  public async OnDiscoverAuthProviders(): Promise<void> {
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      this.ConnectedServerUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    if (!serverPolicy.ServerUrlAllowed && serverPolicy.EffectiveServerUrl) {
      if (this.ConnectedServerUrl !== serverPolicy.EffectiveServerUrl) {
        this.ConnectedServerUrl = serverPolicy.EffectiveServerUrl;
        this.DiscoveredProviders = [];
        this.cdr.markForCheck();
      }
    }

    const discoverySeq = ++this.authDiscoverySeq;
    const discoveryKey = this.getEffectiveServerDiscoveryKey();
    if (this.lastAppliedDiscoveryKey && this.lastAppliedDiscoveryKey !== discoveryKey) {
      this.DiscoveredProviders = [];
    }
    this.lastAppliedDiscoveryKey = discoveryKey;
    const isDiscoveryStale = (): boolean =>
      discoverySeq !== this.authDiscoverySeq || discoveryKey !== this.getEffectiveServerDiscoveryKey();
    const mdmEnforcingServerUrl = Boolean(
      this.ManagedPolicy?.LockedServerUrl?.trim() ||
        (this.ManagedPolicy?.AllowedServerUrls && this.ManagedPolicy.AllowedServerUrls.length > 0)
    );
    const effectiveServerUrl =
      serverPolicy.EffectiveServerUrl || (mdmEnforcingServerUrl ? '' : 'http://localhost:4000');
    const trimmed = effectiveServerUrl.trim();
    const base =
      trimmed && this.isServerUrlAllowedByMdm(trimmed)
        ? trimmed.replace(/\/graphql\/?$/, '').replace(/\/+$/, '')
        : '';

    if (base) {
      try {
        const resp = await fetch(`${base}/auth/providers`);
        if (isDiscoveryStale()) {
          return;
        }
        if (resp.ok) {
          const body: unknown = await resp.json();
          if (isDiscoveryStale()) {
            return;
          }
          const rawList =
            this.isPlainRecord(body) && Array.isArray(body['providers']) ? body['providers'] : [];
          const list: DiscoveredAuthProviderCatalogEntry[] = [];
          for (const item of rawList) {
            const validated = this.sanitizeDiscoveredCatalogItem(item);
            if (validated) {
              list.push(validated);
            }
          }
          if (list.length > 0) {
            this.DiscoveredProviders = list;
            this.showToast(`Discovered ${list.length} auth provider(s) from ${base}/auth/providers.`);
            this.cdr.markForCheck();
            return;
          }
        }
      } catch {
        // Selected server unreachable; clear stale catalog below
      }
    }
    if (isDiscoveryStale()) {
      return;
    }
    this.DiscoveredProviders = [];
    await this.probeLocalDevUsers(true);
    if (isDiscoveryStale()) {
      return;
    }
    this.showToast(
      this.IsLocalDevQuickSignInAvailable
        ? `Local Dev auth detected — pick a user below or sign in via ${this.PortalDisplayName}.`
        : this.EffectiveOAuthProviders.length > 0
          ? `Could not reach /auth/providers — use configured brand providers or ${this.PortalDisplayName}.`
          : `Could not reach /auth/providers — check Server URL or sign in via ${this.PortalDisplayName}.`
    );
    this.cdr.markForCheck();
  }

  public OnLaunchOAuthProvider(provider: ExtensionOAuthProviderConfig): void {
    void this.launchOAuthFlow(provider.Type, null, provider);
  }

  public OnLaunchCatalogProvider(entry: DiscoveredAuthProviderCatalogEntry): void {
    const kind = this.normalizeOAuthProviderKind(entry.Type);
    void this.OnLaunchOAuthPopup(kind, entry);
  }

  private resolveOAuthRedirectUri(
    catalogEntry: DiscoveredAuthProviderCatalogEntry | null,
    brandProvider: ExtensionOAuthProviderConfig | null
  ): string {
    const chromeApi = this.getChromeApi();
    if (this.BrandProfile.UseChromeIdentityRedirect !== false && chromeApi?.identity?.getRedirectURL) {
      return chromeApi.identity.getRedirectURL('oauth-callback');
    }
    if (catalogEntry?.RedirectUri) {
      return catalogEntry.RedirectUri;
    }
    if (brandProvider?.RedirectUri) {
      return brandProvider.RedirectUri;
    }
    if (chromeApi?.runtime?.getURL) {
      return chromeApi.runtime.getURL('oauth-callback');
    }
    if (typeof window !== 'undefined' && window.location?.origin && !window.location.origin.startsWith('chrome-extension://')) {
      return `${window.location.origin}/oauth-callback`;
    }
    return '';
  }

  private normalizeOAuthBaseUrl(rawValue: string | undefined): string {
    const trimmed = (rawValue ?? '').trim();
    if (!trimmed) {
      return '';
    }
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
      if (!this.isValidOAuthEndpointUrl(trimmed)) {
        return '';
      }
      return trimmed.replace(/\/+$/, '');
    }
    if (/[\s?#\\@]/.test(trimmed)) {
      return '';
    }
    const slashIdx = trimmed.indexOf('/');
    const hostPart = (slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)).trim();
    const pathPart = slashIdx === -1 ? '' : trimmed.slice(slashIdx).replace(/\/+$/, '');
    const validTenantHost =
      /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}(?::\d{1,5})?$/.test(hostPart) ||
      /^localhost(?::\d{1,5})?$/i.test(hostPart);
    if (!validTenantHost || pathPart.includes('..')) {
      return '';
    }
    const candidate = `https://${hostPart}${pathPart}`;
    return this.isValidOAuthEndpointUrl(candidate) ? candidate.replace(/\/+$/, '') : '';
  }

  private resolveOAuthProviderEndpoints(
    providerType: ExtensionOAuthProviderKind,
    catalogEntry: DiscoveredAuthProviderCatalogEntry | null,
    brandProvider: ExtensionOAuthProviderConfig | null
  ): {
    AuthorizationEndpoint: string;
    TokenEndpoint: string;
    ExtraAuthParams?: Record<string, string>;
    ErrorMessage?: string;
  } {
    const explicitAuth = (catalogEntry?.AuthorizationEndpoint || brandProvider?.AuthorizationEndpoint || '').trim();
    const explicitToken = (catalogEntry?.TokenEndpoint || brandProvider?.TokenEndpoint || '').trim();
    const stripV2 = (val?: string): string => (val ? val.replace(/\/v2\.0\/?$/, '') : '');

    const pickBase = (candidates: Array<string | undefined>): string => {
      for (const candidate of candidates) {
        const normalized = this.normalizeOAuthBaseUrl(candidate);
        if (normalized) {
          return normalized;
        }
      }
      return '';
    };

    let baseAuthUrl = '';
    let tokenEndpoint = '';
    let extraAuthParams: Record<string, string> | undefined;

    if (providerType === 'auth0') {
      const base = pickBase([
        catalogEntry?.Domain,
        catalogEntry?.Authority,
        catalogEntry?.Issuer,
        brandProvider?.Domain,
        brandProvider?.Authority,
        brandProvider?.Issuer,
      ]);
      const origin = base ? new URL(base).origin : '';
      baseAuthUrl = explicitAuth || (origin ? `${origin}/authorize` : '');
      tokenEndpoint = explicitToken || (origin ? `${origin}/oauth/token` : '');
      if (!baseAuthUrl || !tokenEndpoint) {
        return {
          AuthorizationEndpoint: '',
          TokenEndpoint: '',
          ErrorMessage: 'Auth0 domain not configured in BrandProfile.OAuthProviders or /auth/providers.',
        };
      }
    } else if (providerType === 'msal') {
      let authority = pickBase([
        catalogEntry?.Authority,
        stripV2(catalogEntry?.Issuer),
        catalogEntry?.Domain,
        brandProvider?.Authority,
        stripV2(brandProvider?.Issuer),
        brandProvider?.Domain,
        'https://login.microsoftonline.com/common',
      ]);
      if (authority) {
        const parsed = new URL(authority);
        if (parsed.hostname.toLowerCase() === 'login.microsoftonline.com' && (parsed.pathname === '/' || !parsed.pathname)) {
          authority = `${parsed.origin}/common`;
        }
      }
      baseAuthUrl = explicitAuth || (authority ? `${authority}/oauth2/v2.0/authorize` : '');
      tokenEndpoint = explicitToken || (authority ? `${authority}/oauth2/v2.0/token` : '');
      extraAuthParams = {
        response_mode: 'query',
        prompt: 'select_account',
      };
    } else if (providerType === 'okta') {
      const base = pickBase([
        catalogEntry?.Authority,
        catalogEntry?.Issuer,
        catalogEntry?.Domain,
        brandProvider?.Authority,
        brandProvider?.Issuer,
        brandProvider?.Domain,
      ]);
      const parsedPath = base ? new URL(base).pathname.replace(/\/+$/, '') : '';
      const hasAuthServerPath = parsedPath.includes('/oauth2/');
      baseAuthUrl =
        explicitAuth ||
        (base ? `${base}${hasAuthServerPath ? '/v1/authorize' : '/oauth2/v1/authorize'}` : '');
      tokenEndpoint =
        explicitToken ||
        (base ? `${base}${hasAuthServerPath ? '/v1/token' : '/oauth2/v1/token'}` : '');
    } else if (providerType === 'cognito') {
      const base = pickBase([
        catalogEntry?.Domain,
        catalogEntry?.Authority,
        catalogEntry?.Issuer,
        brandProvider?.Domain,
        brandProvider?.Authority,
        brandProvider?.Issuer,
      ]);
      baseAuthUrl = explicitAuth || (base ? `${base}/oauth2/authorize` : '');
      tokenEndpoint = explicitToken || (base ? `${base}/oauth2/token` : '');
    } else {
      const base = pickBase([
        catalogEntry?.Authority,
        catalogEntry?.Issuer,
        catalogEntry?.Domain,
        brandProvider?.Authority,
        brandProvider?.Issuer,
        brandProvider?.Domain,
      ]);
      baseAuthUrl = explicitAuth || (base ? `${base}/oauth2/v1/authorize` : '');
      tokenEndpoint = explicitToken || (base ? `${base}/oauth2/v1/token` : '');
    }

    if (!baseAuthUrl || !tokenEndpoint) {
      return {
        AuthorizationEndpoint: '',
        TokenEndpoint: '',
        ErrorMessage: `OIDC endpoints incomplete for ${catalogEntry?.Name || providerType}.`,
      };
    }
    if (!this.isValidOAuthEndpointUrl(baseAuthUrl) || !this.isValidOAuthEndpointUrl(tokenEndpoint)) {
      return {
        AuthorizationEndpoint: '',
        TokenEndpoint: '',
        ErrorMessage: `Invalid OAuth endpoint URL for ${catalogEntry?.Name || providerType} (https required except localhost/127.0.0.1).`,
      };
    }

    const authOrigin = new URL(baseAuthUrl).origin.toLowerCase();
    const tokenOrigin = new URL(tokenEndpoint).origin.toLowerCase();
    if (authOrigin !== tokenOrigin) {
      return {
        AuthorizationEndpoint: '',
        TokenEndpoint: '',
        ErrorMessage: `Rejected split-origin OAuth endpoints for ${catalogEntry?.Name || providerType} (authorization and token endpoints must share the same origin).`,
      };
    }

    const activeSource = catalogEntry ?? brandProvider;
    const declaredAuthorities = [
      activeSource?.Authority,
      activeSource?.Domain,
      stripV2(activeSource?.Issuer),
    ]
      .map((raw) => this.normalizeOAuthBaseUrl(raw))
      .filter((val): val is string => Boolean(val));
    for (const declaredBase of declaredAuthorities) {
      const declaredOrigin = new URL(declaredBase).origin.toLowerCase();
      if (declaredOrigin !== authOrigin || declaredOrigin !== tokenOrigin) {
        return {
          AuthorizationEndpoint: '',
          TokenEndpoint: '',
          ErrorMessage: `Rejected OAuth endpoint origin mismatch against declared authority/issuer for ${catalogEntry?.Name || providerType}.`,
        };
      }
    }

    return {
      AuthorizationEndpoint: baseAuthUrl,
      TokenEndpoint: tokenEndpoint,
      ExtraAuthParams: extraAuthParams,
    };
  }

  public async OnLaunchOAuthPopup(
    providerType: ExtensionOAuthProviderKind,
    catalogEntry: DiscoveredAuthProviderCatalogEntry | null
  ): Promise<void> {
    if (catalogEntry !== null) {
      const catalogClientId = catalogEntry.ClientId?.trim() || '';
      if (!catalogClientId) {
        this.showToast(
          `Discovered OAuth provider "${catalogEntry.DisplayName || catalogEntry.Name || providerType}" is missing a ClientId.`
        );
        return;
      }
      const exactMatch =
        this.EffectiveOAuthProviders.find(
          (p) => p.Type === providerType && p.ClientId.trim() === catalogClientId
        ) ?? null;
      await this.launchOAuthFlow(providerType, catalogEntry, exactMatch);
      return;
    }

    const configuredFallback =
      this.EffectiveOAuthProviders.find(
        (p) => p.Type === providerType && Boolean(p.ClientId?.trim())
      ) ?? null;
    await this.launchOAuthFlow(providerType, null, configuredFallback);
  }

  private async launchOAuthFlow(
    providerType: ExtensionOAuthProviderKind,
    catalogEntry: DiscoveredAuthProviderCatalogEntry | null,
    brandProvider: ExtensionOAuthProviderConfig | null
  ): Promise<void> {
    const clientId = (
      catalogEntry ? catalogEntry.ClientId?.trim() : brandProvider?.ClientId?.trim()
    ) || '';
    if (!clientId) {
      this.showToast(
        this.UnderTheHoodEnabled
          ? `No OAuth ClientId configured for ${providerType}. Click "Discover /auth/providers" first.`
          : `Sign-in is not yet configured for ${providerType}. Open Advanced connection options and click "Check sign-in options" first.`
      );
      return;
    }

    const redirectUri = this.resolveOAuthRedirectUri(catalogEntry, brandProvider);
    if (!redirectUri) {
      this.showToast(
        'OAuth redirect URI unavailable (chrome.identity.getRedirectURL or provider RedirectUri required).'
      );
      return;
    }

    const resolvedEndpoints = this.resolveOAuthProviderEndpoints(providerType, catalogEntry, brandProvider);
    if (resolvedEndpoints.ErrorMessage) {
      this.showToast(resolvedEndpoints.ErrorMessage);
      return;
    }

    const { codeVerifier, codeChallenge } = await this.generatePkcePair();
    const stateToken = this.base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
    const nonceToken = this.base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));

    const rawScopes =
      catalogEntry?.Scopes && catalogEntry.Scopes.length > 0
        ? catalogEntry.Scopes
        : brandProvider?.Scopes && brandProvider.Scopes.length > 0
          ? brandProvider.Scopes
          : ['openid', 'profile', 'email'];
    const scopes = rawScopes.join(' ');

    const pkceParams = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: scopes,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state: stateToken,
      nonce: nonceToken,
    });
    if (resolvedEndpoints.ExtraAuthParams) {
      for (const [key, val] of Object.entries(resolvedEndpoints.ExtraAuthParams)) {
        pkceParams.set(key, val);
      }
    }

    const baseAuthUrl = resolvedEndpoints.AuthorizationEndpoint;
    const tokenEndpoint = resolvedEndpoints.TokenEndpoint;

    const parsedAuthUrl = new URL(baseAuthUrl);
    for (const [key, val] of pkceParams.entries()) {
      parsedAuthUrl.searchParams.set(key, val);
    }
    const authorizeUrl = parsedAuthUrl.toString();

    this.LastOAuthUrl = authorizeUrl;
    this.LastOAuthProvider = providerType;
    this.pendingOAuthFlow = {
      provider: providerType,
      clientId,
      redirectUri,
      codeVerifier,
      tokenEndpoint,
      state: stateToken,
      windowId: null,
      tabId: null,
      signOutEpoch: this.signOutEpoch,
    };
    this.cdr.markForCheck();

    const chromeApi = this.getChromeApi();
    if (this.BrandProfile.UseChromeIdentityRedirect !== false && chromeApi?.identity?.launchWebAuthFlow) {
      try {
        const callbackUrl = await chromeApi.identity.launchWebAuthFlow({
          url: authorizeUrl,
          interactive: true,
        });
        if (callbackUrl) {
          await this.handleOAuthRedirectUrl(callbackUrl);
        }
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.showToast(`Identity auth flow did not complete: ${msg}`);
        return;
      }
    }
    if (chromeApi?.windows?.create) {
      try {
        const win: ChromeWindowCreateResult = await chromeApi.windows.create({
          url: authorizeUrl,
          type: 'popup',
          width: 520,
          height: 680,
          focused: true,
        });
        if (this.pendingOAuthFlow && win.id) {
          this.pendingOAuthFlow.windowId = win.id;
        }
        return;
      } catch {
        // Fall through to window.open
      }
    }
    if (typeof window !== 'undefined') {
      window.open(authorizeUrl, 'mj_oauth_pkce_popup', 'popup=yes,width=520,height=680');
    }
  }

  private normalizeUrlForNavigation(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || !rawUrl.trim()) {
      return null;
    }
    try {
      return new URL(rawUrl.trim()).href;
    } catch {
      return rawUrl.trim();
    }
  }

  private extractHostnameSafe(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || !rawUrl.trim()) {
      return null;
    }
    try {
      return new URL(rawUrl.trim()).hostname.toLowerCase() || null;
    } catch {
      return null;
    }
  }

  private resolveCurrentDomainHostname(): string | null {
    return (
      this.activeDomainHostname ||
      this.PageSnapshot?.Hostname ||
      this.extractHostnameSafe(this.ActiveTabUrl) ||
      null
    );
  }

  private isPerceptionSuppressed(): boolean {
    return (
      this.ExposureMode === 'none' ||
      this.SupportPermissionLevel === 'Disabled' ||
      this.SupportPermissionCeiling === 'Disabled'
    );
  }

  private sanitizeUrlForPrivacy(rawUrl: string | null | undefined): string {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed) {
      return '';
    }
    if (this.RunPrivacyMode !== 'EphemeralPayload') {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return `${parsed.origin}${parsed.pathname}`;
      }
      return trimmed;
    } catch {
      return trimmed.split('?')[0].split('#')[0];
    }
  }

  /**
   * Rewrites a Gmail `#search/<terms>/<threadId>` fragment to a query-free `#all/<threadId>` deep link
   * when a valid Gmail thread identifier is present, or strips the fragment entirely when no thread ID
   * is found so user-entered search terms never persist under `EphemeralPayload` privacy mode.
   */
  private rewriteGmailSearchHashToSafeRoute(hash: string): string {
    const segments = hash.slice('#search/'.length).split('/').filter(Boolean);
    if (segments.length >= 2) {
      const candidateThreadId = segments[segments.length - 1];
      if (ExtensionSidePanelRootComponent.GMAIL_SEARCH_THREAD_ID_PATTERN.test(candidateThreadId)) {
        return `#all/${candidateThreadId}`;
      }
    }
    return '';
  }

  /**
   * Sanitizes a Unified Inbox capture `SourceUrl` before durable persistence (`chrome.storage`
   * or `MJ: User Notifications`). Under `EphemeralPayload` privacy mode, query strings and
   * fragments are stripped except for safe mail-route fragments on Gmail/Outlook webmail hosts;
   * Gmail `#search/...` routes are rewritten to `#all/<threadId>` (or stripped) so search terms
   * never persist.
   */
  private sanitizeInboxCaptureUrlForPrivacy(rawUrl: string | null | undefined): string {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed) {
      return '';
    }
    if (this.RunPrivacyMode !== 'EphemeralPayload') {
      return trimmed;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return trimmed;
      }
      const base = `${parsed.origin}${parsed.pathname}`;
      const hostnameLower = parsed.hostname.toLowerCase();
      if (ExtensionSidePanelRootComponent.WEBMAIL_DEEP_LINK_HOSTS.has(hostnameLower) && parsed.hash) {
        if (hostnameLower === 'mail.google.com' && /^#search\//i.test(parsed.hash)) {
          const rewritten = this.rewriteGmailSearchHashToSafeRoute(parsed.hash);
          return rewritten ? `${base}${rewritten}` : base;
        }
        if (ExtensionSidePanelRootComponent.SAFE_WEBMAIL_ROUTE_FRAGMENT_PATTERN.test(parsed.hash)) {
          return `${base}${parsed.hash}`;
        }
      }
      return base;
    } catch {
      return trimmed.split('?')[0].split('#')[0];
    }
  }

  private matchesExpectedPlaybookDestination(expectedUrl: string, observedUrl: string): boolean {
    if (expectedUrl === observedUrl) {
      return true;
    }
    try {
      const expectedParsed = new URL(expectedUrl);
      const observedParsed = new URL(observedUrl);
      if (
        (expectedParsed.protocol !== 'http:' && expectedParsed.protocol !== 'https:') ||
        (observedParsed.protocol !== 'http:' && observedParsed.protocol !== 'https:')
      ) {
        return false;
      }
      if (expectedParsed.origin.toLowerCase() === observedParsed.origin.toLowerCase()) {
        return true;
      }
      if (this.SelectedPlaybook) {
        const playbookEntry = this.SelectedPlaybook as DynamicPlaybookEntry;
        const observedLower = observedUrl.toLowerCase();
        if (Array.isArray(playbookEntry.UrlPatterns)) {
          const matchesPattern = playbookEntry.UrlPatterns.some((pat) => {
            const clean = pat.replace(/\*/g, '').trim().toLowerCase();
            return Boolean(clean) && observedLower.includes(clean);
          });
          if (matchesPattern) {
            return true;
          }
        }
        for (const step of this.SelectedPlaybook.Steps) {
          if (step.NavigateUrl) {
            try {
              if (new URL(step.NavigateUrl).origin.toLowerCase() === observedParsed.origin.toLowerCase()) {
                return true;
              }
            } catch {
              // Ignore malformed step NavigateUrl
            }
          }
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  private isExpectedPlaybookNavigation(tabId: number | null, url: string | null): boolean {
    if (!this.expectedPlaybookNavigation || !this.SelectedPlaybook) {
      return false;
    }
    if (this.expectedPlaybookNavigation.PlaybookId !== this.SelectedPlaybook.Id) {
      return false;
    }
    if (
      this.expectedPlaybookNavigation.TabId !== null &&
      tabId !== null &&
      this.expectedPlaybookNavigation.TabId !== tabId
    ) {
      return false;
    }
    const normalizedUrl = this.normalizeUrlForNavigation(url);
    if (
      this.expectedPlaybookNavigation.DestinationUrl !== null &&
      normalizedUrl !== null &&
      !this.matchesExpectedPlaybookDestination(this.expectedPlaybookNavigation.DestinationUrl, normalizedUrl)
    ) {
      return false;
    }
    return true;
  }

  private clearPagePerceptionState(options?: {
    keepDomainHostname?: boolean;
    temporarySnapshotOnly?: boolean;
    channelReadSeq?: number;
    preserveCurrentScanSeq?: boolean;
  }): void {
    this.pageNavigationEpoch += 1;
    if (!options?.preserveCurrentScanSeq) {
      this.activeScanSeq += 1;
    }
    if (!options?.temporarySnapshotOnly) {
      this.pendingDossierResolutionForPageRead = false;
    }
    this.PageSnapshot = null;
    this.PageDossier = null;
    this.MatchedEntityId = null;
    this.ActiveProviderQuickActions = [];
    this.PendingInboxCaptureTarget = null;
    this.committedSnapshotTabId = null;
    this.committedSnapshotUrl = null;
    this.committedSnapshotSignalSelectorKeys = new Set<string>();
    this.ActiveTabUrl = '';
    this.ActiveHostLabel = 'Ready';
    this.hasTemporarySnapshotInvalidation = Boolean(
      options?.keepDomainHostname && options?.temporarySnapshotOnly
    );
    if (!options?.keepDomainHostname) {
      this.activeDomainHostname = null;
      this.resetDomainRequestedPreferences(null);
      this.expectedPlaybookNavigation = null;
      this.invalidatePendingPlaybookExecutions();
      this.ContextualQuickActions = [];
      this.AvailablePlaybooks = [];
      this.SelectedPlaybook = null;
      this.ActivePlaybookStepIndex = 0;
      this.ElementSearchQuery = '';
      this.ElementRoleFilter = 'all';
    }
    this.browserChannel.ClearPageSnapshot(
      options?.temporarySnapshotOnly && options.channelReadSeq !== undefined
        ? { SourceReadSeq: options.channelReadSeq }
        : undefined
    );
  }

  private invalidateInFlightScans(): void {
    this.activeScanSeq += 1;
    this.activePageReadSeq += 1;
  }

  private isScanStaleOrPaused(scanSeq: number): boolean {
    return scanSeq !== this.activeScanSeq || this.isPerceptionSuppressed();
  }

  private async readActiveTabPageSnapshot(
    pageReadSeq: number,
    options?: { channelReadSeq?: number; preserveCurrentScanSeq?: boolean }
  ): Promise<{
    Status: 'ok';
    Snapshot: BrowserPageStateSnapshot;
    IsNavigation: boolean;
  } | {
    Status: 'superseded' | 'suppressed' | 'blocked' | 'unavailable';
  }> {
    const tabTarget = await this.resolveCurrentWindowActiveWebTabTarget();
    if (pageReadSeq !== this.activePageReadSeq) {
      return { Status: 'superseded' };
    }

    if (!tabTarget) {
      this.ActiveTabId = null;
      this.clearPendingHostPermission();
      this.clearPagePerceptionState({
        keepDomainHostname: false,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
      this.applyMdmPolicyPrecedence({ invalidateInFlightScans: false });
      this.cdr.markForCheck();
      return { Status: 'unavailable' };
    }

    const prevTabId = this.ActiveTabId;
    const prevPageUrl = this.normalizeUrlForNavigation(this.PageSnapshot?.Url || this.ActiveTabUrl);
    const snapshotTabId = this.committedSnapshotTabId ?? prevTabId;
    const snapshotUrl = this.committedSnapshotUrl ?? prevPageUrl;
    const nextTabUrl = this.normalizeUrlForNavigation(tabTarget.TabUrl);
    const nextTabHostname = this.extractHostnameSafe(tabTarget.TabUrl);
    const prevTabHostname = this.PageSnapshot?.Hostname ?? this.activeDomainHostname ?? null;
    const hostChanged =
      this.PageSnapshot === null || prevTabHostname === null || prevTabHostname !== nextTabHostname;
    const tabChangedBeforeRead = snapshotTabId !== null && snapshotTabId !== tabTarget.TabId;
    const urlChangedBeforeRead =
      snapshotUrl !== null && nextTabUrl !== null && snapshotUrl !== nextTabUrl;
    const isNavBeforeRead =
      (this.PageSnapshot !== null && prevTabHostname !== null && prevTabHostname !== nextTabHostname) ||
      tabChangedBeforeRead ||
      urlChangedBeforeRead;

    // Track active tab identity and hostname independently of DOM perception while suppressed
    this.ActiveTabId = tabTarget.TabId;
    this.activeDomainHostname = nextTabHostname;
    if (isNavBeforeRead) {
      const expectedBeforeRead =
        !tabChangedBeforeRead && this.isExpectedPlaybookNavigation(tabTarget.TabId, nextTabUrl);
      if (
        !expectedBeforeRead &&
        this.SelectedPlaybook !== null &&
        (this.ActivePlaybookStepIndex > 0 || this.pendingPlaybookStepKey !== null)
      ) {
        this.invalidatePendingPlaybookExecutions();
        this.expectedPlaybookNavigation = null;
        this.ActivePlaybookStepIndex = 0;
      }
      this.clearPagePerceptionState({
        keepDomainHostname: true,
        temporarySnapshotOnly: true,
        channelReadSeq: options?.channelReadSeq,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
    }

    if (hostChanged) {
      this.applyMdmPolicyPrecedence({ invalidateInFlightScans: false });
      if (pageReadSeq !== this.activePageReadSeq) {
        return { Status: 'superseded' };
      }
    }

    if (this.isPerceptionSuppressed()) {
      this.clearPendingHostPermission();
      this.clearPagePerceptionState({
        keepDomainHostname: true,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
      return { Status: 'suppressed' };
    }

    if (this.sensitivePageGuard.IsDomainBlocked(tabTarget.TabUrl)) {
      this.clearPendingHostPermission();
      this.clearPagePerceptionState({
        keepDomainHostname: true,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
      this.ActiveHostLabel = (nextTabHostname || 'Blocked').slice(0, 22);
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
      return { Status: 'blocked' };
    }

    const { Payload: pageStatePayload, DescriptorKeys: requestedSignalSelectorKeys } =
      this.buildGetPageStatePayloadWithKeys(tabTarget.TabUrl);
    const tabResult = await this.sendMessageToTab<BrowserPageStateSnapshot>(
      tabTarget.TabId,
      tabTarget.TabUrl,
      'MJ_CS_GET_PAGE_STATE',
      pageStatePayload
    );
    if (pageReadSeq !== this.activePageReadSeq) {
      return { Status: 'superseded' };
    }
    if (this.isPerceptionSuppressed()) {
      this.hasTemporarySnapshotInvalidation = false;
      this.clearPendingHostPermission();
      return { Status: 'suppressed' };
    }

    const rawSnap = tabResult.Response;
    if (!rawSnap || !rawSnap.Url) {
      const fallbackTabId = tabResult.TabId ?? tabTarget.TabId;
      const fallbackTabUrl = tabResult.TabUrl ?? tabTarget.TabUrl;
      if (tabResult.HostPermissionRequired) {
        const originInfo = this.toOriginPermissionPattern(fallbackTabUrl);
        const hostLabel = originInfo?.HostLabel || nextTabHostname || 'this site';
        this.ActiveTabId = fallbackTabId;
        this.clearPagePerceptionState({
          keepDomainHostname: true,
          preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
        });
        this.ActiveTabUrl = fallbackTabUrl || '';
        this.ActiveHostLabel = (originInfo?.HostLabel || nextTabHostname || 'Site').slice(0, 22);
        if (originInfo && this.isOriginCoveredByOptionalHostPermissions(fallbackTabUrl)) {
          this.PendingHostPermissionOrigin = originInfo.OriginPattern;
          this.PendingHostPermissionHostLabel = originInfo.HostLabel;
          this.UnsupportedHostPermissionMessage = null;
        } else {
          this.PendingHostPermissionOrigin = null;
          this.PendingHostPermissionHostLabel = null;
          this.UnsupportedHostPermissionMessage = `Page access is not supported on this site (${hostLabel}).`;
        }
        this.rebuildAgentAppContext();
        this.cdr.markForCheck();
        return { Status: 'unavailable' };
      }
      this.clearPendingHostPermission();
      const tabChangedBeforeUnavailable =
        snapshotTabId !== null && fallbackTabId !== null && snapshotTabId !== fallbackTabId;
      const expectedOnLoadingDestination =
        !tabChangedBeforeUnavailable &&
        this.isExpectedPlaybookNavigation(fallbackTabId, fallbackTabUrl);
      if (expectedOnLoadingDestination) {
        const loadingHostname = this.extractHostnameSafe(fallbackTabUrl);
        this.clearPagePerceptionState({
          keepDomainHostname: true,
          temporarySnapshotOnly: true,
          channelReadSeq: options?.channelReadSeq,
          preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
        });
        this.hasTemporarySnapshotInvalidation = false;
        this.ActiveTabId = fallbackTabId;
        this.ActiveTabUrl = fallbackTabUrl;
        this.activeDomainHostname = loadingHostname;
        this.ActiveHostLabel = (loadingHostname || 'Web').slice(0, 22);
        this.rebuildAgentAppContext();
        this.cdr.markForCheck();
        return { Status: 'unavailable' };
      }
      this.ActiveTabId = tabResult.TabId;
      this.clearPagePerceptionState({
        keepDomainHostname: false,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
      return { Status: 'unavailable' };
    }

    if (this.sensitivePageGuard.IsDomainBlocked(rawSnap.Url)) {
      this.hasTemporarySnapshotInvalidation = false;
      this.clearPendingHostPermission();
      this.clearPagePerceptionState({
        keepDomainHostname: true,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
      this.ActiveHostLabel = (rawSnap.Hostname || this.extractHostnameSafe(rawSnap.Url) || 'Blocked').slice(0, 22);
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
      return { Status: 'blocked' };
    }

    this.clearPendingHostPermission();

    const sanitizedSnap = this.sensitivePageGuard.SanitizePageSnapshot(rawSnap);
    const isAuthOrMfa =
      Boolean(sanitizedSnap.IsAuthOrMfaScreen) ||
      this.sensitivePageGuard.DetectAuthOrMfaScreen({
        Url: sanitizedSnap.Url,
        Title: sanitizedSnap.Title || '',
        VisibleText: sanitizedSnap.VisibleTextExcerpt || '',
        HasPasswordInput: sanitizedSnap.InteractiveElements.some(
          (el) => (el.InputType ?? '').toLowerCase() === 'password'
        ),
        HasOtpInput: sanitizedSnap.InteractiveElements.some((el) =>
          (el.Autocomplete ?? '').toLowerCase().includes('one-time-code')
        ),
      });
    const snap: BrowserPageStateSnapshot = {
      ...sanitizedSnap,
      IsAuthOrMfaScreen: isAuthOrMfa,
      VisibleTextExcerpt: isAuthOrMfa ? '' : sanitizedSnap.VisibleTextExcerpt,
    };

    const snapHostname = snap.Hostname || this.extractHostnameSafe(snap.Url);
    const snapHostChanged = snapHostname !== null && snapHostname !== this.activeDomainHostname;
    const snapNormalizedUrl = this.normalizeUrlForNavigation(snap.Url);
    const snapTabChanged =
      snapshotTabId !== null && tabResult.TabId !== null && snapshotTabId !== tabResult.TabId;
    const snapUrlChanged =
      snapshotUrl !== null && snapNormalizedUrl !== null && snapshotUrl !== snapNormalizedUrl;
    const isNavigation = isNavBeforeRead || snapHostChanged || snapUrlChanged || snapTabChanged;

    if (isNavigation) {
      const expectedAfterRead =
        !snapTabChanged && this.isExpectedPlaybookNavigation(tabResult.TabId, snap.Url);
      if (
        !expectedAfterRead &&
        this.SelectedPlaybook !== null &&
        (this.ActivePlaybookStepIndex > 0 || this.pendingPlaybookStepKey !== null)
      ) {
        this.invalidatePendingPlaybookExecutions();
        this.expectedPlaybookNavigation = null;
        this.ActivePlaybookStepIndex = 0;
      }
      this.clearPagePerceptionState({
        keepDomainHostname: true,
        temporarySnapshotOnly: true,
        channelReadSeq: options?.channelReadSeq,
        preserveCurrentScanSeq: options?.preserveCurrentScanSeq,
      });
    }
    // Commit tab identity and snapshot together only after sequence & perception checks pass
    this.hasTemporarySnapshotInvalidation = false;
    this.ActiveTabId = tabResult.TabId;
    this.committedSnapshotTabId = tabResult.TabId;
    this.committedSnapshotUrl = snapNormalizedUrl ?? nextTabUrl ?? null;
    this.committedSnapshotSignalSelectorKeys = requestedSignalSelectorKeys;
    this.PageSnapshot = snap;
    this.ActiveTabUrl = snap.Url;
    this.activeDomainHostname = snapHostname;
    this.ActiveHostLabel = (snap.CapturedSignals?.['HostnameRoot'] || snap.Hostname || 'Web').slice(0, 22);
    if (snapHostChanged) {
      this.applyMdmPolicyPrecedence({ invalidateInFlightScans: false });
      if (pageReadSeq !== this.activePageReadSeq) {
        return { Status: 'superseded' };
      }
      if (this.isPerceptionSuppressed()) {
        return { Status: 'suppressed' };
      }
    }

    await this.browserChannel.UpdatePageSnapshot(
      snap,
      isNavigation,
      options?.channelReadSeq !== undefined ? { SourceReadSeq: options.channelReadSeq } : undefined
    );
    if (pageReadSeq !== this.activePageReadSeq) {
      return { Status: 'superseded' };
    }
    if (this.isPerceptionSuppressed()) {
      return { Status: 'suppressed' };
    }

    return { Status: 'ok', Snapshot: snap, IsNavigation: isNavigation };
  }

  public async ScanActiveTab(): Promise<void> {
    await this.scanActiveTabInternal();
  }

  /**
   * User-gesture handler requesting optional host permission (`chrome.permissions.request({ origins })`)
   * for the active site in Decision D3 `public-cws` builds, then retrying the active tab scan on grant.
   */
  public async RequestActiveSiteHostPermission(): Promise<boolean> {
    const fallbackOrigin = this.toOriginPermissionPattern(this.ActiveTabUrl);
    const originPattern = this.PendingHostPermissionOrigin ?? fallbackOrigin?.OriginPattern ?? null;
    const hostLabel = this.PendingHostPermissionHostLabel ?? fallbackOrigin?.HostLabel ?? 'this site';
    const chromeApi = this.getChromeApi();

    if (!originPattern || !chromeApi?.permissions?.request) {
      this.showToast(`Unable to request site access for ${hostLabel} in this browser context.`);
      return false;
    }
    const targetUrl = this.ActiveTabUrl || originPattern;
    if (!this.isOriginCoveredByOptionalHostPermissions(targetUrl)) {
      this.PendingHostPermissionOrigin = null;
      this.PendingHostPermissionHostLabel = null;
      this.UnsupportedHostPermissionMessage = `Page access is not supported on this site (${hostLabel}).`;
      this.showToast(this.UnsupportedHostPermissionMessage);
      this.cdr.markForCheck();
      return false;
    }
    if (this.IsRequestingHostPermission) {
      return false;
    }

    this.IsRequestingHostPermission = true;
    this.cdr.markForCheck();
    try {
      // raw-pool-ok: Chrome MV3 permissions.request() API, not an mssql pool
      const granted = await chromeApi.permissions.request({ origins: [originPattern] });
      if (granted) {
        if (this.PendingHostPermissionOrigin === originPattern) {
          this.clearPendingHostPermission();
        }
        this.showToast(`Site access granted for ${hostLabel}.`);
        await this.ScanActiveTab();
        return true;
      }
      this.showToast(`Site access for ${hostLabel} was not granted.`);
      return false;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.showToast(`Site access request failed: ${message}`);
      return false;
    } finally {
      this.IsRequestingHostPermission = false;
      this.cdr.markForCheck();
    }
  }

  private clearPendingHostPermission(): void {
    this.PendingHostPermissionOrigin = null;
    this.PendingHostPermissionHostLabel = null;
    this.UnsupportedHostPermissionMessage = null;
  }

  /**
   * Checks whether `rawUrl` is covered by the extension manifest's `optional_host_permissions`
   * (`chrome.runtime.getManifest().optional_host_permissions`) so we never show an `'Allow Site'`
   * button for origins that `chrome.permissions.request()` would deterministically reject.
   */
  private isOriginCoveredByOptionalHostPermissions(rawUrl: string | null | undefined): boolean {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return false;
    }
    const chromeApi = this.getChromeApi();
    let optionalPatterns: string[] | undefined;
    if (typeof chromeApi?.runtime?.getManifest === 'function') {
      const manifest = chromeApi.runtime.getManifest();
      optionalPatterns = Array.isArray(manifest?.optional_host_permissions)
        ? manifest.optional_host_permissions
        : [];
    } else if (Array.isArray(this.BrandProfile?.OptionalHostPermissions)) {
      optionalPatterns = this.BrandProfile.OptionalHostPermissions;
    }
    if (optionalPatterns === undefined) {
      try {
        return new URL(rawUrl.trim()).protocol === 'https:';
      } catch {
        return false;
      }
    }
    return optionalPatterns.some((pattern) => this.matchesChromeHostPattern(rawUrl, pattern));
  }

  private matchesChromeHostPattern(rawUrl: string, rawPattern: string): boolean {
    const trimmedPattern = rawPattern.trim();
    if (!trimmedPattern) {
      return false;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      return false;
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return false;
    }
    if (trimmedPattern.toLowerCase() === '<all_urls>') {
      return true;
    }
    const match = /^(\*|https?):\/\/(\[[^\]]+\]|[^/:?#]+)(?::(\d+|\*))?(\/.*)?$/i.exec(trimmedPattern);
    if (!match) {
      return false;
    }
    const patternScheme = match[1].toLowerCase();
    if (patternScheme !== '*' && `${patternScheme}:` !== parsed.protocol) {
      return false;
    }
    const patternHost = match[2].toLowerCase();
    const urlHost = parsed.hostname.toLowerCase();
    if (!this.hostMatchesPattern(urlHost, patternHost)) {
      return false;
    }
    const patternPort = match[3];
    if (patternPort && patternPort !== '*') {
      const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      if (effectivePort !== patternPort) {
        return false;
      }
    }
    const patternPath = match[4] ?? '/*';
    if (patternPath === '/*' || patternPath === '*') {
      return true;
    }
    const escaped = patternPath.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(`${parsed.pathname}${parsed.search}`);
  }

  private hostMatchesPattern(urlHost: string, patternHost: string): boolean {
    if (patternHost === '*') {
      return true;
    }
    if (patternHost.startsWith('*.')) {
      const baseDomain = patternHost.slice(2);
      return urlHost === baseDomain || urlHost.endsWith(`.${baseDomain}`);
    }
    return urlHost === patternHost;
  }

  private toOriginPermissionPattern(
    rawUrl: string | null | undefined
  ): { OriginPattern: string; HostLabel: string } | null {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return null;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        return {
          OriginPattern: `${parsed.origin}/*`,
          HostLabel: parsed.hostname,
        };
      }
    } catch {
      // Ignore non-web URLs
    }
    return null;
  }

  private async isMissingHostPermissionFailure(
    tabUrl: string | undefined,
    err: unknown
  ): Promise<boolean> {
    const originInfo = this.toOriginPermissionPattern(tabUrl);
    if (!originInfo) {
      return false;
    }
    const chromeApi = this.getChromeApi();
    if (chromeApi?.permissions?.contains) {
      try {
        const hasAccess = await chromeApi.permissions.contains({
          origins: [originInfo.OriginPattern],
        });
        if (!hasAccess) {
          return true;
        }
      } catch {
        // Fall through to error message inspection
      }
    }
    const message = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
    return (
      message.includes('cannot access contents of') ||
      message.includes('must request permission to access') ||
      message.includes('missing host permission') ||
      message.includes('host permission')
    );
  }

  private async scanActiveTabInternal(
    existingScanSeq?: number,
    existingPageReadSeq?: number
  ): Promise<void> {
    const scanSeq = existingScanSeq ?? ++this.activeScanSeq;
    const pageReadSeq = existingPageReadSeq ?? ++this.activePageReadSeq;
    this.pendingDossierResolutionForPageRead = true;
    const outcome = await this.readActiveTabPageSnapshot(pageReadSeq, {
      preserveCurrentScanSeq: true,
    });
    if (outcome.Status !== 'ok') {
      if (outcome.Status !== 'superseded') {
        this.pendingDossierResolutionForPageRead = false;
      }
      return;
    }
    if (this.isScanStaleOrPaused(scanSeq)) {
      return;
    }

    await this.resolveDossierForSnapshot(outcome.Snapshot, scanSeq);
  }

  private async resolveDossierForSnapshot(
    snapshot: BrowserPageStateSnapshot,
    scanSeq: number,
    options?: { commitBaseDossierImmediately?: boolean }
  ): Promise<void> {
    this.pendingDossierResolutionForPageRead = false;
    if (this.isScanStaleOrPaused(scanSeq)) {
      return;
    }

    if (!this.hasAnyEnabledContextRuleMatchingUrl(snapshot.Url)) {
      this.PageDossier = null;
      this.MatchedEntityId = null;
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
      return;
    }

    const baseDossier = this.extractLivePageSignals(snapshot);
    if (!this.IsSignedIn) {
      this.PageDossier = baseDossier;
      this.MatchedEntityId = null;
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
      return;
    }

    if (options?.commitBaseDossierImmediately !== false) {
      this.PageDossier = baseDossier;
      this.MatchedEntityId = null;
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
    }

    this.activeInFlightBraidingScanSeq = scanSeq;
    let resolvedDossier: LivePageContextDossier = baseDossier;
    try {
      resolvedDossier = await this.resolveLiveMjBraiding(
        baseDossier,
        scanSeq,
        this.sessionHydrationSeq
      );
    } catch (err: unknown) {
      console.warn('[ExtensionSidePanel] Context braiding failed during active tab scan:', err);
      resolvedDossier = {
        ...baseDossier,
        MatchedInMJ: false,
        MatchedRecordID: null,
        MatchedEntityName: null,
        LookupError: err instanceof Error ? err.message : String(err),
        LookupTruncated: false,
        LookupPending: false,
        Facets: [],
      };
    } finally {
      if (this.activeInFlightBraidingScanSeq === scanSeq) {
        this.activeInFlightBraidingScanSeq = null;
      }
    }
    if (this.isScanStaleOrPaused(scanSeq)) {
      return;
    }

    this.PageDossier = resolvedDossier;
    this.rebuildAgentAppContext();
    this.cdr.markForCheck();
  }

  public OnElementSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.ElementSearchQuery = input?.value ?? '';
    this.cdr.markForCheck();
  }

  public SetElementRoleFilter(filter: InteractiveElementRoleFilter): void {
    this.ElementRoleFilter = filter;
    this.cdr.markForCheck();
  }

  public GetElementDisplayLabel(el: InteractiveElement): string {
    const label = (el.Name || el.Value || '').trim();
    if (label) {
      return label.length > 90 ? `${label.slice(0, 87)}...` : label;
    }
    return el.Selector || `Element #${el.Index}`;
  }

  private getCurrentPageIdentityUrl(): string | null {
    return this.normalizeUrlForNavigation(
      this.committedSnapshotUrl || this.PageSnapshot?.Url || this.ActiveTabUrl
    );
  }

  private createOriginatingTabAndPageGuard(
    extraIsValid?: () => boolean,
    options?: { requireValidSnapshot?: boolean }
  ): BrowserExecutionGuard {
    const expectedTabId = this.ActiveTabId;
    const expectedUrl = this.getCurrentPageIdentityUrl();
    const startTabActivatedEpoch = this.tabActivatedEpoch;
    const startPageNavigationEpoch = this.pageNavigationEpoch;
    const requireValidSnapshot = options?.requireValidSnapshot === true;
    const missingSnapshotAtStart =
      requireValidSnapshot && (this.hasTemporarySnapshotInvalidation || expectedUrl === null || expectedTabId === null);

    const isValid = (): boolean => {
      if (missingSnapshotAtStart) {
        return false;
      }
      if (requireValidSnapshot && this.hasTemporarySnapshotInvalidation) {
        return false;
      }
      if (startTabActivatedEpoch !== this.tabActivatedEpoch) {
        return false;
      }
      if (startPageNavigationEpoch !== this.pageNavigationEpoch) {
        return false;
      }
      if (expectedTabId !== null && this.ActiveTabId !== expectedTabId) {
        return false;
      }
      if (expectedUrl !== null) {
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl !== expectedUrl) {
          return false;
        }
      }
      if (this.isPerceptionSuppressed()) {
        return false;
      }
      if (extraIsValid && !extraIsValid()) {
        return false;
      }
      return true;
    };

    return {
      IsCancelled: () => !isValid(),
      ExpectedTabId: expectedTabId ?? undefined,
      ExpectedUrl: expectedUrl ?? undefined,
    };
  }

  private createIntentionalNavigationGuard(options: {
    ExpectedDestinationUrl: string | null;
    Verb: string;
    ApprovedByUser?: boolean;
    ExtraIsValid?: () => boolean;
  }): {
    Guard: BrowserExecutionGuard;
    IsNavigationCompletionValid: () => boolean;
    Dispose: () => void;
  } {
    const expectedTabId = this.ActiveTabId;
    const expectedOriginatingUrl = this.getCurrentPageIdentityUrl();
    const startTabActivatedEpoch = this.tabActivatedEpoch;
    const startPolicyEpoch = this.policyChangeEpoch;
    let expectedDestinationUrl = this.normalizeUrlForNavigation(options.ExpectedDestinationUrl);
    let navigationDispatched = false;
    let sawExpectedDestination = false;
    let unexpectedNavigationOccurred = false;

    const navObserver = (info: { TabId: number | null; Url: string | null }): void => {
      if (!navigationDispatched) {
        return;
      }
      if (expectedTabId !== null && info.TabId !== null && info.TabId !== expectedTabId) {
        return;
      }
      const observedUrl = info.Url;
      if (!observedUrl) {
        return;
      }
      if (
        expectedDestinationUrl &&
        this.matchesExpectedPlaybookDestination(expectedDestinationUrl, observedUrl)
      ) {
        sawExpectedDestination = true;
        return;
      }
      if (!sawExpectedDestination && expectedOriginatingUrl && observedUrl === expectedOriginatingUrl) {
        return;
      }
      unexpectedNavigationOccurred = true;
    };
    this.activeTabNavObservers.add(navObserver);

    const isTabAndPolicyValid = (): boolean =>
      startTabActivatedEpoch === this.tabActivatedEpoch &&
      (expectedTabId === null || this.ActiveTabId === expectedTabId) &&
      startPolicyEpoch === this.policyChangeEpoch &&
      !this.isPerceptionSuppressed() &&
      SupportPermissionLadder.EvaluateVerb(options.Verb, this.SupportPermissionLevel, {
        EnterpriseCeiling: this.SupportPermissionCeiling,
        ApprovedByUser: options.ApprovedByUser,
      }).Allowed &&
      (!options.ExtraIsValid || options.ExtraIsValid());

    const originatingGuard = this.createOriginatingTabAndPageGuard(isTabAndPolicyValid);
    const isNavigationCompletionValid = (): boolean => {
      if (!isTabAndPolicyValid() || unexpectedNavigationOccurred) {
        return false;
      }
      if (!navigationDispatched) {
        return !originatingGuard.IsCancelled?.();
      }
      const currentUrl = this.getCurrentPageIdentityUrl();
      if (currentUrl) {
        if (
          expectedDestinationUrl &&
          this.matchesExpectedPlaybookDestination(expectedDestinationUrl, currentUrl)
        ) {
          return true;
        }
        if (expectedOriginatingUrl && currentUrl === expectedOriginatingUrl) {
          return true;
        }
        return false;
      }
      return true;
    };

    return {
      Guard: {
        IsCancelled: () =>
          navigationDispatched
            ? !isNavigationCompletionValid()
            : Boolean(originatingGuard.IsCancelled?.()),
        IsCompletionCancelled: () => !isNavigationCompletionValid(),
        OnNavigationDispatched: (dispatchedUrl?: string) => {
          navigationDispatched = true;
          if (!expectedDestinationUrl && dispatchedUrl) {
            expectedDestinationUrl = this.normalizeUrlForNavigation(dispatchedUrl);
          }
        },
        ExpectedTabId: originatingGuard.ExpectedTabId,
        ExpectedUrl: originatingGuard.ExpectedUrl,
      },
      IsNavigationCompletionValid: isNavigationCompletionValid,
      Dispose: () => {
        this.activeTabNavObservers.delete(navObserver);
      },
    };
  }

  public async OnSpotlightElement(el: InteractiveElement): Promise<void> {
    const labelText = this.GetElementDisplayLabel(el);
    const executionGuard = this.createOriginatingTabAndPageGuard();
    const result = await this.browserChannel.ApplyVerb(
      'HighlightElement',
      {
        index: el.Index,
        selector: el.Selector ?? null,
        stepBadge: `#${el.Index} · ${el.Role}`,
        label: labelText,
        approvedByUser: true,
      },
      'user',
      undefined,
      () => Boolean(executionGuard.IsCancelled?.()),
      executionGuard
    );
    if (executionGuard.IsCancelled?.() || result.ErrorCode === 'operation_superseded') {
      return;
    }
    if (result.Success) {
      this.showToast(`Spotlighted #${el.Index} (${labelText}) on ${this.ActiveHostLabel}.`);
    } else {
      this.showToast(result.Error || `Could not locate element #${el.Index} on active tab.`);
    }
  }

  public async OnClickGroundedElement(el: InteractiveElement): Promise<void> {
    const labelText = this.GetElementDisplayLabel(el);
    const executionGuard = this.createOriginatingTabAndPageGuard();
    const result = await this.browserChannel.ApplyVerb(
      'ClickElement',
      {
        index: el.Index,
        selector: el.Selector ?? null,
        approvedByUser: true,
      },
      'user',
      undefined,
      () => Boolean(executionGuard.IsCancelled?.()),
      executionGuard
    );
    if (executionGuard.IsCancelled?.() || result.ErrorCode === 'operation_superseded') {
      return;
    }
    if (result.Success) {
      this.showToast(`Clicked #${el.Index} (${labelText}).`);
      setTimeout(() => {
        void this.ScanActiveTab();
      }, 350);
    } else {
      this.showToast(result.Error || `Could not click element #${el.Index}.`);
    }
  }

  public OnAskAgentAboutElement(el: InteractiveElement): void {
    const safeUrl = this.sanitizeUrlForPrivacy(this.ActiveTabUrl) || this.ActiveHostLabel;
    if (this.RunPrivacyMode === 'EphemeralPayload') {
      this.sendPromptToAgent(
        `Inspect interactive element #${el.Index} (${el.Role}) on ${safeUrl} using ephemeral page context (without persisting raw page text), highlight it if helpful, and explain what it does or how to proceed.`
      );
      return;
    }
    const labelText = this.GetElementDisplayLabel(el);
    this.sendPromptToAgent(
      `Inspect interactive element #${el.Index} (${el.Role}: "${labelText}") on ${safeUrl}, highlight it on the page if helpful, and explain what it does or how to proceed.`
    );
  }

  public OnRunContextualQuickAction(action: ContextualQuickActionItem): void {
    if (action.Kind === 'open-in-explorer' && this.PageDossier) {
      this.OnOpenMatchedRecordInExplorer(this.PageDossier);
      return;
    }
    if (action.Kind === 'spotlight-page') {
      void this.OnSpotlightPrimaryElement();
      return;
    }
    if (action.Prompt) {
      this.sendPromptToAgent(action.Prompt);
    }
  }

  public async OnSpotlightPrimaryElement(): Promise<void> {
    const executionGuard = this.createOriginatingTabAndPageGuard();
    const result = await this.browserChannel.ApplyVerb(
      'HighlightElement',
      {
        index: 0,
        stepBadge: this.BrandProfile.AssistantDisplayName,
        label: `${this.BrandProfile.AssistantDisplayName} Spotlight`,
        approvedByUser: true,
      },
      'user',
      undefined,
      () => Boolean(executionGuard.IsCancelled?.()),
      executionGuard
    );
    if (executionGuard.IsCancelled?.() || result.ErrorCode === 'operation_superseded') {
      return;
    }
    if (result.Success) {
      this.showToast(`Highlighted primary interactive element on ${this.ActiveHostLabel}.`);
    } else {
      this.showToast(result.Error || 'No interactive element available to spotlight on this tab.');
    }
  }

  public async OnClearSpotlights(): Promise<void> {
    const executionGuard = this.createOriginatingTabAndPageGuard();
    const result = await this.browserChannel.ApplyVerb(
      'ClearHighlights',
      { approvedByUser: true },
      'user',
      undefined,
      () => Boolean(executionGuard.IsCancelled?.()),
      executionGuard
    );
    if (executionGuard.IsCancelled?.() || result.ErrorCode === 'operation_superseded') {
      return;
    }
    this.showToast('Cleared Coach-Mark highlights on page.');
  }

  private invalidatePendingPlaybookExecutions(): void {
    this.playbookExecutionSeq += 1;
    this.pendingPlaybookStepKey = null;
  }

  public SelectPlaybook(playbook: BrowserPlaybookDefinition): void {
    this.expectedPlaybookNavigation = null;
    this.invalidatePendingPlaybookExecutions();
    this.SelectedPlaybook = playbook;
    this.ActivePlaybookStepIndex = 0;
    this.cdr.markForCheck();
  }

  public async OnExecutePlaybookStep(event: PlaybookStepExecuteEvent): Promise<void> {
    if (!this.SelectedPlaybook || this.isPerceptionSuppressed()) {
      if (this.isPerceptionSuppressed()) {
        this.showToast('Playbook execution is blocked while browser perception is paused or disabled.');
        this.cdr.markForCheck();
      }
      return;
    }
    if (event.PlaybookID && event.PlaybookID !== this.SelectedPlaybook.Id) {
      return;
    }
    const step = this.SelectedPlaybook.Steps[event.StepIndex];
    if (!step || (event.StepID && step.StepId !== event.StepID)) {
      return;
    }

    if (step.RequiresConfirmationGate && !event.ConfirmedByUser) {
      this.showToast(`Confirmation required before executing step "${step.Title}".`);
      this.cdr.markForCheck();
      return;
    }

    const playbook = this.SelectedPlaybook;
    const stepKey = `${playbook.Id}:${step.StepId}:${event.StepIndex}`;
    const approvalKey = `${playbook.Id}:${step.StepId}`;
    if (this.pendingPlaybookStepKey === stepKey) {
      return;
    }

    const executionSeq = ++this.playbookExecutionSeq;
    this.pendingPlaybookStepKey = stepKey;
    this.approvedPlaybookStepKey = approvalKey;
    let stepSucceeded = false;

    const isNavigateStep = step.Kind === 'Navigate';
    const expectedTabId = this.ActiveTabId;
    const startTabActivatedEpoch = this.tabActivatedEpoch;
    const startPolicyEpoch = this.policyChangeEpoch;
    const stepVerb =
      step.Kind === 'HighlightElement'
        ? 'HighlightElement'
        : step.Kind === 'WaitForUserAction'
          ? 'WaitForUserAction'
          : 'RunPlaybookStep';
    const isPlaybookAndPolicyValid = (): boolean =>
      executionSeq === this.playbookExecutionSeq &&
      this.SelectedPlaybook?.Id === playbook.Id &&
      this.SelectedPlaybook.Steps[event.StepIndex]?.StepId === step.StepId &&
      this.ActivePlaybookStepIndex === event.StepIndex &&
      startTabActivatedEpoch === this.tabActivatedEpoch &&
      (expectedTabId === null || this.ActiveTabId === expectedTabId) &&
      startPolicyEpoch === this.policyChangeEpoch &&
      !this.isPerceptionSuppressed() &&
      SupportPermissionLadder.EvaluateVerb(stepVerb, this.SupportPermissionLevel, {
        EnterpriseCeiling: this.SupportPermissionCeiling,
        ApprovedByUser: true,
      }).Allowed;

    const previousExpectedPlaybookNavigation = this.expectedPlaybookNavigation;
    const expectedNavDestUrl = isNavigateStep
      ? this.normalizeUrlForNavigation((step.NavigateUrl ?? playbook.StartUrl ?? '').trim() || null)
      : null;
    if (isNavigateStep) {
      this.expectedPlaybookNavigation = {
        PlaybookId: playbook.Id,
        TabId: expectedTabId,
        DestinationUrl: expectedNavDestUrl,
      };
    }

    const intentionalNavGuard = isNavigateStep
      ? this.createIntentionalNavigationGuard({
          ExpectedDestinationUrl: (step.NavigateUrl ?? playbook.StartUrl ?? '').trim() || null,
          Verb: stepVerb,
          ApprovedByUser: true,
          ExtraIsValid: isPlaybookAndPolicyValid,
        })
      : null;
    const executionGuard: BrowserExecutionGuard = intentionalNavGuard
      ? intentionalNavGuard.Guard
      : this.createOriginatingTabAndPageGuard(isPlaybookAndPolicyValid);
    const isExecutionValid = (): boolean =>
      intentionalNavGuard ? intentionalNavGuard.IsNavigationCompletionValid() : !executionGuard.IsCancelled?.();

    try {
      let receipt: { Success: boolean; Error?: string } = {
        Success: false,
        Error: `Unsupported playbook step kind "${String(step.Kind)}".`,
      };

      if (step.Kind === 'WaitForUserAction') {
        const waitPolicyArgs = {
          actionKind: step.WaitForActionKind ?? 'click',
          selector: step.TargetSelector ?? null,
          urlPattern: step.ExpectedUrlPattern ?? null,
        };
        const policyDenial = await this.browserChannel.EvaluatePreActPolicy(
          'WaitForUserAction',
          waitPolicyArgs,
          'user'
        );
        if (!isExecutionValid()) {
          return;
        }
        if (policyDenial) {
          receipt = { Success: false, Error: policyDenial.Error };
        } else if (this.browserChannel.GetAdapter()) {
          const waitRes = await this.browserChannel.GetAdapter()!.WaitForUserAction({
            ActionKind: step.WaitForActionKind ?? 'click',
            Selector: step.TargetSelector,
            UrlPattern: step.ExpectedUrlPattern,
            ExecutionGuard: executionGuard,
          });
          if (!isExecutionValid() || waitRes.ErrorCode === 'operation_superseded') {
            return;
          }
          receipt = waitRes.Success
            ? { Success: true }
            : { Success: false, Error: waitRes.ErrorMessage ?? 'Manual step confirmation failed.' };
        } else {
          receipt = { Success: true };
        }
      } else {
        if (this.playbookRunner) {
          this.playbookRunner.RegisterPlaybook(playbook);
        }
        const executor = this.browserChannel.GetPlaybookExecutor();
        if (!executor) {
          receipt = {
            Success: false,
            Error: `Unsupported or unavailable guided playbook executor for "${step.Kind}" step "${step.Title}".`,
          };
        } else if (step.Kind === 'HighlightElement') {
          const policyDenial = await this.browserChannel.EvaluatePreActPolicy(
            'HighlightElement',
            {
              selector: step.TargetSelector ?? null,
              label: step.Instruction,
              stepBadge: `Step ${event.StepIndex + 1} of ${playbook.Steps.length}`,
              approvedByUser: true,
            },
            'user'
          );
          if (!isExecutionValid()) {
            return;
          }
          if (policyDenial) {
            receipt = { Success: false, Error: policyDenial.Error };
          } else {
            const outcome = await executor.ExecuteStepById(playbook.Id, step.StepId, {
              ExecutionGuard: executionGuard,
            });
            if (!isExecutionValid()) {
              return;
            }
            receipt = outcome.Success
              ? { Success: true }
              : { Success: false, Error: outcome.ErrorMessage ?? `Playbook step "${step.Title}" failed.` };
          }
        } else if (
          step.Kind === 'Navigate' ||
          step.Kind === 'ClickElement' ||
          step.Kind === 'FillInput' ||
          step.Kind === 'CopySecretToMJVault'
        ) {
          const verbRes = await this.browserChannel.ApplyVerb(
            'RunPlaybookStep',
            {
              playbookId: playbook.Id,
              stepId: step.StepId,
            },
            'user',
            undefined,
            () => !isExecutionValid(),
            executionGuard
          );
          if (!isExecutionValid() || verbRes.ErrorCode === 'operation_superseded') {
            return;
          }
          receipt = verbRes.Success
            ? { Success: true }
            : { Success: false, Error: verbRes.Error ?? `Playbook step "${step.Title}" failed.` };
        } else {
          receipt = {
            Success: false,
            Error: `Unsupported playbook step kind "${String(step.Kind)}".`,
          };
        }
      }

      if (!isExecutionValid()) {
        return;
      }
      if (!receipt.Success) {
        this.showToast(receipt.Error || 'Step blocked by permission policy.');
        this.cdr.markForCheck();
        return;
      }
      stepSucceeded = true;
      const hasMoreSteps = this.ActivePlaybookStepIndex < this.SelectedPlaybook.Steps.length - 1;
      if (hasMoreSteps) {
        this.ActivePlaybookStepIndex += 1;
      } else {
        if (this.expectedPlaybookNavigation?.PlaybookId === playbook.Id) {
          this.expectedPlaybookNavigation = null;
        }
        this.showToast(`Completed playbook "${this.SelectedPlaybook.Name}"!`);
      }
      if (isNavigateStep) {
        // Refresh the active tab snapshot / transition page identity to the navigated destination URL
        // so subsequent steps' execution guards bind ExpectedUrl to the destination without requiring
        // a manual rescan.
        await this.scanActiveTabInternal();
      }
      this.cdr.markForCheck();
    } finally {
      intentionalNavGuard?.Dispose();
      if (this.approvedPlaybookStepKey === approvalKey) {
        this.approvedPlaybookStepKey = null;
      }
      if (
        isNavigateStep &&
        !stepSucceeded &&
        this.expectedPlaybookNavigation?.PlaybookId === playbook.Id
      ) {
        const currentIdentityUrl = this.getCurrentPageIdentityUrl();
        const canRestorePrevious =
          previousExpectedPlaybookNavigation?.PlaybookId === playbook.Id &&
          previousExpectedPlaybookNavigation.DestinationUrl !== null &&
          currentIdentityUrl !== null &&
          this.matchesExpectedPlaybookDestination(
            previousExpectedPlaybookNavigation.DestinationUrl,
            currentIdentityUrl
          ) &&
          (previousExpectedPlaybookNavigation.TabId === null ||
            this.ActiveTabId === null ||
            previousExpectedPlaybookNavigation.TabId === this.ActiveTabId);
        this.expectedPlaybookNavigation = canRestorePrevious
          ? previousExpectedPlaybookNavigation
          : null;
      }
      if (executionSeq === this.playbookExecutionSeq && this.pendingPlaybookStepKey === stepKey) {
        this.pendingPlaybookStepKey = null;
      }
    }
  }

  public OnOpenMatchedRecordInExplorer(dossier: LivePageContextDossier): void {
    if (!dossier.MatchedRecordID || !dossier.MatchedEntityName) {
      return;
    }
    const url = this.buildExplorerRecordUrl(dossier.MatchedEntityName, dossier.MatchedRecordID);
    if (!url) {
      return;
    }
    const chromeApi = this.getChromeApi();
    if (chromeApi?.tabs) {
      void chromeApi.tabs.create({ url });
    } else if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener');
    }
  }

  public OnCaptureCandidateToMj(dossier: LivePageContextDossier): void {
    if (this.RunPrivacyMode === 'EphemeralPayload') {
      const fieldNames = dossier.FieldEntries.map((e) => e.Key).join(', ');
      this.sendPromptToAgent(
        `Create or enrich a ${dossier.TargetEntityName} record in ${this.PlatformDisplayName} for "${dossier.DisplayName}" using the ephemeral live page context fields (${fieldNames || 'active tab metadata'}) without persisting raw DOM text.`
      );
      return;
    }
    const summary = dossier.FieldEntries.map((e) => `${e.Key}: ${e.Value}`).join(', ');
    this.sendPromptToAgent(
      `Create or enrich a ${dossier.TargetEntityName} record in ${this.PlatformDisplayName} for "${dossier.DisplayName}" using these live page details: ${summary}`
    );
  }

  public OnAskAgentAboutPage(dossier: LivePageContextDossier): void {
    const safeUrl = this.sanitizeUrlForPrivacy(this.ActiveTabUrl) || this.ActiveHostLabel;
    if (this.RunPrivacyMode === 'EphemeralPayload') {
      this.sendPromptToAgent(
        `Summarize this page (${dossier.DisplayName} — ${safeUrl}) using ephemeral page context and check any related ${this.PlatformDisplayName} records.`
      );
      return;
    }
    this.sendPromptToAgent(
      `Summarize this page (${dossier.DisplayName} — ${safeUrl}) and check any related ${this.PlatformDisplayName} records.`
    );
  }

  private sendPromptToAgent(prompt: string): void {
    this.ActiveTab = 'chat';
    if (this.IsProviderReady) {
      this.IsNewConversation = !this.ActiveConversationId;
      this.PendingMessageConversationId = this.ActiveConversationId;
      this.PendingMessage = prompt;
    } else {
      this.AuthDrawerOpen = true;
      this.showToast(`Sign in to ${this.PlatformDisplayName} first to run ${this.BrandProfile.AssistantDisplayName}.`);
    }
    this.cdr.markForCheck();
  }

  // --- @memberjunction/ng-conversations Event Handlers ---

  public OnStartNewConversation(): void {
    this.setActiveConversationSelection(null, { forceInvalidate: true });
    this.PendingMessage = null;
    this.PendingAttachments = null;
    this.PendingMessageConversationId = null;
    this.cdr.markForCheck();
  }

  public OnConversationCreated(
    event: Parameters<ConversationChatAreaComponent['ConversationCreated']['emit']>[0]
  ): void {
    if (!event) {
      return;
    }
    this.PendingMessage = event.pendingMessage || null;
    this.PendingAttachments = event.pendingAttachments || null;
    this.PendingMessageConversationId = event.conversation.ID;
    this.ActiveConversation = event.conversation;
    this.ActiveConversationId = event.conversation.ID;
    this.ActiveConversationName = event.conversation.Name || null;
    this.SyncedLightweightMessages = [];
    this.IsNewConversation = false;
    this.conversationLoadSeq += 1;
    this.inFlightConversationLoad = null;
    this.loadedConversationKey = this.buildConversationLoadKey(
      this.sessionHydrationSeq,
      this.conversationLoadSeq,
      event.conversation.ID
    );
    this.cdr.markForCheck();
  }

  public OnConversationRenamed(event: { conversationId: string; name: string; description: string }): void {
    if (this.ActiveConversation && UUIDsEqual(this.ActiveConversation.ID, event.conversationId)) {
      this.ActiveConversationName = event.name;
      this.cdr.markForCheck();
    }
  }

  public OnPendingMessageConsumed(): void {
    this.PendingMessage = null;
    this.PendingAttachments = null;
    this.PendingMessageConversationId = null;
    this.cdr.markForCheck();
  }

  public OnOpenEntityRecordFromChat(event: { entityName: string; compositeKey: CompositeKey }): void {
    const recordId = event.compositeKey.ToCompactURLSegment();
    const url = this.buildExplorerRecordUrl(event.entityName, recordId);
    if (!url) {
      return;
    }
    const chromeApi = this.getChromeApi();
    if (chromeApi?.tabs) {
      void chromeApi.tabs.create({ url });
    }
  }

  // --- Internal Plumbing ---

  private rebuildSensitivePageGuard(): void {
    this.sensitivePageGuard = new SensitivePageGuard({
      ExtraBlockedDomains: this.BrandProfile.BlockedDomains ?? [],
    });
  }

  private hydrateBrandProfile(): void {
    const win = (typeof window !== 'undefined' ? window : undefined) as SidePanelWindowGlobals | undefined;
    if (win?.__MJ_EXTENSION_BRAND_PROFILE__) {
      this.BrandProfile = win.__MJ_EXTENSION_BRAND_PROFILE__;
    }
    this.rebuildSensitivePageGuard();
    this.HeaderLogoLoadFailed = false;
    this.ControlBackendMode = this.defaultControlBackendMode;
    this.resetDomainRequestedPreferences(this.resolveCurrentDomainHostname());
    this.RunPrivacyMode = this.BrandProfile.RunPrivacyMode || 'EphemeralPayload';
    this.browserChannel.SetRunPrivacyMode(this.RunPrivacyMode);
    if (this.BrandProfile.DefaultServerUrl) {
      this.ConnectedServerUrl = this.BrandProfile.DefaultServerUrl;
    }
    if (this.BrandProfile.DefaultPortalUrl) {
      this.ExplorerOrigin = this.BrandProfile.DefaultPortalUrl;
    }
    this.AuthProviderLabel = this.PortalDisplayName;
    if (typeof document !== 'undefined') {
      const hydrated = this.brandHydrator.HydrateFromBrandProfile(this.BrandProfile);
      this.brandHydrator.ApplyThemeToDocument(document, hydrated);
      document.title = this.BrandProfile.SidePanelHeaderTitle || this.BrandProfile.BrandName;
    }
  }

  private registerSidePanelSupervisorHostHook(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const win = window as unknown as SidePanelWindowGlobals;
    if (typeof win.__MJ_EXTENSION_PRE_ACT_SUPERVISOR_HOOK__ === 'function') {
      this.SetPreActSupervisorHook(win.__MJ_EXTENSION_PRE_ACT_SUPERVISOR_HOOK__);
    }
    win.__MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__ = (hook: PreActSupervisorHook | null): void => {
      this.SetPreActSupervisorHook(hook);
    };
  }

  private unregisterSidePanelSupervisorHostHook(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const win = window as unknown as SidePanelWindowGlobals;
    if (win.__MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__) {
      delete win.__MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__;
    }
  }

  private createServiceWorkerDebuggerTransport(): IChromeDebuggerTransport {
    const attachedTabs = new Set<number>();
    const sendRuntimeCdp = async <TResult>(
      type: 'MJ_EXT_CDP_ATTACH' | 'MJ_EXT_CDP_DETACH' | 'MJ_EXT_CDP_SEND_COMMAND',
      payload: Record<string, unknown>
    ): Promise<TResult> => {
      const chromeApi = this.getChromeApi();
      if (!chromeApi?.runtime?.sendMessage) {
        throw new Error('Extension runtime messaging is unavailable for CDP transport.');
      }
      const response = (await chromeApi.runtime.sendMessage<Record<string, unknown>>({
        Type: type,
        Payload: payload,
      })) as Record<string, unknown> | undefined;
      if (!response || response['Success'] === false) {
        const msg =
          typeof response?.['ErrorMessage'] === 'string'
            ? response['ErrorMessage']
            : typeof response?.['Error'] === 'string'
              ? response['Error']
              : `CDP service worker command "${type}" failed.`;
        throw new Error(msg);
      }
      return (response['Result'] ?? response) as TResult;
    };

    return {
      Attach: async (tabId: number): Promise<void> => {
        if (attachedTabs.has(tabId)) {
          return;
        }
        await sendRuntimeCdp('MJ_EXT_CDP_ATTACH', { TabId: tabId });
        attachedTabs.add(tabId);
      },
      Detach: async (tabId: number): Promise<void> => {
        if (!attachedTabs.has(tabId)) {
          return;
        }
        try {
          await sendRuntimeCdp('MJ_EXT_CDP_DETACH', { TabId: tabId });
        } finally {
          attachedTabs.delete(tabId);
        }
      },
      IsAttached: (tabId: number): boolean => attachedTabs.has(tabId),
      SendCommand: async <TResult = Record<string, unknown>>(
        tabId: number,
        method: string,
        params?: Record<string, unknown>
      ): Promise<TResult> => {
        return sendRuntimeCdp<TResult>('MJ_EXT_CDP_SEND_COMMAND', {
          TabId: tabId,
          Method: method,
          Params: params,
        });
      },
    };
  }

  private hasServiceWorkerCdpTransport(): boolean {
    const chromeApi = this.getChromeApi();
    return Boolean(chromeApi?.runtime?.sendMessage) && this.AllowDebuggerCDP;
  }

  private createContentScriptDomBridge(): IContentScriptDomBridge {
    return {
      GetPageState: async () => {
        const res = await this.sendToActiveTab<BrowserPageStateSnapshot>(
          'MJ_CS_GET_PAGE_STATE',
          this.buildGetPageStatePayload(this.ActiveTabUrl)
        );
        if (!res || !res.Url) {
          throw new Error('No active tab content script response for GetPageState.');
        }
        return this.sensitivePageGuard.SanitizePageSnapshot(res);
      },
      ClickElement: async (req) => {
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
        }>(
          'MJ_CS_CLICK_ELEMENT',
          { Index: req.Index, Selector: req.Selector },
          req.ExecutionGuard
        );
        return {
          Success: Boolean(res?.Success),
          ErrorCode: res?.ErrorCode,
          ErrorMessage: res?.ErrorMessage,
          Data: res?.Success ? { ClickedIndex: req.Index, Selector: req.Selector, Healed: false } : undefined,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      FillInput: async (req) => {
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
        }>(
          'MJ_CS_FILL_INPUT',
          {
            Selector: req.Selector,
            Index: req.Index,
            Value: req.Value,
            ClearFirst: req.ClearFirst,
            PressEnter: req.PressEnter,
          },
          req.ExecutionGuard
        );
        return {
          Success: Boolean(res?.Success),
          ErrorCode: res?.ErrorCode,
          ErrorMessage: res?.ErrorMessage,
          Data: res?.Success ? { FilledIndex: req.Index, Selector: req.Selector, Healed: false } : undefined,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      Scroll: async (req) => {
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
          Data?: { ScrollX?: number; ScrollY?: number };
        }>(
          'MJ_CS_SCROLL',
          { Direction: req.Direction, AmountPx: req.AmountPx, Selector: req.Selector },
          req.ExecutionGuard
        );
        return {
          Success: Boolean(res?.Success),
          ErrorCode: res?.ErrorCode,
          ErrorMessage: res?.ErrorMessage,
          Data: { ScrollX: res?.Data?.ScrollX ?? 0, ScrollY: res?.Data?.ScrollY ?? 0 },
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      HighlightElement: async (req) => {
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
          Data?: { HighlightId?: string };
        }>(
          'MJ_CS_HIGHLIGHT_ELEMENT',
          { Index: req.Index, Selector: req.Selector, StepBadge: req.StepBadge, Label: req.Label },
          req.ExecutionGuard
        );
        return {
          Success: Boolean(res?.Success),
          ErrorCode: res?.ErrorCode,
          ErrorMessage: res?.ErrorMessage,
          Data: res?.Success ? { HighlightId: res.Data?.HighlightId ?? 'active-spotlight' } : undefined,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      ClearHighlights: async (highlightId) => {
        await this.sendToActiveTab<{ Success?: boolean }>('MJ_CS_CLEAR_HIGHLIGHTS', {
          HighlightId: highlightId,
        });
        return {
          Success: true,
          Data: { ClearedCount: 1 },
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      WaitForUserAction: async () => ({
        Success: true,
        Data: { Completed: true, TriggeredBy: 'user' },
        BackendUsed: 'content-script',
        EscalatedToDebugger: false,
      }),
      ExtractSecretValue: async (selector: string): Promise<string | null> => {
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl && this.sensitivePageGuard.IsDomainBlocked(currentUrl)) {
          return null;
        }
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          SecretValue?: string | null;
        }>('MJ_CS_EXTRACT_SECRET_VALUE', { Selector: selector });
        return typeof res?.SecretValue === 'string' && res.SecretValue.trim().length > 0
          ? res.SecretValue.trim()
          : null;
      },
    };
  }

  private createVaultWriter(): IMJCredentialVaultWriter {
    return {
      WriteSecretToVault: async (params) => {
        if (!this.GraphQLProvider || !this.IsProviderReady) {
          return {
            Success: false,
            ErrorMessage: 'Sign in and connect to the workspace server before vaulting credentials.',
          };
        }
        try {
          const rv = new RunView(this.GraphQLProvider);
          const typeFilter = params.CredentialTypeName
            ? `Name='${EscapeSQLString(params.CredentialTypeName)}'`
            : '';
          const typeRes = await rv.RunView<MJCredentialTypeEntity>(
            {
              EntityName: 'MJ: Credential Types',
              ExtraFilter: typeFilter,
              MaxRows: 1,
              ResultType: 'entity_object',
            },
            this.CurrentUser ?? undefined
          );
          const credTypeId =
            typeRes.Success && typeRes.Results.length > 0 ? typeRes.Results[0].ID : '';
          if (!credTypeId) {
            return {
              Success: false,
              ErrorMessage: 'Unable to resolve Credential Type in workspace metadata.',
            };
          }
          const cred = await this.GraphQLProvider.GetEntityObject<MJCredentialEntity>(
            'MJ: Credentials',
            this.CurrentUser ?? undefined
          );
          cred.Name = params.CredentialName;
          cred.CredentialTypeID = credTypeId;
          cred.Values = JSON.stringify({
            [params.TargetFieldName]: params.PlaintextSecretValue,
          });
          cred.IsActive = true;
          const saved = await cred.Save();
          if (!saved) {
            return {
              Success: false,
              ErrorMessage: cred.LatestResult?.Message ?? 'Failed to save credential to vault.',
            };
          }
          return { Success: true, CredentialID: cred.ID };
        } catch (err) {
          return {
            Success: false,
            ErrorMessage: err instanceof Error ? err.message : String(err),
          };
        }
      },
    };
  }

  private configureBrowserChannelAdapter(): void {
    const domBridge = this.createContentScriptDomBridge();
    const resolveTabId = async (): Promise<number> => {
      if (this.ActiveTabId !== null) {
        return this.ActiveTabId;
      }
      const resolved = await this.resolveCurrentWindowActiveWebTabTarget();
      if (!resolved) {
        throw new Error('No active web tab available.');
      }
      this.ActiveTabId = resolved.TabId;
      return resolved.TabId;
    };
    const resolveTabMeta = async (tabId: number): Promise<{ Url: string; Title: string }> => {
      const chromeApi = this.getChromeApi();
      if (chromeApi?.tabs?.get) {
        const tab = await chromeApi.tabs.get(tabId);
        if (tab?.url) {
          return { Url: tab.url, Title: tab.title ?? '' };
        }
      }
      const target = await this.resolveCurrentWindowActiveWebTabTarget();
      return {
        Url: target?.TabUrl ?? this.getCurrentPageIdentityUrl() ?? '',
        Title: this.PageSnapshot?.Title ?? '',
      };
    };

    const mode1Adapter: IBrowserControlAdapter = {
      BackendMode: 'content-script',
      EnforcesLivePageSafetyOnDispatch: true,
      Navigate: async (url, executionGuard) => {
        if (!IsAllowedNavigationUrlScheme(url)) {
          return {
            Success: false,
            ErrorCode: 'disallowed_url_scheme',
            ErrorMessage: 'Navigate rejected: only http:// and https:// URLs are permitted.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (this.sensitivePageGuard.IsDomainBlocked(url)) {
          return {
            Success: false,
            ErrorCode: 'blocked_domain',
            ErrorMessage: 'Navigate rejected: destination domain is blocked by SensitivePageGuard.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (this.isDispatchGuardBlocked(null, executionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'Navigate was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const chromeApi = this.getChromeApi();
        if (!chromeApi?.tabs) {
          return { Success: false, ErrorMessage: 'No active tab available', BackendUsed: 'content-script', EscalatedToDebugger: false };
        }
        let targetTabId = this.ActiveTabId;
        let targetTabUrl: string | undefined;
        if (!targetTabId) {
          const resolved = await this.resolveCurrentWindowActiveWebTabTarget();
          targetTabId = resolved?.TabId ?? null;
          targetTabUrl = resolved?.TabUrl;
        } else if (typeof chromeApi.tabs.get === 'function') {
          const liveTab = await chromeApi.tabs.get(targetTabId);
          if (
            !liveTab ||
            liveTab.id !== targetTabId ||
            liveTab.active === false ||
            (this.activeWindowId !== null &&
              typeof liveTab.windowId === 'number' &&
              liveTab.windowId !== this.activeWindowId)
          ) {
            targetTabId = null;
          } else {
            targetTabUrl = liveTab.url;
          }
        }
        if (this.isDispatchGuardBlocked(targetTabId, executionGuard, targetTabUrl)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'Navigate was superseded or tab changed before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (targetTabId) {
          executionGuard?.OnNavigationDispatched?.(url);
          await chromeApi.tabs.update(targetTabId, { url });
          const completionCancelled = executionGuard?.IsCompletionCancelled
            ? executionGuard.IsCompletionCancelled()
            : executionGuard?.IsCancelled?.();
          if (completionCancelled) {
            return {
              Success: false,
              ErrorCode: 'operation_superseded',
              ErrorMessage: 'Navigate was superseded or cancelled before completion.',
              BackendUsed: 'content-script',
              EscalatedToDebugger: false,
            };
          }
          return { Success: true, Data: { Url: url }, BackendUsed: 'content-script', EscalatedToDebugger: false };
        }
        return { Success: false, ErrorMessage: 'No active tab available', BackendUsed: 'content-script', EscalatedToDebugger: false };
      },
      GetPageState: async (readOpts) => {
        const pageReadSeq = ++this.activePageReadSeq;
        if (this.isPerceptionSuppressed()) {
          this.pendingDossierResolutionForPageRead = false;
          return {
            Success: false,
            ErrorCode: this.SupportPermissionLevel === 'Disabled' ? 'support_permission_disabled' : 'exposure_restricted',
            ErrorMessage:
              this.SupportPermissionLevel === 'Disabled'
                ? 'Browser tab perception is suppressed while SupportPermissionLevel is Disabled.'
                : 'Browser tab perception is paused (Exposure: none).',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const outcome = await this.readActiveTabPageSnapshot(pageReadSeq, {
          channelReadSeq: readOpts?.ChannelReadSeq,
        });
        if (outcome.Status === 'ok') {
          const braidingRunningForCurrentSeq =
            this.activeInFlightBraidingScanSeq !== null &&
            this.activeInFlightBraidingScanSeq === this.activeScanSeq;
          const needsDossierResolution =
            this.pendingDossierResolutionForPageRead ||
            (!this.IsConnectingProvider &&
              Boolean(this.PageDossier?.LookupPending) &&
              !braidingRunningForCurrentSeq);
          if (needsDossierResolution) {
            void this.resolveDossierForSnapshot(outcome.Snapshot, ++this.activeScanSeq);
          } else {
            this.rebuildAgentAppContext();
            this.cdr.markForCheck();
          }
          return { Success: true, Data: outcome.Snapshot, BackendUsed: 'content-script', EscalatedToDebugger: false };
        }
        if (outcome.Status !== 'superseded') {
          this.pendingDossierResolutionForPageRead = false;
        }
        if (outcome.Status === 'blocked') {
          return {
            Success: false,
            ErrorCode: 'blocked_domain',
            ErrorMessage: 'Browser tab perception is blocked on this sensitive domain.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (outcome.Status === 'suppressed') {
          return {
            Success: false,
            ErrorCode: this.SupportPermissionLevel === 'Disabled' ? 'support_permission_disabled' : 'exposure_restricted',
            ErrorMessage: 'Browser tab perception was paused or restricted while reading page state.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (outcome.Status === 'superseded') {
          return {
            Success: false,
            ErrorCode: 'stale_page_state_read',
            ErrorMessage: 'Browser tab perception was superseded by a newer page-state read.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        return { Success: false, ErrorMessage: 'No active tab response', BackendUsed: 'content-script', EscalatedToDebugger: false };
      },
      ClickElement: async (req) => {
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl && this.sensitivePageGuard.IsDomainBlocked(currentUrl)) {
          return {
            Success: false,
            ErrorCode: 'domain_blocked',
            ErrorMessage: 'ClickElement rejected on blocked domain.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (this.isDispatchGuardBlocked(null, req.ExecutionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'ClickElement was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
        }>(
          'MJ_CS_CLICK_ELEMENT',
          {
            Index: req.Index,
            Selector: req.Selector,
          },
          req.ExecutionGuard
        );
        const blockedAfterDispatch = this.isDispatchGuardBlocked(this.ActiveTabId, req.ExecutionGuard);
        return {
          Success: !blockedAfterDispatch && Boolean(res?.Success),
          ErrorCode: blockedAfterDispatch ? 'operation_superseded' : res?.ErrorCode,
          ErrorMessage: blockedAfterDispatch
            ? 'ClickElement was superseded or cancelled before completion.'
            : res?.ErrorMessage,
          Data:
            !blockedAfterDispatch && res?.Success
              ? { ClickedIndex: req.Index, Selector: req.Selector, Healed: false }
              : undefined,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      FillInput: async (req) => {
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl && this.sensitivePageGuard.IsDomainBlocked(currentUrl)) {
          return {
            Success: false,
            ErrorCode: 'domain_blocked',
            ErrorMessage: 'FillInput rejected on blocked domain.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (this.isDispatchGuardBlocked(null, req.ExecutionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'FillInput was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
        }>(
          'MJ_CS_FILL_INPUT',
          {
            Selector: req.Selector,
            Index: req.Index,
            Value: req.Value,
            ClearFirst: req.ClearFirst,
            PressEnter: req.PressEnter,
          },
          req.ExecutionGuard
        );
        const blockedAfterDispatch = this.isDispatchGuardBlocked(this.ActiveTabId, req.ExecutionGuard);
        return {
          Success: !blockedAfterDispatch && Boolean(res?.Success),
          ErrorCode: blockedAfterDispatch ? 'operation_superseded' : res?.ErrorCode,
          ErrorMessage: blockedAfterDispatch
            ? 'FillInput was superseded or cancelled before completion.'
            : res?.ErrorMessage,
          Data:
            !blockedAfterDispatch && res?.Success
              ? { FilledIndex: req.Index, Selector: req.Selector, Healed: false }
              : undefined,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      Scroll: async (req) => {
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl && this.sensitivePageGuard.IsDomainBlocked(currentUrl)) {
          return {
            Success: false,
            ErrorCode: 'domain_blocked',
            ErrorMessage: 'Scroll rejected on blocked domain.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (this.isDispatchGuardBlocked(null, req.ExecutionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'Scroll was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
          Data?: { ScrollX?: number; ScrollY?: number };
        }>(
          'MJ_CS_SCROLL',
          {
            Direction: req.Direction,
            AmountPx: req.AmountPx,
            Selector: req.Selector,
          },
          req.ExecutionGuard
        );
        const blockedAfterDispatch = this.isDispatchGuardBlocked(this.ActiveTabId, req.ExecutionGuard);
        return {
          Success: !blockedAfterDispatch && Boolean(res?.Success),
          ErrorCode: blockedAfterDispatch ? 'operation_superseded' : res?.ErrorCode,
          ErrorMessage: blockedAfterDispatch
            ? 'Scroll was superseded or cancelled before completion.'
            : res?.ErrorMessage,
          Data: { ScrollX: res?.Data?.ScrollX ?? 0, ScrollY: res?.Data?.ScrollY ?? 0 },
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      HighlightElement: async (req) => {
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl && this.sensitivePageGuard.IsDomainBlocked(currentUrl)) {
          return {
            Success: false,
            ErrorCode: 'domain_blocked',
            ErrorMessage: 'HighlightElement rejected on blocked domain.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        if (this.isDispatchGuardBlocked(null, req.ExecutionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'HighlightElement was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const res = await this.sendToActiveTab<{
          Success?: boolean;
          ErrorCode?: string;
          ErrorMessage?: string;
          Data?: { HighlightId?: string };
        }>(
          'MJ_CS_HIGHLIGHT_ELEMENT',
          {
            Index: req.Index,
            Selector: req.Selector,
            StepBadge: req.StepBadge,
            Label: req.Label,
          },
          req.ExecutionGuard
        );
        const blockedAfterDispatch = this.isDispatchGuardBlocked(this.ActiveTabId, req.ExecutionGuard);
        return {
          Success: !blockedAfterDispatch && Boolean(res?.Success),
          ErrorCode: blockedAfterDispatch ? 'operation_superseded' : res?.ErrorCode,
          ErrorMessage: res?.ErrorMessage,
          Data:
            !blockedAfterDispatch && res?.Success
              ? { HighlightId: res.Data?.HighlightId ?? 'active-spotlight' }
              : undefined,
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      ClearHighlights: async (highlightId, executionGuard) => {
        if (this.isDispatchGuardBlocked(null, executionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'ClearHighlights was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        await this.sendToActiveTab<{ Success?: boolean }>(
          'MJ_CS_CLEAR_HIGHLIGHTS',
          { HighlightId: highlightId },
          executionGuard
        );
        if (this.isDispatchGuardBlocked(this.ActiveTabId, executionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'ClearHighlights was superseded or cancelled before dispatch.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        return { Success: true, Data: { ClearedCount: 1 }, BackendUsed: 'content-script', EscalatedToDebugger: false };
      },
      WaitForUserAction: async (req) => {
        if (this.isDispatchGuardBlocked(null, req.ExecutionGuard)) {
          return {
            Success: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: 'WaitForUserAction was superseded or cancelled.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        return {
          Success: true,
          Data: { Completed: true, TriggeredBy: 'user' },
          BackendUsed: 'content-script',
          EscalatedToDebugger: false,
        };
      },
      CaptureScreenshot: async () => {
        if (this.isPerceptionSuppressed()) {
          return {
            Success: false,
            ErrorCode: this.SupportPermissionLevel === 'Disabled' ? 'support_permission_disabled' : 'exposure_restricted',
            ErrorMessage: 'Screenshot capture is suppressed by current perception/support policy.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const chromeApi = this.getChromeApi();
        if (!chromeApi?.tabs?.captureVisibleTab) {
          return {
            Success: false,
            ErrorCode: 'screenshot_unavailable',
            ErrorMessage: 'chrome.tabs.captureVisibleTab is unavailable in this runtime.',
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (currentUrl && this.sensitivePageGuard.IsDomainBlocked(currentUrl)) {
          return {
            Success: false,
            ErrorCode: 'domain_blocked',
            ErrorMessage: `Screenshot capture on "${currentUrl}" is blocked by SensitivePageGuard policy.`,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
        try {
          const liveState = await this.sendToActiveTab<BrowserPageStateSnapshot>(
            'MJ_CS_GET_PAGE_STATE',
            this.buildGetPageStatePayload(currentUrl ?? undefined)
          );
          if (!liveState || !liveState.Url) {
            return {
              Success: false,
              ErrorCode: 'domain_blocked',
              ErrorMessage: 'Screenshot capture blocked: unable to verify active tab safety.',
              BackendUsed: 'content-script',
              EscalatedToDebugger: false,
            };
          }
          if (this.sensitivePageGuard.IsDomainBlocked(liveState.Url)) {
            return {
              Success: false,
              ErrorCode: 'domain_blocked',
              ErrorMessage: `Screenshot capture on "${liveState.Url}" is blocked by SensitivePageGuard policy.`,
              BackendUsed: 'content-script',
              EscalatedToDebugger: false,
            };
          }
          if (
            liveState.IsAuthOrMfaScreen ||
            this.sensitivePageGuard.DetectAuthOrMfaScreen({
              Url: liveState.Url,
              Title: liveState.Title,
              VisibleText: '',
              HasPasswordInput: false,
              HasOtpInput: false,
            })
          ) {
            return {
              Success: false,
              ErrorCode: 'auth_screen_paused',
              ErrorMessage: 'Screenshot capture is paused on login/MFA screens.',
              BackendUsed: 'content-script',
              EscalatedToDebugger: false,
            };
          }
          const dataUrl = await chromeApi.tabs.captureVisibleTab(
            this.activeWindowId ?? undefined,
            { format: 'jpeg', quality: 80 }
          );
          const cleaned =
            typeof dataUrl === 'string' && dataUrl.startsWith('data:') && dataUrl.includes(',')
              ? dataUrl.slice(dataUrl.indexOf(',') + 1)
              : dataUrl;
          if (!cleaned) {
            return {
              Success: false,
              ErrorCode: 'screenshot_empty',
              ErrorMessage: 'Active tab screenshot returned empty data.',
              BackendUsed: 'content-script',
              EscalatedToDebugger: false,
            };
          }
          return {
            Success: true,
            Data: { Base64Jpeg: cleaned },
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        } catch (err) {
          return {
            Success: false,
            ErrorCode: 'screenshot_failed',
            ErrorMessage: err instanceof Error ? err.message : String(err),
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
          };
        }
      },
      DetachDebugger: async () => {},
    };

    const debuggerAdapter = new ChromeDebuggerBrowserAdapter({
      DebuggerTransport: this.createServiceWorkerDebuggerTransport(),
      GetActiveTabId: resolveTabId,
      GetActiveTabMetadata: resolveTabMeta,
      DomBridge: domBridge,
      Guard: this.sensitivePageGuard,
    });

    const unifiedAdapter = new ExtensionBrowserAdapter({
      ContentScriptAdapter: mode1Adapter,
      DebuggerAdapter: debuggerAdapter,
      Cascade: this.cascade,
      GetCascadeInput: () => ({
        BrandDefaultBackend: this.defaultControlBackendMode,
        UserRuntimeOverride: this.ControlBackendMode,
        AgentAllowDebuggerCDP: this.AllowDebuggerCDP,
        RuntimeSupportsDebuggerCDP: this.hasServiceWorkerCdpTransport(),
        ManagedPolicy: this.ManagedPolicy,
        BrandDefaultExposure: this.defaultExposureMode,
        UserRequestedExposure: this.ExposureMode,
        BrandDefaultSupportPermission: this.defaultSupportPermissionLevel,
        UserRequestedSupportPermission: this.SupportPermissionLevel,
        BrandDefaultServerUrl: this.BrandProfile.DefaultServerUrl,
        RequestedServerUrl: this.ConnectedServerUrl,
      }),
    });

    this.activeBrowserAdapter = unifiedAdapter;
    this.secretVaultPipe = new ModelBlindSecretVaultPipe({
      DomBridge: domBridge,
      VaultWriter: this.createVaultWriter(),
      Guard: this.sensitivePageGuard,
      GetActiveTabId: resolveTabId,
      GetActiveTabMetadata: resolveTabMeta,
    });

    this.browserChannel.SetAdapter(unifiedAdapter);
    this.playbookRunner = new GuidedPlaybookRunner({
      Adapter: unifiedAdapter,
      SecretVaultPipe: this.secretVaultPipe,
      Playbooks: [],
      AutoApproveDomMutations: false,
      ConfirmationGate: async (playbook, step) =>
        this.approvedPlaybookStepKey === `${playbook.Id}:${step.StepId}`,
    });
    this.browserChannel.SetPlaybookExecutor(this.playbookRunner);
  }

  private createFailClosedManagedPolicy(): EnterpriseManagedPolicy {
    return {
      LockedSupportPermissionCeiling: 'Disabled',
      LockedExposureCeiling: 'none',
      AllowedServerUrls: [],
    };
  }

  private sanitizeManagedPolicy(rawItems: unknown): EnterpriseManagedPolicy | null {
    if (rawItems === null || rawItems === undefined) {
      return null;
    }
    if (!this.isPlainRecord(rawItems)) {
      return this.createFailClosedManagedPolicy();
    }
    if (Object.keys(rawItems).length === 0) {
      return null;
    }

    const sanitized: EnterpriseManagedPolicy = {};
    let hasMalformedField = false;

    if (
      Object.prototype.hasOwnProperty.call(rawItems, 'LockedServerUrl') &&
      rawItems['LockedServerUrl'] !== undefined &&
      rawItems['LockedServerUrl'] !== null
    ) {
      const val = rawItems['LockedServerUrl'];
      if (typeof val !== 'string' || !this.isValidHttpUrl(val)) {
        hasMalformedField = true;
      } else {
        sanitized.LockedServerUrl = val.trim();
      }
    }

    if (
      Object.prototype.hasOwnProperty.call(rawItems, 'AllowedServerUrls') &&
      rawItems['AllowedServerUrls'] !== undefined &&
      rawItems['AllowedServerUrls'] !== null
    ) {
      const val = rawItems['AllowedServerUrls'];
      if (!Array.isArray(val)) {
        hasMalformedField = true;
        sanitized.AllowedServerUrls = [];
      } else {
        const cleaned: string[] = [];
        for (const entry of val) {
          if (typeof entry !== 'string' || !this.isValidHttpUrl(entry)) {
            hasMalformedField = true;
          } else {
            cleaned.push(entry.trim());
          }
        }
        sanitized.AllowedServerUrls = hasMalformedField ? [] : cleaned;
      }
    }

    if (
      Object.prototype.hasOwnProperty.call(rawItems, 'TenantOrganizationID') &&
      rawItems['TenantOrganizationID'] !== undefined &&
      rawItems['TenantOrganizationID'] !== null
    ) {
      const val = rawItems['TenantOrganizationID'];
      if (typeof val !== 'string') {
        hasMalformedField = true;
      } else {
        const trimmed = val.trim();
        if (trimmed) {
          sanitized.TenantOrganizationID = trimmed;
        }
      }
    }

    if (
      Object.prototype.hasOwnProperty.call(rawItems, 'LockedSupportPermissionCeiling') &&
      rawItems['LockedSupportPermissionCeiling'] !== undefined &&
      rawItems['LockedSupportPermissionCeiling'] !== null
    ) {
      sanitized.LockedSupportPermissionCeiling = SupportPermissionLadder.NormalizeLevel(
        rawItems['LockedSupportPermissionCeiling'],
        'Disabled'
      );
    }

    if (
      Object.prototype.hasOwnProperty.call(rawItems, 'LockedExposureCeiling') &&
      rawItems['LockedExposureCeiling'] !== undefined &&
      rawItems['LockedExposureCeiling'] !== null
    ) {
      sanitized.LockedExposureCeiling = ControlModeCascade.NormalizeExposure(
        rawItems['LockedExposureCeiling'],
        'none'
      );
    }

    if (hasMalformedField) {
      return {
        ...sanitized,
        LockedSupportPermissionCeiling: 'Disabled',
        LockedExposureCeiling: 'none',
        ...(sanitized.LockedServerUrl ? {} : { AllowedServerUrls: [] }),
      };
    }

    return sanitized;
  }

  private async loadManagedPolicyFromChromeStorage(): Promise<boolean> {
    const loadSeq = ++this.managedPolicyLoadSeq;
    const chromeApi = this.getChromeApi();
    if (!chromeApi?.storage?.managed) {
      return true;
    }
    try {
      const policy = await new Promise<EnterpriseManagedPolicy | null>((resolve, reject) => {
        chromeApi.storage!.managed!.get(null, (items) => {
          if (chromeApi.runtime?.lastError?.message) {
            reject(new Error(chromeApi.runtime.lastError.message));
            return;
          }
          resolve(this.sanitizeManagedPolicy(items));
        });
      });
      if (loadSeq !== this.managedPolicyLoadSeq) {
        return false;
      }
      this.ManagedPolicy = policy;
      return true;
    } catch {
      if (loadSeq !== this.managedPolicyLoadSeq) {
        return false;
      }
      this.ManagedPolicy = this.createFailClosedManagedPolicy();
      return true;
    }
  }

  private exposureRank(exposure: RealtimeChannelExposure): number {
    switch (exposure) {
      case 'none':
        return 0;
      case 'state':
        return 1;
      case 'pixels':
        return 2;
    }
  }

  private resolveEffectiveSavedDomainPreferences(
    hostname: string,
    savedDomain: ReturnType<DomainPolicyPreferencesStore['GetDomainPolicy']>
  ): {
    ControlBackend: BrowserControlBackendMode | undefined;
    Exposure: RealtimeChannelExposure | undefined;
    SupportPermissionLevel: SupportPermissionLevel | undefined;
  } {
    let effectiveControlBackend = savedDomain?.ControlBackend;
    const pendingBackend = this.pendingDomainPreferences.ControlBackend;
    if (
      pendingBackend &&
      pendingBackend.Seq === this.domainPreferenceWriteSeqByField.ControlBackend &&
      pendingBackend.StartTabActivatedEpoch === this.tabActivatedEpoch &&
      pendingBackend.StartDomainHostname === hostname
    ) {
      effectiveControlBackend = pendingBackend.Value;
    }

    let effectiveExposure = savedDomain?.Exposure;
    const pendingExposure = this.pendingDomainPreferences.Exposure;
    if (
      pendingExposure &&
      pendingExposure.Seq === this.domainPreferenceWriteSeqByField.Exposure &&
      pendingExposure.StartTabActivatedEpoch === this.tabActivatedEpoch &&
      pendingExposure.StartDomainHostname === hostname
    ) {
      const baselineExposure = effectiveExposure ?? this.defaultExposureMode;
      if (this.exposureRank(pendingExposure.Value) <= this.exposureRank(baselineExposure)) {
        effectiveExposure = pendingExposure.Value;
      }
    }

    let effectiveSupport = savedDomain?.SupportPermissionLevel;
    const pendingSupport = this.pendingDomainPreferences.SupportPermissionLevel;
    if (
      pendingSupport &&
      pendingSupport.Seq === this.domainPreferenceWriteSeqByField.SupportPermissionLevel &&
      pendingSupport.StartTabActivatedEpoch === this.tabActivatedEpoch &&
      pendingSupport.StartDomainHostname === hostname
    ) {
      const baselineSupport = effectiveSupport ?? this.defaultSupportPermissionLevel;
      if (
        SupportPermissionLadder.RankOf(pendingSupport.Value) <=
        SupportPermissionLadder.RankOf(baselineSupport)
      ) {
        effectiveSupport = pendingSupport.Value;
      }
    }

    return {
      ControlBackend: effectiveControlBackend,
      Exposure: effectiveExposure,
      SupportPermissionLevel: effectiveSupport,
    };
  }

  private applyMdmPolicyPrecedence(options?: { invalidateInFlightScans?: boolean }): void {
    const hostname = this.resolveCurrentDomainHostname() || '';
    const normalizedHostKey = hostname || null;
    if (normalizedHostKey !== this.domainRequestedContextHostname) {
      this.resetDomainRequestedPreferences(normalizedHostKey);
    }
    const savedDomain = hostname
      ? DomainPolicyPreferencesStore.Instance.GetDomainPolicy(hostname, this.Provider, this.CurrentUser)
      : null;
    const effectiveSaved = hostname
      ? this.resolveEffectiveSavedDomainPreferences(hostname, savedDomain)
      : null;

    const resolution = this.cascade.Resolve({
      BrandDefaultBackend: this.defaultControlBackendMode,
      DomainRuleBackend: effectiveSaved?.ControlBackend,
      UserRuntimeOverride: effectiveSaved?.ControlBackend ?? this.requestedControlBackendMode ?? undefined,
      AgentAllowDebuggerCDP: this.BrandProfile.IncludeDebuggerPermission !== false,
      RuntimeSupportsDebuggerCDP: ControlModeCascade.DetectRuntimeDebuggerSupport(),
      ManagedPolicy: this.ManagedPolicy,
      BrandDefaultExposure: this.defaultExposureMode,
      UserRequestedExposure: effectiveSaved?.Exposure ?? this.requestedExposureMode ?? undefined,
      BrandDefaultSupportPermission: this.defaultSupportPermissionLevel,
      UserRequestedSupportPermission:
        effectiveSaved?.SupportPermissionLevel ?? this.requestedSupportPermissionLevel ?? undefined,
      BrandDefaultServerUrl: this.BrandProfile.DefaultServerUrl,
      RequestedServerUrl: this.ConnectedServerUrl,
    });

    const hadActiveAuthSession =
      this.IsSignedIn ||
      this.IsProviderReady ||
      this.IsConnectingProvider ||
      Boolean(this.ApiTokenInput);
    const serverInvalidatedByMdm = Boolean(this.ConnectedServerUrl) && !resolution.ServerUrlAllowed;

    this.ManagedPolicyActive = resolution.ManagedPolicyActive;
    this.IsServerUrlLocked = resolution.ServerUrlLockedByManagedPolicy;
    const nextSupportCeiling =
      this.ManagedPolicy?.LockedSupportPermissionCeiling !== undefined &&
      this.ManagedPolicy.LockedSupportPermissionCeiling !== null
        ? SupportPermissionLadder.NormalizeLevel(this.ManagedPolicy.LockedSupportPermissionCeiling, 'Disabled')
        : null;
    const nextExposureCeiling =
      this.ManagedPolicy?.LockedExposureCeiling !== undefined &&
      this.ManagedPolicy.LockedExposureCeiling !== null
        ? ControlModeCascade.NormalizeExposure(this.ManagedPolicy.LockedExposureCeiling, 'none')
        : null;
    if (
      nextSupportCeiling !== this.SupportPermissionCeiling ||
      nextExposureCeiling !== this.ExposureCeiling ||
      resolution.EffectiveExposure !== this.ExposureMode ||
      resolution.EffectiveSupportPermission !== this.SupportPermissionLevel
    ) {
      this.policyChangeEpoch += 1;
    }
    this.SupportPermissionCeiling = nextSupportCeiling;
    this.ExposureCeiling = nextExposureCeiling;
    this.AllowDebuggerCDP = resolution.DebuggerPermitted;
    this.ControlBackendMode = resolution.EffectiveMode;
    this.ExposureMode = resolution.EffectiveExposure;
    this.SupportPermissionLevel = resolution.EffectiveSupportPermission;

    if (resolution.EffectiveServerUrl) {
      this.ConnectedServerUrl = resolution.EffectiveServerUrl;
    } else if (!resolution.ServerUrlAllowed) {
      this.ConnectedServerUrl = '';
    }

    if (serverInvalidatedByMdm && hadActiveAuthSession) {
      this.lastSignedOutAuthToken = this.ApiTokenInput || null;
      this.clearLocalSessionState({ skipRescan: true });
      const chromeApi = this.getChromeApi();
      chromeApi?.storage?.local?.remove(['mj_ext_auth_session', 'mj_ext_handoff_session']);
      chromeApi?.storage?.session?.remove(['mj_ext_auth_session', 'mj_ext_handoff_session']);
      if (resolution.EffectiveServerUrl) {
        this.ConnectedServerUrl = resolution.EffectiveServerUrl;
      } else {
        this.ConnectedServerUrl = '';
      }
      this.showToast('Disconnected previous session because enterprise MDM server policy changed.');
    }

    const nextDiscoveryKey = this.getEffectiveServerDiscoveryKey();
    if (this.lastAppliedDiscoveryKey && this.lastAppliedDiscoveryKey !== nextDiscoveryKey) {
      this.authDiscoverySeq += 1;
      this.DiscoveredProviders = [];
    }
    this.lastAppliedDiscoveryKey = nextDiscoveryKey;

    this.browserChannel.SetManagedPolicy(this.ManagedPolicy);
    this.browserChannel.ApplyExposure({
      User: this.ExposureMode,
    });
    this.browserChannel.SetSupportPermissionPolicy({
      UserRequestedLevel: this.SupportPermissionLevel,
      OrgCeilingLevel: this.SupportPermissionCeiling,
    });
    if (this.isPerceptionSuppressed()) {
      if (options?.invalidateInFlightScans !== false) {
        this.invalidateInFlightScans();
      }
      this.invalidatePendingPlaybookExecutions();
      this.clearPagePerceptionState({
        keepDomainHostname: true,
        preserveCurrentScanSeq: options?.invalidateInFlightScans === false,
      });
    }
    this.rebuildAgentAppContext();
    this.cdr.markForCheck();
  }

  private async persistDomainPreferences(
    update: {
      ControlBackend?: BrowserControlBackendMode;
      Exposure?: RealtimeChannelExposure;
      SupportPermissionLevel?: SupportPermissionLevel;
    },
    previousRequested?: {
      ControlBackend?: BrowserControlBackendMode | null;
      Exposure?: RealtimeChannelExposure | null;
      SupportPermissionLevel?: SupportPermissionLevel | null;
    }
  ): Promise<boolean> {
    const fieldTokens: {
      Exposure?: number;
      ControlBackend?: number;
      SupportPermissionLevel?: number;
    } = {};
    const startTabActivatedEpoch = this.tabActivatedEpoch;
    const startActiveTabId = this.ActiveTabId;
    const startDomainHostname = this.activeDomainHostname;

    if (update.Exposure !== undefined) {
      fieldTokens.Exposure = ++this.domainPreferenceWriteSeqByField.Exposure;
      this.pendingDomainPreferences.Exposure = {
        Seq: fieldTokens.Exposure,
        Value: update.Exposure,
        StartTabActivatedEpoch: startTabActivatedEpoch,
        StartActiveTabId: startActiveTabId,
        StartDomainHostname: startDomainHostname,
      };
    }
    if (update.ControlBackend !== undefined) {
      fieldTokens.ControlBackend = ++this.domainPreferenceWriteSeqByField.ControlBackend;
      this.pendingDomainPreferences.ControlBackend = {
        Seq: fieldTokens.ControlBackend,
        Value: update.ControlBackend,
        StartTabActivatedEpoch: startTabActivatedEpoch,
        StartActiveTabId: startActiveTabId,
        StartDomainHostname: startDomainHostname,
      };
    }
    if (update.SupportPermissionLevel !== undefined) {
      fieldTokens.SupportPermissionLevel = ++this.domainPreferenceWriteSeqByField.SupportPermissionLevel;
      this.pendingDomainPreferences.SupportPermissionLevel = {
        Seq: fieldTokens.SupportPermissionLevel,
        Value: update.SupportPermissionLevel,
        StartTabActivatedEpoch: startTabActivatedEpoch,
        StartActiveTabId: startActiveTabId,
        StartDomainHostname: startDomainHostname,
      };
    }

    try {
      const target = await this.resolveCurrentWindowActiveWebTabTarget();
      const resolvedHostname = target ? this.extractHostnameSafe(target.TabUrl) : null;
      if (startTabActivatedEpoch !== this.tabActivatedEpoch || !target || !resolvedHostname) {
        if (
          (!target || !resolvedHostname) &&
          startTabActivatedEpoch === this.tabActivatedEpoch &&
          this.activeDomainHostname === startDomainHostname
        ) {
          if (
            previousRequested?.Exposure !== undefined &&
            fieldTokens.Exposure === this.domainPreferenceWriteSeqByField.Exposure
          ) {
            this.requestedExposureMode = previousRequested.Exposure;
          }
          if (
            previousRequested?.ControlBackend !== undefined &&
            fieldTokens.ControlBackend === this.domainPreferenceWriteSeqByField.ControlBackend
          ) {
            this.requestedControlBackendMode = previousRequested.ControlBackend;
          }
          if (
            previousRequested?.SupportPermissionLevel !== undefined &&
            fieldTokens.SupportPermissionLevel === this.domainPreferenceWriteSeqByField.SupportPermissionLevel
          ) {
            this.requestedSupportPermissionLevel = previousRequested.SupportPermissionLevel;
          }
          if (
            fieldTokens.Exposure !== undefined &&
            this.pendingDomainPreferences.Exposure?.Seq === fieldTokens.Exposure
          ) {
            delete this.pendingDomainPreferences.Exposure;
          }
          if (
            fieldTokens.ControlBackend !== undefined &&
            this.pendingDomainPreferences.ControlBackend?.Seq === fieldTokens.ControlBackend
          ) {
            delete this.pendingDomainPreferences.ControlBackend;
          }
          if (
            fieldTokens.SupportPermissionLevel !== undefined &&
            this.pendingDomainPreferences.SupportPermissionLevel?.Seq === fieldTokens.SupportPermissionLevel
          ) {
            delete this.pendingDomainPreferences.SupportPermissionLevel;
          }
          if (this.resolveCurrentDomainHostname()) {
            this.applyMdmPolicyPrecedence({ invalidateInFlightScans: false });
          }
        }
        return false;
      }
      if (
        (this.ActiveTabId !== null &&
          this.ActiveTabId !== startActiveTabId &&
          this.ActiveTabId !== target.TabId) ||
        (this.activeDomainHostname !== null &&
          this.activeDomainHostname !== startDomainHostname &&
          this.activeDomainHostname !== resolvedHostname)
      ) {
        return false;
      }

      const filteredUpdate: {
        ControlBackend?: BrowserControlBackendMode;
        Exposure?: RealtimeChannelExposure;
        SupportPermissionLevel?: SupportPermissionLevel;
      } = {};
      if (
        update.Exposure !== undefined &&
        fieldTokens.Exposure === this.domainPreferenceWriteSeqByField.Exposure
      ) {
        filteredUpdate.Exposure = update.Exposure;
      }
      if (
        update.ControlBackend !== undefined &&
        fieldTokens.ControlBackend === this.domainPreferenceWriteSeqByField.ControlBackend
      ) {
        filteredUpdate.ControlBackend = update.ControlBackend;
      }
      if (
        update.SupportPermissionLevel !== undefined &&
        fieldTokens.SupportPermissionLevel === this.domainPreferenceWriteSeqByField.SupportPermissionLevel
      ) {
        filteredUpdate.SupportPermissionLevel = update.SupportPermissionLevel;
      }

      if (
        filteredUpdate.Exposure === undefined &&
        filteredUpdate.ControlBackend === undefined &&
        filteredUpdate.SupportPermissionLevel === undefined
      ) {
        return false;
      }

      DomainPolicyPreferencesStore.Instance.SetDomainPolicy(
        resolvedHostname,
        filteredUpdate,
        this.Provider,
        this.CurrentUser
      );
      if (
        fieldTokens.Exposure !== undefined &&
        this.pendingDomainPreferences.Exposure?.Seq === fieldTokens.Exposure
      ) {
        delete this.pendingDomainPreferences.Exposure;
      }
      if (
        fieldTokens.ControlBackend !== undefined &&
        this.pendingDomainPreferences.ControlBackend?.Seq === fieldTokens.ControlBackend
      ) {
        delete this.pendingDomainPreferences.ControlBackend;
      }
      if (
        fieldTokens.SupportPermissionLevel !== undefined &&
        this.pendingDomainPreferences.SupportPermissionLevel?.Seq === fieldTokens.SupportPermissionLevel
      ) {
        delete this.pendingDomainPreferences.SupportPermissionLevel;
      }
      if (this.resolveCurrentDomainHostname() === resolvedHostname) {
        this.applyMdmPolicyPrecedence({
          invalidateInFlightScans:
            filteredUpdate.Exposure === 'none' || filteredUpdate.SupportPermissionLevel === 'Disabled',
        });
      }
      return true;
    } finally {
      if (
        fieldTokens.Exposure !== undefined &&
        this.pendingDomainPreferences.Exposure?.Seq === fieldTokens.Exposure
      ) {
        delete this.pendingDomainPreferences.Exposure;
      }
      if (
        fieldTokens.ControlBackend !== undefined &&
        this.pendingDomainPreferences.ControlBackend?.Seq === fieldTokens.ControlBackend
      ) {
        delete this.pendingDomainPreferences.ControlBackend;
      }
      if (
        fieldTokens.SupportPermissionLevel !== undefined &&
        this.pendingDomainPreferences.SupportPermissionLevel?.Seq === fieldTokens.SupportPermissionLevel
      ) {
        delete this.pendingDomainPreferences.SupportPermissionLevel;
      }
    }
  }

  /**
   * Assembles the canonical `AppContextSnapshot` (via `BuildAppContextSnapshot` from `@memberjunction/ai-core-plus`)
   * consumed by `BaseAgent.buildAppContextSection` + `BaseAgent.resolveClientToolsForRun` on text runs
   * AND streamed live to `RealtimeSessionService` (`ClientContextChannel` + `ContextTool`) on voice runs.
   * Also refreshes contextual quick actions and metadata-configured playbooks for the active tab.
   */
  private rebuildAgentAppContext(): void {
    this.refreshContextualQuickActionsAndPlaybooks();

    let resolvedEntityId: string | null = null;
    if (this.IsProviderReady && this.PageDossier?.MatchedInMJ && this.PageDossier.MatchedEntityName) {
      try {
        const md = this.ProviderToUse;
        const foundEntity =
          typeof md.EntityByName === 'function'
            ? md.EntityByName(this.PageDossier.MatchedEntityName)
            : undefined;
        resolvedEntityId = foundEntity?.ID ?? null;
      } catch {
        resolvedEntityId = null;
      }
    }
    this.MatchedEntityId = resolvedEntityId;

    const perceptionSuppressed = this.isPerceptionSuppressed();
    const snap = perceptionSuppressed ? null : this.PageSnapshot;
    const dossier = perceptionSuppressed ? null : this.PageDossier;
    const platformKeyToken = this.PlatformDisplayName.replace(/[^A-Za-z0-9]/g, '') || 'Workspace';
    const matchedRecordContextKey = `Matched${platformKeyToken}Record`;
    const isEphemeralPrivacy = this.RunPrivacyMode === 'EphemeralPayload';
    const sanitizedSnapUrl = snap?.Url ? this.sanitizeUrlForPrivacy(snap.Url) : '';
    const sanitizedActiveUrl = this.sanitizeUrlForPrivacy(this.ActiveTabUrl);

    const matchConfidence = dossier?.MatchedInMJ ? (dossier.MatchConfidence ?? 'identity') : undefined;
    const unmatchedLookupStatus:
      | 'pending'
      | 'error'
      | 'ambiguous'
      | 'inconclusive'
      | 'not-found'
      | undefined =
      dossier && !dossier.MatchedInMJ
        ? dossier.LookupPending
          ? 'pending'
          : dossier.LookupError
            ? 'error'
            : (dossier.AmbiguousMatchCount ?? 0) > 1
              ? 'ambiguous'
              : dossier.LookupTruncated
                ? 'inconclusive'
                : 'not-found'
        : undefined;
    const permittedDynamicInstructions = this.dynamicAgentPromptInstructions
      .filter((entry) =>
        this.isFacetOwnershipPermittedByConnectedAppsAndPolicy({
          SourceApp: entry.SourceApp,
          ApplicationName: entry.ApplicationName,
          HasExplicitSourceApp: entry.HasExplicitSourceApp,
        })
      )
      .map((entry) => entry.Instruction);
    const extraWriteGuardInstructions: string[] = [];
    if (!perceptionSuppressed && matchConfidence === 'name-only') {
      extraWriteGuardInstructions.push(
        `IMPORTANT: The record in ${matchedRecordContextKey} was matched by display name only (MatchConfidence: "name-only"), not a unique identifier. Confirm with the user that this is the right record before updating, linking, or writing any data.`
      );
    } else if (!perceptionSuppressed && unmatchedLookupStatus === 'pending') {
      extraWriteGuardInstructions.push(
        `IMPORTANT: Lookup for ${matchedRecordContextKey} is still in progress (LookupStatus: "pending"). Do NOT treat this as a missing record and do NOT create a new record automatically — wait for lookup completion or search and confirm with the user before writing any data.`
      );
    } else if (!perceptionSuppressed && unmatchedLookupStatus === 'ambiguous') {
      extraWriteGuardInstructions.push(
        `IMPORTANT: Lookup for ${matchedRecordContextKey} found ${dossier?.AmbiguousMatchCount} matching records (LookupStatus: "ambiguous"). Do NOT treat this as a missing record and do NOT create a duplicate record automatically — search and confirm with the user which existing record matches before creating, updating, or linking any data.`
      );
    } else if (!perceptionSuppressed && unmatchedLookupStatus === 'inconclusive') {
      extraWriteGuardInstructions.push(
        `IMPORTANT: Lookup for ${matchedRecordContextKey} was truncated before all candidates could be verified (LookupStatus: "inconclusive"). Do NOT treat this as a missing record and do NOT create a duplicate record automatically — search and confirm with the user before creating or updating any data.`
      );
    } else if (!perceptionSuppressed && unmatchedLookupStatus === 'error') {
      extraWriteGuardInstructions.push(
        `IMPORTANT: Lookup for ${matchedRecordContextKey} failed (LookupStatus: "error"). Do NOT treat this as a missing record and do NOT create a new record automatically — search or verify permissions and confirm with the user before writing any data.`
      );
    }
    const effectiveDynamicInstructions =
      extraWriteGuardInstructions.length > 0
        ? [...permittedDynamicInstructions, ...extraWriteGuardInstructions]
        : permittedDynamicInstructions;

    const basePromptInstructions = RenderSidePanelBasePromptInstructions(
      {
        PerceptionSuppressed: perceptionSuppressed,
        AssistantDisplayName: this.BrandProfile.AssistantDisplayName,
        BrandName: this.BrandProfile.BrandName,
        MatchedRecordContextKey: matchedRecordContextKey,
        DisabledByPolicy: this.SupportPermissionLevel === 'Disabled' || this.SupportPermissionCeiling === 'Disabled',
        DynamicInstructions: effectiveDynamicInstructions,
      },
      this.instructionTemplateOverrides
    );

    const additionalContext: Record<string, unknown> = {
      Surface: 'BrowserExtensionSidePanel',
      ExposureMode: this.ExposureMode,
      BrowserControlMode: this.ControlBackendMode,
      SupportPermissionLevel: this.SupportPermissionLevel,
      RunPrivacyMode: this.RunPrivacyMode,
      EphemeralPayloadOnly: isEphemeralPrivacy,
      TenantOrganizationID: this.ManagedPolicy?.TenantOrganizationID ?? null,
      SpecialAgentInstructions: basePromptInstructions,
    };

    if (snap) {
      additionalContext['ActiveBrowserTab'] = {
        Url: sanitizedSnapUrl,
        Title: snap.Title,
        Hostname: snap.Hostname,
        IsAuthOrMfaScreen: snap.IsAuthOrMfaScreen,
        GroundedElementCount: snap.InteractiveElements?.length ?? 0,
        MetaDescription: snap.OpenGraph?.['description'] || snap.MetaTags?.['description'] || null,
      };
      additionalContext['VisiblePageExcerpt'] = snap.IsAuthOrMfaScreen
        ? ''
        : (snap.VisibleTextExcerpt || '').slice(0, 2500);
      additionalContext['TopGroundedElements'] = (snap.InteractiveElements ?? []).slice(0, 20).map((el) => ({
        Index: el.Index,
        Role: el.Role,
        Name: (el.Name || el.Value || '').slice(0, 80),
        Selector: el.Selector,
        Disabled: Boolean(el.Disabled),
      }));
    }

    if (dossier) {
      const visibleFacets = dossier.Facets.filter((f) => this.isFacetEnabledByConnectedApps(f));
      additionalContext['ExtractedPageSignals'] = dossier.Fields;
      if (dossier.MatchedInMJ) {
        additionalContext[matchedRecordContextKey] = {
          MatchedInMJ: true,
          EntityName: dossier.MatchedEntityName,
          RecordID: dossier.MatchedRecordID,
          DisplayName: dossier.DisplayName,
          MatchConfidence: matchConfidence ?? 'identity',
          ...(matchConfidence === 'name-only'
            ? {
                RequiresConfirmationBeforeWrite: true,
                ConfirmationGuidance:
                  'Matched by display name only. Confirm with the user that this is the right record before writing or linking.',
              }
            : {}),
          RelatedFacets: visibleFacets.map((f) => ({
            App: f.App,
            Header: f.Header,
            Badge: f.Badge,
            ...(f.ErrorMessage ? { Unavailable: true, ErrorMessage: f.ErrorMessage } : {}),
            Items: f.Items.slice(0, 5).map((item) => ({
              RecordID: item.RecordID,
              Title: item.Title,
              Subtitle: item.Subtitle,
            })),
          })),
        };
      } else if (unmatchedLookupStatus === 'pending') {
        additionalContext[matchedRecordContextKey] = {
          MatchedInMJ: false,
          LookupStatus: 'pending',
          CandidateTargetEntity: dossier.TargetEntityName,
          DisplayName: dossier.DisplayName,
          RequiresConfirmationBeforeWrite: true,
          ConfirmationGuidance:
            'Record lookup is still in progress and has not yet checked whether this record already exists. Wait for lookup to finish or search and confirm with the user before creating or updating any record.',
        };
      } else if (unmatchedLookupStatus === 'error') {
        additionalContext[matchedRecordContextKey] = {
          MatchedInMJ: false,
          LookupStatus: 'error',
          CandidateTargetEntity: dossier.TargetEntityName,
          DisplayName: dossier.DisplayName,
          RequiresConfirmationBeforeWrite: true,
          ConfirmationGuidance:
            'Record lookup failed and could not confirm whether this record already exists. Search and confirm with the user before creating or updating any record.',
        };
      } else if (unmatchedLookupStatus === 'ambiguous') {
        additionalContext[matchedRecordContextKey] = {
          MatchedInMJ: false,
          LookupStatus: 'ambiguous',
          CandidateCount: dossier.AmbiguousMatchCount,
          CandidateTargetEntity: dossier.TargetEntityName,
          DisplayName: dossier.DisplayName,
          RequiresConfirmationBeforeWrite: true,
          ConfirmationGuidance:
            `Multiple matching records (${dossier.AmbiguousMatchCount}) were found. Search and confirm with the user which existing record matches before creating, updating, or linking.`,
        };
      } else if (unmatchedLookupStatus === 'inconclusive') {
        additionalContext[matchedRecordContextKey] = {
          MatchedInMJ: false,
          LookupStatus: 'inconclusive',
          CandidateTargetEntity: dossier.TargetEntityName,
          DisplayName: dossier.DisplayName,
          RequiresConfirmationBeforeWrite: true,
          ConfirmationGuidance:
            'Lookup results were truncated before all matches could be checked. Search and confirm with the user before creating or updating any record.',
        };
      } else {
        additionalContext[matchedRecordContextKey] = {
          MatchedInMJ: false,
          CandidateTargetEntity: dossier.TargetEntityName,
          DisplayName: dossier.DisplayName,
          ProposedFields: dossier.Fields,
        };
      }
    }

    const visibleEntities: string[] = [];
    if (dossier?.MatchedEntityName) {
      visibleEntities.push(dossier.MatchedEntityName);
    } else if (dossier?.TargetEntityName) {
      visibleEntities.push(dossier.TargetEntityName);
    }

    this.AgentAppContext = BuildAppContextSnapshot({
      App: {
        Name: this.BrandProfile.BrandName,
        Description:
          `${this.BrandProfile.BrandName} Side Panel running alongside the user's live web browser tab with grounded DOM perception, Coach-Mark Spotlights, and multi-app ${this.PlatformDisplayName} context braiding.`,
      },
      ActiveNavItem: {
        Name:
          perceptionSuppressed
            ? this.SupportPermissionLevel === 'Disabled' || this.SupportPermissionCeiling === 'Disabled'
              ? 'Support Permission Disabled'
              : 'Page Context Paused'
            : dossier
              ? `${dossier.DisplayName} (${this.ActiveHostLabel})`
              : this.ActiveHostLabel,
        Description:
          perceptionSuppressed
            ? this.SupportPermissionLevel === 'Disabled' || this.SupportPermissionCeiling === 'Disabled'
              ? 'Support permission is Disabled; browser perception is suppressed.'
              : 'User paused browser tab perception (Exposure: none).'
            : snap?.Title
              ? `${snap.Title} — ${sanitizedSnapUrl}`
              : sanitizedActiveUrl || 'Browser Extension Side Panel',
        ResourceType: 'Active Browser Tab',
      },
      OtherNavItems: [
        { Name: 'Context', Description: `360° ${this.PlatformDisplayName} entity resolution and Open App facets for active tab` },
        { Name: this.AgentTabLabel, Description: 'AI Agent chat, artifacts, and realtime voice' },
        { Name: 'Actions', Description: 'Live grounded DOM elements and metadata-driven playbooks' },
      ],
      NavigableApps: this.installedAppNames.map((Name) => ({ Name })),
      User: {
        Name: this.CurrentUser?.Name || this.SignedInUserDisplay || '',
        Roles: this.CurrentUser?.UserRoles?.map((r) => r.Role) ?? [],
      },
      View: {
        VisibleEntities: visibleEntities,
        Selection:
          dossier?.MatchedInMJ && dossier.MatchedRecordID && dossier.MatchedEntityName
            ? { EntityName: dossier.MatchedEntityName, RecordIDs: [dossier.MatchedRecordID] }
            : null,
        FreeText:
          perceptionSuppressed
            ? this.SupportPermissionLevel === 'Disabled' || this.SupportPermissionCeiling === 'Disabled'
              ? 'Browser tab perception is disabled by Support Permission policy.'
              : 'Browser tab perception is paused by the user.'
            : sanitizedSnapUrl
              ? `Active browser tab: "${snap?.Title || this.ActiveHostLabel}" (${sanitizedSnapUrl}) with ${this.GroundedElementCount} grounded interactive elements.`
              : 'No http/https browser tab currently focused.',
      },
      AdditionalContext: additionalContext,
      Capabilities: {
        Tools: perceptionSuppressed ? [] : BROWSER_EXTENSION_TOOL_MANIFEST,
      },
    });

    this.realtimeSession.UpdateAppContext(this.AgentAppContext);
  }

  private refreshContextualQuickActionsAndPlaybooks(): void {
    if (this.isPerceptionSuppressed()) {
      this.hasTemporarySnapshotInvalidation = false;
      this.expectedPlaybookNavigation = null;
      this.invalidatePendingPlaybookExecutions();
      this.ContextualQuickActions = [];
      this.ActiveProviderQuickActions = [];
      this.AvailablePlaybooks = [];
      this.SelectedPlaybook = null;
      this.ActivePlaybookStepIndex = 0;
      return;
    }
    if (!this.PageSnapshot && !this.ActiveTabUrl) {
      this.ContextualQuickActions = [];
      this.ActiveProviderQuickActions = [];
      if (this.hasTemporarySnapshotInvalidation) {
        return;
      }
      const hasChromeTabsApi = Boolean(this.getChromeApi()?.tabs);
      if (
        !hasChromeTabsApi &&
        this.allConfiguredPlaybooks.length === 0 &&
        this.IsConnectedAppEnabled('mj-coach-marks')
      ) {
        const providerPlaybooks = this.collectEnabledProviderPlaybooks('');
        this.applyResolvedAvailablePlaybooks(providerPlaybooks);
      } else {
        this.AvailablePlaybooks = [];
        this.SelectedPlaybook = null;
        this.ActivePlaybookStepIndex = 0;
      }
      return;
    }

    const snapshotForActions = this.PageSnapshot ?? this.buildFallbackPageSnapshot();
    this.ActiveProviderQuickActions = BrowserContextEngine.Instance.GetQuickActionsForContext(
      snapshotForActions,
      this.buildMatchFromCurrentDossier()
    );
    const actions: ContextualQuickActionItem[] = [];
    const pageLabel = this.PageDossier?.DisplayName || this.ActiveHostLabel;
    const safeTabUrl = this.sanitizeUrlForPrivacy(this.ActiveTabUrl);
    const urlContext = safeTabUrl ? ` (${safeTabUrl})` : '';

    actions.push({
      Id: 'summarize-page',
      Label: 'Summarize This Page',
      IconClass: 'fa-solid fa-wand-magic-sparkles',
      Kind: 'agent-prompt',
      Prompt: `Summarize the active page "${pageLabel}"${urlContext}, highlighting the key facts and any relevant ${this.PlatformDisplayName} context.`,
    });

    actions.push({
      Id: 'extract-action-items',
      Label: 'Extract Key Signals & Next Steps',
      IconClass: 'fa-solid fa-list-check',
      Kind: 'agent-prompt',
      Prompt: `Extract the structured facts, key entities, and recommended action items from "${pageLabel}"${urlContext}.`,
    });

    if (this.PageDossier?.MatchedInMJ && this.PageDossier.MatchedRecordID) {
      actions.push({
        Id: 'mj-360-briefing',
        Label: `360° Briefing: ${this.PageDossier.DisplayName}`,
        IconClass: 'fa-solid fa-layer-group',
        Kind: 'agent-prompt',
        Prompt: `Prepare a 360° ${this.PlatformDisplayName} briefing for "${this.PageDossier.DisplayName}" (${this.PageDossier.MatchedEntityName} ID: ${this.PageDossier.MatchedRecordID}), combining live page signals with ${this.PlatformDisplayName} records.`,
      });
      actions.push({
        Id: 'open-matched-in-explorer',
        Label: `Open Record in ${this.PortalDisplayName}`,
        IconClass: 'fa-solid fa-arrow-up-right-from-square',
        Kind: 'open-in-explorer',
      });
    } else if (this.CanCreateFromPage && this.PageDossier) {
      const capturePrompt =
        this.RunPrivacyMode === 'EphemeralPayload'
          ? `Create or enrich a ${this.PageDossier.TargetEntityName} record in ${this.PlatformDisplayName} for "${this.PageDossier.DisplayName}" using the ephemeral live page context fields (${this.PageDossier.FieldEntries.map((e) => e.Key).join(', ') || 'active tab metadata'}) without persisting raw DOM text.`
          : `Create or enrich a ${this.PageDossier.TargetEntityName} record in ${this.PlatformDisplayName} for "${this.PageDossier.DisplayName}" using these live page details: ${this.PageDossier.FieldEntries.map((e) => `${e.Key}: ${e.Value}`).join(', ')}`;
      actions.push({
        Id: 'capture-candidate-to-mj',
        Label: `Create ${this.PageDossier.TargetEntityName} in ${this.PlatformDisplayName}`,
        IconClass: 'fa-solid fa-plus',
        Kind: 'agent-prompt',
        Prompt: capturePrompt,
      });
    }

    // Append any metadata-configured QuickActions from matching Open App EntityFacets
    if (this.PageDossier) {
      const anchor = this.PageDossier.MatchedEntityName || this.PageDossier.TargetEntityName;
      for (const facet of this.dynamicEntityFacets) {
        if (!this.isDynamicEntityFacetPermittedByConnectedAppsAndPolicy(facet)) {
          continue;
        }
        const parent = facet.AnchorEntityName || facet.ParentEntityName || '';
        const parentMatches =
          parent === anchor ||
          parent === this.PageDossier.TargetEntityName ||
          (Boolean(parent) && anchor.toLowerCase().endsWith(`: ${parent.toLowerCase()}`));
        if (parentMatches && Array.isArray(facet.QuickActions)) {
          facet.QuickActions.forEach((qa, qaIdx) => {
            if (!qa.Label || !qa.Target) {
              return;
            }
            const interpolated = qa.Target.replace(
              /\{\{?AnchorRecordID\}?\}/g,
              () => this.PageDossier?.MatchedRecordID || ''
            )
              .replace(/\{\{?DisplayName\}?\}/g, () => this.PageDossier?.DisplayName || '')
              .replace(/\{\{?Url\}?\}/g, () => safeTabUrl || '');
            actions.push({
              Id: `facet-qa-${facet.Title || 'app'}-${qaIdx}`,
              Label: qa.Label,
              IconClass: qa.IconClass || 'fa-solid fa-bolt',
              Kind: qa.Kind === 'open-in-explorer' ? 'open-in-explorer' : 'agent-prompt',
              Prompt: interpolated,
            });
          });
        }
      }
    }

    this.ContextualQuickActions = actions;

    if (!this.IsConnectedAppEnabled('mj-coach-marks')) {
      if (this.SelectedPlaybook !== null) {
        this.invalidatePendingPlaybookExecutions();
      }
      this.expectedPlaybookNavigation = null;
      this.AvailablePlaybooks = [];
      this.SelectedPlaybook = null;
      this.ActivePlaybookStepIndex = 0;
      return;
    }

    // Filter metadata-configured playbooks by Connected Apps ownership/policy and URL patterns;
    // otherwise use active provider playbooks
    const activeUrlLower = (this.ActiveTabUrl || '').toLowerCase();
    const matchingPlaybooks: BrowserPlaybookDefinition[] =
      this.allConfiguredPlaybooks.length > 0
        ? this.allConfiguredPlaybooks.filter((pb) => {
            if (
              !this.isFacetOwnershipPermittedByConnectedAppsAndPolicy({
                SourceApp: pb.SourceApp,
                ApplicationName: pb.ApplicationName,
                HasExplicitSourceApp: pb.HasExplicitSourceApp,
              })
            ) {
              return false;
            }
            if (Array.isArray(pb.UrlPatterns) && pb.UrlPatterns.length > 0) {
              return pb.UrlPatterns.some((pat) => {
                const clean = pat.replace(/\*/g, '').trim().toLowerCase();
                return !clean || activeUrlLower.includes(clean);
              });
            }
            return true;
          })
        : this.collectEnabledProviderPlaybooks(this.ActiveTabUrl);

    const preserveAcrossExpectedNav =
      this.SelectedPlaybook !== null &&
      !matchingPlaybooks.some((p) => p.Id === this.SelectedPlaybook?.Id) &&
      this.isExpectedPlaybookNavigation(this.ActiveTabId, this.ActiveTabUrl);
    const effectivePlaybooks = preserveAcrossExpectedNav
      ? [this.SelectedPlaybook!, ...matchingPlaybooks]
      : matchingPlaybooks;

    this.applyResolvedAvailablePlaybooks(effectivePlaybooks);
    this.syncWorkspacePlaybookQuickAction(effectivePlaybooks);
  }

  private syncWorkspacePlaybookQuickAction(effectivePlaybooks: BrowserPlaybookDefinition[]): void {
    if (this.allConfiguredPlaybooks.length === 0 || effectivePlaybooks.length === 0) {
      return;
    }
    const currentUrl = (this.PageSnapshot?.Url || this.ActiveTabUrl || '').trim();
    if (!currentUrl) {
      return;
    }
    const matchedPlaybook = effectivePlaybooks.find((pb) =>
      this.doesWorkspacePlaybookSpecificallyMatchUrl(pb as DynamicPlaybookEntry, currentUrl)
    );
    if (!matchedPlaybook) {
      return;
    }
    const actionKey = `${ExtensionSidePanelRootComponent.LAUNCH_PLAYBOOK_ACTION_PREFIX}${matchedPlaybook.Id}`;
    if (this.ActiveProviderQuickActions.some((action) => action.ActionKey === actionKey)) {
      return;
    }
    this.ActiveProviderQuickActions = [
      ...this.ActiveProviderQuickActions,
      {
        ActionKey: actionKey,
        ProviderKey: 'coach-mark-playbooks',
        Label: 'Start Guide',
        Icon: 'fa-solid fa-compass',
        Tone: 'Secondary',
        Execute: async (execCtx: ExtensionActionExecutionContext) => {
          await execCtx.LaunchPlaybook(matchedPlaybook.Id, 0);
        },
      },
    ];
  }

  private doesWorkspacePlaybookSpecificallyMatchUrl(
    playbook: DynamicPlaybookEntry,
    url: string
  ): boolean {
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
    if (
      playbook.Steps.some(
        (step) => Boolean(step.ExpectedUrlPattern) && MatchWildcardPattern(step.ExpectedUrlPattern!, url)
      )
    ) {
      return true;
    }
    if (Array.isArray(playbook.UrlPatterns) && playbook.UrlPatterns.length > 0) {
      let hostAndPathLower = '';
      try {
        const parsed = new URL(url);
        hostAndPathLower = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
      } catch {
        hostAndPathLower = url.toLowerCase();
      }
      return playbook.UrlPatterns.some((pat) => {
        const trimmed = pat.trim();
        const clean = trimmed
          .replace(/\*/g, '')
          .replace(/^https?:\/\//i, '')
          .replace(/^:\/\//, '')
          .replace(/^\/+|\/+$/g, '')
          .trim()
          .toLowerCase();
        if (!clean) {
          return false;
        }
        if (trimmed.includes('://')) {
          return MatchWildcardPattern(trimmed, url);
        }
        return MatchWildcardPattern(`*://${trimmed}*`, url) || hostAndPathLower.includes(clean);
      });
    }
    return false;
  }

  private collectEnabledProviderPlaybooks(url: string): BrowserPlaybookDefinition[] {
    if (!this.IsConnectedAppEnabled('mj-coach-marks')) {
      return [];
    }
    const activeProviders =
      this.ConnectedApps.length > 0
        ? BrowserContextEngine.Instance.GetActiveContextProviders()
        : [this.coachMarkPlaybookProvider];
    const playbooks: BrowserPlaybookDefinition[] = [];
    const seenIds = new Set<string>();
    for (const provider of activeProviders) {
      try {
        const contributed =
          provider instanceof CoachMarkPlaybookProvider
            ? provider.GetPlaybooksForUrl(url)
            : provider.GetPlaybooks();
        for (const pb of contributed) {
          if (!seenIds.has(pb.Id)) {
            seenIds.add(pb.Id);
            playbooks.push(pb);
          }
        }
      } catch (err: unknown) {
        console.warn(
          `[ExtensionSidePanel] Provider "${provider.ProviderKey}" failed in GetPlaybooks:`,
          err
        );
      }
    }
    return playbooks;
  }

  private applyResolvedAvailablePlaybooks(effectivePlaybooks: BrowserPlaybookDefinition[]): void {
    this.AvailablePlaybooks = effectivePlaybooks;
    if (effectivePlaybooks.length === 0) {
      if (this.SelectedPlaybook !== null) {
        this.invalidatePendingPlaybookExecutions();
      }
      this.expectedPlaybookNavigation = null;
      this.SelectedPlaybook = null;
      this.ActivePlaybookStepIndex = 0;
    } else if (!this.SelectedPlaybook || !effectivePlaybooks.some((p) => p.Id === this.SelectedPlaybook?.Id)) {
      this.expectedPlaybookNavigation = null;
      this.invalidatePendingPlaybookExecutions();
      this.SelectedPlaybook = effectivePlaybooks[0];
      this.ActivePlaybookStepIndex = 0;
    }
  }

  /**
   * Routes `MJ_EXT_FORWARD_TO_ACTIVE_TAB` CustomEvents emitted by
   * `ConversationsRuntimeBootstrap` (`GetActiveTabPageState`, `HighlightElementOnPage`,
   * `ClearPageHighlights`, `ClickElementOnPage`, `FillInputOnPage`) directly to the
   * active tab's content script (`frameId: 0`) in-process!
   */
  private wireInProcessBrowserToolBridge(): void {
    if (typeof document === 'undefined') {
      return;
    }
    this.boundForwardListener = (ev: Event): void => {
      const customEv = ev as CustomEvent<{
        RequestId?: string;
        Type?: string;
        Payload?: {
          CommandType?: string;
          CommandPayload?: Record<string, string | number | boolean | undefined>;
        };
      }>;
      const detail = customEv.detail;
      if (!detail || detail.Type !== 'MJ_EXT_FORWARD_TO_ACTIVE_TAB' || !detail.RequestId) {
        return;
      }
      const reqId = detail.RequestId;
      if (this.isPerceptionSuppressed()) {
        document.dispatchEvent(
          new CustomEvent('mj-ext-response', {
            detail: {
              RequestId: reqId,
              Result: {
                Success: false,
                ErrorCode:
                  this.SupportPermissionLevel === 'Disabled'
                    ? 'support_permission_disabled'
                    : 'exposure_restricted',
                ErrorMessage:
                  this.SupportPermissionLevel === 'Disabled'
                    ? 'Browser tab perception is disabled (SupportPermissionLevel: Disabled).'
                    : 'Browser tab perception is paused by the user (Exposure: none).',
              },
            },
          })
        );
        return;
      }
      const commandType = detail.Payload?.CommandType || 'MJ_CS_GET_PAGE_STATE';
      const commandPayload = detail.Payload?.CommandPayload ?? {};
      const commandVerbMap: Readonly<Record<string, string>> = {
        MJ_CS_GET_PAGE_STATE: 'GetPageContext',
        MJ_CS_HIGHLIGHT_ELEMENT: 'HighlightElement',
        MJ_CS_CLEAR_HIGHLIGHTS: 'ClearHighlights',
        MJ_CS_CLICK_ELEMENT: 'ClickElement',
        MJ_CS_FILL_INPUT: 'FillInput',
        MJ_CS_NAVIGATE: 'Navigate',
      };
      const isScrollCommand = commandType === 'MJ_CS_SCROLL';
      const mappedVerb = commandVerbMap[commandType];
      if (!mappedVerb && !isScrollCommand) {
        document.dispatchEvent(
          new CustomEvent('mj-ext-response', {
            detail: {
              RequestId: reqId,
              Result: {
                Success: false,
                ErrorCode: 'disallowed_tool_command',
                ErrorMessage: `Unsupported or disallowed browser tool command "${commandType}".`,
              },
            },
          })
        );
        return;
      }

      const isReadOnlyCommand = mappedVerb === 'GetPageContext';
      const preCheckVerb = mappedVerb ?? 'Scroll';
      const preCheckDecision = SupportPermissionLadder.EvaluateVerb(
        preCheckVerb,
        this.SupportPermissionLevel,
        { EnterpriseCeiling: this.SupportPermissionCeiling }
      );
      if (!preCheckDecision.Allowed) {
        document.dispatchEvent(
          new CustomEvent('mj-ext-response', {
            detail: {
              RequestId: reqId,
              Result: {
                Success: false,
                ErrorCode: preCheckDecision.ErrorCode ?? 'support_permission_mutating_blocked',
                ErrorMessage: preCheckDecision.Reason,
              },
            },
          })
        );
        return;
      }

      const isDomMutationCommand =
        mappedVerb === 'ClickElement' ||
        mappedVerb === 'FillInput' ||
        isScrollCommand;
      const hasValidSnapshot =
        !this.hasTemporarySnapshotInvalidation &&
        Boolean(this.getCurrentPageIdentityUrl()) &&
        this.ActiveTabId !== null;
      const hasScannedPageState =
        this.PageSnapshot !== null || this.browserChannel.GetLastPageState() !== null;
      if (!isReadOnlyCommand && (!hasValidSnapshot || (isDomMutationCommand && !hasScannedPageState))) {
        document.dispatchEvent(
          new CustomEvent('mj-ext-response', {
            detail: {
              RequestId: reqId,
              Result: {
                Success: false,
                ErrorCode: 'snapshot_unavailable',
                ErrorMessage:
                  'A valid scanned page snapshot is required before executing browser actions.',
              },
            },
          })
        );
        return;
      }

      const intentionalNavGuard =
        mappedVerb === 'Navigate'
          ? this.createIntentionalNavigationGuard({
              ExpectedDestinationUrl:
                typeof commandPayload['Url'] === 'string' ? commandPayload['Url'].trim() : null,
              Verb: 'Navigate',
            })
          : null;
      const executionGuard = intentionalNavGuard
        ? intentionalNavGuard.Guard
        : this.createOriginatingTabAndPageGuard(undefined, {
            requireValidSnapshot: !isReadOnlyCommand,
          });
      const dispatchResponse = (resultPayload: Record<string, unknown>): void => {
        document.dispatchEvent(
          new CustomEvent('mj-ext-response', {
            detail: {
              RequestId: reqId,
              Result: resultPayload,
            },
          })
        );
      };
      void (async () => {
        try {
          if (executionGuard.IsCancelled?.()) {
            dispatchResponse({
              Success: false,
              ErrorCode: 'operation_superseded',
              ErrorMessage: 'Tool command was superseded or cancelled before evaluation.',
            });
            return;
          }
          if (mappedVerb) {
            const ladderDecision = SupportPermissionLadder.EvaluateVerb(
              mappedVerb,
              this.SupportPermissionLevel,
              { EnterpriseCeiling: this.SupportPermissionCeiling }
            );
            if (!ladderDecision.Allowed) {
              dispatchResponse({
                Success: false,
                ErrorCode: ladderDecision.ErrorCode ?? 'support_permission_mutating_blocked',
                ErrorMessage: ladderDecision.Reason,
              });
              return;
            }
            const verbArgs: Record<string, string | number | boolean | null> = {
              selector: typeof commandPayload['Selector'] === 'string' ? commandPayload['Selector'] : null,
              index: typeof commandPayload['Index'] === 'number' ? commandPayload['Index'] : null,
              label: typeof commandPayload['Label'] === 'string' ? commandPayload['Label'] : null,
              stepBadge: typeof commandPayload['StepBadge'] === 'string' ? commandPayload['StepBadge'] : null,
              value: typeof commandPayload['Value'] === 'string' ? commandPayload['Value'] : null,
              url: typeof commandPayload['Url'] === 'string' ? commandPayload['Url'] : null,
              pressEnter: commandPayload['PressEnter'] === true,
              clearFirst: typeof commandPayload['ClearFirst'] === 'boolean' ? commandPayload['ClearFirst'] : null,
            };
            const verbResult = await this.browserChannel.ApplyVerb(
              mappedVerb,
              verbArgs,
              'agent',
              undefined,
              () => Boolean(executionGuard.IsCancelled?.()),
              executionGuard
            );
            if (
              (intentionalNavGuard
                ? !intentionalNavGuard.IsNavigationCompletionValid()
                : executionGuard.IsCancelled?.()) ||
              verbResult.ErrorCode === 'operation_superseded'
            ) {
              dispatchResponse({
                Success: false,
                ErrorCode: 'operation_superseded',
                ErrorMessage: verbResult.Error || 'Operation superseded before completion.',
              });
              return;
            }
            if (verbResult.Success && mappedVerb === 'GetPageContext') {
              const rawState = this.browserChannel.GetLastPageState() ?? this.PageSnapshot;
              if (rawState) {
                const blockedDomain = this.sensitivePageGuard.IsDomainBlocked(rawState.Url);
                if (blockedDomain) {
                  dispatchResponse({
                    Success: false,
                    ErrorCode: 'blocked_domain',
                    IsDomainBlocked: true,
                    VisibleTextExcerpt: '',
                    ErrorMessage: 'Active page domain is blocked by SensitivePageGuard.',
                  });
                  return;
                }
                const safeState: BrowserPageStateSnapshot = {
                  ...rawState,
                  VisibleTextExcerpt: rawState.IsAuthOrMfaScreen ? '' : rawState.VisibleTextExcerpt,
                };
                dispatchResponse(safeState as unknown as Record<string, unknown>);
                return;
              }
              dispatchResponse(
                (verbResult.Result as Record<string, unknown> | undefined) ?? { Success: true }
              );
              return;
            }
            dispatchResponse(
              verbResult.Success
                ? ((verbResult.Result as Record<string, unknown> | undefined) ?? { Success: true })
                : { Success: false, ErrorCode: verbResult.ErrorCode, ErrorMessage: verbResult.Error }
            );
            return;
          }
          // Explicitly allowlisted MJ_CS_SCROLL path
          const policyArgs: Record<string, string | number | boolean | null> = {
            selector: typeof commandPayload['Selector'] === 'string' ? commandPayload['Selector'] : null,
            index: typeof commandPayload['Index'] === 'number' ? commandPayload['Index'] : null,
            url: typeof commandPayload['Url'] === 'string' ? commandPayload['Url'] : null,
          };
          const policyDenial = await this.browserChannel.EvaluatePreActPolicy('Scroll', policyArgs, 'agent');
          if (policyDenial) {
            dispatchResponse({
              Success: false,
              ErrorCode: policyDenial.ErrorCode ?? 'support_permission_mutating_blocked',
              ErrorMessage: policyDenial.Error,
            });
            return;
          }
          if (executionGuard.IsCancelled?.()) {
            dispatchResponse({
              Success: false,
              ErrorCode: 'operation_superseded',
              ErrorMessage: 'Tool command was superseded during supervision.',
            });
            return;
          }
          const rawDir = typeof commandPayload['Direction'] === 'string' ? commandPayload['Direction'].toLowerCase() : 'down';
          const direction: 'up' | 'down' | 'left' | 'right' =
            rawDir === 'up' || rawDir === 'left' || rawDir === 'right' ? rawDir : 'down';
          const scrollResult = this.activeBrowserAdapter
            ? await this.activeBrowserAdapter.Scroll({
                Direction: direction,
                AmountPx: typeof commandPayload['AmountPx'] === 'number' ? commandPayload['AmountPx'] : undefined,
                Selector: typeof commandPayload['Selector'] === 'string' ? commandPayload['Selector'] : undefined,
                ExecutionGuard: executionGuard,
              })
            : null;
          const finalResult = executionGuard.IsCancelled?.()
            ? {
                Success: false,
                ErrorCode: 'operation_superseded',
                ErrorMessage: 'Tool command was superseded before completion.',
              }
            : scrollResult
              ? {
                  Success: scrollResult.Success,
                  ErrorCode: scrollResult.ErrorCode,
                  ErrorMessage: scrollResult.ErrorMessage,
                  Data: scrollResult.Data,
                  BackendUsed: scrollResult.BackendUsed,
                }
              : { Success: false, ErrorMessage: 'No active tab content script response' };
          dispatchResponse(finalResult);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          dispatchResponse({
            Success: false,
            ErrorCode: 'tool_execution_error',
            ErrorMessage: `Browser tool execution failed closed: ${msg}`,
          });
        } finally {
          intentionalNavGuard?.Dispose();
        }
      })();
    };
    document.addEventListener('mj-ext-command', this.boundForwardListener);
  }

  private wireChromeExtensionListeners(): void {
    const chromeApi = this.getChromeApi();
    if (!chromeApi) {
      return;
    }
    chromeApi.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName === 'managed') {
        const prevSuppressed = this.isPerceptionSuppressed();
        void this.loadManagedPolicyFromChromeStorage().then((applied) => {
          if (!applied) {
            return;
          }
          this.applyMdmPolicyPrecedence();
          if (prevSuppressed && !this.isPerceptionSuppressed()) {
            void this.ScanActiveTab();
          }
        });
      } else if (areaName === 'local' || areaName === 'session') {
        const hasAuthChange = Boolean(
          changes && Object.prototype.hasOwnProperty.call(changes, 'mj_ext_auth_session')
        );
        const hasHandoffChange = Boolean(
          changes && Object.prototype.hasOwnProperty.call(changes, 'mj_ext_handoff_session')
        );
        const authChange = changes?.['mj_ext_auth_session'];
        const handoffChange = changes?.['mj_ext_handoff_session'];
        const authRemoved =
          hasAuthChange &&
          (authChange?.newValue === undefined || authChange?.newValue === null) &&
          authChange?.oldValue !== undefined;
        const handoffRemoved =
          hasHandoffChange &&
          (handoffChange?.newValue === undefined || handoffChange?.newValue === null) &&
          handoffChange?.oldValue !== undefined;
        const oldAuthToken = (authChange?.oldValue as PersistedAuthSession | undefined)?.IdToken;
        const isSelfExpiredAuthCleanup =
          authRemoved &&
          !handoffRemoved &&
          typeof oldAuthToken === 'string' &&
          this.suppressedExpiredAuthToken === oldAuthToken;
        const oldHandoff = handoffChange?.oldValue as PersistedHandoffSession | undefined;
        const oldHandoffGen =
          typeof oldHandoff?.HandoffGeneration === 'number' &&
          Number.isFinite(oldHandoff.HandoffGeneration)
            ? oldHandoff.HandoffGeneration
            : null;
        const isRollbackCleanup =
          !authRemoved &&
          handoffRemoved &&
          ((oldHandoffGen !== null && this.rolledBackHandoffGenerations.has(oldHandoffGen)) ||
            (oldHandoff?.AuthoritativeEventChannel === 'MJ_EXT_HANDOFF_COMMITTED' &&
              oldHandoffGen !== null &&
              oldHandoffGen > this.lastCommittedHandoffGeneration));
        const isStaleAuthRemoval =
          authRemoved &&
          typeof oldAuthToken === 'string' &&
          ((Boolean(this.ApiTokenInput) && oldAuthToken !== this.ApiTokenInput) ||
            (this.lastSignedOutAuthToken === oldAuthToken && !this.IsSignedIn));
        const isStaleHandoffRemoval =
          handoffRemoved &&
          ((oldHandoffGen !== null &&
            this.lastCommittedHandoffGeneration > 0 &&
            oldHandoffGen < this.lastCommittedHandoffGeneration) ||
            (typeof oldHandoff?.IdToken === 'string' &&
              Boolean(this.ApiTokenInput) &&
              oldHandoff.IdToken !== this.ApiTokenInput) ||
            (this.IsSignedIn &&
              oldHandoffGen !== null &&
              this.manualAuthSessionSeq > this.lastHandoffManualAuthSeq &&
              oldHandoffGen <= this.lastCommittedHandoffGeneration &&
              !authRemoved));
        const effectiveAuthRemoved = authRemoved && !isSelfExpiredAuthCleanup && !isStaleAuthRemoval;
        const effectiveHandoffRemoved = handoffRemoved && !isRollbackCleanup && !isStaleHandoffRemoval;
        if (isSelfExpiredAuthCleanup) {
          this.suppressedExpiredAuthToken = null;
        } else if (isRollbackCleanup) {
          if (oldHandoffGen !== null) {
            this.rolledBackHandoffGenerations.delete(oldHandoffGen);
          }
        } else if (effectiveAuthRemoved || effectiveHandoffRemoved) {
          this.clearLocalSessionState();
          return;
        }
        const nextHandoff = handoffChange?.newValue as PersistedHandoffSession | undefined;
        if (
          nextHandoff &&
          nextHandoff.Committed !== false &&
          nextHandoff.AuthoritativeEventChannel !== 'MJ_EXT_HANDOFF_COMMITTED' &&
          this.acceptHandoffIfGenerationCurrent(nextHandoff, { source: 'storage' })
        ) {
          void this.applyHandoffSessionPayload(nextHandoff);
        }
      }
    });
    chromeApi.tabs?.onActivated?.addListener((activeInfo) => {
      if (
        this.activeWindowId !== null &&
        typeof activeInfo?.windowId === 'number' &&
        activeInfo.windowId !== this.activeWindowId
      ) {
        return;
      }
      if (typeof activeInfo?.windowId === 'number' && this.activeWindowId === null) {
        this.activeWindowId = activeInfo.windowId;
      }
      this.tabActivatedEpoch += 1;
      this.PendingInboxCaptureTarget = null;
      void this.ScanActiveTab();
    });
    chromeApi.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
      const candidateUrl = changeInfo.url || tab.url;
      if (candidateUrl && this.pendingOAuthFlow) {
        const expectedWinId = this.pendingOAuthFlow.windowId;
        if (
          expectedWinId === null ||
          (typeof tab.windowId === 'number' && tab.windowId === expectedWinId)
        ) {
          void this.handleOAuthRedirectUrl(
            candidateUrl,
            typeof tab.windowId === 'number' ? tab.windowId : null
          );
        }
      }
      if (
        this.activeWindowId !== null &&
        typeof tab.windowId === 'number' &&
        tab.windowId !== this.activeWindowId
      ) {
        return;
      }
      const isActiveTargetTab =
        this.ActiveTabId !== null ? tabId === this.ActiveTabId && tab.active !== false : Boolean(tab.active);
      if (!isActiveTargetTab) {
        return;
      }
      const currentUrl = this.getCurrentPageIdentityUrl();
      const nextUrl = this.normalizeUrlForNavigation(candidateUrl);
      if (
        changeInfo.status === 'loading' ||
        Boolean(changeInfo.url) ||
        (changeInfo.status === 'complete' && Boolean(currentUrl && nextUrl && currentUrl !== nextUrl))
      ) {
        this.pageNavigationEpoch += 1;
        this.PendingInboxCaptureTarget = null;
        this.notifyActiveTabNavigation(tabId, nextUrl);
      }
      if (changeInfo.status === 'complete' && tab.active !== false) {
        void this.ScanActiveTab();
      }
    });
    chromeApi.runtime?.onMessage?.addListener((message, _sender, _sendResponse) => {
      if (message?.Type === 'MJ_EXT_ACTIVE_TAB_UPDATED') {
        if (
          this.activeWindowId !== null &&
          typeof message.WindowId === 'number' &&
          message.WindowId !== this.activeWindowId
        ) {
          return;
        }
        const msgTabId = typeof message.TabId === 'number' ? message.TabId : null;
        const msgUrl = this.normalizeUrlForNavigation(
          typeof message.Url === 'string' ? message.Url : undefined
        );
        if (message.Reason === 'activated') {
          if (this.ActiveTabId === null || msgTabId === null || msgTabId !== this.ActiveTabId) {
            this.tabActivatedEpoch += 1;
          }
          this.PendingInboxCaptureTarget = null;
          void this.ScanActiveTab();
          return;
        }
        if (message.Active === false) {
          return;
        }
        if (this.ActiveTabId !== null && msgTabId !== null && msgTabId !== this.ActiveTabId) {
          return;
        }
        const currentUrl = this.getCurrentPageIdentityUrl();
        if (
          message.Status === 'loading' ||
          (msgUrl !== null && currentUrl !== null && msgUrl !== currentUrl)
        ) {
          this.pageNavigationEpoch += 1;
          this.PendingInboxCaptureTarget = null;
          this.notifyActiveTabNavigation(msgTabId, msgUrl);
        }
        void this.ScanActiveTab();
        return;
      }
      if (message?.Type === 'MJ_EXT_SIGN_OUT') {
        this.clearLocalSessionState();
        return;
      }
      if (message?.Type === 'MJ_EXT_HANDOFF_ROLLED_BACK') {
        const rolledBackGen = (message.Payload as { HandoffGeneration?: unknown } | undefined)
          ?.HandoffGeneration;
        if (typeof rolledBackGen === 'number' && Number.isFinite(rolledBackGen)) {
          this.rolledBackHandoffGenerations.add(rolledBackGen);
          if (
            this.lastCommittedHandoffGeneration === rolledBackGen &&
            this.manualAuthSessionSeq === this.lastHandoffManualAuthSeq
          ) {
            this.clearLocalSessionState();
          }
        }
        return;
      }
      if (message?.Type === 'MJ_EXT_HANDOFF_COMMITTED' && message.Payload) {
        const handoffPayload = message.Payload as PersistedHandoffSession;
        if (!this.acceptHandoffIfGenerationCurrent(handoffPayload, { source: 'live' })) {
          return;
        }
        void this.applyHandoffSessionPayload(handoffPayload);
      }
    });
  }

  private buildConversationLoadKey(authSeq: number, convSeq: number, conversationId: string): string {
    return `${authSeq}:${convSeq}:${conversationId.toLowerCase()}`;
  }

  private isSameConversationLoadInFlight(
    authSeq: number,
    convSeq: number,
    conversationId: string
  ): boolean {
    return (
      this.inFlightConversationLoad !== null &&
      this.inFlightConversationLoad.AuthSeq === authSeq &&
      this.inFlightConversationLoad.Seq === convSeq &&
      UUIDsEqual(this.inFlightConversationLoad.ConversationID, conversationId)
    );
  }

  private clearInFlightConversationLoadIfMatch(
    authSeq: number,
    convSeq: number,
    conversationId: string
  ): void {
    if (this.isSameConversationLoadInFlight(authSeq, convSeq, conversationId)) {
      this.inFlightConversationLoad = null;
    }
  }

  private async loadProviderConversation(
    conversationId: string,
    authSeq: number,
    convSeq: number
  ): Promise<void> {
    const isStale = (): boolean =>
      authSeq !== this.sessionHydrationSeq ||
      convSeq !== this.conversationLoadSeq ||
      !this.ActiveConversationId ||
      !UUIDsEqual(this.ActiveConversationId, conversationId);

    if (isStale()) {
      return;
    }

    this.inFlightConversationLoad = {
      AuthSeq: authSeq,
      ConversationID: conversationId,
      Seq: convSeq,
    };
    try {
      await ConversationEngine.Instance.Config(true, this.CurrentUser ?? undefined, this.ProviderToUse);
      if (isStale()) {
        return;
      }
      if (this.CurrentUser && typeof ConversationEngine.Instance.LoadConversations === 'function') {
        await ConversationEngine.Instance.LoadConversations(this.EnvironmentId, this.CurrentUser, true);
        if (isStale()) {
          return;
        }
      }
      const found = ConversationEngine.Instance.Conversations.find((c) =>
        UUIDsEqual(c.ID, conversationId)
      );
      if (found) {
        this.ActiveConversation = found;
        this.ActiveConversationName = found.Name;
        this.loadedConversationKey = this.buildConversationLoadKey(authSeq, convSeq, conversationId);
      }
      this.cdr.markForCheck();
    } catch {
      // Keep loadedConversationKey unset on failure so subsequent retries can reload
    } finally {
      this.clearInFlightConversationLoadIfMatch(authSeq, convSeq, conversationId);
    }
  }

  private invalidateConversationDisplayState(): void {
    this.ActiveConversation = null;
    this.ActiveConversationName = null;
    this.SyncedLightweightMessages = [];
    this.conversationLoadSeq += 1;
    this.inFlightConversationLoad = null;
    this.loadedConversationKey = null;
  }

  private setActiveConversationSelection(
    conversationId: string | null,
    options?: { forceInvalidate?: boolean }
  ): boolean {
    const normalized = conversationId?.trim() || null;
    if (!normalized) {
      const changed =
        this.ActiveConversationId !== null ||
        this.ActiveConversation !== null ||
        this.ActiveConversationName !== null ||
        this.SyncedLightweightMessages.length > 0;
      this.ActiveConversationId = null;
      this.ActiveConversation = null;
      this.ActiveConversationName = null;
      this.SyncedLightweightMessages = [];
      this.IsNewConversation = true;
      if (changed || options?.forceInvalidate) {
        this.conversationLoadSeq += 1;
        this.inFlightConversationLoad = null;
        this.loadedConversationKey = null;
      }
      return changed;
    }
    if (!options?.forceInvalidate && UUIDsEqual(normalized, this.ActiveConversationId)) {
      this.IsNewConversation = false;
      return false;
    }
    this.ActiveConversationId = normalized;
    this.ActiveConversation = null;
    this.ActiveConversationName = null;
    this.SyncedLightweightMessages = [];
    this.IsNewConversation = false;
    this.conversationLoadSeq += 1;
    this.inFlightConversationLoad = null;
    this.loadedConversationKey = null;
    return true;
  }

  private resolveTrustedHandoffOrigin(p: PersistedHandoffSession | null | undefined): string | null {
    if (!p) {
      return null;
    }
    const incomingOrigin = (p.Origin || p.HostOrigin || '').trim();
    if (!incomingOrigin) {
      return null;
    }
    const parsedOrigin = this.extractOriginSafe(incomingOrigin);
    if (!parsedOrigin || !this.isTrustedPortalTabUrl(incomingOrigin)) {
      return null;
    }
    if (p.GraphQLUrl && !this.isAutomatedSyncServerUrlAllowed(p.GraphQLUrl, parsedOrigin)) {
      return null;
    }
    return parsedOrigin;
  }

  private async applyHandoffSessionPayload(
    p: PersistedHandoffSession,
    options?: { fromBootstrap?: boolean; expectedHydrationSeq?: number }
  ): Promise<void> {
    const parsedOrigin = this.resolveTrustedHandoffOrigin(p);
    if (!parsedOrigin) {
      return;
    }
    if (!options?.fromBootstrap) {
      this.handoffMetadataSeq += 1;
    }
    let runPrivacyUpdated = false;
    if (p.RunPrivacyMode === 'Standard' || p.RunPrivacyMode === 'EphemeralPayload') {
      if (this.RunPrivacyMode !== p.RunPrivacyMode) {
        runPrivacyUpdated = true;
      }
      this.RunPrivacyMode = p.RunPrivacyMode;
      this.browserChannel.SetRunPrivacyMode(p.RunPrivacyMode);
    }
    this.ExplorerOrigin = parsedOrigin;
    const serverUrlChanged =
      Boolean(p.GraphQLUrl) &&
      this.isAutomatedSyncServerUrlAllowed(p.GraphQLUrl!, parsedOrigin) &&
      p.GraphQLUrl !== this.ConnectedServerUrl;
    const shouldAcceptToken =
      Boolean(p.IdToken) &&
      !this.isJwtExpired(p.IdToken!) &&
      (!this.IsSignedIn ||
        (!this.IsProviderReady && !this.IsConnectingProvider) ||
        p.IdToken !== this.ApiTokenInput ||
        serverUrlChanged);
    if (shouldAcceptToken && p.IdToken) {
      const hydrationSeq = options?.fromBootstrap
        ? (options.expectedHydrationSeq ?? this.sessionHydrationSeq)
        : ++this.sessionHydrationSeq;
      const claims = this.decodeJwtClaims(p.IdToken);
      await this.applyAuthenticatedSession(
        {
          Provider: this.PortalDisplayName,
          IdToken: p.IdToken,
          UserName: claims.name || claims.preferred_username || claims.nickname || 'Signed-In User',
          Email: claims.email || claims.preferred_username || '',
          GraphQLUrl: p.GraphQLUrl || this.ConnectedServerUrl,
          ExplorerOrigin: this.ExplorerOrigin,
          ActiveConversationId: p.ConversationID,
        },
        { expectedHydrationSeq: hydrationSeq }
      );
      return;
    }
    const authSeq = this.sessionHydrationSeq;
    if (p.ConversationID) {
      const targetConvId = p.ConversationID;
      const convChanged = this.setActiveConversationSelection(targetConvId);
      const convSeq = this.conversationLoadSeq;
      const expectedKey = this.buildConversationLoadKey(authSeq, convSeq, targetConvId);
      const alreadyLoadingSame = this.isSameConversationLoadInFlight(authSeq, convSeq, targetConvId);
      const alreadyLoadedSame = this.loadedConversationKey === expectedKey;

      if (this.IsProviderReady) {
        if (!alreadyLoadingSame && !alreadyLoadedSame && (convChanged || !this.ActiveConversation)) {
          void this.loadProviderConversation(targetConvId, authSeq, convSeq);
        }
      } else if (this.IsSignedIn && !alreadyLoadingSame && !alreadyLoadedSame) {
        void this.loadLightweightConversationMessages(targetConvId, authSeq, convSeq).then(() => {
          if (
            authSeq !== this.sessionHydrationSeq ||
            convSeq !== this.conversationLoadSeq ||
            !UUIDsEqual(this.ActiveConversationId, targetConvId)
          ) {
            return;
          }
          this.cdr.markForCheck();
        });
      }
      if (convChanged) {
        this.cdr.markForCheck();
      }
    }
    if (runPrivacyUpdated) {
      this.rebuildAgentAppContext();
      this.cdr.markForCheck();
    }
  }

  private acceptHandoffIfGenerationCurrent(
    handoff: PersistedHandoffSession | null | undefined,
    options: {
      source: 'bootstrap' | 'live' | 'storage';
      expectedMetadataSeq?: number;
      startSignOutEpoch?: number;
      startUnversionedSeq?: number;
    }
  ): boolean {
    if (!handoff || handoff.Committed === false) {
      return false;
    }
    const incomingGen =
      typeof handoff.HandoffGeneration === 'number' && Number.isFinite(handoff.HandoffGeneration)
        ? handoff.HandoffGeneration
        : null;
    if (incomingGen !== null && this.rolledBackHandoffGenerations.has(incomingGen)) {
      return false;
    }
    if (options.source === 'bootstrap') {
      if (
        options.startSignOutEpoch !== undefined &&
        options.startSignOutEpoch !== this.signOutEpoch
      ) {
        return false;
      }
      if (
        options.startUnversionedSeq !== undefined &&
        options.startUnversionedSeq !== this.unversionedHandoffSeq
      ) {
        return false;
      }
      if (incomingGen !== null) {
        if (incomingGen <= this.lastCommittedHandoffGeneration) {
          return false;
        }
        this.lastCommittedHandoffGeneration = incomingGen;
        this.lastHandoffManualAuthSeq = this.manualAuthSessionSeq;
        return true;
      }
      if (
        options.expectedMetadataSeq !== undefined &&
        options.expectedMetadataSeq !== this.handoffMetadataSeq
      ) {
        return false;
      }
      return true;
    }
    if (incomingGen !== null) {
      if (incomingGen <= this.lastCommittedHandoffGeneration) {
        return false;
      }
      this.lastCommittedHandoffGeneration = incomingGen;
      this.lastHandoffManualAuthSeq = this.manualAuthSessionSeq;
      return true;
    }
    this.unversionedHandoffSeq += 1;
    return true;
  }

  private async initializeSessionAndScan(expectedSeq?: number): Promise<void> {
    const hydrationSeq = expectedSeq ?? ++this.sessionHydrationSeq;
    const metadataSeq = ++this.handoffMetadataSeq;
    const startSignOutEpoch = this.signOutEpoch;
    const startManualAuthSeq = this.manualAuthSessionSeq;
    const startUnversionedSeq = this.unversionedHandoffSeq;
    let appliedBootstrapHandoffSeq: number | null = null;
    try {
      if (
        hydrationSeq !== this.sessionHydrationSeq ||
        startSignOutEpoch !== this.signOutEpoch ||
        startManualAuthSeq !== this.manualAuthSessionSeq
      ) {
        return;
      }
      // 1. Always check open MemberJunction Explorer tabs FIRST so a signed-in MJ Explorer
      //    user connects immediately with a fresh token (including MSAL v5 encrypted sessions)
      //    and never sees a stale expired cached token or a redundant sign-in prompt.
      const syncedFromLiveTab = await this.syncWithOpenMjExplorerTab(true, hydrationSeq);
      if (
        hydrationSeq !== this.sessionHydrationSeq ||
        startSignOutEpoch !== this.signOutEpoch ||
        startManualAuthSeq !== this.manualAuthSessionSeq
      ) {
        return;
      }

      const chromeApi = this.getChromeApi();
      const readArea = async (
        area: { get(keys: string[], cb: (items: { mj_ext_auth_session?: PersistedAuthSession; mj_ext_handoff_session?: PersistedHandoffSession }) => void): void } | undefined
      ): Promise<{ auth?: PersistedAuthSession; handoff?: PersistedHandoffSession }> => {
        if (!area) {
          return {};
        }
        return new Promise((resolve) => {
          area.get(['mj_ext_auth_session', 'mj_ext_handoff_session'], (items) => {
            resolve({
              auth: items?.mj_ext_auth_session,
              handoff: items?.mj_ext_handoff_session,
            });
          });
        });
      };

      if (chromeApi?.storage?.session || chromeApi?.storage?.local) {
        const sessionItems = await readArea(chromeApi.storage?.session);
        const localItems = await readArea(chromeApi.storage?.local);
        const storedItems: {
          auth?: PersistedAuthSession;
          handoff?: PersistedHandoffSession;
        } = {
          auth: sessionItems.auth ?? localItems.auth,
          handoff: sessionItems.handoff ?? localItems.handoff,
        };

        if (
          startSignOutEpoch !== this.signOutEpoch ||
          startManualAuthSeq !== this.manualAuthSessionSeq
        ) {
          return;
        }

        // 2. Restore cached authentication first (when no open MJ Explorer tab provided a live session
        //    and no persisted handoff carries a fresher token), keeping conversation selection separate
        //    so any authoritative persisted or live handoff ConversationID is preserved.
        const persistedHandoff = storedItems.handoff;
        const handoffTrusted = this.resolveTrustedHandoffOrigin(persistedHandoff) !== null;
        const handoffActive =
          handoffTrusted &&
          this.acceptHandoffIfGenerationCurrent(persistedHandoff, {
            source: 'bootstrap',
            expectedMetadataSeq: metadataSeq,
            startSignOutEpoch,
            startUnversionedSeq,
          });
        if (!handoffActive && hydrationSeq !== this.sessionHydrationSeq) {
          return;
        }

        const effectiveHydrationSeq =
          handoffActive && hydrationSeq !== this.sessionHydrationSeq
            ? ++this.sessionHydrationSeq
            : hydrationSeq;
        if (handoffActive) {
          appliedBootstrapHandoffSeq = effectiveHydrationSeq;
        }

        const handoffHasFreshToken = Boolean(
          handoffActive && persistedHandoff?.IdToken && !this.isJwtExpired(persistedHandoff.IdToken)
        );
        const handoffHasConversation = Boolean(
          handoffActive && persistedHandoff?.ConversationID?.trim()
        );

        if (
          handoffActive &&
          (persistedHandoff?.RunPrivacyMode === 'Standard' ||
            persistedHandoff?.RunPrivacyMode === 'EphemeralPayload')
        ) {
          this.RunPrivacyMode = persistedHandoff.RunPrivacyMode;
          this.browserChannel.SetRunPrivacyMode(persistedHandoff.RunPrivacyMode);
        }

        if (
          !syncedFromLiveTab &&
          !handoffHasFreshToken &&
          hydrationSeq === this.sessionHydrationSeq &&
          storedItems.auth?.IdToken
        ) {
          if (!this.isJwtExpired(storedItems.auth.IdToken)) {
            const authToApply: PersistedAuthSession =
              metadataSeq === this.handoffMetadataSeq && !handoffHasConversation
                ? storedItems.auth
                : { ...storedItems.auth, ActiveConversationId: undefined };
            await this.applyAuthenticatedSession(authToApply, {
              expectedHydrationSeq: hydrationSeq,
            });
            if (
              hydrationSeq !== this.sessionHydrationSeq ||
              startSignOutEpoch !== this.signOutEpoch ||
              startManualAuthSeq !== this.manualAuthSessionSeq
            ) {
              return;
            }
          } else {
            this.suppressedExpiredAuthToken = storedItems.auth.IdToken;
            chromeApi.storage?.local?.remove('mj_ext_auth_session');
            chromeApi.storage?.session?.remove('mj_ext_auth_session');
          }
        }

        // 3. Apply authoritative persisted handoff metadata & conversation afterward,
        //    only when bootstrap handoff won the shared generation-aware acceptance check.
        if (persistedHandoff && handoffActive) {
          await this.applyHandoffSessionPayload(persistedHandoff, {
            fromBootstrap: true,
            expectedHydrationSeq: effectiveHydrationSeq,
          });
          if (
            effectiveHydrationSeq !== this.sessionHydrationSeq ||
            startSignOutEpoch !== this.signOutEpoch ||
            startManualAuthSeq !== this.manualAuthSessionSeq
          ) {
            return;
          }
        }
      }

      await this.ScanActiveTab();
    } finally {
      if (
        hydrationSeq === this.sessionHydrationSeq ||
        (appliedBootstrapHandoffSeq !== null &&
          appliedBootstrapHandoffSeq === this.sessionHydrationSeq)
      ) {
        this.AuthDrawerOpen = !this.IsSignedIn;
      }
      this.IsBootstrapped = true;
      this.cdr.markForCheck();
    }
  }

  /**
   * Reads the live authenticated `GraphQLDataProvider` directly from an open MJ Explorer tab's
   * `MAIN` world (`window['___SINGLETON__GraphQLDataProvider']`), automatically invoking its
   * `RefreshTokenFunction` when near expiry. This works across every auth provider (including
   * `@azure/msal-browser` v5 AES-GCM encrypted `localStorage`, Auth0, Okta, Cognito, WorkOS,
   * and Local Dev). Falls back to `content-script.js` (`MJ_CS_GET_MJ_HOST_SESSION`) if needed.
   */
  private extractOriginSafe(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || !rawUrl.trim()) {
      return null;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      return parsed.origin.toLowerCase();
    } catch {
      return null;
    }
  }

  private getMdmAllowedServerOrigins(): { Enforced: boolean; Origins: string[] } {
    const hasLocked =
      this.ManagedPolicy?.LockedServerUrl !== undefined && this.ManagedPolicy.LockedServerUrl !== null;
    const hasAllowed =
      this.ManagedPolicy?.AllowedServerUrls !== undefined && this.ManagedPolicy.AllowedServerUrls !== null;
    if (!hasLocked && !hasAllowed) {
      return { Enforced: false, Origins: [] };
    }
    const origins: string[] = [];
    if (hasLocked) {
      const lockedOrigin = this.extractOriginSafe(this.ManagedPolicy?.LockedServerUrl);
      if (lockedOrigin) {
        origins.push(lockedOrigin);
      }
      return { Enforced: true, Origins: origins };
    }
    if (Array.isArray(this.ManagedPolicy?.AllowedServerUrls)) {
      for (const entry of this.ManagedPolicy.AllowedServerUrls) {
        const origin = this.extractOriginSafe(entry);
        if (origin && !origins.includes(origin)) {
          origins.push(origin);
        }
      }
    }
    return { Enforced: true, Origins: origins };
  }

  private extractHostnameFromUrlSafe(rawUrl: string | null | undefined): string | null {
    if (!rawUrl || !rawUrl.trim()) {
      return null;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      return parsed.hostname.toLowerCase();
    } catch {
      return null;
    }
  }

  /**
   * Validates a `GraphQLUrl` received from automated tab/portal synchronization
   * (`MJ_CS_GET_MJ_HOST_SESSION`, `MJ_EXT_HOST_SYNC`, `MJ_EXT_HANDOFF_SESSION`).
   *
   * - Under MDM `LockedServerUrl` / `AllowedServerUrls`, strictly enforces MDM policy.
   * - When unmanaged, prevents a localhost dev tab or any tab from redirecting
   *   `ConnectedServerUrl` to an arbitrary third-party origin not declared in the Brand Profile.
   */
  private isAutomatedSyncServerUrlAllowed(
    candidateGraphQLUrl: string,
    sourceOrigin?: string | null
  ): boolean {
    if (!this.isValidHttpUrl(candidateGraphQLUrl) || !this.isServerUrlAllowedByMdm(candidateGraphQLUrl)) {
      return false;
    }
    const mdmOrigins = this.getMdmAllowedServerOrigins();
    if (mdmOrigins.Enforced) {
      return true;
    }

    const candidateOrigin = this.extractOriginSafe(candidateGraphQLUrl);
    const candidateHost = this.extractHostnameFromUrlSafe(candidateGraphQLUrl);
    if (!candidateOrigin || !candidateHost) {
      return false;
    }

    const defaultServerOrigin = this.extractOriginSafe(this.BrandProfile.DefaultServerUrl);
    if (defaultServerOrigin !== null && candidateOrigin === defaultServerOrigin) {
      return true;
    }

    const configuredServerOrigin = this.extractOriginSafe(this.ConnectedServerUrl);
    if (configuredServerOrigin !== null && candidateOrigin === configuredServerOrigin) {
      return true;
    }

    const sourceHost = this.extractHostnameFromUrlSafe(sourceOrigin);
    if (
      this.isLoopbackHostname(candidateHost) ||
      (sourceHost !== null && this.isLoopbackHostname(sourceHost))
    ) {
      return false;
    }

    if (
      MatchesExternallyConnectable(
        candidateGraphQLUrl,
        this.BrandProfile.ExternallyConnectableMatches ?? []
      )
    ) {
      return true;
    }

    return false;
  }

  private isTrustedPortalTabUrl(rawUrl: string): boolean {
    const candidateOrigin = this.extractOriginSafe(rawUrl);
    if (!candidateOrigin) {
      return false;
    }
    const defaultPortalOrigin = this.extractOriginSafe(this.BrandProfile.DefaultPortalUrl);
    const matchesDefaultPortal = defaultPortalOrigin !== null && candidateOrigin === defaultPortalOrigin;
    const matchesConnectable = MatchesExternallyConnectable(
      rawUrl,
      this.BrandProfile.ExternallyConnectableMatches ?? []
    );
    if (!matchesDefaultPortal && !matchesConnectable) {
      return false;
    }
    // Fail closed if MDM specifies a malformed/empty server policy (e.g., AllowedServerUrls: []),
    // but allow split-origin BrandProfile portal URLs when MDM locks the GraphQL API to a valid origin.
    const mdmOrigins = this.getMdmAllowedServerOrigins();
    if (mdmOrigins.Enforced && mdmOrigins.Origins.length === 0) {
      return false;
    }
    return true;
  }

  private async extractHostSessionFromTab(
    tabId: number,
    tabUrl: string
  ): Promise<MjHostSessionExtractResult | null> {
    if (!this.isTrustedPortalTabUrl(tabUrl)) {
      return null;
    }
    const chromeApi = this.getChromeApi();
    if (!chromeApi) {
      return null;
    }

    if (chromeApi.scripting) {
      try {
        const results = await chromeApi.scripting.executeScript<MjHostSessionExtractResult | null>({
          target: { tabId },
          world: 'MAIN',
          func: ExtractHostSessionInMainWorld,
        });
        const mainResult = results?.[0]?.result ?? null;
        if (mainResult?.Success && mainResult.IdToken) {
          return mainResult;
        }
      } catch {
        // Fall through to isolated content-script inspection
      }
    }

    if (chromeApi.tabs) {
      try {
        return await chromeApi.tabs.sendMessage<MjHostSessionExtractResult>(
          tabId,
          { Type: 'MJ_CS_GET_MJ_HOST_SESSION' },
          { frameId: 0 }
        );
      } catch {
        if (this.isTrustedPortalTabUrl(tabUrl) && chromeApi.scripting) {
          try {
            await chromeApi.scripting.executeScript({
              target: { tabId },
              files: ['content-script.js'],
            });
            return await chromeApi.tabs.sendMessage<MjHostSessionExtractResult>(
              tabId,
              { Type: 'MJ_CS_GET_MJ_HOST_SESSION' },
              { frameId: 0 }
            );
          } catch {
            return null;
          }
        }
      }
    }

    return null;
  }

  private formatPortalHostLabel(rawUrl: string): string {
    try {
      return new URL(rawUrl).host || rawUrl;
    } catch {
      return rawUrl;
    }
  }

  private async trySyncFromTrustedPortalTab(
    tabId: number,
    tabUrl: string,
    defaultPortalOrigin: string | null,
    silent: boolean,
    hydrationSeq: number
  ): Promise<'synced' | 'stale' | 'no-session' | 'rejected-server' | 'unreadable'> {
    const hostSession = await this.extractHostSessionFromTab(tabId, tabUrl);
    if (hydrationSeq !== this.sessionHydrationSeq) {
      return 'stale';
    }
    if (!hostSession || !hostSession.Success) {
      return 'unreadable';
    }
    const tabOrigin = this.extractOriginSafe(tabUrl);
    const isDefaultPortalTab = defaultPortalOrigin !== null && tabOrigin === defaultPortalOrigin;
    if (!hostSession.HasHostSession && !isDefaultPortalTab) {
      return 'no-session';
    }
    if (hostSession.Origin) {
      const reportedOrigin = this.extractOriginSafe(hostSession.Origin);
      if (
        !reportedOrigin ||
        !this.isTrustedPortalTabUrl(hostSession.Origin) ||
        (tabOrigin && reportedOrigin !== tabOrigin)
      ) {
        return 'unreadable';
      }
    }
    const syncSourceOrigin = tabOrigin || this.extractOriginSafe(hostSession.Origin);
    if (!syncSourceOrigin || !this.isTrustedPortalTabUrl(syncSourceOrigin)) {
      return 'unreadable';
    }
    if (
      hostSession.GraphQLUrl &&
      !this.isAutomatedSyncServerUrlAllowed(hostSession.GraphQLUrl, syncSourceOrigin)
    ) {
      return 'rejected-server';
    }
    if (!hostSession.IdToken || this.isJwtExpired(hostSession.IdToken)) {
      return 'no-session';
    }

    const resolvedOrigin = syncSourceOrigin || this.ExplorerOrigin;
    const resolvedGraphQLUrl =
      hostSession.GraphQLUrl &&
      this.isAutomatedSyncServerUrlAllowed(hostSession.GraphQLUrl, syncSourceOrigin)
        ? hostSession.GraphQLUrl
        : this.ConnectedServerUrl;
    this.ExplorerTabId = tabId;
    if (resolvedOrigin && this.isTrustedPortalTabUrl(resolvedOrigin)) {
      this.ExplorerOrigin = resolvedOrigin;
    }
    this.ConnectedServerUrl = resolvedGraphQLUrl;
    if (hostSession.ConversationID) {
      this.setActiveConversationSelection(hostSession.ConversationID);
    }
    const claims = this.decodeJwtClaims(hostSession.IdToken);
    await this.applyAuthenticatedSession(
      {
        Provider: this.PortalDisplayName,
        IdToken: hostSession.IdToken,
        UserName:
          hostSession.UserName ||
          claims.name ||
          claims.preferred_username ||
          claims.nickname ||
          'Signed-In User',
        Email: hostSession.UserEmail || claims.email || claims.preferred_username || '',
        GraphQLUrl: resolvedGraphQLUrl,
        ExplorerOrigin: resolvedOrigin,
        ActiveConversationId: hostSession.ConversationID ?? undefined,
      },
      { expectedHydrationSeq: hydrationSeq }
    );
    if (hydrationSeq !== this.sessionHydrationSeq) {
      return 'stale';
    }
    if (!silent) {
      this.showToast(`Connected via ${this.PortalDisplayName} (${this.ExplorerOrigin})!`);
    }
    return 'synced';
  }

  private async resolveFallbackPortalUrl(): Promise<string> {
    if (this.BrandProfile.DefaultPortalUrl) {
      return this.BrandProfile.DefaultPortalUrl;
    }
    const candidateUrls = [
      this.ExplorerOrigin,
      'http://localhost:4215',
      'http://localhost:4201',
      'http://localhost:4203',
    ].filter((v, idx, arr): v is string => Boolean(v) && arr.indexOf(v) === idx);
    for (const candidate of candidateUrls) {
      try {
        const resp = await fetch(candidate, { method: 'HEAD' });
        if (resp.ok) {
          this.ExplorerOrigin = candidate;
          return candidate;
        }
      } catch {
        // Try next port
      }
    }
    return this.ExplorerOrigin || 'http://localhost:4201';
  }

  private async syncWithOpenMjExplorerTab(
    silent: boolean,
    expectedHydrationSeq?: number
  ): Promise<boolean> {
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    const chromeApi = this.getChromeApi();
    let tabEnumerationError = false;
    let fallbackNoSessionTab: { id: number; hostLabel: string } | null = null;
    let rejectedServerTab: { id: number; hostLabel: string } | null = null;
    let unreadablePortalTab: { id: number; hostLabel: string } | null = null;

    if (chromeApi?.tabs) {
      try {
        const allTabs = await chromeApi.tabs.query({});
        if (hydrationSeq !== this.sessionHydrationSeq) {
          return false;
        }
        const defaultPortalOrigin = this.extractOriginSafe(this.BrandProfile.DefaultPortalUrl);
        const trustedTabs = allTabs.filter(
          (tab) =>
            typeof tab.id === 'number' &&
            typeof tab.url === 'string' &&
            this.isTrustedPortalTabUrl(tab.url)
        );
        const sortedTabs = [...trustedTabs].sort((a, b) => {
          const score = (u: string | undefined): number => {
            const origin = this.extractOriginSafe(u);
            if (!origin) return 0;
            if (defaultPortalOrigin !== null && origin === defaultPortalOrigin) return 2;
            return 1;
          };
          return score(b.url) - score(a.url);
        });

        for (const tab of sortedTabs) {
          if (!tab.id || !tab.url) {
            continue;
          }
          const hostLabel = this.formatPortalHostLabel(tab.url);
          const outcome = await this.trySyncFromTrustedPortalTab(
            tab.id,
            tab.url,
            defaultPortalOrigin,
            silent,
            hydrationSeq
          );
          if (outcome === 'synced') {
            return true;
          }
          if (outcome === 'stale') {
            return false;
          }
          if (outcome === 'no-session' && !fallbackNoSessionTab) {
            fallbackNoSessionTab = { id: tab.id, hostLabel };
          } else if (outcome === 'rejected-server' && !rejectedServerTab) {
            rejectedServerTab = { id: tab.id, hostLabel };
          } else if (outcome === 'unreadable' && !unreadablePortalTab) {
            unreadablePortalTab = { id: tab.id, hostLabel };
          }
        }
      } catch {
        tabEnumerationError = true;
      }
    } else {
      tabEnumerationError = true;
    }

    if (silent) {
      return false;
    }

    if (fallbackNoSessionTab) {
      try {
        await chromeApi?.tabs?.update(fallbackNoSessionTab.id, { active: true });
      } catch {
        // Still surface actionable guidance toast below
      }
      this.showToast(
        `Focused ${this.PortalDisplayName} (${fallbackNoSessionTab.hostLabel}) — finish signing in there, then click Sign In again.`,
        { DurationMs: 6500 }
      );
      return false;
    }

    if (rejectedServerTab) {
      this.showToast(
        `${this.PortalDisplayName} (${rejectedServerTab.hostLabel}) is connected to a different API URL than ${this.ConnectedServerUrl}. Sign in under Advanced connection options.`,
        { DurationMs: 6500 }
      );
      return false;
    }

    if (unreadablePortalTab) {
      this.showToast(
        `Refresh your ${this.PortalDisplayName} tab (${unreadablePortalTab.hostLabel}) and click Sign In again, or sign in under Advanced connection options.`,
        { DurationMs: 6500 }
      );
      return false;
    }

    if (tabEnumerationError && !chromeApi?.tabs) {
      this.showToast(
        `Could not read open ${this.PortalDisplayName} tabs — sign in under Advanced connection options.`,
        { DurationMs: 6500 }
      );
      return false;
    }

    const targetUrl = await this.resolveFallbackPortalUrl();
    try {
      await chromeApi?.tabs?.create({ url: targetUrl });
    } catch {
      // Still surface actionable guidance toast below
    }
    this.showToast(
      `Opening ${this.PortalDisplayName} (${targetUrl}) — sign in there, then click Sign In again.`,
      { DurationMs: 6500 }
    );
    return false;
  }

  private async refreshTokenFromExplorerTab(expectedHydrationSeq?: number): Promise<string> {
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    if (hydrationSeq !== this.sessionHydrationSeq) {
      return '';
    }
    if (this.ExplorerTabId) {
      const refreshed = await this.extractHostSessionFromTab(this.ExplorerTabId, this.ExplorerOrigin);
      if (hydrationSeq !== this.sessionHydrationSeq) {
        return '';
      }
      if (refreshed?.IdToken) {
        this.ApiTokenInput = refreshed.IdToken;
        return refreshed.IdToken;
      }
    }
    return hydrationSeq === this.sessionHydrationSeq ? this.ApiTokenInput : '';
  }

  private resetProviderConnectionState(): void {
    this.IsProviderReady = false;
    this.GraphQLProvider = null;
    this.Provider = null;
    this.CurrentUser = null;
  }

  private async applyAuthenticatedSession(
    session: PersistedAuthSession,
    options?: { expectedHydrationSeq?: number }
  ): Promise<void> {
    const hydrationSeq = options?.expectedHydrationSeq ?? ++this.sessionHydrationSeq;
    if (hydrationSeq !== this.sessionHydrationSeq) {
      return;
    }
    const requestedServer = session.GraphQLUrl || this.ConnectedServerUrl;
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      requestedServer,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    if (!serverPolicy.ServerUrlAllowed && !serverPolicy.EffectiveServerUrl) {
      this.clearLocalSessionState({ skipRescan: true });
      this.showToast('Sign-in blocked: server URL is not permitted by enterprise MDM policy.');
      return;
    }
    if (typeof ConversationEngine.Instance?.ClearCache === 'function') {
      ConversationEngine.Instance.ClearCache();
    }

    // F-2: Reset user/workspace-scoped notes, inbox captures, favorites, and undo handle whenever
    // switching user or server without signing out first (preserving live undo only for same-user refresh).
    const incomingClaims = this.decodeJwtClaims(session.IdToken);
    const incomingIdentityHint = {
      ServerUrl: this.normalizeServerUrlForScope(serverPolicy.EffectiveServerUrl || this.ConnectedServerUrl),
      Email: (session.Email || incomingClaims.email || '').trim().toLowerCase(),
      Sub: (incomingClaims.sub || '').trim(),
    };
    const priorIdentityHint = this.lastSessionIdentityHint ?? (
      this.IsSignedIn
        ? {
            ServerUrl: this.normalizeServerUrlForScope(this.ConnectedServerUrl),
            Email: (this.SignedInUserEmail || this.CurrentUser?.Email || '').trim().toLowerCase(),
            Sub: '',
          }
        : null
    );
    if (priorIdentityHint) {
      const serverChanged =
        Boolean(priorIdentityHint.ServerUrl && incomingIdentityHint.ServerUrl) &&
        priorIdentityHint.ServerUrl !== incomingIdentityHint.ServerUrl;
      const sameUserBySub =
        Boolean(priorIdentityHint.Sub && incomingIdentityHint.Sub) &&
        priorIdentityHint.Sub === incomingIdentityHint.Sub;
      const sameUserByEmail =
        Boolean(priorIdentityHint.Email && incomingIdentityHint.Email) &&
        priorIdentityHint.Email === incomingIdentityHint.Email;
      const sameUserConfirmed = sameUserBySub || sameUserByEmail;
      if (serverChanged || !sameUserConfirmed) {
        this.resetUserScopedWorkspaceState();
        this.lastHydratedWorkspaceScopeKey = null;
      }
    }
    this.lastSessionIdentityHint = incomingIdentityHint;

    this.IsSignedIn = true;
    this.resetProviderConnectionState();
    if (this.PageDossier) {
      this.PageDossier = {
        ...this.PageDossier,
        MatchedInMJ: false,
        MatchedRecordID: null,
        MatchedEntityName: null,
        MatchConfidence: undefined,
        AmbiguousMatchCount: 0,
        LookupError: null,
        LookupTruncated: false,
        LookupPending: true,
        Facets: [],
      };
      this.MatchedEntityId = null;
      this.rebuildAgentAppContext();
    }
    this.ProviderConnectionError = null;
    this.ApiTokenInput = session.IdToken;
    this.AuthProviderLabel = session.Provider || this.PortalDisplayName;
    this.SignedInUserDisplay = session.UserName || session.Email || 'Authenticated User';
    this.SignedInUserEmail = session.Email || '';
    if (serverPolicy.EffectiveServerUrl) {
      this.ConnectedServerUrl = serverPolicy.EffectiveServerUrl;
    }
    if (session.ExplorerOrigin && this.isTrustedPortalTabUrl(session.ExplorerOrigin)) {
      this.ExplorerOrigin = session.ExplorerOrigin;
    }
    if (session.ActiveConversationId) {
      this.setActiveConversationSelection(session.ActiveConversationId, { forceInvalidate: true });
    } else {
      this.invalidateConversationDisplayState();
    }
    this.AuthDrawerOpen = false;
    this.SettingsDrawerOpen = false;

    const sanitizedSessionToPersist: PersistedAuthSession = {
      ...session,
      GraphQLUrl: serverPolicy.EffectiveServerUrl || this.ConnectedServerUrl,
      ExplorerOrigin: this.ExplorerOrigin,
    };
    const chromeApi = this.getChromeApi();
    if (this.RunPrivacyMode === 'EphemeralPayload' && chromeApi?.storage?.session) {
      chromeApi.storage.session.set({ mj_ext_auth_session: sanitizedSessionToPersist });
    } else {
      chromeApi?.storage?.local?.set({ mj_ext_auth_session: sanitizedSessionToPersist });
    }

    this.IsConnectingProvider = true;
    this.runInAngularZone(() => this.cdr.markForCheck());
    void this.HydrateRuntimeBrandKit({ ServerUrl: this.ConnectedServerUrl });

    try {
      await this.connectMjGraphQLProvider(session.IdToken, this.ConnectedServerUrl, hydrationSeq);
      if (hydrationSeq !== this.sessionHydrationSeq) {
        return;
      }

      if (this.CurrentUser) {
        this.SignedInUserDisplay = this.CurrentUser.Name || this.SignedInUserDisplay;
        this.SignedInUserEmail = this.CurrentUser.Email || this.SignedInUserEmail;
      }

      this.IsConnectingProvider = false;
      await this.loadInstalledOpenAppMetadata(hydrationSeq);
      if (hydrationSeq !== this.sessionHydrationSeq) {
        return;
      }
      if (!this.IsProviderReady && this.ActiveConversationId) {
        const convIdToLoad = this.ActiveConversationId;
        const convSeqToLoad = this.conversationLoadSeq;
        const expectedKey = this.buildConversationLoadKey(hydrationSeq, convSeqToLoad, convIdToLoad);
        const alreadyLoadingSame = this.isSameConversationLoadInFlight(
          hydrationSeq,
          convSeqToLoad,
          convIdToLoad
        );
        if (!alreadyLoadingSame && this.loadedConversationKey !== expectedKey) {
          await this.loadLightweightConversationMessages(convIdToLoad, hydrationSeq, convSeqToLoad);
        }
        if (hydrationSeq !== this.sessionHydrationSeq) {
          return;
        }
      }
      await this.ScanActiveTab();
      if (hydrationSeq !== this.sessionHydrationSeq) {
        return;
      }
      this.runInAngularZone(() => this.cdr.markForCheck());
    } finally {
      if (hydrationSeq === this.sessionHydrationSeq) {
        this.runInAngularZone(() => {
          this.IsConnectingProvider = false;
          this.cdr.markForCheck();
        });
      }
    }
  }

  /**
   * Connects `@memberjunction/graphql-dataprovider` directly to `MJAPI` so
   * `<mj-conversation-chat-area>` runs natively inside the Side Panel.
   * Gracefully falls back to lightweight `RunViews` mode if connected to a test mock
   * that does not implement full `GetAllMetadata`.
   */
  private async connectMjGraphQLProvider(
    idToken: string,
    preferredUrl: string,
    expectedHydrationSeq?: number
  ): Promise<void> {
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    const isStale = (): boolean => hydrationSeq !== this.sessionHydrationSeq;

    const resolvedUrl = await this.probeLiveGraphQLEndpoint(idToken, preferredUrl);
    if (isStale()) {
      return;
    }
    this.ConnectedServerUrl = resolvedUrl;
    const wsUrl = resolvedUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');

    try {
      if (isStale()) {
        return;
      }
      const config = new GraphQLProviderConfigData(
        idToken,
        resolvedUrl,
        wsUrl,
        async () => this.refreshTokenFromExplorerTab(hydrationSeq)
      );
      const provider = await SetupGraphQLClient(config);
      if (isStale()) {
        if (this.Provider && this.Provider !== provider) {
          SetProvider(this.Provider);
        }
        return;
      }
      this.GraphQLProvider = provider;
      this.Provider = provider;
      this.connectedSessionServerUrl = resolvedUrl;
      if (provider.sessionId) {
        this.agentClient.StartSession(provider.sessionId);
      }

      const md = this.ProviderToUse;
      this.CurrentUser = md.CurrentUser;
      this.EnvironmentId = MJEnvironmentEntityExtended.DefaultEnvironmentID;

      const contextUser = this.CurrentUser ?? undefined;
      await Promise.allSettled([
        AIEngineBase.Instance.Config(false, contextUser, md),
        ArtifactMetadataEngine.Instance.Config(false, contextUser, md),
        UserInfoEngine.Instance.Config(true, contextUser, md),
        ConversationEngine.Instance.Config(true, contextUser, md),
      ]);
      if (isStale()) {
        return;
      }
      if (this.CurrentUser && typeof ConversationEngine.Instance.LoadConversations === 'function') {
        try {
          await ConversationEngine.Instance.LoadConversations(
            this.EnvironmentId,
            this.CurrentUser,
            true
          );
        } catch {
          // Graceful fallback when connected to a minimal mock provider without full RunView
        }
        if (isStale()) {
          return;
        }
      }
      DomainPolicyPreferencesStore.Instance.ReconcileFromEngine(this.ProviderToUse, this.CurrentUser);
      this.applyMdmPolicyPrecedence({ invalidateInFlightScans: false });
      if (this.CurrentUser) {
        await this.hydrateUserExtensionWorkspaceData(
          provider,
          this.CurrentUser,
          hydrationSeq,
          resolvedUrl
        );
        if (isStale()) {
          return;
        }
      }

      if (this.ActiveConversationId) {
        const targetConvId = this.ActiveConversationId;
        const convSeq = this.conversationLoadSeq;
        const existing = ConversationEngine.Instance.Conversations.find((c) =>
          UUIDsEqual(c.ID, targetConvId)
        );
        if (
          existing &&
          convSeq === this.conversationLoadSeq &&
          UUIDsEqual(this.ActiveConversationId, targetConvId)
        ) {
          this.ActiveConversation = existing;
          this.ActiveConversationName = existing.Name;
          this.IsNewConversation = false;
          this.loadedConversationKey = this.buildConversationLoadKey(
            hydrationSeq,
            convSeq,
            targetConvId
          );
        }
      }

      this.IsProviderReady = Boolean(this.CurrentUser);
      this.ProviderConnectionError = null;
    } catch (err) {
      if (isStale()) {
        return;
      }
      // Lightweight RunViews-only mode (e.g. synthetic test route without GetAllMetadata) or expired token
      this.IsProviderReady = false;
      this.ProviderConnectionError = err instanceof Error ? err.message : String(err);
    }
  }

  private async probeLiveGraphQLEndpoint(idToken: string, preferredUrl: string): Promise<string> {
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      preferredUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    const mdmEnforcingServerUrl = Boolean(
      this.ManagedPolicy?.LockedServerUrl?.trim() ||
        (this.ManagedPolicy?.AllowedServerUrls && this.ManagedPolicy.AllowedServerUrls.length > 0)
    );
    const rawCandidates = [
      serverPolicy.EffectiveServerUrl || '',
      preferredUrl,
      ...(mdmEnforcingServerUrl
        ? (this.ManagedPolicy?.AllowedServerUrls ?? [])
        : [
            'http://localhost:4115/',
            'http://localhost:4115/graphql',
            'http://localhost:4000/graphql',
            'http://localhost:4000/',
            'http://localhost:4103/',
          ]),
    ];
    const candidates = rawCandidates
      .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
      .filter((candidate) => this.isServerUrlAllowedByMdm(candidate));

    const authHeader = idToken.startsWith('Bearer ') ? idToken : `Bearer ${idToken}`;
    let firstReachableEndpoint: string | null = null;

    for (const endpoint of candidates) {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: authHeader,
          },
          body: JSON.stringify({ query: 'query { __typename }' }),
        });
        if (resp.ok) {
          if (!firstReachableEndpoint) {
            firstReachableEndpoint = endpoint;
          }
          const payload = (await resp.json()) as {
            data?: { __typename?: string };
            errors?: Array<{ message?: string }>;
          };
          if (payload?.data && (!payload.errors || payload.errors.length === 0)) {
            return endpoint;
          }
        }
      } catch {
        // Try next candidate
      }
    }
    return (
      firstReachableEndpoint ||
      serverPolicy.EffectiveServerUrl ||
      (this.isServerUrlAllowedByMdm(preferredUrl) ? preferredUrl : '') ||
      'http://localhost:4115/'
    );
  }

  private async executeRawGraphQL<TData>(
    query: string,
    variables: Record<string, object | string | number | boolean | null>,
    expectedHydrationSeq?: number
  ): Promise<TData | null> {
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    const serverPolicy = ControlModeCascade.ResolveManagedServerUrlPolicy(
      this.ConnectedServerUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    );
    const mdmEnforcingServerUrl = Boolean(
      this.ManagedPolicy?.LockedServerUrl?.trim() ||
        (this.ManagedPolicy?.AllowedServerUrls && this.ManagedPolicy.AllowedServerUrls.length > 0)
    );
    const rawCandidates = [
      serverPolicy.EffectiveServerUrl || '',
      this.ConnectedServerUrl,
      ...(mdmEnforcingServerUrl
        ? (this.ManagedPolicy?.AllowedServerUrls ?? [])
        : ['http://localhost:4115/', 'http://localhost:4000/graphql', 'http://localhost:4000/']),
    ];
    const candidates = rawCandidates
      .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
      .filter((candidate) => this.isServerUrlAllowedByMdm(candidate));

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.ApiTokenInput) {
      headers['Authorization'] = this.ApiTokenInput.startsWith('Bearer ')
        ? this.ApiTokenInput
        : `Bearer ${this.ApiTokenInput}`;
    }

    for (const endpoint of candidates) {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({ query, variables }),
        });
        if (resp.ok) {
          const payload = (await resp.json()) as { data?: TData; errors?: object[] };
          if (payload?.data && !payload.errors) {
            if (hydrationSeq === this.sessionHydrationSeq) {
              this.ConnectedServerUrl = endpoint;
            }
            return payload.data;
          }
        }
      } catch {
        // Try next candidate
      }
    }
    return null;
  }

  private async runViewsViaGraphQL(
    inputs: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }>,
    expectedHydrationSeq?: number
  ): Promise<GraphQLRunViewBatchItem[] | null> {
    const query = `
      query RunViewsQuery($input: [RunViewGenericInput!]!) {
        RunViews(input: $input) {
          Results {
            PrimaryKey { FieldName Value }
            EntityID
            Data
          }
          RowCount
          TotalRowCount
          Success
          ErrorMessage
        }
      }
    `;
    const formatted = inputs.map((v) => ({
      EntityName: v.EntityName,
      ExtraFilter: v.ExtraFilter || '',
      OrderBy: v.OrderBy || '',
      UserSearchString: '',
      IgnoreMaxRows: false,
      MaxRows: v.MaxRows || 10,
      ForceAuditLog: false,
      ResultType: 'simple',
    }));

    interface RawRunViewsRowWrapper {
      PrimaryKey?: Array<{
        FieldName?: string;
        Value?: string | number | boolean | null;
      }> | null;
      EntityID?: string;
      Data?: string | Record<string, string | number | boolean | null | undefined>;
    }

    interface RawRunViewsResponse {
      RunViews?: Array<{
        Success?: boolean;
        TotalRowCount?: number;
        ErrorMessage?: string;
        Results?: Array<
          | RawRunViewsRowWrapper
          | Record<string, string | number | boolean | null | undefined>
        >;
      }>;
    }

    const data = await this.executeRawGraphQL<RawRunViewsResponse>(
      query,
      { input: formatted },
      expectedHydrationSeq
    );
    if (!data || !Array.isArray(data.RunViews)) {
      return null;
    }

    return data.RunViews.map((rv) => {
      const rawResults = Array.isArray(rv?.Results) ? rv.Results : [];
      const rowPrimaryKeys: Array<readonly BrowserEntityPrimaryKeyPair[] | null> = [];
      const parsedRows = rawResults.map((row) => {
        let pkPairs: BrowserEntityPrimaryKeyPair[] | null = null;
        if (row && typeof row === 'object' && 'PrimaryKey' in row && Array.isArray(row.PrimaryKey)) {
          const validPairs = row.PrimaryKey.filter(
            (p): p is BrowserEntityPrimaryKeyPair =>
              Boolean(p && typeof p.FieldName === 'string' && p.FieldName.trim().length > 0)
          ).map((p) => ({
            FieldName: p.FieldName.trim(),
            Value: p.Value ?? null,
          }));
          if (validPairs.length > 0) {
            pkPairs = validPairs;
          }
        }
        rowPrimaryKeys.push(pkPairs);

        if (row && typeof row === 'object' && 'Data' in row && row.Data !== undefined) {
          if (typeof row.Data === 'string') {
            try {
              return JSON.parse(row.Data) as Record<string, string | number | boolean | null | undefined>;
            } catch {
              return {};
            }
          }
          if (row.Data && typeof row.Data === 'object') {
            return row.Data;
          }
        }
        return row as Record<string, string | number | boolean | null | undefined>;
      });
      return {
        Success: Boolean(rv?.Success),
        TotalRowCount: rv?.TotalRowCount ?? 0,
        ErrorMessage: rv?.ErrorMessage,
        Results: parsedRows,
        RowPrimaryKeys: rowPrimaryKeys,
      };
    });
  }

  private async loadInstalledOpenAppMetadata(expectedHydrationSeq?: number): Promise<void> {
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    if (!this.IsSignedIn || hydrationSeq !== this.sessionHydrationSeq) {
      return;
    }
    const res = await this.runViewsViaGraphQL(
      [{ EntityName: 'MJ: Applications', ExtraFilter: '', MaxRows: 50 }],
      hydrationSeq
    );
    if (!res || !res[0]?.Success || hydrationSeq !== this.sessionHydrationSeq) {
      return;
    }

    const rules: DynamicContextRuleEntry[] = [];
    const facets: DynamicEntityFacetEntry[] = [];
    const promptInstructions: DynamicAgentPromptInstructionEntry[] = [];
    const playbooks: DynamicPlaybookEntry[] = [];
    const names: string[] = [];

    for (const app of res[0].Results) {
      const appName = String(app['Name'] ?? '');
      if (appName) {
        names.push(appName);
      }
      const rawSettings = app['AgentSettings'];
      if (!rawSettings) {
        continue;
      }
      const serialized = typeof rawSettings === 'string' ? rawSettings : JSON.stringify(rawSettings);
      const parsed = ParseAgentSettings(serialized);
      const ext = parsed?.BrowserExtension;
      if (!ext) {
        continue;
      }
      if (typeof ext.AgentPromptInstructions === 'string' && ext.AgentPromptInstructions.trim().length > 0) {
        const trimmedApp = appName.trim();
        promptInstructions.push({
          Instruction: `[${trimmedApp || `${this.PlatformDisplayName} App`}]: ${ext.AgentPromptInstructions.trim()}`,
          SourceApp: trimmedApp || undefined,
          ApplicationName: trimmedApp || undefined,
          HasExplicitSourceApp: Boolean(trimmedApp),
        });
      }
      const rawRules = ext.ContextRules as Array<DynamicContextRuleEntry & { Key?: string; Name?: string }> | null | undefined;
      if (Array.isArray(rawRules)) {
        for (const r of rawRules) {
          rules.push({
            ...r,
            RuleName: r.RuleName || r.Key || r.Name,
            EntityName: r.EntityName || r.EntityResolution?.EntityName,
          });
        }
      }
      const rawFacets = ext.EntityFacets as DynamicEntityFacetEntry[] | null | undefined;
      if (Array.isArray(rawFacets)) {
        for (const f of rawFacets) {
          const explicitSourceApp =
            typeof f.SourceApp === 'string' && f.SourceApp.trim().length > 0
              ? f.SourceApp.trim()
              : undefined;
          facets.push({
            ...f,
            ApplicationName: f.ApplicationName || appName || undefined,
            SourceApp: explicitSourceApp || appName || `${this.PlatformDisplayName} App`,
            HasExplicitSourceApp: Boolean(explicitSourceApp),
          });
        }
      }
      if (Array.isArray(ext.Playbooks)) {
        for (const pb of ext.Playbooks) {
          if (pb && pb.Id && pb.Name && Array.isArray(pb.Steps) && pb.Steps.length > 0) {
            const pbRecord = pb as { SourceApp?: string };
            const explicitPbSource =
              typeof pbRecord.SourceApp === 'string' && pbRecord.SourceApp.trim().length > 0
                ? pbRecord.SourceApp.trim()
                : undefined;
            const trimmedApp = appName.trim();
            playbooks.push({
              Id: pb.Id,
              Name: pb.Name,
              Description: pb.Description || '',
              StartUrl: pb.StartUrl,
              UrlPatterns: pb.UrlPatterns,
              PreferredBackend: pb.PreferredBackend,
              Steps: pb.Steps,
              SourceApp: explicitPbSource || trimmedApp || `${this.PlatformDisplayName} App`,
              ApplicationName: trimmedApp || undefined,
              HasExplicitSourceApp: Boolean(explicitPbSource || trimmedApp),
            });
          }
        }
      }
    }

    this.installedAppNames = names;
    this.dynamicContextRules = rules;
    this.dynamicEntityFacets = facets;
    this.dynamicAgentPromptInstructions = promptInstructions;
    this.allConfiguredPlaybooks = playbooks;
    this.syncEnabledProvidersToContextEngine();
    this.rebuildAgentAppContext();
  }

  private async loadLightweightConversationMessages(
    conversationId: string,
    expectedHydrationSeq?: number,
    expectedConversationSeq?: number
  ): Promise<void> {
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    const conversationSeq = expectedConversationSeq ?? this.conversationLoadSeq;
    const isStale = (): boolean =>
      hydrationSeq !== this.sessionHydrationSeq ||
      conversationSeq !== this.conversationLoadSeq ||
      !this.ActiveConversationId ||
      !UUIDsEqual(this.ActiveConversationId, conversationId);

    if (isStale()) {
      return;
    }

    this.inFlightConversationLoad = {
      AuthSeq: hydrationSeq,
      ConversationID: conversationId,
      Seq: conversationSeq,
    };
    const safeId = EscapeSQLString(conversationId);
    try {
      const res = await this.runViewsViaGraphQL(
        [
          { EntityName: 'MJ: Conversations', ExtraFilter: `ID = '${safeId}'`, MaxRows: 1 },
          {
            EntityName: 'MJ: Conversation Details',
            ExtraFilter: `ConversationID = '${safeId}'`,
            OrderBy: '__mj_CreatedAt ASC',
            MaxRows: 20,
          },
        ],
        hydrationSeq
      );
      if (!res || !res[0]?.Success || !res[1]?.Success || isStale()) {
        return;
      }
      const convRow = res[0].Results?.[0];
      if (!convRow) {
        return;
      }
      const rawConvRowId = convRow['ID'];
      const convRowId = typeof rawConvRowId === 'string' ? rawConvRowId.trim() : '';
      if (!convRowId || !UUIDsEqual(convRowId, conversationId)) {
        return;
      }
      this.ActiveConversationName = typeof convRow['Name'] === 'string' ? convRow['Name'] : null;
      const details = res[1].Results ?? [];
      this.SyncedLightweightMessages = details.map((d, idx) => ({
        ID: String(d['ID'] ?? `msg-${idx}`),
        Role: String(d['Role'] ?? 'AI'),
        Message: String(d['Message'] ?? ''),
      }));
      this.loadedConversationKey = this.buildConversationLoadKey(
        hydrationSeq,
        conversationSeq,
        conversationId
      );
    } finally {
      this.clearInFlightConversationLoadIfMatch(hydrationSeq, conversationSeq, conversationId);
    }
  }

  private escapeSqlLikeLiteral(value: string): string {
    return EscapeSQLString(value)
      .replace(/\\/g, '\\\\')
      .replace(/%/g, '\\%')
      .replace(/_/g, '\\_')
      .replace(/\[/g, '\\[');
  }

  private extractLivePageSignals(snap: BrowserPageStateSnapshot): LivePageContextDossier {
    const url = snap.Url || '';
    const host = snap.Hostname || '';
    const signals = snap.CapturedSignals || {};
    const og = snap.OpenGraph || {};
    const meta = snap.MetaTags || {};

    const isLinkedInProfile = host.includes('linkedin.com') && url.includes('/in/');
    const isLinkedInCompany = host.includes('linkedin.com') && url.includes('/company/');

    if (isLinkedInProfile) {
      let rawTitle = (snap.Title || '').split('|')[0].trim();
      if (rawTitle.startsWith('(') && rawTitle.indexOf(')') > 0) {
        rawTitle = rawTitle.slice(rawTitle.indexOf(')') + 1).trim();
      }
      const parts = rawTitle.split(' - ');
      const fullName = signals['PrimaryHeading'] || parts[0] || 'LinkedIn Profile';
      const headline = signals['Headline'] || parts.slice(1).join(' - ') || meta['description'] || '';
      const location = signals['Location'] || '';
      const handleMatch = url.split('/in/')[1] ? url.split('/in/')[1].split('/')[0].split('?')[0] : 'profile';
      const safeName = this.escapeSqlLikeLiteral(fullName);
      const safeHandle = this.escapeSqlLikeLiteral(handleMatch);

      const fields: Record<string, string> = {
        FullName: fullName,
        LinkedInURL: `https://www.linkedin.com/in/${handleMatch}`,
        SourceDomain: 'linkedin.com',
      };
      if (headline) {
        fields['Title'] = headline;
      }
      if (location) {
        fields['Location'] = location;
      }

      return {
        EntityType: 'Person Candidate',
        RuleName: 'common.person.linkedin',
        TargetEntityName: 'People',
        LookupFilter: `LinkedInURL LIKE '%${safeHandle}%' ESCAPE '\\' OR Name LIKE '%${safeName}%' ESCAPE '\\'`,
        SearchQuery: `${fullName} ${handleMatch}`,
        DisplayName: fullName,
        Subtitle: headline || `linkedin.com/in/${handleMatch}`,
        BadgeText: `LinkedIn /in/${handleMatch}`,
        MatchedInMJ: false,
        MatchedRecordID: null,
        MatchedEntityName: null,
        LookupPending: this.IsSignedIn,
        Fields: fields,
        FieldEntries: Object.entries(fields).map(([Key, Value]) => ({ Key, Value })),
        Facets: [],
      };
    }

    const orgName =
      (isLinkedInCompany ? signals['PrimaryHeading'] : '') ||
      og['site_name'] ||
      og['og:site_name'] ||
      (snap.Title ? snap.Title.split(' - ')[0].split('|')[0].trim() : '') ||
      signals['HostnameRoot'] ||
      host ||
      'Active Web Page';

    const description =
      og['description'] ||
      meta['description'] ||
      signals['Headline'] ||
      (snap.VisibleTextExcerpt ? snap.VisibleTextExcerpt.slice(0, 160) : '');

    const cleanDomainRaw = (signals['HostnameRoot'] || host || '').replace(/^www\./, '');
    const cleanDomain = this.escapeSqlLikeLiteral(cleanDomainRaw);
    const safeOrg = this.escapeSqlLikeLiteral(orgName);

    const fields: Record<string, string> = {
      Name: orgName,
      Website: url,
      Domain: signals['HostnameRoot'] || host,
    };
    if (description) {
      fields['Description'] = description.slice(0, 200);
    }

    return {
      EntityType: 'Web Domain',
      RuleName: 'common.organization.by-domain',
      TargetEntityName: 'Organizations',
      LookupFilter: cleanDomain
        ? `Website LIKE '%${cleanDomain}%' ESCAPE '\\' OR Name LIKE '%${safeOrg}%' ESCAPE '\\'`
        : `Name LIKE '%${safeOrg}%' ESCAPE '\\'`,
      SearchQuery: `${orgName} ${cleanDomainRaw}`,
      DisplayName: orgName,
      Subtitle: signals['HostnameRoot'] || host,
      BadgeText: signals['HostnameRoot'] || 'Web Domain',
      MatchedInMJ: false,
      MatchedRecordID: null,
      MatchedEntityName: null,
      LookupPending: this.IsSignedIn,
      Fields: fields,
      FieldEntries: Object.entries(fields).map(([Key, Value]) => ({ Key, Value })),
      Facets: [],
    };
  }

  private resolveEntityInfoForBraiding(entityName: string): EntityInfo | undefined {
    const provider = this.GraphQLProvider ?? this.Provider;
    if (!provider || typeof provider.EntityByName !== 'function') {
      return undefined;
    }
    try {
      return provider.EntityByName(entityName);
    } catch {
      return undefined;
    }
  }

  private async resolveLiveMjBraiding(
    dossier: LivePageContextDossier,
    expectedScanSeq?: number,
    expectedHydrationSeq?: number
  ): Promise<LivePageContextDossier> {
    const scanSeq = expectedScanSeq ?? this.activeScanSeq;
    const hydrationSeq = expectedHydrationSeq ?? this.sessionHydrationSeq;
    const startSignOutEpoch = this.signOutEpoch;
    const startConvLoadSeq = this.conversationLoadSeq;
    const isBraidingStale = (): boolean =>
      scanSeq !== this.activeScanSeq ||
      hydrationSeq !== this.sessionHydrationSeq ||
      startSignOutEpoch !== this.signOutEpoch ||
      !this.IsSignedIn;
    const staleReturn = (): LivePageContextDossier => ({
      ...dossier,
      LookupPending: this.IsSignedIn,
    });

    if (isBraidingStale()) {
      return staleReturn();
    }

    if (this.installedAppNames.length === 0 && this.HasAnyEnabledContextMatchingProvider) {
      await this.loadInstalledOpenAppMetadata(hydrationSeq);
      if (isBraidingStale()) {
        return staleReturn();
      }
    }

    const activeSnapUrl = this.PageSnapshot?.Url || this.ActiveTabUrl;
    if (!this.hasAnyEnabledContextRuleMatchingUrl(activeSnapUrl)) {
      return {
        ...dossier,
        MatchedInMJ: false,
        MatchedRecordID: null,
        MatchedEntityName: null,
        LookupError: null,
        LookupTruncated: false,
        LookupPending: false,
        Facets: [],
      };
    }

    const shouldPiggybackConversations = !this.IsProviderReady && !this.ActiveConversationId;
    let convsRes: GraphQLRunViewBatchItem | undefined;
    let stageCallCount = 0;

    const hydrateConversationIfReady = async (): Promise<void> => {
      if (
        !this.IsProviderReady &&
        convsRes?.Success &&
        convsRes.Results.length > 0 &&
        !this.ActiveConversationId &&
        startConvLoadSeq === this.conversationLoadSeq &&
        !isBraidingStale()
      ) {
        const latestConv = convsRes.Results[0];
        if (latestConv['ID']) {
          const nextConvId = String(latestConv['ID']);
          this.setActiveConversationSelection(nextConvId);
          const convSeq = this.conversationLoadSeq;
          this.ActiveConversationName = String(latestConv['Name'] ?? 'Active Conversation');
          await this.loadLightweightConversationMessages(nextConvId, hydrationSeq, convSeq);
        }
      }
    };

    if (this.PageSnapshot && BrowserContextEngine.Instance.GetContextRules().length > 0) {
      BrowserContextEngine.Instance.Configure({
        MetadataProvider: this.GraphQLProvider ?? this.Provider ?? null,
        ViewRunner: {
          RunViews: async (params) => {
            if (isBraidingStale()) {
              return params.map(() => ({
                Success: false,
                Results: [],
                TotalRowCount: 0,
              }));
            }
            stageCallCount += 1;
            const inputs: Array<{
              EntityName: string;
              ExtraFilter?: string;
              OrderBy?: string;
              MaxRows?: number;
            }> = params.map((p) => ({
              EntityName: p.EntityName ?? '',
              ExtraFilter: typeof p.ExtraFilter === 'string' ? p.ExtraFilter : undefined,
              OrderBy: typeof p.OrderBy === 'string' ? p.OrderBy : undefined,
              MaxRows: p.MaxRows,
            }));
            const appendConversations = stageCallCount === 1 && shouldPiggybackConversations;
            if (appendConversations) {
              inputs.push({
                EntityName: 'MJ: Conversations',
                ExtraFilter: '',
                OrderBy: '__mj_UpdatedAt DESC',
                MaxRows: 5,
              });
            }
            const batchRes = await this.runViewsViaGraphQL(inputs, hydrationSeq);
            if (!batchRes) {
              return params.map(() => ({
                Success: false,
                Results: [],
                TotalRowCount: 0,
              }));
            }
            if (appendConversations) {
              convsRes = batchRes[params.length];
            }
            return params.map((_, idx) => {
              const item = batchRes[idx];
              return {
                Success: Boolean(item?.Success),
                Results: item?.Results ?? [],
                RowPrimaryKeys: item?.RowPrimaryKeys,
                TotalRowCount: item?.TotalRowCount ?? 0,
                ErrorMessage: item?.ErrorMessage,
              };
            });
          },
        },
      });

      let braided: Awaited<ReturnType<typeof BrowserContextEngine.Instance.ResolveBraidedContext>>;
      try {
        braided = await BrowserContextEngine.Instance.ResolveBraidedContext(
          this.PageSnapshot,
          {
            ShouldQueryRule: (rule) => this.IsFacetEntityInstalled(rule.TargetEntityName),
            ShouldQueryEntity: (entityName) => this.IsFacetEntityInstalled(entityName),
            ShouldQueryFacet: (facet) => this.IsFacetEntityInstalled(facet.FacetEntityName),
            MetadataProvider: this.GraphQLProvider ?? this.Provider ?? null,
            ResolveEntityInfo: (entityName) => this.resolveEntityInfoForBraiding(entityName),
          }
        );
      } catch (err: unknown) {
        console.warn('[ExtensionSidePanel] BrowserContextEngine.ResolveBraidedContext failed:', err);
        if (isBraidingStale()) {
          return staleReturn();
        }
        dossier.MatchedInMJ = false;
        dossier.MatchedRecordID = null;
        dossier.MatchedEntityName = null;
        dossier.LookupError = err instanceof Error ? err.message : String(err);
        dossier.LookupTruncated = false;
        dossier.LookupPending = false;
        dossier.Facets = [];
        return dossier;
      }
      if (isBraidingStale()) {
        return staleReturn();
      }

      await hydrateConversationIfReady();
      if (isBraidingStale()) {
        return staleReturn();
      }

      if (braided.Matches.length > 0) {
        const primary =
          braided.Matches.find((m) => (m.Anchor.MatchConfidence ?? 'identity') === 'identity') ??
          braided.Matches[0];
        dossier.MatchedInMJ = true;
        dossier.MatchedRecordID = primary.Anchor.RecordID || null;
        dossier.MatchedEntityName = primary.Anchor.EntityName;
        dossier.MatchConfidence = primary.Anchor.MatchConfidence ?? 'identity';
        dossier.AmbiguousMatchCount = 0;
        dossier.LookupError = null;
        dossier.LookupTruncated = false;
        dossier.LookupPending = false;
        dossier.RuleName = primary.Anchor.RuleName;
        dossier.EntityType = primary.Anchor.EntityName;
        if (primary.Anchor.RecordDisplayName) {
          dossier.DisplayName = primary.Anchor.RecordDisplayName;
        }

        const facetGroups: LiveBraidedFacetGroup[] = [];
        for (const facetRes of primary.Facets) {
          if (facetRes.Items.length === 0 && !facetRes.ErrorMessage) {
            continue;
          }
          const friendlyFacetSub = this.GetFriendlyEntityLabel(facetRes.EntityName);
          const group: LiveBraidedFacetGroup = {
            App: facetRes.OpenAppSlug || `${this.PlatformDisplayName} App`,
            Header: facetRes.HeaderTitle,
            Badge: facetRes.ErrorMessage
              ? 'Unavailable'
              : `${facetRes.TotalCount} in ${this.PlatformDisplayName}`,
            ProviderKey: facetRes.ProviderKey,
            OpenAppSlug: facetRes.OpenAppSlug,
            FacetEntityName: facetRes.EntityName,
            ErrorMessage: facetRes.ErrorMessage,
            Items: facetRes.Items.map((item) => ({
              RecordID: item.RecordID,
              EntityName: facetRes.EntityName,
              Title: item.Title,
              Subtitle: item.Subtitle || friendlyFacetSub,
              Badge: item.Badge || `${this.PlatformDisplayName} Live`,
            })),
          };
          if (this.isFacetEnabledByConnectedApps(group)) {
            facetGroups.push(group);
          }
        }

        const extraDynamicFacets = await this.resolveEnabledDynamicEntityFacets(
          primary.Anchor.EntityName,
          dossier.TargetEntityName,
          primary.Anchor.RecordID,
          facetGroups,
          hydrationSeq,
          isBraidingStale
        );
        if (!isBraidingStale()) {
          dossier.Facets = [...facetGroups, ...extraDynamicFacets];
        }
      } else if (braided.LookupErrors && braided.LookupErrors.length > 0) {
        dossier.MatchedInMJ = false;
        dossier.MatchedRecordID = null;
        dossier.MatchedEntityName = null;
        dossier.MatchConfidence = undefined;
        dossier.AmbiguousMatchCount = 0;
        dossier.LookupError = braided.LookupErrors[0].ErrorMessage;
        dossier.LookupTruncated = false;
        dossier.LookupPending = false;
      } else if (braided.AmbiguousCandidates && braided.AmbiguousCandidates.length > 0) {
        dossier.MatchedInMJ = false;
        dossier.MatchedRecordID = null;
        dossier.MatchedEntityName = null;
        dossier.MatchConfidence = undefined;
        dossier.AmbiguousMatchCount = braided.AmbiguousCandidates[0].CandidateCount;
        dossier.LookupError = null;
        dossier.LookupTruncated = false;
        dossier.LookupPending = false;
      } else if (braided.TruncatedLookups && braided.TruncatedLookups.length > 0) {
        dossier.MatchedInMJ = false;
        dossier.MatchedRecordID = null;
        dossier.MatchedEntityName = null;
        dossier.MatchConfidence = undefined;
        dossier.AmbiguousMatchCount = 0;
        dossier.LookupError = null;
        dossier.LookupTruncated = true;
        dossier.LookupPending = false;
      } else {
        dossier.MatchConfidence = undefined;
        dossier.AmbiguousMatchCount = 0;
        dossier.LookupError = null;
        dossier.LookupTruncated = false;
        dossier.LookupPending = false;
      }
      return dossier;
    }

    const matchingRule = this.dynamicContextRules.find((r) => {
      const ruleEntity = r.EntityName || r.EntityResolution?.EntityName || '';
      return (
        r.RuleName === dossier.RuleName ||
        ruleEntity.toLowerCase().includes(dossier.TargetEntityName.toLowerCase())
      );
    });
    const candidateRuleEntity = matchingRule?.EntityName || matchingRule?.EntityResolution?.EntityName || '';
    const anchorEntity =
      (candidateRuleEntity && !candidateRuleEntity.startsWith('MJ:') ? candidateRuleEntity : '') ||
      dossier.TargetEntityName ||
      'Organizations';

    const anchorInstalled = this.IsFacetEntityInstalled(anchorEntity);
    const stage1Inputs: Array<{ EntityName: string; ExtraFilter?: string; OrderBy?: string; MaxRows?: number }> = [];
    const anchorInputIndex = anchorInstalled ? 0 : -1;
    if (anchorInstalled) {
      stage1Inputs.push({
        EntityName: anchorEntity,
        ExtraFilter: dossier.LookupFilter,
        MaxRows: 5,
      });
    }
    const convsInputIndex = shouldPiggybackConversations ? stage1Inputs.length : -1;
    if (shouldPiggybackConversations) {
      stage1Inputs.push({
        EntityName: 'MJ: Conversations',
        ExtraFilter: '',
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: 5,
      });
    }

    if (stage1Inputs.length === 0) {
      dossier.MatchedInMJ = false;
      dossier.MatchedRecordID = null;
      dossier.MatchedEntityName = null;
      dossier.LookupError = null;
      dossier.LookupTruncated = false;
      dossier.LookupPending = false;
      return dossier;
    }

    const stage1Res = await this.runViewsViaGraphQL(stage1Inputs, hydrationSeq);
    if (isBraidingStale()) {
      return staleReturn();
    }
    if (!stage1Res) {
      dossier.MatchedInMJ = false;
      dossier.MatchedRecordID = null;
      dossier.MatchedEntityName = null;
      dossier.LookupError = `Entity lookup failed for "${anchorEntity}".`;
      dossier.LookupTruncated = false;
      dossier.LookupPending = false;
      return dossier;
    }

    const anchorRes = anchorInputIndex >= 0 ? stage1Res[anchorInputIndex] : undefined;
    convsRes = convsInputIndex >= 0 ? stage1Res[convsInputIndex] : undefined;
    await hydrateConversationIfReady();
    if (isBraidingStale()) {
      return staleReturn();
    }

    if (anchorRes && !anchorRes.Success) {
      dossier.MatchedInMJ = false;
      dossier.MatchedRecordID = null;
      dossier.MatchedEntityName = null;
      dossier.LookupError = IsEntityNotFoundInMetadataError(anchorRes.ErrorMessage)
        ? null
        : anchorRes.ErrorMessage || `Entity lookup failed for "${anchorEntity}".`;
      dossier.LookupTruncated = false;
      dossier.LookupPending = false;
    } else if (anchorRes?.Success && anchorRes.Results.length > 0) {
      const matched = anchorRes.Results[0];
      const anchorEntityInfo = this.resolveEntityInfoForBraiding(anchorEntity);
      const resolvedKey = ResolveRecordKeyFromRow(
        matched,
        anchorEntityInfo,
        anchorRes.RowPrimaryKeys?.[0]
      );
      if (!resolvedKey) {
        dossier.MatchedInMJ = false;
        dossier.MatchedRecordID = null;
        dossier.MatchedEntityName = null;
        dossier.LookupError = `Could not resolve primary key for "${anchorEntity}" record returned by lookup.`;
        dossier.LookupTruncated = false;
        dossier.LookupPending = false;
        return dossier;
      }
      const matchedId = resolvedKey.RecordID;
      dossier.MatchedInMJ = true;
      dossier.MatchedRecordID = matchedId;
      dossier.MatchedEntityName = anchorEntity;
      dossier.LookupError = null;
      dossier.LookupTruncated = false;
      dossier.LookupPending = false;
      const recordName = matched['DisplayName'] || matched['Name'] || matched['FullName'];
      if (recordName) {
        dossier.DisplayName = String(recordName);
      }
      dossier.EntityType = anchorEntity;

      if (matchedId) {
        const dynamicGroups = await this.resolveEnabledDynamicEntityFacets(
          anchorEntity,
          dossier.TargetEntityName,
          matchedId,
          [],
          hydrationSeq,
          isBraidingStale
        );
        if (!isBraidingStale()) {
          dossier.Facets = dynamicGroups;
        }
      }
    } else {
      dossier.LookupError = null;
      dossier.LookupTruncated = Boolean(
        anchorRes?.Success && anchorRes.TotalRowCount > anchorRes.Results.length
      );
      dossier.LookupPending = false;
    }

    return dossier;
  }

  private async resolveEnabledDynamicEntityFacets(
    anchorEntity: string,
    targetEntityName: string,
    matchedId: string,
    existingGroups: LiveBraidedFacetGroup[],
    hydrationSeq: number,
    isBraidingStale: () => boolean
  ): Promise<LiveBraidedFacetGroup[]> {
    if (!matchedId || this.dynamicEntityFacets.length === 0) {
      return [];
    }
    const existingHeaders = new Set(existingGroups.map((g) => g.Header.toLowerCase()));
    const matchingFacets = this.dynamicEntityFacets.filter((f) => {
      const parent = f.AnchorEntityName || f.ParentEntityName || '';
      const parentMatches =
        parent === anchorEntity ||
        parent === targetEntityName ||
        anchorEntity.toLowerCase().endsWith(`: ${parent.toLowerCase()}`);
      if (!parentMatches) {
        return false;
      }
      const facetEntity = f.Query?.EntityName || f.FacetEntityName || f.RelatedEntityName || 'Records';
      if (!this.IsFacetEntityInstalled(facetEntity)) {
        return false;
      }
      const header = f.HeaderLabel || f.Title || facetEntity;
      if (existingHeaders.has(header.toLowerCase())) {
        return false;
      }
      return this.isDynamicEntityFacetPermittedByConnectedAppsAndPolicy(f);
    });

    if (matchingFacets.length === 0) {
      return [];
    }

    const safeId = EscapeSQLString(matchedId);
    const stage2Inputs = matchingFacets.map((f) => {
      const rawTemplate = f.Query?.FilterTemplate || f.ForeignKeyFilterTemplate || '';
      const filter = rawTemplate
        ? rawTemplate.replace(/\{\{?AnchorRecordID\}?\}/g, () => safeId)
        : f.ForeignKeyField
          ? `${f.ForeignKeyField} = '${safeId}'`
          : '';
      return {
        EntityName: f.Query?.EntityName || f.FacetEntityName || f.RelatedEntityName || 'People',
        ExtraFilter: filter,
        OrderBy: f.Query?.OrderBy || f.OrderBy || '',
        MaxRows: f.Query?.MaxRows || f.MaxRecords || 5,
      };
    });

    const stage2Res = await this.runViewsViaGraphQL(stage2Inputs, hydrationSeq);
    if (!stage2Res || isBraidingStale()) {
      return [];
    }

    const facetGroups: LiveBraidedFacetGroup[] = [];
    stage2Res.forEach((rv, idx) => {
      const spec = matchingFacets[idx];
      const facetEntity = spec.Query?.EntityName || spec.FacetEntityName || spec.RelatedEntityName || 'Records';
      const header = spec.HeaderLabel || spec.Title || facetEntity;
      if (!rv || !rv.Success) {
        if (IsEntityNotFoundInMetadataError(rv?.ErrorMessage)) {
          return;
        }
        const failedGroup: LiveBraidedFacetGroup = {
          App: spec.ApplicationName || spec.SourceApp || `${this.PlatformDisplayName} App`,
          Header: header,
          Badge: 'Unavailable',
          FacetKey: spec.Key,
          SourceApp: spec.SourceApp,
          HasExplicitSourceApp: spec.HasExplicitSourceApp,
          FacetEntityName: facetEntity,
          ErrorMessage: rv?.ErrorMessage || `Unable to load "${header}".`,
          Items: [],
        };
        if (this.isFacetEnabledByConnectedApps(failedGroup)) {
          facetGroups.push(failedGroup);
        }
        return;
      }
      if (rv.Results.length > 0) {
        const facetEntityInfo = this.resolveEntityInfoForBraiding(facetEntity);
        const group: LiveBraidedFacetGroup = {
          App: spec.ApplicationName || spec.SourceApp || `${this.PlatformDisplayName} App`,
          Header: header,
          Badge: `${rv.TotalRowCount} in ${this.PlatformDisplayName}`,
          FacetKey: spec.Key,
          SourceApp: spec.SourceApp,
          HasExplicitSourceApp: spec.HasExplicitSourceApp,
          FacetEntityName: facetEntity,
          Items: rv.Results.map((row, rowIdx) => {
            const resolvedFacetKey = ResolveRecordKeyFromRow(
              row,
              facetEntityInfo,
              rv.RowPrimaryKeys?.[rowIdx]
            );
            const recordId = resolvedFacetKey?.RecordID ?? '';
            const rawSub =
              (spec.SubtitleField ? row[spec.SubtitleField] : undefined) ??
              row['Status'] ??
              row['Title'] ??
              facetEntity;
            const rawBadge = spec.BadgeField ? row[spec.BadgeField] : undefined;
            return {
              RecordID: recordId,
              EntityName: facetEntity,
              Title: String(
                (spec.TitleField ? row[spec.TitleField] : undefined) ??
                  row['Name'] ??
                  row['FullName'] ??
                  row['Title'] ??
                  (recordId || 'Record')
              ),
              Subtitle: FormatBrowserFacetFieldValue(rawSub, undefined, spec.SubtitleField, row),
              Badge:
                rawBadge !== undefined && rawBadge !== null
                  ? FormatBrowserFacetFieldValue(rawBadge, undefined, spec.BadgeField, row)
                  : `${this.PlatformDisplayName} Live`,
            };
          }),
        };
        if (this.isFacetEnabledByConnectedApps(group)) {
          facetGroups.push(group);
        }
      }
    });
    return facetGroups;
  }

  private matchesOAuthRedirectTarget(rawUrl: string, expectedRedirectUri: string): boolean {
    try {
      const actual = new URL(rawUrl);
      const expected = new URL(expectedRedirectUri);
      const normalizePath = (p: string): string => p.replace(/\/+$/, '') || '/';
      return (
        actual.origin.toLowerCase() === expected.origin.toLowerCase() &&
        normalizePath(actual.pathname) === normalizePath(expected.pathname)
      );
    } catch {
      return false;
    }
  }

  private async handleOAuthRedirectUrl(rawUrl: string, sourceWindowId: number | null = null): Promise<void> {
    if (!this.pendingOAuthFlow || !this.matchesOAuthRedirectTarget(rawUrl, this.pendingOAuthFlow.redirectUri)) {
      return;
    }
    if (
      this.pendingOAuthFlow.windowId !== null &&
      sourceWindowId !== null &&
      sourceWindowId !== this.pendingOAuthFlow.windowId
    ) {
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return;
    }

    const queryParams = new URLSearchParams(parsed.search);
    const hashParams = new URLSearchParams(parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash);
    const code = queryParams.get('code') || hashParams.get('code');
    const oauthErr = queryParams.get('error') || hashParams.get('error');
    const returnedState = queryParams.get('state') || hashParams.get('state');

    if (!code && !oauthErr) {
      return;
    }

    const flow = this.pendingOAuthFlow;
    if (!returnedState || returnedState !== flow.state) {
      this.showToast('OAuth Sign-In rejected: state parameter mismatch.');
      this.cdr.markForCheck();
      return;
    }

    const startSignOutEpoch = this.signOutEpoch;
    if (flow.signOutEpoch !== startSignOutEpoch) {
      this.pendingOAuthFlow = null;
      return;
    }

    this.pendingOAuthFlow = null;

    const chromeApi = this.getChromeApi();
    if (flow.windowId && chromeApi?.windows?.remove) {
      void chromeApi.windows.remove(flow.windowId).catch(() => {});
    }

    if (oauthErr) {
      this.showToast(`OAuth Sign-In error: ${oauthErr}`);
      return;
    }

    if (code) {
      try {
        const body = new URLSearchParams({
          client_id: flow.clientId,
          grant_type: 'authorization_code',
          code,
          redirect_uri: flow.redirectUri,
          code_verifier: flow.codeVerifier,
        });
        const resp = await fetch(flow.tokenEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        if (startSignOutEpoch !== this.signOutEpoch) {
          return;
        }
        const tokenData = (await resp.json()) as {
          id_token?: string;
          access_token?: string;
          error?: string;
          error_description?: string;
        };
        if (startSignOutEpoch !== this.signOutEpoch) {
          return;
        }
        const jwt = tokenData.id_token || tokenData.access_token;
        if (jwt) {
          this.manualAuthSessionSeq += 1;
          const claims = this.decodeJwtClaims(jwt);
          await this.applyAuthenticatedSession({
            Provider: flow.provider,
            IdToken: jwt,
            AccessToken: tokenData.access_token,
            UserName: claims.name || claims.preferred_username || 'Signed-In User',
            Email: claims.email || '',
          });
          if (startSignOutEpoch === this.signOutEpoch) {
            this.showToast(`Signed in via ${flow.provider.toUpperCase()}!`);
          }
        } else {
          this.showToast(`Token exchange error: ${tokenData.error_description || tokenData.error || 'No token'}`);
        }
      } catch (err) {
        if (startSignOutEpoch !== this.signOutEpoch) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.showToast(`PKCE token exchange failed: ${msg}`);
      }
    }
  }

  private async captureCurrentWindowId(): Promise<void> {
    if (this.activeWindowId !== null) {
      return;
    }
    const chromeApi = this.getChromeApi();
    if (!chromeApi) {
      return;
    }
    if (typeof chromeApi.windows?.getCurrent === 'function') {
      try {
        const currentWin = await chromeApi.windows.getCurrent();
        if (typeof currentWin?.id === 'number' && this.activeWindowId === null) {
          this.activeWindowId = currentWin.id;
          return;
        }
      } catch {
        // Fall through to tabs.query
      }
    }
    if (typeof chromeApi.tabs?.query === 'function') {
      try {
        const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
        if (typeof tabs[0]?.windowId === 'number' && this.activeWindowId === null) {
          this.activeWindowId = tabs[0].windowId;
        }
      } catch {
        // Ignore window lookup errors
      }
    }
  }

  /**
   * Resolves the active HTTP(S) web tab strictly within the current browser window.
   * Keeps preference persistence isolated from background-tab fallbacks so switching to a
   * non-web internal page (e.g. `chrome://newtab/`) never mutates a background domain's policy.
   */
  private async resolveCurrentWindowActiveWebTabTarget(): Promise<{
    TabId: number;
    TabUrl: string;
  } | null> {
    const chromeApi = this.getChromeApi();
    if (!chromeApi?.tabs) {
      return null;
    }

    const tabs = await chromeApi.tabs.query({ active: true, currentWindow: true });
    if (typeof tabs[0]?.windowId === 'number' && this.activeWindowId === null) {
      this.activeWindowId = tabs[0].windowId;
    }
    const targetTab = tabs.find(
      (t) =>
        typeof t.id === 'number' &&
        typeof t.url === 'string' &&
        (t.url.startsWith('http://') || t.url.startsWith('https://')) &&
        Boolean(this.extractHostnameSafe(t.url))
    );
    if (!targetTab?.id || !targetTab.url) {
      if (this.activeWindowId === null) {
        await this.captureCurrentWindowId();
      }
      return null;
    }
    if (typeof targetTab.windowId === 'number') {
      this.activeWindowId = targetTab.windowId;
    }
    return { TabId: targetTab.id, TabUrl: targetTab.url };
  }

  private notifyActiveTabNavigation(tabId: number | null, normalizedUrl: string | null): void {
    for (const observer of this.activeTabNavObservers) {
      observer({ TabId: tabId, Url: normalizedUrl });
    }
  }

  private isDispatchGuardBlocked(
    tabId: number | null,
    executionGuard?: BrowserExecutionGuard,
    targetUrl?: string | null
  ): boolean {
    if (!executionGuard) {
      return false;
    }
    if (executionGuard.IsCancelled?.()) {
      return true;
    }
    if (
      executionGuard.ExpectedTabId !== undefined &&
      ((tabId !== null && tabId !== executionGuard.ExpectedTabId) ||
        (this.ActiveTabId !== null && this.ActiveTabId !== executionGuard.ExpectedTabId))
    ) {
      return true;
    }
    if (executionGuard.ExpectedUrl) {
      const normalizedTargetUrl = this.normalizeUrlForNavigation(targetUrl);
      if (normalizedTargetUrl && normalizedTargetUrl !== executionGuard.ExpectedUrl) {
        return true;
      }
      const currentKnownUrl = this.getCurrentPageIdentityUrl();
      if (currentKnownUrl && currentKnownUrl !== executionGuard.ExpectedUrl) {
        return true;
      }
    }
    return false;
  }

  private async sendMessageToTab<TResponse>(
    tabId: number,
    tabUrl: string | undefined,
    type: string,
    payload: Record<string, string | number | boolean | undefined>,
    executionGuard?: BrowserExecutionGuard
  ): Promise<{
    TabId: number | null;
    TabUrl: string | null;
    Response: TResponse | null;
    HostPermissionRequired?: boolean;
  }> {
    const chromeApi = this.getChromeApi();
    if (!chromeApi?.tabs || this.isDispatchGuardBlocked(tabId, executionGuard, tabUrl)) {
      return { TabId: null, TabUrl: null, Response: null };
    }

    try {
      const response = await chromeApi.tabs.sendMessage<TResponse>(
        tabId,
        { Type: type, Payload: payload },
        { frameId: 0 }
      );
      return { TabId: tabId, TabUrl: tabUrl ?? null, Response: response };
    } catch {
      if (
        !this.isDispatchGuardBlocked(tabId, executionGuard, tabUrl) &&
        chromeApi.scripting &&
        tabUrl &&
        /^https?:\/\//.test(tabUrl)
      ) {
        try {
          await chromeApi.scripting.executeScript({
            target: { tabId },
            files: ['content-script.js'],
          });
          // Recheck cancellation, tab identity, and page identity after async content-script reinjection
          if (this.isDispatchGuardBlocked(tabId, executionGuard, tabUrl)) {
            return { TabId: null, TabUrl: null, Response: null };
          }
          if (executionGuard) {
            const expectedDispatchUrl =
              executionGuard.ExpectedUrl ?? this.normalizeUrlForNavigation(tabUrl);
            if (typeof chromeApi.tabs.get === 'function') {
              const liveTab = await chromeApi.tabs.get(tabId);
              const liveUrl = this.normalizeUrlForNavigation(liveTab?.url);
              if (
                !liveTab ||
                liveTab.id !== tabId ||
                liveTab.active === false ||
                (this.activeWindowId !== null &&
                  typeof liveTab.windowId === 'number' &&
                  liveTab.windowId !== this.activeWindowId) ||
                (expectedDispatchUrl && (!liveUrl || liveUrl !== expectedDispatchUrl)) ||
                this.isDispatchGuardBlocked(tabId, executionGuard, liveTab.url ?? tabUrl)
              ) {
                return { TabId: null, TabUrl: null, Response: null };
              }
            } else if (typeof chromeApi.tabs.query === 'function') {
              const liveTarget = await this.resolveCurrentWindowActiveWebTabTarget();
              if (
                !liveTarget ||
                liveTarget.TabId !== tabId ||
                (expectedDispatchUrl &&
                  this.normalizeUrlForNavigation(liveTarget.TabUrl) !== expectedDispatchUrl) ||
                this.isDispatchGuardBlocked(liveTarget.TabId, executionGuard, liveTarget.TabUrl)
              ) {
                return { TabId: null, TabUrl: null, Response: null };
              }
            } else {
              return { TabId: null, TabUrl: null, Response: null };
            }
          }
          const response = await chromeApi.tabs.sendMessage<TResponse>(
            tabId,
            { Type: type, Payload: payload },
            { frameId: 0 }
          );
          return { TabId: tabId, TabUrl: tabUrl ?? null, Response: response };
        } catch (injectErr) {
          const hostPermRequired = await this.isMissingHostPermissionFailure(tabUrl, injectErr);
          return {
            TabId: tabId,
            TabUrl: tabUrl ?? null,
            Response: null,
            ...(hostPermRequired ? { HostPermissionRequired: true } : {}),
          };
        }
      }
      return { TabId: tabId, TabUrl: tabUrl ?? null, Response: null };
    }
  }

  private async sendToActiveTabWithMeta<TResponse>(
    type: string,
    payload: Record<string, string | number | boolean | undefined>,
    executionGuard?: BrowserExecutionGuard
  ): Promise<{ TabId: number | null; TabUrl: string | null; Response: TResponse | null }> {
    if (this.isDispatchGuardBlocked(null, executionGuard)) {
      return { TabId: null, TabUrl: null, Response: null };
    }
    const target = await this.resolveCurrentWindowActiveWebTabTarget();
    if (!target || this.isDispatchGuardBlocked(target.TabId, executionGuard, target.TabUrl)) {
      return { TabId: null, TabUrl: null, Response: null };
    }
    return this.sendMessageToTab<TResponse>(target.TabId, target.TabUrl, type, payload, executionGuard);
  }

  private async sendToActiveTab<TResponse>(
    type: string,
    payload: Record<string, string | number | boolean | undefined>,
    executionGuard?: BrowserExecutionGuard
  ): Promise<TResponse | null> {
    const result = await this.sendToActiveTabWithMeta<TResponse>(type, payload, executionGuard);
    if (result.TabId !== null && !this.isDispatchGuardBlocked(result.TabId, executionGuard, result.TabUrl)) {
      this.ActiveTabId = result.TabId;
    }
    return result.Response;
  }

  private isServerUrlAllowedByMdm(candidateUrl: string): boolean {
    if (!candidateUrl || !candidateUrl.trim()) {
      return false;
    }
    return ControlModeCascade.ResolveManagedServerUrlPolicy(
      candidateUrl,
      this.BrandProfile.DefaultServerUrl,
      this.ManagedPolicy
    ).ServerUrlAllowed;
  }

  private isValidHttpUrl(rawUrl: string): boolean {
    if (!rawUrl || !rawUrl.trim()) {
      return false;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  private getChromeApi(): ChromeExtensionNamespace | undefined {
    const win = (typeof window !== 'undefined' ? window : undefined) as SidePanelWindowGlobals | undefined;
    return win?.chrome ?? win?.browser;
  }

  private clearToastState(): void {
    this.ToastMessage = '';
    this.ToastUndoLabel = '';
    this.ToastUndoCallback = null;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
  }

  private hasLoadedProviderMetadata(): boolean {
    if (!this.IsProviderReady) {
      return false;
    }
    try {
      const md = this.ProviderToUse;
      if (!md || typeof md.EntityByName !== 'function') {
        return false;
      }
      if (Array.isArray(md.Entities)) {
        return md.Entities.length > 0;
      }
      return Boolean(this.Provider || this.GraphQLProvider);
    } catch {
      return false;
    }
  }

  public IsFacetEntityInstalled(entityName: string): boolean {
    if (!this.hasLoadedProviderMetadata()) {
      return true;
    }
    const trimmed = (entityName || '').trim();
    if (!trimmed) {
      return false;
    }
    try {
      return Boolean(this.ProviderToUse.EntityByName(trimmed));
    } catch {
      return true;
    }
  }

  public IsProviderFacetInstalled(providerKeyOrSlug: string, headerTitle?: string): boolean {
    const targetLower = (providerKeyOrSlug || '').trim().toLowerCase();
    if (!targetLower) {
      return false;
    }
    const headerLower = (headerTitle || '').trim().toLowerCase();
    const providers = ExtensionContextProviderRegistry.Instance.DiscoverRegisteredProviders();
    const matchingFacets = providers
      .filter(
        (p) =>
          p.ProviderKey.toLowerCase() === targetLower || p.OpenAppSlug.toLowerCase() === targetLower
      )
      .flatMap((p) => {
        try {
          return p.GetEntityFacets();
        } catch (err: unknown) {
          console.warn(`[ExtensionSidePanel] Provider "${p.ProviderKey}" failed in GetEntityFacets:`, err);
          return [];
        }
      })
      .filter((f) => !headerLower || f.CardTemplate.HeaderTitle.toLowerCase() === headerLower);
    if (matchingFacets.length === 0) {
      return false;
    }
    return matchingFacets.some((f) => this.IsFacetEntityInstalled(f.FacetEntityName));
  }

  private collectDomSignalDescriptors(tabUrl?: string): {
    Descriptors: Array<{
      Source: 'DomCssSelector' | 'DomXPath';
      Selector: string;
      Attribute?: string;
      Key?: string;
    }>;
    Keys: Set<string>;
  } {
    const activeRules = BrowserContextEngine.Instance.GetContextRules();
    const descriptors: Array<{
      Source: 'DomCssSelector' | 'DomXPath';
      Selector: string;
      Attribute?: string;
      Key?: string;
    }> = [];
    const seen = new Set<string>();
    for (const rule of activeRules) {
      if (tabUrl && !MatchesBrowserContextRuleUrl(tabUrl, rule)) {
        continue;
      }
      for (const sig of rule.Signals) {
        if (
          (sig.Source === 'DomCssSelector' || sig.Source === 'DomXPath') &&
          sig.SelectorOrPattern?.trim()
        ) {
          const selector = sig.SelectorOrPattern.trim();
          const attr = sig.Attribute?.trim() || undefined;
          const key = sig.Key?.trim() || undefined;
          const dedupeKey = `${sig.Source}|${selector}|${attr ?? ''}|${key ?? ''}`;
          if (seen.has(dedupeKey)) {
            continue;
          }
          seen.add(dedupeKey);
          descriptors.push({
            Source: sig.Source,
            Selector: selector,
            ...(attr ? { Attribute: attr } : {}),
            ...(key ? { Key: key } : {}),
          });
        }
      }
    }
    return { Descriptors: descriptors, Keys: seen };
  }

  private needsFreshDomSignalScanForSnapshot(snapshotUrl: string | null | undefined): boolean {
    const neededKeys = this.collectDomSignalDescriptors(snapshotUrl ?? undefined).Keys;
    if (neededKeys.size === 0) {
      return false;
    }
    for (const key of neededKeys) {
      if (!this.committedSnapshotSignalSelectorKeys.has(key)) {
        return true;
      }
    }
    return false;
  }

  private buildGetPageStatePayloadWithKeys(tabUrl?: string): {
    Payload: Record<string, string | number | boolean | undefined>;
    DescriptorKeys: Set<string>;
  } {
    const { Descriptors, Keys } = this.collectDomSignalDescriptors(tabUrl);
    if (Descriptors.length === 0) {
      return { Payload: {}, DescriptorKeys: Keys };
    }
    return {
      Payload: { SignalSelectorsJson: JSON.stringify(Descriptors) },
      DescriptorKeys: Keys,
    };
  }

  private buildGetPageStatePayload(
    tabUrl?: string
  ): Record<string, string | number | boolean | undefined> {
    return this.buildGetPageStatePayloadWithKeys(tabUrl).Payload;
  }

  private runInAngularZone(fn: () => void): void {
    if (this.ngZone && !NgZone.isInAngularZone()) {
      this.ngZone.run(fn);
    } else {
      fn();
    }
  }

  private showToast(
    message: string,
    options?: { UndoLabel?: string; OnUndo?: () => void; DurationMs?: number }
  ): void {
    this.runInAngularZone(() => {
      this.ToastMessage = message;
      const activeHandle = this.activeUndoCaptureHandle?.CanUndo()
        ? this.activeUndoCaptureHandle
        : null;
      if (options?.UndoLabel && options?.OnUndo) {
        this.ToastUndoLabel = options.UndoLabel;
        this.ToastUndoCallback = options.OnUndo;
      } else if (activeHandle) {
        this.ToastUndoLabel = 'Undo';
        this.ToastUndoCallback = () => {
          activeHandle.Undo();
        };
      } else {
        this.ToastUndoLabel = '';
        this.ToastUndoCallback = null;
      }
      if (this.toastTimer) {
        clearTimeout(this.toastTimer);
      }
      const duration = options?.DurationMs ?? 3800;
      this.toastTimer = setTimeout(() => {
        this.runInAngularZone(() => {
          const stillUndoable = this.activeUndoCaptureHandle?.CanUndo()
            ? this.activeUndoCaptureHandle
            : null;
          if (stillUndoable && !(options?.UndoLabel && options?.OnUndo)) {
            const remainingMs = Math.max(
              250,
              Date.parse(stillUndoable.Draft.UndoExpiresAtIso) - Date.now()
            );
            this.showToast(
              `Queued for Inbox (${stillUndoable.Draft.VisibilityLabel}) · Undo pending`,
              {
                UndoLabel: 'Undo',
                OnUndo: () => {
                  stillUndoable.Undo();
                },
                DurationMs: remainingMs,
              }
            );
            return;
          }
          this.clearToastState();
          this.cdr.markForCheck();
        });
      }, duration);
      this.cdr.markForCheck();
    });
  }

  private base64UrlEncode(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  private async generatePkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }> {
    const randomBytes = new Uint8Array(32);
    crypto.getRandomValues(randomBytes);
    const codeVerifier = this.base64UrlEncode(randomBytes);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    const codeChallenge = this.base64UrlEncode(new Uint8Array(digest));
    return { codeVerifier, codeChallenge };
  }

  private isJwtExpired(jwt: string, bufferSeconds = 30): boolean {
    const claims = this.decodeJwtClaims(jwt);
    if (typeof claims.exp === 'number' && claims.exp > 0) {
      return claims.exp * 1000 < Date.now() + bufferSeconds * 1000;
    }
    return false;
  }

  private decodeJwtClaims(jwt: string): {
    sub?: string;
    name?: string;
    preferred_username?: string;
    nickname?: string;
    email?: string;
    exp?: number;
  } {
    try {
      const parts = jwt.split('.');
      if (parts.length < 2) {
        return {};
      }
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(
        atob(base64)
          .split('')
          .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      );
      return JSON.parse(json) as {
        sub?: string;
        name?: string;
        preferred_username?: string;
        nickname?: string;
        email?: string;
        exp?: number;
      };
    } catch {
      return {};
    }
  }
}
