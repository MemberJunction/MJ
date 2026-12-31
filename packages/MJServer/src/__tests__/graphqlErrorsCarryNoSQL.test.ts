/**
 * No GraphQL error response may carry the SQL a data provider ran. Entity saves and deletes are
 * rewritten before a resolver sees them, but any resolver can throw a provider error whose message
 * holds the executed statement, its parameters and literal values. The Apollo server's
 * `formatError` removes that SQL from every error, whichever resolver threw it.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { MarkClientSafeRefusal } from '@memberjunction/core';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

// buildApolloServer's own imports reach the whole server; keep them out — only the Apollo options matter here.
vi.mock('../config.js', () => ({ enableIntrospection: false }));
vi.mock('../auth/impersonationGuard.js', () => ({ CreateImpersonationApolloPlugin: () => ({}) }));

import buildApolloServer from '../apolloServer/index.js';
import { StripSQLFromGraphQLError } from '../apolloServer/formatError.js';

// Apollo loads graphql's CommonJS build; take the schema builder from the same copy (see errorResponsesCarryNoStack.test.ts).
const { buildSchema } = createRequire(import.meta.url)('graphql') as typeof import('graphql');

/** The message SQLServerDataProvider gives a failed statement. */
const PROVIDER_ERROR =
    "Error executing SQL\n    Error: Violation of UNIQUE KEY constraint 'UQ_User_Email'.\n" +
    "    Query: DECLARE @Email_9d8 NVARCHAR(100) = N'secret@example.com' EXEC [__mj].spUpdateUser @Email=@Email_9d8\n" +
    '    Parameters: None';

describe('GraphQL error responses carry no executed SQL', () => {
    type ApolloInstance = ReturnType<typeof buildApolloServer>;
    let apollo: ApolloInstance;

    beforeAll(async () => {
        apollo = buildApolloServer(
            {
                schema: buildSchema('type Query { providerFailure: String, inlineSaveFailure: String, plainFailure: String }'),
                rootValue: {
                    providerFailure: () => {
                        throw new Error(PROVIDER_ERROR);
                    },
                    inlineSaveFailure: () => {
                        throw new Error("SQL Error: Error creating new record, no rows returned from SQL: EXEC spCreateUser @Email=N'secret@example.com'");
                    },
                    plainFailure: () => {
                        throw new Error('Agent failed\nQuery: what were sales last week?');
                    },
                },
            },
            { httpServer: createServer(), serverCleanup: { dispose: async () => undefined } }
        );
        await apollo.start();
    });

    afterAll(async () => {
        await apollo?.stop();
    });

    async function firstErrorMessage(field: string): Promise<string> {
        const response = await apollo.executeOperation({ query: `{ ${field} }` });
        if (response.body.kind !== 'single') {
            throw new Error('expected a single result');
        }
        const errors = response.body.singleResult.errors ?? [];
        expect(errors).toHaveLength(1);
        return errors[0].message;
    }

    it.each(['providerFailure', 'inlineSaveFailure', 'plainFailure'])('redacts %s', async field => {
        expect(await firstErrorMessage(field)).toBe('The operation failed.');
    });
});

describe('StripSQLFromGraphQLError', () => {
    it('preserves the path and omits diagnostics in extensions', () => {
        const out = StripSQLFromGraphQLError({
            message: PROVIDER_ERROR,
            path: ['UpdateMJUser'],
            extensions: { code: 'SAVE_ENTITY_ERROR', exception: { stack: PROVIDER_ERROR } },
        });
        expect(out).toEqual({ message: 'The record could not be saved.', path: ['UpdateMJUser'], extensions: { code: 'SAVE_ENTITY_ERROR' } });
    });

    it.each(['GRAPHQL_PARSE_FAILED', 'GRAPHQL_VALIDATION_FAILED', 'BAD_USER_INPUT'])('preserves %s and locations', code => {
        const locations = [{ line: 1, column: 1 }];
        const result = StripSQLFromGraphQLError({ message: PROVIDER_ERROR, locations, extensions: { code, detail: PROVIDER_ERROR } });
        expect(result.extensions).toEqual({ code });
        expect(result.locations).toEqual(locations);
        expect(JSON.stringify(result)).not.toContain('secret@example.com');
    });

    it('keeps the operation limit code through Apollo validation wrapping', async () => {
        const server = buildApolloServer({ typeDefs: 'type Query { value: String }' },
            { httpServer: createServer(), serverCleanup: { dispose: async () => undefined } });
        await server.start();
        try {
            const query = '{ ' + Array.from({ length: 51 }, (_, index) => `v${index}: value`).join(' ') + ' }';
            const response = await server.executeOperation({ query });
            expect(response.body).toMatchObject({
                kind: 'single', singleResult: { errors: [{ extensions: { code: 'OPERATION_LIMIT_EXCEEDED' } }] },
            });
        } finally {
            await server.stop();
        }
    });

    it('takes a refusal only from the original marked exception', () => {
        const originalError = MarkClientSafeRefusal(new Error('Restricted field'));
        const wrapper = Object.assign(new Error(PROVIDER_ERROR), { originalError });
        expect(StripSQLFromGraphQLError({ message: PROVIDER_ERROR }, wrapper).message).toBe('Restricted field');
    });

    it.each(['CREATE_ENTITY_ERROR', 'SAVE_ENTITY_ERROR', 'DELETE_ENTITY_ERROR', 'CONCURRENT_MODIFICATION_CONFLICT'])(
        'retains only public write details for %s', code => {
            const original = MarkClientSafeRefusal(new Error(PROVIDER_ERROR));
            const extensions = {
                code, entityName: 'People', conflictingFields: ['Name'], messageIncludesValidationErrors: true,
                validationErrors: [{ Source: 'Name', Message: 'Required', Value: PROVIDER_ERROR }],
                constraintViolation: { Kind: 'unique', EntityName: 'People', FieldNames: ['Name'], RelatedEntityName: null },
                exception: PROVIDER_ERROR, stacktrace: [PROVIDER_ERROR], sql: PROVIDER_ERROR,
            };
            const result = StripSQLFromGraphQLError({ message: PROVIDER_ERROR, extensions }, original);
            expect(result.extensions).toEqual({
                code, entityName: 'People', conflictingFields: ['Name'], messageIncludesValidationErrors: true,
                validationErrors: [expect.objectContaining({ Source: 'Name', Message: 'Required' })],
                constraintViolation: extensions.constraintViolation,
            });
            expect(result.message).toMatch(/^Violation of UNIQUE KEY/);
            expect(JSON.stringify(result)).not.toMatch(/secret@example|EXEC |Parameters:/);
        }
    );

    it('retains an authentication code without echoing the token diagnostic', () => {
        const result = StripSQLFromGraphQLError({ message: PROVIDER_ERROR, extensions: { code: 'UNAUTHENTICATED' } });
        expect(result.extensions).toEqual({ code: 'UNAUTHENTICATED' });
        expect(result.message).toBe('Authentication required.');
    });
});
