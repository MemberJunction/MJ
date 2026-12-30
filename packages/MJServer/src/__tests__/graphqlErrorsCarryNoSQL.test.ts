/**
 * No GraphQL error response may carry the SQL a data provider ran. Entity saves and deletes are
 * rewritten before a resolver sees them, but any resolver can throw a provider error whose message
 * holds the executed statement, its parameters and literal values. The Apollo server's
 * `formatError` removes that SQL from every error, whichever resolver threw it.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

// buildApolloServer's own imports reach the whole server; keep them out — only the Apollo options matter here.
vi.mock('../config.js', () => ({ enableIntrospection: false, configInfo: {} }));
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

    it('removes the executed statement, its parameters and the provider wrapper', async () => {
        const message = await firstErrorMessage('providerFailure');
        expect(message).toBe("Violation of UNIQUE KEY constraint 'UQ_User_Email'.");
        expect(message).not.toContain('secret@example.com');
    });

    it("removes the SQL a save error carries inline", async () => {
        const message = await firstErrorMessage('inlineSaveFailure');
        expect(message).toBe('SQL Error: Error creating new record, no rows returned from SQL:');
    });

    it('leaves a message that carries no provider SQL as it was', async () => {
        expect(await firstErrorMessage('plainFailure')).toBe('Agent failed\nQuery: what were sales last week?');
    });
});

describe('StripSQLFromGraphQLError', () => {
    it('keeps the extensions and path of the error it rewrites', () => {
        const out = StripSQLFromGraphQLError({ message: PROVIDER_ERROR, path: ['UpdateMJUser'], extensions: { code: 'SAVE_ENTITY_ERROR' } });
        expect(out).toEqual({ message: "Violation of UNIQUE KEY constraint 'UQ_User_Email'.", path: ['UpdateMJUser'], extensions: { code: 'SAVE_ENTITY_ERROR' } });
    });

    it('returns the same object when there is nothing to remove', () => {
        const formatted = { message: 'Not found' };
        expect(StripSQLFromGraphQLError(formatted)).toBe(formatted);
    });
});
