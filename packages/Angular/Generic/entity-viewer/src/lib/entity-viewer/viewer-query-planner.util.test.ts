import { describe, expect, it, vi } from 'vitest';
import { CompositeKey, EntityInfo, UserInfo } from '@memberjunction/core';
import type { IViewRenderer } from '../view-types/view-type.contracts';
import {
  ComputeFieldsSignature,
  CreateViewerQueryCursorState,
  PlanEntityViewerQuery,
  RecordEntityViewerLoadOutcome,
  ResetViewerQueryCursorState,
} from './viewer-query-planner.util';

function makeSinglePkEntity(fields?: Partial<EntityInfo>['Fields']): EntityInfo {
  return new EntityInfo({
    ID: 'E0000200-0000-0000-0000-000000000200',
    Name: 'Contacts',
    Status: 'Active',
    BaseTable: 'Contact',
    BaseView: 'vwContacts',
    Fields: fields ?? [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'FullName', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, DefaultInView: true, Sequence: 1 },
      { ID: 'F3', Name: 'Email', Type: 'nvarchar', Length: 200, AllowsNull: true, DefaultInView: true, Sequence: 2 },
      { ID: 'F4', Name: 'Notes', Type: 'nvarchar', Length: -1, AllowsNull: true, DefaultInView: false, Sequence: 3 },
      { ID: 'F5', Name: 'Avatar', Type: 'varbinary', Length: -1, AllowsNull: true, Sequence: 4 },
      { ID: 'F6', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 5 },
    ],
  });
}

function makeCompositePkEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000201-0000-0000-0000-000000000201',
    Name: 'UserRoles',
    Status: 'Active',
    BaseTable: 'UserRole',
    BaseView: 'vwUserRoles',
    Fields: [
      { ID: 'F1', Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'RoleID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F3', Name: 'RoleName', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
    ],
  });
}

describe('viewer-query-planner.util', () => {
  it.each<'field-security' | 'record-name-template'>(['field-security', 'record-name-template'])(
    'leaves a %s-withheld column out of the full field list when the renderer names no fields',
    (kind) => {
      const entity = makeSinglePkEntity();
      if (kind === 'field-security') {
        entity.EnableFieldLevelSecurity = true;
        vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['email']));
      } else {
        Object.defineProperty(entity, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
        vi.spyOn(entity, 'GetRecordNameWithheldFields').mockReturnValue(new Set(['email']));
      }
      const fullRenderer: Partial<IViewRenderer> = { GetRequiredFields: () => null };

      const planned = PlanEntityViewerQuery({
        EntityInfo: entity,
        User: { ID: 'u-1', Name: 'Alice' } as UserInfo,
        ActiveRenderer: fullRenderer,
        ActiveViewTypeKey: 'CardsViewType',
        PageIndex: 0,
        PageSize: 50,
        LoadAll: false,
        LoadAllMaxRows: 10000,
        State: CreateViewerQueryCursorState(),
      });

      expect(planned.DataParams.Fields).toEqual(['ID', 'FullName', 'Notes', '__mj_UpdatedAt']);
    },
  );

  it('emits columnar WireFormat, narrows Grid Fields via GetRequiredFields, and preserves PK & __mj_UpdatedAt', () => {
    const entity = makeSinglePkEntity();
    const state = CreateViewerQueryCursorState();
    const gridRenderer: Partial<IViewRenderer> = {
      GetRequiredFields: () => ['ID', 'FullName', '__mj_UpdatedAt'],
    };

    const planned = PlanEntityViewerQuery({
      EntityInfo: entity,
      User: { ID: 'u-1', Name: 'Alice' } as UserInfo,
      ActiveRenderer: gridRenderer,
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 0,
      PageSize: 50,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state,
    });

    expect(planned.Plan.WireFormat).toBe('columnar');
    expect(planned.DataParams.SkipTotalRowCount).toBe(true);
    expect(planned.CountParams).not.toBeNull();
    expect(planned.DataParams.Fields).toEqual(expect.arrayContaining(['ID', 'FullName', '__mj_UpdatedAt']));
    expect(planned.DataParams.Fields).not.toContain('Avatar');
    expect(planned.DataParams.Fields).not.toContain('Notes');
  });

  it('uses AfterKey cursor and skips CountParams (SkipTotalRowCount:true) on sequential page-2 turns for single-PK PK-only sorts', () => {
    const entity = makeSinglePkEntity();
    const state = CreateViewerQueryCursorState();

    const page0 = PlanEntityViewerQuery({
      EntityInfo: entity,
      OrderBy: 'ID ASC',
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 0,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state,
    });

    expect(page0.Plan.PaginationMode).toBe('offset');
    expect(page0.CountParams).not.toBeNull();

    RecordEntityViewerLoadOutcome(state, {
      EntityInfo: entity,
      Planned: page0,
      OrderBy: 'ID ASC',
      PageIndex: 0,
      LoadAll: false,
      Records: [{ ID: 'aaaaaaaa-0000-0000-0000-000000000025', FullName: 'Row 25' }],
      TotalRowCount: 150,
    });

    const page1 = PlanEntityViewerQuery({
      EntityInfo: entity,
      OrderBy: 'ID ASC',
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 1,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state,
    });

    expect(page1.Plan.PaginationMode).toBe('keyset');
    expect(page1.Plan.ReusedCachedCount).toBe(true);
    expect(page1.CountParams).toBeNull();
    expect(page1.DataParams.SkipTotalRowCount).toBe(true);
    expect(page1.DataParams.AfterKey).toBeInstanceOf(CompositeKey);
    expect(page1.DataParams.AfterKey?.KeyValuePairs[0]).toEqual({
      FieldName: 'ID',
      Value: 'aaaaaaaa-0000-0000-0000-000000000025',
    });
  });

  it('strictly falls back to StartRow offset for non-PK OrderBy and composite-PK entities (never triggering AfterKeyNotSupportedError)', () => {
    const singlePk = makeSinglePkEntity();
    const state1 = CreateViewerQueryCursorState();
    state1.PageTailKeys.set(0, CompositeKey.FromObject({ ID: 'row-25' }));
    state1.SortKey = 'fullname asc';

    const nonPkSortPlan = PlanEntityViewerQuery({
      EntityInfo: singlePk,
      OrderBy: 'FullName ASC',
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 1,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state1,
    });

    expect(nonPkSortPlan.Plan.PaginationMode).toBe('offset');
    expect(nonPkSortPlan.DataParams.AfterKey).toBeUndefined();
    expect(nonPkSortPlan.DataParams.StartRow).toBe(25);

    const compositePk = makeCompositePkEntity();
    const state2 = CreateViewerQueryCursorState();
    state2.PageTailKeys.set(0, CompositeKey.FromObject({ UserID: 'u1', RoleID: 'r1' }));

    const compositePlan = PlanEntityViewerQuery({
      EntityInfo: compositePk,
      OrderBy: undefined,
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 1,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state2,
    });

    expect(compositePlan.Plan.PaginationMode).toBe('offset');
    expect(compositePlan.DataParams.AfterKey).toBeUndefined();
    expect(compositePlan.DataParams.StartRow).toBe(25);

    ResetViewerQueryCursorState(state2, true);
    expect(state2.CountFingerprint).toBeNull();
    expect(ComputeFieldsSignature(['ID', 'FullName'])).toBe('fullname,id');
  });
});
