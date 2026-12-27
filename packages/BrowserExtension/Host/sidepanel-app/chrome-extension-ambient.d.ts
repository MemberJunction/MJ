/**
 * @fileoverview Ambient Chromium Manifest V3 WebExtension API declarations
 * (`chrome.tabs`, `chrome.windows`, `chrome.scripting`, `chrome.storage`, `chrome.runtime`)
 * and `window` host globals for the standalone Angular 21 Side Panel application.
 *
 * Strictly typed (zero `any` types). Property names follow the W3C / Chromium WebExtensions runtime contract.
 */

import type {
  EnterpriseManagedPolicy,
  ExtensionBrandProfile,
  ExtensionRunPrivacyMode,
  ExtensionSessionHandoffPayload,
  InboxCaptureDraft,
  PreActSupervisorHook,
} from '@memberjunction/browser-extension-core';
import type { PersistedAuthSession } from './chrome-extension-types';

/**
 * Subset of `chrome.tabs.Tab` metadata exposed to the Side Panel host.
 */
export interface ChromeTabInfo {
  id?: number;
  url?: string;
  title?: string;
  active?: boolean;
  windowId?: number;
}

/**
 * Subset of `chrome.tabs.OnUpdatedChangeInfo` passed to tab update listeners.
 */
export interface ChromeTabChangeInfo {
  status?: string;
  url?: string;
}

/**
 * Payload emitted by `chrome.tabs.onActivated` listeners.
 */
export interface ChromeTabActiveInfo {
  tabId: number;
  windowId: number;
}

/**
 * Options accepted by `chrome.tabs.sendMessage`.
 */
export interface ChromeSendMessageOptions {
  frameId?: number;
}

/**
 * Subset of `chrome.windows.Window` returned when creating popup or OAuth windows.
 */
export interface ChromeWindowCreateResult {
  id?: number;
  tabs?: ChromeTabInfo[];
}

/**
 * Strongly typed `chrome.tabs` Manifest V3 WebExtension API surface.
 */
export interface ChromeTabsApi {
  query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<ChromeTabInfo[]>;
  get?(tabId: number): Promise<ChromeTabInfo>;
  sendMessage<TResponse>(
    tabId: number,
    message: { Type: string; Payload?: Record<string, string | number | boolean | undefined> },
    options?: ChromeSendMessageOptions
  ): Promise<TResponse>;
  create(createProperties: { url: string; active?: boolean }): Promise<ChromeTabInfo>;
  update(tabId: number, updateProperties: { active?: boolean; url?: string }): Promise<ChromeTabInfo>;
  remove(tabIds: number | number[]): Promise<void>;
  captureVisibleTab?(
    windowId: number | undefined,
    options: { format: 'jpeg' | 'png'; quality?: number }
  ): Promise<string>;
  onActivated?: {
    addListener(callback: (activeInfo: ChromeTabActiveInfo) => void): void;
  };
  onUpdated?: {
    addListener(callback: (tabId: number, changeInfo: ChromeTabChangeInfo, tab: ChromeTabInfo) => void): void;
  };
}

/**
 * Strongly typed `chrome.windows` Manifest V3 WebExtension API surface.
 */
export interface ChromeWindowsApi {
  getCurrent?(): Promise<ChromeWindowCreateResult>;
  create(createData: {
    url: string;
    type?: 'popup' | 'normal';
    width?: number;
    height?: number;
    focused?: boolean;
  }): Promise<ChromeWindowCreateResult>;
  remove(windowId: number): Promise<void>;
  onRemoved?: {
    addListener(callback: (windowId: number) => void): void;
    removeListener?(callback: (windowId: number) => void): void;
  };
}

/**
 * Target and script file list passed to `chrome.scripting.executeScript`.
 */
export interface ChromeScriptingFileInjection {
  target: { tabId: number };
  files: string[];
}

/**
 * Function injection descriptor passed to `chrome.scripting.executeScript`.
 */
export interface ChromeScriptingFuncInjection<TResult> {
  target: { tabId: number };
  world?: 'ISOLATED' | 'MAIN';
  func: () => TResult | Promise<TResult>;
}

/**
 * Per-frame result returned by `chrome.scripting.executeScript`.
 */
export interface ChromeScriptingInjectionResult<TResult> {
  frameId: number;
  result?: TResult;
}

/**
 * Strongly typed `chrome.scripting` Manifest V3 WebExtension API surface.
 */
export interface ChromeScriptingApi {
  executeScript(injection: ChromeScriptingFileInjection): Promise<Array<{ frameId: number }>>;
  executeScript<TResult>(
    injection: ChromeScriptingFuncInjection<TResult>
  ): Promise<Array<ChromeScriptingInjectionResult<TResult>>>;
}

/**
 * Session handoff record stored in `chrome.storage.local` under `mj_ext_handoff_session`.
 */
export interface PersistedHandoffSession extends Partial<ExtensionSessionHandoffPayload> {
  Origin?: string;
  IdToken?: string;
  GraphQLUrl?: string;
  RunPrivacyMode?: ExtensionRunPrivacyMode;
  /** Monotonic worker handoff generation assigned at service-worker ingress. */
  HandoffGeneration?: number;
  /** Authoritative publication channel marker used by the worker to prevent duplicate/superseded storage deliveries. */
  AuthoritativeEventChannel?: 'MJ_EXT_HANDOFF_COMMITTED';
  /** False while staged transiently before commit; side panel rejects uncommitted entries during bootstrap. */
  Committed?: boolean;
}

/**
 * Pending Unified Inbox capture persisted durably before starting the 10-second undo timer
 * so closing the Side Panel mid-window never loses the capture.
 */
export interface PersistedPendingInboxCapture {
  UserID: string;
  /** Normalized workspace scope key (`<normalizedUserId>@<normalizedServerUrl>`) isolating captures per server. */
  WorkspaceScopeKey: string;
  Draft: InboxCaptureDraft;
  /** Panel instance ID currently committing this entry, preventing cross-window duplicate saves. */
  ClaimedByInstanceId?: string;
  /** ISO-8601 timestamp when the commit claim was acquired. */
  ClaimedAtIso?: string;
}

/**
 * Explicit tombstone persisted when a pending Unified Inbox capture is undone or committed so
 * cross-panel recovery distinguishes intentional resolution from a missing storage entry.
 */
export interface PersistedInboxCaptureResolution {
  CaptureID: string;
  UserID: string;
  /** Normalized workspace scope key (`<normalizedUserId>@<normalizedServerUrl>`) isolating tombstones per server. */
  WorkspaceScopeKey: string;
  Resolution: 'undone' | 'committed' | 'failed';
  ResolvedAtIso: string;
}

/**
 * Typed key-value map persisted in `chrome.storage.local` / `chrome.storage.session` by the extension host.
 */
export interface ChromeStorageItems {
  mj_ext_auth_session?: PersistedAuthSession;
  mj_ext_handoff_session?: PersistedHandoffSession;
  mj_ext_theme_preference?: 'dark' | 'light';
  mj_ext_connected_apps_prefs?: Record<string, boolean>;
  mj_ext_pending_inbox_captures?: PersistedPendingInboxCapture[];
  mj_ext_resolved_inbox_captures?: PersistedInboxCaptureResolution[];
}

/**
 * Strongly typed `chrome.storage.managed` read-only enterprise MDM policy storage API.
 */
export interface ChromeStorageManagedApi {
  get(
    keys: string | string[] | null,
    callback: (items: Partial<EnterpriseManagedPolicy>) => void
  ): void;
}

/**
 * Change record delivered to `chrome.storage.onChanged` listeners.
 */
export interface ChromeStorageChangeEntry {
  oldValue?: unknown;
  newValue?: unknown;
}

/**
 * Strongly typed `chrome.storage.local` area API surface.
 */
export interface ChromeStorageAreaApi {
  get(keys: string[], callback: (items: ChromeStorageItems) => void): void;
  set(items: ChromeStorageItems, callback?: () => void): void;
  remove(keys: string | string[], callback?: () => void): void;
}

/**
 * Strongly typed `chrome.identity` Manifest V3 OAuth redirect and WebAuthFlow API surface.
 */
export interface ChromeIdentityApi {
  getRedirectURL(path?: string): string;
  launchWebAuthFlow?(
    details: { url: string; interactive?: boolean },
    callback?: (responseUrl?: string) => void
  ): Promise<string | undefined>;
}

/**
 * Strongly typed `chrome.permissions` Manifest V3 optional permissions and host origins API surface.
 */
export interface ChromePermissionsApi {
  contains?(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  request?(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
}

/**
 * Sender metadata supplied to `chrome.runtime.onMessage` listeners.
 */
export interface ChromeRuntimeSender {
  tab?: ChromeTabInfo;
  frameId?: number;
  url?: string;
}

/**
 * Inbound runtime message envelope exchanged between background, content script, and Side Panel.
 */
export interface ChromeRuntimeInboundMessage {
  Type?: string;
  Reason?: 'activated' | 'updated';
  Active?: boolean;
  TabId?: number;
  WindowId?: number;
  Status?: string;
  Url?: string;
  Granted?: boolean;
  ErrorMessage?: string;
  Payload?: {
    SessionID?: string;
    LastSessionID?: string;
    ConversationID?: string;
    AgentID?: string;
    HostOrigin?: string;
    Origin?: string;
    IdToken?: string;
    GraphQLUrl?: string;
    RunPrivacyMode?: ExtensionRunPrivacyMode;
    HandoffGeneration?: number;
    AuthoritativeEventChannel?: 'MJ_EXT_HANDOFF_COMMITTED';
  };
}

/**
 * Callback signature registered with `chrome.runtime.onMessage.addListener`.
 */
export type ChromeRuntimeMessageListener = (
  message: ChromeRuntimeInboundMessage,
  sender: ChromeRuntimeSender,
  sendResponse: (response: { Received: boolean; RunPrivacyMode?: ExtensionRunPrivacyMode }) => void
) => boolean | void;

/**
 * Subset of `chrome.runtime.getManifest()` MV3 manifest metadata inspected by the Side Panel host.
 */
export interface ChromeExtensionManifest {
  manifest_version?: number;
  name?: string;
  version?: string;
  permissions?: string[];
  optional_permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
}

/**
 * Strongly typed `chrome.runtime` Manifest V3 WebExtension API surface.
 */
export interface ChromeRuntimeApi {
  lastError?: { message?: string };
  getManifest?: () => ChromeExtensionManifest;
  getURL?: (path: string) => string;
  sendMessage?: <TResponse = unknown>(
    message: ChromeRuntimeInboundMessage | Record<string, unknown>
  ) => Promise<TResponse> | void;
  onMessage?: {
    addListener(callback: ChromeRuntimeMessageListener): void;
    removeListener?(callback: ChromeRuntimeMessageListener): void;
  };
}

/**
 * Composite ambient `chrome` extension namespace available inside the Side Panel runtime.
 */
export interface ChromeExtensionNamespace {
  tabs?: ChromeTabsApi;
  windows?: ChromeWindowsApi;
  scripting?: ChromeScriptingApi;
  identity?: ChromeIdentityApi;
  permissions?: ChromePermissionsApi;
  storage?: {
    local?: ChromeStorageAreaApi;
    session?: ChromeStorageAreaApi;
    managed?: ChromeStorageManagedApi;
    onChanged?: {
      addListener(
        callback: (
          changes: Record<string, ChromeStorageChangeEntry>,
          areaName: string
        ) => void
      ): void;
    };
  };
  runtime?: ChromeRuntimeApi;
}

/**
 * Window globals injected by `brand-config.js` and the browser extension host environment.
 */
export interface SidePanelWindowGlobals {
  __MJ_EXTENSION_BRAND_PROFILE__?: ExtensionBrandProfile;
  __MJ_EXTENSION_PRE_ACT_SUPERVISOR_HOOK__?: PreActSupervisorHook | null;
  __MJ_EXTENSION_SET_PRE_ACT_SUPERVISOR__?: (hook: PreActSupervisorHook | null) => void;
  chrome?: ChromeExtensionNamespace;
  browser?: ChromeExtensionNamespace;
}
