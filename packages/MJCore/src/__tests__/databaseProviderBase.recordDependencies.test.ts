/**
 * DatabaseProviderBase.GetRecordDependencies with a context user: only related entities the
 * user can read are scanned and returned. Without a user every related entity is included.
 */

import { describe, it, expect } from 'vitest';
import { DatabaseProviderBase, SaveSQLResult, DeleteSQLResult } from '../generic/databaseProviderBase';
import { EntityDependency, EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import { CompositeKey } from '../generic/compositeKey';
import { RunQueryResult } from '../generic/interfaces';
import { QueryExecutionSpec } from '../generic/queryExecutionSpec';

const ACCOUNTS_ID = 'E0000000-0000-0000-0000-0000000000B1';
const CONTACTS_ID = 'E0000000-0000-0000-0000-0000000000B2';
const INVOICES_ID = 'E0000000-0000-0000-0000-0000000000B3';
const NOTES_ID = 'E0000000-0000-0000-0000-0000000000B4';
const MEMBER_ROLE_ID = 'B0000000-0000-0000-0000-0000000000B1';
const ADMIN_ROLE_ID = 'B0000000-0000-0000-0000-0000000000B2';
const ACCOUNT_KEY = '11111111-1111-1111-1111-111111111111';

function pkField(entityId: string) {
    return { ID: `${entityId}-id`, EntityID: entityId, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, NeedsQuotes: true };
}

function accountFkField(entityId: string) {
    return { ID: `${entityId}-acct`, EntityID: entityId, Sequence: 2, Name: 'AccountID', Type: 'uniqueidentifier', NeedsQuotes: true, RelatedEntity: 'Accounts', RelatedEntityFieldName: 'ID' };
}

function entity(id: string, name: string, readRoles: string[], linksToAccounts: boolean): EntityInfo {
    return new EntityInfo({
        ID: id, Name: name, SchemaName: 'dbo', BaseTable: name, BaseView: `vw${name}`,
        Permissions: readRoles.map((roleId) => ({ ID: `${id}-${roleId}`, EntityID: id, RoleID: roleId, CanRead: true, Type: 'Allow' })),
        Fields: linksToAccounts ? [pkField(id), accountFkField(id)] : [pkField(id)],
    });
}

function buildUser(id: string, roleId: string): UserInfo {
    return new UserInfo(null, {
        ID: id, Name: id, Email: `${id}@example.com`, IsActive: true,
        UserRoles: [{ UserID: id, RoleID: roleId, Role: `Role-${roleId}` }],
    });
}

function row(relatedEntityName: string, id: string): Record<string, unknown> {
    return { EntityName: 'Accounts', RelatedEntityName: relatedEntityName, FieldName: 'AccountID', PrimaryKeyValue: `ID|${id}` };
}

/** Records which dependencies reach the hard-link builder and answers every query with one row per related entity. */
class DependencyProvider extends DatabaseProviderBase {
    public HardLinkDependencies: EntityDependency[][] = [];

    public override get Entities(): EntityInfo[] {
        return [
            entity(ACCOUNTS_ID, 'Accounts', [MEMBER_ROLE_ID, ADMIN_ROLE_ID], false),
            entity(CONTACTS_ID, 'Contacts', [MEMBER_ROLE_ID, ADMIN_ROLE_ID], true),
            entity(INVOICES_ID, 'Invoices', [ADMIN_ROLE_ID], true),
            entity(NOTES_ID, 'Notes', [ADMIN_ROLE_ID], false), // reached only through the soft-link query
        ];
    }

    async ExecuteSQL<T>(): Promise<Array<T>> {
        return [
            row('Contacts', '22222222-2222-2222-2222-222222222222'),
            row('Invoices', '33333333-3333-3333-3333-333333333333'),
            row('Notes', '44444444-4444-4444-4444-444444444444'),
        ] as T[];
    }

    protected BuildHardLinkDependencySQL(entityDependencies: EntityDependency[]): string {
        this.HardLinkDependencies.push(entityDependencies);
        return 'HARD';
    }
    protected BuildSoftLinkDependencySQL(): string { return 'SOFT'; }

    public override BuildParameterPlaceholder(index: number): string { return `@p${index}`; }
    protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}
    protected async InternalExecuteQueryFromSpec(_spec: QueryExecutionSpec): Promise<RunQueryResult> {
        throw new Error('Not supported.');
    }
}

const accountKey = new CompositeKey([{ FieldName: 'ID', Value: ACCOUNT_KEY }]);

describe('DatabaseProviderBase.GetRecordDependencies read permissions', () => {
    it('scans and returns only related entities the context user can read', async () => {
        const provider = new DependencyProvider();
        const member = buildUser('C0000000-0000-0000-0000-0000000000B1', MEMBER_ROLE_ID);

        const deps = await provider.GetRecordDependencies('Accounts', accountKey, member);

        expect(provider.HardLinkDependencies).toHaveLength(1);
        expect(provider.HardLinkDependencies[0].map((d) => d.RelatedEntityName)).toEqual(['Contacts']);
        expect(deps.map((d) => d.RelatedEntityName)).toEqual(['Contacts']);
    });

    it('returns every related entity for a user who can read them all', async () => {
        const provider = new DependencyProvider();
        const admin = buildUser('C0000000-0000-0000-0000-0000000000B2', ADMIN_ROLE_ID);

        const deps = await provider.GetRecordDependencies('Accounts', accountKey, admin);

        expect(provider.HardLinkDependencies[0].map((d) => d.RelatedEntityName)).toEqual(['Contacts', 'Invoices']);
        expect(deps.map((d) => d.RelatedEntityName)).toEqual(['Contacts', 'Invoices', 'Notes']);
    });

    it('includes every related entity when no context user is given', async () => {
        const provider = new DependencyProvider();

        const deps = await provider.GetRecordDependencies('Accounts', accountKey);

        expect(deps.map((d) => d.RelatedEntityName)).toEqual(['Contacts', 'Invoices', 'Notes']);
    });
});
