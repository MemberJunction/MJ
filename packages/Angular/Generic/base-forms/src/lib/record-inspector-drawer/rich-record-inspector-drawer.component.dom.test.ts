import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  FieldPermissionAccess,
  UserInfo,
  type IMetadataProvider,
} from '@memberjunction/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MJGlobal } from '@memberjunction/global';
import {
  BaseRecordDrawerDriver,
  RECORD_DRAWER_DRIVER_KEY,
} from '@memberjunction/ng-entity-viewer';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { RecordChangesModule } from '@memberjunction/ng-record-changes';
import { RecordTagsModule } from '@memberjunction/ng-record-tags';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { renderComponentFixture, query, queryAll, click, capture } from '@memberjunction/ng-test-utils';
import { MjFormFieldComponent } from '../field/form-field.component';
import { MjFieldOverrideBadgeComponent } from '../metadata-overrides/field-override-badge.component';
import { MjRecordLinkDirective } from '../links/record-link.directive';
import { MjRecordCommentsComponent } from '../comments/record-comments.component';
import { MjCommentCardDriverHostComponent } from '../comments/comment-card-driver-host.component';
import { FieldSuggestionCardComponent } from '../comments/field-suggestion-card.component';
import {
  RichRecordInspectorDrawerComponent,
  LoadRichRecordInspectorDrawer,
} from './rich-record-inspector-drawer.component';

const HR_ROLE_ID = 'G1111111-1111-1111-1111-111111111111';
const STAFF_ROLE_ID = 'G2222222-2222-2222-2222-222222222222';
const ENTITY_ID = 'E9999999-0000-0000-0000-000000000001';

function makeEntity(): EntityInfo {
  return new EntityInfo({
    ID: ENTITY_ID,
    Name: 'Contacts',
    DisplayName: 'Contacts',
    TrackRecordChanges: false,
    AllowUpdateAPI: true,
    EnableFieldLevelSecurity: true,
    Permissions: [
      { EntityID: ENTITY_ID, RoleID: HR_ROLE_ID, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
      { EntityID: ENTITY_ID, RoleID: STAFF_ROLE_ID, CanCreate: false, CanRead: true, CanUpdate: true, CanDelete: false },
    ],
    Fields: [
      {
        ID: 'cf-1',
        EntityID: ENTITY_ID,
        Sequence: 1,
        Name: 'ID',
        DisplayName: 'ID',
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
        EntityFieldPermissions: [
          { ID: 'p1', EntityFieldID: 'cf-1', RoleID: STAFF_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
      {
        ID: 'cf-2',
        EntityID: ENTITY_ID,
        Sequence: 2,
        Name: 'FullName',
        DisplayName: 'Full Name',
        Type: 'nvarchar',
        IsNameField: true,
        DefaultInView: true,
        AllowUpdateAPI: true,
        EntityFieldPermissions: [
          { ID: 'p2', EntityFieldID: 'cf-2', RoleID: STAFF_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
      {
        ID: 'cf-3',
        EntityID: ENTITY_ID,
        Sequence: 3,
        Name: 'Email',
        DisplayName: 'Email',
        Type: 'nvarchar',
        DefaultInView: true,
        AllowUpdateAPI: true,
        EntityFieldPermissions: [
          { ID: 'p3', EntityFieldID: 'cf-3', RoleID: STAFF_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
      {
        ID: 'cf-4',
        EntityID: ENTITY_ID,
        Sequence: 4,
        Name: 'CompensationBand',
        DisplayName: 'Compensation Band',
        Type: 'nvarchar',
        DefaultInView: true,
        EntityFieldPermissions: [
          { ID: 'p4', EntityFieldID: 'cf-4', RoleID: HR_ROLE_ID, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
    ],
  });
}

function makeFakeHydratedEntity(entity: EntityInfo, data: Record<string, unknown>): BaseEntity {
  const state = { ...data };
  const handlers: Array<(e: { type: string }) => void> = [];
  const entityObj = {
    EntityInfo: entity,
    IsSaved: true,
    PrimaryKey: {
      ToConcatenatedString: () => String(state['ID'] ?? ''),
      ToString: () => String(state['ID'] ?? ''),
      Values: () => String(state['ID'] ?? ''),
      KeyValuePairs: [{ FieldName: 'ID', Value: state['ID'] }],
    },
    InnerLoad: vi.fn().mockResolvedValue(true),
    Save: vi.fn().mockImplementation(async () => {
      for (const h of handlers) {
        h({ type: 'save' });
      }
      return true;
    }),
    Get: (field: string) => state[field],
    Set: (field: string, value: unknown) => {
      state[field] = value;
    },
    GetAll: () => ({ ...state }),
    RegisterEventHandler: (fn: (e: { type: string }) => void) => {
      handlers.push(fn);
      return { unsubscribe: () => {} };
    },
    LatestResult: { CompleteMessage: '' },
    Fields: entity.Fields.map((f) => ({
      EntityFieldInfo: f,
      Name: f.Name,
      CodeName: f.CodeName,
      Value: state[f.Name],
      ReadOnly: !f.AllowUpdateAPI,
    })),
    GetFieldByName: (name: string) => ({
      EntityFieldInfo: entity.Fields.find((f) => f.Name === name),
      Name: name,
      Value: state[name],
      ReadOnly: false,
    }),
  };
  return entityObj as unknown as BaseEntity;
}

function makeFakeProvider(entity: EntityInfo, hydratedMap: Map<string, BaseEntity>): IMetadataProvider {
  const user = new UserInfo(null as unknown as IMetadataProvider, {
    ID: 'staff-1',
    Email: 'staff@example.com',
    Type: 'User',
    UserRoles: [{ UserID: 'staff-1', RoleID: STAFF_ROLE_ID }],
  });

  return {
    CurrentUser: user,
    Entities: [entity],
    EntityByName: () => entity,
    GetEntityObject: vi.fn().mockImplementation(async () => {
      const first = Array.from(hydratedMap.values())[0];
      return first;
    }),
    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 }),
    RunViews: vi.fn().mockResolvedValue([]),
  } as unknown as IMetadataProvider;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((r) => setTimeout(r, 0));
}

describe('RichRecordInspectorDrawerComponent (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers on ClassFactory under BaseRecordDrawerDriver / RECORD_DRAWER_DRIVER_KEY with zero circular deps', () => {
    LoadRichRecordInspectorDrawer();
    const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
      BaseRecordDrawerDriver,
      RECORD_DRAWER_DRIVER_KEY
    );
    expect(reg).toBeDefined();
    expect(reg?.SubClass).toBe(RichRecordInspectorDrawerComponent);
  });

  it('hydrates via InnerLoad, filters FLS-denied Summary fields, switches across all 4 tabs without nested slide-panels, and saves Quick Edit', async () => {
    const entity = makeEntity();
    const rec1 = { ID: 'C-1', FullName: 'Alice Ng', Email: 'alice@example.com', CompensationBand: 'L6' };
    const rec2 = { ID: 'C-2', FullName: 'Bob Patel', Email: 'bob@example.com', CompensationBand: 'L5' };

    const hydrated1 = makeFakeHydratedEntity(entity, rec1);
    const map = new Map<string, BaseEntity>([['C-1', hydrated1]]);
    const provider = makeFakeProvider(entity, map);

    const fixture = renderComponentFixture(RichRecordInspectorDrawerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        RecordChangesModule,
        RecordTagsModule,
        SharedGenericModule,
      ],
      declarations: [
        RichRecordInspectorDrawerComponent,
        MjFormFieldComponent,
        MjFieldOverrideBadgeComponent,
        MjRecordLinkDirective,
        MjRecordCommentsComponent,
        MjCommentCardDriverHostComponent,
        FieldSuggestionCardComponent,
      ],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: () => {} } }],
      inputs: {
        Provider: provider,
        Entity: entity,
        Record: rec1,
        Records: [rec1, rec2],
      },
    });
    const component = fixture.componentInstance;

    await flushMicrotasks();
    fixture.detectChanges();

    expect((hydrated1 as unknown as { InnerLoad: ReturnType<typeof vi.fn> }).InnerLoad).toHaveBeenCalledWith(
      expect.any(CompositeKey)
    );
    expect(component.RecordTitle).toBe('Alice Ng');
    expect(component.SummaryFields.map((f) => f.Name)).not.toContain('CompensationBand');
    expect(component.SummaryFields.map((f) => f.Name)).toContain('FullName');

    // 4 accessible role="tab" tabs
    const tabs = queryAll(fixture, '[role="tab"]');
    expect(tabs).toHaveLength(4);
    expect(query(fixture, '[data-inspector-panel="summary"]')).not.toBeNull();

    // Quick Edit toggle -> Save emits RecordMutated
    const mutatedEvents = capture<{ Record: Record<string, unknown> }>(component.RecordMutated);
    click(fixture, '[data-inspector-action="edit"]');
    fixture.detectChanges();
    expect(component.IsEditing).toBe(true);

    click(fixture, '[data-inspector-action="save"]');
    await flushMicrotasks();
    fixture.detectChanges();
    expect(component.IsEditing).toBe(false);
    expect(mutatedEvents.length).toBeGreaterThanOrEqual(1);

    // Tab 2: Comments (inline mode — no backdrop / aside drawer)
    component.SelectTab('comments');
    fixture.detectChanges();
    expect(query(fixture, '[data-inline-comments="true"]')).not.toBeNull();
    expect(query(fixture, '.mj-record-comments-backdrop')).toBeNull();

    // Tab 3: History (embedded — zero <mj-slide-panel>)
    component.SelectTab('history');
    fixture.detectChanges();
    expect(query(fixture, '[data-embedded-history="true"]')).not.toBeNull();
    expect(query(fixture, 'mj-slide-panel')).toBeNull();

    // Tab 4: Tags (embedded — zero <mj-slide-panel>)
    component.SelectTab('tags');
    fixture.detectChanges();
    expect(query(fixture, '[data-embedded-tags="true"]')).not.toBeNull();
    expect(query(fixture, 'mj-slide-panel')).toBeNull();
  });

  it('supports Prev/Next button stepping and j/k keyboard navigation while ignoring j/k inside inputs', async () => {
    const entity = makeEntity();
    const rec1 = { ID: 'C-1', FullName: 'Alice Ng', Email: 'alice@example.com' };
    const rec2 = { ID: 'C-2', FullName: 'Bob Patel', Email: 'bob@example.com' };
    const hydrated1 = makeFakeHydratedEntity(entity, rec1);
    const provider = makeFakeProvider(entity, new Map([['C-1', hydrated1]]));

    const fixture = renderComponentFixture(RichRecordInspectorDrawerComponent, {
      imports: [
        CommonModule,
        FormsModule,
        MJButtonDirective,
        RecordChangesModule,
        RecordTagsModule,
        SharedGenericModule,
      ],
      declarations: [
        RichRecordInspectorDrawerComponent,
        MjFormFieldComponent,
        MjFieldOverrideBadgeComponent,
        MjRecordLinkDirective,
        MjRecordCommentsComponent,
        MjCommentCardDriverHostComponent,
        FieldSuggestionCardComponent,
      ],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: () => {} } }],
      inputs: {
        Provider: provider,
        Entity: entity,
        Record: rec1,
        Records: [rec1, rec2],
      },
    });
    const component = fixture.componentInstance;

    await flushMicrotasks();
    fixture.detectChanges();

    const opened = capture<Record<string, unknown>>(component.OpenRecord);

    // Pressing 'j' steps to rec2
    component.OnHostKeydown(new KeyboardEvent('keydown', { key: 'j' }));
    expect(opened).toEqual([rec2]);

    // Typing 'j' inside an <input> must NOT step
    const inputEl = document.createElement('input');
    const inputEvt = new KeyboardEvent('keydown', { key: 'j' });
    Object.defineProperty(inputEvt, 'target', { value: inputEl });
    component.OnHostKeydown(inputEvt);
    expect(opened).toHaveLength(1);

    // Stepping backward via button when on rec2
    fixture.componentRef.setInput('Record', rec2);
    fixture.detectChanges();
    click(fixture, '[data-inspector-action="prev"]');
    expect(opened).toEqual([rec2, rec1]);
  });
});
