/**
 * @fileoverview Unit and render tests covering:
 * 2. Sleek single-row 44px pill `MJComposer` (`[+]  Message <Agent>…  [🎤] [↑]`) +
 *    expandable `+` action tray (`Skills`, `Mention`, `Attach`, `Templates`, `Notetaker`)
 *    collapsing cleanly after selection + horizontal safe-area insets.
 * 3. Recent-threads strip hidden by default, auto-hidden in landscape, persisted via
 *    `UserInfoEngine.Instance` (`MJ: User Settings`), and toggled cleanly on the `You`
 *    Settings/Preferences screen (`ProfileScreen`).
 */

import { createRequire } from 'node:module';
import { createElement, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EdgeInsets } from 'react-native-safe-area-context';

interface TestRendererNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererNode;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

const mockState = vi.hoisted(() => ({
    width: 390,
    height: 844,
    insets: { top: 59, right: 0, bottom: 34, left: 0 } as EdgeInsets,
    currentUser: { ID: 'user-pref-1', Name: 'Amith Nagarajan', Email: 'amith@example.com', Title: 'Founder' },
    settings: new Map<string, string>(),
    setCalls: [] as Array<{ key: string; value: string }>,
    routerPush: vi.fn(),
    routerReplace: vi.fn(),
}));

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        useWindowDimensions: () => ({
            width: mockState.width,
            height: mockState.height,
            scale: 3,
            fontScale: 1,
        }),
    };
});

vi.mock('react-native-safe-area-context', () => ({
    SafeAreaProvider: ({ children }: { children?: unknown }) => children ?? null,
    SafeAreaView: 'SafeAreaView',
    useSafeAreaInsets: () => mockState.insets,
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-constants', () => ({
    default: {
        expoConfig: { extra: {} },
    },
}));

vi.mock('expo-router', () => ({
    router: {
        push: mockState.routerPush,
        replace: mockState.routerReplace,
        back: vi.fn(),
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        public get CurrentUser() {
            return mockState.currentUser;
        }
        public static get Provider() {
            return { CurrentUser: mockState.currentUser };
        }
    }
    return { ...actual, Metadata: MockMetadata };
});

vi.mock('@memberjunction/conversations-runtime', () => ({
    DefaultAgentResolver: {
        SETTING_NAME: 'Conversations.DefaultAgentID',
        LEGACY_USER_SETTING_NAME: 'chat.defaultAgentId',
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    UserInfoEngine: {
        Instance: {
            Config: async () => undefined,
            GetSetting: (key: string) => mockState.settings.get(key),
            SetSetting: async (key: string, value: string) => {
                mockState.settings.set(key, value);
                mockState.setCalls.push({ key, value });
                return true;
            },
        },
    },
}));

vi.mock('@/components/AttachmentPicker', () => ({
    AttachmentPicker: ({ Visible }: { Visible: boolean }) =>
        Visible ? createElement('View', { testID: 'mock-attachment-picker' }) : null,
}));

vi.mock('@/data/services/attachments', () => ({
    ComposeMessageWithAttachment: (text: string) => text,
}));

vi.mock('@/components/AgentPicker', () => ({
    AgentPicker: () => null,
}));

vi.mock('@/chat/mentions/MentionSuggestions', () => ({
    MentionSuggestions: ({ Trigger }: { Trigger: string }) =>
        createElement('View', { testID: `mock-mention-suggestions-${Trigger}` }),
}));

vi.mock('@/auth/biometric', () => ({
    IsBiometricAvailable: async () => false,
}));

vi.mock('@/data/services/notifications', () => ({
    RegisterForPushNotifications: async () => ({ granted: false }),
    UnregisterDeviceToken: async () => undefined,
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({
        status: 'ready',
        signOut: vi.fn(),
        authMethod: 'auth0',
        activeServerUrl: 'https://api.example.com/graphql',
    }),
}));

import {
    COMPOSER_PILL_HEIGHT_PX,
    MJComposer,
    ResolveComposerPlaceholder,
} from '@/chat/composer/MJComposer';
import {
    GetShowChatThreadSwitcher,
    HydratePreferencesFromUserSettings,
    PrefsStorage,
    SetShowChatThreadSwitcher,
    ShouldShowChatQuickThreadSwitcher,
    USER_SETTING_KEYS,
} from '@/data/preferences';
import { ThemeProvider } from '@/theme/ThemeContext';
import ProfileScreen from '../../app/(tabs)/(you)/profile';

function flattenStyleObject(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (Array.isArray(raw)) {
        return raw.reduce<Record<string, unknown>>(
            (acc, item) => ({ ...acc, ...flattenStyleObject(item) }),
            {},
        );
    }
    if (typeof raw === 'object') {
        return raw as Record<string, unknown>;
    }
    return {};
}

beforeEach(() => {
    PrefsStorage.clearAll();
    mockState.width = 390;
    mockState.height = 844;
    mockState.insets = { top: 59, right: 0, bottom: 34, left: 0 };
    mockState.settings.clear();
    mockState.setCalls = [];
    mockState.routerPush.mockReset();
    mockState.routerReplace.mockReset();
});

describe('2. Single-row 44px pill MJComposer + expandable "+" action tray', () => {
    it('ResolveComposerPlaceholder adapts to active agent name and respects explicit override', () => {
        expect(ResolveComposerPlaceholder(undefined, 'Sage')).toBe('Message Sage…');
        expect(ResolveComposerPlaceholder(undefined, null)).toBe('Reply…');
        expect(ResolveComposerPlaceholder('Ask anything…', 'Sage')).toBe('Ask anything…');
    });

    it('renders compact single-row 44px pill when idle with action tray collapsed by default', async () => {
        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MJComposer, {
                        OnSend: vi.fn(),
                        AgentName: 'Skip',
                        ConversationID: 'conv-1',
                    }),
                ),
            );
        });

        const pill = tree.root.findByProps({ testID: 'composer-pill' });
        expect(flattenStyleObject(pill.props.style).minHeight).toBe(COMPOSER_PILL_HEIGHT_PX);
        expect(COMPOSER_PILL_HEIGHT_PX).toBe(44);

        // Inline pill controls: [+] input [🎤] [↑]
        expect(tree.root.findAllByProps({ testID: 'composer-actions-toggle' })).toHaveLength(1);
        const input = tree.root.findByProps({ testID: 'composer-input' });
        expect(input.props.placeholder).toBe('Message Skip…');
        expect(input.props.multiline).toBe(true);
        expect(tree.root.findAllByProps({ testID: 'composer-voice-btn' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'composer-send-btn' })).toHaveLength(1);

        // Expandable action tray is collapsed by default
        expect(tree.root.findAllByProps({ testID: 'composer-action-tray' })).toHaveLength(0);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });

    it('expands "+" tray on tap revealing Skills, Mention, Attach, Templates and collapses cleanly after selection', async () => {
        const onSend = vi.fn();
        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MJComposer, {
                        OnSend: onSend,
                        AgentName: 'Sage',
                        ConversationID: 'conv-1',
                    }),
                ),
            );
        });

        // Open "+" tray
        const toggleBtn = tree.root.findByProps({ testID: 'composer-actions-toggle' });
        await TestRenderer.act(async () => {
            (toggleBtn.props.onPress as () => void)();
        });

        expect(tree.root.findAllByProps({ testID: 'composer-action-tray' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'composer-action-skills' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'composer-action-mention' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'composer-action-attach' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'composer-action-templates' })).toHaveLength(1);

        // Tap Templates -> opens templates popover -> pick Summarize -> populates draft and collapses tray
        const templatesBtn = tree.root.findByProps({ testID: 'composer-action-templates' });
        await TestRenderer.act(async () => {
            (templatesBtn.props.onPress as () => void)();
        });
        expect(tree.root.findAllByProps({ testID: 'composer-templates-popover' })).toHaveLength(1);

        const summarizeBtn = tree.root.findByProps({ testID: 'composer-template-summarize' });
        await TestRenderer.act(async () => {
            (summarizeBtn.props.onPress as () => void)();
        });
        expect(tree.root.findAllByProps({ testID: 'composer-action-tray' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'composer-templates-popover' })).toHaveLength(0);

        // Send populated template message
        const sendBtn = tree.root.findByProps({ testID: 'composer-send-btn' });
        expect(sendBtn.props.disabled).toBe(false);
        await TestRenderer.act(async () => {
            (sendBtn.props.onPress as () => void)();
        });
        expect(onSend).toHaveBeenCalledWith('Summarize the key takeaways and open questions.', null);

        // Re-open "+" tray and tap Attach -> collapses tray and opens AttachmentPicker
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-actions-toggle' }).props.onPress as () => void)();
        });
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-action-attach' }).props.onPress as () => void)();
        });
        expect(tree.root.findAllByProps({ testID: 'composer-action-tray' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'mock-attachment-picker' })).toHaveLength(1);

        // Re-open "+" tray and tap Skills -> collapses tray and opens '/' suggestions
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-actions-toggle' }).props.onPress as () => void)();
        });
        await TestRenderer.act(async () => {
            (tree.root.findByProps({ testID: 'composer-action-skills' }).props.onPress as () => void)();
        });
        expect(tree.root.findAllByProps({ testID: 'composer-action-tray' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'mock-mention-suggestions-/' })).toHaveLength(1);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });

    it('applies left/right Dynamic Island safe-area insets and bottom safe inset when IncludeBottomSafeArea is true', async () => {
        mockState.width = 852;
        mockState.height = 393;
        mockState.insets = { top: 0, right: 59, bottom: 21, left: 59 };

        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MJComposer, {
                        OnSend: vi.fn(),
                        IncludeBottomSafeArea: true,
                    }),
                ),
            );
        });

        const wrap = tree.root.findByProps({ testID: 'composer-wrap' });
        const style = flattenStyleObject(wrap.props.style);
        expect(style.paddingLeft).toBe(69); // 59px inset + 10px base gutter
        expect(style.paddingRight).toBe(69);
        expect(style.paddingBottom).toBe(21);

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});

describe('3. Recent-threads strip preference via UserInfoEngine + You screen toggle', () => {
    it('defaults to false, auto-hides in landscape even when opted in, and persists via UserInfoEngine', async () => {
        expect(GetShowChatThreadSwitcher()).toBe(false);

        // Hidden by default in portrait
        expect(
            ShouldShowChatQuickThreadSwitcher({
                PreferenceEnabled: GetShowChatThreadSwitcher(),
                IsLandscape: false,
                ChipCount: 5,
            }),
        ).toBe(false);

        // Opting in persists via UserInfoEngine (`MJ: User Settings`)
        SetShowChatThreadSwitcher(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(GetShowChatThreadSwitcher()).toBe(true);
        expect(mockState.settings.get(USER_SETTING_KEYS.showChatThreadSwitcher)).toBe('true');

        // Shown in portrait when opted in and chips exist
        expect(
            ShouldShowChatQuickThreadSwitcher({
                PreferenceEnabled: true,
                IsLandscape: false,
                ChipCount: 5,
            }),
        ).toBe(true);

        // ALWAYS auto-hidden in landscape even when preference is true
        expect(
            ShouldShowChatQuickThreadSwitcher({
                PreferenceEnabled: true,
                IsLandscape: true,
                ChipCount: 5,
            }),
        ).toBe(false);

        // Hydrating from server restores true cleanly
        PrefsStorage.clearAll();
        expect(GetShowChatThreadSwitcher()).toBe(true); // reads UserInfoEngine fallback
        mockState.settings.set(USER_SETTING_KEYS.showChatThreadSwitcher, 'false');
        await HydratePreferencesFromUserSettings();
        expect(GetShowChatThreadSwitcher()).toBe(false);
    });

    it('ProfileScreen (You tab) exposes "Show quick thread switcher in Chat" toggle wired to UserInfoEngine', async () => {
        let tree!: TestRendererInstance;
        await TestRenderer.act(async () => {
            tree = TestRenderer.create(
                createElement(ThemeProvider, null, createElement(ProfileScreen)),
            );
        });

        const toggle = tree.root
            .findAllByProps({ testID: 'setting-chat-thread-switcher' })
            .find((node) => node.type === 'Pressable');
        expect(toggle).toBeDefined();
        expect(toggle?.props.accessibilityLabel).toBe('Show quick thread switcher in Chat');
        expect(toggle?.props.accessibilityState).toEqual({ checked: false, disabled: false });

        await TestRenderer.act(async () => {
            (toggle?.props.onPress as () => void)();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(GetShowChatThreadSwitcher()).toBe(true);
        expect(mockState.settings.get(USER_SETTING_KEYS.showChatThreadSwitcher)).toBe('true');

        await TestRenderer.act(async () => {
            tree.unmount();
        });
    });
});
