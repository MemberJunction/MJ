#!/usr/bin/env node
/**
 * Single-source generator for `metadata/row-level-security-filters/.sensitive-entity-rls-filters.json` (W7).
 *
 * Eliminates manual duplication across all 8 conversation-readable / conversation-writable /
 * Support & Compliance SQL Server + PostgreSQL filter variants so every change to the conversation
 * visibility rule is edited ONCE here and verified by unit tests.
 *
 * Usage:
 *   node metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs          # regenerate JSON
 *   node metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs --check  # fail if checked-in JSON drifted
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AGENT_CHANNEL_TYPE_ID = '09E7A069-DB29-4329-BB29-4DF8CB998D94';
const CONVERSATION_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
const PROJECT_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';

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

function resourcePermissionShareExists(dialect, resourceTypeId, targetIdExpr, requireWrite) {
  const rp = (c) => col(dialect, 'rp', c);
  const ur = (c) => col(dialect, 'ur', c);
  const permLevelClause = requireWrite
    ? ` AND ${rp('PermissionLevel')} IN (${strLit(dialect, 'Edit')}, ${strLit(dialect, 'Owner')})`
    : '';
  // UUID-typed comparison on the share join (W4): avoids wrapping the outer PK `ID` in
  // LOWER(CAST(ID AS VARCHAR(36))) so both SQL Server and PostgreSQL can seek on the PK/FK.
  const matchExpr =
    dialect === 'postgresql'
      ? `${targetIdExpr} IN (SELECT CASE WHEN ${rp('ResourceRecordID')} ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${rp('ResourceRecordID')}::uuid ELSE NULL END`
      : `${targetIdExpr} IN (SELECT TRY_CONVERT(UNIQUEIDENTIFIER, ${rp('ResourceRecordID')})`;

  return (
    `${matchExpr} FROM ${tbl(dialect, 'ResourcePermission', 'rp')} ` +
    `WHERE ${rp('ResourceTypeID')} = '${resourceTypeId}' ` +
    `AND ${rp('Status')} = ${strLit(dialect, 'Approved')}${permLevelClause} ` +
    `AND (${rp('StartSharingAt')} IS NULL OR ${rp('StartSharingAt')} <= ${nowFn(dialect)}) ` +
    `AND (${rp('EndSharingAt')} IS NULL OR ${rp('EndSharingAt')} > ${nowFn(dialect)}) ` +
    `AND ((${rp('Type')} = ${strLit(dialect, 'User')} AND ${rp('UserID')} = '{{UserID}}') ` +
    `OR (${rp('Type')} = ${strLit(dialect, 'Role')} AND ${rp('RoleID')} IN (SELECT ${ur('RoleID')} FROM ${tbl(dialect, 'UserRole', 'ur')} WHERE ${ur('UserID')} = '{{UserID}}'))))`
  );
}

function anchoredReadableBranch(dialect, alias, anchorFieldOnly = false) {
  const c = (name) => col(dialect, alias, name);
  const ep = (name) => col(dialect, 'ep', name);
  const ur = (name) => col(dialect, 'ur', name);
  const epd = (name) => col(dialect, 'epd', name);
  const urd = (name) => col(dialect, 'urd', name);
  const anchorCond = anchorFieldOnly
    ? `${c('AnchorType')} = ${strLit(dialect, 'Field')}`
    : `${c('AnchorType')} IS NOT NULL`;
  return (
    `(${anchorCond} AND ${c('LinkedEntityID')} IS NOT NULL AND ${c('LinkedRecordID')} IS NOT NULL ` +
    `AND ${c('LinkedEntityID')} IN (SELECT ${ep('EntityID')} FROM ${tbl(dialect, 'EntityPermission', 'ep')} ` +
    `INNER JOIN ${tbl(dialect, 'UserRole', 'ur')} ON ${ur('RoleID')} = ${ep('RoleID')} ` +
    `WHERE ${ur('UserID')} = '{{UserID}}' AND ${ep('CanRead')} = ${boolTrue(dialect)} ` +
    `AND (${ep('Type')} IS NULL OR ${ep('Type')} <> ${strLit(dialect, 'Deny')})) ` +
    `AND ${c('LinkedEntityID')} NOT IN (SELECT ${epd('EntityID')} FROM ${tbl(dialect, 'EntityPermission', 'epd')} ` +
    `INNER JOIN ${tbl(dialect, 'UserRole', 'urd')} ON ${urd('RoleID')} = ${epd('RoleID')} ` +
    `WHERE ${urd('UserID')} = '{{UserID}}' AND ${epd('CanRead')} = ${boolTrue(dialect)} ` +
    `AND ${epd('Type')} = ${strLit(dialect, 'Deny')}))`
  );
}

function nonAnchoredGuard(dialect, alias) {
  const c = (name) => col(dialect, alias, name);
  return `(${c('AnchorType')} IS NULL OR ${c('LinkedEntityID')} IS NULL OR ${c('LinkedRecordID')} IS NULL)`;
}

function inheritFolderAccessClause(dialect, alias) {
  const ad = col(dialect, alias, 'AdditionalData');
  const like = (pat) => `LOWER(${ad}) LIKE ${strLit(dialect, pat)}`;
  return (
    `(${like('%"inheritfolderaccess":true%')} OR ${like('%"inheritfolderaccess": true%')} ` +
    `OR ${like('%"inheritfolderaccess":"true"%')} OR ${like('%"inheritfolderaccess": "true"%')} ` +
    `OR ${like('%"inheritfolderaccess":1%')} OR ${like('%"inheritfolderaccess": 1%')})`
  );
}

/**
 * Single-source conversation-readable predicate shared across Conversation, ConversationDetail,
 * ConversationBranch, ConversationArtifact, ConversationDetailAttachment, ConversationDetailArtifact,
 * and ConversationDetailRating (both SQL Server and PostgreSQL).
 */
export function BuildConversationReadablePredicate(dialect, alias = null) {
  const c = (name) => col(dialect, alias, name);
  const p = (name) => col(dialect, 'p', name);
  const acp = (name) => col(dialect, 'acp', name);
  const nonAnchored = nonAnchoredGuard(dialect, alias);

  const ownerBranch = `(${nonAnchored} AND ${c('UserID')} = '{{UserID}}')`;
  const directShareBranch =
    `(${nonAnchored} AND (${c('TypeID')} IS NULL OR ${c('TypeID')} <> '${AGENT_CHANNEL_TYPE_ID}') AND ` +
    `${resourcePermissionShareExists(dialect, CONVERSATION_RESOURCE_TYPE_ID, c('ID'), false)})`;
  const channelBranch =
    `(${nonAnchored} AND ${c('TypeID')} = '${AGENT_CHANNEL_TYPE_ID}' AND ` +
    `${c('ID')} IN (SELECT ${acp('AgentChannelID')} FROM ${tbl(dialect, 'AgentChannelParticipant', 'acp')} WHERE ${acp('UserID')} = '{{UserID}}'))`;
  const folderBranch =
    `(${nonAnchored} AND (${c('TypeID')} IS NULL OR ${c('TypeID')} <> '${AGENT_CHANNEL_TYPE_ID}') ` +
    `AND ${c('ParentID')} IS NULL AND ${c('ProjectID')} IS NOT NULL ` +
    `AND ${inheritFolderAccessClause(dialect, alias)} ` +
    `AND ${c('ProjectID')} IN (SELECT ${p('ID')} FROM ${tbl(dialect, 'Project', 'p')} ` +
    `WHERE ${p('OwnerUserID')} IS NULL OR ${p('OwnerUserID')} = '{{UserID}}' OR ` +
    `${resourcePermissionShareExists(dialect, PROJECT_RESOURCE_TYPE_ID, p('ID'), false)}))`;
  const anchoredBranch = anchoredReadableBranch(dialect, alias, false);

  return `(${ownerBranch} OR ${directShareBranch} OR ${channelBranch} OR ${folderBranch} OR ${anchoredBranch})`;
}

/**
 * Single-source conversation-writable predicate (owner, active Edit/Owner direct share,
 * Agent Channel participant, or readable anchored thread).
 */
export function BuildConversationWritablePredicate(dialect, alias = null) {
  const c = (name) => col(dialect, alias, name);
  const acp = (name) => col(dialect, 'acp', name);
  const nonAnchored = nonAnchoredGuard(dialect, alias);

  const ownerBranch = `(${nonAnchored} AND ${c('UserID')} = '{{UserID}}')`;
  const directShareBranch =
    `(${nonAnchored} AND (${c('TypeID')} IS NULL OR ${c('TypeID')} <> '${AGENT_CHANNEL_TYPE_ID}') AND ` +
    `${resourcePermissionShareExists(dialect, CONVERSATION_RESOURCE_TYPE_ID, c('ID'), true)})`;
  const channelBranch =
    `(${nonAnchored} AND ${c('TypeID')} = '${AGENT_CHANNEL_TYPE_ID}' AND ` +
    `${c('ID')} IN (SELECT ${acp('AgentChannelID')} FROM ${tbl(dialect, 'AgentChannelParticipant', 'acp')} WHERE ${acp('UserID')} = '{{UserID}}'))`;
  const anchoredBranch = anchoredReadableBranch(dialect, alias, false);

  return `(${ownerBranch} OR ${directShareBranch} OR ${channelBranch} OR ${anchoredBranch})`;
}

/**
 * Single-source Support & Compliance scoped conversation predicate using dedicated W3 tokens
 * (`{{SupportScopeUserID}}` -> `mj.support_scope_user_id` and `{{SupportScopeConversationID}}` ->
 * `mj.support_scope_conversation_id`), completely separate from `MagicLinkScope` and `APIKeyActingContext`.
 */
export function BuildSupportCompliancePredicate(dialect, alias = null) {
  const c = (name) => col(dialect, alias, name);
  const nonAnchored = nonAnchoredGuard(dialect, alias);
  return `(${nonAnchored} AND (${c('UserID')} = '{{SupportScopeUserID}}' OR ${c('ID')} = '{{SupportScopeConversationID}}'))`;
}

function makeRecord(id, name, description, sqlserverText, postgresqlText) {
  return {
    fields: {
      Name: name,
      Description: description,
      FilterText: sqlserverText,
      PlatformVariants: JSON.stringify({
        FilterText: { postgresql: postgresqlText },
        _meta: { translatedBy: 'generator', sourceDialect: 'sqlserver', verified: true },
      }),
    },
    primaryKey: { ID: id.toUpperCase() },
  };
}

function wrapConversationChild(dialect, convPredicate) {
  const cid = qIdent(dialect, 'ConversationID');
  const cId = col(dialect, 'c', 'ID');
  const cDel = col(dialect, 'c', '__mj_DeletedAt');
  // Correlated EXISTS (W4) + SF1 live-parent guard: lets both SQL Server and PostgreSQL seek
  // PK_Conversation_ID directly while hiding/blocking children of soft-deleted Conversations.
  return `EXISTS (SELECT 1 FROM ${tbl(dialect, 'Conversation', 'c')} WHERE ${cId} = ${cid} AND ${cDel} IS NULL AND (${convPredicate}))`;
}

function wrapConversationDetailChild(dialect, convPredicate) {
  const cdId = qIdent(dialect, 'ConversationDetailID');
  const cd = (name) => col(dialect, 'cd', name);
  const c = (name) => col(dialect, 'c', name);
  return (
    `EXISTS (SELECT 1 FROM ${tbl(dialect, 'ConversationDetail', 'cd')} ` +
    `INNER JOIN ${tbl(dialect, 'Conversation', 'c')} ON ${c('ID')} = ${cd('ConversationID')} ` +
    `WHERE ${cd('ID')} = ${cdId} AND ${c('__mj_DeletedAt')} IS NULL AND (${convPredicate}))`
  );
}

/**
 * Produces the complete canonical array for `metadata/row-level-security-filters/.sensitive-entity-rls-filters.json`.
 */
export function BuildSensitiveRLSFilterRecords() {
  const buildResolvableConv = (d) =>
    `(${col(d, null, 'UserID')} = '{{UserID}}' ` +
    `OR (${nonAnchoredGuard(d, null)} AND (${col(d, null, 'TypeID')} IS NULL OR ${col(d, null, 'TypeID')} <> '${AGENT_CHANNEL_TYPE_ID}') AND ${resourcePermissionShareExists(d, CONVERSATION_RESOURCE_TYPE_ID, col(d, null, 'ID'), true)}) ` +
    `OR ${anchoredReadableBranch(d, null, true)})`;

  const buildWritableOwnDetail = (d) =>
    `((${col(d, null, 'UserID')} IS NULL OR ${col(d, null, 'UserID')} = '{{UserID}}') AND ${wrapConversationChild(d, BuildConversationWritablePredicate(d, 'c'))})`;

  const buildOwnConvChild = (d) =>
    wrapConversationChild(d, `${col(d, 'c', 'UserID')} = '{{UserID}}'`);

  const buildOwnDetail = (d) =>
    `((${col(d, null, 'UserID')} = '{{UserID}}' AND ${wrapConversationChild(d, BuildConversationWritablePredicate(d, 'c'))}) OR ${buildOwnConvChild(d)})`;

  const buildOwnDetailChild = (d) =>
    wrapConversationDetailChild(d, `${col(d, 'c', 'UserID')} = '{{UserID}}'`);

  const buildAccessibleRatings = (d) =>
    `((${col(d, null, 'UserID')} = '{{UserID}}' AND ${wrapConversationDetailChild(d, '1 = 1')}) OR ${wrapConversationDetailChild(d, BuildConversationReadablePredicate(d, 'c'))})`;

  const buildOwnRatings = (d) =>
    `(${col(d, null, 'UserID')} = '{{UserID}}' AND ${wrapConversationDetailChild(d, BuildConversationReadablePredicate(d, 'c'))})`;

  const buildRatedConvs = (d) =>
    `(${nonAnchoredGuard(d, null)} AND (${col(d, null, 'TypeID')} IS NULL OR ${col(d, null, 'TypeID')} <> '${AGENT_CHANNEL_TYPE_ID}') ` +
    `AND (${col(d, null, 'ID')} IN (SELECT ${col(d, 'cd', 'ConversationID')} FROM ${tbl(d, 'ConversationDetail', 'cd')} WHERE ${col(d, 'cd', 'UserRating')} IS NOT NULL) ` +
    `OR ${col(d, null, 'ID')} IN (SELECT ${col(d, 'cd2', 'ConversationID')} FROM ${tbl(d, 'ConversationDetail', 'cd2')} INNER JOIN ${tbl(d, 'ConversationDetailRating', 'cdr')} ON ${col(d, 'cdr', 'ConversationDetailID')} = ${col(d, 'cd2', 'ID')})))`;

  const buildRatedDetails = (d) =>
    `((${col(d, null, 'UserRating')} IS NOT NULL OR ${col(d, null, 'ID')} IN (SELECT ${col(d, 'cdr', 'ConversationDetailID')} FROM ${tbl(d, 'ConversationDetailRating', 'cdr')})) ` +
    `AND ${wrapConversationChild(d, `${nonAnchoredGuard(d, 'c')} AND (${col(d, 'c', 'TypeID')} IS NULL OR ${col(d, 'c', 'TypeID')} <> '${AGENT_CHANNEL_TYPE_ID}')`)})`;

  const buildChannelPartCreate = (d) =>
    `(${col(d, null, 'AgentChannelID')} IN (SELECT ${col(d, 'c', 'ID')} FROM ${tbl(d, 'Conversation', 'c')} WHERE ${col(d, 'c', '__mj_DeletedAt')} IS NULL) ` +
    `AND (${col(d, null, 'UserID')} = '{{UserID}}' ` +
    `OR ${col(d, null, 'AgentChannelID')} IN (SELECT ${col(d, 'c', 'ID')} FROM ${tbl(d, 'Conversation', 'c')} WHERE ${col(d, 'c', 'UserID')} = '{{UserID}}' AND ${col(d, 'c', '__mj_DeletedAt')} IS NULL) ` +
    `OR ${col(d, null, 'AgentChannelID')} IN (SELECT ${col(d, 'acp', 'AgentChannelID')} FROM ${tbl(d, 'AgentChannelParticipant', 'acp')} WHERE ${col(d, 'acp', 'UserID')} = '{{UserID}}')))`;

  const buildChannelPartOwn = (d) =>
    `(${col(d, null, 'AgentChannelID')} IN (SELECT ${col(d, 'c', 'ID')} FROM ${tbl(d, 'Conversation', 'c')} WHERE ${col(d, 'c', '__mj_DeletedAt')} IS NULL) ` +
    `AND (${col(d, null, 'UserID')} = '{{UserID}}' ` +
    `OR ${col(d, null, 'AgentChannelID')} IN (SELECT ${col(d, 'c', 'ID')} FROM ${tbl(d, 'Conversation', 'c')} WHERE ${col(d, 'c', 'UserID')} = '{{UserID}}' AND ${col(d, 'c', '__mj_DeletedAt')} IS NULL)))`;

  return [
    makeRecord(
      '3b30ec22-0e54-45f1-9f3a-a6b7100662a4',
      'UI: Accessible Conversations',
      'Restricts conversation reads to owner (non-anchored), active direct Conversation shares, Agent Channel participants, top-level public/owned/shared folder inheritance, or anchored threads on readable target entities.',
      BuildConversationReadablePredicate('sqlserver', null),
      BuildConversationReadablePredicate('postgresql', null)
    ),
    makeRecord(
      '99ca05e3-c5db-4264-b871-26ac073c2204',
      'UI: Own Conversations',
      'Restricts conversation creation and deletion to rows owned by the current user.',
      `[UserID] = '{{UserID}}'`,
      `"UserID" = '{{UserID}}'`
    ),
    makeRecord(
      'd7037433-7e4e-4191-a81b-8642840cb19c',
      'UI: Own or Resolvable Conversations',
      'Restricts conversation updates to the owner, active Edit/Owner direct share recipients, or readers resolving field-anchored suggestions.',
      buildResolvableConv('sqlserver'),
      buildResolvableConv('postgresql')
    ),
    makeRecord(
      '1c886d5b-8c31-4b31-b428-5dcc1de9463a',
      'UI: Accessible Conversation Children',
      'Restricts reads of conversation child records (ConversationDetail, ConversationBranch, ConversationArtifact) to accessible parent conversations.',
      wrapConversationChild('sqlserver', BuildConversationReadablePredicate('sqlserver', 'c')),
      wrapConversationChild('postgresql', BuildConversationReadablePredicate('postgresql', 'c'))
    ),
    makeRecord(
      '32d51146-3c51-4af2-86e2-1cd700b034d6',
      'UI: Writable Conversation Children',
      'Restricts creating conversation child records (ConversationArtifact) to conversations the user may write to (owner, active Edit/Owner share, Agent Channel participant, or readable anchored thread).',
      wrapConversationChild('sqlserver', BuildConversationWritablePredicate('sqlserver', 'c')),
      wrapConversationChild('postgresql', BuildConversationWritablePredicate('postgresql', 'c'))
    ),
    makeRecord(
      'b9d568d1-3be6-4b5e-a1d0-d65e86b3200b',
      'UI: Writable Own Conversation Details',
      'Restricts creating ConversationDetail and ConversationBranch records to writable parent conversations and prevents cross-user UserID authorship forgery.',
      buildWritableOwnDetail('sqlserver'),
      buildWritableOwnDetail('postgresql')
    ),
    makeRecord(
      '2e0fde80-493d-438c-b44a-1129e794128a',
      'UI: Own Conversation Children',
      'Restricts update/delete of conversation child records to conversations owned by the current user.',
      buildOwnConvChild('sqlserver'),
      buildOwnConvChild('postgresql')
    ),
    makeRecord(
      'd3cd173c-f112-4044-b6a6-bb5bf2235030',
      'UI: Own Conversation Details',
      'Restricts update/delete of ConversationDetail records to the message author or owning conversation user.',
      buildOwnDetail('sqlserver'),
      buildOwnDetail('postgresql')
    ),
    makeRecord(
      '4f736a20-451f-4a2c-b8ce-56edc63ddba3',
      'UI: Accessible Conversation Detail Children',
      'Restricts reads of ConversationDetailAttachment and ConversationDetailArtifact to accessible parent conversations.',
      wrapConversationDetailChild('sqlserver', BuildConversationReadablePredicate('sqlserver', 'c')),
      wrapConversationDetailChild('postgresql', BuildConversationReadablePredicate('postgresql', 'c'))
    ),
    makeRecord(
      'da33ae0d-f1bc-4815-994d-7c31017018a2',
      'UI: Writable Conversation Detail Children',
      'Restricts creating ConversationDetailAttachment and ConversationDetailArtifact records to writable parent conversations.',
      wrapConversationDetailChild('sqlserver', BuildConversationWritablePredicate('sqlserver', 'c')),
      wrapConversationDetailChild('postgresql', BuildConversationWritablePredicate('postgresql', 'c'))
    ),
    makeRecord(
      '1e7ad775-5cc5-4607-ae3b-1b309a31d61e',
      'UI: Own Conversation Detail Children',
      'Restricts update/delete of ConversationDetailAttachment and ConversationDetailArtifact to the parent conversation owner.',
      buildOwnDetailChild('sqlserver'),
      buildOwnDetailChild('postgresql')
    ),
    makeRecord(
      '40f10eab-11c2-4beb-9d38-c5c8e1f7c816',
      'UI: Accessible Conversation Detail Ratings',
      'Restricts reads of ConversationDetailRating to the rater or users who can access the parent conversation.',
      buildAccessibleRatings('sqlserver'),
      buildAccessibleRatings('postgresql')
    ),
    makeRecord(
      'e6c62d31-7a15-421f-ae86-d7df379a62f0',
      'UI: Own Conversation Detail Ratings',
      'Restricts creating/updating ConversationDetailRating to rows authored by the current user on ConversationDetails belonging to conversations accessible to the current user.',
      buildOwnRatings('sqlserver'),
      buildOwnRatings('postgresql')
    ),
    makeRecord(
      '660e87e4-3abe-4ee9-98d1-59bf630d3149',
      'Feedback Reviewer: Rated Conversations',
      'Restricts Feedback Reviewer reads of MJ: Conversations to non-anchored, non-channel conversations containing at least one rated message.',
      buildRatedConvs('sqlserver'),
      buildRatedConvs('postgresql')
    ),
    makeRecord(
      '2ca99705-b7de-411f-bee7-b8dd7d68c085',
      'Feedback Reviewer: Rated Conversation Details',
      'Restricts Feedback Reviewer reads of MJ: Conversation Details to rated messages belonging to non-anchored, non-channel conversations.',
      buildRatedDetails('sqlserver'),
      buildRatedDetails('postgresql')
    ),
    makeRecord(
      'bd7674b5-b7f7-4ab6-b171-e1c824c66c48',
      'Support Compliance: Scoped Conversations',
      'Restricts Support & Compliance reads to explicitly audited single-statement SupportAccessScope ({{SupportScopeUserID}} / {{SupportScopeConversationID}}) sessions (never ambient, never satisfiable via MagicLinkScope or APIKeyActingContext).',
      BuildSupportCompliancePredicate('sqlserver', null),
      BuildSupportCompliancePredicate('postgresql', null)
    ),
    makeRecord(
      '69c8c429-4714-4028-8819-124f903d2393',
      'Support Compliance: Scoped Conversation Children',
      'Restricts Support & Compliance reads of conversation child records to explicitly audited SupportAccessScope sessions (never ambient).',
      wrapConversationChild('sqlserver', BuildSupportCompliancePredicate('sqlserver', 'c')),
      wrapConversationChild('postgresql', BuildSupportCompliancePredicate('postgresql', 'c'))
    ),
    makeRecord(
      'e24a5ea9-74b7-41c0-8222-6617eaa6658d',
      'Support Compliance: Scoped Conversation Detail Children',
      'Restricts Support & Compliance reads of ConversationDetailAttachment and ConversationDetailArtifact to explicitly audited SupportAccessScope sessions (never ambient).',
      wrapConversationDetailChild('sqlserver', BuildSupportCompliancePredicate('sqlserver', 'c')),
      wrapConversationDetailChild('postgresql', BuildSupportCompliancePredicate('postgresql', 'c'))
    ),
    makeRecord(
      '6d3fe98d-cf5c-4800-9192-877e3c4c5eee',
      'Support Compliance: Scoped Conversation Detail Ratings',
      'Restricts Support & Compliance reads of ConversationDetailRating to explicitly audited SupportAccessScope sessions (never ambient).',
      wrapConversationDetailChild('sqlserver', BuildSupportCompliancePredicate('sqlserver', 'c')),
      wrapConversationDetailChild('postgresql', BuildSupportCompliancePredicate('postgresql', 'c'))
    ),
    makeRecord(
      '77bdb024-9d7f-4f50-92d6-139bd7f14551',
      'UI: Agent Channel Participant Create',
      'Restricts creating AgentChannelParticipant rows to self-enrollment or existing participants / channel owners.',
      buildChannelPartCreate('sqlserver'),
      buildChannelPartCreate('postgresql')
    ),
    makeRecord(
      'b78f43de-de76-4fa3-b8f8-1bf84a11f1b7',
      'UI: Own Agent Channel Participant',
      'Restricts deleting AgentChannelParticipant rows to the participant themselves or the owning channel creator.',
      buildChannelPartOwn('sqlserver'),
      buildChannelPartOwn('postgresql')
    ),
    makeRecord(
      '16050ea0-f8da-4479-b4c8-4c7ca5a707ca',
      'UI: Own AI Prompt Runs (Create)',
      'Restricts creating standalone AI Prompt Runs to rows owned by the current user.',
      `[UserID] = '{{UserID}}'`,
      `"UserID" = '{{UserID}}'`
    ),
    makeRecord(
      'd7114066-7a70-428e-a2a4-198f7420cb17',
      'Widget Guest: Own Prompt Runs (Create)',
      'Restricts Widget Guest AI Prompt Run creation to rows owned by the current guest user (no blanket Create exemption).',
      `[UserID] = '{{UserID}}'`,
      `"UserID" = '{{UserID}}'`
    ),
    makeRecord(
      '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031',
      'UI: User Connected Accounts - Owner Rows',
      'Restricts UserConnectedAccount rows strictly to the owning user.',
      `[UserID] = '{{UserID}}'`,
      `"UserID" = '{{UserID}}'`
    ),
    makeRecord(
      'a2e5f3d9-4b78-4f62-9c83-7f5d2b0a8142',
      'UI: User Work Surface Preferences - Owner Rows',
      'Restricts UserWorkSurfacePreference rows strictly to the owning user.',
      `[UserID] = '{{UserID}}'`,
      `"UserID" = '{{UserID}}'`
    ),
    makeRecord(
      'b3f604ea-5c89-4073-ad94-806e3c1b9253',
      'UI: Work Activities - Owner Rows',
      'Restricts WorkActivity rows strictly to the owning user with zero administrator read path.',
      `[OwnerUserID] = '{{UserID}}'`,
      `"OwnerUserID" = '{{UserID}}'`
    ),
    makeRecord(
      'dc53835a-6798-4d76-9bcb-1b16b393f49e',
      'UI: User Connected Account Bindings - Owner Rows',
      'Restricts UserConnectedAccountBinding rows strictly to the owning user.',
      `[UserID] = '{{UserID}}'`,
      `"UserID" = '{{UserID}}'`
    ),
  ];
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TARGET_FILE = path.join(__dirname, '.sensitive-entity-rls-filters.json');

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const generated = BuildSensitiveRLSFilterRecords();
  if (process.argv.includes('--check')) {
    const existing = JSON.parse(fs.readFileSync(TARGET_FILE, 'utf8')).map(({ fields, primaryKey }) => ({
      fields,
      primaryKey: { ID: String(primaryKey?.ID ?? '').toUpperCase() },
    }));
    const expectedStr = `${JSON.stringify(generated, null, 2)}\n`;
    const actualStr = `${JSON.stringify(existing, null, 2)}\n`;
    if (actualStr !== expectedStr) {
      console.error(
        'ERROR: metadata/row-level-security-filters/.sensitive-entity-rls-filters.json is out of sync with generate-sensitive-rls-filters.mjs.\n' +
          'Run: node metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs'
      );
      process.exit(1);
    }
    console.log('OK: .sensitive-entity-rls-filters.json matches generate-sensitive-rls-filters.mjs.');
  } else {
    const existingSyncById = new Map();
    try {
      const existingRaw = fs.readFileSync(TARGET_FILE, 'utf8');
      for (const rec of JSON.parse(existingRaw)) {
        if (rec?.primaryKey?.ID && rec?.sync) {
          existingSyncById.set(String(rec.primaryKey.ID).toUpperCase(), rec.sync);
        }
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        throw err;
      }
    }
    const merged = generated.map((rec) => {
      const existingSync = existingSyncById.get(rec.primaryKey.ID);
      return existingSync ? { ...rec, sync: existingSync } : rec;
    });
    fs.writeFileSync(TARGET_FILE, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    console.log(`Wrote ${TARGET_FILE} (${generated.length} filter records).`);
  }
}
