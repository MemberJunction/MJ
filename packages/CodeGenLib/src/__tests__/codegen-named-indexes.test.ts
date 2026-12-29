/**
 * Unit tests verifying Finding 270: every index or index-backed constraint (PRIMARY KEY, UNIQUE,
 * CREATE [UNIQUE] INDEX) emitted by CodeGen's SQL Server and PostgreSQL DDL generators carries an
 * explicit, deterministic name — never letting the database pick a random system name.
 *
 * Scope note (Finding 329): The reflection guard scans own prototype methods of
 * `CodeGenDatabaseProvider`, `SQLServerCodeGenProvider`, and `PostgreSQLCodeGenProvider`. It does
 * not automatically discover static methods, arrow-function class fields, or standalone module-level
 * DDL helper files (`providers/postgresql/metadataSupportObjects.ts`, `reorder-columns.ts`,
 * `sql_codegen.ts`), nor emitters delegated to an imported helper whose method name does not match
 * the DDL-emitter regex — add explicit coverage tests whenever new module-level DDL builders are added.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { CodeGenDatabaseProvider } from '../Database/codeGenDatabaseProvider';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import type { BaseViewGenerationContext, MaterializedColumnSpec } from '../Database/codeGenDatabaseProvider';

/**
 * Strips SQL comments and inspects DDL for any unnamed:
 *  - `CREATE [UNIQUE] INDEX ON ...` (missing index name)
 *  - `PRIMARY KEY (...)` not preceded by `CONSTRAINT <name>`
 *  - `UNIQUE (...)` / `UNIQUE NULLS ... (...)` not preceded by `CONSTRAINT <name>`
 *
 * SQL Server `CREATE FULLTEXT INDEX ON ... KEY INDEX <name> ON <catalog>` is explicitly excluded
 * because SQL Server syntax does not allow naming a full-text index itself.
 */
function findUnnamedIndexOrConstraintViolations(sql: string): string[] {
   const stripped = sql
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\n]*/g, ' ');
   const violations: string[] = [];

   // 1. Unnamed CREATE [UNIQUE] INDEX ON (ignoring FULLTEXT INDEX)
   const unnamedCreateIndex = /\bCREATE\s+(?:UNIQUE\s+)?(?:CLUSTERED\s+|NONCLUSTERED\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?ON\b/gi;
   for (const m of stripped.matchAll(unnamedCreateIndex)) {
      violations.push(`Unnamed CREATE INDEX: "${m[0]}"`);
   }

   // 2. Unnamed PRIMARY KEY (not preceded by CONSTRAINT <ident>)
   const pkMatches = stripped.matchAll(/\bPRIMARY\s+KEY\b/gi);
   for (const m of pkMatches) {
      const prefix = stripped.slice(Math.max(0, (m.index ?? 0) - 160), m.index ?? 0);
      if (!/\bCONSTRAINT\s+(?:\[[^\]]+\]|"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s*$/i.test(prefix)) {
         violations.push(`Unnamed PRIMARY KEY near: "${prefix.slice(-50)}PRIMARY KEY"`);
      }
   }

   // 3. Unnamed UNIQUE constraint (ignoring CREATE UNIQUE INDEX and UNIQUEIDENTIFIER)
   const uqMatches = stripped.matchAll(/\bUNIQUE\b(?!\s+(?:CLUSTERED|NONCLUSTERED|INDEX)\b)/gi);
   for (const m of uqMatches) {
      const idx = m.index ?? 0;
      const prefix = stripped.slice(Math.max(0, idx - 160), idx);
      const suffix = stripped.slice(idx, idx + 40);
      // Skip CREATE UNIQUE ... or non-constraint uses
      if (/\bCREATE\s+$/i.test(prefix)) {
         continue;
      }
      if (!/^UNIQUE\s*(?:NULLS\s+(?:NOT\s+)?DISTINCT\s*)?\(/i.test(suffix) && !/^UNIQUE\b(?=\s*(?:,|\)|$))/i.test(suffix)) {
         continue;
      }
      if (!/\bCONSTRAINT\s+(?:\[[^\]]+\]|"[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s*$/i.test(prefix)) {
         violations.push(`Unnamed UNIQUE constraint near: "${prefix.slice(-40)}${suffix}"`);
      }
   }

   return violations;
}

function makeFixtureEntity(opts: { softPk?: boolean } = {}): EntityInfo {
   return new EntityInfo({
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Sample Orders',
      SchemaName: 'dbo',
      BaseTable: 'SampleOrder',
      BaseView: 'vwSampleOrders',
      CodeName: 'SampleOrder',
      BaseTableCodeName: 'SampleOrder',
      VirtualEntity: false,
      FullTextSearchEnabled: true,
      FullTextCatalogGenerated: true,
      FullTextIndexGenerated: true,
      FullTextSearchFunctionGenerated: true,
      FullTextCatalog: 'MJ_FullTextCatalog',
      EntityFields: [
         {
            ID: '22222222-2222-2222-2222-222222222201',
            EntityID: '11111111-1111-1111-1111-111111111111',
            Name: 'ID',
            CodeName: 'ID',
            Type: 'uniqueidentifier',
            Length: 16,
            IsPrimaryKey: true,
            IsSoftPrimaryKey: opts.softPk === true,
            IsVirtual: false,
            Sequence: 1,
         },
         {
            ID: '22222222-2222-2222-2222-222222222202',
            EntityID: '11111111-1111-1111-1111-111111111111',
            Name: 'CustomerID',
            CodeName: 'CustomerID',
            Type: 'uniqueidentifier',
            Length: 16,
            IsPrimaryKey: false,
            IsVirtual: false,
            RelatedEntityID: '33333333-3333-3333-3333-333333333333',
            RelatedEntity: 'Customers',
            Sequence: 2,
         },
         {
            ID: '22222222-2222-2222-2222-222222222203',
            EntityID: '11111111-1111-1111-1111-111111111111',
            Name: 'Notes',
            CodeName: 'Notes',
            Type: 'nvarchar',
            Length: 400,
            IsPrimaryKey: false,
            IsVirtual: false,
            IncludeInUserSearchAPI: true,
            Sequence: 3,
         },
      ],
   });
}

const MAT_COLUMNS: MaterializedColumnSpec[] = [
   { Name: 'RowID', SQLType: 'BIGINT', Nullable: false, IsPrimaryKey: true },
   { Name: 'CustomerID', SQLType: 'UNIQUEIDENTIFIER', Nullable: false, IsPrimaryKey: false },
];

describe('CodeGen DDL generators — explicit deterministic names for every index and constraint (Finding 270)', () => {
   const providers = [
      { label: 'SQLServerCodeGenProvider', provider: new SQLServerCodeGenProvider() },
      { label: 'PostgreSQLCodeGenProvider', provider: new PostgreSQLCodeGenProvider() },
   ] as const;

   for (const { label, provider } of providers) {
      describe(label, () => {
         it('names every foreign-key index deterministically', () => {
            const entity = makeFixtureEntity();
            const ddls = provider.GenerateForeignKeyIndexes(entity);
            expect(ddls.length).toBeGreaterThan(0);
            for (const ddl of ddls) {
               expect(findUnnamedIndexOrConstraintViolations(ddl)).toEqual([]);
            }
            const combined = ddls.join('\n');
            if (label === 'SQLServerCodeGenProvider') {
               expect(combined).toContain('IDX_AUTO_MJ_FKEY_SampleOrder_CustomerID');
            } else {
               expect(combined).toContain('idx_auto_mj_fkey_sample_order_customer_id');
            }
         });

         it('names every soft primary key composite index deterministically', () => {
            const entity = makeFixtureEntity({ softPk: true });
            const ddls = provider.GenerateSoftPrimaryKeyIndex(entity);
            expect(ddls.length).toBeGreaterThan(0);
            for (const ddl of ddls) {
               expect(findUnnamedIndexOrConstraintViolations(ddl)).toEqual([]);
            }
            const combined = ddls.join('\n');
            if (label === 'SQLServerCodeGenProvider') {
               expect(combined).toContain('IDX_AUTO_MJ_SOFTPK_SampleOrder');
            } else {
               expect(combined).toContain('idx_auto_mj_softpk_sample_order');
            }
         });

         it('names the PRIMARY KEY constraint on materialized tables deterministically', () => {
            const ddl = provider.generateMaterializedTableSQL('__mj', 'materialized_SampleOrders', MAT_COLUMNS);
            expect(findUnnamedIndexOrConstraintViolations(ddl)).toEqual([]);
            expect(ddl).toContain('PK_materialized_SampleOrders');
         });

         it('names full-text search indexes deterministically without unnamed constraints', () => {
            const entity = makeFixtureEntity();
            const searchFields = entity.Fields.filter((f) => f.IncludeInUserSearchAPI);
            const result = provider.generateFullTextSearch(entity, searchFields, 'PK_SampleOrder');
            expect(findUnnamedIndexOrConstraintViolations(result.sql)).toEqual([]);
            if (label === 'PostgreSQLCodeGenProvider') {
               expect(result.sql).toContain('idx_fts_sample_order');
            }
         });

         it('emits zero unnamed PRIMARY KEY, UNIQUE, or CREATE INDEX statements across a full provider DDL generator pass (Finding 290)', () => {
            const entity = makeFixtureEntity();
            const softPkEntity = makeFixtureEntity({ softPk: true });
            const selfRefField = entity.Fields[1]; // CustomerID FK field
            const searchFields = entity.Fields.filter((f) => f.IncludeInUserSearchAPI);
            const baseViewContext: BaseViewGenerationContext = {
               entity,
               relatedFieldsSelect: '',
               relatedFieldsJoins: '',
               parentFieldsSelect: '',
               parentJoins: '',
               rootFieldsSelect: '',
               rootJoins: '',
            };

            const allEmittedDDL: string[] = [
               provider.generateBaseView(baseViewContext),
               provider.generateCRUDCreate(entity),
               provider.generateCRUDUpdate(entity),
               provider.generateCRUDDelete(entity, ''),
               provider.generateTimestampTrigger(entity),
               provider.generateTimestampColumns(entity.SchemaName, entity.BaseTable),
               provider.generateMaterializedTableSQL('__mj', 'materialized_SampleOrders', MAT_COLUMNS),
               provider.generateMaterializedWrapperViewSQL('__mj', 'vwMaterializedSampleOrders', 'materialized_SampleOrders'),
               provider.generateCreateOrReplaceViewSQL('__mj', 'vwSampleOrdersWrapper', 'SELECT * FROM dbo.SampleOrder'),
               ...provider.GenerateForeignKeyIndexes(entity),
               ...provider.GenerateSoftPrimaryKeyIndex(softPkEntity),
               provider.generateFullTextSearch(entity, searchFields, 'PK_SampleOrder').sql,
               provider.generateHierarchyMetaFunction(entity, selfRefField),
               provider.generateDescendantsFunction(entity, selfRefField),
               provider.generateAncestorsFunction(entity, selfRefField),
               provider.generateRootIDFunction(entity, selfRefField),
               provider.generateViewPermissions(entity),
               provider.generateCRUDPermissions(entity, 'spCreateSampleOrder', 'Create'),
               provider.generateCRUDPermissions(entity, 'spUpdateSampleOrder', 'Update'),
               provider.generateCRUDPermissions(entity, 'spDeleteSampleOrder', 'Delete'),
            ].filter((s) => typeof s === 'string' && s.trim().length > 0);

            expect(allEmittedDDL.length).toBeGreaterThanOrEqual(15);
            const combinedPassDDL = allEmittedDDL.join('\n\n');
            expect(findUnnamedIndexOrConstraintViolations(combinedPassDDL)).toEqual([]);
         });
      });
   }
});

/**
 * Prototype methods already exercised by the full-pass DDL generator test above (Finding 290).
 * Every index/table/constraint DDL emitter on CodeGen providers MUST appear here and be executed
 * in the full-pass test above so unnamed constraints or indexes cannot slip in untested.
 */
const TESTED_DDL_EMITTER_METHODS: ReadonlySet<string> = new Set([
   'generateBaseView',
   'generateCRUDCreate',
   'generateCRUDUpdate',
   'generateCRUDDelete',
   'generateTimestampTrigger',
   'generateTimestampColumns',
   'generateMaterializedTableSQL',
   'generateMaterializedWrapperViewSQL',
   'generateCreateOrReplaceViewSQL',
   'GenerateForeignKeyIndexes',
   'GenerateSoftPrimaryKeyIndex',
   'generateFullTextSearch',
   'generateHierarchyMetaFunction',
   'generateDescendantsFunction',
   'generateAncestorsFunction',
   'generateRootIDFunction',
   'generateViewPermissions',
   'generateCRUDPermissions',
]);

/**
 * Audited non-emitter or delegated methods whose source/name matches the reflection heuristic
 * (protected helpers invoked by a tested emitter, legacy aliases, metadata catalog SELECT queries,
 * column/DEFAULT helpers, or permission/comment helpers). Any NEW index/constraint/table DDL
 * emitter added to a provider MUST be added to the full-pass test and `TESTED_DDL_EMITTER_METHODS`
 * rather than placed here.
 */
const KNOWN_NON_EMITTER_OR_DELEGATED_METHODS: ReadonlySet<string> = new Set([
   // Protected helpers exercised through GenerateForeignKeyIndexes / GenerateSoftPrimaryKeyIndex
   'formatIndexStatement',
   'formatCompositeIndexStatement',
   'guardedCreateIndex',
   // Legacy lowercase aliases delegating directly to GenerateForeignKeyIndexes / GenerateSoftPrimaryKeyIndex
   'generateForeignKeyIndexes',
   'generateSoftPrimaryKeyIndex',
   // Metadata SELECT queries (read INFORMATION_SCHEMA / pg_constraint / sys.indexes, do not emit DDL)
   'buildPendingFieldsTempTables',
   'buildPendingEntityFieldsQuery',
   'getPrimaryKeyIndexNameSQL',
   'getCompositeUniqueConstraintCheckSQL',
   'GetUniqueIndexMembershipSQL',
   'getForeignKeyIndexExistsSQL',
   'getCheckConstraintsSchemaFilter',
   'getEntitiesWithMissingBaseTablesFilter',
   // Column / DEFAULT constraint DDL helpers (not PK / UNIQUE / CREATE INDEX emitters)
   'addColumnSQL',
   'alterColumnTypeAndNullabilitySQL',
   'addDefaultConstraintSQL',
   'dropDefaultConstraintSQL',
   // Non-DDL helpers, disclosures, permissions, and CRUD SQL fragment builders
   'emitSecurityInvokerTableGrants',
   'FullTextSearchCostDisclosure',
   'ForeignKeyIndexSkipReason',
   'skippedForeignKeyIndexDisclosure',
   'isIndexableForeignKey',
   'isUnindexedVerifiedJoinColumn',
   'unindexableOrganicKeyDisclosure',
   'softPrimaryKeyFields',
   'softPrimaryKeyIndexName',
   'softPrimaryKeyIndexPrefix',
   'isIndexableKeyColumn',
   'foreignKeyIndexName',
   'DistinctForeignKeyIndexName',
   'ReportInvalidIndexes',
   'tableToken',
   'indexPrefix',
   'baseTableSelectList',
   'generateFullTextSearchPermissions',
   'unresolvedCascadeKeyComment',
   'buildPrimaryKeyComponents',
   'buildPrimaryKeyWhereClause',
   'buildUpdateCursorParameters',
]);

/**
 * Reflects over all own prototype methods of a provider class and returns any method whose source
 * body references index/PK/UNIQUE/table DDL or whose name suggests index/table/constraint DDL
 * emission, yet is missing from both `TESTED_DDL_EMITTER_METHODS` and
 * `KNOWN_NON_EMITTER_OR_DELEGATED_METHODS` (Finding 290).
 */
function findUntestedDDLEmitterMethods(proto: object): string[] {
   const untested: string[] = [];
   for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor') {
         continue;
      }
      const desc = Object.getOwnPropertyDescriptor(proto, name);
      if (!desc || typeof desc.value !== 'function') {
         continue;
      }
      const body = desc.value.toString();
      const bodyEmitsIndexOrConstraint =
         /\bCREATE\b[\s\S]*?\bINDEX\b/i.test(body) ||
         /\bPRIMARY\s+KEY\b/i.test(body) ||
         /\bUNIQUE\b/i.test(body) ||
         /\bCREATE\s+TABLE\b/i.test(body);
      const nameSuggestsDDL =
         /^(?:generate|format|guarded|emit|create|build|add).*(?:index|constraint|table|primarykey|unique|fulltext)/i.test(name);

      if ((bodyEmitsIndexOrConstraint || nameSuggestsDDL) &&
         !TESTED_DDL_EMITTER_METHODS.has(name) &&
         !KNOWN_NON_EMITTER_OR_DELEGATED_METHODS.has(name)) {
         untested.push(name);
      }
   }
   return untested;
}

describe('CodeGen provider DDL emitter coverage guard (Finding 290)', () => {
   const providerClasses = [
      { label: 'CodeGenDatabaseProvider', proto: CodeGenDatabaseProvider.prototype },
      { label: 'SQLServerCodeGenProvider', proto: SQLServerCodeGenProvider.prototype },
      { label: 'PostgreSQLCodeGenProvider', proto: PostgreSQLCodeGenProvider.prototype },
   ] as const;

   for (const { label, proto } of providerClasses) {
      it(`ensures every index/table/constraint DDL-emitting method on ${label} is covered by the named-index test suite`, () => {
         const untested = findUntestedDDLEmitterMethods(proto);
         expect(
            untested,
            `${label} has new index/table/constraint DDL-emitting method(s) not covered by codegen-named-indexes.test.ts: ${untested.join(', ')}. ` +
               'Add them to the full-pass DDL generator test and TESTED_DDL_EMITTER_METHODS.',
         ).toEqual([]);
      });
   }

   it('verifies every method listed in TESTED_DDL_EMITTER_METHODS exists on both SQL Server and PostgreSQL providers', () => {
      const mssql = new SQLServerCodeGenProvider();
      const pg = new PostgreSQLCodeGenProvider();
      for (const methodName of TESTED_DDL_EMITTER_METHODS) {
         expect(typeof Reflect.get(mssql, methodName), `SQLServerCodeGenProvider.${methodName}`).toBe('function');
         expect(typeof Reflect.get(pg, methodName), `PostgreSQLCodeGenProvider.${methodName}`).toBe('function');
      }
   });

   it('fails when a subclass introduces a new untested index or constraint DDL emitter', () => {
      class MockExtendedProvider extends SQLServerCodeGenProvider {
         public generateCustomAuditIndex(): string {
            return 'CREATE UNIQUE INDEX IX_Audit ON dbo.Audit (ID);';
         }
         public emitStagingTable(): string {
            return 'CREATE TABLE dbo.Staging (ID INT PRIMARY KEY);';
         }
      }
      expect(findUntestedDDLEmitterMethods(MockExtendedProvider.prototype).sort()).toEqual([
         'emitStagingTable',
         'generateCustomAuditIndex',
      ]);
   });
});

describe('Violation detector sanity checks', () => {
   it('sanity-checks that the violation detector rejects unnamed indexes, primary keys, and unique constraints', () => {
      expect(findUnnamedIndexOrConstraintViolations('CREATE TABLE Foo (ID UNIQUEIDENTIFIER PRIMARY KEY);')).toHaveLength(1);
      expect(findUnnamedIndexOrConstraintViolations('CREATE TABLE Foo (ID UUID, Code TEXT, UNIQUE (Code));')).toHaveLength(1);
      expect(findUnnamedIndexOrConstraintViolations('CREATE INDEX ON Foo (Code);')).toHaveLength(1);
      expect(
         findUnnamedIndexOrConstraintViolations(
            'CREATE TABLE Foo (ID UUID, Code TEXT, CONSTRAINT PK_Foo PRIMARY KEY (ID), CONSTRAINT UQ_Foo_Code UNIQUE (Code)); CREATE INDEX IX_Foo_Code ON Foo (Code);',
         ),
      ).toEqual([]);
   });
});
