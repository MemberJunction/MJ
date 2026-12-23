import { describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { BaseEntity, BaseEntityResult, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { KanbanBeforeCardMoveEvent } from '@memberjunction/ng-kanban';
import { MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { Capture, CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { ViewingRecord } from '@memberjunction/viewing-core';
import { EntityViewerModule } from '../../../module';
import { KanbanViewConfig } from './kanban-view-prop-sheet.component';
import { KanbanViewRendererComponent } from './kanban-view-renderer.component';

class FakeTaskEntity extends BaseEntity {
    public readonly LoadFromDataSpy = vi.fn().mockImplementation(async (data: ViewingRecord) => {
        this.Hydrate(data);
        return true;
    });
    public readonly SaveSpy: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
    private readonly latestResultMessage: string;

    constructor(entity: EntityInfo, saveResult = true, latestResultMessage = '') {
        super(entity);
        this.SaveSpy = vi.fn<() => Promise<boolean>>().mockResolvedValue(saveResult);
        this.latestResultMessage = latestResultMessage;
    }

    public override async LoadFromData(data: ViewingRecord): Promise<boolean> {
        return this.LoadFromDataSpy(data);
    }

    public override CheckPermissions(): boolean {
        return true;
    }

    public override async Save(): Promise<boolean> {
        return this.SaveSpy();
    }

    public override get LatestResult(): BaseEntityResult {
        return new BaseEntityResult(false, this.latestResultMessage, 'update');
    }
}

function buildTaskEntity(
    options: {
        canUpdateEntity?: boolean;
        canCreateEntity?: boolean;
        statusReadable?: boolean;
        statusEditable?: boolean;
        priorityEditable?: boolean;
    } = {},
): EntityInfo {
    const canUpdateEntity = options.canUpdateEntity ?? true;
    const canCreateEntity = options.canCreateEntity ?? true;
    const statusReadable = options.statusReadable ?? true;
    const statusEditable = options.statusEditable ?? true;
    const priorityEditable = options.priorityEditable ?? true;

    const entity = new EntityInfo({
        ID: 'E0000099-0000-0000-0000-000000000099',
        Name: 'Project Tasks',
        Status: 'Active',
        BaseTable: 'ProjectTask',
        BaseView: 'vwProjectTasks',
        AllowUpdateAPI: canUpdateEntity,
        AllowCreateAPI: canCreateEntity,
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
            {
                ID: 'F2',
                Name: 'Name',
                Type: 'nvarchar',
                Length: 200,
                AllowsNull: false,
                IsNameField: true,
                AllowUpdateAPI: true,
                Sequence: 1,
            },
            {
                ID: 'F3',
                Name: 'Status',
                Type: 'nvarchar',
                Length: 50,
                AllowsNull: false,
                DefaultInView: true,
                AllowUpdateAPI: statusEditable,
                ValueListType: 'List',
                Sequence: 2,
                EntityFieldValues: [
                    { Value: 'Backlog', Sequence: 1 },
                    { Value: 'In Progress', Sequence: 2 },
                    { Value: 'Done', Sequence: 3 },
                ],
            },
            {
                ID: 'F4',
                Name: 'Priority',
                Type: 'nvarchar',
                Length: 20,
                AllowsNull: true,
                AllowUpdateAPI: priorityEditable,
                ValueListType: 'List',
                EntityFieldValues: [
                    { Value: 'High', Sequence: 1 },
                    { Value: 'Medium', Sequence: 2 },
                    { Value: 'Low', Sequence: 3 },
                ],
                Sequence: 3,
            },
            { ID: 'F5', Name: 'TotalAmount', Type: 'money', AllowsNull: true, AllowUpdateAPI: true, Sequence: 4 },
            { ID: 'F6', Name: 'OwnerName', Type: 'nvarchar', Length: 100, AllowsNull: true, AllowUpdateAPI: true, Sequence: 5 },
            { ID: 'F7', Name: 'PercentComplete', Type: 'int', AllowsNull: true, AllowUpdateAPI: true, Sequence: 6 },
        ],
    });

    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
        ID: 'perm-1',
        Entity: entity,
        User: makeFakeUser(),
        CanCreate: canCreateEntity,
        CanRead: true,
        CanUpdate: canUpdateEntity,
        CanDelete: false,
    });

    if (!statusReadable) {
        entity.EnableFieldLevelSecurity = true;
        vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['Status']));
    }
    const deniedUpdate = new Set<string>();
    if (!statusEditable) deniedUpdate.add('Status');
    if (!priorityEditable) deniedUpdate.add('Priority');
    if (deniedUpdate.size > 0) {
        vi.spyOn(entity, 'GetDeniedUpdateFields').mockReturnValue(deniedUpdate);
    }

    return entity;
}

function makeFakeUser(): UserInfo {
    return new UserInfo(undefined, { ID: 'user-1', Name: 'Test Lead', Email: 'lead@example.com' });
}

const SAMPLE_RECORDS = [
    { ID: 't1', Name: 'Draft PRD', Status: 'Backlog', Priority: 'High', TotalAmount: 15000, OwnerName: 'Maya Chen', PercentComplete: 25 },
    { ID: 't2', Name: 'Build API', Status: 'In Progress', Priority: 'Medium', TotalAmount: 27500, OwnerName: 'Devon Lee', PercentComplete: 60 },
    { ID: 't3', Name: 'Ship MVP', Status: 'Done', Priority: 'Low', TotalAmount: 12000, OwnerName: 'Alex Kim', PercentComplete: 100 },
];

function renderKanban(
    config: KanbanViewConfig = { groupByField: 'Status', titleField: 'Name', badgeField: 'Priority' },
    entity = buildTaskEntity(),
    records: ViewingRecord[] = SAMPLE_RECORDS.map((r) => ({ ...r })),
    provider?: IMetadataProvider,
): ComponentFixture<KanbanViewRendererComponent> {
    return RenderComponentFixture(KanbanViewRendererComponent, {
        imports: [EntityViewerModule],
        setup: (_instance, ref) => {
            if (provider) {
                ref.setInput('Provider', provider);
            }
            ref.setInput('entity', entity);
            ref.setInput('records', records);
            ref.setInput('config', config);
        },
    });
}

describe('KanbanViewRendererComponent (DOM)', () => {
    it('renders columns ordered by EntityFieldValues and places cards cleanly', () => {
        const fixture = renderKanban();
        const titles = QueryAll(fixture, '.mj-kanban-column .column-title').map((el) => el.textContent?.trim());
        expect(titles).toEqual(['Backlog', 'In Progress', 'Done']);
        const cardTitles = QueryAll(fixture, '.mj-kanban-card .card-title').map((el) => el.textContent?.trim());
        expect(cardTitles).toEqual(['Draft PRD', 'Build API', 'Ship MVP']);
    });

    it('shares the board decision across projected cards and rechecks on the next render', () => {
        const entity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        const provider = CreateFakeProvider({ entities: [entity] });
        (provider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        const fixture = renderKanban({ groupByField: 'Status' }, entity, SAMPLE_RECORDS, provider);
        const component = fixture.componentInstance;
        const readOnly = vi.spyOn(component, 'IsBoardReadOnly', 'get');
        const checkboxes = () => QueryAll(fixture, '.mj-kanban-card-checkbox');
        try {
            component.records = SAMPLE_RECORDS.slice(0, 1);
            fixture.detectChanges();
            expect(checkboxes()).toHaveLength(1);
            const calls = readOnly.mock.calls.length;
            expect(calls).toBeGreaterThan(0);

            readOnly.mockClear();
            component.records = SAMPLE_RECORDS;
            fixture.detectChanges();
            expect(checkboxes()).toHaveLength(SAMPLE_RECORDS.length);
            expect(readOnly).toHaveBeenCalledTimes(calls);

            component.entity = buildTaskEntity({ canUpdateEntity: true, statusEditable: false });
            fixture.detectChanges();
            expect(checkboxes()).toHaveLength(0);
            component.entity = entity;
            fixture.detectChanges();
            expect(checkboxes()).toHaveLength(SAMPLE_RECORDS.length);
            component.config = { groupByField: 'Status', allowCardDrag: false };
            fixture.detectChanges();
            expect(checkboxes()).toHaveLength(0);
        } finally {
            readOnly.mockRestore();
        }
    });

    it('uses the current currency and precision for each lane, cell and column on rebuild', () => {
        const config = {
            groupByField: 'Status', swimlaneField: 'Priority', summaryField: 'TotalAmount',
            summaryFormat: 'currency', currencyCode: 'EUR',
        } satisfies KanbanViewConfig & { currencyCode: string };
        const records = SAMPLE_RECORDS.map((r, i) => ({ ...r, TotalAmount: [99.25, -100, -0.25][i] }));
        const component = renderKanban(config, buildTaskEntity(), records).componentInstance;
        const summaries = () => [
            ...component.BoardColumns.map(c => c.Summary),
            ...component.BoardSwimlanes.flatMap(l => [l.Summary, ...Object.values(l.ColumnSummaries ?? {})]),
        ].map(s => s?.FormattedValue);
        expect(component.BoardSwimlanes.length).toBeGreaterThan(0);
        expect(summaries().filter(v => v === '€99.25')).toHaveLength(3);
        expect(summaries()).toContain('-€100');
        const dollars = { ...config, currencyCode: 'USD' };
        component.config = dollars;
        expect(summaries().filter(v => v === '$99.25')).toHaveLength(3);
        expect(summaries()).not.toContain('€99.25');
    });

    it('rechecks smart fields on a rebuild and uses one set of choices across cards', () => {
        const entity = buildTaskEntity();
        const provider = CreateFakeProvider({ entities: [entity] });
        const user = makeFakeUser();
        (provider as { CurrentUser: UserInfo }).CurrentUser = user;
        entity.EnableFieldLevelSecurity = true;
        const denied = vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set<string>());
        const fixture = renderKanban({ groupByField: 'Status' }, entity, SAMPLE_RECORDS, provider);
        const component = fixture.componentInstance;
        const groupField = vi.spyOn(component, 'EffectiveGroupByField', 'get');
        try {
            component.records = SAMPLE_RECORDS.slice(0, 1);
            const firstReads = groupField.mock.calls.length;
            expect(component.BoardCards[0].AvatarLabel).toBe('Maya Chen');
            groupField.mockClear();
            component.records = SAMPLE_RECORDS;
            expect(groupField).toHaveBeenCalledTimes(firstReads);
            expect(component.BoardCards.map(c => c.AvatarText)).toEqual(['MC', 'DL', 'AK']);
            denied.mockReturnValue(new Set(['ownername']));
            component.records = [...SAMPLE_RECORDS];
            expect(component.BoardCards.every(c => !c.AvatarLabel && !c.AvatarText)).toBe(true);
            expect(denied).toHaveBeenCalledWith(user);
        } finally {
            groupField.mockRestore();
            denied.mockRestore();
        }
    });

    it.each<'field-security' | 'record-name-template'>(['field-security', 'record-name-template'])(
        'never picks a %s-withheld column as a smart subtitle, badge, due date or avatar field',
        (kind) => {
            const entityId = 'E0000098-0000-0000-0000-000000000098';
            const entity = new EntityInfo({
                ID: entityId,
                Name: 'Field Visits',
                Status: 'Active',
                BaseTable: 'FieldVisit',
                BaseView: 'vwFieldVisits',
                EnableFieldLevelSecurity: kind === 'field-security',
                Fields: [
                    { ID: 'V1', EntityID: entityId, Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
                    { ID: 'V2', EntityID: entityId, Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
                    { ID: 'V3', EntityID: entityId, Name: 'Status', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 2 },
                    { ID: 'V4', EntityID: entityId, Name: 'CustomerName', Type: 'nvarchar', Length: 100, AllowsNull: true, DefaultInView: true, Sequence: 3 },
                    { ID: 'V5', EntityID: entityId, Name: 'Priority', Type: 'nvarchar', Length: 20, AllowsNull: true, Sequence: 4 },
                    { ID: 'V6', EntityID: entityId, Name: 'DueDate', Type: 'datetime', AllowsNull: true, Sequence: 5 },
                    { ID: 'V7', EntityID: entityId, Name: 'OwnerName', Type: 'nvarchar', Length: 100, AllowsNull: true, Sequence: 6 },
                ],
            });
            const withheld = new Set(['customername', 'priority', 'duedate', 'ownername']);
            if (kind === 'field-security') {
                vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(withheld);
            } else {
                Object.defineProperty(entity, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
                vi.spyOn(entity, 'GetRecordNameWithheldFields').mockReturnValue(withheld);
            }
            const provider = CreateFakeProvider({ entities: [entity] });
            (provider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
            const records = [{ ID: 'v1', Name: 'Site survey', Status: 'Open', CustomerName: 'Acme', Priority: 'High', DueDate: '2026-12-01', OwnerName: 'Maya Chen' }];
            const component = renderKanban({ groupByField: 'Status' }, entity, records, provider).componentInstance;

            const display = (component as unknown as { resolveCardDisplay(e: EntityInfo): { Subtitle?: string; Badge?: string; DueDate?: string; Avatar?: string } })
                .resolveCardDisplay(entity);

            expect(display.Subtitle).toBeUndefined();
            expect(display.Badge).toBeUndefined();
            expect(display.DueDate).toBeUndefined();
            expect(display.Avatar).toBeUndefined();
        },
    );

    it('keeps both currency precisions and local calendar dates across configuration changes', () => {
        const config = {
            groupByField: 'Status', dueDateField: 'Due', summaryField: 'TotalAmount',
            summaryFormat: 'currency', currencyCode: 'EUR',
        } satisfies KanbanViewConfig & { currencyCode: string };
        const dates = ['2025-03-01T02:00:00Z', 'invalid', '2025-03-01T02:00:00Z'];
        const records = SAMPLE_RECORDS.map((r, i) => ({ ...r, TotalAmount: [99.25, -100, -0.25][i], Due: dates[i] }));
        const fixture = renderKanban(config, buildTaskEntity(), records);
        const component = fixture.componentInstance;
        expect(component.BoardCards.map(c => c.MetricText)).toEqual(['€99.25', '-€100', '-€0.25']);
        const date = new Date(dates[0]).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        expect(component.BoardCards.map(c => c.DueDateText)).toEqual([date, undefined, date]);
        const changed = { ...config, currencyCode: 'USD', dueDateField: '' };
        component.config = changed;
        expect(component.BoardCards.map(c => c.MetricText)).toEqual(['$99.25', '-$100', '-$0.25']);
        expect(component.BoardCards.every(c => !c.DueDateText)).toBe(true);
    });

    it('emits recordSelected on card click and recordOpened on double-click', () => {
        const fixture = renderKanban();
        const selected = Capture(fixture.componentInstance.recordSelected);
        const opened = Capture(fixture.componentInstance.recordOpened);
        const card = Query(fixture, '.mj-kanban-card') as HTMLElement;
        card.click();
        card.dispatchEvent(new MouseEvent('dblclick'));
        expect(selected).toHaveLength(1);
        expect((selected[0] as ViewingRecord)['Name']).toBe('Draft PRD');
        expect(opened).toHaveLength(1);
        expect((opened[0] as ViewingRecord)['Name']).toBe('Draft PRD');
    });

    it('persists FLS-permitted drag moves via provider entity save', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        const fakeTask = new FakeTaskEntity(taskEntity, true);
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            const entityObj: BaseEntity = fakeTask;
            return entityObj as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const movedCard = fixture.componentInstance.BoardCards[0];
        await fixture.componentInstance.OnCardMoved({
            Card: movedCard,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
        });
        fixture.detectChanges();

        expect(fakeTask.LoadFromDataSpy).toHaveBeenCalledTimes(1);
        expect(fakeTask.Fields.find((f) => f.Name === 'Status')?.Value).toBe('Done');
        expect(fakeTask.SaveSpy).toHaveBeenCalledTimes(1);
        expect(fixture.componentInstance.ErrorBanner).toBeNull();
        const doneCol = fixture.componentInstance.Projection.Columns.find((c) => c.Key === 'Done');
        expect(doneCol?.Count).toBe(2);
    });

    it('rolls back card move and displays alert when FLS or save denies mutation', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        const fakeTask = new FakeTaskEntity(taskEntity, false, 'Field Status is read-only by FLS policy');
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            const entityObj: BaseEntity = fakeTask;
            return entityObj as T;
        };

        const records = SAMPLE_RECORDS.map((r) => ({ ...r }));
        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            records,
            fakeProvider,
        );

        const movedCard = fixture.componentInstance.BoardCards[0];
        await fixture.componentInstance.OnCardMoved({
            Card: movedCard,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
        });
        fixture.detectChanges();

        expect(records[0]['Status']).toBe('Backlog');
        const backlogCol = fixture.componentInstance.Projection.Columns.find((c) => c.Key === 'Backlog');
        expect(backlogCol?.Count).toBe(1);
        expect(fixture.componentInstance.ErrorBanner).toContain('Field Status is read-only');
        expect(Query(fixture, '.kanban-error-banner')).not.toBeNull();
    });

    it('marks board read-only and blocks drag before persistence when FLS denies Status updates', async () => {
        const getEntityMock = vi.fn();
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: false });
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = getEntityMock;

        const records = SAMPLE_RECORDS.map((r) => ({ ...r }));
        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            records,
            fakeProvider,
        );

        expect(fixture.componentInstance.IsBoardReadOnly).toBe(true);
        const movedCard = fixture.componentInstance.BoardCards[0];
        await fixture.componentInstance.OnCardMoved({
            Card: movedCard,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
        });
        fixture.detectChanges();

        expect(getEntityMock).not.toHaveBeenCalled();
        expect(records[0]['Status']).toBe('Backlog');
        expect(fixture.componentInstance.ErrorBanner).toContain('Cannot update');
    });

    it('emits updated config from prop sheet groupBy change', () => {
        const fixture = renderKanban();
        const changes = Capture(fixture.componentInstance.configChanged);
        fixture.componentInstance.ToggleSettings();
        fixture.detectChanges();

        const groupDropdownDe = fixture.debugElement.query(By.css('[data-testid="kanban-group-field-select"]'));
        expect(groupDropdownDe).not.toBeNull();
        const groupDropdown = groupDropdownDe.componentInstance as MJDropdownComponent;
        expect(groupDropdown.Filterable).toBe(true);
        groupDropdown.ValueChange.emit('Priority');
        fixture.detectChanges();

        expect(changes).toHaveLength(1);
        expect((changes[0] as KanbanViewConfig).groupByField).toBe('Priority');
    });

    it('renders swimlanes, column summaries, WIP over-limit chip, avatar & progress bar', () => {
        const extraRecords = [
            ...SAMPLE_RECORDS,
            { ID: 't4', Name: 'Extra Backlog Task', Status: 'Backlog', Priority: 'High', TotalAmount: 5000, OwnerName: 'Maya Chen', PercentComplete: 10 },
        ];
        const fixture = renderKanban(
            {
                groupByField: 'Status',
                swimlaneField: 'Priority',
                summaryField: 'TotalAmount',
                summaryOp: 'sum',
                summaryFormat: 'currency',
                wipLimits: { Backlog: 1 },
                avatarField: 'OwnerName',
                progressField: 'PercentComplete',
                priorityField: 'Priority',
            },
            buildTaskEntity(),
            extraRecords,
        );

        expect(QueryAll(fixture, '.mj-kanban-swimlane')).toHaveLength(3);
        expect(Query(fixture, '.kanban-wip-alert-chip')?.textContent).toContain('1 Column Over WIP');
        expect(Query(fixture, '.kanban-kpi-chip')?.textContent).toContain('$59,500');
        expect(QueryAll(fixture, '.kv-card-avatar').length).toBeGreaterThan(0);
        expect(QueryAll(fixture, '.kv-progress-bar').length).toBeGreaterThan(0);
    });

    it('vetoes cross-swimlane drag via BeforeCardMove when swimlaneField is FLS read-only', () => {
        const taskEntity = buildTaskEntity({ statusEditable: true, priorityEditable: false });
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();

        const fixture = renderKanban(
            { groupByField: 'Status', swimlaneField: 'Priority', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const card = fixture.componentInstance.BoardCards[0];
        const before = new KanbanBeforeCardMoveEvent(card, 'Backlog', 'Backlog', 'High', 'Low');
        fixture.componentInstance.OnBeforeCardMove(before);
        fixture.detectChanges();

        expect(before.Cancel).toBe(true);
        expect(fixture.componentInstance.ErrorBanner).toContain('Priority');
    });

    it('supports inline quick-add creating and persisting a new entity record', async () => {
        const taskEntity = buildTaskEntity({ canCreateEntity: true, canUpdateEntity: true });
        const createdFake = new FakeTaskEntity(taskEntity, true);
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            const entityObj: BaseEntity = createdFake;
            return entityObj as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name', enableQuickAdd: true },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        await fixture.componentInstance.OnQuickAdd({ ColumnKey: 'Backlog', Title: 'Verify Cold-Chain SLA' });
        fixture.detectChanges();

        expect(createdFake.SaveSpy).toHaveBeenCalledTimes(1);
        expect(createdFake.Fields.find((f) => f.Name === 'Name')?.Value).toBe('Verify Cold-Chain SLA');
        expect(createdFake.Fields.find((f) => f.Name === 'Status')?.Value).toBe('Backlog');
        expect(fixture.componentInstance.Projection.TotalRecords).toBe(4);
    });

    it('displays floating batch bar when cards are selected and clears selection', () => {
        const fixture = renderKanban({ groupByField: 'Status', titleField: 'Name' });
        fixture.componentInstance.OnSelectedIDsChange(['t1', 't2']);
        fixture.detectChanges();

        const batchBar = Query(fixture, '.kanban-batch-bar');
        expect(batchBar).not.toBeNull();
        expect(batchBar?.textContent).toContain('2 selected');

        fixture.componentInstance.ClearSelection();
        fixture.detectChanges();
        expect(Query(fixture, '.kanban-batch-bar')).toBeNull();
    });

    it('P0 #4: persists cross-column + cross-swimlane drag via a SINGLE atomic save from the unmutated original snapshot', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true, priorityEditable: true });
        const fakeTask = new FakeTaskEntity(taskEntity, true);
        const getEntitySpy = vi.fn().mockImplementation(async <T extends BaseEntity>(): Promise<T> => {
            const entityObj: BaseEntity = fakeTask;
            return entityObj as T;
        });
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = getEntitySpy;

        const fixture = renderKanban(
            { groupByField: 'Status', swimlaneField: 'Priority', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const card = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        expect(card).toBeDefined();
        await fixture.componentInstance.OnCardMoved({
            Card: card,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
            FromSwimlane: 'High',
            ToSwimlane: 'Low',
        });
        fixture.detectChanges();

        expect(getEntitySpy).toHaveBeenCalledTimes(1);
        expect(fakeTask.LoadFromDataSpy).toHaveBeenCalledTimes(1);
        // Hydrated from the UNMUTATED original snapshot before applying the patch
        expect(fakeTask.LoadFromDataSpy.mock.calls[0][0]).toMatchObject({
            ID: 't1',
            Status: 'Backlog',
            Priority: 'High',
        });
        expect(fakeTask.Fields.find((f) => f.Name === 'Status')?.Value).toBe('Done');
        expect(fakeTask.Fields.find((f) => f.Name === 'Priority')?.Value).toBe('Low');
        expect(fakeTask.SaveSpy).toHaveBeenCalledTimes(1);
        expect(fixture.componentInstance.ErrorBanner).toBeNull();
    });

    it('P0 #4: rolls back ONLY the failed card on concurrent moves without wiping other cards', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true, priorityEditable: true });
        let resolveFirstSave!: (ok: boolean) => void;
        let callIndex = 0;

        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            const idx = callIndex++;
            const entityObj = new FakeTaskEntity(taskEntity, true, 'Owner swimlane validation failed');
            if (idx === 0) {
                entityObj.SaveSpy.mockImplementation(
                    () => new Promise<boolean>((resolve) => { resolveFirstSave = resolve; }),
                );
            }
            return entityObj as unknown as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', swimlaneField: 'Priority', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const cardA = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        const cardB = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Build API')!;
        expect(cardA).toBeDefined();
        expect(cardB).toBeDefined();

        // Start Card A move (remains in flight)
        const moveAPromise = fixture.componentInstance.OnCardMoved({
            Card: cardA,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
            FromSwimlane: 'High',
            ToSwimlane: 'Low',
        });

        // While Card A is saving, move Card B and let it succeed
        await fixture.componentInstance.OnCardMoved({
            Card: cardB,
            FromColumn: 'In Progress',
            ToColumn: 'Done',
            FromSwimlane: 'Medium',
            ToSwimlane: 'Medium',
        });

        // Now fail Card A's save
        resolveFirstSave(false);
        await moveAPromise;
        fixture.detectChanges();

        const liveRecords = fixture.componentInstance.records as ViewingRecord[];
        const recA = liveRecords.find((r) => r['ID'] === 't1')!;
        const recB = liveRecords.find((r) => r['ID'] === 't2')!;
        // Card A rolled back to original values; Card B's concurrent move is preserved!
        expect(recA['Status']).toBe('Backlog');
        expect(recA['Priority']).toBe('High');
        expect(recB['Status']).toBe('Done');
        expect(fixture.componentInstance.ErrorBanner).toContain('Owner swimlane validation failed');
    });

    it('P1 #9: formats currency summaries safely without throwing when currencyCode is invalid', () => {
        const fixture = renderKanban(
            {
                groupByField: 'Status',
                summaryField: 'TotalAmount',
                summaryOp: 'sum',
                summaryFormat: 'currency',
                currencyCode: '$',
            } as KanbanViewConfig,
            buildTaskEntity(),
            SAMPLE_RECORDS.map((r) => ({ ...r })),
        );
        expect(fixture.componentInstance.FormattedBoardSummary).toContain('$');
        expect(Query(fixture, '.kanban-kpi-chip')?.textContent).toContain('$54,500');
    });

    it('P1-D: rolls back optimistic move and resets IsSavingMove when provider save promise rejects', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            const rejecting = new FakeTaskEntity(taskEntity, true);
            rejecting.SaveSpy.mockRejectedValue(new Error('Network timeout during save'));
            return rejecting as unknown as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const card = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        await fixture.componentInstance.OnCardMoved({
            Card: card,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
        });
        fixture.detectChanges();

        const liveRecords = fixture.componentInstance.records as ViewingRecord[];
        expect(liveRecords.find((r) => r['ID'] === 't1')?.['Status']).toBe('Backlog');
        expect(fixture.componentInstance.IsSavingMove).toBe(false);
        expect(fixture.componentInstance.ErrorBanner).toContain('Network timeout during save');
    });

    it('P1-D: older failed move on card X never reverts a newer successful move on card X', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        let resolveFirstSave!: (ok: boolean) => void;
        let callIndex = 0;

        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            callIndex++;
            const entityObj = new FakeTaskEntity(taskEntity, true, 'Stale first move failed');
            if (callIndex === 1) {
                entityObj.SaveSpy.mockImplementation(
                    () => new Promise<boolean>((resolve) => { resolveFirstSave = resolve; }),
                );
            }
            return entityObj as unknown as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const initialCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        // Move #1: Backlog -> In Progress (stays in flight)
        const firstMovePromise = fixture.componentInstance.OnCardMoved({
            Card: initialCard,
            FromColumn: 'Backlog',
            ToColumn: 'In Progress',
        });

        // Move #2 on SAME card: In Progress -> Done (completes & succeeds before Move #1 settles)
        const updatedCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        await fixture.componentInstance.OnCardMoved({
            Card: updatedCard,
            FromColumn: 'In Progress',
            ToColumn: 'Done',
        });

        // Move #1 now fails — must NOT overwrite Move #2's 'Done' state!
        resolveFirstSave(false);
        await firstMovePromise;
        fixture.detectChanges();

        const liveRecords = fixture.componentInstance.records as ViewingRecord[];
        expect(liveRecords.find((r) => r['ID'] === 't1')?.['Status']).toBe('Done');
        expect(fixture.componentInstance.ErrorBanner).toBeNull();
    });

    it('P1-D: case-sensitive non-UUID PK matching keeps record "A" and record "a" isolated on drag', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> =>
            new FakeTaskEntity(taskEntity, true) as unknown as T;

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            [
                { ID: 'A', Name: 'Upper A', Status: 'Backlog', Priority: 'High', TotalAmount: 100, OwnerName: 'Alice', PercentComplete: 25 },
                { ID: 'a', Name: 'Lower a', Status: 'Backlog', Priority: 'Low', TotalAmount: 50, OwnerName: 'Bob', PercentComplete: 10 },
            ],
            fakeProvider,
        );

        const upperCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Upper A')!;
        await fixture.componentInstance.OnCardMoved({
            Card: upperCard,
            FromColumn: 'Backlog',
            ToColumn: 'Done',
        });
        fixture.detectChanges();

        const liveRecords = fixture.componentInstance.records as ViewingRecord[];
        expect(liveRecords.find((r) => r['ID'] === 'A')?.['Status']).toBe('Done');
        expect(liveRecords.find((r) => r['ID'] === 'a')?.['Status']).toBe('Backlog');
    });

    it('P1-1: two overlapping rejected moves (Backlog -> In Progress -> Done) roll back to last confirmed value Backlog', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        let resolveMove1!: (ok: boolean) => void;
        let resolveMove2!: (ok: boolean) => void;
        const move1Save = new Promise<boolean>((resolve) => { resolveMove1 = resolve; });
        const move2Save = new Promise<boolean>((resolve) => { resolveMove2 = resolve; });
        let callIndex = 0;

        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            callIndex++;
            const idx = callIndex;
            const entityObj = new FakeTaskEntity(taskEntity, true, `Move ${idx} rejected`);
            entityObj.SaveSpy.mockImplementation(() => (idx === 1 ? move1Save : move2Save));
            return entityObj as unknown as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const initialCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        // Move 1: Backlog -> In Progress (in flight)
        const move1 = fixture.componentInstance.OnCardMoved({
            Card: initialCard,
            FromColumn: 'Backlog',
            ToColumn: 'In Progress',
        });

        // Move 2 (overlapping): In Progress -> Done (in flight)
        const intermediateCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        expect(intermediateCard.ColumnKey).toBe('In Progress');
        const move2 = fixture.componentInstance.OnCardMoved({
            Card: intermediateCard,
            FromColumn: 'In Progress',
            ToColumn: 'Done',
        });

        // Reject Move 2 FIRST, then reject Move 1
        resolveMove2(false);
        await move2;
        resolveMove1(false);
        await move1;
        fixture.detectChanges();

        const liveRecords = fixture.componentInstance.records as ViewingRecord[];
        expect(liveRecords.find((r) => r['ID'] === 't1')?.['Status']).toBe('Backlog');
        expect(fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')?.ColumnKey).toBe('Backlog');
    });

    it('P1-3 (Mixed Out-of-Order Drag): Move 2 rejects first then Move 1 succeeds -> reconciles displayed card to Move 1 confirmed column', async () => {
        const taskEntity = buildTaskEntity({ canUpdateEntity: true, statusEditable: true });
        let resolveMove1!: (ok: boolean) => void;
        let resolveMove2!: (ok: boolean) => void;
        const move1Save = new Promise<boolean>((resolve) => { resolveMove1 = resolve; });
        const move2Save = new Promise<boolean>((resolve) => { resolveMove2 = resolve; });
        let callIndex = 0;

        const fakeProvider = CreateFakeProvider({ entities: [taskEntity] });
        (fakeProvider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
        fakeProvider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
            callIndex++;
            const idx = callIndex;
            const entityObj = new FakeTaskEntity(taskEntity, true, idx === 2 ? 'Move 2 rejected' : '');
            entityObj.SaveSpy.mockImplementation(() => (idx === 1 ? move1Save : move2Save));
            return entityObj as unknown as T;
        };

        const fixture = renderKanban(
            { groupByField: 'Status', titleField: 'Name' },
            taskEntity,
            SAMPLE_RECORDS.map((r) => ({ ...r })),
            fakeProvider,
        );

        const initialCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        // Move 1: Backlog -> In Progress (gen 1)
        const move1 = fixture.componentInstance.OnCardMoved({
            Card: initialCard,
            FromColumn: 'Backlog',
            ToColumn: 'In Progress',
        });

        // Move 2: In Progress -> Done (gen 2)
        const intermediateCard = fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')!;
        expect(intermediateCard.ColumnKey).toBe('In Progress');
        const move2 = fixture.componentInstance.OnCardMoved({
            Card: intermediateCard,
            FromColumn: 'In Progress',
            ToColumn: 'Done',
        });

        // Reject Move 2 FIRST (UI rolls back to Backlog), then resolve Move 1 as SUCCESS
        resolveMove2(false);
        await move2;
        resolveMove1(true);
        await move1;
        fixture.detectChanges();

        const liveRecords = fixture.componentInstance.records as ViewingRecord[];
        expect(liveRecords.find((r) => r['ID'] === 't1')?.['Status']).toBe('In Progress');
        expect(fixture.componentInstance.BoardCards.find((c) => c.Title === 'Draft PRD')?.ColumnKey).toBe('In Progress');
    });
});
