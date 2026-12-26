/**
 * @fileoverview End-to-end in-memory navigation regression test mounting REAL `expo-router`
 * (`ExpoRoot`, `Stack`, `Tabs`, `Redirect`), REAL `BootGate`, REAL `PluginDeepLinksBoot` +
 * `PluginDeepLinkReplayBoot`, REAL `LoginScreen`, REAL `(tabs)/_layout`, REAL `(plugins)/_layout`,
 * REAL `plugin/[slug]`, and REAL `ReferenceEventsMobilePlugin` (F-1).
 *
 * Verifies interactive sign-in transitions (`no-token -> loading -> ready`) on plugin-first
 * brands (`tabs: ['you']` and `tabs: ['events-agenda', 'you']` with `enabledModules: ['BizAppsEvents']`)
 * land cleanly on the Events Agenda screen — NEVER "Module surface unavailable" — and verifies
 * cold-start deep links interrupted by sign-in replay cleanly onto the targeted surface.
 */

import { createRequire } from 'node:module';
import React, { useMemo, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const brandFixture = vi.hoisted(() => {
    const g = globalThis as Record<string, unknown>;
    if (typeof g.__DEV__ === 'undefined') {
        g.__DEV__ = false;
    }
    if (!g.ErrorUtils) {
        g.ErrorUtils = {
            setGlobalHandler: () => undefined,
            getGlobalHandler: () => () => undefined,
        };
    }
    return {
        slug: 'icf-summit-2027',
        displayName: 'ICF Summit 2027',
        tabs: ['you'] as readonly string[],
        enabledModules: ['BizAppsEvents'] as readonly string[] | undefined,
        allowServerSwitching: true,
    };
});

type TestMJStatus = 'loading' | 'no-token' | 'ready' | 'error';

const mjStore = vi.hoisted(() => {
    let snapshot = {
        status: 'no-token' as TestMJStatus,
        forceUpdateRequired: false,
        hasSwitchedServer: false,
    };
    const listeners = new Set<() => void>();
    const notify = () => {
        for (const listener of listeners) listener();
    };
    return {
        getSnapshot: () => snapshot,
        setStatus: (next: TestMJStatus) => {
            snapshot = { ...snapshot, status: next };
            notify();
        },
        setForceUpdate: (force: boolean, switched: boolean) => {
            snapshot = { ...snapshot, forceUpdateRequired: force, hasSwitchedServer: switched };
            notify();
        },
        resetState: () => {
            snapshot = { status: 'no-token', forceUpdateRequired: false, hasSwitchedServer: false };
            notify();
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
});

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaProvider: ({ children }: { children?: React.ReactNode }) => children ?? null,
    SafeAreaView: ({ children, ...props }: { children?: React.ReactNode } & Record<string, unknown>) =>
        React.createElement('SafeAreaView', props, children),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 }),
    initialWindowMetrics: {
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, right: 0, bottom: 20, left: 0 },
    },
}));

vi.mock('react-native-screens', () => ({
    enableScreens: () => undefined,
    screensEnabled: () => false,
    ScreenContainer: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('ScreenContainer', null, children),
    Screen: ({ children }: { children?: React.ReactNode }) => React.createElement('Screen', null, children),
    NativeScreen: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('NativeScreen', null, children),
    ScreenStack: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('ScreenStack', null, children),
    ScreenStackItem: ({ children }: { children?: React.ReactNode }) =>
        React.createElement('ScreenStackItem', null, children),
    ScreenStackHeaderConfig: () => null,
    ScreenStackHeaderCenterView: () => null,
    ScreenStackHeaderLeftView: () => null,
    ScreenStackHeaderRightView: () => null,
    ScreenStackHeaderBackButtonImage: () => null,
    ScreenStackHeaderSearchBarView: () => null,
    ScreenStackHeaderSubview: () => null,
    FullWindowOverlay: ({ children }: { children?: React.ReactNode }) => children ?? null,
    SearchBar: () => null,
}));

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return {
                scheme: 'morecheese',
                extra: {
                    mjBrand: {
                        slug: brandFixture.slug,
                        displayName: brandFixture.displayName,
                        api: {
                            defaultServerUrl: 'https://api.icf-summit.org/graphql',
                            allowServerSwitching: brandFixture.allowServerSwitching,
                        },
                        capabilities: {
                            tabs: brandFixture.tabs,
                            enabledModules: brandFixture.enabledModules,
                        },
                    },
                },
            };
        },
    },
}));

vi.mock('expo-clipboard', () => ({
    getStringAsync: async () => '',
    setStringAsync: async () => true,
}));

vi.mock('expo-linking', () => ({
    createURL: (path: string) => `morecheese://${path.replace(/^\/+/, '')}`,
    getInitialURL: vi.fn(async () => null),
    addEventListener: vi.fn(() => ({ remove: () => undefined })),
    parse: (url: string) => ({ path: url }),
}));

vi.mock('expo-splash-screen', () => ({
    preventAutoHideAsync: vi.fn(async () => true),
    hideAsync: vi.fn(async () => true),
}));

vi.mock('expo-updates', () => ({
    isEnabled: false,
    checkForUpdateAsync: vi.fn(async () => ({ isAvailable: false })),
    fetchUpdateAsync: vi.fn(async () => ({ isNew: false })),
    reloadAsync: vi.fn(async () => undefined),
}));

vi.mock('expo-modules-core', () => ({
    Platform: { OS: 'ios' },
    EventEmitter: class {
        public addListener() { return { remove: () => undefined }; }
        public removeAllListeners() { /* no-op */ }
    },
    requireNativeModule: () => ({}),
    requireOptionalNativeModule: () => null,
    requireNativeViewManager: () => 'NativeView',
    NativeModulesProxy: {},
}));

vi.mock('expo-asset', () => ({
    Asset: { fromModule: () => ({ uri: '' }) },
}));

vi.mock('@/auth/useAuth0Auth', () => ({
    useAuth0Auth: () => ({ signIn: vi.fn(), ready: false, configured: false }),
}));

vi.mock('@/auth/useMsalAuth', () => ({
    useMsalAuth: () => ({ signIn: vi.fn(), ready: false, configured: false }),
}));

vi.mock('@/auth/LockAwareModal', () => ({
    LockAwareModal: ({ visible, children }: { visible?: boolean; children?: React.ReactNode }) =>
        visible ? React.createElement('Modal', null, children) : null,
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => {
        const snap = useSyncExternalStore(mjStore.subscribe, mjStore.getSnapshot, mjStore.getSnapshot);
        const status = snap.status;
        return {
            status,
            error: null,
            authMethod: status === 'ready' ? 'dev-token' : null,
            brandDisplayName: brandFixture.displayName,
            brandSlug: brandFixture.slug,
            brandLogos: {},
            activeServerUrl: snap.hasSwitchedServer
                ? 'https://strict-tenant.example.org/graphql'
                : 'https://api.icf-summit.org/graphql',
            hasSwitchedServer: snap.hasSwitchedServer,
            workspaceExplorerUrl: null,
            allowServerSwitching: brandFixture.allowServerSwitching,
            stampedBrand: {
                Slug: brandFixture.slug,
                DisplayName: brandFixture.displayName,
                LoginTagline: null,
                DistributionTier: 'container',
                IosAppStoreId: null,
                DefaultServerUrl: 'https://api.icf-summit.org/graphql',
                ExplorerUrl: '',
                AllowServerSwitching: brandFixture.allowServerSwitching,
                ThemeFallback: null,
                Logos: {},
                Links: {
                    PrivacyPolicyUrl: null,
                    TermsOfServiceUrl: null,
                    SupportUrl: null,
                    DocsUrl: null,
                    HomepageUrl: null,
                },
                Capabilities: {
                    Tabs: brandFixture.tabs,
                    DesktopControlEnabled: false,
                    RealtimeVoiceEnabled: true,
                    AppleSignInEnabled: false,
                    EnabledModules: brandFixture.enabledModules,
                },
            },
            discoveredProviders: [],
            loginScreen: null,
            versionPolicy: snap.forceUpdateRequired
                ? {
                      minSupportedVersion: '9.0.0',
                      recommendedVersion: '9.0.0',
                      updateUrl: null,
                      releaseNotesUrl: null,
                      forceUpdate: true,
                      message: 'Strict workspace requires v9.0.0',
                  }
                : null,
            forceUpdateRequired: snap.forceUpdateRequired,
            refreshRuntimeBrandAndPolicy: vi.fn(async () => undefined),
            resetToDefaultServer: vi.fn(async () => {
                if (!brandFixture.allowServerSwitching) return;
                mjStore.setForceUpdate(false, false);
                mjStore.setStatus('no-token');
            }),
            bootWithAuth0Tokens: vi.fn(async () => undefined),
            bootWithMsalTokens: vi.fn(async () => undefined),
            bootWithExternalToken: vi.fn(async () => undefined),
            setDevToken: vi.fn(async () => undefined),
            signOut: vi.fn(async () => undefined),
        };
    },
}));

import { Linking } from 'react-native';
import { Redirect, Stack, type Href } from 'expo-router';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { inMemoryContext } from 'expo-router/build/testing-library/context-stubs';
import { ReadExpoStampedMobileBrandConfig } from '@/brand/expo-brand-config';
import { BootGate } from '@/boot/BootGate';
import { ThemeProvider } from '@/theme/ThemeContext';
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import { LoadMJApprovalsMobilePlugin } from '@/host/plugins/MJApprovalsMobilePlugin';
import { LoadMJInboxMobilePlugin } from '@/host/plugins/MJInboxMobilePlugin';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import {
    PluginDeepLinkReplayBoot,
    PluginDeepLinksBoot,
} from '@/navigation/plugin-deep-link-dispatcher';
import { PluginDeepLinkCoordinator } from '@/navigation/plugin-deep-link-matcher';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { useMJ } from '@/providers/mj-provider';
import LoginScreen from '../../app/login';
import TabsLayout from '../../app/(tabs)/_layout';
import PluginsTabLayout from '../../app/(tabs)/(plugins)/_layout';
import PluginSurfaceRouteScreen from '../../app/(tabs)/(plugins)/plugin/[slug]';

interface TestRendererModule {
    readonly create: (element: React.ReactElement) => {
        readonly toJSON: () => unknown;
        readonly unmount: () => void;
    };
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

function collectRenderedText(node: unknown): string {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectRenderedText).join(' ');
    if (typeof node === 'object' && 'children' in node) {
        return collectRenderedText((node as { children?: unknown }).children);
    }
    return '';
}

function findNodeByTestID(
    node: unknown,
    testID: string,
): { props?: Record<string, unknown>; children?: unknown } | null {
    if (node === null || node === undefined || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
        for (const child of node) {
            const match = findNodeByTestID(child, testID);
            if (match) return match;
        }
        return null;
    }
    const rec = node as { props?: Record<string, unknown>; children?: unknown };
    if (rec.props?.testID === testID) {
        return rec;
    }
    if (rec.children !== undefined) {
        return findNodeByTestID(rec.children, testID);
    }
    return null;
}

function collectTestIDs(node: unknown, out: string[] = []): string[] {
    if (node === null || node === undefined || typeof node === 'boolean') return out;
    if (Array.isArray(node)) {
        for (const child of node) collectTestIDs(child, out);
        return out;
    }
    if (typeof node === 'object') {
        const record = node as { props?: { testID?: unknown }; children?: unknown };
        if (typeof record.props?.testID === 'string') {
            out.push(record.props.testID);
        }
        if (record.children !== undefined) {
            collectTestIDs(record.children, out);
        }
    }
    return out;
}

/** Stub Home route mirroring the exact redirect logic of `app/(tabs)/(home)/index.tsx`. */
function StubHomeIndex() {
    const { stampedBrand } = useMJ();
    const initialRedirect = useMemo(() => {
        const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
        const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
        const tabPlan = ResolveShellTabPlan({
            BrandTabs: stampedBrand.Capabilities.Tabs,
            EnabledModules: enabledModules,
            ContributedTabs: contributedTabs,
        });
        if (!tabPlan.VisibleBuiltInTabs.has('home')) {
            const firstRoute = ResolveInitialTabRoute(tabPlan);
            if (firstRoute !== '/') {
                return firstRoute;
            }
        }
        return null;
    }, [stampedBrand.Capabilities.Tabs, stampedBrand.Capabilities.EnabledModules]);

    if (initialRedirect) {
        return <Redirect href={initialRedirect as Href} />;
    }
    return (
        <View testID="stub-home-screen">
            <Text>Companion Home Screen</Text>
        </View>
    );
}

function SimpleGroupStack() {
    return <Stack screenOptions={{ headerShown: false }} />;
}

function RealRootLayout() {
    const initialBrand = ReadExpoStampedMobileBrandConfig();
    return (
        <ThemeProvider InitialBrand={initialBrand}>
            <PluginDeepLinksBoot DeferReplay={true} />
            <BootGate>
                <Stack screenOptions={{ headerShown: false }} />
                <PluginDeepLinkReplayBoot />
            </BootGate>
        </ThemeProvider>
    );
}

function buildRealRouteContext() {
    return inMemoryContext({
        _layout: RealRootLayout,
        login: LoginScreen,
        '(tabs)/_layout': TabsLayout,
        '(tabs)/(home)/_layout': SimpleGroupStack,
        '(tabs)/(home)/index': StubHomeIndex,
        '(tabs)/(plugins)/_layout': PluginsTabLayout,
        '(tabs)/(plugins)/plugin/[slug]': PluginSurfaceRouteScreen,
        '(tabs)/(inbox)/_layout': SimpleGroupStack,
        '(tabs)/(inbox)/inbox': () => (
            <View testID="stub-inbox-screen">
                <Text>Inbox Screen</Text>
            </View>
        ),
        '(tabs)/(chats)/_layout': SimpleGroupStack,
        '(tabs)/(chats)/conversations': () => (
            <View testID="stub-chats-screen">
                <Text>Chats Screen</Text>
            </View>
        ),
        '(tabs)/(apps)/_layout': SimpleGroupStack,
        '(tabs)/(apps)/apps': () => (
            <View testID="stub-apps-screen">
                <Text>Apps Screen</Text>
            </View>
        ),
        '(tabs)/(you)/_layout': SimpleGroupStack,
        '(tabs)/(you)/profile': () => (
            <View testID="stub-you-screen">
                <Text>Profile Screen</Text>
            </View>
        ),
    });
}

async function flushMicrotasks(rounds: number = 4): Promise<void> {
    for (let i = 0; i < rounds; i += 1) {
        await Promise.resolve();
    }
}

let activeRoot: { readonly toJSON: () => unknown; readonly unmount: () => void } | null = null;

beforeAll(() => {
    const g = globalThis as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    if (typeof g.requestAnimationFrame !== 'function') {
        g.requestAnimationFrame = (cb: (ts: number) => void) => setTimeout(() => cb(Date.now()), 0);
        g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
    }
    if (typeof g.window === 'undefined') {
        const fakeLocation = { href: 'http://localhost/', origin: 'http://localhost', pathname: '/', search: '', hash: '' };
        const fakeHistory = {
            state: null as unknown,
            replaceState: (state: unknown, _title: string, url?: string | URL | null) => {
                fakeHistory.state = state;
                if (typeof url === 'string') {
                    const parsed = new URL(url, fakeLocation.origin);
                    fakeLocation.href = parsed.href;
                    fakeLocation.pathname = parsed.pathname;
                    fakeLocation.search = parsed.search;
                    fakeLocation.hash = parsed.hash;
                }
            },
            pushState: (state: unknown, _title: string, url?: string | URL | null) => {
                fakeHistory.state = state;
                if (typeof url === 'string') {
                    const parsed = new URL(url, fakeLocation.origin);
                    fakeLocation.href = parsed.href;
                    fakeLocation.pathname = parsed.pathname;
                    fakeLocation.search = parsed.search;
                    fakeLocation.hash = parsed.hash;
                }
            },
            go: () => undefined,
            back: () => undefined,
        };
        g.window = {
            location: fakeLocation,
            history: fakeHistory,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
            dispatchEvent: () => true,
        };
        g.location = fakeLocation;
        g.history = fakeHistory;
    }
    process.env.EXPO_ROUTER_IMPORT_MODE = 'sync';
    LoadMJInboxMobilePlugin();
    LoadMJApprovalsMobilePlugin();
    LoadReferenceEventsMobilePlugin();
});

beforeEach(() => {
    PluginDeepLinkCoordinator.Instance.Reset();
    mjStore.resetState();
    brandFixture.tabs = ['you'];
    brandFixture.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
    brandFixture.allowServerSwitching = true;
    vi.mocked(Linking.getInitialURL).mockResolvedValue(null);
    const g = globalThis as { location?: { href: string; pathname: string; search: string; hash: string } };
    if (g.location) {
        g.location.href = 'http://localhost/';
        g.location.pathname = '/';
        g.location.search = '';
        g.location.hash = '';
    }
});

afterEach(async () => {
    if (activeRoot) {
        await TestRenderer.act(async () => {
            activeRoot?.unmount();
        });
        activeRoot = null;
    }
});

describe('Real expo-router 6.0.24 plugin-first interactive sign-in flow (F-1)', () => {
    it.each([
        { label: "schema-valid tabs ['you']", tabs: ['you'] as readonly string[] },
        { label: "explicit tabs ['events-agenda', 'you']", tabs: ['events-agenda', 'you'] as readonly string[] },
    ])(
        'lands on Events Agenda screen (never Module surface unavailable) after no-token -> loading -> ready with $label',
        async ({ tabs }) => {
            brandFixture.tabs = tabs;
            brandFixture.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
            mjStore.setStatus('no-token');

            const ctx = buildRealRouteContext();
            await TestRenderer.act(async () => {
                activeRoot = TestRenderer.create(<ExpoRoot context={ctx} location={new URL('morecheese:///')} />);
                await flushMicrotasks();
            });

            // Starts unauthenticated on real LoginScreen
            const loginText = collectRenderedText(activeRoot!.toJSON());
            expect(loginText).toContain('ICF Summit 2027');

            // Interactive sign-in: BootGate unmounts Stack during 'loading', then remounts on 'ready'
            await TestRenderer.act(async () => {
                mjStore.setStatus('loading');
                await flushMicrotasks();
            });
            expect(collectRenderedText(activeRoot!.toJSON())).toContain('Connecting');

            await TestRenderer.act(async () => {
                mjStore.setStatus('ready');
                await flushMicrotasks(8);
            });

            const readyJson = activeRoot!.toJSON();
            const readyText = collectRenderedText(readyJson);
            const testIDs = collectTestIDs(readyJson);

            expect(readyText).not.toContain('Module surface unavailable');
            expect(readyText).not.toContain('This plugin module is not enabled');
            expect(testIDs).toContain('events-agenda-screen');
            expect(readyText).toContain('Opening Keynote: Coaching & AI Governance 2027');
            const agendaTab = findNodeByTestID(readyJson, 'tab-events-agenda');
            expect(agendaTab?.props?.accessibilityState).toEqual({ selected: true });
        },
    );

    it('control: lands on Home screen after no-token -> loading -> ready when tabs are [home, you]', async () => {
        brandFixture.tabs = ['home', 'you'];
        brandFixture.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        mjStore.setStatus('no-token');

        const ctx = buildRealRouteContext();
        await TestRenderer.act(async () => {
            activeRoot = TestRenderer.create(<ExpoRoot context={ctx} location={new URL('morecheese:///')} />);
            await flushMicrotasks();
        });

        await TestRenderer.act(async () => {
            mjStore.setStatus('loading');
            await flushMicrotasks();
        });
        await TestRenderer.act(async () => {
            mjStore.setStatus('ready');
            await flushMicrotasks(8);
        });

        const readyJson = activeRoot!.toJSON();
        expect(collectTestIDs(readyJson)).toContain('stub-home-screen');
        expect(collectRenderedText(readyJson)).toContain('Companion Home Screen');
    });

    it('already-signed-in launch (loading -> ready) on plugin-first brand renders Events Agenda screen cleanly', async () => {
        brandFixture.tabs = ['you'];
        brandFixture.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        mjStore.setStatus('loading');

        const ctx = buildRealRouteContext();
        await TestRenderer.act(async () => {
            activeRoot = TestRenderer.create(<ExpoRoot context={ctx} location={new URL('morecheese:///')} />);
            await flushMicrotasks();
        });
        await TestRenderer.act(async () => {
            mjStore.setStatus('ready');
            await flushMicrotasks(8);
        });

        const readyJson = activeRoot!.toJSON();
        expect(collectRenderedText(readyJson)).not.toContain('Module surface unavailable');
        expect(collectTestIDs(readyJson)).toContain('events-agenda-screen');
    });

    it('replays a cold-start plugin deep link interrupted by sign-in (loading -> no-token -> loading -> ready) onto the targeted session', async () => {
        brandFixture.tabs = ['home', 'events-agenda', 'you'];
        brandFixture.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        vi.mocked(Linking.getInitialURL).mockResolvedValue('morecheese://events/session/icf-keynote-01');
        mjStore.setStatus('loading');

        const ctx = buildRealRouteContext();
        await TestRenderer.act(async () => {
            activeRoot = TestRenderer.create(<ExpoRoot context={ctx} location={new URL('morecheese:///')} />);
            await flushMicrotasks(4);
        });

        // Boot finds no token -> redirects to LoginScreen
        await TestRenderer.act(async () => {
            mjStore.setStatus('no-token');
            await flushMicrotasks(4);
        });
        expect(collectRenderedText(activeRoot!.toJSON())).toContain('ICF Summit 2027');

        // User signs in: loading -> ready -> replays directly to session icf-keynote-01 (not Home!)
        await TestRenderer.act(async () => {
            mjStore.setStatus('loading');
            await flushMicrotasks(4);
        });
        await TestRenderer.act(async () => {
            mjStore.setStatus('ready');
            await flushMicrotasks(8);
        });

        const readyJson = activeRoot!.toJSON();
        const testIDs = collectTestIDs(readyJson);
        expect(testIDs).toContain('events-agenda-screen');
        expect(testIDs).toContain('events-agenda-selected-session');
        expect(collectRenderedText(readyJson)).toContain('Opening Keynote: Coaching & AI Governance 2027');
    });

    it('BootGate + HardUpdateModal offers "Use a different workspace" on Tier 1 switched workspace and keeps Tier 3 non-dismissible (F-3)', async () => {
        // 1. Tier 1 Container switched to a workspace that forces an update
        brandFixture.allowServerSwitching = true;
        brandFixture.tabs = ['home', 'you'];
        mjStore.setForceUpdate(true, true);

        const ctx = buildRealRouteContext();
        await TestRenderer.act(async () => {
            activeRoot = TestRenderer.create(<ExpoRoot context={ctx} location={new URL('morecheese:///')} />);
            await flushMicrotasks();
        });

        const modalJson = activeRoot!.toJSON();
        expect(collectTestIDs(modalJson)).toContain('hard-update-modal');
        const switchBtn = findNodeByTestID(modalJson, 'hard-update-switch-workspace-btn');
        expect(switchBtn).not.toBeNull();

        // Clicking "Use a different workspace" exits the hard-update gate back to LoginScreen
        await TestRenderer.act(async () => {
            await (switchBtn!.props?.onPress as () => Promise<void>)();
            await flushMicrotasks(4);
        });
        const afterResetJson = activeRoot!.toJSON();
        expect(collectTestIDs(afterResetJson)).not.toContain('hard-update-modal');
        expect(collectRenderedText(afterResetJson)).toContain('ICF Summit 2027');

        // 2. Tier 3 Locked Build: no escape button on HardUpdateModal
        await TestRenderer.act(async () => {
            activeRoot?.unmount();
            activeRoot = null;
        });
        brandFixture.allowServerSwitching = false;
        mjStore.setForceUpdate(true, true);

        await TestRenderer.act(async () => {
            activeRoot = TestRenderer.create(<ExpoRoot context={ctx} location={new URL('morecheese:///')} />);
            await flushMicrotasks();
        });
        const tier3Json = activeRoot!.toJSON();
        expect(collectTestIDs(tier3Json)).toContain('hard-update-modal');
        expect(findNodeByTestID(tier3Json, 'hard-update-switch-workspace-btn')).toBeNull();
    });
});
