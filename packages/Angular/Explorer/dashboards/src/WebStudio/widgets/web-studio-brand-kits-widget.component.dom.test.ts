import { describe, expect, it, vi } from 'vitest';
import type { ComponentFixture } from '@angular/core/testing';
import type { EntityInfo, IMetadataProvider, RunViewParams } from '@memberjunction/core';
import type { MJBrandKitEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { BaseDashboardPart, DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    LoadWebStudioBrandKitsWidget,
    WEB_STUDIO_BRAND_KITS_WIDGET_CLASS,
    WebStudioBrandKitsWidgetComponent,
} from './web-studio-brand-kits-widget.component';

type Style = NonNullable<MJBrandKitEntity['StyleObject']>;

const ACCESSIBLE: Style = {
    Palette: [
        { Name: 'Primary', Value: '#1747A6' }, { Name: 'Accent', Value: '#F2A93B' }, { Name: 'Background', Value: '#FFFFFF' },
        { Name: 'Surface', Value: '#F2F5FB' }, { Name: 'Text', Value: '#0E1A33' }, { Name: 'Muted', Value: '#4A5671' }, { Name: 'Border', Value: '#D5DCEA' },
    ],
    Typography: [],
};
const FAILING: Style = { Palette: [{ Name: 'Primary', Value: '#FFFF00' }, { Name: 'Background', Value: '#FFFFFF' }, { Name: 'Text', Value: '#EEEEEE' }], Typography: [] };

/** Minimal kit row exposing the JSON accessors the palette audit reads. */
class FakeKit {
    constructor(
        public ID: string,
        public Name: string,
        public Status: MJBrandKitEntity['Status'],
        public IsDefault: boolean,
        private readonly style: Style | null,
    ) {}
    get StyleObject(): Style | null {
        return this.style;
    }
    get ConfigurationObject(): MJBrandKitEntity['ConfigurationObject'] {
        return null;
    }
}

const KITS = [
    new FakeKit('K1', 'Northstar', 'Active', false, ACCESSIBLE),
    new FakeKit('K2', 'Lowlight', 'Active', true, FAILING),
    new FakeKit('K3', 'Retired', 'Inactive', false, ACCESSIBLE),
];
const PAGES = [
    { ID: 'P1', BrandID: null, BrandKitID: 'K1', SplitTestID: 'T1', Status: 'Published' },
    { ID: 'P2', BrandID: null, BrandKitID: 'K1', SplitTestID: null, Status: 'Draft' },
    { ID: 'P3', BrandID: null, BrandKitID: 'K2', SplitTestID: null, Status: 'Draft' },
];
const TESTS = [{ ID: 'T1', Status: 'Running' }];

type Row = FakeKit | (typeof PAGES)[number] | (typeof TESTS)[number];

async function flushWidgetLoad(fixture: ComponentFixture<WebStudioBrandKitsWidgetComponent>): Promise<void> {
    await Promise.resolve();
    for (let i = 0; i < 6; i++) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    fixture.detectChanges(false);
}

function makeProvider(options: { entityNames?: string[]; kits?: FakeKit[]; fail?: boolean; queried?: string[] } = {}): IMetadataProvider {
    const names = options.entityNames ?? ['MJ: Brand Kits', 'MJ: Pages', 'MJ: Split Tests'];
    const entities: Array<Partial<EntityInfo>> = names.map(Name => ({ Name, Fields: [] }));
    return CreateFakeProvider<Row>({
        entities,
        entityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo | undefined,
        runViewResults: (params: RunViewParams): Row[] => {
            options.queried?.push(params.EntityName ?? '');
            if (options.fail) throw new Error('Brand kit query exploded');
            if (params.EntityName === 'MJ: Brand Kits') return options.kits ?? KITS;
            if (params.EntityName === 'MJ: Pages') return PAGES;
            if (params.EntityName === 'MJ: Split Tests') return TESTS;
            return [];
        },
    });
}

function makeHostProps(overrides: Partial<WidgetHostProps> = {}): WidgetHostProps {
    return {
        componentRole: 'widget',
        surface: 'home',
        placementId: 'web-studio-brand-kits',
        sizeClass: 'md',
        hostContext: { userId: 'test-user-id' },
        userSettings: {},
        onOpenRecord: vi.fn(),
        onInvokeAction: vi.fn(async () => ({ success: true })),
        onNotify: vi.fn(),
        onSaveUserSettings: vi.fn(),
        ...overrides,
    };
}

function render(provider: IMetadataProvider, setup?: (c: WebStudioBrandKitsWidgetComponent) => void) {
    const navSpy = { SwitchToApp: vi.fn(async () => undefined), OpenEntityRecord: vi.fn() };
    const appManagerSpy = { GetAppByName: vi.fn((name: string) => (name === 'Web Studio' ? { ID: 'APP-WS', Name: name } : undefined)) };
    const fixture = RenderComponentFixture(WebStudioBrandKitsWidgetComponent, {
        imports: [WebStudioBrandKitsWidgetComponent],
        providers: [
            { provide: NavigationService, useValue: navSpy },
            { provide: ApplicationManager, useValue: appManagerSpy },
        ],
        setup: (instance) => {
            instance.Provider = provider;
            setup?.(instance);
        },
    });
    return { fixture, navSpy, appManagerSpy };
}

describe('WebStudioBrandKitsWidgetComponent', () => {
    it('registers under BaseDashboardPart and publishes discovery metadata', () => {
        LoadWebStudioBrandKitsWidget();
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, WEB_STUDIO_BRAND_KITS_WIDGET_CLASS);
        expect(reg?.SubClass).toBe(WebStudioBrandKitsWidgetComponent);
        const meta = WebStudioBrandKitsWidgetComponent.WidgetDiscoveryMetadata;
        expect(meta.CompiledWidgetClassName).toBe('WebStudioBrandKitsWidget');
        expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard']);
        expect(meta.Category).toBe('Web Studio');
        expect((meta.Properties ?? []).map(p => p.name)).toEqual(['maxKits']);
    });

    it('batches one RunViews and renders active kits with swatches, WCAG badges and pin counts', async () => {
        const { fixture } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.ActiveKitCount).toBe(2);
        expect(comp.PassingAACount).toBe(1);
        // Default kit first, inactive kit excluded
        expect(comp.Kits.map(k => k.Name)).toEqual(['Lowlight', 'Northstar']);
        const northstar = comp.Kits[1];
        expect(northstar.PassesAA).toBe(true);
        expect(northstar.Swatches).toHaveLength(5);
        expect(northstar.PinnedPageCount).toBe(2);
        expect(northstar.SplitTestCount).toBe(1);
        expect(comp.Kits[0].PassesAA).toBe(false);

        expect(QueryAll(fixture, 'mj-row.wsb-row')).toHaveLength(2);
        const dots = QueryAll(fixture, '.wsb-swatch') as HTMLElement[];
        expect(dots).toHaveLength(5 + 3);
        expect(dots.every(d => d.style.backgroundColor !== '')).toBe(true);
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('AA Pass');
        expect(text).toContain('AA Fail');
        expect(text).toContain('2 pages');
    });

    it('skips the optional pin queries when MJ: Pages / MJ: Split Tests are absent', async () => {
        const queried: string[] = [];
        const { fixture } = render(makeProvider({ entityNames: ['MJ: Brand Kits'], queried }));
        await flushWidgetLoad(fixture);
        expect(queried).toEqual(['MJ: Brand Kits']);
        expect(fixture.componentInstance.Kits.every(k => k.PinnedPageCount === 0)).toBe(true);
    });

    it('does nothing when MJ: Brand Kits is absent', async () => {
        const queried: string[] = [];
        const { fixture } = render(makeProvider({ entityNames: [], queried }));
        await flushWidgetLoad(fixture);
        expect(queried).toEqual([]);
        expect(fixture.componentInstance.Kits).toEqual([]);
    });

    it('shows the empty state', async () => {
        const empty = render(makeProvider({ kits: [] }));
        await flushWidgetLoad(empty.fixture);
        expect(empty.fixture.nativeElement.textContent).toContain('No active brand kits.');
    });

    it('shows the error state', async () => {
        const failing = render(makeProvider({ fail: true }));
        await flushWidgetLoad(failing.fixture);
        expect(failing.fixture.componentInstance.ErrorMessage).toContain('Brand kit query exploded');
        expect(QueryAll(failing.fixture, 'mj-card.wsb-error')).toHaveLength(1);
    });

    it('resolves maxKits from user settings, then panel props, then the input', async () => {
        const { fixture } = render(makeProvider(), c => (c.MaxKits = 1));
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.Kits).toHaveLength(1);
        comp.Panel = { id: 'p', title: 'Kits', partTypeId: '', config: { type: 'Component', props: { maxKits: 4 } } };
        expect(comp.EffectiveMaxKits).toBe(4);
        comp.WidgetHostProps = makeHostProps({ userSettings: { maxKits: 2 } });
        expect(comp.EffectiveMaxKits).toBe(2);
    });

    it('navigates through the panel, the widget host, then Explorer navigation', async () => {
        const { fixture, navSpy } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        const kit = comp.Kits[1];

        const hostProps = makeHostProps();
        comp.WidgetHostProps = hostProps;
        comp.OnOpenKit(kit);
        expect(hostProps.onOpenRecord).toHaveBeenCalledWith({ entityName: 'MJ: Brand Kits', primaryKey: [{ fieldName: 'ID', value: 'K1' }], openMode: 'default' });

        comp.WidgetHostProps = null;
        comp.OnOpenKit(kit);
        expect(navSpy.SwitchToApp).toHaveBeenCalledWith('APP-WS', 'Brand Kits', { kit: 'K1' });

        comp.Panel = { id: 'panel-1', title: 'Kits', partTypeId: '', config: { type: 'Component' } };
        const events: DashboardNavRequestEvent[] = [];
        comp.NavigationRequested.subscribe(e => events.push(e));
        comp.OnOpenKit(kit);
        expect(events[0].request).toMatchObject({ type: 'OpenNavItem', appName: 'Web Studio', navItemName: 'Brand Kits', queryParams: { kit: 'K1' } });
    });
});
