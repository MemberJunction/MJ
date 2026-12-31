import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as SecureStore from 'expo-secure-store';
import {
    BaseEngineRegistry,
    LocalCacheManager,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type PublicAuthProviderInfo,
    type UserInfo,
} from '@memberjunction/core';
import { QueryEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { ConversationsRuntime, MentionAutocomplete } from '@memberjunction/conversations-runtime';
import { UUIDsEqual } from '@memberjunction/global';
import {
    GraphQLDataProvider,
    GraphQLProviderConfigData,
    setupGraphQLClient,
} from '@memberjunction/graphql-dataprovider';
import { Env } from '@/config/env';
import { ResolveAppVersion } from '@/config/app-version';
import type { ThemeLogos } from '@memberjunction/theme-engine';
import {
    DoesDevTokenMatchServer,
    ParseStoredDevToken,
    SerializeStoredDevToken,
} from '@/auth/dev-token-store';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import {
    AreSameMobileServerEndpoints,
    BuildMobileApiBaseUrl,
    MobileRuntimeBrandCoordinator,
    type MobileClientVersionPolicy,
    type MobileScopedLoginScreen,
    type StampedMobileBrandConfig,
} from '@/brand/runtime-brand-hydration';
import {
    ClearPersistedTier1ServerOverride,
    LoadPersistedTier1ServerOverride,
    SavePersistedTier1ServerOverride,
} from '@/brand/tier1-server-persistence';
import { MobileApprovalsStore } from '@/components/home/approvals-store';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { MobileCalendarStore } from '@/calendar/calendar-store';
import {
    FlushMobileInboxUserSettings,
    ResetMobileInboxUserSettingsWriter,
} from '@/data/services/mobile-inbox-user-settings';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { MobileSchedulingStore } from '@/scheduling/scheduling-store';
import { UseTheme } from '@/theme/ThemeContext';
import { EndAuth0Session } from '@/auth/auth0-session';
import { MarkFreshLoginRequired } from '@/auth/fresh-login';
import {
    ClearAuth0Tokens,
    DoesAuth0TokenMatchServer,
    GetValidAuth0IdToken,
    IsAuth0Expired,
    LoadAuth0Tokens,
    PersistAuth0Tokens,
    type Auth0Tokens,
} from '@/auth/auth0';
import {
    ClearStoredTokens as clearMsalTokens,
    DoesMsalTokenMatchServer,
    GetValidIdToken as getValidMsalIdToken,
    IsExpired as isMsalExpired,
    LoadStoredTokens as loadMsalTokens,
    type MJAuthTokens,
} from '@/auth/msal';
import { ResetMentionCaches } from '@/data/mention-display';
import { Clear as clearOfflineQueue } from '@/data/offline-queue';
import { CancelReplay } from '@/data/offline-sync';
import { ClearPendingChatHandoff } from '@/data/pending-chat-handoff';
import {
    ClearUserScopedPreferences,
    GetLastPreferenceOwnerUserId,
    HydratePreferencesFromUserSettings,
} from '@/data/preferences';
import { ResetModalityCache } from '@/data/services/attachment-storage';
import {
    CreateMobileAttachmentUploadService,
    ResolveAttachmentApiBaseUrl,
    type AttachmentUploadService,
} from '@/data/services/attachment-upload-service';
import { UnregisterDeviceToken } from '@/data/services/notifications';
import { MMKVStorageProvider } from '@/providers/mmkv-storage-provider';
import { SetTelemetryAuthTokenProvider } from '@/telemetry/boot-telemetry';
import { CrashTelemetry } from '@/telemetry/crash-telemetry';

let mobileStorageSingleton: MMKVStorageProvider | null = null;

/** Upper bound on best-effort push-token unregistration during sign-out so an unreachable MJAPI never wedges BootGate's escape hatch. */
const SIGN_OUT_UNREGISTER_TIMEOUT_MS = 3_000;

/**
 * Best-effort push-token unregistration bounded by a short timeout so an unreachable
 * MJAPI cannot wedge `signOut()` (which `BootGate` relies on as its escape hatch).
 */
async function unregisterPushTokenWithTimeout(): Promise<void> {
    let timerId: ReturnType<typeof setTimeout> | null = null;
    try {
        await Promise.race([
            UnregisterDeviceToken().catch(() => undefined),
            new Promise<void>((resolve) => {
                timerId = setTimeout(resolve, SIGN_OUT_UNREGISTER_TIMEOUT_MS);
            }),
        ]);
    } finally {
        if (timerId !== null) {
            clearTimeout(timerId);
        }
    }
}

/**
 * Returns the process-wide {@link MMKVStorageProvider} backing MJ's local cache
 * (`LocalCacheManager` and `GraphQLDataProvider.LocalStorageProvider`) on React Native.
 */
export function GetMobileLocalStorageProvider(): MMKVStorageProvider {
    if (!mobileStorageSingleton) {
        mobileStorageSingleton = new MMKVStorageProvider();
    }
    return mobileStorageSingleton;
}

/**
 * React Native `GraphQLDataProvider` subclass backed by {@link MMKVStorageProvider} so
 * both metadata snapshots and `LocalCacheManager` persist cleanly across app restarts.
 */
class MobileGraphQLDataProvider extends GraphQLDataProvider {
    public override get LocalStorageProvider(): ILocalStorageProvider {
        return GetMobileLocalStorageProvider();
    }

    /** Saves the metadata snapshot, except from sign-out until the next sign-in completes (see {@link stopMetadataSaves}). */
    public override async SaveLocalMetadataToStorage(): Promise<void> {
        if (!metadataSavesAllowed) {
            return;
        }
        const save = super.SaveLocalMetadataToStorage();
        metadataSavesInProgress.add(save);
        try {
            await save;
        } finally {
            metadataSavesInProgress.delete(save);
        }
    }
}

/**
 * False from sign-out until the next sign-in completes. Until then the metadata in memory can still be the
 * signed-out session's. This is not per provider because there is only one: `new MobileGraphQLDataProvider()`
 * returns the existing `GraphQLDataProvider` singleton.
 */
let metadataSavesAllowed = true;
const metadataSavesInProgress = new Set<Promise<void>>();

/**
 * Stops the signed-out session from writing its metadata back to storage after sign-out wipes it. That covers a
 * save waiting on its timer, one already running, and one an abandoned sign-in makes when it finishes late.
 */
async function stopMetadataSaves(provider: MobileGraphQLDataProvider | null): Promise<void> {
    metadataSavesAllowed = false;
    provider?.CancelPendingMetadataStorageSave();
    await Promise.allSettled(metadataSavesInProgress);
}

/** Lets a completed sign-in save its metadata again, and saves what was held back while it was signing in. */
function resumeMetadataSaves(provider: MobileGraphQLDataProvider): void {
    if (metadataSavesAllowed) {
        return;
    }
    metadataSavesAllowed = true;
    provider.ScheduleSaveLocalMetadataToStorage();
}

let mobileGraphQLProviderSingleton: MobileGraphQLDataProvider | null = null;

interface CompletedBootIdentity {
    readonly ServerUrl: string;
    readonly UserId: string | null;
}

/**
 * Tracks the server URL and user ID of the last completed boot in this process so
 * Tier 1 workspace switches or account switches without an app relaunch force a full
 * metadata reload and reload all cached BaseEngine singletons for the new workspace/user.
 */
let lastCompletedBootIdentity: CompletedBootIdentity | null = null;

/**
 * Tracks the most recent boot attempt and whether process-wide singletons (`GraphQLDataProvider`,
 * `StartupManager`, `BaseEngine` instances) may hold dirty state from an aborted, timed-out, or
 * failed boot so the next boot always forces a clean metadata + engine reload.
 */
let lastAttemptedBootIdentity: CompletedBootIdentity | null = null;
let processStateDirty = false;

/** Resets process-level boot identity and provider singleton state (for deterministic unit/integration tests). */
export function ResetLastCompletedBootIdentityForTesting(): void {
    lastCompletedBootIdentity = null;
    lastAttemptedBootIdentity = null;
    processStateDirty = false;
    metadataSavesAllowed = true;
    mobileGraphQLProviderSingleton = null;
}

function areSameBootUserIds(a: string | null | undefined, b: string | null | undefined): boolean {
    const cleanA = a?.trim() ?? '';
    const cleanB = b?.trim() ?? '';
    if (!cleanA && !cleanB) {
        return true;
    }
    if (!cleanA || !cleanB) {
        return false;
    }
    return UUIDsEqual(cleanA, cleanB);
}

interface EnginePropertyConfigLike {
    readonly Type?: string;
    readonly EntityName?: string;
    readonly Entities?: readonly string[];
    readonly PropertyName?: string;
}

interface EngineDataMapEntryLike {
    readonly data?: unknown[];
    readonly loadedSuccessfully?: boolean;
    readonly permissionDenied?: boolean;
    readonly readDenied?: boolean;
}

interface RefreshableEngineLike {
    readonly Loaded?: boolean;
    readonly ReadonlyConfigs?: ReadonlyArray<EnginePropertyConfigLike>;
    readonly Configs?: ReadonlyArray<EnginePropertyConfigLike>;
    readonly DataMapEntries?: ReadonlyMap<string, EngineDataMapEntryLike>;
    IsPropertyLoaded?: (propertyName: string) => boolean;
    IsPropertyPermissionConstrained?: (propertyName: string) => boolean;
    Config?: (
        forceRefresh?: boolean,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ) => Promise<unknown>;
    RefreshAllItems?: () => Promise<void>;
}

function getEngineConfigs(engine: RefreshableEngineLike): ReadonlyArray<EnginePropertyConfigLike> {
    if (Array.isArray(engine.ReadonlyConfigs)) {
        return engine.ReadonlyConfigs;
    }
    if (Array.isArray(engine.Configs)) {
        return engine.Configs;
    }
    return [];
}

function hasLoadedOrCachedEngineState(engine: RefreshableEngineLike): boolean {
    if (engine.Loaded === true) {
        return true;
    }
    if (engine.DataMapEntries) {
        for (const entry of engine.DataMapEntries.values()) {
            if (entry.loadedSuccessfully || (Array.isArray(entry.data) && entry.data.length > 0)) {
                return true;
            }
        }
    }
    const configs = getEngineConfigs(engine);
    const record = engine as unknown as Record<string, unknown>;
    for (const cfg of configs) {
        const propName = cfg.PropertyName?.trim();
        if (propName && Array.isArray(record[propName]) && (record[propName] as unknown[]).length > 0) {
            return true;
        }
    }
    return false;
}

function clearStaleEngineProperties(engine: RefreshableEngineLike): void {
    const configs = getEngineConfigs(engine);
    const record = engine as unknown as Record<string, unknown>;
    for (const cfg of configs) {
        const propName = cfg.PropertyName?.trim();
        if (!propName || !(propName in record)) {
            continue;
        }
        const currentVal = record[propName];
        if (Array.isArray(currentVal)) {
            record[propName] = [];
        } else if (currentVal !== null && typeof currentVal === 'object') {
            record[propName] = null;
        }
    }
}

/**
 * Forces every engine currently holding loaded/cached state in {@link BaseEngineRegistry}
 * (plus core mobile engines) to reload with `forceRefresh = true` against the new user and
 * GraphQL provider, and verifies via `DataMapEntries` reference replacement + `IsPropertyLoaded`
 * that every non-permission-denied config actually reloaded (catching both `Success: false`
 * results and exceptions swallowed inside `BaseEngine.Load`). Clears stale property arrays
 * up-front and fails closed on any reload failure so prior workspace/user rows can never leak.
 */
async function reloadLoadedEnginesForSwitch(
    currentUser: UserInfo | undefined,
    mobileProvider: MobileGraphQLDataProvider,
    sessionGraphqlUrl: string,
): Promise<void> {
    const enginesToReload: RefreshableEngineLike[] = [];
    const seen = new Set<unknown>();

    const collectEngine = (rawEngine: unknown): void => {
        const engine = rawEngine as RefreshableEngineLike | null | undefined;
        if (!engine || typeof engine !== 'object' || seen.has(engine)) {
            return;
        }
        seen.add(engine);
        if (!hasLoadedOrCachedEngineState(engine)) {
            return;
        }
        if (typeof engine.Config === 'function' || typeof engine.RefreshAllItems === 'function') {
            enginesToReload.push(engine);
        }
    };

    const registeredEngines =
        typeof BaseEngineRegistry?.Instance?.GetAllEngines === 'function'
            ? BaseEngineRegistry.Instance.GetAllEngines()
            : [];
    for (const rawEngine of registeredEngines) {
        collectEngine(rawEngine);
    }

    // Also cover core mobile engines (`QueryEngine`, `UserInfoEngine`) if loaded outside
    // registry tracking.
    for (const directEngine of [QueryEngine?.Instance, UserInfoEngine?.Instance]) {
        collectEngine(directEngine);
    }

    if (enginesToReload.length === 0) {
        return;
    }

    const failures: string[] = [];
    const failedEngines: RefreshableEngineLike[] = [];

    await Promise.all(
        enginesToReload.map(async (engine) => {
            const engineName = engine.constructor?.name || 'BaseEngine';
            // Snapshot pre-reload DataMapEntry references so we can detect when BaseEngine.Load
            // catches an exception and exits without replacing the prior workspace's entry.
            const priorEntries = new Map<string, EngineDataMapEntryLike>(engine.DataMapEntries ?? []);
            // Wipe prior workspace/user arrays BEFORE invoking Config(true) so stale rows can
            // never survive in memory if BaseEngine.Load fails or throws.
            clearStaleEngineProperties(engine);

            let threw = false;
            try {
                if (typeof engine.Config === 'function') {
                    await engine.Config(true, currentUser, mobileProvider);
                } else if (typeof engine.RefreshAllItems === 'function') {
                    await engine.RefreshAllItems();
                }
            } catch (err) {
                threw = true;
                const detail = err instanceof Error ? err.message : String(err);
                failures.push(`${engineName} (${detail})`);
                failedEngines.push(engine);
            }

            if (threw) {
                return;
            }

            const configs = getEngineConfigs(engine);
            if (configs.length === 0 || typeof engine.IsPropertyLoaded !== 'function') {
                return;
            }

            // BaseEngine.filterConfigsByReadPermission skips the entire engine batch with
            // empty arrays when any configured entity (entity config or dataset constituent entity)
            // is absent from the target workspace's metadata.
            const hasMissingEntity = configs.some((cfg) => {
                if (typeof mobileProvider.EntityByName !== 'function') {
                    return false;
                }
                if (
                    cfg.Type === 'entity' &&
                    typeof cfg.EntityName === 'string' &&
                    cfg.EntityName.trim().length > 0
                ) {
                    return !mobileProvider.EntityByName(cfg.EntityName);
                }
                if (cfg.Type === 'dataset' && Array.isArray(cfg.Entities)) {
                    return cfg.Entities.some(
                        (entityName) =>
                            typeof entityName === 'string' &&
                            entityName.trim().length > 0 &&
                            !mobileProvider.EntityByName(entityName),
                    );
                }
                return false;
            });
            if (hasMissingEntity) {
                return;
            }

            const unloadedProps: string[] = [];
            for (const cfg of configs) {
                const propName = cfg.PropertyName?.trim();
                if (!propName) {
                    continue;
                }
                const prevEntry = priorEntries.get(propName);
                const nextEntry = engine.DataMapEntries?.get(propName);
                // If BaseEngine.Load caught a thrown error before writing a new entry, the exact
                // pre-reload DataMapEntry object reference survives untouched.
                if (prevEntry !== undefined && nextEntry === prevEntry) {
                    unloadedProps.push(propName);
                    continue;
                }
                if (engine.IsPropertyLoaded(propName)) {
                    continue;
                }
                const isPermissionConstrained =
                    typeof engine.IsPropertyPermissionConstrained === 'function' &&
                    engine.IsPropertyPermissionConstrained(propName);
                if (isPermissionConstrained) {
                    continue;
                }
                unloadedProps.push(propName);
            }

            if (unloadedProps.length > 0) {
                failures.push(`${engineName} [${unloadedProps.join(', ')}]`);
                failedEngines.push(engine);
            }
        }),
    );

    if (failures.length > 0) {
        for (const failedEngine of failedEngines) {
            clearStaleEngineProperties(failedEngine);
        }
        ResetMentionCaches();
        if (LocalCacheManager.Instance.IsInitialized) {
            await LocalCacheManager.Instance.ClearAll().catch(() => undefined);
        }
        throw new Error(
            `Failed to reload workspace data (${failures.join('; ')}) from ${sessionGraphqlUrl}. Please sign in again.`,
        );
    }
}

function getMobileGraphQLProvider(): MobileGraphQLDataProvider {
    if (!mobileGraphQLProviderSingleton) {
        mobileGraphQLProviderSingleton = new MobileGraphQLDataProvider();
    }
    return mobileGraphQLProviderSingleton;
}

/**
 * Drops every per-user cache, pending offline queue entry, user-scoped preference,
 * and runtime subscription so state never bleeds across users on a shared device
 * (on explicit sign-out or when a different user authenticates after token expiry).
 */
async function clearUserSessionState(teardownProvider: boolean): Promise<void> {
    CancelReplay();
    clearOfflineQueue();
    ClearPendingChatHandoff();
    ClearUserScopedPreferences();
    ResetMobileInboxUserSettingsWriter();
    ResetMentionCaches();
    ResetModalityCache();
    MobileInboxStore.Instance.Reset();
    MobileCalendarStore.Instance.Reset();
    MobileSchedulingStore.Instance.Reset();
    MobileApprovalsStore.Instance.Reset();
    try {
        ConversationsRuntime.Instance.Dispose();
    } catch {
        // Ignore teardown errors when runtime was never initialized.
    }
    if (teardownProvider) {
        await stopMetadataSaves(mobileGraphQLProviderSingleton);
    }
    if (LocalCacheManager.Instance.IsInitialized) {
        await LocalCacheManager.Instance.ClearAll().catch(() => undefined);
    }
    // `LocalCacheManager.ClearAll` is a no-op if sign-out ran before `Initialize()`
    // (e.g. from BootGate's escape hatch), so wipe the MMKV store directly as well.
    GetMobileLocalStorageProvider().ClearAll();
    if (teardownProvider && mobileGraphQLProviderSingleton) {
        try {
            mobileGraphQLProviderSingleton.disposeWebSocketResources();
            mobileGraphQLProviderSingleton.ResetCacheSequenceState();
        } catch {
            // Best-effort socket teardown.
        }
        mobileGraphQLProviderSingleton = null;
    }
}

/**
 * MJ provider boot. Supports three auth paths in priority order:
 *
 *   1. Auth0 (primary) — OAuth via expo-auth-session against the
 *      configured Auth0 tenant (`EXPO_PUBLIC_AUTH0_*`).
 *   2. MSAL (Azure AD) — same library, different tenant. Available once
 *      the `memberjunction://auth` redirect URI is registered in Azure AD.
 *   3. Dev JWT paste (fallback) — manual JWT for ad-hoc API testing.
 *
 * On boot we attempt #1 → #2 → #3. The provider is "ready" once a token
 * has been produced AND setupGraphQLClient has completed. Screens consume
 * `useMJ()` and decide whether to render real data based on `status==='ready'`.
 */

/**
 * Provider lifecycle state:
 * - `loading`  — booting / obtaining a token / configuring the GraphQL client.
 * - `no-token` — no valid credential; the login screen should take over.
 * - `ready`    — a token was obtained AND `setupGraphQLClient` succeeded; data
 *                screens may render real data.
 * - `error`    — boot or client setup failed (see `error`).
 */
export type MJStatus = 'loading' | 'no-token' | 'ready' | 'error';

/** Which credential source produced the active token (`null` when signed out). */
export type AuthMethod = 'auth0' | 'msal' | 'dev-token' | null;

/** The value exposed by {@link MJContext} / {@link useMJ}. */
type MJState = {
    status: MJStatus;
    error: Error | null;
    authMethod: AuthMethod;
    /** Active brand display name (hydrated from `/auth/login-screen` or stamped fallback). */
    brandDisplayName: string;
    /** Active brand/app slug used for scoped pre-auth and post-auth hydration. */
    brandSlug: string;
    /** Active brand logo URLs (hydrated from `/auth/login-screen` or stamped fallback). */
    brandLogos: ThemeLogos;
    /** Active workspace MJAPI GraphQL/server URL (reflects Tier 1 runtime server switching). */
    activeServerUrl: string;
    /** `true` when Tier 1 runtime switching has pointed the client at a host other than the stamped default server. */
    hasSwitchedServer: boolean;
    /** Workspace-provided Explorer web URL hydrated from the active server, or `null`. */
    workspaceExplorerUrl: string | null;
    /** Whether Tier 1 runtime server switching is enabled (`false` on Tier 3 locked builds). */
    allowServerSwitching: boolean;
    /** Parsed stamped brand configuration from `extra.mjBrand`. */
    stampedBrand: StampedMobileBrandConfig;
    /** Public auth providers discovered from `GET /auth/providers` on the active server. */
    discoveredProviders: readonly PublicAuthProviderInfo[];
    /** Last fetched public login screen payload, or `null` when offline/unavailable. */
    loginScreen: MobileScopedLoginScreen | null;
    /** Last fetched client version policy payload, or `null` when offline/unavailable. */
    versionPolicy: MobileClientVersionPolicy | null;
    /** `true` when server policy requires a mandatory native binary update. */
    forceUpdateRequired: boolean;
    /** Re-fetches `/auth/login-screen`, `/client-version-policy`, and `/auth/providers` (throws on unreachable explicit switch). */
    refreshRuntimeBrandAndPolicy: (overrideServerUrl?: string, overrideAppSlug?: string) => Promise<void>;
    /** Clears any Tier 1 server override and returns to the default workspace (no-op on Tier 3 locked builds). */
    resetToDefaultServer: () => Promise<void>;
    /** Boot the GraphQL client with a freshly-obtained Auth0 token bundle. */
    bootWithAuth0Tokens: (tokens: Auth0Tokens) => Promise<void>;
    /** Boot the GraphQL client with a freshly-obtained MSAL token bundle. */
    bootWithMsalTokens: (tokens: MJAuthTokens) => Promise<void>;
    /** Boot the GraphQL client with a token obtained from a registered Apple/OIDC handler. */
    bootWithExternalToken: (token: string) => Promise<void>;
    /** Persist a dev JWT and reboot the provider. */
    setDevToken: (token: string) => Promise<void>;
    /** Sign out: clear all stored tokens and revert to no-token state. */
    signOut: () => Promise<void>;
    /** Shared attachment upload service wired to `Env.MjApiBaseUrl` and the active GraphQL provider. */
    attachmentUploadService: AttachmentUploadService; // case-violation-ok-legacy-back-compat: matches MJState camelCase context contract
};

/** expo-secure-store key under which a manually-pasted dev JWT is persisted. */
const DEV_TOKEN_KEY = 'mj-dev-token';

const MJContext = createContext<MJState | null>(null);

/**
 * Access the MJ auth/GraphQL context.
 * @returns The current {@link MJState} (status, auth handlers, sign-out).
 * @throws If called outside a `<MJProviderRoot>` subtree.
 */
export function UseMJ(): MJState {
    const ctx = useContext(MJContext);
    if (!ctx) throw new Error('useMJ must be used inside <MJProviderRoot>');
    return ctx;
}

/** @deprecated Use {@link UseMJ}. */
export function useMJ(): MJState {
    return UseMJ();
}

/**
 * Root provider that owns the app's auth + GraphQL boot sequence and publishes
 * {@link MJState} through {@link MJContext}.
 *
 * On mount it attempts to restore a session in priority order (dev-seed →
 * Auth0 → MSAL → stored dev token → env dev token), refreshing expired tokens
 * where a refresh token exists and falling through to `no-token` otherwise.
 * For each candidate it calls {@link bootWith}, which constructs a
 * `GraphQLProviderConfigData` (including a `refreshTokenFunction` bound to the
 * active method) and runs `setupGraphQLClient` under a 15s timeout. Also
 * exposes imperative handlers to boot from a fresh Auth0/MSAL login, set a dev
 * token, and sign out.
 *
 * @param props.children The app subtree that consumes `useMJ()`.
 * @returns The context provider wrapping `children`.
 */
export function MJProviderRoot({ children }: { children: ReactNode }) {
    const { SetBrandIdentity } = UseTheme();
    const stampedBrand = useMemo(() => ReadExpoStampedMobileBrandConfig(), []);
    const brandCoordinatorRef = useRef<MobileRuntimeBrandCoordinator | null>(null);
    if (!brandCoordinatorRef.current) {
        // Restore any persisted Tier 1 server override BEFORE the boot effect loads stored tokens,
        // ignoring persisted overrides on Tier 3 locked builds (`AllowServerSwitching === false`).
        const persistedTier1Server = LoadPersistedTier1ServerOverride(stampedBrand.AllowServerSwitching);
        brandCoordinatorRef.current = new MobileRuntimeBrandCoordinator({
            StampedBrand: stampedBrand,
            ExplicitGraphqlEnvUrl: Env.ExplicitGraphqlUrl,
            ExplicitGraphqlWsUrl: Env.ExplicitGraphqlWsUrl,
            FallbackEnvGraphqlUrl: Env.graphqlUrl,
            InitialOverrideServerUrl: persistedTier1Server,
        });
    }
    const mountedRef = useRef<boolean>(true);
    const bootGenerationRef = useRef<number>(0);
    const sessionGenerationRef = useRef<number>(0);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            bootGenerationRef.current += 1;
            sessionGenerationRef.current += 1;
            brandCoordinatorRef.current?.InvalidatePending();
        };
    }, []);
    const [status, setStatus] = useState<MJStatus>('loading');
    const [error, setError] = useState<Error | null>(null);
    const [authMethod, setAuthMethod] = useState<AuthMethod>(null);
    const authMethodRef = useRef<AuthMethod>(null);
    authMethodRef.current = authMethod;
    const [brandDisplayName, setBrandDisplayName] = useState<string>(stampedBrand.DisplayName);
    const [brandSlug, setBrandSlug] = useState<string>(stampedBrand.Slug);
    const [brandLogos, setBrandLogos] = useState<ThemeLogos>(stampedBrand.Logos);
    const [activeServerUrl, setActiveServerUrl] = useState<string>(
        () => brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl,
    );
    const [hasSwitchedServer, setHasSwitchedServer] = useState<boolean>(
        () => brandCoordinatorRef.current?.Snapshot.HasSwitchedFromStampedServer ?? false,
    );
    const [workspaceExplorerUrl, setWorkspaceExplorerUrl] = useState<string | null>(null);
    const [discoveredProviders, setDiscoveredProviders] = useState<readonly PublicAuthProviderInfo[]>([]);
    const [loginScreen, setLoginScreen] = useState<MobileScopedLoginScreen | null>(null);
    const [versionPolicy, setVersionPolicy] = useState<MobileClientVersionPolicy | null>(null);
    const [forceUpdateRequired, setForceUpdateRequired] = useState<boolean>(false);

    /**
     * Hydrates runtime brand seeds/logos (`GET /auth/login-screen?appSlug=...`), client
     * version policy (`GET /client-version-policy?...`), and public auth providers
     * (`GET /auth/providers`) atomically inside {@link MobileRuntimeBrandCoordinator} under
     * a single monotonic sequence guard so stale responses never overwrite a newer server switch.
     *
     * On explicit Tier 1 server switches (`overrideServerUrl` provided), verifies that the
     * target host is a reachable MJAPI server before committing or persisting the override;
     * throws an actionable error while keeping the previous server intact if unreachable.
     */
    const refreshRuntimeBrandAndPolicy = useCallback(
        async (overrideServerUrl?: string, overrideAppSlug?: string) => {
            const coordinator = brandCoordinatorRef.current;
            if (!coordinator) {
                return;
            }
            const isExplicitSwitch = Boolean(overrideServerUrl?.trim());
            const next = await coordinator.Refresh({
                OverrideServerUrl: overrideServerUrl,
                OverrideAppSlug: overrideAppSlug,
                CurrentVersion: ResolveAppVersion(),
                RequireReachable: isExplicitSwitch,
            });
            if (!next || !mountedRef.current) {
                return;
            }
            if (isExplicitSwitch && !next.Reachable) {
                throw new Error(
                    next.ReachabilityError ??
                        `Could not reach MJAPI server at ${overrideServerUrl?.trim()}.`,
                );
            }
            if (isExplicitSwitch) {
                bootGenerationRef.current += 1;
                SavePersistedTier1ServerOverride(
                    next.ActiveServerUrl,
                    stampedBrand.AllowServerSwitching,
                );
            }
            setBrandDisplayName(next.Brand.DisplayName);
            setBrandSlug(next.Brand.Slug);
            setBrandLogos(next.Brand.Logos);
            setActiveServerUrl(next.ActiveGraphqlUrl);
            setHasSwitchedServer(next.HasSwitchedFromStampedServer);
            setWorkspaceExplorerUrl(next.LoginScreen?.ExplorerUrl ?? null);
            setDiscoveredProviders(next.DiscoveredProviders);
            setLoginScreen(next.LoginScreen);
            setVersionPolicy(next.VersionPolicy);
            setForceUpdateRequired(next.ForceUpdateRequired);
            SetBrandIdentity({
                DisplayName: next.Brand.DisplayName,
                Slug: next.Brand.Slug,
                Logos: next.Brand.Logos,
                Seeds: next.Brand.Seeds,
            });
        },
        [SetBrandIdentity, stampedBrand.AllowServerSwitching],
    );

    /**
     * Core boot routine: configure and start the MJ GraphQL client with a
     * token. Builds `GraphQLProviderConfigData` with the REST/WS URLs from
     * `Env` and a `refreshTokenFunction` that, for `auth0`/`msal`, returns a
     * freshly-refreshed idToken (empty string on failure so the client can
     * surface a 401 rather than hang). Races `setupGraphQLClient` against a
     * 15s timeout so a hung MJAPI or bad token can't wedge the app in
     * `loading`. Sets `status`/`authMethod` on success, `error`/`status:error`
     * on failure.
     *
     * @param token The bearer idToken to authenticate the GraphQL client.
     * @param method Which auth source produced `token` (drives token refresh).
     */
    const bootWith = useCallback(async (token: string, method: AuthMethod, expectedServerUrl?: string) => {
        const activeEndpoints = brandCoordinatorRef.current?.GetActiveGraphqlEndpoints() ?? {
            GraphqlUrl: Env.graphqlUrl,
            GraphqlWsUrl: Env.graphqlWsUrl,
        };
        if (expectedServerUrl && !AreSameMobileServerEndpoints(expectedServerUrl, activeEndpoints.GraphqlUrl)) {
            console.warn(
                `[MJProvider] Refusing bootWith: token server (${expectedServerUrl}) does not match active server (${activeEndpoints.GraphqlUrl}).`,
            );
            return;
        }
        const bootGen = ++bootGenerationRef.current;
        const sessionGen = ++sessionGenerationRef.current;
        const sessionGraphqlUrl = activeEndpoints.GraphqlUrl;
        let sessionEstablished = false;
        const isCurrentBoot = (): boolean => {
            if (!mountedRef.current || bootGenerationRef.current !== bootGen) {
                return false;
            }
            const currentUrl =
                brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl;
            return AreSameMobileServerEndpoints(currentUrl, sessionGraphqlUrl);
        };
        const canSessionRefresh = (): boolean => {
            if (!mountedRef.current || sessionGenerationRef.current !== sessionGen) {
                return false;
            }
            // Before the session reaches 'ready', require the boot itself to still be current so
            // a cancelled in-flight boot cannot refresh tokens. Once established, allow token
            // refresh to stay live during authenticated sign-out teardown (FlushPendingCommit and
            // UnregisterDeviceToken — including during resetToDefaultServer after the coordinator
            // resets its active URL) until signOut bumps sessionGenerationRef right before clearing
            // stored credentials.
            return sessionEstablished || isCurrentBoot();
        };
        const refreshSessionToken = async (): Promise<string> => {
            if (!canSessionRefresh()) {
                return '';
            }
            if (method === 'auth0') {
                try {
                    const stored = await LoadAuth0Tokens();
                    if (!canSessionRefresh() || !DoesAuth0TokenMatchServer(stored, sessionGraphqlUrl)) {
                        return '';
                    }
                    const refreshed = await GetValidAuth0IdToken();
                    return canSessionRefresh() ? refreshed : '';
                } catch {
                    return '';
                }
            }
            if (method === 'msal') {
                try {
                    const stored = await loadMsalTokens();
                    if (!canSessionRefresh() || !DoesMsalTokenMatchServer(stored, sessionGraphqlUrl)) {
                        return '';
                    }
                    const refreshed = await getValidMsalIdToken();
                    return canSessionRefresh() ? refreshed : '';
                } catch {
                    return '';
                }
            }
            return '';
        };
        console.log(`[MJProvider] bootWith method=${method} tokenLen=${token.length}`);
        setStatus('loading');
        setError(null);
        let setupTimeoutId: ReturnType<typeof setTimeout> | null = null;
        try {
            const config = new GraphQLProviderConfigData(
                token,
                sessionGraphqlUrl,
                activeEndpoints.GraphqlWsUrl,
                refreshSessionToken,
            );

            // Bind MMKVStorageProvider to LocalCacheManager BEFORE setupGraphQLClient so
            // metadata and RunView/RunQuery caches persist across app restarts.
            const mmkvStorage = GetMobileLocalStorageProvider();
            if (!LocalCacheManager.Instance.IsInitialized) {
                await LocalCacheManager.Instance.Initialize(mmkvStorage);
            }
            if (!isCurrentBoot()) {
                return;
            }
            const mobileProvider = getMobileGraphQLProvider();

            // Snapshot prior dirty/attempted state BEFORE setupGraphQLClient mutates process-wide
            // provider metadata, StartupManager, or BaseEngine singletons. Marking the process
            // dirty here guarantees that any aborted, timed-out, or failed boot forces a full
            // metadata + engine reload on the next workspace/user boot.
            const priorProcessStateDirty = processStateDirty;
            const priorAttemptedIdentity = lastAttemptedBootIdentity;
            processStateDirty = true;
            lastAttemptedBootIdentity = {
                ServerUrl: sessionGraphqlUrl,
                UserId: null,
            };

            // Hard timeout so a hung MJAPI / bad token doesn't lock us in 'loading' forever.
            const SETUP_TIMEOUT_MS = 15_000;
            const setupPromise = setupGraphQLClient(config, mobileProvider).then((p) => {
                console.log('[MJProvider] setupGraphQLClient ok');
                if (!isCurrentBoot()) {
                    // Late-resolving aborted/timed-out setup mutated process singletons in the background.
                    processStateDirty = true;
                }
                return p;
            });
            // Prevent unhandled rejection if the 15s timeout wins the race before setupGraphQLClient settles.
            setupPromise.catch(() => {
                if (!isCurrentBoot()) {
                    processStateDirty = true;
                }
            });
            await Promise.race([
                setupPromise,
                new Promise<never>((_, reject) => {
                    setupTimeoutId = setTimeout(
                        () => reject(new Error(`Connection to ${activeEndpoints.GraphqlUrl} timed out after ${SETUP_TIMEOUT_MS}ms`)),
                        SETUP_TIMEOUT_MS,
                    );
                }),
            ]);
            if (!isCurrentBoot()) {
                return;
            }
            // Detect workspace/user switches or prior aborted/timed-out boots relative to this
            // process's singleton state. Because GraphQLDataProvider and BaseEngine singletons
            // persist across sign-out / Tier 1 server switches without an app relaunch, we must
            // bypass the 30s metadata refresh throttle and force-reload every loaded engine.
            const previousOwnerId = GetLastPreferenceOwnerUserId();
            let currentUser = mobileProvider.CurrentUser;
            lastAttemptedBootIdentity = {
                ServerUrl: sessionGraphqlUrl,
                UserId: currentUser?.ID ?? null,
            };
            const hasServerChanged =
                lastCompletedBootIdentity !== null &&
                !AreSameMobileServerEndpoints(lastCompletedBootIdentity.ServerUrl, sessionGraphqlUrl);
            const hasUserChanged =
                lastCompletedBootIdentity !== null &&
                !areSameBootUserIds(lastCompletedBootIdentity.UserId, currentUser?.ID ?? null);
            const hasAttemptedServerChanged =
                priorAttemptedIdentity !== null &&
                !AreSameMobileServerEndpoints(priorAttemptedIdentity.ServerUrl, sessionGraphqlUrl);
            const hasAttemptedUserChanged =
                priorAttemptedIdentity !== null &&
                priorAttemptedIdentity.UserId !== null &&
                !areSameBootUserIds(priorAttemptedIdentity.UserId, currentUser?.ID ?? null);
            const isSilentOwnerSwitch = Boolean(
                previousOwnerId && currentUser?.ID && !UUIDsEqual(previousOwnerId, currentUser.ID),
            );

            if (isSilentOwnerSwitch) {
                await clearUserSessionState(false);
                if (!isCurrentBoot()) {
                    return;
                }
            }

            const needsForcedReload =
                priorProcessStateDirty ||
                hasServerChanged ||
                hasUserChanged ||
                hasAttemptedServerChanged ||
                hasAttemptedUserChanged ||
                isSilentOwnerSwitch;

            if (needsForcedReload) {
                if (LocalCacheManager.Instance.IsInitialized) {
                    await LocalCacheManager.Instance.ClearAll().catch(() => undefined);
                    if (!isCurrentBoot()) {
                        return;
                    }
                }
                if (typeof mobileProvider.Refresh === 'function') {
                    const metadataRefreshed = await mobileProvider.Refresh();
                    if (metadataRefreshed === false) {
                        throw new Error(`Failed to refresh metadata from ${sessionGraphqlUrl}.`);
                    }
                    if (!isCurrentBoot()) {
                        return;
                    }
                }
                currentUser = mobileProvider.CurrentUser;
                lastAttemptedBootIdentity = {
                    ServerUrl: sessionGraphqlUrl,
                    UserId: currentUser?.ID ?? null,
                };
                // Re-check owner preference cache after refreshing CurrentUser in case the
                // pre-refresh provider still held the prior workspace's user identity.
                const refreshedOwnerId = GetLastPreferenceOwnerUserId();
                if (refreshedOwnerId && currentUser?.ID && !UUIDsEqual(refreshedOwnerId, currentUser.ID)) {
                    await clearUserSessionState(false);
                    if (!isCurrentBoot()) {
                        return;
                    }
                }
                await reloadLoadedEnginesForSwitch(currentUser, mobileProvider, sessionGraphqlUrl);
                ResetMentionCaches();
                if (!isCurrentBoot()) {
                    return;
                }
            }

            lastCompletedBootIdentity = {
                ServerUrl: sessionGraphqlUrl,
                UserId: currentUser?.ID ?? null,
            };
            lastAttemptedBootIdentity = lastCompletedBootIdentity;
            processStateDirty = false;
            sessionEstablished = true;
            resumeMetadataSaves(mobileProvider);

            const activeAuthTokenGetter = async (): Promise<string | null> => {
                if (!canSessionRefresh()) {
                    return null;
                }
                if (method === 'auth0' || method === 'msal') {
                    return (await refreshSessionToken()) || null;
                }
                return token || null;
            };
            SetTelemetryAuthTokenProvider(activeAuthTokenGetter);
            CrashTelemetry.Instance.SetUser(currentUser?.ID ? { Id: currentUser.ID } : null);

            // Sync user settings (default agent ID + resolved name, appearance, voice prefs) from MJ: User Settings.
            const resolveAgentName = async (agentId: string): Promise<string | undefined> => {
                if (!currentUser) return undefined;
                try {
                    await MentionAutocomplete.Instance.initialize(currentUser);
                    const matched = MentionAutocomplete.Instance.getAvailableAgents().find((a) =>
                        UUIDsEqual(a.ID, agentId),
                    );
                    return matched?.Name ?? undefined;
                } catch {
                    return undefined;
                }
            };
            void HydratePreferencesFromUserSettings(currentUser, resolveAgentName);
            void refreshRuntimeBrandAndPolicy();
            setActiveServerUrl(activeEndpoints.GraphqlUrl);
            setAuthMethod(method);
            setStatus('ready');
            void MobileModulePluginRegistry.Instance.NotifySessionReady({
                UserID: currentUser?.ID ?? null,
                UserDisplayName: currentUser?.Name ?? null,
                BrandSlug: stampedBrand.Slug,
                BrandDisplayName: stampedBrand.DisplayName,
                ActiveServerUrl: activeEndpoints.GraphqlUrl,
                EnabledModules: stampedBrand.Capabilities.EnabledModules,
            });
        } catch (e) {
            if (sessionGenerationRef.current === sessionGen) {
                sessionGenerationRef.current += 1;
            }
            if (!mountedRef.current || bootGenerationRef.current !== bootGen) {
                return;
            }
            console.warn('[MJProvider] bootWith failed:', e);
            setError(e instanceof Error ? e : new Error(String(e)));
            setStatus('error');
        } finally {
            if (setupTimeoutId !== null) {
                clearTimeout(setupTimeoutId);
            }
        }
    }, [refreshRuntimeBrandAndPolicy, stampedBrand.Capabilities.EnabledModules, stampedBrand.DisplayName, stampedBrand.Slug]);

    /**
     * Boot the GraphQL client from a freshly-obtained Auth0 token bundle
     * (called by the login screen after `useAuth0Auth().signIn()`).
     * @param tokens The Auth0 bundle; its `idToken` is used as the bearer.
     * @throws If the bundle has no `idToken`.
     */
    const bootWithAuth0Tokens = useCallback(async (tokens: Auth0Tokens) => {
        if (!tokens.idToken) throw new Error('Auth0 response did not include an idToken.');
        await bootWith(tokens.idToken, 'auth0', tokens.serverUrl);
    }, [bootWith]);

    /**
     * Boot the GraphQL client from a freshly-obtained MSAL token bundle
     * (called by the login screen after `useMsalAuth().signIn()`).
     * @param tokens The MSAL bundle; its `idToken` is used as the bearer.
     * @throws If the bundle has no `idToken`.
     */
    const bootWithMsalTokens = useCallback(async (tokens: MJAuthTokens) => {
        if (!tokens.idToken) throw new Error('MSAL response did not include an idToken.');
        await bootWith(tokens.idToken, 'msal', tokens.serverUrl);
    }, [bootWith]);

    /** Boot the GraphQL client from a registered Apple Sign In or generic OIDC handler token. */
    const bootWithExternalToken = useCallback(async (token: string) => {
        const clean = token.trim();
        if (!clean) throw new Error('External sign-in provider did not return a token.');
        const activeGraphqlUrl =
            brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl;
        await bootWith(clean, 'dev-token', activeGraphqlUrl);
    }, [bootWith]);

    // One-time boot on mount: restore a session via the priority chain
    // (dev-seed → Auth0 → MSAL → stored dev token → env dev token → no-token).
    // Only restores stored tokens whose bound `serverUrl` matches the active workspace host
    // so bearer tokens are never sent to the wrong server after a Tier 1 switch or relaunch.
    useEffect(() => {
        let cancelled = false;
        const bootEffectGen = bootGenerationRef.current;
        const targetGraphqlUrl =
            brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl;

        const isBootStillValid = (): boolean => {
            if (cancelled || !mountedRef.current) return false;
            if (bootGenerationRef.current !== bootEffectGen) return false;
            const currentGraphqlUrl =
                brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl;
            return AreSameMobileServerEndpoints(currentGraphqlUrl, targetGraphqlUrl);
        };

        (async () => {
            try {
                console.log('[MJProvider] boot start');
                void refreshRuntimeBrandAndPolicy();

                // 0. Dev-mode seeding (no-op in committed code)
                if (Env.devAuthToken && Env.devAuth0RefreshToken) {
                    const existingAuth0 = await LoadAuth0Tokens();
                    if (!isBootStillValid()) return;
                    if (!existingAuth0) {
                        console.log('[MJProvider] seeding Auth0 secure-store from env (dev)');
                        try {
                            await PersistAuth0Tokens({
                                idToken: Env.devAuthToken,
                                accessToken: Env.devAuth0AccessToken,
                                refreshToken: Env.devAuth0RefreshToken,
                                expiresAt: Env.devAuth0ExpiresAtMs,
                                serverUrl: BuildMobileApiBaseUrl(targetGraphqlUrl),
                            });
                        } catch (e) {
                            console.warn('[MJProvider] Dev Auth0 secure-store seeding skipped (Keychain unavailable):', e);
                        }
                        if (!isBootStillValid()) return;
                    }
                }

                // 1. Try Auth0 stored tokens (bound to active server URL)
                const auth0Tokens = await LoadAuth0Tokens();
                if (!isBootStillValid()) return;
                if (auth0Tokens && DoesAuth0TokenMatchServer(auth0Tokens, targetGraphqlUrl)) {
                    const boundServer = auth0Tokens.serverUrl ?? targetGraphqlUrl;
                    if (!IsAuth0Expired(auth0Tokens)) {
                        console.log('[MJProvider] using stored Auth0 token');
                        if (isBootStillValid()) await bootWith(auth0Tokens.idToken, 'auth0', boundServer);
                        return;
                    }
                    console.log('[MJProvider] Auth0 token expired, attempting refresh');
                    try {
                        const refreshed = await GetValidAuth0IdToken();
                        if (!isBootStillValid()) return;
                        if (refreshed) {
                            await bootWith(refreshed, 'auth0', boundServer);
                            return;
                        }
                    } catch (e) {
                        if (!isBootStillValid()) return;
                        console.warn('[MJProvider] Auth0 refresh failed, clearing:', e);
                        await ClearAuth0Tokens();
                        if (!isBootStillValid()) return;
                    }
                }

                // 2. Try MSAL stored tokens (bound to active server URL)
                const msalTokens = await loadMsalTokens();
                if (!isBootStillValid()) return;
                if (msalTokens && DoesMsalTokenMatchServer(msalTokens, targetGraphqlUrl)) {
                    const boundServer = msalTokens.serverUrl ?? targetGraphqlUrl;
                    if (!isMsalExpired(msalTokens)) {
                        console.log('[MJProvider] using stored MSAL token');
                        if (isBootStillValid()) await bootWith(msalTokens.idToken, 'msal', boundServer);
                        return;
                    }
                    console.log('[MJProvider] MSAL token expired, attempting refresh');
                    try {
                        const refreshed = await getValidMsalIdToken();
                        if (!isBootStillValid()) return;
                        if (refreshed) {
                            await bootWith(refreshed, 'msal', boundServer);
                            return;
                        }
                    } catch (e) {
                        if (!isBootStillValid()) return;
                        console.warn('[MJProvider] MSAL refresh failed, clearing:', e);
                        await clearMsalTokens();
                        if (!isBootStillValid()) return;
                    }
                }

                // 3. Try stored dev token (bound to active server URL)
                const rawStoredDev = await SecureStore.getItemAsync(DEV_TOKEN_KEY).catch(() => null);
                if (!isBootStillValid()) return;
                const parsedDev = ParseStoredDevToken(rawStoredDev);
                if (parsedDev && DoesDevTokenMatchServer(parsedDev, targetGraphqlUrl)) {
                    console.log('[MJProvider] using stored dev token');
                    if (isBootStillValid()) {
                        await bootWith(parsedDev.Token, 'dev-token', parsedDev.ServerUrl ?? targetGraphqlUrl);
                    }
                    return;
                }

                // 4. Compile-time env token (rare)
                if (Env.devAuthToken) {
                    console.log('[MJProvider] using env devAuthToken');
                    if (isBootStillValid()) await bootWith(Env.devAuthToken, 'dev-token', targetGraphqlUrl);
                    return;
                }

                // 5. Not authenticated — login screen takes over
                console.log('[MJProvider] no token found, going to no-token');
                if (isBootStillValid()) setStatus('no-token');
            } catch (e) {
                if (!isBootStillValid()) return;
                console.warn('[MJProvider] boot threw:', e);
                setError(e instanceof Error ? e : new Error(String(e)));
                setStatus('error');
            }
        })();
        return () => { cancelled = true; };
    }, [bootWith, refreshRuntimeBrandAndPolicy]);

    /**
     * Persist a manually-supplied dev JWT bound to the active server URL to secure-store
     * and boot with it in memory.
     */
    const setDevToken = useCallback(async (token: string) => {
        const activeGraphqlUrl =
            brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl;
        try {
            await SecureStore.setItemAsync(
                DEV_TOKEN_KEY,
                SerializeStoredDevToken(token, activeGraphqlUrl),
            );
        } catch (e) {
            console.warn('[MJProvider] SecureStore unavailable for dev token; using in-memory session only:', e);
        }
        await bootWith(token, 'dev-token', activeGraphqlUrl);
    }, [bootWith]);

    /**
     * Sign out: clear all stored credentials (Auth0, MSAL, and dev-token
     * secure-store keys) and revert to the `no-token` state so the login
     * screen takes over. Does not itself tear down the GraphQL client.
     */
    const signOut = useCallback(async () => {
        // Cancel any in-flight `bootWith` immediately so stale metadata loads cannot re-enter
        // 'ready', while keeping `sessionGenerationRef` intact until authenticated teardown
        // (FlushPendingCommit + UnregisterDeviceToken) settles so an expired idToken can refresh.
        bootGenerationRef.current += 1;

        // Flush any armed 10-second Inbox Undo commit and deactivate this device's push
        // registration while credentials are still valid so pending triage actions are never lost.
        // Push unregistration is bounded so an unreachable MJAPI cannot wedge BootGate's escape hatch.
        await MobileInboxStore.Instance.FlushPendingCommit().catch(() => undefined);
        await FlushMobileInboxUserSettings().catch(() => undefined);
        await unregisterPushTokenWithTimeout();

        // Optionally end the Auth0 browser SSO session when opted in via Env (requires
        // `<scheme>://auth` under Auth0 Allowed Logout URLs). Regardless, `MarkFreshLoginRequired()`
        // below ensures the next Auth0 sign-in sends `prompt=login` so a shared device hands over.
        if (authMethodRef.current === 'auth0' && Env.Auth0EndSessionOnSignOut) {
            const storedAuth0 = await LoadAuth0Tokens().catch(() => null);
            const tenantConfig =
                storedAuth0?.domain && storedAuth0?.clientId
                    ? { Domain: storedAuth0.domain, ClientId: storedAuth0.clientId }
                    : undefined;
            await EndAuth0Session(tenantConfig);
        }

        // Revoke the established session's refresh capability right before clearing tokens so no
        // post-sign-out GraphQL or telemetry callback can obtain a fresh token.
        sessionGenerationRef.current += 1;

        await ClearAuth0Tokens();
        await clearMsalTokens();
        await SecureStore.deleteItemAsync(DEV_TOKEN_KEY).catch(() => undefined);

        // Drop every per-user cache, offline queue entry, staged chat handoff, user-scoped
        // preference, and provider socket along with the credentials so nothing leaks across accounts.
        await clearUserSessionState(true);
        MarkFreshLoginRequired();
        SetTelemetryAuthTokenProvider(null);
        CrashTelemetry.Instance.SetUser(null);

        if (!mountedRef.current) {
            return;
        }
        setAuthMethod(null);
        setError(null);
        setStatus('no-token');
    }, []);

    /**
     * Clears any persisted Tier 1 workspace server override and returns to the stamped/env
     * default workspace so a switched workspace enforcing `forceUpdate` never locks a Tier 1
     * user out of every workspace. Strictly a no-op on Tier 3 locked builds.
     */
    const resetToDefaultServer = useCallback(async () => {
        if (!stampedBrand.AllowServerSwitching) {
            return;
        }
        // Invalidate any in-flight boot and switch status to 'loading' before clearing credentials
        // so the hard-update gate stays up and the old workspace shell never flashes during signOut.
        bootGenerationRef.current += 1;
        setStatus('loading');
        ClearPersistedTier1ServerOverride();
        const coordinator = brandCoordinatorRef.current;
        if (coordinator) {
            const resetSnapshot = coordinator.ResetToDefaultServer();
            setBrandDisplayName(resetSnapshot.Brand.DisplayName);
            setBrandSlug(resetSnapshot.Brand.Slug);
            setBrandLogos(resetSnapshot.Brand.Logos);
            setActiveServerUrl(resetSnapshot.ActiveGraphqlUrl);
            setHasSwitchedServer(false);
            setWorkspaceExplorerUrl(null);
            setDiscoveredProviders([]);
            setLoginScreen(null);
            SetBrandIdentity({
                DisplayName: resetSnapshot.Brand.DisplayName,
                Slug: resetSnapshot.Brand.Slug,
                Logos: resetSnapshot.Brand.Logos,
                Seeds: resetSnapshot.Brand.Seeds,
            });
        } else {
            setHasSwitchedServer(false);
        }
        await signOut();
        if (!mountedRef.current) {
            return;
        }
        setVersionPolicy(null);
        setForceUpdateRequired(false);
        void refreshRuntimeBrandAndPolicy();
    }, [SetBrandIdentity, refreshRuntimeBrandAndPolicy, signOut, stampedBrand.AllowServerSwitching]);

    const attachmentUploadService = useMemo(
        () =>
            CreateMobileAttachmentUploadService({
                ApiBaseUrl: () =>
                    ResolveAttachmentApiBaseUrl({
                        ExplicitApiBaseUrl: Env.MjApiBaseUrl,
                        StampedDefaultServerUrl: stampedBrand.DefaultServerUrl,
                        DefaultServerUrl: Env.ExplicitGraphqlUrl || stampedBrand.DefaultServerUrl || Env.graphqlUrl,
                        ActiveGraphqlUrl:
                            brandCoordinatorRef.current?.GetActiveGraphqlEndpoints().GraphqlUrl ?? Env.graphqlUrl,
                    }),
                ExecuteGql: (query, variables) =>
                    getMobileGraphQLProvider().ExecuteGQL(query, variables) as Promise<Record<string, unknown>>,
            }),
        [stampedBrand.DefaultServerUrl],
    );

    const value = useMemo<MJState>(() => ({
        status,
        error,
        authMethod,
        brandDisplayName,
        brandSlug,
        brandLogos,
        activeServerUrl,
        hasSwitchedServer,
        workspaceExplorerUrl,
        allowServerSwitching: stampedBrand.AllowServerSwitching,
        stampedBrand,
        discoveredProviders,
        loginScreen,
        versionPolicy,
        forceUpdateRequired,
        refreshRuntimeBrandAndPolicy,
        resetToDefaultServer,
        bootWithAuth0Tokens,
        bootWithMsalTokens,
        bootWithExternalToken,
        setDevToken,
        signOut,
        attachmentUploadService,
    }), [
        status,
        error,
        authMethod,
        brandDisplayName,
        brandSlug,
        brandLogos,
        activeServerUrl,
        hasSwitchedServer,
        workspaceExplorerUrl,
        stampedBrand,
        discoveredProviders,
        loginScreen,
        versionPolicy,
        forceUpdateRequired,
        refreshRuntimeBrandAndPolicy,
        resetToDefaultServer,
        bootWithAuth0Tokens,
        bootWithMsalTokens,
        bootWithExternalToken,
        setDevToken,
        signOut,
        attachmentUploadService,
    ]);

    return <MJContext.Provider value={value}>{children}</MJContext.Provider>;
}
