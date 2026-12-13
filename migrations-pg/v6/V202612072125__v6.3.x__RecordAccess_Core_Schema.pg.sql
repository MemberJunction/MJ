-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612072125__v6.3.x__RecordAccess_Core_Schema.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* Record Access & Hierarchy RLS Framework — Slice 1: Core Schema Substrate */
/* Establishes the __mj Cross-Entity Record Access & Hierarchy substrate: */
/*   1. __mj.PrincipalGroupMember (Unified Principal & Identity Bridge) */
/*   2. __mj.RecordHierarchyClosure (Materialized Cycle-Safe DAG/Tree Closure) */
/*   3. __mj.RecordAccessGrant (Inverted Cross-Entity Record ACL Projection) */
/*   4. __mj.EntityAccessPolicy (Declarative, Zero-Free-SQL Rule Table) */
/*   5. __mj.Entity.RecordAccessModel ('Catalog' | 'LegacyRowFilter' | 'RecordGrant') */
/*      and __mj.Entity.HasContainmentClosure (+ backfill existing ReadRLSFilterID */
/*      entities into 'LegacyRowFilter') */
/*   6. __mj.vwUserEffectivePrincipals (WITH SCHEMABINDING 8-branch helper view */
/*      excluding ANONYMOUS_USER_ID across all branches) */
/*   7. Trigger execution role grants ([mj_rls_trigger_exec]) */
/*   8. spDeleteEntityWithCoreDependencies updated with all 7 Entity FKs */
/* ============================================================================= */
/* ----------------------------------------------------------------------------- */
/* 1. __mj.PrincipalGroupMember (Unified Principal & Identity Bridge) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."PrincipalGroupMember" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "PrincipalType" VARCHAR(50) NOT NULL,
  "PrincipalID" UUID NOT NULL,
  "PrincipalHierarchyEntityID" UUID NULL,
  "PrincipalHierarchyScope" VARCHAR(30) NULL,
  "MemberType" VARCHAR(20) NOT NULL,
  "MemberID" UUID NOT NULL,
  "TierLevel" SMALLINT NOT NULL DEFAULT (
    1
  ),
  "SourceEntityID" UUID NULL,
  "SourceRecordKey" VARCHAR(250) NULL,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "ExpiresAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_PrincipalGroupMember" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_PrincipalGroupMember_PrincipalHierarchyEntity" FOREIGN KEY ("PrincipalHierarchyEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_PrincipalGroupMember_SourceEntity" FOREIGN KEY ("SourceEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "CK_PrincipalGroupMember_PrincipalType" CHECK ("PrincipalType" IN (
    'Company',
    'Organization',
    'Person',
    'Space',
    'Committee',
    'OrgSeat',
    'Queue',
    'Forum',
    'Collection',
    'Custom'
  )), /* mj-standards-allow: status-value Canonical principal classification identifier used natively by SQL RLS predicates */
  CONSTRAINT "CK_PrincipalGroupMember_PrincipalHierarchyScope" CHECK ("PrincipalHierarchyScope" IN ('Default', 'Membership', 'Reporting', 'Containment')),
  CONSTRAINT "CK_PrincipalGroupMember_MemberType" CHECK ("MemberType" IN ('User', 'Role')),
  CONSTRAINT "CK_PrincipalGroupMember_TierLevel" CHECK ("TierLevel" IN (0, 1, 2, 3))
);

/* Primary read seek used by vwUserEffectivePrincipals (57-byte key width) */
CREATE INDEX "IDX_PrincipalGroupMember_Member_Active" ON __mj."PrincipalGroupMember"("MemberType", "MemberID", "IsActive") INCLUDE ("PrincipalType", "PrincipalID", "PrincipalHierarchyEntityID", "PrincipalHierarchyScope", "TierLevel", "ExpiresAt");

/* Subordinate Person lookup seek used by Branch 8 */
CREATE INDEX "IDX_PrincipalGroupMember_Principal_Active" ON __mj."PrincipalGroupMember"("PrincipalType", "PrincipalID", "MemberType", "IsActive") INCLUDE ("MemberID", "ExpiresAt");

/* Provenance uniqueness & cleanup seeks (<= 688 bytes key width < 1,700B limit) */
CREATE UNIQUE INDEX "UX_PrincipalGroupMember_WithSource" ON __mj."PrincipalGroupMember"("SourceEntityID", "SourceRecordKey", "PrincipalType", "PrincipalID", "MemberType", "MemberID") NULLS NOT DISTINCT
WHERE
  NOT "SourceEntityID" IS NULL AND NOT "SourceRecordKey" IS NULL;

CREATE UNIQUE INDEX "UX_PrincipalGroupMember_Direct" ON __mj."PrincipalGroupMember"("PrincipalType", "PrincipalID", "MemberType", "MemberID") NULLS NOT DISTINCT
WHERE
  "SourceEntityID" IS NULL;

CREATE INDEX "IDX_PrincipalGroupMember_Source" ON __mj."PrincipalGroupMember"("SourceEntityID", "SourceRecordKey")
WHERE
  NOT "SourceEntityID" IS NULL;

COMMENT ON TABLE __mj."PrincipalGroupMember" IS 'Server-internal bridge mapping runtime identity holders (User or Role) to organizational/group principal entities (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection) with optional hierarchy scope expansion and expiration.';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."PrincipalType" IS 'Category of target principal represented by PrincipalID (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection, or Custom).';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."PrincipalID" IS 'UUID identifier of the granted principal container or person record.';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."PrincipalHierarchyScope" IS 'InheritanceScope in RecordHierarchyClosure used when expanding PrincipalHierarchyEntityID (Default, Membership, Reporting, or Containment).';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."MemberType" IS 'Type of direct runtime identity holder referenced by MemberID (User or Role).';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."MemberID" IS 'UUID of the MemberJunction User or Role holding this membership.';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."TierLevel" IS 'Least-privileged visibility tier reached through this membership (0=Private/Owner, 1=Internal/Team, 2=External/Shared, 3=Public).';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."SourceRecordKey" IS 'Deterministic string key of the originating source record that projected this membership row.';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."IsActive" IS 'Whether this principal membership is currently active and eligible for effective principal expansion.';

COMMENT ON COLUMN __mj."PrincipalGroupMember"."ExpiresAt" IS 'Optional UTC timestamp after which this principal membership automatically stops granting access.';

/* ----------------------------------------------------------------------------- */
/* 2. __mj.RecordHierarchyClosure (Materialized Cycle-Safe DAG/Tree Closure) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."RecordHierarchyClosure" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "EntityID" UUID NOT NULL,
  "AncestorUUID" UUID NULL,
  "DescendantUUID" UUID NULL,
  "AncestorKey" VARCHAR(350) NOT NULL,
  "DescendantKey" VARCHAR(350) NOT NULL,
  "Depth" INT NOT NULL,
  "InheritanceScope" VARCHAR(30) NOT NULL DEFAULT (
    'Default'
  ),
  CONSTRAINT "PK_RecordHierarchyClosure" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_RecordHierarchyClosure_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "CK_RecordHierarchyClosure_Depth" CHECK ("Depth" >= 0 AND "Depth" <= 32),
  CONSTRAINT "CK_RecordHierarchyClosure_InheritanceScope" CHECK ("InheritanceScope" IN ('Default', 'Membership', 'Reporting', 'Containment'))
);

/* Key width = 16 + 700 + 700 + 60 = 1,476 bytes (below SQL Server's 1,700-byte index key ceiling) */
CREATE UNIQUE INDEX "UQ_RecordHierarchyClosure_Edge" ON __mj."RecordHierarchyClosure"("EntityID", "AncestorKey", "DescendantKey", "InheritanceScope") NULLS NOT DISTINCT;

/* Pure fixed-width 52-byte covering index for downward reach (Ancestor -> Descendants) */
CREATE INDEX "IDX_RecordHierarchyClosure_AncestorUUID" ON __mj."RecordHierarchyClosure"("EntityID", "InheritanceScope", "AncestorUUID", "Depth") INCLUDE ("DescendantUUID", "DescendantKey")
WHERE
  NOT "AncestorUUID" IS NULL;

/* Pure fixed-width 52-byte covering index for upward containment / reparent deletes (Descendant -> Ancestors) */
CREATE INDEX "IDX_RecordHierarchyClosure_DescendantUUID" ON __mj."RecordHierarchyClosure"("EntityID", "InheritanceScope", "DescendantUUID", "Depth") INCLUDE ("AncestorUUID", "AncestorKey")
WHERE
  NOT "DescendantUUID" IS NULL;

COMMENT ON TABLE __mj."RecordHierarchyClosure" IS 'Server-internal precomputed transitive closure edges (up to depth 32) for reporting chains, organizational containment, and membership hierarchies, eliminating recursive CTEs in RLS policies.';

COMMENT ON COLUMN __mj."RecordHierarchyClosure"."AncestorUUID" IS 'UUID primary key of the ancestor record when the entity uses a single-column UUID key; NULL for non-UUID keys.';

COMMENT ON COLUMN __mj."RecordHierarchyClosure"."DescendantUUID" IS 'UUID primary key of the descendant record when the entity uses a single-column UUID key; NULL for non-UUID keys.';

COMMENT ON COLUMN __mj."RecordHierarchyClosure"."AncestorKey" IS 'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the ancestor node.';

COMMENT ON COLUMN __mj."RecordHierarchyClosure"."DescendantKey" IS 'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the descendant node.';

COMMENT ON COLUMN __mj."RecordHierarchyClosure"."Depth" IS 'Edge distance between Ancestor and Descendant (0 for self-rows, 1..32 for strict ancestor edges).';

COMMENT ON COLUMN __mj."RecordHierarchyClosure"."InheritanceScope" IS 'Semantic closure partition isolating Reporting, Membership, Containment, and Default trees on the same entity.';

/* ----------------------------------------------------------------------------- */
/* 3. __mj.RecordAccessGrant (Inverted Cross-Entity Record ACL Projection) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."RecordAccessGrant" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "EntityID" UUID NOT NULL,
  "RecordUUID" UUID NULL,
  "RecordKey" VARCHAR(350) NOT NULL,
  "PrincipalType" VARCHAR(50) NOT NULL,
  "PrincipalID" UUID NULL,
  "CanRead" BOOLEAN NOT NULL DEFAULT TRUE,
  "CanUpdate" BOOLEAN NOT NULL DEFAULT FALSE,
  "CanDelete" BOOLEAN NOT NULL DEFAULT FALSE,
  "CanShare" BOOLEAN NOT NULL DEFAULT FALSE,
  "MaxVisibilityTier" SMALLINT NOT NULL DEFAULT (
    1
  ),
  "InheritUpHierarchy" BOOLEAN NOT NULL DEFAULT FALSE,
  "PropagatesToLinked" BOOLEAN NOT NULL DEFAULT TRUE,
  "SourceKind" VARCHAR(30) NOT NULL,
  "SourceEntityID" UUID NULL,
  "SourceRecordKey" VARCHAR(250) NULL,
  "ExpiresAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_RecordAccessGrant" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_RecordAccessGrant_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_RecordAccessGrant_SourceEntity" FOREIGN KEY ("SourceEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "CK_RecordAccessGrant_PrincipalType" CHECK ("PrincipalType" IN (
    'User',
    'Role',
    'Employee',
    'Person',
    'Company',
    'Organization',
    'Space',
    'Committee',
    'OrgSeat',
    'Queue',
    'Forum',
    'Everyone',
    'Public'
  )), /* mj-standards-allow: status-value Canonical principal classification identifier used natively by SQL RLS predicates */
  CONSTRAINT "CK_RecordAccessGrant_PublicPrincipal" CHECK ((
    "PrincipalType" IN ('Everyone', 'Public') AND "PrincipalID" IS NULL
  )
  OR (
    NOT "PrincipalType" IN ('Everyone', 'Public') AND NOT "PrincipalID" IS NULL
  )),
  CONSTRAINT "CK_RecordAccessGrant_MaxVisibilityTier" CHECK ("MaxVisibilityTier" IN (0, 1, 2, 3)),
  CONSTRAINT "CK_RecordAccessGrant_SourceKind" CHECK ("SourceKind" IN (
    'Owner',
    'Team',
    'Company',
    'Organization',
    'Visibility',
    'ParentInherit',
    'AccessControlRule',
    'ResourcePermission',
    'ArtifactPermission',
    'CollectionPermission',
    'SpaceItem',
    'Delegate',
    'Projector'
  )) /* mj-standards-allow: status-value Canonical grant provenance classification used internally by SQL RLS triggers and reconciler */
);

/* 1. Primary Point / Polymorphic Attachment Seek (35-byte B-tree key) */
CREATE INDEX "IDX_RecordAccessGrant_TargetUUID_Read" ON __mj."RecordAccessGrant"("EntityID", "RecordUUID", "CanRead", "MaxVisibilityTier", "PropagatesToLinked") INCLUDE ("PrincipalType", "PrincipalID", "InheritUpHierarchy", "CanUpdate", "CanDelete", "CanShare", "ExpiresAt")
WHERE
  NOT "RecordUUID" IS NULL;

/* 2. Composite / Non-UUID Primary Key Fallback Seek (719-byte key < 1,700B limit) */
CREATE INDEX "IDX_RecordAccessGrant_TargetKey_Read" ON __mj."RecordAccessGrant"("EntityID", "RecordKey", "CanRead", "MaxVisibilityTier", "PropagatesToLinked") INCLUDE ("PrincipalType", "PrincipalID", "InheritUpHierarchy", "CanUpdate", "CanDelete", "CanShare", "ExpiresAt");

/* 3. Principal-First Feed / List Seek (133-byte key) */
CREATE INDEX "IDX_RecordAccessGrant_Principal_Read" ON __mj."RecordAccessGrant"("PrincipalType", "PrincipalID", "EntityID", "CanRead") INCLUDE ("RecordUUID", "RecordKey", "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked", "CanUpdate", "ExpiresAt");

/* 4. Trigger & Uninstall Cleanup Seek (516-byte key) */
CREATE INDEX "IDX_RecordAccessGrant_Source" ON __mj."RecordAccessGrant"("SourceEntityID", "SourceRecordKey")
WHERE
  NOT "SourceEntityID" IS NULL;

/* 5. Provenance Uniqueness (max key width = 16+700+100+16+60+16+500 = 1,408 bytes < 1,700B limit) */
CREATE UNIQUE INDEX "UX_RecordAccessGrant_Provenance_Principal" ON __mj."RecordAccessGrant"("EntityID", "RecordKey", "PrincipalType", "PrincipalID", "SourceKind", "SourceEntityID", "SourceRecordKey") NULLS NOT DISTINCT
WHERE
  NOT "PrincipalID" IS NULL
  AND NOT "SourceEntityID" IS NULL
  AND NOT "SourceRecordKey" IS NULL;

CREATE UNIQUE INDEX "UX_RecordAccessGrant_Provenance_Broadcast" ON __mj."RecordAccessGrant"("EntityID", "RecordKey", "PrincipalType", "SourceKind", "SourceEntityID", "SourceRecordKey") NULLS NOT DISTINCT
WHERE
  "PrincipalID" IS NULL
  AND NOT "SourceEntityID" IS NULL
  AND NOT "SourceRecordKey" IS NULL;

COMMENT ON TABLE __mj."RecordAccessGrant" IS 'Server-internal inverted cross-entity record access control list maintained by Core triggers, declarative EntityAccessPolicy triggers, and Tier-2 IRecordAccessProjector handlers for native database RLS seeks.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."RecordUUID" IS 'UUID primary key of the protected target record when single-column UUID; NULL for non-UUID or composite keys.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."RecordKey" IS 'Canonical normalized target record identifier string (lowercase UUID or deterministic sha256 surrogate for keys over 350 chars).';

COMMENT ON COLUMN __mj."RecordAccessGrant"."PrincipalType" IS 'Principal category receiving the grant (named User/Role/Employee/Company/Space/etc., Everyone broadcast, or Public broadcast).';

COMMENT ON COLUMN __mj."RecordAccessGrant"."PrincipalID" IS 'UUID identifier of the granted principal; NULL strictly for Everyone and Public broadcast grants.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."CanRead" IS 'Whether this grant permits reading the target record (and participating in linked attachment inheritance when PropagatesToLinked=1).';

COMMENT ON COLUMN __mj."RecordAccessGrant"."CanUpdate" IS 'Whether this grant permits updating the target record.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."CanDelete" IS 'Whether this grant permits deleting the target record.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."CanShare" IS 'Whether this grant permits sharing or delegating access on the target record.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."MaxVisibilityTier" IS 'Least-privileged visibility band admitted by this grant (0=Private, 1=Internal/Team, 2=External/Shared, 3=Public).';

COMMENT ON COLUMN __mj."RecordAccessGrant"."InheritUpHierarchy" IS 'When 1, reporting-chain managers above a matching Employee/Person/User principal (ViaHierarchy=1) inherit this grant.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."PropagatesToLinked" IS 'When 1, polymorphic attached entities (Activities, Conversations, Comments, Files, Artifacts, Transcripts) inherit access from this grant.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."SourceKind" IS 'Provenance category identifying which rule, join, or Core ACL table materialized this grant row.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."SourceRecordKey" IS 'Deterministic string key of the source row that materialized this grant for incremental updates and cleanup.';

COMMENT ON COLUMN __mj."RecordAccessGrant"."ExpiresAt" IS 'Optional UTC timestamp after which this grant expires automatically in SQL RLS predicates.';

/* ----------------------------------------------------------------------------- */
/* 4. __mj.EntityAccessPolicy (Declarative, Zero-Free-SQL Rule Table) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."EntityAccessPolicy" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "EntityID" UUID NOT NULL,
  "Name" VARCHAR(200) NOT NULL,
  "Description" TEXT NULL,
  "PolicyKind" VARCHAR(30) NOT NULL,
  "SourceEntityID" UUID NULL,
  "TargetRecordField" VARCHAR(128) NOT NULL DEFAULT (
    'ID'
  ),
  "PrincipalSourceType" VARCHAR(30) NULL,
  "PrincipalIDField" VARCHAR(128) NULL,
  "VisibilityField" VARCHAR(128) NULL,
  "VisibilityTierMapJSON" TEXT NULL,
  "DefaultMaxVisibilityTier" SMALLINT NOT NULL DEFAULT (
    1
  ),
  "InheritUpHierarchy" BOOLEAN NOT NULL DEFAULT FALSE,
  "PropagatesToLinked" BOOLEAN NOT NULL DEFAULT TRUE,
  "CanRead" BOOLEAN NOT NULL DEFAULT TRUE,
  "CanUpdate" BOOLEAN NOT NULL DEFAULT FALSE,
  "CanDelete" BOOLEAN NOT NULL DEFAULT FALSE,
  "CanShare" BOOLEAN NOT NULL DEFAULT FALSE,
  "ParentEntityField" VARCHAR(128) NULL,
  "ConditionRulesJSON" TEXT NULL,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "Sequence" INT NOT NULL DEFAULT (
    0
  ),
  CONSTRAINT "PK_EntityAccessPolicy" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_EntityAccessPolicy_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_EntityAccessPolicy_SourceEntity" FOREIGN KEY ("SourceEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "UQ_EntityAccessPolicy_Entity_Name" UNIQUE NULLS NOT DISTINCT (
    "EntityID",
    "Name"
  ),
  CONSTRAINT "CK_EntityAccessPolicy_PolicyKind" CHECK ("PolicyKind" IN (
    'Owner',
    'Company',
    'Organization',
    'TeamJoin',
    'ParentInherit',
    'CustomProjector'
  )), /* mj-standards-allow: status-value Canonical policy projection kind used by CodeGen trigger compiler */
  CONSTRAINT "CK_EntityAccessPolicy_PrincipalSourceType" CHECK ("PrincipalSourceType" IN (
    'User',
    'Role',
    'Employee',
    'Person',
    'Company',
    'Organization',
    'Space',
    'Committee',
    'OrgSeat',
    'Queue',
    'Forum',
    'Public'
  )), /* mj-standards-allow: status-value Canonical principal classification identifier used by CodeGen trigger compiler */
  CONSTRAINT "CK_EntityAccessPolicy_DefaultTier" CHECK ("DefaultMaxVisibilityTier" IN (0, 1, 2, 3)),
  CONSTRAINT "CK_EntityAccessPolicy_VisibilityTierMapJSON" CHECK ("VisibilityTierMapJSON" IS NULL OR ("VisibilityTierMapJSON" IS JSON)),
  CONSTRAINT "CK_EntityAccessPolicy_ConditionRulesJSON" CHECK ("ConditionRulesJSON" IS NULL OR ("ConditionRulesJSON" IS JSON))
);

COMMENT ON TABLE __mj."EntityAccessPolicy" IS 'Declarative metadata policies defining how each entity materializes grants into __mj.RecordAccessGrant via CodeGen-compiled dual-DB triggers or Tier-2 projectors without free-form SQL expressions.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."Name" IS 'Unique human-readable policy name within the target entity.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."Description" IS 'Optional documentation describing the record-access policy semantics.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."PolicyKind" IS 'Policy evaluation mechanism (Owner, Company, Organization, TeamJoin, ParentInherit, or CustomProjector).';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."TargetRecordField" IS 'Physical non-virtual column on SourceEntityID holding the target Entity record key.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."PrincipalSourceType" IS 'Principal category emitted into RecordAccessGrant.PrincipalType by this policy.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."PrincipalIDField" IS 'Physical non-virtual column on SourceEntityID supplying the granted PrincipalID.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."VisibilityField" IS 'Optional physical non-virtual visibility column on SourceEntityID mapped through VisibilityTierMapJSON.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."VisibilityTierMapJSON" IS 'Flat JSON dictionary mapping scalar VisibilityField string values to numeric tiers 0..3.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."DefaultMaxVisibilityTier" IS 'Fallback numeric visibility tier (0..3) emitted when VisibilityField is absent or unmapped.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."InheritUpHierarchy" IS 'Whether grants emitted by this policy propagate upward along reporting hierarchies.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."PropagatesToLinked" IS 'Whether grants emitted by this policy propagate to attached polymorphic Core/Common records.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."CanRead" IS 'Read flag emitted on materialized RecordAccessGrant rows.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."CanUpdate" IS 'Update flag emitted on materialized RecordAccessGrant rows.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."CanDelete" IS 'Delete flag emitted on materialized RecordAccessGrant rows.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."CanShare" IS 'Share flag emitted on materialized RecordAccessGrant rows.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."ParentEntityField" IS 'Optional parent FK column on EntityID for cross-entity or containment ParentInherit policies.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."ConditionRulesJSON" IS 'Structured JSON array of IEntityAccessPolicyConditionRule predicates (Field, Op, Values) compiled into SQL triggers without arbitrary SQL strings.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."IsActive" IS 'Whether this declarative access policy is active for trigger compilation and grant reconciliation.';

COMMENT ON COLUMN __mj."EntityAccessPolicy"."Sequence" IS 'Deterministic ordering sequence for compiling multiple policies on the same entity.';

ALTER TABLE __mj."Entity"
  ADD COLUMN "RecordAccessModel" VARCHAR(20) NOT NULL DEFAULT (
    'Catalog'
  ),
  ADD COLUMN "HasContainmentClosure" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT "CK_Entity_RecordAccessModel" CHECK ("RecordAccessModel" IN ('Catalog', 'LegacyRowFilter', 'RecordGrant'));
/* ----------------------------------------------------------------------------- */
/* 5. __mj.Entity: RecordAccessModel & HasContainmentClosure */
/* ----------------------------------------------------------------------------- */
/* mj-standards-allow: status-value 3-state record-access governance classification enforced by SQL RLS & CodeGen */;

COMMENT ON COLUMN __mj."Entity"."RecordAccessModel" IS 'Three-state record access governance classification (Catalog=entity-level permissions only; LegacyRowFilter=uses ReadRLSFilterID without RecordAccessGrant; RecordGrant=governed via __mj.RecordAccessGrant).';

COMMENT ON COLUMN __mj."Entity"."HasContainmentClosure" IS 'When 1, this entity maintains InheritanceScope=Containment edges in __mj.RecordHierarchyClosure for query-time ancestor inheritance.';

/* Preserve B2 fail-closed invariant at schema migration time: any entity with an active Allow */
/* ReadRLSFilterID moves immediately from Catalog -> LegacyRowFilter. */
UPDATE __mj."Entity" SET "RecordAccessModel" = 'LegacyRowFilter'
WHERE
  "RecordAccessModel" = 'Catalog'
  AND EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission" AS "ep"
    WHERE
      "ep"."EntityID" = __mj."Entity"."ID"
      AND (
        "ep"."Type" IS NULL OR "ep"."Type" <> 'Deny'
      )
      AND "ep"."CanRead" = TRUE
      AND NOT "ep"."ReadRLSFilterID" IS NULL
  );

/* Preserve B2 fail-closed invariant across subsequent metadata syncs & Admin writes without CodeGen */
CREATE OR REPLACE FUNCTION __mj."trgEntityPermission_EnforceRecordAccessModel_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
  IF (NEW."Type" IS NULL OR NEW."Type" <> 'Deny')
     AND NEW."CanRead" = TRUE
     AND NEW."ReadRLSFilterID" IS NOT NULL THEN
    UPDATE __mj."Entity"
    SET "RecordAccessModel" = 'LegacyRowFilter'
    WHERE "ID" = NEW."EntityID"
      AND "RecordAccessModel" = 'Catalog';
  END IF;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION __mj."trgEntityPermission_EnforceRecordAccessModel_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgEntityPermission_EnforceRecordAccessModel" ON __mj."EntityPermission";
CREATE TRIGGER "trgEntityPermission_EnforceRecordAccessModel"
AFTER INSERT OR UPDATE OF "EntityID", "Type", "CanRead", "ReadRLSFilterID"
ON __mj."EntityPermission"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgEntityPermission_EnforceRecordAccessModel_func"();

/* ----------------------------------------------------------------------------- */
/* 6. __mj.vwUserEffectivePrincipals (security_invoker + security_barrier Helper) */
/*    Revoked from PUBLIC, cdp_UI, cdp_Developer, cdp_Integration (matching      */
/*    vwUserHeldAuthorizations) so direct DB clients cannot enumerate all users'  */
/*    PrincipalGroupMember or RecordHierarchyClosure rows; native PG RLS runs    */
/*    under the service/bypass role or SECURITY DEFINER helpers.                 */
/* ----------------------------------------------------------------------------- */
CREATE OR REPLACE VIEW __mj."vwUserEffectivePrincipals"
WITH (security_invoker = true, security_barrier = true) AS
/* 1. Direct User Identity (Tier 0, Direct; excludes shared anonymous service principal) */
SELECT
  "u"."ID" AS "UserID",
  CAST('User' AS VARCHAR(50)) AS "PrincipalType",
  "u"."ID" AS "PrincipalID",
  CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
  FALSE AS "ViaHierarchy"
FROM __mj."User" AS "u"
WHERE
  "u"."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
UNION ALL
/* 2. Direct Assigned Roles (Tier 1, Direct; excludes shared anonymous service principal) */
SELECT
  "ur"."UserID" AS "UserID",
  CAST('Role' AS VARCHAR(50)) AS "PrincipalType",
  "ur"."RoleID" AS "PrincipalID",
  CAST(1 AS SMALLINT) AS "MaxVisibilityTier",
  FALSE AS "ViaHierarchy"
FROM __mj."UserRole" AS "ur"
WHERE
  "ur"."UserID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
UNION ALL
/* 3. Employee + Reporting-Chain Subordinates (Fixed MJ: Employees EntityID = 'D5238F34-2837-EF11-86D4-6045BDEE16E6') */
SELECT
  "u"."ID" AS "UserID",
  CAST('Employee' AS VARCHAR(50)) AS "PrincipalType",
  "rhc"."DescendantUUID" AS "PrincipalID",
  CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
  ("rhc"."Depth" > 0) AS "ViaHierarchy"
FROM __mj."User" AS "u"
INNER JOIN __mj."RecordHierarchyClosure" AS "rhc"
  ON "rhc"."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
  AND "rhc"."InheritanceScope" = 'Reporting'
  AND "rhc"."AncestorUUID" = "u"."EmployeeID"
WHERE
  NOT "u"."EmployeeID" IS NULL
  AND "u"."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND NOT "rhc"."DescendantUUID" IS NULL
UNION ALL
/* 4. Subordinate User Identities via Employee Reporting Chain (enables UserID-owned entities to inherit up org chart) */
SELECT
  "u"."ID" AS "UserID",
  CAST('User' AS VARCHAR(50)) AS "PrincipalType",
  "subU"."ID" AS "PrincipalID",
  CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
  TRUE AS "ViaHierarchy"
FROM __mj."User" AS "u"
INNER JOIN __mj."RecordHierarchyClosure" AS "rhc"
  ON "rhc"."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
  AND "rhc"."InheritanceScope" = 'Reporting'
  AND "rhc"."AncestorUUID" = "u"."EmployeeID"
  AND "rhc"."Depth" > 0
INNER JOIN __mj."User" AS "subU"
  ON "subU"."EmployeeID" = "rhc"."DescendantUUID"
WHERE
  NOT "u"."EmployeeID" IS NULL
  AND "u"."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND "subU"."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
UNION ALL
/* 5. Active Employee Company Boundary (Tier 1, Direct) */
SELECT
  "u"."ID" AS "UserID",
  CAST('Company' AS VARCHAR(50)) AS "PrincipalType",
  "e"."CompanyID" AS "PrincipalID",
  CAST(1 AS SMALLINT) AS "MaxVisibilityTier",
  FALSE AS "ViaHierarchy"
FROM __mj."User" AS "u"
INNER JOIN __mj."Employee" AS "e"
  ON "e"."ID" = "u"."EmployeeID"
WHERE
  NOT "u"."EmployeeID" IS NULL
  AND "u"."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND "e"."Active" = TRUE
  AND NOT "e"."CompanyID" IS NULL
UNION ALL
/* 6. Unified User Group / Org / Space / Committee / Person Memberships (+ optional 1-hop flat closure expansion) */
SELECT
  "pgm"."MemberID" AS "UserID",
  "pgm"."PrincipalType" AS "PrincipalType",
  COALESCE("rhc"."DescendantUUID", "pgm"."PrincipalID") AS "PrincipalID",
  "pgm"."TierLevel" AS "MaxVisibilityTier",
  (COALESCE("rhc"."Depth", 0) > 0) AS "ViaHierarchy"
FROM __mj."PrincipalGroupMember" AS "pgm"
LEFT JOIN __mj."RecordHierarchyClosure" AS "rhc"
  ON NOT "pgm"."PrincipalHierarchyEntityID" IS NULL
  AND "rhc"."EntityID" = "pgm"."PrincipalHierarchyEntityID"
  AND "rhc"."InheritanceScope" = COALESCE("pgm"."PrincipalHierarchyScope", 'Default')
  AND "rhc"."AncestorUUID" = "pgm"."PrincipalID"
WHERE
  "pgm"."MemberType" = 'User'
  AND "pgm"."MemberID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND "pgm"."IsActive" = TRUE
  AND (
    "pgm"."ExpiresAt" IS NULL OR "pgm"."ExpiresAt" > NOW()
  )
UNION ALL
/* 7. Role-Based Group / Org / Space / Queue Memberships (+ optional 1-hop flat closure expansion; excludes anonymous service principal) */
SELECT
  "ur"."UserID" AS "UserID",
  "pgm"."PrincipalType" AS "PrincipalType",
  COALESCE("rhc"."DescendantUUID", "pgm"."PrincipalID") AS "PrincipalID",
  "pgm"."TierLevel" AS "MaxVisibilityTier",
  (COALESCE("rhc"."Depth", 0) > 0) AS "ViaHierarchy"
FROM __mj."UserRole" AS "ur"
INNER JOIN __mj."PrincipalGroupMember" AS "pgm"
  ON "pgm"."MemberType" = 'Role'
  AND "pgm"."MemberID" = "ur"."RoleID"
  AND "pgm"."IsActive" = TRUE
  AND (
    "pgm"."ExpiresAt" IS NULL OR "pgm"."ExpiresAt" > NOW()
  )
LEFT JOIN __mj."RecordHierarchyClosure" AS "rhc"
  ON NOT "pgm"."PrincipalHierarchyEntityID" IS NULL
  AND "rhc"."EntityID" = "pgm"."PrincipalHierarchyEntityID"
  AND "rhc"."InheritanceScope" = COALESCE("pgm"."PrincipalHierarchyScope", 'Default')
  AND "rhc"."AncestorUUID" = "pgm"."PrincipalID"
WHERE
  "ur"."UserID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
UNION ALL
/* 8. Subordinate User Identities via Person Reporting Chain (covers non-Employee Users linked via Person.SupervisorPersonID) */
SELECT
  "mgrPgm"."MemberID" AS "UserID",
  CAST('User' AS VARCHAR(50)) AS "PrincipalType",
  "subPgm"."MemberID" AS "PrincipalID",
  CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
  TRUE AS "ViaHierarchy"
FROM __mj."PrincipalGroupMember" AS "mgrPgm"
INNER JOIN __mj."RecordHierarchyClosure" AS "rhc"
  ON NOT "mgrPgm"."PrincipalHierarchyEntityID" IS NULL
  AND "rhc"."EntityID" = "mgrPgm"."PrincipalHierarchyEntityID"
  AND "rhc"."InheritanceScope" = 'Reporting'
  AND "rhc"."AncestorUUID" = "mgrPgm"."PrincipalID"
  AND "rhc"."Depth" > 0
INNER JOIN __mj."PrincipalGroupMember" AS "subPgm"
  ON "subPgm"."PrincipalType" = "mgrPgm"."PrincipalType"
  AND "subPgm"."PrincipalID" = "rhc"."DescendantUUID"
  AND "subPgm"."MemberType" = 'User'
  AND "subPgm"."MemberID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND "subPgm"."IsActive" = TRUE
  AND (
    "subPgm"."ExpiresAt" IS NULL OR "subPgm"."ExpiresAt" > NOW()
  )
WHERE
  "mgrPgm"."PrincipalType" = 'Person'
  AND "mgrPgm"."MemberType" = 'User'
  AND "mgrPgm"."MemberID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND "mgrPgm"."IsActive" = TRUE
  AND (
    "mgrPgm"."ExpiresAt" IS NULL OR "mgrPgm"."ExpiresAt" > NOW()
  );

/* ----------------------------------------------------------------------------- */
/* 7. Role Permissions, vwEntities Refresh, and spDeleteEntityWithCoreDependencies */
/* ----------------------------------------------------------------------------- */
REVOKE ALL ON __mj."vwUserEffectivePrincipals" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."PrincipalGroupMember" TO mj_rls_bypass;
    GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."RecordHierarchyClosure" TO mj_rls_bypass;
    GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."RecordAccessGrant" TO mj_rls_bypass;
    GRANT SELECT ON __mj."Entity" TO mj_rls_bypass;
    GRANT SELECT ON __mj."EntityAccessPolicy" TO mj_rls_bypass;
    GRANT SELECT ON __mj."vwUserEffectivePrincipals" TO mj_rls_bypass;
  END IF;
END $$;

-- Recreate custom base view __mj."vwEntities" appending the two new Entity columns
CREATE OR REPLACE VIEW __mj."vwEntities" AS
 SELECT e."ID",
    e."ParentID",
    e."Name",
    e."NameSuffix",
    e."Description",
    e."AutoUpdateDescription",
    e."BaseTable",
    e."BaseView",
    e."BaseViewGenerated",
    e."SchemaName",
    e."VirtualEntity",
    e."TrackRecordChanges",
    e."AuditRecordAccess",
    e."AuditViewRuns",
    e."IncludeInAPI",
    e."AllowAllRowsAPI",
    e."AllowUpdateAPI",
    e."AllowCreateAPI",
    e."AllowDeleteAPI",
    e."CustomResolverAPI",
    e."AllowUserSearchAPI",
    e."FullTextSearchEnabled",
    e."FullTextCatalog",
    e."FullTextCatalogGenerated",
    e."FullTextIndex",
    e."FullTextIndexGenerated",
    e."FullTextSearchFunction",
    e."FullTextSearchFunctionGenerated",
    e."UserViewMaxRows",
    e."spCreate",
    e."spUpdate",
    e."spDelete",
    e."spCreateGenerated",
    e."spUpdateGenerated",
    e."spDeleteGenerated",
    e."CascadeDeletes",
    e."DeleteType",
    e."AllowRecordMerge",
    e."spMatch",
    e."RelationshipDefaultDisplayType",
    e."UserFormGenerated",
    e."EntityObjectSubclassName",
    e."EntityObjectSubclassImport",
    e."PreferredCommunicationField",
    e."Icon",
    e."__mj_CreatedAt",
    e."__mj_UpdatedAt",
    e."ScopeDefault",
    e."RowsToPackWithSchema",
    e."RowsToPackSampleMethod",
    e."RowsToPackSampleCount",
    e."RowsToPackSampleOrder",
    e."AutoRowCountFrequency",
    e."RowCount",
    e."RowCountRunAt",
    e."Status",
    e."DisplayName",
    e."AllowMultipleSubtypes",
    e."AutoUpdateFullTextSearch",
    e."AutoUpdateAllowUserSearchAPI",
    e."TrustServerCacheCompletely",
    e."SupportsGeoCoding",
    e."AutoUpdateSupportsGeoCoding",
    e."AllowCaching",
    e."DetectExternalChanges",
    e."CodeName",
    e."ClassName",
    e."BaseTableCodeName",
    par."Name" AS "ParentEntity",
    par."BaseTable" AS "ParentBaseTable",
    par."BaseView" AS "ParentBaseView",
    si."CanonicalSchemaName",
    e."ExternalDataSourceID",
    e."ExternalObjectName",
    e."GeneratedBaseViewName",
    e."AllowDirectSQLInsert",
    e."AllowDirectSQLUpdate",
    e."AllowDirectSQLDelete",
    e."Configuration",
    e."SubtypeSelector",
    e."AutoUpdateDisplayName",
    e."EnableFieldLevelSecurity",
    e."AllowMetadataOverrides",
    e."RecordAccessModel",
    e."HasContainmentClosure"
   FROM __mj."Entity" e
     LEFT JOIN __mj."Entity" par ON e."ParentID" = par."ID"
     LEFT JOIN __mj."SchemaInfo" si ON e."SchemaName"::text = si."SchemaName"::text;
GRANT SELECT ON __mj."vwEntities" TO "cdp_UI", "cdp_Developer", "cdp_Integration";

-- ===================== HAND-FINISHED (spDeleteEntityWithCoreDependencies) =====================
CREATE OR REPLACE FUNCTION __mj."spDeleteEntityWithCoreDependencies"(p_entityid uuid)
 RETURNS SETOF record
 LANGUAGE plpgsql
AS $function$
DECLARE
    -- The policy's delete and null references (packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json).
    v_handled  text[] := ARRAY[
        'AccessControlRule.EntityID',
        'ActionExecutionLog.TargetEntityID',
        'AIAgentContextItem.ItemEntityID',
        'AIAgentLearningCycleProposal.AppliedEntityID',
        'AIAgentLearningCycleProposal.PrimaryScopeEntityID',
        'AIAgentLearningCycleProposalSource.SourceEntityID',
        'AIAgentExample.PrimaryScopeEntityID',
        'AIAgentNote.PrimaryScopeEntityID',
        'AIAgentRun.PrimaryScopeEntityID',
        'AIAgentSession.LinkedEntityID',
        'ApplicationEntity.EntityID',
        'ArchiveConfigurationEntity.EntityID',
        'ArchiveRunDetail.EntityID',
        'Artifact.DelegateEntityID',
        'AuditLog.EntityID',
        'CalendarEventLink.EntityID',
        'ClusterAnalysis.EntityID',
        'CommunicationEndpointPrincipal.EntityID',
        'CommunicationLog.EntityID',
        'CommunicationPrincipal.EntityID',
        'CommunicationPrincipalPreference.EntityID',
        'CommunicationSenderType.EntityID',
        'CommunicationSuppression.EntityID',
        'CompanyIntegrationEntityMap.EntityID',
        'CompanyIntegrationRecordMap.EntityID',
        'CompanyIntegrationRunDetail.EntityID',
        'ContentSource.EntityID',
        'Conversation.LinkedEntityID',
        'ConversationDetail.SourceEntityID',
        'DataContextItem.EntityID',
        'DatasetItem.EntityID',
        'DuplicateRun.EntityID',
        'EntityAction.EntityID',
        'EntityAction.ScopeEntityID',
        'EntityAIAction.EntityID',
        'EntityAIAction.OutputEntityID',
        'EntityAlternateBaseView.EntityID',
        'EntityCommunicationMessageType.EntityID',
        'EntityDocument.EntityID',
        'EntityField.EntityID',
        'EntityField.RelatedEntityID',
        'EntityFormContribution.EntityID',
        'EntityFormContribution.RelatedEntityID',
        'EntityFormOverride.EntityID',
        'EntityIndex.EntityID',
        'EntityOrganicKey.EntityID',
        'EntityOrganicKeyRelatedEntity.RelatedEntityID',
        'EntityPermission.EntityID',
        'EntityRecordDocument.EntityID',
        'EntityRelationship.EntityID',
        'EntityRelationship.RelatedEntityID',
        'EntitySetting.EntityID',
        'EntityUniqueKey.EntityID',
        'FeatureValue.EntityID',
        'FieldSuggestion.EvidenceEntityID',
        'FileEntityRecordLink.EntityID',
        'FormChromeRule.EntityID',
        'FormChromeRule.RelatedEntityID',
        'GraphEdge.SourceEntityID',
        'GraphEdge.TargetEntityID',
        'GraphEdgeTypeEndpoint.EntityID',
        'GraphLink.EntityID',
        'GeneratedCode.LinkedEntityID',
        'IdentityClaim.EntityID',
        'IntegrationURLFormat.EntityID',
        'InteractionLink.EntityID',
        'List.EntityID',
        'MaterializedResult.GeneratedEntityID',
        'MaterializedResult.SourceEntityID',
        'MetadataOverride.EntityID',
        'MLModelScoringBinding.TargetEntityID',
        'MLScoringRun.ScopeEntityID',
        'MLTrainingPipeline.TargetEntityID',
        'NotetakerSession.HostEntityID',
        'NotetakerSessionParticipant.ParticipantEntityID',
        'NotetakerType.TargetEntityID',
        'ProcessRunDetail.EntityID',
        'ProcessRun.EntityID',
        'QueryEntity.EntityID',
        'QueryField.SourceEntityID',
        'RecommendationItem.DestinationEntityID',
        'Recommendation.SourceEntityID',
        'RecordArtifact.EntityID',
        'RecordChange.EntityID',
        'RecordCloneLogItem.EntityID',
        'RecordCloneLog.RootEntityID',
        'RecordGeoCode.EntityID',
        'RecordLink.SourceEntityID',
        'RecordLink.TargetEntityID',
        'RecordMergeLog.EntityID',
        'RecordProcess.EntityID',
        'RecordProcessWatermark.EntityID',
        'ResourceType.CategoryEntityID',
        'ResourceType.EntityID',
        'RubricEvaluation.ContextEntityID',
        'RubricEvaluation.SubjectEntityID',
        'ScopedNotificationConfig.PrimaryScopeEntityID',
        'ScopedPromptConfig.PrimaryScopeEntityID',
        'ScopedPromptPart.PrimaryScopeEntityID',
        'SearchScopeEntity.EntityID',
        'SignatureRequest.EntityID',
        'SystemEvent.EntityID',
        'TaggedItem.EntityID',
        'TagScope.ScopeEntityID',
        'TemplateParam.EntityID',
        'TestRun.TargetLogEntityID',
        'Transcript.HostEntityID',
        'TranscriptSegment.SpeakerEntityID',
        'UserApplicationEntity.EntityID',
        'UserConnectedAccountBinding.TargetEntityID',
        'UserFavorite.EntityID',
        'User.LinkedEntityID',
        'UserRecordLog.EntityID',
        'UserViewCategory.EntityID',
        'UserView.EntityID',
        'VersionLabel.EntityID',
        'EntityAccessPolicy.EntityID',
        'EntityAccessPolicy.SourceEntityID',
        'PrincipalGroupMember.PrincipalHierarchyEntityID',
        'PrincipalGroupMember.SourceEntityID',
        'RecordAccessGrant.EntityID',
        'RecordAccessGrant.SourceEntityID',
        'RecordHierarchyClosure.EntityID',
        'VersionLabelItem.EntityID',
        'WorkActivity.SourceEntityID'
    ];
    v_ref      record;
    v_found    boolean;
    v_blockers text[] := ARRAY[]::text[];
    -- Rows this function deletes that other rows can reference, captured before any delete.
    v_EntityFieldIDs uuid[];
    v_EntityIndexIDs uuid[];
    v_UserViewIDs uuid[];
    v_UserViewCategoryIDs uuid[];
    v_UserViewRunIDs uuid[];
    v_ListIDs uuid[];
    v_EntityDocumentIDs uuid[];
    v_EntityRecordDocumentIDs uuid[];
    v_DuplicateRunIDs uuid[];
    v_DuplicateRunDetailIDs uuid[];
    v_EntityActionIDs uuid[];
    v_AlternateBaseViewIDs uuid[];
    v_MessageTypeIDs uuid[];
    v_OrganicKeyIDs uuid[];
    v_CommsPrincipalIDs uuid[];
    v_CommsPreferenceIDs uuid[];
    v_CommsSuppressionIDs uuid[];
    v_IntegrationEntityMapIDs uuid[];
    v_IntegrationRunDetailIDs uuid[];
    v_PipelineIDs uuid[];
    v_MLModelIDs uuid[];
    v_ProcessRunDetailIDs uuid[];
    v_RecommendationIDs uuid[];
    v_RecordCloneLogIDs uuid[];
    v_RecordMergeLogIDs uuid[];
    v_RecordProcessIDs uuid[];
    v_RubricEvaluationIDs uuid[];
    v_ResourceTypeIDs uuid[];
    v_AgentNoteIDs uuid[];
    v_AgentExampleIDs uuid[];
    v_ScopedPromptPartIDs uuid[];
    v_GraphEdgeIDs uuid[];
    v_ProposalIDs uuid[];
BEGIN
    -- ── Precondition: refuse to start if something not covered by the policy points at this entity ──
    -- Only NO ACTION / RESTRICT foreign keys can block the final DELETE (confdeltype 'a' / 'r');
    -- CASCADE, SET NULL and SET DEFAULT are cleared by PostgreSQL itself.
    FOR v_ref IN
        SELECT DISTINCT n.nspname AS sch, t.relname AS tbl, a.attname AS col
        FROM pg_constraint c
        JOIN pg_class t     ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f'
          AND c.confrelid = '__mj."Entity"'::regclass
          AND c.confdeltype IN ('a', 'r')
          AND NOT (n.nspname = '__mj' AND (t.relname || '.' || a.attname) = ANY (v_handled))
        ORDER BY 1, 2, 3
    LOOP
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I = $1)', v_ref.sch, v_ref.tbl, v_ref.col)
            INTO v_found USING p_EntityID;
        IF v_found THEN
            v_blockers := v_blockers || (v_ref.sch || '.' || v_ref.tbl || '.' || v_ref.col);
        END IF;
    END LOOP;

    IF cardinality(v_blockers) > 0 THEN
        RAISE EXCEPTION 'Cannot delete entity %: rows still reference it through foreign keys this procedure does not clear (%). Clear them first. Nothing has been deleted.',
            p_EntityID, left(array_to_string(v_blockers, ', '), 1600);
    END IF;

    -- ── Rows this function deletes that other rows can reference: capture their IDs up front ──
    v_EntityFieldIDs := ARRAY(SELECT "ID" FROM __mj."EntityField" WHERE "EntityID" = p_EntityID);

    v_EntityIndexIDs := ARRAY(SELECT "ID" FROM __mj."EntityIndex" WHERE "EntityID" = p_EntityID);

    v_UserViewIDs := ARRAY(SELECT "ID" FROM __mj."UserView" WHERE "EntityID" = p_EntityID);

    v_UserViewCategoryIDs := ARRAY(SELECT "ID" FROM __mj."UserViewCategory" WHERE "EntityID" = p_EntityID);

    v_UserViewRunIDs := ARRAY(SELECT "ID" FROM __mj."UserViewRun" WHERE "UserViewID" = ANY (v_UserViewIDs));

    v_ListIDs := ARRAY(SELECT "ID" FROM __mj."List" WHERE "EntityID" = p_EntityID);

    v_EntityDocumentIDs := ARRAY(SELECT "ID" FROM __mj."EntityDocument" WHERE "EntityID" = p_EntityID);

    v_EntityRecordDocumentIDs := ARRAY(SELECT "ID" FROM __mj."EntityRecordDocument"
        WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs));

    v_DuplicateRunIDs := ARRAY(SELECT "ID" FROM __mj."DuplicateRun"
        WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs));

    v_DuplicateRunDetailIDs := ARRAY(SELECT "ID" FROM __mj."DuplicateRunDetail"
        WHERE "DuplicateRunID" = ANY (v_DuplicateRunIDs));

    v_EntityActionIDs := ARRAY(SELECT "ID" FROM __mj."EntityAction"
        WHERE "EntityID" = p_EntityID OR "ScopeEntityID" = p_EntityID);

    v_AlternateBaseViewIDs := ARRAY(SELECT "ID" FROM __mj."EntityAlternateBaseView" WHERE "EntityID" = p_EntityID);

    v_MessageTypeIDs := ARRAY(SELECT "ID" FROM __mj."EntityCommunicationMessageType" WHERE "EntityID" = p_EntityID);
    -- Communications V2: rows keyed to a record of this entity
    v_CommsPrincipalIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationPrincipal" WHERE "EntityID" = p_EntityID);
    v_CommsPreferenceIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationPrincipalPreference" WHERE "EntityID" = p_EntityID);
    -- Only principal-only suppressions go with the entity. A suppression that also names an endpoint
    -- (a hard bounce or spam complaint recorded against a principal) keeps blocking that address.
    v_CommsSuppressionIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationSuppression" WHERE "EntityID" = p_EntityID AND "CommunicationEndpointID" IS NULL);

    v_OrganicKeyIDs := ARRAY(SELECT "ID" FROM __mj."EntityOrganicKey" WHERE "EntityID" = p_EntityID);

    v_IntegrationEntityMapIDs := ARRAY(SELECT "ID" FROM __mj."CompanyIntegrationEntityMap" WHERE "EntityID" = p_EntityID);

    v_IntegrationRunDetailIDs := ARRAY(SELECT "ID" FROM __mj."CompanyIntegrationRunDetail" WHERE "EntityID" = p_EntityID);

    v_PipelineIDs := ARRAY(SELECT "ID" FROM __mj."MLTrainingPipeline" WHERE "TargetEntityID" = p_EntityID);

    v_MLModelIDs := ARRAY(SELECT "ID" FROM __mj."MLModel" WHERE "PipelineID" = ANY (v_PipelineIDs));

    v_ProcessRunDetailIDs := ARRAY(SELECT "ID" FROM __mj."ProcessRunDetail" WHERE "EntityID" = p_EntityID);

    v_RecommendationIDs := ARRAY(SELECT "ID" FROM __mj."Recommendation" WHERE "SourceEntityID" = p_EntityID);

    v_RecordCloneLogIDs := ARRAY(SELECT "ID" FROM __mj."RecordCloneLog" WHERE "RootEntityID" = p_EntityID);

    v_RecordMergeLogIDs := ARRAY(SELECT "ID" FROM __mj."RecordMergeLog" WHERE "EntityID" = p_EntityID);

    v_RecordProcessIDs := ARRAY(SELECT "ID" FROM __mj."RecordProcess" WHERE "EntityID" = p_EntityID);

    v_RubricEvaluationIDs := ARRAY(SELECT "ID" FROM __mj."RubricEvaluation" WHERE "SubjectEntityID" = p_EntityID);

    v_ResourceTypeIDs := ARRAY(SELECT "ID" FROM __mj."ResourceType" WHERE "EntityID" = p_EntityID);

    v_AgentNoteIDs := ARRAY(SELECT "ID" FROM __mj."AIAgentNote" WHERE "PrimaryScopeEntityID" = p_EntityID);

    v_AgentExampleIDs := ARRAY(SELECT "ID" FROM __mj."AIAgentExample" WHERE "PrimaryScopeEntityID" = p_EntityID);

    v_ScopedPromptPartIDs := ARRAY(SELECT "ID" FROM __mj."ScopedPromptPart" WHERE "PrimaryScopeEntityID" = p_EntityID);

    v_GraphEdgeIDs := ARRAY(SELECT "ID" FROM __mj."GraphEdge" WHERE "SourceEntityID" = p_EntityID OR "TargetEntityID" = p_EntityID);

    v_ProposalIDs := ARRAY(SELECT "ID" FROM __mj."AIAgentLearningCycleProposal" WHERE "PrimaryScopeEntityID" = p_EntityID);

    -- RecordChange can be large, so its doomed set stays a subquery instead of a table variable.

    -- ── Nullable references to this entity: cleared, the rows survive ──
    UPDATE __mj."ActionExecutionLog" SET "TargetEntityID" = NULL WHERE "TargetEntityID" = p_EntityID;
    UPDATE __mj."AIAgentLearningCycleProposal" SET "AppliedEntityID" = NULL, "AppliedRecordID" = NULL WHERE "AppliedEntityID" = p_EntityID;
    UPDATE __mj."AIAgentRun" SET "PrimaryScopeEntityID" = NULL WHERE "PrimaryScopeEntityID" = p_EntityID;
    -- CK_AIAgentSession_LinkBinding / CK_Conversation_LinkBinding / CK_Artifact_DelegateBinding: both columns or neither
    UPDATE __mj."AIAgentSession" SET "LinkedEntityID" = NULL, "LinkedRecordID" = NULL WHERE "LinkedEntityID" = p_EntityID;
    UPDATE __mj."Artifact" SET "DelegateEntityID" = NULL, "DelegateRecordID" = NULL WHERE "DelegateEntityID" = p_EntityID;
    UPDATE __mj."AuditLog" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."ClusterAnalysis" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."ContentSource" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- CK_CommunicationLog_PrincipalPair: EntityID and RecordID are set together or not at all
    UPDATE __mj."CommunicationLog" SET "EntityID" = NULL, "RecordID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."CommunicationSenderType" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- CK_Conversation_LinkBinding / CK_Conversation_AnchorLinkBinding: clear LinkedRecordID and anchor columns with LinkedEntityID
    UPDATE __mj."Conversation" SET "LinkedEntityID" = NULL, "LinkedRecordID" = NULL, "AnchorType" = NULL, "AnchorKey" = NULL, "AnchorMetadata" = NULL WHERE "LinkedEntityID" = p_EntityID;
    -- CK_ConversationDetail_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE __mj."ConversationDetail" SET "SourceEntityID" = NULL, "SourceRecordID" = NULL WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."DataContextItem" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- Other entities' fields that point AT this entity (#3561)
    UPDATE __mj."EntityField" SET "RelatedEntityID" = NULL WHERE "RelatedEntityID" = p_EntityID;
    -- CK_FieldSuggestion_EvidencePair: clear EvidenceRecordID and EvidencePassageRef with EvidenceEntityID
    UPDATE __mj."FieldSuggestion" SET "EvidenceEntityID" = NULL, "EvidenceRecordID" = NULL, "EvidencePassageRef" = NULL WHERE "EvidenceEntityID" = p_EntityID;
    UPDATE __mj."NotetakerSession" SET "HostEntityID" = NULL, "HostRecordID" = NULL WHERE "HostEntityID" = p_EntityID;
    UPDATE __mj."NotetakerSessionParticipant" SET "ParticipantEntityID" = NULL, "ParticipantRecordID" = NULL WHERE "ParticipantEntityID" = p_EntityID;
    UPDATE __mj."NotetakerType" SET "TargetEntityID" = NULL WHERE "TargetEntityID" = p_EntityID;
    UPDATE __mj."Transcript" SET "HostEntityID" = NULL, "HostRecordID" = NULL WHERE "HostEntityID" = p_EntityID;
    UPDATE __mj."TranscriptSegment" SET "SpeakerEntityID" = NULL, "SpeakerRecordID" = NULL WHERE "SpeakerEntityID" = p_EntityID;
    UPDATE __mj."GeneratedCode" SET "LinkedEntityID" = NULL WHERE "LinkedEntityID" = p_EntityID;
    UPDATE __mj."IdentityClaim" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."MaterializedResult" SET "GeneratedEntityID" = NULL WHERE "GeneratedEntityID" = p_EntityID;
    UPDATE __mj."MaterializedResult" SET "SourceEntityID" = NULL WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."MetadataOverride" SET "EntityID" = NULL, "Status" = 'Orphaned', "ValidationErrorMessage" = 'Target entity was retired.', "LastCoreChangeDetectedAt" = NOW() WHERE "EntityID" = p_EntityID;
    UPDATE __mj."MLModelScoringBinding" SET "TargetEntityID" = NULL WHERE "TargetEntityID" = p_EntityID;
    UPDATE __mj."ProcessRun" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."QueryField" SET "SourceEntityID" = NULL WHERE "SourceEntityID" = p_EntityID;
    -- ResourceType references Entity twice; EntityID is a delete (below), CategoryEntityID is cleared (#4483)
    UPDATE __mj."ResourceType" SET "CategoryEntityID" = NULL WHERE "CategoryEntityID" = p_EntityID;
    -- CK_RubricEvaluation_ContextPair: both columns or neither
    UPDATE __mj."RubricEvaluation" SET "ContextEntityID" = NULL, "ContextRecordID" = NULL WHERE "ContextEntityID" = p_EntityID;
    UPDATE __mj."SignatureRequest" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- SystemEvent has a physical FK but no entity, so generated metadata does not list it
    UPDATE __mj."SystemEvent" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."TemplateParam" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."TestRun" SET "TargetLogEntityID" = NULL WHERE "TargetLogEntityID" = p_EntityID;
    UPDATE __mj."User" SET "LinkedEntityID" = NULL WHERE "LinkedEntityID" = p_EntityID;
    UPDATE __mj."VersionLabel" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- CK_WorkActivity_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE __mj."WorkActivity" SET "SourceEntityID" = NULL, "SourceRecordID" = NULL WHERE "SourceEntityID" = p_EntityID;

    -- ── Nullable references to rows deleted below: cleared first ──
    UPDATE __mj."AIAgentNote" SET "ConsolidatedIntoNoteID" = NULL WHERE "ConsolidatedIntoNoteID" = ANY (v_AgentNoteIDs);
    UPDATE __mj."AIAgentNote" SET "OriginProposalID" = NULL WHERE "OriginProposalID" = ANY (v_ProposalIDs);
    UPDATE __mj."AISkill" SET "OriginProposalID" = NULL WHERE "OriginProposalID" = ANY (v_ProposalIDs);
    UPDATE __mj."AIAgentLearningCycleProposal" SET "SupersedesProposalID" = NULL WHERE "SupersedesProposalID" = ANY (v_ProposalIDs);
    UPDATE __mj."AIAgentLearningCycleProposal" SET "AppliedNoteID" = NULL WHERE "AppliedNoteID" = ANY (v_AgentNoteIDs);
    UPDATE __mj."AIAgentLearningCycleProposal" SET "AppliedGraphEdgeID" = NULL WHERE "AppliedGraphEdgeID" = ANY (v_GraphEdgeIDs);
    UPDATE __mj."ErrorLog" SET "CompanyIntegrationRunDetailID" = NULL WHERE "CompanyIntegrationRunDetailID" = ANY (v_IntegrationRunDetailIDs);
    UPDATE __mj."ActionExecutionLog" SET "EntityActionID" = NULL WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    UPDATE __mj."EntityAlternateBaseView" SET "ParentID" = NULL WHERE "ParentID" = ANY (v_AlternateBaseViewIDs);
    UPDATE __mj."EntityCommunicationMessageType" SET "CommunicationPrincipalID" = NULL WHERE "CommunicationPrincipalID" = ANY (v_CommsPrincipalIDs);
    UPDATE __mj."QueryEntity" SET "AlternateBaseViewID" = NULL WHERE "AlternateBaseViewID" = ANY (v_AlternateBaseViewIDs);
    UPDATE __mj."ContentSource" SET "EntityDocumentID" = NULL WHERE "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    UPDATE __mj."ContentItem" SET "EntityRecordDocumentID" = NULL WHERE "EntityRecordDocumentID" = ANY (v_EntityRecordDocumentIDs);
    UPDATE __mj."DuplicateRun" SET "SourceListID" = NULL WHERE "SourceListID" = ANY (v_ListIDs);
    UPDATE __mj."RecordProcess" SET "ScopeListID" = NULL WHERE "ScopeListID" = ANY (v_ListIDs);
    UPDATE __mj."MLTrainingRun" SET "ResultingModelID" = NULL WHERE "ResultingModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."FeatureValue" SET "ProcessRunDetailID" = NULL WHERE "ProcessRunDetailID" = ANY (v_ProcessRunDetailIDs);
    UPDATE __mj."RecordChange" SET "RestoredFromID" = NULL
        WHERE "RestoredFromID" IN (SELECT "ID" FROM __mj."RecordChange" WHERE "EntityID" = p_EntityID);
    UPDATE __mj."DuplicateRunDetailMatch" SET "RecordMergeLogID" = NULL WHERE "RecordMergeLogID" = ANY (v_RecordMergeLogIDs);
    UPDATE __mj."FeatureValueCache" SET "RecordProcessID" = NULL WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    UPDATE __mj."MLModelScoringBinding" SET "RecordProcessID" = NULL WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    UPDATE __mj."ProcessRun" SET "RecordProcessID" = NULL WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    UPDATE __mj."MagicLinkInvite" SET "ResourceTypeID" = NULL WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    UPDATE __mj."UserNotification" SET "ResourceTypeID" = NULL WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    UPDATE __mj."RubricEvaluation" SET "SupersedesEvaluationID" = NULL WHERE "SupersedesEvaluationID" = ANY (v_RubricEvaluationIDs);
    UPDATE __mj."UserView" SET "CategoryID" = NULL WHERE "CategoryID" = ANY (v_UserViewCategoryIDs);
    UPDATE __mj."UserViewCategory" SET "ParentID" = NULL WHERE "ParentID" = ANY (v_UserViewCategoryIDs);
    UPDATE __mj."DataContextItem" SET "ViewID" = NULL WHERE "ViewID" = ANY (v_UserViewIDs);
    UPDATE __mj."EntityRelationship" SET "DisplayUserViewID" = NULL WHERE "DisplayUserViewID" = ANY (v_UserViewIDs);
    UPDATE __mj."List" SET "SourceViewID" = NULL WHERE "SourceViewID" = ANY (v_UserViewIDs);
    UPDATE __mj."RecordProcess" SET "ScopeViewID" = NULL WHERE "ScopeViewID" = ANY (v_UserViewIDs);

    -- ── Deletes, children before parents ──

    -- Entity fields: values and permissions first; the EntityField rows go last, just before Entity
    DELETE FROM __mj."EntityFieldValue" WHERE "EntityFieldID" = ANY (v_EntityFieldIDs);
    DELETE FROM __mj."EntityFieldPermission" WHERE "EntityFieldID" = ANY (v_EntityFieldIDs);
    DELETE FROM __mj."EntityIndexField"
        WHERE "EntityFieldID" = ANY (v_EntityFieldIDs)
           OR "EntityIndexID" = ANY (v_EntityIndexIDs);
    DELETE FROM __mj."EntityIndex" WHERE "EntityID" = p_EntityID;
    UPDATE __mj."QueryField" SET "SourceEntityFieldID" = NULL WHERE "SourceEntityFieldID" = ANY (v_EntityFieldIDs);

    -- Saved-view run history
    DELETE FROM __mj."UserViewRunDetail" WHERE "UserViewRunID" = ANY (v_UserViewRunIDs);
    DELETE FROM __mj."UserViewRun" WHERE "UserViewID" = ANY (v_UserViewIDs);

    -- Lists
    DELETE FROM __mj."ListDetail" WHERE "ListID" = ANY (v_ListIDs);
    DELETE FROM __mj."ListInvitation" WHERE "ListID" = ANY (v_ListIDs);
    DELETE FROM __mj."ListShare" WHERE "ListID" = ANY (v_ListIDs);
    DELETE FROM __mj."List" WHERE "EntityID" = p_EntityID;

    -- Duplicate detection (a run is tied to the entity directly or through its entity document)
    DELETE FROM __mj."DuplicateRunDetailMatch" WHERE "DuplicateRunDetailID" = ANY (v_DuplicateRunDetailIDs);
    DELETE FROM __mj."DuplicateRunDetail" WHERE "DuplicateRunID" = ANY (v_DuplicateRunIDs);
    DELETE FROM __mj."DuplicateRun" WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs);

    -- Entity documents
    DELETE FROM __mj."EntityDocumentRun" WHERE "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    DELETE FROM __mj."EntityDocumentSetting" WHERE "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    DELETE FROM __mj."EntityRecordDocument" WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    DELETE FROM __mj."EntityDocument" WHERE "EntityID" = p_EntityID;

    -- Entity actions (on this entity, or scoped to one of its records)
    DELETE FROM __mj."EntityActionFilter" WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    DELETE FROM __mj."EntityActionInvocation" WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    DELETE FROM __mj."EntityActionParam" WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    DELETE FROM __mj."EntityAction" WHERE "EntityID" = p_EntityID OR "ScopeEntityID" = p_EntityID;

    -- Communication message types
    DELETE FROM __mj."EntityCommunicationField" WHERE "EntityCommunicationMessageTypeID" = ANY (v_MessageTypeIDs);
    DELETE FROM __mj."EntityCommunicationMessageType" WHERE "EntityID" = p_EntityID;

    -- Communications V2. Preferences and principal-only suppressions record a choice made by a
    -- record of this entity, so they go with it, and so do the consent audit rows that point at
    -- them (an audit row must reference exactly one of the two: CK_CommunicationConsentAuditLog_OneSubject).
    -- A suppression that also names an endpoint is kept, with its principal link cleared, so the
    -- address stays blocked; its consent audit rows are kept with it.
    -- trgCommunicationConsentAuditLog_AppendOnly refuses audit deletes unless mj.comms_audit_erase = '1'
    -- (SQL Server: SESSION_CONTEXT key MJ.CommsAuditErase). Set transaction-locally, and cleared right after,
    -- so it never survives this call (on error the transaction aborts, which also resets it).
    PERFORM set_config('mj.comms_audit_erase', '1', true);
    DELETE FROM __mj."CommunicationConsentAuditLog"
        WHERE "CommunicationPrincipalPreferenceID" = ANY (v_CommsPreferenceIDs)
           OR "CommunicationSuppressionID" = ANY (v_CommsSuppressionIDs);
    PERFORM set_config('mj.comms_audit_erase', '', true);
    DELETE FROM __mj."CommunicationPrincipalPreference" WHERE "EntityID" = p_EntityID;
    UPDATE __mj."CommunicationSuppression" SET "EntityID" = NULL, "RecordID" = NULL
        WHERE "EntityID" = p_EntityID AND "CommunicationEndpointID" IS NOT NULL;
    DELETE FROM __mj."CommunicationSuppression" WHERE "EntityID" = p_EntityID AND "CommunicationEndpointID" IS NULL;
    DELETE FROM __mj."CommunicationEndpointPrincipal" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."CommunicationPrincipal" WHERE "EntityID" = p_EntityID;

    -- Organic keys
    DELETE FROM __mj."EntityOrganicKeyRelatedEntity" WHERE "RelatedEntityID" = p_EntityID OR "EntityOrganicKeyID" = ANY (v_OrganicKeyIDs);
    DELETE FROM __mj."EntityOrganicKey" WHERE "EntityID" = p_EntityID;

    -- Company integrations
    DELETE FROM __mj."CompanyIntegrationFieldMap" WHERE "EntityMapID" = ANY (v_IntegrationEntityMapIDs);
    DELETE FROM __mj."CompanyIntegrationSyncWatermark" WHERE "EntityMapID" = ANY (v_IntegrationEntityMapIDs);
    DELETE FROM __mj."CompanyIntegrationEntityMap" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."CompanyIntegrationRecordMap" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."CompanyIntegrationRunDetail" WHERE "EntityID" = p_EntityID;

    -- ML pipelines targeting this entity, their models, runs and scoring bindings
    -- the serving ledger: the models' publish records and the runs' run-level refusals (ModelID NULL) are deleted; a
    -- surviving record that consumed one of their sign-offs, replaced one of the models or names one of the runs loses
    -- only the link.
    -- the only mutation of a publish record: spDeleteEntityWithCoreDependencies clears SignOffID/ReplacesModelID when the referenced row is removed with its entity
    UPDATE __mj."MLModelPublishRecord" SET "SignOffID" = NULL WHERE "SignOffID" IN (SELECT "ID" FROM __mj."MLModelPublishRecord" WHERE "ModelID" = ANY (v_MLModelIDs) OR ("ModelID" IS NULL AND "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs))));
    UPDATE __mj."MLModelPublishRecord" SET "ReplacesModelID" = NULL WHERE "ReplacesModelID" = ANY (v_MLModelIDs);
    DELETE FROM __mj."MLModelPublishRecord" WHERE "ModelID" = ANY (v_MLModelIDs) OR ("ModelID" IS NULL AND "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs)));
    -- the rows left that name one of the runs have a ModelID, so clearing TrainingRunID keeps CK_MLModelPublishRecord_Subject
    UPDATE __mj."MLModelPublishRecord" SET "TrainingRunID" = NULL WHERE "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs));
    -- another pipeline's model that names one of these runs or snapshots loses only the lineage link
    UPDATE __mj."MLModel" SET "TrainingRunID" = NULL WHERE "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs));
    UPDATE __mj."MLModel" SET "TrainingSnapshotID" = NULL WHERE "TrainingSnapshotID" IN (SELECT "ID" FROM __mj."MLTrainingSnapshot" WHERE "PipelineID" = ANY (v_PipelineIDs));
    -- the models' predictions are deleted before MLModelID is cleared on any other Feature Value
    DELETE FROM __mj."FeatureValue" WHERE "Source" = 'Model' AND "MLModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."FeatureValue" SET "MLModelID" = NULL WHERE "MLModelID" = ANY (v_MLModelIDs);
    -- output bindings, scoring runs (CK_MLScoringRun_Model forbids clearing a run's model) and monitoring results
    DELETE FROM __mj."MLOutputBinding" WHERE "ModelID" = ANY (v_MLModelIDs);
    DELETE FROM __mj."FeatureValue" WHERE "MLScoringRunID" IN (SELECT "ID" FROM __mj."MLScoringRun" WHERE "ModelID" = ANY (v_MLModelIDs));
    DELETE FROM __mj."MLScoringRun" WHERE "ModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."MLScoringRun" SET "MLModelScoringBindingID" = NULL WHERE "MLModelScoringBindingID" IN (SELECT "ID" FROM __mj."MLModelScoringBinding" WHERE "MLTrainingPipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."MLMonitoringResult" WHERE "ModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."MLMonitoringResult" SET "ChallengerRunID" = NULL WHERE "ChallengerRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."FeatureValue" WHERE "MLModelScoringBindingID" IN (SELECT "ID" FROM __mj."MLModelScoringBinding" WHERE "MLTrainingPipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."MLModelScoringBinding" WHERE "MLTrainingPipelineID" = ANY (v_PipelineIDs);
    DELETE FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs);
    DELETE FROM __mj."MLModel" WHERE "PipelineID" = ANY (v_PipelineIDs);
    -- the pipelines' training snapshots; a run of another pipeline that names one loses only the link
    UPDATE __mj."MLTrainingRun" SET "TrainingSnapshotID" = NULL WHERE "TrainingSnapshotID" IN (SELECT "ID" FROM __mj."MLTrainingSnapshot" WHERE "PipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."MLTrainingSnapshot" WHERE "PipelineID" = ANY (v_PipelineIDs);
    DELETE FROM __mj."MLTrainingPipeline" WHERE "TargetEntityID" = p_EntityID;
    -- scoring runs scoped to this entity, whatever model they ran (ScopeEntityID is NOT NULL)
    DELETE FROM __mj."FeatureValue" WHERE "MLScoringRunID" IN (SELECT "ID" FROM __mj."MLScoringRun" WHERE "ScopeEntityID" = p_EntityID);
    DELETE FROM __mj."MLScoringRun" WHERE "ScopeEntityID" = p_EntityID;

    -- Record processes and feature values
    DELETE FROM __mj."FeatureValue" WHERE "EntityID" = p_EntityID OR "RecordProcessID" = ANY (v_RecordProcessIDs);
    DELETE FROM __mj."FeaturePipelineVersion" WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    DELETE FROM __mj."RecordProcessWatermark" WHERE "EntityID" = p_EntityID OR "RecordProcessID" = ANY (v_RecordProcessIDs);
    DELETE FROM __mj."RecordProcess" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ProcessRunDetail" WHERE "EntityID" = p_EntityID;

    -- Recommendations
    DELETE FROM __mj."RecommendationItem" WHERE "DestinationEntityID" = p_EntityID OR "RecommendationID" = ANY (v_RecommendationIDs);
    DELETE FROM __mj."Recommendation" WHERE "SourceEntityID" = p_EntityID;

    -- Record history: version labels, changes, clone and merge logs
    DELETE FROM __mj."VersionLabelItem" WHERE "EntityID" = p_EntityID
        OR "RecordChangeID" IN (SELECT "ID" FROM __mj."RecordChange" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."RecordChange" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordCloneLogItem" WHERE "EntityID" = p_EntityID OR "RecordCloneLogID" = ANY (v_RecordCloneLogIDs);
    DELETE FROM __mj."RecordCloneLog" WHERE "RootEntityID" = p_EntityID;
    DELETE FROM __mj."RecordMergeDeletionLog" WHERE "RecordMergeLogID" = ANY (v_RecordMergeLogIDs);
    DELETE FROM __mj."RecordMergeLog" WHERE "EntityID" = p_EntityID;

    -- Rubric evaluations of this entity's records
    DELETE FROM __mj."RubricEvaluationScore" WHERE "EvaluationID" = ANY (v_RubricEvaluationIDs);
    DELETE FROM __mj."RubricEvaluation" WHERE "SubjectEntityID" = p_EntityID;

    -- Resource types for this entity, with their links, permissions and workspace items
    DELETE FROM __mj."ResourceLink" WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    DELETE FROM __mj."ResourcePermission" WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    DELETE FROM __mj."WorkspaceItem" WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    DELETE FROM __mj."ResourceType" WHERE "EntityID" = p_EntityID;

    -- AI memory context items, proposal sources, note sources, and scoped learning proposals
    DELETE FROM __mj."AIAgentContextItem"
        WHERE "ItemEntityID" = p_EntityID
           OR "AgentNoteID" = ANY (v_AgentNoteIDs)
           OR "AgentExampleID" = ANY (v_AgentExampleIDs)
           OR "ScopedPromptPartID" = ANY (v_ScopedPromptPartIDs);
    DELETE FROM __mj."AIAgentLearningCycleProposalSource"
        WHERE "SourceEntityID" = p_EntityID
           OR "ProposalID" = ANY (v_ProposalIDs)
           OR "SourceNoteID" = ANY (v_AgentNoteIDs)
           OR "SourceGraphEdgeID" = ANY (v_GraphEdgeIDs);
    DELETE FROM __mj."AIAgentNoteSource"
        WHERE "NoteID" = ANY (v_AgentNoteIDs)
           OR "SourceNoteID" = ANY (v_AgentNoteIDs);
    DELETE FROM __mj."AIAgentProposalBlindReview" WHERE "ProposalID" = ANY (v_ProposalIDs);
    DELETE FROM __mj."AIAgentLearningCycleProposal" WHERE "PrimaryScopeEntityID" = p_EntityID;

    -- Scope columns whose NULL means "global": delete rather than widen the scope
    DELETE FROM __mj."AIAgentNote" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."AIAgentExample" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."ScopedNotificationConfig" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."ScopedPromptConfig" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."ScopedPromptPart" WHERE "PrimaryScopeEntityID" = p_EntityID;

    -- Datasets: bump the parent so cached datasets refresh, then drop the item
    UPDATE __mj."Dataset" SET "__mj_UpdatedAt" = NOW()
        WHERE "ID" IN (SELECT "DatasetID" FROM __mj."DatasetItem" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."DatasetItem" WHERE "EntityID" = p_EntityID;

    -- Saved views, then their categories (UserView.CategoryID was cleared above)
    DELETE FROM __mj."UserView" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."UserViewCategory" WHERE "EntityID" = p_EntityID;

    -- Rows with no dependents of their own
    DELETE FROM __mj."AccessControlRule" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ApplicationEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ArchiveConfigurationEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ArchiveRunDetail" WHERE "EntityID" = p_EntityID;
    UPDATE __mj."NotetakerSession" SET "CalendarEventLinkID" = NULL WHERE "CalendarEventLinkID" IN (SELECT "ID" FROM __mj."CalendarEventLink" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."CalendarEventLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityAIAction" WHERE "EntityID" = p_EntityID OR "OutputEntityID" = p_EntityID;
    DELETE FROM __mj."EntityAlternateBaseView" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityFormContribution" WHERE "EntityID" = p_EntityID OR "RelatedEntityID" = p_EntityID;
    DELETE FROM __mj."EntityFormOverride" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityPermission" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityRelationship" WHERE "EntityID" = p_EntityID OR "RelatedEntityID" = p_EntityID;
    DELETE FROM __mj."EntitySetting" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityUniqueKey" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."FileEntityRecordLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."FormChromeRule" WHERE "EntityID" = p_EntityID OR "RelatedEntityID" = p_EntityID;
    DELETE FROM __mj."IntegrationURLFormat" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."InteractionLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."QueryEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordArtifact" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordGeoCode" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordLink" WHERE "SourceEntityID" = p_EntityID OR "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."GraphEdge" WHERE "SourceEntityID" = p_EntityID OR "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."GraphEdgeTypeEndpoint" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."GraphLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."SearchScopeEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."TaggedItem" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."TagScope" WHERE "ScopeEntityID" = p_EntityID;
    DELETE FROM __mj."UserApplicationEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."UserConnectedAccountBinding" WHERE "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."UserFavorite" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."UserRecordLog" WHERE "EntityID" = p_EntityID;

    -- Record access & hierarchy RLS substrate (purge SourceEntityID rows before unlinking PrincipalHierarchyEntityID)
    DELETE FROM __mj."EntityAccessPolicy" WHERE "EntityID" = p_EntityID OR "SourceEntityID" = p_EntityID;
    DELETE FROM __mj."PrincipalGroupMember" WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."PrincipalGroupMember" SET "PrincipalHierarchyEntityID" = NULL WHERE "PrincipalHierarchyEntityID" = p_EntityID;
    DELETE FROM __mj."RecordAccessGrant" WHERE "EntityID" = p_EntityID OR "SourceEntityID" = p_EntityID;
    DELETE FROM __mj."RecordHierarchyClosure" WHERE "EntityID" = p_EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM __mj."EntityField" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."Entity" WHERE "ID" = p_EntityID;

END
$function$;
GRANT EXECUTE ON FUNCTION __mj."spDeleteEntityWithCoreDependencies"(uuid) TO "cdp_Developer", "cdp_Integration";

/* ============================================================================= */
/* GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND */
/* Contains CodeGen output for Slice 1 Record Access & Hierarchy entities: */
/*   - MJ: Principal Group Members (Entity, EntityFields, EntityUniqueKeys, */
/*     EntityIndexes, EntityRelationships, additionalSchemaInfo, BaseView, */
/*     polymorphic FK indexes, permissions) */
/*   - MJ: Record Hierarchy Closures (same + polymorphic FK indexes) */
/*   - MJ: Record Access Grants (same + polymorphic FK indexes) */
/*   - MJ: Entity Access Policies (Entity, EntityFields, EntityFieldValues, */
/*     EntityUniqueKeys, EntityIndexes, EntityRelationships, BaseView, CRUD */
/*     sprocs, trgUpdateEntityAccessPolicy, permissions) */
/*   - MJ: Entities (new RecordAccessModel & HasContainmentClosure fields, FK */
/*     indexes, updated vwEntities permissions & CRUD sprocs) */
/* Unrelated CodeGen output for pre-existing entities (AIConfiguration, */
/* AIPromptRun, AIPrompt, Query, UserConnectedAccount, Conversation, */
/* FieldSuggestion, ConversationDetail, UserConnectedAccountBinding, */
/* WorkActivity) was excluded so this migration stays scoped strictly to */
/* Slice 1 objects. */
/* ============================================================================= */
/* SQL generated to create new entity MJ: Principal Group Members */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8f49d8c0-d64c-4cb2-be59-c1644462284a',
    'MJ: Principal Group Members',
    'Principal Group Members',
    'Server-internal bridge mapping runtime identity holders (User or Role) to organizational/group principal entities (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection) with optional hierarchy scope expansion and expiration.',
    NULL,
    'PrincipalGroupMember',
    'vwPrincipalGroupMembers',
    '__mj',
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    1000,
    NOW(),
    NOW()
  );
/* SQL generated to add entity MJ: Principal Group Members to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '8f49d8c0-d64c-4cb2-be59-c1644462284a',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );
/* SQL generated to create new entity MJ: Record Hierarchy Closures */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '305113bc-ea7d-4d31-b79c-45fe488fc1b0',
    'MJ: Record Hierarchy Closures',
    'Record Hierarchy Closures',
    'Server-internal precomputed transitive closure edges (up to depth 32) for reporting chains, organizational containment, and membership hierarchies, eliminating recursive CTEs in RLS policies.',
    NULL,
    'RecordHierarchyClosure',
    'vwRecordHierarchyClosures',
    '__mj',
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    1000,
    NOW(),
    NOW()
  );
/* SQL generated to add entity MJ: Record Hierarchy Closures to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '305113bc-ea7d-4d31-b79c-45fe488fc1b0',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );
/* SQL generated to create new entity MJ: Record Access Grants */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '57a53229-9873-4bcc-af69-3a2d82cd387e',
    'MJ: Record Access Grants',
    'Record Access Grants',
    'Server-internal inverted cross-entity record access control list maintained by Core triggers, declarative EntityAccessPolicy triggers, and Tier-2 IRecordAccessProjector handlers for native database RLS seeks.',
    NULL,
    'RecordAccessGrant',
    'vwRecordAccessGrants',
    '__mj',
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    FALSE,
    1000,
    NOW(),
    NOW()
  );
/* SQL generated to add entity MJ: Record Access Grants to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '57a53229-9873-4bcc-af69-3a2d82cd387e',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );
/* SQL generated to create new entity MJ: Entity Access Policies */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'b160f5be-2338-48a7-afb5-391dd6d79dfa',
    'MJ: Entity Access Policies',
    'Entity Access Policies',
    'Declarative metadata policies defining how each entity materializes grants into __mj.RecordAccessGrant via CodeGen-compiled dual-DB triggers or Tier-2 projectors without free-form SQL expressions.',
    NULL,
    'EntityAccessPolicy',
    'vwEntityAccessPolicies',
    '__mj',
    TRUE,
    FALSE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );
/* SQL generated to add entity MJ: Entity Access Policies to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    'b160f5be-2338-48a7-afb5-391dd6d79dfa',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );
ALTER TABLE __mj."EntityAccessPolicy"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.EntityAccessPolicy */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.EntityAccessPolicy */
UPDATE __mj."EntityAccessPolicy" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'EntityAccessPolicy' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."EntityAccessPolicy" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."EntityAccessPolicy" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."EntityAccessPolicy"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.EntityAccessPolicy */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.EntityAccessPolicy */
UPDATE __mj."EntityAccessPolicy" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'EntityAccessPolicy' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."EntityAccessPolicy" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."EntityAccessPolicy" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd1da1dc6-237b-41c7-8c95-f57159e1ea4a' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d1da1dc6-237b-41c7-8c95-f57159e1ea4a', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '05d6641b-6ebf-47ab-bfc5-07302e66ff77' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('05d6641b-6ebf-47ab-bfc5-07302e66ff77', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6cf30727-6ef5-4a49-a98e-2ac96e3c4a07' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6cf30727-6ef5-4a49-a98e-2ac96e3c4a07', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'Name', 'Name', 'Unique human-readable policy name within the target entity.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '486d9dfa-ad9e-4ff4-a543-6a55d86c3227' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('486d9dfa-ad9e-4ff4-a543-6a55d86c3227', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'Description', 'Description', 'Optional documentation describing the record-access policy semantics.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9ddae8c5-a547-49cf-b01a-fbd906d51108' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'PolicyKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9ddae8c5-a547-49cf-b01a-fbd906d51108', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'PolicyKind', 'Policy Kind', 'Policy evaluation mechanism (Owner, Company, Organization, TeamJoin, ParentInherit, or CustomProjector).', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '434ae412-5d0b-401d-bce2-de9d6a2f2778' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('434ae412-5d0b-401d-bce2-de9d6a2f2778', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'SourceEntityID', 'Source Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd93fe597-f9c7-4091-98dd-d395b6e82dad' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'TargetRecordField')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d93fe597-f9c7-4091-98dd-d395b6e82dad', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'TargetRecordField', 'Target Record Field', 'Physical non-virtual column on SourceEntityID holding the target Entity record key.', 'nvarchar', 256, 0, 0, FALSE, 'ID', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e78d5d44-1833-4dff-b4e2-9968f7690581' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'PrincipalSourceType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e78d5d44-1833-4dff-b4e2-9968f7690581', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'PrincipalSourceType', 'Principal Source Type', 'Principal category emitted into RecordAccessGrant.PrincipalType by this policy.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c55934ad-26fe-494c-8f91-9266e43588bd' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'PrincipalIDField')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c55934ad-26fe-494c-8f91-9266e43588bd', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'PrincipalIDField', 'Principal ID Field', 'Physical non-virtual column on SourceEntityID supplying the granted PrincipalID.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8116445c-9ad7-4cb3-a9af-b78529cf34ce' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'VisibilityField')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8116445c-9ad7-4cb3-a9af-b78529cf34ce', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'VisibilityField', 'Visibility Field', 'Optional physical non-virtual visibility column on SourceEntityID mapped through VisibilityTierMapJSON.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '383d5def-39ed-43d7-b6f4-559139e53128' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'VisibilityTierMapJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('383d5def-39ed-43d7-b6f4-559139e53128', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'VisibilityTierMapJSON', 'Visibility Tier Map JSON', 'Flat JSON dictionary mapping scalar VisibilityField string values to numeric tiers 0..3.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ce3a9fe0-a478-44dd-a9da-a07760d23fc6' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'DefaultMaxVisibilityTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ce3a9fe0-a478-44dd-a9da-a07760d23fc6', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'DefaultMaxVisibilityTier', 'Default Max Visibility Tier', 'Fallback numeric visibility tier (0..3) emitted when VisibilityField is absent or unmapped.', 'tinyint', 1, 3, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6fc7ac9d-4e99-496c-99a6-5be3781d5ac1' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'InheritUpHierarchy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6fc7ac9d-4e99-496c-99a6-5be3781d5ac1', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'InheritUpHierarchy', 'Inherit Up Hierarchy', 'Whether grants emitted by this policy propagate upward along reporting hierarchies.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c13caf83-1c1b-48f8-b429-fe6b73ccf875' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'PropagatesToLinked')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c13caf83-1c1b-48f8-b429-fe6b73ccf875', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'PropagatesToLinked', 'Propagates To Linked', 'Whether grants emitted by this policy propagate to attached polymorphic Core/Common records.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bb706d61-abbf-4fb3-b753-565143d4396b' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'CanRead')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb706d61-abbf-4fb3-b753-565143d4396b', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'CanRead', 'Can Read', 'Read flag emitted on materialized RecordAccessGrant rows.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '62e0624e-775d-45d7-96d8-3da3b867f12f' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'CanUpdate')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('62e0624e-775d-45d7-96d8-3da3b867f12f', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'CanUpdate', 'Can Update', 'Update flag emitted on materialized RecordAccessGrant rows.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '199aab1e-c98a-4fe7-8279-5c4aecb6639d' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'CanDelete')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('199aab1e-c98a-4fe7-8279-5c4aecb6639d', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'CanDelete', 'Can Delete', 'Delete flag emitted on materialized RecordAccessGrant rows.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f0304f62-e431-4636-8dd6-e246bd6c3bc2' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'CanShare')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f0304f62-e431-4636-8dd6-e246bd6c3bc2', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'CanShare', 'Can Share', 'Share flag emitted on materialized RecordAccessGrant rows.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b43afbef-33d3-489d-9671-ccfc8fa4fcb9' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'ParentEntityField')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b43afbef-33d3-489d-9671-ccfc8fa4fcb9', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'ParentEntityField', 'Parent Entity Field', 'Optional parent FK column on EntityID for cross-entity or containment ParentInherit policies.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a6b838ba-5167-45af-a7ae-f7a2f678f5f4' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'ConditionRulesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a6b838ba-5167-45af-a7ae-f7a2f678f5f4', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'ConditionRulesJSON', 'Condition Rules JSON', 'Structured JSON array of IEntityAccessPolicyConditionRule predicates (Field, Op, Values) compiled into SQL triggers without arbitrary SQL strings.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9920de69-f389-4526-828c-8f8d05468365' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9920de69-f389-4526-828c-8f8d05468365', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'IsActive', 'Is Active', 'Whether this declarative access policy is active for trigger compilation and grant reconciliation.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd4b6be77-e319-4345-a245-02c29d65a6a4' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'Sequence')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d4b6be77-e319-4345-a245-02c29d65a6a4', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'Sequence', 'Sequence', 'Deterministic ordering sequence for compiling multiple policies on the same entity.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9dbea746-5b92-4551-8cd5-3f1135dd49ad' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9dbea746-5b92-4551-8cd5-3f1135dd49ad', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '104b3b24-acf0-4256-972f-6534cb75562d' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('104b3b24-acf0-4256-972f-6534cb75562d', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6abbb8ca-a75b-49af-b431-23e3cb69c0b9' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6abbb8ca-a75b-49af-b431-23e3cb69c0b9', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f402022d-e1f2-4e56-b3e4-7b8c6a51affc' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f402022d-e1f2-4e56-b3e4-7b8c6a51affc', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b8f103e-551a-4911-90a8-f2fd68329c03' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'RecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b8f103e-551a-4911-90a8-f2fd68329c03', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'RecordUUID', 'Record UUID', 'UUID primary key of the protected target record when single-column UUID; NULL for non-UUID or composite keys.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bca37479-129a-4b79-85fa-c2814a2f04d0' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'RecordKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bca37479-129a-4b79-85fa-c2814a2f04d0', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'RecordKey', 'Record Key', 'Canonical normalized target record identifier string (lowercase UUID or deterministic sha256 surrogate for keys over 350 chars).', 'nvarchar', 700, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f8bb5cc3-b37d-43c6-a4d1-8eeffead599a' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'PrincipalType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f8bb5cc3-b37d-43c6-a4d1-8eeffead599a', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'PrincipalType', 'Principal Type', 'Principal category receiving the grant (named User/Role/Employee/Company/Space/etc., Everyone broadcast, or Public broadcast).', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aeb532ec-07c2-4db1-ace2-f491228a004c' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'PrincipalID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aeb532ec-07c2-4db1-ace2-f491228a004c', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'PrincipalID', 'Principal ID', 'UUID identifier of the granted principal; NULL strictly for Everyone and Public broadcast grants.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ab1eabed-4ea9-4e6b-b2f6-d3a7b51c9d91' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'CanRead')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ab1eabed-4ea9-4e6b-b2f6-d3a7b51c9d91', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'CanRead', 'Can Read', 'Whether this grant permits reading the target record (and participating in linked attachment inheritance when PropagatesToLinked=1).', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cb7003c7-4266-4c16-9d88-c2fc25e2922e' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'CanUpdate')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cb7003c7-4266-4c16-9d88-c2fc25e2922e', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'CanUpdate', 'Can Update', 'Whether this grant permits updating the target record.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4a397428-2072-4337-a195-2642ddf6d63b' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'CanDelete')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4a397428-2072-4337-a195-2642ddf6d63b', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'CanDelete', 'Can Delete', 'Whether this grant permits deleting the target record.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b17c0a51-6e57-4c5b-b306-13f697aa4049' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'CanShare')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b17c0a51-6e57-4c5b-b306-13f697aa4049', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'CanShare', 'Can Share', 'Whether this grant permits sharing or delegating access on the target record.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bf603d89-ef74-4679-96a2-cc7015197000' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'MaxVisibilityTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bf603d89-ef74-4679-96a2-cc7015197000', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'MaxVisibilityTier', 'Max Visibility Tier', 'Least-privileged visibility band admitted by this grant (0=Private, 1=Internal/Team, 2=External/Shared, 3=Public).', 'tinyint', 1, 3, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b0508a3c-08fe-4f6d-bec6-bbf2de2e5ce0' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'InheritUpHierarchy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b0508a3c-08fe-4f6d-bec6-bbf2de2e5ce0', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'InheritUpHierarchy', 'Inherit Up Hierarchy', 'When 1, reporting-chain managers above a matching Employee/Person/User principal (ViaHierarchy=1) inherit this grant.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b79acab1-c84f-4ad7-9128-50d50595d787' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'PropagatesToLinked')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b79acab1-c84f-4ad7-9128-50d50595d787', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'PropagatesToLinked', 'Propagates To Linked', 'When 1, polymorphic attached entities (Activities, Conversations, Comments, Files, Artifacts, Transcripts) inherit access from this grant.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9b4adc70-6da1-4b92-b029-85e3dcffc72c' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'SourceKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9b4adc70-6da1-4b92-b029-85e3dcffc72c', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'SourceKind', 'Source Kind', 'Provenance category identifying which rule, join, or Core ACL table materialized this grant row.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '53919f6a-a23f-4ba0-9661-822f2ad09dd2' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('53919f6a-a23f-4ba0-9661-822f2ad09dd2', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'SourceEntityID', 'Source Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f3d286e3-d048-4deb-a4b1-ef6e49a6577a' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'SourceRecordKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f3d286e3-d048-4deb-a4b1-ef6e49a6577a', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'SourceRecordKey', 'Source Record Key', 'Deterministic string key of the source row that materialized this grant for incremental updates and cleanup.', 'nvarchar', 500, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '59e15033-eb40-465e-9dae-42eac48da211' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'ExpiresAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('59e15033-eb40-465e-9dae-42eac48da211', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'ExpiresAt', 'Expires At', 'Optional UTC timestamp after which this grant expires automatically in SQL RLS predicates.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c71e4b60-a601-470c-b0de-f87eb7350a51' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c71e4b60-a601-470c-b0de-f87eb7350a51', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '63de7795-a265-4fe6-96b4-ac2e5c6d1c47' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('63de7795-a265-4fe6-96b4-ac2e5c6d1c47', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e65f3770-26c2-4e11-bbaf-902f4c6e31fd' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'AncestorUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e65f3770-26c2-4e11-bbaf-902f4c6e31fd', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'AncestorUUID', 'Ancestor UUID', 'UUID primary key of the ancestor record when the entity uses a single-column UUID key; NULL for non-UUID keys.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '86fc615c-2ced-4434-89da-21ec19e0bfe4' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'DescendantUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('86fc615c-2ced-4434-89da-21ec19e0bfe4', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'DescendantUUID', 'Descendant UUID', 'UUID primary key of the descendant record when the entity uses a single-column UUID key; NULL for non-UUID keys.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6f6a79ea-f26d-4678-b8a8-be66543bf662' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'AncestorKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6f6a79ea-f26d-4678-b8a8-be66543bf662', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'AncestorKey', 'Ancestor Key', 'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the ancestor node.', 'nvarchar', 700, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '72ccfa5a-0c80-44c1-8373-0b37d6a41400' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'DescendantKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('72ccfa5a-0c80-44c1-8373-0b37d6a41400', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'DescendantKey', 'Descendant Key', 'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the descendant node.', 'nvarchar', 700, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9cb0c499-a21a-459b-b171-76377821de30' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'Depth')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9cb0c499-a21a-459b-b171-76377821de30', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'Depth', 'Depth', 'Edge distance between Ancestor and Descendant (0 for self-rows, 1..32 for strict ancestor edges).', 'int', 4, 10, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22b04837-ebe1-4227-9ea7-4ab1c51db696' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'InheritanceScope')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22b04837-ebe1-4227-9ea7-4ab1c51db696', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'InheritanceScope', 'Inheritance Scope', 'Semantic closure partition isolating Reporting, Membership, Containment, and Default trees on the same entity.', 'nvarchar', 60, 0, 0, FALSE, 'Default', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0ffdccfc-bbcd-4127-acea-1e2746557a12' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'RecordAccessModel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0ffdccfc-bbcd-4127-acea-1e2746557a12', 'E0238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Entities */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'), 'RecordAccessModel', 'Record Access Model', 'Three-state record access governance classification (Catalog=entity-level permissions only; LegacyRowFilter=uses ReadRLSFilterID without RecordAccessGrant; RecordGrant=governed via __mj.RecordAccessGrant).', 'nvarchar', 40, 0, 0, FALSE, 'Catalog', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7d23e121-a28f-4727-95ca-945d4de419c5' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'HasContainmentClosure')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d23e121-a28f-4727-95ca-945d4de419c5', 'E0238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Entities */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'), 'HasContainmentClosure', 'Has Containment Closure', 'When 1, this entity maintains InheritanceScope=Containment edges in __mj.RecordHierarchyClosure for query-time ancestor inheritance.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ee1f792b-085f-4444-80b3-c8fed9ba6d0b' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ee1f792b-085f-4444-80b3-c8fed9ba6d0b', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5403d1e0-dbc1-4df7-8450-1b01c171b60e' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'PrincipalType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5403d1e0-dbc1-4df7-8450-1b01c171b60e', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'PrincipalType', 'Principal Type', 'Category of target principal represented by PrincipalID (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection, or Custom).', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bf6c7072-7c9e-495e-8d26-8160e510bfce' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'PrincipalID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bf6c7072-7c9e-495e-8d26-8160e510bfce', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'PrincipalID', 'Principal ID', 'UUID identifier of the granted principal container or person record.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cd7bc5be-4d7b-4af3-805a-ad66aea79953' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'PrincipalHierarchyEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cd7bc5be-4d7b-4af3-805a-ad66aea79953', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'PrincipalHierarchyEntityID', 'Principal Hierarchy Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3af26370-6a39-447b-9e49-42231499e1b9' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'PrincipalHierarchyScope')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3af26370-6a39-447b-9e49-42231499e1b9', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'PrincipalHierarchyScope', 'Principal Hierarchy Scope', 'InheritanceScope in RecordHierarchyClosure used when expanding PrincipalHierarchyEntityID (Default, Membership, Reporting, or Containment).', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2c865a17-7e5c-4a89-81f8-88f777af7c52' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'MemberType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2c865a17-7e5c-4a89-81f8-88f777af7c52', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'MemberType', 'Member Type', 'Type of direct runtime identity holder referenced by MemberID (User or Role).', 'nvarchar', 40, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6c643c0a-a76b-4543-873d-04cc0764fd55' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'MemberID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6c643c0a-a76b-4543-873d-04cc0764fd55', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'MemberID', 'Member ID', 'UUID of the MemberJunction User or Role holding this membership.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9ae40315-cc24-43e0-82cd-db06b3927e41' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'TierLevel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9ae40315-cc24-43e0-82cd-db06b3927e41', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'TierLevel', 'Tier Level', 'Least-privileged visibility tier reached through this membership (0=Private/Owner, 1=Internal/Team, 2=External/Shared, 3=Public).', 'tinyint', 1, 3, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8c3b4c66-7c80-48c3-abe5-01902e1f28d4' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8c3b4c66-7c80-48c3-abe5-01902e1f28d4', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'SourceEntityID', 'Source Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ddf2041f-ad9f-4e70-a036-93851d5f3cb5' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'SourceRecordKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ddf2041f-ad9f-4e70-a036-93851d5f3cb5', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'SourceRecordKey', 'Source Record Key', 'Deterministic string key of the originating source record that projected this membership row.', 'nvarchar', 500, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '10f569b8-c10b-4f18-8a0c-11f7749521c1' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('10f569b8-c10b-4f18-8a0c-11f7749521c1', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'IsActive', 'Is Active', 'Whether this principal membership is currently active and eligible for effective principal expansion.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '62c65f2c-0460-44fa-a351-5e3a30c34611' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'ExpiresAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('62c65f2c-0460-44fa-a351-5e3a30c34611', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'ExpiresAt', 'Expires At', 'Optional UTC timestamp after which this principal membership automatically stops granting access.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (6 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'd4301a7f-230e-4cd3-af5f-715461d621d7',
    '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
    'UQ_RecordHierarchyClosure_Edge',
    'EntityID,AncestorKey,DescendantKey,InheritanceScope',
    NULL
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
    'b72e19c3-c32d-43ab-b238-53bb9f83d714',
    '57A53229-9873-4BCC-AF69-3A2D82CD387E',
    'UX_RecordAccessGrant_Provenance_Broadcast',
    'EntityID,RecordKey,PrincipalType,SourceKind,SourceEntityID,SourceRecordKey',
    '([PrincipalID] IS NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)'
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
    '2e91d27d-afe1-41b5-a6e9-371245d920bb',
    '57A53229-9873-4BCC-AF69-3A2D82CD387E',
    'UX_RecordAccessGrant_Provenance_Principal',
    'EntityID,RecordKey,PrincipalType,PrincipalID,SourceKind,SourceEntityID,SourceRecordKey',
    '([PrincipalID] IS NOT NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)'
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
    '75702854-86d6-42ea-9c7e-7604c6e7d71e',
    '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
    'UX_PrincipalGroupMember_Direct',
    'PrincipalType,PrincipalID,MemberType,MemberID',
    '([SourceEntityID] IS NULL)'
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
    'd723ad7c-3c63-42a9-a5df-e30bf9d8addf',
    '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
    'UX_PrincipalGroupMember_WithSource',
    'SourceEntityID,SourceRecordKey,PrincipalType,PrincipalID,MemberType,MemberID',
    '([SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)'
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
    '261313ed-2cc1-44ba-a25c-d1c98a99af4f',
    'B160F5BE-2338-48A7-AFB5-391DD6D79DFA',
    'UQ_EntityAccessPolicy_Entity_Name',
    'EntityID,Name',
    NULL
  );
/* SQL text to sync entity indexes (19 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '9bcce6d4-16b0-4995-8705-cc940b656fac',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'IDX_RecordHierarchyClosure_AncestorUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([AncestorUUID] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '8ca193b9-49ee-4779-896d-fe1a9c18468e',
  "ei"."ID",
  '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '123817c2-d16a-417a-98b4-b3082c2bae74',
  "ei"."ID",
  '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '98afc208-b246-4cee-ab6e-7a9ca990991f',
  "ei"."ID",
  'E65F3770-26C2-4E11-BBAF-902F4C6E31FD',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'c1f8d152-0d3b-4f7d-ac31-b9344e0b94be',
  "ei"."ID",
  '9CB0C499-A21A-459B-B171-76377821DE30',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'b8eb3480-1dda-48b8-964e-0c7531a71da6',
  "ei"."ID",
  '86FC615C-2CED-4434-89DA-21EC19E0BFE4',
  NULL,
  5,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '81074ce3-39f1-4737-a6c1-4eb6042c0fed',
  "ei"."ID",
  '72CCFA5A-0C80-44C1-8373-0B37D6A41400',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '527b6b22-0c60-474d-9b1a-d7901277b2a3',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'IDX_RecordHierarchyClosure_DescendantUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([DescendantUUID] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'ae483c7f-c56c-4355-b6b6-90a418efb139',
  "ei"."ID",
  '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '67e32b61-5fa4-4971-a82e-1973077d32fd',
  "ei"."ID",
  '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '2bad893b-1cef-41ce-aa81-cac8f2d17e71',
  "ei"."ID",
  '86FC615C-2CED-4434-89DA-21EC19E0BFE4',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '13593045-c737-4037-9595-63bd9de78aa3',
  "ei"."ID",
  '9CB0C499-A21A-459B-B171-76377821DE30',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'fa7984a5-e9a7-49ab-a922-7b42a01cad42',
  "ei"."ID",
  'E65F3770-26C2-4E11-BBAF-902F4C6E31FD',
  NULL,
  5,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'ca7bb585-3f5f-418f-bd62-42fda95e6c50',
  "ei"."ID",
  '6F6A79EA-F26D-4678-B8A8-BE66543BF662',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '8ba2767f-00e9-42b7-8fb3-0d321d499a44',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'PK_RecordHierarchyClosure',
  'BTree',
  'CLUSTERED',
  TRUE,
  TRUE,
  TRUE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'PK_RecordHierarchyClosure'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '378a1095-e1ec-4b00-8cba-03787612eb10',
  "ei"."ID",
  'C71E4B60-A601-470C-B0DE-F87EB7350A51',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'PK_RecordHierarchyClosure'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'aa77ead7-fd30-4b4a-836e-93944f4113c3',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'UQ_RecordHierarchyClosure_Edge',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'UQ_RecordHierarchyClosure_Edge'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'f3ca20f6-2abf-4d5a-ab1d-a519233ed2d9',
  "ei"."ID",
  '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'UQ_RecordHierarchyClosure_Edge'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '7eb09b23-4358-4b22-9cf4-bb743c2f6975',
  "ei"."ID",
  '6F6A79EA-F26D-4678-B8A8-BE66543BF662',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'UQ_RecordHierarchyClosure_Edge'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a22d9bde-c8b5-4363-95b9-e208ed5b1f42',
  "ei"."ID",
  '72CCFA5A-0C80-44C1-8373-0B37D6A41400',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'UQ_RecordHierarchyClosure_Edge'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'ec386e46-41a7-4e04-8bad-9f3fe41533c5',
  "ei"."ID",
  '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'UQ_RecordHierarchyClosure_Edge'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'd805a5da-83bf-4999-b648-6d6f832e26c9',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_RecordAccessGrant_Principal_Read',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'bd203b8d-d7f0-4fef-9f42-59c38f3b8e58',
  "ei"."ID",
  'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '98789953-8a10-4cd7-b866-94e12db9b4e6',
  "ei"."ID",
  'AEB532EC-07C2-4DB1-ACE2-F491228A004C',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'e4e6b15b-1765-40aa-931a-bd438c099a1b',
  "ei"."ID",
  'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '7f6b5b6e-6257-4d55-962a-4f9bbc6fb4fc',
  "ei"."ID",
  'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '5c1b77d5-2a11-4a68-92a3-1328ba738ebd',
  "ei"."ID",
  '1B8F103E-551A-4911-90A8-F2FD68329C03',
  NULL,
  5,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a410e0ba-2b84-4931-a865-e3ced8287bdc',
  "ei"."ID",
  'BCA37479-129A-4B79-85FA-C2814A2F04D0',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '0cb3644f-3154-4e15-9c0d-dd7c18a3bdff',
  "ei"."ID",
  'BF603D89-EF74-4679-96A2-CC7015197000',
  NULL,
  7,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 7
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '5f0bdfb9-07ff-4b68-944e-ed2e8ff62cc7',
  "ei"."ID",
  'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0',
  NULL,
  8,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 8
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'd9e4bb99-e96a-4493-bb89-08e807003e3e',
  "ei"."ID",
  'B79ACAB1-C84F-4AD7-9128-50D50595D787',
  NULL,
  9,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 9
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '01568b95-1591-456f-bc04-ac026fd9b8ea',
  "ei"."ID",
  'CB7003C7-4266-4C16-9D88-C2FC25E2922E',
  NULL,
  10,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 10
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'b051c81d-1f67-4da4-b270-40db15cd951f',
  "ei"."ID",
  '59E15033-EB40-465E-9DAE-42EAC48DA211',
  NULL,
  11,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Principal_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 11
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'dd547003-e653-4650-84aa-0a654307f520',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_RecordAccessGrant_Source',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([SourceEntityID] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_RecordAccessGrant_Source'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '2d93f27b-3231-4164-8964-5b3e9c4ad2a0',
  "ei"."ID",
  '53919F6A-A23F-4BA0-9661-822F2AD09DD2',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Source'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '862a266a-21ed-454d-8e13-69a4fe9c1139',
  "ei"."ID",
  'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_Source'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'b0c99d6d-ba97-422a-83f2-f6bdd7dbb4b5',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_RecordAccessGrant_TargetKey_Read',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'acd21679-1f2b-46da-9ebb-b516192effa3',
  "ei"."ID",
  'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'd3a86ec7-756b-46a3-b458-06d23f3c115e',
  "ei"."ID",
  'BCA37479-129A-4B79-85FA-C2814A2F04D0',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a345c99f-96ab-4093-bc44-3d12629a825a',
  "ei"."ID",
  'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'ae3d29f6-76fa-4167-97c3-56650ad51e53',
  "ei"."ID",
  'BF603D89-EF74-4679-96A2-CC7015197000',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'ec521245-80cd-408f-934d-6cb6076dcb01',
  "ei"."ID",
  'B79ACAB1-C84F-4AD7-9128-50D50595D787',
  NULL,
  5,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'b003086b-ca1c-4238-a4a2-60ed351f7167',
  "ei"."ID",
  'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '2e0538b3-253d-41f0-98dd-7233afbcf8d5',
  "ei"."ID",
  'AEB532EC-07C2-4DB1-ACE2-F491228A004C',
  NULL,
  7,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 7
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '974c619a-3f77-4aee-b3f6-edcacbc7fdd4',
  "ei"."ID",
  'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0',
  NULL,
  8,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 8
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '71b272ce-1b69-49dd-b31d-7ee2944f6c4f',
  "ei"."ID",
  'CB7003C7-4266-4C16-9D88-C2FC25E2922E',
  NULL,
  9,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 9
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'ccb48754-2335-4658-9302-ce6b1c0c07e6',
  "ei"."ID",
  '4A397428-2072-4337-A195-2642DDF6D63B',
  NULL,
  10,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 10
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a592ac97-bd81-43a6-aff1-98e70257019a',
  "ei"."ID",
  'B17C0A51-6E57-4C5B-B306-13F697AA4049',
  NULL,
  11,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 11
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'e9ade6ea-e5f8-4ac5-bc1f-7ce7ff9183af',
  "ei"."ID",
  '59E15033-EB40-465E-9DAE-42EAC48DA211',
  NULL,
  12,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetKey_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 12
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '02baebb6-f9b7-4a31-adc8-67e86563a73c',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_RecordAccessGrant_TargetUUID_Read',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([RecordUUID] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'd8a2feaa-e753-44cb-aa5e-400175ae569f',
  "ei"."ID",
  'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '26eb2e93-b9b6-45f8-93eb-f838dfb54a16',
  "ei"."ID",
  '1B8F103E-551A-4911-90A8-F2FD68329C03',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '952967b7-3a5c-4eb9-a7ae-f14a150ff477',
  "ei"."ID",
  'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '4a04ae72-7f5f-4057-884e-34eaadffe244',
  "ei"."ID",
  'BF603D89-EF74-4679-96A2-CC7015197000',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '1b58abdb-bad7-426d-8448-b7c9fcf4fb65',
  "ei"."ID",
  'B79ACAB1-C84F-4AD7-9128-50D50595D787',
  NULL,
  5,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '7a206fe5-63ee-4643-b6e6-441369360eec',
  "ei"."ID",
  'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '1d1145fc-5bf3-42cf-a368-39cd4ca61cc9',
  "ei"."ID",
  'AEB532EC-07C2-4DB1-ACE2-F491228A004C',
  NULL,
  7,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 7
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a28ab07b-1cb4-4205-86d4-275ba978aca3',
  "ei"."ID",
  'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0',
  NULL,
  8,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 8
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'cab383b2-76c6-48ec-8a60-b9719b8a5a1d',
  "ei"."ID",
  'CB7003C7-4266-4C16-9D88-C2FC25E2922E',
  NULL,
  9,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 9
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '15c08180-1c23-42ea-a1a9-99d5ed8e3546',
  "ei"."ID",
  '4A397428-2072-4337-A195-2642DDF6D63B',
  NULL,
  10,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 10
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a3b6e696-194c-49ac-85fb-04ccf6ab3a57',
  "ei"."ID",
  'B17C0A51-6E57-4C5B-B306-13F697AA4049',
  NULL,
  11,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 11
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '7a2168eb-df74-4c15-bb9f-5e478f4f57df',
  "ei"."ID",
  '59E15033-EB40-465E-9DAE-42EAC48DA211',
  NULL,
  12,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_RecordAccessGrant_TargetUUID_Read'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 12
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '1dfc00fc-0b52-4d8b-a68e-d9d88623d92d',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'PK_RecordAccessGrant',
  'BTree',
  'CLUSTERED',
  TRUE,
  TRUE,
  TRUE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'PK_RecordAccessGrant'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '3ed09e94-67d6-497e-9801-f439937d7363',
  "ei"."ID",
  '6ABBB8CA-A75B-49AF-B431-23E3CB69C0B9',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'PK_RecordAccessGrant'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '2ee8c005-b88b-4aba-91e9-9a1804499f00',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'UX_RecordAccessGrant_Provenance_Broadcast',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([PrincipalID] IS NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '712e06f6-9d57-4a0c-8f78-efbf37f7fca0',
  "ei"."ID",
  'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '30f4d572-c024-4a25-8daf-15005fcada26',
  "ei"."ID",
  'BCA37479-129A-4B79-85FA-C2814A2F04D0',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '567b8831-8541-4f20-8fb7-5ba86a36fcd9',
  "ei"."ID",
  'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '849f989f-81cf-4b79-93f1-71b4e55d7427',
  "ei"."ID",
  '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '105bbb15-ca21-44e8-babd-258d46bbea14',
  "ei"."ID",
  '53919F6A-A23F-4BA0-9661-822F2AD09DD2',
  NULL,
  5,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '12941261-1bdc-45b5-9103-ca30a959e81e',
  "ei"."ID",
  'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A',
  NULL,
  6,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Broadcast'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '7e5601ee-c8d4-4999-bb7e-00e07b40d3ce',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'UX_RecordAccessGrant_Provenance_Principal',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([PrincipalID] IS NOT NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '97dc207a-d78d-46ab-93a7-35066fc872a9',
  "ei"."ID",
  'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'e175b077-d01d-4159-b53b-10df3bbe950e',
  "ei"."ID",
  'BCA37479-129A-4B79-85FA-C2814A2F04D0',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a404a7aa-201d-4655-92fe-076fa79e3730',
  "ei"."ID",
  'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'eb5bacd6-5a32-4288-bd33-30adc08260ee',
  "ei"."ID",
  'AEB532EC-07C2-4DB1-ACE2-F491228A004C',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '25d1a459-838c-4cdf-aca9-4069a2cf7a37',
  "ei"."ID",
  '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
  NULL,
  5,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'dde220f0-f9c2-42fb-86cd-3b06698b2968',
  "ei"."ID",
  '53919F6A-A23F-4BA0-9661-822F2AD09DD2',
  NULL,
  6,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'c3e2158c-4cf4-4a8d-9bbd-d0ce547e8e9f',
  "ei"."ID",
  'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A',
  NULL,
  7,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'UX_RecordAccessGrant_Provenance_Principal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 7
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'ee1de757-500a-4241-ba64-8e68da22a32b',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'IDX_PrincipalGroupMember_Member_Active',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '5a78e1a4-59dd-4d46-8afe-7a8b0425b6eb',
  "ei"."ID",
  '2C865A17-7E5C-4A89-81F8-88F777AF7C52',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'dcc6d9a9-391d-4cd0-9322-e2a76a7f49b7',
  "ei"."ID",
  '6C643C0A-A76B-4543-873D-04CC0764FD55',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '11245a0c-2d8b-4955-9f09-766ef8e432b3',
  "ei"."ID",
  '10F569B8-C10B-4F18-8A0C-11F7749521C1',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '946a9290-a894-4a42-a888-0b75e5770290',
  "ei"."ID",
  '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
  NULL,
  4,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '24863e8f-0f71-452b-86aa-5f311d2e0245',
  "ei"."ID",
  'BF6C7072-7C9E-495E-8D26-8160E510BFCE',
  NULL,
  5,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'b33a0b77-9f3b-442c-b2f6-fce3b66f9919',
  "ei"."ID",
  'CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a2520b5b-f68e-4f62-b1a3-d7b0dc949e77',
  "ei"."ID",
  '3AF26370-6A39-447B-9E49-42231499E1B9',
  NULL,
  7,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 7
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '6e2af21f-e57e-400e-8cd8-24b3ab2fb3a2',
  "ei"."ID",
  '9AE40315-CC24-43E0-82CD-DB06B3927E41',
  NULL,
  8,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 8
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '894fe8c8-f43d-4aaf-ad1e-060e1d4516e5',
  "ei"."ID",
  '62C65F2C-0460-44FA-A351-5E3A30C34611',
  NULL,
  9,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Member_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 9
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '5d2e43b7-f427-49b9-ad07-8155c4617e52',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'IDX_PrincipalGroupMember_Principal_Active',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a65818c7-d62d-4e86-b18b-ad81e970b171',
  "ei"."ID",
  '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a2c45d2e-b6aa-4c02-9c15-a55fef1ab30c',
  "ei"."ID",
  'BF6C7072-7C9E-495E-8D26-8160E510BFCE',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '969e641c-08cf-4032-925f-252016bcac3c',
  "ei"."ID",
  '2C865A17-7E5C-4A89-81F8-88F777AF7C52',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '98d461ba-4bb6-4d44-b90d-900e17e0d547',
  "ei"."ID",
  '10F569B8-C10B-4F18-8A0C-11F7749521C1',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '8fbb8b24-b3e9-465f-aaa2-c072df6c24a7',
  "ei"."ID",
  '6C643C0A-A76B-4543-873D-04CC0764FD55',
  NULL,
  5,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '1d0f1b7a-61b9-42e0-a6f6-29a6941886e0',
  "ei"."ID",
  '62C65F2C-0460-44FA-A351-5E3A30C34611',
  NULL,
  6,
  'Include',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Principal_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '945c57d7-dca2-4d39-b0b6-a0bfed358b79',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'IDX_PrincipalGroupMember_Source',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([SourceEntityID] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'IDX_PrincipalGroupMember_Source'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'bcef7c69-0ef1-49db-bc28-b530a448572c',
  "ei"."ID",
  '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Source'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '6a471f16-3dae-4659-abb7-874d7d30a436',
  "ei"."ID",
  'DDF2041F-AD9F-4E70-A036-93851D5F3CB5',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_PrincipalGroupMember_Source'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '634fb181-ae71-423e-a666-d0c8d08f5584',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'PK_PrincipalGroupMember',
  'BTree',
  'CLUSTERED',
  TRUE,
  TRUE,
  TRUE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'PK_PrincipalGroupMember'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '85afbb9f-a813-4149-bf08-8cff3cfc4c39',
  "ei"."ID",
  'EE1F792B-085F-4444-80B3-C8FED9BA6D0B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'PK_PrincipalGroupMember'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '375538bd-757a-4529-b7d4-4e1ad0135e0d',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'UX_PrincipalGroupMember_Direct',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([SourceEntityID] IS NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'UX_PrincipalGroupMember_Direct'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '61f37f07-646e-49cf-874d-4f824b48be8c',
  "ei"."ID",
  '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_Direct'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'd97116f2-1307-40d4-8a6d-a58f02123f3d',
  "ei"."ID",
  'BF6C7072-7C9E-495E-8D26-8160E510BFCE',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_Direct'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '52e524ab-d862-4bbf-8337-fb825d89cae6',
  "ei"."ID",
  '2C865A17-7E5C-4A89-81F8-88F777AF7C52',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_Direct'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '74d39367-5eb4-40ba-bcd1-6f7dce02f4bf',
  "ei"."ID",
  '6C643C0A-A76B-4543-873D-04CC0764FD55',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_Direct'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'f9920f5a-60cd-48d5-bf8a-fc20bf7a9f5c',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'UX_PrincipalGroupMember_WithSource',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'UX_PrincipalGroupMember_WithSource'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'cdf96e0b-b572-44f5-a89c-f2bb8452164e',
  "ei"."ID",
  '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_WithSource'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '2955a783-dddd-4aa5-bf63-4ec623f17c34',
  "ei"."ID",
  'DDF2041F-AD9F-4E70-A036-93851D5F3CB5',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_WithSource'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '343702ee-28dd-4edf-aeb2-c231a680be1b',
  "ei"."ID",
  '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_WithSource'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '4e56e466-cb43-4112-b3c0-d1f92d96e775',
  "ei"."ID",
  'BF6C7072-7C9E-495E-8D26-8160E510BFCE',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_WithSource'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'f1408413-26b2-4711-be31-18b9a558f12f',
  "ei"."ID",
  '2C865A17-7E5C-4A89-81F8-88F777AF7C52',
  NULL,
  5,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_WithSource'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 5
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '0cc53b6c-91fc-4397-aa5b-c39867cd4a4d',
  "ei"."ID",
  '6C643C0A-A76B-4543-873D-04CC0764FD55',
  NULL,
  6,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'UX_PrincipalGroupMember_WithSource'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 6
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '4c405678-8dbb-4410-ae7c-9ca9e8cc7974',
  'B160F5BE-2338-48A7-AFB5-391DD6D79DFA',
  'PK_EntityAccessPolicy',
  'BTree',
  'CLUSTERED',
  TRUE,
  TRUE,
  TRUE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
      AND "existing"."Name" = 'PK_EntityAccessPolicy'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'abeadd07-a045-4856-8d82-3879b302d287',
  "ei"."ID",
  'D1DA1DC6-237B-41C7-8C95-F57159E1EA4A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
  AND "ei"."Name" = 'PK_EntityAccessPolicy'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'a18aaea8-8a36-4a27-a905-65775ab38e8a',
  'B160F5BE-2338-48A7-AFB5-391DD6D79DFA',
  'UQ_EntityAccessPolicy_Entity_Name',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
      AND "existing"."Name" = 'UQ_EntityAccessPolicy_Entity_Name'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'a835d8d5-6e3a-473c-b0c0-debc4b85f5c1',
  "ei"."ID",
  '05D6641B-6EBF-47AB-BFC5-07302E66FF77',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
  AND "ei"."Name" = 'UQ_EntityAccessPolicy_Entity_Name'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '9eae33ee-3faf-4b04-84d9-a2478869a6fb',
  "ei"."ID",
  '6CF30727-6EF5-4A49-A98E-2AC96E3C4A07',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
  AND "ei"."Name" = 'UQ_EntityAccessPolicy_Entity_Name'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
/* SQL text to sync 10 entity field value row(s) for entity field ID 5403D1E0-DBC1-4DF7-8450-1B01C171B60E */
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
    'd0d912d0-9734-45a4-8c19-bfeacbdee90b',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    1,
    'Collection',
    'Collection',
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
    'fa39029d-6d8a-40d9-be17-f92d9e96a698',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    2,
    'Committee',
    'Committee',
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
    'e3fdc466-5be1-4581-8074-b01a0c7b6d96',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    3,
    'Company',
    'Company',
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
    'b55692d6-0d78-48d3-a89a-06bd9b1b5a91',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    4,
    'Custom',
    'Custom',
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
    'd0261c2c-fa2c-4f1a-a3dd-4ce7dc64ef42',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    5,
    'Forum',
    'Forum',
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
    'b8942ef9-6b85-4732-9e4a-aa4cc2551142',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    6,
    'OrgSeat',
    'OrgSeat',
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
    'faff503e-b60f-4e84-af0e-e66b6e28085b',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    7,
    'Organization',
    'Organization',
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
    '06d3f5c0-92b4-4f32-bdc4-d7c796c73619',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    8,
    'Person',
    'Person',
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
    '4c8db72f-0c14-434c-af81-dd49cadb2c7b',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    9,
    'Queue',
    'Queue',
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
    '38808116-10bb-4b9e-bd0a-132bbb33c87b',
    '5403D1E0-DBC1-4DF7-8450-1B01C171B60E',
    10,
    'Space',
    'Space',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 5403D1E0-DBC1-4DF7-8450-1B01C171B60E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '5403D1E0-DBC1-4DF7-8450-1B01C171B60E';
/* SQL text to sync 4 entity field value row(s) for entity field ID 3AF26370-6A39-447B-9E49-42231499E1B9 */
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
    '895425ec-3718-4e6a-8069-4b2546643bb6',
    '3AF26370-6A39-447B-9E49-42231499E1B9',
    1,
    'Containment',
    'Containment',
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
    'c9ec9f5e-e8de-4af0-8921-2d52375f3c6e',
    '3AF26370-6A39-447B-9E49-42231499E1B9',
    2,
    'Default',
    'Default',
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
    '06725bf5-5a97-4864-9e73-b6e4229fe5f3',
    '3AF26370-6A39-447B-9E49-42231499E1B9',
    3,
    'Membership',
    'Membership',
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
    'eb5e71b2-821e-4db1-8c9e-5095335036c9',
    '3AF26370-6A39-447B-9E49-42231499E1B9',
    4,
    'Reporting',
    'Reporting',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3AF26370-6A39-447B-9E49-42231499E1B9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3AF26370-6A39-447B-9E49-42231499E1B9';
/* SQL text to sync 2 entity field value row(s) for entity field ID 2C865A17-7E5C-4A89-81F8-88F777AF7C52 */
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
    '1c8e7b0b-644a-4caa-a803-97fc79901d82',
    '2C865A17-7E5C-4A89-81F8-88F777AF7C52',
    1,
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
    'd6c32e25-29e7-40ee-b925-284569efd0d5',
    '2C865A17-7E5C-4A89-81F8-88F777AF7C52',
    2,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 2C865A17-7E5C-4A89-81F8-88F777AF7C52 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '2C865A17-7E5C-4A89-81F8-88F777AF7C52';
/* SQL text to sync 4 entity field value row(s) for entity field ID 9AE40315-CC24-43E0-82CD-DB06B3927E41 */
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
    '27c15345-aedb-4d98-9347-32ddd8c74abd',
    '9AE40315-CC24-43E0-82CD-DB06B3927E41',
    1,
    '0',
    '0',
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
    'de7a3eea-7cba-46e0-afd8-3de8b1454066',
    '9AE40315-CC24-43E0-82CD-DB06B3927E41',
    2,
    '1',
    '1',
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
    'd0345c7f-c5f8-454b-afa7-f9d37364822d',
    '9AE40315-CC24-43E0-82CD-DB06B3927E41',
    3,
    '2',
    '2',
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
    '4bcedbad-618c-4e4a-8682-46f4e739c913',
    '9AE40315-CC24-43E0-82CD-DB06B3927E41',
    4,
    '3',
    '3',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 9AE40315-CC24-43E0-82CD-DB06B3927E41 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9AE40315-CC24-43E0-82CD-DB06B3927E41';
/* SQL text to sync 4 entity field value row(s) for entity field ID 22B04837-EBE1-4227-9EA7-4AB1C51DB696 */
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
    'b4f248b3-3303-4e2a-ba03-e9162aa66e50',
    '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
    1,
    'Containment',
    'Containment',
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
    '644bf8fb-4249-4d69-aeb9-ef52065e197f',
    '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
    2,
    'Default',
    'Default',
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
    'd4d3a828-5a71-4bfd-a415-b0c36e91ae78',
    '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
    3,
    'Membership',
    'Membership',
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
    'ff247472-1505-4642-8f86-138c4639f4d8',
    '22B04837-EBE1-4227-9EA7-4AB1C51DB696',
    4,
    'Reporting',
    'Reporting',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 22B04837-EBE1-4227-9EA7-4AB1C51DB696 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '22B04837-EBE1-4227-9EA7-4AB1C51DB696';
/* SQL text to sync 13 entity field value row(s) for entity field ID F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A */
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
    '8ade8acc-e994-4a91-bb8d-123332074f99',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    1,
    'Committee',
    'Committee',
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
    '8cd8a11d-286a-4790-aa7b-255b3fdf06d6',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    2,
    'Company',
    'Company',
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
    'bb74da56-b43a-4ac9-95f3-659a823342fe',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    3,
    'Employee',
    'Employee',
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
    '673af202-df91-447f-b47e-8e8f2a6f1d27',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    4,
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
    'fec26702-3b94-4f1f-97f5-ac0f191107b3',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    5,
    'Forum',
    'Forum',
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
    '49c813b8-a760-44ba-aaf9-56413ac93abe',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    6,
    'OrgSeat',
    'OrgSeat',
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
    '93f48be0-dfa4-4988-9076-60fa429af41f',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    7,
    'Organization',
    'Organization',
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
    '0afa3224-1b51-4ebf-8a79-d65224309e48',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    8,
    'Person',
    'Person',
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
    '2a38eb57-1aab-4746-9c90-eb124a869f8f',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    9,
    'Public',
    'Public',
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
    'ddd265c3-2c49-4332-b364-29e377c5020d',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    10,
    'Queue',
    'Queue',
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
    'ffbf32ae-ac83-4b09-94d8-03018f89e109',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    11,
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
    '0df8bea8-9c8a-4405-b66b-343ba6a001e3',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    12,
    'Space',
    'Space',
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
    '65cef0b1-894d-4ba3-8ad0-9a63650023fb',
    'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A',
    13,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A';
/* SQL text to sync 4 entity field value row(s) for entity field ID BF603D89-EF74-4679-96A2-CC7015197000 */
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
    '8fe31afe-a3db-439c-a8ac-113716a42760',
    'BF603D89-EF74-4679-96A2-CC7015197000',
    1,
    '0',
    '0',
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
    '778bf731-660d-4372-b705-887c7b681a3d',
    'BF603D89-EF74-4679-96A2-CC7015197000',
    2,
    '1',
    '1',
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
    '7d3b99e1-56b4-4b5c-8b2e-d568c6d9b29d',
    'BF603D89-EF74-4679-96A2-CC7015197000',
    3,
    '2',
    '2',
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
    '0abfbacd-7061-4ccf-9c6b-b14abf86769a',
    'BF603D89-EF74-4679-96A2-CC7015197000',
    4,
    '3',
    '3',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID BF603D89-EF74-4679-96A2-CC7015197000 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'BF603D89-EF74-4679-96A2-CC7015197000';
/* SQL text to sync 13 entity field value row(s) for entity field ID 9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C */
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
    'a8f3b246-094b-41dc-bbe4-e96a8da791ba',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    1,
    'AccessControlRule',
    'AccessControlRule',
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
    '343531ee-069d-44ad-b251-151954c7141c',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    2,
    'ArtifactPermission',
    'ArtifactPermission',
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
    '5b11941f-1f96-4e50-8a06-3570131375fe',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    3,
    'CollectionPermission',
    'CollectionPermission',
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
    'be086e79-d8de-423b-8908-532fff3eba0a',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    4,
    'Company',
    'Company',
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
    'da26465d-945d-4352-afbf-7b780eecf0dd',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    5,
    'Delegate',
    'Delegate',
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
    '8f27b706-bd23-489f-9cad-4fe21c44d7f7',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    6,
    'Organization',
    'Organization',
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
    'bc7c46bf-2801-45af-884f-de7fc0fccd6c',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    7,
    'Owner',
    'Owner',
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
    '5f6743f9-9624-4c80-9cc4-4caba6c73ca4',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    8,
    'ParentInherit',
    'ParentInherit',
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
    '5f8637fb-1825-435f-a8cc-da971fb0560f',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    9,
    'Projector',
    'Projector',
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
    '4f70e31c-9455-40dc-a637-9bf23a8c41ec',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    10,
    'ResourcePermission',
    'ResourcePermission',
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
    '3bbe4c2c-52d6-4efb-a6b5-b3ffaf65f8cf',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    11,
    'SpaceItem',
    'SpaceItem',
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
    'cae57cfa-ea36-4be4-8256-507d4810a220',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    12,
    'Team',
    'Team',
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
    '787350a4-b980-4485-b389-bf7ffc842c66',
    '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C',
    13,
    'Visibility',
    'Visibility',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C';
/* SQL text to sync 6 entity field value row(s) for entity field ID 9DDAE8C5-A547-49CF-B01A-FBD906D51108 */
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
    '84154f41-64fa-4fba-8759-3d0ff04f9e80',
    '9DDAE8C5-A547-49CF-B01A-FBD906D51108',
    1,
    'Company',
    'Company',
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
    '0d7b4348-4301-48d8-bee9-319ced8a49ea',
    '9DDAE8C5-A547-49CF-B01A-FBD906D51108',
    2,
    'CustomProjector',
    'CustomProjector',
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
    'd0240002-f770-4cc7-bd06-575697b94ef7',
    '9DDAE8C5-A547-49CF-B01A-FBD906D51108',
    3,
    'Organization',
    'Organization',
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
    '3bc8e69d-8df6-4a4e-b99e-07c1c6ab6d4d',
    '9DDAE8C5-A547-49CF-B01A-FBD906D51108',
    4,
    'Owner',
    'Owner',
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
    '316728e0-ff05-4a86-90aa-b1f556040b9a',
    '9DDAE8C5-A547-49CF-B01A-FBD906D51108',
    5,
    'ParentInherit',
    'ParentInherit',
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
    'be9249a3-489b-4a8b-b4c0-1cf9a7a88465',
    '9DDAE8C5-A547-49CF-B01A-FBD906D51108',
    6,
    'TeamJoin',
    'TeamJoin',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 9DDAE8C5-A547-49CF-B01A-FBD906D51108 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9DDAE8C5-A547-49CF-B01A-FBD906D51108';
/* SQL text to sync 12 entity field value row(s) for entity field ID E78D5D44-1833-4DFF-B4E2-9968F7690581 */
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
    'a9d559a3-7636-40db-aafe-426ae2635bfe',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    1,
    'Committee',
    'Committee',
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
    'f914bd1e-1f40-4759-b6f3-bc359453f1e2',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    2,
    'Company',
    'Company',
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
    '3c7a17ab-3212-4ef5-a44b-e5026bba8010',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    3,
    'Employee',
    'Employee',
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
    '5b7d8440-e11c-41ae-822a-379236eac5d1',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    4,
    'Forum',
    'Forum',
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
    '0409d8c9-43c0-4a95-9b15-4e302dceb818',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    5,
    'OrgSeat',
    'OrgSeat',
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
    '1f8c5c0a-97a8-4011-b824-0c8760d9d812',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    6,
    'Organization',
    'Organization',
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
    '8a7bfc8f-92e7-4ccf-b70c-604fe250b4c8',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    7,
    'Person',
    'Person',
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
    '2e23a9a6-4d93-4b18-b4a4-09c1d0b35288',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    8,
    'Public',
    'Public',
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
    '49bf11d8-cde0-412f-bd67-6d84d06b8a41',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    9,
    'Queue',
    'Queue',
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
    '87f7c963-88f5-45d6-a9c7-48ef3ef80d0a',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    10,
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
    'a06e9eb1-4663-49d8-a6e8-ed827886be45',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    11,
    'Space',
    'Space',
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
    '9be65951-140c-4143-860b-fc10b1ceb527',
    'E78D5D44-1833-4DFF-B4E2-9968F7690581',
    12,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID E78D5D44-1833-4DFF-B4E2-9968F7690581 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'E78D5D44-1833-4DFF-B4E2-9968F7690581';
/* SQL text to sync 4 entity field value row(s) for entity field ID CE3A9FE0-A478-44DD-A9DA-A07760D23FC6 */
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
    'cce713e4-7971-4d5b-acbe-235df304726b',
    'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6',
    1,
    '0',
    '0',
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
    '178e054c-ae3a-4575-a77e-eb5ff3a1fc72',
    'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6',
    2,
    '1',
    '1',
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
    '444772e8-cc30-41aa-b876-e9151e3545c6',
    'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6',
    3,
    '2',
    '2',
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
    '12ff2374-5c91-41af-b641-7e5f59f92dba',
    'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6',
    4,
    '3',
    '3',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID CE3A9FE0-A478-44DD-A9DA-A07760D23FC6 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6';
/* SQL text to sync 3 entity field value row(s) for entity field ID 0FFDCCFC-BBCD-4127-ACEA-1E2746557A12 */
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
    'f68e7ff6-91f6-4d20-ad1c-f49946af5722',
    '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12',
    1,
    'Catalog',
    'Catalog',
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
    '86e2925a-ea5c-4758-8dab-9c1e4fc92920',
    '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12',
    2,
    'LegacyRowFilter',
    'LegacyRowFilter',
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
    'e5216a7c-0bb3-4d71-9e85-46f8dd80419c',
    '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12',
    3,
    'RecordGrant',
    'RecordGrant',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 0FFDCCFC-BBCD-4127-ACEA-1E2746557A12 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12';
/* Create Entity Relationship: MJ: Entities -> MJ: Entity Access Policies (One To Many via EntityID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4ebfc36a-750d-41dc-a0c0-8d559686ee6d' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4ebfc36a-750d-41dc-a0c0-8d559686ee6d', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'EntityID', 'One To Many', TRUE, TRUE, 118, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '30fe2fa5-4b77-47cf-9930-66d780add6a7' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "RelatedEntityJoinField" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('30fe2fa5-4b77-47cf-9930-66d780add6a7', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'SourceEntityID', 'One To Many', TRUE, TRUE, 119, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f90fbdb1-5093-4c66-8b51-69f3d3548e74' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f90fbdb1-5093-4c66-8b51-69f3d3548e74', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'EntityID', 'One To Many', TRUE, TRUE, 120, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4a84a191-aced-4b1e-b2c7-2c1444090456' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "RelatedEntityJoinField" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4a84a191-aced-4b1e-b2c7-2c1444090456', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'SourceEntityID', 'One To Many', TRUE, TRUE, 121, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9cffa9c6-ddf4-4d32-8d06-323e344e3e86' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9cffa9c6-ddf4-4d32-8d06-323e344e3e86', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'EntityID', 'One To Many', TRUE, TRUE, 122, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4f828093-b9b9-4525-9d20-d0c698944f30' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "RelatedEntityJoinField" = 'PrincipalHierarchyEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4f828093-b9b9-4525-9d20-d0c698944f30', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'PrincipalHierarchyEntityID', 'One To Many', TRUE, TRUE, 123, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a1645beb-04cc-48ec-831f-23db291d3f9e' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "RelatedEntityJoinField" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a1645beb-04cc-48ec-831f-23db291d3f9e', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'SourceEntityID', 'One To Many', TRUE, TRUE, 124, NOW(), NOW());
  END IF;
END $$;

/* Update attributes on "MJ: Principal Group Members" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "TrustServerCacheCompletely" = FALSE, "AllowDirectSQLInsert" = TRUE, "AllowDirectSQLUpdate" = TRUE, "AllowDirectSQLDelete" = TRUE
WHERE
  "ID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A';
/* Update attributes on "MJ: Record Hierarchy Closures" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "TrustServerCacheCompletely" = FALSE, "AllowDirectSQLInsert" = TRUE, "AllowDirectSQLUpdate" = TRUE, "AllowDirectSQLDelete" = TRUE
WHERE
  "ID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0';
/* Update attributes on "MJ: Record Access Grants" from additionalSchemaInfo */
UPDATE __mj."Entity" SET "__mj_UpdatedAt" = NOW(), "TrustServerCacheCompletely" = FALSE, "AllowDirectSQLInsert" = TRUE, "AllowDirectSQLUpdate" = TRUE, "AllowDirectSQLDelete" = TRUE
WHERE
  "ID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E';
/* Related-entity name field mappings (replacing SQL Server spUpdateEntityFieldRelatedEntityNameFieldMap calls) */
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'Entity' WHERE "ID" = '05D6641B-6EBF-47AB-BFC5-07302E66FF77';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'SourceEntity' WHERE "ID" = '434AE412-5D0B-401D-BCE2-DE9D6A2F2778';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'PrincipalHierarchyEntity' WHERE "ID" = 'CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'SourceEntity' WHERE "ID" = '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'Entity' WHERE "ID" = 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'SourceEntity' WHERE "ID" = '53919F6A-A23F-4BA0-9661-822F2AD09DD2';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'Entity' WHERE "ID" = '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47';

/* SQL text to insert 7 new entity field(s) */

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0e9f5ac6-11d3-495b-ace0-a48f728528b6' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'Entity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0e9f5ac6-11d3-495b-ace0-a48f728528b6', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'Entity', 'Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6be1e41-806c-4577-9ca7-df987b15b899' OR ("EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND "Name" = 'SourceEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6be1e41-806c-4577-9ca7-df987b15b899', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' /* Entity: MJ: Entity Access Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'), 'SourceEntity', 'Source Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '52cfabb5-6b3b-495d-a5ff-9440d274e062' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'Entity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('52cfabb5-6b3b-495d-a5ff-9440d274e062', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'Entity', 'Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c3f0c8d5-d7e1-461c-aa19-e566580eebc5' OR ("EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND "Name" = 'SourceEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c3f0c8d5-d7e1-461c-aa19-e566580eebc5', '57A53229-9873-4BCC-AF69-3A2D82CD387E' /* Entity: MJ: Record Access Grants */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'), 'SourceEntity', 'Source Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f7b00ca5-87b4-4fab-9e12-faaa8760f562' OR ("EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND "Name" = 'Entity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f7b00ca5-87b4-4fab-9e12-faaa8760f562', '305113BC-EA7D-4D31-B79C-45FE488FC1B0' /* Entity: MJ: Record Hierarchy Closures */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'), 'Entity', 'Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2e884eb5-d53d-4305-a6f7-90b4732e485e' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'PrincipalHierarchyEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2e884eb5-d53d-4305-a6f7-90b4732e485e', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'PrincipalHierarchyEntity', 'Principal Hierarchy Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '21d91ad9-077d-4c56-ab8a-09165c67747a' OR ("EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND "Name" = 'SourceEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('21d91ad9-077d-4c56-ab8a-09165c67747a', '8F49D8C0-D64C-4CB2-BE59-C1644462284A' /* Entity: MJ: Principal Group Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'), 'SourceEntity', 'Source Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity indexes (4 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '1a3b9c9f-5e0a-4af3-a5a0-39eb95a922a0',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '6e9cdea1-8fe6-43d2-b612-2a46e841dae8',
  "ei"."ID",
  '53919F6A-A23F-4BA0-9661-822F2AD09DD2',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '2deae38d-c4cd-4882-893a-8ee6333fbfaf',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'dbf1caaf-a75f-4a3e-a62a-d61974b2220f',
  "ei"."ID",
  'CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '54da0fbc-f195-469b-8cab-27638c1f5e5d',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '6b8dc7ec-002a-4a77-9b37-16261959ec41',
  "ei"."ID",
  '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'c9236160-82c3-40f8-8894-e3bd59c33d6a',
  'B160F5BE-2338-48A7-AFB5-391DD6D79DFA',
  'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'c0c2349f-e2e7-4f3f-b32d-5b4466882514',
  "ei"."ID",
  '434AE412-5D0B-401D-BCE2-DE9D6A2F2778',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync polymorphic FK entity indexes (8 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'e1e57345-28d5-43b6-95b0-2fd90815776d',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '761e3021-ee01-4f88-b1ed-aa151ab678bf',
  "ei"."ID",
  '6F6A79EA-F26D-4678-B8A8-BE66543BF662',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'd6791ea6-7bb8-4266-9bbb-54eb784acd39',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '1b10af67-14c7-4e50-b751-cbd7e06f5faf',
  "ei"."ID",
  'E65F3770-26C2-4E11-BBAF-902F4C6E31FD',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '28125538-c481-4610-bc8d-c6ca32b68850',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '359b056c-7ba4-4420-864a-d5d6362701c9',
  "ei"."ID",
  '72CCFA5A-0C80-44C1-8373-0B37D6A41400',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'febe1ca3-db74-49fd-a49a-1c9d6e115cfa',
  '305113BC-EA7D-4D31-B79C-45FE488FC1B0',
  'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '1533927d-4156-4a78-9b1f-d3db4647a933',
  "ei"."ID",
  '86FC615C-2CED-4434-89DA-21EC19E0BFE4',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'd788e36c-9c04-4500-a6fb-55cc22d60949',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '1faddd49-630c-417c-b8b7-e8afad8c2e12',
  "ei"."ID",
  'BCA37479-129A-4B79-85FA-C2814A2F04D0',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '114fbd29-78f2-4a4a-8326-036c270fc7c3',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'e330126a-aea1-4612-a0e8-f3d5e1773f86',
  "ei"."ID",
  '1B8F103E-551A-4911-90A8-F2FD68329C03',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '51eeb6de-7673-4415-a6bc-fc5e08c2402b',
  '57A53229-9873-4BCC-AF69-3A2D82CD387E',
  'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '6c9df452-844a-465b-b272-81626609b96b',
  "ei"."ID",
  'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '57A53229-9873-4BCC-AF69-3A2D82CD387E'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'a499a145-8e32-49f6-a230-8ec678ffb28f',
  '8F49D8C0-D64C-4CB2-BE59-C1644462284A',
  'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'CodeGen',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
      AND "existing"."Name" = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'd9560718-5f27-4992-a4c3-601ce1c4dadf',
  "ei"."ID",
  'DDF2041F-AD9F-4E70-A036-93851D5F3CB5',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'
  AND "ei"."Name" = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entities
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
          AND t.relname = 'Entity'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_entity_parent_id"
            ON "__mj"."Entity" ("ParentID");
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
          AND t.relname = 'Entity'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ExternalDataSourceID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_entity_external_data_source_id"
            ON "__mj"."Entity" ("ExternalDataSourceID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entities
-- Item: Permissions for vwEntities
-- ============================================================
GRANT SELECT ON "__mj"."vwEntities" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwEntities" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwEntities" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entities
-- Item: spCreateEntity
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Entity (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateEntity'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateEntity"(p_data JSONB)
RETURNS SETOF "__mj"."vwEntities"
AS $$
DECLARE
    v_id UUID;
    v_field_name TEXT;
    v_cast_expr  TEXT;
    v_col_list   TEXT;
    v_val_list   TEXT;
    v_sql        TEXT;
BEGIN
    IF p_data ? 'ID' THEN
        v_id := (p_data->>'ID')::UUID;
    ELSE
        v_id := gen_random_uuid();
    END IF;

    v_col_list := quote_ident('ID');
    v_val_list := quote_literal(v_id) || '::UUID';

    -- Build column / value lists from keys present in p_data. Absent keys are
    -- omitted entirely so the column's DEFAULT applies (matching the typed-arg
    -- sproc's default-substitution semantics).
    FOREACH v_field_name IN ARRAY ARRAY['ParentID', 'Name', 'NameSuffix', 'Description', 'AutoUpdateDescription', 'BaseView', 'BaseViewGenerated', 'VirtualEntity', 'TrackRecordChanges', 'AuditRecordAccess', 'AuditViewRuns', 'IncludeInAPI', 'AllowAllRowsAPI', 'AllowUpdateAPI', 'AllowCreateAPI', 'AllowDeleteAPI', 'CustomResolverAPI', 'AllowUserSearchAPI', 'FullTextSearchEnabled', 'FullTextCatalog', 'FullTextCatalogGenerated', 'FullTextIndex', 'FullTextIndexGenerated', 'FullTextSearchFunction', 'FullTextSearchFunctionGenerated', 'UserViewMaxRows', 'spCreate', 'spUpdate', 'spDelete', 'spCreateGenerated', 'spUpdateGenerated', 'spDeleteGenerated', 'CascadeDeletes', 'DeleteType', 'AllowRecordMerge', 'spMatch', 'RelationshipDefaultDisplayType', 'UserFormGenerated', 'EntityObjectSubclassName', 'EntityObjectSubclassImport', 'PreferredCommunicationField', 'Icon', 'ScopeDefault', 'RowsToPackWithSchema', 'RowsToPackSampleMethod', 'RowsToPackSampleCount', 'RowsToPackSampleOrder', 'AutoRowCountFrequency', 'RowCount', 'RowCountRunAt', 'Status', 'DisplayName', 'AllowMultipleSubtypes', 'AutoUpdateFullTextSearch', 'AutoUpdateAllowUserSearchAPI', 'TrustServerCacheCompletely', 'SupportsGeoCoding', 'AutoUpdateSupportsGeoCoding', 'AllowCaching', 'DetectExternalChanges', 'GeneratedBaseViewName', 'AllowDirectSQLInsert', 'AllowDirectSQLUpdate', 'AllowDirectSQLDelete', 'Configuration', 'SubtypeSelector', 'EnableFieldLevelSecurity', 'AutoUpdateDisplayName', 'ExternalDataSourceID', 'ExternalObjectName', 'AllowMetadataOverrides', 'RecordAccessModel', 'HasContainmentClosure']
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
        WHEN 'ParentID' THEN '($1->>''ParentID'')::UUID'
        WHEN 'Name' THEN '($1->>''Name'')'
        WHEN 'NameSuffix' THEN '($1->>''NameSuffix'')'
        WHEN 'Description' THEN '($1->>''Description'')'
        WHEN 'AutoUpdateDescription' THEN 'COALESCE(($1->>''AutoUpdateDescription'')::BOOLEAN, TRUE)'
        WHEN 'BaseView' THEN '($1->>''BaseView'')'
        WHEN 'BaseViewGenerated' THEN 'COALESCE(($1->>''BaseViewGenerated'')::BOOLEAN, TRUE)'
        WHEN 'VirtualEntity' THEN 'COALESCE(($1->>''VirtualEntity'')::BOOLEAN, FALSE)'
        WHEN 'TrackRecordChanges' THEN 'COALESCE(($1->>''TrackRecordChanges'')::BOOLEAN, TRUE)'
        WHEN 'AuditRecordAccess' THEN 'COALESCE(($1->>''AuditRecordAccess'')::BOOLEAN, TRUE)'
        WHEN 'AuditViewRuns' THEN 'COALESCE(($1->>''AuditViewRuns'')::BOOLEAN, TRUE)'
        WHEN 'IncludeInAPI' THEN 'COALESCE(($1->>''IncludeInAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowAllRowsAPI' THEN 'COALESCE(($1->>''AllowAllRowsAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowUpdateAPI' THEN 'COALESCE(($1->>''AllowUpdateAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowCreateAPI' THEN 'COALESCE(($1->>''AllowCreateAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowDeleteAPI' THEN 'COALESCE(($1->>''AllowDeleteAPI'')::BOOLEAN, FALSE)'
        WHEN 'CustomResolverAPI' THEN 'COALESCE(($1->>''CustomResolverAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowUserSearchAPI' THEN 'COALESCE(($1->>''AllowUserSearchAPI'')::BOOLEAN, FALSE)'
        WHEN 'FullTextSearchEnabled' THEN 'COALESCE(($1->>''FullTextSearchEnabled'')::BOOLEAN, FALSE)'
        WHEN 'FullTextCatalog' THEN '($1->>''FullTextCatalog'')'
        WHEN 'FullTextCatalogGenerated' THEN 'COALESCE(($1->>''FullTextCatalogGenerated'')::BOOLEAN, TRUE)'
        WHEN 'FullTextIndex' THEN '($1->>''FullTextIndex'')'
        WHEN 'FullTextIndexGenerated' THEN 'COALESCE(($1->>''FullTextIndexGenerated'')::BOOLEAN, TRUE)'
        WHEN 'FullTextSearchFunction' THEN '($1->>''FullTextSearchFunction'')'
        WHEN 'FullTextSearchFunctionGenerated' THEN 'COALESCE(($1->>''FullTextSearchFunctionGenerated'')::BOOLEAN, TRUE)'
        WHEN 'UserViewMaxRows' THEN '($1->>''UserViewMaxRows'')::INT'
        WHEN 'spCreate' THEN '($1->>''spCreate'')'
        WHEN 'spUpdate' THEN '($1->>''spUpdate'')'
        WHEN 'spDelete' THEN '($1->>''spDelete'')'
        WHEN 'spCreateGenerated' THEN 'COALESCE(($1->>''spCreateGenerated'')::BOOLEAN, TRUE)'
        WHEN 'spUpdateGenerated' THEN 'COALESCE(($1->>''spUpdateGenerated'')::BOOLEAN, TRUE)'
        WHEN 'spDeleteGenerated' THEN 'COALESCE(($1->>''spDeleteGenerated'')::BOOLEAN, TRUE)'
        WHEN 'CascadeDeletes' THEN 'COALESCE(($1->>''CascadeDeletes'')::BOOLEAN, FALSE)'
        WHEN 'DeleteType' THEN 'COALESCE(($1->>''DeleteType''), ''Hard'')'
        WHEN 'AllowRecordMerge' THEN 'COALESCE(($1->>''AllowRecordMerge'')::BOOLEAN, FALSE)'
        WHEN 'spMatch' THEN '($1->>''spMatch'')'
        WHEN 'RelationshipDefaultDisplayType' THEN 'COALESCE(($1->>''RelationshipDefaultDisplayType''), ''Search'')'
        WHEN 'UserFormGenerated' THEN 'COALESCE(($1->>''UserFormGenerated'')::BOOLEAN, TRUE)'
        WHEN 'EntityObjectSubclassName' THEN '($1->>''EntityObjectSubclassName'')'
        WHEN 'EntityObjectSubclassImport' THEN '($1->>''EntityObjectSubclassImport'')'
        WHEN 'PreferredCommunicationField' THEN '($1->>''PreferredCommunicationField'')'
        WHEN 'Icon' THEN '($1->>''Icon'')'
        WHEN 'ScopeDefault' THEN '($1->>''ScopeDefault'')'
        WHEN 'RowsToPackWithSchema' THEN 'COALESCE(($1->>''RowsToPackWithSchema''), ''None'')'
        WHEN 'RowsToPackSampleMethod' THEN 'COALESCE(($1->>''RowsToPackSampleMethod''), ''random'')'
        WHEN 'RowsToPackSampleCount' THEN 'COALESCE(($1->>''RowsToPackSampleCount'')::INT, 0)'
        WHEN 'RowsToPackSampleOrder' THEN '($1->>''RowsToPackSampleOrder'')'
        WHEN 'AutoRowCountFrequency' THEN '($1->>''AutoRowCountFrequency'')::INT'
        WHEN 'RowCount' THEN '($1->>''RowCount'')::BIGINT'
        WHEN 'RowCountRunAt' THEN '($1->>''RowCountRunAt'')::TIMESTAMPTZ'
        WHEN 'Status' THEN 'COALESCE(($1->>''Status''), ''Active'')'
        WHEN 'DisplayName' THEN '($1->>''DisplayName'')'
        WHEN 'AllowMultipleSubtypes' THEN 'COALESCE(($1->>''AllowMultipleSubtypes'')::BOOLEAN, FALSE)'
        WHEN 'AutoUpdateFullTextSearch' THEN 'COALESCE(($1->>''AutoUpdateFullTextSearch'')::BOOLEAN, TRUE)'
        WHEN 'AutoUpdateAllowUserSearchAPI' THEN 'COALESCE(($1->>''AutoUpdateAllowUserSearchAPI'')::BOOLEAN, TRUE)'
        WHEN 'TrustServerCacheCompletely' THEN 'COALESCE(($1->>''TrustServerCacheCompletely'')::BOOLEAN, TRUE)'
        WHEN 'SupportsGeoCoding' THEN 'COALESCE(($1->>''SupportsGeoCoding'')::BOOLEAN, FALSE)'
        WHEN 'AutoUpdateSupportsGeoCoding' THEN 'COALESCE(($1->>''AutoUpdateSupportsGeoCoding'')::BOOLEAN, TRUE)'
        WHEN 'AllowCaching' THEN 'COALESCE(($1->>''AllowCaching'')::BOOLEAN, FALSE)'
        WHEN 'DetectExternalChanges' THEN 'COALESCE(($1->>''DetectExternalChanges'')::BOOLEAN, FALSE)'
        WHEN 'GeneratedBaseViewName' THEN '($1->>''GeneratedBaseViewName'')'
        WHEN 'AllowDirectSQLInsert' THEN 'COALESCE(($1->>''AllowDirectSQLInsert'')::BOOLEAN, FALSE)'
        WHEN 'AllowDirectSQLUpdate' THEN 'COALESCE(($1->>''AllowDirectSQLUpdate'')::BOOLEAN, FALSE)'
        WHEN 'AllowDirectSQLDelete' THEN 'COALESCE(($1->>''AllowDirectSQLDelete'')::BOOLEAN, FALSE)'
        WHEN 'Configuration' THEN '($1->>''Configuration'')'
        WHEN 'SubtypeSelector' THEN '($1->>''SubtypeSelector'')'
        WHEN 'EnableFieldLevelSecurity' THEN 'COALESCE(($1->>''EnableFieldLevelSecurity'')::BOOLEAN, FALSE)'
        WHEN 'AutoUpdateDisplayName' THEN 'COALESCE(($1->>''AutoUpdateDisplayName'')::BOOLEAN, TRUE)'
        WHEN 'ExternalDataSourceID' THEN '($1->>''ExternalDataSourceID'')::UUID'
        WHEN 'ExternalObjectName' THEN '($1->>''ExternalObjectName'')'
        WHEN 'AllowMetadataOverrides' THEN 'COALESCE(($1->>''AllowMetadataOverrides'')::BOOLEAN, FALSE)'
        WHEN 'RecordAccessModel' THEN 'COALESCE(($1->>''RecordAccessModel''), ''Catalog'')'
        WHEN 'HasContainmentClosure' THEN 'COALESCE(($1->>''HasContainmentClosure'')::BOOLEAN, FALSE)'
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format(
        'INSERT INTO "__mj"."Entity" (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    -- Pass p_data as a positional parameter so the cast expressions inside
    -- v_val_list (which reference $1) can read the JSONB payload.
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    SELECT * FROM "__mj"."vwEntities"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateEntity" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateEntity" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entities
-- Item: spUpdateEntity
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Entity (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateEntity'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateEntity"(p_data JSONB)
RETURNS SETOF "__mj"."vwEntities"
AS $$
DECLARE
    v_id UUID := (p_data->>'ID')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? 'ID') THEN
        RAISE EXCEPTION 'spUpdateEntity: p_data must include "ID"';
    END IF;

    UPDATE "__mj"."Entity"
    SET
        "ParentID" = CASE WHEN p_data ? 'ParentID' THEN (p_data->>'ParentID')::UUID ELSE "ParentID" END,
        "Name" = CASE WHEN p_data ? 'Name' THEN (p_data->>'Name') ELSE "Name" END,
        "NameSuffix" = CASE WHEN p_data ? 'NameSuffix' THEN (p_data->>'NameSuffix') ELSE "NameSuffix" END,
        "Description" = CASE WHEN p_data ? 'Description' THEN (p_data->>'Description') ELSE "Description" END,
        "AutoUpdateDescription" = CASE WHEN p_data ? 'AutoUpdateDescription' THEN (p_data->>'AutoUpdateDescription')::BOOLEAN ELSE "AutoUpdateDescription" END,
        "BaseView" = CASE WHEN p_data ? 'BaseView' THEN (p_data->>'BaseView') ELSE "BaseView" END,
        "BaseViewGenerated" = CASE WHEN p_data ? 'BaseViewGenerated' THEN (p_data->>'BaseViewGenerated')::BOOLEAN ELSE "BaseViewGenerated" END,
        "VirtualEntity" = CASE WHEN p_data ? 'VirtualEntity' THEN (p_data->>'VirtualEntity')::BOOLEAN ELSE "VirtualEntity" END,
        "TrackRecordChanges" = CASE WHEN p_data ? 'TrackRecordChanges' THEN (p_data->>'TrackRecordChanges')::BOOLEAN ELSE "TrackRecordChanges" END,
        "AuditRecordAccess" = CASE WHEN p_data ? 'AuditRecordAccess' THEN (p_data->>'AuditRecordAccess')::BOOLEAN ELSE "AuditRecordAccess" END,
        "AuditViewRuns" = CASE WHEN p_data ? 'AuditViewRuns' THEN (p_data->>'AuditViewRuns')::BOOLEAN ELSE "AuditViewRuns" END,
        "IncludeInAPI" = CASE WHEN p_data ? 'IncludeInAPI' THEN (p_data->>'IncludeInAPI')::BOOLEAN ELSE "IncludeInAPI" END,
        "AllowAllRowsAPI" = CASE WHEN p_data ? 'AllowAllRowsAPI' THEN (p_data->>'AllowAllRowsAPI')::BOOLEAN ELSE "AllowAllRowsAPI" END,
        "AllowUpdateAPI" = CASE WHEN p_data ? 'AllowUpdateAPI' THEN (p_data->>'AllowUpdateAPI')::BOOLEAN ELSE "AllowUpdateAPI" END,
        "AllowCreateAPI" = CASE WHEN p_data ? 'AllowCreateAPI' THEN (p_data->>'AllowCreateAPI')::BOOLEAN ELSE "AllowCreateAPI" END,
        "AllowDeleteAPI" = CASE WHEN p_data ? 'AllowDeleteAPI' THEN (p_data->>'AllowDeleteAPI')::BOOLEAN ELSE "AllowDeleteAPI" END,
        "CustomResolverAPI" = CASE WHEN p_data ? 'CustomResolverAPI' THEN (p_data->>'CustomResolverAPI')::BOOLEAN ELSE "CustomResolverAPI" END,
        "AllowUserSearchAPI" = CASE WHEN p_data ? 'AllowUserSearchAPI' THEN (p_data->>'AllowUserSearchAPI')::BOOLEAN ELSE "AllowUserSearchAPI" END,
        "FullTextSearchEnabled" = CASE WHEN p_data ? 'FullTextSearchEnabled' THEN (p_data->>'FullTextSearchEnabled')::BOOLEAN ELSE "FullTextSearchEnabled" END,
        "FullTextCatalog" = CASE WHEN p_data ? 'FullTextCatalog' THEN (p_data->>'FullTextCatalog') ELSE "FullTextCatalog" END,
        "FullTextCatalogGenerated" = CASE WHEN p_data ? 'FullTextCatalogGenerated' THEN (p_data->>'FullTextCatalogGenerated')::BOOLEAN ELSE "FullTextCatalogGenerated" END,
        "FullTextIndex" = CASE WHEN p_data ? 'FullTextIndex' THEN (p_data->>'FullTextIndex') ELSE "FullTextIndex" END,
        "FullTextIndexGenerated" = CASE WHEN p_data ? 'FullTextIndexGenerated' THEN (p_data->>'FullTextIndexGenerated')::BOOLEAN ELSE "FullTextIndexGenerated" END,
        "FullTextSearchFunction" = CASE WHEN p_data ? 'FullTextSearchFunction' THEN (p_data->>'FullTextSearchFunction') ELSE "FullTextSearchFunction" END,
        "FullTextSearchFunctionGenerated" = CASE WHEN p_data ? 'FullTextSearchFunctionGenerated' THEN (p_data->>'FullTextSearchFunctionGenerated')::BOOLEAN ELSE "FullTextSearchFunctionGenerated" END,
        "UserViewMaxRows" = CASE WHEN p_data ? 'UserViewMaxRows' THEN (p_data->>'UserViewMaxRows')::INT ELSE "UserViewMaxRows" END,
        "spCreate" = CASE WHEN p_data ? 'spCreate' THEN (p_data->>'spCreate') ELSE "spCreate" END,
        "spUpdate" = CASE WHEN p_data ? 'spUpdate' THEN (p_data->>'spUpdate') ELSE "spUpdate" END,
        "spDelete" = CASE WHEN p_data ? 'spDelete' THEN (p_data->>'spDelete') ELSE "spDelete" END,
        "spCreateGenerated" = CASE WHEN p_data ? 'spCreateGenerated' THEN (p_data->>'spCreateGenerated')::BOOLEAN ELSE "spCreateGenerated" END,
        "spUpdateGenerated" = CASE WHEN p_data ? 'spUpdateGenerated' THEN (p_data->>'spUpdateGenerated')::BOOLEAN ELSE "spUpdateGenerated" END,
        "spDeleteGenerated" = CASE WHEN p_data ? 'spDeleteGenerated' THEN (p_data->>'spDeleteGenerated')::BOOLEAN ELSE "spDeleteGenerated" END,
        "CascadeDeletes" = CASE WHEN p_data ? 'CascadeDeletes' THEN (p_data->>'CascadeDeletes')::BOOLEAN ELSE "CascadeDeletes" END,
        "DeleteType" = CASE WHEN p_data ? 'DeleteType' THEN (p_data->>'DeleteType') ELSE "DeleteType" END,
        "AllowRecordMerge" = CASE WHEN p_data ? 'AllowRecordMerge' THEN (p_data->>'AllowRecordMerge')::BOOLEAN ELSE "AllowRecordMerge" END,
        "spMatch" = CASE WHEN p_data ? 'spMatch' THEN (p_data->>'spMatch') ELSE "spMatch" END,
        "RelationshipDefaultDisplayType" = CASE WHEN p_data ? 'RelationshipDefaultDisplayType' THEN (p_data->>'RelationshipDefaultDisplayType') ELSE "RelationshipDefaultDisplayType" END,
        "UserFormGenerated" = CASE WHEN p_data ? 'UserFormGenerated' THEN (p_data->>'UserFormGenerated')::BOOLEAN ELSE "UserFormGenerated" END,
        "EntityObjectSubclassName" = CASE WHEN p_data ? 'EntityObjectSubclassName' THEN (p_data->>'EntityObjectSubclassName') ELSE "EntityObjectSubclassName" END,
        "EntityObjectSubclassImport" = CASE WHEN p_data ? 'EntityObjectSubclassImport' THEN (p_data->>'EntityObjectSubclassImport') ELSE "EntityObjectSubclassImport" END,
        "PreferredCommunicationField" = CASE WHEN p_data ? 'PreferredCommunicationField' THEN (p_data->>'PreferredCommunicationField') ELSE "PreferredCommunicationField" END,
        "Icon" = CASE WHEN p_data ? 'Icon' THEN (p_data->>'Icon') ELSE "Icon" END,
        "ScopeDefault" = CASE WHEN p_data ? 'ScopeDefault' THEN (p_data->>'ScopeDefault') ELSE "ScopeDefault" END,
        "RowsToPackWithSchema" = CASE WHEN p_data ? 'RowsToPackWithSchema' THEN (p_data->>'RowsToPackWithSchema') ELSE "RowsToPackWithSchema" END,
        "RowsToPackSampleMethod" = CASE WHEN p_data ? 'RowsToPackSampleMethod' THEN (p_data->>'RowsToPackSampleMethod') ELSE "RowsToPackSampleMethod" END,
        "RowsToPackSampleCount" = CASE WHEN p_data ? 'RowsToPackSampleCount' THEN (p_data->>'RowsToPackSampleCount')::INT ELSE "RowsToPackSampleCount" END,
        "RowsToPackSampleOrder" = CASE WHEN p_data ? 'RowsToPackSampleOrder' THEN (p_data->>'RowsToPackSampleOrder') ELSE "RowsToPackSampleOrder" END,
        "AutoRowCountFrequency" = CASE WHEN p_data ? 'AutoRowCountFrequency' THEN (p_data->>'AutoRowCountFrequency')::INT ELSE "AutoRowCountFrequency" END,
        "RowCount" = CASE WHEN p_data ? 'RowCount' THEN (p_data->>'RowCount')::BIGINT ELSE "RowCount" END,
        "RowCountRunAt" = CASE WHEN p_data ? 'RowCountRunAt' THEN (p_data->>'RowCountRunAt')::TIMESTAMPTZ ELSE "RowCountRunAt" END,
        "Status" = CASE WHEN p_data ? 'Status' THEN (p_data->>'Status') ELSE "Status" END,
        "DisplayName" = CASE WHEN p_data ? 'DisplayName' THEN (p_data->>'DisplayName') ELSE "DisplayName" END,
        "AllowMultipleSubtypes" = CASE WHEN p_data ? 'AllowMultipleSubtypes' THEN (p_data->>'AllowMultipleSubtypes')::BOOLEAN ELSE "AllowMultipleSubtypes" END,
        "AutoUpdateFullTextSearch" = CASE WHEN p_data ? 'AutoUpdateFullTextSearch' THEN (p_data->>'AutoUpdateFullTextSearch')::BOOLEAN ELSE "AutoUpdateFullTextSearch" END,
        "AutoUpdateAllowUserSearchAPI" = CASE WHEN p_data ? 'AutoUpdateAllowUserSearchAPI' THEN (p_data->>'AutoUpdateAllowUserSearchAPI')::BOOLEAN ELSE "AutoUpdateAllowUserSearchAPI" END,
        "TrustServerCacheCompletely" = CASE WHEN p_data ? 'TrustServerCacheCompletely' THEN (p_data->>'TrustServerCacheCompletely')::BOOLEAN ELSE "TrustServerCacheCompletely" END,
        "SupportsGeoCoding" = CASE WHEN p_data ? 'SupportsGeoCoding' THEN (p_data->>'SupportsGeoCoding')::BOOLEAN ELSE "SupportsGeoCoding" END,
        "AutoUpdateSupportsGeoCoding" = CASE WHEN p_data ? 'AutoUpdateSupportsGeoCoding' THEN (p_data->>'AutoUpdateSupportsGeoCoding')::BOOLEAN ELSE "AutoUpdateSupportsGeoCoding" END,
        "AllowCaching" = CASE WHEN p_data ? 'AllowCaching' THEN (p_data->>'AllowCaching')::BOOLEAN ELSE "AllowCaching" END,
        "DetectExternalChanges" = CASE WHEN p_data ? 'DetectExternalChanges' THEN (p_data->>'DetectExternalChanges')::BOOLEAN ELSE "DetectExternalChanges" END,
        "GeneratedBaseViewName" = CASE WHEN p_data ? 'GeneratedBaseViewName' THEN (p_data->>'GeneratedBaseViewName') ELSE "GeneratedBaseViewName" END,
        "AllowDirectSQLInsert" = CASE WHEN p_data ? 'AllowDirectSQLInsert' THEN (p_data->>'AllowDirectSQLInsert')::BOOLEAN ELSE "AllowDirectSQLInsert" END,
        "AllowDirectSQLUpdate" = CASE WHEN p_data ? 'AllowDirectSQLUpdate' THEN (p_data->>'AllowDirectSQLUpdate')::BOOLEAN ELSE "AllowDirectSQLUpdate" END,
        "AllowDirectSQLDelete" = CASE WHEN p_data ? 'AllowDirectSQLDelete' THEN (p_data->>'AllowDirectSQLDelete')::BOOLEAN ELSE "AllowDirectSQLDelete" END,
        "Configuration" = CASE WHEN p_data ? 'Configuration' THEN (p_data->>'Configuration') ELSE "Configuration" END,
        "SubtypeSelector" = CASE WHEN p_data ? 'SubtypeSelector' THEN (p_data->>'SubtypeSelector') ELSE "SubtypeSelector" END,
        "EnableFieldLevelSecurity" = CASE WHEN p_data ? 'EnableFieldLevelSecurity' THEN (p_data->>'EnableFieldLevelSecurity')::BOOLEAN ELSE "EnableFieldLevelSecurity" END,
        "AutoUpdateDisplayName" = CASE WHEN p_data ? 'AutoUpdateDisplayName' THEN (p_data->>'AutoUpdateDisplayName')::BOOLEAN ELSE "AutoUpdateDisplayName" END,
        "ExternalDataSourceID" = CASE WHEN p_data ? 'ExternalDataSourceID' THEN (p_data->>'ExternalDataSourceID')::UUID ELSE "ExternalDataSourceID" END,
        "ExternalObjectName" = CASE WHEN p_data ? 'ExternalObjectName' THEN (p_data->>'ExternalObjectName') ELSE "ExternalObjectName" END,
        "AllowMetadataOverrides" = CASE WHEN p_data ? 'AllowMetadataOverrides' THEN (p_data->>'AllowMetadataOverrides')::BOOLEAN ELSE "AllowMetadataOverrides" END,
        "RecordAccessModel" = CASE WHEN p_data ? 'RecordAccessModel' THEN (p_data->>'RecordAccessModel') ELSE "RecordAccessModel" END,
        "HasContainmentClosure" = CASE WHEN p_data ? 'HasContainmentClosure' THEN (p_data->>'HasContainmentClosure')::BOOLEAN ELSE "HasContainmentClosure" END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwEntities"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateEntity" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateEntity" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Entity table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_entity"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_entity" ON "__mj"."Entity";

CREATE TRIGGER "trg_update_entity"
BEFORE UPDATE ON "__mj"."Entity"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_entity"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entities
-- Item: spDeleteEntity
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Entity
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteEntity'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteEntity"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."Entity"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteEntity" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteEntity" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entity Access Policies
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
          AND t.relname = 'EntityAccessPolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_entity_access_policy_entity_id"
            ON "__mj"."EntityAccessPolicy" ("EntityID");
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
          AND t.relname = 'EntityAccessPolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_entity_access_policy_source_entity_id"
            ON "__mj"."EntityAccessPolicy" ("SourceEntityID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entity Access Policies
-- Item: vwEntityAccessPolicies
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Access Policies
-----               SCHEMA:      __mj
-----               BASE TABLE:  EntityAccessPolicy
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwEntityAccessPolicies"
AS
SELECT
    e.*,
    MJEntity_EntityID."Name" AS "Entity",
    MJEntity_SourceEntityID."Name" AS "SourceEntity"
FROM
    "__mj"."EntityAccessPolicy" AS e
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "e"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_SourceEntityID
  ON
    "e"."SourceEntityID" = MJEntity_SourceEntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwEntityAccessPolicies'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwEntityAccessPolicies', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwEntityAccessPolicies'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwEntityAccessPolicies');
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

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
        AND tc.relname = 'vwEntityAccessPolicies'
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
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
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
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
                           AND tc.relname = 'vwEntityAccessPolicies'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwEntityAccessPolicies" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwEntityAccessPolicies', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwEntityAccessPolicies'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwEntityAccessPolicies');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwEntityAccessPolicies" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwEntityAccessPolicies" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwEntityAccessPolicies" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entity Access Policies
-- Item: spCreateEntityAccessPolicy
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR EntityAccessPolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateEntityAccessPolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateEntityAccessPolicy"(
    p_id UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_policykind varchar(30) DEFAULT NULL,
    p_sourceentityid_clear boolean DEFAULT false,
    p_sourceentityid UUID DEFAULT NULL,
    p_targetrecordfield varchar(128) DEFAULT NULL,
    p_principalsourcetype_clear boolean DEFAULT false,
    p_principalsourcetype varchar(30) DEFAULT NULL,
    p_principalidfield_clear boolean DEFAULT false,
    p_principalidfield varchar(128) DEFAULT NULL,
    p_visibilityfield_clear boolean DEFAULT false,
    p_visibilityfield varchar(128) DEFAULT NULL,
    p_visibilitytiermapjson_clear boolean DEFAULT false,
    p_visibilitytiermapjson TEXT DEFAULT NULL,
    p_defaultmaxvisibilitytier SMALLINT DEFAULT NULL,
    p_inherituphierarchy BOOLEAN DEFAULT NULL,
    p_propagatestolinked BOOLEAN DEFAULT NULL,
    p_canread BOOLEAN DEFAULT NULL,
    p_canupdate BOOLEAN DEFAULT NULL,
    p_candelete BOOLEAN DEFAULT NULL,
    p_canshare BOOLEAN DEFAULT NULL,
    p_parententityfield_clear boolean DEFAULT false,
    p_parententityfield varchar(128) DEFAULT NULL,
    p_conditionrulesjson_clear boolean DEFAULT false,
    p_conditionrulesjson TEXT DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL,
    p_sequence int DEFAULT NULL
) RETURNS SETOF "__mj"."vwEntityAccessPolicies" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."EntityAccessPolicy"
        (
            "ID",
            "EntityID",
                "Name",
                "Description",
                "PolicyKind",
                "SourceEntityID",
                "TargetRecordField",
                "PrincipalSourceType",
                "PrincipalIDField",
                "VisibilityField",
                "VisibilityTierMapJSON",
                "DefaultMaxVisibilityTier",
                "InheritUpHierarchy",
                "PropagatesToLinked",
                "CanRead",
                "CanUpdate",
                "CanDelete",
                "CanShare",
                "ParentEntityField",
                "ConditionRulesJSON",
                "IsActive",
                "Sequence"
        )
    VALUES
        (
            v_new_id,
            p_entityid,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_policykind,
                CASE WHEN p_sourceentityid_clear = true THEN NULL ELSE COALESCE(p_sourceentityid, NULL) END,
                COALESCE(p_targetrecordfield, 'ID'),
                CASE WHEN p_principalsourcetype_clear = true THEN NULL ELSE COALESCE(p_principalsourcetype, NULL) END,
                CASE WHEN p_principalidfield_clear = true THEN NULL ELSE COALESCE(p_principalidfield, NULL) END,
                CASE WHEN p_visibilityfield_clear = true THEN NULL ELSE COALESCE(p_visibilityfield, NULL) END,
                CASE WHEN p_visibilitytiermapjson_clear = true THEN NULL ELSE COALESCE(p_visibilitytiermapjson, NULL) END,
                COALESCE(p_defaultmaxvisibilitytier, 1),
                COALESCE(p_inherituphierarchy, FALSE),
                COALESCE(p_propagatestolinked, TRUE),
                COALESCE(p_canread, TRUE),
                COALESCE(p_canupdate, FALSE),
                COALESCE(p_candelete, FALSE),
                COALESCE(p_canshare, FALSE),
                CASE WHEN p_parententityfield_clear = true THEN NULL ELSE COALESCE(p_parententityfield, NULL) END,
                CASE WHEN p_conditionrulesjson_clear = true THEN NULL ELSE COALESCE(p_conditionrulesjson, NULL) END,
                COALESCE(p_isactive, TRUE),
                COALESCE(p_sequence, 0)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwEntityAccessPolicies"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateEntityAccessPolicy" TO "cdp_Developer";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entity Access Policies
-- Item: spUpdateEntityAccessPolicy
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR EntityAccessPolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateEntityAccessPolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateEntityAccessPolicy"(
    p_id UUID,
    p_entityid UUID DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_policykind varchar(30) DEFAULT NULL,
    p_sourceentityid_clear boolean DEFAULT false,
    p_sourceentityid UUID DEFAULT NULL,
    p_targetrecordfield varchar(128) DEFAULT NULL,
    p_principalsourcetype_clear boolean DEFAULT false,
    p_principalsourcetype varchar(30) DEFAULT NULL,
    p_principalidfield_clear boolean DEFAULT false,
    p_principalidfield varchar(128) DEFAULT NULL,
    p_visibilityfield_clear boolean DEFAULT false,
    p_visibilityfield varchar(128) DEFAULT NULL,
    p_visibilitytiermapjson_clear boolean DEFAULT false,
    p_visibilitytiermapjson TEXT DEFAULT NULL,
    p_defaultmaxvisibilitytier SMALLINT DEFAULT NULL,
    p_inherituphierarchy BOOLEAN DEFAULT NULL,
    p_propagatestolinked BOOLEAN DEFAULT NULL,
    p_canread BOOLEAN DEFAULT NULL,
    p_canupdate BOOLEAN DEFAULT NULL,
    p_candelete BOOLEAN DEFAULT NULL,
    p_canshare BOOLEAN DEFAULT NULL,
    p_parententityfield_clear boolean DEFAULT false,
    p_parententityfield varchar(128) DEFAULT NULL,
    p_conditionrulesjson_clear boolean DEFAULT false,
    p_conditionrulesjson TEXT DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL,
    p_sequence int DEFAULT NULL
) RETURNS SETOF "__mj"."vwEntityAccessPolicies" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."EntityAccessPolicy"
    SET
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "PolicyKind" = COALESCE(p_policykind, "PolicyKind"),
        "SourceEntityID" = CASE WHEN p_sourceentityid_clear = true THEN NULL ELSE COALESCE(p_sourceentityid, "SourceEntityID") END,
        "TargetRecordField" = COALESCE(p_targetrecordfield, "TargetRecordField"),
        "PrincipalSourceType" = CASE WHEN p_principalsourcetype_clear = true THEN NULL ELSE COALESCE(p_principalsourcetype, "PrincipalSourceType") END,
        "PrincipalIDField" = CASE WHEN p_principalidfield_clear = true THEN NULL ELSE COALESCE(p_principalidfield, "PrincipalIDField") END,
        "VisibilityField" = CASE WHEN p_visibilityfield_clear = true THEN NULL ELSE COALESCE(p_visibilityfield, "VisibilityField") END,
        "VisibilityTierMapJSON" = CASE WHEN p_visibilitytiermapjson_clear = true THEN NULL ELSE COALESCE(p_visibilitytiermapjson, "VisibilityTierMapJSON") END,
        "DefaultMaxVisibilityTier" = COALESCE(p_defaultmaxvisibilitytier, "DefaultMaxVisibilityTier"),
        "InheritUpHierarchy" = COALESCE(p_inherituphierarchy, "InheritUpHierarchy"),
        "PropagatesToLinked" = COALESCE(p_propagatestolinked, "PropagatesToLinked"),
        "CanRead" = COALESCE(p_canread, "CanRead"),
        "CanUpdate" = COALESCE(p_canupdate, "CanUpdate"),
        "CanDelete" = COALESCE(p_candelete, "CanDelete"),
        "CanShare" = COALESCE(p_canshare, "CanShare"),
        "ParentEntityField" = CASE WHEN p_parententityfield_clear = true THEN NULL ELSE COALESCE(p_parententityfield, "ParentEntityField") END,
        "ConditionRulesJSON" = CASE WHEN p_conditionrulesjson_clear = true THEN NULL ELSE COALESCE(p_conditionrulesjson, "ConditionRulesJSON") END,
        "IsActive" = COALESCE(p_isactive, "IsActive"),
        "Sequence" = COALESCE(p_sequence, "Sequence"),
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
    SELECT * FROM "__mj"."vwEntityAccessPolicies"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateEntityAccessPolicy" TO "cdp_Developer";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityAccessPolicy table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_entity_access_policy"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_entity_access_policy" ON "__mj"."EntityAccessPolicy";

CREATE TRIGGER "trg_update_entity_access_policy"
BEFORE UPDATE ON "__mj"."EntityAccessPolicy"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_entity_access_policy"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Entity Access Policies
-- Item: spDeleteEntityAccessPolicy
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR EntityAccessPolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteEntityAccessPolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteEntityAccessPolicy"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."EntityAccessPolicy"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteEntityAccessPolicy" TO "cdp_Developer";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Principal Group Members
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
          AND t.relname = 'PrincipalGroupMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PrincipalHierarchyEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_principal_group_member_principal_hierarchy_ent"
            ON "__mj"."PrincipalGroupMember" ("PrincipalHierarchyEntityID");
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
          AND t.relname = 'PrincipalGroupMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_principal_group_member_source_entity_id"
            ON "__mj"."PrincipalGroupMember" ("SourceEntityID");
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
          AND t.relname = 'PrincipalGroupMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceRecordKey')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_principal_group_member_source_record_key"
            ON "__mj"."PrincipalGroupMember" ("SourceRecordKey");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Principal Group Members
-- Item: vwPrincipalGroupMembers
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Principal Group Members
-----               SCHEMA:      __mj
-----               BASE TABLE:  PrincipalGroupMember
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwPrincipalGroupMembers"
AS
SELECT
    p.*,
    MJEntity_PrincipalHierarchyEntityID."Name" AS "PrincipalHierarchyEntity",
    MJEntity_SourceEntityID."Name" AS "SourceEntity"
FROM
    "__mj"."PrincipalGroupMember" AS p
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_PrincipalHierarchyEntityID
  ON
    "p"."PrincipalHierarchyEntityID" = MJEntity_PrincipalHierarchyEntityID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_SourceEntityID
  ON
    "p"."SourceEntityID" = MJEntity_SourceEntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwPrincipalGroupMembers'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwPrincipalGroupMembers', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwPrincipalGroupMembers'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwPrincipalGroupMembers');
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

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
        AND tc.relname = 'vwPrincipalGroupMembers'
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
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
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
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
                           AND tc.relname = 'vwPrincipalGroupMembers'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwPrincipalGroupMembers" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwPrincipalGroupMembers', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwPrincipalGroupMembers'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwPrincipalGroupMembers');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwPrincipalGroupMembers" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwPrincipalGroupMembers" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwPrincipalGroupMembers" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Access Grants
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
          AND t.relname = 'RecordAccessGrant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_access_grant_entity_id"
            ON "__mj"."RecordAccessGrant" ("EntityID");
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
          AND t.relname = 'RecordAccessGrant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordUUID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_access_grant_record_uuid"
            ON "__mj"."RecordAccessGrant" ("RecordUUID");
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
          AND t.relname = 'RecordAccessGrant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordKey')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_access_grant_record_key"
            ON "__mj"."RecordAccessGrant" ("RecordKey");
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
          AND t.relname = 'RecordAccessGrant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_access_grant_source_entity_id"
            ON "__mj"."RecordAccessGrant" ("SourceEntityID");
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
          AND t.relname = 'RecordAccessGrant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceRecordKey')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_access_grant_source_record_key"
            ON "__mj"."RecordAccessGrant" ("SourceRecordKey");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Access Grants
-- Item: vwRecordAccessGrants
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Access Grants
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordAccessGrant
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordAccessGrants"
AS
SELECT
    r.*,
    MJEntity_EntityID."Name" AS "Entity",
    MJEntity_SourceEntityID."Name" AS "SourceEntity"
FROM
    "__mj"."RecordAccessGrant" AS r
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "r"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_SourceEntityID
  ON
    "r"."SourceEntityID" = MJEntity_SourceEntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwRecordAccessGrants'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordAccessGrants', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordAccessGrants'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordAccessGrants');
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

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
        AND tc.relname = 'vwRecordAccessGrants'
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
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
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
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
                           AND tc.relname = 'vwRecordAccessGrants'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwRecordAccessGrants" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordAccessGrants', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordAccessGrants'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordAccessGrants');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwRecordAccessGrants" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwRecordAccessGrants" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwRecordAccessGrants" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Hierarchy Closures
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
          AND t.relname = 'RecordHierarchyClosure'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_hierarchy_closure_entity_id"
            ON "__mj"."RecordHierarchyClosure" ("EntityID");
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
          AND t.relname = 'RecordHierarchyClosure'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AncestorUUID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_hierarchy_closure_ancestor_uuid"
            ON "__mj"."RecordHierarchyClosure" ("AncestorUUID");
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
          AND t.relname = 'RecordHierarchyClosure'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DescendantUUID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_hierarchy_closure_descendant_uuid"
            ON "__mj"."RecordHierarchyClosure" ("DescendantUUID");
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
          AND t.relname = 'RecordHierarchyClosure'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AncestorKey')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_hierarchy_closure_ancestor_key"
            ON "__mj"."RecordHierarchyClosure" ("AncestorKey");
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
          AND t.relname = 'RecordHierarchyClosure'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DescendantKey')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_hierarchy_closure_descendant_key"
            ON "__mj"."RecordHierarchyClosure" ("DescendantKey");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Hierarchy Closures
-- Item: vwRecordHierarchyClosures
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Hierarchy Closures
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordHierarchyClosure
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordHierarchyClosures"
AS
SELECT
    r.*,
    MJEntity_EntityID."Name" AS "Entity"
FROM
    "__mj"."RecordHierarchyClosure" AS r
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "r"."EntityID" = MJEntity_EntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwRecordHierarchyClosures'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordHierarchyClosures', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordHierarchyClosures'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordHierarchyClosures');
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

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
        AND tc.relname = 'vwRecordHierarchyClosures'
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
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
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
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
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
                           AND tc.relname = 'vwRecordHierarchyClosures'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwRecordHierarchyClosures" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordHierarchyClosures', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordHierarchyClosures'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordHierarchyClosures');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwRecordHierarchyClosures" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwRecordHierarchyClosures" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwRecordHierarchyClosures" TO "cdp_Integration";


-- =============================================================================
-- Post-CodeGen Security Lockdown (Record Access & Hierarchy RLS Substrate)
--
-- Mirrors the SQL Server post-CodeGen security lockdown after inline native PG
-- CodeGen objects are baked above:
--   1. Internal substrate tables (PrincipalGroupMember, RecordHierarchyClosure,
--      RecordAccessGrant) and their generated views are revoked from PUBLIC,
--      cdp_UI, cdp_Developer, and cdp_Integration (System / mj_rls_bypass only).
--   2. EntityAccessPolicy, vwEntityAccessPolicies, and CRUD functions are
--      revoked from PUBLIC, cdp_UI, and cdp_Integration. Because PG generated
--      views use security_invoker = true and CRUD routines execute as invoker,
--      cdp_Developer retains base-table DML + vwEntityAccessPolicies SELECT +
--      CRUD EXECUTE (revoked from view write DML directly), matching
--      V202612070915__v6.3.x__Sensitive_Entity_Database_Role_Grants.pg.sql.
--   3. vwUserEffectivePrincipals is revoked from PUBLIC, cdp_UI, cdp_Developer,
--      and cdp_Integration (matching vwUserHeldAuthorizations; mj_rls_bypass and
--      service/owner role access only).
-- =============================================================================

-- 1. Lock down server-internal RLS substrate tables and generated base views
REVOKE ALL ON TABLE __mj."PrincipalGroupMember" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";
REVOKE ALL ON __mj."vwPrincipalGroupMembers" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";

REVOKE ALL ON TABLE __mj."RecordHierarchyClosure" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";
REVOKE ALL ON __mj."vwRecordHierarchyClosures" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";

REVOKE ALL ON TABLE __mj."RecordAccessGrant" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";
REVOKE ALL ON __mj."vwRecordAccessGrants" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";

-- 2. Lock down EntityAccessPolicy (Developer CRUD only; PUBLIC, cdp_UI, cdp_Integration denied)
REVOKE ALL ON TABLE __mj."EntityAccessPolicy" FROM PUBLIC, "cdp_UI", "cdp_Integration";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE __mj."EntityAccessPolicy" TO "cdp_Developer";

REVOKE ALL ON __mj."vwEntityAccessPolicies" FROM PUBLIC, "cdp_UI", "cdp_Integration";
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON __mj."vwEntityAccessPolicies" FROM "cdp_Developer";
GRANT SELECT ON __mj."vwEntityAccessPolicies" TO "cdp_Developer";

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj'
      AND p.proname IN (
        'spCreateEntityAccessPolicy',
        'spUpdateEntityAccessPolicy',
        'spDeleteEntityAccessPolicy'
      )
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, "cdp_UI", "cdp_Integration"', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "cdp_Developer"', r.sig);
  END LOOP;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = '__mj'
      AND p.proname = 'spDeleteEntityWithCoreDependencies'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, "cdp_UI"', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "cdp_Developer", "cdp_Integration"', r.sig);
  END LOOP;
END $$;

-- 3. Tighten vwUserEffectivePrincipals and re-assert mj_rls_bypass grants
REVOKE ALL ON __mj."vwUserEffectivePrincipals" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."PrincipalGroupMember" TO mj_rls_bypass;
    GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."RecordHierarchyClosure" TO mj_rls_bypass;
    GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."RecordAccessGrant" TO mj_rls_bypass;
    GRANT SELECT ON __mj."Entity" TO mj_rls_bypass;
    GRANT SELECT ON __mj."EntityAccessPolicy" TO mj_rls_bypass;
    GRANT SELECT ON __mj."vwUserEffectivePrincipals" TO mj_rls_bypass;
  END IF;
END $$;
