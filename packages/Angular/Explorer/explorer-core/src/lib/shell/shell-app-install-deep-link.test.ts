// Angular components in this package are partial-compiled — load the JIT compiler first
// (same convention as the other component suites in this node test environment).
import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShellComponent } from './shell.component';

/**
 * A LINK INTO AN APP THE USER HAS TO ADD FIRST MUST STILL OPEN WHAT IT POINTS TO.
 *
 * The shell answers such a link with "Add application?". It used to remember only the app, so after the
 * user added it they landed on the app's default tab and the rest of the link (nav item, record, query
 * params) was gone. `Object.create` holds the component without standing up Angular, as the other
 * shell suites here do.
 */
const APP = { ID: 'app-1', Name: 'Planning' };
const FALLBACK_APP = { ID: 'app-home', Name: 'Home' };
const LINK = '/app/planning/Plan%20%26%20Align?plan=p1&tab=critical-numbers';

function harness(url: string, changed = true) {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    const open = shell as unknown as Record<string, unknown>;
    const calls = {
        reopen: vi.fn(),
        openAppHome: vi.fn().mockResolvedValue(undefined),
        openFallback: vi.fn().mockResolvedValue(undefined),
        completeProcessing: vi.fn(),
    };
    const router = { url };
    open['router'] = router;
    open['pendingAppPath'] = null;
    open['pendingAppUrl'] = null;
    open['appManager'] = {
        CheckAppAccess: () => ({ status: 'not_installed', message: '', appName: APP.Name, appId: APP.ID }),
        GetAllApps: () => [FALLBACK_APP],
        GetDefaultLandingApp: () => null,
        InstallAppForUser: vi.fn().mockImplementation(async () => {
            // Adding the app re-emits the app list, and that handler can move the router off the link.
            router.url = '/app/planning';
            return changed ? {} : null;
        }),
        EnableAppForUser: vi.fn().mockResolvedValue(changed),
        ReloadUserApplications: vi.fn().mockResolvedValue(undefined),
    };
    open['AppAccessDialog'] = { show: vi.fn(), completeProcessing: calls.completeProcessing };
    open['reopenPage'] = calls.reopen;
    open['waitForAppAndNavigate'] = calls.openAppHome;
    // Only the real fallback calls this here: opening the added app goes through the stub above.
    open['navigateToApp'] = calls.openFallback;
    const run = shell as unknown as { handleAppAccessError(path: string, apps: unknown[]): Promise<void>; HandleLayoutError(): void };
    return { shell, calls, ask: () => run.handleAppAccessError('planning', [FALLBACK_APP]), layoutError: () => run.HandleLayoutError(), pendingLink: () => open['pendingAppUrl'], removeDialog: () => (open['AppAccessDialog'] = undefined) };
}

describe('adding or enabling an app from a link', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it.each(['install', 'enable'] as const)('%s: opens the link the user came with', async (action) => {
        const h = harness(LINK);
        await h.ask();
        await h.shell.OnAppAccessDialogResult({ action, appId: APP.ID });
        expect(h.calls.reopen).toHaveBeenCalledExactlyOnceWith(LINK);
        expect(h.calls.openAppHome).not.toHaveBeenCalled();
    });

    it.each([
        ['a nav item alone', '/app/planning/Reports'],
        ['query params alone', '/app/planning?plan=p1'],
        ['a record', '/app/planning/record/Plans/ID%7Cp1'],
    ])('keeps %s', async (_what, url) => {
        const h = harness(url);
        await h.ask();
        await h.shell.OnAppAccessDialogResult({ action: 'install', appId: APP.ID });
        expect(h.calls.reopen).toHaveBeenCalledWith(url);
    });

    it('a link to just the app opens its default tab without reloading the page', async () => {
        const h = harness('/app/planning');
        await h.ask();
        await h.shell.OnAppAccessDialogResult({ action: 'install', appId: APP.ID });
        expect(h.calls.reopen).not.toHaveBeenCalled();
        expect(h.calls.openAppHome).toHaveBeenCalledWith(APP.ID);
    });

    it.each(['install', 'enable'] as const)('%s that fails goes to the fallback app and forgets the link', async (action) => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const h = harness(LINK, false);
        await h.ask();
        await h.shell.OnAppAccessDialogResult({ action, appId: APP.ID });
        expect(h.calls.reopen).not.toHaveBeenCalled();
        expect(h.calls.openFallback).toHaveBeenCalledOnce();
        expect(h.pendingLink()).toBeNull();
    });

    it('declining forgets the link, so adding an app later from the app switcher does not reopen it', async () => {
        const h = harness(LINK);
        await h.ask();
        await h.shell.OnAppAccessDialogResult({ action: 'dismissed' });
        expect(h.calls.openFallback).toHaveBeenCalledOnce();
        await h.shell.OnAppAccessDialogResult({ action: 'install', appId: 'app-2' });
        expect(h.calls.reopen).not.toHaveBeenCalled();
        expect(h.calls.openAppHome).toHaveBeenCalledWith('app-2');
    });

    it.each([
        ['the prompt cannot be shown', async (h: ReturnType<typeof harness>) => { h.removeDialog(); await h.ask(); }],
        ['the layout fails and no dialog can be shown', async (h: ReturnType<typeof harness>) => { await h.ask(); vi.runAllTimers(); h.removeDialog(); h.layoutError(); }],
    ])('forgets the link when %s', async (_when, arrange) => {
        vi.useFakeTimers();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const h = harness(LINK);
        await arrange(h);
        expect(h.pendingLink()).toBe(LINK);
        await vi.runAllTimersAsync();
        expect(h.calls.openFallback).toHaveBeenCalledExactlyOnceWith(FALLBACK_APP);
        expect(h.pendingLink()).toBeNull();
        // A prompt for another app later must not bring the old link back.
        await h.shell.OnAppAccessDialogResult({ action: 'install', appId: 'app-2' });
        expect(h.calls.reopen).not.toHaveBeenCalled();
        expect(h.calls.openAppHome).toHaveBeenCalledWith('app-2');
    });
});

describe('reopenPage', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('reloads even when the address is already the link (assigning the same address with a fragment would not)', () => {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const order: string[] = [];
        (shell as unknown as Record<string, unknown>)['browserLocation'] = { replaceState: (url: string) => order.push(`replace ${url}`) };
        vi.stubGlobal('location', { reload: () => order.push('reload') });
        (shell as unknown as { reopenPage(url: string): void }).reopenPage(LINK);
        expect(order).toEqual([`replace ${LINK}`, 'reload']);
    });
});
