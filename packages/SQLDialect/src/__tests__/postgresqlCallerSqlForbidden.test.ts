import { describe, it, expect } from 'vitest';
import { POSTGRESQL_GRAMMAR, PostgreSQLDialect } from '../postgresqlDialect.js';

describe('PostgreSQL caller SQL forbidden session-mutating functions', () => {
    const dialect = new PostgreSQLDialect();

    it('includes set_config in CallerSQLForbiddenFunctions', () => {
        expect(POSTGRESQL_GRAMMAR.CallerSQLForbiddenFunctions).toContain('set_config');
        expect(dialect.Grammar.CallerSQLForbiddenFunctions).toContain('set_config');
    });

    it('includes set_session_authorization in CallerSQLForbiddenFunctions', () => {
        expect(POSTGRESQL_GRAMMAR.CallerSQLForbiddenFunctions).toContain('set_session_authorization');
        expect(dialect.Grammar.CallerSQLForbiddenFunctions).toContain('set_session_authorization');
    });
});
