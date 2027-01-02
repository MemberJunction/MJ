import { createRequire } from 'node:module';
import type React from 'react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

interface TestRendererInstanceNode {
    readonly type: string;
    readonly props: Record<string, unknown>;
    readonly children: readonly (TestRendererInstanceNode | string)[];
    readonly findByProps: (props: Record<string, unknown>) => TestRendererInstanceNode;
    readonly findAllByProps: (props: Record<string, unknown>) => TestRendererInstanceNode[];
}
interface TestRendererInstance {
    readonly root: TestRendererInstanceNode;
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
    usePathname: () => '/inbox',
}));

vi.mock('expo-constants', () => ({
    default: { expoConfig: { extra: {} } },
}));

import { ThemeProvider } from '@/theme/ThemeContext';
import {
    CanArchiveInboxThread,
    CanDeleteInboxThread,
    type InboxThreadItem,
} from '@/inbox/inbox-triage-state';
import { MobileInboxThreadDetail } from '@/inbox/MobileInboxThreadDetail';
import { MobileInboxSwipeRow } from '@/inbox/MobileInboxSwipeRow';
import { ParseMobileChannelCapabilities } from '@/data/services/unified-inbox';

function makeMobileThread(overrides: Partial<InboxThreadItem> = {}): InboxThreadItem {
    return {
        ThreadKey: 'thr-1',
        Subject: 'Project Sync',
        Preview: 'Latest update',
        SenderName: 'Maya Chen',
        Channel: 'outlook',
        ReceivedLabel: '5m',
        IsUnread: true,
        IsShared: false,
        IsExternal: false,
        LinkedEntities: [],
        Source: 'inbox',
        ...overrides,
    };
}

describe('MobileApp Provider-Capability-Driven Archive & Delete Controls', () => {
    it('parses provider CapabilitiesJSON without hardcoded provider names', () => {
        const outlookCaps = ParseMobileChannelCapabilities(
            JSON.stringify({
                Shape: 'Mail',
                SupportsArchive: true,
                SupportsDelete: true,
                SupportsTrash: true,
                SupportsEmptyTrash: true,
            }),
        );
        expect(outlookCaps).toEqual({
            SupportsArchive: true,
            SupportsDelete: true,
            SupportsTrash: true,
            SupportsRestoreFromTrash: true,
            SupportsEmptyTrash: true,
        });

        const teamsCaps = ParseMobileChannelCapabilities(
            JSON.stringify({
                Shape: 'Conversation',
                SupportsArchive: false,
                SupportsDelete: false,
                SupportsTrash: false,
                SupportsEmptyTrash: false,
            }),
        );
        expect(teamsCaps).toEqual({
            SupportsArchive: false,
            SupportsDelete: false,
            SupportsTrash: false,
            SupportsRestoreFromTrash: false,
            SupportsEmptyTrash: false,
        });

        expect(CanArchiveInboxThread(makeMobileThread({ Capabilities: outlookCaps }))).toBe(true);
        expect(CanDeleteInboxThread(makeMobileThread({ Capabilities: outlookCaps }))).toBe(true);
        expect(CanArchiveInboxThread(makeMobileThread({ Capabilities: teamsCaps }))).toBe(false);
        expect(CanDeleteInboxThread(makeMobileThread({ Capabilities: teamsCaps }))).toBe(false);
    });

    it('hides Archive & Delete in MobileInboxThreadDetail when Capabilities.SupportsArchive/SupportsDelete are false (Teams DM/Channel)', async () => {
        const teamsThread = makeMobileThread({
            ThreadKey: 'thr-teams-1',
            Channel: 'teams',
            Subject: 'Teams DM with Ops',
            Capabilities: {
                SupportsArchive: false,
                SupportsDelete: false,
                SupportsTrash: false,
                SupportsEmptyTrash: false,
            },
        });

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: teamsThread,
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: vi.fn(),
                        OnDelete: vi.fn(),
                        InitialMessages: [],
                    }),
                ),
            );
        });

        expect(renderer.root.findAllByProps({ testID: 'inbox-detail-archive' })).toHaveLength(0);
        expect(renderer.root.findAllByProps({ testID: 'inbox-detail-delete' })).toHaveLength(0);
        renderer.unmount();
    });

    it('shows Archive & Delete in MobileInboxThreadDetail and hides Archive in MobileInboxSwipeRow when SupportsArchive=false', async () => {
        const onArchive = vi.fn();
        const onDelete = vi.fn();
        const mailThread = makeMobileThread({
            ThreadKey: 'thr-mail-1',
            Channel: 'outlook',
            Subject: 'Board Packet',
            Capabilities: {
                SupportsArchive: true,
                SupportsDelete: true,
                SupportsTrash: true,
                SupportsEmptyTrash: true,
            },
        });

        let detailRenderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            detailRenderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxThreadDetail, {
                        Thread: mailThread,
                        OnBack: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnArchive: onArchive,
                        OnDelete: onDelete,
                        InitialMessages: [],
                    }),
                ),
            );
        });

        const archiveBtn = detailRenderer.root.findByProps({ testID: 'inbox-detail-archive' });
        const deleteBtn = detailRenderer.root.findByProps({ testID: 'inbox-detail-delete' });
        expect(archiveBtn).toBeTruthy();
        expect(deleteBtn).toBeTruthy();
        await TestRenderer.act(async () => {
            (deleteBtn.props['onPress'] as () => void)();
        });
        expect(onDelete).toHaveBeenCalledWith('thr-mail-1');
        detailRenderer.unmount();

        // Also check MobileInboxSwipeRow hides Archive when SupportsArchive=false
        const nonArchivable = makeMobileThread({
            ThreadKey: 'thr-teams-row',
            Channel: 'teams',
            Capabilities: { SupportsArchive: false, SupportsDelete: false },
        });
        let rowRenderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            rowRenderer = TestRenderer.create(
                createElement(
                    ThemeProvider,
                    null,
                    createElement(MobileInboxSwipeRow, {
                        Thread: nonArchivable,
                        IsSelected: false,
                        InitialSwipeMode: 'right-actions',
                        OnOpenThread: vi.fn(),
                        OnToggleRead: vi.fn(),
                        OnSnooze: vi.fn(),
                        OnToggleStar: vi.fn(),
                        OnArchive: vi.fn(),
                        OnDelete: vi.fn(),
                        OnOpenConnectedSheet: vi.fn(),
                        OnOpenEntityRecord: vi.fn(),
                    }),
                ),
            );
        });

        expect(rowRenderer.root.findAllByProps({ testID: 'inbox-swipe-archive-thr-teams-row' })).toHaveLength(0);
        rowRenderer.unmount();
    });
});
