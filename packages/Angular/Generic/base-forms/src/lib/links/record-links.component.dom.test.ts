import { describe, it, expect, vi, afterEach } from 'vitest';
import { Component, getDebugNode } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BaseEntity, CompositeKey, EntityFieldTSType, EntityInfo, IMetadataProvider, KeyValuePair, Metadata, RecordDependency, RunView } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { MjRecordLinksComponent } from './record-links.component';
import { MjRecordLinksDrawerComponent } from './record-links-drawer.component';
import { MjRecordLinkDirective } from './record-link.directive';
import {
    MjRecordPreviewPopoverComponent,
    ResolveRecordPreviewPopoverType
} from '../preview-popover/record-preview-popover.component';
import { MjRecordPreviewPopoverService } from '../preview-popover/record-preview-popover.service';
import { FormNavigationEvent } from '../types/navigation-events';

const CONTACT_PK = new CompositeKey([new KeyValuePair('ID', 'contact-1')]);
const PREVIEW_RECT = { top: 100, bottom: 124, left: 100, right: 220, width: 120, height: 24 };

@Component({ template: '<div #l1Host></div>' })
class CustomSummaryPreview extends MjRecordPreviewPopoverComponent {
    protected override async loadSummary(forceRefresh = false): Promise<void> {
        await super.loadSummary(forceRefresh);
        if (this.Summary) {
            this.Summary.Title = 'Custom order title';
            this.cdr.markForCheck();
        }
    }
}

@Component({ template: '<button (click)="OnCopyRecordID($event)">{{ CopiedID ? "Copied" : CompactRecordID }}</button>' })
class CustomTemplatePreview extends MjRecordPreviewPopoverComponent {}

const MOCK_ENTITIES = [
    {
        Name: 'Orders',
        DisplayNameOrName: 'Orders',
        Icon: 'fa-solid fa-receipt',
        CanRead: true,
        NameField: { Name: 'OrderNumber' },
        FirstPrimaryKey: { Name: 'ID' },
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [
            { Name: 'ID', DisplayNameOrName: 'ID' },
            { Name: 'OrderNumber', DisplayNameOrName: 'Order Number' },
            { Name: 'CustomerID', DisplayNameOrName: 'Customer' },
            { Name: 'Status', DisplayNameOrName: 'Status' },
            { Name: '__mj_UpdatedAt', DisplayNameOrName: 'Updated At' }
        ]
    },
    {
        Name: 'Tasks',
        DisplayNameOrName: 'Workspace Tasks',
        Icon: 'fa-solid fa-list-check',
        CanRead: true,
        NameField: { Name: 'Title' },
        FirstPrimaryKey: { Name: 'ID' },
        PrimaryKeys: [{ Name: 'ID' }],
        Fields: [
            { Name: 'ID', DisplayNameOrName: 'ID' },
            { Name: 'Title', DisplayNameOrName: 'Title' },
            { Name: 'RecordID', DisplayNameOrName: 'Record ID' },
            { Name: 'Status', DisplayNameOrName: 'Status' },
            { Name: '__mj_UpdatedAt', DisplayNameOrName: 'Updated At' }
        ]
    },
    {
        Name: 'RestrictedEntity',
        DisplayNameOrName: 'Restricted Entity',
        Icon: 'fa-solid fa-lock',
        CanRead: false,
        Fields: []
    }
] as unknown as EntityInfo[];

const MOCK_RECORD = {
    IsSaved: true,
    PrimaryKey: CONTACT_PK,
    EntityInfo: {
        Name: 'Contacts',
        DisplayNameOrName: 'Contacts'
    }
} as unknown as BaseEntity;

const MOCK_DEPENDENCIES: RecordDependency[] = [
    {
        EntityName: 'Contacts',
        RelatedEntityName: 'Orders',
        FieldName: 'CustomerID',
        PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'order-101')]),
        IsSoftLink: false
    },
    {
        EntityName: 'Contacts',
        RelatedEntityName: 'Orders',
        FieldName: 'CustomerID',
        PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'order-102')]),
        IsSoftLink: false
    },
    {
        EntityName: 'Contacts',
        RelatedEntityName: 'Tasks',
        FieldName: 'RecordID',
        PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'task-501')]),
        IsSoftLink: true,
        EntityIDFieldName: 'EntityID'
    },
    // System telemetry entity — must be filtered out client-side
    {
        EntityName: 'Contacts',
        RelatedEntityName: 'MJ: Record Changes',
        FieldName: 'RecordID',
        PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'rc-1')]),
        IsSoftLink: true
    },
    // Unreadable entity — must be filtered out via entityInfo.CanRead === false
    {
        EntityName: 'Contacts',
        RelatedEntityName: 'RestrictedEntity',
        FieldName: 'ContactID',
        PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'sec-1')]),
        IsSoftLink: false
    }
];

const flushPromises = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('MjRecordLinksComponent', () => {
    afterEach(() => {
        MjRecordLinksComponent.ClearDependencyCache();
        MjRecordPreviewPopoverComponent.ClearCache();
        vi.restoreAllMocks();
    });

    function setupMocks() {
        const mockProvider = {
            Entities: MOCK_ENTITIES,
            GetRecordDependencies: vi.fn().mockResolvedValue(MOCK_DEPENDENCIES)
        } as unknown as IMetadataProvider;
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(mockProvider);
        vi.spyOn(Metadata.prototype, 'GetRecordDependencies').mockResolvedValue(MOCK_DEPENDENCIES);
        vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue(MOCK_ENTITIES);
        vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue([
            {
                Success: true,
                Results: [
                    { ID: 'order-101', OrderNumber: 'ORD-1001', Status: 'Shipped', __mj_UpdatedAt: '2026-04-10T12:00:00Z' },
                    { ID: 'order-102', OrderNumber: 'ORD-1002', Status: 'Processing', __mj_UpdatedAt: '2026-04-12T12:00:00Z' }
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 5,
                ErrorMessage: ''
            },
            {
                Success: true,
                Results: [
                    { ID: 'task-501', Title: 'Follow up on renewal', Status: 'Open', __mj_UpdatedAt: '2026-04-15T12:00:00Z' }
                ],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 4,
                ErrorMessage: ''
            }
        ]);
    }

    it('loads dependencies, filters out telemetry & unreadable entities, and groups linked records by entity', async () => {
        setupMocks();
        const fixture = renderComponentFixture(MjRecordLinksComponent, {
            declarations: [MjRecordLinksComponent, MjRecordLinksDrawerComponent, MjRecordLinkDirective, MjRecordPreviewPopoverComponent],
            inputs: { Record: MOCK_RECORD, Mode: 'inline' }
        });

        await flushPromises();
        fixture.detectChanges();

        const comp = fixture.componentInstance;
        expect(comp.TotalLinkCount).toBe(3);
        expect(comp.CrossAppLinkCount).toBe(1);
        expect(comp.DirectRelationshipCount).toBe(2);

        const groups = comp.FilteredGroups;
        expect(groups).toHaveLength(2);
        expect(groups[0].EntityDisplayName).toBe('Orders');
        expect(groups[0].Items.map(i => i.DisplayName)).toEqual(['ORD-1001', 'ORD-1002']);
        expect(groups[1].EntityDisplayName).toBe('Workspace Tasks');
        expect(groups[1].Items[0].DisplayName).toBe('Follow up on renewal');
        expect(groups[1].Items[0].RelationshipLabel).toBe('Linked Record');

        // Verify zero programmer speak in rendered text
        const renderedText = (fixture.nativeElement as HTMLElement).textContent ?? '';
        expect(renderedText).not.toContain('Polymorphic');
        expect(renderedText).not.toContain('EntityIDFieldName');
        expect(renderedText).toContain('Cross-App Link');
        expect(renderedText).toContain('Direct Relationship');
    });

    it('filters by Link Type (both, soft Cross-App Links, hard Direct Relationships)', async () => {
        setupMocks();
        const fixture = renderComponentFixture(MjRecordLinksComponent, {
            declarations: [MjRecordLinksComponent, MjRecordLinkDirective, MjRecordPreviewPopoverComponent],
            inputs: { Record: MOCK_RECORD, Mode: 'inline' }
        });

        await flushPromises();
        fixture.detectChanges();

        const comp = fixture.componentInstance;
        comp.ToggleFilterPanel();
        fixture.detectChanges();
        expect(query(fixture, '.mj-links-filter-panel')).not.toBeNull();

        comp.SetLinkFilter('soft');
        fixture.detectChanges();
        expect(comp.FilteredLinkCount).toBe(1);
        expect(comp.FilteredGroups[0].EntityName).toBe('Tasks');

        comp.SetLinkFilter('hard');
        fixture.detectChanges();
        expect(comp.FilteredLinkCount).toBe(2);
        expect(comp.FilteredGroups[0].EntityName).toBe('Orders');

        comp.SetLinkFilter('both');
        fixture.detectChanges();
        expect(comp.FilteredLinkCount).toBe(3);
    });

    it('filters by category chips and search query', async () => {
        setupMocks();
        const fixture = renderComponentFixture(MjRecordLinksComponent, {
            declarations: [MjRecordLinksComponent, MjRecordLinkDirective, MjRecordPreviewPopoverComponent],
            inputs: { Record: MOCK_RECORD, Mode: 'inline' }
        });

        await flushPromises();
        fixture.detectChanges();

        const comp = fixture.componentInstance;
        expect(comp.CategoryChips.map(c => `${c.Label} (${c.Count})`)).toEqual([
            'All (3)',
            'Orders (2)',
            'Workspace Tasks (1)'
        ]);

        // Filter by category chip
        comp.SelectCategoryChip('Tasks');
        fixture.detectChanges();
        expect(comp.FilteredGroups).toHaveLength(1);
        expect(comp.FilteredGroups[0].EntityName).toBe('Tasks');

        // Reset category chip and filter by search text
        comp.SelectCategoryChip(null);
        comp.OnSearchChange('ORD-1002');
        fixture.detectChanges();
        expect(comp.FilteredLinkCount).toBe(1);
        expect(comp.FilteredGroups[0].Items[0].DisplayName).toBe('ORD-1002');
    });

    it('emits Navigate event with target entity and primary key when a card is clicked', async () => {
        setupMocks();
        const fixture = renderComponentFixture(MjRecordLinksComponent, {
            declarations: [MjRecordLinksComponent, MjRecordLinkDirective, MjRecordPreviewPopoverComponent],
            inputs: { Record: MOCK_RECORD, Mode: 'inline' }
        });

        await flushPromises();
        fixture.detectChanges();

        const navEvents = capture<FormNavigationEvent>(fixture.componentInstance.Navigate);
        const cards = queryAll(fixture, '.mj-links-card');
        expect(cards).toHaveLength(3);

        (cards[2] as HTMLButtonElement).click();
        expect(navEvents).toHaveLength(1);
        expect(navEvents[0]).toEqual({
            Kind: 'record',
            EntityName: 'Tasks',
            PrimaryKey: MOCK_DEPENDENCIES[2].PrimaryKey
        });
    });

    it('discovers outgoing FK links ("On This Record"), filters by direction, and prewarms link counts', async () => {
        setupMocks();
        const recordWithOutgoingFK = {
            IsSaved: true,
            PrimaryKey: CONTACT_PK,
            Get: (fieldName: string) => (fieldName === 'PrimaryOrderID' ? 'order-101' : null),
            EntityInfo: {
                Name: 'Contacts',
                DisplayNameOrName: 'Contacts',
                Fields: [
                    {
                        Name: 'PrimaryOrderID',
                        DisplayNameOrName: 'Primary Order',
                        IsPrimaryKey: false,
                        RelatedEntity: 'Orders',
                        RelatedEntityFieldName: 'ID',
                        EntityIDFieldName: ''
                    }
                ]
            }
        } as unknown as BaseEntity;

        const prewarmed = await MjRecordLinksComponent.PrewarmRecordLinkCount(recordWithOutgoingFK, Metadata.Provider);
        expect(prewarmed.OutgoingCount).toBe(1);
        expect(prewarmed.IncomingCount).toBe(3);
        expect(prewarmed.TotalCount).toBe(4);

        const fixture = renderComponentFixture(MjRecordLinksComponent, {
            declarations: [MjRecordLinksComponent, MjRecordLinkDirective, MjRecordPreviewPopoverComponent],
            inputs: { Record: recordWithOutgoingFK, Mode: 'inline' }
        });

        await flushPromises();
        fixture.detectChanges();

        const comp = fixture.componentInstance;
        expect(comp.OutgoingLinkCount).toBe(1);
        expect(comp.IncomingLinkCount).toBe(3);
        expect(comp.TotalLinkCount).toBe(4);

        comp.SetDirectionFilter('outgoing');
        fixture.detectChanges();
        expect(comp.FilteredLinkCount).toBe(1);
        expect(comp.FilteredGroups[0].Items[0].Direction).toBe('outgoing');

        comp.SetDirectionFilter('incoming');
        fixture.detectChanges();
        expect(comp.FilteredLinkCount).toBe(3);
        expect(comp.FilteredGroups.every(g => g.Items.every(i => i.Direction === 'incoming'))).toBe(true);
    });

    it('supports quick-unlinking an outgoing nullable FK link and emits RecordLinkModified', async () => {
        setupMocks();
        const setCalls: Array<{ field: string; value: unknown }> = [];
        let saveCalled = false;
        const recordWithNullableOutgoingFK = {
            IsSaved: true,
            PrimaryKey: CONTACT_PK,
            Get: (fieldName: string) => (fieldName === 'PrimaryOrderID' ? 'order-101' : null),
            Set: (fieldName: string, value: unknown) => {
                setCalls.push({ field: fieldName, value });
            },
            Save: async () => {
                saveCalled = true;
                return true;
            },
            EntityInfo: {
                Name: 'Contacts',
                DisplayNameOrName: 'Contacts',
                AllowUpdateAPI: true,
                Fields: [
                    {
                        Name: 'PrimaryOrderID',
                        DisplayNameOrName: 'Primary Order',
                        IsPrimaryKey: false,
                        AllowsNull: true,
                        AllowUpdateAPI: true,
                        RelatedEntity: 'Orders',
                        RelatedEntityFieldName: 'ID',
                        EntityIDFieldName: ''
                    }
                ]
            }
        } as unknown as BaseEntity;

        const fixture = renderComponentFixture(MjRecordLinksComponent, {
            declarations: [MjRecordLinksComponent, MjRecordLinkDirective, MjRecordPreviewPopoverComponent],
            inputs: { Record: recordWithNullableOutgoingFK, Mode: 'inline', AllowQuickUnlink: true }
        });

        await flushPromises();
        fixture.detectChanges();

        const comp = fixture.componentInstance;
        const modifiedEvents = capture(comp.RecordLinkModified);
        const outgoingGroup = comp.FilteredGroups.find(g => g.EntityName === 'Orders' && g.Items.some(i => i.Direction === 'outgoing'));
        expect(outgoingGroup).toBeDefined();
        const outgoingItem = outgoingGroup!.Items.find(i => i.Direction === 'outgoing')!;
        expect(outgoingItem.CanUnlink).toBe(true);

        const fakeMouseEvent = new MouseEvent('click');
        await comp.OnUnlinkItem(outgoingItem, fakeMouseEvent);
        fixture.detectChanges();

        expect(setCalls).toEqual([{ field: 'PrimaryOrderID', value: null }]);
        expect(saveCalled).toBe(true);
        expect(comp.OutgoingLinkCount).toBe(0);
        expect(modifiedEvents).toHaveLength(1);
        expect(modifiedEvents[0].Action).toBe('unlinked');
    });

    function setupEditableOrder() {
        const editableOrderEntityInfo = {
            Name: 'Orders',
            DisplayNameOrName: 'Orders',
            Icon: 'fa-solid fa-receipt',
            CanRead: true,
            AllowUpdateAPI: true,
            NameField: { Name: 'OrderNumber' },
            FirstPrimaryKey: { Name: 'ID' },
            PrimaryKeys: [{ Name: 'ID' }],
            Fields: [
                { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, ReadOnly: true, AllowUpdateAPI: false, TSType: EntityFieldTSType.String, MaxLength: 36 },
                { Name: 'OrderNumber', DisplayNameOrName: 'Order Number', IsPrimaryKey: false, ReadOnly: false, AllowUpdateAPI: true, TSType: EntityFieldTSType.String, MaxLength: 100 },
                { Name: 'Status', DisplayNameOrName: 'Status', IsPrimaryKey: false, ReadOnly: false, AllowUpdateAPI: true, TSType: EntityFieldTSType.String, MaxLength: 50, ValueListType: 'List', EntityFieldValues: [{ Value: 'Active' }, { Value: 'Shipped' }] }
            ]
        } as unknown as EntityInfo;

        const fakeOrderEntity = {
            InnerLoad: vi.fn().mockResolvedValue(true),
            Get: (fieldName: string) => fieldName === 'Status' ? 'Active' : 'ORD-1001',
            Set: vi.fn(),
            Save: vi.fn().mockResolvedValue(true),
            LatestResult: null
        };

        const mockProvider = {
            Entities: [editableOrderEntityInfo],
            EntityByName: (name: string) => (name === 'Orders' ? editableOrderEntityInfo : undefined),
            GetEntityObject: vi.fn().mockResolvedValue(fakeOrderEntity),
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'order-101', OrderNumber: 'ORD-1001', Status: 'Active' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            })
        } as unknown as IMetadataProvider;

        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(mockProvider);
        vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([editableOrderEntityInfo]);
        const runView = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [{ ID: 'order-101', OrderNumber: 'ORD-1001', Status: 'Active' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: ''
        });

        const inputs = { EntityName: 'Orders', RecordID: 'order-101', Provider: mockProvider, AnchorRect: PREVIEW_RECT, Visible: true };
        return { inputs, record: fakeOrderEntity, runView };
    }

    it('writes scalar fields and extra drafts supplied by BeforeQuickEditSave and emits RecordUpdated', async () => {
        const { inputs, record } = setupEditableOrder();
        const fixture = renderComponentFixture(MjRecordPreviewPopoverComponent, {
            declarations: [MjRecordPreviewPopoverComponent],
            inputs
        });

        const pop = fixture.componentInstance;
        const updatedEvents = capture(pop.RecordUpdated);

        await flushPromises();
        fixture.detectChanges();

        expect(pop.Summary).not.toBeNull();
        expect(pop.Summary!.CanEditRecord).toBe(true);

        pop.OnStartEdit(new MouseEvent('click'));
        expect(pop.IsEditing).toBe(true);
        expect(pop.EditDrafts['Status']).toBe('Active');

        pop.OnEditDraftInput('Status', 'Shipped');
        expect(pop.Summary?.Fields.some(field => field.FieldName === 'Phone')).toBe(false);
        pop.BeforeQuickEditSave.subscribe(args => { args.Drafts['Phone'] = '555-0199'; });
        await pop.OnSaveEdit(new MouseEvent('click'));
        fixture.detectChanges();

        expect(record.Set.mock.calls).toEqual([['Status', 'Shipped'], ['Phone', '555-0199']]);
        expect(pop.IsEditing).toBe(false);
        expect(updatedEvents).toHaveLength(1);
        expect(updatedEvents[0].EntityName).toBe('Orders');
        expect(updatedEvents[0].UpdatedFields).toEqual({ Status: 'Shipped', Phone: '555-0199' });
    });

    it('renders a subclass summary mutation on the next Angular check', async () => {
        const { inputs } = setupEditableOrder();
        const fixture = renderComponentFixture(CustomSummaryPreview, { inputs });
        await flushPromises();
        fixture.detectChanges();
        expect(query(fixture, '.mj-record-preview-title-link')?.textContent).toContain('Custom order title');
    });

    it('copies and positions a custom template without an L1 host', () => {
        vi.useFakeTimers();
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        try {
            const fixture = renderComponentFixture(CustomTemplatePreview, {
                inputs: { RecordID: 'order-101', AnchorRect: PREVIEW_RECT }
            });
            const pop = fixture.componentInstance;
            query(fixture, 'button')?.dispatchEvent(new MouseEvent('click'));
            expect(writeText).toHaveBeenCalledExactlyOnceWith('order-101');
            expect(pop.CopiedID).toBe(true);
            expect(pop.PopoverPositionStyle['z-index']).toBe('10050');
            vi.advanceTimersByTime(1499);
            expect(pop.CopiedID).toBe(true);
            vi.advanceTimersByTime(1);
            expect(pop.CopiedID).toBe(false);
        } finally {
            vi.unstubAllGlobals();
            vi.useRealTimers();
        }
    });

    async function openEditablePreview() {
        const { inputs, record, runView } = setupEditableOrder();
        TestBed.configureTestingModule({ declarations: [MjRecordPreviewPopoverComponent] });
        const service = TestBed.inject(MjRecordPreviewPopoverService);
        const original = {
            ...inputs, SourceID: 'original', HoverDelayMs: 0, OnRecordUpdated: vi.fn(),
            PrimaryKey: new CompositeKey([new KeyValuePair('ID', inputs.RecordID)])
        };
        service.RequestOpen(original);
        await flushPromises();
        const host = document.querySelector('mj-record-preview-popover');
        const pop = host && getDebugNode(host)?.injector.get(MjRecordPreviewPopoverComponent);
        if (!pop) throw new Error('Expected the service to mount the preview');
        const afterSave = capture(pop.AfterQuickEditSaved);
        const updates = capture(pop.RecordUpdated);
        pop.OnStartEdit(new MouseEvent('click'));
        pop.OnEditDraftInput('Status', 'Shipped');
        return { service, pop, original, record, runView, afterSave, updates };
    }

    it.each(['Save', 'refresh'])('delivers a committed edit to its originating link after dismissal during %s', async stage => {
        const { service, pop, original, record, runView, afterSave, updates } = await openEditablePreview();
        let resume!: () => void;
        const paused = new Promise<void>(resolve => { resume = resolve; });
        if (stage === 'Save') {
            record.Save.mockReturnValueOnce(paused.then(() => true));
        } else {
            runView.mockReturnValueOnce(paused.then(() => ({
                Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: ''
            })));
        }
        const saving = pop.OnSaveEdit();
        await flushPromises();
        expect(record.Save).toHaveBeenCalledOnce();
        expect(runView).toHaveBeenCalledTimes(stage === 'Save' ? 1 : 2);
        expect(updates).toHaveLength(0);
        service.CloseImmediately();
        const next = {
            ...original, SourceID: 'next', RecordID: 'order-102', OnRecordUpdated: vi.fn(),
            PrimaryKey: new CompositeKey([new KeyValuePair('ID', 'order-102')])
        };
        service.RequestOpen(next);
        resume();
        await saving;
        const expected = { EntityName: 'Orders', PrimaryKey: original.PrimaryKey, UpdatedFields: { Status: 'Shipped' } };
        expect(afterSave).toEqual([expected]);
        expect(updates).toEqual([expected]);
        expect(original.OnRecordUpdated).toHaveBeenCalledExactlyOnceWith(expected);
        expect(next.OnRecordUpdated).not.toHaveBeenCalled();
        expect(pop.Summary?.PrimaryKey).toBe(next.PrimaryKey);
        expect(service.ActiveSourceID).toBe('next');
    });

    it('routes overlapping saves of the same record to their own links in completion order', async () => {
        const { service, pop, original, record } = await openEditablePreview();
        let finishFirst!: (saved: boolean) => void;
        record.Save.mockReturnValueOnce(new Promise<boolean>(resolve => { finishFirst = resolve; }));
        const first = pop.OnSaveEdit();
        await flushPromises();
        expect(record.Save).toHaveBeenCalledOnce();
        service.CloseImmediately();

        const second = { ...original, SourceID: 'second', OnRecordUpdated: vi.fn() };
        service.RequestOpen(second);
        await flushPromises();
        pop.OnStartEdit(new MouseEvent('click'));
        pop.OnEditDraftInput('Phone', '555-0101');
        await pop.OnSaveEdit();
        expect(second.OnRecordUpdated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ UpdatedFields: { Phone: '555-0101' } }));
        expect(original.OnRecordUpdated).not.toHaveBeenCalled();
        finishFirst(true);
        await first;
        expect(original.OnRecordUpdated).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ UpdatedFields: { Status: 'Shipped' } }));
        expect(second.OnRecordUpdated).toHaveBeenCalledOnce();
    });

    it('releases failed saves and only forwards unmatched updates to a link with the same target', async () => {
        const { service, pop, original, record } = await openEditablePreview();
        record.Save.mockResolvedValueOnce(false);
        await pop.OnSaveEdit();
        service.CloseImmediately();
        const next = { ...original, SourceID: 'next', OnRecordUpdated: vi.fn() };
        service.RequestOpen(next);
        const update = { EntityName: original.EntityName, PrimaryKey: original.PrimaryKey, UpdatedFields: { Status: 'Shipped' } };
        pop.RecordUpdated.emit({ ...update, PrimaryKey: CONTACT_PK });
        pop.RecordUpdated.emit({ ...update, EntityName: 'Tasks' });
        pop.RecordUpdated.emit(update);
        expect(next.OnRecordUpdated).toHaveBeenCalledExactlyOnceWith(update);
        expect(original.OnRecordUpdated).not.toHaveBeenCalled();
    });

    it('renders Option A header actions, auto-spans wide fields (Email/Title), hides footer in read mode, and honors BeforeQuickEditSave.Cancel', async () => {
        const personEntityInfo = {
            Name: 'MJ_BizApps_Common: People',
            DisplayNameOrName: 'People',
            Icon: 'fa-solid fa-user',
            CanRead: true,
            AllowUpdateAPI: true,
            NameField: { Name: 'DisplayName' },
            FirstPrimaryKey: { Name: 'ID' },
            PrimaryKeys: [{ Name: 'ID' }],
            Fields: [
                { Name: 'ID', DisplayNameOrName: 'ID', IsPrimaryKey: true, ReadOnly: true, AllowUpdateAPI: false, TSType: EntityFieldTSType.String, MaxLength: 36 },
                { Name: 'DisplayName', DisplayNameOrName: 'Display Name', IsPrimaryKey: false, ReadOnly: false, AllowUpdateAPI: true, TSType: EntityFieldTSType.String, MaxLength: 100 },
                { Name: 'Email', DisplayNameOrName: 'Email', IsPrimaryKey: false, ReadOnly: false, AllowUpdateAPI: true, DefaultInView: true, TSType: EntityFieldTSType.String, MaxLength: 255 },
                { Name: 'Status', DisplayNameOrName: 'Status', IsPrimaryKey: false, ReadOnly: false, AllowUpdateAPI: true, DefaultInView: true, TSType: EntityFieldTSType.String, MaxLength: 50 },
                { Name: 'PersonType', DisplayNameOrName: 'Person Type', IsPrimaryKey: false, ReadOnly: false, AllowUpdateAPI: true, DefaultInView: true, TSType: EntityFieldTSType.String, MaxLength: 50 }
            ]
        } as unknown as EntityInfo;

        const mockProvider = {
            Entities: [personEntityInfo],
            EntityByName: (name: string) => (name === 'MJ_BizApps_Common: People' ? personEntityInfo : undefined),
            GetEntityObject: vi.fn(),
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{
                    ID: '9FAF6011-0000-0000-0000-00000000C577',
                    DisplayName: 'Mathieu Grantham',
                    Email: 'jerome.grantham.2004@creamery.org',
                    Status: 'Active',
                    PersonType: 'Staff'
                }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: ''
            })
        } as unknown as IMetadataProvider;

        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(mockProvider);
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [{
                ID: '9FAF6011-0000-0000-0000-00000000C577',
                DisplayName: 'Mathieu Grantham',
                Email: 'jerome.grantham.2004@creamery.org',
                Status: 'Active',
                PersonType: 'Staff'
            }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: ''
        });

        const fixture = renderComponentFixture(MjRecordPreviewPopoverComponent, {
            declarations: [MjRecordPreviewPopoverComponent],
            inputs: {
                EntityName: 'MJ_BizApps_Common: People',
                RecordID: '9FAF6011-0000-0000-0000-00000000C577',
                AnchorRect: { top: 100, bottom: 124, left: 100, right: 220, width: 120, height: 24 },
                Provider: mockProvider,
                Visible: true,
                AllowQuickEdit: true
            }
        });

        await flushPromises();
        fixture.detectChanges();

        const pop = fixture.componentInstance;
        expect(pop.Summary).not.toBeNull();
        const emailField = pop.Summary!.Fields.find(f => f.FieldName === 'Email');
        expect(emailField?.IsWide).toBe(true);

        // Read mode: no bottom footer bar; header actions and clickable title link are rendered
        expect(query(fixture, '.mj-record-preview-footer')).toBeNull();
        expect(query(fixture, '.mj-record-preview-quick-edit-btn')).not.toBeNull();
        expect(query(fixture, '.mj-record-preview-new-tab-btn')).not.toBeNull();

        const navEvents = capture(pop.Navigate);
        const titleLink = query(fixture, '.mj-record-preview-title-link') as HTMLButtonElement;
        expect(titleLink).not.toBeNull();
        const primaryClick = vi.spyOn(pop, 'OnTitleClick');
        const middleClick = vi.spyOn(pop, 'OnTitleAuxClick');
        const copyClick = vi.spyOn(pop, 'OnCopyRecordID');
        titleLink.click();
        expect(primaryClick).toHaveBeenCalledOnce();
        expect(navEvents).toHaveLength(1);
        expect(navEvents[0]).toMatchObject({ Kind: 'record', OpenInNewTab: false });
        titleLink.dispatchEvent(new MouseEvent('auxclick', { button: 1 }));
        expect(middleClick).toHaveBeenCalledOnce();
        expect(navEvents[1]).toMatchObject({ Kind: 'record', OpenInNewTab: true });
        (query(fixture, '.mj-record-preview-copy-id') as HTMLButtonElement).click();
        expect(copyClick).toHaveBeenCalledOnce();

        // Enter Edit mode -> contextual footer bar appears
        pop.OnStartEdit(new MouseEvent('click'));
        fixture.detectChanges();
        expect(query(fixture, '.mj-record-preview-footer')).not.toBeNull();

        // Cancel save via BeforeQuickEditSave
        const sub = pop.BeforeQuickEditSave.subscribe(args => {
            args.Cancel = true;
            pop.EditErrorMessage = 'Custom validation blocked save';
        });
        await pop.OnSaveEdit(new MouseEvent('click'));
        expect(query(fixture, '.mj-record-preview-error')?.textContent).toBe('Custom validation blocked save');
        expect(mockProvider.GetEntityObject).not.toHaveBeenCalled();
        expect(pop.IsEditing).toBe(true);
        sub.unsubscribe();

        // Native L1 events round-trip through the Angular adapter without replacing the editor.
        const email = query(fixture, '[aria-label="Edit Email"]');
        if (!(email instanceof HTMLInputElement)) throw new Error('Expected a mounted email input');
        email.focus();
        email.value = 'new@example.com';
        email.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();
        expect(pop.EditDrafts.Email).toBe(email.value);
        expect(document.activeElement).toBe(email);

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        expect(pop.IsEditing).toBe(false);
        expect(pop.Visible).toBe(true);
        expect(query(fixture, '.mj-record-preview-footer')).toBeNull();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        expect(pop.Visible).toBe(false);
        expect(query(fixture, '.mj-record-preview-popover')).toBeNull();
    });

    it('resolves custom MjRecordPreviewPopoverComponent subclasses registered in ClassFactory (entity-specific, wildcard, and global)', () => {
        class GlobalCustomPreviewPopover extends MjRecordPreviewPopoverComponent {}
        class SchemaWildcardPreviewPopover extends MjRecordPreviewPopoverComponent {}
        class PersonSpecificPreviewPopover extends MjRecordPreviewPopoverComponent {}

        const cf = MJGlobal.Instance.ClassFactory;
        const regs = (cf as unknown as { _registrations: Array<unknown> })._registrations;
        const initialLen = regs.length;

        try {
            cf.Register(MjRecordPreviewPopoverComponent, GlobalCustomPreviewPopover, null, 1);
            cf.Register(MjRecordPreviewPopoverComponent, SchemaWildcardPreviewPopover, 'MJ_BizApps_Common:*', 1);
            cf.Register(MjRecordPreviewPopoverComponent, PersonSpecificPreviewPopover, 'MJ_BizApps_Common: People', 1);

            // 1. Exact entity key match wins for MJ_BizApps_Common: People
            expect(ResolveRecordPreviewPopoverType('MJ_BizApps_Common: People')).toBe(PersonSpecificPreviewPopover);

            // 2. Wildcard pattern match wins for other MJ_BizApps_Common entities
            expect(ResolveRecordPreviewPopoverType('MJ_BizApps_Common: Organizations')).toBe(SchemaWildcardPreviewPopover);

            // 3. Global unkeyed registration wins for other entities
            expect(ResolveRecordPreviewPopoverType('Orders')).toBe(GlobalCustomPreviewPopover);
        } finally {
            regs.splice(initialLen);
            (cf as unknown as { _registrationCache?: Map<string, unknown>; _indexedRegistrationsRef?: unknown })._registrationCache?.clear();
            (cf as unknown as { _indexedRegistrationsRef: unknown })._indexedRegistrationsRef = null;
        }
    });
});
