#!/usr/bin/env node
/**
 * Single-source Slice 4 Record Access RLS generator for:
 *   1. `metadata/row-level-security-filters/conversation-rls-targets.mjs`
 *      (zero @memberjunction/* imports, consumed by generate-sensitive-rls-filters.mjs)
 *   2. `metadata/row-level-security-filters/.artifact-file-rls-filters.json` (0001..0024)
 *   3. `metadata/row-level-security-filters/.artifact-renditions-rls-filters.json`
 *   4. `metadata/row-level-security-filters/.core-pg-rls-variants.json`
 *   5. `metadata-optional/integration-test/row-level-security-filters/.integration-test-rls-filters.json`
 *
 * Compiles templates via `@memberjunction/code-gen-lib` (`GeneratePolymorphicAttachmentFilter`,
 * `BuildLegacyRowFilterTargetsFromEntities`, `CompileRecordGrantAccessPredicate`), verifies
 * `CheckPolymorphicAttachmentTemplates` and `VerifyLiveAnchorCutover` across both SQL Server
 * and PostgreSQL metadata, and fails cleanly in `--check` mode on any drift.
 *
 * Usage:
 *   node metadata/row-level-security-filters/generate-core-record-access-filters.mjs
 *   node metadata/row-level-security-filters/generate-core-record-access-filters.mjs --check
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CORE_ENTITY_SNAPSHOT, CORE_FILTER_SNAPSHOT } from './core-rls-snapshot.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const { EntityInfo, RowLevelSecurityFilterInfo, SHARED_ANONYMOUS_USER_ID } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'packages/MJCore/dist/index.js')).href
);
const { NormalizeUUID, UUIDsEqual } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'packages/MJGlobal/dist/index.js')).href
);
const {
  BuildLegacyRowFilterTargetsFromEntities,
  CheckPolymorphicAttachmentTemplates,
  CompileRecordGrantAccessPredicate,
  GeneratePolymorphicAttachmentFilter,
  VerifyLiveAnchorCutover,
} = await import(
  pathToFileURL(path.join(REPO_ROOT, 'packages/CodeGenLib/dist/index.js')).href
);

const { ScreenRoleRowFilterText } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'packages/MJCoreEntitiesServer/dist/index.js')).href
);

const ANON_UPPER = SHARED_ANONYMOUS_USER_ID.toUpperCase();
const RENDITION_FILTER_ID = 'FDD55674-8311-45E9-8826-08E6C6214249';
const AGENT_CHANNEL_TYPE_ID = '09E7A069-DB29-4329-BB29-4DF8CB998D94';

const RECORD_GRANT_NAMES = new Set([
  'MJ: Projects',
  'MJ: Collections',
  'MJ: Conversations',
  'MJ: Comments',
  'MJ: Field Suggestions',
  'MJ: Notetaker Sessions',
  'MJ: Transcripts',
  'MJ: Artifacts',
  'MJ: Files',
  // Graduated simple owner / broadcast entities (declarative EntityAccessPolicy + RecordAccessGrant triggers)
  'MJ: AI Agent Runs',
  'MJ: AI Agent Sessions',
  'MJ: AI Agent User Policies',
  'MJ: Notetaker Templates',
  'MJ: User Applications',
  'MJ: User Connected Accounts',
  'MJ: User Connected Account Bindings',
  'MJ: User Favorites',
  'MJ: User Notification Preferences',
  'MJ: User Notifications',
  'MJ: User Record Logs',
  'MJ: User Settings',
  'MJ: User Work Surface Preferences',
  'MJ: Work Activities',
  'MJ: Workspaces',
]);

const NEW_LEGACY_NAMES = new Set([
  'MJ: File Entity Record Links',
  'MJ: Record Artifacts',
  'MJ: Artifact Versions',
  'MJ: Artifact Version Attributes',
  'MJ: Artifact Permissions',
  'MJ: Collection Permissions',
  'MJ: Collection Artifacts',
]);

const EXCLUDE_COMMON_CHILD_NAMES = [
  'MJ: Identity Claims',
  'MJ: Agent Channels',
  'MJ: Agent Channel Participants',
  'MJ: Conversation Details',
  'MJ: Conversation Artifacts',
  'MJ: Conversation Branches',
  'MJ: Conversation Detail Artifacts',
  'MJ: Conversation Detail Attachments',
  'MJ: Conversation Detail Ratings',
  'MJ: Conversation Skills',
  'MJ: AI Agent Requests',
  'MJ: AI Agent Run Steps',
  'MJ: AI Agent Session Channels',
  'MJ: AI Agent User Policy Communication Channels',
  'MJ: Artifact Versions',
  'MJ: Artifact Version Attributes',
  'MJ: Artifact Permissions',
  'MJ: Collection Artifacts',
  'MJ: Collection Permissions',
  'MJ: File Entity Record Links',
  'MJ: Record Artifacts',
  'MJ: Graph Permissions',
  'MJ: Graph Concepts',
  'MJ: Graph Edges',
  'MJ: Graph Links',
  'MJ: Rubric Evaluation Scores',
  'MJ: Notetaker Notes',
  'MJ: Notetaker Session Participants',
  'MJ: Transcription Runs',
  'MJ: Transcript Segments',
];

/**
 * Widget Guest read filters that query `[__mj].[Conversation]` directly. Excluding these
 * filter IDs (instead of the entire AI Agent entity family) keeps `MJ: AI Agent Runs` and its
 * sibling `UI` LegacyRowFilter targets enforceable inline on anchored Conversations without
 * introducing a self-referencing `Conversation` cycle (SQL Server error 33503).
 */
const CONVERSATION_SELF_REF_FILTER_IDS = new Set([
  '48078109-e006-456d-a877-f254ea447b34', // Widget Guest: Own Agent Runs
  '1e0e85cd-6dae-4bec-a543-6eb68dd51bef', // Widget Guest: Own Agent Run Steps
  '269c124c-6fb8-474b-a34e-174d0d341815', // Widget Guest: Own Prompt Runs
  'b1e7c0a2-3d4f-4a5b-8c6d-7e8f9a0b1c2d', // Widget Guest: Own Agent Sessions
  'c2f8d1b3-4e5a-4b6c-9d7e-8f0a1b2c3d4e', // Widget Guest: Own Agent Session Channels
]);

const EXTRA_COMPUTED_FIELDS = new Map([
  ['mj: conversations', [{ Name: 'LinkedRecordUUID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', IsVirtual: true, IsComputed: true }]],
  ['mj: artifacts', [{ Name: 'DelegateRecordUUID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', IsVirtual: true, IsComputed: true }]],
  ['mj: record artifacts', [{ Name: 'RecordUUID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', IsVirtual: true, IsComputed: true }]],
  ['mj: file entity record links', [{ Name: 'RecordUUID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', IsVirtual: true, IsComputed: true }]],
  ['mj: collection artifacts', [{ Name: 'ArtifactID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', IsVirtual: false, IsComputed: false }]],
]);

/**
 * Who may see an AI agent — the same rule the TypeScript evaluator applies
 * (`ComputeDirectAIAgentPermissions`): the agent's owner, a matching explicit grant
 * (`Everyone` for non-anonymous users, the user, or one of the user's roles), an Owner-type user,
 * or the System user. An agent with no grant rows is visible to none of the grant branches.
 * The Everyone branch checks the user through a `User` row (`[eu].[ID] = '{{UserID}}'`) because
 * the RLS compiler only enforces a token natively when it is compared with a column; a token
 * compared with a literal would leave every filter embedding this rule application-enforced.
 * Kept identical to the `UserAccessibleAIAgents` filter in `.agent-instance-rls-filters.json`.
 */
const AGENT_ACCESS_FILTER_SS = `([OwnerUserID] = '{{UserID}}' OR [ID] IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N'Everyone' AND EXISTS (SELECT 1 FROM [__mj].[User] [eu] WHERE [eu].[ID] = '{{UserID}}' AND [eu].[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' AND '{{IsAnonymous}}' <> '1')) OR [ap].[UserID] = '{{UserID}}' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = '{{UserID}}'))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] WHERE [u].[ID] = '{{UserID}}' AND '{{IsAnonymous}}' <> '1' AND (LTRIM(RTRIM([u].[Type])) = 'Owner' OR [u].[ID] = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')))`;
const AGENT_ACCESS_FILTER_PG = `("OwnerUserID" = '{{UserID}}' OR "ID" IN (SELECT ap."AgentID" FROM "__mj"."AIAgentPermission" ap WHERE ap."AgentID" IS NOT NULL AND (ap."CanView" = TRUE OR ap."CanRun" = TRUE OR ap."CanEdit" = TRUE OR ap."CanDelete" = TRUE OR ap."CanInstantiate" = TRUE) AND ((ap."Type" = 'Everyone' AND EXISTS (SELECT 1 FROM "__mj"."User" eu WHERE eu."ID" = '{{UserID}}' AND eu."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008' AND '{{IsAnonymous}}' <> '1')) OR ap."UserID" = '{{UserID}}' OR ap."RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = '{{UserID}}'))) OR EXISTS (SELECT 1 FROM "__mj"."User" u WHERE u."ID" = '{{UserID}}' AND '{{IsAnonymous}}' <> '1' AND (BTRIM(u."Type") = 'Owner' OR u."ID" = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')))`;

/**
 * Legacy filters rewritten onto base tables with verified PostgreSQL PlatformVariants
 * so every LegacyRowFilter target classifies Native / Native across SQL Server & PostgreSQL.
 */
const FILTER_REWRITES = new Map([
  [
    '6fce5955-49d9-4ad8-98e1-595efec85133',
    {
      SqlServer: AGENT_ACCESS_FILTER_SS,
      Postgres: AGENT_ACCESS_FILTER_PG,
    },
  ],
  [
    'c04bcfb7-b880-44a6-9d6e-1633a4d03469',
    {
      SqlServer: `[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = '{{UserID}}')`,
      Postgres: `"RoleID" IN (SELECT ur."RoleID" FROM "__mj"."UserRole" ur WHERE ur."UserID" = '{{UserID}}')`,
    },
  ],
  [
    'b0b439a8-c355-4995-8168-6ee805f32a7a',
    {
      SqlServer: `[AgentSessionID] IN (SELECT [s].[ID] FROM [__mj].[AIAgentSession] [s] WHERE [s].[UserID] = '{{UserID}}')`,
      Postgres: `"AgentSessionID" IN (SELECT s."ID" FROM "__mj"."AIAgentSession" s WHERE s."UserID" = '{{UserID}}')`,
    },
  ],
  [
    'a4c4e680-8bbf-48b2-b77a-2df120a5e469',
    {
      SqlServer: `[UserID] = '{{UserID}}'`,
      Postgres: `"UserID" = '{{UserID}}'`,
    },
  ],
  [
    'b3717817-e88c-4c79-87d8-0c2d4b869873',
    {
      SqlServer: `[UserID] = '{{UserID}}'`,
      Postgres: `"UserID" = '{{UserID}}'`,
    },
  ],
  [
    '79c954bc-d56b-495d-bce1-415d763be4bb',
    {
      SqlServer: `[UserID] = '{{UserID}}'`,
      Postgres: `"UserID" = '{{UserID}}'`,
    },
  ],
  [
    'e5eec668-2a81-46c2-ab14-d878b8e9a8cc',
    {
      SqlServer: `[OriginatingAgentRunID] IN (SELECT [ar].[ID] FROM [__mj].[AIAgentRun] [ar] INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [ar].[ConversationID] WHERE [c].[ExternalID] = '{{ScopeResourceID}}' AND [c].[__mj_DeletedAt] IS NULL)`,
      Postgres: `"OriginatingAgentRunID" IN (SELECT ar."ID" FROM "__mj"."AIAgentRun" ar INNER JOIN "__mj"."Conversation" c ON c."ID" = ar."ConversationID" WHERE c."ExternalID" = '{{ScopeResourceID}}' AND c."__mj_DeletedAt" IS NULL)`,
    },
  ],
  [
    'c2f8d1b3-4e5a-4b6c-9d7e-8f0a1b2c3d4e',
    {
      SqlServer: `[AgentSessionID] IN (SELECT [s].[ID] FROM [__mj].[AIAgentSession] [s] INNER JOIN [__mj].[Conversation] [c] ON [c].[ID] = [s].[ConversationID] WHERE [c].[ExternalID] = '{{ScopeResourceID}}' AND [c].[__mj_DeletedAt] IS NULL)`,
      Postgres: `"AgentSessionID" IN (SELECT s."ID" FROM "__mj"."AIAgentSession" s INNER JOIN "__mj"."Conversation" c ON c."ID" = s."ConversationID" WHERE c."ExternalID" = '{{ScopeResourceID}}' AND c."__mj_DeletedAt" IS NULL)`,
    },
  ],
  [
    'b1e7c0a2-3d4f-4a5b-8c6d-7e8f9a0b1c2d',
    {
      SqlServer: `[ConversationID] IN (SELECT [c].[ID] FROM [__mj].[Conversation] [c] WHERE [c].[ExternalID] = '{{ScopeResourceID}}' AND [c].[__mj_DeletedAt] IS NULL)`,
      Postgres: `"ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = '{{ScopeResourceID}}' AND c."__mj_DeletedAt" IS NULL)`,
    },
  ],
  [
    '71ea442f-ed8e-46e9-9ac4-6c8d8f919d73',
    {
      SqlServer: `[ConversationID] IN (SELECT [c].[ID] FROM [__mj].[Conversation] [c] WHERE [c].[ExternalID] = '{{ScopeResourceID}}' AND [c].[__mj_DeletedAt] IS NULL)`,
      Postgres: `"ConversationID" IN (SELECT c."ID" FROM "__mj"."Conversation" c WHERE c."ExternalID" = '{{ScopeResourceID}}' AND c."__mj_DeletedAt" IS NULL)`,
    },
  ],
  [
    'd3a9e2c4-5f6b-4c7d-ae8f-9a0b1c2d3e4f',
    {
      SqlServer: `[ID] IN (SELECT [cwi].[PinnedAgentID] FROM [__mj].[ConversationWidgetInstance] [cwi] WHERE [cwi].[Status] = N'Active' AND [cwi].[PinnedAgentID] IS NOT NULL)`,
      Postgres: `"ID" IN (SELECT cwi."PinnedAgentID" FROM "__mj"."ConversationWidgetInstance" cwi WHERE cwi."Status" = 'Active' AND cwi."PinnedAgentID" IS NOT NULL)`,
    },
  ],
  [
    '92d0f486-f9e2-4916-a9e5-177024b6cb8c',
    {
      SqlServer: `[OwnerUserID] = '{{UserID}}'`,
      Postgres: `"OwnerUserID" = '{{UserID}}'`,
    },
  ],
]);

/**
 * Metadata definitions for migration-seeded filters added/updated in `.core-pg-rls-variants.json`.
 * Note: Phase-1 sensitive RLS filters (`B3717817`, `B0B439A8`, `A4C4E680`, `92D0F486`, `E5EEC668`,
 * `C2F8D1B3`, `B1E7C0A2`) are owned by `.phase1-sensitive-rls-filters.json` and excluded here so
 * `mj sync push` never sees duplicate primary keys across files.
 */
const PHASE1_OWNED_FILTER_IDS = new Set([
  'B3717817-E88C-4C79-87D8-0C2D4B869873',
  'B0B439A8-C355-4995-8168-6EE805F32A7A',
  'A4C4E680-8BBF-48B2-B77A-2DF120A5E469',
  '92D0F486-F9E2-4916-A9E5-177024B6CB8C',
  'E5EEC668-2A81-46C2-AB14-D878B8E9A8CC',
  'C2F8D1B3-4E5A-4B6C-9D7E-8F0A1B2C3D4E',
  'B1E7C0A2-3D4F-4A5B-8C6D-7E8F9A0B1C2D',
]);

const CORE_PG_VARIANT_EXTRA_META = [
  {
    ID: 'C04BCFB7-B880-44A6-9D6E-1633A4D03469',
    Name: 'Magic Link: Own Application Roles',
    Description:
      "Restricts Application Roles to rows for roles the current user actually holds (Application Roles has no UserID column, so it scopes via the user's roles). Attached to the Magic Link Baseline role's read permission on Application Roles so a magic-link guest can confirm its role can reach its app without reading every application's role grants.",
  },
  {
    ID: '71EA442F-ED8E-46E9-9AC4-6C8D8F919D73',
    Name: 'Widget Guest: Own Conversation Skills',
    Description:
      'Limits a public web-widget guest to the MJ: Conversation Skills of its own session Conversation, the one whose ExternalID equals the per-session scope ({{ScopeResourceID}}) on the signed guest token. Attached to the Widget Guest role\'s read and update permission on MJ: Conversation Skills.',
  },
  {
    ID: 'D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F',
    Name: 'Widget Guest: Widget-Pinned Agents',
    Description:
      'Restricts a public web-widget guest to reading ONLY the agents pinned to an active widget instance (the agents intentionally exposed to the public), never the full internal agent roster. Attached to the Widget Guest role\'s read permission on MJ: AI Agents so the client-side ConversationsRuntime can resolve the pinned agent without exposing other agents.',
  },
];

function hydrateEntities(platform) {
  return CORE_ENTITY_SNAPSHOT.map((rec) => {
    const id = platform === 'postgresql' && rec.PostgresID ? rec.PostgresID : rec.ID;
    const fields = rec.Fields.map(([Name, Type, isPk, isVirt, isComp]) => ({
      Name,
      Type,
      IsPrimaryKey: isPk === 1,
      IsVirtual: isVirt === 1,
      IsComputed: isComp === 1,
    }));
    for (const extra of EXTRA_COMPUTED_FIELDS.get(rec.Name.toLowerCase()) ?? []) {
      if (!fields.some((f) => f.Name === extra.Name)) {
        fields.push(extra);
      }
    }
    const perms = rec.Perms.map(([RoleID, Role, ReadRLSFilterID]) => ({
      EntityID: id,
      RoleID,
      Role,
      CanRead: true,
      ReadRLSFilterID,
      Type: 'Allow',
    }));
    return new EntityInfo({
      ID: id,
      Name: rec.Name,
      SchemaName: rec.SchemaName,
      BaseTable: rec.BaseTable,
      BaseView: `vw${rec.BaseTable}s`,
      Status: rec.Status,
      VirtualEntity: rec.VirtualEntity,
      RecordAccessModel: RECORD_GRANT_NAMES.has(rec.Name)
        ? 'RecordGrant'
        : NEW_LEGACY_NAMES.has(rec.Name)
          ? 'LegacyRowFilter'
          : rec.RecordAccessModel,
      HasContainmentClosure: rec.Name === 'MJ: Artifacts' || rec.Name === 'MJ: Collections',
      EntityFields: fields,
      EntityPermissions: perms,
    });
  });
}

/** Runs the check that saving the filter runs, so a refused filter fails here and not in `mj sync push`. */
function assertFilterCanBeSaved(name, sqlserverExpr, platformVariants) {
  const texts = { sqlserver: sqlserverExpr, ...JSON.parse(platformVariants).FilterText };
  for (const [platform, text] of Object.entries(texts)) {
    const errors = ScreenRoleRowFilterText(text);
    assert.equal(errors.length, 0, `'${name}' (${platform}) would be refused on save: ${errors.join('; ')}`);
  }
}

function makeFilterRecord(id, name, description, sqlserverExpr, postgresExpr, platformVariantsOverride = null) {
  const platformVariants =
    platformVariantsOverride ??
    JSON.stringify({
      FilterText: { postgresql: postgresExpr },
      _meta: { translatedBy: 'generator', sourceDialect: 'sqlserver', verified: true },
    });
  assertFilterCanBeSaved(name, sqlserverExpr, platformVariants);
  return {
    fields: {
      Name: name,
      Description: description,
      FilterText: sqlserverExpr,
      PlatformVariants: platformVariants,
    },
    primaryKey: { ID: id.toUpperCase() },
  };
}

export async function BuildSlice4CoreFilterOutputs() {
  const ssEntities = hydrateEntities('sqlserver');
  const pgEntities = hydrateEntities('postgresql');

  const ssIdByName = new Map(ssEntities.map((e) => [e.Name.trim().toLowerCase(), e.ID.toUpperCase()]));
  const pgIdByName = new Map(pgEntities.map((e) => [e.Name.trim().toLowerCase(), e.ID.toUpperCase()]));
  const idFor = (map, name) => {
    const val = map.get(name.trim().toLowerCase());
    assert.ok(val, `Missing entity '${name}' in snapshot`);
    return val;
  };

  const filterMap = new Map(
    CORE_FILTER_SNAPSHOT.map((f) => [NormalizeUUID(f.ID), new RowLevelSecurityFilterInfo(f)])
  );
  for (const [fid, ov] of FILTER_REWRITES.entries()) {
    const existing = filterMap.get(fid);
    if (existing) {
      filterMap.set(
        fid,
        new RowLevelSecurityFilterInfo({
          ...existing,
          FilterText: ov.SqlServer,
          PlatformVariants: JSON.stringify({
            FilterText: { postgresql: ov.Postgres },
            _meta: { translatedBy: 'generator', sourceDialect: 'sqlserver', verified: true },
          }),
        })
      );
    }
  }

  const excludeIds = (names, extra = []) => {
    const out = [];
    for (const n of [...names, ...extra]) {
      const s = ssIdByName.get(n.toLowerCase());
      const p = pgIdByName.get(n.toLowerCase());
      if (s) out.push(s.toUpperCase());
      if (p && p.toUpperCase() !== s?.toUpperCase()) out.push(p.toUpperCase());
    }
    return [...new Set(out)];
  };

  const CONV_EXCLUDES = excludeIds(EXCLUDE_COMMON_CHILD_NAMES, [
    'MJ: Conversations',
    'MJ: Comments',
    'MJ: Field Suggestions',
    'MJ: Artifact Renditions',
  ]);
  const ART_EXCLUDES_READ = excludeIds(EXCLUDE_COMMON_CHILD_NAMES, ['MJ: Artifacts', 'MJ: Artifact Renditions']);
  const ART_EXCLUDES_CREATE = excludeIds(EXCLUDE_COMMON_CHILD_NAMES, ['MJ: Artifact Renditions']);
  const FILE_EXCLUDES = excludeIds(['MJ: Files', ...EXCLUDE_COMMON_CHILD_NAMES]);
  const REC_ART_EXCLUDES = excludeIds(EXCLUDE_COMMON_CHILD_NAMES, ['MJ: Artifacts', 'MJ: Artifact Renditions']);

  const anonOwnerGuardSs = (col) => `([${col}] = '{{UserID}}' AND [${col}] <> '${ANON_UPPER}' AND '{{IsAnonymous}}' <> '1')`;
  const anonOwnerGuardPg = (col) => `("${col}" = '{{UserID}}' AND "${col}" <> '${ANON_UPPER}' AND '{{IsAnonymous}}' <> '1')`;

  const buildLegacy = (excl, filterOverrides = FILTER_REWRITES) =>
    BuildLegacyRowFilterTargetsFromEntities({
      Entities: ssEntities,
      FiltersById: filterMap,
      ExcludeEntityIds: new Set(excl.map(NormalizeUUID)),
      ExcludeFilterIds: CONVERSATION_SELF_REF_FILTER_IDS,
      FilterOverrides: filterOverrides,
      SqlServerEntityIdsByName: ssIdByName,
      PostgresEntityIdsByName: pgIdByName,
    });

  const convLegacy = buildLegacy(CONV_EXCLUDES);
  const artLegacyRead = buildLegacy(ART_EXCLUDES_READ);
  const artLegacyCreate = buildLegacy(ART_EXCLUDES_CREATE);
  const recArtLegacy = buildLegacy(REC_ART_EXCLUDES);

  const SS_NS_ID = idFor(ssIdByName, 'MJ: Notetaker Sessions');
  const PG_NS_ID = idFor(pgIdByName, 'MJ: Notetaker Sessions');
  const COLL_ID = idFor(ssIdByName, 'MJ: Collections');
  const ART_ID = idFor(ssIdByName, 'MJ: Artifacts');
  const CONV_ID = idFor(ssIdByName, 'MJ: Conversations');
  const PROJ_ID = idFor(ssIdByName, 'MJ: Projects');
  const FILE_ID = idFor(ssIdByName, 'MJ: Files');
  const FERL_ID = idFor(ssIdByName, 'MJ: File Entity Record Links');
  const REC_ART_ID = idFor(ssIdByName, 'MJ: Record Artifacts');

  const CONVERSATION_SPEC = {
    FilterID: '3B30EC22-0E54-45F1-9F3A-A6B7100662A4',
    FilterName: 'UI: Accessible Conversations',
    AnchorEntityID: CONV_ID,
    AnchorTableName: 'Conversation',
    DirectOwnerField: 'UserID',
    DirectNonAnchoredGuardColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
    LinkTableSchema: '__mj',
    LinkTableName: 'Conversation',
    IsSelfAnchoredLink: true,
    SelfAnchorConditionColumn: 'AnchorType',
    TargetEntityIDColumn: 'LinkedEntityID',
    TargetRecordIDColumn: 'LinkedRecordID',
    TargetRecordUUIDColumn: 'LinkedRecordUUID',
    FolderInheritSpec: {
      FolderEntityID: PROJ_ID,
      FolderIDColumn: 'ProjectID',
      ParentExclusionColumn: 'ParentID',
      OptInJsonColumn: 'AdditionalData',
      OptInTrueSpellings: [
        '"inheritfolderaccess":true',
        '"inheritfolderaccess": true',
        '"inheritfolderaccess":"true"',
        '"inheritfolderaccess": "true"',
        '"inheritfolderaccess":1',
        '"inheritfolderaccess": 1',
      ],
      ExcludeTypeColumn: 'TypeID',
      ExcludeTypeValue: AGENT_CHANNEL_TYPE_ID,
      ExcludeAnchoredColumns: ['AnchorType', 'LinkedEntityID', 'LinkedRecordID'],
    },
    ExcludeTargetEntityIDs: CONV_EXCLUDES,
    LegacyRowFilterTargets: convLegacy,
  };

  const ARTIFACT_COLLECTION_SPEC = {
    CollectionEntityID: COLL_ID,
    JunctionSchema: '__mj',
    JunctionTable: 'CollectionArtifact',
    JunctionCollectionIDColumn: 'CollectionID',
    JunctionDirectTargetIDColumn: 'ArtifactID',
    IncludeContainmentAncestors: true,
    GuardColumnsAnyNull: ['DelegateEntityID', 'DelegateRecordID'],
    DeferDelegate: {
      DelegateEntityIDColumn: 'DelegateEntityID',
      DelegateRecordUUIDColumn: 'DelegateRecordUUID',
      DelegateEntityID: SS_NS_ID,
      PostgresDelegateEntityID: PG_NS_ID,
      TargetSchema: '__mj',
      TargetTable: 'NotetakerSession',
      TargetPKColumn: 'ID',
      VisibilityField: 'VisibilityScope',
      DeferValues: ['Shared'],
    },
  };

  const makeArtifactSpec = (opts = {}) => ({
    ...(opts.filterId ? { FilterID: opts.filterId } : {}),
    ...(opts.filterName ? { FilterName: opts.filterName } : {}),
    AnchorEntityID: ART_ID,
    AnchorTableName: 'Artifact',
    ...(opts.operation ? { Operation: opts.operation } : {}),
    ...(opts.mode ? { Mode: opts.mode } : {}),
    ...(opts.defaultDelegateShareOwnerColumn
      ? { DefaultDelegateShareOwnerColumn: opts.defaultDelegateShareOwnerColumn }
      : {}),
    DirectOwnerField: opts.skipDirectOwner ? null : 'UserID',
    DirectNonAnchoredGuardColumns: ['DelegateEntityID', 'DelegateRecordID'],
    LinkTableSchema: '__mj',
    LinkTableName: 'Artifact',
    IsSelfAnchoredLink: true,
    TargetEntityIDColumn: 'DelegateEntityID',
    TargetRecordIDColumn: 'DelegateRecordID',
    TargetRecordUUIDColumn: 'DelegateRecordUUID',
    UseContainmentOnAnchor: true,
    ExcludeTargetEntityIDs: opts.allowSelfTarget ? ART_EXCLUDES_CREATE : ART_EXCLUDES_READ,
    LegacyRowFilterTargets: opts.omitLegacyTargets ? [] : opts.allowSelfTarget ? artLegacyCreate : artLegacyRead,
    ...(opts.omitCollection ? {} : { CollectionMembershipSpec: ARTIFACT_COLLECTION_SPEC }),
    ...(opts.outerAlias ? { OuterTableAlias: opts.outerAlias } : {}),
  });

  const ART_SPEC_READ = makeArtifactSpec({
    filterId: '4A10F2E1-6C11-4A10-9F11-111111110001',
    filterName: 'UI: Accessible Artifacts',
  });
  const ART_SPEC_CREATE = makeArtifactSpec({
    filterId: '4A10F2E1-6C11-4A10-9F11-111111110011',
    filterName: 'UI: Artifacts - Create Own or Editable Delegate',
    operation: 'Update',
    mode: 'CreateOwnOrEditableDelegate',
    allowSelfTarget: true,
    omitCollection: true,
  });
  const ART_SPEC_UPDATE = makeArtifactSpec({
    filterId: '4A10F2E1-6C11-4A10-9F11-111111110012',
    filterName: 'UI: Artifacts - Editable Rows',
    operation: 'Update',
  });
  const ART_SPEC_DELETE = makeArtifactSpec({
    filterId: '4A10F2E1-6C11-4A10-9F11-111111110013',
    filterName: 'UI: Artifacts - Deletable Rows',
    operation: 'Delete',
  });

  // Compact ArtifactRendition predicate (without nested LegacyRowFilterTargets) for File / FileEntityRecordLink
  // inline embedding so sidecar files linked to renditions honor collection, containment, and delegate
  // RecordGrant/Catalog access while staying within SQL Server barrier-helper ceilings.
  //
  // ContainsRestrictedData / DataPolicyJSON governance note:
  // Read-time SQL RLS intentionally mirrors parent artifact readability (so grantees explicitly authorized
  // via DataPolicyJSON / PublisherPolicy.AllowWidening can view and stream shared cuts). Enforcement of
  // ContainsRestrictedData=1 and DataPolicyJSON occurs server-side at EVERY write-time exposure boundary:
  //   1. MJArtifactRenditionEntityServer (blocks attaching restricted renditions onto artifacts with
  //      unentitled/broad existing readers and blocks stripping restriction flags/policies),
  //   2. MJArtifactPermissionEntityServer (direct artifact share widening),
  //   3. MJCollectionArtifactEntityServer (adding restricted artifacts to collections),
  //   4. MJCollectionPermissionEntityServer (collection share widening across descendant artifacts),
  //   5. MJCollectionEntityServer (reparenting collections holding restricted artifacts),
  //   6. MJArtifactEntityServer (ownership transfer and polymorphic delegation on restricted artifacts),
  //   7. CreateGuestShareLinkServerOperation (anonymous external guest links).
  const artNoLegacyAliasRead = GeneratePolymorphicAttachmentFilter(
    makeArtifactSpec({ outerAlias: 'a', omitLegacyTargets: true })
  );
  const fileFilterOverrides = new Map(FILTER_REWRITES);
  fileFilterOverrides.set(NormalizeUUID(RENDITION_FILTER_ID), {
    SqlServer: `(${anonOwnerGuardSs('RequestedByUserID')} OR EXISTS (SELECT 1 FROM [__mj].[ArtifactVersion] [av] INNER JOIN [__mj].[Artifact] [a] ON [a].[ID] = [av].[ArtifactID] WHERE ([av].[ID] = [SourceArtifactVersionID] OR [av].[ID] = [OutputArtifactVersionID]) AND (${artNoLegacyAliasRead.SqlServerFilterText})))`,
    Postgres: `(${anonOwnerGuardPg('RequestedByUserID')} OR EXISTS (SELECT 1 FROM "__mj"."ArtifactVersion" av INNER JOIN "__mj"."Artifact" a ON a."ID" = av."ArtifactID" WHERE (av."ID" = "SourceArtifactVersionID" OR av."ID" = "OutputArtifactVersionID") AND (${artNoLegacyAliasRead.PostgresFilterText})))`,
  });
  const fileLegacy = buildLegacy(FILE_EXCLUDES, fileFilterOverrides);

  // "UI: Accessible Files" reaches a linked rendition's artifacts through FILE_TO_ARTIFACT_PATHS, so its own
  // rendition entry only needs the requester. RENDITION_ROLE_GATE keeps the role test that entry applied.
  const RENDITION_ID = idFor(ssIdByName, 'MJ: Artifact Renditions');
  const RENDITION_ROLE_GATE = {
    EntityID: RENDITION_ID,
    PostgresEntityID: idFor(pgIdByName, 'MJ: Artifact Renditions'),
    ReadRLSFilterID: RENDITION_FILTER_ID,
  };
  const renditionTarget = fileLegacy.find((t) => UUIDsEqual(t.EntityID, RENDITION_ID));
  assert.deepEqual(
    renditionTarget?.RoleFilters?.map((rf) => NormalizeUUID(rf.FilterID)),
    [NormalizeUUID(RENDITION_FILTER_ID)],
    "RENDITION_ROLE_GATE covers one read filter on 'MJ: Artifact Renditions'; its role permissions now use others"
  );
  const fileOwnFilterOverrides = new Map(fileFilterOverrides);
  fileOwnFilterOverrides.set(NormalizeUUID(RENDITION_FILTER_ID), {
    SqlServer: anonOwnerGuardSs('RequestedByUserID'),
    Postgres: anonOwnerGuardPg('RequestedByUserID'),
  });
  const fileOwnLegacy = buildLegacy(FILE_EXCLUDES, fileOwnFilterOverrides);

  const FILE_LINK_SPEC = {
    FilterID: '4A10F2E1-6C11-4A10-9F11-111111110008',
    FilterName: 'UI: Accessible File Entity Record Links',
    AnchorEntityID: FERL_ID,
    IsJunctionLinkAnchor: true,
    LinkTableSchema: '__mj',
    LinkTableName: 'FileEntityRecordLink',
    IsSelfAnchoredLink: true,
    TargetEntityIDColumn: 'EntityID',
    TargetRecordIDColumn: 'RecordID',
    TargetRecordUUIDColumn: 'RecordUUID',
    ExcludeTargetEntityIDs: FILE_EXCLUDES,
    LegacyRowFilterTargets: fileLegacy,
  };

  const hop = (TableName, Alias, MatchColumn, NextColumns, filterEntityId) => ({
    SchemaName: '__mj',
    TableName,
    Alias,
    MatchColumn,
    NextColumns,
    ...(filterEntityId ? { FilterColumn: 'EntityID', FilterUUID: filterEntityId } : {}),
  });
  const RENDITION_VERSION_COLUMNS = ['SourceArtifactVersionID', 'OutputArtifactVersionID'];
  const FILE_TO_ARTIFACT_PATHS = [
    { Hops: [hop('ArtifactVersion', 'av_f', 'FileID', ['ArtifactID'])] },
    { Hops: [hop('FileEntityRecordLink', 'ferl_f', 'FileID', ['RecordUUID'], ART_ID)] },
    {
      Hops: [
        hop('ArtifactRendition', 'rn_f', 'FileID', RENDITION_VERSION_COLUMNS),
        hop('ArtifactVersion', 'av_rn_f', 'ID', ['ArtifactID']),
      ],
    },
    {
      Hops: [
        hop('FileEntityRecordLink', 'ferl_rn_f', 'FileID', ['RecordUUID'], RENDITION_ID),
        hop('ArtifactRendition', 'rn_ferl_f', 'ID', RENDITION_VERSION_COLUMNS),
        hop('ArtifactVersion', 'av_ferl_f', 'ID', ['ArtifactID']),
      ],
      RoleGate: RENDITION_ROLE_GATE,
    },
  ];

  const FILE_SPEC = {
    FilterID: '4A10F2E1-6C11-4A10-9F11-111111110009',
    FilterName: 'UI: Accessible Files',
    AnchorEntityID: FILE_ID,
    AnchorTableName: 'File',
    LinkTableSchema: '__mj',
    LinkTableName: 'FileEntityRecordLink',
    LinkFKColumn: 'FileID',
    IsSelfAnchoredLink: false,
    TargetEntityIDColumn: 'EntityID',
    TargetRecordIDColumn: 'RecordID',
    TargetRecordUUIDColumn: 'RecordUUID',
    ExcludeTargetEntityIDs: FILE_EXCLUDES,
    LegacyRowFilterTargets: fileOwnLegacy,
    ExtraAccessBranches: [
      {
        Kind: 'NestedAttachmentTarget',
        OuterMatchColumn: 'ID',
        TargetSchema: '__mj',
        TargetTable: 'Artifact',
        TargetAlias: 'a_f',
        TargetPKColumn: 'ID',
        // Every route from a file to an artifact, in one branch, so PostgreSQL writes the artifact rule once.
        LinkPaths: FILE_TO_ARTIFACT_PATHS,
        TargetSpec: makeArtifactSpec({ omitLegacyTargets: true }),
      },
      {
        Kind: 'OwnerChain',
        OuterMatchColumn: 'ID',
        Hops: [
          {
            SchemaName: '__mj',
            TableName: 'ArtifactRendition',
            Alias: 'ar_own_f',
            MatchLeftColumn: 'FileID',
          },
        ],
        OwnerColumn: 'RequestedByUserID',
      },
      {
        Kind: 'NestedAttachmentTarget',
        OuterMatchColumn: 'ID',
        TargetSchema: '__mj',
        TargetTable: 'Conversation',
        TargetAlias: 'c_f',
        TargetPKColumn: 'ID',
        SoftDeleteColumn: '__mj_DeletedAt',
        DirectMatchColumns: ['RecordingFileID'],
        ViaTwoHopJoin: {
          LeafSchema: '__mj',
          LeafTable: 'ConversationDetailAttachment',
          LeafAlias: 'cda_f',
          LeafOuterFKColumn: 'FileID',
          LeafParentFKColumn: 'ConversationDetailID',
          ParentSchema: '__mj',
          ParentTable: 'ConversationDetail',
          ParentAlias: 'cd_f',
          ParentPKColumn: 'ID',
          ParentTargetFKColumn: 'ConversationID',
        },
        TargetSpec: { ...CONVERSATION_SPEC, FilterID: undefined, FilterName: undefined, LegacyRowFilterTargets: [] },
      },
      {
        Kind: 'RecordGrantTarget',
        OuterMatchColumn: 'ID',
        TargetSchema: '__mj',
        TargetTable: 'NotetakerSession',
        TargetAlias: 'ns_f',
        TargetPKColumn: 'ID',
        TargetFKColumn: 'AudioFileID',
        TargetEntityID: SS_NS_ID,
        PostgresTargetEntityID: PG_NS_ID,
      },
      {
        Kind: 'OwnerChain',
        OuterMatchColumn: 'ID',
        Hops: [
          {
            SchemaName: '__mj',
            TableName: 'AIAgentSession',
            Alias: 'aas_f',
            MatchLeftColumn: 'RecordingFileID',
          },
        ],
        OwnerColumn: 'UserID',
      },
      {
        Kind: 'OwnerChain',
        OuterMatchColumn: 'ID',
        Hops: [
          {
            SchemaName: '__mj',
            TableName: 'AIAgentRunMedia',
            Alias: 'arm_f',
            MatchLeftColumn: 'FileID',
            NextJoinColumn: 'AgentRunID',
          },
          {
            SchemaName: '__mj',
            TableName: 'AIAgentRun',
            Alias: 'ar_f',
            MatchLeftColumn: 'ID',
          },
        ],
        OwnerColumn: 'UserID',
      },
      {
        Kind: 'OwnerChain',
        OuterMatchColumn: 'ID',
        Hops: [
          {
            SchemaName: '__mj',
            TableName: 'AIPromptRunMedia',
            Alias: 'prm_f',
            MatchLeftColumn: 'FileID',
            NextJoinColumn: 'PromptRunID',
          },
          {
            SchemaName: '__mj',
            TableName: 'AIAgentRunStep',
            Alias: 'ars_f',
            MatchLeftColumn: 'TargetLogID',
            NextJoinColumn: 'AgentRunID',
            FilterEqualsColumn: 'StepType',
            FilterEqualsValue: 'Prompt',
          },
          {
            SchemaName: '__mj',
            TableName: 'AIAgentRun',
            Alias: 'ar_pf',
            MatchLeftColumn: 'ID',
          },
        ],
        OwnerColumn: 'UserID',
      },
      {
        Kind: 'OwnerChain',
        OuterMatchColumn: 'ID',
        Hops: [
          {
            SchemaName: '__mj',
            TableName: 'MeetingRecordingSegment',
            Alias: 'mrs_h',
            MatchLeftColumn: 'FileID',
            NextJoinColumn: 'MeetingID',
          },
          {
            SchemaName: '__mj',
            TableName: 'Meeting',
            Alias: 'm_mrs',
            MatchLeftColumn: 'ID',
          },
        ],
        OwnerColumn: 'HostUserID',
      },
      {
        Kind: 'OwnerChain',
        OuterMatchColumn: 'ID',
        Hops: [
          {
            SchemaName: '__mj',
            TableName: 'MeetingRecordingSegment',
            Alias: 'mrs_p',
            MatchLeftColumn: 'FileID',
            NextJoinColumn: 'MeetingID',
          },
          {
            SchemaName: '__mj',
            TableName: 'MeetingParticipant',
            Alias: 'mp_mrs',
            MatchLeftColumn: 'MeetingID',
            FilterIsNullColumn: 'BannedAt',
          },
        ],
        OwnerColumn: 'UserID',
      },
      {
        Kind: 'CatalogReadCheck',
        OuterMatchColumn: 'ID',
        TableSchema: '__mj',
        TableName: 'BrandKitAsset',
        TableAlias: 'bka_f',
        TableFKColumn: 'FileID',
        CatalogEntityID: idFor(ssIdByName, 'MJ: Brand Kit Assets'),
      },
      {
        Kind: 'CatalogReadCheck',
        OuterMatchColumn: 'ID',
        TableSchema: '__mj',
        TableName: 'ContentItem',
        TableAlias: 'ci_f',
        TableFKColumn: 'FileID',
        CatalogEntityID: idFor(ssIdByName, 'MJ: Content Items'),
      },
      {
        Kind: 'CatalogReadCheck',
        OuterMatchColumn: 'ID',
        TableSchema: '__mj',
        TableName: 'DiagnosticBundle',
        TableAlias: 'db_f',
        TableFKColumn: 'FileID',
        CatalogEntityID: idFor(ssIdByName, 'MJ: Diagnostic Bundles'),
      },
      {
        Kind: 'CatalogReadCheck',
        OuterMatchColumn: 'ID',
        TableSchema: '__mj',
        TableName: 'MLModel',
        TableAlias: 'mlm_f',
        TableFKColumn: 'ArtifactFileID',
        CatalogEntityID: idFor(ssIdByName, 'MJ: ML Models'),
      },
      {
        Kind: 'CatalogReadCheck',
        OuterMatchColumn: 'ID',
        TableSchema: '__mj',
        TableName: 'MLTrainingSnapshot',
        TableAlias: 'mts_f',
        TableFKColumns: ['MatrixFileID', 'ProvenanceFileID', 'RowManifestFileID'],
        CatalogEntityID: idFor(ssIdByName, 'MJ: ML Training Snapshots'),
      },
    ],
  };

  const RECORD_ARTIFACT_SPEC = {
    FilterID: '4A10F2E1-6C11-4A10-9F11-111111110010',
    FilterName: 'UI: Accessible Record Artifacts',
    AnchorEntityID: REC_ART_ID,
    IsJunctionLinkAnchor: true,
    LinkTableSchema: '__mj',
    LinkTableName: 'RecordArtifact',
    IsSelfAnchoredLink: true,
    TargetEntityIDColumn: 'EntityID',
    TargetRecordIDColumn: 'RecordID',
    TargetRecordUUIDColumn: 'RecordUUID',
    ExcludeTargetEntityIDs: REC_ART_EXCLUDES,
    LegacyRowFilterTargets: recArtLegacy,
    RequiredReadableTargetSpec: {
      FKColumn: 'ArtifactID',
      TargetSchema: '__mj',
      TargetTable: 'Artifact',
      TargetPKColumn: 'ID',
      TargetAlias: 'art_rq',
      TargetSpec: makeArtifactSpec({ omitLegacyTargets: true }),
    },
  };

  const convCompiled = GeneratePolymorphicAttachmentFilter(CONVERSATION_SPEC);
  const convAliasRead = GeneratePolymorphicAttachmentFilter({
    ...CONVERSATION_SPEC,
    FilterID: undefined,
    FilterName: undefined,
    OuterTableAlias: 'c',
  });
  const convAliasWrite = GeneratePolymorphicAttachmentFilter({
    ...CONVERSATION_SPEC,
    FilterID: undefined,
    FilterName: undefined,
    Operation: 'Update',
    LinkOperation: 'Read',
    FolderInheritSpec: null,
    OuterTableAlias: 'c',
  });
  const convAnchoredTargetOnly = GeneratePolymorphicAttachmentFilter({
    ...CONVERSATION_SPEC,
    FilterID: undefined,
    FilterName: undefined,
    DirectOwnerField: null,
    SkipDirectGrants: true,
    FolderInheritSpec: null,
    SelfAnchorConditionColumn: null,
  });
  const convEnt = ssEntities.find((e) => e.Name === 'MJ: Conversations');
  const convDirectUpdate = CompileRecordGrantAccessPredicate({
    Entity: convEnt,
    AllEntities: ssEntities,
    Policies: [],
    Operation: 'Update',
  });

  const nonAnchoredSs = `([AnchorType] IS NULL OR [LinkedEntityID] IS NULL OR [LinkedRecordID] IS NULL)`;
  const nonAnchoredPg = `("AnchorType" IS NULL OR "LinkedEntityID" IS NULL OR "LinkedRecordID" IS NULL)`;
  const convResolvableSs = `([UserID] = '{{UserID}}' OR (${nonAnchoredSs} AND ${convDirectUpdate.SqlServerFilterText}) OR ([AnchorType] = N'Field' AND (${convAnchoredTargetOnly.SqlServerFilterText})))`;
  const convResolvablePg = `("UserID" = '{{UserID}}' OR (${nonAnchoredPg} AND ${convDirectUpdate.PostgresFilterText}) OR ("AnchorType" = 'Field' AND (${convAnchoredTargetOnly.PostgresFilterText})))`;

  const conversationRlsTargetsMjs = [
    '/**',
    ' * Auto-generated by generate-core-record-access-filters.mjs.',
    ' * Deliberately has ZERO @memberjunction/* imports so generate-sensitive-rls-filters.mjs',
    ' * and GenericDatabaseProvider unit tests execute cleanly without dist-build coupling.',
    ' */',
    `export const CONVERSATION_READ_FILTER_SS = ${JSON.stringify(convCompiled.SqlServerFilterText)};`,
    `export const CONVERSATION_READ_FILTER_PG = ${JSON.stringify(convCompiled.PostgresFilterText)};`,
    `export const CONVERSATION_READ_PLATFORM_VARIANTS_JSON = ${JSON.stringify(convCompiled.PlatformVariantsJSON)};`,
    `export const CONVERSATION_ALIAS_READ_SS = ${JSON.stringify(convAliasRead.SqlServerFilterText)};`,
    `export const CONVERSATION_ALIAS_READ_PG = ${JSON.stringify(convAliasRead.PostgresFilterText)};`,
    `export const CONVERSATION_ALIAS_WRITE_SS = ${JSON.stringify(convAliasWrite.SqlServerFilterText)};`,
    `export const CONVERSATION_ALIAS_WRITE_PG = ${JSON.stringify(convAliasWrite.PostgresFilterText)};`,
    `export const CONVERSATION_RESOLVABLE_SS = ${JSON.stringify(convResolvableSs)};`,
    `export const CONVERSATION_RESOLVABLE_PG = ${JSON.stringify(convResolvablePg)};`,
    '',
  ].join('\n');

  const artRead = GeneratePolymorphicAttachmentFilter(ART_SPEC_READ);
  const artCreate = GeneratePolymorphicAttachmentFilter(ART_SPEC_CREATE);
  const artUpdate = GeneratePolymorphicAttachmentFilter(ART_SPEC_UPDATE);
  const artDelete = GeneratePolymorphicAttachmentFilter(ART_SPEC_DELETE);
  const artAliasRead = GeneratePolymorphicAttachmentFilter(makeArtifactSpec({ outerAlias: 'a' }));
  const artAliasUpdate = GeneratePolymorphicAttachmentFilter(makeArtifactSpec({ outerAlias: 'a', operation: 'Update' }));
  const artAliasShare = GeneratePolymorphicAttachmentFilter(
    makeArtifactSpec({ outerAlias: 'a', operation: 'Share', defaultDelegateShareOwnerColumn: 'UserID' })
  );
  const artNoColAliasRead = GeneratePolymorphicAttachmentFilter(
    makeArtifactSpec({ outerAlias: 'a', omitCollection: true })
  );
  const artNoColAliasShare = GeneratePolymorphicAttachmentFilter(
    makeArtifactSpec({
      outerAlias: 'a',
      operation: 'Share',
      skipDirectOwner: true,
      defaultDelegateShareOwnerColumn: 'UserID',
      omitCollection: true,
    })
  );
  const fileLinkCompiled = GeneratePolymorphicAttachmentFilter(FILE_LINK_SPEC);
  const fileCompiled = GeneratePolymorphicAttachmentFilter(FILE_SPEC);
  const recArtCompiled = GeneratePolymorphicAttachmentFilter(RECORD_ARTIFACT_SPEC);

  const colEnt = ssEntities.find((e) => e.Name === 'MJ: Collections');
  const colRead = CompileRecordGrantAccessPredicate({ Entity: colEnt, AllEntities: ssEntities, Policies: [], Operation: 'Read' });
  const colReadCol = CompileRecordGrantAccessPredicate({ Entity: colEnt, AllEntities: ssEntities, Policies: [], Operation: 'Read', TableAlias: 'col' });
  const colUpdate = CompileRecordGrantAccessPredicate({ Entity: colEnt, AllEntities: ssEntities, Policies: [], Operation: 'Update' });
  const colUpdateCol = CompileRecordGrantAccessPredicate({ Entity: colEnt, AllEntities: ssEntities, Policies: [], Operation: 'Update', TableAlias: 'col' });
  const colDelete = CompileRecordGrantAccessPredicate({ Entity: colEnt, AllEntities: ssEntities, Policies: [], Operation: 'Delete' });
  const colShareCol = CompileRecordGrantAccessPredicate({ Entity: colEnt, AllEntities: ssEntities, Policies: [], Operation: 'Share', TableAlias: 'col' });

  const colCreateSs = `([OwnerID] = '{{UserID}}' AND [OwnerID] <> '${ANON_UPPER}' AND '{{IsAnonymous}}' <> '1' AND ([ParentID] IS NULL OR ${colUpdate.SqlServerFilterText.replace(/\[ID\] IN \(/g, '[ParentID] IN (')}))`;
  const colCreatePg = `("OwnerID" = '{{UserID}}' AND "OwnerID" <> '${ANON_UPPER}' AND '{{IsAnonymous}}' <> '1' AND ("ParentID" IS NULL OR ${colUpdate.PostgresFilterText.replace(/"ID" IN \(/g, '"ParentID" IN (')}))`;

  // Read-time RLS for MJ: Artifact Renditions mirrors requester + parent artifact read access so
  // recipients approved under DataPolicyJSON / PublisherPolicy can read and stream shared renditions.
  // ContainsRestrictedData=1 and DataPolicyJSON are enforced write-time across MJArtifactRenditionEntityServer,
  // MJArtifactPermissionEntityServer, MJCollectionArtifactEntityServer, MJCollectionPermissionEntityServer,
  // MJCollectionEntityServer, MJArtifactEntityServer, and CreateGuestShareLinkServerOperation.
  const artifactRenditionsFilters = [
    makeFilterRecord(
      RENDITION_FILTER_ID,
      'UI: Accessible Artifact Renditions',
      'Allows UI users to read MJ: Artifact Renditions rows they requested or whose SourceArtifactVersionID or OutputArtifactVersionID belongs to an artifact accessible via owner (non-delegated), direct RecordAccessGrant, containment hierarchy, collection membership, or readable polymorphic delegate target.',
      `(${anonOwnerGuardSs('RequestedByUserID')} OR EXISTS (SELECT 1 FROM [__mj].[ArtifactVersion] [av] INNER JOIN [__mj].[Artifact] [a] ON [a].[ID] = [av].[ArtifactID] WHERE ([av].[ID] = [SourceArtifactVersionID] OR [av].[ID] = [OutputArtifactVersionID]) AND (${artAliasRead.SqlServerFilterText})))`,
      `(${anonOwnerGuardPg('RequestedByUserID')} OR EXISTS (SELECT 1 FROM "__mj"."ArtifactVersion" av INNER JOIN "__mj"."Artifact" a ON a."ID" = av."ArtifactID" WHERE (av."ID" = "SourceArtifactVersionID" OR av."ID" = "OutputArtifactVersionID") AND (${artAliasRead.PostgresFilterText})))`
    ),
  ];

  const artifactFileFilters = [
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110001',
      'UI: Accessible Artifacts',
      'Allows reading MJ: Artifacts rows via owner (non-delegated), direct RecordAccessGrant, Collection containment/permission (excluding Private/Participants Notetaker delegates), or readable polymorphic DelegateEntityID/DelegateRecordUUID targets.',
      artRead.SqlServerFilterText,
      artRead.PostgresFilterText,
      artRead.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110002',
      'UI: Accessible Collections',
      'Allows reading MJ: Collections rows via RecordAccessGrant (owner, shared CollectionPermission/AccessControlRule, public/Everyone broadcast) and Containment hierarchy inheritance.',
      colRead.SqlServerFilterText,
      colRead.PostgresFilterText
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110003',
      'UI: Accessible Artifact Versions',
      'Restricts reads of MJ: Artifact Versions to rows whose parent MJ: Artifacts record is accessible to the caller.',
      `[ArtifactID] IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE ${artAliasRead.SqlServerFilterText})`,
      `"ArtifactID" IN (SELECT a."ID" FROM "__mj"."Artifact" a WHERE ${artAliasRead.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110004',
      'UI: Accessible Artifact Version Attributes',
      'Restricts reads of MJ: Artifact Version Attributes to rows whose grandparent MJ: Artifacts record is accessible to the caller.',
      `[ArtifactVersionID] IN (SELECT [av].[ID] FROM [__mj].[ArtifactVersion] [av] INNER JOIN [__mj].[Artifact] [a] ON [a].[ID] = [av].[ArtifactID] WHERE ${artAliasRead.SqlServerFilterText})`,
      `"ArtifactVersionID" IN (SELECT av."ID" FROM "__mj"."ArtifactVersion" av INNER JOIN "__mj"."Artifact" a ON a."ID" = av."ArtifactID" WHERE ${artAliasRead.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110005',
      'UI: Accessible Artifact Permissions',
      'Restricts reads of MJ: Artifact Permissions to rows whose parent MJ: Artifacts record is accessible to the caller.',
      `[ArtifactID] IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE ${artAliasRead.SqlServerFilterText})`,
      `"ArtifactID" IN (SELECT a."ID" FROM "__mj"."Artifact" a WHERE ${artAliasRead.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110006',
      'UI: Accessible Collection Permissions',
      'Restricts reads of MJ: Collection Permissions to rows whose parent MJ: Collections record is accessible to the caller.',
      `[CollectionID] IN (SELECT [col].[ID] FROM [__mj].[Collection] [col] WHERE ${colReadCol.SqlServerFilterText})`,
      `"CollectionID" IN (SELECT col."ID" FROM "__mj"."Collection" col WHERE ${colReadCol.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110007',
      'UI: Accessible Collection Artifacts',
      'Restricts reads of MJ: Collection Artifacts to rows where both parent Collection and linked Artifact are readable (avoiding CollectionArtifact self-reference while respecting Private/Participants Notetaker delegates).',
      `([CollectionID] IN (SELECT [col].[ID] FROM [__mj].[Collection] [col] WHERE ${colReadCol.SqlServerFilterText}) AND [ArtifactVersionID] IN (SELECT [av].[ID] FROM [__mj].[ArtifactVersion] [av] INNER JOIN [__mj].[Artifact] [a] ON [a].[ID] = [av].[ArtifactID] WHERE (${artNoColAliasRead.SqlServerFilterText} OR [a].[DelegateEntityID] IS NULL OR [a].[DelegateRecordID] IS NULL OR ([a].[DelegateEntityID] = '${SS_NS_ID}' AND [a].[DelegateRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] [ns_d] WHERE [ns_d].[ID] = [a].[DelegateRecordUUID] AND [ns_d].[VisibilityScope] = N'Shared')))))`,
      `("CollectionID" IN (SELECT col."ID" FROM "__mj"."Collection" col WHERE ${colReadCol.PostgresFilterText}) AND "ArtifactVersionID" IN (SELECT av."ID" FROM "__mj"."ArtifactVersion" av INNER JOIN "__mj"."Artifact" a ON a."ID" = av."ArtifactID" WHERE (${artNoColAliasRead.PostgresFilterText} OR a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL OR (a."DelegateEntityID" = '${PG_NS_ID}' AND a."DelegateRecordUUID" IS NOT NULL AND EXISTS (SELECT 1 FROM "__mj"."NotetakerSession" ns_d WHERE ns_d."ID" = a."DelegateRecordUUID" AND ns_d."VisibilityScope" = 'Shared')))))`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110008',
      'UI: Accessible File Entity Record Links',
      'Allows reading MJ: File Entity Record Links strictly when the linked polymorphic target EntityID/RecordUUID is readable to the caller.',
      fileLinkCompiled.SqlServerFilterText,
      fileLinkCompiled.PostgresFilterText,
      fileLinkCompiled.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110009',
      'UI: Accessible Files',
      'Allows reading MJ: Files via direct RecordAccessGrant, FileEntityRecordLink targets, ArtifactVersion, ArtifactRendition, Conversation/Attachment, NotetakerSession, AI Agent/Prompt Run Media, MeetingRecordingSegment (Host or unbanned MeetingParticipant), or CatalogReadCheck links.',
      fileCompiled.SqlServerFilterText,
      fileCompiled.PostgresFilterText,
      fileCompiled.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110010',
      'UI: Accessible Record Artifacts',
      'Allows reading MJ: Record Artifacts strictly when BOTH the linked ArtifactID and the polymorphic target EntityID/RecordUUID are readable to the caller.',
      recArtCompiled.SqlServerFilterText,
      recArtCompiled.PostgresFilterText,
      recArtCompiled.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110011',
      'UI: Artifacts - Create Own or Editable Delegate',
      'Requires non-anonymous UserID ownership on newly created MJ: Artifacts plus editable non-self delegate targets when DelegateEntityID/DelegateRecordID are supplied.',
      artCreate.SqlServerFilterText,
      artCreate.PostgresFilterText,
      artCreate.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110012',
      'UI: Artifacts - Editable Rows',
      'Restricts updates of MJ: Artifacts to rows where the caller holds CanUpdate via owner, direct/collection RecordAccessGrant, or editable delegate target.',
      artUpdate.SqlServerFilterText,
      artUpdate.PostgresFilterText,
      artUpdate.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110013',
      'UI: Artifacts - Deletable Rows',
      'Restricts deletes of MJ: Artifacts to rows where the caller holds CanDelete via owner, direct/collection RecordAccessGrant, or deletable delegate target.',
      artDelete.SqlServerFilterText,
      artDelete.PostgresFilterText,
      artDelete.PlatformVariantsJSON
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110014',
      'UI: Collections - Create Owned Collection',
      'Requires non-anonymous OwnerID ownership when creating MJ: Collections and editable access on any supplied ParentID.',
      colCreateSs,
      colCreatePg
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110015',
      'UI: Collections - Editable Rows',
      'Restricts updates of MJ: Collections to rows where the caller holds CanUpdate via RecordAccessGrant and containment inheritance.',
      colUpdate.SqlServerFilterText,
      colUpdate.PostgresFilterText
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110016',
      'UI: Collections - Deletable Rows',
      'Restricts deletes of MJ: Collections to rows where the caller holds CanDelete via RecordAccessGrant and containment inheritance.',
      colDelete.SqlServerFilterText,
      colDelete.PostgresFilterText
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110017',
      'UI: Writable Artifact Versions',
      'Restricts creates and updates of MJ: Artifact Versions to rows whose parent MJ: Artifacts record is editable by the caller.',
      `[ArtifactID] IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE ${artAliasUpdate.SqlServerFilterText})`,
      `"ArtifactID" IN (SELECT a."ID" FROM "__mj"."Artifact" a WHERE ${artAliasUpdate.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110018',
      'UI: Writable Artifact Version Attributes',
      'Restricts creates and updates of MJ: Artifact Version Attributes to rows whose grandparent MJ: Artifacts record is editable by the caller.',
      `[ArtifactVersionID] IN (SELECT [av].[ID] FROM [__mj].[ArtifactVersion] [av] INNER JOIN [__mj].[Artifact] [a] ON [a].[ID] = [av].[ArtifactID] WHERE ${artAliasUpdate.SqlServerFilterText})`,
      `"ArtifactVersionID" IN (SELECT av."ID" FROM "__mj"."ArtifactVersion" av INNER JOIN "__mj"."Artifact" a ON a."ID" = av."ArtifactID" WHERE ${artAliasUpdate.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110019',
      'UI: Sharable Artifact Permissions',
      'Restricts creating and updating MJ: Artifact Permissions to rows whose parent MJ: Artifacts record grants Share access to the caller.',
      `[ArtifactID] IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE ${artAliasShare.SqlServerFilterText})`,
      `"ArtifactID" IN (SELECT a."ID" FROM "__mj"."Artifact" a WHERE ${artAliasShare.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110020',
      'UI: Deletable Artifact Permissions - Sharer or Self-Leave',
      'Allows deleting MJ: Artifact Permissions by sharers holding CanShare on the Artifact OR self-leave deletion of the caller own recipient grant.',
      `(${anonOwnerGuardSs('UserID')} OR [ArtifactID] IN (SELECT [a].[ID] FROM [__mj].[Artifact] [a] WHERE ${artAliasShare.SqlServerFilterText}))`,
      `(${anonOwnerGuardPg('UserID')} OR "ArtifactID" IN (SELECT a."ID" FROM "__mj"."Artifact" a WHERE ${artAliasShare.PostgresFilterText}))`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110021',
      'UI: Sharable Collection Permissions',
      'Restricts creating and updating MJ: Collection Permissions to rows whose parent MJ: Collections record grants Share access to the caller.',
      `[CollectionID] IN (SELECT [col].[ID] FROM [__mj].[Collection] [col] WHERE ${colShareCol.SqlServerFilterText})`,
      `"CollectionID" IN (SELECT col."ID" FROM "__mj"."Collection" col WHERE ${colShareCol.PostgresFilterText})`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110022',
      'UI: Deletable Collection Permissions - Sharer or Self-Leave',
      'Allows deleting MJ: Collection Permissions by sharers holding CanShare on the Collection OR self-leave deletion of the caller own recipient grant.',
      `(${anonOwnerGuardSs('UserID')} OR [CollectionID] IN (SELECT [col].[ID] FROM [__mj].[Collection] [col] WHERE ${colShareCol.SqlServerFilterText}))`,
      `(${anonOwnerGuardPg('UserID')} OR "CollectionID" IN (SELECT col."ID" FROM "__mj"."Collection" col WHERE ${colShareCol.PostgresFilterText}))`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110023',
      'UI: Collection Artifacts - Create and Update',
      'Requires CanUpdate on the target Collection AND CanShare (via direct or delegate grant, excluding self-contained loop) on the linked Artifact.',
      `([CollectionID] IN (SELECT [col].[ID] FROM [__mj].[Collection] [col] WHERE ${colUpdateCol.SqlServerFilterText}) AND [ArtifactVersionID] IN (SELECT [av].[ID] FROM [__mj].[ArtifactVersion] [av] INNER JOIN [__mj].[Artifact] [a] ON [a].[ID] = [av].[ArtifactID] WHERE ${artNoColAliasShare.SqlServerFilterText}))`,
      `("CollectionID" IN (SELECT col."ID" FROM "__mj"."Collection" col WHERE ${colUpdateCol.PostgresFilterText}) AND "ArtifactVersionID" IN (SELECT av."ID" FROM "__mj"."ArtifactVersion" av INNER JOIN "__mj"."Artifact" a ON a."ID" = av."ArtifactID" WHERE ${artNoColAliasShare.PostgresFilterText}))`
    ),
    makeFilterRecord(
      '4A10F2E1-6C11-4A10-9F11-111111110024',
      'UI: Collection Artifacts - Delete',
      'Restricts removing MJ: Collection Artifacts memberships to callers holding CanUpdate on the target Collection.',
      `[CollectionID] IN (SELECT [col].[ID] FROM [__mj].[Collection] [col] WHERE ${colUpdateCol.SqlServerFilterText})`,
      `"CollectionID" IN (SELECT col."ID" FROM "__mj"."Collection" col WHERE ${colUpdateCol.PostgresFilterText})`
    ),
  ];

  const projEnt = ssEntities.find((e) => e.Name === 'MJ: Projects');
  const projRead = CompileRecordGrantAccessPredicate({
    Entity: projEnt,
    AllEntities: ssEntities,
    Policies: [],
    Operation: 'Read',
  });

  const corePgPath = path.join(__dirname, '.core-pg-rls-variants.json');
  const existingCorePg = JSON.parse(fs.readFileSync(corePgPath, 'utf8'));
  const extraIds = new Set(CORE_PG_VARIANT_EXTRA_META.map((m) => m.ID.toUpperCase()));
  const updatedCorePg = existingCorePg
    .filter((rec) => {
      const id = String(rec.primaryKey?.ID ?? '').toUpperCase();
      return !extraIds.has(id) && !PHASE1_OWNED_FILTER_IDS.has(id);
    })
    .map((rec) => {
      if (String(rec.primaryKey?.ID ?? '').toUpperCase() === '7596823D-CA3B-4CE5-A66E-FC929E0FEB02') {
        return makeFilterRecord(
          '7596823D-CA3B-4CE5-A66E-FC929E0FEB02',
          'UI: Own or Shared Projects',
          'Allows reading MJ: Projects via unified RecordAccessGrant (owned projects, unowned public Everyone projects, and approved ResourcePermission or ACL shares).',
          projRead.SqlServerFilterText,
          projRead.PostgresFilterText
        );
      }
      return rec;
    });
  for (const extra of CORE_PG_VARIANT_EXTRA_META) {
    const rw = FILTER_REWRITES.get(extra.ID.toLowerCase());
    assert.ok(rw, `Missing FILTER_REWRITES entry for ${extra.ID}`);
    updatedCorePg.push(
      makeFilterRecord(extra.ID, extra.Name, extra.Description, rw.SqlServer, rw.Postgres)
    );
  }

  const itFilterPath = path.join(
    REPO_ROOT,
    'metadata-optional/integration-test/row-level-security-filters/.integration-test-rls-filters.json'
  );
  const existingItFilters = JSON.parse(fs.readFileSync(itFilterPath, 'utf8'));
  const updatedItFilters = existingItFilters.map((rec) => {
    if (String(rec.primaryKey?.ID ?? '').toUpperCase() === '79C954BC-D56B-495D-BCE1-415D763BE4BB') {
      const rw = FILTER_REWRITES.get('79c954bc-d56b-495d-bce1-415d763be4bb');
      return {
        fields: {
          ...rec.fields,
          FilterText: rw.SqlServer,
          PlatformVariants: JSON.stringify({
            FilterText: { postgresql: rw.Postgres },
            _meta: { translatedBy: 'generator', sourceDialect: 'sqlserver', verified: true },
          }),
        },
        primaryKey: { ID: '79C954BC-D56B-495D-BCE1-415D763BE4BB' },
      };
    }
    return rec;
  });

  // Self-verify templates & anchor cutover readiness on both SS and PG metadata snapshots
  const compiledFilterInfos = [
    new RowLevelSecurityFilterInfo({
      ID: '3B30EC22-0E54-45F1-9F3A-A6B7100662A4',
      Name: 'UI: Accessible Conversations',
      FilterText: convCompiled.SqlServerFilterText,
      PlatformVariants: convCompiled.PlatformVariantsJSON,
    }),
    ...artifactFileFilters.map(
      (r) =>
        new RowLevelSecurityFilterInfo({
          ID: r.primaryKey.ID,
          Name: r.fields.Name,
          FilterText: r.fields.FilterText,
          PlatformVariants: r.fields.PlatformVariants,
        })
    ),
    ...artifactRenditionsFilters.map(
      (r) =>
        new RowLevelSecurityFilterInfo({
          ID: r.primaryKey.ID,
          Name: r.fields.Name,
          FilterText: r.fields.FilterText,
          PlatformVariants: r.fields.PlatformVariants,
        })
    ),
  ];
  // The agent rule embedded above must be the rule the standalone agent filter applies.
  const agentFilter = JSON.parse(
    fs.readFileSync(path.join(__dirname, '.agent-instance-rls-filters.json'), 'utf8')
  ).find((r) => String(r.primaryKey?.ID ?? '').toUpperCase() === '6FCE5955-49D9-4AD8-98E1-595EFEC85133');
  assert.ok(agentFilter, "Missing 'UserAccessibleAIAgents' in .agent-instance-rls-filters.json");
  assert.equal(agentFilter.fields.FilterText, AGENT_ACCESS_FILTER_SS, "'UserAccessibleAIAgents' FilterText differs from AGENT_ACCESS_FILTER_SS");
  assert.equal(
    JSON.parse(agentFilter.fields.PlatformVariants).FilterText.postgresql,
    AGENT_ACCESS_FILTER_PG,
    "'UserAccessibleAIAgents' PostgreSQL variant differs from AGENT_ACCESS_FILTER_PG"
  );

  const tplReport = CheckPolymorphicAttachmentTemplates(compiledFilterInfos);
  assert.equal(
    tplReport.Healthy,
    true,
    `Template verification failed: ${JSON.stringify(tplReport.Drifted)}`
  );
  assert.equal(tplReport.PassedCount, 8, `Expected 8 template-verified filters, got ${tplReport.PassedCount}`);

  const ssCutover = await VerifyLiveAnchorCutover({
    Platform: 'sqlserver',
    Entities: ssEntities,
    Filters: compiledFilterInfos,
  });
  const pgCutover = await VerifyLiveAnchorCutover({
    Platform: 'postgresql',
    Entities: pgEntities,
    Filters: compiledFilterInfos,
  });
  assert.equal(ssCutover.CanCutover, true, `SS cutover blocked: ${ssCutover.Errors.join('; ')}`);
  assert.equal(pgCutover.CanCutover, true, `PG cutover blocked: ${pgCutover.Errors.join('; ')}`);

  return {
    conversationRlsTargetsPath: path.join(__dirname, 'conversation-rls-targets.mjs'),
    conversationRlsTargetsContent: conversationRlsTargetsMjs,
    artifactFilePath: path.join(__dirname, '.artifact-file-rls-filters.json'),
    artifactFileContent: `${JSON.stringify(artifactFileFilters, null, 2)}\n`,
    artifactRenditionsPath: path.join(__dirname, '.artifact-renditions-rls-filters.json'),
    artifactRenditionsContent: `${JSON.stringify(artifactRenditionsFilters, null, 2)}\n`,
    corePgPath,
    corePgContent: `${JSON.stringify(updatedCorePg, null, 2)}\n`,
    itFilterPath,
    itFilterContent: `${JSON.stringify(updatedItFilters, null, 2)}\n`,
    stats: {
      templateCount: tplReport.PassedCount,
      artifactFilterCount: artifactFileFilters.length,
      artifactRenditionFilterCount: artifactRenditionsFilters.length,
      corePgVariantCount: updatedCorePg.length,
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const result = await BuildSlice4CoreFilterOutputs();
  const pairs = [
    [result.conversationRlsTargetsPath, result.conversationRlsTargetsContent],
    [result.artifactFilePath, result.artifactFileContent],
    [result.artifactRenditionsPath, result.artifactRenditionsContent],
    [result.corePgPath, result.corePgContent],
    [result.itFilterPath, result.itFilterContent],
  ];

  if (process.argv.includes('--check')) {
    const drifted = [];
    for (const [filePath, expected] of pairs) {
      let actual = '';
      try {
        actual = fs.readFileSync(filePath, 'utf8');
      } catch {
        drifted.push(`${filePath} (missing)`);
        continue;
      }
      if (filePath.endsWith('.json')) {
        const norm = (s) =>
          `${JSON.stringify(
            JSON.parse(s).map(({ fields, primaryKey }) => ({
              fields,
              primaryKey: { ID: String(primaryKey.ID).toUpperCase() },
            })),
            null,
            2
          )}\n`;
        if (norm(actual) !== norm(expected)) {
          drifted.push(filePath);
        }
      } else if (actual !== expected) {
        drifted.push(filePath);
      }
    }
    if (drifted.length > 0) {
      console.error(`Core Record Access RLS outputs drifted:\n- ${drifted.join('\n- ')}`);
      process.exit(1);
    }
    console.log(
      `✓ All 5 Core Record Access RLS outputs are up to date (${result.stats.artifactFilterCount} artifact/file filters, ${result.stats.artifactRenditionFilterCount} artifact rendition filter, ${result.stats.templateCount} hash-verified templates).`
    );
  } else {
    for (const [filePath, content] of pairs) {
      fs.writeFileSync(filePath, content);
    }
    console.log(
      `Generated Core Record Access RLS outputs (${result.stats.artifactFilterCount} artifact/file filters, ${result.stats.corePgVariantCount} core PG variant entries, ${result.stats.templateCount} templates verified).`
    );
  }
}
