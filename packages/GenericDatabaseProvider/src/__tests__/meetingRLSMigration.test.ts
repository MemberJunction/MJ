import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../');

describe('Meeting external access, waiting room & moderation RLS migration artifacts', () => {
    it('ships meeting filters classified for native enforcement', () => {
        const sql = readFileSync(
            resolve(REPO_ROOT, 'migrations/v6/V202612130500__v6.3.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS.sql'),
            'utf8'
        );
        const layers = [...sql.matchAll(/@EnforcementLayer_\w+\s*=\s*N'([^']+)'/g)].map((m) => m[1]);
        expect(layers).toHaveLength(9);
        expect(layers.every((layer) => layer === 'Native')).toBe(true);
        expect(sql).not.toContain('"IsUnverified":true');
        expect(sql).not.toContain('"Layer":"Application"');
        expect(sql).toContain('sp_rls_Meeting');
        expect(sql).toContain('sp_rls_MeetingParticipant');
        expect(sql).toContain('sp_rls_MeetingWaitingRoomEntry');
    });

    it('ships PostgreSQL counterpart with Native enforcement metadata, RLS policies, and valid provenance header', () => {
        const pgSql = readFileSync(
            resolve(REPO_ROOT, 'migrations-pg/v6/V202612130500__v6.3.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS.pg.sql'),
            'utf8'
        );
        expect(pgSql).toMatch(/^-- @mj-pg-provenance: split-bake v1 source=V202612130500__v6\.3\.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS\.sql source-sha256=[a-f0-9]{64} mode=(?:baked|needs-hand-rebaked)/m);
        expect(pgSql.includes('"EnforcementLayer"')).toBe(true);
        expect(pgSql.includes('"EnforcementAnalysis"')).toBe(true);
        const nativeMatches = pgSql.match(/'Native'/g) ?? [];
        expect(nativeMatches.length).toBeGreaterThanOrEqual(9);
        expect(pgSql.includes('pol_rls_meeting_select')).toBe(true);
        expect(pgSql.includes('pol_rls_meetingparticipant_select')).toBe(true);
        expect(pgSql.includes('pol_rls_meetingwaitingroomentry_select')).toBe(true);
    });
});
