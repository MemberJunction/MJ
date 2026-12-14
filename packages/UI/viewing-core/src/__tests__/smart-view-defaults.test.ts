import { describe, it, expect } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo } from '@memberjunction/core';
import {
  ParseEntityViewingHints,
  ResolveSmartViewDefaults,
  ScoreCategoricalField,
  ScoreMeasureField,
} from '../utils/smart-view-defaults.js';

const ROLE_USER = '11111111-1111-4111-8111-111111111111';
const ROLE_ADMIN = '22222222-2222-4222-8222-222222222222';

function makeRichEntity(configJson?: string): EntityInfo {
  const allowUser = (fieldId: string) => [
    { ID: `p-${fieldId}`, EntityFieldID: fieldId, RoleID: ROLE_USER, ReadAccess: FieldPermissionAccess.Allow },
  ];
  const entity = new EntityInfo({
    ID: 'E-100',
    Name: 'Deals',
    DisplayName: 'Deals',
    EnableFieldLevelSecurity: true,
    Fields: [
      { ID: 'f1', Sequence: 1, Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, EntityFieldPermissions: allowUser('f1') },
      { ID: 'f2', Sequence: 2, Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', Length: 200, IsNameField: true, DefaultInView: true, EntityFieldPermissions: allowUser('f2') },
      { ID: 'f3', Sequence: 3, Name: 'Description', DisplayName: 'Description', Type: 'nvarchar', Length: -1, EntityFieldPermissions: allowUser('f3') },
      { ID: 'f4', Sequence: 4, Name: 'ExternalCode', DisplayName: 'External Code', Type: 'nvarchar', Length: 64, IsUnique: true, EntityFieldPermissions: allowUser('f4') },
      { ID: 'f5', Sequence: 5, Name: 'Status', DisplayName: 'Status', Type: 'nvarchar', Length: 50, ValueListType: 'List', DefaultInView: true, EntityFieldPermissions: allowUser('f5') },
      { ID: 'f6', Sequence: 6, Name: 'OwnerID', DisplayName: 'Owner ID', Type: 'uniqueidentifier', RelatedEntityID: 'E-USER', EntityFieldPermissions: allowUser('f6') },
      { ID: 'f7', Sequence: 7, Name: 'Owner', DisplayName: 'Owner', Type: 'nvarchar', Length: 100, IsVirtual: true, DefaultInView: true, EntityFieldPermissions: allowUser('f7') },
      { ID: 'f8', Sequence: 8, Name: 'IsActive', DisplayName: 'Is Active', Type: 'bit', DefaultInView: true, EntityFieldPermissions: allowUser('f8') },
      { ID: 'f9', Sequence: 9, Name: 'CloseDate', DisplayName: 'Close Date', Type: 'date', DefaultInView: true, EntityFieldPermissions: allowUser('f9') },
      { ID: 'f10', Sequence: 10, Name: 'Sequence', DisplayName: 'Sequence', Type: 'int', EntityFieldPermissions: allowUser('f10') },
      { ID: 'f11', Sequence: 11, Name: 'TotalAmount', DisplayName: 'Total Amount', Type: 'money', DefaultInView: true, EntityFieldPermissions: allowUser('f11') },
      {
        ID: 'f12',
        Sequence: 12,
        Name: 'SecretTier',
        DisplayName: 'Secret Tier',
        Type: 'nvarchar',
        Length: 30,
        ValueListType: 'List',
        EntityFieldPermissions: [
          { ID: 'p1', EntityFieldID: 'f12', RoleID: ROLE_ADMIN, ReadAccess: FieldPermissionAccess.Allow },
        ],
      },
    ],
  });
  if (configJson) {
    (entity as { Configuration?: string }).Configuration = configJson;
  }
  return entity;
}

describe('ResolveSmartViewDefaults', () => {
  it('picks Status (enum) and Owner (FK display) over Name, Description, ID, and raw GUIDs', () => {
    const entity = makeRichEntity();
    const result = ResolveSmartViewDefaults(entity);

    expect(result.ChartCategoryField).toBe('Status');
    expect(result.PivotRowField).toBe('Status');
    expect(result.PivotColumnField).toBe('Owner');
    expect(result.KanbanGroupByField).toBe('Status');
    expect(result.ChartMeasureField).toBe('TotalAmount');
    expect(result.PivotMeasureField).toBe('TotalAmount');

    const rankedNames = result.RankedCategoricalFields.map((c) => c.Field.Name);
    expect(rankedNames.indexOf('Status')).toBeLessThan(rankedNames.indexOf('Owner'));
    expect(rankedNames.indexOf('Owner')).toBeLessThan(rankedNames.indexOf('IsActive'));
    expect(rankedNames.indexOf('IsActive')).toBeLessThan(rankedNames.indexOf('CloseDate'));
    expect(rankedNames.indexOf('CloseDate')).toBeLessThan(rankedNames.indexOf('Name'));
    expect(rankedNames.indexOf('CloseDate')).toBeLessThan(rankedNames.indexOf('Description'));
    expect(rankedNames.indexOf('CloseDate')).toBeLessThan(rankedNames.indexOf('OwnerID'));
  });

  it('honors optional EntityInfo.Configuration.viewing hints ahead of heuristics', () => {
    const entity = makeRichEntity(
      JSON.stringify({
        viewing: {
          defaultChartGroupBy: 'CloseDate',
          defaultChartSeries: 'Status',
          defaultChartMeasure: 'TotalAmount',
          defaultPivotRowField: 'Owner',
          defaultPivotColumnField: 'IsActive',
          defaultKanbanGroupBy: 'Owner',
        },
      })
    );
    const hints = ParseEntityViewingHints(entity);
    expect(hints?.DefaultChartGroupBy).toBe('CloseDate');

    const result = ResolveSmartViewDefaults(entity);
    expect(result.ChartCategoryField).toBe('CloseDate');
    expect(result.ChartSeriesField).toBe('Status');
    expect(result.ChartMeasureField).toBe('TotalAmount');
    expect(result.PivotRowField).toBe('Owner');
    expect(result.PivotColumnField).toBe('IsActive');
    expect(result.KanbanGroupByField).toBe('Owner');
  });

  it('respects FLS and omits denied fields from ranked results and defaults', () => {
    const entity = makeRichEntity(
      JSON.stringify({
        viewing: { defaultChartGroupBy: 'SecretTier' },
      })
    );
    const restrictedUser = new UserInfo(undefined, {
      ID: 'u-1',
      Email: 'u@example.com',
      Type: 'User',
      UserRoles: [{ UserID: 'u-1', RoleID: ROLE_USER }],
    });

    const result = ResolveSmartViewDefaults(entity, restrictedUser);
    expect(result.ChartCategoryField).toBe('Status');
    expect(result.RankedCategoricalFields.map((c) => c.Field.Name)).not.toContain('SecretTier');
  });

  it('penalizes Sequence as a measure and prefers TotalAmount', () => {
    const entity = makeRichEntity();
    const seqField = entity.Fields.find((f) => f.Name === 'Sequence')!;
    const amtField = entity.Fields.find((f) => f.Name === 'TotalAmount')!;
    expect(ScoreMeasureField(amtField, entity).Score).toBeGreaterThan(ScoreMeasureField(seqField, entity).Score);
    expect(ScoreCategoricalField(entity.Fields.find((f) => f.Name === 'Name')!, entity).IsRecommended).toBe(false);
  });
});
