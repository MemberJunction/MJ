#!/usr/bin/env node
/**
 * Single-source generator for `metadata/row-level-security-filters/.transcript-notetaker-rls-filters.json`.
 *
 * Guarantees every Transcript and Notetaker VisibilityScope (`Private`, `Participants`, `Shared`)
 * compiles natively to both SQL Server SCHEMABINDING TVFs and PostgreSQL SECURITY DEFINER policies
 * without polymorphic host lookups at read time.
 *
 * Usage:
 *   node metadata/row-level-security-filters/generate-transcript-notetaker-rls-filters.mjs
 *   node metadata/row-level-security-filters/generate-transcript-notetaker-rls-filters.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRANSCRIPT_RESOURCE_TYPE_ID = '75118906-967B-49E3-9C6F-AC41DC675986';
const NOTETAKER_SESSION_RESOURCE_TYPE_ID = '349BB2CB-CDF0-4B3C-99A1-D7E0111C4E2A';

function qIdent(dialect, name) {
  return dialect === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function col(dialect, alias, name) {
  const c = qIdent(dialect, name);
  if (!alias) return c;
  return dialect === 'postgresql' ? `${alias}.${c}` : `[${alias}].${c}`;
}

function tbl(dialect, tableName, alias) {
  const ref = dialect === 'postgresql' ? `"__mj"."${tableName}"` : `[__mj].[${tableName}]`;
  return dialect === 'postgresql' ? `${ref} ${alias}` : `${ref} [${alias}]`;
}

function strLit(dialect, val) {
  return dialect === 'postgresql' ? `'${val}'` : `N'${val}'`;
}

function boolTrue(dialect) {
  return dialect === 'postgresql' ? 'TRUE' : '1';
}

function nowFn(dialect) {
  return dialect === 'postgresql' ? 'NOW()' : 'GETUTCDATE()';
}

function resourcePermissionShareIn(dialect, resourceTypeId, targetIdExpr) {
  const rp = (c) => col(dialect, 'rp', c);
  const ur = (c) => col(dialect, 'ur', c);
  const matchExpr =
    dialect === 'postgresql'
      ? `${targetIdExpr} IN (SELECT CASE WHEN ${rp('ResourceRecordID')} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${rp('ResourceRecordID')}::uuid ELSE NULL END`
      : `${targetIdExpr} IN (SELECT TRY_CONVERT(UNIQUEIDENTIFIER, ${rp('ResourceRecordID')})`;

  return (
    `${matchExpr} FROM ${tbl(dialect, 'ResourcePermission', 'rp')} ` +
    `WHERE ${rp('ResourceTypeID')} = '${resourceTypeId}' ` +
    `AND ${rp('Status')} = ${strLit(dialect, 'Approved')} ` +
    `AND (${rp('StartSharingAt')} IS NULL OR ${rp('StartSharingAt')} <= ${nowFn(dialect)}) ` +
    `AND (${rp('EndSharingAt')} IS NULL OR ${rp('EndSharingAt')} > ${nowFn(dialect)}) ` +
    `AND ((${rp('Type')} = ${strLit(dialect, 'User')} AND ${rp('UserID')} = '{{UserID}}') ` +
    `OR (${rp('Type')} = ${strLit(dialect, 'Role')} AND ${rp('RoleID')} IN (SELECT ${ur('RoleID')} FROM ${tbl(dialect, 'UserRole', 'ur')} WHERE ${ur('UserID')} = '{{UserID}}'))))`
  );
}

/**
 * Transcript readability predicate:
 * - OwnerUserID = '{{UserID}}' (always readable for Private, Participants, or Shared)
 * - VisibilityScope IN ('Participants', 'Shared') AND caller is a CanRead=1 participant on a linked
 *   NotetakerSession whose OwnerUserID matches the Transcript's OwnerUserID (prevents cross-user
 *   session-linking hijacking — B1)
 * - VisibilityScope = 'Shared' AND caller holds an approved active ResourcePermission share for Transcripts
 */
export function BuildTranscriptReadablePredicate(dialect, alias = null) {
  const t = (name) => col(dialect, alias, name);
  const ns = (name) => col(dialect, 'ns', name);
  const nsp = (name) => col(dialect, 'nsp', name);

  const ownerBranch = `${t('OwnerUserID')} = '{{UserID}}'`;
  const pairExpr = (idExpr, ownerExpr) =>
    dialect === 'postgresql'
      ? `CONCAT(CAST(${idExpr} AS TEXT), '|', CAST(${ownerExpr} AS TEXT))`
      : `CONCAT(CAST(${idExpr} AS NVARCHAR(36)), N'|', CAST(${ownerExpr} AS NVARCHAR(36)))`;
  const participantSubqueryCore =
    `FROM ${tbl(dialect, 'NotetakerSession', 'ns')} ` +
    `INNER JOIN ${tbl(dialect, 'NotetakerSessionParticipant', 'nsp')} ON ${nsp('NotetakerSessionID')} = ${ns('ID')} ` +
    `WHERE ${ns('TranscriptID')} IS NOT NULL ` +
    `AND ${nsp('UserID')} = '{{UserID}}' AND ${nsp('CanRead')} = ${boolTrue(dialect)}`;
  const participantMatch = alias
    ? `EXISTS (SELECT 1 ${participantSubqueryCore} AND ${ns('TranscriptID')} = ${t('ID')} AND ${ns('OwnerUserID')} = ${t('OwnerUserID')})`
    : `(${t('ID')} IN (SELECT ${ns('TranscriptID')} ${participantSubqueryCore}) ` +
      `AND ${pairExpr(t('ID'), t('OwnerUserID'))} IN (SELECT ${pairExpr(ns('TranscriptID'), ns('OwnerUserID'))} ${participantSubqueryCore}))`;
  const participantBranch =
    `(${t('VisibilityScope')} IN (${strLit(dialect, 'Participants')}, ${strLit(dialect, 'Shared')}) AND ${participantMatch})`;
  const shareBranch =
    `(${t('VisibilityScope')} = ${strLit(dialect, 'Shared')} AND ` +
    `${resourcePermissionShareIn(dialect, TRANSCRIPT_RESOURCE_TYPE_ID, t('ID'))})`;

  return `(${ownerBranch} OR ${participantBranch} OR ${shareBranch})`;
}

/**
 * NotetakerSession readability predicate:
 * - OwnerUserID = '{{UserID}}'
 * - VisibilityScope IN ('Participants', 'Shared') AND caller has NotetakerSessionParticipant with CanRead = 1
 * - VisibilityScope = 'Shared' AND caller holds an approved active ResourcePermission share for Notetaker Sessions
 */
export function BuildNotetakerSessionReadablePredicate(dialect, alias = null) {
  const s = (name) => col(dialect, alias, name);
  const nsp = (name) => col(dialect, 'nsp', name);

  const ownerBranch = `${s('OwnerUserID')} = '{{UserID}}'`;
  const participantBranch =
    `(${s('VisibilityScope')} IN (${strLit(dialect, 'Participants')}, ${strLit(dialect, 'Shared')}) AND ` +
    `${s('ID')} IN (SELECT ${nsp('NotetakerSessionID')} FROM ${tbl(dialect, 'NotetakerSessionParticipant', 'nsp')} ` +
    `WHERE ${nsp('UserID')} = '{{UserID}}' AND ${nsp('CanRead')} = ${boolTrue(dialect)}))`;
  const shareBranch =
    `(${s('VisibilityScope')} = ${strLit(dialect, 'Shared')} AND ` +
    `${resourcePermissionShareIn(dialect, NOTETAKER_SESSION_RESOURCE_TYPE_ID, s('ID'))})`;

  return `(${ownerBranch} OR ${participantBranch} OR ${shareBranch})`;
}

function makeFilter(id, name, description, sqlserverExpr, postgresExpr) {
  return {
    fields: {
      Name: name,
      Description: description,
      FilterText: sqlserverExpr,
      PlatformVariants: JSON.stringify({
        FilterText: { postgresql: postgresExpr },
        _meta: { translatedBy: 'generator', sourceDialect: 'sqlserver', verified: true },
      }),
    },
    primaryKey: { ID: id },
  };
}

function parentTranscriptReadable(dialect) {
  const t = (c) => col(dialect, 't', c);
  return `${col(dialect, null, 'TranscriptID')} IN (SELECT ${t('ID')} FROM ${tbl(dialect, 'Transcript', 't')} WHERE ${BuildTranscriptReadablePredicate(dialect, 't')})`;
}

function parentTranscriptOwner(dialect) {
  const t = (c) => col(dialect, 't', c);
  return `${col(dialect, null, 'TranscriptID')} IN (SELECT ${t('ID')} FROM ${tbl(dialect, 'Transcript', 't')} WHERE ${t('OwnerUserID')} = '{{UserID}}')`;
}

function parentSessionReadable(dialect) {
  const s = (c) => col(dialect, 's', c);
  return `${col(dialect, null, 'NotetakerSessionID')} IN (SELECT ${s('ID')} FROM ${tbl(dialect, 'NotetakerSession', 's')} WHERE ${BuildNotetakerSessionReadablePredicate(dialect, 's')})`;
}

function parentSessionOwner(dialect) {
  const s = (c) => col(dialect, 's', c);
  return `${col(dialect, null, 'NotetakerSessionID')} IN (SELECT ${s('ID')} FROM ${tbl(dialect, 'NotetakerSession', 's')} WHERE ${s('OwnerUserID')} = '{{UserID}}')`;
}

/**
 * Participant-table readability predicate without self-reference (avoids SQL Server Error 33503
 * SCHEMABINDING self-reference so `MJ: Notetaker Session Participants` compiles 100% Native on
 * both SQL Server and PostgreSQL):
 * - Caller is this participant (`UserID = '{{UserID}}'`)
 * - Caller owns the parent `NotetakerSession`
 * - Parent `NotetakerSession` is `VisibilityScope = 'Shared'` and caller holds an approved active `ResourcePermission` share
 */
function participantRowReadable(dialect) {
  const s = (c) => col(dialect, 's', c);
  const shareClause = resourcePermissionShareIn(dialect, NOTETAKER_SESSION_RESOURCE_TYPE_ID, s('ID'));
  return (
    `(${col(dialect, null, 'UserID')} = '{{UserID}}' OR ` +
    `${col(dialect, null, 'NotetakerSessionID')} IN (SELECT ${s('ID')} FROM ${tbl(dialect, 'NotetakerSession', 's')} ` +
    `WHERE ${s('OwnerUserID')} = '{{UserID}}' OR (${s('VisibilityScope')} = ${strLit(dialect, 'Shared')} AND ${shareClause})))`
  );
}

export function GenerateTranscriptNotetakerRlsFilters() {
  return [
    makeFilter(
      '28F5DE5D-F9F8-432F-8889-0866D8CA9827',
      'UI: Transcripts - Readable Rows',
      'Allows reading a Transcript when the caller owns it, is a CanRead=1 participant on a linked NotetakerSession (Participants/Shared), or holds an approved active ResourcePermission share (Shared).',
      BuildTranscriptReadablePredicate('sqlserver'),
      BuildTranscriptReadablePredicate('postgresql')
    ),
    makeFilter(
      'DE05E8C8-0AD5-43BF-9D4A-5DE537CC236B',
      'UI: Transcripts - Owner Writable Rows',
      'Restricts creating, updating, and deleting MJ: Transcripts rows to OwnerUserID = current user.',
      `[OwnerUserID] = '{{UserID}}'`,
      `"OwnerUserID" = '{{UserID}}'`
    ),
    makeFilter(
      '717CB2C1-D995-44E9-BF93-13B227EECE75',
      'UI: Transcription Runs - Parent Transcript Readable',
      'Follows parent MJ: Transcripts readability so callers see TranscriptionRuns only for transcripts they can read.',
      parentTranscriptReadable('sqlserver'),
      parentTranscriptReadable('postgresql')
    ),
    makeFilter(
      '34F51D1F-5AA0-4B36-8330-F6DFE14C9535',
      'UI: Transcription Runs - Parent Transcript Owner',
      'Restricts mutating MJ: Transcription Runs rows to the owner of the parent Transcript.',
      parentTranscriptOwner('sqlserver'),
      parentTranscriptOwner('postgresql')
    ),
    makeFilter(
      'E8F8F182-E6E8-4D84-BB2B-659E7BC3D0C5',
      'UI: Transcript Segments - Parent Transcript Readable',
      'Follows parent MJ: Transcripts readability via the indexed TranscriptID key so long transcripts read in a single index seek.',
      parentTranscriptReadable('sqlserver'),
      parentTranscriptReadable('postgresql')
    ),
    makeFilter(
      'D7616B36-DBA0-4C13-A2FF-797033B10F41',
      'UI: Transcript Segments - Parent Transcript Owner',
      'Restricts mutating MJ: Transcript Segments rows (e.g. speaker relabeling) to the owner of the parent Transcript.',
      parentTranscriptOwner('sqlserver'),
      parentTranscriptOwner('postgresql')
    ),
    makeFilter(
      '461525D4-1082-4242-9920-51D2215E3F6E',
      'UI: Notetaker Templates - Readable Rows',
      'Allows reading System and Organization notetaker templates plus the current user personal templates.',
      `([Scope] IN (N'System', N'Organization') OR [OwnerUserID] = '{{UserID}}')`,
      `("Scope" IN ('System', 'Organization') OR "OwnerUserID" = '{{UserID}}')`
    ),
    makeFilter(
      '1080895C-8795-48D2-B98F-01EE53F5CCFA',
      'UI: Notetaker Templates - Personal Owner Rows',
      'Restricts UI creation, edits, and deletion of MJ: Notetaker Templates strictly to the user own Personal templates.',
      `([Scope] = N'Personal' AND [OwnerUserID] = '{{UserID}}')`,
      `("Scope" = 'Personal' AND "OwnerUserID" = '{{UserID}}')`
    ),
    makeFilter(
      'A1362808-9A31-49E4-8E4A-6D1B9ADAA523',
      'UI: Notetaker Sessions - Readable Rows',
      'Allows reading a NotetakerSession when the caller owns it, is a CanRead=1 participant (Participants/Shared), or holds an approved active ResourcePermission share (Shared).',
      BuildNotetakerSessionReadablePredicate('sqlserver'),
      BuildNotetakerSessionReadablePredicate('postgresql')
    ),
    makeFilter(
      'CCE85047-1119-416F-B217-12A20EF6B5D4',
      'UI: Notetaker Sessions - Owner Writable Rows',
      'Restricts creating, updating, and deleting MJ: Notetaker Sessions rows to OwnerUserID = current user and requires any linked TranscriptID to be NULL or owned by the current user.',
      `([OwnerUserID] = '{{UserID}}' AND ([TranscriptID] IS NULL OR [TranscriptID] IN (SELECT [t].[ID] FROM [__mj].[Transcript] [t] WHERE [t].[OwnerUserID] = '{{UserID}}')))`,
      `("OwnerUserID" = '{{UserID}}' AND ("TranscriptID" IS NULL OR "TranscriptID" IN (SELECT t."ID" FROM "__mj"."Transcript" t WHERE t."OwnerUserID" = '{{UserID}}')))`
    ),
    makeFilter(
      'AA62E0B0-43A4-47A6-B596-567B60B0EC03',
      'UI: Notetaker Session Participants - Parent Session Readable',
      'Allows reading a participant row if the caller is that participant, owns the parent NotetakerSession, or holds an approved ResourcePermission share on a Shared session (zero self-reference; compiles 100% Native on SQL Server and PostgreSQL).',
      participantRowReadable('sqlserver'),
      participantRowReadable('postgresql')
    ),
    makeFilter(
      '40335408-767A-4EF7-9061-76E87E0F8498',
      'UI: Notetaker Session Participants - Parent Session Owner',
      'Restricts mutating participant rows (including toggling CanRead sharing) strictly to the parent NotetakerSession owner.',
      parentSessionOwner('sqlserver'),
      parentSessionOwner('postgresql')
    ),
    makeFilter(
      'EA5D8BCE-6EC3-4A73-9FF3-F696225C103E',
      'UI: Notetaker Recording Shards - Parent Session Owner Only',
      'Defense-in-depth parent-session owner predicate for MJ: Notetaker Recording Shards (UI role also has zero CRUD grants on this table).',
      parentSessionOwner('sqlserver'),
      parentSessionOwner('postgresql')
    ),
    makeFilter(
      '28FDE6DA-399E-47AC-9444-36DEEDD783FE',
      'UI: Notetaker Notes - Parent Session Readable',
      'Follows parent MJ: Notetaker Sessions readability via the indexed NotetakerSessionID key.',
      parentSessionReadable('sqlserver'),
      parentSessionReadable('postgresql')
    ),
    makeFilter(
      'BEFFFCE2-9E94-4CE1-8438-312D89C5ADFC',
      'UI: Notetaker Notes - Parent Session Owner',
      'Restricts creating, updating, and deleting MJ: Notetaker Notes rows to the parent NotetakerSession owner.',
      parentSessionOwner('sqlserver'),
      parentSessionOwner('postgresql')
    ),
  ];
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outPath = path.join(__dirname, '.transcript-notetaker-rls-filters.json');

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const generated = JSON.stringify(GenerateTranscriptNotetakerRlsFilters(), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    let existing = '';
    try {
      existing = fs.readFileSync(outPath, 'utf8');
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        console.error(`Missing ${outPath}; run without --check to generate.`);
        process.exit(1);
      }
      throw err;
    }
    if (existing !== generated) {
      console.error(`${outPath} drifted from generator; re-run generate-transcript-notetaker-rls-filters.mjs`);
      process.exit(1);
    }
    console.log('✓ .transcript-notetaker-rls-filters.json is up to date.');
  } else {
    fs.writeFileSync(outPath, generated);
    console.log(`Generated ${outPath} (${GenerateTranscriptNotetakerRlsFilters().length} filters).`);
  }
}
