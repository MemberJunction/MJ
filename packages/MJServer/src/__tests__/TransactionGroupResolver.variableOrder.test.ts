/**
 * ExecuteTransactionGroup must register the group's variables BEFORE any item is saved: a 'Use' variable sets
 * its field at Submit(), after Validate() has run, so an entity whose write rule depends on that field (the
 * anonymous realtime-session ownership guards on `MJ: Conversations` / `MJ: AI Agent Sessions`) has to be able
 * to see, during its own Save(), that a variable will set it. Backport of MJ #5997.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../config.js', () => ({ configInfo: { multiTenancy: { enabled: false, contextSource: 'header' } } }));
import { EntityInfo } from '@memberjunction/core';
import type { AppContext } from '../types.js';

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Arg: noopDecorator,
        Ctx: noopDecorator,
        Field: noopDecorator,
        InputType: noopDecorator,
        Int: Number,
        Mutation: noopDecorator,
        ObjectType: noopDecorator,
        registerEnumType: () => undefined,
    };
});

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        protected async CheckAPIKeyScopeAuthorization(): Promise<void> {}
        protected GetScopePathForOperation(): string {
            return 'entity:update';
        }
        protected async LoadRecordForWrite(): Promise<'loaded'> {
            return 'loaded';
        }
    },
}));

type FakeGroup = { Variables: unknown[]; AddVariable(v: unknown): void; Submit(): Promise<boolean> };
const group: FakeGroup = {
    Variables: [],
    AddVariable(v: unknown) {
        this.Variables.push(v);
    },
    Submit: async () => true,
};
/** Number of variables the group held when each item's Save() ran. */
const variablesSeenAtSave: number[] = [];

/** A new conversation (item 0) and a new message (item 1) whose ConversationID takes its key. */
const CONVERSATIONS = new EntityInfo({
    ID: 'entity-conversations', Name: 'MJ: Conversations',
    Fields: [{ ID: 'c-id', EntityID: 'entity-conversations', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', IsPrimaryKey: true }],
});
const DETAILS = new EntityInfo({
    ID: 'entity-details', Name: 'MJ: Conversation Details',
    Fields: [
        { ID: 'd-id', EntityID: 'entity-details', Name: 'ID', Sequence: 1, Type: 'uniqueidentifier', IsPrimaryKey: true },
        { ID: 'd-conv', EntityID: 'entity-details', Name: 'ConversationID', Sequence: 2, Type: 'uniqueidentifier', RelatedEntityID: 'entity-conversations', RelatedEntityFieldName: 'ID' },
    ],
});
const entityInfos = [CONVERSATIONS, DETAILS];
let nextEntity = 0;

vi.mock('../util.js', () => ({
    GetReadWriteProvider: () => ({
        CreateTransactionGroup: async () => group,
        GetEntityObject: async () => ({
            EntityInfo: entityInfos[nextEntity++],
            PrimaryKeys: [{ Name: 'ID' }],
            InnerLoad: async () => true,
            SetMany: () => undefined,
            GetDataObject: async () => ({}),
            Save: async () => {
                variablesSeenAtSave.push(group.Variables.length);
                return true;
            },
        }),
    }),
}));

import { TransactionResolver } from '../resolvers/TransactionGroupResolver.js';

describe('TransactionGroupResolver.ExecuteTransactionGroup — variable registration order', () => {
    it('registers every variable before the first item is saved', async () => {
        const resolver = new TransactionResolver();
        await resolver.ExecuteTransactionGroup(
            {
                Items: [
                    { EntityName: 'MJ: Conversations', EntityObjectJSON: '{}', OperationType: 'Create' },
                    { EntityName: 'MJ: Conversation Details', EntityObjectJSON: '{}', OperationType: 'Create' },
                ],
                Variables: [
                    { Name: 'v', ItemIndex: 0, FieldName: 'ID', Type: 'Define' },
                    { Name: 'v', ItemIndex: 1, FieldName: 'ConversationID', Type: 'Use' },
                ],
            } as never,
            { providers: [], userPayload: { userRecord: { ID: 'user-1' } } } as unknown as AppContext,
        );
        expect(variablesSeenAtSave).toEqual([2, 2]);
    });
});
