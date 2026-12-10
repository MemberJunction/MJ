import { describe, expect, it, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { ComponentFixture } from '@angular/core/testing';
import { BaseEntity, BaseEntityResult, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MjKanbanModule } from '@memberjunction/ng-kanban';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { Capture, CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { ViewingRecord } from '@memberjunction/viewing-core';
import { KanbanViewPropSheetComponent, KanbanViewConfig } from './kanban-view-prop-sheet.component';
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

function buildTaskEntity(options: { canUpdateEntity?: boolean; statusReadable?: boolean; statusEditable?: boolean } = {}): EntityInfo {
  const canUpdateEntity = options.canUpdateEntity ?? true;
  const statusReadable = options.statusReadable ?? true;
  const statusEditable = options.statusEditable ?? true;

  const entity = new EntityInfo({
    ID: 'E0000099-0000-0000-0000-000000000099',
    Name: 'Project Tasks',
    Status: 'Active',
    BaseTable: 'ProjectTask',
    BaseView: 'vwProjectTasks',
    AllowUpdateAPI: canUpdateEntity,
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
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
      { ID: 'F4', Name: 'Priority', Type: 'nvarchar', Length: 20, AllowsNull: true, AllowUpdateAPI: true, Sequence: 3 },
    ],
  });

  // Override permission methods cleanly to simulate entity/FLS enforcement.
  vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
    ID: 'perm-1',
    Entity: entity,
    User: makeFakeUser(),
    CanCreate: true,
    CanRead: true,
    CanUpdate: canUpdateEntity,
    CanDelete: false,
  });

  if (!statusReadable) {
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['Status']));
  }
  if (!statusEditable) {
    vi.spyOn(entity, 'GetDeniedUpdateFields').mockReturnValue(new Set(['Status']));
  }

  return entity;
}

function makeFakeUser(): UserInfo {
  return new UserInfo(undefined, { ID: 'user-1', Name: 'Test Lead', Email: 'lead@example.com' });
}

const SAMPLE_RECORDS = [
  { ID: 't1', Name: 'Draft PRD', Status: 'Backlog', Priority: 'High' },
  { ID: 't2', Name: 'Build API', Status: 'In Progress', Priority: 'Medium' },
  { ID: 't3', Name: 'Ship MVP', Status: 'Done', Priority: 'Low' },
];

function renderKanban(
  config: KanbanViewConfig = { groupByField: 'Status', titleField: 'Name', badgeField: 'Priority' },
  entity = buildTaskEntity(),
  records = SAMPLE_RECORDS.map((r) => ({ ...r })),
  provider?: IMetadataProvider
): ComponentFixture<KanbanViewRendererComponent> {
  return RenderComponentFixture(KanbanViewRendererComponent, {
    imports: [CommonModule, MjKanbanModule, MJButtonDirective, MJEmptyStateComponent],
    declarations: [KanbanViewRendererComponent, KanbanViewPropSheetComponent],
    setup: (instance, ref) => {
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
      fakeProvider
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
      fakeProvider
    );

    const movedCard = fixture.componentInstance.BoardCards[0];
    await fixture.componentInstance.OnCardMoved({
      Card: movedCard,
      FromColumn: 'Backlog',
      ToColumn: 'Done',
    });
    fixture.detectChanges();

    // Verify rollback restored original Status value and rendered alert banner.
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
      fakeProvider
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

    const select = Query(fixture, '[data-testid="kanban-group-field-select"]') as HTMLSelectElement;
    select.value = 'Priority';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(changes).toHaveLength(1);
    expect((changes[0] as KanbanViewConfig).groupByField).toBe('Priority');
  });
});
