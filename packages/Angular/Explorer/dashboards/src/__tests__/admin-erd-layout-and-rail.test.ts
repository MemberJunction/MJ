import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Regression guards for Admin → Data & Schema → ERD:
 * 1. CSS flex/height chain across AdminContainer → EntityAdminDashboard → ERDComposite → MJEntityERD
 *    so the ERD canvas and Entity Filters never truncate at ~45% viewport height.
 * 2. Left-rail collapse/expand, resize clamping, and UserInfoEngine persistence on
 *    BaseAdminContainerComponent / AdminDataSchemaComponent (and zero localStorage usage).
 */

class MockEventEmitter<T = unknown> {
    private handlers: Array<(value: T) => void> = [];
    emit(value: T): void {
        for (const h of this.handlers) h(value);
    }
    subscribe(handler: (value: T) => void): { unsubscribe: () => void } {
        this.handlers.push(handler);
        return { unsubscribe: () => { this.handlers = this.handlers.filter(h => h !== handler); } };
    }
}

const mockGetSetting = vi.fn<(key: string) => string | undefined>();
const mockSetSettingDebounced = vi.fn<(key: string, value: string) => void>();

vi.mock('@angular/core', () => ({
    Directive: () => (target: Function) => target,
    Component: () => (target: Function) => target,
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
        NotifyLoadComplete = vi.fn();
        GetQueryParams = vi.fn(() => ({}));
        UpdateQueryParams = vi.fn();
        ngOnInit(): void { /* base hook */ }
        ngOnDestroy(): void { /* base hook */ }
        getTabId = vi.fn(() => 'admin-tab-1');
    },
    BaseDashboard: class {},
}));

vi.mock('@memberjunction/core-entities', () => ({
    DashboardEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            Dashboards: [],
        },
    },
    UserInfoEngine: {
        Instance: {
            GetSetting: (key: string) => mockGetSetting(key),
            SetSettingDebounced: (key: string, value: string) => mockSetSettingDebounced(key, value),
        },
    },
}));

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: Function) => target,
    MJGlobal: {
        Instance: {
            ClassFactory: {
                GetRegistrationAsync: vi.fn(async () => null),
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

const DASHBOARDS_SRC = path.resolve(__dirname, '..');
const ERD_SRC = path.resolve(__dirname, '../../../../Generic/entity-relationship-diagram/src');
const LEFT_NAV_SRC = path.resolve(__dirname, '../../../../Generic/ui-components/src/lib/left-nav/left-nav.component.ts');

describe('Admin → Data & Schema → ERD full-height layout CSS regression guard', () => {
    it('propagates full-height flex-column sizing through admin-content-surface to mounted sub-pages', () => {
        const css = fs.readFileSync(path.join(DASHBOARDS_SRC, 'Admin/admin-container.component.css'), 'utf8');
        expect(css).toMatch(/:host\s*\{[^}]*height:\s*100%/);
        expect(css).toMatch(/\.admin-content-surface\s*>\s*\*[^{]*\{[^}]*flex:\s*1\s+1\s+auto/);
        expect(css).toMatch(/\.admin-content-surface\s*>\s*\*[^{]*\{[^}]*min-height:\s*0/);
        expect(css).toMatch(/\.admin-content-surface\s*>\s*\*[^{]*\{[^}]*height:\s*100%/);
        expect(css).toMatch(/\.admin-content-surface\s*>\s*\*[^{]*\{[^}]*display:\s*flex/);
        expect(css).toMatch(/\.admin-content-surface\s*>\s*\*[^{]*\{[^}]*flex-direction:\s*column/);
    });

    it('binds Collapsible, Resizable, Width, and persistence outputs on <mj-left-nav> in admin-container.component.html', () => {
        const html = fs.readFileSync(path.join(DASHBOARDS_SRC, 'Admin/admin-container.component.html'), 'utf8');
        expect(html).toContain('[Collapsible]="true"');
        expect(html).toContain('[Collapsed]="RailCollapsed"');
        expect(html).toContain('[Resizable]="true"');
        expect(html).toContain('[Width]="RailWidth"');
        expect(html).toContain('(CollapsedChange)="OnRailCollapsedChange($event)"');
        expect(html).toContain('(WidthChange)="OnRailWidthChange($event)"');
        expect(html).toContain('(WidthChangeEnd)="OnRailWidthChangeEnd($event)"');
    });

    it('keeps EntityAdminDashboardComponent full-height with flex stretching and no small height cap', () => {
        const css = fs.readFileSync(path.join(DASHBOARDS_SRC, 'EntityAdmin/entity-admin-dashboard.component.css'), 'utf8');
        expect(css).toMatch(/:host\s*\{[^}]*display:\s*flex/);
        expect(css).toMatch(/:host\s*\{[^}]*flex-direction:\s*column/);
        expect(css).toMatch(/:host\s*\{[^}]*height:\s*100%/);
        expect(css).toMatch(/:host\s*\{[^}]*min-height:\s*0/);
        expect(css).toMatch(/\.dashboard-content\s*\{[^}]*flex:\s*1/);
        expect(css).toMatch(/\.dashboard-content\s*\{[^}]*min-height:\s*0/);
        expect(css).toMatch(/\.dashboard-content\s*\{[^}]*height:\s*100%/);
        // Guard against any fixed small max-height / height that would truncate the ERD
        expect(css).not.toMatch(/\.dashboard-content\s*\{[^}]*max-height:/);
    });

    it('keeps ERDComposite, MJEntityERD, EntityFilterPanel, and EntityDetails stretched to 100% height', () => {
        const compositeCss = fs.readFileSync(
            path.join(ERD_SRC, 'lib/components/erd-composite/erd-composite.component.css'),
            'utf8'
        );
        const compositeHtml = fs.readFileSync(
            path.join(ERD_SRC, 'lib/components/erd-composite/erd-composite.component.html'),
            'utf8'
        );
        const entityErdTs = fs.readFileSync(
            path.join(ERD_SRC, 'lib/components/mj-entity-erd.component.ts'),
            'utf8'
        );
        const filterPanelCss = fs.readFileSync(
            path.join(ERD_SRC, 'lib/components/entity-filter-panel/entity-filter-panel.component.css'),
            'utf8'
        );
        const detailsCss = fs.readFileSync(
            path.join(ERD_SRC, 'lib/components/entity-details/entity-details.component.css'),
            'utf8'
        );

        expect(compositeCss).toMatch(/:host\s*\{[^}]*height:\s*100%/);
        expect(compositeCss).toMatch(/:host\s*\{[^}]*min-height:\s*0/);
        expect(compositeCss).toMatch(/\.main-splitter\s*\{[^}]*height:\s*100%/);
        expect(compositeCss).toMatch(/\.main-splitter\s*\{[^}]*min-height:\s*0/);
        expect(compositeHtml).toContain('<as-split class="main-splitter"');
        expect(entityErdTs).toMatch(/:host\s*\{[^}]*display:\s*block[^}]*height:\s*100%/);
        expect(filterPanelCss).toMatch(/:host\s*\{[^}]*height:\s*100%/);
        expect(detailsCss).toMatch(/:host\s*\{[^}]*height:\s*100%/);
    });

    it('persists rail preferences exclusively through UserInfoEngine — never localStorage or sessionStorage', () => {
        const baseAdminTs = fs.readFileSync(path.join(DASHBOARDS_SRC, 'Admin/base-admin-container.component.ts'), 'utf8');
        const leftNavTs = fs.readFileSync(LEFT_NAV_SRC, 'utf8');

        expect(baseAdminTs).not.toContain('localStorage');
        expect(baseAdminTs).not.toContain('sessionStorage');
        expect(leftNavTs).not.toContain('localStorage');
        expect(leftNavTs).not.toContain('sessionStorage');
    });
});

describe('AdminDataSchemaComponent left-rail state & UserInfoEngine persistence', () => {
    beforeEach(() => {
        mockGetSetting.mockReset();
        mockSetSettingDebounced.mockReset();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('loads persisted collapsed state and clamped width from UserInfoEngine on ngOnInit', async () => {
        mockGetSetting.mockReturnValue(JSON.stringify({ Collapsed: true, Width: 310 }));
        const { AdminDataSchemaComponent } = await import('../Admin/admin-data-schema.component');

        const comp = new AdminDataSchemaComponent();
        await comp.ngOnInit();

        expect(mockGetSetting).toHaveBeenCalledWith('mj.admin.data-schema.leftRail.v1');
        expect(comp.RailCollapsed).toBe(true);
        expect(comp.RailWidth).toBe(310);
    });

    it('clamps out-of-range stored widths to [180, 420] on load', async () => {
        const { AdminDataSchemaComponent } = await import('../Admin/admin-data-schema.component');

        mockGetSetting.mockReturnValue(JSON.stringify({ Collapsed: false, Width: 60 }));
        const narrow = new AdminDataSchemaComponent();
        await narrow.ngOnInit();
        expect(narrow.RailWidth).toBe(180);

        mockGetSetting.mockReturnValue(JSON.stringify({ Collapsed: false, Width: 950 }));
        const wide = new AdminDataSchemaComponent();
        await wide.ngOnInit();
        expect(wide.RailWidth).toBe(420);
    });

    it.each([
        { label: 'undefined setting', raw: undefined },
        { label: 'empty string', raw: '' },
        { label: 'corrupt JSON', raw: '{not-json' },
        { label: 'non-object JSON', raw: '"just-a-string"' },
        { label: 'null JSON', raw: 'null' },
        { label: 'invalid field types', raw: JSON.stringify({ Collapsed: 'yes', Width: 'wide' }) },
    ])('falls back to sensible defaults when stored preference is $label', async ({ raw }) => {
        mockGetSetting.mockReturnValue(raw);
        const { AdminDataSchemaComponent } = await import('../Admin/admin-data-schema.component');

        const comp = new AdminDataSchemaComponent();
        await comp.ngOnInit();

        expect(comp.RailCollapsed).toBe(false);
        expect(comp.RailWidth).toBe(240);
    });

    it('persists collapsed toggles via UserInfoEngine.Instance.SetSettingDebounced', async () => {
        const { AdminDataSchemaComponent } = await import('../Admin/admin-data-schema.component');
        const comp = new AdminDataSchemaComponent();

        comp.OnRailCollapsedChange(true);
        expect(comp.RailCollapsed).toBe(true);
        expect(mockSetSettingDebounced).toHaveBeenCalledWith(
            'mj.admin.data-schema.leftRail.v1',
            JSON.stringify({ Collapsed: true, Width: 240 })
        );

        comp.OnRailCollapsedChange(false);
        expect(comp.RailCollapsed).toBe(false);
        expect(mockSetSettingDebounced).toHaveBeenLastCalledWith(
            'mj.admin.data-schema.leftRail.v1',
            JSON.stringify({ Collapsed: false, Width: 240 })
        );
    });

    it('updates width live during drag without persisting until OnRailWidthChangeEnd', async () => {
        const { AdminDataSchemaComponent } = await import('../Admin/admin-data-schema.component');
        const comp = new AdminDataSchemaComponent();

        comp.OnRailWidthChange(330);
        expect(comp.RailWidth).toBe(330);
        expect(mockSetSettingDebounced).not.toHaveBeenCalled();

        // Clamps out-of-range live values
        comp.OnRailWidthChange(50);
        expect(comp.RailWidth).toBe(180);
        comp.OnRailWidthChange(999);
        expect(comp.RailWidth).toBe(420);

        // Persists once on drag end (clamped)
        comp.OnRailWidthChangeEnd(315);
        expect(comp.RailWidth).toBe(315);
        expect(mockSetSettingDebounced).toHaveBeenCalledTimes(1);
        expect(mockSetSettingDebounced).toHaveBeenCalledWith(
            'mj.admin.data-schema.leftRail.v1',
            JSON.stringify({ Collapsed: false, Width: 315 })
        );
    });
});
