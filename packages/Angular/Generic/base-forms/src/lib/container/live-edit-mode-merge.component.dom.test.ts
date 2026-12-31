import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { BaseEntity, EntityInfo, RunView } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER, MJEventType, MJGlobal } from '@memberjunction/global';
import { MJRecordChangeEntity } from '@memberjunction/core-entities';
import { renderComponentFixture, query } from '@memberjunction/ng-test-utils';
import { type RestoreVersionEvent } from '@memberjunction/ng-record-changes';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MjRecordFormContainerComponent } from './record-form-container.component';
import { MjFormToolbarComponent } from '../toolbar/form-toolbar.component';
import {
    BaseFormToolbarAction,
    type FormToolbarActionLifecycleContext,
    MatchesToolbarActionEntityScope,
    RegisterFormToolbarAction,
} from '../toolbar/base-form-toolbar-action';
import { MjRecordLinksComponent } from '../links/record-links.component';
import { FormRecordRefreshCoordinator, type FormRemoteUpdateEvent } from '../form-record-refresh.coordinator';
import { type FormContext, type FormModeSwitch } from '../types/form-types';
import { type FormPanelSlot } from '../panel-slot/base-form-panel';
import { MJConfirmDialogComponent } from '@memberjunction/ng-ui-components';

@Component({ standalone: true, selector: 'mj-form-toolbar', template: '' })
class ToolbarStub {
    @Input() Provider: unknown;
    @Input() Record: unknown;
    @Input() EditMode = false;
    @Input() UserCanEdit = false;
    @Input() UserCanDelete = false;
    @Input() IsFavorite = false;
    @Input() FavoriteInitDone = false;
    @Input() IsDirty = false;
    @Input() DirtyFieldNames: unknown;
    @Input() ListCount = 0;
    @Input() TagCount = 0;
    @Input() LinksOpen = false;
    @Input() LinkCount = 0;
    @Input() CommentsOpen = false;
    @Input() CommentCount = 0;
    @Input() ConflictCount = 0;
    @Input() AttachmentCount = 0;
    @Input() AttachmentsAvailable = false;
    @Input() IsAttachmentsPanelOpen = false;
    @Input() VersionCount = 0;
    @Input() EntityInfo: unknown;
    @Input() Config: unknown;
    @Input() IsSaving = false;
    @Input() IsRefreshing = false;
    @Input() VisibleSectionCount = 0;
    @Input() TotalSectionCount = 0;
    @Input() ExpandedSectionCount = 0;
    @Input() SearchFilter = '';
    @Input() ShowEmptyFields = false;
    @Input() WidthMode = '';
    @Input() HasCustomSectionOrder = false;
    @Input() HideEmptySections = true;
    @Input() HideableEmptyCount = 0;
    @Input() ShowManageForm = false;
    @Input() Variants: unknown;
    @Input() CurrentVariantID: unknown;
    @Input() FormModeSwitch: FormModeSwitch | null = null;
    @Input() RegisteredItems: unknown;
    @Input() ItemOverrides: unknown;
    @Input() FormComponent: unknown;
    @Input() ChromeLayout = 'accordion';
    @Output() ManageFormRequested = new EventEmitter<void>();
    @Output() HideEmptySectionsChange = new EventEmitter<boolean>();
    @Output() ResetViewRequested = new EventEmitter<void>();
}
@Component({ standalone: true, selector: 'mj-section-manager', template: '' })
class SectionManagerStub {
    @Input() Sections: unknown;
    @Input() SectionOrder: unknown;
    @Input() MoreSectionKeys: unknown;
    @Input() LockedMoreKeys: unknown;
    @Input() Visible = false;
}
@Component({ standalone: true, selector: 'mj-panel-manager', template: '' })
class PanelManagerStub {
    @Input() Visible = false;
    @Input() Entity: unknown;
    @Input() Compiled: unknown;
    @Input() StockGrids: unknown;
    @Input() FullCustomForm = false;
    @Input() TitleByKey: unknown;
    @Input() Related: unknown;
    @Input() Provider: unknown;
    @Input() Variants: unknown;
    @Input() CurrentFormID: unknown;
    @Input() RecordKey: unknown;
}
@Component({ standalone: true, selector: 'mj-form-panel-slot', template: '' })
class PanelSlotStub {
    @Input() Entity: unknown;
    @Input() Slot: FormPanelSlot = 'after-fields';
    @Input() Record: unknown;
    @Input() FormComponent: unknown;
    @Input() FormContext: FormContext | null | undefined;
}
@Component({ standalone: true, selector: 'mj-empty-state', template: '' })
class EmptyStateStub {
    @Input() Message = '';
}
@Component({ standalone: true, selector: 'mj-isa-related-panel', template: '' })
class IsaPanelStub {
    @Input() Record: unknown;
    @Input() EditMode = false;
    @Input() Collapsed = false;
}
@Component({ standalone: true, selector: 'mj-record-changes', template: '' })
class RecordChangesStub {
    @Input() record: unknown;
    @Input() AllowRestore = false;
    @Input() PreviewedChangeID: unknown = null;
}
@Component({ standalone: true, selector: 'mj-record-tags', template: '' })
class RecordTagsStub {
    @Input() Record: unknown;
    @Input() WidthPx = 0;
}
@Component({ standalone: true, selector: 'mj-record-links', template: '' })
class RecordLinksStub {
    @Input() Provider: unknown;
    @Input() Record: unknown;
    @Input() Mode = 'drawer';
    @Input() IsOpen = false;
}
@Component({ standalone: true, selector: 'mj-record-comments', template: '' })
class RecordCommentsStub {
    @Input() Provider: unknown;
    @Input() Record: unknown;
    @Input() Mode = 'drawer';
    @Input() IsOpen = false;
    @Input() Coordinator: unknown;
    @Input() WidthPx = 0;
}
@Component({ standalone: true, selector: 'mj-record-attachments', template: '' })
class RecordAttachmentsStub {
    @Input() Record: unknown;
    @Input() Visible = false;
}
@Component({ standalone: true, selector: 'mj-list-management-dialog', template: '' })
class ListMgmtStub {
    @Input() visible = false;
    @Input() config: unknown;
}
@Component({ standalone: true, selector: 'mj-form-contributions', template: '' })
class FormContributionsStub {
    @Input() Record: unknown;
    @Input() FormComponent: unknown;
    @Input() FormContext: unknown;
    @Input() BakedSectionKeys: unknown;
    @Input() ShowRelatedEntities = true;
}

const CONTAINER_CHILD_STUBS = [
    ToolbarStub,
    SectionManagerStub,
    PanelManagerStub,
    PanelSlotStub,
    EmptyStateStub,
    IsaPanelStub,
    RecordChangesStub,
    RecordTagsStub,
    RecordLinksStub,
    RecordCommentsStub,
    RecordAttachmentsStub,
    ListMgmtStub,
    FormContributionsStub
];

class TestDealEntity extends BaseEntity {}

function makeDealEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: 'E0000001-0000-0000-0000-000000000077',
        Name: 'Deals',
        Status: 'Active',
        BaseTable: 'Deal',
        BaseView: 'vwDeals',
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: false },
            { ID: 'F2', Name: 'DealName', DisplayName: 'Deal Name', Type: 'nvarchar', Length: 200, AllowsNull: false, AllowUpdateAPI: true },
            { ID: 'F3', Name: 'Stage', DisplayName: 'Stage', Type: 'nvarchar', Length: 100, AllowsNull: true, AllowUpdateAPI: true },
            { ID: 'F4', Name: 'Amount', DisplayName: 'Amount', Type: 'decimal', AllowsNull: true, AllowUpdateAPI: true },
            { ID: 'F5', Name: '__mj_UpdatedAt', Type: 'datetime', AllowsNull: false, AllowUpdateAPI: false }
        ]
    });
}

function makeDealRecord(): BaseEntity {
    const entity = new TestDealEntity(makeDealEntityInfo());
    entity.SetMany(
        {
            ID: '99999999-2222-3333-4444-555555555555',
            DealName: 'Enterprise Expansion',
            Stage: 'Discovery',
            Amount: 50000,
            __mj_UpdatedAt: '2026-04-01T00:00:00.000Z'
        },
        true,
        true
    );
    return entity;
}

describe('PerformLiveEditModeMerge & Toolbar Conflict/Links Integration', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('auto-merges clean fields, converges matching dirty fields, and raises conflicts for diverging dirty fields', async () => {
        const record = makeDealRecord();
        const entityInfo = record.EntityInfo;

        const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
            imports: CONTAINER_CHILD_STUBS,
            declarations: [MjRecordFormContainerComponent],
            inputs: {
                Record: record,
                EntityInfo: entityInfo,
                EditMode: true
            }
        });

        const container = fixture.componentInstance;
        const coordinator = fixture.debugElement.injector.get(FormRecordRefreshCoordinator);
        const remoteUpdates: FormRemoteUpdateEvent[] = [];
        coordinator.RemoteUpdated$.subscribe((evt) => remoteUpdates.push(evt));

        // 1. User leaves DealName clean ('Enterprise Expansion') -> remote changes it to 'Enterprise Global Expansion' (should auto-merge cleanly)
        // 2. User edits Stage to 'Negotiation' -> remote also changes Stage to 'Negotiation' (should converge cleanly, Dirty becomes false, no conflict)
        // 3. User edits Amount to 75000 -> remote changes Amount to 60000 (should raise conflict, keep user value 75000, update OldValue to 60000)
        record.Set('Stage', 'Negotiation');
        record.Set('Amount', 75000);

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [
                {
                    ID: '99999999-2222-3333-4444-555555555555',
                    DealName: 'Enterprise Global Expansion',
                    Stage: 'Negotiation',
                    Amount: 60000,
                    __mj_UpdatedAt: '2026-04-20T10:30:00.000Z'
                }
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 5,
            ErrorMessage: ''
        });

        await container.PerformLiveEditModeMerge(record);

        // Verify Clean Field (DealName) auto-merged and stayed clean
        const dealNameField = record.Fields.find(f => f.Name === 'DealName')!;
        expect(dealNameField.Value).toBe('Enterprise Global Expansion');
        expect(dealNameField.OldValue).toBe('Enterprise Global Expansion');
        expect(dealNameField.Dirty).toBe(false);

        // Verify Converged Dirty Field (Stage) reset baseline and cleared Dirty without conflict
        const stageField = record.Fields.find(f => f.Name === 'Stage')!;
        expect(stageField.Value).toBe('Negotiation');
        expect(stageField.OldValue).toBe('Negotiation');
        expect(stageField.Dirty).toBe(false);

        // Verify Diverging Dirty Field (Amount) preserved user edit, updated OldValue baseline, and raised conflict
        const amountField = record.Fields.find(f => f.Name === 'Amount')!;
        expect(amountField.Value).toBe(75000);
        expect(amountField.OldValue).toBe(60000);
        expect(amountField.Dirty).toBe(true);

        // Verify system timestamp updated
        const updatedAtField = record.Fields.find(f => f.Name === '__mj_UpdatedAt')!;
        expect(updatedAtField.Value).toBe('2026-04-20T10:30:00.000Z');
        expect(updatedAtField.Dirty).toBe(false);

        // Verify coordinator event and active conflict state
        expect(remoteUpdates).toHaveLength(1);
        expect(remoteUpdates[0].autoMergedPreviousValues?.get('dealname')).toBe('Enterprise Expansion');
        expect(coordinator.ActiveConflicts.size).toBe(1);
        expect(coordinator.ActiveConflicts.get('amount')).toEqual({
            fieldName: 'Amount',
            previousServerValue: 50000,
            incomingServerValue: 60000,
            localEditedValue: 75000
        });
        expect(container.ConflictCount).toBe(1);
    });

    it('surfaces ConflictCount in <mj-form-toolbar> edit banner and emits LinksRequest when Links is clicked', () => {
        const record = makeDealRecord();
        const coordinator = new FormRecordRefreshCoordinator();

        const fixture = renderComponentFixture(MjFormToolbarComponent, {
            declarations: [MjFormToolbarComponent],
            imports: [MJConfirmDialogComponent],
            providers: [{ provide: FormRecordRefreshCoordinator, useValue: coordinator }],
            inputs: {
                Record: record,
                EntityInfo: record.EntityInfo,
                EditMode: true,
                UserCanEdit: true,
                ConflictCount: 2
            }
        });

        const bannerConflict = query(fixture, '.mj-forms-edit-banner-conflicts');
        expect(bannerConflict).not.toBeNull();
        expect(bannerConflict?.textContent).toContain('2 conflicts need review');

        // Switch to read mode and test Links action
        fixture.componentRef.setInput('EditMode', false);
        fixture.componentRef.setInput('LinkCount', 4);
        fixture.componentRef.setInput('LinksOpen', true);
        fixture.detectChanges();

        let linksRequested = false;
        fixture.componentInstance.LinksRequest.subscribe(() => {
            linksRequested = true;
        });

        fixture.componentInstance.OnLinks();
        expect(linksRequested).toBe(true);

        const linksItem = fixture.componentInstance.ResolvedToolbarItems.find(i => i.Key === 'links');
        expect(linksItem).toBeDefined();
        expect(linksItem?.Badge).toBe(4);
        expect(linksItem?.CssClass).toContain('mj-forms-toolbar__btn--active');
    });

    it('only pre-warms network GetRecordDependencies when the links button is pinned for the user', async () => {
        const record = makeDealRecord();
        const prewarmSpy = vi.spyOn(MjRecordLinksComponent, 'PrewarmRecordLinkCount').mockResolvedValue({
            TotalCount: 9,
            OutgoingCount: 1,
            IncomingCount: 8,
            ByEntity: []
        });

        const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
            imports: CONTAINER_CHILD_STUBS,
            declarations: [MjRecordFormContainerComponent],
            inputs: {
                Record: record,
                EntityInfo: record.EntityInfo,
                EditMode: false
            }
        });
        const container = fixture.componentInstance;

        // 1. Default user (links NOT pinned): network PrewarmRecordLinkCount should NOT be called
        expect(container.IsLinksActionPinned()).toBe(false);
        await (container as unknown as { prewarmRecordLinks(r: BaseEntity): Promise<void> }).prewarmRecordLinks(record);
        expect(prewarmSpy).not.toHaveBeenCalled();

        // 2. User with 'links' pinned: network PrewarmRecordLinkCount SHOULD be called
        fixture.componentRef.setInput('ToolbarConfig', {
            ...container.EffectiveToolbarConfig,
            DefaultPinnedActions: ['favorite', 'history', 'links']
        });
        expect(container.IsLinksActionPinned()).toBe(true);
        await (container as unknown as { prewarmRecordLinks(r: BaseEntity): Promise<void> }).prewarmRecordLinks(record);
        expect(prewarmSpy).toHaveBeenCalledTimes(1);
        expect(container.LinkCount).toBe(9);

        prewarmSpy.mockRestore();
    });

    it('discovers entity/pattern-scoped BaseFormToolbarAction registrations and drives OnPrewarm, OnPinStateChanged, OnExecute, and OnDestroy lifecycles', async () => {
        const dealEntity = { Name: 'Deals', SchemaName: 'sales' } as unknown as EntityInfo;
        const orderEntity = { Name: 'MJ_BizApps_Orders: Order Headers', SchemaName: 'mj_bizapps_orders' } as unknown as EntityInfo;

        expect(MatchesToolbarActionEntityScope('*', dealEntity)).toBe(true);
        expect(MatchesToolbarActionEntityScope('Deals', dealEntity)).toBe(true);
        expect(MatchesToolbarActionEntityScope('Invoices', dealEntity)).toBe(false);
        expect(MatchesToolbarActionEntityScope('MJ_BizApps_Orders:*', orderEntity)).toBe(true);
        expect(MatchesToolbarActionEntityScope('schema:sales', dealEntity)).toBe(true);
        expect(MatchesToolbarActionEntityScope(['Invoices', '*Order*'], orderEntity)).toBe(true);

        const lifecycleLog: string[] = [];

        @RegisterFormToolbarAction({
            Key: 'deal-approval-check',
            EntityScope: ['Deals', 'MJ_BizApps_Sales:*'],
            Text: 'Check Approval',
            Icon: 'fa-solid fa-stamp',
            Pinnable: true,
            Order: 85
        })
        class DealApprovalToolbarAction extends BaseFormToolbarAction {
            public override OnInit(ctx: FormToolbarActionLifecycleContext): void {
                lifecycleLog.push(`init:${ctx.EntityInfo.Name}`);
            }
            public override OnPrewarm(ctx: FormToolbarActionLifecycleContext): void {
                lifecycleLog.push(`prewarm:pinned=${ctx.IsPinned}`);
                if (ctx.IsPinned) {
                    ctx.SetBadge(3);
                }
            }
            public override OnPinStateChanged(ctx: FormToolbarActionLifecycleContext, isPinned: boolean): void {
                lifecycleLog.push(`pinChanged:${isPinned}`);
                if (isPinned) {
                    ctx.SetBadge(3);
                }
            }
            public override OnExecute(ctx: FormToolbarActionLifecycleContext): void {
                lifecycleLog.push(`execute:${ctx.Record.Get('DealName')}`);
            }
            public override OnDestroy(): void {
                lifecycleLog.push('destroy');
            }
        }
        void DealApprovalToolbarAction;

        const record = makeDealRecord();
        const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
            imports: CONTAINER_CHILD_STUBS,
            declarations: [MjRecordFormContainerComponent],
            inputs: {
                Record: record,
                EntityInfo: record.EntityInfo,
                EditMode: false
            }
        });
        const container = fixture.componentInstance;

        const actions = container.GetToolbarActions();
        expect(actions.some(a => a.Metadata.Key === 'links')).toBe(true);
        expect(actions.some(a => a.Metadata.Key === 'deal-approval-check')).toBe(true);
        expect(lifecycleLog).toContain('init:Deals');

        await container.PrewarmToolbarActions(record);
        expect(lifecycleLog).toContain('prewarm:pinned=false');

        // Simulate user pinning 'deal-approval-check' in the More menu
        container.OnToolbarActionPinChanged({ Key: 'deal-approval-check', Pinned: true });
        expect(lifecycleLog).toContain('pinChanged:true');

        const projected = container.EffectiveRegisteredToolbarItems.find(i => i.Key === 'deal-approval-check');
        expect(projected).toBeDefined();
        expect(projected?.Badge).toBe(3);

        await projected?.OnClick?.({
            ItemKey: 'deal-approval-check',
            Item: projected,
            Record: record,
            EditMode: false
        });
        expect(lifecycleLog).toContain('execute:Enterprise Expansion');

        fixture.destroy();
        expect(lifecycleLog).toContain('destroy');
    });

    it('defers remote live refresh during Time-Travel Version Preview and refreshes on preview exit instead of reverting to stale stash', async () => {
        const record = makeDealRecord();
        let serverDealName = 'Enterprise Expansion';
        const refreshSpy = vi.spyOn(record, 'Refresh').mockImplementation(async () => {
            const f = record.Fields.find(fld => fld.Name === 'DealName')!;
            f.Value = serverDealName;
            f.ResetOldValue();
            return true;
        });

        const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
            imports: CONTAINER_CHILD_STUBS,
            declarations: [MjRecordFormContainerComponent],
            inputs: {
                Record: record,
                EntityInfo: record.EntityInfo,
                EditMode: false
            }
        });
        const container = fixture.componentInstance;

        const histChange = {
            ID: 'chg-hist-1',
            Type: 'Update',
            Source: 'Internal',
            User: 'Alice',
            ChangedAt: new Date('2026-04-01T12:00:00Z'),
            ChangesDescription: 'Earlier deal name',
            FullRecordJSON: JSON.stringify({
                ID: '99999999-2222-3333-4444-555555555555',
                DealName: 'Historical Deal v0',
                Stage: 'Discovery',
                Amount: 50000
            }),
            ChangesJSON: '{}'
        } as unknown as MJRecordChangeEntity;

        container.OnPreviewVersionSelected({ Change: histChange, Index: 1, TotalCount: 2 });
        fixture.detectChanges();
        expect(record.Get('DealName')).toBe('Historical Deal v0');

        // Cross-tab remote update arrives while user is previewing historical version
        serverDealName = 'Remote Live Deal v2';
        MJGlobal.Instance.RaiseEvent({
            component: {},
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: {
                type: 'remote-invalidate',
                entityName: 'Deals',
                payload: {
                    action: 'save',
                    entityName: 'Deals',
                    primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: '99999999-2222-3333-4444-555555555555' }])
                }
            }
        });
        await Promise.resolve();
        await Promise.resolve();

        // Preview must stay intact while active
        expect(record.Get('DealName')).toBe('Historical Deal v0');
        expect(refreshSpy).not.toHaveBeenCalled();

        // Exiting preview must NOT leave the record reverted to stale v1 stash; it refreshes to v2
        container.OnExitVersionPreview();
        await Promise.resolve();
        await Promise.resolve();

        expect(refreshSpy).toHaveBeenCalledTimes(1);
        expect(record.Get('DealName')).toBe('Remote Live Deal v2');
        expect(record.Fields.find(f => f.Name === 'DealName')!.Dirty).toBe(false);

        fixture.destroy();
    });

    it('updates preview stash without reverting to stale values if an in-flight remote refresh finishes during Time-Travel Version Preview', async () => {
        const record = makeDealRecord();
        let resolveRefresh!: (val: boolean) => void;
        vi.spyOn(record, 'Refresh').mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    resolveRefresh = resolve;
                })
        );

        const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
            imports: CONTAINER_CHILD_STUBS,
            declarations: [MjRecordFormContainerComponent],
            inputs: {
                Record: record,
                EntityInfo: record.EntityInfo,
                EditMode: false
            }
        });
        const container = fixture.componentInstance;

        // Start a remote live refresh BEFORE entering version preview
        const refreshPromise = (
            container as unknown as { performLiveRemoteRefresh(r: BaseEntity): Promise<void> }
        ).performLiveRemoteRefresh(record);

        // User enters Time-Travel Version Preview while record.Refresh() is still in flight
        const histChange = {
            ID: 'chg-hist-2',
            Type: 'Update',
            Source: 'Internal',
            User: 'Alice',
            ChangedAt: new Date('2026-04-01T12:00:00Z'),
            ChangesDescription: 'Earlier deal name',
            FullRecordJSON: JSON.stringify({
                ID: '99999999-2222-3333-4444-555555555555',
                DealName: 'Historical Deal v0',
                Stage: 'Discovery',
                Amount: 50000
            }),
            ChangesJSON: '{}'
        } as unknown as MJRecordChangeEntity;

        container.OnPreviewVersionSelected({ Change: histChange, Index: 1, TotalCount: 2 });
        expect(record.Get('DealName')).toBe('Historical Deal v0');

        // In-flight Refresh() mutates record fields to server v2 and resolves while preview is active
        const dealNameField = record.Fields.find(f => f.Name === 'DealName')!;
        dealNameField.Value = 'Remote Live Deal v2';
        dealNameField.ResetOldValue();
        resolveRefresh(true);
        await refreshPromise;

        // Preview remains showing historical v0
        expect(record.Get('DealName')).toBe('Historical Deal v0');

        // Exiting preview must restore server v2, NOT stale v1
        container.OnExitVersionPreview();
        expect(record.Get('DealName')).toBe('Remote Live Deal v2');
        expect(dealNameField.Dirty).toBe(false);

        fixture.destroy();
    });

    it('aborts PerformLiveEditModeMerge when a pre-save RunView resolves after local SaveRecord', async () => {
        const record = makeDealRecord();
        const fixture = renderComponentFixture(MjRecordFormContainerComponent, {
            imports: CONTAINER_CHILD_STUBS,
            declarations: [MjRecordFormContainerComponent],
            inputs: {
                Record: record,
                EntityInfo: record.EntityInfo,
                EditMode: true
            }
        });
        const container = fixture.componentInstance;

        // User edits DealName locally while in Edit Mode
        record.Set('DealName', 'Local Saved Deal v2');

        let resolveRunView!: (res: {
            Success: boolean;
            Results: Record<string, unknown>[];
            RowCount: number;
            TotalRowCount: number;
            ExecutionTime: number;
            ErrorMessage: string;
        }) => void;

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveRunView = resolve;
                })
        );

        // Start live edit-mode merge (RunView stays in flight)
        const mergePromise = container.PerformLiveEditModeMerge(record);

        // User saves local edit while RunView is still in flight (OldValue advances to v2, Dirty becomes false, EditMode ends)
        const dealNameField = record.Fields.find(f => f.Name === 'DealName')!;
        dealNameField.ResetOldValue();
        MJGlobal.Instance.RaiseEvent({
            component: record,
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: {
                type: 'save',
                baseEntity: record
            }
        });
        fixture.componentRef.setInput('EditMode', false);
        fixture.detectChanges();

        // Pre-save stale RunView resolves with older server v0 value
        resolveRunView({
            Success: true,
            Results: [
                {
                    ID: '99999999-2222-3333-4444-555555555555',
                    DealName: 'Stale Pre-Save Deal v0',
                    Stage: 'Discovery',
                    Amount: 50000,
                    __mj_UpdatedAt: '2026-04-01T00:00:00.000Z'
                }
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 5,
            ErrorMessage: ''
        });
        await mergePromise;

        // Freshly saved local value MUST NOT be overwritten by stale pre-save server data
        expect(dealNameField.Value).toBe('Local Saved Deal v2');
        expect(dealNameField.OldValue).toBe('Local Saved Deal v2');
        expect(dealNameField.Dirty).toBe(false);

        fixture.destroy();
    });
});

type MergeResult = { Success: boolean; Results: Record<string, unknown>[]; RowCount: number; TotalRowCount: number; ExecutionTime: number; ErrorMessage: string };

function deferMergeQuery(row: Record<string, unknown>): () => void {
    let resolveRunView: ((res: MergeResult) => void) | undefined;
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(
        (() => new Promise<MergeResult>((resolve) => { resolveRunView = resolve; })) as unknown as typeof RunView.prototype.RunView
    );
    return () => resolveRunView?.({ Success: true, Results: [row], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' });
}

const REMOTE_ROW = {
    ID: '99999999-2222-3333-4444-555555555555',
    DealName: 'Remote Name',
    Stage: 'Discovery',
    Amount: 60000,
    __mj_UpdatedAt: '2026-04-20T10:30:00.000Z'
};

const HIST_CHANGE = {
    ID: 'chg-1', Type: 'Update', Source: 'Internal', User: 'A', ChangedAt: new Date('2026-04-01T12:00:00Z'),
    FullRecordJSON: JSON.stringify({ DealName: 'Historical v0' }), ChangesJSON: '{}'
} as unknown as MJRecordChangeEntity;

async function flush(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}

function attachForm(container: MjRecordFormContainerComponent, record: BaseEntity, save: () => Promise<boolean>): () => Promise<boolean> {
    const form = { record, EditMode: true, SaveRecord: save };
    Object.defineProperty(container, 'Fc', { configurable: true, get: () => form });
    return () => (container as unknown as { executeRecordSave(): Promise<boolean> }).executeRecordSave();
}

function render(record: BaseEntity, editMode: boolean) {
    return renderComponentFixture(MjRecordFormContainerComponent, {
        imports: CONTAINER_CHILD_STUBS,
        declarations: [MjRecordFormContainerComponent],
        inputs: { Record: record, EntityInfo: record.EntityInfo, EditMode: editMode }
    });
}

function raiseRemote(): void {
    MJGlobal.Instance.RaiseEvent({
        component: {}, event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode,
        args: { type: 'remote-invalidate', entityName: 'Deals', payload: { action: 'save', entityName: 'Deals',
            primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: '99999999-2222-3333-4444-555555555555' }]) } }
    });
}

describe('Deferred and overlapping remote updates', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('merges a deferred remote update into the edit form when the user leaves the preview with Edit', async () => {
        const record = makeDealRecord();
        const refresh = vi.spyOn(record, 'Refresh').mockResolvedValue(true);
        const finishQuery = deferMergeQuery(REMOTE_ROW);
        const fixture = render(record, false);
        const container = fixture.componentInstance;
        container.OnPreviewVersionSelected({ Change: HIST_CHANGE, Index: 1, TotalCount: 2 });
        raiseRemote();
        container.OnEditModeChange(true);
        expect(refresh).not.toHaveBeenCalled();
        fixture.componentRef.setInput('EditMode', true);
        fixture.detectChanges();
        record.Set('Amount', 75000);
        finishQuery();
        await flush();
        expect(record.Get('Amount')).toBe(75000);
        expect(record.Get('DealName')).toBe('Remote Name');
        expect(container.ConflictCount).toBe(1);
        fixture.destroy();
    });

    it('still raises the conflict when a save that failed validation overlapped the merge query', async () => {
        const record = makeDealRecord();
        const fixture = render(record, true);
        const container = fixture.componentInstance;
        record.Set('Amount', 75000);
        const finishQuery = deferMergeQuery(REMOTE_ROW);
        const merge = container.PerformLiveEditModeMerge(record);
        await attachForm(container, record, async () => false)();
        finishQuery();
        await merge;
        expect(record.Get('DealName')).toBe('Remote Name');
        expect(record.Fields.find((f) => f.Name === 'Amount')!.OldValue).toBe(60000);
        expect(container.ConflictCount).toBe(1);
        fixture.destroy();
    });

    it('still shows the remote values when the user cancels editing while the merge query runs', async () => {
        const record = makeDealRecord();
        const fixture = render(record, true);
        const container = fixture.componentInstance;
        const finishQuery = deferMergeQuery(REMOTE_ROW);
        const merge = container.PerformLiveEditModeMerge(record);
        fixture.componentRef.setInput('EditMode', false);
        fixture.detectChanges();
        finishQuery();
        await merge;
        expect(record.Get('DealName')).toBe('Remote Name');
        fixture.destroy();
    });

    it('repeats the merge after a failed save when the merge query returned during that save', async () => {
        const record = makeDealRecord();
        const fixture = render(record, true);
        const container = fixture.componentInstance;
        record.Set('Amount', 75000);
        const finishFirstQuery = deferMergeQuery(REMOTE_ROW);
        const merge = container.PerformLiveEditModeMerge(record);
        let finishSave!: (saved: boolean) => void;
        const save = attachForm(container, record, () => new Promise<boolean>((resolve) => { finishSave = resolve; }))();
        finishFirstQuery();
        await merge;
        const finishSecondQuery = deferMergeQuery(REMOTE_ROW);
        finishSave(false);
        await save;
        finishSecondQuery();
        await flush();
        expect(record.Get('DealName')).toBe('Remote Name');
        expect(container.ConflictCount).toBe(1);
        fixture.destroy();
    });

    it('applies the deferred remote update when the restore save fails', async () => {
        const record = makeDealRecord();
        vi.spyOn(record, 'Save').mockResolvedValue(false);
        const fixture = render(record, false);
        const container = fixture.componentInstance;
        vi.spyOn(
            (container as unknown as { notificationService: MJNotificationService }).notificationService,
            'CreateSimpleNotification'
        ).mockReturnValue(undefined);
        container.OnPreviewVersionSelected({ Change: HIST_CHANGE, Index: 1, TotalCount: 2 });
        raiseRemote();
        const finishQuery = deferMergeQuery(REMOTE_ROW);
        const restore: RestoreVersionEvent = {
            SourceChangeID: 'chg-1',
            ChangedAt: new Date('2026-04-01T12:00:00Z'),
            ChangedByUser: 'A',
            Reason: null,
            FieldValues: [{ FieldName: 'DealName', Value: 'Historical v0' }]
        };
        await container.OnRestoreRequested(restore);
        finishQuery();
        await flush();
        expect(record.Get('Amount')).toBe(60000);
        expect(record.Get('DealName')).toBe('Historical v0');
        expect(record.Fields.find((f) => f.Name === 'DealName')!.OldValue).toBe('Remote Name');
        fixture.destroy();
    });

    it('loads metadata overrides after a save when the earlier load failed', async () => {
        const record = makeDealRecord();
        const fixture = render(record, true);
        const container = fixture.componentInstance;
        const load = vi.spyOn(container.MetadataOverridesCoordinator, 'LoadForRecord').mockResolvedValue(undefined);
        expect(container.MetadataOverridesCoordinator.IsLoaded).toBe(false);
        await attachForm(container, record, async () => true)();
        expect(load).toHaveBeenCalledWith(record, container.ProviderToUse, true);
        fixture.destroy();
    });
});

describe('Single-field restore of encrypted field values', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** A Deals record whose entity also has an encrypted ApiToken field. */
    function makeRecordWithEncryptedField(): BaseEntity {
        const info = makeDealEntityInfo();
        const withToken = new EntityInfo({
            ID: info.ID, Name: info.Name, Status: 'Active', BaseTable: 'Deal', BaseView: 'vwDeals',
            Fields: [
                ...info.Fields.map((f) => ({ ID: f.ID, Name: f.Name, Type: f.Type, AllowsNull: f.AllowsNull, IsPrimaryKey: f.IsPrimaryKey, AllowUpdateAPI: f.AllowUpdateAPI })),
                { ID: 'F6', Name: 'ApiToken', Type: 'nvarchar', Length: -1, AllowsNull: true, AllowUpdateAPI: true, Encrypt: true, EncryptionKeyID: 'K0000001-0000-0000-0000-000000000001' }
            ]
        });
        const entity = new TestDealEntity(withToken);
        entity.SetMany({ ID: '99999999-2222-3333-4444-555555555555', DealName: 'Enterprise Expansion', ApiToken: 'current-token' }, true, true);
        return entity;
    }

    function requestRestore(container: MjRecordFormContainerComponent, fieldName: string, value: unknown): Promise<void> {
        return (container as unknown as { onSingleFieldRestoreRequested(req: { FieldName: string; HistoricalValue: unknown }): Promise<void> })
            .onSingleFieldRestoreRequested({ FieldName: fieldName, HistoricalValue: value });
    }

    function muteNotifications(container: MjRecordFormContainerComponent) {
        return vi.spyOn(
            (container as unknown as { notificationService: MJNotificationService }).notificationService,
            'CreateSimpleNotification'
        ).mockReturnValue(undefined);
    }

    it('refuses the placeholder even for a field that is not marked Encrypt', async () => {
        const record = makeDealRecord();
        const save = vi.spyOn(record, 'Save').mockResolvedValue(false);
        const fixture = render(record, false);
        const notify = muteNotifications(fixture.componentInstance);

        await requestRestore(fixture.componentInstance, 'DealName', ENCRYPTED_SENTINEL);

        expect(save).not.toHaveBeenCalled();
        expect(record.Get('DealName')).toBe('Enterprise Expansion');
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('cannot be restored'), 'warning', 5000);
        fixture.destroy();
    });

    it('writes back a value in its stored encrypted form for an encrypted field', async () => {
        const record = makeRecordWithEncryptedField();
        vi.spyOn(record, 'Save').mockResolvedValue(false);
        const fixture = render(record, false);
        const notify = muteNotifications(fixture.componentInstance);
        const stored = `${ENCRYPTION_MARKER}K0000001-0000-0000-0000-000000000001$AES-256-GCM$iv$ct$tag`;

        await requestRestore(fixture.componentInstance, 'ApiToken', stored);

        expect(record.Get('ApiToken')).toBe(stored);
        expect(notify).not.toHaveBeenCalledWith(expect.anything(), 'warning', expect.anything());
        fixture.destroy();
    });
});
