/**
 * Creating an Admin section awaits engine loads, so two section selections can overlap — a deep
 * link (`?section=`) arriving while the tab's restored section is still being created. The
 * container must end with exactly one section mounted (the one the user asked for last) and keep
 * the other cached but detached, so it never renders stacked beneath every later section.
 */
import { describe, it, expect, vi } from 'vitest';
import { of } from 'rxjs';

class MockEventEmitter<T = unknown> {
    private handlers: Array<(value: T) => void> = [];

    emit(value: T): void {
        for (const handler of this.handlers) {
            handler(value);
        }
    }

    subscribe(handler: (value: T) => void): { unsubscribe: () => void } {
        this.handlers.push(handler);
        return { unsubscribe: () => { this.handlers = this.handlers.filter(h => h !== handler); } };
    }
}

vi.mock('@angular/core', () => ({
    Directive: () => (target: Function) => target,
    ViewChild: () => () => undefined,
    Input: () => () => undefined,
    Output: () => () => undefined,
    EventEmitter: MockEventEmitter,
    ChangeDetectorRef: class {},
    ViewContainerRef: class {},
    inject: vi.fn(() => ({ detectChanges: vi.fn(), markForCheck: vi.fn() })),
}));

vi.mock('@memberjunction/ng-shared', () => ({
    BaseResourceComponent: class {
        Data: unknown = {};
        /** Params the tab configuration holds (what GetQueryParams returns). */
        TabConfigParams: Record<string, string> = {};
        /** Params the framework delivers during ngOnInit, as a restored tab opened from a link does. */
        DeliveredOnInit: Record<string, string> | null = null;
        /** The tab's live params, which a nav-click section switch reads to clear the previous section's. */
        navigationService = { ObserveTabQueryParams: () => of(this.TabConfigParams) };
        NotifyLoadComplete = vi.fn();
        UpdateQueryParams = vi.fn();
        getTabId(): string { return 'admin-tab-1'; }
        GetQueryParams(): Record<string, string> { return this.TabConfigParams; }
        OnQueryParamsChanged(_params: Record<string, string>, _source: string): void { /* overridden */ }
        ngOnInit(): void {
            if (this.DeliveredOnInit) this.OnQueryParamsChanged(this.DeliveredOnInit, 'deeplink');
        }
        ngOnDestroy(): void { /* no-op */ }
    },
    BaseDashboard: class {},
}));

/** When BlockNext is set, the next Config() call stalls until Release() — a slow engine load. */
const configGate = { BlockNext: false, Release: (): void => undefined };

vi.mock('@memberjunction/core-entities', () => ({
    ResourceData: class { constructor(init?: Record<string, unknown>) { Object.assign(this, init); } },
    DashboardEngine: {
        Instance: {
            Config: vi.fn(() => {
                if (!configGate.BlockNext) return Promise.resolve();
                configGate.BlockNext = false;
                return new Promise<void>(resolve => { configGate.Release = resolve; });
            }),
            Dashboards: [
                { Name: 'Slow Section', Type: 'Code', DriverClass: 'SlowSection' },
                { Name: 'Fast Section', Type: 'Code', DriverClass: 'FastSection' },
                { Name: 'Security Center', Type: 'Code', DriverClass: 'SecurityCenter' },
            ],
        },
    },
}));

vi.mock('@memberjunction/global', () => ({
    MJGlobal: {
        Instance: {
            ClassFactory: {
                GetRegistrationAsync: vi.fn(async (_base: unknown, driverClass: string) => ({ SubClass: driverClass })),
            },
        },
    },
}));

vi.mock('@memberjunction/ng-ui-components', () => ({
    MJLeftNavItem: class {},
    MJLeftNavSection: class {},
}));

vi.mock('@memberjunction/ng-base-application', () => ({
    UserHasNavItemAuthorization: () => true,
}));

interface FakeView { name: string }

/** Minimal ViewContainerRef: an ordered list of attached views. */
class FakeViewContainer {
    public Views: FakeView[] = [];
    get length(): number { return this.Views.length; }
    get(i: number): FakeView { return this.Views[i]; }
    indexOf(view: FakeView): number { return this.Views.indexOf(view); }
    insert(view: FakeView): void {
        const at = this.Views.indexOf(view);
        if (at >= 0) this.Views.splice(at, 1);
        this.Views.push(view);
    }
    detach(i: number): void { this.Views.splice(i, 1); }
    createComponent(driverClass: string): { hostView: FakeView; instance: object } {
        const hostView = { name: driverClass };
        this.Views.push(hostView);
        const instance = { Error: new MockEventEmitter<Error>(), Config: null, Refresh: vi.fn() };
        return { hostView, instance };
    }
}

describe('BaseAdminContainerComponent overlapping section selection', () => {
    it('leaves only the last-selected section mounted when an earlier render finishes later', async () => {
        const { BaseAdminContainerComponent } = await import('../Admin/base-admin-container.component');

        class TestContainer extends BaseAdminContainerComponent {
            readonly ContainerTitle = 'Test';
            readonly ContainerIcon = 'fa-solid fa-flask';
            readonly ContainerSubtitle = 'Test container';
            readonly Sections = [
                { id: 'slow', label: 'Slow', icon: '', description: '', source: { kind: 'dashboard' as const, dashboardName: 'Slow Section' } },
                { id: 'fast', label: 'Fast', icon: '', description: '', source: { kind: 'dashboard' as const, dashboardName: 'Fast Section' } },
            ];
        }

        const host = new FakeViewContainer();
        const container = new TestContainer() as unknown as {
            ActiveSection: string;
            contentHost: FakeViewContainer;
            Sections: Array<{ id: string }>;
            selectSection(section: { id: string }, syncUrl: boolean): Promise<void>;
            OnSectionClick(section: { id: string }): Promise<void>;
        };
        container.contentHost = host;

        // The restored section starts creating and stalls on its engine load...
        configGate.BlockNext = true;
        const restored = container.selectSection(container.Sections[0], false);
        // ...while the deep-linked section is selected and finishes first.
        await container.selectSection(container.Sections[1], false);
        configGate.Release();
        await restored;

        expect(container.ActiveSection).toBe('fast');
        expect(host.Views.map(v => v.name)).toEqual(['FastSection']);

        // Switching back reuses the cached (detached) slow section instead of stacking it.
        await container.OnSectionClick(container.Sections[0]);
        expect(host.Views.map(v => v.name)).toEqual(['SlowSection']);
    });

    it('keeps the deep-linked section when the restored tab configuration still names another', async () => {
        const { BaseAdminContainerComponent } = await import('../Admin/base-admin-container.component');

        class TestContainer extends BaseAdminContainerComponent {
            readonly ContainerTitle = 'Test';
            readonly ContainerIcon = 'fa-solid fa-flask';
            readonly ContainerSubtitle = 'Test container';
            readonly Sections = [
                { id: 'slow', label: 'Slow', icon: '', description: '', source: { kind: 'dashboard' as const, dashboardName: 'Slow Section' } },
                { id: 'fast', label: 'Fast', icon: '', description: '', source: { kind: 'dashboard' as const, dashboardName: 'Fast Section' } },
            ];
        }

        const host = new FakeViewContainer();
        const container = new TestContainer() as unknown as {
            ActiveSection: string;
            contentHost: FakeViewContainer;
            TabConfigParams: Record<string, string>;
            DeliveredOnInit: Record<string, string> | null;
            ngOnInit(): Promise<void>;
        };
        container.contentHost = host;
        // The restored tab remembers 'slow'; the link the user opened says 'fast'.
        container.TabConfigParams = { section: 'slow' };
        container.DeliveredOnInit = { section: 'fast' };

        await container.ngOnInit();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(container.ActiveSection).toBe('fast');
        expect(host.Views.map(v => v.name)).toEqual(['FastSection']);
    });

    it('opens a renamed section from a link that still uses its former id, and rewrites the URL', async () => {
        const { BaseAdminContainerComponent } = await import('../Admin/base-admin-container.component');

        class TestContainer extends BaseAdminContainerComponent {
            readonly ContainerTitle = 'Test';
            readonly ContainerIcon = 'fa-solid fa-flask';
            readonly ContainerSubtitle = 'Test container';
            readonly Sections = [
                { id: 'fast', label: 'Fast', icon: '', description: '', source: { kind: 'dashboard' as const, dashboardName: 'Fast Section' } },
                { id: 'security', aliases: ['permissions'], label: 'Security Center', icon: '', description: '', source: { kind: 'dashboard' as const, dashboardName: 'Security Center' } },
            ];
        }

        const host = new FakeViewContainer();
        const container = new TestContainer() as unknown as {
            ActiveSection: string;
            contentHost: FakeViewContainer;
            TabConfigParams: Record<string, string>;
            UpdateQueryParams: ReturnType<typeof vi.fn>;
            ngOnInit(): Promise<void>;
        };
        container.contentHost = host;
        // A bookmark, Home pin or restored tab saved before the section was renamed.
        container.TabConfigParams = { section: 'permissions' };

        await container.ngOnInit();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(container.ActiveSection).toBe('security');
        expect(host.Views.map(v => v.name)).toEqual(['SecurityCenter']);
        expect(container.UpdateQueryParams).toHaveBeenCalledWith({ section: 'security' });
    });
});
