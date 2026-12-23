import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CompositeKey, EntityInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { DashboardEngine, MJDashboardEntity, type MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import type { ComponentSpec, JsonObject } from '@memberjunction/interactive-component-types';
import type { ReactComponentEvent } from '@memberjunction/ng-react';
import { MJAnnouncerService, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { CreateFakeProvider, RenderComponentFixture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { DashboardBreadcrumbComponent } from '../breadcrumb/dashboard-breadcrumb.component';
import {
    CardGridPlacementLockToggledEvent,
    CardGridPlacementReorderedEvent,
    CardGridPlacementResizedEvent,
    DashboardViewerComponent,
} from './dashboard-viewer.component';
import { BaseDashboardPart } from '../parts/base-dashboard-part';
import { ComponentPartComponent } from '../parts/component-part.component';
import { ComponentSpecCacheStore } from '../services/component-spec-cache.service';
import { BuildWidgetPlacementStorageKey, WidgetUserSettingsStore } from '../models/widget-discovery';
import type { DashboardConfig, PanelInteractionEvent } from '../models/dashboard-types';
import type { PartInputResolution } from '../models/dashboard-properties';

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

function createPointerEvent(
    type: string,
    init: { pointerId?: number; clientX?: number; clientY?: number; button?: number; buttons?: number; pointerType?: string } = {},
): PointerEvent {
    const pointerId = init.pointerId ?? 1;
    const clientX = init.clientX ?? 0;
    const clientY = init.clientY ?? 0;
    const button = init.button ?? 0;
    const buttons = init.buttons ?? (type === 'pointerdown' || type === 'pointermove' ? 1 : 0);
    const pointerType = init.pointerType ?? 'mouse';
    if (typeof PointerEvent === 'function') {
        return new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, clientX, clientY, button, buttons, pointerType });
    }
    const evt = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button, buttons });
    Object.defineProperty(evt, 'pointerId', { value: pointerId });
    Object.defineProperty(evt, 'pointerType', { value: pointerType });
    return evt as PointerEvent;
}

function createDragEvent(
    type: string,
    init: { clientX?: number; clientY?: number; data?: Record<string, string> } = {},
): DragEvent {
    const evt = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: init.clientX ?? 0,
        clientY: init.clientY ?? 0,
    });
    const dataMap = init.data ?? {};
    const dt = {
        types: Object.keys(dataMap),
        dropEffect: 'none',
        getData: (key: string) => dataMap[key] ?? '',
    };
    Object.defineProperty(evt, 'dataTransfer', { value: dt });
    return evt as DragEvent;
}

function mockElementRect(el: HTMLElement, rect: { left: number; top: number; width: number; height: number }): void {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        toJSON: () => rect,
    });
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
        expect(fixture.nativeElement.querySelectorAll('.card-grid-resize-handle-bottom').length).toBe(2);
        expect(fixture.nativeElement.querySelectorAll('.card-grid-resize-handle-corner').length).toBe(2);
        expect(fixture.nativeElement.querySelector('.card-grid-floating-bar')).not.toBeNull();

        const resizedEvents: CardGridPlacementResizedEvent[] = [];
        fixture.componentInstance.CardGridPlacementResized.subscribe(e => resizedEvents.push(e));
        const handle = fixture.nativeElement.querySelector('.card-grid-resize-handle') as HTMLElement;
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        fixture.detectChanges();
        expect(resizedEvents).toEqual([{ placementId: 'p-1', colSpan: 11, rowSpan: 1 }]);

        let addRequested = false;
        let doneRequested = false;
        fixture.componentInstance.CardGridAddWidgetRequested.subscribe(() => { addRequested = true; });
        fixture.componentInstance.CardGridDoneCustomizing.subscribe(() => { doneRequested = true; });
        (fixture.nativeElement.querySelector('.floating-bar-btn--accent') as HTMLButtonElement).click();
        (fixture.nativeElement.querySelector('.floating-bar-btn--done') as HTMLButtonElement).click();
        expect(addRequested).toBe(true);
        expect(doneRequested).toBe(true);
    });

    it('supports 2D colSpan + rowSpan resize via bottom/corner pointer handles, keyboard arrows, Escape cancel, and UserInfoEngine persistence', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const provider = CreateFakeProvider({ currentUser: { ID: 'user-2d-dom' } });
        const userStore = createMemoryUserStore();
        const dashboard = createDashboardEntity(
            'dash-2d-resize',
            '2D Bento Grid',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'card-a', title: 'Metrics', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                            { placementId: 'card-b', title: 'Notes', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: true,
                Provider: provider,
                UserSettingsStore: userStore,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        const viewer = fixture.componentInstance;
        const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        const firstCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="card-a"]') as HTMLElement;
        mockElementRect(container, { left: 0, top: 0, width: 1200, height: 600 });
        mockElementRect(firstCard, { left: 0, top: 0, width: 600, height: 140 });

        const resizedEvents: CardGridPlacementResizedEvent[] = [];
        viewer.CardGridPlacementResized.subscribe(e => resizedEvents.push(e));

        // 1. Bottom-right 2D corner handle resizes BOTH colSpan (6->9) and fluid heightPx (48px steps -> 384px) simultaneously
        const cornerHandle = firstCard.querySelector('.card-grid-resize-handle-corner') as HTMLElement;
        expect(cornerHandle).not.toBeNull();
        expect(cornerHandle.getAttribute('aria-valuetext')).toBe('1/2 · Auto');
        expect(firstCard.style.gridRow).toBe('auto');

        cornerHandle.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 7, clientX: 600, clientY: 144, button: 0 }));
        fixture.detectChanges();
        cornerHandle.dispatchEvent(createPointerEvent('pointermove', { pointerId: 7, clientX: 900, clientY: 384, button: 0 }));
        fixture.detectChanges();

        // Live resize ghost shows human-readable width + px dimensions
        const ghostBadge = firstCard.querySelector('.card-grid-resize-ghost-badge') as HTMLElement;
        expect(ghostBadge).not.toBeNull();
        expect(ghostBadge.textContent?.trim()).toBe('3/4 · 384px');
        expect(firstCard.getAttribute('data-col-span')).toBe('9');
        expect(firstCard.getAttribute('data-height-px')).toBe('384');
        expect(firstCard.classList.contains('card-grid-item--explicit-height')).toBe(true);

        // Commit on pointerup
        cornerHandle.dispatchEvent(createPointerEvent('pointerup', { pointerId: 7, clientX: 900, clientY: 384, button: 0 }));
        await settle();
        fixture.detectChanges();

        expect(resizedEvents).toEqual([{ placementId: 'card-a', colSpan: 9, rowSpan: 6, heightPx: 384 }]);
        const persistedRaw = userStore.GetSetting('Dashboard_CardGrid_Overrides/dash-2d-resize');
        expect(persistedRaw).toBeDefined();
        const persisted = JSON.parse(persistedRaw!);
        expect(persisted.placements['card-a']).toMatchObject({ colSpan: 9, rowSpan: 6, heightPx: 384 });

        // 2. Keyboard ArrowDown steps height by +48px (384 -> 432) on bottom height handle
        const refreshedFirstCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="card-a"]') as HTMLElement;
        const bottomHandle = refreshedFirstCard.querySelector('.card-grid-resize-handle-bottom') as HTMLElement;
        expect(bottomHandle.getAttribute('aria-valuenow')).toBe('384');
        expect(bottomHandle.getAttribute('aria-valuetext')).toBe('3/4 · 384px');

        bottomHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        await settle();
        fixture.detectChanges();
        expect(resizedEvents[resizedEvents.length - 1]).toEqual({ placementId: 'card-a', colSpan: 9, rowSpan: 7, heightPx: 432 });

        // 2b. Double-clicking bottom handle resets height cleanly back to Auto (heightPx: null)
        const cardBeforeReset = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="card-a"]') as HTMLElement;
        const bottomBeforeReset = cardBeforeReset.querySelector('.card-grid-resize-handle-bottom') as HTMLElement;
        bottomBeforeReset.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await settle();
        fixture.detectChanges();
        expect(resizedEvents[resizedEvents.length - 1]).toEqual({ placementId: 'card-a', colSpan: 9, rowSpan: 1, heightPx: null });
        const cardAfterReset = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="card-a"]') as HTMLElement;
        expect(cardAfterReset.getAttribute('data-height-px')).toBeNull();
        expect(cardAfterReset.classList.contains('card-grid-item--explicit-height')).toBe(false);

        // 3. Escape cancels an in-flight pointer resize without emitting
        const cardAfter = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="card-a"]') as HTMLElement;
        mockElementRect(cardAfter, { left: 0, top: 0, width: 900, height: 384 });
        const bottomAfter = cardAfter.querySelector('.card-grid-resize-handle-bottom') as HTMLElement;
        const countBeforeCancel = resizedEvents.length;
        bottomAfter.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 9, clientX: 400, clientY: 384, button: 0 }));
        bottomAfter.dispatchEvent(createPointerEvent('pointermove', { pointerId: 9, clientX: 400, clientY: 480, button: 0 }));
        fixture.detectChanges();
        expect(viewer.ResizingPlacementId).toBe('card-a');

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(viewer.ResizingPlacementId).toBeNull();
        expect(resizedEvents.length).toBe(countBeforeCancel);
    });

    it('reorders cards via CSS order single blueprint slot (zero duplicate landing-zone), honors 5px threshold, Escape/blur/window-pointerup cleanup, edge auto-scroll, and catalog drop preview', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const dashboard = createDashboardEntity(
            'dash-dnd-ghost',
            'DnD Canvas',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'c1', title: 'Alpha', icon: 'fa-solid fa-star', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                            { placementId: 'c2', title: 'Beta', icon: 'fa-solid fa-bolt', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 2, order: 2 },
                            { placementId: 'c3', title: 'Gamma', icon: 'fa-solid fa-chart-bar', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 12, rowSpan: 1, order: 3 },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: true,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        const viewer = fixture.componentInstance;
        const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        const card1 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="c1"]') as HTMLElement;
        const card2 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="c2"]') as HTMLElement;
        const card3 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="c3"]') as HTMLElement;

        mockElementRect(container, { left: 0, top: 0, width: 1200, height: 600 });
        mockElementRect(card1, { left: 0, top: 0, width: 580, height: 140 });
        mockElementRect(card2, { left: 600, top: 0, width: 580, height: 296 });
        mockElementRect(card3, { left: 0, top: 320, width: 1180, height: 140 });

        const reorderedEvents: { placementId: string; targetIndex: number; orderedIds: string[] }[] = [];
        viewer.CardGridPlacementReordered.subscribe(e => reorderedEvents.push(e));
        const announcer = TestBed.inject(MJAnnouncerService);
        const announceSpy = vi.spyOn(announcer, 'AnnounceLatest');

        const dragBar2 = card2.querySelector('.card-grid-customize-bar') as HTMLElement;

        // 1. 5px activation threshold: simple click or micro-movement (<5px) does NOT start drag or show ghost
        dragBar2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 2, clientX: 650, clientY: 20, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 2, clientX: 652, clientY: 22, button: 0 }));
        fixture.detectChanges();
        expect(viewer.DraggingPlacementId).toBeNull();
        expect(fixture.nativeElement.querySelector('.card-grid-drag-ghost')).toBeNull();
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 2, clientX: 652, clientY: 22, button: 0 }));
        fixture.detectChanges();
        expect(reorderedEvents).toEqual([]);

        // 2. Dragging Beta over Alpha's left half -> activates ghost + SINGLE blueprint slot via CSS order (ZERO extra .card-grid-landing-zone!)
        dragBar2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 3, clientX: 650, clientY: 20, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 3, clientX: 100, clientY: 60, button: 0 }));
        fixture.detectChanges();

        expect(card2.classList.contains('card-grid-item--dragging')).toBe(true);
        const ghost = fixture.nativeElement.querySelector('.card-grid-drag-ghost[data-drag-ghost]') as HTMLElement;
        expect(ghost).not.toBeNull();
        expect(ghost.textContent).toContain('Beta');
        expect(ghost.textContent).toContain('1/2 · Auto');
        expect(ghost.style.transform).toContain('translate3d(100px, 60px, 0)');

        // ZERO duplicate phantom .card-grid-landing-zone siblings during card-to-card reorder
        expect(fixture.nativeElement.querySelectorAll('.card-grid-landing-zone').length).toBe(0);
        // Single blueprint overlay inside the dragged card's own moving cell
        const blueprint = card2.querySelector('.card-grid-drop-blueprint[data-drop-blueprint]') as HTMLElement;
        expect(blueprint).not.toBeNull();
        expect(blueprint.textContent).toContain('Drop here');
        expect(blueprint.textContent).toContain('1/2 · Auto');
        // Live CSS `order` moved Beta to visual slot 0, Alpha to slot 1, Gamma to slot 2
        expect(viewer.PreviewOrderedIds).toEqual(['c2', 'c1', 'c3']);
        expect(card2.style.order).toBe('0');
        expect(card1.style.order).toBe('1');
        expect(card3.style.order).toBe('2');

        // Also test moving Beta below Full-width Gamma -> moves cleanly to visual slot 2 with startNewRow preview
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 3, clientX: 400, clientY: 430, button: 0 }));
        fixture.detectChanges();
        expect(viewer.PreviewOrderedIds).toEqual(['c1', 'c3', 'c2']);
        expect(card2.style.order).toBe('2');
        expect(card2.getAttribute('data-start-new-row')).toBe('true');
        expect(card2.style.gridColumn).toBe('1 / span 6');

        // 3. Escape cancels drag cleanly without committing reorder
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();

        expect(viewer.DraggingPlacementId).toBeNull();
        expect(viewer.PreviewOrderedIds).toBeNull();
        expect(fixture.nativeElement.querySelector('.card-grid-drag-ghost')).toBeNull();
        expect(reorderedEvents).toEqual([]);

        // 4. Window blur terminates active drag so ghost can NEVER stick
        dragBar2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 4, clientX: 650, clientY: 20, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 4, clientX: 100, clientY: 60, button: 0 }));
        fixture.detectChanges();
        expect(viewer.DraggingPlacementId).toBe('c2');
        window.dispatchEvent(new Event('blur'));
        fixture.detectChanges();
        expect(viewer.DraggingPlacementId).toBeNull();
        expect(fixture.nativeElement.querySelector('.card-grid-drag-ghost')).toBeNull();
        expect(reorderedEvents).toEqual([]);

        // 5. Window-level pointerup commits reorder ['c2', 'c1', 'c3'] cleanly (even when pointerup fires on window, never double-commits)
        dragBar2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 5, clientX: 650, clientY: 20, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 5, clientX: 100, clientY: 60, button: 0 }));
        fixture.detectChanges();
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 5, clientX: 100, clientY: 60, button: 0 }));
        fixture.detectChanges();

        expect(reorderedEvents).toEqual([{
            placementId: 'c2',
            targetIndex: 0,
            orderedIds: ['c2', 'c1', 'c3'],
        }]);
        expect(announceSpy).toHaveBeenCalledWith('card-grid-reorder', 'Moved Beta to position 1 of 3');
        // The spy shows the call; the live region shows what a screen reader is given.
        await announceSpy.mock.results[announceSpy.mock.results.length - 1]?.value;
        expect(document.body.querySelector('.cdk-live-announcer-element')?.textContent).toBe('Moved Beta to position 1 of 3');
        expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['c2', 'c1', 'c3']);
        expect(fixture.nativeElement.querySelector('.card-grid-drag-ghost')).toBeNull();
        // Sync mocked hit-test geometry with the newly committed ['c2', 'c1', 'c3'] DOM layout
        mockElementRect(card2, { left: 0, top: 0, width: 580, height: 296 });
        mockElementRect(card1, { left: 600, top: 0, width: 580, height: 140 });

        // 6. Window-level resize pointerup + buttons===0 safety net guarantee resize NEVER sticks
        const resizedEvents: CardGridPlacementResizedEvent[] = [];
        viewer.CardGridPlacementResized.subscribe(e => resizedEvents.push(e));
        const rightHandle1 = card1.querySelector('.card-grid-resize-handle') as HTMLElement;
        rightHandle1.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 11, clientX: 580, clientY: 70, button: 0, buttons: 1 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 11, clientX: 800, clientY: 70, button: 0, buttons: 1 }));
        fixture.detectChanges();
        expect(viewer.ResizingPlacementId).toBe('c1');
        // Release on window (not the handle element) -> commits once!
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 11, clientX: 800, clientY: 70, button: 0, buttons: 0 }));
        fixture.detectChanges();
        expect(viewer.ResizingPlacementId).toBeNull();
        expect(resizedEvents).toEqual([{ placementId: 'c1', colSpan: 8, rowSpan: 1 }]);

        // Mouse button released outside window (pointermove arrives with buttons: 0) -> immediately finalizes resize!
        rightHandle1.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 12, clientX: 580, clientY: 70, button: 0, buttons: 1 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 12, clientX: 1180, clientY: 70, button: 0, buttons: 1 }));
        fixture.detectChanges();
        expect(viewer.ResizingPlacementId).toBe('c1');
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 12, clientX: 1180, clientY: 70, button: 0, buttons: 0 }));
        fixture.detectChanges();
        expect(viewer.ResizingPlacementId).toBeNull();
        expect(resizedEvents.length).toBe(2);
        expect(resizedEvents[1]).toEqual({ placementId: 'c1', colSpan: 12, rowSpan: 1 });

        // 7. Smooth edge auto-scroll when dragging near bottom edge of scrollable container
        Object.defineProperty(container, 'scrollHeight', { value: 1600, configurable: true });
        Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
        container.style.overflowY = 'auto';
        container.scrollTop = 0;
        dragBar2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 13, clientX: 650, clientY: 20, button: 0, buttons: 1 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 13, clientX: 400, clientY: 580, button: 0, buttons: 1 }));
        expect(container.scrollTop).toBeGreaterThan(0);
        window.dispatchEvent(new Event('blur'));
        fixture.detectChanges();

        // 8. Catalog-to-Canvas external dragover STILL renders live .card-grid-landing-zone at pointer's grid slot and drop emits exact targetIndex
        const droppedEvents: { widgetId: string; targetIndex: number }[] = [];
        viewer.CardGridWidgetDropped.subscribe(e => droppedEvents.push(e));

        container.dispatchEvent(createDragEvent('dragover', {
            clientX: 100,
            clientY: 60,
            data: { 'application/x-mj-widget-id': 'widget-from-gallery' },
        }));
        fixture.detectChanges();

        const catalogLanding = fixture.nativeElement.querySelector('.card-grid-landing-zone[data-landing-zone]') as HTMLElement;
        expect(catalogLanding).not.toBeNull();
        expect(catalogLanding.getAttribute('data-target-index')).toBe('0');

        container.dispatchEvent(createDragEvent('drop', {
            clientX: 100,
            clientY: 60,
            data: { 'application/x-mj-widget-id': 'widget-from-gallery' },
        }));
        fixture.detectChanges();

        expect(droppedEvents).toEqual([{ widgetId: 'widget-from-gallery', targetIndex: 0 }]);
        expect(fixture.nativeElement.querySelector('.card-grid-landing-zone')).toBeNull();
    });

    it('renders layer origin pills and honors EditingLayerScope + CanToggleLock admin hooks', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const roleSales = '44444444-0000-4000-8000-000000000004';
        const userStore = createMemoryUserStore();
        const provider = CreateFakeProvider({ currentUser: { ID: 'admin-1' } });
        const dashboard = createDashboardEntity(
            'dash-layer-hooks',
            'Layered Admin Grid',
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
                    roleLayouts: [
                        {
                            roleId: roleSales,
                            priority: 10,
                            placements: [
                                { placementId: 'r-locked', title: 'Mandatory KPI', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 1, locked: true },
                                { placementId: 'r-open', title: 'Pipeline', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 2, locked: false },
                                { placementId: 'r-overridden', title: 'Targets', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 3, locked: false },
                            ],
                        },
                    ],
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: true,
                Provider: provider,
                UserRoleIds: [roleSales],
                UserSettingsStore: userStore,
                UserOverrides: {
                    placements: {
                        'r-overridden': { placementId: 'r-overridden', colSpan: 6 },
                    },
                    addedPlacements: [
                        { placementId: 'u-custom', title: 'My Notes', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 4 },
                    ],
                },
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        // User scope (default): origin pills show Locked / Role / Custom / Custom
        const originPills = Array.from(
            fixture.nativeElement.querySelectorAll('.card-grid-origin-pill') as NodeListOf<HTMLElement>,
        ).map(el => ({
            text: el.textContent?.trim(),
            origin: el.getAttribute('data-layer-origin'),
        }));
        expect(originPills).toEqual([
            { text: 'Locked', origin: 'role' },
            { text: 'Role', origin: 'role' },
            { text: 'Custom', origin: 'user-override' },
            { text: 'Custom', origin: 'user-added' },
        ]);

        // In user scope: locked card has NO resize handles, NO remove button, and CanToggleLock=false means NO lock toggles
        const lockedCardUser = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="r-locked"]') as HTMLElement;
        expect(lockedCardUser.querySelector('.card-grid-resize-handle')).toBeNull();
        expect(lockedCardUser.querySelector('.card-grid-remove-pill')).toBeNull();
        expect(fixture.nativeElement.querySelectorAll('[data-lock-toggle]').length).toBe(0);

        // Switch to Admin Role layer scope + CanToggleLock = true
        fixture.componentRef.setInput('EditingLayerScope', 'role');
        fixture.componentRef.setInput('CanToggleLock', true);
        fixture.detectChanges();

        // Admin CAN resize, remove, and toggle lock even on locked placement!
        const lockedCardAdmin = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="r-locked"]') as HTMLElement;
        expect(lockedCardAdmin.classList.contains('card-grid-item--customizing')).toBe(true);
        expect(lockedCardAdmin.querySelector('.card-grid-resize-handle')).not.toBeNull();
        expect(lockedCardAdmin.querySelector('.card-grid-remove-pill')).not.toBeNull();

        const lockEvents: CardGridPlacementLockToggledEvent[] = [];
        fixture.componentInstance.CardGridPlacementLockToggled.subscribe(e => lockEvents.push(e));

        const lockBtnOnLocked = lockedCardAdmin.querySelector('[data-lock-toggle]') as HTMLButtonElement;
        expect(lockBtnOnLocked).not.toBeNull();
        expect(lockBtnOnLocked.getAttribute('aria-pressed')).toBe('true');
        lockBtnOnLocked.click();

        const openCardAdmin = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="r-open"]') as HTMLElement;
        const lockBtnOnOpen = openCardAdmin.querySelector('[data-lock-toggle]') as HTMLButtonElement;
        expect(lockBtnOnOpen.getAttribute('aria-pressed')).toBe('false');
        lockBtnOnOpen.click();

        expect(lockEvents).toEqual([
            { PlacementId: 'r-locked', Locked: false },
            { PlacementId: 'r-open', Locked: true },
        ]);

        // Admin keyboard resize on locked card emits CardGridPlacementResized without touching personal UserSettingsStore
        const adminResizeEvents: CardGridPlacementResizedEvent[] = [];
        fixture.componentInstance.CardGridPlacementResized.subscribe(e => adminResizeEvents.push(e));
        const lockedResizeHandle = lockedCardAdmin.querySelector('.card-grid-resize-handle') as HTMLElement;
        lockedResizeHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        fixture.detectChanges();

        expect(adminResizeEvents).toEqual([{ placementId: 'r-locked', colSpan: 5, rowSpan: 1 }]);
        expect(userStore.SetSetting).not.toHaveBeenCalled();
    });

    it('splits side-by-side 1/2 cards onto dedicated rows above or below via invisible top/bottom row zones with zero visible banners', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const provider = CreateFakeProvider({ currentUser: { ID: 'user-row-split' } });
        const userStore = createMemoryUserStore();
        const dashboard = createDashboardEntity(
            'dash-row-bands',
            'Row Split Grid',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'half-left', title: 'Left Half', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                            { placementId: 'half-right', title: 'Right Half', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: true,
                Provider: provider,
                UserSettingsStore: userStore,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        const viewer = fixture.componentInstance;
        const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        const leftCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="half-left"]') as HTMLElement;
        const rightCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="half-right"]') as HTMLElement;

        mockElementRect(container, { left: 0, top: 60, width: 1200, height: 220 });
        mockElementRect(leftCard, { left: 0, top: 60, width: 580, height: 140 });
        mockElementRect(rightCard, { left: 600, top: 60, width: 580, height: 140 });

        // Never render visible edge drop banners before or during drag
        expect(fixture.nativeElement.querySelector('[data-edge-drop-zone]')).toBeNull();

        const reorderedEvents: CardGridPlacementReorderedEvent[] = [];
        viewer.CardGridPlacementReordered.subscribe(e => reorderedEvents.push(e));

        // 1. Drag top-left 1/2 card above row 1 (clientY < minTop = 60) -> splits onto its own row ABOVE right-hand neighbor with ZERO banners!
        const leftDragBar = leftCard.querySelector('.card-grid-customize-bar') as HTMLElement;
        leftDragBar.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 21, clientX: 200, clientY: 90, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 21, clientX: 200, clientY: 80, button: 0 }));
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-edge-drop-zone]')).toBeNull();

        // Move above row 1 (Pass 0: clientY < 60)
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 21, clientX: 200, clientY: 25, button: 0 }));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-edge-drop-zone]')).toBeNull();
        expect(leftCard.style.gridColumn).toBe('1 / span 6');
        expect(rightCard.style.gridColumn).toBe('1 / span 6');

        // Drop commits startNewRowOverrides even though orderedIds didn't change
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 21, clientX: 200, clientY: 25, button: 0 }));
        await settle();
        fixture.detectChanges();

        expect(reorderedEvents[0]).toEqual({
            placementId: 'half-left',
            targetIndex: 0,
            orderedIds: ['half-left', 'half-right'],
            startNewRowOverrides: { 'half-left': true, 'half-right': true },
        });
        expect(viewer.ResolvedCardGrid?.Placements[0].startNewRow).toBe(true);
        expect(viewer.ResolvedCardGrid?.Placements[1].startNewRow).toBe(true);

        // 2. Drag right card below last row (Pass 2: clientY > maxBottom = 200) after resetting to side-by-side -> splits onto new row below
        await viewer.ResetToDefault();
        await settle();
        fixture.detectChanges();

        const refreshedContainer = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        const refreshedLeft = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="half-left"]') as HTMLElement;
        const refreshedRight = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="half-right"]') as HTMLElement;
        mockElementRect(refreshedContainer, { left: 0, top: 60, width: 1200, height: 220 });
        mockElementRect(refreshedLeft, { left: 0, top: 60, width: 580, height: 140 });
        mockElementRect(refreshedRight, { left: 600, top: 60, width: 580, height: 140 });

        const rightDragBar = refreshedRight.querySelector('.card-grid-customize-bar') as HTMLElement;
        rightDragBar.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 22, clientX: 700, clientY: 90, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 22, clientX: 700, clientY: 100, button: 0 }));
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-edge-drop-zone]')).toBeNull();

        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 22, clientX: 700, clientY: 250, button: 0 }));
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-edge-drop-zone]')).toBeNull();
        expect(refreshedRight.style.gridColumn).toBe('1 / span 6');

        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 22, clientX: 700, clientY: 250, button: 0 }));
        await settle();
        fixture.detectChanges();

        expect(reorderedEvents[1]).toEqual({
            placementId: 'half-right',
            targetIndex: 1,
            orderedIds: ['half-left', 'half-right'],
            startNewRowOverrides: { 'half-right': true },
        });
        expect(viewer.ResolvedCardGrid?.Placements[1].startNewRow).toBe(true);
    });

    it('switches to touch-friendly single-column Move Up/Down controls on mobile viewports and blocks touch drag', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            const provider = CreateFakeProvider({ currentUser: { ID: 'user-mobile-1' } });
            const userStore = createMemoryUserStore();
            const dashboard = createDashboardEntity(
                'dash-mobile-1',
                'Mobile Card Grid',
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                { placementId: 'm1', title: 'Top Card', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                                { placementId: 'm2', title: 'Middle Card', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                                { placementId: 'm3', title: 'Bottom Card', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 12, rowSpan: 1, order: 3 },
                            ],
                        },
                    },
                }),
            );

            const fixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    Provider: provider,
                    UserSettingsStore: userStore,
                    Dashboard: dashboard,
                },
            });

            await settle();
            fixture.detectChanges();

            const viewer = fixture.componentInstance;

            // 1. On desktop viewport, Move Up/Down controls are ALREADY rendered for keyboard users, while touch pointerdown must NOT initiate drag
            expect(viewer.IsMobileCardGrid).toBe(false);
            expect(fixture.nativeElement.querySelectorAll('[data-move-up]').length).toBe(3);
            expect(fixture.nativeElement.querySelectorAll('[data-move-down]').length).toBe(3);
            const desktopCard2 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="m2"]') as HTMLElement;
            desktopCard2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 40, clientX: 650, clientY: 80, button: 0, pointerType: 'touch' }));
            window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 40, clientX: 100, clientY: 80, button: 0, pointerType: 'touch' }));
            fixture.detectChanges();
            expect(viewer.DraggingPlacementId).toBeNull();
            expect(fixture.nativeElement.querySelector('.card-grid-drag-ghost')).toBeNull();

            // 2. Resize viewport to mobile (390px) -> activates mobile card grid mode
            Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
            window.dispatchEvent(new Event('resize'));
            fixture.detectChanges();

            expect(viewer.IsMobileCardGrid).toBe(true);
            const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
            expect(container.classList.contains('card-grid-container--mobile')).toBe(true);

            // Resize handles hidden on mobile; Move Up/Down buttons remain visible on every mutable card
            expect(fixture.nativeElement.querySelectorAll('.card-grid-resize-handle, .card-grid-resize-handle-bottom, .card-grid-resize-handle-corner').length).toBe(0);

            const moveUpBtns = Array.from(fixture.nativeElement.querySelectorAll('[data-move-up]') as NodeListOf<HTMLButtonElement>);
            const moveDownBtns = Array.from(fixture.nativeElement.querySelectorAll('[data-move-down]') as NodeListOf<HTMLButtonElement>);
            expect(moveUpBtns.length).toBe(3);
            expect(moveDownBtns.length).toBe(3);
            // First card Move Up disabled; last card Move Down disabled; middle card both enabled
            expect(moveUpBtns[0].disabled).toBe(true);
            expect(moveDownBtns[0].disabled).toBe(false);
            expect(moveUpBtns[1].disabled).toBe(false);
            expect(moveDownBtns[1].disabled).toBe(false);
            expect(moveUpBtns[2].disabled).toBe(false);
            expect(moveDownBtns[2].disabled).toBe(true);

            // Pointer drag is disabled on mobile even with mouse pointer
            const mobileCard1 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="m1"]') as HTMLElement;
            mobileCard1.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 41, clientX: 100, clientY: 60, button: 0, pointerType: 'mouse' }));
            window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 41, clientX: 100, clientY: 260, button: 0, pointerType: 'mouse' }));
            fixture.detectChanges();
            expect(viewer.DraggingPlacementId).toBeNull();
            expect(fixture.nativeElement.querySelector('.card-grid-drag-ghost')).toBeNull();

            // Clicking Move Down on first card reorders ['m2', 'm1', 'm3'] and emits CardGridPlacementReordered
            const reordered: CardGridPlacementReorderedEvent[] = [];
            viewer.CardGridPlacementReordered.subscribe(e => reordered.push(e));

            moveDownBtns[0].click();
            await settle();
            fixture.detectChanges();

            expect(reordered[0]).toEqual({
                placementId: 'm1',
                targetIndex: 1,
                orderedIds: ['m2', 'm1', 'm3'],
            });
            expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['m2', 'm1', 'm3']);

            // Clicking Move Up on the now-second card ('m1') restores ['m1', 'm2', 'm3']
            const refreshedMoveUp = Array.from(fixture.nativeElement.querySelectorAll('[data-move-up]') as NodeListOf<HTMLButtonElement>);
            refreshedMoveUp[1].click();
            await settle();
            fixture.detectChanges();

            expect(reordered[1]).toEqual({
                placementId: 'm1',
                targetIndex: 0,
                orderedIds: ['m1', 'm2', 'm3'],
            });
            expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['m1', 'm2', 'm3']);
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('shields card widget bodies with inert in edit mode (zero visual change) and allows grab-anywhere drag from the card body', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const dashboard = createDashboardEntity(
            'dash-shield-1',
            'Shield Grid',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 's1', title: 'First', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                            { placementId: 's2', title: 'Second', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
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

        // View mode: widget bodies are NOT inert
        const bodiesView = Array.from(fixture.nativeElement.querySelectorAll('.card-grid-item__body') as NodeListOf<HTMLElement>);
        expect(bodiesView.length).toBe(2);
        expect(bodiesView.every(b => !b.hasAttribute('inert'))).toBe(true);

        // Customize mode: widget bodies carry inert attribute (blocking clicks/focus/keyboard without altering visual appearance)
        fixture.componentRef.setInput('IsEditing', true);
        fixture.detectChanges();

        const bodiesEdit = Array.from(fixture.nativeElement.querySelectorAll('.card-grid-item__body') as NodeListOf<HTMLElement>);
        expect(bodiesEdit.every(b => b.hasAttribute('inert'))).toBe(true);

        // Grab-anywhere: starting pointerdown directly on the card element (outside customize-bar) initiates drag & reorders cleanly
        const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        const card1 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="s1"]') as HTMLElement;
        const card2 = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="s2"]') as HTMLElement;
        mockElementRect(container, { left: 0, top: 0, width: 1200, height: 220 });
        mockElementRect(card1, { left: 0, top: 0, width: 580, height: 140 });
        mockElementRect(card2, { left: 600, top: 0, width: 580, height: 140 });

        const reordered: CardGridPlacementReorderedEvent[] = [];
        fixture.componentInstance.CardGridPlacementReordered.subscribe(e => reordered.push(e));

        // Clicking remove button in customize-actions MUST NOT initiate drag
        const removeBtn = card2.querySelector('.card-grid-remove-pill') as HTMLButtonElement;
        removeBtn.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 30, clientX: 1150, clientY: 16, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 30, clientX: 100, clientY: 70, button: 0 }));
        fixture.detectChanges();
        expect(fixture.componentInstance.DraggingPlacementId).toBeNull();

        // Grabbing directly on card2 (away from buttons/handles) DOES initiate drag and reorder ['s2', 's1']
        card2.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 31, clientX: 800, clientY: 90, button: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 31, clientX: 100, clientY: 70, button: 0 }));
        fixture.detectChanges();
        expect(fixture.componentInstance.DraggingPlacementId).toBe('s2');
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 31, clientX: 100, clientY: 70, button: 0 }));
        fixture.detectChanges();
        expect(reordered).toEqual([{ placementId: 's2', targetIndex: 0, orderedIds: ['s2', 's1'] }]);
    });

    it('suppresses outer card-grid-item__header for selfHeaded cards in View mode while preserving it for standard cards, and hides floating bar on mobile when HideFloatingBarOnMobile is true', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const dashboard = createDashboardEntity(
            'dash-self-headed',
            'Self Headed Board',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'self-card', title: 'Pinned', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 1, frameless: false, selfHeaded: true },
                            { placementId: 'std-card', title: 'Standard KPI', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 8, rowSpan: 1, order: 2, frameless: false },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: false,
                HideFloatingBarOnMobile: true,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        const selfCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="self-card"]') as HTMLElement;
        const stdCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="std-card"]') as HTMLElement;
        expect(selfCard.getAttribute('data-self-headed')).toBe('true');
        expect(selfCard.querySelector('.card-grid-item__header')).toBeNull();
        expect(stdCard.querySelector('.card-grid-item__header')).not.toBeNull();

        // Desktop Customize mode shows floating bar; mobile Customize mode hides it when HideFloatingBarOnMobile is true
        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));
            fixture.componentRef.setInput('IsEditing', true);
            fixture.detectChanges();
            const barDesktop = fixture.nativeElement.querySelector('.card-grid-floating-bar') as HTMLElement | null;
            expect(barDesktop).not.toBeNull();
            expect(barDesktop?.classList.contains('card-grid-floating-bar--hide-mobile')).toBe(true);

            Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
            window.dispatchEvent(new Event('resize'));
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('.card-grid-floating-bar')).toBeNull();
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('previews live row rebalancing when dropping beside a full-width or 8-col card and persists colSpanOverrides on drop (reverting cleanly on Escape)', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const provider = CreateFakeProvider({ currentUser: { ID: 'user-rebalance' } });
        const userStore = createMemoryUserStore();
        const dashboard = createDashboardEntity(
            'dash-rebalance',
            'Rebalance Board',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'apps', title: 'My applications', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 8, rowSpan: 1, order: 1 },
                            { placementId: 'turnout', title: 'Turnout Summary', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: true,
                Provider: provider,
                UserSettingsStore: userStore,
                Dashboard: dashboard,
            },
        });

        await settle();
        fixture.detectChanges();

        const viewer = fixture.componentInstance;
        const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        const appsCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="apps"]') as HTMLElement;
        const turnoutCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="turnout"]') as HTMLElement;
        mockElementRect(container, { left: 0, top: 0, width: 1200, height: 800 });
        mockElementRect(appsCard, { left: 0, top: 0, width: 780, height: 550 });
        mockElementRect(turnoutCard, { left: 0, top: 566, width: 580, height: 180 });

        const reorderedEvents: CardGridPlacementReorderedEvent[] = [];
        viewer.CardGridPlacementReordered.subscribe(e => reorderedEvents.push(e));

        // Drag 6-col Turnout Summary into the empty right half near the top of tall 8-col My applications -> live auto-fit to 4 cols!
        turnoutCard.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 41, clientX: 200, clientY: 600, button: 0, buttons: 1 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 41, clientX: 980, clientY: 60, button: 0, buttons: 1 }));
        fixture.detectChanges();

        expect(viewer.PreviewColSpanOverrides).toEqual({ turnout: 4 });
        expect(turnoutCard.getAttribute('data-col-span')).toBe('4');

        // Pressing Escape reverts live preview cleanly with zero emissions
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        fixture.detectChanges();
        expect(viewer.PreviewColSpanOverrides).toBeNull();
        expect(turnoutCard.getAttribute('data-col-span')).toBe('6');
        expect(reorderedEvents).toHaveLength(0);

        // Now drop into the empty right half -> commits colSpanOverrides: { turnout: 4 } and persists via UserInfoEngine!
        turnoutCard.dispatchEvent(createPointerEvent('pointerdown', { pointerId: 42, clientX: 200, clientY: 600, button: 0, buttons: 1 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 42, clientX: 980, clientY: 60, button: 0, buttons: 1 }));
        fixture.detectChanges();
        window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 42, clientX: 980, clientY: 60, button: 0, buttons: 0 }));
        await settle();
        fixture.detectChanges();

        expect(reorderedEvents).toEqual([{
            placementId: 'turnout',
            targetIndex: 1,
            orderedIds: ['apps', 'turnout'],
            colSpanOverrides: { turnout: 4 },
        }]);
        const persisted = JSON.parse(userStore.GetSetting('Dashboard_CardGrid_Overrides/dash-rebalance')!);
        expect(persisted.placements['turnout'].colSpan).toBe(4);
    });

    it('mounts all 5 part types (View, Query, Artifact, WebURL, Component) via PartType.DriverClass, exposes Configure + Properties buttons, and updates live bindings on Card Grid', async () => {
        const appliedInputsLog: Array<{ partKey: string; values: Record<string, unknown> }> = [];

        @Component({ standalone: true, selector: 'mj-stub-view-part', template: '<div class="stub-part" data-part-driver="View">View: {{ Panel?.config?.["entityName"] }}</div>' })
        class StubViewPart extends BaseDashboardPart {
            constructor(cdr: ChangeDetectorRef) { super(cdr); }
            public async loadContent(): Promise<void> {
                this.UpdateInputs([{ Name: 'Region', Type: 'string', IsRequired: false, HasOwnDefault: false, ServerSet: false }]);
            }
            public override ApplyInputs(resolution: PartInputResolution | null): void {
                appliedInputsLog.push({ partKey: 'View', values: { ...(resolution?.Values ?? {}) } });
            }
        }
        @Component({ standalone: true, selector: 'mj-stub-query-part', template: '<div class="stub-part" data-part-driver="Query">Query: {{ Panel?.config?.["queryId"] }}</div>' })
        class StubQueryPart extends BaseDashboardPart {
            constructor(cdr: ChangeDetectorRef) { super(cdr); }
            public async loadContent(): Promise<void> {
                this.UpdateInputs([{ Name: 'Region', Type: 'string', IsRequired: false, HasOwnDefault: false, ServerSet: false }]);
            }
            public override ApplyInputs(resolution: PartInputResolution | null): void {
                appliedInputsLog.push({ partKey: 'Query', values: { ...(resolution?.Values ?? {}) } });
            }
        }
        @Component({ standalone: true, selector: 'mj-stub-artifact-part', template: '<div class="stub-part" data-part-driver="Artifact">Artifact: {{ Panel?.config?.["artifactId"] }}</div>' })
        class StubArtifactPart extends BaseDashboardPart {
            constructor(cdr: ChangeDetectorRef) { super(cdr); }
            public async loadContent(): Promise<void> { /* test */ }
        }
        @Component({ standalone: true, selector: 'mj-stub-weburl-part', template: '<div class="stub-part" data-part-driver="WebURL">URL: {{ Panel?.config?.["url"] }}</div>' })
        class StubWebURLPart extends BaseDashboardPart {
            constructor(cdr: ChangeDetectorRef) { super(cdr); }
            public async loadContent(): Promise<void> { /* test */ }
        }

        const partTypes: MJDashboardPartTypeEntity[] = [
            { ID: 'pt-view', Name: 'View', DriverClass: 'TestViewDriver', Icon: 'fa-solid fa-table', SortOrder: 1 } as unknown as MJDashboardPartTypeEntity,
            { ID: 'pt-query', Name: 'Query', DriverClass: 'TestQueryDriver', Icon: 'fa-solid fa-database', SortOrder: 2 } as unknown as MJDashboardPartTypeEntity,
            { ID: 'pt-artifact', Name: 'Artifact', DriverClass: 'TestArtifactDriver', Icon: 'fa-solid fa-wand-magic-sparkles', SortOrder: 3 } as unknown as MJDashboardPartTypeEntity,
            { ID: 'pt-weburl', Name: 'WebURL', DriverClass: 'TestWebURLDriver', Icon: 'fa-solid fa-globe', SortOrder: 4 } as unknown as MJDashboardPartTypeEntity,
            { ID: 'pt-comp', Name: 'Component', DriverClass: 'ComponentPanelRenderer', Icon: 'fa-solid fa-cube', SortOrder: 5 } as unknown as MJDashboardPartTypeEntity,
        ];

        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue(partTypes);

        const { MJGlobal } = await import('@memberjunction/global');
        const factory = MJGlobal.Instance.ClassFactory;
        const origGetReg = factory.GetRegistration.bind(factory);
        const stubMap: Record<string, unknown> = {
            TestViewDriver: { SubClass: StubViewPart },
            TestQueryDriver: { SubClass: StubQueryPart },
            TestArtifactDriver: { SubClass: StubArtifactPart },
            TestWebURLDriver: { SubClass: StubWebURLPart },
            ComponentPanelRenderer: { SubClass: ComponentPartComponent },
        };
        const getRegSpy = vi.spyOn(factory, 'GetRegistration').mockImplementation((baseClass, key) => {
            if (baseClass === BaseDashboardPart && key && key in stubMap) {
                return stubMap[key] as ReturnType<typeof factory.GetRegistration>;
            }
            return origGetReg(baseClass, key);
        });

        try {
            const dashboard = createDashboardEntity(
                'dash-unified-5-parts',
                'Unified 5-Part Card Grid',
                JSON.stringify({
                    layout: null,
                    layoutMode: 'card-grid',
                    Properties: [{ Name: 'Region', Type: 'string', Default: { Value: 'EMEA' } }],
                    Wires: [],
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                { placementId: 'p-view', title: 'Accounts', widgetRef: { partTypeName: 'View' }, colSpan: 6, rowSpan: 1, order: 1, config: { type: 'View', entityName: 'Accounts', inputMappings: [{ Input: 'Region', Property: 'Region' }] } },
                                { placementId: 'p-query', title: 'Pipeline', widgetRef: { partTypeName: 'Query' }, colSpan: 6, rowSpan: 1, order: 2, config: { type: 'Query', queryId: 'q-42', inputMappings: [{ Input: 'Region', Property: 'Region' }] } },
                                { placementId: 'p-artifact', title: 'Brief', widgetRef: { partTypeName: 'Artifact' }, colSpan: 4, rowSpan: 1, order: 3, config: { type: 'Artifact', artifactId: 'a-7' } },
                                { placementId: 'p-weburl', title: 'Docs', widgetRef: { partTypeName: 'WebURL' }, colSpan: 4, rowSpan: 1, order: 4, config: { type: 'WebURL', url: 'https://example.com' } },
                                { placementId: 'p-comp', title: 'Compiled KPI', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 5, locked: true },
                            ],
                        },
                    },
                }),
            );

            const fixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget, StubViewPart, StubQueryPart, StubArtifactPart, StubWebURLPart],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    ShowCardGridFloatingBar: true,
                    ShowCardGridPropertiesButton: true,
                    Dashboard: dashboard,
                },
            });

            await settle();
            fixture.detectChanges();

            const viewer = fixture.componentInstance;

            // 1. All 5 part types mounted inside their Card Grid slots
            expect(fixture.nativeElement.querySelector('[data-part-driver="View"]')?.textContent).toContain('View: Accounts');
            expect(fixture.nativeElement.querySelector('[data-part-driver="Query"]')?.textContent).toContain('Query: q-42');
            expect(fixture.nativeElement.querySelector('[data-part-driver="Artifact"]')?.textContent).toContain('Artifact: a-7');
            expect(fixture.nativeElement.querySelector('[data-part-driver="WebURL"]')?.textContent).toContain('URL: https://example.com');
            expect(fixture.nativeElement.querySelector('.compiled-card-stub')?.textContent).toContain('Compiled Card');

            // 2. GetAllPanels() and GetPanel() work across all 5 Card Grid placements
            const allPanels = viewer.GetAllPanels();
            expect(allPanels.map(p => p.id)).toEqual(['p-view', 'p-query', 'p-artifact', 'p-weburl', 'p-comp']);
            expect(viewer.GetPanel('p-query')?.config['queryId']).toBe('q-42');

            // 3. Configure (fa-sliders) button appears on unlocked placements (hidden on locked in user scope) and emits configure-part-requested
            const interactions: PanelInteractionEvent[] = [];
            viewer.PanelInteraction.subscribe(e => interactions.push(e));
            const viewConfigBtn = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="p-view"] .card-grid-configure-pill[data-configure-part="true"]') as HTMLButtonElement | null;
            expect(viewConfigBtn).not.toBeNull();
            expect(fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="p-comp"] .card-grid-configure-pill')).toBeNull();
            viewConfigBtn?.click();
            expect(interactions).toEqual([{ panelId: 'p-view', interactionType: 'custom', payload: { action: 'configure-part-requested' } }]);

            // 4. Floating bar Properties button emits CardGridPropertiesRequested
            let propertiesRequested = 0;
            viewer.CardGridPropertiesRequested.subscribe(() => { propertiesRequested++; });
            const floatingPropsBtn = fixture.nativeElement.querySelector('[data-floating-properties="true"]') as HTMLButtonElement | null;
            expect(floatingPropsBtn).not.toBeNull();
            floatingPropsBtn?.click();
            expect(propertiesRequested).toBe(1);

            // 5. SetPropertiesAndWires updates live Card Grid property bindings without reload
            appliedInputsLog.length = 0;
            await viewer.SetPropertiesAndWires([{ Name: 'Region', Type: 'string', Default: { Value: 'APAC' } }], []);
            expect(viewer.GetDashboardProperties()).toEqual([{ Name: 'Region', Type: 'string', Default: { Value: 'APAC' } }]);
            expect(appliedInputsLog).toContainEqual({ partKey: 'View', values: { Region: 'APAC' } });
            expect(appliedInputsLog).toContainEqual({ partKey: 'Query', values: { Region: 'APAC' } });
        } finally {
            getRegSpy.mockRestore();
        }
    });

    it('applies standard vs full LayoutWidth classes and updates instantaneously without remounting widgets', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const dashboard = createDashboardEntity(
            'dash-width-1',
            'Width Toggle Grid',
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
                    gapPx: 16,
                    globalLayout: {
                        layoutWidth: 'standard',
                        placements: [
                            { placementId: 'w1', title: 'Summary', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 12, rowSpan: 1, order: 1 },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
            declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
            inputs: {
                ShowToolbar: false,
                ShowBreadcrumb: false,
                IsEditing: true,
                Dashboard: dashboard,
                UserOverrides: { placements: {} },
            },
        });

        await settle();
        fixture.detectChanges();

        const container = fixture.nativeElement.querySelector('.card-grid-container') as HTMLElement;
        expect(container.classList.contains('card-grid-container--standard')).toBe(true);
        expect(container.classList.contains('card-grid-container--full')).toBe(false);
        expect(container.getAttribute('data-layout-width')).toBe('standard');

        // Toggle to Full Width via UserOverrides -> updates immediately
        fixture.componentRef.setInput('UserOverrides', { placements: {}, layoutWidth: 'full' });
        fixture.detectChanges();

        expect(container.classList.contains('card-grid-container--full')).toBe(true);
        expect(container.classList.contains('card-grid-container--standard')).toBe(false);
        expect(container.getAttribute('data-layout-width')).toBe('full');

        // Toggle back to Standard -> reverts immediately
        fixture.componentRef.setInput('UserOverrides', { placements: {} });
        fixture.detectChanges();

        expect(container.classList.contains('card-grid-container--standard')).toBe(true);
        expect(container.getAttribute('data-layout-width')).toBe('standard');
    });

    it('renders desktop Move Up/Down buttons only when editing mutable placements and enforces lock gating', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));

            const dashboard = createDashboardEntity(
                'dash-desktop-move-gating',
                'Desktop Move Gating',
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                { placementId: 'p-locked', title: 'Pinned KPI', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 1, locked: true },
                                { placementId: 'p-open', title: 'Pipeline', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 2 },
                                { placementId: 'p-untitled', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 3 },
                            ],
                        },
                    },
                }),
            );

            const fixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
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

            const viewer = fixture.componentInstance;
            expect(viewer.IsMobileCardGrid).toBe(false);

            // View mode: zero move buttons
            expect(fixture.nativeElement.querySelectorAll('.card-grid-move-pill').length).toBe(0);

            // Customize mode in user scope: unlocked cards show Move buttons, locked card does NOT
            fixture.componentRef.setInput('IsEditing', true);
            fixture.detectChanges();

            const lockedCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="p-locked"]') as HTMLElement;
            const openCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="p-open"]') as HTMLElement;
            const untitledCard = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="p-untitled"]') as HTMLElement;

            expect(lockedCard.querySelectorAll('.card-grid-move-pill').length).toBe(0);
            expect(openCard.querySelectorAll('.card-grid-move-pill').length).toBe(2);
            expect(untitledCard.querySelectorAll('.card-grid-move-pill').length).toBe(2);

            const openUp = openCard.querySelector('[data-move-up]') as HTMLButtonElement;
            const openDown = openCard.querySelector('[data-move-down]') as HTMLButtonElement;
            expect(openUp.getAttribute('aria-label')).toBe('Move Pipeline up');
            expect(openDown.getAttribute('aria-label')).toBe('Move Pipeline down');

            const untitledUp = untitledCard.querySelector('[data-move-up]') as HTMLButtonElement;
            expect(untitledUp.getAttribute('aria-label')).toBe('Move CardGridCompiledWidget up');

            // Admin global layer scope: locked card becomes mutable and shows Move buttons
            fixture.componentRef.setInput('EditingLayerScope', 'global');
            fixture.detectChanges();

            expect(lockedCard.querySelectorAll('.card-grid-move-pill').length).toBe(2);
            expect((lockedCard.querySelector('[data-move-up]') as HTMLButtonElement).disabled).toBe(true);
            expect((lockedCard.querySelector('[data-move-down]') as HTMLButtonElement).disabled).toBe(false);
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('reorders desktop cards in DOM order, announces position via live region, disables boundary buttons, and preserves/shifts focus', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));

            const provider = CreateFakeProvider({ currentUser: { ID: 'user-kbd-reorder' } });
            const userStore = createMemoryUserStore();
            const dashboard = createDashboardEntity(
                'dash-kbd-reorder',
                'Keyboard Reorder Grid',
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                { placementId: 'k1', title: 'Alpha', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                                { placementId: 'k2', title: 'Beta', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                                { placementId: 'k3', title: 'Gamma', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 12, rowSpan: 1, order: 3 },
                            ],
                        },
                    },
                }),
            );

            const fixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    Provider: provider,
                    UserSettingsStore: userStore,
                    Dashboard: dashboard,
                },
            });

            await settle();
            fixture.detectChanges();

            const viewer = fixture.componentInstance;
            expect(viewer.IsMobileCardGrid).toBe(false);

            // Local private live-region markup was replaced by the shared MJAnnouncerService.
            expect(fixture.nativeElement.querySelectorAll('[data-card-grid-live-region="true"]').length).toBe(0);
            const announcer = TestBed.inject(MJAnnouncerService);
            const announceSpy = vi.spyOn(announcer, 'AnnounceLatest');
            const flushLastAnnouncement = async (): Promise<void> => {
                const lastResult = announceSpy.mock.results[announceSpy.mock.results.length - 1];
                if (lastResult?.type === 'return') {
                    await (lastResult.value as Promise<void>);
                }
            };
            const cdkLiveRegion = (): HTMLElement | null =>
                document.body.querySelector<HTMLElement>('.cdk-live-announcer-element');

            const domOrder = (): string[] =>
                Array.from(fixture.nativeElement.querySelectorAll('.card-grid-item') as NodeListOf<HTMLElement>)
                    .map(el => el.getAttribute('data-placement-id') ?? '');
            const cssOrder = (): string[] =>
                Array.from(fixture.nativeElement.querySelectorAll('.card-grid-item') as NodeListOf<HTMLElement>)
                    .map(el => el.style.order);
            const cardBtn = (id: string, dir: 'up' | 'down'): HTMLButtonElement =>
                fixture.nativeElement.querySelector(
                    `.card-grid-item[data-placement-id="${id}"] [data-move-${dir}]`,
                ) as HTMLButtonElement;

            // End-position disabled states at initial load
            expect(cardBtn('k1', 'up').disabled).toBe(true);
            expect(cardBtn('k1', 'down').disabled).toBe(false);
            expect(cardBtn('k2', 'up').disabled).toBe(false);
            expect(cardBtn('k2', 'down').disabled).toBe(false);
            expect(cardBtn('k3', 'up').disabled).toBe(false);
            expect(cardBtn('k3', 'down').disabled).toBe(true);

            // 1. Move Alpha down from 1 -> 2: DOM order & CSS order match; focus stays on Alpha's Move Down button
            cardBtn('k1', 'down').focus();
            expect(document.activeElement).toBe(cardBtn('k1', 'down'));
            cardBtn('k1', 'down').click();
            await settle();
            fixture.detectChanges();

            expect(viewer.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['k2', 'k1', 'k3']);
            expect(domOrder()).toEqual(['k2', 'k1', 'k3']);
            expect(cssOrder()).toEqual(['0', '1', '2']);
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 2 of 3');
            await flushLastAnnouncement();
            const liveRegion = cdkLiveRegion();
            expect(liveRegion).not.toBeNull();
            expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
            expect(liveRegion?.getAttribute('aria-atomic')).toBe('true');
            expect(liveRegion?.classList.contains('cdk-visually-hidden')).toBe(true);
            expect(liveRegion?.textContent).toBe('Moved Alpha to position 2 of 3');
            expect(document.activeElement).toBe(cardBtn('k1', 'down'));
            expect(cardBtn('k1', 'up').disabled).toBe(false);
            expect(cardBtn('k1', 'down').disabled).toBe(false);

            // 2. Move Alpha down from 2 -> 3 (last position): Move Down becomes disabled, focus shifts to Move Up
            cardBtn('k1', 'down').click();
            await settle();
            fixture.detectChanges();

            expect(domOrder()).toEqual(['k2', 'k3', 'k1']);
            expect(cssOrder()).toEqual(['0', '1', '2']);
            expect(cardBtn('k1', 'down').disabled).toBe(true);
            expect(cardBtn('k1', 'up').disabled).toBe(false);
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 3 of 3');
            await flushLastAnnouncement();
            expect(cdkLiveRegion()?.textContent).toBe('Moved Alpha to position 3 of 3');
            expect(document.activeElement).toBe(cardBtn('k1', 'up'));
            expect(document.activeElement).not.toBe(document.body);

            // 3. Move Alpha up from 3 -> 2: focus remains on Alpha's Move Up button
            cardBtn('k1', 'up').click();
            await settle();
            fixture.detectChanges();

            expect(domOrder()).toEqual(['k2', 'k1', 'k3']);
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 2 of 3');
            await flushLastAnnouncement();
            expect(cdkLiveRegion()?.textContent).toBe('Moved Alpha to position 2 of 3');
            expect(document.activeElement).toBe(cardBtn('k1', 'up'));

            // 4. Move Alpha up from 2 -> 1 (first position): Move Up becomes disabled, focus shifts to Move Down
            cardBtn('k1', 'up').click();
            await settle();
            fixture.detectChanges();

            expect(domOrder()).toEqual(['k1', 'k2', 'k3']);
            expect(cardBtn('k1', 'up').disabled).toBe(true);
            expect(cardBtn('k1', 'down').disabled).toBe(false);
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 1 of 3');
            await flushLastAnnouncement();
            expect(cdkLiveRegion()?.textContent).toBe('Moved Alpha to position 1 of 3');
            expect(document.activeElement).toBe(cardBtn('k1', 'down'));

            // 5. An identical consecutive message is announced again, as the same text without an NBSP suffix
            cardBtn('k1', 'down').click(); // ['k2', 'k1', 'k3']
            await settle();
            fixture.detectChanges();
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 2 of 3');
            await flushLastAnnouncement();
            expect(cdkLiveRegion()?.textContent).toBe('Moved Alpha to position 2 of 3');

            const reannounced: string[] = [];
            const observer = new MutationObserver(() => {
                const text = cdkLiveRegion()?.textContent;
                if (text) {
                    reannounced.push(text);
                }
            });
            observer.observe(liveRegion as HTMLElement, { childList: true, characterData: true, subtree: true });
            onTestFinished(() => observer.disconnect());

            await viewer.ResetToDefault();
            await settle();
            fixture.detectChanges();
            cardBtn('k1', 'down').click();
            await settle();
            fixture.detectChanges();
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 2 of 3');
            await flushLastAnnouncement();
            expect(reannounced).toEqual(['Moved Alpha to position 2 of 3']);

            // And again for a third
            await viewer.ResetToDefault();
            await settle();
            fixture.detectChanges();
            cardBtn('k1', 'down').click();
            await settle();
            fixture.detectChanges();
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Alpha to position 2 of 3');
            await flushLastAnnouncement();
            expect(reannounced).toEqual(Array(2).fill('Moved Alpha to position 2 of 3'));
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('updates DOM order without UserSettingsStore and moves unlocked cards before locked top cards', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));

            const standaloneDash = createDashboardEntity(
                'dash-standalone-locked',
                'Standalone Reorder',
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                { placementId: 'a-locked', title: 'Locked Top', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1, locked: true },
                                { placementId: 'z-unlocked', title: 'Movable Card', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2, locked: false },
                            ],
                        },
                    },
                }),
            );

            const standaloneFixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    Dashboard: standaloneDash,
                },
            });

            await settle();
            standaloneFixture.detectChanges();

            const announcer = TestBed.inject(MJAnnouncerService);
            const announceSpy = vi.spyOn(announcer, 'AnnounceLatest');

            const zUpBtn = standaloneFixture.nativeElement.querySelector(
                '.card-grid-item[data-placement-id="z-unlocked"] [data-move-up]',
            ) as HTMLButtonElement;
            zUpBtn.focus();
            zUpBtn.click();
            standaloneFixture.detectChanges();

            const standaloneDomOrder = Array.from(
                standaloneFixture.nativeElement.querySelectorAll('.card-grid-item') as NodeListOf<HTMLElement>,
            ).map(el => el.getAttribute('data-placement-id'));
            expect(standaloneDomOrder).toEqual(['z-unlocked', 'a-locked']);
            expect(standaloneFixture.componentInstance.ResolvedCardGrid?.Placements.map(p => p.placementId)).toEqual(['z-unlocked', 'a-locked']);
            expect(standaloneFixture.nativeElement.querySelector('[data-card-grid-live-region="true"]')).toBeNull();
            expect(announceSpy).toHaveBeenLastCalledWith('card-grid-reorder', 'Moved Movable Card to position 1 of 2');
            const lastResult = announceSpy.mock.results[announceSpy.mock.results.length - 1];
            if (lastResult?.type === 'return') {
                await (lastResult.value as Promise<void>);
            }
            const cdkLive = document.body.querySelector<HTMLElement>('.cdk-live-announcer-element');
            expect(cdkLive?.textContent).toBe('Moved Movable Card to position 1 of 2');
            // Reached first position -> Move Up disabled, focus shifted to Move Down
            const zDownAfter = standaloneFixture.nativeElement.querySelector(
                '.card-grid-item[data-placement-id="z-unlocked"] [data-move-down]',
            ) as HTMLButtonElement;
            expect(document.activeElement).toBe(zDownAfter);
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('restores move-button focus after parent-controlled UserOverrides reorder updates DOM', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));

            const controlledDash = createDashboardEntity(
                'dash-controlled-reorder',
                'Controlled Reorder',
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                { placementId: 'u1', title: 'First', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 1 },
                                { placementId: 'u2', title: 'Second', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 6, rowSpan: 1, order: 2 },
                            ],
                        },
                    },
                }),
            );

            const controlledFixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    UserOverrides: { placements: {} },
                    Dashboard: controlledDash,
                },
            });

            await settle();
            controlledFixture.detectChanges();

            controlledFixture.componentInstance.CardGridPlacementReordered.subscribe(evt => {
                const nextPlacements: Record<string, { placementId: string; order: number }> = {};
                evt.orderedIds.forEach((id, i) => {
                    nextPlacements[id] = { placementId: id, order: i + 1 };
                });
                controlledFixture.componentRef.setInput('UserOverrides', { placements: nextPlacements });
            });

            const u1Down = controlledFixture.nativeElement.querySelector(
                '.card-grid-item[data-placement-id="u1"] [data-move-down]',
            ) as HTMLButtonElement;
            u1Down.focus();
            u1Down.click();
            await settle();
            controlledFixture.detectChanges();

            const controlledDomOrder = Array.from(
                controlledFixture.nativeElement.querySelectorAll('.card-grid-item') as NodeListOf<HTMLElement>,
            ).map(el => el.getAttribute('data-placement-id'));
            expect(controlledDomOrder).toEqual(['u2', 'u1']);
            // Reached last position -> Move Down disabled, focus shifted to Move Up on u1
            const u1UpAfter = controlledFixture.nativeElement.querySelector(
                '.card-grid-item[data-placement-id="u1"] [data-move-up]',
            ) as HTMLButtonElement;
            expect(document.activeElement).toBe(u1UpAfter);
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('keeps move-button focus when the host rebuilds the Dashboard entity on every reorder (Home pattern)', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));

            const uiConfig = JSON.stringify({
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            { placementId: 'h1', title: 'First', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 1 },
                            { placementId: 'h2', title: 'Second', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 2 },
                            { placementId: 'h3', title: 'Third', widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' }, colSpan: 4, rowSpan: 1, order: 3 },
                        ],
                    },
                },
            });
            const buildHomeLikeDashboard = (): MJDashboardEntity =>
                createDashboardEntity('dash-home-like-reorder', 'Home Like Reorder', uiConfig);

            const homeFixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    UserOverrides: { placements: {} },
                    Dashboard: buildHomeLikeDashboard(),
                },
            });

            await settle();
            homeFixture.detectChanges();

            // Core Home binds [Dashboard] before [UserOverrides] and hands the viewer a freshly built
            // virtual dashboard entity (same ID, new object) on every reorder.
            homeFixture.componentInstance.CardGridPlacementReordered.subscribe(evt => {
                const nextPlacements: Record<string, { placementId: string; order: number }> = {};
                evt.orderedIds.forEach((id, i) => {
                    nextPlacements[id] = { placementId: id, order: i + 1 };
                });
                homeFixture.componentRef.setInput('Dashboard', buildHomeLikeDashboard());
                homeFixture.componentRef.setInput('UserOverrides', { placements: nextPlacements });
            });

            // Move UP: Angular detaches the lower card of an adjacent swap, so the pressed button leaves
            // the DOM and focus is only kept if the viewer restores it.
            const h3Up = homeFixture.nativeElement.querySelector(
                '.card-grid-item[data-placement-id="h3"] [data-move-up]',
            ) as HTMLButtonElement;
            h3Up.focus();
            h3Up.click();
            await settle();
            homeFixture.detectChanges();

            const homeDomOrder = Array.from(
                homeFixture.nativeElement.querySelectorAll('.card-grid-item') as NodeListOf<HTMLElement>,
            ).map(el => el.getAttribute('data-placement-id'));
            expect(homeDomOrder).toEqual(['h1', 'h3', 'h2']);
            const h3UpAfter = homeFixture.nativeElement.querySelector(
                '.card-grid-item[data-placement-id="h3"] [data-move-up]',
            ) as HTMLButtonElement;
            expect(document.activeElement).toBe(h3UpAfter);
            expect(document.activeElement).not.toBe(document.body);
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('announces the same resolved placement title across all card-row controls and resize handles', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const originalInnerWidth = window.innerWidth;
        try {
            Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
            window.dispatchEvent(new Event('resize'));

            const dashboard = createDashboardEntity(
                'dash-aria-label-consistency',
                'Aria Label Consistency',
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
                        gapPx: 16,
                        globalLayout: {
                            placements: [
                                {
                                    placementId: 'p-titled',
                                    title: 'Revenue',
                                    widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' },
                                    colSpan: 4,
                                    rowSpan: 1,
                                    order: 1,
                                },
                                {
                                    placementId: 'uuid-untitled-open',
                                    widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' },
                                    colSpan: 4,
                                    rowSpan: 1,
                                    order: 2,
                                },
                                {
                                    placementId: 'uuid-untitled-locked',
                                    title: '   ',
                                    widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' },
                                    colSpan: 4,
                                    rowSpan: 1,
                                    order: 3,
                                    locked: true,
                                },
                            ],
                        },
                    },
                }),
            );

            const fixture = RenderComponentFixture(DashboardViewerComponent, {
                imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
                declarations: [DashboardViewerComponent, DashboardBreadcrumbComponent, ComponentPartComponent],
                inputs: {
                    ShowToolbar: false,
                    ShowBreadcrumb: false,
                    IsEditing: true,
                    EditingLayerScope: 'global',
                    CanToggleLock: true,
                    Dashboard: dashboard,
                },
            });

            await settle();
            fixture.detectChanges();

            const assertCardControlLabels = (
                placementId: string,
                expectedName: string,
                expectedLockVerb: 'Lock' | 'Unlock',
            ): void => {
                const card = fixture.nativeElement.querySelector(
                    `.card-grid-item[data-placement-id="${placementId}"]`,
                ) as HTMLElement;
                expect(card).not.toBeNull();

                expect((card.querySelector('[data-move-up]') as HTMLElement).getAttribute('aria-label')).toBe(`Move ${expectedName} up`);
                expect((card.querySelector('[data-move-down]') as HTMLElement).getAttribute('aria-label')).toBe(`Move ${expectedName} down`);
                expect((card.querySelector('[data-lock-toggle]') as HTMLElement).getAttribute('aria-label')).toBe(`${expectedLockVerb} ${expectedName}`);
                expect((card.querySelector('[data-configure-part]') as HTMLElement).getAttribute('aria-label')).toBe(`Configure ${expectedName}`);
                expect((card.querySelector('.card-grid-remove-pill') as HTMLElement).getAttribute('aria-label')).toBe(`Remove ${expectedName}`);
                expect((card.querySelector('[data-resize-handle="right"]') as HTMLElement).getAttribute('aria-label')).toBe(`Resize ${expectedName} width`);
                expect((card.querySelector('[data-resize-handle="bottom"]') as HTMLElement).getAttribute('aria-label')).toBe(`Resize ${expectedName} height`);
                expect((card.querySelector('[data-resize-handle="corner"]') as HTMLElement).getAttribute('aria-label')).toBe(`Resize ${expectedName} width and height`);
            };

            assertCardControlLabels('p-titled', 'Revenue', 'Lock');
            assertCardControlLabels('uuid-untitled-open', 'CardGridCompiledWidget', 'Lock');
            assertCardControlLabels('uuid-untitled-locked', 'CardGridCompiledWidget', 'Unlock');
        } finally {
            Object.defineProperty(window, 'innerWidth', { value: originalInnerWidth, configurable: true });
            window.dispatchEvent(new Event('resize'));
        }
    });

    it('does not invoke pointermove or keydown handlers while viewing a dashboard idle', async () => {
        vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(DashboardEngine.Instance, 'DashboardPartTypes', 'get').mockReturnValue([]);

        const dashboard = createDashboardEntity(
            'dash-idle-perf',
            'Idle Perf Board',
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
                    gapPx: 16,
                    globalLayout: {
                        placements: [
                            {
                                placementId: 'p-1',
                                widgetRef: { compiledWidgetClassName: 'CardGridCompiledWidget' },
                                title: 'Widget One',
                                colSpan: 6,
                                rowSpan: 1,
                                order: 1,
                            },
                        ],
                    },
                },
            }),
        );

        const fixture = RenderComponentFixture(DashboardViewerComponent, {
            imports: [MJEmptyStateComponent, StubLoadingComponent, CardGridCompiledWidget],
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

        const viewer = fixture.componentInstance;
        const windowMoveSpy = vi.spyOn(viewer, 'OnWindowPointerMove');
        const cardMoveSpy = vi.spyOn(viewer, 'OnCardDragPointerMove');
        const keydownSpy = vi.spyOn(viewer, 'OnDocumentKeydown');

        const card = fixture.nativeElement.querySelector('.card-grid-item[data-placement-id="p-1"]') as HTMLElement;
        expect(card).not.toBeNull();

        card.dispatchEvent(createPointerEvent('pointermove', { pointerId: 1, clientX: 120, clientY: 80, buttons: 0 }));
        window.dispatchEvent(createPointerEvent('pointermove', { pointerId: 1, clientX: 130, clientY: 90, buttons: 0 }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));

        expect(windowMoveSpy).not.toHaveBeenCalled();
        expect(cardMoveSpy).not.toHaveBeenCalled();
        expect(keydownSpy).not.toHaveBeenCalled();
    });
});
