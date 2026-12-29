/**
 * An entity object holds its encrypted fields decrypted, and entity events leave the server without
 * a reader to mask them for. An entity with a field the API may not decrypt, its own or inherited,
 * therefore sends its key only: to a CloudEvents sink, in the status message pushed to a session,
 * and in the cache invalidation broadcast.
 */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@memberjunction/encryption', () => ({ EncryptionEngine: { Instance: {} } }));

import { BaseEntity, BaseEntityEvent, EntityInfo, IEntityDataProvider, IMetadataProvider, Metadata } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import type { Subscription } from 'rxjs';
import type { PubSubEngine } from 'type-graphql';
import { ConfigureRecordDataBroadcast, MayBroadcastRecordData } from '../generic/CacheInvalidationResolver.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { UserPayload } from '../types.js';

const SECRET = 'sk-plaintext';
const PARENT_ID = 'e-connections';

/** `Connections` with an encrypted `Secret`; `decryptInAPI` says whether the API may decrypt it. */
function connections(decryptInAPI: boolean): EntityInfo {
    const field = (seq: number, name: string, extra: Record<string, unknown> = {}) => ({
        ID: `f-${name}`, EntityID: PARENT_ID, Sequence: seq, Name: name, Entity: 'Connections', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ...extra,
    });
    return new EntityInfo({
        ID: PARENT_ID, Name: 'Connections', SchemaName: 'dbo', BaseTable: 'Connection', BaseView: 'vwConnections', Permissions: [],
        Fields: [
            field(1, 'ID', { IsPrimaryKey: true }),
            field(2, 'Secret', { Encrypt: true, EncryptionKeyID: 'key-1', AllowDecryptInAPI: decryptInAPI }),
        ],
    });
}

/** Extends `Connections` and holds only its own key. */
const child = new EntityInfo({
    ID: 'e-special', ParentID: PARENT_ID, Name: 'Special Connections', SchemaName: 'dbo', BaseTable: 'SpecialConnection', BaseView: 'vwSpecialConnections', Permissions: [],
    Fields: [{ ID: 'f-special-id', EntityID: 'e-special', Sequence: 1, Name: 'ID', Entity: 'Special Connections', Type: 'nvarchar', IsPrimaryKey: true }],
});

class ProbeResolver extends ResolverBase {
    public Messages: string[] = [];
    protected override PublishStatusUpdate(_pubSub: PubSubEngine, _sessionId: string, message: string | undefined): void {
        this.Messages.push(message ?? '');
    }
    public Listen(entity: BaseEntity): void {
        // One listener per entity is shared by the whole process, so drop an earlier test's
        const subscriptions = (this as unknown as { EventSubscriptions: Map<string, Subscription> }).EventSubscriptions;
        subscriptions.forEach((s) => s.unsubscribe());
        subscriptions.clear();
        this.ListenForEntityMessages(entity, {} as PubSubEngine, { sessionId: 's' } as UserPayload);
    }
}

const statics = ResolverBase as unknown as { _emit: unknown };
let previousEmit: unknown;
let previousProvider: IMetadataProvider;
let sink: Array<{ data: Record<string, unknown> }>;

beforeEach(() => {
    sink = [];
    previousEmit = statics._emit;
    statics._emit = async (event: { data: Record<string, unknown> }) => { sink.push(event); return {}; };
    previousProvider = Metadata.Provider;
});
afterEach(() => {
    statics._emit = previousEmit;
    Metadata.Provider = previousProvider;
    ConfigureRecordDataBroadcast([]);
});

/** Raises an entity event the way BaseEntity does and returns what reached the sink and the session. */
async function relayed(entityInfo: EntityInfo, type: 'save' | 'delete', payload: unknown) {
    const entity = new BaseEntityProbe(entityInfo, {} as IEntityDataProvider);
    entity.SetMany({ ID: 'row-1', Secret: SECRET }, true);
    const resolver = new ProbeResolver();
    resolver.Listen(entity);
    const args = Object.assign(new BaseEntityEvent(), { type, baseEntity: entity, payload });
    MJGlobal.Instance.RaiseEvent({ component: null, event: MJEventType.ComponentEvent, eventCode: BaseEntity.BaseEventCode, args });
    await vi.waitFor(() => expect(resolver.Messages).toHaveLength(1));
    return { Data: sink[0].data, Message: JSON.parse(resolver.Messages[0]) as Record<string, unknown> };
}
class BaseEntityProbe extends BaseEntity {}

describe('entity events and encrypted fields the API may not decrypt', () => {
    it.each(['save', 'delete'] as const)('a %s event carries the key, not the row', async (type) => {
        const { Data, Message } = await relayed(connections(false), type, { OldValues: { ID: 'row-1', Secret: SECRET } });

        expect(Data).toEqual({ PrimaryKey: [{ FieldName: 'ID', Value: 'row-1' }] });
        expect(Message).toMatchObject({ status: 'OK', type: 'EntityObjectStatusMessage', entityName: 'Connections' });
        expect(Message).not.toHaveProperty('message');
        expect(JSON.stringify([Data, Message])).not.toContain(SECRET);
    });

    it('an entity whose encrypted field the API may decrypt still sends its row and payload', async () => {
        const { Data, Message } = await relayed(connections(true), 'save', { Note: 'n' });

        expect(Data).toMatchObject({ ID: 'row-1', Secret: SECRET });
        expect(Message.message).toEqual({ Note: 'n' });
    });
});

describe('MayBroadcastRecordData and encrypted fields the API may not decrypt', () => {
    it.each([['*'], ['Connections']])("refuses the entity with '%s' in the allowlist", (allowed) => {
        ConfigureRecordDataBroadcast([allowed]);
        expect(MayBroadcastRecordData('Connections', connections(false))).toBe(false);
        expect(MayBroadcastRecordData('Connections', connections(true))).toBe(true);
    });

    it('refuses an entity that inherits the field, with or without its metadata', () => {
        const parent = connections(false);
        const provider: Partial<IMetadataProvider> = {
            Entities: [parent, child],
            EntityByID: (id: string) => (id === PARENT_ID ? parent : child),
            EntityByName: (name: string) => (name === child.Name ? child : parent),
        };
        Metadata.Provider = provider as IMetadataProvider;
        ConfigureRecordDataBroadcast(['*']);
        expect(MayBroadcastRecordData(child.Name, child)).toBe(false);
        expect(MayBroadcastRecordData(child.Name)).toBe(false);
    });
});
