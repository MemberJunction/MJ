import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../');

describe('Meeting external access, waiting room & moderation RLS migration artifacts', () => {
    const sqlPath = resolve(REPO_ROOT, 'migrations/v6/V202612130500__v6.3.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS.sql');
    const pgSqlPath = resolve(REPO_ROOT, 'migrations-pg/v6/V202612130500__v6.3.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS.pg.sql');

    it('ships meeting filters classified for native enforcement', () => {
        const sql = readFileSync(sqlPath, 'utf8');
        const layers = [...sql.matchAll(/@EnforcementLayer_\w+\s*=\s*N'([^']+)'/g)].map((m) => m[1]);
        expect(layers).toHaveLength(9);
        expect(layers.every((layer) => layer === 'Native')).toBe(true);
        expect(sql).not.toContain('"IsUnverified":true');
        expect(sql).not.toContain('"Layer":"Application"');
        expect(sql).toContain('sp_rls_Meeting');
        expect(sql).toContain('sp_rls_MeetingParticipant');
        expect(sql).toContain('sp_rls_MeetingWaitingRoomEntry');
    });

    it('enforces Host-only Meeting updates, CanCreate=0 on Waiting Room Entries, and System-only FLS on secret hashes in SQL Server and PG', () => {
        const sql = readFileSync(sqlPath, 'utf8');
        const pgSql = readFileSync(pgSqlPath, 'utf8');

        // A-P1-1: Meetings - Updatable Rows is Host-only in both dialects
        const sqlUpdateFn = sql.match(/CREATE OR ALTER FUNCTION[^\n]*fn_rls_Meeting_update[\s\S]*?\nGO/)?.[0] ?? '';
        expect(sqlUpdateFn).toContain('@HostUserID');
        expect(sqlUpdateFn).not.toContain('[MeetingParticipant]');

        const pgUpdateFn = pgSql.match(/fn_rls_meeting_update_check[\s\S]*?\$mj_rls_fn\$;/)?.[0] ?? '';
        expect(pgUpdateFn).toContain('p_hostuserid');
        expect(pgUpdateFn).not.toContain('MeetingParticipant');

        // A-P0-2: Waiting Room Entries has CanCreate=0/FALSE for non-System roles and no 3rd MeetingParticipantID branch on INSERT
        expect(sql).toContain("SET ep.[CanCreate] = 0");
        expect(pgSql).toContain('SET "CanRead" = TRUE, "CanCreate" = FALSE');

        const sqlWrCreateBody = sql.match(/CREATE OR ALTER FUNCTION[^\n]*fn_rls_MeetingWaitingRoomEntry_create[^\n]*\n([\s\S]*?)\nGO/)?.[1] ?? '';
        expect(sqlWrCreateBody).toContain('@MeetingID');
        expect(sqlWrCreateBody).not.toContain('@MeetingParticipantID');
        const pgWrInsertPol = pgSql.match(/CREATE POLICY "pol_rls_meetingwaitingroomentry_insert"[\s\S]*?;\n/)?.[0] ?? '';
        expect(pgWrInsertPol).not.toContain('MeetingParticipantID');

        // A-P1-4: FLS enabled on MJ: Meetings & MJ: Meeting Waiting Room Entries restricting PasscodeHash & SessionNonceHash
        expect(sql).toContain('[EnableFieldLevelSecurity] = 1');
        expect(sql).toContain("N'PasscodeHash', N'SessionNonceHash'");
        expect(pgSql).toContain('"EnableFieldLevelSecurity" = TRUE');
        expect(pgSql).toContain("'PasscodeHash', 'SessionNonceHash'");
    });

    it('ships PostgreSQL counterpart with Native enforcement metadata, RLS policies, and exact SHA-256 provenance match', () => {
        const sql = readFileSync(sqlPath, 'utf8');
        const pgSql = readFileSync(pgSqlPath, 'utf8');
        const expectedSha = createHash('sha256').update(sql, 'utf8').digest('hex');

        const provenanceMatch = pgSql.match(
            /^-- @mj-pg-provenance: split-bake v1 source=V202612130500__v6\.3\.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS\.sql source-sha256=([a-f0-9]{64}) mode=(?:baked|needs-hand-rebaked)/m
        );
        expect(provenanceMatch).not.toBeNull();
        expect(provenanceMatch?.[1]).toBe(expectedSha);

        expect(pgSql.includes('"EnforcementLayer"')).toBe(true);
        expect(pgSql.includes('"EnforcementAnalysis"')).toBe(true);
        const nativeMatches = pgSql.match(/'Native'/g) ?? [];
        expect(nativeMatches.length).toBeGreaterThanOrEqual(9);
        expect(pgSql.includes('pol_rls_meeting_select')).toBe(true);
        expect(pgSql.includes('pol_rls_meetingparticipant_select')).toBe(true);
        expect(pgSql.includes('pol_rls_meetingwaitingroomentry_select')).toBe(true);
    });
});
