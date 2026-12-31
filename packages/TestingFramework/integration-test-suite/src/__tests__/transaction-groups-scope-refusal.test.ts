import { describe, expect, it } from 'vitest';
import { AssertCreateRefusedByScope, type ScopeDecisionLog, type WireGraphQLResponse } from '../checks/transaction-groups.checks';

const refused: WireGraphQLResponse = { data: null, errors: [{ message: 'Access denied.', extensions: { code: 'FORBIDDEN' } }] };

function decision(rule: { level?: string; scopePath?: string; result?: string } = {}, log: Partial<ScopeDecisionLog> = {}): ScopeDecisionLog {
    return {
        AuthorizationResult: 'Denied',
        Operation: 'entity:create:MJ: Action Categories',
        ScopesEvaluated: JSON.stringify([{ level: 'application', scopePath: 'entity:create', isDeny: false, matched: true, result: 'Allowed', ...rule }]),
        ...log,
    };
}

describe('AssertCreateRefusedByScope', () => {
    it('accepts a FORBIDDEN answer logged as an entity:create denial the application allowed', () => {
        expect(() => AssertCreateRefusedByScope(refused, [decision()])).not.toThrow();
    });

    it('reports a bypass when the transaction succeeded', () => {
        const succeeded: WireGraphQLResponse = { data: { ExecuteTransactionGroup: { Success: true, ErrorMessages: [], ResultsJSON: [] } }, errors: refused.errors };
        expect(() => AssertCreateRefusedByScope(succeeded, [decision()])).toThrow('SCOPE BYPASS');
    });

    it.each<[string, WireGraphQLResponse]>([
        ['no error', { data: null }],
        ['another error code', { data: null, errors: [{ message: 'Access denied.', extensions: { code: 'OPERATION_FAILED' } }] }],
    ])('refuses an answer with %s', (_name, response) => {
        expect(() => AssertCreateRefusedByScope(response, [decision()])).toThrow('expected a FORBIDDEN refusal');
    });

    it.each<[string, ScopeDecisionLog[]]>([
        ['no logged decision', []],
        ['an allowed decision', [decision({}, { AuthorizationResult: 'Allowed' })]],
        ['a denial on another entity', [decision({}, { Operation: 'entity:create:MJ: Users' })]],
        ['a denial of another operation', [decision({}, { Operation: 'entity:update:MJ: Action Categories' })]],
        ['an application rule for another scope', [decision({ scopePath: 'view:run' })]],
        ['no application rule, only a key rule', [decision({ level: 'key' })]],
        ['a denial by the application', [decision({ result: 'NoMatch' })]],
        ['no evaluated rules', [decision({}, { ScopesEvaluated: null })]],
    ])('does not accept a refusal with %s as a scope refusal', (_name, decisions) => {
        expect(() => AssertCreateRefusedByScope(refused, decisions)).toThrow('not proven to come from the key\'s scopes');
    });
});
