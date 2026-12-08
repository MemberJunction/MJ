-- =============================================================================
-- Record Access & Hierarchy RLS Framework — Slice 1: Core Schema Substrate
--
-- Establishes the __mj Cross-Entity Record Access & Hierarchy substrate:
--   1. __mj.PrincipalGroupMember (Unified Principal & Identity Bridge)
--   2. __mj.RecordHierarchyClosure (Materialized Cycle-Safe DAG/Tree Closure)
--   3. __mj.RecordAccessGrant (Inverted Cross-Entity Record ACL Projection)
--   4. __mj.EntityAccessPolicy (Declarative, Zero-Free-SQL Rule Table)
--   5. __mj.Entity.RecordAccessModel ('Catalog' | 'LegacyRowFilter' | 'RecordGrant')
--      and __mj.Entity.HasContainmentClosure (+ backfill existing ReadRLSFilterID
--      entities into 'LegacyRowFilter')
--   6. __mj.vwUserEffectivePrincipals (WITH SCHEMABINDING 8-branch helper view
--      excluding ANONYMOUS_USER_ID across all branches)
--   7. Trigger execution role grants ([mj_rls_trigger_exec])
--   8. spDeleteEntityWithCoreDependencies updated with all 7 Entity FKs
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. __mj.PrincipalGroupMember (Unified Principal & Identity Bridge)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[PrincipalGroupMember] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_PrincipalGroupMember_ID] DEFAULT (NEWSEQUENTIALID()),
    [PrincipalType]              NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalID]                UNIQUEIDENTIFIER NOT NULL,
    [PrincipalHierarchyEntityID] UNIQUEIDENTIFIER NULL,
    [PrincipalHierarchyScope]    NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [MemberType]                 NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [MemberID]                   UNIQUEIDENTIFIER NOT NULL,
    [TierLevel]                  TINYINT NOT NULL CONSTRAINT [DF_PrincipalGroupMember_TierLevel] DEFAULT (1),
    [SourceEntityID]             UNIQUEIDENTIFIER NULL,
    [SourceRecordKey]            NVARCHAR(250) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]                   BIT NOT NULL CONSTRAINT [DF_PrincipalGroupMember_IsActive] DEFAULT (1),
    [ExpiresAt]                  DATETIMEOFFSET(7) NULL,
    CONSTRAINT [PK_PrincipalGroupMember] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_PrincipalGroupMember_PrincipalHierarchyEntity] FOREIGN KEY ([PrincipalHierarchyEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_PrincipalGroupMember_SourceEntity] FOREIGN KEY ([SourceEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_PrincipalGroupMember_PrincipalType]
        CHECK ([PrincipalType] IN (N'Company', N'Organization', N'Person', N'Space', N'Committee', N'OrgSeat', N'Queue', N'Forum', N'Collection', N'Custom')), -- mj-standards-allow: status-value Canonical principal classification identifier used natively by SQL RLS predicates
    CONSTRAINT [CK_PrincipalGroupMember_PrincipalHierarchyScope]
        CHECK ([PrincipalHierarchyScope] IN (N'Default', N'Membership', N'Reporting', N'Containment')),
    CONSTRAINT [CK_PrincipalGroupMember_MemberType]
        CHECK ([MemberType] IN (N'User', N'Role')),
    CONSTRAINT [CK_PrincipalGroupMember_TierLevel]
        CHECK ([TierLevel] IN (0, 1, 2, 3))
);
GO

-- Primary read seek used by vwUserEffectivePrincipals (57-byte key width)
CREATE NONCLUSTERED INDEX [IDX_PrincipalGroupMember_Member_Active]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([MemberType], [MemberID], [IsActive])
    INCLUDE ([PrincipalType], [PrincipalID], [PrincipalHierarchyEntityID], [PrincipalHierarchyScope], [TierLevel], [ExpiresAt]);
GO

-- Subordinate Person lookup seek used by Branch 8
CREATE NONCLUSTERED INDEX [IDX_PrincipalGroupMember_Principal_Active]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([PrincipalType], [PrincipalID], [MemberType], [IsActive])
    INCLUDE ([MemberID], [ExpiresAt]);
GO

-- Provenance uniqueness & cleanup seeks (<= 688 bytes key width < 1,700B limit)
CREATE UNIQUE NONCLUSTERED INDEX [UX_PrincipalGroupMember_WithSource]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([SourceEntityID], [SourceRecordKey], [PrincipalType], [PrincipalID], [MemberType], [MemberID])
    WHERE [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_PrincipalGroupMember_Direct]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([PrincipalType], [PrincipalID], [MemberType], [MemberID])
    WHERE [SourceEntityID] IS NULL;
GO

CREATE NONCLUSTERED INDEX [IDX_PrincipalGroupMember_Source]
    ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([SourceEntityID], [SourceRecordKey])
    WHERE [SourceEntityID] IS NOT NULL;
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Server-internal bridge mapping runtime identity holders (User or Role) to organizational/group principal entities (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection) with optional hierarchy scope expansion and expiration.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Category of target principal represented by PrincipalID (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection, or Custom).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'PrincipalType';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UUID identifier of the granted principal container or person record.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'PrincipalID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'InheritanceScope in RecordHierarchyClosure used when expanding PrincipalHierarchyEntityID (Default, Membership, Reporting, or Containment).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'PrincipalHierarchyScope';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Type of direct runtime identity holder referenced by MemberID (User or Role).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'MemberType';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UUID of the MemberJunction User or Role holding this membership.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'MemberID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Least-privileged visibility tier reached through this membership (0=Private/Owner, 1=Internal/Team, 2=External/Shared, 3=Public).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'TierLevel';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Deterministic string key of the originating source record that projected this membership row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'SourceRecordKey';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether this principal membership is currently active and eligible for effective principal expansion.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional UTC timestamp after which this principal membership automatically stops granting access.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'PrincipalGroupMember',
    @level2type = N'COLUMN', @level2name = N'ExpiresAt';
GO

-- -----------------------------------------------------------------------------
-- 2. __mj.RecordHierarchyClosure (Materialized Cycle-Safe DAG/Tree Closure)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[RecordHierarchyClosure] (
    [ID]               UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_RecordHierarchyClosure_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]         UNIQUEIDENTIFIER NOT NULL,
    [AncestorUUID]     UNIQUEIDENTIFIER NULL,
    [DescendantUUID]   UNIQUEIDENTIFIER NULL,
    [AncestorKey]      NVARCHAR(350) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DescendantKey]    NVARCHAR(350) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Depth]            INT NOT NULL,
    [InheritanceScope] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RecordHierarchyClosure_InheritanceScope] DEFAULT (N'Default'),
    CONSTRAINT [PK_RecordHierarchyClosure] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_RecordHierarchyClosure_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_RecordHierarchyClosure_Depth]
        CHECK ([Depth] >= 0 AND [Depth] <= 32),
    CONSTRAINT [CK_RecordHierarchyClosure_InheritanceScope]
        CHECK ([InheritanceScope] IN (N'Default', N'Membership', N'Reporting', N'Containment'))
);
GO

-- Key width = 16 + 700 + 700 + 60 = 1,476 bytes (below SQL Server's 1,700-byte index key ceiling)
CREATE UNIQUE NONCLUSTERED INDEX [UQ_RecordHierarchyClosure_Edge]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [AncestorKey], [DescendantKey], [InheritanceScope]);
GO

-- Pure fixed-width 52-byte covering index for downward reach (Ancestor -> Descendants)
CREATE NONCLUSTERED INDEX [IDX_RecordHierarchyClosure_AncestorUUID]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [InheritanceScope], [AncestorUUID], [Depth])
    INCLUDE ([DescendantUUID], [DescendantKey])
    WHERE [AncestorUUID] IS NOT NULL;
GO

-- Pure fixed-width 52-byte covering index for upward containment / reparent deletes (Descendant -> Ancestors)
CREATE NONCLUSTERED INDEX [IDX_RecordHierarchyClosure_DescendantUUID]
    ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID], [InheritanceScope], [DescendantUUID], [Depth])
    INCLUDE ([AncestorUUID], [AncestorKey])
    WHERE [DescendantUUID] IS NOT NULL;
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Server-internal precomputed transitive closure edges (up to depth 32) for reporting chains, organizational containment, and membership hierarchies, eliminating recursive CTEs in RLS policies.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UUID primary key of the ancestor record when the entity uses a single-column UUID key; NULL for non-UUID keys.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure',
    @level2type = N'COLUMN', @level2name = N'AncestorUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UUID primary key of the descendant record when the entity uses a single-column UUID key; NULL for non-UUID keys.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure',
    @level2type = N'COLUMN', @level2name = N'DescendantUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the ancestor node.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure',
    @level2type = N'COLUMN', @level2name = N'AncestorKey';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the descendant node.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure',
    @level2type = N'COLUMN', @level2name = N'DescendantKey';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Edge distance between Ancestor and Descendant (0 for self-rows, 1..32 for strict ancestor edges).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure',
    @level2type = N'COLUMN', @level2name = N'Depth';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Semantic closure partition isolating Reporting, Membership, Containment, and Default trees on the same entity.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordHierarchyClosure',
    @level2type = N'COLUMN', @level2name = N'InheritanceScope';
GO

-- -----------------------------------------------------------------------------
-- 3. __mj.RecordAccessGrant (Inverted Cross-Entity Record ACL Projection)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[RecordAccessGrant] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_RecordAccessGrant_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]            UNIQUEIDENTIFIER NOT NULL,
    [RecordUUID]          UNIQUEIDENTIFIER NULL,
    [RecordKey]           NVARCHAR(350) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalType]       NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PrincipalID]         UNIQUEIDENTIFIER NULL,
    [CanRead]             BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanRead] DEFAULT (1),
    [CanUpdate]           BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanUpdate] DEFAULT (0),
    [CanDelete]           BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanDelete] DEFAULT (0),
    [CanShare]            BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_CanShare] DEFAULT (0),
    [MaxVisibilityTier]   TINYINT NOT NULL CONSTRAINT [DF_RecordAccessGrant_MaxVisibilityTier] DEFAULT (1),
    [InheritUpHierarchy]  BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_InheritUpHierarchy] DEFAULT (0),
    [PropagatesToLinked]  BIT NOT NULL CONSTRAINT [DF_RecordAccessGrant_PropagatesToLinked] DEFAULT (1),
    [SourceKind]          NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SourceEntityID]      UNIQUEIDENTIFIER NULL,
    [SourceRecordKey]     NVARCHAR(250) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ExpiresAt]           DATETIMEOFFSET(7) NULL,
    CONSTRAINT [PK_RecordAccessGrant] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_RecordAccessGrant_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_RecordAccessGrant_SourceEntity] FOREIGN KEY ([SourceEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [CK_RecordAccessGrant_PrincipalType]
        CHECK ([PrincipalType] IN (N'User', N'Role', N'Employee', N'Person', N'Company', N'Organization', N'Space', N'Committee', N'OrgSeat', N'Queue', N'Forum', N'Everyone', N'Public')), -- mj-standards-allow: status-value Canonical principal classification identifier used natively by SQL RLS predicates
    CONSTRAINT [CK_RecordAccessGrant_PublicPrincipal]
        CHECK (([PrincipalType] IN (N'Everyone', N'Public') AND [PrincipalID] IS NULL) OR ([PrincipalType] NOT IN (N'Everyone', N'Public') AND [PrincipalID] IS NOT NULL)),
    CONSTRAINT [CK_RecordAccessGrant_MaxVisibilityTier]
        CHECK ([MaxVisibilityTier] IN (0, 1, 2, 3)),
    CONSTRAINT [CK_RecordAccessGrant_SourceKind]
        CHECK ([SourceKind] IN (N'Owner', N'Team', N'Company', N'Organization', N'Visibility', N'ParentInherit', N'AccessControlRule', N'ResourcePermission', N'ArtifactPermission', N'CollectionPermission', N'SpaceItem', N'Delegate', N'Projector')) -- mj-standards-allow: status-value Canonical grant provenance classification used internally by SQL RLS triggers and reconciler
);
GO

-- 1. Primary Point / Polymorphic Attachment Seek (35-byte B-tree key)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_TargetUUID_Read]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordUUID], [CanRead], [MaxVisibilityTier], [PropagatesToLinked])
    INCLUDE ([PrincipalType], [PrincipalID], [InheritUpHierarchy], [CanUpdate], [CanDelete], [CanShare], [ExpiresAt])
    WHERE [RecordUUID] IS NOT NULL;
GO

-- 2. Composite / Non-UUID Primary Key Fallback Seek (719-byte key < 1,700B limit)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_TargetKey_Read]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordKey], [CanRead], [MaxVisibilityTier], [PropagatesToLinked])
    INCLUDE ([PrincipalType], [PrincipalID], [InheritUpHierarchy], [CanUpdate], [CanDelete], [CanShare], [ExpiresAt]);
GO

-- 3. Principal-First Feed / List Seek (133-byte key)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_Principal_Read]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([PrincipalType], [PrincipalID], [EntityID], [CanRead])
    INCLUDE ([RecordUUID], [RecordKey], [MaxVisibilityTier], [InheritUpHierarchy], [PropagatesToLinked], [CanUpdate], [ExpiresAt]);
GO

-- 4. Trigger & Uninstall Cleanup Seek (516-byte key)
CREATE NONCLUSTERED INDEX [IDX_RecordAccessGrant_Source]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([SourceEntityID], [SourceRecordKey])
    WHERE [SourceEntityID] IS NOT NULL;
GO

-- 5. Provenance Uniqueness (max key width = 16+700+100+16+60+16+500 = 1,408 bytes < 1,700B limit)
CREATE UNIQUE NONCLUSTERED INDEX [UX_RecordAccessGrant_Provenance_Principal]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordKey], [PrincipalType], [PrincipalID], [SourceKind], [SourceEntityID], [SourceRecordKey])
    WHERE [PrincipalID] IS NOT NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_RecordAccessGrant_Provenance_Broadcast]
    ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID], [RecordKey], [PrincipalType], [SourceKind], [SourceEntityID], [SourceRecordKey])
    WHERE [PrincipalID] IS NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL;
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Server-internal inverted cross-entity record access control list maintained by Core triggers, declarative EntityAccessPolicy triggers, and Tier-2 IRecordAccessProjector handlers for native database RLS seeks.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UUID primary key of the protected target record when single-column UUID; NULL for non-UUID or composite keys.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'RecordUUID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Canonical normalized target record identifier string (lowercase UUID or deterministic sha256 surrogate for keys over 350 chars).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'RecordKey';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Principal category receiving the grant (named User/Role/Employee/Company/Space/etc., Everyone broadcast, or Public broadcast).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'PrincipalType';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UUID identifier of the granted principal; NULL strictly for Everyone and Public broadcast grants.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'PrincipalID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether this grant permits reading the target record (and participating in linked attachment inheritance when PropagatesToLinked=1).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'CanRead';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether this grant permits updating the target record.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'CanUpdate';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether this grant permits deleting the target record.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'CanDelete';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether this grant permits sharing or delegating access on the target record.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'CanShare';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Least-privileged visibility band admitted by this grant (0=Private, 1=Internal/Team, 2=External/Shared, 3=Public).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'MaxVisibilityTier';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When 1, reporting-chain managers above a matching Employee/Person/User principal (ViaHierarchy=1) inherit this grant.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'InheritUpHierarchy';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When 1, polymorphic attached entities (Activities, Conversations, Comments, Files, Artifacts, Transcripts) inherit access from this grant.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'PropagatesToLinked';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Provenance category identifying which rule, join, or Core ACL table materialized this grant row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'SourceKind';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Deterministic string key of the source row that materialized this grant for incremental updates and cleanup.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'SourceRecordKey';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional UTC timestamp after which this grant expires automatically in SQL RLS predicates.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'RecordAccessGrant',
    @level2type = N'COLUMN', @level2name = N'ExpiresAt';
GO

-- -----------------------------------------------------------------------------
-- 4. __mj.EntityAccessPolicy (Declarative, Zero-Free-SQL Rule Table)
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] (
    [ID]                       UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_EntityAccessPolicy_ID] DEFAULT (NEWSEQUENTIALID()),
    [EntityID]                 UNIQUEIDENTIFIER NOT NULL,
    [Name]                     NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]              NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PolicyKind]               NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SourceEntityID]           UNIQUEIDENTIFIER NULL,
    [TargetRecordField]        NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_EntityAccessPolicy_TargetRecordField] DEFAULT (N'ID'),
    [PrincipalSourceType]      NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [PrincipalIDField]         NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [VisibilityField]          NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [VisibilityTierMapJSON]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DefaultMaxVisibilityTier] TINYINT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_DefaultTier] DEFAULT (1),
    [InheritUpHierarchy]       BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_InheritUp] DEFAULT (0),
    [PropagatesToLinked]       BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_Propagates] DEFAULT (1),
    [CanRead]                  BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanRead] DEFAULT (1),
    [CanUpdate]                BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanUpdate] DEFAULT (0),
    [CanDelete]                BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanDelete] DEFAULT (0),
    [CanShare]                 BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_CanShare] DEFAULT (0),
    [ParentEntityField]        NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ConditionRulesJSON]       NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]                 BIT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_IsActive] DEFAULT (1),
    [Sequence]                 INT NOT NULL CONSTRAINT [DF_EntityAccessPolicy_Sequence] DEFAULT (0),
    CONSTRAINT [PK_EntityAccessPolicy] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_EntityAccessPolicy_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_EntityAccessPolicy_SourceEntity] FOREIGN KEY ([SourceEntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [UQ_EntityAccessPolicy_Entity_Name] UNIQUE ([EntityID], [Name]),
    CONSTRAINT [CK_EntityAccessPolicy_PolicyKind]
        CHECK ([PolicyKind] IN (N'Owner', N'Company', N'Organization', N'TeamJoin', N'ParentInherit', N'CustomProjector')), -- mj-standards-allow: status-value Canonical policy projection kind used by CodeGen trigger compiler
    CONSTRAINT [CK_EntityAccessPolicy_PrincipalSourceType]
        CHECK ([PrincipalSourceType] IN (N'User', N'Role', N'Employee', N'Person', N'Company', N'Organization', N'Space', N'Committee', N'OrgSeat', N'Queue', N'Forum', N'Public')), -- mj-standards-allow: status-value Canonical principal classification identifier used by CodeGen trigger compiler
    CONSTRAINT [CK_EntityAccessPolicy_DefaultTier]
        CHECK ([DefaultMaxVisibilityTier] IN (0, 1, 2, 3)),
    CONSTRAINT [CK_EntityAccessPolicy_VisibilityTierMapJSON]
        CHECK ([VisibilityTierMapJSON] IS NULL OR ISJSON([VisibilityTierMapJSON]) = 1),
    CONSTRAINT [CK_EntityAccessPolicy_ConditionRulesJSON]
        CHECK ([ConditionRulesJSON] IS NULL OR ISJSON([ConditionRulesJSON]) = 1)
);
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Declarative metadata policies defining how each entity materializes grants into __mj.RecordAccessGrant via CodeGen-compiled dual-DB triggers or Tier-2 projectors without free-form SQL expressions.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Unique human-readable policy name within the target entity.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'Name';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional documentation describing the record-access policy semantics.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'Description';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Policy evaluation mechanism (Owner, Company, Organization, TeamJoin, ParentInherit, or CustomProjector).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'PolicyKind';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Physical non-virtual column on SourceEntityID holding the target Entity record key.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'TargetRecordField';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Principal category emitted into RecordAccessGrant.PrincipalType by this policy.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'PrincipalSourceType';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Physical non-virtual column on SourceEntityID supplying the granted PrincipalID.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'PrincipalIDField';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional physical non-virtual visibility column on SourceEntityID mapped through VisibilityTierMapJSON.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'VisibilityField';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Flat JSON dictionary mapping scalar VisibilityField string values to numeric tiers 0..3.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'VisibilityTierMapJSON';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Fallback numeric visibility tier (0..3) emitted when VisibilityField is absent or unmapped.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'DefaultMaxVisibilityTier';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether grants emitted by this policy propagate upward along reporting hierarchies.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'InheritUpHierarchy';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether grants emitted by this policy propagate to attached polymorphic Core/Common records.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'PropagatesToLinked';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Read flag emitted on materialized RecordAccessGrant rows.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'CanRead';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Update flag emitted on materialized RecordAccessGrant rows.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'CanUpdate';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Delete flag emitted on materialized RecordAccessGrant rows.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'CanDelete';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Share flag emitted on materialized RecordAccessGrant rows.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'CanShare';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional parent FK column on EntityID for cross-entity or containment ParentInherit policies.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'ParentEntityField';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Structured JSON array of IEntityAccessPolicyConditionRule predicates (Field, Op, Values) compiled into SQL triggers without arbitrary SQL strings.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'ConditionRulesJSON';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether this declarative access policy is active for trigger compilation and grant reconciliation.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Deterministic ordering sequence for compiling multiple policies on the same entity.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'EntityAccessPolicy',
    @level2type = N'COLUMN', @level2name = N'Sequence';
GO

-- -----------------------------------------------------------------------------
-- 5. __mj.Entity: RecordAccessModel & HasContainmentClosure
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[Entity]
    ADD [RecordAccessModel] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
            CONSTRAINT [DF_Entity_RecordAccessModel] DEFAULT (N'Catalog'),
        [HasContainmentClosure] BIT NOT NULL
            CONSTRAINT [DF_Entity_HasContainmentClosure] DEFAULT ((0)),
    CONSTRAINT [CK_Entity_RecordAccessModel]
        CHECK ([RecordAccessModel] IN (N'Catalog', N'LegacyRowFilter', N'RecordGrant')); -- mj-standards-allow: status-value 3-state record-access governance classification enforced by SQL RLS & CodeGen
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Three-state record access governance classification (Catalog=entity-level permissions only; LegacyRowFilter=uses ReadRLSFilterID without RecordAccessGrant; RecordGrant=governed via __mj.RecordAccessGrant).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'Entity',
    @level2type = N'COLUMN', @level2name = N'RecordAccessModel';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When 1, this entity maintains InheritanceScope=Containment edges in __mj.RecordHierarchyClosure for query-time ancestor inheritance.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'Entity',
    @level2type = N'COLUMN', @level2name = N'HasContainmentClosure';
GO

-- Preserve B2 fail-closed invariant at schema migration time: any entity with an active Allow
-- ReadRLSFilterID moves immediately from Catalog -> LegacyRowFilter.
UPDATE [${flyway:defaultSchema}].[Entity]
SET [RecordAccessModel] = N'LegacyRowFilter'
WHERE [RecordAccessModel] = N'Catalog'
  AND EXISTS (
      SELECT 1
      FROM [${flyway:defaultSchema}].[EntityPermission] AS ep
      WHERE ep.[EntityID] = [${flyway:defaultSchema}].[Entity].[ID]
        AND (ep.[Type] IS NULL OR ep.[Type] <> N'Deny')
        AND ep.[CanRead] = 1
        AND ep.[ReadRLSFilterID] IS NOT NULL
  );
GO

-- Preserve B2 fail-closed invariant across subsequent metadata syncs & Admin writes even when
-- CodeGen is not re-run (e.g., PostgreSQL deploy path = mj migrate + mj sync push only):
-- any active Allow CanRead permission with a ReadRLSFilterID promotes Catalog -> LegacyRowFilter.
CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgEntityPermission_EnforceRecordAccessModel]
ON [${flyway:defaultSchema}].[EntityPermission]
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    IF NOT (UPDATE([EntityID]) OR UPDATE([Type]) OR UPDATE([CanRead]) OR UPDATE([ReadRLSFilterID]))
        RETURN;

    UPDATE e
    SET e.[RecordAccessModel] = N'LegacyRowFilter'
    FROM [${flyway:defaultSchema}].[Entity] AS e
    WHERE e.[RecordAccessModel] = N'Catalog'
      AND EXISTS (
          SELECT 1
          FROM inserted AS i
          WHERE i.[EntityID] = e.[ID]
            AND (i.[Type] IS NULL OR i.[Type] <> N'Deny')
            AND i.[CanRead] = 1
            AND i.[ReadRLSFilterID] IS NOT NULL
      );
END
GO

-- -----------------------------------------------------------------------------
-- 6. __mj.vwUserEffectivePrincipals (WITH SCHEMABINDING 8-Branch Helper View)
-- -----------------------------------------------------------------------------
CREATE OR ALTER VIEW [${flyway:defaultSchema}].[vwUserEffectivePrincipals]
WITH SCHEMABINDING
AS
-- 1. Direct User Identity (Tier 0, Direct; excludes shared anonymous service principal)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    u.[ID]                          AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
WHERE u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

UNION ALL

-- 2. Direct Assigned Roles (Tier 1, Direct; excludes shared anonymous service principal)
SELECT
    ur.[UserID]                     AS [UserID],
    CAST(N'Role' AS NVARCHAR(50))   AS [PrincipalType],
    ur.[RoleID]                     AS [PrincipalID],
    CAST(1 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[UserRole] AS ur
WHERE ur.[UserID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

UNION ALL

-- 3. Employee + Reporting-Chain Subordinates (Fixed MJ: Employees EntityID = 'D5238F34-2837-EF11-86D4-6045BDEE16E6')
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'Employee' AS NVARCHAR(50)) AS [PrincipalType],
    rhc.[DescendantUUID]            AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(CASE WHEN rhc.[Depth] > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = u.[EmployeeID]
WHERE u.[EmployeeID] IS NOT NULL
  AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND rhc.[DescendantUUID] IS NOT NULL

UNION ALL

-- 4. Subordinate User Identities via Employee Reporting Chain (enables UserID-owned entities to inherit up org chart)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    subU.[ID]                       AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(1 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON rhc.[EntityID] = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = u.[EmployeeID]
   AND rhc.[Depth] > 0
INNER JOIN [${flyway:defaultSchema}].[User] AS subU
    ON subU.[EmployeeID] = rhc.[DescendantUUID]
WHERE u.[EmployeeID] IS NOT NULL
  AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND subU.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

UNION ALL

-- 5. Active Employee Company Boundary (Tier 1, Direct)
SELECT
    u.[ID]                          AS [UserID],
    CAST(N'Company' AS NVARCHAR(50)) AS [PrincipalType],
    e.[CompanyID]                   AS [PrincipalID],
    CAST(1 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(0 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[User] AS u
INNER JOIN [${flyway:defaultSchema}].[Employee] AS e
    ON e.[ID] = u.[EmployeeID]
WHERE u.[EmployeeID] IS NOT NULL
  AND u.[ID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND e.[Active] = 1
  AND e.[CompanyID] IS NOT NULL

UNION ALL

-- 6. Unified User Group / Org / Space / Committee / Person Memberships (+ optional 1-hop flat closure expansion)
SELECT
    pgm.[MemberID]                  AS [UserID],
    pgm.[PrincipalType]             AS [PrincipalType],
    COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) AS [PrincipalID],
    pgm.[TierLevel]                 AS [MaxVisibilityTier],
    CAST(CASE WHEN COALESCE(rhc.[Depth], 0) > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
LEFT JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON pgm.[PrincipalHierarchyEntityID] IS NOT NULL
   AND rhc.[EntityID] = pgm.[PrincipalHierarchyEntityID]
   AND rhc.[InheritanceScope] = COALESCE(pgm.[PrincipalHierarchyScope], N'Default')
   AND rhc.[AncestorUUID] = pgm.[PrincipalID]
WHERE pgm.[MemberType] = N'User'
  AND pgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND pgm.[IsActive] = 1
  AND (pgm.[ExpiresAt] IS NULL OR pgm.[ExpiresAt] > GETUTCDATE())

UNION ALL

-- 7. Role-Based Group / Org / Space / Queue Memberships (+ optional 1-hop flat closure expansion; excludes anonymous service principal)
SELECT
    ur.[UserID]                     AS [UserID],
    pgm.[PrincipalType]             AS [PrincipalType],
    COALESCE(rhc.[DescendantUUID], pgm.[PrincipalID]) AS [PrincipalID],
    pgm.[TierLevel]                 AS [MaxVisibilityTier],
    CAST(CASE WHEN COALESCE(rhc.[Depth], 0) > 0 THEN 1 ELSE 0 END AS BIT) AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[UserRole] AS ur
INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS pgm
    ON pgm.[MemberType] = N'Role'
   AND pgm.[MemberID] = ur.[RoleID]
   AND pgm.[IsActive] = 1
   AND (pgm.[ExpiresAt] IS NULL OR pgm.[ExpiresAt] > GETUTCDATE())
LEFT JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON pgm.[PrincipalHierarchyEntityID] IS NOT NULL
   AND rhc.[EntityID] = pgm.[PrincipalHierarchyEntityID]
   AND rhc.[InheritanceScope] = COALESCE(pgm.[PrincipalHierarchyScope], N'Default')
   AND rhc.[AncestorUUID] = pgm.[PrincipalID]
WHERE ur.[UserID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'

UNION ALL

-- 8. Subordinate User Identities via Person Reporting Chain (covers non-Employee Users linked via Person.SupervisorPersonID)
SELECT
    mgrPgm.[MemberID]               AS [UserID],
    CAST(N'User' AS NVARCHAR(50))   AS [PrincipalType],
    subPgm.[MemberID]               AS [PrincipalID],
    CAST(0 AS TINYINT)              AS [MaxVisibilityTier],
    CAST(1 AS BIT)                  AS [ViaHierarchy]
FROM [${flyway:defaultSchema}].[PrincipalGroupMember] AS mgrPgm
INNER JOIN [${flyway:defaultSchema}].[RecordHierarchyClosure] AS rhc
    ON mgrPgm.[PrincipalHierarchyEntityID] IS NOT NULL
   AND rhc.[EntityID] = mgrPgm.[PrincipalHierarchyEntityID]
   AND rhc.[InheritanceScope] = N'Reporting'
   AND rhc.[AncestorUUID] = mgrPgm.[PrincipalID]
   AND rhc.[Depth] > 0
INNER JOIN [${flyway:defaultSchema}].[PrincipalGroupMember] AS subPgm
    ON subPgm.[PrincipalType] = mgrPgm.[PrincipalType]
   AND subPgm.[PrincipalID] = rhc.[DescendantUUID]
   AND subPgm.[MemberType] = N'User'
   AND subPgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
   AND subPgm.[IsActive] = 1
   AND (subPgm.[ExpiresAt] IS NULL OR subPgm.[ExpiresAt] > GETUTCDATE())
WHERE mgrPgm.[PrincipalType] = N'Person'
  AND mgrPgm.[MemberType] = N'User'
  AND mgrPgm.[MemberID] <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'
  AND mgrPgm.[IsActive] = 1
  AND (mgrPgm.[ExpiresAt] IS NULL OR mgrPgm.[ExpiresAt] > GETUTCDATE());
GO

-- -----------------------------------------------------------------------------
-- 7. Trigger Execution Role Permissions ([mj_rls_trigger_exec])
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[PrincipalGroupMember] TO [mj_rls_trigger_exec];
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordHierarchyClosure] TO [mj_rls_trigger_exec];
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordAccessGrant] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Entity] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserEffectivePrincipals] TO [mj_rls_trigger_exec];
GO

-- -----------------------------------------------------------------------------
-- 8. spDeleteEntityWithCoreDependencies (Record Access FKs)
-- -----------------------------------------------------------------------------
CREATE OR ALTER PROC [${flyway:defaultSchema}].[spDeleteEntityWithCoreDependencies]
  @EntityID uniqueidentifier
AS
BEGIN
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Own the transaction only when the caller has none (CodeGen calls in autocommit; a migration
-- runner may already hold one, and its rollback then covers this proc too).
DECLARE @OwnsTransaction bit = 0;
IF @@TRANCOUNT = 0
BEGIN
    BEGIN TRANSACTION;
    SET @OwnsTransaction = 1;
END

BEGIN TRY

    -- ── Precondition: refuse to start if something not covered by the policy points at this entity ──
    -- @Handled is the policy's delete and null references. A reference marked block
    -- (Entity.ParentID), a core table added after this migration, or an FK from an app schema is
    -- reported here, before anything is deleted.
    DECLARE @blockers nvarchar(max) = N'', @probe nvarchar(max) = N'';

    DECLARE @Handled TABLE (Pair nvarchar(400) PRIMARY KEY);
    INSERT INTO @Handled (Pair) VALUES
      (N'AccessControlRule.EntityID'), (N'ActionExecutionLog.TargetEntityID'),
      (N'AIAgentContextItem.ItemEntityID'),
      (N'AIAgentExample.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposal.AppliedEntityID'),
      (N'AIAgentLearningCycleProposal.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposalSource.SourceEntityID'),
      (N'AIAgentNote.PrimaryScopeEntityID'),
      (N'AIAgentRun.PrimaryScopeEntityID'), (N'AIAgentSession.LinkedEntityID'),
      (N'ApplicationEntity.EntityID'), (N'ArchiveConfigurationEntity.EntityID'),
      (N'ArchiveRunDetail.EntityID'), (N'Artifact.DelegateEntityID'), (N'AuditLog.EntityID'),
      (N'CalendarEventLink.EntityID'),
      (N'ClusterAnalysis.EntityID'), (N'CompanyIntegrationEntityMap.EntityID'),
      (N'CompanyIntegrationRecordMap.EntityID'), (N'CompanyIntegrationRunDetail.EntityID'),
      (N'ContentSource.EntityID'), (N'Conversation.LinkedEntityID'), (N'ConversationDetail.SourceEntityID'), (N'DataContextItem.EntityID'),
      (N'DatasetItem.EntityID'), (N'DuplicateRun.EntityID'), (N'EntityAction.EntityID'),
      (N'EntityAction.ScopeEntityID'), (N'EntityAIAction.EntityID'), (N'EntityAIAction.OutputEntityID'),
      (N'EntityAlternateBaseView.EntityID'), (N'EntityCommunicationMessageType.EntityID'),
      (N'EntityDocument.EntityID'), (N'EntityField.EntityID'), (N'EntityField.RelatedEntityID'),
      (N'EntityFormContribution.EntityID'), (N'EntityFormContribution.RelatedEntityID'),
      (N'EntityAccessPolicy.EntityID'), (N'EntityAccessPolicy.SourceEntityID'),
      (N'EntityFormOverride.EntityID'), (N'EntityIndex.EntityID'), (N'EntityOrganicKey.EntityID'),
      (N'EntityOrganicKeyRelatedEntity.RelatedEntityID'), (N'EntityPermission.EntityID'),
      (N'EntityRecordDocument.EntityID'), (N'EntityRelationship.EntityID'),
      (N'EntityRelationship.RelatedEntityID'), (N'EntitySetting.EntityID'),
      (N'EntityUniqueKey.EntityID'), (N'FeatureValue.EntityID'), (N'FieldSuggestion.EvidenceEntityID'),
      (N'FileEntityRecordLink.EntityID'), (N'FormChromeRule.EntityID'),
      (N'FormChromeRule.RelatedEntityID'), (N'GeneratedCode.LinkedEntityID'),
      (N'GraphEdge.SourceEntityID'), (N'GraphEdge.TargetEntityID'), (N'GraphEdgeTypeEndpoint.EntityID'),
      (N'GraphLink.EntityID'),
      (N'IdentityClaim.EntityID'), (N'IntegrationURLFormat.EntityID'), (N'InteractionLink.EntityID'),
      (N'List.EntityID'), (N'MaterializedResult.GeneratedEntityID'),
      (N'MaterializedResult.SourceEntityID'), (N'MetadataOverride.EntityID'), (N'MLModelScoringBinding.TargetEntityID'),
      (N'MLScoringRun.ScopeEntityID'), (N'MLTrainingPipeline.TargetEntityID'),
      (N'NotetakerSession.HostEntityID'), (N'NotetakerSessionParticipant.ParticipantEntityID'), (N'NotetakerType.TargetEntityID'), (N'PrincipalGroupMember.PrincipalHierarchyEntityID'), (N'PrincipalGroupMember.SourceEntityID'), (N'ProcessRunDetail.EntityID'), (N'ProcessRun.EntityID'),
      (N'QueryEntity.EntityID'), (N'QueryField.SourceEntityID'),
      (N'RecommendationItem.DestinationEntityID'), (N'Recommendation.SourceEntityID'),
      (N'RecordAccessGrant.EntityID'), (N'RecordAccessGrant.SourceEntityID'),
      (N'RecordArtifact.EntityID'),
      (N'RecordHierarchyClosure.EntityID'),
      (N'RecordChange.EntityID'), (N'RecordCloneLogItem.EntityID'), (N'RecordCloneLog.RootEntityID'),
      (N'RecordGeoCode.EntityID'), (N'RecordLink.SourceEntityID'), (N'RecordLink.TargetEntityID'),
      (N'RecordMergeLog.EntityID'), (N'RecordProcess.EntityID'), (N'RecordProcessWatermark.EntityID'),
      (N'ResourceType.CategoryEntityID'), (N'ResourceType.EntityID'),
      (N'RubricEvaluation.ContextEntityID'), (N'RubricEvaluation.SubjectEntityID'),
      (N'ScopedNotificationConfig.PrimaryScopeEntityID'), (N'ScopedPromptConfig.PrimaryScopeEntityID'),
      (N'ScopedPromptPart.PrimaryScopeEntityID'), (N'SearchScopeEntity.EntityID'),
      (N'SignatureRequest.EntityID'), (N'SystemEvent.EntityID'), (N'TaggedItem.EntityID'),
      (N'TagScope.ScopeEntityID'), (N'TemplateParam.EntityID'), (N'TestRun.TargetLogEntityID'),
      (N'Transcript.HostEntityID'), (N'TranscriptSegment.SpeakerEntityID'),
      (N'UserApplicationEntity.EntityID'), (N'UserConnectedAccountBinding.TargetEntityID'), (N'UserFavorite.EntityID'), (N'User.LinkedEntityID'),
      (N'UserRecordLog.EntityID'), (N'UserViewCategory.EntityID'), (N'UserView.EntityID'),
      (N'VersionLabel.EntityID'), (N'VersionLabelItem.EntityID'), (N'WorkActivity.SourceEntityID'),
      (N'CommunicationEndpointPrincipal.EntityID'), (N'CommunicationLog.EntityID'),
      (N'CommunicationPrincipal.EntityID'), (N'CommunicationPrincipalPreference.EntityID'),
      (N'CommunicationSenderType.EntityID'), (N'CommunicationSuppression.EntityID');

    -- FOR XML PATH concatenation is deterministic (the += accumulator idiom is not). Only enabled
    -- NO_ACTION FKs can block the final DELETE; CASCADE / SET NULL / SET DEFAULT and disabled FKs
    -- are cleared or ignored by SQL Server itself.
    SELECT @probe = (
        SELECT DISTINCT
             N' UNION ALL SELECT ''' + REPLACE(SCHEMA_NAME(pt.schema_id) + '.' + pt.name + '.' + pc.name, '''', '''''')
           + N''' WHERE EXISTS (SELECT 1 FROM ' + QUOTENAME(SCHEMA_NAME(pt.schema_id)) + N'.' + QUOTENAME(pt.name)
           + N' WHERE ' + QUOTENAME(pc.name) + N' = @EntityID)'
        FROM sys.foreign_keys fk
        JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
             AND rt.name = 'Entity' AND SCHEMA_NAME(rt.schema_id) = '${flyway:defaultSchema}'
        JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
        JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        JOIN sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fkc.parent_column_id
        WHERE fk.delete_referential_action = 0
          AND fk.is_disabled = 0
          AND NOT (SCHEMA_NAME(pt.schema_id) = '${flyway:defaultSchema}'
                   AND pt.name + '.' + pc.name IN (SELECT Pair FROM @Handled))
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)');

    IF LEN(ISNULL(@probe, N'')) > 0
    BEGIN
        DECLARE @found TABLE (Ref nvarchar(400));
        SET @probe = N'SELECT Ref FROM (SELECT CAST(NULL AS nvarchar(400)) Ref WHERE 1=0' + @probe + N') q;';
        INSERT INTO @found (Ref) EXEC sp_executesql @probe, N'@EntityID uniqueidentifier', @EntityID = @EntityID;

        SELECT @blockers = STUFF((SELECT N', ' + Ref FROM @found ORDER BY Ref FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');

        IF @blockers IS NOT NULL AND @blockers <> N''
        BEGIN
            DECLARE @msg nvarchar(2048) = N'Cannot delete entity ' + CAST(@EntityID AS nvarchar(50))
                + N': rows still reference it through foreign keys this procedure does not clear ('
                + LEFT(@blockers, 1600) + N'). Clear them first. Nothing has been deleted.';
            THROW 50000, @msg, 1;
        END
    END

    -- ── Rows this proc deletes that other rows can reference: capture their IDs up front ──
    -- (Taken before any delete, so every child statement below sees the full parent set.)
    DECLARE @EntityFieldIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityFieldIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;

    DECLARE @EntityIndexIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityIndexIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewCategoryIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewCategoryIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    DECLARE @ListIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ListIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    DECLARE @EntityDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    DECLARE @EntityRecordDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityRecordDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityRecordDocument]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRun]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRunDetail]
        WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);

    DECLARE @EntityActionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityActionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAction]
        WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    DECLARE @AlternateBaseViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AlternateBaseViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;

    DECLARE @MessageTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MessageTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2: rows keyed to a record of this entity
    DECLARE @CommsPrincipalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPrincipalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    DECLARE @CommsPreferenceIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPreferenceIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;

    DECLARE @CommsSuppressionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    -- Only principal-only suppressions go with the entity. A suppression that also names an endpoint
    -- (a hard bounce or spam complaint recorded against a principal) keeps blocking that address.
    INSERT INTO @CommsSuppressionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationSuppression]
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;

    DECLARE @OrganicKeyIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @OrganicKeyIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationEntityMapIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationEntityMapIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @PipelineIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @PipelineIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;

    DECLARE @MLModelIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MLModelIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);

    DECLARE @ProcessRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProcessRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @RecommendationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecommendationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    DECLARE @RecordCloneLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordCloneLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;

    DECLARE @RecordMergeLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordMergeLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    DECLARE @RecordProcessIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordProcessIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;

    DECLARE @RubricEvaluationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RubricEvaluationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    DECLARE @ResourceTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ResourceTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    DECLARE @AgentNoteIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentNoteIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @AgentExampleIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentExampleIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @ScopedPromptPartIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ScopedPromptPartIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @GraphEdgeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @GraphEdgeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[GraphEdge]
        WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;

    DECLARE @ProposalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProposalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal]
        WHERE [PrimaryScopeEntityID] = @EntityID;

    -- RecordChange can be large, so its doomed set stays a subquery instead of a table variable.

    -- ── Record Access Framework: provenance grants, memberships, closures, and policies (DELETE SourceEntityID before NULL PrincipalHierarchyEntityID) ──
    DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant] WHERE [EntityID] = @EntityID OR [SourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[PrincipalGroupMember] WHERE [SourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAccessPolicy] WHERE [EntityID] = @EntityID OR [SourceEntityID] = @EntityID;

    -- ── Nullable references to this entity: cleared, the rows survive ──
    UPDATE [${flyway:defaultSchema}].[PrincipalGroupMember] SET [PrincipalHierarchyEntityID] = NULL WHERE [PrincipalHierarchyEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedEntityID] = NULL, [AppliedRecordID] = NULL WHERE [AppliedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentRun] SET [PrimaryScopeEntityID] = NULL WHERE [PrimaryScopeEntityID] = @EntityID;
    -- CK_AIAgentSession_LinkBinding / CK_Conversation_LinkBinding / CK_Artifact_DelegateBinding: both columns or neither
    UPDATE [${flyway:defaultSchema}].[AIAgentSession] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Artifact] SET [DelegateEntityID] = NULL, [DelegateRecordID] = NULL WHERE [DelegateEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AuditLog] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ClusterAnalysis] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_CommunicationLog_PrincipalPair: EntityID and RecordID are set together or not at all
    UPDATE [${flyway:defaultSchema}].[CommunicationLog] SET [EntityID] = NULL, [RecordID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSenderType] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_Conversation_LinkBinding / CK_Conversation_AnchorLinkBinding: clear LinkedRecordID and anchor columns with LinkedEntityID
    UPDATE [${flyway:defaultSchema}].[Conversation] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL, [AnchorType] = NULL, [AnchorKey] = NULL, [AnchorMetadata] = NULL WHERE [LinkedEntityID] = @EntityID;
    -- CK_ConversationDetail_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE [${flyway:defaultSchema}].[ConversationDetail] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- Other entities' fields that point AT this entity (#3561)
    UPDATE [${flyway:defaultSchema}].[EntityField] SET [RelatedEntityID] = NULL WHERE [RelatedEntityID] = @EntityID;
    -- CK_FieldSuggestion_EvidencePair: clear EvidenceRecordID and EvidencePassageRef with EvidenceEntityID
    UPDATE [${flyway:defaultSchema}].[FieldSuggestion] SET [EvidenceEntityID] = NULL, [EvidenceRecordID] = NULL, [EvidencePassageRef] = NULL WHERE [EvidenceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSession] SET [HostEntityID] = NULL, [HostRecordID] = NULL WHERE [HostEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSessionParticipant] SET [ParticipantEntityID] = NULL, [ParticipantRecordID] = NULL WHERE [ParticipantEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerType] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Transcript] SET [HostEntityID] = NULL, [HostRecordID] = NULL WHERE [HostEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TranscriptSegment] SET [SpeakerEntityID] = NULL, [SpeakerRecordID] = NULL WHERE [SpeakerEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[GeneratedCode] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[IdentityClaim] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [GeneratedEntityID] = NULL WHERE [GeneratedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MetadataOverride] SET [EntityID] = NULL, [Status] = N'Orphaned', [ValidationErrorMessage] = N'Target entity was retired.', [LastCoreChangeDetectedAt] = GETUTCDATE() WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    -- ResourceType references Entity twice; EntityID is a delete (below), CategoryEntityID is cleared (#4483)
    UPDATE [${flyway:defaultSchema}].[ResourceType] SET [CategoryEntityID] = NULL WHERE [CategoryEntityID] = @EntityID;
    -- CK_RubricEvaluation_ContextPair: both columns or neither
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [ContextEntityID] = NULL, [ContextRecordID] = NULL WHERE [ContextEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[SignatureRequest] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- SystemEvent has a physical FK but no entity, so generated metadata does not list it
    UPDATE [${flyway:defaultSchema}].[SystemEvent] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TemplateParam] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TestRun] SET [TargetLogEntityID] = NULL WHERE [TargetLogEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[User] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[VersionLabel] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_WorkActivity_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE [${flyway:defaultSchema}].[WorkActivity] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;

    -- ── Nullable references to rows deleted below: cleared first ──
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [ConsolidatedIntoNoteID] = NULL WHERE [ConsolidatedIntoNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AISkill] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [SupersedesProposalID] = NULL WHERE [SupersedesProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedNoteID] = NULL WHERE [AppliedNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedGraphEdgeID] = NULL WHERE [AppliedGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    UPDATE [${flyway:defaultSchema}].[ErrorLog] SET [CompanyIntegrationRunDetailID] = NULL WHERE [CompanyIntegrationRunDetailID] IN (SELECT ID FROM @IntegrationRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [EntityActionID] = NULL WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    UPDATE [${flyway:defaultSchema}].[EntityCommunicationMessageType] SET [CommunicationPrincipalID] = NULL WHERE [CommunicationPrincipalID] IN (SELECT ID FROM @CommsPrincipalIDs);
    UPDATE [${flyway:defaultSchema}].[EntityAlternateBaseView] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[QueryEntity] SET [AlternateBaseViewID] = NULL WHERE [AlternateBaseViewID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityDocumentID] = NULL WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[ContentItem] SET [EntityRecordDocumentID] = NULL WHERE [EntityRecordDocumentID] IN (SELECT ID FROM @EntityRecordDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[DuplicateRun] SET [SourceListID] = NULL WHERE [SourceListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeListID] = NULL WHERE [ScopeListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [ResultingModelID] = NULL WHERE [ResultingModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [ProcessRunDetailID] = NULL WHERE [ProcessRunDetailID] IN (SELECT ID FROM @ProcessRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[RecordChange] SET [RestoredFromID] = NULL
        WHERE [RestoredFromID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    UPDATE [${flyway:defaultSchema}].[DuplicateRunDetailMatch] SET [RecordMergeLogID] = NULL WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValueCache] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MagicLinkInvite] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[UserNotification] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [SupersedesEvaluationID] = NULL WHERE [SupersedesEvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    UPDATE [${flyway:defaultSchema}].[UserView] SET [CategoryID] = NULL WHERE [CategoryID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[UserViewCategory] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [ViewID] = NULL WHERE [ViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[EntityRelationship] SET [DisplayUserViewID] = NULL WHERE [DisplayUserViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[List] SET [SourceViewID] = NULL WHERE [SourceViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeViewID] = NULL WHERE [ScopeViewID] IN (SELECT ID FROM @UserViewIDs);

    -- ── Deletes, children before parents ──

    -- Entity fields and indexes: values, permissions, and index fields first; EntityField rows go last, just before Entity
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldValue] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldPermission] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndexField]
        WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs)
           OR [EntityIndexID] IN (SELECT ID FROM @EntityIndexIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityFieldID] = NULL WHERE [SourceEntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);

    -- Saved-view run history
    DELETE FROM [${flyway:defaultSchema}].[UserViewRunDetail] WHERE [UserViewRunID] IN (SELECT ID FROM @UserViewRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    -- Lists
    DELETE FROM [${flyway:defaultSchema}].[ListDetail] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListInvitation] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListShare] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    -- Duplicate detection (a run is tied to the entity directly or through its entity document)
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch] WHERE [DuplicateRunDetailID] IN (SELECT ID FROM @DuplicateRunDetailIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetail] WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRun] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    -- Entity documents
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentRun] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentSetting] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityRecordDocument] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    -- Entity actions (on this entity, or scoped to one of its records)
    DELETE FROM [${flyway:defaultSchema}].[EntityActionFilter] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionInvocation] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionParam] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityAction] WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    -- Communication message types
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationField] WHERE [EntityCommunicationMessageTypeID] IN (SELECT ID FROM @MessageTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2. Preferences and principal-only suppressions record a choice made by a
    -- record of this entity, so they go with it, and so do the consent audit rows that point at
    -- them (an audit row must reference exactly one of the two: CK_CommunicationConsentAuditLog_OneSubject).
    -- A suppression that also names an endpoint is kept, with its principal link cleared, so the
    -- address stays blocked; its consent audit rows are kept with it.
    -- trgCommunicationConsentAuditLog_AppendOnly refuses audit deletes unless this session key is set.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationConsentAuditLog]
        WHERE [CommunicationPrincipalPreferenceID] IN (SELECT ID FROM @CommsPreferenceIDs)
           OR [CommunicationSuppressionID] IN (SELECT ID FROM @CommsSuppressionIDs);
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSuppression] SET [EntityID] = NULL, [RecordID] = NULL
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NOT NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationSuppression] WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationEndpointPrincipal] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    -- Organic keys
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKeyRelatedEntity] WHERE [RelatedEntityID] = @EntityID OR [EntityOrganicKeyID] IN (SELECT ID FROM @OrganicKeyIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    -- Company integrations
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationFieldMap] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationSyncWatermark] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRecordMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    -- ML pipelines targeting this entity, their models, runs and scoring bindings
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [SignOffID] = NULL WHERE [SignOffID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs))));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [ReplacesModelID] = NULL WHERE [ReplacesModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs)));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [Source] = N'Model' AND [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [MLModelID] = NULL WHERE [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLOutputBinding] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLScoringRun] SET [MLModelScoringBindingID] = NULL WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLMonitoringResult] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLMonitoringResult] SET [ChallengerRunID] = NULL WHERE [ChallengerRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID;

    -- Record processes and feature values
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeaturePipelineVersion] WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcessWatermark] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    -- Recommendations
    DELETE FROM [${flyway:defaultSchema}].[RecommendationItem] WHERE [DestinationEntityID] = @EntityID OR [RecommendationID] IN (SELECT ID FROM @RecommendationIDs);
    DELETE FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    -- Record history: version labels, changes, clone and merge logs
    DELETE FROM [${flyway:defaultSchema}].[VersionLabelItem] WHERE [EntityID] = @EntityID
        OR [RecordChangeID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLogItem] WHERE [EntityID] = @EntityID OR [RecordCloneLogID] IN (SELECT ID FROM @RecordCloneLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeDeletionLog] WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    -- Rubric evaluations of this entity's records
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluationScore] WHERE [EvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    -- Resource types for this entity, with their links, permissions and workspace items
    DELETE FROM [${flyway:defaultSchema}].[ResourceLink] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourcePermission] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[WorkspaceItem] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    -- AI memory context items, proposal sources, note sources, and scoped learning proposals
    DELETE FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [ItemEntityID] = @EntityID
           OR [AgentNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [AgentExampleID] IN (SELECT ID FROM @AgentExampleIDs)
           OR [ScopedPromptPartID] IN (SELECT ID FROM @ScopedPromptPartIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceEntityID] = @EntityID
           OR [ProposalID] IN (SELECT ID FROM @ProposalIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNoteSource]
        WHERE [NoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentProposalBlindReview]
        WHERE [ProposalID] IN (SELECT ID FROM @ProposalIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Scope columns whose NULL means "global": delete rather than widen the scope
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedNotificationConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Datasets: bump the parent so cached datasets refresh, then drop the item
    UPDATE [${flyway:defaultSchema}].[Dataset] SET [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] IN (SELECT [DatasetID] FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID;

    -- Saved views, then their categories (UserView.CategoryID was cleared above)
    DELETE FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    -- Rows with no dependents of their own
    DELETE FROM [${flyway:defaultSchema}].[AccessControlRule] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveConfigurationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveRunDetail] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSession] SET [CalendarEventLinkID] = NULL WHERE [CalendarEventLinkID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAIAction] WHERE [EntityID] = @EntityID OR [OutputEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormContribution] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormOverride] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityPermission] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityUniqueKey] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FileEntityRecordLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FormChromeRule] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdge] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdgeTypeEndpoint] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[IntegrationURLFormat] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[InteractionLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[QueryEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordGeoCode] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordLink] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SearchScopeEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TaggedItem] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TagScope] WHERE [ScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserConnectedAccountBinding] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserFavorite] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserRecordLog] WHERE [EntityID] = @EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[Entity] WHERE [ID] = @EntityID;

    IF @OwnsTransaction = 1 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    -- Never leave the audit-erase key set on a pooled connection.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    IF @OwnsTransaction = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH
END
GO




























































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
--
-- Contains CodeGen output for Slice 1 Record Access & Hierarchy entities:
--   - MJ: Principal Group Members (Entity, EntityFields, EntityUniqueKeys,
--     EntityIndexes, EntityRelationships, additionalSchemaInfo, BaseView,
--     polymorphic FK indexes, permissions)
--   - MJ: Record Hierarchy Closures (same + polymorphic FK indexes)
--   - MJ: Record Access Grants (same + polymorphic FK indexes)
--   - MJ: Entity Access Policies (Entity, EntityFields, EntityFieldValues,
--     EntityUniqueKeys, EntityIndexes, EntityRelationships, BaseView, CRUD
--     sprocs, trgUpdateEntityAccessPolicy, permissions)
--   - MJ: Entities (new RecordAccessModel & HasContainmentClosure fields, FK
--     indexes, updated vwEntities permissions & CRUD sprocs)
-- Unrelated CodeGen output for pre-existing entities (AIConfiguration,
-- AIPromptRun, AIPrompt, Query, UserConnectedAccount, Conversation,
-- FieldSuggestion, ConversationDetail, UserConnectedAccountBinding,
-- WorkActivity) was excluded so this migration stays scoped strictly to
-- Slice 1 objects.
-- =============================================================================

/* SQL generated to create new entity MJ: Principal Group Members */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '8f49d8c0-d64c-4cb2-be59-c1644462284a',
         'MJ: Principal Group Members',
         'Principal Group Members',
         'Server-internal bridge mapping runtime identity holders (User or Role) to organizational/group principal entities (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection) with optional hierarchy scope expansion and expiration.',
         NULL,
         'PrincipalGroupMember',
         'vwPrincipalGroupMembers',
         '${flyway:defaultSchema}',
         1,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Principal Group Members to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '8f49d8c0-d64c-4cb2-be59-c1644462284a', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to create new entity MJ: Record Hierarchy Closures */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '305113bc-ea7d-4d31-b79c-45fe488fc1b0',
         'MJ: Record Hierarchy Closures',
         'Record Hierarchy Closures',
         'Server-internal precomputed transitive closure edges (up to depth 32) for reporting chains, organizational containment, and membership hierarchies, eliminating recursive CTEs in RLS policies.',
         NULL,
         'RecordHierarchyClosure',
         'vwRecordHierarchyClosures',
         '${flyway:defaultSchema}',
         1,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Record Hierarchy Closures to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '305113bc-ea7d-4d31-b79c-45fe488fc1b0', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to create new entity MJ: Record Access Grants */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '57a53229-9873-4bcc-af69-3a2d82cd387e',
         'MJ: Record Access Grants',
         'Record Access Grants',
         'Server-internal inverted cross-entity record access control list maintained by Core triggers, declarative EntityAccessPolicy triggers, and Tier-2 IRecordAccessProjector handlers for native database RLS seeks.',
         NULL,
         'RecordAccessGrant',
         'vwRecordAccessGrants',
         '${flyway:defaultSchema}',
         1,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         0,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Record Access Grants to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '57a53229-9873-4bcc-af69-3a2d82cd387e', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to create new entity MJ: Entity Access Policies */

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         'b160f5be-2338-48a7-afb5-391dd6d79dfa',
         'MJ: Entity Access Policies',
         'Entity Access Policies',
         'Declarative metadata policies defining how each entity materializes grants into ${flyway:defaultSchema}.RecordAccessGrant via CodeGen-compiled dual-DB triggers or Tier-2 projectors without free-form SQL expressions.',
         NULL,
         'EntityAccessPolicy',
         'vwEntityAccessPolicies',
         '${flyway:defaultSchema}',
         1,
         0,
         1,
         1,
         0,
         0,
         0,
         1,
         1,
         1,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Entity Access Policies to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'b160f5be-2338-48a7-afb5-391dd6d79dfa', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
ALTER TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
UPDATE [${flyway:defaultSchema}].[EntityAccessPolicy] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
ALTER TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
ALTER TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] ADD CONSTRAINT [DF___mj_EntityAccessPolicy___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
ALTER TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
UPDATE [${flyway:defaultSchema}].[EntityAccessPolicy] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
ALTER TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityAccessPolicy */
ALTER TABLE [${flyway:defaultSchema}].[EntityAccessPolicy] ADD CONSTRAINT [DF___mj_EntityAccessPolicy___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 63 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd1da1dc6-237b-41c7-8c95-f57159e1ea4a' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd1da1dc6-237b-41c7-8c95-f57159e1ea4a',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '05d6641b-6ebf-47ab-bfc5-07302e66ff77' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'EntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '05d6641b-6ebf-47ab-bfc5-07302e66ff77',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'EntityID',
            'Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6cf30727-6ef5-4a49-a98e-2ac96e3c4a07' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'Name')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6cf30727-6ef5-4a49-a98e-2ac96e3c4a07',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'Name',
            'Name',
            'Unique human-readable policy name within the target entity.',
            'nvarchar',
            400,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            1,
            1,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '486d9dfa-ad9e-4ff4-a543-6a55d86c3227' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'Description')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '486d9dfa-ad9e-4ff4-a543-6a55d86c3227',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'Description',
            'Description',
            'Optional documentation describing the record-access policy semantics.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9ddae8c5-a547-49cf-b01a-fbd906d51108' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'PolicyKind')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9ddae8c5-a547-49cf-b01a-fbd906d51108',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'PolicyKind',
            'Policy Kind',
            'Policy evaluation mechanism (Owner, Company, Organization, TeamJoin, ParentInherit, or CustomProjector).',
            'nvarchar',
            60,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '434ae412-5d0b-401d-bce2-de9d6a2f2778' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'SourceEntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '434ae412-5d0b-401d-bce2-de9d6a2f2778',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'SourceEntityID',
            'Source Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd93fe597-f9c7-4091-98dd-d395b6e82dad' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'TargetRecordField')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd93fe597-f9c7-4091-98dd-d395b6e82dad',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'TargetRecordField',
            'Target Record Field',
            'Physical non-virtual column on SourceEntityID holding the target Entity record key.',
            'nvarchar',
            256,
            0,
            0,
            0,
            'ID',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e78d5d44-1833-4dff-b4e2-9968f7690581' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'PrincipalSourceType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e78d5d44-1833-4dff-b4e2-9968f7690581',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'PrincipalSourceType',
            'Principal Source Type',
            'Principal category emitted into RecordAccessGrant.PrincipalType by this policy.',
            'nvarchar',
            60,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c55934ad-26fe-494c-8f91-9266e43588bd' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'PrincipalIDField')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c55934ad-26fe-494c-8f91-9266e43588bd',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'PrincipalIDField',
            'Principal ID Field',
            'Physical non-virtual column on SourceEntityID supplying the granted PrincipalID.',
            'nvarchar',
            256,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8116445c-9ad7-4cb3-a9af-b78529cf34ce' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'VisibilityField')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8116445c-9ad7-4cb3-a9af-b78529cf34ce',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'VisibilityField',
            'Visibility Field',
            'Optional physical non-virtual visibility column on SourceEntityID mapped through VisibilityTierMapJSON.',
            'nvarchar',
            256,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '383d5def-39ed-43d7-b6f4-559139e53128' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'VisibilityTierMapJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '383d5def-39ed-43d7-b6f4-559139e53128',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'VisibilityTierMapJSON',
            'Visibility Tier Map JSON',
            'Flat JSON dictionary mapping scalar VisibilityField string values to numeric tiers 0..3.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ce3a9fe0-a478-44dd-a9da-a07760d23fc6' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'DefaultMaxVisibilityTier')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ce3a9fe0-a478-44dd-a9da-a07760d23fc6',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'DefaultMaxVisibilityTier',
            'Default Max Visibility Tier',
            'Fallback numeric visibility tier (0..3) emitted when VisibilityField is absent or unmapped.',
            'tinyint',
            1,
            3,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6fc7ac9d-4e99-496c-99a6-5be3781d5ac1' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'InheritUpHierarchy')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6fc7ac9d-4e99-496c-99a6-5be3781d5ac1',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'InheritUpHierarchy',
            'Inherit Up Hierarchy',
            'Whether grants emitted by this policy propagate upward along reporting hierarchies.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c13caf83-1c1b-48f8-b429-fe6b73ccf875' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'PropagatesToLinked')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c13caf83-1c1b-48f8-b429-fe6b73ccf875',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'PropagatesToLinked',
            'Propagates To Linked',
            'Whether grants emitted by this policy propagate to attached polymorphic Core/Common records.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bb706d61-abbf-4fb3-b753-565143d4396b' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'CanRead')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'bb706d61-abbf-4fb3-b753-565143d4396b',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'CanRead',
            'Can Read',
            'Read flag emitted on materialized RecordAccessGrant rows.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '62e0624e-775d-45d7-96d8-3da3b867f12f' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'CanUpdate')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '62e0624e-775d-45d7-96d8-3da3b867f12f',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'CanUpdate',
            'Can Update',
            'Update flag emitted on materialized RecordAccessGrant rows.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '199aab1e-c98a-4fe7-8279-5c4aecb6639d' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'CanDelete')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '199aab1e-c98a-4fe7-8279-5c4aecb6639d',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'CanDelete',
            'Can Delete',
            'Delete flag emitted on materialized RecordAccessGrant rows.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f0304f62-e431-4636-8dd6-e246bd6c3bc2' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'CanShare')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f0304f62-e431-4636-8dd6-e246bd6c3bc2',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'CanShare',
            'Can Share',
            'Share flag emitted on materialized RecordAccessGrant rows.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b43afbef-33d3-489d-9671-ccfc8fa4fcb9' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'ParentEntityField')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b43afbef-33d3-489d-9671-ccfc8fa4fcb9',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'ParentEntityField',
            'Parent Entity Field',
            'Optional parent FK column on EntityID for cross-entity or containment ParentInherit policies.',
            'nvarchar',
            256,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a6b838ba-5167-45af-a7ae-f7a2f678f5f4' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'ConditionRulesJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a6b838ba-5167-45af-a7ae-f7a2f678f5f4',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'ConditionRulesJSON',
            'Condition Rules JSON',
            'Structured JSON array of IEntityAccessPolicyConditionRule predicates (Field, Op, Values) compiled into SQL triggers without arbitrary SQL strings.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9920de69-f389-4526-828c-8f8d05468365' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'IsActive')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9920de69-f389-4526-828c-8f8d05468365',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'IsActive',
            'Is Active',
            'Whether this declarative access policy is active for trigger compilation and grant reconciliation.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd4b6be77-e319-4345-a245-02c29d65a6a4' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'Sequence')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd4b6be77-e319-4345-a245-02c29d65a6a4',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'Sequence',
            'Sequence',
            'Deterministic ordering sequence for compiling multiple policies on the same entity.',
            'int',
            4,
            10,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9dbea746-5b92-4551-8cd5-3f1135dd49ad' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9dbea746-5b92-4551-8cd5-3f1135dd49ad',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '104b3b24-acf0-4256-972f-6534cb75562d' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '104b3b24-acf0-4256-972f-6534cb75562d',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6abbb8ca-a75b-49af-b431-23e3cb69c0b9' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6abbb8ca-a75b-49af-b431-23e3cb69c0b9',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f402022d-e1f2-4e56-b3e4-7b8c6a51affc' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'EntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f402022d-e1f2-4e56-b3e4-7b8c6a51affc',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'EntityID',
            'Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b8f103e-551a-4911-90a8-f2fd68329c03' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'RecordUUID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '1b8f103e-551a-4911-90a8-f2fd68329c03',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'RecordUUID',
            'Record UUID',
            'UUID primary key of the protected target record when single-column UUID; NULL for non-UUID or composite keys.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bca37479-129a-4b79-85fa-c2814a2f04d0' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'RecordKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'bca37479-129a-4b79-85fa-c2814a2f04d0',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'RecordKey',
            'Record Key',
            'Canonical normalized target record identifier string (lowercase UUID or deterministic sha256 surrogate for keys over 350 chars).',
            'nvarchar',
            700,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f8bb5cc3-b37d-43c6-a4d1-8eeffead599a' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'PrincipalType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f8bb5cc3-b37d-43c6-a4d1-8eeffead599a',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'PrincipalType',
            'Principal Type',
            'Principal category receiving the grant (named User/Role/Employee/Company/Space/etc., Everyone broadcast, or Public broadcast).',
            'nvarchar',
            100,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aeb532ec-07c2-4db1-ace2-f491228a004c' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'PrincipalID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'aeb532ec-07c2-4db1-ace2-f491228a004c',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'PrincipalID',
            'Principal ID',
            'UUID identifier of the granted principal; NULL strictly for Everyone and Public broadcast grants.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ab1eabed-4ea9-4e6b-b2f6-d3a7b51c9d91' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'CanRead')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ab1eabed-4ea9-4e6b-b2f6-d3a7b51c9d91',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'CanRead',
            'Can Read',
            'Whether this grant permits reading the target record (and participating in linked attachment inheritance when PropagatesToLinked=1).',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cb7003c7-4266-4c16-9d88-c2fc25e2922e' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'CanUpdate')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'cb7003c7-4266-4c16-9d88-c2fc25e2922e',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'CanUpdate',
            'Can Update',
            'Whether this grant permits updating the target record.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4a397428-2072-4337-a195-2642ddf6d63b' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'CanDelete')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '4a397428-2072-4337-a195-2642ddf6d63b',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'CanDelete',
            'Can Delete',
            'Whether this grant permits deleting the target record.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b17c0a51-6e57-4c5b-b306-13f697aa4049' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'CanShare')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b17c0a51-6e57-4c5b-b306-13f697aa4049',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'CanShare',
            'Can Share',
            'Whether this grant permits sharing or delegating access on the target record.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bf603d89-ef74-4679-96a2-cc7015197000' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'MaxVisibilityTier')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'bf603d89-ef74-4679-96a2-cc7015197000',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'MaxVisibilityTier',
            'Max Visibility Tier',
            'Least-privileged visibility band admitted by this grant (0=Private, 1=Internal/Team, 2=External/Shared, 3=Public).',
            'tinyint',
            1,
            3,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b0508a3c-08fe-4f6d-bec6-bbf2de2e5ce0' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'InheritUpHierarchy')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b0508a3c-08fe-4f6d-bec6-bbf2de2e5ce0',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'InheritUpHierarchy',
            'Inherit Up Hierarchy',
            'When 1, reporting-chain managers above a matching Employee/Person/User principal (ViaHierarchy=1) inherit this grant.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b79acab1-c84f-4ad7-9128-50d50595d787' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'PropagatesToLinked')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b79acab1-c84f-4ad7-9128-50d50595d787',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'PropagatesToLinked',
            'Propagates To Linked',
            'When 1, polymorphic attached entities (Activities, Conversations, Comments, Files, Artifacts, Transcripts) inherit access from this grant.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9b4adc70-6da1-4b92-b029-85e3dcffc72c' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'SourceKind')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9b4adc70-6da1-4b92-b029-85e3dcffc72c',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'SourceKind',
            'Source Kind',
            'Provenance category identifying which rule, join, or Core ACL table materialized this grant row.',
            'nvarchar',
            60,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '53919f6a-a23f-4ba0-9661-822f2ad09dd2' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'SourceEntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '53919f6a-a23f-4ba0-9661-822f2ad09dd2',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'SourceEntityID',
            'Source Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f3d286e3-d048-4deb-a4b1-ef6e49a6577a' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'SourceRecordKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f3d286e3-d048-4deb-a4b1-ef6e49a6577a',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'SourceRecordKey',
            'Source Record Key',
            'Deterministic string key of the source row that materialized this grant for incremental updates and cleanup.',
            'nvarchar',
            500,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '59e15033-eb40-465e-9dae-42eac48da211' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'ExpiresAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '59e15033-eb40-465e-9dae-42eac48da211',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'ExpiresAt',
            'Expires At',
            'Optional UTC timestamp after which this grant expires automatically in SQL RLS predicates.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c71e4b60-a601-470c-b0de-f87eb7350a51' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c71e4b60-a601-470c-b0de-f87eb7350a51',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '63de7795-a265-4fe6-96b4-ac2e5c6d1c47' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'EntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '63de7795-a265-4fe6-96b4-ac2e5c6d1c47',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'EntityID',
            'Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e65f3770-26c2-4e11-bbaf-902f4c6e31fd' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'AncestorUUID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e65f3770-26c2-4e11-bbaf-902f4c6e31fd',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'AncestorUUID',
            'Ancestor UUID',
            'UUID primary key of the ancestor record when the entity uses a single-column UUID key; NULL for non-UUID keys.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '86fc615c-2ced-4434-89da-21ec19e0bfe4' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'DescendantUUID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '86fc615c-2ced-4434-89da-21ec19e0bfe4',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'DescendantUUID',
            'Descendant UUID',
            'UUID primary key of the descendant record when the entity uses a single-column UUID key; NULL for non-UUID keys.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6f6a79ea-f26d-4678-b8a8-be66543bf662' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'AncestorKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6f6a79ea-f26d-4678-b8a8-be66543bf662',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'AncestorKey',
            'Ancestor Key',
            'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the ancestor node.',
            'nvarchar',
            700,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '72ccfa5a-0c80-44c1-8373-0b37d6a41400' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'DescendantKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '72ccfa5a-0c80-44c1-8373-0b37d6a41400',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'DescendantKey',
            'Descendant Key',
            'Canonical normalized key string (lowercase UUID or deterministic sha256 composite surrogate) identifying the descendant node.',
            'nvarchar',
            700,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9cb0c499-a21a-459b-b171-76377821de30' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'Depth')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9cb0c499-a21a-459b-b171-76377821de30',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'Depth',
            'Depth',
            'Edge distance between Ancestor and Descendant (0 for self-rows, 1..32 for strict ancestor edges).',
            'int',
            4,
            10,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22b04837-ebe1-4227-9ea7-4ab1c51db696' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'InheritanceScope')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '22b04837-ebe1-4227-9ea7-4ab1c51db696',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'InheritanceScope',
            'Inheritance Scope',
            'Semantic closure partition isolating Reporting, Membership, Containment, and Default trees on the same entity.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Default',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0ffdccfc-bbcd-4127-acea-1e2746557a12' OR (EntityID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'RecordAccessModel')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0ffdccfc-bbcd-4127-acea-1e2746557a12',
            'E0238F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'),
            'RecordAccessModel',
            'Record Access Model',
            'Three-state record access governance classification (Catalog=entity-level permissions only; LegacyRowFilter=uses ReadRLSFilterID without RecordAccessGrant; RecordGrant=governed via ${flyway:defaultSchema}.RecordAccessGrant).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Catalog',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7d23e121-a28f-4727-95ca-945d4de419c5' OR (EntityID = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'HasContainmentClosure')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '7d23e121-a28f-4727-95ca-945d4de419c5',
            'E0238F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Entities
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'),
            'HasContainmentClosure',
            'Has Containment Closure',
            'When 1, this entity maintains InheritanceScope=Containment edges in ${flyway:defaultSchema}.RecordHierarchyClosure for query-time ancestor inheritance.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ee1f792b-085f-4444-80b3-c8fed9ba6d0b' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ee1f792b-085f-4444-80b3-c8fed9ba6d0b',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5403d1e0-dbc1-4df7-8450-1b01c171b60e' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'PrincipalType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '5403d1e0-dbc1-4df7-8450-1b01c171b60e',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'PrincipalType',
            'Principal Type',
            'Category of target principal represented by PrincipalID (Company, Organization, Person, Space, Committee, OrgSeat, Queue, Forum, Collection, or Custom).',
            'nvarchar',
            100,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bf6c7072-7c9e-495e-8d26-8160e510bfce' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'PrincipalID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'bf6c7072-7c9e-495e-8d26-8160e510bfce',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'PrincipalID',
            'Principal ID',
            'UUID identifier of the granted principal container or person record.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cd7bc5be-4d7b-4af3-805a-ad66aea79953' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'PrincipalHierarchyEntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'cd7bc5be-4d7b-4af3-805a-ad66aea79953',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'PrincipalHierarchyEntityID',
            'Principal Hierarchy Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3af26370-6a39-447b-9e49-42231499e1b9' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'PrincipalHierarchyScope')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3af26370-6a39-447b-9e49-42231499e1b9',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'PrincipalHierarchyScope',
            'Principal Hierarchy Scope',
            'InheritanceScope in RecordHierarchyClosure used when expanding PrincipalHierarchyEntityID (Default, Membership, Reporting, or Containment).',
            'nvarchar',
            60,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2c865a17-7e5c-4a89-81f8-88f777af7c52' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'MemberType')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '2c865a17-7e5c-4a89-81f8-88f777af7c52',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'MemberType',
            'Member Type',
            'Type of direct runtime identity holder referenced by MemberID (User or Role).',
            'nvarchar',
            40,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6c643c0a-a76b-4543-873d-04cc0764fd55' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'MemberID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6c643c0a-a76b-4543-873d-04cc0764fd55',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'MemberID',
            'Member ID',
            'UUID of the MemberJunction User or Role holding this membership.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9ae40315-cc24-43e0-82cd-db06b3927e41' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'TierLevel')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '9ae40315-cc24-43e0-82cd-db06b3927e41',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'TierLevel',
            'Tier Level',
            'Least-privileged visibility tier reached through this membership (0=Private/Owner, 1=Internal/Team, 2=External/Shared, 3=Public).',
            'tinyint',
            1,
            3,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8c3b4c66-7c80-48c3-abe5-01902e1f28d4' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'SourceEntityID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8c3b4c66-7c80-48c3-abe5-01902e1f28d4',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'SourceEntityID',
            'Source Entity ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ddf2041f-ad9f-4e70-a036-93851d5f3cb5' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'SourceRecordKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'ddf2041f-ad9f-4e70-a036-93851d5f3cb5',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'SourceRecordKey',
            'Source Record Key',
            'Deterministic string key of the originating source record that projected this membership row.',
            'nvarchar',
            500,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '10f569b8-c10b-4f18-8a0c-11f7749521c1' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'IsActive')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '10f569b8-c10b-4f18-8a0c-11f7749521c1',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'IsActive',
            'Is Active',
            'Whether this principal membership is currently active and eligible for effective principal expansion.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '62c65f2c-0460-44fa-a351-5e3a30c34611' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'ExpiresAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '62c65f2c-0460-44fa-a351-5e3a30c34611',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'ExpiresAt',
            'Expires At',
            'Optional UTC timestamp after which this principal membership automatically stops granting access.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;


/* SQL text to sync entity unique keys (6 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('d4301a7f-230e-4cd3-af5f-715461d621d7', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'UQ_RecordHierarchyClosure_Edge', 'EntityID,AncestorKey,DescendantKey,InheritanceScope', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('b72e19c3-c32d-43ab-b238-53bb9f83d714', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'UX_RecordAccessGrant_Provenance_Broadcast', 'EntityID,RecordKey,PrincipalType,SourceKind,SourceEntityID,SourceRecordKey', '([PrincipalID] IS NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('2e91d27d-afe1-41b5-a6e9-371245d920bb', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'UX_RecordAccessGrant_Provenance_Principal', 'EntityID,RecordKey,PrincipalType,PrincipalID,SourceKind,SourceEntityID,SourceRecordKey', '([PrincipalID] IS NOT NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('75702854-86d6-42ea-9c7e-7604c6e7d71e', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'UX_PrincipalGroupMember_Direct', 'PrincipalType,PrincipalID,MemberType,MemberID', '([SourceEntityID] IS NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('d723ad7c-3c63-42a9-a5df-e30bf9d8addf', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'UX_PrincipalGroupMember_WithSource', 'SourceEntityID,SourceRecordKey,PrincipalType,PrincipalID,MemberType,MemberID', '([SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)');
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('261313ed-2cc1-44ba-a25c-d1c98a99af4f', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'UQ_EntityAccessPolicy_Entity_Name', 'EntityID,Name', NULL);

/* SQL text to sync entity indexes (19 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9bcce6d4-16b0-4995-8705-cc940b656fac', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_RecordHierarchyClosure_AncestorUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([AncestorUUID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8ca193b9-49ee-4779-896d-fe1a9c18468e', ei.[ID], '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '123817c2-d16a-417a-98b4-b3082c2bae74', ei.[ID], '22B04837-EBE1-4227-9EA7-4AB1C51DB696', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '98afc208-b246-4cee-ab6e-7a9ca990991f', ei.[ID], 'E65F3770-26C2-4E11-BBAF-902F4C6E31FD', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c1f8d152-0d3b-4f7d-ac31-b9344e0b94be', ei.[ID], '9CB0C499-A21A-459B-B171-76377821DE30', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b8eb3480-1dda-48b8-964e-0c7531a71da6', ei.[ID], '86FC615C-2CED-4434-89DA-21EC19E0BFE4', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '81074ce3-39f1-4737-a6c1-4eb6042c0fed', ei.[ID], '72CCFA5A-0C80-44C1-8373-0B37D6A41400', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '527b6b22-0c60-474d-9b1a-d7901277b2a3', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_RecordHierarchyClosure_DescendantUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([DescendantUUID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ae483c7f-c56c-4355-b6b6-90a418efb139', ei.[ID], '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '67e32b61-5fa4-4971-a82e-1973077d32fd', ei.[ID], '22B04837-EBE1-4227-9EA7-4AB1C51DB696', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2bad893b-1cef-41ce-aa81-cac8f2d17e71', ei.[ID], '86FC615C-2CED-4434-89DA-21EC19E0BFE4', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '13593045-c737-4037-9595-63bd9de78aa3', ei.[ID], '9CB0C499-A21A-459B-B171-76377821DE30', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fa7984a5-e9a7-49ab-a922-7b42a01cad42', ei.[ID], 'E65F3770-26C2-4E11-BBAF-902F4C6E31FD', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ca7bb585-3f5f-418f-bd62-42fda95e6c50', ei.[ID], '6F6A79EA-F26D-4678-B8A8-BE66543BF662', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8ba2767f-00e9-42b7-8fb3-0d321d499a44', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'PK_RecordHierarchyClosure', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'PK_RecordHierarchyClosure');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '378a1095-e1ec-4b00-8cba-03787612eb10', ei.[ID], 'C71E4B60-A601-470C-B0DE-F87EB7350A51', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'PK_RecordHierarchyClosure' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'aa77ead7-fd30-4b4a-836e-93944f4113c3', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'UQ_RecordHierarchyClosure_Edge', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'UQ_RecordHierarchyClosure_Edge');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f3ca20f6-2abf-4d5a-ab1d-a519233ed2d9', ei.[ID], '63DE7795-A265-4FE6-96B4-AC2E5C6D1C47', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'UQ_RecordHierarchyClosure_Edge' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7eb09b23-4358-4b22-9cf4-bb743c2f6975', ei.[ID], '6F6A79EA-F26D-4678-B8A8-BE66543BF662', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'UQ_RecordHierarchyClosure_Edge' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a22d9bde-c8b5-4363-95b9-e208ed5b1f42', ei.[ID], '72CCFA5A-0C80-44C1-8373-0B37D6A41400', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'UQ_RecordHierarchyClosure_Edge' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ec386e46-41a7-4e04-8bad-9f3fe41533c5', ei.[ID], '22B04837-EBE1-4227-9EA7-4AB1C51DB696', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'UQ_RecordHierarchyClosure_Edge' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd805a5da-83bf-4999-b648-6d6f832e26c9', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RecordAccessGrant_Principal_Read', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RecordAccessGrant_Principal_Read');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bd203b8d-d7f0-4fef-9f42-59c38f3b8e58', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '98789953-8a10-4cd7-b866-94e12db9b4e6', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e4e6b15b-1765-40aa-931a-bd438c099a1b', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7f6b5b6e-6257-4d55-962a-4f9bbc6fb4fc', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5c1b77d5-2a11-4a68-92a3-1328ba738ebd', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a410e0ba-2b84-4931-a865-e3ced8287bdc', ei.[ID], 'BCA37479-129A-4B79-85FA-C2814A2F04D0', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0cb3644f-3154-4e15-9c0d-dd7c18a3bdff', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5f0bdfb9-07ff-4b68-944e-ed2e8ff62cc7', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd9e4bb99-e96a-4493-bb89-08e807003e3e', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 9, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '01568b95-1591-456f-bc04-ac026fd9b8ea', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 10, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b051c81d-1f67-4da4-b270-40db15cd951f', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 11, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Principal_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'dd547003-e653-4650-84aa-0a654307f520', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RecordAccessGrant_Source', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([SourceEntityID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RecordAccessGrant_Source');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2d93f27b-3231-4164-8964-5b3e9c4ad2a0', ei.[ID], '53919F6A-A23F-4BA0-9661-822F2AD09DD2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '862a266a-21ed-454d-8e13-69a4fe9c1139', ei.[ID], 'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b0c99d6d-ba97-422a-83f2-f6bdd7dbb4b5', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RecordAccessGrant_TargetKey_Read', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'acd21679-1f2b-46da-9ebb-b516192effa3', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd3a86ec7-756b-46a3-b458-06d23f3c115e', ei.[ID], 'BCA37479-129A-4B79-85FA-C2814A2F04D0', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a345c99f-96ab-4093-bc44-3d12629a825a', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ae3d29f6-76fa-4167-97c3-56650ad51e53', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ec521245-80cd-408f-934d-6cb6076dcb01', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b003086b-ca1c-4238-a4a2-60ed351f7167', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2e0538b3-253d-41f0-98dd-7233afbcf8d5', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '974c619a-3f77-4aee-b3f6-edcacbc7fdd4', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '71b272ce-1b69-49dd-b31d-7ee2944f6c4f', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 9, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ccb48754-2335-4658-9302-ce6b1c0c07e6', ei.[ID], '4A397428-2072-4337-A195-2642DDF6D63B', NULL, 10, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a592ac97-bd81-43a6-aff1-98e70257019a', ei.[ID], 'B17C0A51-6E57-4C5B-B306-13F697AA4049', NULL, 11, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e9ade6ea-e5f8-4ac5-bc1f-7ce7ff9183af', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 12, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetKey_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 12);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '02baebb6-f9b7-4a31-adc8-67e86563a73c', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_RecordAccessGrant_TargetUUID_Read', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([RecordUUID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd8a2feaa-e753-44cb-aa5e-400175ae569f', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '26eb2e93-b9b6-45f8-93eb-f838dfb54a16', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '952967b7-3a5c-4eb9-a7ae-f14a150ff477', ei.[ID], 'AB1EABED-4EA9-4E6B-B2F6-D3A7B51C9D91', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4a04ae72-7f5f-4057-884e-34eaadffe244', ei.[ID], 'BF603D89-EF74-4679-96A2-CC7015197000', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1b58abdb-bad7-426d-8448-b7c9fcf4fb65', ei.[ID], 'B79ACAB1-C84F-4AD7-9128-50D50595D787', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7a206fe5-63ee-4643-b6e6-441369360eec', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1d1145fc-5bf3-42cf-a368-39cd4ca61cc9', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a28ab07b-1cb4-4205-86d4-275ba978aca3', ei.[ID], 'B0508A3C-08FE-4F6D-BEC6-BBF2DE2E5CE0', NULL, 8, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cab383b2-76c6-48ec-8a60-b9719b8a5a1d', ei.[ID], 'CB7003C7-4266-4C16-9D88-C2FC25E2922E', NULL, 9, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '15c08180-1c23-42ea-a1a9-99d5ed8e3546', ei.[ID], '4A397428-2072-4337-A195-2642DDF6D63B', NULL, 10, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 10);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a3b6e696-194c-49ac-85fb-04ccf6ab3a57', ei.[ID], 'B17C0A51-6E57-4C5B-B306-13F697AA4049', NULL, 11, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 11);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7a2168eb-df74-4c15-bb9f-5e478f4f57df', ei.[ID], '59E15033-EB40-465E-9DAE-42EAC48DA211', NULL, 12, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_RecordAccessGrant_TargetUUID_Read' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 12);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1dfc00fc-0b52-4d8b-a68e-d9d88623d92d', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'PK_RecordAccessGrant', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'PK_RecordAccessGrant');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3ed09e94-67d6-497e-9801-f439937d7363', ei.[ID], '6ABBB8CA-A75B-49AF-B431-23E3CB69C0B9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'PK_RecordAccessGrant' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2ee8c005-b88b-4aba-91e9-9a1804499f00', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'UX_RecordAccessGrant_Provenance_Broadcast', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([PrincipalID] IS NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '712e06f6-9d57-4a0c-8f78-efbf37f7fca0', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '30f4d572-c024-4a25-8daf-15005fcada26', ei.[ID], 'BCA37479-129A-4B79-85FA-C2814A2F04D0', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '567b8831-8541-4f20-8fb7-5ba86a36fcd9', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '849f989f-81cf-4b79-93f1-71b4e55d7427', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '105bbb15-ca21-44e8-babd-258d46bbea14', ei.[ID], '53919F6A-A23F-4BA0-9661-822F2AD09DD2', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '12941261-1bdc-45b5-9103-ca30a959e81e', ei.[ID], 'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Broadcast' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '7e5601ee-c8d4-4999-bb7e-00e07b40d3ce', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'UX_RecordAccessGrant_Provenance_Principal', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([PrincipalID] IS NOT NULL AND [SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'UX_RecordAccessGrant_Provenance_Principal');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '97dc207a-d78d-46ab-93a7-35066fc872a9', ei.[ID], 'F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e175b077-d01d-4159-b53b-10df3bbe950e', ei.[ID], 'BCA37479-129A-4B79-85FA-C2814A2F04D0', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a404a7aa-201d-4655-92fe-076fa79e3730', ei.[ID], 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'eb5bacd6-5a32-4288-bd33-30adc08260ee', ei.[ID], 'AEB532EC-07C2-4DB1-ACE2-F491228A004C', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '25d1a459-838c-4cdf-aca9-4069a2cf7a37', ei.[ID], '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dde220f0-f9c2-42fb-86cd-3b06698b2968', ei.[ID], '53919F6A-A23F-4BA0-9661-822F2AD09DD2', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c3e2158c-4cf4-4a8d-9bbd-d0ce547e8e9f', ei.[ID], 'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A', NULL, 7, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'UX_RecordAccessGrant_Provenance_Principal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ee1de757-500a-4241-ba64-8e68da22a32b', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'IDX_PrincipalGroupMember_Member_Active', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'IDX_PrincipalGroupMember_Member_Active');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5a78e1a4-59dd-4d46-8afe-7a8b0425b6eb', ei.[ID], '2C865A17-7E5C-4A89-81F8-88F777AF7C52', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dcc6d9a9-391d-4cd0-9322-e2a76a7f49b7', ei.[ID], '6C643C0A-A76B-4543-873D-04CC0764FD55', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '11245a0c-2d8b-4955-9f09-766ef8e432b3', ei.[ID], '10F569B8-C10B-4F18-8A0C-11F7749521C1', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '946a9290-a894-4a42-a888-0b75e5770290', ei.[ID], '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '24863e8f-0f71-452b-86aa-5f311d2e0245', ei.[ID], 'BF6C7072-7C9E-495E-8D26-8160E510BFCE', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b33a0b77-9f3b-442c-b2f6-fce3b66f9919', ei.[ID], 'CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a2520b5b-f68e-4f62-b1a3-d7b0dc949e77', ei.[ID], '3AF26370-6A39-447B-9E49-42231499E1B9', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6e2af21f-e57e-400e-8cd8-24b3ab2fb3a2', ei.[ID], '9AE40315-CC24-43E0-82CD-DB06B3927E41', NULL, 8, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 8);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '894fe8c8-f43d-4aaf-ad1e-060e1d4516e5', ei.[ID], '62C65F2C-0460-44FA-A351-5E3A30C34611', NULL, 9, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Member_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 9);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5d2e43b7-f427-49b9-ad07-8155c4617e52', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'IDX_PrincipalGroupMember_Principal_Active', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'IDX_PrincipalGroupMember_Principal_Active');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a65818c7-d62d-4e86-b18b-ad81e970b171', ei.[ID], '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Principal_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a2c45d2e-b6aa-4c02-9c15-a55fef1ab30c', ei.[ID], 'BF6C7072-7C9E-495E-8D26-8160E510BFCE', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Principal_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '969e641c-08cf-4032-925f-252016bcac3c', ei.[ID], '2C865A17-7E5C-4A89-81F8-88F777AF7C52', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Principal_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '98d461ba-4bb6-4d44-b90d-900e17e0d547', ei.[ID], '10F569B8-C10B-4F18-8A0C-11F7749521C1', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Principal_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8fbb8b24-b3e9-465f-aaa2-c072df6c24a7', ei.[ID], '6C643C0A-A76B-4543-873D-04CC0764FD55', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Principal_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1d0f1b7a-61b9-42e0-a6f6-29a6941886e0', ei.[ID], '62C65F2C-0460-44FA-A351-5E3A30C34611', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Principal_Active' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '945c57d7-dca2-4d39-b0b6-a0bfed358b79', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'IDX_PrincipalGroupMember_Source', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([SourceEntityID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'IDX_PrincipalGroupMember_Source');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bcef7c69-0ef1-49db-bc28-b530a448572c', ei.[ID], '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6a471f16-3dae-4659-abb7-874d7d30a436', ei.[ID], 'DDF2041F-AD9F-4E70-A036-93851D5F3CB5', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_PrincipalGroupMember_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '634fb181-ae71-423e-a666-d0c8d08f5584', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'PK_PrincipalGroupMember', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'PK_PrincipalGroupMember');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '85afbb9f-a813-4149-bf08-8cff3cfc4c39', ei.[ID], 'EE1F792B-085F-4444-80B3-C8FED9BA6D0B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'PK_PrincipalGroupMember' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '375538bd-757a-4529-b7d4-4e1ad0135e0d', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'UX_PrincipalGroupMember_Direct', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([SourceEntityID] IS NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'UX_PrincipalGroupMember_Direct');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '61f37f07-646e-49cf-874d-4f824b48be8c', ei.[ID], '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_Direct' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd97116f2-1307-40d4-8a6d-a58f02123f3d', ei.[ID], 'BF6C7072-7C9E-495E-8D26-8160E510BFCE', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_Direct' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '52e524ab-d862-4bbf-8337-fb825d89cae6', ei.[ID], '2C865A17-7E5C-4A89-81F8-88F777AF7C52', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_Direct' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '74d39367-5eb4-40ba-bcd1-6f7dce02f4bf', ei.[ID], '6C643C0A-A76B-4543-873D-04CC0764FD55', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_Direct' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f9920f5a-60cd-48d5-bf8a-fc20bf7a9f5c', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'UX_PrincipalGroupMember_WithSource', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([SourceEntityID] IS NOT NULL AND [SourceRecordKey] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'UX_PrincipalGroupMember_WithSource');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cdf96e0b-b572-44f5-a89c-f2bb8452164e', ei.[ID], '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_WithSource' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2955a783-dddd-4aa5-bf63-4ec623f17c34', ei.[ID], 'DDF2041F-AD9F-4E70-A036-93851D5F3CB5', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_WithSource' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '343702ee-28dd-4edf-aeb2-c231a680be1b', ei.[ID], '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_WithSource' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4e56e466-cb43-4112-b3c0-d1f92d96e775', ei.[ID], 'BF6C7072-7C9E-495E-8D26-8160E510BFCE', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_WithSource' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f1408413-26b2-4711-be31-18b9a558f12f', ei.[ID], '2C865A17-7E5C-4A89-81F8-88F777AF7C52', NULL, 5, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_WithSource' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0cc53b6c-91fc-4397-aa5b-c39867cd4a4d', ei.[ID], '6C643C0A-A76B-4543-873D-04CC0764FD55', NULL, 6, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'UX_PrincipalGroupMember_WithSource' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '4c405678-8dbb-4410-ae7c-9ca9e8cc7974', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'PK_EntityAccessPolicy', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND existing.[Name] = 'PK_EntityAccessPolicy');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'abeadd07-a045-4856-8d82-3879b302d287', ei.[ID], 'D1DA1DC6-237B-41C7-8C95-F57159E1EA4A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND ei.[Name] = 'PK_EntityAccessPolicy' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a18aaea8-8a36-4a27-a905-65775ab38e8a', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'UQ_EntityAccessPolicy_Entity_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND existing.[Name] = 'UQ_EntityAccessPolicy_Entity_Name');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a835d8d5-6e3a-473c-b0c0-debc4b85f5c1', ei.[ID], '05D6641B-6EBF-47AB-BFC5-07302E66FF77', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND ei.[Name] = 'UQ_EntityAccessPolicy_Entity_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9eae33ee-3faf-4b04-84d9-a2478869a6fb', ei.[ID], '6CF30727-6EF5-4A49-A98E-2AC96E3C4A07', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND ei.[Name] = 'UQ_EntityAccessPolicy_Entity_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);


/* SQL text to sync 10 entity field value row(s) for entity field ID 5403D1E0-DBC1-4DF7-8450-1B01C171B60E */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d0d912d0-9734-45a4-8c19-bfeacbdee90b', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 1, 'Collection', 'Collection', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fa39029d-6d8a-40d9-be17-f92d9e96a698', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 2, 'Committee', 'Committee', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e3fdc466-5be1-4581-8074-b01a0c7b6d96', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 3, 'Company', 'Company', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b55692d6-0d78-48d3-a89a-06bd9b1b5a91', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 4, 'Custom', 'Custom', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d0261c2c-fa2c-4f1a-a3dd-4ce7dc64ef42', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 5, 'Forum', 'Forum', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b8942ef9-6b85-4732-9e4a-aa4cc2551142', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 6, 'OrgSeat', 'OrgSeat', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('faff503e-b60f-4e84-af0e-e66b6e28085b', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 7, 'Organization', 'Organization', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('06d3f5c0-92b4-4f32-bdc4-d7c796c73619', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 8, 'Person', 'Person', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4c8db72f-0c14-434c-af81-dd49cadb2c7b', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 9, 'Queue', 'Queue', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('38808116-10bb-4b9e-bd0a-132bbb33c87b', '5403D1E0-DBC1-4DF7-8450-1B01C171B60E', 10, 'Space', 'Space', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 5403D1E0-DBC1-4DF7-8450-1B01C171B60E */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='5403D1E0-DBC1-4DF7-8450-1B01C171B60E';

/* SQL text to sync 4 entity field value row(s) for entity field ID 3AF26370-6A39-447B-9E49-42231499E1B9 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('895425ec-3718-4e6a-8069-4b2546643bb6', '3AF26370-6A39-447B-9E49-42231499E1B9', 1, 'Containment', 'Containment', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c9ec9f5e-e8de-4af0-8921-2d52375f3c6e', '3AF26370-6A39-447B-9E49-42231499E1B9', 2, 'Default', 'Default', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('06725bf5-5a97-4864-9e73-b6e4229fe5f3', '3AF26370-6A39-447B-9E49-42231499E1B9', 3, 'Membership', 'Membership', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eb5e71b2-821e-4db1-8c9e-5095335036c9', '3AF26370-6A39-447B-9E49-42231499E1B9', 4, 'Reporting', 'Reporting', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 3AF26370-6A39-447B-9E49-42231499E1B9 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='3AF26370-6A39-447B-9E49-42231499E1B9';

/* SQL text to sync 2 entity field value row(s) for entity field ID 2C865A17-7E5C-4A89-81F8-88F777AF7C52 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1c8e7b0b-644a-4caa-a803-97fc79901d82', '2C865A17-7E5C-4A89-81F8-88F777AF7C52', 1, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d6c32e25-29e7-40ee-b925-284569efd0d5', '2C865A17-7E5C-4A89-81F8-88F777AF7C52', 2, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 2C865A17-7E5C-4A89-81F8-88F777AF7C52 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='2C865A17-7E5C-4A89-81F8-88F777AF7C52';

/* SQL text to sync 4 entity field value row(s) for entity field ID 9AE40315-CC24-43E0-82CD-DB06B3927E41 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('27c15345-aedb-4d98-9347-32ddd8c74abd', '9AE40315-CC24-43E0-82CD-DB06B3927E41', 1, '0', '0', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('de7a3eea-7cba-46e0-afd8-3de8b1454066', '9AE40315-CC24-43E0-82CD-DB06B3927E41', 2, '1', '1', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d0345c7f-c5f8-454b-afa7-f9d37364822d', '9AE40315-CC24-43E0-82CD-DB06B3927E41', 3, '2', '2', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4bcedbad-618c-4e4a-8682-46f4e739c913', '9AE40315-CC24-43E0-82CD-DB06B3927E41', 4, '3', '3', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 9AE40315-CC24-43E0-82CD-DB06B3927E41 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='9AE40315-CC24-43E0-82CD-DB06B3927E41';

/* SQL text to sync 4 entity field value row(s) for entity field ID 22B04837-EBE1-4227-9EA7-4AB1C51DB696 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b4f248b3-3303-4e2a-ba03-e9162aa66e50', '22B04837-EBE1-4227-9EA7-4AB1C51DB696', 1, 'Containment', 'Containment', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('644bf8fb-4249-4d69-aeb9-ef52065e197f', '22B04837-EBE1-4227-9EA7-4AB1C51DB696', 2, 'Default', 'Default', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d4d3a828-5a71-4bfd-a415-b0c36e91ae78', '22B04837-EBE1-4227-9EA7-4AB1C51DB696', 3, 'Membership', 'Membership', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ff247472-1505-4642-8f86-138c4639f4d8', '22B04837-EBE1-4227-9EA7-4AB1C51DB696', 4, 'Reporting', 'Reporting', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 22B04837-EBE1-4227-9EA7-4AB1C51DB696 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='22B04837-EBE1-4227-9EA7-4AB1C51DB696';

/* SQL text to sync 13 entity field value row(s) for entity field ID F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8ade8acc-e994-4a91-bb8d-123332074f99', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 1, 'Committee', 'Committee', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8cd8a11d-286a-4790-aa7b-255b3fdf06d6', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 2, 'Company', 'Company', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bb74da56-b43a-4ac9-95f3-659a823342fe', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 3, 'Employee', 'Employee', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('673af202-df91-447f-b47e-8e8f2a6f1d27', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 4, 'Everyone', 'Everyone', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fec26702-3b94-4f1f-97f5-ac0f191107b3', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 5, 'Forum', 'Forum', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('49c813b8-a760-44ba-aaf9-56413ac93abe', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 6, 'OrgSeat', 'OrgSeat', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('93f48be0-dfa4-4988-9076-60fa429af41f', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 7, 'Organization', 'Organization', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0afa3224-1b51-4ebf-8a79-d65224309e48', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 8, 'Person', 'Person', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2a38eb57-1aab-4746-9c90-eb124a869f8f', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 9, 'Public', 'Public', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ddd265c3-2c49-4332-b364-29e377c5020d', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 10, 'Queue', 'Queue', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ffbf32ae-ac83-4b09-94d8-03018f89e109', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 11, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0df8bea8-9c8a-4405-b66b-343ba6a001e3', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 12, 'Space', 'Space', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('65cef0b1-894d-4ba3-8ad0-9a63650023fb', 'F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A', 13, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='F8BB5CC3-B37D-43C6-A4D1-8EEFFEAD599A';

/* SQL text to sync 4 entity field value row(s) for entity field ID BF603D89-EF74-4679-96A2-CC7015197000 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8fe31afe-a3db-439c-a8ac-113716a42760', 'BF603D89-EF74-4679-96A2-CC7015197000', 1, '0', '0', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('778bf731-660d-4372-b705-887c7b681a3d', 'BF603D89-EF74-4679-96A2-CC7015197000', 2, '1', '1', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7d3b99e1-56b4-4b5c-8b2e-d568c6d9b29d', 'BF603D89-EF74-4679-96A2-CC7015197000', 3, '2', '2', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0abfbacd-7061-4ccf-9c6b-b14abf86769a', 'BF603D89-EF74-4679-96A2-CC7015197000', 4, '3', '3', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID BF603D89-EF74-4679-96A2-CC7015197000 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='BF603D89-EF74-4679-96A2-CC7015197000';

/* SQL text to sync 13 entity field value row(s) for entity field ID 9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a8f3b246-094b-41dc-bbe4-e96a8da791ba', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 1, 'AccessControlRule', 'AccessControlRule', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('343531ee-069d-44ad-b251-151954c7141c', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 2, 'ArtifactPermission', 'ArtifactPermission', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5b11941f-1f96-4e50-8a06-3570131375fe', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 3, 'CollectionPermission', 'CollectionPermission', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('be086e79-d8de-423b-8908-532fff3eba0a', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 4, 'Company', 'Company', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('da26465d-945d-4352-afbf-7b780eecf0dd', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 5, 'Delegate', 'Delegate', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8f27b706-bd23-489f-9cad-4fe21c44d7f7', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 6, 'Organization', 'Organization', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bc7c46bf-2801-45af-884f-de7fc0fccd6c', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 7, 'Owner', 'Owner', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5f6743f9-9624-4c80-9cc4-4caba6c73ca4', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 8, 'ParentInherit', 'ParentInherit', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5f8637fb-1825-435f-a8cc-da971fb0560f', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 9, 'Projector', 'Projector', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4f70e31c-9455-40dc-a637-9bf23a8c41ec', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 10, 'ResourcePermission', 'ResourcePermission', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3bbe4c2c-52d6-4efb-a6b5-b3ffaf65f8cf', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 11, 'SpaceItem', 'SpaceItem', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cae57cfa-ea36-4be4-8256-507d4810a220', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 12, 'Team', 'Team', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('787350a4-b980-4485-b389-bf7ffc842c66', '9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C', 13, 'Visibility', 'Visibility', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='9B4ADC70-6DA1-4B92-B029-85E3DCFFC72C';

/* SQL text to sync 6 entity field value row(s) for entity field ID 9DDAE8C5-A547-49CF-B01A-FBD906D51108 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('84154f41-64fa-4fba-8759-3d0ff04f9e80', '9DDAE8C5-A547-49CF-B01A-FBD906D51108', 1, 'Company', 'Company', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0d7b4348-4301-48d8-bee9-319ced8a49ea', '9DDAE8C5-A547-49CF-B01A-FBD906D51108', 2, 'CustomProjector', 'CustomProjector', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d0240002-f770-4cc7-bd06-575697b94ef7', '9DDAE8C5-A547-49CF-B01A-FBD906D51108', 3, 'Organization', 'Organization', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3bc8e69d-8df6-4a4e-b99e-07c1c6ab6d4d', '9DDAE8C5-A547-49CF-B01A-FBD906D51108', 4, 'Owner', 'Owner', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('316728e0-ff05-4a86-90aa-b1f556040b9a', '9DDAE8C5-A547-49CF-B01A-FBD906D51108', 5, 'ParentInherit', 'ParentInherit', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('be9249a3-489b-4a8b-b4c0-1cf9a7a88465', '9DDAE8C5-A547-49CF-B01A-FBD906D51108', 6, 'TeamJoin', 'TeamJoin', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 9DDAE8C5-A547-49CF-B01A-FBD906D51108 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='9DDAE8C5-A547-49CF-B01A-FBD906D51108';

/* SQL text to sync 12 entity field value row(s) for entity field ID E78D5D44-1833-4DFF-B4E2-9968F7690581 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a9d559a3-7636-40db-aafe-426ae2635bfe', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 1, 'Committee', 'Committee', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f914bd1e-1f40-4759-b6f3-bc359453f1e2', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 2, 'Company', 'Company', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3c7a17ab-3212-4ef5-a44b-e5026bba8010', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 3, 'Employee', 'Employee', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5b7d8440-e11c-41ae-822a-379236eac5d1', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 4, 'Forum', 'Forum', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0409d8c9-43c0-4a95-9b15-4e302dceb818', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 5, 'OrgSeat', 'OrgSeat', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1f8c5c0a-97a8-4011-b824-0c8760d9d812', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 6, 'Organization', 'Organization', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8a7bfc8f-92e7-4ccf-b70c-604fe250b4c8', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 7, 'Person', 'Person', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2e23a9a6-4d93-4b18-b4a4-09c1d0b35288', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 8, 'Public', 'Public', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('49bf11d8-cde0-412f-bd67-6d84d06b8a41', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 9, 'Queue', 'Queue', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('87f7c963-88f5-45d6-a9c7-48ef3ef80d0a', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 10, 'Role', 'Role', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a06e9eb1-4663-49d8-a6e8-ed827886be45', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 11, 'Space', 'Space', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9be65951-140c-4143-860b-fc10b1ceb527', 'E78D5D44-1833-4DFF-B4E2-9968F7690581', 12, 'User', 'User', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID E78D5D44-1833-4DFF-B4E2-9968F7690581 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='E78D5D44-1833-4DFF-B4E2-9968F7690581';

/* SQL text to sync 4 entity field value row(s) for entity field ID CE3A9FE0-A478-44DD-A9DA-A07760D23FC6 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cce713e4-7971-4d5b-acbe-235df304726b', 'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6', 1, '0', '0', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('178e054c-ae3a-4575-a77e-eb5ff3a1fc72', 'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6', 2, '1', '1', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('444772e8-cc30-41aa-b876-e9151e3545c6', 'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6', 3, '2', '2', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('12ff2374-5c91-41af-b641-7e5f59f92dba', 'CE3A9FE0-A478-44DD-A9DA-A07760D23FC6', 4, '3', '3', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID CE3A9FE0-A478-44DD-A9DA-A07760D23FC6 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='CE3A9FE0-A478-44DD-A9DA-A07760D23FC6';

/* SQL text to sync 3 entity field value row(s) for entity field ID 0FFDCCFC-BBCD-4127-ACEA-1E2746557A12 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f68e7ff6-91f6-4d20-ad1c-f49946af5722', '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12', 1, 'Catalog', 'Catalog', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('86e2925a-ea5c-4758-8dab-9c1e4fc92920', '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12', 2, 'LegacyRowFilter', 'LegacyRowFilter', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e5216a7c-0bb3-4d71-9e85-46f8dd80419c', '0FFDCCFC-BBCD-4127-ACEA-1E2746557A12', 3, 'RecordGrant', 'RecordGrant', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 0FFDCCFC-BBCD-4127-ACEA-1E2746557A12 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='0FFDCCFC-BBCD-4127-ACEA-1E2746557A12';


/* Create Entity Relationship: MJ: Entities -> MJ: Entity Access Policies (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4ebfc36a-750d-41dc-a0c0-8d559686ee6d' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4ebfc36a-750d-41dc-a0c0-8d559686ee6d', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'EntityID', 'One To Many', 1, 1, 118, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Entities -> MJ: Entity Access Policies (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '30fe2fa5-4b77-47cf-9930-66d780add6a7' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('30fe2fa5-4b77-47cf-9930-66d780add6a7', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'SourceEntityID', 'One To Many', 1, 1, 119, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Record Access Grants (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f90fbdb1-5093-4c66-8b51-69f3d3548e74' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f90fbdb1-5093-4c66-8b51-69f3d3548e74', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'EntityID', 'One To Many', 1, 1, 120, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Entities -> MJ: Record Access Grants (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4a84a191-aced-4b1e-b2c7-2c1444090456' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4a84a191-aced-4b1e-b2c7-2c1444090456', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'SourceEntityID', 'One To Many', 1, 1, 121, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Entities -> MJ: Record Hierarchy Closures (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '9cffa9c6-ddf4-4d32-8d06-323e344e3e86' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('9cffa9c6-ddf4-4d32-8d06-323e344e3e86', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'EntityID', 'One To Many', 1, 1, 122, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Principal Group Members (One To Many via PrincipalHierarchyEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4f828093-b9b9-4525-9d20-d0c698944f30' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND [RelatedEntityJoinField] = 'PrincipalHierarchyEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4f828093-b9b9-4525-9d20-d0c698944f30', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'PrincipalHierarchyEntityID', 'One To Many', 1, 1, 123, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Entities -> MJ: Principal Group Members (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a1645beb-04cc-48ec-831f-23db291d3f9e' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a1645beb-04cc-48ec-831f-23db291d3f9e', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'SourceEntityID', 'One To Many', 1, 1, 124, GETUTCDATE(), GETUTCDATE())
   END;

/* Update attributes on "MJ: Principal Group Members" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [TrustServerCacheCompletely] = 0, [AllowDirectSQLInsert] = 1, [AllowDirectSQLUpdate] = 1, [AllowDirectSQLDelete] = 1
                              WHERE [ID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A';

/* Update attributes on "MJ: Record Hierarchy Closures" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [TrustServerCacheCompletely] = 0, [AllowDirectSQLInsert] = 1, [AllowDirectSQLUpdate] = 1, [AllowDirectSQLDelete] = 1
                              WHERE [ID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0';

/* Update attributes on "MJ: Record Access Grants" from additionalSchemaInfo */
UPDATE [${flyway:defaultSchema}].[Entity]
                              SET [__mj_UpdatedAt] = GETUTCDATE(), [TrustServerCacheCompletely] = 0, [AllowDirectSQLInsert] = 1, [AllowDirectSQLUpdate] = 1, [AllowDirectSQLDelete] = 1
                              WHERE [ID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E';


/* Refresh vwEntities before SQL objects and related-name mapping */
EXEC sp_refreshview '${flyway:defaultSchema}.vwEntities';

/* SQL text to update entity field related entity name field map for entity field ID 05D6641B-6EBF-47AB-BFC5-07302E66FF77 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='05D6641B-6EBF-47AB-BFC5-07302E66FF77', @RelatedEntityNameFieldMap='Entity';

/* SQL text to update entity field related entity name field map for entity field ID 434AE412-5D0B-401D-BCE2-DE9D6A2F2778 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='434AE412-5D0B-401D-BCE2-DE9D6A2F2778', @RelatedEntityNameFieldMap='SourceEntity';

/* SQL text to update entity field related entity name field map for entity field ID CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953', @RelatedEntityNameFieldMap='PrincipalHierarchyEntity';

/* SQL text to update entity field related entity name field map for entity field ID 8C3B4C66-7C80-48C3-ABE5-01902E1F28D4 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='8C3B4C66-7C80-48C3-ABE5-01902E1F28D4', @RelatedEntityNameFieldMap='SourceEntity';

/* SQL text to update entity field related entity name field map for entity field ID F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F402022D-E1F2-4E56-B3E4-7B8C6A51AFFC', @RelatedEntityNameFieldMap='Entity';

/* SQL text to update entity field related entity name field map for entity field ID 53919F6A-A23F-4BA0-9661-822F2AD09DD2 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='53919F6A-A23F-4BA0-9661-822F2AD09DD2', @RelatedEntityNameFieldMap='SourceEntity';

/* SQL text to update entity field related entity name field map for entity field ID 63DE7795-A265-4FE6-96B4-AC2E5C6D1C47 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='63DE7795-A265-4FE6-96B4-AC2E5C6D1C47', @RelatedEntityNameFieldMap='Entity';


/* SQL text to insert 7 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0e9f5ac6-11d3-495b-ace0-a48f728528b6' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'Entity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0e9f5ac6-11d3-495b-ace0-a48f728528b6',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'Entity',
            'Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b6be1e41-806c-4577-9ca7-df987b15b899' OR (EntityID = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND Name = 'SourceEntity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'b6be1e41-806c-4577-9ca7-df987b15b899',
            'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', -- Entity: MJ: Entity Access Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA'),
            'SourceEntity',
            'Source Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '52cfabb5-6b3b-495d-a5ff-9440d274e062' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'Entity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '52cfabb5-6b3b-495d-a5ff-9440d274e062',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'Entity',
            'Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c3f0c8d5-d7e1-461c-aa19-e566580eebc5' OR (EntityID = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND Name = 'SourceEntity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c3f0c8d5-d7e1-461c-aa19-e566580eebc5',
            '57A53229-9873-4BCC-AF69-3A2D82CD387E', -- Entity: MJ: Record Access Grants
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E'),
            'SourceEntity',
            'Source Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f7b00ca5-87b4-4fab-9e12-faaa8760f562' OR (EntityID = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND Name = 'Entity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f7b00ca5-87b4-4fab-9e12-faaa8760f562',
            '305113BC-EA7D-4D31-B79C-45FE488FC1B0', -- Entity: MJ: Record Hierarchy Closures
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0'),
            'Entity',
            'Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2e884eb5-d53d-4305-a6f7-90b4732e485e' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'PrincipalHierarchyEntity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '2e884eb5-d53d-4305-a6f7-90b4732e485e',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'PrincipalHierarchyEntity',
            'Principal Hierarchy Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '21d91ad9-077d-4c56-ab8a-09165c67747a' OR (EntityID = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND Name = 'SourceEntity')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '21d91ad9-077d-4c56-ab8a-09165c67747a',
            '8F49D8C0-D64C-4CB2-BE59-C1644462284A', -- Entity: MJ: Principal Group Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A'),
            'SourceEntity',
            'Source Entity',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

/* SQL text to sync entity indexes (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1a3b9c9f-5e0a-4af3-a5a0-39eb95a922a0', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6e9cdea1-8fe6-43d2-b612-2a46e841dae8', ei.[ID], '53919F6A-A23F-4BA0-9661-822F2AD09DD2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2deae38d-c4cd-4882-893a-8ee6333fbfaf', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dbf1caaf-a75f-4a3e-a62a-d61974b2220f', ei.[ID], 'CD7BC5BE-4D7B-4AF3-805A-AD66AEA79953', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '54da0fbc-f195-469b-8cab-27638c1f5e5d', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6b8dc7ec-002a-4a77-9b37-16261959ec41', ei.[ID], '8C3B4C66-7C80-48C3-ABE5-01902E1F28D4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c9236160-82c3-40f8-8894-e3bd59c33d6a', 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA', 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c0c2349f-e2e7-4f3f-b32d-5b4466882514', ei.[ID], '434AE412-5D0B-401D-BCE2-DE9D6A2F2778', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B160F5BE-2338-48A7-AFB5-391DD6D79DFA' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


/* SQL text to sync polymorphic FK entity indexes (8 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e1e57345-28d5-43b6-95b0-2fd90815776d', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '761e3021-ee01-4f88-b1ed-aa151ab678bf', ei.[ID], '6F6A79EA-F26D-4678-B8A8-BE66543BF662', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd6791ea6-7bb8-4266-9bbb-54eb784acd39', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1b10af67-14c7-4e50-b751-cbd7e06f5faf', ei.[ID], 'E65F3770-26C2-4E11-BBAF-902F4C6E31FD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '28125538-c481-4610-bc8d-c6ca32b68850', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '359b056c-7ba4-4420-864a-d5d6362701c9', ei.[ID], '72CCFA5A-0C80-44C1-8373-0B37D6A41400', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'febe1ca3-db74-49fd-a49a-1c9d6e115cfa', '305113BC-EA7D-4D31-B79C-45FE488FC1B0', 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1533927d-4156-4a78-9b1f-d3db4647a933', ei.[ID], '86FC615C-2CED-4434-89DA-21EC19E0BFE4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '305113BC-EA7D-4D31-B79C-45FE488FC1B0' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd788e36c-9c04-4500-a6fb-55cc22d60949', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1faddd49-630c-417c-b8b7-e8afad8c2e12', ei.[ID], 'BCA37479-129A-4B79-85FA-C2814A2F04D0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '114fbd29-78f2-4a4a-8326-036c270fc7c3', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e330126a-aea1-4612-a0e8-f3d5e1773f86', ei.[ID], '1B8F103E-551A-4911-90A8-F2FD68329C03', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '51eeb6de-7673-4415-a6bc-fc5e08c2402b', '57A53229-9873-4BCC-AF69-3A2D82CD387E', 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6c9df452-844a-465b-b272-81626609b96b', ei.[ID], 'F3D286E3-D048-4DEB-A4B1-EF6E49A6577A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '57A53229-9873-4BCC-AF69-3A2D82CD387E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a499a145-8e32-49f6-a230-8ec678ffb28f', '8F49D8C0-D64C-4CB2-BE59-C1644462284A', 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd9560718-5f27-4992-a4c3-601ce1c4dadf', ei.[ID], 'DDF2041F-AD9F-4E70-A036-93851D5F3CB5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '8F49D8C0-D64C-4CB2-BE59-C1644462284A' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* Index for Foreign Keys for Entity */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entities
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ParentID in table Entity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Entity_ParentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Entity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Entity]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ParentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Entity_ParentID ON [${flyway:defaultSchema}].[Entity] ([ParentID]);

-- Index for foreign key ExternalDataSourceID in table Entity
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Entity_ExternalDataSourceID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Entity]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Entity]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ExternalDataSourceID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Entity_ExternalDataSourceID ON [${flyway:defaultSchema}].[Entity] ([ExternalDataSourceID]);

/* Base View Permissions SQL for MJ: Entities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entities
-- Item: Permissions for vwEntities
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntities] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntities] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwEntities] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntities] TO [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spCreate SQL for MJ: Entities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entities
-- Item: spCreateEntity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Entity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntity]
    @ID uniqueidentifier = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @NameSuffix_Clear bit = 0,
    @NameSuffix nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @AutoUpdateDescription bit = NULL,
    @BaseView nvarchar(255),
    @BaseViewGenerated bit = NULL,
    @VirtualEntity bit = NULL,
    @TrackRecordChanges bit = NULL,
    @AuditRecordAccess bit = NULL,
    @AuditViewRuns bit = NULL,
    @IncludeInAPI bit = NULL,
    @AllowAllRowsAPI bit = NULL,
    @AllowUpdateAPI bit = NULL,
    @AllowCreateAPI bit = NULL,
    @AllowDeleteAPI bit = NULL,
    @CustomResolverAPI bit = NULL,
    @AllowUserSearchAPI bit = NULL,
    @FullTextSearchEnabled bit = NULL,
    @FullTextCatalog_Clear bit = 0,
    @FullTextCatalog nvarchar(255) = NULL,
    @FullTextCatalogGenerated bit = NULL,
    @FullTextIndex_Clear bit = 0,
    @FullTextIndex nvarchar(255) = NULL,
    @FullTextIndexGenerated bit = NULL,
    @FullTextSearchFunction_Clear bit = 0,
    @FullTextSearchFunction nvarchar(255) = NULL,
    @FullTextSearchFunctionGenerated bit = NULL,
    @UserViewMaxRows_Clear bit = 0,
    @UserViewMaxRows int = NULL,
    @spCreate_Clear bit = 0,
    @spCreate nvarchar(255) = NULL,
    @spUpdate_Clear bit = 0,
    @spUpdate nvarchar(255) = NULL,
    @spDelete_Clear bit = 0,
    @spDelete nvarchar(255) = NULL,
    @spCreateGenerated bit = NULL,
    @spUpdateGenerated bit = NULL,
    @spDeleteGenerated bit = NULL,
    @CascadeDeletes bit = NULL,
    @DeleteType nvarchar(10) = NULL,
    @AllowRecordMerge bit = NULL,
    @spMatch_Clear bit = 0,
    @spMatch nvarchar(255) = NULL,
    @RelationshipDefaultDisplayType nvarchar(20) = NULL,
    @UserFormGenerated bit = NULL,
    @EntityObjectSubclassName_Clear bit = 0,
    @EntityObjectSubclassName nvarchar(255) = NULL,
    @EntityObjectSubclassImport_Clear bit = 0,
    @EntityObjectSubclassImport nvarchar(255) = NULL,
    @PreferredCommunicationField_Clear bit = 0,
    @PreferredCommunicationField nvarchar(255) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(500) = NULL,
    @ScopeDefault_Clear bit = 0,
    @ScopeDefault nvarchar(100) = NULL,
    @RowsToPackWithSchema nvarchar(20) = NULL,
    @RowsToPackSampleMethod nvarchar(20) = NULL,
    @RowsToPackSampleCount int = NULL,
    @RowsToPackSampleOrder_Clear bit = 0,
    @RowsToPackSampleOrder nvarchar(MAX) = NULL,
    @AutoRowCountFrequency_Clear bit = 0,
    @AutoRowCountFrequency int = NULL,
    @RowCount_Clear bit = 0,
    @RowCount bigint = NULL,
    @RowCountRunAt_Clear bit = 0,
    @RowCountRunAt datetimeoffset = NULL,
    @Status nvarchar(25) = NULL,
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @AllowMultipleSubtypes bit = NULL,
    @AutoUpdateFullTextSearch bit = NULL,
    @AutoUpdateAllowUserSearchAPI bit = NULL,
    @TrustServerCacheCompletely bit = NULL,
    @SupportsGeoCoding bit = NULL,
    @AutoUpdateSupportsGeoCoding bit = NULL,
    @AllowCaching bit = NULL,
    @DetectExternalChanges bit = NULL,
    @ExternalDataSourceID_Clear bit = 0,
    @ExternalDataSourceID uniqueidentifier = NULL,
    @ExternalObjectName_Clear bit = 0,
    @ExternalObjectName nvarchar(255) = NULL,
    @GeneratedBaseViewName_Clear bit = 0,
    @GeneratedBaseViewName nvarchar(255) = NULL,
    @AllowDirectSQLInsert bit = NULL,
    @AllowDirectSQLUpdate bit = NULL,
    @AllowDirectSQLDelete bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @SubtypeSelector_Clear bit = 0,
    @SubtypeSelector nvarchar(MAX) = NULL,
    @EnableFieldLevelSecurity bit = NULL,
    @AutoUpdateDisplayName bit = NULL,
    @AllowMetadataOverrides bit = NULL,
    @RecordAccessModel nvarchar(20) = NULL,
    @HasContainmentClosure bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Entity]
            (
                [ID],
                [ParentID],
                [Name],
                [NameSuffix],
                [Description],
                [AutoUpdateDescription],
                [BaseView],
                [BaseViewGenerated],
                [VirtualEntity],
                [TrackRecordChanges],
                [AuditRecordAccess],
                [AuditViewRuns],
                [IncludeInAPI],
                [AllowAllRowsAPI],
                [AllowUpdateAPI],
                [AllowCreateAPI],
                [AllowDeleteAPI],
                [CustomResolverAPI],
                [AllowUserSearchAPI],
                [FullTextSearchEnabled],
                [FullTextCatalog],
                [FullTextCatalogGenerated],
                [FullTextIndex],
                [FullTextIndexGenerated],
                [FullTextSearchFunction],
                [FullTextSearchFunctionGenerated],
                [UserViewMaxRows],
                [spCreate],
                [spUpdate],
                [spDelete],
                [spCreateGenerated],
                [spUpdateGenerated],
                [spDeleteGenerated],
                [CascadeDeletes],
                [DeleteType],
                [AllowRecordMerge],
                [spMatch],
                [RelationshipDefaultDisplayType],
                [UserFormGenerated],
                [EntityObjectSubclassName],
                [EntityObjectSubclassImport],
                [PreferredCommunicationField],
                [Icon],
                [ScopeDefault],
                [RowsToPackWithSchema],
                [RowsToPackSampleMethod],
                [RowsToPackSampleCount],
                [RowsToPackSampleOrder],
                [AutoRowCountFrequency],
                [RowCount],
                [RowCountRunAt],
                [Status],
                [DisplayName],
                [AllowMultipleSubtypes],
                [AutoUpdateFullTextSearch],
                [AutoUpdateAllowUserSearchAPI],
                [TrustServerCacheCompletely],
                [SupportsGeoCoding],
                [AutoUpdateSupportsGeoCoding],
                [AllowCaching],
                [DetectExternalChanges],
                [ExternalDataSourceID],
                [ExternalObjectName],
                [GeneratedBaseViewName],
                [AllowDirectSQLInsert],
                [AllowDirectSQLUpdate],
                [AllowDirectSQLDelete],
                [Configuration],
                [SubtypeSelector],
                [EnableFieldLevelSecurity],
                [AutoUpdateDisplayName],
                [AllowMetadataOverrides],
                [RecordAccessModel],
                [HasContainmentClosure]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                @Name,
                CASE WHEN @NameSuffix_Clear = 1 THEN NULL ELSE ISNULL(@NameSuffix, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@AutoUpdateDescription, 1),
                @BaseView,
                ISNULL(@BaseViewGenerated, 1),
                ISNULL(@VirtualEntity, 0),
                ISNULL(@TrackRecordChanges, 1),
                ISNULL(@AuditRecordAccess, 1),
                ISNULL(@AuditViewRuns, 1),
                ISNULL(@IncludeInAPI, 0),
                ISNULL(@AllowAllRowsAPI, 0),
                ISNULL(@AllowUpdateAPI, 0),
                ISNULL(@AllowCreateAPI, 0),
                ISNULL(@AllowDeleteAPI, 0),
                ISNULL(@CustomResolverAPI, 0),
                ISNULL(@AllowUserSearchAPI, 0),
                ISNULL(@FullTextSearchEnabled, 0),
                CASE WHEN @FullTextCatalog_Clear = 1 THEN NULL ELSE ISNULL(@FullTextCatalog, NULL) END,
                ISNULL(@FullTextCatalogGenerated, 1),
                CASE WHEN @FullTextIndex_Clear = 1 THEN NULL ELSE ISNULL(@FullTextIndex, NULL) END,
                ISNULL(@FullTextIndexGenerated, 1),
                CASE WHEN @FullTextSearchFunction_Clear = 1 THEN NULL ELSE ISNULL(@FullTextSearchFunction, NULL) END,
                ISNULL(@FullTextSearchFunctionGenerated, 1),
                CASE WHEN @UserViewMaxRows_Clear = 1 THEN NULL ELSE ISNULL(@UserViewMaxRows, 1000) END,
                CASE WHEN @spCreate_Clear = 1 THEN NULL ELSE ISNULL(@spCreate, NULL) END,
                CASE WHEN @spUpdate_Clear = 1 THEN NULL ELSE ISNULL(@spUpdate, NULL) END,
                CASE WHEN @spDelete_Clear = 1 THEN NULL ELSE ISNULL(@spDelete, NULL) END,
                ISNULL(@spCreateGenerated, 1),
                ISNULL(@spUpdateGenerated, 1),
                ISNULL(@spDeleteGenerated, 1),
                ISNULL(@CascadeDeletes, 0),
                ISNULL(@DeleteType, 'Hard'),
                ISNULL(@AllowRecordMerge, 0),
                CASE WHEN @spMatch_Clear = 1 THEN NULL ELSE ISNULL(@spMatch, NULL) END,
                ISNULL(@RelationshipDefaultDisplayType, 'Search'),
                ISNULL(@UserFormGenerated, 1),
                CASE WHEN @EntityObjectSubclassName_Clear = 1 THEN NULL ELSE ISNULL(@EntityObjectSubclassName, NULL) END,
                CASE WHEN @EntityObjectSubclassImport_Clear = 1 THEN NULL ELSE ISNULL(@EntityObjectSubclassImport, NULL) END,
                CASE WHEN @PreferredCommunicationField_Clear = 1 THEN NULL ELSE ISNULL(@PreferredCommunicationField, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @ScopeDefault_Clear = 1 THEN NULL ELSE ISNULL(@ScopeDefault, NULL) END,
                ISNULL(@RowsToPackWithSchema, 'None'),
                ISNULL(@RowsToPackSampleMethod, 'random'),
                ISNULL(@RowsToPackSampleCount, 0),
                CASE WHEN @RowsToPackSampleOrder_Clear = 1 THEN NULL ELSE ISNULL(@RowsToPackSampleOrder, NULL) END,
                CASE WHEN @AutoRowCountFrequency_Clear = 1 THEN NULL ELSE ISNULL(@AutoRowCountFrequency, NULL) END,
                CASE WHEN @RowCount_Clear = 1 THEN NULL ELSE ISNULL(@RowCount, NULL) END,
                CASE WHEN @RowCountRunAt_Clear = 1 THEN NULL ELSE ISNULL(@RowCountRunAt, NULL) END,
                ISNULL(@Status, 'Active'),
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                ISNULL(@AllowMultipleSubtypes, 0),
                ISNULL(@AutoUpdateFullTextSearch, 1),
                ISNULL(@AutoUpdateAllowUserSearchAPI, 1),
                ISNULL(@TrustServerCacheCompletely, 1),
                ISNULL(@SupportsGeoCoding, 0),
                ISNULL(@AutoUpdateSupportsGeoCoding, 1),
                ISNULL(@AllowCaching, 0),
                ISNULL(@DetectExternalChanges, 0),
                CASE WHEN @ExternalDataSourceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalDataSourceID, NULL) END,
                CASE WHEN @ExternalObjectName_Clear = 1 THEN NULL ELSE ISNULL(@ExternalObjectName, NULL) END,
                CASE WHEN @GeneratedBaseViewName_Clear = 1 THEN NULL ELSE ISNULL(@GeneratedBaseViewName, NULL) END,
                ISNULL(@AllowDirectSQLInsert, 0),
                ISNULL(@AllowDirectSQLUpdate, 0),
                ISNULL(@AllowDirectSQLDelete, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @SubtypeSelector_Clear = 1 THEN NULL ELSE ISNULL(@SubtypeSelector, NULL) END,
                ISNULL(@EnableFieldLevelSecurity, 0),
                ISNULL(@AutoUpdateDisplayName, 1),
                ISNULL(@AllowMetadataOverrides, 0),
                ISNULL(@RecordAccessModel, 'Catalog'),
                ISNULL(@HasContainmentClosure, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Entity]
            (
                [ParentID],
                [Name],
                [NameSuffix],
                [Description],
                [AutoUpdateDescription],
                [BaseView],
                [BaseViewGenerated],
                [VirtualEntity],
                [TrackRecordChanges],
                [AuditRecordAccess],
                [AuditViewRuns],
                [IncludeInAPI],
                [AllowAllRowsAPI],
                [AllowUpdateAPI],
                [AllowCreateAPI],
                [AllowDeleteAPI],
                [CustomResolverAPI],
                [AllowUserSearchAPI],
                [FullTextSearchEnabled],
                [FullTextCatalog],
                [FullTextCatalogGenerated],
                [FullTextIndex],
                [FullTextIndexGenerated],
                [FullTextSearchFunction],
                [FullTextSearchFunctionGenerated],
                [UserViewMaxRows],
                [spCreate],
                [spUpdate],
                [spDelete],
                [spCreateGenerated],
                [spUpdateGenerated],
                [spDeleteGenerated],
                [CascadeDeletes],
                [DeleteType],
                [AllowRecordMerge],
                [spMatch],
                [RelationshipDefaultDisplayType],
                [UserFormGenerated],
                [EntityObjectSubclassName],
                [EntityObjectSubclassImport],
                [PreferredCommunicationField],
                [Icon],
                [ScopeDefault],
                [RowsToPackWithSchema],
                [RowsToPackSampleMethod],
                [RowsToPackSampleCount],
                [RowsToPackSampleOrder],
                [AutoRowCountFrequency],
                [RowCount],
                [RowCountRunAt],
                [Status],
                [DisplayName],
                [AllowMultipleSubtypes],
                [AutoUpdateFullTextSearch],
                [AutoUpdateAllowUserSearchAPI],
                [TrustServerCacheCompletely],
                [SupportsGeoCoding],
                [AutoUpdateSupportsGeoCoding],
                [AllowCaching],
                [DetectExternalChanges],
                [ExternalDataSourceID],
                [ExternalObjectName],
                [GeneratedBaseViewName],
                [AllowDirectSQLInsert],
                [AllowDirectSQLUpdate],
                [AllowDirectSQLDelete],
                [Configuration],
                [SubtypeSelector],
                [EnableFieldLevelSecurity],
                [AutoUpdateDisplayName],
                [AllowMetadataOverrides],
                [RecordAccessModel],
                [HasContainmentClosure]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                @Name,
                CASE WHEN @NameSuffix_Clear = 1 THEN NULL ELSE ISNULL(@NameSuffix, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@AutoUpdateDescription, 1),
                @BaseView,
                ISNULL(@BaseViewGenerated, 1),
                ISNULL(@VirtualEntity, 0),
                ISNULL(@TrackRecordChanges, 1),
                ISNULL(@AuditRecordAccess, 1),
                ISNULL(@AuditViewRuns, 1),
                ISNULL(@IncludeInAPI, 0),
                ISNULL(@AllowAllRowsAPI, 0),
                ISNULL(@AllowUpdateAPI, 0),
                ISNULL(@AllowCreateAPI, 0),
                ISNULL(@AllowDeleteAPI, 0),
                ISNULL(@CustomResolverAPI, 0),
                ISNULL(@AllowUserSearchAPI, 0),
                ISNULL(@FullTextSearchEnabled, 0),
                CASE WHEN @FullTextCatalog_Clear = 1 THEN NULL ELSE ISNULL(@FullTextCatalog, NULL) END,
                ISNULL(@FullTextCatalogGenerated, 1),
                CASE WHEN @FullTextIndex_Clear = 1 THEN NULL ELSE ISNULL(@FullTextIndex, NULL) END,
                ISNULL(@FullTextIndexGenerated, 1),
                CASE WHEN @FullTextSearchFunction_Clear = 1 THEN NULL ELSE ISNULL(@FullTextSearchFunction, NULL) END,
                ISNULL(@FullTextSearchFunctionGenerated, 1),
                CASE WHEN @UserViewMaxRows_Clear = 1 THEN NULL ELSE ISNULL(@UserViewMaxRows, 1000) END,
                CASE WHEN @spCreate_Clear = 1 THEN NULL ELSE ISNULL(@spCreate, NULL) END,
                CASE WHEN @spUpdate_Clear = 1 THEN NULL ELSE ISNULL(@spUpdate, NULL) END,
                CASE WHEN @spDelete_Clear = 1 THEN NULL ELSE ISNULL(@spDelete, NULL) END,
                ISNULL(@spCreateGenerated, 1),
                ISNULL(@spUpdateGenerated, 1),
                ISNULL(@spDeleteGenerated, 1),
                ISNULL(@CascadeDeletes, 0),
                ISNULL(@DeleteType, 'Hard'),
                ISNULL(@AllowRecordMerge, 0),
                CASE WHEN @spMatch_Clear = 1 THEN NULL ELSE ISNULL(@spMatch, NULL) END,
                ISNULL(@RelationshipDefaultDisplayType, 'Search'),
                ISNULL(@UserFormGenerated, 1),
                CASE WHEN @EntityObjectSubclassName_Clear = 1 THEN NULL ELSE ISNULL(@EntityObjectSubclassName, NULL) END,
                CASE WHEN @EntityObjectSubclassImport_Clear = 1 THEN NULL ELSE ISNULL(@EntityObjectSubclassImport, NULL) END,
                CASE WHEN @PreferredCommunicationField_Clear = 1 THEN NULL ELSE ISNULL(@PreferredCommunicationField, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @ScopeDefault_Clear = 1 THEN NULL ELSE ISNULL(@ScopeDefault, NULL) END,
                ISNULL(@RowsToPackWithSchema, 'None'),
                ISNULL(@RowsToPackSampleMethod, 'random'),
                ISNULL(@RowsToPackSampleCount, 0),
                CASE WHEN @RowsToPackSampleOrder_Clear = 1 THEN NULL ELSE ISNULL(@RowsToPackSampleOrder, NULL) END,
                CASE WHEN @AutoRowCountFrequency_Clear = 1 THEN NULL ELSE ISNULL(@AutoRowCountFrequency, NULL) END,
                CASE WHEN @RowCount_Clear = 1 THEN NULL ELSE ISNULL(@RowCount, NULL) END,
                CASE WHEN @RowCountRunAt_Clear = 1 THEN NULL ELSE ISNULL(@RowCountRunAt, NULL) END,
                ISNULL(@Status, 'Active'),
                CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, NULL) END,
                ISNULL(@AllowMultipleSubtypes, 0),
                ISNULL(@AutoUpdateFullTextSearch, 1),
                ISNULL(@AutoUpdateAllowUserSearchAPI, 1),
                ISNULL(@TrustServerCacheCompletely, 1),
                ISNULL(@SupportsGeoCoding, 0),
                ISNULL(@AutoUpdateSupportsGeoCoding, 1),
                ISNULL(@AllowCaching, 0),
                ISNULL(@DetectExternalChanges, 0),
                CASE WHEN @ExternalDataSourceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalDataSourceID, NULL) END,
                CASE WHEN @ExternalObjectName_Clear = 1 THEN NULL ELSE ISNULL(@ExternalObjectName, NULL) END,
                CASE WHEN @GeneratedBaseViewName_Clear = 1 THEN NULL ELSE ISNULL(@GeneratedBaseViewName, NULL) END,
                ISNULL(@AllowDirectSQLInsert, 0),
                ISNULL(@AllowDirectSQLUpdate, 0),
                ISNULL(@AllowDirectSQLDelete, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @SubtypeSelector_Clear = 1 THEN NULL ELSE ISNULL(@SubtypeSelector, NULL) END,
                ISNULL(@EnableFieldLevelSecurity, 0),
                ISNULL(@AutoUpdateDisplayName, 1),
                ISNULL(@AllowMetadataOverrides, 0),
                ISNULL(@RecordAccessModel, 'Catalog'),
                ISNULL(@HasContainmentClosure, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwEntities] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntity] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntity] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntity] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Entities */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntity] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntity] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntity] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Entities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entities
-- Item: spUpdateEntity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Entity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntity]
    @ID uniqueidentifier,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @Name nvarchar(255) = NULL,
    @NameSuffix_Clear bit = 0,
    @NameSuffix nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @AutoUpdateDescription bit = NULL,
    @BaseView nvarchar(255) = NULL,
    @BaseViewGenerated bit = NULL,
    @VirtualEntity bit = NULL,
    @TrackRecordChanges bit = NULL,
    @AuditRecordAccess bit = NULL,
    @AuditViewRuns bit = NULL,
    @IncludeInAPI bit = NULL,
    @AllowAllRowsAPI bit = NULL,
    @AllowUpdateAPI bit = NULL,
    @AllowCreateAPI bit = NULL,
    @AllowDeleteAPI bit = NULL,
    @CustomResolverAPI bit = NULL,
    @AllowUserSearchAPI bit = NULL,
    @FullTextSearchEnabled bit = NULL,
    @FullTextCatalog_Clear bit = 0,
    @FullTextCatalog nvarchar(255) = NULL,
    @FullTextCatalogGenerated bit = NULL,
    @FullTextIndex_Clear bit = 0,
    @FullTextIndex nvarchar(255) = NULL,
    @FullTextIndexGenerated bit = NULL,
    @FullTextSearchFunction_Clear bit = 0,
    @FullTextSearchFunction nvarchar(255) = NULL,
    @FullTextSearchFunctionGenerated bit = NULL,
    @UserViewMaxRows_Clear bit = 0,
    @UserViewMaxRows int = NULL,
    @spCreate_Clear bit = 0,
    @spCreate nvarchar(255) = NULL,
    @spUpdate_Clear bit = 0,
    @spUpdate nvarchar(255) = NULL,
    @spDelete_Clear bit = 0,
    @spDelete nvarchar(255) = NULL,
    @spCreateGenerated bit = NULL,
    @spUpdateGenerated bit = NULL,
    @spDeleteGenerated bit = NULL,
    @CascadeDeletes bit = NULL,
    @DeleteType nvarchar(10) = NULL,
    @AllowRecordMerge bit = NULL,
    @spMatch_Clear bit = 0,
    @spMatch nvarchar(255) = NULL,
    @RelationshipDefaultDisplayType nvarchar(20) = NULL,
    @UserFormGenerated bit = NULL,
    @EntityObjectSubclassName_Clear bit = 0,
    @EntityObjectSubclassName nvarchar(255) = NULL,
    @EntityObjectSubclassImport_Clear bit = 0,
    @EntityObjectSubclassImport nvarchar(255) = NULL,
    @PreferredCommunicationField_Clear bit = 0,
    @PreferredCommunicationField nvarchar(255) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(500) = NULL,
    @ScopeDefault_Clear bit = 0,
    @ScopeDefault nvarchar(100) = NULL,
    @RowsToPackWithSchema nvarchar(20) = NULL,
    @RowsToPackSampleMethod nvarchar(20) = NULL,
    @RowsToPackSampleCount int = NULL,
    @RowsToPackSampleOrder_Clear bit = 0,
    @RowsToPackSampleOrder nvarchar(MAX) = NULL,
    @AutoRowCountFrequency_Clear bit = 0,
    @AutoRowCountFrequency int = NULL,
    @RowCount_Clear bit = 0,
    @RowCount bigint = NULL,
    @RowCountRunAt_Clear bit = 0,
    @RowCountRunAt datetimeoffset = NULL,
    @Status nvarchar(25) = NULL,
    @DisplayName_Clear bit = 0,
    @DisplayName nvarchar(255) = NULL,
    @AllowMultipleSubtypes bit = NULL,
    @AutoUpdateFullTextSearch bit = NULL,
    @AutoUpdateAllowUserSearchAPI bit = NULL,
    @TrustServerCacheCompletely bit = NULL,
    @SupportsGeoCoding bit = NULL,
    @AutoUpdateSupportsGeoCoding bit = NULL,
    @AllowCaching bit = NULL,
    @DetectExternalChanges bit = NULL,
    @ExternalDataSourceID_Clear bit = 0,
    @ExternalDataSourceID uniqueidentifier = NULL,
    @ExternalObjectName_Clear bit = 0,
    @ExternalObjectName nvarchar(255) = NULL,
    @GeneratedBaseViewName_Clear bit = 0,
    @GeneratedBaseViewName nvarchar(255) = NULL,
    @AllowDirectSQLInsert bit = NULL,
    @AllowDirectSQLUpdate bit = NULL,
    @AllowDirectSQLDelete bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @SubtypeSelector_Clear bit = 0,
    @SubtypeSelector nvarchar(MAX) = NULL,
    @EnableFieldLevelSecurity bit = NULL,
    @AutoUpdateDisplayName bit = NULL,
    @AllowMetadataOverrides bit = NULL,
    @RecordAccessModel nvarchar(20) = NULL,
    @HasContainmentClosure bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Entity]
    SET
        [ParentID] = CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, [ParentID]) END,
        [Name] = ISNULL(@Name, [Name]),
        [NameSuffix] = CASE WHEN @NameSuffix_Clear = 1 THEN NULL ELSE ISNULL(@NameSuffix, [NameSuffix]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [AutoUpdateDescription] = ISNULL(@AutoUpdateDescription, [AutoUpdateDescription]),
        [BaseView] = ISNULL(@BaseView, [BaseView]),
        [BaseViewGenerated] = ISNULL(@BaseViewGenerated, [BaseViewGenerated]),
        [VirtualEntity] = ISNULL(@VirtualEntity, [VirtualEntity]),
        [TrackRecordChanges] = ISNULL(@TrackRecordChanges, [TrackRecordChanges]),
        [AuditRecordAccess] = ISNULL(@AuditRecordAccess, [AuditRecordAccess]),
        [AuditViewRuns] = ISNULL(@AuditViewRuns, [AuditViewRuns]),
        [IncludeInAPI] = ISNULL(@IncludeInAPI, [IncludeInAPI]),
        [AllowAllRowsAPI] = ISNULL(@AllowAllRowsAPI, [AllowAllRowsAPI]),
        [AllowUpdateAPI] = ISNULL(@AllowUpdateAPI, [AllowUpdateAPI]),
        [AllowCreateAPI] = ISNULL(@AllowCreateAPI, [AllowCreateAPI]),
        [AllowDeleteAPI] = ISNULL(@AllowDeleteAPI, [AllowDeleteAPI]),
        [CustomResolverAPI] = ISNULL(@CustomResolverAPI, [CustomResolverAPI]),
        [AllowUserSearchAPI] = ISNULL(@AllowUserSearchAPI, [AllowUserSearchAPI]),
        [FullTextSearchEnabled] = ISNULL(@FullTextSearchEnabled, [FullTextSearchEnabled]),
        [FullTextCatalog] = CASE WHEN @FullTextCatalog_Clear = 1 THEN NULL ELSE ISNULL(@FullTextCatalog, [FullTextCatalog]) END,
        [FullTextCatalogGenerated] = ISNULL(@FullTextCatalogGenerated, [FullTextCatalogGenerated]),
        [FullTextIndex] = CASE WHEN @FullTextIndex_Clear = 1 THEN NULL ELSE ISNULL(@FullTextIndex, [FullTextIndex]) END,
        [FullTextIndexGenerated] = ISNULL(@FullTextIndexGenerated, [FullTextIndexGenerated]),
        [FullTextSearchFunction] = CASE WHEN @FullTextSearchFunction_Clear = 1 THEN NULL ELSE ISNULL(@FullTextSearchFunction, [FullTextSearchFunction]) END,
        [FullTextSearchFunctionGenerated] = ISNULL(@FullTextSearchFunctionGenerated, [FullTextSearchFunctionGenerated]),
        [UserViewMaxRows] = CASE WHEN @UserViewMaxRows_Clear = 1 THEN NULL ELSE ISNULL(@UserViewMaxRows, [UserViewMaxRows]) END,
        [spCreate] = CASE WHEN @spCreate_Clear = 1 THEN NULL ELSE ISNULL(@spCreate, [spCreate]) END,
        [spUpdate] = CASE WHEN @spUpdate_Clear = 1 THEN NULL ELSE ISNULL(@spUpdate, [spUpdate]) END,
        [spDelete] = CASE WHEN @spDelete_Clear = 1 THEN NULL ELSE ISNULL(@spDelete, [spDelete]) END,
        [spCreateGenerated] = ISNULL(@spCreateGenerated, [spCreateGenerated]),
        [spUpdateGenerated] = ISNULL(@spUpdateGenerated, [spUpdateGenerated]),
        [spDeleteGenerated] = ISNULL(@spDeleteGenerated, [spDeleteGenerated]),
        [CascadeDeletes] = ISNULL(@CascadeDeletes, [CascadeDeletes]),
        [DeleteType] = ISNULL(@DeleteType, [DeleteType]),
        [AllowRecordMerge] = ISNULL(@AllowRecordMerge, [AllowRecordMerge]),
        [spMatch] = CASE WHEN @spMatch_Clear = 1 THEN NULL ELSE ISNULL(@spMatch, [spMatch]) END,
        [RelationshipDefaultDisplayType] = ISNULL(@RelationshipDefaultDisplayType, [RelationshipDefaultDisplayType]),
        [UserFormGenerated] = ISNULL(@UserFormGenerated, [UserFormGenerated]),
        [EntityObjectSubclassName] = CASE WHEN @EntityObjectSubclassName_Clear = 1 THEN NULL ELSE ISNULL(@EntityObjectSubclassName, [EntityObjectSubclassName]) END,
        [EntityObjectSubclassImport] = CASE WHEN @EntityObjectSubclassImport_Clear = 1 THEN NULL ELSE ISNULL(@EntityObjectSubclassImport, [EntityObjectSubclassImport]) END,
        [PreferredCommunicationField] = CASE WHEN @PreferredCommunicationField_Clear = 1 THEN NULL ELSE ISNULL(@PreferredCommunicationField, [PreferredCommunicationField]) END,
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [ScopeDefault] = CASE WHEN @ScopeDefault_Clear = 1 THEN NULL ELSE ISNULL(@ScopeDefault, [ScopeDefault]) END,
        [RowsToPackWithSchema] = ISNULL(@RowsToPackWithSchema, [RowsToPackWithSchema]),
        [RowsToPackSampleMethod] = ISNULL(@RowsToPackSampleMethod, [RowsToPackSampleMethod]),
        [RowsToPackSampleCount] = ISNULL(@RowsToPackSampleCount, [RowsToPackSampleCount]),
        [RowsToPackSampleOrder] = CASE WHEN @RowsToPackSampleOrder_Clear = 1 THEN NULL ELSE ISNULL(@RowsToPackSampleOrder, [RowsToPackSampleOrder]) END,
        [AutoRowCountFrequency] = CASE WHEN @AutoRowCountFrequency_Clear = 1 THEN NULL ELSE ISNULL(@AutoRowCountFrequency, [AutoRowCountFrequency]) END,
        [RowCount] = CASE WHEN @RowCount_Clear = 1 THEN NULL ELSE ISNULL(@RowCount, [RowCount]) END,
        [RowCountRunAt] = CASE WHEN @RowCountRunAt_Clear = 1 THEN NULL ELSE ISNULL(@RowCountRunAt, [RowCountRunAt]) END,
        [Status] = ISNULL(@Status, [Status]),
        [DisplayName] = CASE WHEN @DisplayName_Clear = 1 THEN NULL ELSE ISNULL(@DisplayName, [DisplayName]) END,
        [AllowMultipleSubtypes] = ISNULL(@AllowMultipleSubtypes, [AllowMultipleSubtypes]),
        [AutoUpdateFullTextSearch] = ISNULL(@AutoUpdateFullTextSearch, [AutoUpdateFullTextSearch]),
        [AutoUpdateAllowUserSearchAPI] = ISNULL(@AutoUpdateAllowUserSearchAPI, [AutoUpdateAllowUserSearchAPI]),
        [TrustServerCacheCompletely] = ISNULL(@TrustServerCacheCompletely, [TrustServerCacheCompletely]),
        [SupportsGeoCoding] = ISNULL(@SupportsGeoCoding, [SupportsGeoCoding]),
        [AutoUpdateSupportsGeoCoding] = ISNULL(@AutoUpdateSupportsGeoCoding, [AutoUpdateSupportsGeoCoding]),
        [AllowCaching] = ISNULL(@AllowCaching, [AllowCaching]),
        [DetectExternalChanges] = ISNULL(@DetectExternalChanges, [DetectExternalChanges]),
        [ExternalDataSourceID] = CASE WHEN @ExternalDataSourceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalDataSourceID, [ExternalDataSourceID]) END,
        [ExternalObjectName] = CASE WHEN @ExternalObjectName_Clear = 1 THEN NULL ELSE ISNULL(@ExternalObjectName, [ExternalObjectName]) END,
        [GeneratedBaseViewName] = CASE WHEN @GeneratedBaseViewName_Clear = 1 THEN NULL ELSE ISNULL(@GeneratedBaseViewName, [GeneratedBaseViewName]) END,
        [AllowDirectSQLInsert] = ISNULL(@AllowDirectSQLInsert, [AllowDirectSQLInsert]),
        [AllowDirectSQLUpdate] = ISNULL(@AllowDirectSQLUpdate, [AllowDirectSQLUpdate]),
        [AllowDirectSQLDelete] = ISNULL(@AllowDirectSQLDelete, [AllowDirectSQLDelete]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [SubtypeSelector] = CASE WHEN @SubtypeSelector_Clear = 1 THEN NULL ELSE ISNULL(@SubtypeSelector, [SubtypeSelector]) END,
        [EnableFieldLevelSecurity] = ISNULL(@EnableFieldLevelSecurity, [EnableFieldLevelSecurity]),
        [AutoUpdateDisplayName] = ISNULL(@AutoUpdateDisplayName, [AutoUpdateDisplayName]),
        [AllowMetadataOverrides] = ISNULL(@AllowMetadataOverrides, [AllowMetadataOverrides]),
        [RecordAccessModel] = ISNULL(@RecordAccessModel, [RecordAccessModel]),
        [HasContainmentClosure] = ISNULL(@HasContainmentClosure, [HasContainmentClosure]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntities] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntities]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntity] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntity] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntity] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Entity table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntity]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntity];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntity
ON [${flyway:defaultSchema}].[Entity]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Entity]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Entity] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entities */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntity] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntity] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntity] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Entities */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entities
-- Item: spDeleteEntity
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Entity
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntity]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntity];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntity]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[Entity]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntity] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntity] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntity] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Entities */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntity] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntity] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntity] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for EntityAccessPolicy */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Access Policies
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table EntityAccessPolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAccessPolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAccessPolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityAccessPolicy_EntityID ON [${flyway:defaultSchema}].[EntityAccessPolicy] ([EntityID]);

-- Index for foreign key SourceEntityID in table EntityAccessPolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAccessPolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityAccessPolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityAccessPolicy_SourceEntityID ON [${flyway:defaultSchema}].[EntityAccessPolicy] ([SourceEntityID]);

/* Base View SQL for MJ: Entity Access Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Access Policies
-- Item: vwEntityAccessPolicies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Access Policies
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityAccessPolicy
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwEntityAccessPolicies]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwEntityAccessPolicies];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwEntityAccessPolicies]
AS
SELECT
    e.*,
    MJEntity_EntityID.[Name] AS [Entity],
    MJEntity_SourceEntityID.[Name] AS [SourceEntity]
FROM
    [${flyway:defaultSchema}].[EntityAccessPolicy] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [e].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [e].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
GO

/* Base View Permissions SQL for MJ: Entity Access Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Access Policies
-- Item: Permissions for vwEntityAccessPolicies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;

/* spCreate SQL for MJ: Entity Access Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Access Policies
-- Item: spCreateEntityAccessPolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityAccessPolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityAccessPolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityAccessPolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityAccessPolicy]
    @ID uniqueidentifier = NULL,
    @EntityID uniqueidentifier,
    @Name nvarchar(200),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @PolicyKind nvarchar(30),
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @TargetRecordField nvarchar(128) = NULL,
    @PrincipalSourceType_Clear bit = 0,
    @PrincipalSourceType nvarchar(30) = NULL,
    @PrincipalIDField_Clear bit = 0,
    @PrincipalIDField nvarchar(128) = NULL,
    @VisibilityField_Clear bit = 0,
    @VisibilityField nvarchar(128) = NULL,
    @VisibilityTierMapJSON_Clear bit = 0,
    @VisibilityTierMapJSON nvarchar(MAX) = NULL,
    @DefaultMaxVisibilityTier tinyint = NULL,
    @InheritUpHierarchy bit = NULL,
    @PropagatesToLinked bit = NULL,
    @CanRead bit = NULL,
    @CanUpdate bit = NULL,
    @CanDelete bit = NULL,
    @CanShare bit = NULL,
    @ParentEntityField_Clear bit = 0,
    @ParentEntityField nvarchar(128) = NULL,
    @ConditionRulesJSON_Clear bit = 0,
    @ConditionRulesJSON nvarchar(MAX) = NULL,
    @IsActive bit = NULL,
    @Sequence int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityAccessPolicy]
            (
                [ID],
                [EntityID],
                [Name],
                [Description],
                [PolicyKind],
                [SourceEntityID],
                [TargetRecordField],
                [PrincipalSourceType],
                [PrincipalIDField],
                [VisibilityField],
                [VisibilityTierMapJSON],
                [DefaultMaxVisibilityTier],
                [InheritUpHierarchy],
                [PropagatesToLinked],
                [CanRead],
                [CanUpdate],
                [CanDelete],
                [CanShare],
                [ParentEntityField],
                [ConditionRulesJSON],
                [IsActive],
                [Sequence]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @PolicyKind,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                ISNULL(@TargetRecordField, 'ID'),
                CASE WHEN @PrincipalSourceType_Clear = 1 THEN NULL ELSE ISNULL(@PrincipalSourceType, NULL) END,
                CASE WHEN @PrincipalIDField_Clear = 1 THEN NULL ELSE ISNULL(@PrincipalIDField, NULL) END,
                CASE WHEN @VisibilityField_Clear = 1 THEN NULL ELSE ISNULL(@VisibilityField, NULL) END,
                CASE WHEN @VisibilityTierMapJSON_Clear = 1 THEN NULL ELSE ISNULL(@VisibilityTierMapJSON, NULL) END,
                ISNULL(@DefaultMaxVisibilityTier, 1),
                ISNULL(@InheritUpHierarchy, 0),
                ISNULL(@PropagatesToLinked, 1),
                ISNULL(@CanRead, 1),
                ISNULL(@CanUpdate, 0),
                ISNULL(@CanDelete, 0),
                ISNULL(@CanShare, 0),
                CASE WHEN @ParentEntityField_Clear = 1 THEN NULL ELSE ISNULL(@ParentEntityField, NULL) END,
                CASE WHEN @ConditionRulesJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConditionRulesJSON, NULL) END,
                ISNULL(@IsActive, 1),
                ISNULL(@Sequence, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityAccessPolicy]
            (
                [EntityID],
                [Name],
                [Description],
                [PolicyKind],
                [SourceEntityID],
                [TargetRecordField],
                [PrincipalSourceType],
                [PrincipalIDField],
                [VisibilityField],
                [VisibilityTierMapJSON],
                [DefaultMaxVisibilityTier],
                [InheritUpHierarchy],
                [PropagatesToLinked],
                [CanRead],
                [CanUpdate],
                [CanDelete],
                [CanShare],
                [ParentEntityField],
                [ConditionRulesJSON],
                [IsActive],
                [Sequence]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @PolicyKind,
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                ISNULL(@TargetRecordField, 'ID'),
                CASE WHEN @PrincipalSourceType_Clear = 1 THEN NULL ELSE ISNULL(@PrincipalSourceType, NULL) END,
                CASE WHEN @PrincipalIDField_Clear = 1 THEN NULL ELSE ISNULL(@PrincipalIDField, NULL) END,
                CASE WHEN @VisibilityField_Clear = 1 THEN NULL ELSE ISNULL(@VisibilityField, NULL) END,
                CASE WHEN @VisibilityTierMapJSON_Clear = 1 THEN NULL ELSE ISNULL(@VisibilityTierMapJSON, NULL) END,
                ISNULL(@DefaultMaxVisibilityTier, 1),
                ISNULL(@InheritUpHierarchy, 0),
                ISNULL(@PropagatesToLinked, 1),
                ISNULL(@CanRead, 1),
                ISNULL(@CanUpdate, 0),
                ISNULL(@CanDelete, 0),
                ISNULL(@CanShare, 0),
                CASE WHEN @ParentEntityField_Clear = 1 THEN NULL ELSE ISNULL(@ParentEntityField, NULL) END,
                CASE WHEN @ConditionRulesJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConditionRulesJSON, NULL) END,
                ISNULL(@IsActive, 1),
                ISNULL(@Sequence, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityAccessPolicies] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO

/* spCreate Permissions for MJ: Entity Access Policies */;

/* spUpdate SQL for MJ: Entity Access Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Access Policies
-- Item: spUpdateEntityAccessPolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityAccessPolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityAccessPolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityAccessPolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityAccessPolicy]
    @ID uniqueidentifier,
    @EntityID uniqueidentifier = NULL,
    @Name nvarchar(200) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @PolicyKind nvarchar(30) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @TargetRecordField nvarchar(128) = NULL,
    @PrincipalSourceType_Clear bit = 0,
    @PrincipalSourceType nvarchar(30) = NULL,
    @PrincipalIDField_Clear bit = 0,
    @PrincipalIDField nvarchar(128) = NULL,
    @VisibilityField_Clear bit = 0,
    @VisibilityField nvarchar(128) = NULL,
    @VisibilityTierMapJSON_Clear bit = 0,
    @VisibilityTierMapJSON nvarchar(MAX) = NULL,
    @DefaultMaxVisibilityTier tinyint = NULL,
    @InheritUpHierarchy bit = NULL,
    @PropagatesToLinked bit = NULL,
    @CanRead bit = NULL,
    @CanUpdate bit = NULL,
    @CanDelete bit = NULL,
    @CanShare bit = NULL,
    @ParentEntityField_Clear bit = 0,
    @ParentEntityField nvarchar(128) = NULL,
    @ConditionRulesJSON_Clear bit = 0,
    @ConditionRulesJSON nvarchar(MAX) = NULL,
    @IsActive bit = NULL,
    @Sequence int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityAccessPolicy]
    SET
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [PolicyKind] = ISNULL(@PolicyKind, [PolicyKind]),
        [SourceEntityID] = CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, [SourceEntityID]) END,
        [TargetRecordField] = ISNULL(@TargetRecordField, [TargetRecordField]),
        [PrincipalSourceType] = CASE WHEN @PrincipalSourceType_Clear = 1 THEN NULL ELSE ISNULL(@PrincipalSourceType, [PrincipalSourceType]) END,
        [PrincipalIDField] = CASE WHEN @PrincipalIDField_Clear = 1 THEN NULL ELSE ISNULL(@PrincipalIDField, [PrincipalIDField]) END,
        [VisibilityField] = CASE WHEN @VisibilityField_Clear = 1 THEN NULL ELSE ISNULL(@VisibilityField, [VisibilityField]) END,
        [VisibilityTierMapJSON] = CASE WHEN @VisibilityTierMapJSON_Clear = 1 THEN NULL ELSE ISNULL(@VisibilityTierMapJSON, [VisibilityTierMapJSON]) END,
        [DefaultMaxVisibilityTier] = ISNULL(@DefaultMaxVisibilityTier, [DefaultMaxVisibilityTier]),
        [InheritUpHierarchy] = ISNULL(@InheritUpHierarchy, [InheritUpHierarchy]),
        [PropagatesToLinked] = ISNULL(@PropagatesToLinked, [PropagatesToLinked]),
        [CanRead] = ISNULL(@CanRead, [CanRead]),
        [CanUpdate] = ISNULL(@CanUpdate, [CanUpdate]),
        [CanDelete] = ISNULL(@CanDelete, [CanDelete]),
        [CanShare] = ISNULL(@CanShare, [CanShare]),
        [ParentEntityField] = CASE WHEN @ParentEntityField_Clear = 1 THEN NULL ELSE ISNULL(@ParentEntityField, [ParentEntityField]) END,
        [ConditionRulesJSON] = CASE WHEN @ConditionRulesJSON_Clear = 1 THEN NULL ELSE ISNULL(@ConditionRulesJSON, [ConditionRulesJSON]) END,
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityAccessPolicies] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityAccessPolicies]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityAccessPolicy table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityAccessPolicy]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityAccessPolicy];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityAccessPolicy
ON [${flyway:defaultSchema}].[EntityAccessPolicy]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityAccessPolicy]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityAccessPolicy] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Access Policies */;

/* spDelete SQL for MJ: Entity Access Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Access Policies
-- Item: spDeleteEntityAccessPolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityAccessPolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityAccessPolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityAccessPolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityAccessPolicy]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityAccessPolicy]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: Entity Access Policies */;


/* Index for Foreign Keys for PrincipalGroupMember */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Principal Group Members
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key PrincipalHierarchyEntityID in table PrincipalGroupMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[PrincipalGroupMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[PrincipalGroupMember]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PrincipalHierarchyEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_PrincipalGroupMember_PrincipalHierarchyEntityID ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([PrincipalHierarchyEntityID]);

-- Index for foreign key SourceEntityID in table PrincipalGroupMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[PrincipalGroupMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[PrincipalGroupMember]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceEntityID ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([SourceEntityID]);

/* Base View SQL for MJ: Principal Group Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Principal Group Members
-- Item: vwPrincipalGroupMembers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Principal Group Members
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  PrincipalGroupMember
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwPrincipalGroupMembers]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwPrincipalGroupMembers];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwPrincipalGroupMembers]
AS
SELECT
    p.*,
    MJEntity_PrincipalHierarchyEntityID.[Name] AS [PrincipalHierarchyEntity],
    MJEntity_SourceEntityID.[Name] AS [SourceEntity]
FROM
    [${flyway:defaultSchema}].[PrincipalGroupMember] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_PrincipalHierarchyEntityID
  ON
    [p].[PrincipalHierarchyEntityID] = MJEntity_PrincipalHierarchyEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [p].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
GO

/* Base View Permissions SQL for MJ: Principal Group Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Principal Group Members
-- Item: Permissions for vwPrincipalGroupMembers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;


/* Index for Foreign Keys for RecordAccessGrant */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Access Grants
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table RecordAccessGrant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordAccessGrant_EntityID ON [${flyway:defaultSchema}].[RecordAccessGrant] ([EntityID]);

-- Index for foreign key SourceEntityID in table RecordAccessGrant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceEntityID ON [${flyway:defaultSchema}].[RecordAccessGrant] ([SourceEntityID]);

/* Base View SQL for MJ: Record Access Grants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Access Grants
-- Item: vwRecordAccessGrants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Access Grants
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RecordAccessGrant
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRecordAccessGrants]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRecordAccessGrants];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRecordAccessGrants]
AS
SELECT
    r.*,
    MJEntity_EntityID.[Name] AS [Entity],
    MJEntity_SourceEntityID.[Name] AS [SourceEntity]
FROM
    [${flyway:defaultSchema}].[RecordAccessGrant] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [r].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
GO

/* Base View Permissions SQL for MJ: Record Access Grants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Access Grants
-- Item: Permissions for vwRecordAccessGrants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;


/* Index for Foreign Keys for RecordHierarchyClosure */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Hierarchy Closures
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table RecordHierarchyClosure
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_EntityID ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([EntityID]);

/* Base View SQL for MJ: Record Hierarchy Closures */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Hierarchy Closures
-- Item: vwRecordHierarchyClosures
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Hierarchy Closures
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RecordHierarchyClosure
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRecordHierarchyClosures]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRecordHierarchyClosures];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRecordHierarchyClosures]
AS
SELECT
    r.*,
    MJEntity_EntityID.[Name] AS [Entity]
FROM
    [${flyway:defaultSchema}].[RecordHierarchyClosure] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [r].[EntityID] = MJEntity_EntityID.[ID]
GO

/* Base View Permissions SQL for MJ: Record Hierarchy Closures */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Hierarchy Closures
-- Item: Permissions for vwRecordHierarchyClosures
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;


/* Polymorphic Foreign Key Indexes for PrincipalGroupMember (Run 3) */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Principal Group Members
-- Item: Polymorphic Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SourceRecordKey in table PrincipalGroupMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[PrincipalGroupMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[PrincipalGroupMember]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceRecordKey'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_PrincipalGroupMember_SourceRecordKey ON [${flyway:defaultSchema}].[PrincipalGroupMember] ([SourceRecordKey]);
GO

/* Polymorphic Foreign Key Indexes for RecordAccessGrant (Run 3) */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Access Grants
-- Item: Polymorphic Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key RecordUUID in table RecordAccessGrant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordUUID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordUUID ON [${flyway:defaultSchema}].[RecordAccessGrant] ([RecordUUID]);

-- Index for foreign key RecordKey in table RecordAccessGrant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RecordKey'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordAccessGrant_RecordKey ON [${flyway:defaultSchema}].[RecordAccessGrant] ([RecordKey]);


-- Index for foreign key SourceRecordKey in table RecordAccessGrant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordAccessGrant]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceRecordKey'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordAccessGrant_SourceRecordKey ON [${flyway:defaultSchema}].[RecordAccessGrant] ([SourceRecordKey]);
GO

/* Polymorphic Foreign Key Indexes for RecordHierarchyClosure (Run 3) */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Record Hierarchy Closures
-- Item: Polymorphic Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AncestorUUID in table RecordHierarchyClosure
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AncestorUUID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorUUID ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([AncestorUUID]);

-- Index for foreign key DescendantUUID in table RecordHierarchyClosure
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DescendantUUID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantUUID ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([DescendantUUID]);

-- Index for foreign key AncestorKey in table RecordHierarchyClosure
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AncestorKey'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_AncestorKey ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([AncestorKey]);

-- Index for foreign key DescendantKey in table RecordHierarchyClosure
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RecordHierarchyClosure]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DescendantKey'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RecordHierarchyClosure_DescendantKey ON [${flyway:defaultSchema}].[RecordHierarchyClosure] ([DescendantKey]);
GO

/* Refresh custom base views for modified entities so schema changes are picked up */
EXEC sp_refreshview '${flyway:defaultSchema}.vwEntities';


GO

-- =============================================================================
-- Post-CodeGen Security Lockdown (Record Access & Hierarchy RLS Substrate)
--
-- Aligns SQL Server database role grants strictly with EntityPermission metadata:
--   1. Internal substrate tables (PrincipalGroupMember, RecordHierarchyClosure,
--      RecordAccessGrant) and their base views are denied to cdp_UI,
--      cdp_Developer, cdp_Integration, and PUBLIC (System / mj_rls_trigger_exec only).
--   2. EntityAccessPolicy and vwEntityAccessPolicies are denied to cdp_UI,
--      cdp_Integration, and PUBLIC; cdp_Developer gets SELECT on vwEntityAccessPolicies
--      plus EXECUTE on CRUD sprocs (no direct base-table DML or view write DML).
--   3. vwUserEffectivePrincipals is denied to cdp_UI, cdp_Developer,
--      cdp_Integration, and PUBLIC (mj_rls_trigger_exec / RLS ownership chaining
--      only, matching vwUserHeldAuthorizations).
-- =============================================================================

-- 1. Lock down server-internal RLS substrate tables and generated base views
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[PrincipalGroupMember] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwPrincipalGroupMembers] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordHierarchyClosure] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwRecordHierarchyClosures] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordAccessGrant] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwRecordAccessGrants] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];

-- 2. Lock down EntityAccessPolicy (Developer CRUD via sprocs + vw SELECT only; UI/Integration denied)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[EntityAccessPolicy] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwEntityAccessPolicies] FROM [cdp_UI], [cdp_Integration], [public];
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwEntityAccessPolicies] FROM [cdp_Developer];
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityAccessPolicies] TO [cdp_Developer];

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAccessPolicy] FROM [cdp_UI], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAccessPolicy] FROM [cdp_UI], [cdp_Integration], [public];
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAccessPolicy] FROM [cdp_UI], [cdp_Integration], [public];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityAccessPolicy] TO [cdp_Developer];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityAccessPolicy] TO [cdp_Developer];
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityAccessPolicy] TO [cdp_Developer];

-- 3. Tighten vwUserEffectivePrincipals (revoke PUBLIC and client DB roles; allow trigger worker only)
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwUserEffectivePrincipals] FROM [cdp_UI], [cdp_Developer], [cdp_Integration], [public];
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserEffectivePrincipals] TO [mj_rls_trigger_exec];

-- 4. Re-assert least-privilege trigger worker grants on RLS substrate
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[PrincipalGroupMember] TO [mj_rls_trigger_exec];
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordHierarchyClosure] TO [mj_rls_trigger_exec];
GRANT SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[RecordAccessGrant] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[Entity] TO [mj_rls_trigger_exec];
GRANT SELECT ON [${flyway:defaultSchema}].[EntityAccessPolicy] TO [mj_rls_trigger_exec];
GO
