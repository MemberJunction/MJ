import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('mssql', () => ({}));

import { SQLCodeGenBase } from '../Database/sql_codegen';
import { SQLServerCodeGenProvider } from '../Database/providers/sqlserver/SQLServerCodeGenProvider';
import { PostgreSQLCodeGenProvider } from '../Database/providers/postgresql/PostgreSQLCodeGenProvider';
import { EntityInfo, EntityFieldInfo, Metadata } from '@memberjunction/core';
import type { CodeGenDatabaseProvider } from '../Database/codeGenDatabaseProvider';

class TestableSQLCodeGen extends SQLCodeGenBase {
    constructor(provider: CodeGenDatabaseProvider) {
        super();
        this._dbProvider = provider;
    }

    public testGenerateBaseViewJoins(entity: EntityInfo, entityFields: EntityFieldInfo[]): string {
        return this.generateBaseViewJoins(entity, entityFields);
    }

    public testGetHierarchyFields(entity: EntityInfo): EntityFieldInfo[] {
        return this.getRecursiveHierarchyForeignKeys(entity);
    }
}

function makeField(overrides: Record<string, unknown>): EntityFieldInfo {
    const f = new EntityFieldInfo({
        ID: `f-${String(overrides.Name)}`,
        Name: 'ID',
        Type: 'nvarchar',
        Length: 100,
        Sequence: 1,
        IsPrimaryKey: false,
        IsVirtual: false,
        AllowsNull: true,
        ...overrides,
    });
    if (overrides._RelatedEntityJoinFieldMappings) {
        f._RelatedEntityJoinFieldMappings = overrides._RelatedEntityJoinFieldMappings as typeof f._RelatedEntityJoinFieldMappings;
    }
    if (overrides._RelatedEntityTableAlias) {
        f._RelatedEntityTableAlias = overrides._RelatedEntityTableAlias as string;
    }
    if (overrides.RelatedEntitySchemaName) {
        f.RelatedEntitySchemaName = overrides.RelatedEntitySchemaName as string;
    }
    if (overrides.RelatedEntityBaseTable) {
        f.RelatedEntityBaseTable = overrides.RelatedEntityBaseTable as string;
    }
    if (overrides.RelatedEntityBaseView) {
        f.RelatedEntityBaseView = overrides.RelatedEntityBaseView as string;
    }
    return f;
}

function makeSharedEntities() {
    const blast = new EntityInfo({
        ID: 'ent-blast',
        Name: 'Rasa Blasts',
        SchemaName: 'rasa',
        BaseTable: 'Blast',
        BaseTableCodeName: 'Blast',
        BaseView: 'vwBlasts',
        VirtualEntity: false,
        EntityFields: [
            { ID: 'b-1', Name: 'id', Type: 'int', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
            { ID: 'b-2', Name: '__mj_integration_InstanceCode', Type: 'nvarchar', Length: 50, Sequence: 2, IsPrimaryKey: true, IsVirtual: false },
            { ID: 'b-3', Name: 'name', Type: 'nvarchar', Length: 255, Sequence: 3, IsPrimaryKey: false, IsVirtual: false },
        ],
    });

    const fkField = makeField({
        ID: 'a-2',
        Name: 'blast_id',
        Type: 'int',
        Sequence: 2,
        RelatedEntityID: 'ent-blast',
        RelatedEntityFieldName: 'id',
        RelatedEntitySchemaName: 'rasa',
        RelatedEntityBaseTable: 'Blast',
        RelatedEntityBaseView: 'vwBlasts',
        _RelatedEntityTableAlias: 'Blast_blast_id',
        _RelatedEntityJoinFieldMappings: [{ sourceField: 'name', alias: 'Blast' }],
    });

    const action = new EntityInfo({
        ID: 'ent-action',
        Name: 'Rasa Blast Actions',
        SchemaName: 'rasa',
        BaseTable: 'BlastAction',
        BaseTableCodeName: 'BlastAction',
        BaseView: 'vwBlastActions',
        VirtualEntity: false,
        EntityFields: [
            { ID: 'a-1', Name: 'id', Type: 'int', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
            { ID: 'a-3', Name: '__mj_integration_InstanceCode', Type: 'nvarchar', Length: 50, Sequence: 3, IsPrimaryKey: true, IsVirtual: false },
        ],
    });

    return { blast, action, fkField };
}

describe('CodeGen base-view joins for multi-instance shared tables', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('SQL Server: appends AND [b].[__mj_integration_InstanceCode] = [alias].[__mj_integration_InstanceCode] when both entities carry the instance column', () => {
        const { blast, action, fkField } = makeSharedEntities();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            Entities: [blast, action],
            EntityByID: (id: string) => (id === 'ent-blast' ? blast : action),
        } as unknown as typeof Metadata.Provider);

        const codegen = new TestableSQLCodeGen(new SQLServerCodeGenProvider());
        const sql = codegen.testGenerateBaseViewJoins(action, [fkField]);

        expect(sql).toContain('[b].[blast_id] = Blast_blast_id.[id]');
        expect(sql).toContain('AND [b].[__mj_integration_InstanceCode] = Blast_blast_id.[__mj_integration_InstanceCode]');
    });

    it('PostgreSQL: uses double-quoted identifiers for the instance-code join predicate', () => {
        const { blast, action, fkField } = makeSharedEntities();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            Entities: [blast, action],
            EntityByID: (id: string) => (id === 'ent-blast' ? blast : action),
        } as unknown as typeof Metadata.Provider);

        const codegen = new TestableSQLCodeGen(new PostgreSQLCodeGenProvider());
        const sql = codegen.testGenerateBaseViewJoins(action, [fkField]);

        expect(sql).toContain('"b"."blast_id" = Blast_blast_id."id"');
        expect(sql).toContain('AND "b"."__mj_integration_InstanceCode" = Blast_blast_id."__mj_integration_InstanceCode"');
    });

    it('does NOT append the instance-code join when the related entity has a single-column PK', () => {
        const singlePkBlast = new EntityInfo({
            ID: 'ent-blast',
            Name: 'Rasa Blasts',
            SchemaName: 'rasa_bluecypress',
            BaseTable: 'Blast',
            BaseTableCodeName: 'Blast',
            BaseView: 'vwBlasts',
            VirtualEntity: false,
            EntityFields: [
                { ID: 'b-1', Name: 'id', Type: 'int', Sequence: 1, IsPrimaryKey: true, IsVirtual: false },
                { ID: 'b-2', Name: '__mj_integration_InstanceCode', Type: 'nvarchar', Length: 50, Sequence: 2, IsPrimaryKey: false, IsVirtual: false },
            ],
        });
        const { action, fkField } = makeSharedEntities();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            Entities: [singlePkBlast, action],
            EntityByID: (id: string) => (id === 'ent-blast' ? singlePkBlast : action),
        } as unknown as typeof Metadata.Provider);

        const codegen = new TestableSQLCodeGen(new SQLServerCodeGenProvider());
        const sql = codegen.testGenerateBaseViewJoins(action, [fkField]);

        expect(sql).not.toContain('__mj_integration_InstanceCode');
    });
});
