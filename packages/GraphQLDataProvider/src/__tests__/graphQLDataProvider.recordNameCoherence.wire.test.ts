/**
 * Coherence of the GraphQLDataProvider record-name cache (plan D-15): names go stale when their
 * entity, or any entity their record-name template reads, is saved, deleted or remotely
 * invalidated; a lookup started before a change never stores its answer after it; a stale name
 * survives a failed refresh and is dropped on a denial; a denied entity in a batch fails only its
 * own lookups. Driven against the REAL provider over the fake GraphQL wire.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { BaseEntity, BaseEntityEvent, CompositeKey, EntityInfo, IMetadataProvider, KeyValuePair } from '@memberjunction/core';
import { MJEventType, MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { FakeGraphQLResponseError, GraphQLWire } from './support/graphQLWire';
import { BuildTestConfig, ResetGraphQLProviderSingleton, WireTestGraphQLProvider } from './support/wireTestHarness';
import { GraphQLDataProvider } from '../graphQLDataProvider';

const ENTITIES_ID = 'B0000000-0000-4000-8000-000000000001';
const ENTITY_FIELDS_ID = 'B0000000-0000-4000-8000-000000000002';
const ROLES_ID = 'B0000000-0000-4000-8000-000000000003';
const EFP_ID = 'B0000000-0000-4000-8000-000000000004';
const ACCOUNTS_ID = 'B0000000-0000-4000-8000-000000000005';

const EFP = 'MJ: Entity Field Permissions';
const ACCOUNTS = 'Accounts';

interface FieldSpec {
    Name: string;
    IsNameField?: boolean;
    IsVirtual?: boolean;
    RelatedEntityID?: string;
    RelatedEntityNameFieldMap?: string;
}

function buildEntity(id: string, name: string, fields: FieldSpec[], template: string | null = null): EntityInfo {
    const table = name.replace(/[^A-Za-z0-9]/g, '');
    return new EntityInfo({
        ID: id,
        Name: name,
        SchemaName: '__mj',
        BaseTable: table,
        BaseView: `vw${table}`,
        Status: 'Active',
        BaseViewGenerated: true,
        RecordNameTemplate: template,
        Fields: [{ Name: 'ID' }, ...fields].map((f: FieldSpec, i) => ({
            ID: `${id}-f-${i}`,
            EntityID: id,
            Entity: name,
            Name: f.Name,
            CodeName: f.Name,
            Type: f.Name.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
            Sequence: i + 1,
            IsPrimaryKey: f.Name === 'ID',
            IsNameField: f.IsNameField ?? false,
            IsVirtual: f.IsVirtual ?? false,
            RelatedEntityID: f.RelatedEntityID ?? null,
            RelatedEntityNameFieldMap: f.RelatedEntityNameFieldMap ?? null,
        })),
    });
}

/** The D-19 `MJ: Entity Field Permissions` adopter: a column path, a virtual target column, and a plain FK. */
function buildTemplateGraph(): EntityInfo[] {
    return [
        buildEntity(ENTITIES_ID, 'MJ: Entities', [{ Name: 'Name', IsNameField: true }]),
        buildEntity(ENTITY_FIELDS_ID, 'MJ: Entity Fields', [
            { Name: 'Name', IsNameField: true },
            { Name: 'EntityID', RelatedEntityID: ENTITIES_ID, RelatedEntityNameFieldMap: 'Entity' },
            { Name: 'Entity', IsVirtual: true },
        ]),
        buildEntity(ROLES_ID, 'MJ: Roles', [{ Name: 'Name', IsNameField: true }]),
        buildEntity(EFP_ID, EFP, [
            { Name: 'EntityFieldID', RelatedEntityID: ENTITY_FIELDS_ID },
            { Name: 'RoleID', RelatedEntityID: ROLES_ID },
        ], '{EntityFieldID.Entity}.{EntityFieldID.Name} · {RoleID}'),
        buildEntity(ACCOUNTS_ID, ACCOUNTS, [{ Name: 'Name', IsNameField: true }]),
    ];
}

/** The wire-test provider serving the template graph as its metadata, so template dependents resolve. */
class TemplateGraphProvider extends WireTestGraphQLProvider {
    private fixtures: EntityInfo[] = [];

    public UseFixtures(entities: EntityInfo[]): void {
        this.fixtures = entities;
        for (const entity of entities) {
            this.RegisterTestEntity(entity);
            entity.SetOwningProvider(this);
        }
    }

    public override get Entities(): EntityInfo[] {
        return this.fixtures;
    }

    public override EntityByID(entityID: string): EntityInfo | undefined {
        return this.fixtures.find(e => UUIDsEqual(e.ID, entityID));
    }

    public Info(name: string): EntityInfo {
        const info = this.EntityByName(name);
        if (!info) {
            throw new Error(`fixture entity ${name} is not registered`);
        }
        return info;
    }
}

/** A record of any fixture entity, used only to raise its save/delete events. */
class FixtureRecord extends BaseEntity {}

function keyFor(id: string): CompositeKey {
    return new CompositeKey([new KeyValuePair('ID', id)]);
}

function nameResponse(name: string) {
    return { GetEntityRecordName: { Success: true, Status: 'OK', RecordName: name } };
}

function batchAnswer(entityName: string, id: string, name: string) {
    return { EntityName: entityName, CompositeKey: { KeyValuePairs: [{ FieldName: 'ID', Value: id }] }, Success: true, Status: 'OK', RecordName: name };
}

function forbidden(entityName: string): FakeGraphQLResponseError {
    return new FakeGraphQLResponseError(`User test.user@example.com does not have read permissions on ${entityName}`, 'FORBIDDEN');
}

/** A wire response the test settles by hand, so it can act while the lookup is on the wire. */
function heldResponse(): { Respond: (name: string) => void } {
    let respond: (value: unknown) => void = () => undefined;
    const pending = new Promise<unknown>((resolve) => {
        respond = resolve;
    });
    GraphQLWire.EnqueueResponder(() => pending);
    return { Respond: (name: string) => respond(nameResponse(name)) };
}

/** Waits until `count` requests have reached the wire (the coalescer drains over several microtask hops). */
async function requestsSent(count: number): Promise<void> {
    for (let i = 0; i < 50 && GraphQLWire.Requests.length < count; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(GraphQLWire.Requests).toHaveLength(count);
}

describe('GraphQLDataProvider record-name cache coherence', () => {
    let provider: TemplateGraphProvider;

    function raise(event: BaseEntityEvent): void {
        MJGlobal.Instance.RaiseEvent({ event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args: event, component: null });
    }

    function raiseSave(entityName: string, owner: IMetadataProvider = provider): void {
        raise({ type: 'save', baseEntity: new FixtureRecord(provider.Info(entityName), owner === provider ? provider : null), payload: null, provider: owner });
    }

    function raiseRemoteInvalidate(entityName: string, publisher: IMetadataProvider = provider): void {
        raise({ type: 'remote-invalidate', entityName, baseEntity: null, provider: publisher, payload: { action: 'save' } });
    }

    async function cachedPermissionName(name: string): Promise<void> {
        GraphQLWire.EnqueueResponse(nameResponse(name));
        expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe(name);
    }

    beforeEach(() => {
        GraphQLWire.Reset();
        GraphQLDataProvider.CoalesceEntityRecordNames = true;
        GraphQLDataProvider.CacheEntityRecordNames = true;
        ResetGraphQLProviderSingleton();
        provider = new TemplateGraphProvider();
        provider.InitForWire(BuildTestConfig(), 'test-session-1');
        provider.UseFixtures(buildTemplateGraph());
    });

    afterEach(() => {
        provider.DisposeWebSocketResources();
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        GraphQLDataProvider.CoalesceEntityRecordNames = true;
        GraphQLDataProvider.CacheEntityRecordNames = true;
        ResetGraphQLProviderSingleton();
    });

    describe('invalidation edges', () => {
        it('a saved source entity makes a dependent entity\'s names stale, so the next read fetches again', async () => {
            await cachedPermissionName('Users.Email · Admin');

            raiseSave('MJ: Roles');

            // The stale name still shows synchronously while the refresh is pending.
            expect(provider.GetCachedRecordNameOnlyIfCached(EFP, keyFor('p1'))).toBe('Users.Email · Admin');
            GraphQLWire.EnqueueResponse(nameResponse('Users.Email · Administrator'));
            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Administrator');
            expect(GraphQLWire.Requests).toHaveLength(2);
        });

        it('renaming an MJ: Entities row makes MJ: Entity Field Permissions names stale (virtual-column provenance edge)', async () => {
            await cachedPermissionName('Users.Email · Admin');

            raiseSave('MJ: Entities');

            GraphQLWire.EnqueueResponse(nameResponse('People.Email · Admin'));
            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('People.Email · Admin');
        });

        it('a remote-invalidate replayed from another instance (cache catch-up) makes dependent names stale', async () => {
            await cachedPermissionName('Users.Email · Admin');
            GraphQLWire.EnqueueResponse({
                GetCacheInvalidationsSince: {
                    RequiresFullRefresh: false,
                    CurrentSequence: 2,
                    ServerProcessID: 'srv-1',
                    Events: [{ EntityName: 'MJ: Roles', PrimaryKeyValues: '[{"FieldName":"ID","Value":"r1"}]', Action: 'save', SourceServerID: 'srv-2', Timestamp: '2026-12-21T00:00:00.000Z', OriginSessionID: 'other-session', Sequence: 2 }],
                },
            });

            expect(await provider.CatchUpCacheInvalidations(1)).toBe(true);

            GraphQLWire.EnqueueResponse(nameResponse('Users.Email · Administrator'));
            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Administrator');
        });

        it('a change to an entity no template reads leaves other entities\' names current', async () => {
            await cachedPermissionName('Users.Email · Admin');

            raiseSave(ACCOUNTS);

            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Admin');
            expect(GraphQLWire.Requests).toHaveLength(1);
        });

        it('ignores events raised for another provider (another server\'s records)', async () => {
            await cachedPermissionName('Users.Email · Admin');
            const otherServer = new WireTestGraphQLProvider(true);

            raiseRemoteInvalidate('MJ: Roles', otherServer);
            raiseSave('MJ: Roles', otherServer);

            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Admin');
            expect(GraphQLWire.Requests).toHaveLength(1);
        });

        it('a remote-invalidate published by this provider makes the entity\'s own names stale', async () => {
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));

            raiseRemoteInvalidate(ACCOUNTS);

            GraphQLWire.EnqueueResponse(nameResponse('Acme Corp'));
            expect(await provider.GetCachedRecordName(ACCOUNTS, keyFor('a1'), true)).toBe('Acme Corp');
        });
    });

    describe('lookups in flight', () => {
        it('does not store an answer read before an invalidation, on a first fetch with no entry', async () => {
            const held = heldResponse();
            const lookup = provider.GetEntityRecordName(EFP, keyFor('p1'));
            await requestsSent(1);

            raiseSave('MJ: Roles');
            held.Respond('Users.Email · Admin');

            // Its own caller still gets the answer, but it is not kept.
            expect(await lookup).toBe('Users.Email · Admin');
            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(false);
        });

        it('a caller arriving after the invalidation starts a new fetch, and the late pre-save answer never overwrites it', async () => {
            const preSave = heldResponse();
            const early = provider.GetEntityRecordName(EFP, keyFor('p1'));
            await requestsSent(1);

            raiseSave('MJ: Roles');
            GraphQLWire.EnqueueResponse(nameResponse('Users.Email · Administrator'));
            const late = await provider.GetEntityRecordName(EFP, keyFor('p1'));
            preSave.Respond('Users.Email · Admin');

            expect(late).toBe('Users.Email · Administrator');
            expect(await early).toBe('Users.Email · Admin');
            expect(GraphQLWire.Requests).toHaveLength(2);
            expect(provider.GetCachedRecordNameOnlyIfCached(EFP, keyFor('p1'))).toBe('Users.Email · Administrator');
        });

        it('two callers separated by an await share one fetch', async () => {
            const held = heldResponse();
            const first = provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));
            await requestsSent(1);
            const second = provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));
            held.Respond('Acme');

            expect(await first).toBe('Acme');
            expect(await second).toBe('Acme');
            expect(GraphQLWire.Requests).toHaveLength(1);
        });

        it('a batch lookup joins a single lookup already on the wire for the same record', async () => {
            const held = heldResponse();
            const single = provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));
            await requestsSent(1);
            const batch = provider.GetEntityRecordNames([{ EntityName: ACCOUNTS, CompositeKey: keyFor('a1') }]);
            held.Respond('Acme');

            expect(await single).toBe('Acme');
            expect((await batch).map(r => r.RecordName)).toEqual(['Acme']);
            expect(GraphQLWire.Requests).toHaveLength(1);
        });
    });

    describe('failures and denials', () => {
        it('a failed refresh returns and keeps the stale name, and the next read tries again', async () => {
            await cachedPermissionName('Users.Email · Admin');
            raiseSave('MJ: Roles');

            GraphQLWire.EnqueueError(new Error('Network request failed'));
            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Admin');
            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(true);

            GraphQLWire.EnqueueResponse(nameResponse('Users.Email · Administrator'));
            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Administrator');
        });

        it('a refresh the server marks as a failed lookup (Status Error) keeps the stale name', async () => {
            await cachedPermissionName('Users.Email · Admin');
            raiseSave('MJ: Roles');

            GraphQLWire.EnqueueResponse({ GetEntityRecordName: { Success: false, Status: 'Error', RecordName: null } });

            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Admin');
            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(true);
        });

        it('a refresh answering that the record has no name drops the stale name', async () => {
            await cachedPermissionName('Users.Email · Admin');
            raiseSave('MJ: Roles');

            GraphQLWire.EnqueueResponse({ GetEntityRecordName: { Success: false, Status: 'Name for record, or record ID=p1 itself not found, could be an access issue', RecordName: null } });

            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBeUndefined();
            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(false);
        });

        it('a FORBIDDEN refetch drops the stale name and rejects as a denial does', async () => {
            await cachedPermissionName('Users.Email · Admin');
            raiseSave('MJ: Roles');

            GraphQLWire.EnqueueError(forbidden(EFP));

            await expect(provider.GetEntityRecordName(EFP, keyFor('p1'))).rejects.toThrow('does not have read permissions');
            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(false);
        });

        it('a failure is never cached: the next lookup goes back over the wire', async () => {
            GraphQLWire.EnqueueError(new Error('Network request failed'));
            await expect(provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).rejects.toThrow();
            expect(provider.HasCachedRecordName(ACCOUNTS, keyFor('a1'))).toBe(false);

            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme');
            expect(GraphQLWire.Requests).toHaveLength(2);
        });

        it('a batch whose request fails answers Status Error for records with no stale name, and caches nothing', async () => {
            GraphQLWire.EnqueueError(new Error('Network request failed'));

            const [result] = await provider.GetEntityRecordNames([{ EntityName: ACCOUNTS, CompositeKey: keyFor('a1') }]);

            expect(result.Success).toBe(false);
            expect(result.Status).toBe('Error');
            expect(provider.HasCachedRecordName(ACCOUNTS, keyFor('a1'))).toBe(false);
        });

        it('a two-entity batch with one entity denied returns and keeps the other entity\'s names, dropping only the denied entity\'s', async () => {
            provider.SetCachedRecordName(ACCOUNTS, keyFor('a1'), 'Acme');
            provider.SetCachedRecordName(EFP, keyFor('p1'), 'Users.Email · Admin');
            // The server refuses the whole batch when one entity is denied, and each entity alone.
            const server = (_document: string, variables: Record<string, unknown> | null | undefined): unknown => {
                const sent = variables?.['info'] as Array<{ EntityName: string }>;
                if (sent.some(i => i.EntityName === EFP)) {
                    throw forbidden(EFP);
                }
                return { GetEntityRecordNames: [batchAnswer(ACCOUNTS, 'a1', 'Acme Corp')] };
            };
            GraphQLWire.EnqueueResponder(server);
            GraphQLWire.EnqueueResponder(server);
            GraphQLWire.EnqueueResponder(server);

            const results = await provider.GetEntityRecordNames([
                { EntityName: ACCOUNTS, CompositeKey: keyFor('a1') },
                { EntityName: EFP, CompositeKey: keyFor('p1') },
            ], undefined, true);

            expect(results.map(r => [r.Success, r.RecordName])).toEqual([[true, 'Acme Corp'], [false, undefined]]);
            expect(results[1].Status).toContain('does not have read permissions');
            expect(GraphQLWire.Requests).toHaveLength(3);
            expect(provider.GetCachedRecordNameOnlyIfCached(ACCOUNTS, keyFor('a1'))).toBe('Acme Corp');
            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(false);
        });

        it('a single-entity batch that is denied answers Success false for each item without asking again', async () => {
            GraphQLWire.EnqueueError(forbidden(EFP));

            const results = await provider.GetEntityRecordNames([
                { EntityName: EFP, CompositeKey: keyFor('p1') },
                { EntityName: EFP, CompositeKey: keyFor('p2') },
            ]);

            expect(results.map(r => r.Success)).toEqual([false, false]);
            expect(GraphQLWire.Requests).toHaveLength(1);
        });
    });

    describe('missed invalidations', () => {
        it('RequiresFullRefresh from a cache catch-up marks every name stale', async () => {
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));
            GraphQLWire.EnqueueResponse({
                GetCacheInvalidationsSince: { RequiresFullRefresh: true, CurrentSequence: 9, ServerProcessID: 'srv-1', Events: [] },
            });

            expect(await provider.CatchUpCacheInvalidations(1)).toBe(false);

            GraphQLWire.EnqueueResponse(nameResponse('Acme Corp'));
            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme Corp');
        });

        it('a leader tab\'s full-refresh watermark marks every name stale in a follower tab', async () => {
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));
            const catchUp = vi.spyOn(provider, 'CatchUpCacheInvalidations').mockResolvedValue(false);

            provider['applyWatermarkSync'](9, 'srv-1', true);

            expect(catchUp).toHaveBeenCalledWith(9);
            GraphQLWire.EnqueueResponse(nameResponse('Acme Corp'));
            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme Corp');
        });

        it('a watermark without a full refresh leaves names current', async () => {
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));

            provider['applyWatermarkSync'](9, 'srv-1', false);

            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme');
            expect(GraphQLWire.Requests).toHaveLength(1);
        });

        it('a socket reconnect marks every name stale and is still announced', async () => {
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'));
            let announced = 0;
            const subscription = provider.SocketReconnected$.subscribe(() => announced++);

            provider['onSocketReconnected']();
            subscription.unsubscribe();

            expect(announced).toBe(1);
            GraphQLWire.EnqueueResponse(nameResponse('Acme Corp'));
            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme Corp');
        });
    });

    describe('switches and lifecycle', () => {
        it('with CacheEntityRecordNames off, every lookup goes to the server and nothing is kept', async () => {
            GraphQLDataProvider.CacheEntityRecordNames = false;
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            GraphQLWire.EnqueueResponse(nameResponse('Acme'));
            GraphQLWire.EnqueueResponse({ GetEntityRecordNames: [batchAnswer(ACCOUNTS, 'a1', 'Acme')] });

            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme');
            expect(await provider.GetEntityRecordName(ACCOUNTS, keyFor('a1'))).toBe('Acme');
            expect((await provider.GetEntityRecordNames([{ EntityName: ACCOUNTS, CompositeKey: keyFor('a1') }]))[0].RecordName).toBe('Acme');
            provider.SetCachedRecordName(ACCOUNTS, keyFor('a2'), 'Globex');

            expect(GraphQLWire.Requests).toHaveLength(3);
            expect(provider.HasCachedRecordName(ACCOUNTS, keyFor('a1'))).toBe(false);
            expect(provider.GetCachedRecordNameOnlyIfCached(ACCOUNTS, keyFor('a2'))).toBeUndefined();
            // Nothing was stored behind the switch either: turning it back on finds an empty cache.
            GraphQLDataProvider.CacheEntityRecordNames = true;
            expect(provider.HasCachedRecordName(ACCOUNTS, keyFor('a1'))).toBe(false);
            expect(provider.HasCachedRecordName(ACCOUNTS, keyFor('a2'))).toBe(false);
        });

        it('turning CacheEntityRecordNames off hides names cached while it was on', async () => {
            await cachedPermissionName('Users.Email · Admin');
            GraphQLDataProvider.CacheEntityRecordNames = false;
            GraphQLWire.EnqueueResponse(nameResponse('Users.Email · Editor'));

            expect(provider.HasCachedRecordName(EFP, keyFor('p1'))).toBe(false);
            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Editor');
            expect(GraphQLWire.Requests).toHaveLength(2);
        });

        it('with CacheEntityRecordNames off, a denied lookup still rejects', async () => {
            GraphQLDataProvider.CacheEntityRecordNames = false;
            GraphQLWire.EnqueueError(forbidden(EFP));

            await expect(provider.GetEntityRecordName(EFP, keyFor('p1'))).rejects.toThrow('does not have read permissions');
        });

        it('DisposeWebSocketResources releases the invalidation listener', async () => {
            await cachedPermissionName('Users.Email · Admin');

            provider.DisposeWebSocketResources();
            raiseSave('MJ: Roles');

            expect(await provider.GetEntityRecordName(EFP, keyFor('p1'))).toBe('Users.Email · Admin');
            expect(GraphQLWire.Requests).toHaveLength(1);
        });
    });
});
