import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls } from '../index.js';

describe('FindForbiddenFunctionCalls — PostgreSQL session mutators', () => {
    const dialect = new PostgreSQLDialect();

    it('flags set_config in caller-supplied SQL', () => {
        const hits = FindForbiddenFunctionCalls(
            "SELECT set_config('mj.user_id', '00000000-0000-0000-0000-000000000001', true)",
            dialect,
        );
        expect(hits.length).toBeGreaterThan(0);
    });

    it('flags schema-qualified pg_catalog.set_config in caller-supplied SQL', () => {
        const hits = FindForbiddenFunctionCalls(
            "SELECT pg_catalog.set_config('statement_timeout', '3s', false)",
            dialect,
        );
        expect(hits.length).toBeGreaterThan(0);
    });

    it('flags set_session_authorization in caller-supplied SQL', () => {
        const hits = FindForbiddenFunctionCalls(
            "SELECT set_session_authorization('postgres')",
            dialect,
        );
        expect(hits.length).toBeGreaterThan(0);
    });

    it('still permits read-only current_setting calls', () => {
        const hits = FindForbiddenFunctionCalls(
            "SELECT current_setting('statement_timeout')",
            dialect,
        );
        expect(hits).toEqual([]);
    });
});
