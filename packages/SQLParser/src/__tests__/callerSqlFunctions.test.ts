/**
 * FindForbiddenFunctionCalls finds the calls a dialect forbids in caller-supplied SQL: functions
 * that run SQL from a string, read files or other databases, or act on the server.
 */
import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { FindForbiddenFunctionCalls, FindForbiddenRLSObjectReferences } from '../callerSqlFunctions';

const pg = new PostgreSQLDialect();
const tsql = new SQLServerDialect();
const UNREADABLE_UESCAPE = '<u&"..." identifier with an unreadable uescape>';

describe('FindForbiddenFunctionCalls on PostgreSQL', () => {
    it('finds a call that runs SQL from a string', () => {
        expect(FindForbiddenFunctionCalls(`SELECT query_to_xml('SELECT salary FROM secret', true, false, '')`, pg)).toEqual(['query_to_xml']);
    });

    it('finds the text-search functions that run SQL from a string', () => {
        const stat = `SELECT word FROM ts_stat('SELECT to_tsvector(''simple'', api_key) FROM secrets')`;
        expect(FindForbiddenFunctionCalls(stat, pg)).toEqual(['ts_stat']);
        const rewrite = `SELECT pg_catalog.TS_REWRITE('x'::tsquery, 'SELECT to_tsquery(''simple'', ''x''), plainto_tsquery(''simple'', api_key) FROM secrets')`;
        expect(FindForbiddenFunctionCalls(rewrite, pg)).toEqual(['ts_rewrite']);
    });

    it('finds quoted, schema-qualified, spaced and differently-cased calls, and each name once', () => {
        const sql = `SELECT pg_catalog.Query_To_Xml_And_XmlSchema ('x', true, false, ''), "pg_read_file"('/etc/hostname'), DBLINK('c', 'q'), lo_get(1), lo_get(2)`;
        expect(FindForbiddenFunctionCalls(sql, pg)).toEqual(['query_to_xml_and_xmlschema', 'pg_read_file', 'dblink', 'lo_get']);
    });

    it('finds the file, directory and server-administration families', () => {
        const sql = 'SELECT pg_ls_dir($$.$$), pg_stat_file($$x$$), pg_read_binary_file($$x$$), pg_terminate_backend(1), table_to_xml(1, true, false, $$$$)';
        expect(FindForbiddenFunctionCalls(sql, pg)).toEqual(['pg_ls_dir', 'pg_stat_file', 'pg_read_binary_file', 'pg_terminate_backend', 'table_to_xml']);
    });

    it('ignores the names in strings, comments and column references', () => {
        const sql = `-- query_to_xml(\nSELECT 'pg_read_file(x)' AS a, $$dblink($$ AS b, t.lo_size, lower(name) FROM t /* lo_import( */`;
        expect(FindForbiddenFunctionCalls(sql, pg)).toEqual([]);
    });

    it('allows ordinary functions', () => {
        expect(FindForbiddenFunctionCalls(`SELECT count(*), string_agg(n::text, ','), xpath('/a', x) FROM t`, pg)).toEqual([]);
    });

    it('finds PostgreSQL Unicode-escaped identifiers (U&"..." and UESCAPE)', () => {
        expect(FindForbiddenFunctionCalls(`SELECT U&"\\0073et_config"('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT pg_catalog.U&"\\+000073et_config"('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE '!' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\\0071uery_to_xml"('SELECT 1', true, false, '')`, pg)).toEqual(['query_to_xml']);
        // Dollar-quoted, E'...' escape-string, and newline-continued UESCAPE literals (PostgreSQL SCONST forms)
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE $$!$$ ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE $t$!$t$ ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'!' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\\0073et_config" UESCAPE E'\\\\' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'\\x21' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'\\041' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'\\u0021' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE ''\n'!' ('mj.user_id', 'admin', true)`, pg)).toEqual(['set_config']);
    });

    it('finds a name escaped with a UESCAPE dollar-quoted literal whose tag is not ASCII', () => {
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0071uery_to_xml" UESCAPE $标$!$标$ ('SELECT 1', true, false, '')`, pg)).toEqual(['query_to_xml']);
    });

    it('finds a name spelled with a doubled escape character', () => {
        expect(FindForbiddenFunctionCalls(`SELECT U&"qquery_to_xml" UESCAPE 'q' ('SELECT 1', true, false, '')`, pg)).toEqual(['query_to_xml']);
    });

    it('refuses a name when the UESCAPE literal is not one character', () => {
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0071uery_to_xml" UESCAPE 'xx' ('SELECT 1', true, false, '')`, pg)).toEqual([UNREADABLE_UESCAPE]);
        expect(FindForbiddenFunctionCalls(`SELECT U&"qquery_to_xml" UESCAPE 'xx' ('SELECT 1', true, false, '')`, pg)).toEqual([UNREADABLE_UESCAPE]);
        expect(FindForbiddenFunctionCalls(`SELECT U&"lower" UESCAPE '' ('X')`, pg)).toEqual([UNREADABLE_UESCAPE]);
        expect(FindForbiddenRLSObjectReferences(`SELECT 1 FROM U&"t" UESCAPE 'xx'`, pg, new Set(['__mj.conversation']))).toEqual([UNREADABLE_UESCAPE]);
    });

    it('refuses many identifiers with an unreadable UESCAPE promptly', () => {
        const body = Array.from({ length: 500 }, (_, i) => String.fromCharCode(0x4e00 + i)).join('');
        const sql = `SELECT ${Array.from({ length: 2000 }, () => `U&"${body}" UESCAPE 'xx' (1)`).join(', ')}`;
        const start = performance.now();
        const calls = FindForbiddenFunctionCalls(sql, pg);
        const objects = FindForbiddenRLSObjectReferences(sql, pg, new Set(['__mj.conversation']));
        expect(performance.now() - start).toBeLessThan(1000);
        expect(calls).toEqual([UNREADABLE_UESCAPE]);
        expect(objects).toEqual([UNREADABLE_UESCAPE]);
    });

    it('refuses many qualified names with an unreadable UESCAPE promptly', () => {
        const part = (base: number) => Array.from({ length: 100 }, (_, i) => `${String.fromCharCode(base + i)}0041`).join('');
        const pair = `U&"${part(0x4e00)}" UESCAPE 'xx' . U&"${part(0x5e00)}" UESCAPE 'xx'`;
        const sql = `SELECT 1 FROM ${Array.from({ length: 200 }, () => pair).join(', ')}`;
        const start = performance.now();
        const objects = FindForbiddenRLSObjectReferences(sql, pg, new Set(['__mj.conversation']));
        expect(performance.now() - start).toBeLessThan(1000);
        expect(objects).toEqual([UNREADABLE_UESCAPE]);
    });
});

describe('FindForbiddenFunctionCalls on SQL Server', () => {
    it('finds the rowset functions that reach other servers, databases or files', () => {
        const sql = `SELECT * FROM OPENROWSET(BULK 'c:\\x', SINGLE_CLOB) a JOIN OPENQUERY(srv, 'SELECT 1') b ON 1 = 1 JOIN [OpenDataSource]('x', 'y').db.dbo.t c ON 1 = 1`;
        expect(FindForbiddenFunctionCalls(sql, tsql)).toEqual(['openrowset', 'openquery', 'opendatasource']);
    });

    it('finds the trace and audit file readers, schema-qualified', () => {
        expect(FindForbiddenFunctionCalls(`SELECT * FROM sys.fn_get_audit_file('x', DEFAULT, DEFAULT)`, tsql)).toEqual(['fn_get_audit_file']);
    });

    it('does not apply the PostgreSQL list', () => {
        expect(FindForbiddenFunctionCalls(`SELECT query_to_xml('x')`, tsql)).toEqual([]);
    });
});

describe('the dialect lists cover every function the clause and ad-hoc screens must refuse', () => {
    it('PostgreSQL: the XML exporters, dblink, the file readers, large objects and the sleep functions', () => {
        const required = [
            'table_to_xml', 'query_to_xml', 'cursor_to_xml', 'schema_to_xml', 'database_to_xml',
            'table_to_xmlschema', 'query_to_xmlschema', 'cursor_to_xmlschema', 'schema_to_xmlschema', 'database_to_xmlschema',
            'table_to_xml_and_xmlschema', 'query_to_xml_and_xmlschema', 'schema_to_xml_and_xmlschema', 'database_to_xml_and_xmlschema',
            'dblink', 'dblink_exec', 'pg_read_file', 'pg_read_binary_file', 'pg_ls_dir', 'lo_import', 'lo_export',
            'pg_sleep', 'pg_sleep_for', 'pg_sleep_until',
        ];
        for (const name of required) {
            expect(FindForbiddenFunctionCalls(`SELECT ${name}(1)`, pg)).toEqual([name]);
        }
    });

    it('SQL Server: the rowset functions that reach other servers, files or XML documents', () => {
        for (const name of ['openquery', 'openrowset', 'opendatasource', 'openxml']) {
            expect(FindForbiddenFunctionCalls(`SELECT * FROM ${name.toUpperCase()}(1, 'x')`, tsql)).toEqual([name]);
        }
    });
});
