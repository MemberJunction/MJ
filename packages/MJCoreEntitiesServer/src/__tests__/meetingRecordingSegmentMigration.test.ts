import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SENSITIVE_RLS_ENTITY_NAMES } from '@memberjunction/generic-database-provider';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../');

describe('MeetingRecordingSegment dual-DB migration and Native RLS artifacts (P4-A)', () => {
  const sqlPath = resolve(REPO_ROOT, 'migrations/v6/V202612150625__v6.3.x__MeetingRecordingSegment_And_RLS.sql');
  const pgSqlPath = resolve(REPO_ROOT, 'migrations-pg/v6/V202612150625__v6.3.x__MeetingRecordingSegment_And_RLS.pg.sql');

  it('defines MeetingRecordingSegment DDL without system timestamps and with unique segment + egress constraints', () => {
    const sql = readFileSync(sqlPath, 'utf8');
    const createTableMatch = sql.match(/CREATE TABLE \[\$\{flyway:defaultSchema\}\]\.\[MeetingRecordingSegment\][\s\S]*?\);/);
    expect(createTableMatch).not.toBeNull();
    const createBody = createTableMatch?.[0] ?? '';

    expect(createBody).not.toContain('__mj_CreatedAt');
    expect(createBody).not.toContain('__mj_UpdatedAt');
    expect(createBody).toContain('UQ_MeetingRecordingSegment_MeetingID_SegmentIndex');
    expect(createBody).toContain('UQ_MeetingRecordingSegment_EgressID');
    expect(createBody).toContain("N'Composite', N'AudioOnly', N'PerTrack'");
    expect(createBody).toContain("N'Recording', N'Processing', N'Ready', N'Failed'");
    expect(sql).toContain('IX_MeetingRecordingSegment_MeetingID');
    expect(sql).toContain('IX_MeetingRecordingSegment_FileID');
  });

  it('ships Native RLS classification and read-only non-System permissions on SQL Server', () => {
    const sql = readFileSync(sqlPath, 'utf8');

    expect(sql).toContain("@EnforcementLayer_mrs_read NVARCHAR(20) = N'Native'");
    expect(sql).not.toContain('"IsUnverified":true');
    expect(sql).not.toContain('"Layer":"Application"');
    expect(sql).toContain('sp_rls_MeetingRecordingSegment');
    expect(sql).toContain('fn_rls_MeetingRecordingSegment_read');
    expect(sql).toContain('fn_rls_MeetingRecordingSegment_create');
    expect(sql).toContain('fn_rls_MeetingRecordingSegment_update');
    expect(sql).toContain('fn_rls_MeetingRecordingSegment_delete');
    expect(sql).toContain('ep.[CanCreate] = 0');
    expect(sql).toContain('ep.[CanUpdate] = 0');
    expect(sql).toContain('ep.[CanDelete] = 0');
    expect(sql).toContain("ep.[ReadRLSFilterID] = 'A6311887-5E0A-4B84-878B-7BCB40F6D2CC'");
    expect(sql).toContain('[AllowCaching] = 0');
  });

  it('ships PostgreSQL counterpart with Native RLS policies, FORCE ROW LEVEL SECURITY, and exact SHA-256 provenance', () => {
    const sql = readFileSync(sqlPath, 'utf8');
    const pgSql = readFileSync(pgSqlPath, 'utf8');
    const expectedSha = createHash('sha256').update(sql, 'utf8').digest('hex');

    const provenanceMatch = pgSql.match(
      /^-- @mj-pg-provenance: split-bake v1 source=V202612150625__v6\.3\.x__MeetingRecordingSegment_And_RLS\.sql source-sha256=([a-f0-9]{64}) mode=(?:baked|needs-hand-rebaked)/m,
    );
    expect(provenanceMatch).not.toBeNull();
    expect(provenanceMatch?.[1]).toBe(expectedSha);

    expect(pgSql).toContain('ALTER TABLE "__mj"."MeetingRecordingSegment" ENABLE ROW LEVEL SECURITY;');
    expect(pgSql).toContain('ALTER TABLE "__mj"."MeetingRecordingSegment" FORCE ROW LEVEL SECURITY;');
    expect(pgSql).toContain('pol_rls_meetingrecordingsegment_select');
    expect(pgSql).toContain('pol_rls_meetingrecordingsegment_insert');
    expect(pgSql).toContain('pol_rls_meetingrecordingsegment_update');
    expect(pgSql).toContain('pol_rls_meetingrecordingsegment_delete');
    expect(pgSql).toContain('"AllowCaching" = FALSE');
    expect(pgSql).toContain("'Native'");
  });

  it('registers MJ: Meeting Recording Segments in SENSITIVE_RLS_ENTITY_NAMES', () => {
    expect(SENSITIVE_RLS_ENTITY_NAMES.has('MJ: Meeting Recording Segments')).toBe(true);
  });

  it('updates UI: Accessible Files RLS in BOTH SQL Server and PostgreSQL migrations to grant access to MeetingRecordingSegment files for host or unbanned participant (P1-2)', () => {
    const sql = readFileSync(sqlPath, 'utf8');
    const pgSql = readFileSync(pgSqlPath, 'utf8');

    // SQL Server updates UI: Accessible Files (4A10F2E1-6C11-4A10-9F11-111111110009)
    expect(sql).toContain("4A10F2E1-6C11-4A10-9F11-111111110009");
    expect(sql).toContain('[mrs_h].[FileID]');
    expect(sql).toContain('[m_mrs].[HostUserID]');
    expect(sql).toContain('[mrs_p].[FileID]');
    expect(sql).toContain('[mp_mrs].[BannedAt] IS NULL');

    // PostgreSQL updates UI: Accessible Files (4A10F2E1-6C11-4A10-9F11-111111110009) with identical semantics
    expect(pgSql).toContain("4A10F2E1-6C11-4A10-9F11-111111110009");
    expect(pgSql).toContain('mrs_h.\\"FileID\\"');
    expect(pgSql).toContain('m_mrs.\\"HostUserID\\"');
    expect(pgSql).toContain('mrs_p.\\"FileID\\"');
    expect(pgSql).toContain('mp_mrs.\\"BannedAt\\" IS NULL');

    // Clean scoping: ZERO unrelated MetadataOverride / vwMetadataOverrides DDL in the PG migration (P2)
    expect(pgSql).not.toContain('vwMetadataOverrides');
    expect(pgSql).not.toContain('spCreateMetadataOverride');
    expect(pgSql).not.toContain('spUpdateMetadataOverride');
    expect(pgSql).not.toContain('spDeleteMetadataOverride');
  });
});
