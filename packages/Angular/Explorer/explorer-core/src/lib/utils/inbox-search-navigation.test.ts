import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRunViewFn } = vi.hoisted(() => ({
    mockRunViewFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        RunView = mockRunViewFn;
        static FromMetadataProvider() {
            return new MockRunView();
        }
    }
    return {
        ...actual,
        RunView: MockRunView,
    };
});

import type { IMetadataProvider } from '@memberjunction/core';
import type { ApplicationManager } from '@memberjunction/ng-base-application';
import type { NavigationService } from '@memberjunction/ng-shared';
import {
    INBOX_APPLICATION_ID,
    IsInboxSearchEntity,
    TryOpenInboxSearchResult,
} from './inbox-search-navigation';

function makeNavigation(switchResult = true): {
    nav: NavigationService;
    switchToApp: ReturnType<typeof vi.fn>;
} {
    const switchToApp = vi.fn(async () => switchResult);
    return {
        nav: { SwitchToApp: switchToApp } as unknown as NavigationService,
        switchToApp,
    };
}

function makeAppManager(appId?: string): ApplicationManager {
    return {
        GetAppByPath: vi.fn((path: string) => (path === 'inbox' && appId ? { ID: appId } : undefined)),
        GetAppByName: vi.fn((name: string) => (name === 'Inbox' && appId ? { ID: appId } : undefined)),
    } as unknown as ApplicationManager;
}

describe('inbox-search-navigation', () => {
    beforeEach(() => {
        mockRunViewFn.mockReset();
    });

    it('recognizes only MJ: Inbox Threads and MJ: Inbox Messages (case-insensitively)', () => {
        expect(IsInboxSearchEntity('MJ: Inbox Threads')).toBe(true);
        expect(IsInboxSearchEntity('  mj: inbox messages  ')).toBe(true);
        expect(IsInboxSearchEntity('MJ: Inbox Accounts')).toBe(false);
        expect(IsInboxSearchEntity('MJ: Users')).toBe(false);
        expect(IsInboxSearchEntity(null)).toBe(false);
    });

    it('returns false immediately for non-Inbox entities without touching Navigation or RunView', async () => {
        const { nav, switchToApp } = makeNavigation();
        const handled = await TryOpenInboxSearchResult({
            EntityName: 'MJ: Actions',
            RecordID: 'action-1',
            Navigation: nav,
        });
        expect(handled).toBe(false);
        expect(switchToApp).not.toHaveBeenCalled();
        expect(mockRunViewFn).not.toHaveBeenCalled();
    });

    it('routes MJ: Inbox Threads straight to Unified Inbox with ?thread=<recordId>', async () => {
        const { nav, switchToApp } = makeNavigation(true);
        const handled = await TryOpenInboxSearchResult({
            EntityName: 'MJ: Inbox Threads',
            RecordID: 'thread-abc',
            Navigation: nav,
            AppManager: makeAppManager('custom-inbox-app-id'),
        });
        expect(handled).toBe(true);
        expect(switchToApp).toHaveBeenCalledWith('custom-inbox-app-id', 'Inbox', {
            view: null,
            schedView: null,
            channel: null,
            thread: 'thread-abc',
        });
        expect(mockRunViewFn).not.toHaveBeenCalled();
    });

    it('routes MJ: Inbox Messages using RawMetadata.ThreadID without issuing a RunView lookup', async () => {
        const { nav, switchToApp } = makeNavigation(true);
        const handled = await TryOpenInboxSearchResult({
            EntityName: 'MJ: Inbox Messages',
            RecordID: 'msg-123',
            RawMetadata: JSON.stringify({ ThreadID: 'thread-from-meta' }),
            Navigation: nav,
        });
        expect(handled).toBe(true);
        expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', {
            view: null,
            schedView: null,
            channel: null,
            thread: 'thread-from-meta',
        });
        expect(mockRunViewFn).not.toHaveBeenCalled();
    });

    it('resolves MJ: Inbox Messages ThreadID via RLS-enforced RunView when RawMetadata lacks ThreadID', async () => {
        const { nav, switchToApp } = makeNavigation(true);
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [{ ThreadID: 'thread-from-db' }],
        });

        const handled = await TryOpenInboxSearchResult({
            EntityName: 'MJ: Inbox Messages',
            RecordID: 'msg-456',
            Navigation: nav,
            Provider: {} as IMetadataProvider,
        });
        expect(handled).toBe(true);
        expect(mockRunViewFn).toHaveBeenCalledWith(expect.objectContaining({
            EntityName: 'MJ: Inbox Messages',
            Fields: ['ThreadID'],
            ExtraFilter: "ID='msg-456'",
            ResultType: 'simple',
        }));
        expect(switchToApp).toHaveBeenCalledWith(INBOX_APPLICATION_ID, 'Inbox', {
            view: null,
            schedView: null,
            channel: null,
            thread: 'thread-from-db',
        });
    });

    it('returns false cleanly when RLS blocks the RunView lookup for an Inbox Message', async () => {
        const { nav, switchToApp } = makeNavigation(true);
        mockRunViewFn.mockResolvedValueOnce({
            Success: true,
            Results: [],
        });

        const handled = await TryOpenInboxSearchResult({
            EntityName: 'MJ: Inbox Messages',
            RecordID: 'msg-other-user',
            Navigation: nav,
        });
        expect(handled).toBe(false);
        expect(switchToApp).not.toHaveBeenCalled();
    });
});
