import { describe, it, expect } from 'vitest';
import { SQLServerDialect, PostgreSQLDialect, type CatalogIndex } from '@memberjunction/sql-dialect';
import {
   BuildEntitiesForIndexSyncSQL,
   ResolveDesiredEntityIndexes,
   DiffEntityIndexes,
   BuildEntityIndexSyncSQL,
   ClassifyCatalogIndexSource,
   IsSystemGeneratedIndexName,
   type IndexSyncEntityRef,
   type IndexSyncEntityFieldRef,
   type StoredEntityIndex,
   type StoredEntityIndexField,
} from '../Database/entity-index-sync';

const ENTITY_ORDER: IndexSyncEntityRef = {
   ID: '11111111-1111-1111-1111-111111111111',
   SchemaName: 'dbo',
   BaseTable: 'Order',
   VirtualEntity: false,
};
const ENTITY_VIRTUAL: IndexSyncEntityRef = {
   ID: '11111111-1111-1111-1111-111111111112',
   SchemaName: 'dbo',
   BaseTable: 'vwOrderSummary',
   VirtualEntity: true,
};

const FIELD_ID = '22222222-2222-2222-2222-222222222201';
const FIELD_CUSTOMER = '22222222-2222-2222-2222-222222222202';
const FIELD_STATUS = '22222222-2222-2222-2222-222222222203';
const FIELD_TOTAL = '22222222-2222-2222-2222-222222222204';

const FIELDS: IndexSyncEntityFieldRef[] = [
   { ID: FIELD_ID, EntityID: ENTITY_ORDER.ID, Name: 'ID' },
   { ID: FIELD_CUSTOMER, EntityID: ENTITY_ORDER.ID, Name: 'CustomerID' },
   { ID: FIELD_STATUS, EntityID: ENTITY_ORDER.ID, Name: 'Status' },
   { ID: FIELD_TOTAL, EntityID: ENTITY_ORDER.ID, Name: 'Total' },
];

function catalogIdx(overrides: Partial<CatalogIndex>): CatalogIndex {
   return {
      SchemaName: 'dbo',
      TableName: 'Order',
      IndexName: 'IX_Order_CustomerID',
      IndexType: 'BTree',
      NativeType: 'NONCLUSTERED',
      IsUnique: false,
      IsPrimaryKey: false,
      IsClustered: false,
      FilterDefinition: null,
      HasExpressions: false,
      Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
      ...overrides,
   };
}

describe('entity-index-sync', () => {
   it('ignores non-entity tables and virtual entities, and marks IDX_AUTO_MJ_FKEY_* as CodeGen', () => {
      const catalog: CatalogIndex[] = [
         catalogIdx({ IndexName: 'IDX_AUTO_MJ_FKEY_Order_CustomerID' }),
         catalogIdx({ TableName: 'flyway_schema_history', IndexName: 'PK_flyway' }),
         catalogIdx({ TableName: 'vwOrderSummary', IndexName: 'IX_Virtual' }),
         catalogIdx({
            IndexName: 'IX_Order_LowerStatus_Expr',
            HasExpressions: true,
            Fields: [
               { ColumnName: null, Expression: 'lower(status)', Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ColumnName: 'Total', Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
            ],
         }),
      ];

      const desired = ResolveDesiredEntityIndexes(catalog, [ENTITY_ORDER, ENTITY_VIRTUAL], FIELDS);
      expect(desired).toHaveLength(2);

      const fkIdx = desired.find((d) => d.Name === 'IDX_AUTO_MJ_FKEY_Order_CustomerID')!;
      expect(fkIdx.Source).toBe('CodeGen');
      expect(fkIdx.Fields).toEqual([
         { EntityFieldID: FIELD_CUSTOMER, ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ]);

      const exprIdx = desired.find((d) => d.Name === 'IX_Order_LowerStatus_Expr')!;
      expect(exprIdx.Source).toBe('Database');
      expect(exprIdx.HasExpressions).toBe(true);
      expect(exprIdx.Fields).toEqual([
         { EntityFieldID: null, ColumnName: null, Expression: 'lower(status)', Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { EntityFieldID: FIELD_TOTAL, ColumnName: 'Total', Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
      ]);

      expect(ClassifyCatalogIndexSource('idx_auto_mj_fkey_Foo_Bar')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('IX_Foo_Bar')).toBe('Database');
   });

   it('adds new indexes, updates changed ones, and deletes removed Active indexes', () => {
      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({ IndexName: 'PK_Order', IsPrimaryKey: true, IsUnique: true, IsClustered: true, NativeType: 'CLUSTERED', Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }] }),
            catalogIdx({
               IndexName: 'IX_Order_Status',
               FilterDefinition: "([Status]<>'Closed')",
               Fields: [
                  { ColumnName: 'Status', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'DESC' },
                  { ColumnName: 'Total', Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
               ],
            }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );

      const stored: StoredEntityIndex[] = [
         {
            ID: 'aaaa-0001', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Status',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: 'aaaa-0002', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Dropped',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const storedFields: StoredEntityIndexField[] = [
         { ID: 'f-1', EntityIndexID: 'aaaa-0001', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];

      const changes = DiffEntityIndexes(desired, stored, storedFields);
      expect(changes.Inserts.map((i) => i.Name)).toEqual(['PK_Order']);
      expect(changes.Updates).toHaveLength(1);
      expect(changes.Updates[0]).toMatchObject({ ID: 'aaaa-0001', HeaderChanged: true, FieldsChanged: true, PromotedFromProposed: false });
      expect(changes.Deletes.map((d) => d.Name)).toEqual(['IX_Order_Dropped']);
   });

   it('preserves Proposed and Rejected rows and never deletes them', () => {
      const stored: StoredEntityIndex[] = [
         {
            ID: 'prop-1', EntityID: ENTITY_ORDER.ID, Name: 'IX_Proposed_Customer',
            IndexType: 'BTree', NativeType: '', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'DBAutoDoc', Status: 'Proposed', Description: 'Missing FK index',
         },
         {
            ID: 'rej-1', EntityID: ENTITY_ORDER.ID, Name: 'IX_Rejected_Total',
            IndexType: 'BTree', NativeType: '', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'DBAutoDoc', Status: 'Rejected', Description: 'Not needed',
         },
      ];

      const changes = DiffEntityIndexes([], stored, []);
      expect(changes.Inserts).toEqual([]);
      expect(changes.Updates).toEqual([]);
      expect(changes.Deletes).toEqual([]);
   });

   it('promotes Proposed rows to Active when matched by name or normalized signature, preserving DBAutoDoc source', () => {
      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({ IndexName: 'IX_DBA_Created_CustomerID', Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }] }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );

      const stored: StoredEntityIndex[] = [
         {
            ID: 'prop-sig', EntityID: ENTITY_ORDER.ID, Name: 'IX_Proposed_Order_CustomerID',
            IndexType: 'BTree', NativeType: '', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'DBAutoDoc', Status: 'Proposed', Description: 'FK coverage',
         },
      ];
      const storedFields: StoredEntityIndexField[] = [
         { ID: 'pf-1', EntityIndexID: 'prop-sig', EntityFieldID: FIELD_CUSTOMER.toUpperCase(), Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];

      const changes = DiffEntityIndexes(desired, stored, storedFields);
      expect(changes.Inserts).toEqual([]);
      expect(changes.Deletes).toEqual([]);
      expect(changes.Updates).toHaveLength(1);
      expect(changes.Updates[0]).toMatchObject({
         ID: 'prop-sig',
         PromotedFromProposed: true,
         HeaderChanged: true,
         FieldsChanged: false,
      });
      expect(changes.Updates[0].Desired.Name).toBe('IX_DBA_Created_CustomerID');
      expect(changes.Updates[0].Desired.Status).toBe('Active');
      expect(changes.Updates[0].Desired.Source).toBe('DBAutoDoc');
   });

   it('emits dialect-specific SQL for SQL Server and PostgreSQL', () => {
      const desired = ResolveDesiredEntityIndexes([catalogIdx({})], [ENTITY_ORDER], FIELDS);
      const changes = DiffEntityIndexes(desired, [], []);
      let seq = 0;
      const nextId = () => `id-${++seq}`;

      const mssql = BuildEntityIndexSyncSQL(new SQLServerDialect(), '__mj', changes, nextId);
      expect(mssql).toHaveLength(2);
      expect(mssql[0]).toContain('INSERT INTO [__mj].[EntityIndex]');
      expect(mssql[1]).toContain('INSERT INTO [__mj].[EntityIndexField]');

      const pg = BuildEntityIndexSyncSQL(new PostgreSQLDialect(), '__mj', changes, nextId);
      expect(pg).toHaveLength(2);
      expect(pg[0]).toContain('INSERT INTO "__mj"."EntityIndex"');
      expect(pg[1]).toContain('INSERT INTO "__mj"."EntityIndexField"');
   });

   it('matches system-named primary keys and unique constraints by structure across hosts with zero diff (Finding 261)', () => {
      expect(IsSystemGeneratedIndexName('PK__Explorer__3214EC271BB186EE')).toBe(true);
      expect(IsSystemGeneratedIndexName('UQ__Order__A1B2C3D4E5F60708')).toBe(true);
      expect(IsSystemGeneratedIndexName('PK_Order')).toBe(false);
      expect(IsSystemGeneratedIndexName('IDX_AUTO_MJ_FKEY_Order_CustomerID')).toBe(false);

      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({
               IndexName: 'PK__Order__3214EC271BB186EE',
               IsPrimaryKey: true,
               IsUnique: true,
               IsClustered: true,
               NativeType: 'CLUSTERED',
               Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );

      // Host B already seeded the same PK structure under its own SQL Server random suffix
      const storedOnAnotherHost: StoredEntityIndex[] = [
         {
            ID: 'host-b-pk',
            EntityID: ENTITY_ORDER.ID,
            Name: 'PK__Order__99999999AABBCCDD',
            IndexType: 'BTree',
            NativeType: 'CLUSTERED',
            IsUnique: true,
            IsPrimaryKey: true,
            IsClustered: true,
            FilterDefinition: null,
            HasExpressions: false,
            Source: 'Database',
            Status: 'Active',
            Description: null,
         },
      ];
      const storedFields: StoredEntityIndexField[] = [
         { ID: 'host-b-f1', EntityIndexID: 'host-b-pk', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];

      const changes = DiffEntityIndexes(desired, storedOnAnotherHost, storedFields);
      expect(changes.Inserts).toEqual([]);
      expect(changes.Updates).toEqual([]);
      expect(changes.Deletes).toEqual([]);
   });

   it('never emits a system-generated PK/UQ name literal into generated sync SQL on insert or update (Finding 261)', () => {
      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({
               IndexName: 'PK__Order__3214EC271BB186EE',
               IsPrimaryKey: true,
               IsUnique: true,
               IsClustered: true,
               NativeType: 'CLUSTERED',
               Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );

      let seq = 0;
      const nextId = () => `sys-${++seq}`;

      // Fresh insert resolves host name from sys.indexes / pg_index instead of hardcoding PK__...
      const insertChanges = DiffEntityIndexes(desired, [], []);
      expect(insertChanges.Inserts).toHaveLength(1);

      const mssqlInsert = BuildEntityIndexSyncSQL(new SQLServerDialect(), '__mj', insertChanges, nextId);
      expect(mssqlInsert).toHaveLength(2);
      expect(mssqlInsert.join('\n')).not.toContain('PK__Order__3214EC271BB186EE');
      expect(mssqlInsert[0]).toContain('FROM sys.indexes i');
      expect(mssqlInsert[0]).toContain('AND i.is_unique_constraint = 0');
      expect(mssqlInsert[0]).toContain('ORDER BY i.index_id');
      expect(mssqlInsert[0]).toContain("c.name = 'ID'");
      expect(mssqlInsert[1]).toContain('FROM [__mj].[EntityIndex] ei');
      expect(mssqlInsert[1]).toContain('AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityIndexField] existingField');

      const pgInsert = BuildEntityIndexSyncSQL(new PostgreSQLDialect(), '__mj', insertChanges, nextId);
      expect(pgInsert).toHaveLength(2);
      expect(pgInsert.join('\n')).not.toContain('PK__Order__3214EC271BB186EE');
      expect(pgInsert[0]).toContain('FROM pg_index ix');
      expect(pgInsert[0]).toContain('ORDER BY ix.indexrelid LIMIT 1');
      expect(pgInsert[1]).toContain('ORDER BY ix.indexrelid LIMIT 1');

      // System-named UNIQUE constraint requires i.is_unique_constraint = 1 on SQL Server (Finding 288)
      const uqDesired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({
               IndexName: 'UQ__Order__A1B2C3D4E5F60708',
               IsPrimaryKey: false,
               IsUnique: true,
               IsClustered: false,
               NativeType: 'NONCLUSTERED',
               Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );
      const uqChanges = DiffEntityIndexes(uqDesired, [], []);
      const uqMssql = BuildEntityIndexSyncSQL(new SQLServerDialect(), '__mj', uqChanges, nextId);
      expect(uqMssql.join('\n')).not.toContain('UQ__Order__A1B2C3D4E5F60708');
      expect(uqMssql[0]).toContain('AND i.is_primary_key = 0');
      expect(uqMssql[0]).toContain('AND i.is_unique = 1');
      expect(uqMssql[0]).toContain('AND i.is_unique_constraint = 1');
      expect(uqMssql[0]).toContain('ORDER BY i.index_id');

      // Structural property change on an existing system-named PK omits Name from UPDATE SET and never uses build ID
      const storedChanged: StoredEntityIndex[] = [
         {
            ID: 'host-b-pk',
            EntityID: ENTITY_ORDER.ID,
            Name: 'PK__Order__99999999AABBCCDD',
            IndexType: 'BTree',
            NativeType: 'NONCLUSTERED',
            IsUnique: true,
            IsPrimaryKey: true,
            IsClustered: false,
            FilterDefinition: null,
            HasExpressions: false,
            Source: 'Database',
            Status: 'Active',
            Description: null,
         },
      ];
      const storedFields: StoredEntityIndexField[] = [
         { ID: 'host-b-f1', EntityIndexID: 'host-b-pk', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];
      const updateChanges = DiffEntityIndexes(desired, storedChanged, storedFields);
      expect(updateChanges.Updates).toHaveLength(1);
      const mssqlUpdate = BuildEntityIndexSyncSQL(new SQLServerDialect(), '__mj', updateChanges, nextId);
      expect(mssqlUpdate.join('\n')).not.toContain('PK__Order__');
      expect(mssqlUpdate.join('\n')).not.toContain('host-b-pk');
      expect(mssqlUpdate[0]).toContain("LIKE 'PK!_!_%!_!_%' ESCAPE '!'");
   });

   it('tags IDX_AUTO_MJ_FKEY_, IDX_AUTO_MJ_SOFTPK_, and IDX_FTS_ prefixes as CodeGen case-insensitively (Finding 289)', () => {
      expect(ClassifyCatalogIndexSource('IDX_AUTO_MJ_FKEY_Order_CustomerID')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('idx_auto_mj_fkey_order_customer_id')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('IDX_AUTO_MJ_SOFTPK_Order')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('idx_auto_mj_softpk_order')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('IDX_FTS_Order')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('idx_fts_order')).toBe('CodeGen');
      expect(ClassifyCatalogIndexSource('IX_Order_Status')).toBe('Database');
      expect(ClassifyCatalogIndexSource('PK_Order')).toBe('Database');

      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({ IndexName: 'IDX_AUTO_MJ_FKEY_Order_CustomerID' }),
            catalogIdx({ IndexName: 'idx_auto_mj_softpk_order' }),
            catalogIdx({ IndexName: 'IDX_FTS_Order' }),
            catalogIdx({ IndexName: 'IX_Order_Status' }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );
      const sourceByName = Object.fromEntries(desired.map((d) => [d.Name, d.Source]));
      expect(sourceByName).toEqual({
         IDX_AUTO_MJ_FKEY_Order_CustomerID: 'CodeGen',
         idx_auto_mj_softpk_order: 'CodeGen',
         IDX_FTS_Order: 'CodeGen',
         IX_Order_Status: 'Database',
      });
   });

   it('tracks EVERY non-virtual entity sharing a single (SchemaName, BaseTable) and orders entities deterministically (Finding 286)', () => {
      const entityB: IndexSyncEntityRef = {
         ID: '11111111-1111-1111-1111-111111111199',
         SchemaName: 'dbo',
         BaseTable: 'Order',
         VirtualEntity: false,
      };
      const fieldsBoth: IndexSyncEntityFieldRef[] = [
         ...FIELDS,
         { ID: '33333333-3333-3333-3333-333333333301', EntityID: entityB.ID, Name: 'ID' },
         { ID: '33333333-3333-3333-3333-333333333302', EntityID: entityB.ID, Name: 'CustomerID' },
      ];

      expect(BuildEntitiesForIndexSyncSQL(new SQLServerDialect(), '__mj', [])).toContain('ORDER BY e.[ID]');
      expect(BuildEntitiesForIndexSyncSQL(new PostgreSQLDialect(), '__mj', [])).toContain('ORDER BY e."ID"');

      const desired = ResolveDesiredEntityIndexes(
         [catalogIdx({ IndexName: 'IX_Order_CustomerID' })],
         [ENTITY_ORDER, entityB],
         fieldsBoth,
      );
      expect(desired).toHaveLength(2);
      expect(desired.map((d) => d.EntityID)).toEqual([ENTITY_ORDER.ID, entityB.ID]);
      expect(desired[0].Fields[0].EntityFieldID).toBe(FIELD_CUSTOMER);
      expect(desired[1].Fields[0].EntityFieldID).toBe('33333333-3333-3333-3333-333333333302');

      // When both entities already have stored rows, DiffEntityIndexes produces zero churn and deletes neither
      const stored: StoredEntityIndex[] = [
         {
            ID: 'stored-a', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_CustomerID',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: 'stored-b', EntityID: entityB.ID, Name: 'IX_Order_CustomerID',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const storedFields: StoredEntityIndexField[] = [
         { ID: 'sf-a', EntityIndexID: 'stored-a', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'sf-b', EntityIndexID: 'stored-b', EntityFieldID: '33333333-3333-3333-3333-333333333302', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];
      const diff = DiffEntityIndexes(desired, stored, storedFields);
      expect(diff.Inserts).toEqual([]);
      expect(diff.Updates).toEqual([]);
      expect(diff.Deletes).toEqual([]);
   });

   it('emits ZERO build-machine EntityIndex.ID literals and applies cleanly against a simulated host DB with different IDs (Findings 282 & 283)', () => {
      const BUILD_IDX_STATUS = 'build-id-status-0001';
      const BUILD_IDX_DROPPED = 'build-id-dropped-0002';
      const BUILD_IDX_PROPOSED = 'build-id-proposed-0003';
      const BUILD_IDX_SYSPK_RENAMED = 'build-id-syspk-0004';
      const BUILD_IDX_SYSUQ_DROPPED = 'build-id-sysuq-0005';

      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({
               IndexName: 'PK_Order',
               IsPrimaryKey: true,
               IsUnique: true,
               IsClustered: true,
               NativeType: 'CLUSTERED',
               Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
            catalogIdx({
               IndexName: 'IX_Order_Status',
               FilterDefinition: "([Status]<>'Closed')",
               Fields: [
                  { ColumnName: 'Status', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'DESC' },
                  { ColumnName: 'Total', Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
               ],
            }),
            catalogIdx({
               IndexName: 'IX_DBA_Created_CustomerID',
               Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
            catalogIdx({
               IndexName: 'IX_Order_Total_New',
               Fields: [{ ColumnName: 'Total', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );

      const buildStored: StoredEntityIndex[] = [
         {
            ID: BUILD_IDX_STATUS, EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Status',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: BUILD_IDX_DROPPED, EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Dropped',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: BUILD_IDX_PROPOSED, EntityID: ENTITY_ORDER.ID, Name: 'IX_Proposed_Order_CustomerID',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'DBAutoDoc', Status: 'Proposed', Description: 'FK coverage',
         },
         {
            ID: BUILD_IDX_SYSPK_RENAMED, EntityID: ENTITY_ORDER.ID, Name: 'PK__Order__1122334455667788',
            IndexType: 'BTree', NativeType: 'CLUSTERED', IsUnique: true, IsPrimaryKey: true,
            IsClustered: true, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: BUILD_IDX_SYSUQ_DROPPED, EntityID: ENTITY_ORDER.ID, Name: 'UQ__Order__1122334455667799',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: true, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const buildStoredFields: StoredEntityIndexField[] = [
         { ID: 'bf-1', EntityIndexID: BUILD_IDX_STATUS, EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-2', EntityIndexID: BUILD_IDX_PROPOSED, EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-3', EntityIndexID: BUILD_IDX_SYSPK_RENAMED, EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-4', EntityIndexID: BUILD_IDX_SYSUQ_DROPPED, EntityFieldID: FIELD_TOTAL, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];

      const changes = DiffEntityIndexes(desired, buildStored, buildStoredFields);

      for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
         let seq = 0;
         const stmts = BuildEntityIndexSyncSQL(dialect, '__mj', changes, () => `gen-${++seq}`);
         const allSql = stmts.join('\n');

         // 1. ZERO build-machine EntityIndex.ID literals anywhere in generated SQL
         for (const buildId of [BUILD_IDX_STATUS, BUILD_IDX_DROPPED, BUILD_IDX_PROPOSED, BUILD_IDX_SYSPK_RENAMED, BUILD_IDX_SYSUQ_DROPPED]) {
            expect(allSql).not.toContain(buildId);
         }
         // 2. ZERO system-generated constraint name literals
         expect(allSql).not.toContain('PK__Order__1122334455667788');
         expect(allSql).not.toContain('UQ__Order__1122334455667799');
         // 3. Guarded named INSERT + parent-resolved EntityIndexField INSERTs
         expect(allSql).toContain('WHERE NOT EXISTS (SELECT 1 FROM');
         expect(allSql).toContain('existingField.');

         // 4. Execute the emitted SQL against a simulated host DB whose EntityIndex.IDs and system names DIFFER
         const host = new SimulatedHostIndexDB(
            [
               {
                  ID: 'HOST-STATUS-9991', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Status',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
               {
                  ID: 'HOST-DROPPED-9992', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Dropped',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
               {
                  ID: 'HOST-PROPOSED-9993', EntityID: ENTITY_ORDER.ID, Name: 'IX_Proposed_Order_CustomerID',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'DBAutoDoc', Status: 'Proposed', Description: 'FK coverage',
               },
               {
                  ID: 'HOST-SYSPK-9994', EntityID: ENTITY_ORDER.ID, Name: 'PK__Order__AABBCCDDEEFF0011',
                  IndexType: 'BTree', NativeType: 'CLUSTERED', IsUnique: true, IsPrimaryKey: true,
                  IsClustered: true, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
               {
                  ID: 'HOST-SYSUQ-9995', EntityID: ENTITY_ORDER.ID, Name: 'UQ__Order__AABBCCDDEEFF0022',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: true, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
            ],
            [
               { ID: 'hf-1', EntityIndexID: 'HOST-STATUS-9991', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ID: 'hf-2', EntityIndexID: 'HOST-PROPOSED-9993', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ID: 'hf-3', EntityIndexID: 'HOST-SYSPK-9994', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ID: 'hf-4', EntityIndexID: 'HOST-SYSUQ-9995', EntityFieldID: FIELD_TOTAL, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            ],
         );

         // Apply once -> all changes land on the host's own IDs with zero FK/UQ violations
         host.ApplyAll(stmts);
         expect(host.Indexes.map((i) => i.Name).sort()).toEqual([
            'IX_DBA_Created_CustomerID',
            'IX_Order_Status',
            'IX_Order_Total_New',
            'PK_Order',
         ]);

         // Host-side IX_Order_Status kept its host ID, updated FilterDefinition, and replaced fields under HOST-STATUS-9991
         const statusIdx = host.Indexes.find((i) => i.Name === 'IX_Order_Status')!;
         expect(statusIdx.ID).toBe('HOST-STATUS-9991');
         expect(statusIdx.FilterDefinition).toBe("([Status]<>'Closed')");
         const statusFields = host.Fields.filter((f) => f.EntityIndexID === 'HOST-STATUS-9991');
         expect(statusFields).toHaveLength(2);
         expect(statusFields.map((f) => [f.Sequence, f.EntityFieldID, f.Role, f.SortDirection])).toEqual([
            [1, FIELD_STATUS, 'Key', 'DESC'],
            [2, FIELD_TOTAL, 'Include', 'ASC'],
         ]);

         // Proposed row promoted in-place to Active + renamed, keeping its host ID
         const promotedIdx = host.Indexes.find((i) => i.Name === 'IX_DBA_Created_CustomerID')!;
         expect(promotedIdx.ID).toBe('HOST-PROPOSED-9993');
         expect(promotedIdx.Status).toBe('Active');
         expect(promotedIdx.Source).toBe('DBAutoDoc');

         // System-named PK renamed in-place to deterministic PK_Order, keeping its host ID
         const pkIdx = host.Indexes.find((i) => i.Name === 'PK_Order')!;
         expect(pkIdx.ID).toBe('HOST-SYSPK-9994');
         expect(host.Fields.filter((f) => f.EntityIndexID === pkIdx.ID)).toHaveLength(1);

         // Dropped named index AND dropped system-named UQ (under Host B's random suffix!) both removed
         expect(host.Indexes.find((i) => i.Name === 'IX_Order_Dropped')).toBeUndefined();
         expect(host.Indexes.find((i) => i.Name.startsWith('UQ__Order__'))).toBeUndefined();

         // Newly inserted IX_Order_Total_New + its field exist
         const newIdx = host.Indexes.find((i) => i.Name === 'IX_Order_Total_New')!;
         expect(host.Fields.filter((f) => f.EntityIndexID === newIdx.ID)).toHaveLength(1);

         // 5. Re-applying the exact same batch (Open App upgrade / idempotency check, Finding 283) succeeds with zero collisions or duplicates
         const snapshotIndexes = JSON.stringify(host.Indexes);
         const snapshotFieldsCount = host.Fields.length;
         host.ApplyAll(stmts);
         expect(JSON.stringify(host.Indexes)).toBe(snapshotIndexes);
         expect(host.Fields).toHaveLength(snapshotFieldsCount);
      }
   });

   it('applies plain named inserts idempotently onto a host whose apply-time seed already created those rows under different IDs (Finding 283)', () => {
      const desired = ResolveDesiredEntityIndexes(
         [catalogIdx({ IndexName: 'IX_Order_CustomerID' })],
         [ENTITY_ORDER],
         FIELDS,
      );
      // Captured on a clean Open App build DB with zero stored rows -> emits INSERTs
      const capturedChanges = DiffEntityIndexes(desired, [], []);
      expect(capturedChanges.Inserts).toHaveLength(1);

      for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
         let seq = 0;
         const stmts = BuildEntityIndexSyncSQL(dialect, '__mj', capturedChanges, () => `app-${++seq}`);

         // Host already seeded IX_Order_CustomerID with its own random ID and field row
         const host = new SimulatedHostIndexDB(
            [
               {
                  ID: 'HOST-SEEDED-IDX-1', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_CustomerID',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
            ],
            [
               { ID: 'HOST-SEEDED-FLD-1', EntityIndexID: 'HOST-SEEDED-IDX-1', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            ],
         );

         host.ApplyAll(stmts);
         expect(host.Indexes).toHaveLength(1);
         expect(host.Indexes[0].ID).toBe('HOST-SEEDED-IDX-1');
         expect(host.Fields).toHaveLength(1);
         expect(host.Fields[0].ID).toBe('HOST-SEEDED-FLD-1');
      }
   });

   it('creates index and fields cleanly via guarded INSERT fallback when a promotion, rename, or header change runs on a host lacking the prior row (Finding 301)', () => {
      const desired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({
               IndexName: 'IX_DBA_Created_CustomerID',
               Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
            catalogIdx({
               IndexName: 'PK_Order',
               IsPrimaryKey: true,
               IsUnique: true,
               IsClustered: true,
               NativeType: 'CLUSTERED',
               Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
            catalogIdx({
               IndexName: 'IX_Order_Status',
               FilterDefinition: "([Status]<>'Closed')",
               Fields: [
                  { ColumnName: 'Status', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'DESC' },
                  { ColumnName: 'Total', Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
               ],
            }),
            catalogIdx({
               IndexName: 'IX_Order_Total',
               FilterDefinition: '([Total]>0)',
               Fields: [{ ColumnName: 'Total', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );

      // Build DB had a Proposed row (promotion), a system-named PK (rename), a header+field change, and a header-only change
      const buildStored: StoredEntityIndex[] = [
         {
            ID: 'b-prop', EntityID: ENTITY_ORDER.ID, Name: 'IX_Proposed_Order_CustomerID',
            IndexType: 'BTree', NativeType: '', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'DBAutoDoc', Status: 'Proposed', Description: 'Build-only proposal',
         },
         {
            ID: 'b-syspk', EntityID: ENTITY_ORDER.ID, Name: 'PK__Order__1122334455667788',
            IndexType: 'BTree', NativeType: 'CLUSTERED', IsUnique: true, IsPrimaryKey: true,
            IsClustered: true, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: 'b-hdr-fld', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Status',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: 'b-hdr-only', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Total',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const buildStoredFields: StoredEntityIndexField[] = [
         { ID: 'bf-1', EntityIndexID: 'b-prop', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-2', EntityIndexID: 'b-syspk', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-3', EntityIndexID: 'b-hdr-fld', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-4', EntityIndexID: 'b-hdr-only', EntityFieldID: FIELD_TOTAL, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];

      const changes = DiffEntityIndexes(desired, buildStored, buildStoredFields);
      expect(changes.Inserts).toEqual([]);
      expect(changes.Updates).toHaveLength(4);

      for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
         let seq = 0;
         const stmts = BuildEntityIndexSyncSQL(dialect, '__mj', changes, () => `f301-${++seq}`);

         // 1. Target host LACKS all four rows (e.g. build-only Proposed row / fresh host)
         const emptyHost = new SimulatedHostIndexDB([], []);
         emptyHost.ApplyAll(stmts);

         expect(emptyHost.Indexes.map((i) => i.Name).sort()).toEqual([
            'IX_DBA_Created_CustomerID',
            'IX_Order_Status',
            'IX_Order_Total',
            'PK_Order',
         ]);
         for (const row of emptyHost.Indexes) {
            expect(row.Status).toBe('Active');
         }

         const promoted = emptyHost.Indexes.find((i) => i.Name === 'IX_DBA_Created_CustomerID')!;
         expect(promoted.Source).toBe('DBAutoDoc');
         expect(promoted.Description).toBe('Build-only proposal');
         expect(emptyHost.Fields.filter((f) => f.EntityIndexID === promoted.ID).map((f) => f.EntityFieldID)).toEqual([FIELD_CUSTOMER]);

         const pk = emptyHost.Indexes.find((i) => i.Name === 'PK_Order')!;
         expect(emptyHost.Fields.filter((f) => f.EntityIndexID === pk.ID).map((f) => f.EntityFieldID)).toEqual([FIELD_ID]);

         const statusIdx = emptyHost.Indexes.find((i) => i.Name === 'IX_Order_Status')!;
         expect(statusIdx.FilterDefinition).toBe("([Status]<>'Closed')");
         expect(emptyHost.Fields.filter((f) => f.EntityIndexID === statusIdx.ID).map((f) => [f.Sequence, f.EntityFieldID, f.Role, f.SortDirection])).toEqual([
            [1, FIELD_STATUS, 'Key', 'DESC'],
            [2, FIELD_TOTAL, 'Include', 'ASC'],
         ]);

         const totalIdx = emptyHost.Indexes.find((i) => i.Name === 'IX_Order_Total')!;
         expect(totalIdx.FilterDefinition).toBe('([Total]>0)');
         expect(emptyHost.Fields.filter((f) => f.EntityIndexID === totalIdx.ID).map((f) => f.EntityFieldID)).toEqual([FIELD_TOTAL]);

         // Re-applying onto emptyHost is idempotent
         const snapIdx = JSON.stringify(emptyHost.Indexes);
         const snapFldCount = emptyHost.Fields.length;
         emptyHost.ApplyAll(stmts);
         expect(JSON.stringify(emptyHost.Indexes)).toBe(snapIdx);
         expect(emptyHost.Fields).toHaveLength(snapFldCount);

         // 2. Host that ALREADY has the rows under different IDs preserves its host IDs and stays idempotent
         const existingHost = new SimulatedHostIndexDB(
            [
               { ...buildStored[0], ID: 'HOST-PROP-1' },
               { ...buildStored[1], ID: 'HOST-SYSPK-1', Name: 'PK__Order__AABBCCDDEEFF0011' },
               { ...buildStored[2], ID: 'HOST-STATUS-1' },
               { ...buildStored[3], ID: 'HOST-TOTAL-1' },
            ],
            [
               { ...buildStoredFields[0], ID: 'hf-1', EntityIndexID: 'HOST-PROP-1' },
               { ...buildStoredFields[1], ID: 'hf-2', EntityIndexID: 'HOST-SYSPK-1' },
               { ...buildStoredFields[2], ID: 'hf-3', EntityIndexID: 'HOST-STATUS-1' },
               { ...buildStoredFields[3], ID: 'hf-4', EntityIndexID: 'HOST-TOTAL-1' },
            ],
         );
         existingHost.ApplyAll(stmts);
         expect(existingHost.Indexes.find((i) => i.Name === 'IX_DBA_Created_CustomerID')!.ID).toBe('HOST-PROP-1');
         expect(existingHost.Indexes.find((i) => i.Name === 'PK_Order')!.ID).toBe('HOST-SYSPK-1');
         expect(existingHost.Indexes.find((i) => i.Name === 'IX_Order_Status')!.ID).toBe('HOST-STATUS-1');
         expect(existingHost.Indexes.find((i) => i.Name === 'IX_Order_Total')!.ID).toBe('HOST-TOTAL-1');
         expect(existingHost.Fields).toHaveLength(5);
      }
   });

   it('scopes named DELETE statements to Status = Active so host Proposed and Rejected rows survive (Finding 302)', () => {
      const buildStored: StoredEntityIndex[] = [
         {
            ID: 'b-drop-1', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_SharedName',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const changes = DiffEntityIndexes([], buildStored, []);
      expect(changes.Deletes).toHaveLength(1);

      const mssqlStmts = BuildEntityIndexSyncSQL(new SQLServerDialect(), '__mj', changes, () => 'unused');
      expect(mssqlStmts).toHaveLength(1);
      expect(mssqlStmts[0]).toContain("AND [Status] = 'Active'");

      const pgStmts = BuildEntityIndexSyncSQL(new PostgreSQLDialect(), '__mj', changes, () => 'unused');
      expect(pgStmts).toHaveLength(1);
      expect(pgStmts[0]).toContain(`AND "Status" = 'Active'`);

      for (const stmts of [mssqlStmts, pgStmts]) {
         // Host with a Proposed row sharing the deleted index name -> MUST survive
         const hostProposed = new SimulatedHostIndexDB(
            [{ ...buildStored[0], ID: 'HOST-PROP', Status: 'Proposed', Source: 'DBAutoDoc' }],
            [{ ID: 'hpf-1', EntityIndexID: 'HOST-PROP', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         );
         hostProposed.ApplyAll(stmts);
         expect(hostProposed.Indexes).toHaveLength(1);
         expect(hostProposed.Indexes[0].Status).toBe('Proposed');
         expect(hostProposed.Fields).toHaveLength(1);

         // Host with a Rejected row sharing the deleted index name -> MUST survive
         const hostRejected = new SimulatedHostIndexDB(
            [{ ...buildStored[0], ID: 'HOST-REJ', Status: 'Rejected', Source: 'DBAutoDoc' }],
            [{ ID: 'hrf-1', EntityIndexID: 'HOST-REJ', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         );
         hostRejected.ApplyAll(stmts);
         expect(hostRejected.Indexes).toHaveLength(1);
         expect(hostRejected.Indexes[0].Status).toBe('Rejected');
         expect(hostRejected.Fields).toHaveLength(1);

         // Host with an Active row sharing the deleted index name -> IS deleted
         const hostActive = new SimulatedHostIndexDB(
            [{ ...buildStored[0], ID: 'HOST-ACT', Status: 'Active' }],
            [{ ID: 'haf-1', EntityIndexID: 'HOST-ACT', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         );
         hostActive.ApplyAll(stmts);
         expect(hostActive.Indexes).toHaveLength(0);
         expect(hostActive.Fields).toHaveLength(0);
      }
   });

   it('updates Name from host catalog when a literal-named row matches a system-named index on both SQL Server and PostgreSQL, converging to zero diff (Finding 303)', () => {
      const buildCatalog: CatalogIndex[] = [
         catalogIdx({
            IndexName: 'PK__Order__3214EC271BB186EE',
            IsPrimaryKey: true,
            IsUnique: true,
            IsClustered: true,
            NativeType: 'CLUSTERED',
            Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         }),
         catalogIdx({
            IndexName: 'UQ__Order__A1B2C3D4E5F60708',
            IsPrimaryKey: false,
            IsUnique: true,
            IsClustered: false,
            NativeType: 'NONCLUSTERED',
            Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         }),
      ];
      const desired = ResolveDesiredEntityIndexes(buildCatalog, [ENTITY_ORDER], FIELDS);

      // Build DB stored rows under literal names (one Active PK + one Proposed UQ with changed SortDirection)
      const buildStored: StoredEntityIndex[] = [
         {
            ID: 'b-lit-pk', EntityID: ENTITY_ORDER.ID, Name: 'PK_Order',
            IndexType: 'BTree', NativeType: 'CLUSTERED', IsUnique: true, IsPrimaryKey: true,
            IsClustered: true, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: 'b-lit-uq', EntityID: ENTITY_ORDER.ID, Name: 'UQ_Order_CustomerID',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: true, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const buildStoredFields: StoredEntityIndexField[] = [
         { ID: 'bf-pk', EntityIndexID: 'b-lit-pk', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-uq', EntityIndexID: 'b-lit-uq', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'DESC' },
      ];

      // Note: UQ_Order_CustomerID has SortDirection=DESC on stored vs ASC on catalog; test both exact match & FieldsChanged
      const changes = DiffEntityIndexes(desired, buildStored, [
         buildStoredFields[0],
         { ...buildStoredFields[1], SortDirection: 'ASC' },
      ]);
      expect(changes.Inserts).toEqual([]);
      expect(changes.Deletes).toEqual([]);
      expect(changes.Updates).toHaveLength(2);
      // Force FieldsChanged on the UQ update to verify combined 303 + FieldsChanged + 301 fallback
      changes.Updates[1] = {
         ...changes.Updates[1],
         FieldsChanged: true,
         PreviousFields: [buildStoredFields[1]],
      };

      const hostCatalog: CatalogIndex[] = [
         catalogIdx({
            IndexName: 'PK__Order__HOSTAA11BB22CC33',
            IsPrimaryKey: true,
            IsUnique: true,
            IsClustered: true,
            NativeType: 'CLUSTERED',
            Fields: [{ ColumnName: 'ID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         }),
         catalogIdx({
            IndexName: 'UQ__Order__HOSTDD44EE55FF66',
            IsPrimaryKey: false,
            IsUnique: true,
            IsClustered: false,
            NativeType: 'NONCLUSTERED',
            Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         }),
      ];

      for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
         let seq = 0;
         const stmts = BuildEntityIndexSyncSQL(dialect, '__mj', changes, () => `f303-${++seq}`);
         const allSql = stmts.join('\n');

         // NEVER leak build-machine random suffixes
         expect(allSql).not.toContain('PK__Order__3214EC271BB186EE');
         expect(allSql).not.toContain('UQ__Order__A1B2C3D4E5F60708');

         if (dialect.PlatformKey === 'sqlserver') {
            expect(allSql).toContain('UPDATE ei SET [Name] = cat.name,');
            expect(allSql).toContain('INNER JOIN (SELECT TOP (1) i.name FROM sys.indexes i');
            expect(allSql).toContain('existing.[Name] COLLATE DATABASE_DEFAULT = cat.name AND existing.[ID] <> ei.[ID]');
         } else {
            expect(allSql).toContain('UPDATE "__mj"."EntityIndex" ei SET "Name" = cat.relname,');
            expect(allSql).toContain('FROM (SELECT i.relname FROM pg_index ix');
            expect(allSql).toContain('existing."Name" = cat.relname AND existing."ID" <> ei."ID"');
            expect(allSql).not.toContain('COLLATE DATABASE_DEFAULT');
         }

         // 1. Host HAS the literal-named rows -> updated in place to host's own catalog names + fields updated
         const hostWithRows = new SimulatedHostIndexDB(
            [
               { ...buildStored[0], ID: 'HOST-PK-1' },
               { ...buildStored[1], ID: 'HOST-UQ-1' },
            ],
            [
               { ID: 'h-f-pk', EntityIndexID: 'HOST-PK-1', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ID: 'h-f-uq', EntityIndexID: 'HOST-UQ-1', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'DESC' },
            ],
            hostCatalog,
         );
         hostWithRows.ApplyAll(stmts);

         expect(hostWithRows.Indexes.map((i) => [i.ID, i.Name]).sort()).toEqual([
            ['HOST-PK-1', 'PK__Order__HOSTAA11BB22CC33'],
            ['HOST-UQ-1', 'UQ__Order__HOSTDD44EE55FF66'],
         ]);
         const uqFields = hostWithRows.Fields.filter((f) => f.EntityIndexID === 'HOST-UQ-1');
         expect(uqFields).toHaveLength(1);
         expect(uqFields[0].SortDirection).toBe('ASC');

         // Subsequent CodeGen run on this host converges to ZERO diff (no infinite update loop!)
         const hostDesired = ResolveDesiredEntityIndexes(hostCatalog, [ENTITY_ORDER], FIELDS);
         const nextRunDiff = DiffEntityIndexes(hostDesired, hostWithRows.Indexes, hostWithRows.Fields);
         expect(nextRunDiff.Inserts).toEqual([]);
         expect(nextRunDiff.Updates).toEqual([]);
         expect(nextRunDiff.Deletes).toEqual([]);

         // Re-applying the same SQL batch is idempotent
         const snapIndexes = JSON.stringify(hostWithRows.Indexes);
         const snapFields = hostWithRows.Fields.length;
         hostWithRows.ApplyAll(stmts);
         expect(JSON.stringify(hostWithRows.Indexes)).toBe(snapIndexes);
         expect(hostWithRows.Fields).toHaveLength(snapFields);

         // 2. Host LACKS the literal-named rows -> 301 guarded catalog INSERT creates both indexes + fields cleanly
         const emptyHost = new SimulatedHostIndexDB([], [], hostCatalog);
         emptyHost.ApplyAll(stmts);
         expect(emptyHost.Indexes.map((i) => i.Name).sort()).toEqual([
            'PK__Order__HOSTAA11BB22CC33',
            'UQ__Order__HOSTDD44EE55FF66',
         ]);
         expect(emptyHost.Fields).toHaveLength(2);

         // 3. Host already has a row with the catalog name alongside the stale literal row -> NOT EXISTS guard prevents UQ collision
         const collisionHost = new SimulatedHostIndexDB(
            [
               { ...buildStored[0], ID: 'HOST-LIT-PK' },
               { ...buildStored[0], ID: 'HOST-CAT-PK', Name: 'PK__Order__HOSTAA11BB22CC33' },
            ],
            [
               { ID: 'c-f-1', EntityIndexID: 'HOST-CAT-PK', EntityFieldID: FIELD_ID, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            ],
            hostCatalog,
         );
         expect(() => collisionHost.ApplyAll(stmts)).not.toThrow();
         expect(collisionHost.Indexes.filter((i) => i.Name === 'PK__Order__HOSTAA11BB22CC33')).toHaveLength(1);
      }
   });

   it('scopes named header UPDATE, catalog UPDATE (303), and field DELETE/INSERT to owned Status so host Rejected/Proposed rows survive (Finding 324)', () => {
      // 1. Named header+field update (non-promotion: Active only) + 303 literal->system catalog update (Active only)
      const buildCatalog: CatalogIndex[] = [
         catalogIdx({
            IndexName: 'IX_Order_Shared',
            FilterDefinition: "([Status]<>'Closed')",
            Fields: [
               { ColumnName: 'Status', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'DESC' },
               { ColumnName: 'Total', Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
            ],
         }),
         catalogIdx({
            IndexName: 'UQ__Order__1234567890ABCDEF',
            IsPrimaryKey: false,
            IsUnique: true,
            IsClustered: false,
            NativeType: 'NONCLUSTERED',
            Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         }),
      ];
      const desired = ResolveDesiredEntityIndexes(buildCatalog, [ENTITY_ORDER], FIELDS);
      const buildStored: StoredEntityIndex[] = [
         {
            ID: 'b-act-shared', EntityID: ENTITY_ORDER.ID, Name: 'IX_Order_Shared',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
         {
            ID: 'b-act-uq', EntityID: ENTITY_ORDER.ID, Name: 'UQ_Order_CustomerID',
            IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: true, IsPrimaryKey: false,
            IsClustered: false, FilterDefinition: null, HasExpressions: false,
            Source: 'Database', Status: 'Active', Description: null,
         },
      ];
      const buildFields: StoredEntityIndexField[] = [
         { ID: 'bf-1', EntityIndexID: 'b-act-shared', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
         { ID: 'bf-2', EntityIndexID: 'b-act-uq', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
      ];
      const changes = DiffEntityIndexes(desired, buildStored, buildFields);
      expect(changes.Updates).toHaveLength(2);

      // 2. Promotion update (Active OR Proposed allowed; Rejected MUST still survive!)
      const promoDesired = ResolveDesiredEntityIndexes(
         [catalogIdx({ IndexName: 'IX_Order_Shared', Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }] })],
         [ENTITY_ORDER],
         FIELDS,
      );
      const promoChanges = DiffEntityIndexes(
         promoDesired,
         [{ ...buildStored[0], ID: 'b-prop', Status: 'Proposed', Source: 'DBAutoDoc', Description: 'Proposed note' }],
         [{ ID: 'bpf-1', EntityIndexID: 'b-prop', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
      );
      expect(promoChanges.Updates).toHaveLength(1);
      expect(promoChanges.Updates[0].PromotedFromProposed).toBe(true);

      const hostCatalog: CatalogIndex[] = [
         catalogIdx({
            IndexName: 'UQ__Order__HOST998877665544',
            IsPrimaryKey: false,
            IsUnique: true,
            IsClustered: false,
            NativeType: 'NONCLUSTERED',
            Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
         }),
      ];

      for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
         let seq = 0;
         const stmts = BuildEntityIndexSyncSQL(dialect, '__mj', changes, () => `f324-${++seq}`);
         const promoStmts = BuildEntityIndexSyncSQL(dialect, '__mj', promoChanges, () => `f324p-${++seq}`);

         // Host has REJECTED rows with the exact same names -> NEITHER header NOR fields may be overwritten or deleted!
         const hostRejected = new SimulatedHostIndexDB(
            [
               { ...buildStored[0], ID: 'HOST-REJ-1', Status: 'Rejected', Source: 'DBAutoDoc', Description: 'Rejected by DBA' },
               { ...buildStored[1], ID: 'HOST-REJ-2', Status: 'Rejected', Source: 'DBAutoDoc', Description: 'Rejected UQ' },
            ],
            [
               { ID: 'hrf-1', EntityIndexID: 'HOST-REJ-1', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ID: 'hrf-2', EntityIndexID: 'HOST-REJ-2', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            ],
            hostCatalog,
         );
         hostRejected.ApplyAll(stmts);
         const rej1 = hostRejected.Indexes.find((i) => i.ID === 'HOST-REJ-1')!;
         expect(rej1.Status).toBe('Rejected');
         expect(rej1.FilterDefinition).toBeNull();
         expect(hostRejected.Fields.filter((f) => f.EntityIndexID === 'HOST-REJ-1')).toHaveLength(1);
         expect(hostRejected.Fields.find((f) => f.EntityIndexID === 'HOST-REJ-1')!.SortDirection).toBe('ASC');

         const rej2 = hostRejected.Indexes.find((i) => i.ID === 'HOST-REJ-2')!;
         expect(rej2.Status).toBe('Rejected');
         expect(rej2.Name).toBe('UQ_Order_CustomerID');

         // Promotion SQL also leaves host Rejected row untouched
         hostRejected.ApplyAll(promoStmts);
         expect(hostRejected.Indexes.find((i) => i.ID === 'HOST-REJ-1')!.Status).toBe('Rejected');

         // Non-promotion SQL leaves host Proposed row and its fields untouched
         const hostProposed = new SimulatedHostIndexDB(
            [{ ...buildStored[0], ID: 'HOST-PROP-1', Status: 'Proposed', Source: 'DBAutoDoc' }],
            [{ ID: 'hpf-1', EntityIndexID: 'HOST-PROP-1', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
            hostCatalog,
         );
         hostProposed.ApplyAll(stmts);
         expect(hostProposed.Indexes.find((i) => i.ID === 'HOST-PROP-1')!.Status).toBe('Proposed');
         expect(hostProposed.Indexes.find((i) => i.ID === 'HOST-PROP-1')!.FilterDefinition).toBeNull();
         expect(hostProposed.Fields.filter((f) => f.EntityIndexID === 'HOST-PROP-1')).toHaveLength(1);
         expect(hostProposed.Fields.find((f) => f.EntityIndexID === 'HOST-PROP-1')!.SortDirection).toBe('ASC');
      }
   });

   it('orders chained renames (A -> B, B -> C) so target names are vacated first and rejects cyclic renames (Finding 328)', () => {
      const baseDesired = ResolveDesiredEntityIndexes(
         [
            catalogIdx({ IndexName: 'IX_B', Fields: [{ ColumnName: 'CustomerID', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }] }),
            catalogIdx({ IndexName: 'IX_C', Fields: [{ ColumnName: 'Status', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }] }),
         ],
         [ENTITY_ORDER],
         FIELDS,
      );
      const changes = {
         Inserts: [],
         Deletes: [],
         Updates: [
            {
               ID: 'u-a', PreviousName: 'IX_A', PreviousFields: [],
               Desired: baseDesired.find((d) => d.Name === 'IX_B')!,
               HeaderChanged: true, FieldsChanged: false, PromotedFromProposed: false,
            },
            {
               ID: 'u-b', PreviousName: 'IX_B', PreviousFields: [],
               Desired: baseDesired.find((d) => d.Name === 'IX_C')!,
               HeaderChanged: true, FieldsChanged: false, PromotedFromProposed: false,
            },
         ],
      };

      for (const dialect of [new SQLServerDialect(), new PostgreSQLDialect()]) {
         let seq = 0;
         const stmts = BuildEntityIndexSyncSQL(dialect, '__mj', changes, () => `f328-${++seq}`);
         const host = new SimulatedHostIndexDB(
            [
               {
                  ID: 'HOST-A', EntityID: ENTITY_ORDER.ID, Name: 'IX_A',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
               {
                  ID: 'HOST-B', EntityID: ENTITY_ORDER.ID, Name: 'IX_B',
                  IndexType: 'BTree', NativeType: 'NONCLUSTERED', IsUnique: false, IsPrimaryKey: false,
                  IsClustered: false, FilterDefinition: null, HasExpressions: false,
                  Source: 'Database', Status: 'Active', Description: null,
               },
            ],
            [
               { ID: 'f-a', EntityIndexID: 'HOST-A', EntityFieldID: FIELD_CUSTOMER, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
               { ID: 'f-b', EntityIndexID: 'HOST-B', EntityFieldID: FIELD_STATUS, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            ],
         );
         host.ApplyAll(stmts);
         expect(host.Indexes.map((i) => [i.ID, i.Name]).sort()).toEqual([
            ['HOST-A', 'IX_B'],
            ['HOST-B', 'IX_C'],
         ]);
      }

      // Cyclic rename A -> B and B -> A MUST throw
      const cyclicChanges = {
         Inserts: [],
         Deletes: [],
         Updates: [
            {
               ID: 'u-1', PreviousName: 'IX_A', PreviousFields: [],
               Desired: { ...baseDesired[0], Name: 'IX_B' },
               HeaderChanged: true, FieldsChanged: false, PromotedFromProposed: false,
            },
            {
               ID: 'u-2', PreviousName: 'IX_B', PreviousFields: [],
               Desired: { ...baseDesired[1], Name: 'IX_A' },
               HeaderChanged: true, FieldsChanged: false, PromotedFromProposed: false,
            },
         ],
      };
      expect(() => BuildEntityIndexSyncSQL(new SQLServerDialect(), '__mj', cyclicChanges, () => 'x')).toThrow(/Cyclic EntityIndex rename/);
   });

   it('SimulatedHostIndexDB rejects unrecognized SQL statements loudly (Finding 330)', () => {
      const host = new SimulatedHostIndexDB([], []);
      expect(() => host.ApplyAll(['ALTER TABLE [__mj].[EntityIndex] DROP COLUMN [Name]'])).toThrow(/Unrecognized SQL statement/);
      expect(() => host.ApplyAll(['DELETE FROM [__mj].[EntityIndex] WHERE 1=1'])).toThrow(/Unrecognized/);
      expect(() => host.ApplyAll(['UPDATE [__mj].[EntityIndex] SET [Status] = \'Active\' WHERE 1=1'])).toThrow(/Unrecognized/);
   });
});

/**
 * Lightweight SQL evaluator over in-memory `EntityIndex`, `EntityIndexField`, and optional host
 * catalog tables enforcing `UQ_EntityIndex_EntityID_Name`, `UQ_EntityIndexField_EntityIndexID_Sequence`,
 * `FK_EntityIndexField_EntityIndex`, and `ON DELETE CASCADE` so tests verify generated SQL directly
 * against a simulated host database with distinct IDs and constraint suffixes (Findings 282, 283, 301-303).
 */
class SimulatedHostIndexDB {
   public Indexes: StoredEntityIndex[];
   public Fields: StoredEntityIndexField[];
   public CatalogIndexes: CatalogIndex[];

   constructor(
      indexes: StoredEntityIndex[],
      fields: StoredEntityIndexField[],
      catalogIndexes: CatalogIndex[] = [],
   ) {
      this.Indexes = indexes.map((i) => ({ ...i }));
      this.Fields = fields.map((f) => ({ ...f }));
      this.CatalogIndexes = catalogIndexes.map((c) => ({ ...c, Fields: c.Fields.map((f) => ({ ...f })) }));
   }

   public ApplyAll(statements: readonly string[]): void {
      for (const sql of statements) {
         this.applyOne(sql.trim());
      }
   }

   private static unquote(lit: string): string | null {
      const trimmed = lit.trim();
      if (trimmed.toUpperCase() === 'NULL') {
         return null;
      }
      const withoutPrefix = trimmed.startsWith("N'") ? trimmed.slice(1) : trimmed;
      if (withoutPrefix.startsWith("'") && withoutPrefix.endsWith("'")) {
         return withoutPrefix.slice(1, -1).replace(/''/g, "'");
      }
      return trimmed;
   }

   private static toBool(lit: string): boolean {
      const v = lit.trim().toLowerCase();
      return v === '1' || v === 'true';
   }

   private static splitSqlArgs(text: string): string[] {
      const out: string[] = [];
      let cur = '';
      let inStr = false;
      for (let i = 0; i < text.length; i++) {
         const ch = text[i];
         if (ch === "'") {
            cur += ch;
            if (inStr && text[i + 1] === "'") {
               cur += text[++i];
            } else {
               inStr = !inStr;
            }
         } else if (ch === ',' && !inStr) {
            out.push(cur.trim());
            cur = '';
         } else {
            cur += ch;
         }
      }
      if (cur.trim().length > 0) {
         out.push(cur.trim());
      }
      return out;
   }

   private findByEntityAndName(entityID: string, name: string): StoredEntityIndex | undefined {
      return this.Indexes.find(
         (i) => i.EntityID.toLowerCase() === entityID.toLowerCase() && i.Name.toLowerCase() === name.toLowerCase(),
      );
   }

   private resolveCatalogName(catalogSql: string): string | null {
      const isPg = /FROM\s+pg_index\b/i.test(catalogSql);
      if (isPg) {
         const st = catalogSql.match(/LOWER\(n\.nspname\)\s*=\s*LOWER\((N?'(?:''|[^'])*')\)\s+AND\s+LOWER\(t\.relname\)\s*=\s*LOWER\((N?'(?:''|[^'])*')\)/i);
         const pk = catalogSql.match(/ix\.indisprimary\s*=\s*(true|false)/i);
         const uq = catalogSql.match(/ix\.indisunique\s*=\s*(true|false)/i);
         const cnt = catalogSql.match(/ix\.indnkeyatts\s*=\s*(\d+)/i);
         if (!st || !pk || !uq || !cnt) {
            throw new Error(`Cannot parse PG catalog subquery: ${catalogSql}`);
         }
         const schema = (SimulatedHostIndexDB.unquote(st[1]) ?? '').toLowerCase();
         const table = (SimulatedHostIndexDB.unquote(st[2]) ?? '').toLowerCase();
         const isPk = SimulatedHostIndexDB.toBool(pk[1]);
         const isUq = SimulatedHostIndexDB.toBool(uq[1]);
         const keyCnt = Number(cnt[1]);
         const colChecks = [...catalogSql.matchAll(/ix\.indkey\[(\d+)\]\s+AND\s+LOWER\(a\.attname::text\)\s*=\s*LOWER\((N?'(?:''|[^'])*')\)/gi)];
         const match = this.CatalogIndexes.find((c) => {
            if (c.SchemaName.toLowerCase() !== schema || c.TableName.toLowerCase() !== table) return false;
            if (c.IsPrimaryKey !== isPk || c.IsUnique !== isUq) return false;
            const keys = c.Fields.filter((f) => f.Role === 'Key' && f.ColumnName);
            if (keys.length !== keyCnt) return false;
            return colChecks.every((m) => (keys[Number(m[1])]?.ColumnName ?? '').toLowerCase() === (SimulatedHostIndexDB.unquote(m[2]) ?? '').toLowerCase());
         });
         return match ? match.IndexName : null;
      }

      const st = catalogSql.match(/s\.name\s*=\s*(N?'(?:''|[^'])*')\s+AND\s+t\.name\s*=\s*(N?'(?:''|[^'])*')/i);
      const pk = catalogSql.match(/i\.is_primary_key\s*=\s*(1|0)/i);
      const uq = catalogSql.match(/i\.is_unique\s*=\s*(1|0)/i);
      const uqc = catalogSql.match(/i\.is_unique_constraint\s*=\s*(1|0)/i);
      const cnt = catalogSql.match(/is_included_column\s*=\s*0\)\s*=\s*(\d+)/i);
      if (!st || !pk || !uq || !uqc || !cnt) {
         throw new Error(`Cannot parse SQL Server catalog subquery: ${catalogSql}`);
      }
      const schema = (SimulatedHostIndexDB.unquote(st[1]) ?? '').toLowerCase();
      const table = (SimulatedHostIndexDB.unquote(st[2]) ?? '').toLowerCase();
      const isPk = SimulatedHostIndexDB.toBool(pk[1]);
      const isUq = SimulatedHostIndexDB.toBool(uq[1]);
      const isUqConstraint = SimulatedHostIndexDB.toBool(uqc[1]);
      const keyCnt = Number(cnt[1]);
      const colChecks = [...catalogSql.matchAll(/ic\.key_ordinal\s*=\s*(\d+)\s+AND\s+c\.name\s*=\s*(N?'(?:''|[^'])*')/gi)];
      const match = this.CatalogIndexes.find((c) => {
         if (c.SchemaName.toLowerCase() !== schema || c.TableName.toLowerCase() !== table) return false;
         if (c.IsPrimaryKey !== isPk || c.IsUnique !== isUq) return false;
         if ((c.IsUnique && !c.IsPrimaryKey) !== isUqConstraint) return false;
         const keys = c.Fields.filter((f) => f.Role === 'Key' && f.ColumnName);
         if (keys.length !== keyCnt) return false;
         return colChecks.every((m) => (keys[Number(m[1]) - 1]?.ColumnName ?? '').toLowerCase() === (SimulatedHostIndexDB.unquote(m[2]) ?? '').toLowerCase());
      });
      return match ? match.IndexName : null;
   }

   private findBySystemStructSubquery(subquery: string): StoredEntityIndex[] {
      const entityMatch = subquery.match(/ei\.(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'/i);
      const pkMatch = subquery.match(/ei\.(?:\[|"?)IsPrimaryKey(?:\]|"?)\s*=\s*(1|0|true|false)/i);
      const uqMatch = subquery.match(/ei\.(?:\[|"?)IsUnique(?:\]|"?)\s*=\s*(1|0|true|false)/i);
      const likeMatch = subquery.match(/LIKE\s+'(PK|UQ)!_!_%!_!_%'\s+ESCAPE\s+'!'/i);
      const cntMatch = subquery.match(/\)\s*=\s*(\d+)/);
      if (!entityMatch || !pkMatch || !uqMatch || !likeMatch) {
         throw new Error(`Unsupported structural subquery in test simulator: ${subquery}`);
      }
      const entityID = entityMatch[1];
      const isPk = SimulatedHostIndexDB.toBool(pkMatch[1]);
      const isUq = SimulatedHostIndexDB.toBool(uqMatch[1]);
      const prefix = likeMatch[1].toUpperCase();
      const expectedCount = cntMatch ? Number(cntMatch[1]) : null;
      const fieldChecks = [...subquery.matchAll(/Sequence(?:\]|"?)\s*=\s*(\d+)\s+AND\s+eif\d+\.(?:\[|"?)Role(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+eif\d+\.(?:\[|"?)EntityFieldID(?:\]|"?)\s*=\s*'([^']+)'/gi)];

      return this.Indexes.filter((row) => {
         if (row.EntityID.toLowerCase() !== entityID.toLowerCase()) return false;
         if (row.IsPrimaryKey !== isPk || row.IsUnique !== isUq || row.Status !== 'Active') return false;
         if (!row.Name.toUpperCase().startsWith(`${prefix}__`) || row.Name.indexOf('__', 4) < 0) return false;
         const rowFields = this.Fields.filter((f) => f.EntityIndexID === row.ID);
         if (expectedCount !== null && rowFields.length !== expectedCount) return false;
         for (const m of fieldChecks) {
            const seq = Number(m[1]);
            const role = m[2];
            const fid = m[3];
            const ok = rowFields.some(
               (f) => f.Sequence === seq && f.Role === role && (f.EntityFieldID ?? '').toLowerCase() === fid.toLowerCase(),
            );
            if (!ok) return false;
         }
         return true;
      });
   }

   private applySetAssignments(row: StoredEntityIndex, setClause: string, resolvedCatName?: string): void {
      const assignments = SimulatedHostIndexDB.splitSqlArgs(setClause);
      for (const pair of assignments) {
         const eqIdx = pair.indexOf('=');
         const col = pair.slice(0, eqIdx).trim().replace(/^[\["]|[\]"]$/g, '');
         const val = pair.slice(eqIdx + 1).trim();
         switch (col) {
            case 'Name':
               row.Name = /^cat\.(?:name|relname)$/i.test(val)
                  ? (resolvedCatName ?? '')
                  : (SimulatedHostIndexDB.unquote(val) ?? '');
               break;
            case 'IndexType': row.IndexType = SimulatedHostIndexDB.unquote(val) ?? ''; break;
            case 'NativeType': row.NativeType = SimulatedHostIndexDB.unquote(val) ?? ''; break;
            case 'IsUnique': row.IsUnique = SimulatedHostIndexDB.toBool(val); break;
            case 'IsPrimaryKey': row.IsPrimaryKey = SimulatedHostIndexDB.toBool(val); break;
            case 'IsClustered': row.IsClustered = SimulatedHostIndexDB.toBool(val); break;
            case 'FilterDefinition': row.FilterDefinition = SimulatedHostIndexDB.unquote(val); break;
            case 'HasExpressions': row.HasExpressions = SimulatedHostIndexDB.toBool(val); break;
            case 'Source': row.Source = (SimulatedHostIndexDB.unquote(val) ?? 'Database') as StoredEntityIndex['Source']; break;
            case 'Status': row.Status = (SimulatedHostIndexDB.unquote(val) ?? 'Active') as StoredEntityIndex['Status']; break;
         }
      }
   }

   private static parseAllowedStatuses(clause: string): string[] | null {
      const eq = clause.match(/AND\s+(?:ei\.)?(?:\[|"?)Status(?:\]|"?)\s*=\s*'([^']+)'/i);
      if (eq) {
         return [eq[1]];
      }
      const inMatch = clause.match(/AND\s+(?:ei\.)?(?:\[|"?)Status(?:\]|"?)\s+IN\s*\(([^)]+)\)/i);
      if (inMatch) {
         return [...inMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
      }
      return null;
   }

   private static statusMatches(row: StoredEntityIndex, allowed: string[] | null): boolean {
      return !allowed || allowed.includes(row.Status);
   }

   private applyOne(sql: string): void {
      // 1. DELETE FROM EntityIndexField WHERE EntityIndexID IN (SELECT ei.ID FROM EntityIndex ei WHERE ...)
      if (/^DELETE FROM \S+EntityIndexField\b/i.test(sql)) {
         const sub = sql.match(/IN\s*\(([\s\S]+)\)$/i)?.[1] ?? '';
         const named = sub.match(/EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')([\s\S]*)$/i);
         const catNamed = sub.match(/EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s+(?:COLLATE\s+DATABASE_DEFAULT\s+)?=\s*\((SELECT[\s\S]+)\)\s+(AND\s+ei\.(?:\[|"?)Status[\s\S]*)$/i);
         let targetIds: string[];
         if (named) {
            const row = this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(named[2]) ?? '');
            const allowed = SimulatedHostIndexDB.parseAllowedStatuses(named[3] ?? '');
            targetIds = row && SimulatedHostIndexDB.statusMatches(row, allowed) ? [row.ID] : [];
         } else if (catNamed) {
            const resolvedName = this.resolveCatalogName(catNamed[2]);
            const row = resolvedName ? this.findByEntityAndName(catNamed[1], resolvedName) : undefined;
            const allowed = SimulatedHostIndexDB.parseAllowedStatuses(catNamed[3] ?? '');
            targetIds = row && SimulatedHostIndexDB.statusMatches(row, allowed) ? [row.ID] : [];
         } else if (/LIKE\s+'(PK|UQ)!_!_%!_!_%'\s+ESCAPE\s+'!'/i.test(sub)) {
            targetIds = this.findBySystemStructSubquery(sub).map((r) => r.ID);
         } else {
            throw new Error(`Unrecognized EntityIndexField DELETE WHERE clause: ${sql}`);
         }
         this.Fields = this.Fields.filter((f) => !targetIds.includes(f.EntityIndexID));
         return;
      }

      // 2. DELETE FROM EntityIndex ...
      if (/^DELETE FROM \S+EntityIndex\b/i.test(sql)) {
         const named = sql.match(/WHERE\s+(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')(.*)$/i);
         let targetIds: string[];
         if (named) {
            const row = this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(named[2]) ?? '');
            const allowed = SimulatedHostIndexDB.parseAllowedStatuses(named[3] ?? '');
            targetIds = row && SimulatedHostIndexDB.statusMatches(row, allowed) ? [row.ID] : [];
         } else if (/IN\s*\([\s\S]*LIKE\s+'(PK|UQ)!_!_%!_!_%'\s+ESCAPE\s+'!'/i.test(sql)) {
            const sub = sql.match(/IN\s*\(([\s\S]+)\)$/i)?.[1] ?? '';
            targetIds = this.findBySystemStructSubquery(sub).map((r) => r.ID);
         } else {
            throw new Error(`Unrecognized EntityIndex DELETE statement: ${sql}`);
         }
         this.Indexes = this.Indexes.filter((i) => !targetIds.includes(i.ID));
         // ON DELETE CASCADE
         this.Fields = this.Fields.filter((f) => !targetIds.includes(f.EntityIndexID));
         return;
      }

      // 3a. Catalog-joined UPDATE for literal -> system-named transition (Finding 303: SQL Server & PostgreSQL)
      if (/^UPDATE\s+(?:ei|\S+EntityIndex(?:\]|")?\s+ei)\s+SET\s+/i.test(sql) && /\bFROM\b/i.test(sql)) {
         const m = sql.match(
            /^UPDATE\s+(?:ei|\S+\s+ei)\s+SET\s+([\s\S]+?)\s+FROM\s+(?:\S+\s+ei\s+INNER\s+JOIN\s+)?\((SELECT[\s\S]+?)\)\s+cat(?:\s+ON\s+1\s*=\s*1)?\s+WHERE\s+ei\.(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')([\s\S]*)$/i,
         );
         if (!m) throw new Error(`Cannot parse catalog-joined UPDATE: ${sql}`);
         const [, setClause, catSubquery, entityID, prevNameLit, guardRest] = m;
         const resolvedName = this.resolveCatalogName(catSubquery);
         if (!resolvedName) {
            return;
         }
         const row = this.findByEntityAndName(entityID, SimulatedHostIndexDB.unquote(prevNameLit) ?? '');
         const allowed = SimulatedHostIndexDB.parseAllowedStatuses(guardRest);
         if (!row || !SimulatedHostIndexDB.statusMatches(row, allowed)) {
            return;
         }
         const collision = this.findByEntityAndName(entityID, resolvedName);
         if (collision && collision.ID !== row.ID) {
            if (/AND\s+NOT\s+EXISTS/i.test(guardRest)) {
               return;
            }
            throw new Error(`UQ_EntityIndex_EntityID_Name collision updating ${row.Name} -> ${resolvedName}`);
         }
         this.applySetAssignments(row, setClause, resolvedName);
         return;
      }

      // 3b. Standard UPDATE EntityIndex SET ... WHERE ...
      if (/^UPDATE \S+EntityIndex\b/i.test(sql)) {
         const setMatch = sql.match(/SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+)$/i);
         if (!setMatch) throw new Error(`Cannot parse UPDATE: ${sql}`);
         const setClause = setMatch[1];
         const whereClause = setMatch[2];

         const named = whereClause.match(/^(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')(.*)$/i);
         let targets: StoredEntityIndex[];
         if (named) {
            const row = this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(named[2]) ?? '');
            const guardRest = named[3] ?? '';
            const allowed = SimulatedHostIndexDB.parseAllowedStatuses(guardRest);
            const guardName = guardRest.match(/existing\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')/i);
            if (!row || !SimulatedHostIndexDB.statusMatches(row, allowed)) {
               targets = [];
            } else if (guardName && this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(guardName[1]) ?? '')) {
               targets = [];
            } else {
               targets = [row];
            }
         } else if (/IN\s*\([\s\S]*LIKE\s+'(PK|UQ)!_!_%!_!_%'\s+ESCAPE\s+'!'/i.test(whereClause)) {
            const renameGuardSplit = whereClause.split(/\s+AND\s+NOT\s+EXISTS\s*/i);
            const sub = renameGuardSplit[0].match(/IN\s*\(([\s\S]+)\)$/i)?.[1] ?? '';
            const candidateTargets = this.findBySystemStructSubquery(sub);
            const guardRest = renameGuardSplit[1] ?? '';
            const guardEntity = guardRest.match(/existing\.(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'/i);
            const guardName = guardRest.match(/existing\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')/i);
            if (guardEntity && guardName && this.findByEntityAndName(guardEntity[1], SimulatedHostIndexDB.unquote(guardName[1]) ?? '')) {
               targets = [];
            } else {
               targets = candidateTargets;
            }
         } else {
            throw new Error(`Unrecognized EntityIndex UPDATE WHERE clause: ${sql}`);
         }

         for (const row of targets) {
            this.applySetAssignments(row, setClause);
         }
         return;
      }

      // 4. INSERT INTO EntityIndexField (...) SELECT ... FROM EntityIndex ei WHERE ...
      if (/^INSERT INTO \S+EntityIndexField\b/i.test(sql)) {
         const namedM = sql.match(/SELECT\s+([\s\S]+?)\s+FROM\s+\S+\s+ei\s+WHERE\s+ei\.(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')([\s\S]*?)\s+AND\s+NOT\s+EXISTS/i);
         const catM = sql.match(/SELECT\s+([\s\S]+?)\s+FROM\s+\S+\s+ei\s+WHERE\s+ei\.(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s+(?:COLLATE\s+DATABASE_DEFAULT\s+)?=\s*\((SELECT[\s\S]+)\)\s+(AND\s+ei\.(?:\[|"?)Status[\s\S]*?)\s+AND\s+NOT\s+EXISTS/i);
         let vals: string[];
         let parent: StoredEntityIndex | undefined;
         if (namedM) {
            vals = SimulatedHostIndexDB.splitSqlArgs(namedM[1]);
            const candidate = this.findByEntityAndName(namedM[2], SimulatedHostIndexDB.unquote(namedM[3]) ?? '');
            const allowed = SimulatedHostIndexDB.parseAllowedStatuses(namedM[4] ?? '');
            parent = candidate && SimulatedHostIndexDB.statusMatches(candidate, allowed) ? candidate : undefined;
         } else if (catM) {
            vals = SimulatedHostIndexDB.splitSqlArgs(catM[1]);
            const resolvedName = this.resolveCatalogName(catM[3]);
            const candidate = resolvedName ? this.findByEntityAndName(catM[2], resolvedName) : undefined;
            const allowed = SimulatedHostIndexDB.parseAllowedStatuses(catM[4] ?? '');
            parent = candidate && SimulatedHostIndexDB.statusMatches(candidate, allowed) ? candidate : undefined;
         } else {
            throw new Error(`Cannot parse EntityIndexField INSERT: ${sql}`);
         }
         if (!parent) {
            return; // Guarded: parent absent -> 0 rows inserted, no FK error
         }
         const seq = Number(vals[4]);
         if (this.Fields.some((f) => f.EntityIndexID === parent.ID && f.Sequence === seq)) {
            if (/AND\s+NOT\s+EXISTS/i.test(sql)) {
               return; // Guarded: already exists -> 0 rows inserted
            }
            throw new Error(`UQ_EntityIndexField_EntityIndexID_Sequence violation for ${parent.ID}/${seq}`);
         }
         this.Fields.push({
            ID: SimulatedHostIndexDB.unquote(vals[0]) ?? '',
            EntityIndexID: parent.ID,
            EntityFieldID: SimulatedHostIndexDB.unquote(vals[2]),
            Expression: SimulatedHostIndexDB.unquote(vals[3]),
            Sequence: seq,
            Role: (SimulatedHostIndexDB.unquote(vals[5]) ?? 'Key') as StoredEntityIndexField['Role'],
            SortDirection: (SimulatedHostIndexDB.unquote(vals[6]) ?? 'ASC') as StoredEntityIndexField['SortDirection'],
         });
         return;
      }

      // 5a. Host-catalog system-named INSERT INTO EntityIndex (...) SELECT [TOP (1)] ... FROM sys.indexes / pg_index ...
      if (/^INSERT INTO \S+EntityIndex\b/i.test(sql) && /\bFROM\s+(?:sys\.indexes|pg_index)\b/i.test(sql)) {
         const m = sql.match(/SELECT\s+(?:TOP\s*\(1\)\s+)?([\s\S]+?)\s+(FROM\s+(?:sys\.indexes|pg_index)[\s\S]+?)\s+AND\s+NOT\s+EXISTS/i);
         if (!m) throw new Error(`Cannot parse catalog EntityIndex INSERT: ${sql}`);
         const vals = SimulatedHostIndexDB.splitSqlArgs(m[1]);
         const resolvedName = this.resolveCatalogName(m[2]);
         if (!resolvedName) {
            return;
         }
         const entityID = SimulatedHostIndexDB.unquote(vals[1]) ?? '';
         if (this.findByEntityAndName(entityID, resolvedName)) {
            return; // Guarded by AND NOT EXISTS
         }
         this.Indexes.push({
            ID: SimulatedHostIndexDB.unquote(vals[0]) ?? '',
            EntityID: entityID,
            Name: resolvedName,
            IndexType: SimulatedHostIndexDB.unquote(vals[3]) ?? 'BTree',
            NativeType: SimulatedHostIndexDB.unquote(vals[4]) ?? '',
            IsUnique: SimulatedHostIndexDB.toBool(vals[5]),
            IsPrimaryKey: SimulatedHostIndexDB.toBool(vals[6]),
            IsClustered: SimulatedHostIndexDB.toBool(vals[7]),
            FilterDefinition: SimulatedHostIndexDB.unquote(vals[8]),
            HasExpressions: SimulatedHostIndexDB.toBool(vals[9]),
            Source: (SimulatedHostIndexDB.unquote(vals[10]) ?? 'Database') as StoredEntityIndex['Source'],
            Status: (SimulatedHostIndexDB.unquote(vals[11]) ?? 'Active') as StoredEntityIndex['Status'],
            Description: vals.length > 12 ? SimulatedHostIndexDB.unquote(vals[12]) : null,
         });
         return;
      }

      // 5b. Named INSERT INTO EntityIndex (...) SELECT ... WHERE NOT EXISTS (...)
      if (/^INSERT INTO \S+EntityIndex\b/i.test(sql)) {
         const m = sql.match(/SELECT\s+([\s\S]+?)\s+WHERE\s+NOT\s+EXISTS/i);
         if (!m) throw new Error(`Cannot parse EntityIndex INSERT: ${sql}`);
         const vals = SimulatedHostIndexDB.splitSqlArgs(m[1]);
         const entityID = SimulatedHostIndexDB.unquote(vals[1]) ?? '';
         const name = SimulatedHostIndexDB.unquote(vals[2]) ?? '';
         if (this.findByEntityAndName(entityID, name)) {
            return; // Guarded by WHERE NOT EXISTS
         }
         this.Indexes.push({
            ID: SimulatedHostIndexDB.unquote(vals[0]) ?? '',
            EntityID: entityID,
            Name: name,
            IndexType: SimulatedHostIndexDB.unquote(vals[3]) ?? 'BTree',
            NativeType: SimulatedHostIndexDB.unquote(vals[4]) ?? '',
            IsUnique: SimulatedHostIndexDB.toBool(vals[5]),
            IsPrimaryKey: SimulatedHostIndexDB.toBool(vals[6]),
            IsClustered: SimulatedHostIndexDB.toBool(vals[7]),
            FilterDefinition: SimulatedHostIndexDB.unquote(vals[8]),
            HasExpressions: SimulatedHostIndexDB.toBool(vals[9]),
            Source: (SimulatedHostIndexDB.unquote(vals[10]) ?? 'Database') as StoredEntityIndex['Source'],
            Status: (SimulatedHostIndexDB.unquote(vals[11]) ?? 'Active') as StoredEntityIndex['Status'],
            Description: vals.length > 12 ? SimulatedHostIndexDB.unquote(vals[12]) : null,
         });
         return;
      }

      throw new Error(`Unrecognized SQL statement in test simulator: ${sql}`);
   }
}
