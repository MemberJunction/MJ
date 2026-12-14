/**
 * ExecuteTransactionGroup must register the group's variables BEFORE any item is saved: a 'Use' variable sets
 * its field at Submit(), after Validate() has run, so an entity whose write rule depends on that field (the
 * anonymous realtime-session ownership guards on `MJ: Conversations` / `MJ: AI Agent Sessions`) has to be able
 * to see, during its own Save(), that a variable will set it. Backport of MJ #5997.
 */
import { describe, it, expect, vi } from 'vitest';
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

vi.mock('../util.js', () => ({
    GetReadWriteProvider: () => ({
        CreateTransactionGroup: async () => group,
        GetEntityObject: async () => ({
            PrimaryKeys: [{ Name: 'ID' }],
            InnerLoad: async () => true,
            SetMany: () => undefined,
            GetDataObjectJSON: async () => '{}',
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
                    { EntityName: 'MJ: Conversations', EntityObjectJSON: '{"ID":"a"}', OperationType: 'Update' },
                    { EntityName: 'MJ: Conversations', EntityObjectJSON: '{"ID":"b"}', OperationType: 'Update' },
                ],
                Variables: [
                    { Name: 'v', ItemIndex: 0, FieldName: 'ExternalID', Type: 'Define' },
                    { Name: 'v', ItemIndex: 1, FieldName: 'ExternalID', Type: 'Use' },
                ],
            } as never,
            { providers: [], userPayload: { userRecord: { ID: 'user-1' } } } as unknown as AppContext,
        );
        expect(variablesSeenAtSave).toEqual([2, 2]);
    });
});
