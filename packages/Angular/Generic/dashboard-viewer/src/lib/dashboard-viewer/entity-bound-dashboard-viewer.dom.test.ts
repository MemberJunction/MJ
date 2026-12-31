// @vitest-environment jsdom
import { Component, ViewChild, ViewContainerRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { CompositeKey, EntityInfo, KeyValuePair, type IMetadataProvider, type IRunViewProvider } from '@memberjunction/core';
import { MJDashboardEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseGridDashboardDetailDriver,
    GRID_DASHBOARD_DETAIL_DRIVER_KEY,
    MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
    MJ_GRID_DASHBOARD_DETAIL_RENDERER,
} from '@memberjunction/ng-data-viewer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardViewerModule } from '../dashboard-viewer.module';
import { DashboardViewerComponent } from '../dashboard-viewer/dashboard-viewer.component';
import { InterpolateSafeExtraFilter } from '../parts/view-part.component';
import { DashboardEngine } from '@memberjunction/core-entities';
import { AngularGridDashboardDetailDriver, LoadAngularGridDashboardDetailDriver } from '../detail-bridge/angular-grid-dashboard-detail.driver';
import { DashboardPropertiesDialogComponent, type DashboardPropertiesDialogResult } from '../dialogs/properties-dialog/dashboard-properties-dialog.component';

@Component({
    standalone: true,
    template: '<ng-container #slot></ng-container>',
})
class HostStubComponent {
    @ViewChild('slot', { read: ViewContainerRef, static: true }) public Slot!: ViewContainerRef;
}

function makeAgentEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'ent-agents',
        Name: 'MJ: AI Agents',
        DisplayName: 'AI Agents',
        Icon: 'fa-solid fa-robot',
        Fields: [
            { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, DefaultInView: false },
            { Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, IsNameField: true, DefaultInView: true },
            { Name: 'Status', Type: 'nvarchar', IsPrimaryKey: false, DefaultInView: true },
        ],
    });
}

function makeProvider(entities: EntityInfo[], rows: Record<string, unknown>[] = []): IMetadataProvider {
    return {
        Entities: entities,
        EntityByName: (name: string) => entities.find(e => e.Name.toLowerCase() === name.toLowerCase()),
        CurrentUser: { ID: 'USER-1', Name: 'Admin', Email: 'admin@example.com' },
        RunView: vi.fn(async () => ({ Success: true, Results: rows })),
        RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: rows }))),
        GetEntityObject: vi.fn(async () => ({
            Load: vi.fn(async () => true),
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'AI Agent 360',
            Type: 'Config',
            UIConfigDetails: JSON.stringify({
                BoundEntityName: 'MJ: AI Agents',
                layout: null,
                layoutMode: 'card-grid',
                settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
                Properties: [{ Name: 'ID', Type: 'uuid', IsRequired: true }],
                cardGrid: { columns: 12, gapPx: 16, globalLayout: { columns: 12, gapPx: 16, placements: [] } },
            }),
        })),
    } as unknown as IMetadataProvider;
}

function makeBoundDashboardEntity(boundEntityName: string): MJDashboardEntity {
    return {
        ID: '11111111-1111-4111-8111-111111111111',
        Name: 'AI Agent 360',
        Type: 'Config',
        CategoryID: null,
        UIConfigDetails: JSON.stringify({
            BoundEntityName: boundEntityName,
            layout: null,
            layoutMode: 'card-grid',
            settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
            Properties: [{ Name: 'ID', Type: 'uuid', IsRequired: true }],
            cardGrid: { columns: 12, gapPx: 16, globalLayout: { columns: 12, gapPx: 16, placements: [] } },
        }),
    } as unknown as MJDashboardEntity;
}

describe('Entity-Bound Dashboard Viewer — Record Picker, Host Binding & CompactEmbedded', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
    });

    it('shows the generic Entity Record Picker and friendly empty state when opened directly without BoundRecordKey, then binds when a record is picked', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity], [
            { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Sage Assistant', Status: 'Active' },
            { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'Skip Analyst', Status: 'Active' },
        ]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        const fixture = TestBed.createComponent(DashboardViewerComponent);
        const viewer = fixture.componentInstance;
        const keyChanges: Array<string | null> = [];
        viewer.BoundRecordKeyChange.subscribe(k => keyChanges.push(k));

        viewer.Provider = provider;
        viewer.Dashboard = makeBoundDashboardEntity('MJ: AI Agents');
        fixture.detectChanges();
        await Promise.resolve();
        await Promise.resolve();
        fixture.detectChanges();

        expect(viewer.IsEntityBound).toBe(true);
        expect(viewer.ShowBoundRecordPicker).toBe(true);
        expect(viewer.ShowAwaitingBoundRecordState).toBe(true);
        expect(fixture.nativeElement.querySelector('[data-testid="bound-record-picker-bar"]')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="bound-record-empty-state"]')).not.toBeNull();

        // Focus picker input to load options via RunView
        viewer.OnBoundPickerFocus();
        await new Promise(r => setTimeout(r, 15));
        await fixture.whenStable();
        fixture.detectChanges();

        expect(viewer.PickerOptions).toHaveLength(2);
        const firstOptBtn = fixture.nativeElement.querySelector('[data-testid="bound-record-option-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]') as HTMLButtonElement | null;
        expect(firstOptBtn).not.toBeNull();
        firstOptBtn!.click();
        await Promise.resolve();
        fixture.detectChanges();

        expect(viewer.ShowAwaitingBoundRecordState).toBe(false);
        expect(viewer.PickedBoundRecordLabel).toBe('Sage Assistant');
        expect(keyChanges).toEqual(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
        expect(fixture.nativeElement.querySelector('[data-testid="bound-record-empty-state"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="bound-record-picker-pill"]')?.textContent).toContain('Sage Assistant');
    });

    it.each([true, false])('sorts the Entity Record Picker by name and asks for it only when the user may read the name (%s)', async (readable) => {
        const agentEntity = makeAgentEntity();
        vi.spyOn(agentEntity, 'IsFieldReadableByUser').mockImplementation((field) => readable || field !== 'Name');
        const provider = makeProvider([agentEntity], [{ ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Status: 'Active' }]);
        const runView = vi.spyOn(provider as IMetadataProvider & IRunViewProvider, 'RunView');
        await TestBed.configureTestingModule({ imports: [DashboardViewerModule] }).compileComponents();
        const fixture = TestBed.createComponent(DashboardViewerComponent);
        const viewer = fixture.componentInstance;
        viewer.Provider = provider;
        viewer.Dashboard = makeBoundDashboardEntity('MJ: AI Agents');
        fixture.detectChanges();
        await fixture.whenStable();

        viewer.OnBoundPickerFocus();
        await vi.waitFor(() => expect(viewer.PickerOptions).toHaveLength(1));

        const params = runView.mock.calls.at(-1)![0];
        expect([params.OrderBy, params.Fields?.includes('Name')]).toEqual(readable ? ['Name ASC', true] : [undefined, false]);
    });

    it('hides the Entity Record Picker and renders immediately with CompactEmbedded chrome when BoundRecordKey is supplied by host', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        const fixture = TestBed.createComponent(DashboardViewerComponent);
        const viewer = fixture.componentInstance;
        viewer.Provider = provider;
        viewer.CompactEmbedded = true;
        const ck = new CompositeKey();
        ck.KeyValuePairs = [new KeyValuePair('ID', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc')];
        viewer.BoundRecordKey = ck;
        viewer.BoundRecord = { ID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', Name: 'Embedded Agent', Status: 'Active' };
        viewer.Dashboard = makeBoundDashboardEntity('MJ: AI Agents');

        fixture.detectChanges();
        await Promise.resolve();
        await Promise.resolve();
        fixture.detectChanges();

        expect(viewer.ShowBoundRecordPicker).toBe(false);
        expect(viewer.ShowAwaitingBoundRecordState).toBe(false);
        expect(fixture.nativeElement.querySelector('[data-testid="bound-record-picker-bar"]')).toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="bound-record-empty-state"]')).toBeNull();
        const rootEl = fixture.nativeElement.querySelector('.dashboard-viewer') as HTMLElement | null;
        expect(rootEl?.classList.contains('dashboard-viewer--compact-embedded')).toBe(true);
        expect(rootEl?.classList.contains('dashboard-viewer--card-grid')).toBe(true);
    });

    it('exposes Bound Entity selector & 1-click Add PK Property in DashboardPropertiesDialogComponent', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        const fixture = TestBed.createComponent(DashboardPropertiesDialogComponent);
        const dialog = fixture.componentInstance;
        const saved: DashboardPropertiesDialogResult[] = [];
        dialog.Saved.subscribe(r => saved.push(r));

        dialog.Provider = provider;
        dialog.Properties = [];
        dialog.Wires = [];
        dialog.Panels = [];
        dialog.BoundEntityName = null;
        dialog.Visible = true;
        fixture.detectChanges();
        await Promise.resolve();
        await Promise.resolve();
        fixture.detectChanges();

        dialog.OnBoundEntityChange('MJ: AI Agents');
        await new Promise(r => setTimeout(r, 0));
        await fixture.whenStable();
        fixture.detectChanges();
        expect(dialog.CanAddBoundEntityPrimaryKeyProperties).toBe(true);

        dialog.AddBoundEntityPrimaryKeyProperties();
        await new Promise(r => setTimeout(r, 0));
        await fixture.whenStable();
        fixture.detectChanges();
        expect(dialog.EditProperties).toHaveLength(1);
        expect(dialog.EditProperties[0].Name).toBe('ID');
        expect(dialog.EditProperties[0].Type).toBe('uuid');
        expect(dialog.EditProperties[0].IsRequired).toBe(true);

        dialog.Apply();
        expect(saved).toHaveLength(1);
        expect(saved[0].BoundEntityName).toBe('MJ: AI Agents');
    });

    it('registers AngularGridDashboardDetailDriver via both Angular DI tokens and ClassFactory and mounts CompactEmbedded viewer', async () => {
        LoadAngularGridDashboardDetailDriver();
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule, HostStubComponent],
        }).compileComponents();

        const renderer = TestBed.inject(MJ_GRID_DASHBOARD_DETAIL_RENDERER);
        const catalog = TestBed.inject(MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER);
        expect(renderer).toBeInstanceOf(AngularGridDashboardDetailDriver);
        expect(catalog).toBe(renderer);

        const cfReg = MJGlobal.Instance.ClassFactory.GetRegistration(
            BaseGridDashboardDetailDriver,
            GRID_DASHBOARD_DETAIL_DRIVER_KEY,
        );
        expect(cfReg).not.toBeNull();

        const boundDash = makeBoundDashboardEntity('MJ: AI Agents');
        const allowedEngine = {
            Config: vi.fn(async () => {}),
            IsPermissionConstrained: false,
            Dashboards: [boundDash],
            GetAccessibleDashboards: vi.fn(() => [boundDash]),
            CanUserReadDashboard: vi.fn(() => true),
        };
        vi.spyOn(DashboardEngine, 'GetProviderInstance').mockReturnValue(allowedEngine as unknown as DashboardEngine);

        const hostFixture = TestBed.createComponent(HostStubComponent);
        hostFixture.detectChanges();
        const handle = await renderer.MountDashboard(hostFixture.componentInstance.Slot, {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            BoundEntityName: 'MJ: AI Agents',
            BoundRecordKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            BoundRecord: { ID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', Name: 'Nine' },
            Provider: provider,
            VisitedDashboardIds: ['11111111-1111-4111-8111-111111111111'],
            NestingDepth: 1,
        });
        hostFixture.detectChanges();
        await Promise.resolve();
        expect(handle).toBeDefined();
        expect(hostFixture.nativeElement.querySelector('mj-dashboard-viewer')).not.toBeNull();
        expect(hostFixture.nativeElement.querySelector('[data-testid="dashboard-detail-permission-denied"]')).toBeNull();

        // Round 3 M-1: BoundRecord @record.* values MUST be preserved on mount and on UpdateBoundRecord
        const mountedDbg = hostFixture.debugElement.query(By.directive(DashboardViewerComponent));
        expect(mountedDbg).not.toBeNull();
        const mountedViewer = mountedDbg.componentInstance as DashboardViewerComponent;
        if (!mountedViewer.Dashboard) {
            mountedViewer.Dashboard = boundDash;
            hostFixture.detectChanges();
        }
        const valsInitial = (mountedViewer as unknown as { computeEffectiveHostPropertyValues(): Record<string, unknown> }).computeEffectiveHostPropertyValues();
        expect(valsInitial['ID']).toBe('dddddddd-dddd-4ddd-8ddd-dddddddddddd');
        expect(valsInitial['@record.Name']).toBe('Nine');

        handle.UpdateBoundRecord('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', { ID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', Name: 'Ten' });
        hostFixture.detectChanges();
        const valsUpdated = (mountedViewer as unknown as { computeEffectiveHostPropertyValues(): Record<string, unknown> }).computeEffectiveHostPropertyValues();
        expect(valsUpdated['ID']).toBe('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
        expect(valsUpdated['@record.Name']).toBe('Ten');

        // Also verify reversed binding order (BoundRecord set BEFORE BoundRecordKey) preserves @record.*
        const reversedFixture = TestBed.createComponent(DashboardViewerComponent);
        const reversedViewer = reversedFixture.componentInstance;
        reversedViewer.Provider = provider;
        reversedViewer.BoundRecord = { ID: 'ffffffff-ffff-4fff-8fff-ffffffffffff', Name: 'Eleven' };
        reversedViewer.BoundRecordKey = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        reversedViewer.Dashboard = boundDash;
        reversedFixture.detectChanges();
        const valsReversed = (reversedViewer as unknown as { computeEffectiveHostPropertyValues(): Record<string, unknown> }).computeEffectiveHostPropertyValues();
        expect(valsReversed['@record.Name']).toBe('Eleven');

        // Round 3 Low-1: changing BoundEntityName via SetPropertiesAndWires clears host BoundRecordKey and emits null once
        const clearedEvents: Array<string | null> = [];
        reversedViewer.BoundRecordKeyChange.subscribe(v => clearedEvents.push(v));
        await reversedViewer.SetPropertiesAndWires([{ Name: 'ID', Type: 'uuid', IsRequired: true }], [], 'MJ: Users');
        expect(reversedViewer.BoundRecordKey).toBeNull();
        expect(reversedViewer.BoundRecord).toBeNull();
        expect(clearedEvents).toEqual([null]);

        handle.Destroy();
    });
});

describe('Opus security & lifecycle regression tests (C1, H2, H3, H4, M1, M2)', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('C1: InterpolateSafeExtraFilter blocks SQL injection, preserves emails and @@ vars, and formats complete typed literals', () => {
        const props = [
            { Name: 'ID', Type: 'uuid' as const },
            { Name: 'MinTotal', Type: 'number' as const },
            { Name: 'Active', Type: 'boolean' as const },
            { Name: 'Region', Type: 'string' as const },
            { Name: 'Since', Type: 'date' as const },
        ];
        const validUuid = '11111111-1111-4111-8111-111111111111';

        // Injection payload on uuid fails closed
        expect(InterpolateSafeExtraFilter('AgentID = @ID', props, { ID: '1) OR (1=1' }).Ok).toBe(false);
        expect(InterpolateSafeExtraFilter('AgentID = @ID', props, { ID: "' OR '1'='1" }).Ok).toBe(false);

        // Undeclared property fails closed
        expect(InterpolateSafeExtraFilter('AgentID = @UndeclaredProp', props, { UndeclaredProp: validUuid }).Ok).toBe(false);

        // Missing value fails closed (never leaves raw @ID)
        expect(InterpolateSafeExtraFilter('AgentID = @ID', props, { ID: null }).Ok).toBe(false);

        // Valid typed literals + preserved email literal + preserved @@ROWCOUNT
        const ok = InterpolateSafeExtraFilter(
            "AgentID = @ID AND Total >= @MinTotal AND IsActive = @Active AND Region = @Region AND CreatedAt >= @Since AND Email <> 'alice@example.com' AND @@ROWCOUNT >= 0",
            props,
            { ID: validUuid, MinTotal: 42.5, Active: true, Region: "O'Brien", Since: '2026-01-15' },
        );
        expect(ok).toEqual({
            Ok: true,
            Filter: `AgentID = '${validUuid}' AND Total >= 42.5 AND IsActive = 1 AND Region = 'O''Brien' AND CreatedAt >= '2026-01-15' AND Email <> 'alice@example.com' AND @@ROWCOUNT >= 0`,
        });
    });

    it('H2: AngularGridDashboardDetailDriver enforces DashboardEngine permissions for catalog and MountDashboard', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);
        const deniedEngine = {
            Config: vi.fn(async () => {}),
            IsPermissionConstrained: true,
            Dashboards: [],
            GetAccessibleDashboards: vi.fn(() => []),
            CanUserReadDashboard: vi.fn(() => false),
        };
        vi.spyOn(DashboardEngine, 'GetProviderInstance').mockReturnValue(deniedEngine as unknown as DashboardEngine);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule, HostStubComponent],
        }).compileComponents();

        const driver = TestBed.inject(MJ_GRID_DASHBOARD_DETAIL_RENDERER) as AngularGridDashboardDetailDriver;
        const catalog = await driver.ListDashboardsForEntity(agentEntity, provider);
        expect(catalog.DirectMatches).toEqual([]);
        expect(catalog.ForeignKeyMatches).toEqual([]);

        const hostFixture = TestBed.createComponent(HostStubComponent);
        hostFixture.detectChanges();
        const handle = await driver.MountDashboard(hostFixture.componentInstance.Slot, {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            BoundEntityName: 'MJ: AI Agents',
            BoundRecordKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            BoundRecord: null,
            Provider: provider,
            VisitedDashboardIds: [],
            NestingDepth: 1,
        });
        hostFixture.detectChanges();
        expect(hostFixture.nativeElement.querySelector('[data-testid="dashboard-detail-permission-denied"]')).not.toBeNull();
        handle.Destroy();
    });

    it('H4: DashboardPropertiesDialogComponent hides Bound Entity when AllowBoundEntityEdit is false and preserves BoundEntityName across Card Grid & Golden Layout edits', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        const fixture = TestBed.createComponent(DashboardPropertiesDialogComponent);
        const dialog = fixture.componentInstance;
        const saved: DashboardPropertiesDialogResult[] = [];
        dialog.Saved.subscribe(r => saved.push(r));
        dialog.Provider = provider;
        dialog.BoundEntityName = 'MJ: AI Agents';
        dialog.AllowBoundEntityEdit = false;
        dialog.Visible = true;
        fixture.detectChanges();
        await Promise.resolve();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="dpd-bound-entity-section"]')).toBeNull();
        dialog.Apply();
        expect(saved).toHaveLength(1);
        expect(saved[0].BoundEntityName).toBeUndefined();
    });

    it('M1 & M2: keeps navigable picker visible when BoundRecordKey arrives on full page, clears on host null, and preserves pick when SetPropertiesAndWires keeps same entity', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        const fixture = TestBed.createComponent(DashboardViewerComponent);
        const viewer = fixture.componentInstance;
        viewer.Provider = provider;
        viewer.CompactEmbedded = false;
        viewer.AllowRecordPicker = true;
        viewer.BoundRecordKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        viewer.Dashboard = makeBoundDashboardEntity('MJ: AI Agents');
        fixture.detectChanges();
        await Promise.resolve();
        fixture.detectChanges();

        // M1: Navigable full page keeps picker visible even with URL BoundRecordKey
        expect(viewer.ShowBoundRecordPicker).toBe(true);
        expect(viewer.ShowAwaitingBoundRecordState).toBe(false);

        // M2: SetPropertiesAndWires with same BoundEntityName does NOT drop the bound record
        await viewer.SetPropertiesAndWires([{ Name: 'ID', Type: 'uuid', IsRequired: true }], [], 'MJ: AI Agents');
        expect(viewer.GetBoundEntityName()).toBe('MJ: AI Agents');
        expect(viewer.ShowAwaitingBoundRecordState).toBe(false);

        // M1/M3: Host clearing BoundRecordKey (e.g. Back button) transitions cleanly back to awaiting state
        viewer.BoundRecordKey = null;
        fixture.detectChanges();
        expect(viewer.ShowAwaitingBoundRecordState).toBe(true);
    });

    it('M-2: MountDashboard fails closed when DashboardEngine is missing or has zero dashboards and denies read', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule, HostStubComponent],
        }).compileComponents();

        const driver = TestBed.inject(MJ_GRID_DASHBOARD_DETAIL_RENDERER) as AngularGridDashboardDetailDriver;

        // Branch 1: DashboardEngine.GetProviderInstance returns null
        const engineSpy = vi.spyOn(DashboardEngine, 'GetProviderInstance').mockReturnValue(null as unknown as DashboardEngine);
        const hostFixture1 = TestBed.createComponent(HostStubComponent);
        hostFixture1.detectChanges();
        const handle1 = await driver.MountDashboard(hostFixture1.componentInstance.Slot, {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            BoundEntityName: 'MJ: AI Agents',
            BoundRecordKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            BoundRecord: null,
            Provider: provider,
            VisitedDashboardIds: [],
            NestingDepth: 1,
        });
        hostFixture1.detectChanges();
        expect(hostFixture1.nativeElement.querySelector('[data-testid="dashboard-detail-permission-denied"]')).not.toBeNull();
        expect(hostFixture1.nativeElement.querySelector('mj-dashboard-viewer')).toBeNull();
        handle1.Destroy();

        // Branch 2: DashboardEngine has zero dashboards and CanUserReadDashboard returns false
        const emptyEngine = {
            Config: vi.fn(async () => {}),
            IsPermissionConstrained: false,
            Dashboards: [],
            GetAccessibleDashboards: vi.fn(() => []),
            CanUserReadDashboard: vi.fn(() => false),
        };
        engineSpy.mockReturnValue(emptyEngine as unknown as DashboardEngine);
        const hostFixture2 = TestBed.createComponent(HostStubComponent);
        hostFixture2.detectChanges();
        const handle2 = await driver.MountDashboard(hostFixture2.componentInstance.Slot, {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            BoundEntityName: 'MJ: AI Agents',
            BoundRecordKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            BoundRecord: null,
            Provider: provider,
            VisitedDashboardIds: [],
            NestingDepth: 1,
        });
        hostFixture2.detectChanges();
        expect(emptyEngine.CanUserReadDashboard).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 'USER-1');
        expect(hostFixture2.nativeElement.querySelector('[data-testid="dashboard-detail-permission-denied"]')).not.toBeNull();
        expect(hostFixture2.nativeElement.querySelector('mj-dashboard-viewer')).toBeNull();
        handle2.Destroy();
    });

    it('H3/M-4: blocks outer BoundRecordKey on cross-entity OpenDashboard and forwards it on same-entity OpenDashboard', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);
        const otherDashboardId = '99999999-9999-4999-8999-999999999999';
        const sameEntityDashboardId = '88888888-8888-4888-8888-888888888888';
        const permEngine = {
            Config: vi.fn(async () => {}),
            IsPermissionConstrained: false,
            Dashboards: [
                {
                    ID: '11111111-1111-4111-8111-111111111111',
                    Name: 'AI Agent 360',
                    Type: 'Config',
                    UIConfigDetails: JSON.stringify({ BoundEntityName: 'MJ: AI Agents' }),
                },
                {
                    ID: otherDashboardId,
                    Name: 'User Activity 360',
                    Type: 'Config',
                    UIConfigDetails: JSON.stringify({ BoundEntityName: 'MJ: Users' }),
                },
                {
                    ID: sameEntityDashboardId,
                    Name: 'AI Agent Deep Dive',
                    Type: 'Config',
                    UIConfigDetails: JSON.stringify({ BoundEntityName: 'MJ: AI Agents' }),
                },
            ],
            GetAccessibleDashboards: vi.fn(() => []),
            CanUserReadDashboard: vi.fn(() => true),
        };
        vi.spyOn(DashboardEngine, 'GetProviderInstance').mockReturnValue(permEngine as unknown as DashboardEngine);

        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule, HostStubComponent],
        }).compileComponents();

        const driver = TestBed.inject(MJ_GRID_DASHBOARD_DETAIL_RENDERER) as AngularGridDashboardDetailDriver;
        const hostFixture = TestBed.createComponent(HostStubComponent);
        hostFixture.detectChanges();

        const openCalls: Array<{ id: string; entity: string; key: string }> = [];
        const handle = await driver.MountDashboard(hostFixture.componentInstance.Slot, {
            DashboardID: '11111111-1111-4111-8111-111111111111',
            BoundEntityName: 'MJ: AI Agents',
            BoundRecordKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            BoundRecord: null,
            Provider: provider,
            VisitedDashboardIds: [],
            NestingDepth: 1,
            OnOpenDashboard: (id, entity, key) => openCalls.push({ id, entity, key }),
        });

        const viewerDebug = hostFixture.debugElement.query(By.directive(DashboardViewerComponent));
        expect(viewerDebug).not.toBeNull();
        const mountedViewer = viewerDebug.componentInstance as DashboardViewerComponent;

        const sourcePanel = { id: 'p1', title: 'Test Panel', partTypeId: 'test', config: { type: 'test' } };

        // Cross-entity target MUST NOT receive outer BoundRecordKey
        mountedViewer.NavigationRequested.emit({
            panel: sourcePanel,
            request: { type: 'OpenDashboard', sourcePanelId: 'p1', dashboardId: otherDashboardId },
        });
        expect(openCalls).toEqual([{ id: otherDashboardId, entity: 'MJ: Users', key: '' }]);

        // Same-entity target DOES forward outer BoundRecordKey
        mountedViewer.NavigationRequested.emit({
            panel: sourcePanel,
            request: { type: 'OpenDashboard', sourcePanelId: 'p1', dashboardId: sameEntityDashboardId },
        });
        expect(openCalls).toEqual([
            { id: otherDashboardId, entity: 'MJ: Users', key: '' },
            { id: sameEntityDashboardId, entity: 'MJ: AI Agents', key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
        ]);

        handle.Destroy();
    });

    it('H-1 & Low-2/Low-3: switching records via picker overrides initial host key, preserves label on host echo, clears cleanly on Back, emits null once, and uses unique listbox IDs', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);
        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        const fixtureA = TestBed.createComponent(DashboardViewerComponent);
        const viewerA = fixtureA.componentInstance;
        const fixtureB = TestBed.createComponent(DashboardViewerComponent);
        const viewerB = fixtureB.componentInstance;
        // Low-3: distinct per-instance ARIA listbox IDs
        expect(viewerA.PickerListboxId).not.toBe(viewerB.PickerListboxId);

        const emitted: Array<string | null> = [];
        viewerA.BoundRecordKeyChange.subscribe(k => emitted.push(k));
        viewerA.Provider = provider;
        viewerA.CompactEmbedded = false;
        viewerA.AllowRecordPicker = true;
        viewerA.BoundRecordKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        viewerA.Dashboard = makeBoundDashboardEntity('MJ: AI Agents');
        fixtureA.detectChanges();
        await Promise.resolve();

        const keyB = new CompositeKey([{ FieldName: 'ID', Value: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }]);
        viewerA.SelectBoundRecordOption({
            Key: keyB,
            KeySegment: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            Label: 'Beta Agent',
            Subtitle: 'Active',
            RawRecord: { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'Beta Agent' },
        });
        fixtureA.detectChanges();

        // H-1: Property values immediately reflect B (NOT A!)
        const values = (viewerA as unknown as { computeEffectiveHostPropertyValues(): Record<string, unknown> }).computeEffectiveHostPropertyValues();
        expect(values['ID']).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
        expect(values['@record.Name']).toBe('Beta Agent');
        expect(emitted).toEqual(['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']);

        // Host echo of B is a no-op that preserves the resolved label and @record.* values
        viewerA.BoundRecordKey = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        expect(viewerA.PickedBoundRecordLabel).toBe('Beta Agent');

        // Low-2: ClearPickedBoundRecord emits null AT MOST ONCE
        viewerA.ClearPickedBoundRecord();
        expect(emitted).toEqual(['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', null]);
        expect(viewerA.ShowAwaitingBoundRecordState).toBe(true);
    });

    it('H4: preserves BoundEntityName through SetPropertiesAndWires and config serialization in BOTH Card Grid and Golden Layout modes', async () => {
        const agentEntity = makeAgentEntity();
        const provider = makeProvider([agentEntity]);
        await TestBed.configureTestingModule({
            imports: [DashboardViewerModule],
        }).compileComponents();

        // Card Grid mode save round-trip
        const cgFixture = TestBed.createComponent(DashboardViewerComponent);
        const cgViewer = cgFixture.componentInstance;
        cgViewer.Provider = provider;
        cgViewer.Dashboard = makeBoundDashboardEntity('MJ: AI Agents');
        cgFixture.detectChanges();
        await Promise.resolve();
        await cgViewer.SetPropertiesAndWires([{ Name: 'ID', Type: 'uuid', IsRequired: true }], [], 'MJ: Users');
        const cgConfig = cgViewer.getConfig();
        expect(cgConfig?.BoundEntityName).toBe('MJ: Users');
        expect(JSON.parse(JSON.stringify(cgConfig)).BoundEntityName).toBe('MJ: Users');

        // Golden Layout mode save round-trip
        const glFixture = TestBed.createComponent(DashboardViewerComponent);
        const glViewer = glFixture.componentInstance;
        glViewer.Provider = provider;
        glViewer.Dashboard = {
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'GL Record Dashboard',
            Type: 'Config',
            CategoryID: null,
            UIConfigDetails: JSON.stringify({
                BoundEntityName: 'MJ: Entities',
                layoutMode: 'golden-layout',
                layout: { root: { type: 'row', content: [] } },
                settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
            }),
        } as unknown as MJDashboardEntity;
        glFixture.detectChanges();
        await Promise.resolve();
        await glViewer.SetPropertiesAndWires([{ Name: 'ID', Type: 'uuid', IsRequired: true }], [], 'MJ: AI Agents');
        expect(glViewer.getConfig()?.BoundEntityName).toBe('MJ: AI Agents');
    });
});
