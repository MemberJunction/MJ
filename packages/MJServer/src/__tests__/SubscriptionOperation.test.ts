import { buildSchema, GraphQLError, parse } from 'graphql';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrepareSubscriptionOperation, RefuseWebSocketExecute, type SubscriptionOperationInput } from '../SubscriptionOperation.js';
import { ValidateImpersonationWebSocketSubscribe } from '../auth/impersonationGuard.js';

vi.mock('../auth/impersonationGuard.js', () => ({ ValidateImpersonationWebSocketSubscribe: vi.fn() }));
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
    beforeEach(() => {
        vi.mocked(ValidateImpersonationWebSocketSubscribe).mockReset().mockResolvedValue(undefined);
    });

    it('requires an authenticated connection before checking impersonation', async () => {
        for (const payload of [undefined, { ...user, userRecord: null }, { ...user, userRecord: { ID: ' ' } },
            { ...user, isAnonymousGuestMeeting: true }]) {
            expect(await PrepareSubscriptionOperation({ ...input, UserPayload: payload }))
                .toMatchObject([{ extensions: { code: 'UNAUTHENTICATED' } }]);
        }
        expect(ValidateImpersonationWebSocketSubscribe).not.toHaveBeenCalled();
    });

    it('preserves impersonation refusals before parsing', async () => {
        const errors = [new GraphQLError('Expired session')];
        vi.mocked(ValidateImpersonationWebSocketSubscribe).mockResolvedValue(errors);
        expect(await PrepareSubscriptionOperation({ ...input, Query: '{' })).toBe(errors);
    });

    it('selects the named subscription and forwards the schema and variables', async () => {
        const query = 'query Read { status } subscription Listen($id: ID!) { event(id: $id) { name } }';
        const variables = { id: 'record' };
        const result = await PrepareSubscriptionOperation({ ...input, Query: query, OperationName: 'Listen', Variables: variables });
        expect(ValidateImpersonationWebSocketSubscribe).toHaveBeenCalledWith(user, query, 'Listen');
        expect(result).toEqual({ schema, document: parse(query), operationName: 'Listen', variableValues: variables });
    });

    it('accepts a named subscription with variables and a fragment alongside read and write operations', async () => {
        const query = `
            query Read { status }
            mutation Write { save }
            subscription Listen($id: ID!) { event(id: $id) { ...EventFields } }
            fragment EventFields on Event { name }
        `;
        const variables = { id: 'record' };
        const request = { ...input, Query: query, Variables: variables };
        expect(await PrepareSubscriptionOperation({ ...request, OperationName: 'Listen' })).toEqual({
            schema, document: parse(query), operationName: 'Listen', variableValues: variables,
        });
        for (const operationName of ['Read', 'Write']) {
            expect(await PrepareSubscriptionOperation({ ...request, OperationName: operationName })).toMatchObject([{
                message: 'Only subscriptions are supported over WebSocket.',
                extensions: { code: 'BAD_USER_INPUT' },
            }]);
        }
    });

    it('accepts an anonymous subscription', async () => {
        expect(await PrepareSubscriptionOperation(input)).toHaveProperty('schema', schema);
    });

    it.each([
        ['malformed syntax', 'subscription {', undefined],
        ['fragment only', 'fragment EventFields on Event { name }', undefined],
        ['missing name', 'subscription A { event { name } }', 'B'],
        ['ambiguous selection', 'subscription A { event { name } } subscription B { event { name } }', undefined],
        ['duplicate names', 'subscription A { event { name } } subscription A { event { name } }', 'A'],
        ['selected query', 'subscription A { event { name } } query Read { status }', 'Read'],
        ['query', 'query { status }', undefined],
        ['mutation', 'mutation { save }', undefined],
        ['unknown field', 'subscription { event { missing } }', undefined],
        ['multiple root fields', 'subscription { a: event { name } b: event { name } }', undefined],
    ])('refuses %s with GraphQL errors', async (_, query, operationName) => {
        const result = await PrepareSubscriptionOperation({ ...input, Query: query, OperationName: operationName });
        expect(result).toEqual(expect.arrayContaining([expect.any(GraphQLError)]));
    });

    it('applies both shared limits to subscriptions', async () => {
        const result = await PrepareSubscriptionOperation({
            ...input, Query: 'subscription { event { a: name b: name } }', Limits: { MaxDepth: 1, MaxAliases: 1 },
        });
        expect(result).toMatchObject([{ message: expect.stringContaining('depth') }, { message: expect.stringContaining('alias') }]);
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
