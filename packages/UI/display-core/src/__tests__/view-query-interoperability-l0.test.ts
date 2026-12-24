// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  BuildNextTargetAncestorKeys,
  CanExpandTargetFurther,
  ComputeBindingFingerprint,
  FormatAncestorEntry,
  FormatTargetAncestorFrame,
  ResolveStableRowKeys,
  TryBuildRowFilterBindingsClause,
  ValidateGridDetailPanelConfig,
  ValidateRelatedQueryPanelConfig,
  WouldCreateCycle,
  WouldCreateTargetCycle,
  type DisplayRecord,
  type GridDetailRelatedQueryPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailRowFilterBinding,
  type MasterDetailSchemaLike,
} from '../index.js';
import { MJGridController } from '../dom/grid.controller.js';
import { MJDrilldownTabsPaneController } from '../dom/drilldown-tabs-pane.controller.js';

describe('L0 View <-> Query Interoperability (display-core)', () => {
  describe('ResolveStableRowKeys (Sort-Invariant Query Row Identity)', () => {
    it('preserves Entity primary key unchanged for entity datasets', () => {
      const schema: MasterDetailSchemaLike & { SourceKind?: string } = {
        Name: 'People',
        SourceKind: 'entity',
        KeyFields: ['ID'],
        Fields: [
          { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
          { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
        ],
      };
      const rows: DisplayRecord[] = [
        { ID: 'p-1', Name: 'Alice' },
        { ID: 'p-2', Name: 'Bob' },
      ];
      expect(ResolveStableRowKeys(rows, schema, 'ID')).toEqual(['p-1', 'p-2']);
    });

    it('keeps unique PK for single-entity G1a Query datasets', () => {
      const schema: MasterDetailSchemaLike & { SourceKind?: string } = {
        Name: 'Course Enrollment Summary',
        SourceKind: 'query',
        KeyFields: ['CourseID'],
        Fields: [
          { Name: 'CourseID', DisplayName: 'CourseID', DataType: 'uuid', IsKey: true },
          { Name: 'CourseName', DisplayName: 'CourseName', DataType: 'string' },
          { Name: 'EnrollmentCount', DisplayName: 'EnrollmentCount', DataType: 'number', IsAggregate: true },
        ],
      };
      const rows: DisplayRecord[] = [
        { CourseID: 'c-1', CourseName: 'Intro', EnrollmentCount: 40 },
        { CourseID: 'c-2', CourseName: 'Advanced', EnrollmentCount: 18 },
      ];
      expect(ResolveStableRowKeys(rows, schema, 'CourseID')).toEqual(['c-1', 'c-2']);
    });

    it('computes collision-free qk:<hash> keys when a 1:N join Query repeats PK values', () => {
      const schema: MasterDetailSchemaLike & { SourceKind?: string } = {
        Name: 'Committee Term Roster',
        SourceKind: 'query',
        KeyFields: ['PersonID'],
        Fields: [
          { Name: 'PersonID', DisplayName: 'PersonID', DataType: 'uuid', IsKey: true },
          { Name: 'CommitteeName', DisplayName: 'CommitteeName', DataType: 'string' },
          { Name: 'Role', DisplayName: 'Role', DataType: 'string' },
        ],
      };
      const rows: DisplayRecord[] = [
        { PersonID: 'p-1', CommitteeName: 'Finance', Role: 'Chair' },
        { PersonID: 'p-1', CommitteeName: 'Governance', Role: 'Member' },
      ];
      const keys = ResolveStableRowKeys(rows, schema, 'PersonID');
      expect(keys[0]).toMatch(/^qk:[0-9a-f]{16}$/);
      expect(keys[1]).toMatch(/^qk:[0-9a-f]{16}$/);
      expect(keys[0]).not.toBe(keys[1]);
    });

    it('produces sort-invariant qk:<hash> keys for keyless GROUP BY queries and keeps MJGridController expansion attached to the same row after sort', () => {
      const schema: MasterDetailSchemaLike & { SourceKind?: string } = {
        Name: 'Monthly Revenue and Order Summary',
        SourceKind: 'query',
        KeyFields: [],
        Fields: [
          { Name: 'OrderMonth', DisplayName: 'OrderMonth', DataType: 'string' },
          { Name: 'Segment', DisplayName: 'Segment', DataType: 'string' },
          { Name: 'Revenue', DisplayName: 'Revenue', DataType: 'number', IsAggregate: true },
        ],
      };
      const rowA: DisplayRecord = { OrderMonth: '2025-10', Segment: 'Producer', Revenue: 12000 };
      const rowB: DisplayRecord = { OrderMonth: '2025-11', Segment: 'Retail', Revenue: 25000 };

      const forwardKeys = ResolveStableRowKeys([rowA, rowB], schema);
      const reversedKeys = ResolveStableRowKeys([rowB, rowA], schema);
      expect(forwardKeys[0]).toBe(reversedKeys[1]);
      expect(forwardKeys[1]).toBe(reversedKeys[0]);

      const host = document.createElement('div');
      document.body.appendChild(host);
      const ctrl = new MJGridController({
        Records: [rowA, rowB],
        Schema: schema,
        RowExpandable: true,
        UseSemanticTable: true,
        AriaLabel: 'Monthly Revenue',
        Config: { masterDetail: { enabled: true } },
      });
      ctrl.Mount(host);
      expect(ctrl.ExpandRow(forwardKeys[0]!)).toBe(true);
      ctrl.SetSort('Revenue', 'desc');
      // Row A (Revenue 12000) moved to index 1, but its expanded key MUST still resolve to Row A!
      const expandedRowKeys = ctrl.ExpandedKeys;
      expect(expandedRowKeys).toEqual([forwardKeys[0]]);
      const expandedBtn = host.querySelector(`[data-mj-expand-btn="${forwardKeys[0]}"]`);
      expect(expandedBtn?.getAttribute('aria-expanded')).toBe('true');
      ctrl.Destroy();
      host.remove();
    });

    it('disambiguates truly identical duplicate rows with deterministic #2 suffix', () => {
      const schema: MasterDetailSchemaLike & { SourceKind?: string } = {
        Name: 'Duplicate Rows',
        SourceKind: 'query',
        KeyFields: [],
        Fields: [{ Name: 'Tag', DisplayName: 'Tag', DataType: 'string' }],
      };
      const rows: DisplayRecord[] = [{ Tag: 'Cheese' }, { Tag: 'Cheese' }];
      const keys = ResolveStableRowKeys(rows, schema);
      expect(keys[0]).toMatch(/^qk:[0-9a-f]{16}$/);
      expect(keys[1]).toBe(`${keys[0]}#2`);
    });
  });

  describe('Generalized TargetKind::TargetId::BindingFingerprint Cycle Guard', () => {
    it('computes key-order-independent and case-insensitive binding fingerprints', () => {
      const fp1 = ComputeBindingFingerprint({ Region: 'Midwest', CohortYear: 2025, PersonID: 'ABC-123' });
      const fp2 = ComputeBindingFingerprint({ personid: 'abc-123', cohortyear: 2025, region: 'midwest' });
      expect(fp1).toBe(fp2);
    });

    it('blocks Query A(x) -> Query B -> Query A(x) while allowing hierarchical Query A(All) -> Query A(Alpine)', () => {
      const fpAll = ComputeBindingFingerprint({ Parent: 'All' });
      const fpAlpine = ComputeBindingFingerprint({ Parent: 'Alpine' });
      const fpB = ComputeBindingFingerprint({ Category: 'Dairy' });

      const chain1 = BuildNextTargetAncestorKeys([], 'query', 'query-a', fpAll);
      expect(WouldCreateTargetCycle(chain1, 'query', 'query-a', fpAlpine)).toBe(false);
      expect(CanExpandTargetFurther(chain1, 'query', 'query-a', fpAlpine, 5)).toBe(true);

      const chain2 = BuildNextTargetAncestorKeys(chain1, 'query', 'query-b', fpB);
      expect(WouldCreateTargetCycle(chain2, 'query', 'query-a', fpAll)).toBe(true);
      expect(CanExpandTargetFurther(chain2, 'query', 'query-a', fpAll, 5)).toBe(false);
    });

    it('remains backwards-compatible with 2-segment entity::rowKey ancestor entries', () => {
      const legacyChain = [FormatAncestorEntry('MJ: People', 'P-100')];
      expect(WouldCreateTargetCycle(legacyChain, 'entity', 'MJ: People', 'p-100')).toBe(true);
      expect(WouldCreateTargetCycle(legacyChain, 'query', 'MJ: People', 'p-100')).toBe(false);

      const threeSegChain = [FormatTargetAncestorFrame('entity', 'MJ: People', 'P-100')];
      expect(WouldCreateCycle(threeSegChain, 'p-100', 'MJ: People')).toBe(true);
    });
  });

  describe('TryBuildRowFilterBindingsClause', () => {
    it('compiles eq (with IS NULL), date-bucket half-open ranges, in, gte/lte, and escaped contains across SQL Server and PostgreSQL', () => {
      const bindings: GridDetailRowFilterBinding[] = [
        { targetField: 'OrderDate', op: 'date-bucket', source: 'row-field', parentField: 'OrderMonth', dateGranularity: 'month' },
        { targetField: 'Segment', op: 'eq', source: 'row-field', parentField: 'Segment', matchNullAsIsNull: true },
        { targetField: 'Region', op: 'eq', source: 'parent-param', parentParam: 'Region' },
        { targetField: 'Status', op: 'in', source: 'static', staticValue: ['Paid', 'Open'] },
        { targetField: 'Notes', op: 'contains', source: 'static', staticValue: '100%_[vip]' },
      ];
      const row: DisplayRecord = { OrderMonth: '2025-10', Segment: null };

      const sqlSrv = TryBuildRowFilterBindingsClause(bindings, row, 'sqlserver', {
        ParentQueryParameters: { Region: 'Midwest' },
      });
      expect(sqlSrv.Ok).toBe(true);
      if (sqlSrv.Ok) {
        expect(sqlSrv.Clause).toContain("([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')");
        expect(sqlSrv.Clause).toContain('[Segment] IS NULL');
        expect(sqlSrv.Clause).toContain("[Region] = 'Midwest'");
        expect(sqlSrv.Clause).toContain("[Status] IN ('Paid', 'Open')");
        expect(sqlSrv.Clause).toContain("[Notes] LIKE N'%100\\%\\_\\[vip]%' ESCAPE '\\'");
      }

      const pg = TryBuildRowFilterBindingsClause(bindings, row, 'postgresql', {
        ParentQueryParameters: { Region: 'Midwest' },
      });
      expect(pg.Ok).toBe(true);
      if (pg.Ok) {
        expect(pg.Clause).toContain('("OrderDate" >= \'2025-10-01\' AND "OrderDate" < \'2025-11-01\')');
        expect(pg.Clause).toContain('"Segment" IS NULL');
        expect(pg.Clause).toContain('"Region" = \'Midwest\'');
      }
    });

    it('rejects invalid SQL identifiers and FLS-denied parent fields', () => {
      const badId = TryBuildRowFilterBindingsClause(
        [{ targetField: 'ID; DROP TABLE Users--', op: 'eq', source: 'static', staticValue: '1' }],
        {},
        'sqlserver',
      );
      expect(badId.Ok).toBe(false);
      if (!badId.Ok) expect(badId.Reason).toBe('invalid-config');

      const denied = TryBuildRowFilterBindingsClause(
        [{ targetField: 'SecretCode', op: 'eq', source: 'row-field', parentField: 'SSN' }],
        { SSN: '123-45-6789' },
        'sqlserver',
        { DeniedFieldNames: new Set(['ssn']) },
      );
      expect(denied.Ok).toBe(false);
      if (!denied.Ok) expect(denied.Reason).toBe('invalid-config');
    });
  });

  describe('ValidateRelatedQueryPanelConfig & ValidateGridDetailPanelConfig', () => {
    it('validates related-query panels and filterBindings on related-view panels', () => {
      const validQuery: GridDetailRelatedQueryPanelConfig = {
        id: 'rq-1',
        type: 'related-query',
        queryId: 'q-orders',
        parameterBindings: [{ parameterName: 'PersonID', source: 'row-field', parentField: 'ID' }],
      };
      expect(ValidateRelatedQueryPanelConfig(validQuery).Valid).toBe(true);
      expect(ValidateGridDetailPanelConfig(validQuery).Valid).toBe(true);

      const invalidQuery: GridDetailRelatedQueryPanelConfig = {
        id: 'rq-2',
        type: 'related-query',
        queryId: '',
        parameterBindings: [{ parameterName: 'PersonID', source: 'row-field' }],
      };
      const check = ValidateRelatedQueryPanelConfig(invalidQuery);
      expect(check.Valid).toBe(false);

      const filterBoundView: GridDetailRelatedViewPanelConfig = {
        id: 'rv-dim',
        type: 'related-view',
        relatedEntityName: 'Orders',
        foreignKeyField: '',
        filterBindings: [{ targetField: 'OrderDate', op: 'date-bucket', source: 'row-field', parentField: 'OrderMonth' }],
      };
      expect(ValidateGridDetailPanelConfig(filterBoundView).Valid).toBe(true);
    });

    it('excludes FLS-denied columns from qk:<hash> query row keys so denied values cannot leak (M6)', () => {
      const schema: IDatasetSchema & { SourceKind: string } = {
        Name: 'Member Summary',
        SourceKind: 'query',
        KeyFields: [],
        Fields: [
          { Name: 'Region', DisplayName: 'Region', DataType: 'string' },
          { Name: 'SSN', DisplayName: 'SSN', DataType: 'string', IsDenied: true } as IDatasetSchema['Fields'][number],
          { Name: 'Total', DisplayName: 'Total', DataType: 'number', IsAggregate: true },
        ],
      };
      const keysA = ResolveStableRowKeys([{ Region: 'Midwest', SSN: '111-11-1111', Total: 100 }], schema, 'ID', new Set(['ssn']));
      const keysB = ResolveStableRowKeys([{ Region: 'Midwest', SSN: '999-99-9999', Total: 100 }], schema, 'ID', new Set(['ssn']));
      expect(keysA[0]).toBe(keysB[0]);
      expect(keysA[0]).toMatch(/^qk:[0-9a-f]{16}$/);
    });

    it('distinguishes undefined from explicit null in TryBuildRowFilterBindingsClause and handles Date buckets (M5)', () => {
      // Absent row field -> missing-key (never IS NULL)
      const missingRowField = TryBuildRowFilterBindingsClause(
        [{ targetField: 'Segment', source: 'row-field', parentField: 'MissingCol', op: 'eq', matchNullAsIsNull: true }],
        { OtherCol: 'X' },
        'sqlserver',
      );
      expect(missingRowField.Ok).toBe(false);
      if (!missingRowField.Ok) expect(missingRowField.Reason).toBe('missing-key');

      // Optional absent parent-param is skipped while concrete row-field still compiles
      const skippedOptionalParam = TryBuildRowFilterBindingsClause(
        [
          { targetField: 'Region', source: 'parent-param', parentParam: 'Region', op: 'eq', matchNullAsIsNull: true },
          { targetField: 'OrderDate', source: 'row-field', parentField: 'BucketDate', op: 'date-bucket', dateGranularity: 'month' },
        ],
        { BucketDate: new Date(2025, 9, 15) },
        'postgresql',
        { ParentQueryParameters: {} },
      );
      expect(skippedOptionalParam.Ok).toBe(true);
      if (skippedOptionalParam.Ok) {
        expect(skippedOptionalParam.Clause).not.toContain('IS NULL');
        expect(skippedOptionalParam.Clause).toBe(`("OrderDate" >= '2025-10-01' AND "OrderDate" < '2025-11-01')`);
      }
    });

    it('clears Connect Target CTA button when DrilldownTabsPaneController.Update receives OnConnectTarget: null (M7)', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const schema: IDatasetSchema = {
        Name: 'Summary',
        KeyFields: [],
        Fields: [{ Name: 'Region', DisplayName: 'Region', DataType: 'string' }],
      };
      const tabs = [{ Tab: { id: 't1', label: 'Midwest', filterPredicates: [] }, Records: [{ Region: 'Midwest' }] }];
      const ctrl = new MJDrilldownTabsPaneController({
        Container: host,
        Schema: schema,
        Tabs: tabs,
        ActiveTabId: 't1',
        OnConnectTarget: () => {},
        ConnectTargetLabel: 'Connect a Detail View or Query →',
      });
      expect(host.querySelector('[data-testid="drilldown-drilldown-connect-target-btn"]')).not.toBeNull();
      ctrl.Update({ OnConnectTarget: null, HideBuiltInGrid: true });
      expect(host.querySelector('[data-testid="drilldown-drilldown-connect-target-btn"]')).toBeNull();
      ctrl.Destroy();
      host.remove();
    });
  });
});
