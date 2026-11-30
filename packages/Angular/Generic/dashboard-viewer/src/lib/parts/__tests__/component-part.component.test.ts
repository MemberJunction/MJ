import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { CompositeKey, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import type { ComponentSpec, JsonObject, WidgetHostProps } from '@memberjunction/interactive-component-types';
import { WidgetEventNames } from '@memberjunction/interactive-component-types';
import type { ReactComponentEvent } from '@memberjunction/ng-react';
import { CreateFakeProvider, renderComponentFixture } from '@memberjunction/ng-test-utils';
import type { DashboardNavRequestEvent } from '../../models/dashboard-types';
import { BaseDashboardPart } from '../base-dashboard-part';
import { ComponentPartComponent } from '../component-part.component';
import { DashboardPartEventArgs, type DashboardPartContext } from '../../models/dashboard-properties';
import { ComponentSpecCacheStore } from '../../services/component-spec-cache.service';
import {
    BuildWidgetDiscoveryFromCompiledClass,
    BuildWidgetDiscoveryFromSpec,
    BuildWidgetPlacementStorageKey,
    BuildWidgetPlacementUserStateScope,
    DiscoverCompiledWidgets,
    WidgetDiscoveryMetadata,
    WidgetUserSettingsStore,
} from '../../models/widget-discovery';

@Component({ standalone: true, selector: 'mj-react-component', template: '' })
class ReactHostStub {
    @Input() Provider: IMetadataProvider | null = null;
    @Input() Component: ComponentSpec | null = null;
    @Input() ComponentProps: JsonObject = {};
    @Output() ComponentEvent = new EventEmitter<ReactComponentEvent>();
    @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; key: CompositeKey }>();
}

@Component({ standalone: true, selector: 'mj-loading', template: '' })
class LoadingStub { @Input() text = ''; }

@Component({ standalone: true, selector: 'mj-empty-state', template: '{{ Title }} {{ Message }}' })
class EmptyStateStub {
    @Input() Variant = ''; @Input() Icon = ''; @Input() Title = ''; @Input() Message = ''; @Input() Size = '';
}

@RegisterClass(BaseDashboardPart, 'TestCompiledKpiWidget')
@Component({
    standalone: true,
    selector: 'mj-test-compiled-kpi-widget',
    template: '<div class="compiled-kpi">{{ WidgetHostProps?.placementId }}|{{ WidgetHostProps?.surface }}|{{ UserStateScope }}</div>',
})
class TestCompiledKpiWidget extends BaseDashboardPart {
    public static readonly WidgetDiscoveryMetadata: WidgetDiscoveryMetadata = BuildWidgetDiscoveryFromCompiledClass(
        'TestCompiledKpiWidget',
        {
            Title: 'Compiled KPI Widget',
            Description: 'P13 compiled Angular widget test fixture',
            Icon: 'fa-solid fa-gauge',
            SupportedSurfaces: ['dashboard', 'home'],
            DefaultSizeClass: 'md',
            Properties: [{ name: 'metricKey', type: 'string', description: 'Metric key', required: false }],
        },
    );

    public WidgetHostProps: WidgetHostProps | null = null;
    public UserStateScope: string | null = null;

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    public async loadContent(): Promise<void> {
        // No-op test widget
    }
}

function createMemoryUserStore(initial: Record<string, string> = {}): WidgetUserSettingsStore {
    const entries = new Map<string, string>(Object.entries(initial));
    return {
        Config: vi.fn(async () => undefined),
        GetSetting: vi.fn((key: string) => entries.get(key)),
        SetSetting: vi.fn(async (key: string, value: string) => {
            entries.set(key, value);
            return true;
        }),
        SetSettingDebounced: vi.fn((key: string, value: string) => {
            entries.set(key, value);
        }),
        DeleteSetting: vi.fn(async (key: string) => {
            entries.delete(key);
            return true;
        }),
        FlushPendingSettings: vi.fn(async () => undefined),
    };
}

async function settle(): Promise<void> {
    for (let i = 0; i < 30; i++) await Promise.resolve();
}

describe('ComponentPartComponent P13 Unified Widget Renderer & Governance', () => {
    afterEach(() => {
        ComponentSpecCacheStore.Instance.Clear();
        vi.restoreAllMocks();
    });

    it('mounts a compiled Angular widget class via MJGlobal.Instance.ClassFactory with WidgetHostProps and UserStateScope', async () => {
        const placementId = 'place-kpi-1';
        const dashboardId = 'dash-exec';
        const expectedKey = BuildWidgetPlacementStorageKey(placementId, dashboardId)!;
        const userStore = createMemoryUserStore({
            [expectedKey]: JSON.stringify({ compact: true }),
        });
        const provider = CreateFakeProvider({});
        const localStorageSpy = vi.spyOn(Storage.prototype, 'setItem');

        const fixture = renderComponentFixture(ComponentPartComponent, {
            imports: [ReactHostStub, LoadingStub, EmptyStateStub, TestCompiledKpiWidget],
            declarations: [ComponentPartComponent],
            setup: (part) => {
                part.Provider = provider;
                part.PlacementId = placementId;
                part.DashboardId = dashboardId;
                part.Surface = 'dashboard';
                part.SizeClass = 'wide';
                part.UserSettingsStore = userStore;
                part.Panel = {
                    id: placementId,
                    title: 'KPI Card',
                    partTypeId: 'pt-component',
                    config: { type: 'Component', compiledWidgetClassName: 'TestCompiledKpiWidget' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        const part = fixture.componentInstance;
        expect(part.IsCompiledWidget).toBe(true);
        expect(part.CompiledWidgetClassName).toBe('TestCompiledKpiWidget');
        expect(part.UserStateScope).toBe(BuildWidgetPlacementUserStateScope(placementId, dashboardId));
        expect(part.WidgetHostProps?.componentRole).toBe('widget');
        expect(part.WidgetHostProps?.surface).toBe('dashboard');
        expect(part.WidgetHostProps?.placementId).toBe(placementId);
        expect(part.WidgetHostProps?.sizeClass).toBe('wide');
        expect(part.WidgetHostProps?.userSettings).toEqual({ compact: true });

        const compiledEl = fixture.debugElement.query(By.directive(TestCompiledKpiWidget));
        expect(compiledEl).not.toBeNull();
        expect(compiledEl.nativeElement.textContent).toContain(`${placementId}|dashboard|`);

        // Persist user settings via UserInfoEngine (zero localStorage)
        await part.WidgetHostProps?.onSaveUserSettings({ compact: false, sort: 'desc' } as JsonObject);
        expect(userStore.SetSetting).toHaveBeenCalledWith(
            expectedKey,
            JSON.stringify({ compact: false, sort: 'desc' }),
            provider.CurrentUser,
        );
        expect(localStorageSpy).not.toHaveBeenCalled();

        // Cleanup deletes the placement key
        await part.CleanupPlacementState();
        expect(userStore.DeleteSetting).toHaveBeenCalledWith(expectedKey);
    });

    it('denies unapproved runtime widget-role TSX specs when AllowAuthorPreview is false', async () => {
        const authorId = '11111111-1111-4111-8111-111111111111';
        const widgetSpec: ComponentSpec = {
            name: 'DealVelocityWidget',
            title: 'Deal Velocity',
            description: 'Tracks deal velocity',
            type: 'widget',
            componentRole: 'widget',
            language: 'tsx',
            erasableSyntaxOnly: true,
            location: 'embedded',
            code: 'export default () => null;',
            functionalRequirements: '',
            technicalDesign: '',
            exampleUsage: '',
            properties: [{ name: 'period', type: "'7d' | '30d'", description: 'Period', required: false, defaultValue: '30d' }],
        };

        const provider = CreateFakeProvider({
            runViewResults: (_params: RunViewParams) => [{
                ID: 'comp-1',
                Name: 'DealVelocityWidget',
                ApprovalStatus: 'Pending',
                AuthorUserId: authorId,
                Specification: JSON.stringify(widgetSpec),
            }],
        });
        provider.CurrentUser.ID = authorId;
        const userStore = createMemoryUserStore();

        const deniedFixture = renderComponentFixture(ComponentPartComponent, {
            imports: [ReactHostStub, LoadingStub, EmptyStateStub],
            declarations: [ComponentPartComponent],
            setup: (part) => {
                part.Provider = provider;
                part.AllowAuthorPreview = false;
                part.UserSettingsStore = userStore;
                part.Panel = {
                    id: 'pl-1',
                    title: 'Deal Velocity',
                    partTypeId: 'pt',
                    config: { type: 'Component', componentName: 'DealVelocityWidget' },
                };
            },
        });
        await settle();
        deniedFixture.detectChanges();
        expect(deniedFixture.componentInstance.ErrorMessage).toContain('not approved');
        expect(deniedFixture.debugElement.query(By.directive(ReactHostStub))).toBeNull();
    });

    it('mounts runtime widget-role TSX specs with WidgetHostProps in AuthorPreview when author matches', async () => {
        const authorId = '11111111-1111-4111-8111-111111111111';
        const widgetSpec: ComponentSpec = {
            name: 'DealVelocityWidget',
            title: 'Deal Velocity',
            description: 'Tracks deal velocity',
            type: 'widget',
            componentRole: 'widget',
            language: 'tsx',
            erasableSyntaxOnly: true,
            location: 'embedded',
            code: 'export default () => null;',
            functionalRequirements: '',
            technicalDesign: '',
            exampleUsage: '',
            properties: [{ name: 'period', type: "'7d' | '30d'", description: 'Period', required: false, defaultValue: '30d' }],
        };

        const provider = CreateFakeProvider({
            runViewResults: (_params: RunViewParams) => [{
                ID: 'comp-1',
                Name: 'DealVelocityWidget',
                ApprovalStatus: 'Pending',
                AuthorUserId: authorId,
                Specification: JSON.stringify(widgetSpec),
            }],
        });
        provider.CurrentUser.ID = authorId;
        const userStore = createMemoryUserStore();

        const previewFixture = renderComponentFixture(ComponentPartComponent, {
            imports: [ReactHostStub, LoadingStub, EmptyStateStub],
            declarations: [ComponentPartComponent],
            setup: (part) => {
                part.Provider = provider;
                part.AllowAuthorPreview = true;
                part.PlacementId = 'pl-1';
                part.DashboardId = 'dash-2';
                part.Surface = 'home';
                part.SizeClass = 'lg';
                part.UserSettingsStore = userStore;
                part.Panel = {
                    id: 'pl-1',
                    title: 'Deal Velocity',
                    partTypeId: 'pt',
                    config: { type: 'Component', componentName: 'DealVelocityWidget' },
                };
            },
        });
        await settle();
        previewFixture.detectChanges();

        const previewPart = previewFixture.componentInstance;
        expect(previewPart.ErrorMessage).toBeNull();
        expect(previewPart.IsAuthorPreview).toBe(true);
        expect(previewFixture.nativeElement.textContent).toContain('Author Preview');

        const reactHost = previewFixture.debugElement.query(By.directive(ReactHostStub)).componentInstance as ReactHostStub;
        expect(reactHost.ComponentProps['componentRole']).toBe('widget');
        expect(reactHost.ComponentProps['surface']).toBe('home');
        expect(reactHost.ComponentProps['placementId']).toBe('pl-1');
        expect(reactHost.ComponentProps['sizeClass']).toBe('lg');
        expect(reactHost.ComponentProps['period']).toBe('30d');

        // Verify upward widget intent bridge for RecordOpenRequested
        const navRequests: DashboardNavRequestEvent[] = [];
        previewPart.NavigationRequested.subscribe(e => navRequests.push(e));
        reactHost.ComponentEvent.emit({
            type: WidgetEventNames.RecordOpenRequested,
            payload: {
                eventName: WidgetEventNames.RecordOpenRequested,
                cancel: false,
                request: { entityName: 'Deals', primaryKey: { ID: 'deal-42' } },
            },
        });
        expect(navRequests.length).toBe(1);
    });

    it('exports WidgetDiscoveryMetadata for both compiled ClassFactory widgets and ComponentSpec definitions', () => {
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, 'TestCompiledKpiWidget')).toBeDefined();
        const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
        const compiled = discovered.find(d => d.CompiledWidgetClassName === 'TestCompiledKpiWidget');
        expect(compiled).toBeDefined();
        expect(compiled?.Kind).toBe('compiled-angular');
        expect(compiled?.Title).toBe('Compiled KPI Widget');

        const fromSpec = BuildWidgetDiscoveryFromSpec({
            name: 'AlertsFeed',
            namespace: 'ops',
            version: '1.2.0',
            title: 'Alerts Feed',
            description: 'Live alerts',
            type: 'widget',
            location: 'embedded',
            code: '',
            functionalRequirements: '',
            technicalDesign: '',
            exampleUsage: '',
        });
        expect(fromSpec.WidgetId).toBe('ops/AlertsFeed');
        expect(fromSpec.Kind).toBe('runtime-spec');
    });

    it('uses ClassFactory.GetRegistrationAsync lazy-load handshake to mount a compiled BaseDashboardPart from an unloaded chunk', async () => {
        const lazyKey = 'LazyLoadedCompiledKpiWidget';
        let lazyLoaderInvocations = 0;

        MJGlobal.Instance.ClassFactory.RegisterLazyLoader(async (_baseClassName: string, key: string) => {
            if (key !== lazyKey) return false;
            lazyLoaderInvocations++;
            MJGlobal.Instance.ClassFactory.Register(BaseDashboardPart, TestCompiledKpiWidget, lazyKey);
            return true;
        });

        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, lazyKey)).toBeNull();

        const userStore = createMemoryUserStore();
        const provider = CreateFakeProvider({});
        const fixture = renderComponentFixture(ComponentPartComponent, {
            imports: [ReactHostStub, LoadingStub, EmptyStateStub, TestCompiledKpiWidget],
            declarations: [ComponentPartComponent],
            setup: (part) => {
                part.Provider = provider;
                part.PlacementId = 'pl-lazy-1';
                part.DashboardId = 'dash-lazy';
                part.Surface = 'home';
                part.UserSettingsStore = userStore;
                part.Panel = {
                    id: 'pl-lazy-1',
                    title: 'Lazy Compiled Part',
                    partTypeId: 'pt-lazy',
                    config: { type: 'Component', compiledWidgetClassName: lazyKey },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        const part = fixture.componentInstance;
        expect(lazyLoaderInvocations).toBe(1);
        expect(part.ErrorMessage).toBeNull();
        expect(part.IsCompiledWidget).toBe(true);
        expect(part.CompiledWidgetClassName).toBe(lazyKey);
        expect(fixture.nativeElement.textContent).toContain('pl-lazy-1|home|dashboard-widget-placement/dash-lazy/pl-lazy-1');
    });

    it('forwards PropertyContext, WiredEvents, and relays PartEvent cleanly for compiled Angular BaseDashboardPart widgets', async () => {
        const userStore = createMemoryUserStore();
        const provider = CreateFakeProvider({});
        const wiredEvents: string[] = ['DealSelected'];
        const propContext: DashboardPartContext = {
            Properties: [{ Name: 'selectedRegion', Type: 'string', Scope: 'user' }],
            Values: { selectedRegion: 'EMEA' },
        };

        const fixture = renderComponentFixture(ComponentPartComponent, {
            imports: [ReactHostStub, LoadingStub, EmptyStateStub, TestCompiledKpiWidget],
            declarations: [ComponentPartComponent],
            setup: (part) => {
                part.Provider = provider;
                part.PlacementId = 'pl-wired-1';
                part.DashboardId = 'dash-wired';
                part.Surface = 'dashboard';
                part.UserSettingsStore = userStore;
                part.PropertyContext = propContext;
                part.WiredEvents = wiredEvents;
                part.Panel = {
                    id: 'pl-wired-1',
                    title: 'Wired Compiled KPI',
                    partTypeId: 'pt-wired',
                    config: { type: 'Component', compiledWidgetClassName: 'TestCompiledKpiWidget' },
                };
            },
        });

        await settle();
        fixture.detectChanges();

        const part = fixture.componentInstance;
        const compiledDebugEl = fixture.debugElement.query(By.directive(TestCompiledKpiWidget));
        expect(compiledDebugEl).not.toBeNull();
        const compiledInstance = compiledDebugEl.componentInstance as TestCompiledKpiWidget;

        expect(compiledInstance.PropertyContext).toBe(propContext);
        expect(compiledInstance.WiredEvents).toBe(wiredEvents);

        const relayedEvents: DashboardPartEventArgs[] = [];
        part.PartEvent.subscribe(evt => relayedEvents.push(evt));

        compiledInstance.PartEvent.emit(new DashboardPartEventArgs('DealSelected', { dealId: 'deal-99' }));

        expect(relayedEvents).toHaveLength(1);
        expect(relayedEvents[0].Event).toBe('DealSelected');
        expect(relayedEvents[0].Values).toEqual({ dealId: 'deal-99' });
    });
});
