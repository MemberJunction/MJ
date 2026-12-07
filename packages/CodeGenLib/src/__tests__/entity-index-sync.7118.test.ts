import { describe, it, expect } from 'vitest';
import { SQLServerDialect, PostgreSQLDialect, type CatalogIndex } from '@memberjunction/sql-dialect';
import {
    BuildEntityIndexSyncSQL,
    ComputeIndexSignature,
    DiffEntityIndexes,
    ResolveDesiredEntityIndexes,
    ResolveProposedEntityIndexes,
    type StoredEntityIndex,
    type StoredEntityIndexField,
} from '../Database/entity-index-sync';

const ENTITY_ID = '11111111-1111-1111-1111-111111111111';
const FIELD_A = '22222222-2222-2222-2222-222222222221';
const FIELD_B = '22222222-2222-2222-2222-222222222222';
const FIELD_C = '22222222-2222-2222-2222-222222222223';

describe('#7118 Entity index sync fixes (Red-first on next)', () => {
    it('Item 2 (S4): skips whole UNIQUE (A, B) index with warning when B has no matching EntityField (never stores partial UNIQUE (A))', () => {
        const catalog: CatalogIndex[] = [
            {
                SchemaName: 'dbo',
                TableName: 'Order',
                IndexName: 'UQ_Order_A_B',
                IndexType: 'BTree',
                NativeType: 'NONCLUSTERED',
                IsUnique: true,
                IsPrimaryKey: false,
                IsClustered: false,
                FilterDefinition: null,
                HasExpressions: false,
                Fields: [
                    { ColumnName: 'A', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
                    { ColumnName: 'B', Expression: null, Sequence: 2, Role: 'Key', SortDirection: 'ASC' },
                ],
            },
        ];

        const warnings: string[] = [];
        const desired = ResolveDesiredEntityIndexes(
            catalog,
            [{ ID: ENTITY_ID, SchemaName: 'dbo', BaseTable: 'Order', VirtualEntity: false }],
            [{ ID: FIELD_A, EntityID: ENTITY_ID, Name: 'A' }],
            (msg: string) => warnings.push(msg),
        );

        expect(desired).toHaveLength(0);
        expect(warnings.length).toBeGreaterThan(0);
        expect(warnings[0]).toContain('UQ_Order_A_B');
    });

    it('Item 3 (S2): preserves Source = DBAutoDoc across subsequent CodeGen runs after promotion to Active (zero updates)', () => {
        const catalog: CatalogIndex[] = [
            {
                SchemaName: 'dbo',
                TableName: 'Order',
                IndexName: 'IX_Order_A',
                IndexType: 'BTree',
                NativeType: 'NONCLUSTERED',
                IsUnique: false,
                IsPrimaryKey: false,
                IsClustered: false,
                FilterDefinition: null,
                HasExpressions: false,
                Fields: [
                    { ColumnName: 'A', Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
                ],
            },
        ];
        const desired = ResolveDesiredEntityIndexes(
            catalog,
            [{ ID: ENTITY_ID, SchemaName: 'dbo', BaseTable: 'Order', VirtualEntity: false }],
            [{ ID: FIELD_A, EntityID: ENTITY_ID, Name: 'A' }],
        );

        const storedAlreadyPromoted: StoredEntityIndex[] = [
            {
                ID: '33333333-3333-3333-3333-333333333331',
                EntityID: ENTITY_ID,
                Name: 'IX_Order_A',
                IndexType: 'BTree',
                NativeType: 'NONCLUSTERED',
                IsUnique: false,
                IsPrimaryKey: false,
                IsClustered: false,
                FilterDefinition: null,
                HasExpressions: false,
                Source: 'DBAutoDoc',
                Status: 'Active',
                Description: 'Proposed by DBAutoDoc',
            },
        ];
        const storedFields: StoredEntityIndexField[] = [
            {
                ID: '44444444-4444-4444-4444-444444444441',
                EntityIndexID: '33333333-3333-3333-3333-333333333331',
                EntityFieldID: FIELD_A,
                Expression: null,
                Sequence: 1,
                Role: 'Key',
                SortDirection: 'ASC',
            },
        ];

        const diff = DiffEntityIndexes(desired, storedAlreadyPromoted, storedFields);
        expect(diff.Inserts).toHaveLength(0);
        expect(diff.Updates).toHaveLength(0);
        expect(diff.Deletes).toHaveLength(0);
    });

    it('Item 5 (S3): ComputeIndexSignature is insensitive to INCLUDE column order while preserving Key column order', () => {
        const sigAB = ComputeIndexSignature(ENTITY_ID, 'BTree', false, null, [
            { EntityFieldID: FIELD_A, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            { EntityFieldID: FIELD_B, Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
            { EntityFieldID: FIELD_C, Expression: null, Sequence: 3, Role: 'Include', SortDirection: 'ASC' },
        ]);
        const sigBA = ComputeIndexSignature(ENTITY_ID, 'BTree', false, null, [
            { EntityFieldID: FIELD_A, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            { EntityFieldID: FIELD_C, Expression: null, Sequence: 2, Role: 'Include', SortDirection: 'ASC' },
            { EntityFieldID: FIELD_B, Expression: null, Sequence: 3, Role: 'Include', SortDirection: 'ASC' },
        ]);
        expect(sigAB).toBe(sigBA);

        // Key order MUST still matter
        const keyAB = ComputeIndexSignature(ENTITY_ID, 'BTree', false, null, [
            { EntityFieldID: FIELD_A, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            { EntityFieldID: FIELD_B, Expression: null, Sequence: 2, Role: 'Key', SortDirection: 'ASC' },
        ]);
        const keyBA = ComputeIndexSignature(ENTITY_ID, 'BTree', false, null, [
            { EntityFieldID: FIELD_B, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' },
            { EntityFieldID: FIELD_A, Expression: null, Sequence: 2, Role: 'Key', SortDirection: 'ASC' },
        ]);
        expect(keyAB).not.toBe(keyBA);
    });

    it('additionalSchemaInfo ProposedIndexes: inserts new Proposed DBAutoDoc rows and skips any existing status including Rejected (P1)', () => {
        const entities = [{ ID: ENTITY_ID, SchemaName: 'dbo', BaseTable: 'Orders', VirtualEntity: false }];
        const entityFields = [
            { ID: FIELD_A, EntityID: ENTITY_ID, Name: 'CustomerID' },
            { ID: FIELD_B, EntityID: ENTITY_ID, Name: 'OrderDate' },
            { ID: FIELD_C, EntityID: ENTITY_ID, Name: 'TotalAmount' },
        ];

        const proposals = ResolveProposedEntityIndexes(
            [
                {
                    SchemaName: 'dbo',
                    TableName: 'Orders',
                    Name: 'IX_Orders_CustomerID',
                    Columns: ['CustomerID'],
                    IncludeColumns: ['OrderDate'],
                    Reason: 'FK coverage',
                },
                {
                    SchemaName: 'dbo',
                    TableName: 'Orders',
                    Name: 'IX_Orders_RejectedByName',
                    Columns: ['OrderDate'],
                    Reason: 'Previously rejected',
                },
                {
                    SchemaName: 'dbo',
                    TableName: 'Orders',
                    Name: 'IX_Orders_RenamedRejectedSig',
                    Columns: ['TotalAmount'],
                    Reason: 'Same signature as rejected row',
                },
            ],
            entities,
            entityFields,
        );
        expect(proposals).toHaveLength(3);

        const storedIndexes: StoredEntityIndex[] = [
            {
                ID: '33333333-3333-3333-3333-333333333341',
                EntityID: ENTITY_ID,
                Name: 'IX_Orders_RejectedByName',
                IndexType: 'BTree',
                NativeType: 'NONCLUSTERED',
                IsUnique: false,
                IsPrimaryKey: false,
                IsClustered: false,
                FilterDefinition: null,
                HasExpressions: false,
                Source: 'DBAutoDoc',
                Status: 'Rejected',
                Description: 'DBA rejected',
            },
            {
                ID: '33333333-3333-3333-3333-333333333342',
                EntityID: ENTITY_ID,
                Name: 'IX_Orders_OldRejectedName',
                IndexType: 'BTree',
                NativeType: 'NONCLUSTERED',
                IsUnique: false,
                IsPrimaryKey: false,
                IsClustered: false,
                FilterDefinition: null,
                HasExpressions: false,
                Source: 'DBAutoDoc',
                Status: 'Rejected',
                Description: 'DBA rejected',
            },
        ];
        const storedFields: StoredEntityIndexField[] = [
            {
                ID: '44444444-4444-4444-4444-444444444451',
                EntityIndexID: '33333333-3333-3333-3333-333333333341',
                EntityFieldID: FIELD_B,
                Expression: null,
                Sequence: 1,
                Role: 'Key',
                SortDirection: 'ASC',
            },
            {
                ID: '44444444-4444-4444-4444-444444444452',
                EntityIndexID: '33333333-3333-3333-3333-333333333342',
                EntityFieldID: FIELD_C,
                Expression: null,
                Sequence: 1,
                Role: 'Key',
                SortDirection: 'ASC',
            },
        ];

        const diff = DiffEntityIndexes([], storedIndexes, storedFields, proposals);
        expect(diff.Inserts).toHaveLength(1);
        expect(diff.Inserts[0].Name).toBe('IX_Orders_CustomerID');
        expect(diff.Inserts[0].Status).toBe('Proposed');
        expect(diff.Inserts[0].Source).toBe('DBAutoDoc');
        expect(diff.Inserts[0].Fields.map((f) => `${f.ColumnName}:${f.Role}`)).toEqual([
            'CustomerID:Key',
            'OrderDate:Include',
        ]);
        expect(diff.Updates).toHaveLength(0);
        expect(diff.Deletes).toHaveLength(0);
    });

    describe('ProposedIndexes dedup and emitted SQL', () => {
        const entities = [{ ID: ENTITY_ID, SchemaName: 'dbo', BaseTable: 'Orders', VirtualEntity: false }];
        const entityFields = [
            { ID: FIELD_A, EntityID: ENTITY_ID, Name: 'CustomerID' },
            { ID: FIELD_B, EntityID: ENTITY_ID, Name: 'OrderDate' },
            { ID: FIELD_C, EntityID: ENTITY_ID, Name: 'TotalAmount' },
        ];
        const propose = (name: string, columns: string[], includeColumns?: string[]) =>
            ResolveProposedEntityIndexes(
                [{ SchemaName: 'dbo', TableName: 'Orders', Name: name, Columns: columns, IncludeColumns: includeColumns }],
                entities,
                entityFields,
            );
        const catalogIndex = (name: string, column: string): CatalogIndex => ({
            SchemaName: 'dbo',
            TableName: 'Orders',
            IndexName: name,
            IndexType: 'BTree',
            NativeType: 'NONCLUSTERED',
            IsUnique: false,
            IsPrimaryKey: false,
            IsClustered: false,
            FilterDefinition: null,
            HasExpressions: false,
            Fields: [{ ColumnName: column, Expression: null, Sequence: 1, Role: 'Key', SortDirection: 'ASC' }],
        });

        it('skips a proposal whose name matches a Rejected row even when its columns changed', () => {
            const stored: StoredEntityIndex[] = [
                {
                    ID: '33333333-3333-3333-3333-333333333351',
                    EntityID: ENTITY_ID,
                    Name: 'IX_Orders_CustomerID',
                    IndexType: 'BTree',
                    NativeType: 'NONCLUSTERED',
                    IsUnique: false,
                    IsPrimaryKey: false,
                    IsClustered: false,
                    FilterDefinition: null,
                    HasExpressions: false,
                    Source: 'DBAutoDoc',
                    Status: 'Rejected',
                    Description: null,
                },
            ];
            const storedFields: StoredEntityIndexField[] = [
                {
                    ID: '44444444-4444-4444-4444-444444444461',
                    EntityIndexID: '33333333-3333-3333-3333-333333333351',
                    EntityFieldID: FIELD_A,
                    Expression: null,
                    Sequence: 1,
                    Role: 'Key',
                    SortDirection: 'ASC',
                },
            ];

            const diff = DiffEntityIndexes([], stored, storedFields, propose('IX_Orders_CustomerID', ['CustomerID'], ['OrderDate']));

            expect(diff.Inserts).toHaveLength(0);
        });

        it('skips a proposal that the live catalog already covers under another name', () => {
            const desired = ResolveDesiredEntityIndexes(
                [catalogIndex('IDX_AUTO_MJ_FKEY_Orders_CustomerID', 'CustomerID')],
                entities,
                entityFields,
            );

            const diff = DiffEntityIndexes(desired, [], [], propose('IX_Orders_CustomerID', ['CustomerID']));

            expect(diff.Inserts.map((i) => `${i.Name}:${i.Status}`)).toEqual(['IDX_AUTO_MJ_FKEY_Orders_CustomerID:Active']);
        });

        it('skips a proposal whose name the live catalog already uses for different columns', () => {
            const desired = ResolveDesiredEntityIndexes([catalogIndex('IX_Orders_Lookup', 'OrderDate')], entities, entityFields);

            const diff = DiffEntityIndexes(desired, [], [], propose('IX_Orders_Lookup', ['CustomerID']));

            expect(diff.Inserts.map((i) => `${i.Name}:${i.Status}`)).toEqual(['IX_Orders_Lookup:Active']);
        });

        it.each([
            ['SQL Server', new SQLServerDialect(), `ei.[Status] = 'Proposed'`],
            ['PostgreSQL', new PostgreSQLDialect(), `ei."Status" = 'Proposed'`],
        ])('%s: a proposal writes its EntityIndexField rows under the Proposed parent', (_label, dialect, proposedParent) => {
            const diff = DiffEntityIndexes([], [], [], propose('IX_Orders_CustomerID', ['CustomerID'], ['OrderDate']));
            let n = 0;
            const statements = BuildEntityIndexSyncSQL(dialect, '__mj', diff, () => `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`);

            const fieldInserts = statements.filter((sql) => sql.includes('EntityIndexField') && sql.startsWith('INSERT'));
            expect(fieldInserts).toHaveLength(2);
            for (const sql of fieldInserts) {
                expect(sql).toContain(proposedParent);
            }
        });
    });
});
