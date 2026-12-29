/**
 * @fileoverview The Apollo `formatError` hook: the last step every GraphQL error passes through
 * before it reaches a client.
 *
 * Entity saves and deletes already reach their callers without SQL (the data provider rewrites
 * those failures before any resolver sees them). Other resolvers can still throw an error that
 * came straight from a data provider, whose message carries the executed statement, its
 * parameters, and literal values. This hook removes that SQL from any error message, whatever
 * resolver threw it. It changes nothing else: the error's extensions and path are kept, and a
 * message that carries no provider SQL is returned as it was.
 */
import type { GraphQLFormattedError } from 'graphql';
import { ContainsExecutedSQL, StripExecutedSQL, UnwrapSQLExecutionError } from '@memberjunction/core';

/**
 * Removes provider-appended SQL (`Query:` / `Parameters:` blocks and a save error's inline SQL)
 * from a GraphQL error's message, together with the provider's `Error executing SQL` wrapper.
 *
 * @param formatted - The error as Apollo is about to send it.
 * @returns The same error object when its message carries no provider SQL; otherwise a copy with
 *   the SQL removed.
 */
export function StripSQLFromGraphQLError(formatted: GraphQLFormattedError): GraphQLFormattedError {
    if (!ContainsExecutedSQL(formatted.message)) {
        return formatted;
    }
    return { ...formatted, message: UnwrapSQLExecutionError(StripExecutedSQL(formatted.message)) };
}
