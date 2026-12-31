import { buildSchema, parse } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import { PrepareSubscriptionOperation, RefuseWebSocketExecute, type SubscriptionOperationInput } from '../SubscriptionOperation.js';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, LogStatus: vi.fn() };
});

const schema = buildSchema(`
    type Query { status: String }
    type Mutation { save: Boolean }
    type Subscription { event(id: ID): Event }
    type Event { name: String }
`);
const user = { email: 'person@example.org', userRecord: { ID: 'user' }, sessionId: 'session' };
const input: SubscriptionOperationInput = {
    Schema: schema,
    Query: 'subscription { event { name } }',
    UserPayload: user,
};

describe('PrepareSubscriptionOperation', () => {
    it('requires an authenticated connection', async () => {
        for (const payload of [undefined, { ...user, userRecord: undefined }, { ...user, userRecord: { ID: ' ' } }]) {
            expect(await PrepareSubscriptionOperation({ ...input, UserPayload: payload }))
                .toMatchObject([{ extensions: { code: 'UNAUTHENTICATED' } }]);
        }
    });

    it('selects the named subscription and forwards the schema and variables', async () => {
        const query = 'query Check { status } subscription Listen($id: ID) { event(id: $id) { name } }';
        const variables = { id: 'record' };
        const result = await PrepareSubscriptionOperation({ ...input, Query: query, OperationName: 'Listen', Variables: variables });
        expect(result).toEqual({ schema, document: parse(query), operationName: 'Listen', variableValues: variables });
    });

    it('rejects malformed documents, non-subscription operations and limit violations', async () => {
        expect(await PrepareSubscriptionOperation({ ...input, Query: 'subscription {' }))
            .toMatchObject([{ extensions: { code: 'GRAPHQL_PARSE_FAILED' } }]);
        expect(await PrepareSubscriptionOperation({ ...input, Query: 'query { status }' }))
            .toMatchObject([{ extensions: { code: 'BAD_USER_INPUT' } }]);
        expect(await PrepareSubscriptionOperation({
            ...input,
            Query: 'subscription { event { a: name b: name } }',
            Limits: { MaxAliases: 1 },
        })).toMatchObject([{ extensions: { code: 'OPERATION_LIMIT_EXCEEDED' } }]);
    });

    it('RefuseWebSocketExecute rejects non-subscription execution as defense in depth', () => {
        expect(RefuseWebSocketExecute()).toEqual({
            errors: [expect.objectContaining({
                message: 'Only subscriptions are supported over WebSocket.',
                extensions: { code: 'BAD_USER_INPUT' },
            })],
        });
    });
});
