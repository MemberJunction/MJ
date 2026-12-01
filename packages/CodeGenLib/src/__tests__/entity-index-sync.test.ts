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
});

/**
 * Lightweight SQL evaluator over in-memory `EntityIndex` and `EntityIndexField` tables enforcing
 * `UQ_EntityIndex_EntityID_Name`, `UQ_EntityIndexField_EntityIndexID_Sequence`,
 * `FK_EntityIndexField_EntityIndex`, and `ON DELETE CASCADE` so tests verify generated SQL directly
 * against a simulated host database with distinct IDs and constraint suffixes (Findings 282 & 283).
 */
class SimulatedHostIndexDB {
   public Indexes: StoredEntityIndex[];
   public Fields: StoredEntityIndexField[];

   constructor(indexes: StoredEntityIndex[], fields: StoredEntityIndexField[]) {
      this.Indexes = indexes.map((i) => ({ ...i }));
      this.Fields = fields.map((f) => ({ ...f }));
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

   private applyOne(sql: string): void {
      // 1. DELETE FROM EntityIndexField WHERE EntityIndexID IN (SELECT ei.ID FROM EntityIndex ei WHERE ...)
      if (/^DELETE FROM \S+EntityIndexField\b/i.test(sql)) {
         const sub = sql.match(/IN\s*\(([\s\S]+)\)$/i)?.[1] ?? '';
         const named = sub.match(/EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')/i);
         let targetIds: string[];
         if (named) {
            const row = this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(named[2]) ?? '');
            targetIds = row ? [row.ID] : [];
         } else {
            targetIds = this.findBySystemStructSubquery(sub).map((r) => r.ID);
         }
         this.Fields = this.Fields.filter((f) => !targetIds.includes(f.EntityIndexID));
         return;
      }

      // 2. DELETE FROM EntityIndex ...
      if (/^DELETE FROM \S+EntityIndex\b/i.test(sql)) {
         const named = sql.match(/WHERE\s+(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')/i);
         let targetIds: string[];
         if (named) {
            const row = this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(named[2]) ?? '');
            targetIds = row ? [row.ID] : [];
         } else {
            const sub = sql.match(/IN\s*\(([\s\S]+)\)$/i)?.[1] ?? '';
            targetIds = this.findBySystemStructSubquery(sub).map((r) => r.ID);
         }
         this.Indexes = this.Indexes.filter((i) => !targetIds.includes(i.ID));
         // ON DELETE CASCADE
         this.Fields = this.Fields.filter((f) => !targetIds.includes(f.EntityIndexID));
         return;
      }

      // 3. UPDATE EntityIndex SET ... WHERE ...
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
            const guardName = guardRest.match(/existing\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')/i);
            if (guardName && this.findByEntityAndName(named[1], SimulatedHostIndexDB.unquote(guardName[1]) ?? '')) {
               targets = [];
            } else {
               targets = row ? [row] : [];
            }
         } else {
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
         }

         const assignments = SimulatedHostIndexDB.splitSqlArgs(setClause);
         for (const row of targets) {
            for (const pair of assignments) {
               const eqIdx = pair.indexOf('=');
               const col = pair.slice(0, eqIdx).trim().replace(/^[\["]|[\]"]$/g, '');
               const val = pair.slice(eqIdx + 1).trim();
               switch (col) {
                  case 'Name': row.Name = SimulatedHostIndexDB.unquote(val) ?? ''; break;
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
         return;
      }

      // 4. INSERT INTO EntityIndexField (...) SELECT ... FROM EntityIndex ei WHERE ...
      if (/^INSERT INTO \S+EntityIndexField\b/i.test(sql)) {
         const m = sql.match(/SELECT\s+([\s\S]+?)\s+FROM\s+\S+\s+ei\s+WHERE\s+ei\.(?:\[|"?)EntityID(?:\]|"?)\s*=\s*'([^']+)'\s+AND\s+ei\.(?:\[|"?)Name(?:\]|"?)\s*=\s*(N?'(?:''|[^'])*')/i);
         if (!m) throw new Error(`Cannot parse EntityIndexField INSERT: ${sql}`);
         const vals = SimulatedHostIndexDB.splitSqlArgs(m[1]);
         const parent = this.findByEntityAndName(m[2], SimulatedHostIndexDB.unquote(m[3]) ?? '');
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

      // 5. INSERT INTO EntityIndex (...) SELECT ... WHERE NOT EXISTS (...)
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
            Description: null,
         });
         return;
      }

      throw new Error(`Unrecognized SQL statement in test simulator: ${sql}`);
   }
}
