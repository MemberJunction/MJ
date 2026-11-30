import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { CompositeKey, EntityInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { DashboardEngine, MJDashboardEntity } from '@memberjunction/core-entities';
import type { ComponentSpec, JsonObject } from '@memberjunction/interactive-component-types';
import type { ReactComponentEvent } from '@memberjunction/ng-react';
import { MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { CreateFakeProvider, RenderComponentFixture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { DashboardBreadcrumbComponent } from '../breadcrumb/dashboard-breadcrumb.component';
import { DashboardViewerComponent } from './dashboard-viewer.component';
import { BaseDashboardPart } from '../parts/base-dashboard-part';
import { ComponentPartComponent } from '../parts/component-part.component';
import { ComponentSpecCacheStore } from '../services/component-spec-cache.service';
import { BuildWidgetPlacementStorageKey, WidgetUserSettingsStore } from '../models/widget-discovery';
import type { DashboardConfig } from '../models/dashboard-types';

@Component({ standalone: true, selector: 'mj-react-component', template: '<div class="react-stub">{{ Component?.name }}</div>' })
class ReactHostStub {
    @Input() Provider: IMetadataProvider | null = null;
    @Input() Component: ComponentSpec | null = null;
    @Input() ComponentProps: JsonObject = {};
    @Output() ComponentEvent = new EventEmitter<ReactComponentEvent>();
    @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; key: CompositeKey }>();
}

function createDashboardEntity(
    id: string,
    name: string,
    uiConfigDetails: string,
    saveMock: () => Promise<boolean> = vi.fn(async () => true),
): MJDashboardEntity {
    const entityInfo = new EntityInfo({
        Name: 'MJ: Dashboards',
        Fields: [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { Name: 'Name', Type: 'nvarchar' },
            { Name: 'UIConfigDetails', Type: 'nvarchar' },
        ],
    });
    const dashboard = new MJDashboardEntity(entityInfo);
    dashboard.ID = id;
    dashboard.Name = name;
    dashboard.UIConfigDetails = uiConfigDetails;
    vi.spyOn(dashboard, 'Save').mockImplementation(saveMock);
    return dashboard;
}

@RegisterClass(BaseDashboardPart, 'CardGridCompiledWidget')
@Component({
    standalone: true,
    selector: 'mj-card-grid-compiled-widget',
    template: '<div class="compiled-card-stub">Compiled Card</div>',
})
class CardGridCompiledWidget extends BaseDashboardPart {
    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }
    public async loadContent(): Promise<void> {
        // Test widget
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

describe('DashboardViewerComponent Card Grid Mode (DOM)', () => {
    afterEach(() => {
        ComponentSpecCacheStore.Instance.Clear();
        vi.restoreAllMocks();
    });

    it('renders winning Role Card Grid layout, enforces locked placements, and resets overrides via UserInfoEngine', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const roleExec = 'AAAAAAAA-0000-4000-8000-000000000001';
        const roleViewer = 'BBBBBBBB-0000-4000-8000-000000000002';

        const cardGridConfig: DashboardConfig = {
            layout: null,
            layoutMode: 'card-grid',
            settings: {
                theme: 'light',
                showHeaders: true,
                enablePopout: false,
                enableMaximize: true,
                enableDragDrop: true,
                enableResize: true,
            },
            cardGrid: {
                columns: 12,
                gapPx: 16,
                globalLayout: {
                    placements: [
                        { placementId: 'global-only', widgetRef: { componentName: 'GlobalWidget' }, colSpan: 12, rowSpan: 1, order: 1 },
                    ],
                },
                roleLayouts: [
                    {
                        roleId: roleViewer,
                        priority: 10,
                        placements: [
                            { placementId: 'viewer-only', widgetRef: { componentName: 'ViewerWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                        ],
                    },
                    {
                        roleId: roleExec,
                        priority: 100,
                        placements: [
                            { placementId: 'locked-kpi', title: 'Locked KPI', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 1, locked: true },
                            { placementId: 'unlocked-feed', title: 'Activity Feed', widgetRef: { componentName: 'ActivityFeed' }, colSpan: 8, rowSpan: 2, order: 2, locked: false },
                        ],
                    },
                ],
            },
        };

        const dashboard = createDashboardEntity(
            'dash-card-grid-1',
            'Exec Grid',
            JSON.stringify(cardGridConfig),
        );

        const provider = CreateFakeProvider({
            runViewResults: (_params: RunViewParams) => [{
                ID: 'c-feed',
                Name: 'ActivityFeed',
                ApprovalStatus: 'Approved',
                Specification: JSON.stringify({
                    name: 'ActivityFeed',
                    title: 'Activity Feed',
                    description: 'Feed',
                    type: 'widget',
                    componentRole: 'widget',
                    location: 'embedded',
                    code: 'export default () => null;',
                    functionalRequirements: '',
                    technicalDesign: '',
                    exampleUsage: '',
                }),
            }],
        });

        const feedStateKey = BuildWidgetPlacementStorageKey('unlocked-feed', 'dash-card-grid-1')!;
        const userStore = createMemoryUserStore({
            [feedStateKey]: JSON.stringify({ filter: 'open' }),
        });

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, ReactHostStub, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: true,
                ShowBreadcrumb: false,
                Provider: provider,
                UserRoleIds: [roleViewer, roleExec.toLowerCase()],
                UserSettingsStore: userStore,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        const viewer = fixture.componentInstance;
        expect(viewer.IsCardGridMode).toBe(true);
        expect(viewer.ResolvedCardGrid?.WinningScope).toBe('role');
        expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['locked-kpi', 'unlocked-feed']);

        const items = fixture.nativeElement.querySelectorAll('.card-grid-item');
        expect(items.length).toBe(2);
        expect(items[0].classList.contains('card-grid-item--locked')).toBe(true);
        expect(fixture.nativeElement.textContent).toContain('Compiled Card');
        expect(fixture.nativeElement.textContent).toContain('ActivityFeed');

        // Attempt to override locked placement -> refused
        const lockedApplied = await viewer.ApplyCardGridOverride({ placementId: 'locked-kpi', order: 99 });
        expect(lockedApplied).toBe(false);

        // Override unlocked placement -> succeeds & persists via UserInfoEngine
        const unlockedApplied = await viewer.ApplyCardGridOverride({ placementId: 'unlocked-feed', order: 0, colSpan: 6 });
        expect(unlockedApplied).toBe(true);
        await settle();
        fixture.detectChanges();
        expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['unlocked-feed', 'locked-kpi']);

        // ResetToDefault restores base order and cleans up stale placement state
        const resetResult = await viewer.ResetToDefault();
        expect(resetResult?.ClearedPlacementIds).toEqual(['unlocked-feed']);
        expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['locked-kpi', 'unlocked-feed']);
        expect(userStore.DeleteSetting).toHaveBeenCalledWith(feedStateKey);
    });

    it('blocks save via Gate G11 when CardGridWidgetResolver reports a missing widget', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const saveMock = vi.fn(async () => true);
        const dashboard = createDashboardEntity(
            'dash-g11',
            'G11 Test',
            JSON.stringify({
                layout: null,
                layoutMode: 'card-grid',
                settings: {
                    theme: 'light',
                    showHeaders: true,
                    enablePopout: false,
                    enableMaximize: true,
                    enableDragDrop: true,
                    enableResize: true,
                },
                cardGrid: {
                    globalLayout: {
                        placements: [
                            { placementId: 'p1', widgetRef: { componentName: 'MissingWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                        ],
                    },
                },
            }),
            saveMock,
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                CardGridWidgetResolver: () => ({ Exists: false }),
                Dashboard: dashboard,
            },
        });

        await settle();
        const saved = await fixture.componentInstance.save();
        expect(saved).toBe(false);
        expect(saveMock).not.toHaveBeenCalled();
        expect(fixture.componentInstance.LastSaveError).toContain('MissingWidget');
    });

    it('renders frameless view mode cleanly and reveals direct-manipulation resize/drag/floating-bar controls in customize mode', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const dashboard = createDashboardEntity(
            'dash-visual-canvas',
            'Visual Canvas Home',
            JSON.stringify({
                layout: null,
                layoutMode: 'card-grid',
                settings: {
                    theme: 'light',
                    showHeaders: true,
                    enablePopout: false,
                    enableMaximize: false,
                    enableDragDrop: true,
                    enableResize: true,
                },
                cardGrid: {
                    columns: 12,
                    gapPx: 24,
                    frameless: true,
                    globalLayout: {
                        placements: [
                            { placementId: 'p-1', title: 'Pinned', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 12, rowSpan: 1, order: 1, frameless: true },
                            { placementId: 'p-2', title: 'Apps', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 12, rowSpan: 1, order: 2, frameless: true },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: false,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        // View mode: frameless cards, zero customize bar or resize handles
        const itemsView = fixture.nativeElement.querySelectorAll('.card-grid-item--frameless');
        expect(itemsView.length).toBe(2);
        expect(fixture.nativeElement.querySelector('.card-grid-floating-bar')).toBeNull();
        expect(fixture.nativeElement.querySelector('.card-grid-resize-handle')).toBeNull();

        // Customize mode: lifted cards, drag grip, edge resize handle, floating glass bar
        fixture.componentRef.setInput('IsEditing', true);
        fixture.detectChanges();
        await settle();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelectorAll('.card-grid-item--customizing').length).toBe(2);
        expect(fixture.nativeElement.querySelectorAll('.card-grid-resize-handle').length).toBe(2);
        expect(fixture.nativeElement.querySelector('.card-grid-floating-bar')).not.toBeNull();

        const resizedEvents: { placementId: string; colSpan: number }[] = [];
        fixture.componentInstance.CardGridPlacementResized.subscribe(e => resizedEvents.push(e));
        const handle = fixture.nativeElement.querySelector('.card-grid-resize-handle') as HTMLElement;
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        fixture.detectChanges();
        expect(resizedEvents).toEqual([{ placementId: 'p-1', colSpan: 8 }]);

        let addRequested = false;
        let doneRequested = false;
        fixture.componentInstance.CardGridAddWidgetRequested.subscribe(() => { addRequested = true; });
        fixture.componentInstance.CardGridDoneCustomizing.subscribe(() => { doneRequested = true; });
        (fixture.nativeElement.querySelector('.floating-bar-btn--accent') as HTMLButtonElement).click();
        (fixture.nativeElement.querySelector('.floating-bar-btn--done') as HTMLButtonElement).click();
        expect(addRequested).toBe(true);
        expect(doneRequested).toBe(true);
    });
});
