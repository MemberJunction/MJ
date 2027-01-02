// Angular components in this package are partial-compiled — load the JIT compiler first
// (same convention as the other component suites in this node test environment).
import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ShellComponent } from './shell.component';
import { ResourceResolver } from '../../app-routing.module';
import { NavigationError, type ActivatedRouteSnapshot, type RouterStateSnapshot } from '@angular/router';
import { Subject } from 'rxjs';
import { MJEventType, MJGlobal } from '@memberjunction/global';

/**
 * A URL SYNC MUST NOT OVERRIDE A NEWER ACTIVATION.
 *
 * Opening a new record activates its tab immediately and writes the record's url a few milliseconds
 * later. A `NavigationEnd` for the PREVIOUS url is still in flight; when it lands,
 * `findTabForUrl` matches the nav tab and switching back to it hides the records region — with a
 * fully rendered form inside it — permanently, because that region cannot re-activate itself once
 * it stops being shown.
 *
 * The guard compares TIMES, not tab kinds, and these tests are written to hold it to that. A
 * "never leave a record tab" rule would pass the first test and break the second, which is the
 * whole reason the implementation does not use one.
 *
 * WHAT IS PINNED, beyond the comparison itself:
 *   - the re-read. The guard calls `GetConfiguration()` a SECOND time rather than reusing the
 *     config captured at entry, because the activation it is looking for may have happened after
 *     that capture. Reusing the first read is the obvious simplification and it silently restores
 *     the bug, so one test drives the two reads apart and fails if they are collapsed.
 *   - failing OPEN. An absent or unparseable `lastAccessedAt` must not block the sync: an
 *     unreadable timestamp is not evidence that an activation was newer.
 *
 * `Object.create` holds the component without standing up Angular, as `shell-global-keydown` and
 * `shell-chrome-policy` already do here; every member the method touches is shadowed explicitly.
 */

type Tab = { id: string; lastAccessedAt?: string };
type Config = { tabs: Tab[]; activeTabId: string };

interface Harness {
    /** Runs the private method under test. */
    sync: (navigatedAt: number) => Promise<void>;
    /** Runs it the way `InitializeShell` does, with no `navigatedAt` — so the default applies. */
    syncWithDefault: () => Promise<void>;
    setActiveTab: ReturnType<typeof vi.fn>;
    reads: number;
}

/**
 * @param configs the value each successive `GetConfiguration()` call returns. A single entry is
 *                reused for every call, which is the ordinary case; two entries drive the entry
 *                read and the guard's re-read apart.
 * @param matching the tab `findTabForUrl` resolves to.
 */
function harness(configs: Config[], matching: Tab, seededNavigationAt = 0): Harness {
    const shell = Object.create(ShellComponent.prototype) as ShellComponent;
    const setActiveTab = vi.fn();
    let reads = 0;

    const open = shell as unknown as Record<string, unknown>;
    open['workspaceManager'] = {
        GetConfiguration: () => configs[Math.min(reads++, configs.length - 1)],
        SetActiveTab: setActiveTab,
    };
    // Shadowed rather than exercised: which tab a url resolves to is a separate concern with its
    // own tests, and fixing it here keeps these tests about ordering alone.
    open['findTabForUrl'] = async () => matching;
    // `Object.create` runs no field initialisers, so the real seed is supplied here.
    open['lastNavigationAt'] = seededNavigationAt;

    const run = shell as unknown as {
        syncWorkspaceWithUrl(url: string, navigatedAt?: number): Promise<void>;
    };
    return {
        sync: (navigatedAt: number) => run.syncWorkspaceWithUrl('/nav/deals', navigatedAt),
        syncWithDefault: () => run.syncWorkspaceWithUrl('/nav/deals'),
        setActiveTab,
        get reads() {
            return reads;
        },
    };
}

const NAV_TAB: Tab = { id: 'tab-nav' };
const AT = (ms: number) => new Date(ms).toISOString();

describe('syncWorkspaceWithUrl — a stale url must not override a newer activation', () => {
    it('yields when the active tab was activated AFTER this url became current', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(5_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
        );
        await h.sync(4_000);
        expect(h.setActiveTab, 'the newer activation wins, so nothing is switched').not.toHaveBeenCalled();
    });

    /**
     * THE CASE A TAB-KIND GUARD WOULD BREAK. Back/forward navigation reaches this same code, and
     * there the navigation genuinely is newer than the activation — so it must still move the tab.
     */
    it('activates when the navigation is NEWER than the activation — back/forward still works', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(4_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
        );
        await h.sync(5_000);
        expect(h.setActiveTab).toHaveBeenCalledWith('tab-nav');
    });

    it('activates when the two are simultaneous — only a STRICTLY newer activation yields', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(5_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
        );
        await h.sync(5_000);
        expect(h.setActiveTab).toHaveBeenCalledWith('tab-nav');
    });
});

/**
 * A STAMP FROM THE FUTURE IS NOT EVIDENCE EITHER, and this one is not hypothetical.
 *
 * The workspace configuration carries `lastAccessedAt` into `MJ: Workspaces` and restores it unchanged
 * on the next load, on any device, with nothing restamping the active tab. A tab stamped on a machine
 * whose clock runs ahead therefore beats every later `navigatedAt`, and without the clamp the guard
 * suppressed EVERY url sync until something called `SetActiveTab` locally — back, forward and the
 * startup deep link all silently doing nothing until the user clicked a tab.
 *
 * Found in review on bizapps-sales' sibling work by stamping the active tab five minutes ahead.
 */
describe('an activation stamped in the future cannot block a sync', () => {
    it('activates when the active tab claims a time this clock has not reached', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(Date.now() + 5 * 60_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
        );
        await h.sync(Date.now());
        expect(h.setActiveTab, 'a stamp this clock never issued must not win').toHaveBeenCalledWith('tab-nav');
    });

    /** The clamp must not cost the real case: an activation moments ago still yields. */
    it('still yields to an activation that really did happen after the navigation', async () => {
        const now = Date.now();
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(now - 1_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
        );
        await h.sync(now - 5_000);
        expect(h.setActiveTab).not.toHaveBeenCalled();
    });
});

/**
 * THE STARTUP CALL TAKES THE DEFAULT, and the default is the field — not a fresh clock reading.
 *
 * `InitializeShell` ends by settling a deep-linked url against the restored workspace, and calls
 * `syncWorkspaceWithUrl(url)` with no second argument. Raised in review as untested, and it is the one
 * path where the field's value is load-bearing rather than incidental: by then the first NavigationEnd
 * has already been missed, so the default is construction time.
 *
 * Defaulting to `Date.now()` instead — which is what the parameter would do if the field were dropped
 * — makes the startup sync newer than every activation and so unable ever to yield. The second test
 * fails on that change; the first does not, which is why both are here.
 */
describe('the startup sync, which passes no navigatedAt', () => {
    it('still activates the url\'s tab when nothing newer has happened', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(1_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
            5_000,
        );
        await h.syncWithDefault();
        expect(h.setActiveTab).toHaveBeenCalledWith('tab-nav');
    });

    it('reads the seeded field, so an activation after it still wins', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(Date.now() - 1_000) }], activeTabId: 'tab-record' }],
            NAV_TAB,
            Date.now() - 5_000,
        );
        await h.syncWithDefault();
        expect(
            h.setActiveTab,
            'the default must be the stamp, not a fresh clock reading that can never lose',
        ).not.toHaveBeenCalled();
    });
});

describe('an unreadable activation time is not evidence, so the sync proceeds', () => {
    it('activates when the active tab carries no lastAccessedAt', async () => {
        const h = harness([{ tabs: [NAV_TAB, { id: 'tab-record' }], activeTabId: 'tab-record' }], NAV_TAB);
        await h.sync(5_000);
        expect(h.setActiveTab).toHaveBeenCalledWith('tab-nav');
    });

    it('activates when lastAccessedAt does not parse', async () => {
        const h = harness(
            [{ tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: 'not a date' }], activeTabId: 'tab-record' }],
            NAV_TAB,
        );
        await h.sync(5_000);
        expect(h.setActiveTab).toHaveBeenCalledWith('tab-nav');
    });
});

/**
 * THE RE-READ IS THE MECHANISM, not an accident of style.
 *
 * The activation this guard exists to respect can land BETWEEN the read at the top of the method
 * and the guard itself — that few-millisecond window is the entire defect. So the guard asks the
 * workspace manager again. Collapsing the two reads into one is the obvious tidy-up and it restores
 * the bug without touching the comparison, which is why it is pinned separately.
 */
describe('the guard re-reads the configuration rather than trusting the one it entered with', () => {
    it('sees an activation that landed after the method began', async () => {
        const stale: Config = {
            tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(1_000) }],
            activeTabId: 'tab-record',
        };
        const fresh: Config = {
            tabs: [NAV_TAB, { id: 'tab-record', lastAccessedAt: AT(9_000) }],
            activeTabId: 'tab-record',
        };
        const h = harness([stale, fresh], NAV_TAB);

        await h.sync(5_000);

        expect(h.reads, 'the configuration must be read twice').toBeGreaterThanOrEqual(2);
        expect(
            h.setActiveTab,
            'the re-read shows an activation newer than the navigation, so the sync must yield',
        ).not.toHaveBeenCalled();
    });
});

/**
 * THE STAMP IS TAKEN WHETHER OR NOT THE SHELL IS READY, which is the other half of the fix.
 *
 * `lastNavigationAt` is seeded at construction and updated on every `NavigationEnd` THIS COMPONENT
 * SEES. That update sits OUTSIDE the `if (this.Initialized)` guard on purpose: a navigation can land
 * between the subscription being created and `Initialized` turning true, and moving the stamp inside
 * would leave it at its previous value for that one — so a later sync would compare against a time
 * older than the activation it is reacting to, yield, and stop syncing the workspace to the url.
 *
 * AN EARLIER VERSION OF THIS HEADER SAID "a navigation that lands before the shell is ready gets
 * stamped", which review showed is not true of the FIRST one: on a deep link `ngOnInit` starts
 * `InitializeShell` from the first `NavigationEnd`, and this subscriber is created inside that
 * method, so it never sees it. The field's own comment records that; the claim is corrected here
 * rather than deleted, because the placement below is still deliberate and still worth pinning.
 *
 * The tests above all pass with that placement regression in place, because none of them drives the
 * subscription.
 *
 * ── WHY THIS READS THE SOURCE ───────────────────────────────────────────────────────────────────
 *
 * The subscription is set up inline inside `InitializeShell()`, a ~230-line method that reaches a
 * large collaborator surface. Driving it would mean shadowing most of that, and extracting the
 * callback to make it reachable would be a production change to a fix that is already under review.
 * What is actually at risk is an ORDERING — the assignment before the guard — and ordering is exactly
 * what a source read can hold without rendering anything.
 *
 * Comments are stripped first: the assignment is introduced by a comment that explains it, and an
 * index comparison over the raw text would be measuring prose.
 */
describe('the navigation stamp is recorded before the readiness guard', () => {
    const SOURCE = readFileSync(new URL('./shell.component.ts', import.meta.url), 'utf8').replace(
        /\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
        '',
    );

    /**
     * The NavigationEnd subscriber's body — bounded so another `Initialized` check cannot satisfy it.
     *
     * The anchor is located here but asserted in a test of its own below, NOT in this initializer.
     * An `expect` that runs while the describe body is being evaluated fails before any test is
     * registered, so a renamed assignment would take all of this file's cases out of the run at once
     * rather than producing one named failure. Raised in review on MJ#4989 and again on #5710.
     */
    const stampAt = SOURCE.indexOf('this.lastNavigationAt = Date.now()');
    const block = stampAt < 0 ? '' : SOURCE.slice(stampAt, stampAt + 400);

    it('the stamp assignment is still in the source', () => {
        expect(stampAt, 'the stamp must be assigned on a navigation').toBeGreaterThan(-1);
    });

    it('assigns the stamp before testing Initialized', () => {
        const guard = block.indexOf('this.Initialized');
        expect(guard, 'the readiness guard must follow the stamp in the same callback').toBeGreaterThan(0);
    });

    it('passes that same stamp to the sync, rather than re-reading the clock', () => {
        // Re-reading Date.now() at the call site would time the sync, not the navigation it reacts to.
        expect(block).toContain('this.lastNavigationAt)');
    });
});

describe('syncWorkspaceWithUrl when workspace tabs array is empty (deep-link refresh)', () => {
    it('invokes handleMissingTabForUrl instead of returning early when config.tabs is []', async () => {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const handleMissingTabForUrl = vi.fn().mockResolvedValue(undefined);
        const findTabForUrl = vi.fn().mockResolvedValue(null);

        const open = shell as unknown as Record<string, unknown>;
        open['workspaceManager'] = {
            GetConfiguration: () => ({ tabs: [], activeTabId: null }),
        };
        open['findTabForUrl'] = findTabForUrl;
        open['handleMissingTabForUrl'] = handleMissingTabForUrl;
        open['lastNavigationAt'] = 1_000;

        const run = shell as unknown as {
            syncWorkspaceWithUrl(url: string, navigatedAt?: number): Promise<void>;
        };
        const deepLinkUrl = '/app/data-explorer/record/MJ_BizApps_Common:%20People/ID%7C4FF5A9B0-008A-57E4-9DF6-002290210A26';
        await run.syncWorkspaceWithUrl(deepLinkUrl);

        expect(handleMissingTabForUrl).toHaveBeenCalledWith(deepLinkUrl);
    });
});

describe('ResourceResolver.Resolve on app/:appName/record/:param1/:param2 (route.data.resourceType)', () => {
    it('opens a record tab when resourceType is supplied via route.data rather than route.params', async () => {
        const resolver = Object.create(ResourceResolver.prototype) as ResourceResolver;
        const openTab = vi.fn();

        const open = resolver as unknown as Record<string, unknown>;
        open['loggedInPromise'] = Promise.resolve();
        open['processedUrls'] = new Map<string, number>();
        open['URL_DEBOUNCE_MS'] = 100;
        open['tabService'] = {
            ShouldSuppressResolve: () => false,
            ClearSuppressFlag: vi.fn(),
            OpenTab: openTab,
        };
        open['appManager'] = {
            CheckAppAccess: () => ({ status: 'accessible' }),
            GetAppByPath: () => ({ ID: 'app-data-explorer', Name: 'Data Explorer', Path: 'data-explorer' }),
            GetAppByName: () => null,
        };
        open['_provider'] = {
            Applications: [],
            EntityByName: (name: string) =>
                name === 'MJ_BizApps_Common: People'
                    ? { Name: 'MJ_BizApps_Common: People', DisplayName: 'People', PrimaryKeys: [{ Name: 'ID' }] }
                    : undefined,
            GetCachedRecordNameOnlyIfCached: () => 'Quinny Broadcast',
        };

        const route = {
            params: {
                appName: 'data-explorer',
                param1: 'MJ_BizApps_Common: People',
                param2: 'ID|4FF5A9B0-008A-57E4-9DF6-002290210A26',
            },
            data: { resourceType: 'record' },
            queryParams: {},
            url: [],
        } as unknown as ActivatedRouteSnapshot;
        const state = {
            url: '/app/data-explorer/record/MJ_BizApps_Common:%20People/ID%7C4FF5A9B0-008A-57E4-9DF6-002290210A26',
        } as unknown as RouterStateSnapshot;

        await resolver.Resolve(route, state);

        expect(openTab).toHaveBeenCalledTimes(1);
        expect(openTab).toHaveBeenCalledWith(
            expect.objectContaining({
                ApplicationId: 'app-data-explorer',
                Title: 'Quinny Broadcast',
                ResourceRecordId: 'ID|4FF5A9B0-008A-57E4-9DF6-002290210A26',
                Configuration: expect.objectContaining({
                    Entity: 'MJ_BizApps_Common: People',
                    recordId: 'ID|4FF5A9B0-008A-57E4-9DF6-002290210A26',
                    appName: 'Data Explorer',
                }),
            })
        );
    });

    it('passes the application display Name (not raw lowercase URL slug) for /app/:appName/:navItemName', async () => {
        const resolver = Object.create(ResourceResolver.prototype) as ResourceResolver;
        const openTab = vi.fn();

        const open = resolver as unknown as Record<string, unknown>;
        open['loggedInPromise'] = Promise.resolve();
        open['processedUrls'] = new Map<string, number>();
        open['URL_DEBOUNCE_MS'] = 100;
        open['tabService'] = {
            ShouldSuppressResolve: () => false,
            ClearSuppressFlag: vi.fn(),
            OpenTab: openTab,
        };
        open['appManager'] = {
            CheckAppAccess: () => ({ status: 'accessible' }),
            GetAppByPath: () => ({ ID: 'app-data-explorer', Name: 'Data Explorer', Path: 'data-explorer' }),
            GetAppByName: () => null,
        };
        open['_provider'] = {
            Applications: [
                {
                    ID: 'app-data-explorer',
                    Name: 'Data Explorer',
                    Path: 'data-explorer',
                    DefaultNavItems: JSON.stringify([
                        {
                            Label: 'Data',
                            Route: 'data',
                            ResourceType: 'Custom',
                            DriverClass: 'DataExplorerResource',
                        },
                    ]),
                },
            ],
        };

        const route = {
            params: {
                appName: 'data-explorer',
                navItemName: 'Data',
            },
            data: {},
            queryParams: {},
            url: [],
        } as unknown as ActivatedRouteSnapshot;
        const state = {
            url: '/app/data-explorer/Data',
        } as unknown as RouterStateSnapshot;

        await resolver.Resolve(route, state);

        expect(openTab).toHaveBeenCalledTimes(1);
        expect(openTab).toHaveBeenCalledWith(
            expect.objectContaining({
                ApplicationId: 'app-data-explorer',
                Title: 'Data',
                Configuration: expect.objectContaining({
                    appName: 'Data Explorer',
                    navItemName: 'Data',
                }),
            })
        );
    });
});

describe('ShellComponent bad URL & NavigationError recovery', () => {
    it('calls InitializeShell when a bad initial URL emits NavigationError after LoggedIn', async () => {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const routerEvents$ = new Subject<unknown>();
        const loginEvents$ = new Subject<{ event: MJEventType }>();
        const initializeShell = vi.fn().mockResolvedValue(undefined);

        const open = shell as unknown as Record<string, unknown>;
        open['subscriptions'] = [];
        open['initialNavigationComplete'] = false;
        open['Loading'] = true;
        open['authBase'] = { initialPath: '/bad/unmatched/url' };
        open['router'] = { events: routerEvents$.asObservable() };
        open['InitializeShell'] = initializeShell;

        const spy = vi.spyOn(MJGlobal.Instance, 'GetEventListener').mockReturnValue(loginEvents$.asObservable() as ReturnType<typeof MJGlobal.Instance.GetEventListener>);
        try {
            await shell.ngOnInit();

            // 1. LoggedIn fires first (inside workspaceInit)
            loginEvents$.next({ event: MJEventType.LoggedIn });
            expect(initializeShell).not.toHaveBeenCalled();

            // 2. Router navigateByUrl(initialPath) fails route matching and emits NavigationError
            routerEvents$.next(new NavigationError(1, '/bad/unmatched/url', new Error('NG04002')));

            expect(initializeShell).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });

    it('calls InitializeShell when NavigationError or NavigationEnd already fired before LoggedIn', async () => {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const routerEvents$ = new Subject<unknown>();
        const loginEvents$ = new Subject<{ event: MJEventType }>();
        const initializeShell = vi.fn().mockResolvedValue(undefined);

        const open = shell as unknown as Record<string, unknown>;
        open['subscriptions'] = [];
        open['initialNavigationComplete'] = false;
        open['Loading'] = true;
        open['authBase'] = { initialPath: '/bad/unmatched/url' };
        open['router'] = { events: routerEvents$.asObservable() };
        open['InitializeShell'] = initializeShell;

        const spy = vi.spyOn(MJGlobal.Instance, 'GetEventListener').mockReturnValue(loginEvents$.asObservable() as ReturnType<typeof MJGlobal.Instance.GetEventListener>);
        try {
            await shell.ngOnInit();

            // 1. Router settles with NavigationError before LoggedIn arrives
            routerEvents$.next(new NavigationError(1, '/bad/unmatched/url', new Error('NG04002')));
            expect(initializeShell).not.toHaveBeenCalled();

            // 2. LoggedIn arrives afterwards — shell must initialize immediately instead of hanging
            loginEvents$.next({ event: MJEventType.LoggedIn });
            expect(initializeShell).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
    });

    it('restoreOrOpenFallbackTab restores the active workspace tab and syncs URL when a deep link fails to resolve', async () => {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const syncActiveAppWithTab = vi.fn().mockResolvedValue(undefined);
        const syncUrlWithWorkspace = vi.fn().mockResolvedValue(undefined);
        const config = {
            tabs: [{ id: 'tab-home', title: 'Home', applicationId: 'app-home', configuration: {} }],
            activeTabId: 'tab-home',
        };

        const open = shell as unknown as Record<string, unknown>;
        open['workspaceManager'] = {
            GetConfiguration: () => config,
        };
        open['syncActiveAppWithTab'] = syncActiveAppWithTab;
        open['syncUrlWithWorkspace'] = syncUrlWithWorkspace;

        const run = shell as unknown as {
            restoreOrOpenFallbackTab(): Promise<void>;
        };
        await run.restoreOrOpenFallbackTab();

        expect(syncActiveAppWithTab).toHaveBeenCalledWith(config);
        expect(syncUrlWithWorkspace).toHaveBeenCalledWith(config);
    });

    it('handleMissingTabForUrl returns false when a record URL references a non-existent entity', async () => {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const openEntityRecord = vi.fn();

        const open = shell as unknown as Record<string, unknown>;
        open['urlBasedNavigation'] = false;
        open['navigationService'] = {
            OpenEntityRecord: openEntityRecord,
        };
        open['getProviderSafe'] = () => ({
            Entities: [{ Name: 'MJ: Tasks' }],
            EntityByName: (name: string) => (name === 'MJ: Tasks' ? { Name: 'MJ: Tasks' } : undefined),
        });

        const run = shell as unknown as {
            handleMissingTabForUrl(url: string): Promise<boolean>;
        };
        const resolved = await run.handleMissingTabForUrl('/resource/record/NonExistentEntity/ID%7C123');

        expect(resolved).toBe(false);
        expect(openEntityRecord).not.toHaveBeenCalled();
    });
});

describe('syncUrlWithWorkspace — post-await staleness guard', () => {
    function createUrlSyncHarness() {
        const shell = Object.create(ShellComponent.prototype) as ShellComponent;
        const navigateByUrl = vi.fn();
        const suppressNextResolve = vi.fn();
        const consumeRecordUrlReplacement = vi.fn(() => false);

        const open = shell as unknown as Record<string, unknown>;
        open['urlBasedNavigation'] = false;
        open['latestSyncedConfig'] = null;
        open['router'] = {
            url: '/app/sales/tab-a',
            navigateByUrl,
        };
        open['tabService'] = {
            SuppressNextResolve: suppressNextResolve,
            ConsumeRecordUrlReplacement: consumeRecordUrlReplacement,
        };

        const run = shell as unknown as {
            syncUrlWithWorkspace(config: Config): Promise<void>;
        };

        return {
            open,
            run,
            navigateByUrl,
            suppressNextResolve,
            consumeRecordUrlReplacement,
        };
    }

    it('drops stale navigation when latestSyncedConfig advances while buildResourceUrl is awaiting', async () => {
        const h = createUrlSyncHarness();
        const config1: Config = {
            tabs: [{ id: 'tab-a' }, { id: 'tab-b' }],
            activeTabId: 'tab-b',
        };
        const config2: Config = {
            tabs: [{ id: 'tab-a' }, { id: 'tab-b' }],
            activeTabId: 'tab-a',
        };

        let resolveUrl1!: (url: string) => void;
        h.open['buildResourceUrl'] = vi.fn(
            () => new Promise<string>(resolve => {
                resolveUrl1 = resolve;
            })
        );
        h.open['latestSyncedConfig'] = config1;

        const sync1 = h.run.syncUrlWithWorkspace(config1);

        // User activates tab A before config1's buildResourceUrl resolves
        h.open['latestSyncedConfig'] = config2;

        resolveUrl1('/app/sales/tab-b');
        await sync1;

        expect(h.suppressNextResolve).not.toHaveBeenCalled();
        expect(h.consumeRecordUrlReplacement).not.toHaveBeenCalled();
        expect(h.navigateByUrl).not.toHaveBeenCalled();
    });

    it('drops navigation if urlBasedNavigation flips true while buildResourceUrl is awaiting', async () => {
        const h = createUrlSyncHarness();
        const config1: Config = {
            tabs: [{ id: 'tab-b' }],
            activeTabId: 'tab-b',
        };

        let resolveUrl!: (url: string) => void;
        h.open['buildResourceUrl'] = vi.fn(
            () => new Promise<string>(resolve => {
                resolveUrl = resolve;
            })
        );
        h.open['latestSyncedConfig'] = config1;

        const sync1 = h.run.syncUrlWithWorkspace(config1);
        h.open['urlBasedNavigation'] = true;

        resolveUrl('/app/sales/tab-b');
        await sync1;

        expect(h.suppressNextResolve).not.toHaveBeenCalled();
        expect(h.navigateByUrl).not.toHaveBeenCalled();
    });

    it('navigates normally when config remains current (both subscription and startup null cases)', async () => {
        const h = createUrlSyncHarness();
        const config1: Config = {
            tabs: [{ id: 'tab-b' }],
            activeTabId: 'tab-b',
        };

        h.open['buildResourceUrl'] = vi.fn(async () => '/app/sales/tab-b');
        // Startup fallback case: latestSyncedConfig is still null
        h.open['latestSyncedConfig'] = null;

        await h.run.syncUrlWithWorkspace(config1);

        expect(h.suppressNextResolve).toHaveBeenCalledTimes(1);
        expect(h.navigateByUrl).toHaveBeenCalledWith('/app/sales/tab-b', { replaceUrl: false });

        // Normal subscription case: latestSyncedConfig === config1
        h.suppressNextResolve.mockClear();
        h.navigateByUrl.mockClear();
        h.open['latestSyncedConfig'] = config1;

        await h.run.syncUrlWithWorkspace(config1);

        expect(h.suppressNextResolve).toHaveBeenCalledTimes(1);
        expect(h.navigateByUrl).toHaveBeenCalledWith('/app/sales/tab-b', { replaceUrl: false });
    });
});
