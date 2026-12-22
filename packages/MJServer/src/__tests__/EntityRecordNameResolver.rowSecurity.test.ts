// ResolverBase transitively pulls in type-graphql decorators, which need the
// Reflect.metadata polyfill at import time.
import 'reflect-metadata';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { CompositeKey, DatabaseProviderBase, EntityInfo, EntityPermissionType, Metadata, RowLevelSecurityFilterInfo, RunViewResult, UserInfo } from '@memberjunction/core';
import type { DeleteSQLResult, IMetadataProvider, QueryExecutionSpec, RunQueryResult, SaveSQLResult } from '@memberjunction/core';
import { EntityRecordNameResolver } from '../resolvers/EntityRecordNameResolver.js';
import { GraphQLError } from 'graphql';
import { AuthorizationError } from 'type-graphql';
import { RecordNameAccess, RecordNameForbiddenError, RECORD_NAME_FORBIDDEN_CODE } from '../generic/RecordNameAccess.js';
import { EntityReadPermissionError } from '../generic/EntityReadPermissionError.js';
import type { AppContext, UserPayload } from '../types.js';

/**
 * The record-name queries against a real provider whose database only records what it is sent.
 * The lookup the resolver causes carries the acting user's read row filter, binds the key value,
 * refuses a key that is not the entity's primary key, and never runs without an acting user.
 */

const CLIENTS_ID = 'E0000000-0000-0000-0000-0000000000C1';
const ACCOUNT_MANAGER_ROLE_ID = 'B0000000-0000-0000-0000-0000000000C1';
const OWN_CLIENTS_FILTER_ID = 'F0000000-0000-0000-0000-0000000000C1';
const MANAGER_ID = 'C0000000-0000-0000-0000-0000000000C1';
const CLIENT_ID_VALUE = '33333333-3333-3333-3333-333333333333';

const ROW_FILTERS: RowLevelSecurityFilterInfo[] = [
    new RowLevelSecurityFilterInfo({ ID: OWN_CLIENTS_FILTER_ID, Name: 'Own clients', FilterText: "AccountManagerID = '{{UserID}}'" }),
];

/** `Clients`: account managers read only the clients they manage. */
function clientsEntity(): EntityInfo {
    return new EntityInfo({
        ID: CLIENTS_ID, Name: 'Clients', SchemaName: 'dbo', BaseTable: 'Client', BaseView: 'vwClients',
        Permissions: [
            { ID: 'perm-manager', EntityID: CLIENTS_ID, RoleID: ACCOUNT_MANAGER_ROLE_ID, CanRead: true, ReadRLSFilterID: OWN_CLIENTS_FILTER_ID, Type: 'Allow' },
        ],
        Fields: [
            { ID: 'cl-id', EntityID: CLIENTS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, NeedsQuotes: true },
            { ID: 'cl-name', EntityID: CLIENTS_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true, NeedsQuotes: true },
            { ID: 'cl-tier', EntityID: CLIENTS_ID, Sequence: 3, Name: 'Tier', Type: 'int', NeedsQuotes: false },
            { ID: 'cl-manager', EntityID: CLIENTS_ID, Sequence: 4, Name: 'AccountManagerID', Type: 'uniqueidentifier', NeedsQuotes: true },
        ],
    });
}

const CONVERSATIONS_ID = 'E0000000-0000-0000-0000-0000000000C2';

/** `MJ: Conversations`: readable by account managers, but its records are checked one by one by server code. */
function conversationsEntity(): EntityInfo {
    return new EntityInfo({
        ID: CONVERSATIONS_ID, Name: 'MJ: Conversations', SchemaName: '__mj', BaseTable: 'Conversation', BaseView: 'vwConversations',
        Permissions: [{ ID: 'perm-conv', EntityID: CONVERSATIONS_ID, RoleID: ACCOUNT_MANAGER_ROLE_ID, CanRead: true, Type: 'Allow' }],
        Fields: [
            { ID: 'cv-id', EntityID: CONVERSATIONS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, NeedsQuotes: true },
            { ID: 'cv-name', EntityID: CONVERSATIONS_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true, NeedsQuotes: true },
        ],
    });
}

const AUDIT_ID = 'E0000000-0000-0000-0000-0000000000C3';
const AUDITOR_ROLE_ID = 'B0000000-0000-0000-0000-0000000000C2';

/** `Audit Entries`: readable only by auditors, so an account manager is denied. */
function auditEntity(): EntityInfo {
    return new EntityInfo({
        ID: AUDIT_ID, Name: 'Audit Entries', SchemaName: 'dbo', BaseTable: 'AuditEntry', BaseView: 'vwAuditEntries',
        Permissions: [{ ID: 'perm-audit', EntityID: AUDIT_ID, RoleID: AUDITOR_ROLE_ID, CanRead: true, Type: 'Allow' }],
        Fields: [
            { ID: 'au-id', EntityID: AUDIT_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, NeedsQuotes: true },
            { ID: 'au-name', EntityID: AUDIT_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true, NeedsQuotes: true },
        ],
    });
}

const TOKENS_ID = 'E0000000-0000-0000-0000-0000000000C4';

/** `MJ: User Connected Account Tokens`: role-readable, but restricted to the system user by the read check. */
function tokensEntity(): EntityInfo {
    return new EntityInfo({
        ID: TOKENS_ID, Name: 'MJ: User Connected Account Tokens', SchemaName: '__mj', BaseTable: 'UserConnectedAccountToken', BaseView: 'vwUserConnectedAccountTokens',
        Permissions: [{ ID: 'perm-tokens', EntityID: TOKENS_ID, RoleID: ACCOUNT_MANAGER_ROLE_ID, CanRead: true, Type: 'Allow' }],
        Fields: [
            { ID: 'tk-id', EntityID: TOKENS_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, NeedsQuotes: true },
            { ID: 'tk-name', EntityID: TOKENS_ID, Sequence: 2, Name: 'Name', Type: 'nvarchar', IsNameField: true, NeedsQuotes: true },
        ],
    });
}

interface SentQuery {
    SQL: string;
    Parameters: unknown[] | undefined;
}

/** A SQL Server-shaped provider over `Clients`, whose database answers every requested key with a row. */
class RecordingProvider extends DatabaseProviderBase {
    public Sent: SentQuery[] = [];
    private readonly entities = [clientsEntity(), conversationsEntity(), auditEntity(), tokensEntity()];

    public override get Entities(): EntityInfo[] {
        return this.entities;
    }

    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return ROW_FILTERS;
    }

    async ExecuteSQL<T>(sql: string, parameters?: unknown[]): Promise<Array<T>> {
        this.Sent.push({ SQL: sql, Parameters: parameters });
        return (parameters ?? []).map((id) => ({ ID: id, Name: 'Acme Manufacturing' })) as T[];
    }

    public override BuildParameterPlaceholder(index: number): string { return `@p${index}`; }
    protected get UUIDFunctionPattern(): RegExp { return /^newid\(\)$/i; }
    protected get DBDefaultFunctionPattern(): RegExp { return /^getdate\(\)$/i; }
    public QuoteIdentifier(name: string): string { return `[${name}]`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `[${schema}].[${obj}]`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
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

const MANAGER = new UserInfo(null, {
    ID: MANAGER_ID, Name: 'Morgan', Email: 'morgan@example.com', IsActive: true,
    UserRoles: [{ UserID: MANAGER_ID, RoleID: ACCOUNT_MANAGER_ROLE_ID, Role: 'Account Managers' }],
});

function key(fieldName: string, value: string): CompositeKey {
    return new CompositeKey([{ FieldName: fieldName, Value: value }]);
}

describe('EntityRecordNameResolver lookups under row-level security', () => {
    let provider: RecordingProvider;
    let savedProvider: IMetadataProvider;
    let context: AppContext;
    const resolver = new EntityRecordNameResolver();

    beforeEach(() => {
        provider = new RecordingProvider();
        // Row filters resolve through the global provider.
        savedProvider = Metadata.Provider;
        Metadata.Provider = provider;
        const userPayload: UserPayload = { email: MANAGER.Email, userRecord: MANAGER, sessionId: 'session-1' };
        context = { dataSource: undefined, dataSources: [], providers: [{ provider, type: 'Read-Only' }], userPayload };
    });

    afterEach(() => {
        Metadata.Provider = savedProvider;
        vi.restoreAllMocks();
    });

    function managerRowFilter(): string {
        return provider.EntityByName('Clients').GetEffectiveRowFilterWhereClause(MANAGER, EntityPermissionType.Read, '');
    }

    it("looks the name up under the acting user's read row filter, with the key value bound", async () => {
        const rowFilter = managerRowFilter();
        expect(rowFilter).toContain(MANAGER_ID);

        const result = await resolver.GetEntityRecordName('Clients', key('ID', CLIENT_ID_VALUE), context);

        expect(result.Success).toBe(true);
        expect(provider.Sent).toEqual([
            { SQL: `SELECT [ID], [Name] FROM [dbo].[vwClients] WHERE ([ID] IN (@p0)) AND (${rowFilter})`, Parameters: [CLIENT_ID_VALUE] },
        ]);
    });

    it('applies the row filter to each item of a batch', async () => {
        const rowFilter = managerRowFilter();

        const results = await resolver.GetEntityRecordNames([{ EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) }], context);

        expect(results.map(r => r.Success)).toEqual([true]);
        expect(provider.Sent.map(q => q.SQL)).toEqual([`SELECT [ID], [Name] FROM [dbo].[vwClients] WHERE ([ID] IN (@p0)) AND (${rowFilter})`]);
    });

    it('refuses a batch holding an entity the user cannot read, as the single lookup refuses it (#6278)', async () => {
        // The client re-runs each lookup alone when a batch throws, so this refusal reaches only
        // the caller that asked for the refused entity. Throwing here, rather than answering
        // `Success: false`, keeps a lookup's outcome the same alone or batched.
        const batch = resolver.GetEntityRecordNames([
            { EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) },
            { EntityName: 'Secret Things', CompositeKey: key('ID', CLIENT_ID_VALUE) },
        ], context);
        const single = resolver.GetEntityRecordName('Secret Things', key('ID', CLIENT_ID_VALUE), context);

        await expect(batch).rejects.toThrow('not found in metadata');
        await expect(single).rejects.toThrow('not found in metadata');
    });

    it('refuses a batch with no authenticated user instead of answering each item', async () => {
        const anonymous = { ...context, userPayload: null } as unknown as AppContext;

        await expect(resolver.GetEntityRecordNames([{ EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) }], anonymous))
            .rejects.toThrow('userPayload is null');
        expect(provider.Sent).toHaveLength(0);
    });

    it('refuses a key field that is not a primary key, without querying', async () => {
        const result = await resolver.GetEntityRecordName('Clients', key('Tier', '1'), context);

        expect(result.Success).toBe(false);
        expect(result.RecordName).toBeUndefined();
        expect(provider.Sent).toHaveLength(0);
    });

    it('looks no name up when there is no acting user', async () => {
        const result = await resolver.InnerGetEntityRecordName(provider, 'Clients', key('ID', CLIENT_ID_VALUE));

        expect(result.Success).toBe(false);
        expect(provider.Sent).toHaveLength(0);
    });

    it('looks no name of a batch up when there is no acting user', async () => {
        const results = await resolver.InnerGetEntityRecordNames(provider, [{ EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) }]);

        expect(results.map((r) => r.Success)).toEqual([false]);
        expect(provider.Sent).toHaveLength(0);
    });
    it('answers N items of a batch with ONE provider call, in input order', async () => {
        const second = '44444444-4444-4444-4444-444444444444';
        const spy = vi.spyOn(provider, 'GetEntityRecordNames');

        const results = await resolver.GetEntityRecordNames([
            { EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) },
            { EntityName: 'clients', CompositeKey: key('ID', second) },
            { EntityName: 'CLIENTS', CompositeKey: key('ID', CLIENT_ID_VALUE) },
        ], context);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0]).toHaveLength(3);
        expect(provider.Sent).toHaveLength(1);
        expect(provider.Sent[0].Parameters).toEqual([CLIENT_ID_VALUE, second]);
        expect(results.map(r => [r.Status, r.RecordName, r.EntityName])).toEqual([
            ['OK', 'Acme Manufacturing', 'Clients'],
            ['OK', 'Acme Manufacturing', 'clients'],
            ['OK', 'Acme Manufacturing', 'CLIENTS'],
        ]);
    });

    it('checks every entity of a batch before any lookup runs', async () => {
        const spy = vi.spyOn(provider, 'GetEntityRecordNames');

        await expect(resolver.GetEntityRecordNames([
            { EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) },
            { EntityName: 'Secret Things', CompositeKey: key('ID', CLIENT_ID_VALUE) },
        ], context)).rejects.toThrow('not found in metadata');

        expect(spy).not.toHaveBeenCalled();
        expect(provider.Sent).toHaveLength(0);
    });

    it("answers a missing record with the anti-probe status and a failed lookup with 'Error'", async () => {
        vi.spyOn(provider, 'ExecuteSQL').mockResolvedValueOnce([]);
        const [missing] = await resolver.GetEntityRecordNames([{ EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) }], context);
        expect(missing.Success).toBe(false);
        expect(missing.Status).toContain('itself not found, could be an access issue');

        vi.spyOn(provider, 'ExecuteSQL').mockRejectedValueOnce(new Error('connection reset'));
        const [failed] = await resolver.GetEntityRecordNames([{ EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) }], context);
        expect(failed).toMatchObject({ Success: false, Status: 'Error' });
    });
    it('answers an entity refused during impersonation with the anti-probe status, and looks the others up', async () => {
        vi.spyOn(RecordNameAccess, 'IsForbiddenWhileImpersonating').mockImplementation((e) => e.Name === 'MJ: Conversations');
        const spy = vi.spyOn(provider, 'GetEntityRecordNames');

        const results = await resolver.GetEntityRecordNames([
            { EntityName: 'MJ: Conversations', CompositeKey: key('ID', CLIENT_ID_VALUE) },
            { EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) },
        ], context);

        expect(results[0].Success).toBe(false);
        expect(results[0].Status).toContain('itself not found, could be an access issue');
        expect(results[1].Status).toBe('OK');
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0][0].map((i) => i.EntityName)).toEqual(['Clients']);
    });

    it('probes conversation visibility once for every key and looks up only the visible ones', async () => {
        const hidden = '55555555-5555-5555-5555-555555555555';
        const probe = vi.spyOn(provider, 'RunView').mockResolvedValue({ Success: true, Results: [{ ID: CLIENT_ID_VALUE }] } as unknown as RunViewResult);
        const spy = vi.spyOn(provider, 'GetEntityRecordNames');

        const results = await resolver.GetEntityRecordNames([
            { EntityName: 'MJ: Conversations', CompositeKey: key('ID', hidden) },
            { EntityName: 'MJ: Conversations', CompositeKey: key('ID', CLIENT_ID_VALUE) },
        ], context);

        expect(probe).toHaveBeenCalledTimes(1);
        expect(results.map((r) => r.Success)).toEqual([false, true]);
        expect(results[0].Status).toContain('itself not found, could be an access issue');
        expect(spy.mock.calls[0][0]).toHaveLength(1);
        expect(provider.Sent[0].Parameters).toEqual([CLIENT_ID_VALUE]);
    });

    it("answers every conversation item with 'Error' when the visibility probe fails, without a lookup", async () => {
        vi.spyOn(provider, 'RunView').mockResolvedValue({ Success: false, Results: [] } as unknown as RunViewResult);

        const [result] = await resolver.GetEntityRecordNames([{ EntityName: 'MJ: Conversations', CompositeKey: key('ID', CLIENT_ID_VALUE) }], context);

        expect(result).toMatchObject({ Success: false, Status: 'Error' });
        expect(provider.Sent).toHaveLength(0);
    });

    describe('a refused entity is thrown with extensions.code FORBIDDEN', () => {
        const deniedMessage = `User ${MANAGER.Email} does not have read permissions on Audit Entries`;

        async function refusal(run: Promise<unknown>): Promise<GraphQLError> {
            const err = await run.then(() => null, (e: Error) => e);
            if (!(err instanceof GraphQLError)) {
                throw new Error(`expected a GraphQLError, got ${String(err)}`);
            }
            return err;
        }

        it('refuses a single lookup of an entity no role of the user can read, keeping the message', async () => {
            const err = await refusal(resolver.GetEntityRecordName('Audit Entries', key('ID', CLIENT_ID_VALUE), context));

            expect(err).toBeInstanceOf(RecordNameForbiddenError);
            expect(err.extensions.code).toBe(RECORD_NAME_FORBIDDEN_CODE);
            expect(err.message).toBe(deniedMessage);
            expect(provider.Sent).toHaveLength(0);
        });

        it('refuses a batch holding that entity the same way, before any lookup', async () => {
            const err = await refusal(resolver.GetEntityRecordNames([
                { EntityName: 'Clients', CompositeKey: key('ID', CLIENT_ID_VALUE) },
                { EntityName: 'Audit Entries', CompositeKey: key('ID', CLIENT_ID_VALUE) },
            ], context));

            expect(err.extensions.code).toBe(RECORD_NAME_FORBIDDEN_CODE);
            expect(err.message).toBe(deniedMessage);
            expect(provider.Sent).toHaveLength(0);
        });

        it('refuses a system-only entity (an AuthorizationError from the read check) as FORBIDDEN', async () => {
            const err = await refusal(resolver.GetEntityRecordName('MJ: User Connected Account Tokens', key('ID', CLIENT_ID_VALUE), context));

            expect(err.extensions.code).toBe(RECORD_NAME_FORBIDDEN_CODE);
            expect(err.message).toBe("Access to 'MJ: User Connected Account Tokens' is restricted to System.");
        });

        it('does not mark an unknown entity or a missing user as FORBIDDEN', async () => {
            const unknown = await resolver.GetEntityRecordName('Secret Things', key('ID', CLIENT_ID_VALUE), context).then(() => null, (e: Error) => e);
            const anonymous = { ...context, userPayload: null } as unknown as AppContext;
            const noUser = await resolver.GetEntityRecordName('Clients', key('ID', CLIENT_ID_VALUE), anonymous).then(() => null, (e: Error) => e);

            expect(unknown).toBeInstanceOf(Error);
            expect(unknown).not.toBeInstanceOf(RecordNameForbiddenError);
            expect(noUser).toBeInstanceOf(Error);
            expect(noUser).not.toBeInstanceOf(RecordNameForbiddenError);
        });

        it('AssertCanRead maps exactly the two authorization refusals and passes other errors through', () => {
            const plain = new Error('Entity not found in metadata');

            expect(() => RecordNameAccess.AssertCanRead(() => { throw new EntityReadPermissionError('no read'); })).toThrow(RecordNameForbiddenError);
            expect(() => RecordNameAccess.AssertCanRead(() => { throw new AuthorizationError('impersonating'); })).toThrow(RecordNameForbiddenError);
            expect(() => RecordNameAccess.AssertCanRead(() => { throw plain; })).toThrow(plain);
            expect(() => RecordNameAccess.AssertCanRead(() => undefined)).not.toThrow();
        });
    });
});
