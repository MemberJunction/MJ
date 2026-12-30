import 'reflect-metadata';
import { buildSchema, GraphQLError, parse } from 'graphql';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity, EntityInfo, EntityPermissionType, EntityUserPermissionInfo, LogStatus, MarkClientSafeRefusal, Metadata,
    RegisterLogSink, ResolvePublicOperationError, RunView, UserInfo, UserRoleInfo, WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJActionFilterEntityServer, MJAPIKeyEntityServer, MJAPIKeyScopeEntityServer, MJArtifactTypeEntityServer,
    MJAuthenticationProviderEntityServer, MJEntityActionParamEntityServer, MJMCPServerEntityServer,
    MJScheduledJobEntityServer, MJTemplateContentEntityServer,
} from '@memberjunction/core-entities-server';
import { EncryptionKeyUnavailableError, ReportEncryptionKeyUnavailable } from '@memberjunction/encryption';
import { UUIDsEqual } from '@memberjunction/global';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { PrepareSubscriptionOperation } from '../SubscriptionOperation.js';
import { StripSQLFromGraphQLError } from '../apolloServer/formatError.js';
import { AssertReadBatchSize, ClientSafeViewFailure } from '../generic/viewQueryFailure.js';
import { CreateTenantPreRunViewHook, CreateTenantPreSaveHook } from '../multiTenancy/index.js';
import { IntegrationWritePolicy } from '../resolvers/IntegrationWritePolicy.js';
import { RSUResolver } from '../resolvers/RSUResolver.js';
import { RunTestResolver } from '../resolvers/RunTestResolver.js';
import { TransactionResolver } from '../resolvers/TransactionGroupResolver.js';
import { VectorizeEntityResolver } from '../resolvers/VectorizeEntityResolver.js';
import type { AppContext } from '../types.js';
import type { MultiTenancyConfig } from '../config.js';

vi.mock('../config.js', () => ({ configInfo: { multiTenancy: { enabled: false } } }));
vi.mock('@memberjunction/schema-engine', () => ({ RuntimeSchemaManager: {} }));
vi.mock('@memberjunction/testing-engine', () => ({ TestEngine: {} }));
vi.mock('@memberjunction/ai-vector-sync', () => ({ EntityVectorSyncer: vi.fn() }));
// The server entity registry also imports engines unrelated to these write checks.
vi.mock('@memberjunction/ai-prompts', () => ({}));
vi.mock('@memberjunction/aiengine', () => ({}));
vi.mock('@memberjunction/integration-engine', () => ({}));
vi.mock('@memberjunction/scheduling-engine', () => ({}));

// The test transformer omits reflected argument types. Keep resolver methods intact.
vi.mock('type-graphql', async original => {
    const decorator = () => () => undefined;
    return {
        ...await original<typeof import('type-graphql')>(),
        Field: decorator, Arg: decorator, ObjectType: decorator, Mutation: decorator,
        Query: decorator, Resolver: decorator, PubSub: decorator, Ctx: decorator,
    };
});

afterEach(() => vi.restoreAllMocks());

const callerID = 'aaaaaaaa-0000-4000-8000-000000000001';
const ownerID = 'bbbbbbbb-0000-4000-8000-000000000002';
const recordID = 'cccccccc-0000-4000-8000-000000000003';
const typeID = 'dddddddd-0000-4000-8000-000000000004';

function principal(role = 'UI') {
    return new UserInfo(null, {
        ID: role === 'Owner' ? ownerID : callerID, Type: role === 'Owner' ? 'Owner' : 'User',
        IsActive: true, UserRoles: [new UserRoleInfo({ RoleID: typeID, Role: role })],
    });
}

function context(user = principal()): AppContext {
    return {
        dataSource: null, dataSources: [], providers: [],
        userPayload: { userRecord: user, email: 'user@example.test', sessionId: 'local' },
    };
}

describe('Subscription transport', () => {
    const Schema = buildSchema(`
        type Query { status: String }
        type Mutation { save: Boolean }
        type Subscription { event: Event }
        type Event { child: Event name: String }
    `);
    const prepare = (Query: string) => PrepareSubscriptionOperation({ Schema, Query, UserPayload: context().userPayload });

    it.each([
        ['query { status }', 'BAD_USER_INPUT'],
        ['mutation { save }', 'BAD_USER_INPUT'],
        ['subscription {', 'GRAPHQL_PARSE_FAILED'],
        ['subscription A { event { name } } subscription B { event { name } }', 'BAD_USER_INPUT'],
    ])('refuses %s', async (document, code) => {
        expect(await prepare(document)).toMatchObject([{ extensions: { code } }]);
    });

    it('validates the selected fields', async () => {
        expect(await prepare('subscription { event { missing } }')).toMatchObject([{ message: expect.stringContaining('missing') }]);
    });

    it.each([15, 16])('enforces the depth boundary at %i levels', async depth => {
        const query = 'subscription { event { ' + 'child { '.repeat(depth - 2) + 'name' + ' }'.repeat(depth);
        const result = await prepare(query);
        if (depth === 15) expect(result).toHaveProperty('document', parse(query));
        else expect(result).toMatchObject([{ message: expect.stringContaining('depth of 15') }]);
    });

    it.each([50, 51])('enforces the alias boundary at %i fields', async count => {
        const fields = Array.from({ length: count }, (_, i) => `field${i}: name`).join(' ');
        const result = await prepare(`subscription { event { ${fields} } }`);
        if (count === 50) expect(result).toHaveProperty('schema', Schema);
        else expect(result).toMatchObject([{ message: expect.stringContaining('alias count of 50') }]);
    });
});

describe('Request context', () => {
    it('requires both identity and an explicit writable provider before starting a group', async () => {
        const resolver = new TransactionResolver();
        const request = context();
        const provider = new PostgreSQLDataProvider();
        const fallback = vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(provider);
        const create = vi.spyOn(provider, 'CreateTransactionGroup');
        request.providers = [{ type: 'Read-Write', provider }];
        request.userPayload.userRecord = null;
        await expect(resolver.ExecuteTransactionGroup({ Items: [] }, request)).rejects.toThrow(/authenticated user/);
        request.userPayload.userRecord = principal();
        request.providers = [{ type: 'Read-Only', provider }];
        await expect(resolver.ExecuteTransactionGroup({ Items: [] }, request)).rejects.toThrow(/read-write/);
        await expect(resolver.ExecuteTransactionGroup({ Items: [] }, context())).rejects.toThrow(/read-write/);
        expect(create).not.toHaveBeenCalled();
        expect(fallback).not.toHaveBeenCalled();
    });

    it.each(['UI', 'Owner'])('requires tenant context on reads and writes by %s', role => {
        const config: MultiTenancyConfig = {
            enabled: true, contextSource: 'header', tenantHeader: 'x-tenant-id', scopingStrategy: 'denylist',
            scopedEntities: [], autoExcludeCoreEntities: true, defaultTenantColumn: 'TenantID',
            entityColumnMappings: {}, adminRoles: ['Owner'], writeProtection: 'strict',
        };
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
        const user = principal(role);
        expect(() => CreateTenantPreRunViewHook(config)({ EntityName: 'Records' }, user)).toThrow(/tenant context/);
        expect(CreateTenantPreSaveHook(config)(record(MJArtifactTypeEntityServer.prototype, user), user)).toContain('tenant context');
    });
});

describe('Administrative operations', () => {
    it('requires administrative access to logs and vector processing', async () => {
        expect(() => new RSUResolver().RuntimeSchemaUpdateLogTail(1, context())).toThrow('Administrative access required');
        await expect(new VectorizeEntityResolver().VectorizeEntity(recordID, typeID, 1, context()))
            .resolves.toMatchObject({ Success: false, ErrorMessage: 'Administrative access required.' });
    });

    it.each([true, false])('guards execution and status with background mode %s', async background => {
        const resolver = new RunTestResolver();
        const refusal = 'Administrative access required';
        await expect(resolver.RunTest(recordID, true, undefined, undefined, undefined, background, undefined, context()))
            .rejects.toThrow(refusal);
        await expect(resolver.RunTestSuite(recordID, true, undefined, false, undefined, undefined, undefined,
            undefined, undefined, background, undefined, context())).rejects.toThrow(refusal);
        await expect(resolver.IsTestRunning(recordID, context())).rejects.toThrow(refusal);
    });

    it.each([0, -1, 1.5, 501])('refuses vector batch size %s for an Owner', async size => {
        await expect(new VectorizeEntityResolver().VectorizeEntity(recordID, typeID, size, context(principal('Owner'))))
            .resolves.toMatchObject({ Success: false, ErrorMessage: 'Invalid vector batch size.' });
    });

    it('permits a 52-item engine load and enforces the default batch boundary', () => {
        expect(() => AssertReadBatchSize(52)).not.toThrow();
        expect(() => AssertReadBatchSize(100)).not.toThrow();
        expect(() => AssertReadBatchSize(101)).toThrow('Resource limit exceeded.');
    });
});

// Supply the field state normally populated by metadata, retaining server overrides.
function record<T extends BaseEntity>(prototype: T, user: UserInfo, fields: Partial<T> = {}, provider: object = {}) {
    const entity: T = Object.create(prototype);
    const history = vi.fn();
    const state = {
        ID: recordID, IsSaved: false, ContextCurrentUser: user, ProviderToUse: provider,
        RegisterResultHistoryEntry: history, ...fields,
    };
    for (const [name, value] of Object.entries(state)) {
        Object.defineProperty(entity, name, { value, writable: true });
    }
    return entity;
}

describe('Entity write policy', () => {
    it.each([ownerID, null])('refuses a scheduled job owner change to %s before storage', async OwnerUserID => {
        const save = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const job = record(MJScheduledJobEntityServer.prototype, principal(), { IsSaved: true, OwnerUserID });
        Object.defineProperty(job, 'GetFieldByName', { value: (name: string) =>
            name === 'OwnerUserID' ? { OldValue: callerID } : undefined });
        expect(await job.Save()).toBe(false);
        expect(job.RegisterResultHistoryEntry).toHaveBeenCalledWith(expect.objectContaining({ Type: 'update', Success: false }));
        expect(save).not.toHaveBeenCalled();
    });

    it('sets the scheduled job owner before persistence', async () => {
        // Stop at persistence so the fixture does not publish a change notification.
        const save = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(false);
        const job = record(MJScheduledJobEntityServer.prototype, principal(), { OwnerUserID: null, TransactionGroup: null });
        await job.Save();
        expect(save).toHaveBeenCalledOnce();
        expect(UUIDsEqual(job.OwnerUserID, callerID)).toBe(true);
    });

    it.each([recordID, ownerID])('refuses a new key assigned to another account %s', async UserID => {
        const key = record(MJAPIKeyEntityServer.prototype, principal(), { UserID });
        expect((await key.ValidateAsync()).Success).toBe(false);
        expect(await key.Save({ ReplayOnly: true })).toBe(false);
    });

    it.each([callerID, ownerID])('uses persisted ownership on key updates for %s', async UserID => {
        const original = { Status: 'Active', Hash: 'stored', KeyPrefix: 'prefix', ExpiresAt: null } as const;
        const provider = { GetEntityObject: vi.fn(async () => ({ ...original, ID: recordID, UserID, Load: async () => true })) };
        const user = principal();
        const key = record(MJAPIKeyEntityServer.prototype, user, { ...original, IsSaved: true, UserID: callerID }, provider);
        Object.defineProperty(key, 'GetFieldByName', { value: (name: keyof typeof original) => ({ OldValue: original[name] }) });
        const validation = await key.ValidateAsync();
        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: API Keys', user);
        expect(validation.Success).toBe(UUIDsEqual(UserID, callerID));
    });

    it('refuses a scope change on another account before looking up the requested scope', async () => {
        const provider = { GetEntityObject: vi.fn(async () => ({ ID: recordID, UserID: ownerID, Load: async () => true })) };
        const user = principal();
        const rule = record(MJAPIKeyScopeEntityServer.prototype, user, { APIKeyID: recordID, ScopeID: typeID }, provider);
        expect((await rule.ValidateAsync()).Success).toBe(false);
        expect(provider.GetEntityObject).toHaveBeenCalledExactlyOnceWith('MJ: API Keys', user);
    });

    it.each(['full_access', 'entity:update', 'entity:delete'])('refuses delegation of %s on a personal key', async FullPath => {
        const provider = {
            GetEntityObject: vi.fn(async (name: string) => ({
                Load: async () => true,
                ...(name === 'MJ: API Keys' ? { ID: recordID, UserID: callerID } : { ID: typeID, FullPath, IsActive: true }),
            })),
            EntityByName: () => ({ CheckPermissions: () => true }),
        };
        const user = principal();
        const rule = record(MJAPIKeyScopeEntityServer.prototype, user, {
            APIKeyID: recordID, ScopeID: typeID, ResourcePattern: 'MJ: Users', PatternType: 'Include',
        }, provider);
        const validation = await rule.ValidateAsync();
        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: API Scopes', user);
        expect(validation.Success).toBe(false);
        expect(validation.Errors[0].Message).toContain('Not permitted');
    });

    it.each(['UI', 'Owner', 'Developer', 'Agent Administrator'])('checks template access for %s', async role => {
        vi.spyOn(BaseEntity.prototype, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        const template = record(MJTemplateContentEntityServer.prototype, principal(role), {}, {
            Roles: [{ ID: typeID.toUpperCase(), Name: role }],
        });
        expect(template.Validate().Success).toBe(role !== 'UI');
        if (role === 'UI') {
            expect(await template.Save()).toBe(false);
            expect(await template.Delete()).toBe(false);
        }
    });

    for (const entity of [MJArtifactTypeEntityServer, MJMCPServerEntityServer, MJEntityActionParamEntityServer,
        MJActionFilterEntityServer, MJAuthenticationProviderEntityServer]) {
        it(`reserves ${entity.name} writes for Owners`, async () => {
            const save = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
            const remove = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
            const prototype: BaseEntity = entity.prototype;
            const item = record(prototype, principal());
            expect(await item.Save()).toBe(false);
            const stored = record(prototype, principal('Developer'), { IsSaved: true });
            expect(await stored.Save({ ReplayOnly: true })).toBe(false);
            expect(await stored.Delete()).toBe(false);
            expect(save).not.toHaveBeenCalled();
            expect(remove).not.toHaveBeenCalled();
            expect(await record(prototype, principal('Owner')).Save()).toBe(true);
            expect(save).toHaveBeenCalledOnce();
        });
    }
});

describe('Public failure messages', () => {
    const detail = 'DatabaseDriver: SELECT value FROM PrivateRecords';
    const lookup = 'TEST_PRIVATE_LOOKUP';

    function publicResults(error: Error) {
        return {
            operation: ResolvePublicOperationError({ Operation: 'View', Error: error }),
            graph: StripSQLFromGraphQLError({
                message: detail, extensions: { detail, stacktrace: [lookup] },
            }, new GraphQLError(detail, { originalError: error })),
            view: ClientSafeViewFailure(error),
        };
    }

    it('replaces provider details across transports', () => {
        const result = publicResults(new Error(detail));
        expect(result.operation.Code).toBe('VIEW_EXECUTION_FAILED');
        expect(result.graph.extensions).toEqual({ code: 'OPERATION_FAILED' });
        expect(result.view.Success).toBe(false);
        expect(result.view.ErrorMessage).toBe(result.operation.Message);
        expect(JSON.stringify(result)).not.toMatch(/DatabaseDriver|SELECT|PrivateRecords|TEST_PRIVATE_LOOKUP/);
    });

    it('preserves caller-safe policy refusals', () => {
        const message = 'This field is restricted.';
        const result = publicResults(MarkClientSafeRefusal(new Error(message)));
        expect(result.operation).toEqual({ Code: 'FORBIDDEN', Message: message });
        expect(result.graph.message).toBe(message);
        expect(result.view.ErrorMessage).toBe(message);
    });

    it('keeps key lookup metadata out of public responses and diagnostic capture', () => {
        const error = new EncryptionKeyUnavailableError(recordID, 'Local key', 'Environment Variable', lookup);
        const message = 'Encryption key unavailable — contact administrator';
        const result = publicResults(error);
        expect(result.operation).toEqual({ Code: 'ENCRYPTION_KEY_UNAVAILABLE', Message: message });
        expect(result.graph).toMatchObject({ message, extensions: { code: 'ENCRYPTION_KEY_UNAVAILABLE' } });
        expect(result.view.ErrorMessage).toBe(message);
        expect(JSON.stringify(result)).not.toContain(lookup);

        const sink = vi.fn();
        // Keep the local operator log separate from the diagnostic sink.
        const operatorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
        const unregister = RegisterLogSink(sink);
        try {
            LogStatus('Diagnostic capture control');
            expect(sink).toHaveBeenCalledOnce();
            sink.mockClear();
            ReportEncryptionKeyUnavailable(error);
            expect(operatorLog).toHaveBeenCalled();
            expect(sink).not.toHaveBeenCalled();
        } finally {
            unregister();
        }
    });
});

function scheduleFixture() {
    const Provider = new PostgreSQLDataProvider();
    const User = principal();
    const info = new EntityInfo();
    const rights = Object.assign(new EntityUserPermissionInfo(), { CanRead: true, CanUpdate: true, CanDelete: true });
    vi.spyOn(info, 'GetUserPermisions').mockReturnValue(rights);
    vi.spyOn(Provider, 'EntityByName').mockReturnValue(info);
    const scope = vi.fn<(path: string, resource: string) => Promise<void>>().mockResolvedValue(undefined);
    const view = vi.spyOn(RunView.prototype, 'RunView');
    vi.spyOn(Provider, 'VerifyRecordRLS').mockResolvedValue(true);
    const policy = new IntegrationWritePolicy({ Provider, User }, scope);
    return { scope, view, policy };
}

function rows(...Results: object[]) {
    return { Success: true, Results, RowCount: Results.length, ExecutionTime: 0, ErrorMessage: '' };
}

describe('Integration schedules', () => {
    it.each([
        [EntityPermissionType.Update, 'entity:update'],
        [EntityPermissionType.Delete, 'entity:delete'],
    ] as const)('checks permission %s against scope %s before reading', async (permission, path) => {
        const { scope, view, policy } = scheduleFixture();
        scope.mockRejectedValue(new Error('Scope refused'));
        await expect(policy.LoadSchedule(recordID, permission)).rejects.toThrow('Scope refused');
        expect(scope).toHaveBeenCalledWith(path, 'MJ: Scheduled Jobs');
        await expect(policy.LoadConnection(recordID, permission)).rejects.toThrow('Scope refused');
        expect(scope).toHaveBeenCalledWith(path, 'MJ: Company Integrations');
        expect(view).not.toHaveBeenCalled();
    });

    it.each([
        ['IntegrationSyncScheduledJobDriver', true],
        ['IntegrationDiscoveryScheduledJobDriver', true],
        ['IntegrationScheduledJobDriver', false],
        ['OtherDriver', false],
    ] as const)('checks the registered schedule type for %s', async (DriverClass, allowed) => {
        const { policy, view } = scheduleFixture();
        const connectionID = 'eeeeeeee-0000-4000-8000-000000000005';
        const job = { ID: recordID, JobTypeID: typeID, Configuration: JSON.stringify({ CompanyIntegrationID: connectionID }) };
        view.mockResolvedValueOnce(rows(job))
            .mockResolvedValueOnce(rows({ ID: typeID.toUpperCase(), DriverClass }))
            .mockResolvedValueOnce(rows({ ID: connectionID }));
        const schedule = policy.LoadSchedule(recordID, EntityPermissionType.Update);
        if (allowed) expect((await schedule).Job).toBe(job);
        else await expect(schedule).rejects.toThrow('Invalid integration schedule');
    });
});
