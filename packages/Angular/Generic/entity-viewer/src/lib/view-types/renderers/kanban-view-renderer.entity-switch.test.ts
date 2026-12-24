import { describe, expect, it, vi } from 'vitest';
import { BaseEntity, BaseEntityResult, EntityInfo, UserInfo } from '@memberjunction/core';
import { CreateFakeProvider, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { ViewingRecord } from '@memberjunction/viewing-core';
import { EntityViewerModule } from '../../../module';
import { KanbanViewRendererComponent } from './kanban-view-renderer.component';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeKanbanEntity extends BaseEntity {
  public readonly SaveSpy: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  private readonly latestResultMessage: string;

  constructor(entity: EntityInfo, saveImpl: () => Promise<boolean>, latestResultMessage = '') {
    super(entity);
    this.SaveSpy = vi.fn<() => Promise<boolean>>(saveImpl);
    this.latestResultMessage = latestResultMessage;
  }

  public override async LoadFromData(data: ViewingRecord): Promise<boolean> {
    this.Hydrate(data);
    return true;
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

function makeFakeUser(): UserInfo {
  return new UserInfo(undefined, { ID: 'user-1', Name: 'Test User', Email: 'test@example.com' });
}

function buildEntity(id: string, name: string): EntityInfo {
  const entity = new EntityInfo({
    ID: id,
    Name: name,
    Status: 'Active',
    BaseTable: name.replace(/\s+/g, ''),
    BaseView: `vw${name.replace(/\s+/g, '')}`,
    AllowUpdateAPI: true,
    AllowCreateAPI: true,
    Fields: [
      { ID: `${id}-f1`, Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: `${id}-f2`, Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, AllowUpdateAPI: true, Sequence: 1 },
      {
        ID: `${id}-f3`,
        Name: 'Status',
        Type: 'nvarchar',
        Length: 50,
        AllowsNull: false,
        DefaultInView: true,
        AllowUpdateAPI: true,
        ValueListType: 'List',
        Sequence: 2,
        EntityFieldValues: [
          { Value: 'Backlog', Sequence: 1 },
          { Value: 'Done', Sequence: 2 },
        ],
      },
    ],
  });

  vi.spyOn(entity, 'GetUserPermisions').mockReturnValue({
    ID: `perm-${id}`,
    Entity: entity,
    User: makeFakeUser(),
    CanCreate: true,
    CanRead: true,
    CanUpdate: true,
    CanDelete: false,
  });

  return entity;
}

describe('KanbanViewRendererComponent — entity switch isolation during in-flight mutations', () => {
  it('does not corrupt Entity B records when an in-flight card move from Entity A resolves after entity switch', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const moveADeferred = createDeferred<boolean>();

    const provider = CreateFakeProvider({ entities: [entityA, entityB] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      return new FakeKanbanEntity(entityA, () => moveADeferred.promise) as unknown as T;
    };

    const fixture = RenderComponentFixture(KanbanViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_instance, ref) => {
        ref.setInput('Provider', provider);
        ref.setInput('entity', entityA);
        ref.setInput('records', [{ ID: 'shared-pk', Name: 'Entity A Record', Status: 'Backlog' }]);
        ref.setInput('config', { groupByField: 'Status', titleField: 'Name' });
      },
    });

    const cardA = fixture.componentInstance.BoardCards[0];
    expect(cardA).toBeDefined();

    // Start Move 1 on Entity A (remains in flight)
    const movePromise = fixture.componentInstance.OnCardMoved({
      Card: cardA,
      FromColumn: 'Backlog',
      ToColumn: 'Done',
    });

    // Switch to Entity B which also has a record with PK 'shared-pk'
    fixture.componentRef.setInput('entity', entityB);
    fixture.componentRef.setInput('records', [{ ID: 'shared-pk', Name: 'Entity B Record', Status: 'Backlog' }]);
    fixture.detectChanges();

    // Now Entity A's save resolves successfully
    moveADeferred.resolve(true);
    await movePromise;
    fixture.detectChanges();

    // Entity B's record MUST remain untouched (not overwritten with Entity A's snapshot!)
    const liveRecords = fixture.componentInstance.records as ViewingRecord[];
    expect(liveRecords).toEqual([{ ID: 'shared-pk', Name: 'Entity B Record', Status: 'Backlog' }]);
    expect(fixture.componentInstance.IsSavingMove).toBe(false);
    expect(fixture.componentInstance.ErrorBanner).toBeNull();
  });

  it('does not corrupt re-visited Entity A records after A -> B -> A switch while an earlier move resolves', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const moveADeferred = createDeferred<boolean>();

    const provider = CreateFakeProvider({ entities: [entityA, entityB] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
    provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
      return new FakeKanbanEntity(entityA, () => moveADeferred.promise) as unknown as T;
    };

    const fixture = RenderComponentFixture(KanbanViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_instance, ref) => {
        ref.setInput('Provider', provider);
        ref.setInput('entity', entityA);
        ref.setInput('records', [{ ID: 'rec-1', Name: 'Old A Visit', Status: 'Backlog' }]);
        ref.setInput('config', { groupByField: 'Status', titleField: 'Name' });
      },
    });

    const cardA = fixture.componentInstance.BoardCards[0];
    const movePromise = fixture.componentInstance.OnCardMoved({
      Card: cardA,
      FromColumn: 'Backlog',
      ToColumn: 'Done',
    });

    // Switch A -> B -> A with fresh server data
    fixture.componentRef.setInput('entity', entityB);
    fixture.componentRef.setInput('records', [{ ID: 'b-1', Name: 'B Row', Status: 'Backlog' }]);
    fixture.detectChanges();

    fixture.componentRef.setInput('entity', entityA);
    fixture.componentRef.setInput('records', [{ ID: 'rec-1', Name: 'Fresh Revisit A', Status: 'Backlog' }]);
    fixture.detectChanges();

    moveADeferred.resolve(true);
    await movePromise;
    fixture.detectChanges();

    expect(fixture.componentInstance.records).toEqual([{ ID: 'rec-1', Name: 'Fresh Revisit A', Status: 'Backlog' }]);
    expect(fixture.componentInstance.IsSavingMove).toBe(false);
  });

  it('ignores stale OnQuickAdd completion after entity switch and keeps IsSavingMove accurate across concurrent moves', async () => {
    const entityA = buildEntity('E0000001-0000-0000-0000-000000000001', 'EntityA');
    const entityB = buildEntity('E0000002-0000-0000-0000-000000000002', 'EntityB');
    const quickAddDeferred = createDeferred<boolean>();
    const moveBDeferred = createDeferred<boolean>();
    let callIdx = 0;

    const provider = CreateFakeProvider({ entities: [entityA, entityB] });
    (provider as { CurrentUser: UserInfo }).CurrentUser = makeFakeUser();
    provider.GetEntityObject = async <T extends BaseEntity>(entityName: string): Promise<T> => {
      callIdx++;
      const targetEntity = entityName === 'EntityA' ? entityA : entityB;
      const deferred = callIdx === 1 ? quickAddDeferred : moveBDeferred;
      const obj = new FakeKanbanEntity(targetEntity, () => deferred.promise);
      if (callIdx === 1) {
        obj.Hydrate({ ID: 'created-a', Name: 'Created In A', Status: 'Backlog' });
      }
      return obj as unknown as T;
    };

    const fixture = RenderComponentFixture(KanbanViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_instance, ref) => {
        ref.setInput('Provider', provider);
        ref.setInput('entity', entityA);
        ref.setInput('records', [{ ID: 'a-1', Name: 'A Row', Status: 'Backlog' }]);
        ref.setInput('config', { groupByField: 'Status', titleField: 'Name' });
      },
    });

    // Start quick-add on Entity A
    const quickAddPromise = fixture.componentInstance.OnQuickAdd({ ColumnKey: 'Backlog', Title: 'Created In A' });

    // Switch to Entity B and start a card move on Entity B
    fixture.componentRef.setInput('entity', entityB);
    fixture.componentRef.setInput('records', [{ ID: 'b-1', Name: 'B Row', Status: 'Backlog' }]);
    fixture.detectChanges();

    const cardB = fixture.componentInstance.BoardCards[0];
    const moveBPromise = fixture.componentInstance.OnCardMoved({
      Card: cardB,
      FromColumn: 'Backlog',
      ToColumn: 'Done',
    });

    // Entity A's quick-add completes while Entity B's move is still in flight
    quickAddDeferred.resolve(true);
    await quickAddPromise;
    fixture.detectChanges();

    // Entity A's created record must NOT appear in Entity B's records, and IsSavingMove must stay true!
    const liveRecords = fixture.componentInstance.records as ViewingRecord[];
    expect(liveRecords.map((r) => r['ID'])).toEqual(['b-1']);
    expect(fixture.componentInstance.IsSavingMove).toBe(true);

    // Finish Entity B's move
    moveBDeferred.resolve(true);
    await moveBPromise;
    fixture.detectChanges();
    expect(fixture.componentInstance.IsSavingMove).toBe(false);
  });
});
