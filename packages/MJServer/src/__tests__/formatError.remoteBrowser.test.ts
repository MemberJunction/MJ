import { describe, expect, it } from 'vitest';
import { GraphQLError } from 'graphql';
import { StripSQLFromGraphQLError } from '../apolloServer/formatError.js';
import { REMOTE_BROWSER_REFUSED, RemoteBrowserRefusedError } from '../agentSessions/conversationBrowsers.js';

describe('StripSQLFromGraphQLError client-safe codes and protocol messages', () => {
    it('preserves REMOTE_BROWSER_REFUSED code and client-safe message so Explorer stops polling', () => {
        const original = new RemoteBrowserRefusedError('Remote browser viewing is disabled on this server.');
        const formatted = StripSQLFromGraphQLError(
            {
                message: original.message,
                extensions: { code: REMOTE_BROWSER_REFUSED },
            },
            original
        );
        expect(formatted.extensions?.code).toBe(REMOTE_BROWSER_REFUSED);
        expect(formatted.message).toBe('Remote browser viewing is disabled on this server.');
    });

    it('preserves GraphQL Unknown argument validation messages for older-server client retries', () => {
        const message = 'Unknown argument "AfterKey" on field "Query.RunViewByName".';
        const formatted = StripSQLFromGraphQLError(
            {
                message,
                extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
            },
            new GraphQLError(message, { extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } })
        );
        expect(formatted.extensions?.code).toBe('GRAPHQL_VALIDATION_FAILED');
        expect(formatted.message).toBe(message);
    });
});
