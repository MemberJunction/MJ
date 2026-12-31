/**
 * Declared columns at every viewing-core read decision.
 *
 * A declared column (an entity's own `RecordName`, or a referrer's FK name column that
 * copies one) is withheld from a user who may not read a value it is computed from. The server leaves it out of the select list and refuses it in filters and
 * sorts, so the client must never offer, request, group, sort or display it for that user. The
 * entity here has NO field-level security of its own: only the effective denied set
 * (`GetEffectiveDeniedReadFields`) carries the column, so every test fails if its call site reads
 * `GetDeniedReadFields` instead.
 */
import { describe, expect, it, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { FilterPillAdapter } from '../filters/filter-pill.adapter.js';
import { ValidateTypedViewConfig } from '../types/view-config-schemas.js';
import { ResolveSmartViewDefaults } from '../utils/smart-view-defaults.js';
import { ColumnLayoutCore } from '../utils/column-layout.core.js';
import { TagCloudAggregatorEngine } from '../projections/tag-cloud.engine.js';
import { ChartSeriesEngine } from '../projections/chart-series.engine.js';
import { KanbanGroupingEngine } from '../projections/kanban-grouping.engine.js';
import { PivotAggregatorEngine } from '../projections/pivot-aggregator.engine.js';
import { TimelineGanttEngine } from '../projections/timeline-gantt.engine.js';
import { ViewerQueryPlanner } from '../query/viewer-query-planner.js';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';

const DECLARED_COLUMN = 'RecordName';
const SECRET_NAME = 'Secret Action Name';

/**
 * An entity whose declared column `withheldColumn` is withheld from every user when
 * `withhold` is true, exactly as a real entity reports it for a user denied a value the
 * column reads: `HasDeclaredColumns` is true and `GetDeclaredColumnWithheldFields`
 * names the column. The real `EntityInfo` union (`GetEffectiveDeniedReadFields`) runs unchanged.
 */
function declaredEntity(withhold: boolean, withheldColumn: string = DECLARED_COLUMN): EntityInfo {
  const entity = new EntityInfo({
    ID: 'ent-entity-actions',
    Name: 'Entity Actions',
    BaseTable: 'EntityAction',
    BaseView: 'vwEntityActions',
    Fields: [
      new EntityFieldInfo({ ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1, TSType: 'string' }),
      new EntityFieldInfo({ ID: 'f2', Name: 'Label', Type: 'nvarchar', DefaultInView: true, Sequence: 2, TSType: 'string' }),
      new EntityFieldInfo({ ID: 'f3', Name: 'Stage', Type: 'nvarchar', IsVirtual: true, Sequence: 3, TSType: 'string' }),
      new EntityFieldInfo({ ID: 'f4', Name: 'Amount', Type: 'decimal', Sequence: 4, TSType: 'number' }),
      new EntityFieldInfo({ ID: 'f5', Name: 'StartDate', Type: 'date', Sequence: 5, TSType: 'Date' }),
      new EntityFieldInfo({ ID: 'f6', Name: 'EndDate', Type: 'date', Sequence: 6, TSType: 'Date' }),
      new EntityFieldInfo({ ID: 'f7', Name: DECLARED_COLUMN, Type: 'nvarchar', IsVirtual: true, IsNameField: true, DefaultInView: true, Sequence: 7, TSType: 'string' }),
    ],
  });
  if (withhold) {
    Object.defineProperty(entity, 'HasDeclaredColumns', { get: () => true, configurable: true });
    entity.GetDeclaredColumnWithheldFields = () => new Set([withheldColumn.toLowerCase()]);
  }
  return entity;
}

const user = new UserInfo({ ID: 'U-RESTRICTED', Name: 'Restricted', Email: 'restricted@example.com' });

const RECORDS: ViewingRecord[] = [
  { ID: 'r1', Label: 'a', Stage: 'Open', Amount: 10, StartDate: '2026-06-01', EndDate: '2026-06-05', [DECLARED_COLUMN]: SECRET_NAME },
  { ID: 'r2', Label: 'b', Stage: 'Won', Amount: 20, StartDate: '2026-06-02', EndDate: '2026-06-06', [DECLARED_COLUMN]: SECRET_NAME },
];

describe('the fixture withholds the declared column through the effective set only', () => {
  it('field security is off, yet the effective set names the column', () => {
    const entity = declaredEntity(true);
    expect(entity.FieldLevelSecurityApplies).toBe(false);
    expect(entity.GetDeniedReadFields(user).size).toBe(0);
    expect([...entity.GetEffectiveDeniedReadFields(user)]).toEqual(['recordname']);
    expect(declaredEntity(false).GetEffectiveDeniedReadFields(user).size).toBe(0);
  });
});

describe('viewing-core omits a withheld declared column', () => {
  it('EntitySchemaAdapter marks the column denied, which is what the data renderers read', () => {
    const column = (e: EntityInfo) => {
      vi.spyOn(e, 'GetUserPermisions').mockReturnValue({ ID: 'p', Entity: e, User: user, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false });
      return EntitySchemaAdapter.FromEntity(e, { User: user }).Fields.find((f) => f.Name === DECLARED_COLUMN);
    };
    expect(column(declaredEntity(false))?.MJ?.IsDeniedByFLS).toBe(false);
    expect(column(declaredEntity(true))?.MJ?.IsDeniedByFLS).toBe(true);
  });

  it('FilterPillAdapter.ToPills drops a pill on the column', () => {
    const filter = { logic: 'and' as const, filters: [{ field: DECLARED_COLUMN, operator: 'eq', value: SECRET_NAME }, { field: 'Label', operator: 'eq', value: 'a' }] };
    expect(FilterPillAdapter.ToPills(filter, { EntityInfo: declaredEntity(false), User: user }).map((p) => p.Field)).toEqual([DECLARED_COLUMN, 'Label']);
    expect(FilterPillAdapter.ToPills(filter, { EntityInfo: declaredEntity(true), User: user }).map((p) => p.Field)).toEqual(['Label']);
  });

  it('ValidateTypedViewConfig refuses the column as a chart category', () => {
    const config = { chartType: 'bar', categoryField: DECLARED_COLUMN };
    expect(ValidateTypedViewConfig('Chart', config, declaredEntity(false), user).Valid).toBe(true);
    const refused = ValidateTypedViewConfig('Chart', config, declaredEntity(true), user);
    expect(refused.Valid).toBe(false);
    expect(refused.Errors.some((e) => e.includes('FLS-restricted'))).toBe(true);
  });

  it('ResolveSmartViewDefaults never ranks the column', () => {
    const names = (e: EntityInfo) => ResolveSmartViewDefaults(e, user).RankedCategoricalFields.map((c) => c.Field.Name);
    expect(names(declaredEntity(false))).toContain(DECLARED_COLUMN);
    expect(names(declaredEntity(true))).not.toContain(DECLARED_COLUMN);
  });

  it('ColumnLayoutCore.FilterToSortableFields drops a saved sort on the column', () => {
    const sorts = [{ field: DECLARED_COLUMN }, { field: 'Label' }];
    const fields = (e: EntityInfo) => ColumnLayoutCore.FilterToSortableFields(sorts, e, user, (s) => s.field).map((s) => s.field);
    expect(fields(declaredEntity(false))).toEqual([DECLARED_COLUMN, 'Label']);
    expect(fields(declaredEntity(true))).toEqual(['Label']);
  });

  it('TagCloudAggregatorEngine.Build refuses the column as the tag field', () => {
    const build = (e: EntityInfo) => TagCloudAggregatorEngine.Build(RECORDS, { FieldName: DECLARED_COLUMN }, e, user);
    expect(build(declaredEntity(false)).RestrictedByFls).toBe(false);
    const refused = build(declaredEntity(true));
    expect(refused.RestrictedByFls).toBe(true);
    expect(JSON.stringify(refused)).not.toContain(SECRET_NAME);
  });

  it('TagCloudAggregatorEngine.BuildFromTaggedItems refuses the column as the weight field', () => {
    const byId = new Map(RECORDS.map((r) => [String(r['ID']), r]));
    const links = [{ TagName: 'VIP', RecordID: 'r1' }];
    const build = (e: EntityInfo) => TagCloudAggregatorEngine.BuildFromTaggedItems(links, byId, { WeightField: DECLARED_COLUMN, WeightOp: 'count', EntityInfo: e, User: user });
    expect(build(declaredEntity(false)).RestrictedByFls).toBe(false);
    expect(build(declaredEntity(true)).RestrictedByFls).toBe(true);
  });

  it('ChartSeriesEngine.Build refuses the column as the category', () => {
    const build = (e: EntityInfo) => ChartSeriesEngine.Build(RECORDS, { ChartType: 'bar', CategoryField: DECLARED_COLUMN, ValueField: 'Amount', Op: 'sum' }, e, user);
    expect(build(declaredEntity(false)).RestrictedByFls).toBe(false);
    const refused = build(declaredEntity(true));
    expect(refused.RestrictedByFls).toBe(true);
    expect(JSON.stringify(refused)).not.toContain(SECRET_NAME);
  });

  it('KanbanGroupingEngine.ResolveGroupableFields never offers a withheld FK name column', () => {
    const names = (e: EntityInfo) => KanbanGroupingEngine.ResolveGroupableFields(e, user).map((f) => f.Name);
    expect(names(declaredEntity(false, 'Stage'))).toContain('Stage');
    expect(names(declaredEntity(true, 'Stage'))).not.toContain('Stage');
  });

  it('KanbanGroupingEngine.Group refuses the column as the group-by field', () => {
    const group = (e: EntityInfo) => KanbanGroupingEngine.Group(RECORDS, { GroupByField: DECLARED_COLUMN }, e, user);
    expect(group(declaredEntity(false)).RestrictedByFls).toBe(false);
    const refused = group(declaredEntity(true));
    expect(refused.RestrictedByFls).toBe(true);
    expect(JSON.stringify(refused)).not.toContain(SECRET_NAME);
  });

  it('PivotAggregatorEngine.Build omits the column as a row field', () => {
    const build = (e: EntityInfo) => PivotAggregatorEngine.Build(RECORDS, { RowFields: [DECLARED_COLUMN, 'Label'], ColumnFields: [], Values: [{ Field: '*', Op: 'count', Label: 'Count' }] }, e, user);
    expect(build(declaredEntity(false)).RowFields).toEqual([DECLARED_COLUMN, 'Label']);
    const narrowed = build(declaredEntity(true));
    expect(narrowed.RowFields).toEqual(['Label']);
    expect(narrowed.OmittedFlsFields).toEqual([DECLARED_COLUMN]);
    expect(JSON.stringify(narrowed)).not.toContain(SECRET_NAME);
  });

  it('TimelineGanttEngine.Build never titles a bar with the column', () => {
    const config = { StartDateField: 'StartDate', EndDateField: 'EndDate', TitleField: DECLARED_COLUMN };
    const titles = (e: EntityInfo) => TimelineGanttEngine.Build(RECORDS, config, e, user).Swimlanes.flatMap((s) => s.Bars.map((b) => b.Title));
    expect(titles(declaredEntity(false))).toContain(SECRET_NAME);
    expect(titles(declaredEntity(true))).not.toContain(SECRET_NAME);
  });

  it('ViewerQueryPlanner.Plan never requests the column', () => {
    const allowed = ViewerQueryPlanner.Plan({ EntityInfo: declaredEntity(false), User: user });
    expect(allowed.DataParams.Fields).toContain(DECLARED_COLUMN);
    const narrowed = ViewerQueryPlanner.Plan({ EntityInfo: declaredEntity(true), User: user });
    expect(narrowed.DataParams.Fields).not.toContain(DECLARED_COLUMN);
    expect(narrowed.OmittedFields).toContain(DECLARED_COLUMN);
  });
});
