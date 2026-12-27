import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetActiveSessionService } from '@memberjunction/ng-base-application';
import { ShellComponent } from './shell.component';
import type { ShellChromeFlags } from './shell-chrome-policy';

/** The call host's owner token (only the owner may toggle immersive mode). */
const OWNER = 'call-host-owner';

/**
 * MJ Meet immersive mode: while the live call is on screen the shell collapses its header and tab strip and narrows
 * `ChromeFlags.chatOverlay`, so `MJExplorerAppComponent.ShowChatOverlay` drops the floating chat FAB. Minimizing to the
 * PiP (immersive off) or switching away from the call's tab restores everything while the call stays alive.
 */
const BASE_FLAGS: ShellChromeFlags = {
    searchBar: true,
    searchPreview: true,
    notifications: true,
    appSwitcher: true,
    appSwitcherStyle: 'auto',
    navBarApps: true,
    appNav: true,
    chatOverlay: true,
    activity: true,
    mobileNavActions: true,
    tabStrip: true,
    appConfigure: true,
    shiftClickOpensNewTab: true,
    recordOpenStyle: 'records',
};

interface Harness {
    shell: ShellComponent;
    session: MeetActiveSessionService;
    markForCheck: ReturnType<typeof vi.fn>;
    setViewingCall: (viewing: boolean) => void;
}

function createHarness(): Harness {
    const session = new MeetActiveSessionService();
    session.RegisterSession({
        SessionId: 'mtg-h', RoomName: 'mj-mtg-h', MeetingId: 'mtg-h', Title: 'Acme Corp sync',
        SourceDriverClass: 'MeetingsResource', MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false,
        ActiveSpeakerName: null, ParticipantCount: 2, PreviewVideoStream: null,
    }, OWNER);
    const markForCheck = vi.fn();
    let viewingCall = true;
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    Reflect.set(shell, 'meetActiveSession', session);
    Reflect.set(shell, 'subscriptions', []);
    Reflect.set(shell, 'meetImmersiveModeActive', false);
    Reflect.set(shell, 'immersiveChromeFlagsMemo', null);
    Reflect.set(shell, '_chromeFlags', BASE_FLAGS);
    Reflect.set(shell, 'cdr', { markForCheck });
    Object.defineProperty(shell, 'IsViewingMeetCallTab', { get: () => viewingCall, configurable: true });
    Object.defineProperty(shell, 'IsViewingMeetCallSourceTab', { get: () => viewingCall, configurable: true });
    Reflect.apply(Reflect.get(shell, 'subscribeMeetImmersiveMode') as () => void, shell, []);
    return { shell, session, markForCheck, setViewingCall: (v) => (viewingCall = v) };
}

describe('ShellComponent — MJ Meet immersive mode', () => {
    afterEach(() => vi.restoreAllMocks());

    it('is off until the call host enters immersive mode', () => {
        const { shell } = createHarness();
        expect(shell.IsMeetImmersiveMode).toBe(false);
        expect(shell.ChromeFlags.chatOverlay).toBe(true);
    });

    it('turns on reactively and repaints the shell (and explorer-app above it)', () => {
        const { shell, session, markForCheck } = createHarness();
        markForCheck.mockClear();
        session.SetImmersive(true, OWNER);
        expect(shell.IsMeetImmersiveMode).toBe(true);
        expect(markForCheck).toHaveBeenCalled();
    });

    it('narrows chatOverlay to false while immersive, keeping every other flag and a stable reference', () => {
        const { shell, session } = createHarness();
        session.SetImmersive(true, OWNER);
        const first = shell.ChromeFlags;
        expect(first.chatOverlay).toBe(false);
        expect({ ...first, chatOverlay: true }).toEqual(BASE_FLAGS);
        expect(shell.ChromeFlags).toBe(first);
    });

    it('restores header, tab strip and chat FAB when the user minimizes to PiP (immersive off)', () => {
        const { shell, session } = createHarness();
        session.SetImmersive(true, OWNER);
        session.SetImmersive(false, OWNER);
        expect(shell.IsMeetImmersiveMode).toBe(false);
        expect(shell.ChromeFlags).toBe(BASE_FLAGS);
    });

    it('is not immersive while the user views another tab, even with the flag still set', () => {
        const { shell, session, setViewingCall } = createHarness();
        session.SetImmersive(true, OWNER);
        setViewingCall(false);
        expect(shell.IsMeetImmersiveMode).toBe(false);
        expect(shell.ChromeFlags.chatOverlay).toBe(true);
    });

    it('leaves an already-disabled chat overlay alone', () => {
        const { shell, session } = createHarness();
        const off: ShellChromeFlags = { ...BASE_FLAGS, chatOverlay: false };
        Reflect.set(shell, '_chromeFlags', off);
        session.SetImmersive(true, OWNER);
        expect(shell.ChromeFlags).toBe(off);
    });

    it('matches the call source tab by driver class and nav item (Library never collapses a Meetings call)', () => {
        const session = new MeetActiveSessionService();
        session.RegisterSession({
            SessionId: 'mtg-1', RoomName: 'mj-mtg-1', MeetingId: 'mtg-1', Title: 'Acme Corp sync',
            SourceDriverClass: 'MeetingsResource', SourceNavItemName: 'Meetings',
            MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false,
            ActiveSpeakerName: null, ParticipantCount: 2, PreviewVideoStream: null,
        }, OWNER);
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        Reflect.set(shell, 'meetActiveSession', session);
        let activeTabId = 'tab-meetings';
        Reflect.set(shell, 'workspaceManager', {
            GetConfiguration: () => ({
                activeTabId,
                tabs: [
                    { id: 'tab-meetings', configuration: { driverClass: 'MeetingsResource', navItemName: 'Meetings' } },
                    { id: 'tab-library', configuration: { driverClass: 'MeetingsResource', navItemName: 'Library' } },
                ],
            }),
        });
        expect(shell.IsViewingMeetCallSourceTab).toBe(true);
        activeTabId = 'tab-library';
        expect(shell.IsViewingMeetCallSourceTab).toBe(false);
    });

    it('Meetings -> Library -> Meetings with a minimized call: PiP Return lands on the exact Meetings tab (H1)', async () => {
        const session = new MeetActiveSessionService();
        const restore = vi.fn();
        session.RegisterSession(
            {
                SessionId: 'mtg-1', RoomName: 'mj-mtg-1', MeetingId: 'mtg-1', Title: 'Acme Corp sync',
                SourceDriverClass: 'MeetingsResource', SourceNavItemName: 'Meetings', SourceTabId: 'tab-meetings',
                MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false,
                ActiveSpeakerName: null, ParticipantCount: 2, PreviewVideoStream: null,
            }, OWNER,
            { RestoreCall: restore },
        );
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        Reflect.set(shell, 'meetActiveSession', session);
        const appId = '4FBD1C76-BE86-448D-815F-42100DCEC010';
        // The Library tab comes FIRST in the strip: a first-match lookup used to pick it.
        const tabs = [
            { id: 'tab-library', applicationId: appId, configuration: { driverClass: 'MeetLibraryResource', navItemName: 'Library' } },
            { id: 'tab-meetings', applicationId: appId, configuration: { driverClass: 'MeetingsResource', navItemName: 'Meetings' } },
        ];
        let activeTabId = 'tab-meetings';
        const setActive = vi.fn((id: string) => (activeTabId = id));
        Reflect.set(shell, 'workspaceManager', { GetConfiguration: () => ({ activeTabId, tabs }), SetActiveTab: setActive });
        Reflect.set(shell, 'ActiveApp', { ID: appId });
        Reflect.set(shell, 'appManager', { SetActiveApp: vi.fn() });

        expect(shell.IsViewingMeetCallSourceTab).toBe(true);
        activeTabId = 'tab-library'; // Meetings -> Library: never the call's tab, never immersive
        expect(shell.IsViewingMeetCallSourceTab).toBe(false);
        await shell.OnReturnToMeetCall(); // PiP Return from the Library tab
        expect(setActive).toHaveBeenLastCalledWith('tab-meetings');
        expect(restore).toHaveBeenCalledOnce();
        expect(shell.IsViewingMeetCallSourceTab).toBe(true);
    });

    it('without a registered tab id, Return still prefers the driver-class tab over any other Meet tab (H1)', async () => {
        const session = new MeetActiveSessionService();
        session.RegisterSession({
            SessionId: 'mtg-1', RoomName: 'mj-mtg-1', MeetingId: 'mtg-1', Title: 'Acme',
            SourceDriverClass: 'MeetingsResource', SourceNavItemName: 'Meetings',
            MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false,
            ActiveSpeakerName: null, ParticipantCount: 1, PreviewVideoStream: null,
        }, OWNER);
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        Reflect.set(shell, 'meetActiveSession', session);
        const appId = '4FBD1C76-BE86-448D-815F-42100DCEC010';
        const setActive = vi.fn();
        Reflect.set(shell, 'workspaceManager', {
            GetConfiguration: () => ({
                activeTabId: 'tab-library',
                tabs: [
                    { id: 'tab-library', applicationId: appId, configuration: { driverClass: 'MeetLibraryResource', navItemName: 'Library' } },
                    { id: 'tab-meetings', applicationId: appId, configuration: { driverClass: 'MeetingsResource', navItemName: 'Meetings' } },
                ],
            }),
            SetActiveTab: setActive,
        });
        Reflect.set(shell, 'ActiveApp', { ID: appId });
        Reflect.set(shell, 'appManager', { SetActiveApp: vi.fn() });
        await shell.OnReturnToMeetCall();
        expect(setActive).toHaveBeenCalledWith('tab-meetings');
    });

    it('binds the template: header collapses and the tab strip hides while immersive', () => {
        const html = readFileSync(join(__dirname, 'shell.component.html'), 'utf8');
        const css = readFileSync(join(__dirname, 'shell.component.css'), 'utf8');
        expect(html).toContain('[class.shell-container--meet-immersive]="IsMeetImmersiveMode"');
        expect(html).toContain('[class.hide-tab-bar]="!tabBarVisible || !ShowTabStrip || TabStripHidden || IsMeetImmersiveMode"');
        expect(html).toContain('[Hidden]="IsMeetImmersiveMode"');
        expect(css).toMatch(/\.shell-container--meet-immersive > \.shell-header,[\s\S]*?display: none;/);
    });
});
