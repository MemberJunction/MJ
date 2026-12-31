-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612310225__v6.3.x__Permission_Everyone_Grants_And_UI_Read_Hardening.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================ */
/* Migration: Permission Everyone Grants & Narrow 6.3 UI Read Hardening */
/* ============================================================================ */
/* 1. Add Type ('Everyone' | 'Role' | 'User') + grantee CHECK constraints + */
/*    filtered unique Everyone indexes on AIAgentPermission, AISkillPermission, */
/*    and MCPServerConnectionPermission, plus filtered unique Everyone index on */
/*    FileStorageAccountPermission. */
/* 2. Seed deterministic Everyone rows for shipped catalog agents (75) and */
/*    skills (19), then backfill Everyone rows for existing zero-row root agents */
/*    (BaseAgentID IS NULL), skills, MCP connections (CanExecute only), and */
/*    file storage accounts. */
/* 3. Update UserAccessibleAIAgents & UI: Accessible AI Agent Notes RLS filters */
/*    for default-deny + Everyone (excluding Anonymous principal). */
/* 4. Enable FLS on MJ: Actions (UI -> No Access on Code, System EntityPermission) */
/*    and add UI: Own API Key Usage Logs Read RLS + System EntityPermission on */
/*    MJ: API Key Usage Logs. */
/* ============================================================================ */
/* 1a. FileStorageAccountPermission: prevent duplicate Everyone rows */
CREATE UNIQUE INDEX "UX_FileStorageAccountPermission_Everyone" ON __mj."FileStorageAccountPermission"("FileStorageAccountID") NULLS NOT DISTINCT
WHERE
  "Type" = 'Everyone';

ALTER TABLE __mj."AIAgentPermission"
ADD COLUMN "Type" VARCHAR(20) NOT NULL DEFAULT (
  'Role'
) /* 1b. AIAgentPermission: add Type, backfill existing User rows, update CHECK constraints, add Everyone unique index */;

UPDATE __mj."AIAgentPermission" SET "Type" = 'User'
WHERE
  NOT "UserID" IS NULL;

DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."AIAgentPermission"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_AIAgentPermission_RoleOrUser', 'ck_aiagentpermission_roleoruser')
  ORDER BY CASE WHEN conname = 'CK_AIAgentPermission_RoleOrUser' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_AIAgentPermission_RoleOrUser', 'ck_aiagentpermission_roleoruser', COALESCE(v_rel::text, '__mj."AIAgentPermission"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."AIAgentPermission"
  ADD CONSTRAINT "CK_AIAgentPermission_Type" CHECK ("Type" IN ('Everyone', 'Role', 'User')),
  ADD CONSTRAINT "CK_AIAgentPermission_GranteeMatch" CHECK ((
    "Type" = 'Role' AND NOT "RoleID" IS NULL AND "UserID" IS NULL
  )
  OR (
    "Type" = 'User' AND NOT "UserID" IS NULL AND "RoleID" IS NULL
  )
  OR (
    "Type" = 'Everyone' AND "RoleID" IS NULL AND "UserID" IS NULL
  ));

CREATE UNIQUE INDEX "UX_AIAgentPermission_Everyone" ON __mj."AIAgentPermission"("AgentID") NULLS NOT DISTINCT
WHERE
  "Type" = 'Everyone';

COMMENT ON COLUMN __mj."AIAgentPermission"."Type" IS 'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User';

ALTER TABLE __mj."AISkillPermission"
ADD COLUMN "Type" VARCHAR(20) NOT NULL DEFAULT (
  'Role'
) /* 1c. AISkillPermission: add Type, backfill existing User rows, add CHECK constraints, add Everyone unique index */;

UPDATE __mj."AISkillPermission" SET "Type" = 'User'
WHERE
  NOT "UserID" IS NULL;

ALTER TABLE __mj."AISkillPermission"
  ADD CONSTRAINT "CK_AISkillPermission_Type" CHECK ("Type" IN ('Everyone', 'Role', 'User')),
  ADD CONSTRAINT "CK_AISkillPermission_GranteeMatch" CHECK ((
    "Type" = 'Role' AND NOT "RoleID" IS NULL AND "UserID" IS NULL
  )
  OR (
    "Type" = 'User' AND NOT "UserID" IS NULL AND "RoleID" IS NULL
  )
  OR (
    "Type" = 'Everyone' AND "RoleID" IS NULL AND "UserID" IS NULL
  ));

CREATE UNIQUE INDEX "UX_AISkillPermission_Everyone" ON __mj."AISkillPermission"("SkillID") NULLS NOT DISTINCT
WHERE
  "Type" = 'Everyone';

COMMENT ON COLUMN __mj."AISkillPermission"."Type" IS 'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User';

ALTER TABLE __mj."MCPServerConnectionPermission"
ADD COLUMN "Type" VARCHAR(20) NOT NULL DEFAULT (
  'Role'
) /* 1d. MCPServerConnectionPermission: add Type, backfill existing User rows, update CHECK constraints, add Everyone unique index */;

UPDATE __mj."MCPServerConnectionPermission" SET "Type" = 'User'
WHERE
  NOT "UserID" IS NULL;

DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."MCPServerConnectionPermission"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_MCPServerConnectionPermission_UserOrRole', 'ck_mcpserverconnectionpermission_userorrole')
  ORDER BY CASE WHEN conname = 'CK_MCPServerConnectionPermission_UserOrRole' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_MCPServerConnectionPermission_UserOrRole', 'ck_mcpserverconnectionpermission_userorrole', COALESCE(v_rel::text, '__mj."MCPServerConnectionPermission"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."MCPServerConnectionPermission"
  ADD CONSTRAINT "CK_MCPServerConnectionPermission_Type" CHECK ("Type" IN ('Everyone', 'Role', 'User')),
  ADD CONSTRAINT "CK_MCPServerConnectionPermission_GranteeMatch" CHECK ((
    "Type" = 'Role' AND NOT "RoleID" IS NULL AND "UserID" IS NULL
  )
  OR (
    "Type" = 'User' AND NOT "UserID" IS NULL AND "RoleID" IS NULL
  )
  OR (
    "Type" = 'Everyone' AND "RoleID" IS NULL AND "UserID" IS NULL
  ));

CREATE UNIQUE INDEX "UX_MCPServerConnectionPermission_Everyone" ON __mj."MCPServerConnectionPermission"("MCPServerConnectionID") NULLS NOT DISTINCT
WHERE
  "Type" = 'Everyone';

COMMENT ON COLUMN __mj."MCPServerConnectionPermission"."Type" IS 'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User';

/* 2a. Deterministic Everyone grants for 75 shipped catalog agents (BaseAgentID IS NULL) */
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'A472BBA2-FBE9-406D-9918-0B2B65BEEA31',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'AF804075-E543-46E5-8D8F-2A0B8094628C'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '461ACEBB-549E-43CC-875F-45D057018903',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '6BD09614-BA97-4E1D-B6CE-4C110195A4AE'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5845FB56-D66F-4A31-8594-CAA2C9350845',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'E1691AE0-00BB-4414-A74D-F7F36D348A06'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '0C302CB1-7193-45F9-B4AA-96D9176427DD',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A15E6AC3-CE68-4D08-A52A-505019BB2099'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '51231219-30F7-424D-BAAF-78DFFE917857',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '644674DB-7791-44C4-8360-3914111C0E10'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E0AF62DF-C81A-4EFC-B3F2-CE39429DBFDB',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'F80CB55D-7C89-41B4-9E99-73A53EF3D92A'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '578F541D-7CBA-421A-B282-48E7F56494AD',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'F3686377-DD93-480D-89AB-8427A36A5C2E'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '20F7CF5E-C4D8-4461-934B-5F826E7BB943',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '09D7E6EE-A3DC-4DBD-BA72-349FC68FE8C0'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '01E3EA6A-922A-49A8-A958-0C783EA9549E',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '55399C30-C59B-47D2-A856-640DA89C46E4'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'BDDC8227-8D83-4CA5-86E6-B347731CFEE9',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '2E081955-B2FD-4E13-81DF-5DC7C59126BE'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '4F0A5306-FA23-43B3-AE4E-CFD82F616E94',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '9B89A9E8-2BBB-46DE-A51A-A548FA9796C3'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '65EC60F4-42FA-4E04-8EA6-78FE0B28D3F3',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '4A7B4F1D-C536-409F-9206-F36FDEE64EDF'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E9811286-E51F-4142-812D-818199BCC7FF',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '8A322A1B-27EE-4A89-A6C4-A47C856E5842'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '66ADC8B1-F8E0-4B4B-AD2D-0D157BBCC873',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '62CF643B-18E5-4C3B-BD0A-B3206E87BCE8'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '59D8B4A7-DB02-40B9-A49B-049890813380',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '383FA7A1-E654-4D65-BC88-6CFE1C90086E'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '28E46847-A1B7-4652-AE3D-9355F86E2DF1',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '414901EA-0BAE-43C1-9B9F-0A6B48B6B768'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'D787D765-B125-4A50-B7A4-5A6FC84995F5',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '6AD5B39D-CC3B-45E3-90F2-A00E2BC42E6D'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '62BD36D0-1A81-4A5C-BBCE-E5E01B83CA72',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '265E1D42-966E-41CD-BEA6-748C73482C20'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '193BA3BA-2E2C-4DCC-9720-5ACF1177B016',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '6C350E8D-5005-43C5-968C-D535202192CC'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '827FE119-241C-4673-A25F-3956B9E8BEB2',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '8F501E3F-8427-49FF-AC6B-7D8AC46B0BFC',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'C05A8E01-4C11-4E8A-9B01-1A2B3C4D5E00'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '32821C06-3450-469F-AF3C-EADFF40DF636',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '03E3675E-E8C7-41B3-92C6-99520FF35FAB'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '0BA7CE50-2F43-4DC5-BBE8-AF6ABD1B489D',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '8B22C644-B55C-4E0F-A119-34E7654266CC'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '2AD4A20F-705A-4DFB-B77E-C0F5D91F49E9',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '264C9C35-2B80-40D9-A641-66F67345E7AB'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '72D96409-47C5-4411-A279-23EEEDF93D86',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A3C9C16A-90C7-4DC5-AFA0-9922251A1756'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '083540A5-3906-4BEA-B445-229AAD53B73C',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '2554A2BE-5147-43D7-8BEB-B2C15C02FAC7'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E30E008F-D708-43DC-967F-42C976E6F333',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'FD11FB0D-A0CA-4EDA-A725-0933AB1BCC42'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E9A995F2-71D1-457C-B8CD-1B7540B2A030',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'C041DFDD-28C8-4A6D-83A5-BFF399764B23'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'CD616241-803F-417C-A0BC-43D4679258FB',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '07D3C950-E4A2-47EE-A485-03A4972BF1D9'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '1EC47820-0830-4667-BFEA-0815D1424C2E',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '17204EB4-1D6E-4DB6-8348-0B21D7E8FC09'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '4FEE6257-54F3-4C54-B414-73B961D0941A',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '63B46B48-46B4-4C77-A9A8-90858281DCFC'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'D16E8551-4CF2-4681-ACD3-826D23E769C7',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '94BC04D2-9A3D-4461-AD8D-7D4030520EFE'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'F2C566EE-5C5D-4C0F-8A71-1187E0835E7B',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'CE329B5C-ACCC-401C-A036-C7F6AE2C5C8E'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'EA9CA9AB-B3F9-4961-A80E-4BF793FE47FA',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '09447C84-499C-447E-811A-FE50EE6179CF'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '9A4DDC6E-F0AB-462D-9E3E-2B87DBB523F2',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '06F07CDD-5021-4737-A5CB-019204ADE8A8'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'D81AE3BF-6724-40B9-9E2C-14EAC9BE0EF6',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '0388084B-97A8-4C3D-A38B-B6CE60471A87'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '65CA125A-A49F-4DC1-97AC-E5EF17253F46',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '3755AD2D-B267-4356-BA18-279840EF4B2F'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'F1B3B132-012F-4BB6-B0CE-9D8491BBBE16',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'D4C41F93-62DE-4786-97B3-7160F63ABBEF'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '26EE691E-6D49-43C7-B135-D677FEA0F80C',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A4998A55-C023-47B4-9A20-1FC965F4B5D3'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E95610B8-35FF-477C-B813-477C9F9409CF',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A1575099-1576-45E9-A6FD-88102FB7E510'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '130E9963-BC6F-4013-A8EA-D80CC9456882',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '12F06453-2DAE-402A-91EE-ED851C4739D6'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '43838B81-5E3D-4182-BBBC-F185100C3286',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A0D87D05-4F80-44CB-A4DC-7E73E0C70EDA'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '154A9F59-CFC1-4817-A8B5-9983B35F2808',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A053D1CB-B7DE-4094-ADE1-ABC3A13CCD7B'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '34CDD3AA-65E3-4015-9217-24D1F5B79FCD',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '58A39329-BA57-4F1B-A93A-65596E552C1C'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '9894964F-E550-4F91-9EAC-8CE91BF50AD2',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '3EF80176-DEEF-492B-97BF-B889DD404B64'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5E4E9128-2E42-465B-B9A2-EE9238A68C41',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '204FF1D6-A807-4278-B71A-9D692F19E808'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '7E15A08C-61F8-4617-87A9-AE74D69EF734',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '17E1C958-909C-41B2-8B52-138AED224108'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '237E796C-F4B6-467F-AC52-58AC70AD7F80',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '746CD1E8-CB8D-49A4-BE69-D0F208A0B462'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'D36CEFBF-8E33-47BE-B5E0-8FE6642303E6',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '63070640-7E8E-4953-B13C-9F840D6BDD81'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '1B01A8C3-3BE2-4BD9-A4D6-772ED677E00A',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '5DDF4F5D-B977-42B0-BED5-4A2F0021BC58'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '441AAB76-E557-4985-8FE4-FCA1A1178C8C',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'E614D2BF-7C52-4A71-B90A-8C8DBB55BCFB'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '932D4FDF-1F7F-4204-A8CE-C410D52DFF66',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'B0753715-8CE2-4218-B021-6F19E5B4F6F7'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '4690DF0F-29F4-47B4-89D2-C9AC6C78A75C',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '0ABCE54F-B821-4193-93BA-E22BC3FCAC3E'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '3B56FD52-2466-47C1-B981-17B95E182F58',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '60A0951C-2F9D-4304-864C-4892ED1BF008'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '37CB4375-9CC9-455E-AC39-E6D192A33CC3',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '3AB78346-897F-4238-AA6A-F10A131CC691'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'D8BC2C4E-3C18-40D2-8272-E6AE56D03B08',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'D0F2CF26-32F1-4AE2-B1F8-B27747C962BE'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '8A93CD91-061B-4EFF-961D-5A887D2EDABF',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '7270273A-5FFE-4C85-811C-C9189E2B134F'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5864161D-C1B8-4210-9C5E-B83506245B41',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'E2C44DC4-5DEA-471E-9B03-490FF11B7DB9'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'B518CC9A-3B58-4F38-A91C-B519B37B91F4',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'F23DCFE6-1AC5-4955-A943-C85E45E3383D'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '56C7CFC1-BB41-4628-AF98-31A1867A6DE1',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '3268D65E-7082-4B85-8D75-D90A4EBE5A29'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E53BEB76-8D84-4F40-8B89-DB2513722396',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'BB5654A1-2F1F-49B3-8278-1C414E72A6D5'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '30A66BCA-55F5-49EB-8D9C-076E615D7475',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A829FAAC-9E64-440C-B650-83F92A37E990'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'ED71E4D2-0715-4CE5-951F-743752664493',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '3CF3AE08-1B17-4D07-B235-885EED030CB8'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '83843939-D445-4ED7-A1D3-D8E1B270AB66',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '9083EF00-FB83-49AB-B80B-9C7D9F459BD7'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '3E1D3652-F38F-4E60-8217-10DA1EB63FF7',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '00151C2D-3284-4F43-973E-947A7222DC24'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '2B9B9F53-79BF-4AAF-8C78-3B822D46A6D5',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'E059E029-FFEB-4985-A191-D8F9142F99B2'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '6B139ADD-B753-46A5-BBEC-640351068446',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '24C1C97D-6D00-466F-972B-412A0A8B4D59'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'E1DC4479-527A-4E8E-ADB2-02D549804631',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '50404E11-B1A2-4924-BED6-BBC04724449D'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '4D936C45-4C48-45E3-B2D0-C2274CBA8563',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'A6903EBE-25E5-4700-9240-7BFEB0F1D058'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '853626AF-6D80-460D-94A4-71D1B0E572BF',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '2A996CC8-F84F-41A8-A2F5-78EC7788A15A'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'A16900A1-CA99-4FCC-A02C-0A1F08627037',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'F07DA96A-5F46-4B9A-A995-FE2E9E74C3EE'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'F9696724-23EB-4C51-9A1E-6E194E245A9B',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = '70D0F8BE-1AC3-4800-9786-B2809CC22884'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'EBA8393F-A478-4D1F-998C-774BF9AA5150',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'C277FEE8-D450-4B50-9167-2F3396072123'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'EF159DB5-0B5E-41F5-BE90-A99A884694FC',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'E359CA7B-EDC3-45B8-8E8D-25C84B08ABA8'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );
INSERT INTO __mj."AIAgentPermission" (
  "ID",
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '9F994BF4-E41E-4507-8AAE-B4C6A2206587',
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog agent'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."ID" = 'C36FA358-CDFD-4443-9CF3-19E194C994EE'
  AND "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );

/* 2b. Deterministic Everyone grants for 19 shipped catalog skills */
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'A5887F37-C9D2-460A-A82F-1B4F13202E3A',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'D0DD8A0E-D899-4445-839D-B6F605313F3A'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'DCD02037-7D71-4EFB-9335-2D7167F4AACF',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '72D2ED7F-F5BC-4602-96CA-D21C05913BC5'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5CD0CB92-0B20-4536-B859-7555C5EDC68F',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'BF7CEB7C-EA24-4FEE-AC2E-EC423B5CEB4A'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '61D74EC1-4880-4632-A994-95BA31CDC84D',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'FA69543B-83BF-4923-AD82-392F71AD8789'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '10862E70-264C-486B-81BE-4C142246AB9B',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '1994CFD7-CB3F-4359-BDB4-126FD33BAB52'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '4385C144-62DD-4E4A-81C8-4BA9F982C362',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'BF6E02D4-C940-4F43-B8F2-4A49F7655E68'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5841DCFA-A6C9-4A43-845B-7B7BFD6ECA42',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '4380A27F-1218-4A81-94F4-A9902A92080C'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '408185C6-FD05-4AE8-B2AE-C5879F098B8D',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '6FBC5823-3418-4788-A75F-5AC6E0654DB1'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '6EFDB3BE-6838-4D4E-9C12-328A2CEE1487',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '1D34B15B-D65D-46FE-8DF1-5921D58BB292'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5CC823DA-B43D-46F9-BD10-264994458756',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '9C6B8B20-6083-414C-BC08-820BD1CE1DC2'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'CA714180-8B98-4811-B7AB-49CB8026B302',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '68CDA7DB-FEFA-4652-AACC-FA1B3DD13B14'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'A079C221-0037-413F-927F-2DFFB968E303',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '65B995F8-3097-4A0F-89CB-8415208C3DF9'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '30300DA1-5D16-44D3-B85B-970DFAE428E2',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'BB81AE61-9815-4972-8137-F506FDDDF4E0'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '2FA52DB7-AF36-4E93-82AB-42FA4876C42F',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '2197EB38-86D4-4846-A2E9-336E87E20ABA'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '9642F54C-3B84-466C-ACC4-B9DA0860A40E',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'E6FA8D3D-2A57-4AD5-B91A-63BA1A0BACA2'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '8951E45D-D428-4A4F-9F8D-ADA9F8F5F5C6',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'F0700F7D-4268-4A27-8895-47EC24EC143F'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'F7E6D512-073E-4DE7-A539-68A8D549EEDF',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = '981B586E-FE4A-49B3-A4F4-529AF61FFF7E'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  'EAE8BF00-2534-40AF-B4A7-8B2337DE717F',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'E6E7309B-A8E0-42FD-B6EA-B57EA406D7AB'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );
INSERT INTO __mj."AISkillPermission" (
  "ID",
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  '5F809E15-10B6-4D64-A2EB-1B3AF3547197',
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Default Everyone grant for shipped MemberJunction catalog skill'
FROM __mj."AISkill" AS "s"
WHERE
  "s"."ID" = 'FF4FB342-E2AB-471E-85FD-B8669B543A5F'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );

/* 3. Generic set-based backfill for existing zero-row customer/host records */
/*    NOTE: Derived agents (BaseAgentID IS NOT NULL) are intentionally skipped. */
INSERT INTO __mj."AIAgentPermission" (
  "AgentID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanInstantiate",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  "a"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Backfilled Everyone grant during 6.3 default-deny upgrade'
FROM __mj."AIAgent" AS "a"
WHERE
  "a"."BaseAgentID" IS NULL
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."AIAgentPermission" AS "ap"
    WHERE
      "ap"."AgentID" = "a"."ID"
  );

INSERT INTO __mj."AISkillPermission" (
  "SkillID",
  "Type",
  "RoleID",
  "UserID",
  "CanView",
  "CanRun",
  "CanEdit",
  "CanDelete",
  "Comments"
)
SELECT
  "s"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE,
  FALSE,
  FALSE,
  'Backfilled Everyone grant during 6.3 default-deny upgrade'
FROM __mj."AISkill" AS "s"
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."AISkillPermission" AS "sp"
    WHERE
      "sp"."SkillID" = "s"."ID"
  );

INSERT INTO __mj."MCPServerConnectionPermission" (
  "MCPServerConnectionID",
  "Type",
  "RoleID",
  "UserID",
  "CanExecute",
  "CanModify",
  "CanViewCredentials"
)
SELECT
  "c"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  FALSE,
  FALSE
FROM __mj."MCPServerConnection" AS "c"
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."MCPServerConnectionPermission" AS "cp"
    WHERE
      "cp"."MCPServerConnectionID" = "c"."ID"
  );

INSERT INTO __mj."FileStorageAccountPermission" (
  "FileStorageAccountID",
  "Type",
  "RoleID",
  "UserID",
  "CanRead",
  "CanWrite"
)
SELECT
  "f"."ID",
  'Everyone',
  NULL,
  NULL,
  TRUE,
  TRUE
FROM __mj."FileStorageAccount" AS "f"
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."FileStorageAccountPermission" AS "fp"
    WHERE
      "fp"."FileStorageAccountID" = "f"."ID"
  );

/* 4a. Update UserAccessibleAIAgents & UI: Accessible AI Agent Notes RLS filters */
UPDATE __mj."RowLevelSecurityFilter" SET "Description" = 'Enforces default-deny AI Agent visibility parity with AIAgentPermissionHelper: allows Owner/Admin roles, the agent''s OwnerUserID, or any agent where an explicit AIAgentPermission grant matches Everyone (excluding anonymous principals), the user, or one of their roles.', "FilterText" = '([OwnerUserID] = ''{{UserID}}'' OR [ID] IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N''Everyone'' AND ''{{UserID}}'' <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))', "PlatformVariants" = '{"FilterText":{"postgresql":"(\"OwnerUserID\" = ''{{UserID}}'' OR \"ID\" IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND ((ap.\"Type\" = ''Everyone'' AND LOWER(''{{UserID}}'') <> ''273910df-28f1-45c1-a8f8-6e9ad8e5f008'' AND ''{{IsAnonymous}}'' <> ''1'') OR ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE
  "ID" = '6FCE5955-49D9-4AD8-98E1-595EFEC85133';

UPDATE __mj."RowLevelSecurityFilter" SET "FilterText" = '([UserID] = ''{{UserID}}'' OR ([UserID] IS NULL AND ([AgentID] IS NULL OR EXISTS (SELECT 1 FROM [__mj].[AIAgent] [a] WHERE [a].[ID] = [AgentID] AND ([a].[OwnerUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] = [a].[ID] AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND (([ap].[Type] = N''Everyone'' AND ''{{UserID}}'' <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))', "PlatformVariants" = '{"FilterText":{"postgresql":"(\"UserID\" = ''{{UserID}}'' OR (\"UserID\" IS NULL AND (\"AgentID\" IS NULL OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" a WHERE a.\"ID\" = \"AgentID\" AND (a.\"OwnerUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" = a.\"ID\" AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND ((ap.\"Type\" = ''Everyone'' AND LOWER(''{{UserID}}'') <> ''273910df-28f1-45c1-a8f8-6e9ad8e5f008'' AND ''{{IsAnonymous}}'' <> ''1'') OR ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))))))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE
  "ID" = '49E3DE3F-6C49-41E5-8A42-E9F12B8C8655';

/* 4b. MJ: Actions.Code FLS (EnableFieldLevelSecurity = 1, System EntityPermission, UI No Access on Code) */
UPDATE __mj."Entity" SET "EnableFieldLevelSecurity" = TRUE
WHERE
  "ID" = '38248F34-2837-EF11-86D4-6045BDEE16E6';

INSERT INTO __mj."EntityPermission" (
  "ID",
  "EntityID",
  "RoleID",
  "CanCreate",
  "CanRead",
  "CanUpdate",
  "CanDelete",
  "Type"
)
SELECT
  '5B252557-ADEF-4440-8269-E919BC3BF3FB',
  '38248F34-2837-EF11-86D4-6045BDEE16E6',
  'D372EE5D-E56D-472C-B2E7-3D26B81548C1',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  'Allow'
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = '38248F34-2837-EF11-86D4-6045BDEE16E6'
      AND "RoleID" = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
  );

INSERT INTO __mj."EntityFieldPermission" (
  "EntityFieldID",
  "RoleID",
  "ReadAccess",
  "UpdateAccess",
  "CreateAccess"
)
SELECT
  "ef"."ID",
  "ep"."RoleID",
  CASE
    WHEN "ep"."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND "ef"."Name" = 'Code'
    THEN 'No Access'
    WHEN "ep"."CanRead" = TRUE
    THEN 'Allow'
    ELSE 'No Access'
  END,
  CASE
    WHEN "ep"."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND "ef"."Name" = 'Code'
    THEN 'No Access'
    WHEN "ep"."CanUpdate" = TRUE
    THEN 'Allow'
    ELSE 'No Access'
  END,
  CASE
    WHEN "ep"."RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AND "ef"."Name" = 'Code'
    THEN 'No Access'
    WHEN "ep"."CanCreate" = TRUE
    THEN 'Allow'
    ELSE 'No Access'
  END
FROM __mj."EntityField" AS "ef"
INNER JOIN __mj."EntityPermission" AS "ep"
  ON "ep"."EntityID" = "ef"."EntityID"
WHERE
  "ef"."EntityID" = '38248F34-2837-EF11-86D4-6045BDEE16E6'
  AND "ef"."IsPrimaryKey" = FALSE
  AND "ef"."Name" NOT LIKE '__mj_%'
  AND "ep"."RoleID" IN (
    'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DEAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'DFAFCCEC-6A37-EF11-86D4-000D3A4E707E',
    'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
  )
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityFieldPermission" AS "efp"
    WHERE
      "efp"."EntityFieldID" = "ef"."ID" AND "efp"."RoleID" = "ep"."RoleID"
  );

/* 4c. MJ: API Key Usage Logs Read RLS for UI + unfiltered System EntityPermission */
INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID",
  "Name",
  "Description",
  "FilterText",
  "PlatformVariants"
)
SELECT
  '55E1BB3F-BB9A-4D76-9F59-B1314585BDAC',
  'UI: Own API Key Usage Logs',
  'Restricts MJ: API Key Usage Logs reads for the UI role to logs belonging to the current user''s own API keys.',
  '[APIKeyID] IN (SELECT [ak].[ID] FROM [__mj].[APIKey] [ak] WHERE [ak].[UserID] = ''{{UserID}}'')',
  '{"FilterText":{"postgresql":"\"APIKeyID\" IN (SELECT ak.\"ID\" FROM \"__mj\".\"APIKey\" ak WHERE ak.\"UserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."RowLevelSecurityFilter"
    WHERE
      "ID" = '55E1BB3F-BB9A-4D76-9F59-B1314585BDAC'
  );

UPDATE __mj."EntityPermission" SET "ReadRLSFilterID" = '55E1BB3F-BB9A-4D76-9F59-B1314585BDAC'
WHERE
  "EntityID" = 'C49BBAB8-6944-44AF-871B-01F599272E6E'
  AND "RoleID" = 'E0AFCCEC-6A37-EF11-86D4-000D3A4E707E';

INSERT INTO __mj."EntityPermission" (
  "ID",
  "EntityID",
  "RoleID",
  "CanCreate",
  "CanRead",
  "CanUpdate",
  "CanDelete",
  "Type"
)
SELECT
  '9CFE84AB-C482-45EF-BB4D-9899B66C672F',
  'C49BBAB8-6944-44AF-871B-01F599272E6E',
  'D372EE5D-E56D-472C-B2E7-3D26B81548C1',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  'Allow'
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = 'C49BBAB8-6944-44AF-871B-01F599272E6E'
      AND "RoleID" = 'D372EE5D-E56D-472C-B2E7-3D26B81548C1'
  );

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9196cdbc-d257-4a44-8e53-ff4344490544' OR ("EntityID" = 'B931BF66-BB79-4E82-8324-5BE7C1D65E12' AND "Name" = 'Type')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9196cdbc-d257-4a44-8e53-ff4344490544', 'B931BF66-BB79-4E82-8324-5BE7C1D65E12' /* Entity: MJ: MCP Server Connection Permissions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B931BF66-BB79-4E82-8324-5BE7C1D65E12'), 'Type', 'Type', 'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User', 'nvarchar', 40, 0, 0, FALSE, 'Role', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '802e1900-e83d-4cad-a3db-c594b04080b7' OR ("EntityID" = '9155A299-81A7-4D55-903D-B273509F5013' AND "Name" = 'Type')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('802e1900-e83d-4cad-a3db-c594b04080b7', '9155A299-81A7-4D55-903D-B273509F5013' /* Entity: MJ: AI Agent Permissions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9155A299-81A7-4D55-903D-B273509F5013'), 'Type', 'Type', 'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User', 'nvarchar', 40, 0, 0, FALSE, 'Role', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8caa7f8d-63a9-4313-9b62-151b2f2d2274' OR ("EntityID" = '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A' AND "Name" = 'Type')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8caa7f8d-63a9-4313-9b62-151b2f2d2274', '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A' /* Entity: MJ: AI Skill Permissions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A'), 'Type', 'Type', 'Grantee type: Everyone (all authenticated non-anonymous users), Role, or User', 'nvarchar', 40, 0, 0, FALSE, 'Role', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (4 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '73051914-2b2b-46cb-b4f8-683a4da0779c',
    '14B62084-D683-487E-A939-D63AF61AD31F',
    'UX_FileStorageAccountPermission_Everyone',
    'FileStorageAccountID',
    '([Type]=N''Everyone'')'
  );
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '2459b3af-643b-4f21-9e80-0f1f3d4334c7',
    '7EEDD9FB-3882-4E98-804E-BE1E95FAC54A',
    'UX_AISkillPermission_Everyone',
    'SkillID',
    '([Type]=N''Everyone'')'
  );
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '9af48ad4-43f1-4c2f-9b55-a4f08268aaa5',
    '9155A299-81A7-4D55-903D-B273509F5013',
    'UX_AIAgentPermission_Everyone',
    'AgentID',
    '([Type]=N''Everyone'')'
  );
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '07c514d7-683c-4258-aac5-877f1b24e317',
    'B931BF66-BB79-4E82-8324-5BE7C1D65E12',
    'UX_MCPServerConnectionPermission_Everyone',
    'MCPServerConnectionID',
    '([Type]=N''Everyone'')'
  );
/* SQL text to sync 3 entity field value row(s) for entity field ID 802E1900-E83D-4CAD-A3DB-C594B04080B7 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '4de583ca-486d-40f2-910e-3e908445de1c',
    '802E1900-E83D-4CAD-A3DB-C594B04080B7',
    1,
    'Everyone',
    'Everyone',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'cc08967c-5fe9-473c-a705-6ead728c05ff',
    '802E1900-E83D-4CAD-A3DB-C594B04080B7',
    2,
    'Role',
    'Role',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '07cab85c-71ae-4101-8826-614918b99730',
    '802E1900-E83D-4CAD-A3DB-C594B04080B7',
    3,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 802E1900-E83D-4CAD-A3DB-C594B04080B7 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '802E1900-E83D-4CAD-A3DB-C594B04080B7';
/* SQL text to sync 3 entity field value row(s) for entity field ID 8CAA7F8D-63A9-4313-9B62-151B2F2D2274 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '2467a3db-1cd6-4a34-9a0e-47c5ef4196bb',
    '8CAA7F8D-63A9-4313-9B62-151B2F2D2274',
    1,
    'Everyone',
    'Everyone',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '3cb5e753-888d-4ea0-803a-2817e2c2ec2d',
    '8CAA7F8D-63A9-4313-9B62-151B2F2D2274',
    2,
    'Role',
    'Role',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8bb481f4-081a-4581-b240-7e21bf6dbffe',
    '8CAA7F8D-63A9-4313-9B62-151B2F2D2274',
    3,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 8CAA7F8D-63A9-4313-9B62-151B2F2D2274 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '8CAA7F8D-63A9-4313-9B62-151B2F2D2274';
/* SQL text to sync 3 entity field value row(s) for entity field ID 9196CDBC-D257-4A44-8E53-FF4344490544 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'c3263b2c-9c51-485b-863c-9eedfbba7472',
    '9196CDBC-D257-4A44-8E53-FF4344490544',
    1,
    'Everyone',
    'Everyone',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '58cdaaae-86d2-43cc-a6ef-2f944f7187c3',
    '9196CDBC-D257-4A44-8E53-FF4344490544',
    2,
    'Role',
    'Role',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '9ae74135-a2fa-46e4-a2c5-7b0002f99a86',
    '9196CDBC-D257-4A44-8E53-FF4344490544',
    3,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 9196CDBC-D257-4A44-8E53-FF4344490544 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9196CDBC-D257-4A44-8E53-FF4344490544';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent Permissions
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_permission_agent_id"
            ON "__mj"."AIAgentPermission" ("AgentID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_permission_role_id"
            ON "__mj"."AIAgentPermission" ("RoleID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AIAgentPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_permission_user_id"
            ON "__mj"."AIAgentPermission" ("UserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent Permissions
-- Item: vwAIAgentPermissions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent Permissions
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIAgentPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIAgentPermissions"
AS
SELECT
    a.*,
    MJAIAgent_AgentID."Name" AS "Agent",
    MJRole_RoleID."Name" AS "Role",
    MJUser_UserID."Name" AS "User"
FROM
    "__mj"."AIAgentPermission" AS a
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "a"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_RoleID
  ON
    "a"."RoleID" = MJRole_RoleID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIAgentPermissions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgentPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgentPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgentPermissions');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwAIAgentPermissions'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwAIAgentPermissions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIAgentPermissions', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '__mj', 'vwAIAgentPermissions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIAgentPermissions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIAgentPermissions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgentPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgentPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgentPermissions');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentPermissions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentPermissions" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentPermissions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentPermissions" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgentPermissions" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgentPermissions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgentPermissions" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIAgentPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIAgentPermissions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAgentPermission" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent Permissions
-- Item: spCreateAIAgentPermission
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIAgentPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIAgentPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIAgentPermission"(
    p_id UUID DEFAULT NULL,
    p_agentid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_canview BOOLEAN DEFAULT NULL,
    p_canrun BOOLEAN DEFAULT NULL,
    p_canedit BOOLEAN DEFAULT NULL,
    p_candelete BOOLEAN DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_caninstantiate BOOLEAN DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIAgentPermissions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIAgentPermission"
        (
            "ID",
            "AgentID",
                "RoleID",
                "UserID",
                "CanView",
                "CanRun",
                "CanEdit",
                "CanDelete",
                "Comments",
                "CanInstantiate",
                "Type"
        )
    VALUES
        (
            v_new_id,
            p_agentid,
                CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, NULL) END,
                CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, NULL) END,
                COALESCE(p_canview, FALSE),
                COALESCE(p_canrun, FALSE),
                COALESCE(p_canedit, FALSE),
                COALESCE(p_candelete, FALSE),
                CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, NULL) END,
                COALESCE(p_caninstantiate, FALSE),
                COALESCE(p_type, 'Role')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgentPermissions"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreateAIAgentPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIAgentPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIAgentPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgentPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgentPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent Permissions
-- Item: spUpdateAIAgentPermission
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIAgentPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIAgentPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIAgentPermission"(
    p_id UUID,
    p_agentid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_canview BOOLEAN DEFAULT NULL,
    p_canrun BOOLEAN DEFAULT NULL,
    p_canedit BOOLEAN DEFAULT NULL,
    p_candelete BOOLEAN DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_caninstantiate BOOLEAN DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIAgentPermissions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIAgentPermission"
    SET
        "AgentID" = COALESCE(p_agentid, "AgentID"),
        "RoleID" = CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, "RoleID") END,
        "UserID" = CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, "UserID") END,
        "CanView" = COALESCE(p_canview, "CanView"),
        "CanRun" = COALESCE(p_canrun, "CanRun"),
        "CanEdit" = COALESCE(p_canedit, "CanEdit"),
        "CanDelete" = COALESCE(p_candelete, "CanDelete"),
        "Comments" = CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, "Comments") END,
        "CanInstantiate" = COALESCE(p_caninstantiate, "CanInstantiate"),
        "Type" = COALESCE(p_type, "Type"),
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgentPermissions"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdateAIAgentPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIAgentPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIAgentPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgentPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "AgentID", "RoleID", "UserID", "CanView", "CanRun", "CanEdit", "CanDelete", "Comments", "CanInstantiate", "Type") ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgentPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "AgentID", "RoleID", "UserID", "CanView", "CanRun", "CanEdit", "CanDelete", "Comments", "CanInstantiate", "Type") ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentPermission table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_agent_permission"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_agent_permission" ON "__mj"."AIAgentPermission";

CREATE TRIGGER "trg_update_ai_agent_permission"
BEFORE UPDATE ON "__mj"."AIAgentPermission"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_agent_permission"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agent Permissions
-- Item: spDeleteAIAgentPermission
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIAgentPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIAgentPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIAgentPermission"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIAgentPermission"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeleteAIAgentPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIAgentPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIAgentPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgentPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgentPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgentPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgentPermission" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Skill Permissions
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AISkillPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SkillID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_skill_permission_skill_id"
            ON "__mj"."AISkillPermission" ("SkillID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AISkillPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_skill_permission_role_id"
            ON "__mj"."AISkillPermission" ("RoleID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'AISkillPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_skill_permission_user_id"
            ON "__mj"."AISkillPermission" ("UserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Skill Permissions
-- Item: vwAISkillPermissions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Skill Permissions
-----               SCHEMA:      __mj
-----               BASE TABLE:  AISkillPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAISkillPermissions"
AS
SELECT
    a.*,
    MJAISkill_SkillID."Name" AS "Skill",
    MJRole_RoleID."Name" AS "Role",
    MJUser_UserID."Name" AS "User"
FROM
    "__mj"."AISkillPermission" AS a
LEFT OUTER JOIN
    "__mj"."AISkill" AS MJAISkill_SkillID
  ON
    "a"."SkillID" = MJAISkill_SkillID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_RoleID
  ON
    "a"."RoleID" = MJRole_RoleID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAISkillPermissions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAISkillPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAISkillPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAISkillPermissions');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwAISkillPermissions'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwAISkillPermissions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAISkillPermissions', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '__mj', 'vwAISkillPermissions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAISkillPermissions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAISkillPermissions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAISkillPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAISkillPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAISkillPermissions');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAISkillPermissions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAISkillPermissions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAISkillPermissions" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAISkillPermissions" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAISkillPermissions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAISkillPermissions" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAISkillPermissions" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AISkillPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAISkillPermissions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AISkillPermission" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Skill Permissions
-- Item: spCreateAISkillPermission
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AISkillPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAISkillPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAISkillPermission"(
    p_id UUID DEFAULT NULL,
    p_skillid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_canview BOOLEAN DEFAULT NULL,
    p_canrun BOOLEAN DEFAULT NULL,
    p_canedit BOOLEAN DEFAULT NULL,
    p_candelete BOOLEAN DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAISkillPermissions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AISkillPermission"
        (
            "ID",
            "SkillID",
                "RoleID",
                "UserID",
                "CanView",
                "CanRun",
                "CanEdit",
                "CanDelete",
                "Comments",
                "Type"
        )
    VALUES
        (
            v_new_id,
            p_skillid,
                CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, NULL) END,
                CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, NULL) END,
                COALESCE(p_canview, FALSE),
                COALESCE(p_canrun, FALSE),
                COALESCE(p_canedit, FALSE),
                COALESCE(p_candelete, FALSE),
                CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, NULL) END,
                COALESCE(p_type, 'Role')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAISkillPermissions"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreateAISkillPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AISkillPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AISkillPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAISkillPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAISkillPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Skill Permissions
-- Item: spUpdateAISkillPermission
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AISkillPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAISkillPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAISkillPermission"(
    p_id UUID,
    p_skillid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_canview BOOLEAN DEFAULT NULL,
    p_canrun BOOLEAN DEFAULT NULL,
    p_canedit BOOLEAN DEFAULT NULL,
    p_candelete BOOLEAN DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAISkillPermissions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AISkillPermission"
    SET
        "SkillID" = COALESCE(p_skillid, "SkillID"),
        "RoleID" = CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, "RoleID") END,
        "UserID" = CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, "UserID") END,
        "CanView" = COALESCE(p_canview, "CanView"),
        "CanRun" = COALESCE(p_canrun, "CanRun"),
        "CanEdit" = COALESCE(p_canedit, "CanEdit"),
        "CanDelete" = COALESCE(p_candelete, "CanDelete"),
        "Comments" = CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, "Comments") END,
        "Type" = COALESCE(p_type, "Type"),
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAISkillPermissions"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdateAISkillPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AISkillPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AISkillPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAISkillPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "SkillID", "RoleID", "UserID", "CanView", "CanRun", "CanEdit", "CanDelete", "Comments", "Type") ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAISkillPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "SkillID", "RoleID", "UserID", "CanView", "CanRun", "CanEdit", "CanDelete", "Comments", "Type") ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AISkillPermission table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_skill_permission"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_skill_permission" ON "__mj"."AISkillPermission";

CREATE TRIGGER "trg_update_ai_skill_permission"
BEFORE UPDATE ON "__mj"."AISkillPermission"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_skill_permission"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Skill Permissions
-- Item: spDeleteAISkillPermission
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AISkillPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAISkillPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAISkillPermission"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AISkillPermission"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeleteAISkillPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AISkillPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AISkillPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAISkillPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AISkillPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAISkillPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AISkillPermission" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Storage Account Permissions
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'FileStorageAccountPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'FileStorageAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_file_storage_account_permission_file_storage_a"
            ON "__mj"."FileStorageAccountPermission" ("FileStorageAccountID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'FileStorageAccountPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_file_storage_account_permission_user_id"
            ON "__mj"."FileStorageAccountPermission" ("UserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'FileStorageAccountPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_file_storage_account_permission_role_id"
            ON "__mj"."FileStorageAccountPermission" ("RoleID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Storage Account Permissions
-- Item: vwFileStorageAccountPermissions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: File Storage Account Permissions
-----               SCHEMA:      __mj
-----               BASE TABLE:  FileStorageAccountPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwFileStorageAccountPermissions"
AS
SELECT
    f.*,
    MJFileStorageAccount_FileStorageAccountID."Name" AS "FileStorageAccount",
    MJUser_UserID."Name" AS "User",
    MJRole_RoleID."Name" AS "Role"
FROM
    "__mj"."FileStorageAccountPermission" AS f
LEFT OUTER JOIN
    "__mj"."FileStorageAccount" AS MJFileStorageAccount_FileStorageAccountID
  ON
    "f"."FileStorageAccountID" = MJFileStorageAccount_FileStorageAccountID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "f"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_RoleID
  ON
    "f"."RoleID" = MJRole_RoleID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwFileStorageAccountPermissions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwFileStorageAccountPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwFileStorageAccountPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwFileStorageAccountPermissions');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwFileStorageAccountPermissions'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwFileStorageAccountPermissions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwFileStorageAccountPermissions', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '__mj', 'vwFileStorageAccountPermissions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwFileStorageAccountPermissions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwFileStorageAccountPermissions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwFileStorageAccountPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwFileStorageAccountPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwFileStorageAccountPermissions');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwFileStorageAccountPermissions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwFileStorageAccountPermissions" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwFileStorageAccountPermissions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwFileStorageAccountPermissions" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwFileStorageAccountPermissions" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwFileStorageAccountPermissions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwFileStorageAccountPermissions" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."FileStorageAccountPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwFileStorageAccountPermissions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Storage Account Permissions
-- Item: spCreateFileStorageAccountPermission
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR FileStorageAccountPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateFileStorageAccountPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateFileStorageAccountPermission"(
    p_id UUID DEFAULT NULL,
    p_filestorageaccountid UUID DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_canread BOOLEAN DEFAULT NULL,
    p_canwrite BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwFileStorageAccountPermissions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."FileStorageAccountPermission"
        (
            "ID",
            "FileStorageAccountID",
                "Type",
                "UserID",
                "RoleID",
                "CanRead",
                "CanWrite"
        )
    VALUES
        (
            v_new_id,
            p_filestorageaccountid,
                COALESCE(p_type, 'Role'),
                CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, NULL) END,
                CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, NULL) END,
                COALESCE(p_canread, TRUE),
                COALESCE(p_canwrite, FALSE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwFileStorageAccountPermissions"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreateFileStorageAccountPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."FileStorageAccountPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."FileStorageAccountPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateFileStorageAccountPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateFileStorageAccountPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Storage Account Permissions
-- Item: spUpdateFileStorageAccountPermission
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR FileStorageAccountPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateFileStorageAccountPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateFileStorageAccountPermission"(
    p_id UUID,
    p_filestorageaccountid UUID DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_canread BOOLEAN DEFAULT NULL,
    p_canwrite BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwFileStorageAccountPermissions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."FileStorageAccountPermission"
    SET
        "FileStorageAccountID" = COALESCE(p_filestorageaccountid, "FileStorageAccountID"),
        "Type" = COALESCE(p_type, "Type"),
        "UserID" = CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, "UserID") END,
        "RoleID" = CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, "RoleID") END,
        "CanRead" = COALESCE(p_canread, "CanRead"),
        "CanWrite" = COALESCE(p_canwrite, "CanWrite"),
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwFileStorageAccountPermissions"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdateFileStorageAccountPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."FileStorageAccountPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."FileStorageAccountPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateFileStorageAccountPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "FileStorageAccountID", "Type", "UserID", "RoleID", "CanRead", "CanWrite") ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateFileStorageAccountPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "FileStorageAccountID", "Type", "UserID", "RoleID", "CanRead", "CanWrite") ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the FileStorageAccountPermission table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_file_storage_account_permission"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_file_storage_account_permission" ON "__mj"."FileStorageAccountPermission";

CREATE TRIGGER "trg_update_file_storage_account_permission"
BEFORE UPDATE ON "__mj"."FileStorageAccountPermission"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_file_storage_account_permission"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Storage Account Permissions
-- Item: spDeleteFileStorageAccountPermission
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR FileStorageAccountPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteFileStorageAccountPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteFileStorageAccountPermission"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."FileStorageAccountPermission"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeleteFileStorageAccountPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."FileStorageAccountPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."FileStorageAccountPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteFileStorageAccountPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteFileStorageAccountPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."FileStorageAccountPermission" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: MCP Server Connection Permissions
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'MCPServerConnectionPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MCPServerConnectionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_mcp_server_connection_permission_mcp_server_co"
            ON "__mj"."MCPServerConnectionPermission" ("MCPServerConnectionID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'MCPServerConnectionPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_mcp_server_connection_permission_user_id"
            ON "__mj"."MCPServerConnectionPermission" ("UserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'MCPServerConnectionPermission'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_mcp_server_connection_permission_role_id"
            ON "__mj"."MCPServerConnectionPermission" ("RoleID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: MCP Server Connection Permissions
-- Item: vwMCPServerConnectionPermissions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: MCP Server Connection Permissions
-----               SCHEMA:      __mj
-----               BASE TABLE:  MCPServerConnectionPermission
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMCPServerConnectionPermissions"
AS
SELECT
    m.*,
    MJMCPServerConnection_MCPServerConnectionID."Name" AS "MCPServerConnection",
    MJUser_UserID."Name" AS "User",
    MJRole_RoleID."Name" AS "Role"
FROM
    "__mj"."MCPServerConnectionPermission" AS m
LEFT OUTER JOIN
    "__mj"."MCPServerConnection" AS MJMCPServerConnection_MCPServerConnectionID
  ON
    "m"."MCPServerConnectionID" = MJMCPServerConnection_MCPServerConnectionID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "m"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_RoleID
  ON
    "m"."RoleID" = MJRole_RoleID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMCPServerConnectionPermissions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMCPServerConnectionPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMCPServerConnectionPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMCPServerConnectionPermissions');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwMCPServerConnectionPermissions'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwMCPServerConnectionPermissions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwMCPServerConnectionPermissions', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '__mj', 'vwMCPServerConnectionPermissions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwMCPServerConnectionPermissions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwMCPServerConnectionPermissions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMCPServerConnectionPermissions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMCPServerConnectionPermissions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMCPServerConnectionPermissions');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMCPServerConnectionPermissions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMCPServerConnectionPermissions" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMCPServerConnectionPermissions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMCPServerConnectionPermissions" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMCPServerConnectionPermissions" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMCPServerConnectionPermissions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMCPServerConnectionPermissions" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MCPServerConnectionPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMCPServerConnectionPermissions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: MCP Server Connection Permissions
-- Item: spCreateMCPServerConnectionPermission
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MCPServerConnectionPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMCPServerConnectionPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMCPServerConnectionPermission"(
    p_id UUID DEFAULT NULL,
    p_mcpserverconnectionid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_canexecute BOOLEAN DEFAULT NULL,
    p_canmodify BOOLEAN DEFAULT NULL,
    p_canviewcredentials BOOLEAN DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMCPServerConnectionPermissions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MCPServerConnectionPermission"
        (
            "ID",
            "MCPServerConnectionID",
                "UserID",
                "RoleID",
                "CanExecute",
                "CanModify",
                "CanViewCredentials",
                "Type"
        )
    VALUES
        (
            v_new_id,
            p_mcpserverconnectionid,
                CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, NULL) END,
                CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, NULL) END,
                COALESCE(p_canexecute, TRUE),
                COALESCE(p_canmodify, FALSE),
                COALESCE(p_canviewcredentials, FALSE),
                COALESCE(p_type, 'Role')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMCPServerConnectionPermissions"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreateMCPServerConnectionPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."MCPServerConnectionPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MCPServerConnectionPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMCPServerConnectionPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMCPServerConnectionPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: MCP Server Connection Permissions
-- Item: spUpdateMCPServerConnectionPermission
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MCPServerConnectionPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMCPServerConnectionPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMCPServerConnectionPermission"(
    p_id UUID,
    p_mcpserverconnectionid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_canexecute BOOLEAN DEFAULT NULL,
    p_canmodify BOOLEAN DEFAULT NULL,
    p_canviewcredentials BOOLEAN DEFAULT NULL,
    p_type varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMCPServerConnectionPermissions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MCPServerConnectionPermission"
    SET
        "MCPServerConnectionID" = COALESCE(p_mcpserverconnectionid, "MCPServerConnectionID"),
        "UserID" = CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, "UserID") END,
        "RoleID" = CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, "RoleID") END,
        "CanExecute" = COALESCE(p_canexecute, "CanExecute"),
        "CanModify" = COALESCE(p_canmodify, "CanModify"),
        "CanViewCredentials" = COALESCE(p_canviewcredentials, "CanViewCredentials"),
        "Type" = COALESCE(p_type, "Type"),
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwMCPServerConnectionPermissions"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdateMCPServerConnectionPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MCPServerConnectionPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MCPServerConnectionPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMCPServerConnectionPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "MCPServerConnectionID", "UserID", "RoleID", "CanExecute", "CanModify", "CanViewCredentials", "Type") ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMCPServerConnectionPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "MCPServerConnectionID", "UserID", "RoleID", "CanExecute", "CanModify", "CanViewCredentials", "Type") ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MCPServerConnectionPermission table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_mcp_server_connection_permission"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_mcp_server_connection_permission" ON "__mj"."MCPServerConnectionPermission";

CREATE TRIGGER "trg_update_mcp_server_connection_permission"
BEFORE UPDATE ON "__mj"."MCPServerConnectionPermission"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_mcp_server_connection_permission"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: MCP Server Connection Permissions
-- Item: spDeleteMCPServerConnectionPermission
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MCPServerConnectionPermission
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMCPServerConnectionPermission'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMCPServerConnectionPermission"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MCPServerConnectionPermission"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeleteMCPServerConnectionPermission'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."MCPServerConnectionPermission" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MCPServerConnectionPermission" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMCPServerConnectionPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMCPServerConnectionPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MCPServerConnectionPermission" TO "cdp_Integration"';
    END IF;
END $$;
