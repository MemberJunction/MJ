#!/usr/bin/env node
/**
 * Single-source generator for `metadata/row-level-security-filters/.transcript-notetaker-rls-filters.json`.
 *
 * Cutover to unified RecordAccessGrant + vwUserEffectivePrincipals predicates across
 * Transcript, TranscriptionRun, TranscriptSegment, NotetakerSession, NotetakerSessionParticipant
 * (non-self-referencing), and NotetakerNote while keeping dialect-specific Entity.ID literals
 * for SQL Server vs PostgreSQL in `FilterText` and `PlatformVariants.FilterText.postgresql`.
 *
 * Zero `@memberjunction/*` imports so generator runs cleanly without package dist-coupling.
 *
 * Usage:
 *   node metadata/row-level-security-filters/generate-transcript-notetaker-rls-filters.mjs
 *   node metadata/row-level-security-filters/generate-transcript-notetaker-rls-filters.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ANON_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

const SS_TRANSCRIPT_ENTITY_ID = '639299CB-831A-4673-8F6E-7366F6986ACD';
const PG_TRANSCRIPT_ENTITY_ID = '794C3062-A55D-4A00-B4D8-E9CE3E34A8E1';
const SS_NOTETAKER_SESSION_ENTITY_ID = 'E50C590A-4FA8-4697-9C21-BD6C3A37F7DC';
const PG_NOTETAKER_SESSION_ENTITY_ID = 'F89B45D0-ADF1-4168-B60F-D62D62B94822';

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

function boolFalse(dialect) {
  return dialect === 'postgresql' ? 'FALSE' : '0';
}

function nowFn(dialect) {
  return dialect === 'postgresql' ? 'NOW()' : 'GETUTCDATE()';
}

function buildBroadcastCondition(dialect, alias) {
  const rag = (c) => col(dialect, alias, c);
  const u = (c) => col(dialect, `${alias}_u`, c);
  return (
    `((${rag('PrincipalType')} = ${strLit(dialect, 'Everyone')} ` +
    `AND EXISTS (SELECT 1 FROM ${tbl(dialect, 'User', `${alias}_u`)} WHERE ${u('ID')} = '{{UserID}}' AND ${u('ID')} <> '${ANON_USER_ID}' AND '{{IsAnonymous}}' <> '1')) ` +
    `OR (${rag('PrincipalType')} = ${strLit(dialect, 'Public')} ` +
    `AND EXISTS (SELECT 1 FROM ${tbl(dialect, 'User', `${alias}_u`)} WHERE ${u('ID')} = '{{UserID}}')))`
  );
}

function buildRecordGrantReadIn(dialect, entityId, targetIdExpr, excludeTeamSource = false) {
  const rag = (c) => col(dialect, 'rag', c);
  const uep = (c) => col(dialect, 'uep', c);
  const ragB = (c) => col(dialect, 'rag_b', c);
  const sourceFilter = excludeTeamSource ? ` AND ${rag('SourceKind')} <> ${strLit(dialect, 'Team')}` : '';
  const sourceFilterB = excludeTeamSource ? ` AND ${ragB('SourceKind')} <> ${strLit(dialect, 'Team')}` : '';

  const principalBranch =
    `${targetIdExpr} IN (` +
    `SELECT ${rag('RecordUUID')} FROM ${tbl(dialect, 'RecordAccessGrant', 'rag')} ` +
    `INNER JOIN ${tbl(dialect, 'UserEffectivePrincipal', 'uep')} ` +
    `ON ${uep('PrincipalType')} = ${rag('PrincipalType')} AND ${uep('PrincipalID')} = ${rag('PrincipalID')} ` +
    `WHERE ${rag('EntityID')} = '${entityId}' AND ${rag('RecordUUID')} IS NOT NULL${sourceFilter} ` +
    `AND ${uep('UserID')} = '{{UserID}}' AND (${uep('ExpiresAt')} IS NULL OR ${uep('ExpiresAt')} > ${nowFn(dialect)}) ` +
    `AND ${rag('CanRead')} = ${boolTrue(dialect)} ` +
    `AND ${uep('MaxVisibilityTier')} <= ${rag('MaxVisibilityTier')} ` +
    `AND (${rag('InheritUpHierarchy')} = ${boolTrue(dialect)} OR ${uep('ViaHierarchy')} = ${boolFalse(dialect)}) ` +
    `AND (${rag('ExpiresAt')} IS NULL OR ${rag('ExpiresAt')} > ${nowFn(dialect)}))`;

  const broadcastBranch =
    `${targetIdExpr} IN (` +
    `SELECT ${ragB('RecordUUID')} FROM ${tbl(dialect, 'RecordAccessGrant', 'rag_b')} ` +
    `WHERE ${ragB('EntityID')} = '${entityId}' AND ${ragB('RecordUUID')} IS NOT NULL${sourceFilterB} ` +
    `AND ${ragB('CanRead')} = ${boolTrue(dialect)} ` +
    `AND (${ragB('ExpiresAt')} IS NULL OR ${ragB('ExpiresAt')} > ${nowFn(dialect)}) ` +
    `AND ${buildBroadcastCondition(dialect, 'rag_b')})`;

  return `(${principalBranch} OR ${broadcastBranch})`;
}

/**
 * Transcript readability predicate backed by OwnerUserID short-circuit + RecordAccessGrant.
 */
export function BuildTranscriptReadablePredicate(dialect, alias = null) {
  const t = (name) => col(dialect, alias, name);
  const entityId = dialect === 'postgresql' ? PG_TRANSCRIPT_ENTITY_ID : SS_TRANSCRIPT_ENTITY_ID;
  return `(${t('OwnerUserID')} = '{{UserID}}' OR ${buildRecordGrantReadIn(dialect, entityId, t('ID'))})`;
}

/**
 * NotetakerSession readability predicate backed by OwnerUserID short-circuit + RecordAccessGrant.
 */
export function BuildNotetakerSessionReadablePredicate(dialect, alias = null) {
  const s = (name) => col(dialect, alias, name);
  const entityId = dialect === 'postgresql' ? PG_NOTETAKER_SESSION_ENTITY_ID : SS_NOTETAKER_SESSION_ENTITY_ID;
  return `(${s('OwnerUserID')} = '{{UserID}}' OR ${buildRecordGrantReadIn(dialect, entityId, s('ID'))})`;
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
 * Participant-table readability predicate without self-reference (zero Error 33503 on SQL Server):
 * - Caller is this participant (`UserID = '{{UserID}}'`)
 * - Caller owns the parent `NotetakerSession`
 * - Parent `NotetakerSession` is `VisibilityScope = 'Shared'` and caller holds an approved non-Team RecordAccessGrant share
 */
function participantRowReadable(dialect) {
  const s = (c) => col(dialect, 's', c);
  const nsEntityId = dialect === 'postgresql' ? PG_NOTETAKER_SESSION_ENTITY_ID : SS_NOTETAKER_SESSION_ENTITY_ID;
  const shareClause = buildRecordGrantReadIn(dialect, nsEntityId, s('ID'), true);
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
      'Allows reading a Transcript when the caller owns it or holds a RecordAccessGrant (CanRead=1 participant on a linked NotetakerSession under Participants/Shared, ResourcePermission share under Shared, or ACL grant).',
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
      'Allows reading a NotetakerSession when the caller owns it or holds a RecordAccessGrant (CanRead=1 participant under Participants/Shared, ResourcePermission share under Shared, or ACL grant).',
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
      'Allows reading a participant row if the caller is that participant, owns the parent NotetakerSession, or holds a non-Team RecordAccessGrant share on a Shared session (zero self-reference; compiles 100% Native on SQL Server and PostgreSQL).',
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
  const generated = `${JSON.stringify(GenerateTranscriptNotetakerRlsFilters(), null, 2)}\n`;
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
