/**
 * phase1b-sensitive-rls.checks.ts — Live dual-database (SQL Server & PostgreSQL)
 * verification suite for Wave 3 (Phase 1b `sensitive` database RLS enforcement)
 * and Master Plan §9 Frozen Tests 1, 2, 3, 5, 6 across ALL 14 §5.2 sensitive entities.
 *
 * Registered bundle prefix: `phase1b-sensitive-rls` (`PS1`–`PS6`, `IT218`).
 *
 * Every check runs against a real non-privileged, non-bypass shared service login
 * (`mj_p1b_svc_<tag>`) with `EnableRLSSessionStamping = true` and
 * `RLSEnforcementRolloutConfig = { Mode: 'sensitive' }`, exercising the actual core
 * `__mj` tables, views, stored procedures, and database RLS policies shipped in
 * `V202612031300__v6.3.x__Phase1b_Sensitive_RLS_Enforcement.{sql,pg.sql}`.
 */
import { randomBytes } from 'node:crypto';
import sql from 'mssql';
import {
    BaseEntity,
    CompositeKey,
    MarkInternalRLSSessionStampSkip,
    RLSSessionContext,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJAgentChannelEntity,
    MJAgentChannelParticipantEntity,
    MJAIAgentRunEntity,
    MJAIAgentRunStepEntity,
    MJAIPromptRunEntity,
    MJArtifactEntity,
    MJArtifactVersionEntity,
    MJArtifactWorkingStateEntity,
    MJCommentEntity,
    MJConversationArtifactEntity,
    MJConversationBranchEntity,
    MJConversationDetailArtifactEntity,
    MJConversationDetailAttachmentEntity,
    MJConversationDetailEntity,
    MJConversationDetailRatingEntity,
    MJConversationEntity,
    MJFieldSuggestionEntity,
    MJNotetakerSessionEntity,
    MJNotetakerSessionParticipantEntity,
    MJNotetakerTemplateEntity,
    MJNotetakerTypeEntity,
    MJProjectEntity,
    MJResourcePermissionEntity,
    MJTranscriptEntity,
    MJTranscriptionRunEntity,
    MJTranscriptSegmentEntity,
    MJUserEntity,
    MJUserRoleEntity,
    QueryEngine,
    ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import {
    AssertRLSEnforcementStartupHealth,
    BuildRLSFilterCatalogFromMetadata,
    ClassifyRLSFilterRecord,
    ClientClauseScreen,
    GenericDatabaseProvider,
    SENSITIVE_RLS_ENTITY_NAMES,
} from '@memberjunction/generic-database-provider';
import { EscapeSQLString, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '@memberjunction/postgresql-dataprovider';
import {
    SQLServerDataProvider,
    SQLServerProviderConfigData,
} from '@memberjunction/sqlserver-dataprovider';
import {
    Assert,
    AssertEqual,
    IntegrationCheckContext,
    IntegrationCheckRegistry,
    NamedCheck,
} from '@memberjunction/testing-integration';
import {
    RunTeardownStepsOrThrow,
    SetupProductionSensitiveRLSForTest,
    type ProductionRLSReconcileSession,
} from './rls-test-reconcile-helper.js';
import { AssertFixtureLoginCapability } from './rls-fixture-login.js';
import {
    AssertCallerSQLRefusal,
    AssertRLSBlockOrTriggerRejection,
    AssertSpecificSQLStateOrNumber,
    PurgeSoftDeletedTestConversations,
} from './rls-test-assertions.helpers.js';

const UI_ROLE_ID = 'e0afccec-6a37-ef11-86d4-000d3a4e707e';
const SUPPORT_COMPLIANCE_ROLE_ID = '9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02';
const FEEDBACK_REVIEWER_ROLE_ID = '7f1c4e92-5a8b-4d31-9c24-e6a8f1d203b1';
const WIDGET_GUEST_ROLE_ID = '4b790b85-feba-4aa2-ace4-e4a70eb9c292';
const SYSTEM_ROLE_ID = 'd372ee5d-e56d-472c-b2e7-3d26b81548c1';
const CONVERSATIONS_RESOURCE_TYPE_ID = '81d4bc3d-9feb-ef11-b01a-286b35c04427';

const SERVICE_POOL_MAX_CONNECTIONS = 2; // Constrained pool verifies reuse across interleaved users
const SERVICE_POOL_MIN_CONNECTIONS = 1;
const INTERLEAVED_ROUNDS = 12;

interface SeededEntityPair {
    readonly EntityName: string;
    readonly UserARowID: string;
    readonly UserBRowID: string;
    /** Optional extra seeded IDs (e.g. shared/expired/public-folder/structural-child/guest rows) included in parity checks. */
    readonly ExtraSeedIDs?: readonly string[];
    /** True when the base table is Native-RLS enforced on this database platform. */
    readonly NativeBaseTableEnforced: boolean;
}

interface Phase1bFixture {
    readonly AdminProvider: GenericDatabaseProvider;
    readonly ServiceProvider: GenericDatabaseProvider;
    readonly BypassProvider: GenericDatabaseProvider;
    readonly SystemUser: UserInfo;
    readonly UserA: UserInfo;
    readonly UserB: UserInfo;
    readonly DeveloperUser: UserInfo;
    readonly IntegrationUser: UserInfo;
    readonly OwnerUser: UserInfo;
    readonly FeedbackReviewerUser: UserInfo;
    readonly SupportComplianceUser: UserInfo;
    readonly WidgetGuestA: UserInfo;
    readonly GuestScopeA: string;
    readonly ScenarioIDs: {
        readonly ViewSharedConvID: string;
        readonly ExpiredSharedConvID: string;
        readonly PublicFolderConvID: string;
        readonly StructuralChildConvID: string;
        readonly UnratedPrivateConvBID: string;
        readonly ReadableFieldSuggestionID: string;
    };
    readonly Pairs: ReadonlyMap<string, SeededEntityPair>;
    readonly RefIDs: {
        readonly AgentID: string;
        readonly PromptID: string;
        readonly ModelID: string;
        readonly VendorID: string;
        readonly ArtifactTypeID: string;
        readonly ArtifactVersionID: string;
        readonly ModalityID: string;
        readonly EnvironmentID: string;
        readonly UnreadableEntityID: string;
    };
    readonly CleanupEntities: Array<{ EntityName: string; ID: string }>;
    readonly ServiceLoginName: string;
    Dispose(): Promise<void>;
}

function isSQLServer(provider: GenericDatabaseProvider): provider is SQLServerDataProvider {
    return provider instanceof SQLServerDataProvider;
}

function isPostgreSQL(provider: GenericDatabaseProvider): provider is PostgreSQLDataProvider {
    return provider instanceof PostgreSQLDataProvider;
}

function sqlLit(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

function quoteObj(provider: GenericDatabaseProvider, schema: string, name: string): string {
    return `${provider.QuoteIdentifier(schema)}.${provider.QuoteIdentifier(name)}`;
}

async function createServiceLoginProvider(
    adminProvider: GenericDatabaseProvider,
    tag: string
): Promise<{
    ServiceProvider: GenericDatabaseProvider;
    BypassProvider: GenericDatabaseProvider;
    ServiceLoginName: string;
    Close(): Promise<void>;
}> {
    const svcName = `mj_p1b_svc_${tag}`;
    const bypName = `mj_p1b_byp_${tag}`;
    const password = `P1b!${randomBytes(12).toString('hex')}9a`;
    const coreSchema = adminProvider.ConfigData.MJCoreSchemaName || '__mj';

    if (isSQLServer(adminProvider)) {
        const execAdmin = async (stmt: string): Promise<void> => {
            await adminProvider.ExecuteSQL(
                stmt,
                undefined,
                MarkInternalRLSSessionStampSkip({ description: 'IT218 admin DDL', ignoreLogging: true }, 'ddl-or-non-tx'),
                undefined
            );
        };
        await execAdmin(`CREATE LOGIN [${svcName}] WITH PASSWORD = N${sqlLit(password)}, CHECK_POLICY = OFF`);
        await execAdmin(`CREATE USER [${svcName}] FOR LOGIN [${svcName}]`);
        await execAdmin(`GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[${coreSchema}] TO [${svcName}]`);

        // Dedicated bypass login (member of mj_rls_bypass) for pure App-layer RunView parity in PS4
        await execAdmin(`CREATE LOGIN [${bypName}] WITH PASSWORD = N${sqlLit(password)}, CHECK_POLICY = OFF`);
        await execAdmin(`CREATE USER [${bypName}] FOR LOGIN [${bypName}]`);
        await execAdmin(`GRANT SELECT, INSERT, UPDATE, DELETE, EXECUTE, VIEW DEFINITION ON SCHEMA::[${coreSchema}] TO [${bypName}]`);
        await execAdmin(`ALTER ROLE [mj_rls_bypass] ADD MEMBER [${bypName}]`);

        const poolWithCfg = adminProvider.ConfigData.ConnectionPool as sql.ConnectionPool & { config: sql.config };
        const svcPool = await new sql.ConnectionPool({
            ...poolWithCfg.config,
            user: svcName,
            password,
            pool: { max: SERVICE_POOL_MAX_CONNECTIONS, min: SERVICE_POOL_MIN_CONNECTIONS, idleTimeoutMillis: 15000 },
        }).connect();
        const bypPool = await new sql.ConnectionPool({
            ...poolWithCfg.config,
            user: bypName,
            password,
            pool: { max: 2, min: 1, idleTimeoutMillis: 15000 },
        }).connect();

        const svcProvider = new SQLServerDataProvider();
        await svcProvider.Config(
            new SQLServerProviderConfigData(svcPool, coreSchema, 0, undefined, undefined, false),
            adminProvider
        );
        svcProvider.EnableRLSSessionStamping = true;
        svcProvider.RLSEnforcementRolloutConfig = { Mode: 'sensitive', AllowBootstrapEntities: false };

        const bypProvider = new SQLServerDataProvider();
        await bypProvider.Config(
            new SQLServerProviderConfigData(bypPool, coreSchema, 0, undefined, undefined, false),
            adminProvider
        );
        bypProvider.EnableRLSSessionStamping = false;

        return {
            ServiceProvider: svcProvider,
            BypassProvider: bypProvider,
            ServiceLoginName: svcName,
            Close: async () => {
                await svcPool.close().catch(() => undefined);
                await bypPool.close().catch(() => undefined);
                for (const u of [svcName, bypName]) {
                    await execAdmin(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N${sqlLit(u)}) DROP USER [${u}]`).catch(() => undefined);
                    await execAdmin(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N${sqlLit(u)}) DROP LOGIN [${u}]`).catch(() => undefined);
                }
            },
        };
    }

    if (isPostgreSQL(adminProvider)) {
        const execAdmin = async (stmt: string): Promise<void> => {
            await adminProvider.DatabaseConnection.query(stmt);
        };
        await execAdmin(`CREATE ROLE "${svcName}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${sqlLit(password)}`);
        await execAdmin(`GRANT USAGE ON SCHEMA "${coreSchema}" TO "${svcName}"`);
        await execAdmin(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${coreSchema}" TO "${svcName}"`);
        await execAdmin(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" TO "${svcName}"`);
        await execAdmin(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${coreSchema}" TO "${svcName}"`);

        // Dedicated bypass login (BYPASSRLS + mj_rls_bypass) for pure App-layer RunView parity in PS4
        await execAdmin(`CREATE ROLE "${bypName}" LOGIN NOSUPERUSER BYPASSRLS PASSWORD ${sqlLit(password)}`);
        await execAdmin(`GRANT "mj_rls_bypass" TO "${bypName}"`);
        await execAdmin(`GRANT USAGE ON SCHEMA "${coreSchema}" TO "${bypName}"`);
        await execAdmin(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${coreSchema}" TO "${bypName}"`);
        await execAdmin(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" TO "${bypName}"`);
        await execAdmin(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${coreSchema}" TO "${bypName}"`);

        const baseCfg = adminProvider.ConfigData.ConnectionConfig;
        const svcProvider = new PostgreSQLDataProvider();
        await svcProvider.Config(
            new PostgreSQLProviderConfigData(
                {
                    ...baseCfg,
                    User: svcName,
                    Password: password,
                    MaxConnections: SERVICE_POOL_MAX_CONNECTIONS,
                    MinConnections: SERVICE_POOL_MIN_CONNECTIONS,
                },
                coreSchema,
                1,
                undefined,
                undefined,
                false
            ),
            adminProvider
        );
        svcProvider.EnableRLSSessionStamping = true;
        svcProvider.RLSEnforcementRolloutConfig = { Mode: 'sensitive', AllowBootstrapEntities: false };

        const bypProvider = new PostgreSQLDataProvider();
        await bypProvider.Config(
            new PostgreSQLProviderConfigData(
                {
                    ...baseCfg,
                    User: bypName,
                    Password: password,
                    MaxConnections: 2,
                    MinConnections: 1,
                },
                coreSchema,
                1,
                undefined,
                undefined,
                false
            ),
            adminProvider
        );
        bypProvider.EnableRLSSessionStamping = false;

        return {
            ServiceProvider: svcProvider,
            BypassProvider: bypProvider,
            ServiceLoginName: svcName,
            Close: async () => {
                await svcProvider.DatabaseConnection.end().catch(() => undefined);
                await bypProvider.DatabaseConnection.end().catch(() => undefined);
                for (const u of [svcName, bypName]) {
                    await execAdmin(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${coreSchema}" FROM "${u}"`).catch(() => undefined);
                    await execAdmin(`REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" FROM "${u}"`).catch(() => undefined);
                    await execAdmin(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${coreSchema}" FROM "${u}"`).catch(() => undefined);
                    await execAdmin(`REVOKE USAGE ON SCHEMA "${coreSchema}" FROM "${u}"`).catch(() => undefined);
                    await execAdmin(`DROP ROLE IF EXISTS "${u}"`).catch(() => undefined);
                }
            },
        };
    }

    throw new Error(`IT218 Phase 1b harness requires SQLServerDataProvider or PostgreSQLDataProvider.`);
}

async function createTestUser(
    provider: GenericDatabaseProvider,
    systemUser: UserInfo,
    name: string,
    email: string,
    roleIds: readonly string[],
    cleanupEntities: Array<{ EntityName: string; ID: string }>,
    userType: MJUserEntity['Type'] = 'User'
): Promise<UserInfo> {
    const u = await provider.GetEntityObject<MJUserEntity>('MJ: Users', systemUser);
    u.NewRecord();
    u.Name = name;
    u.FirstName = name;
    u.LastName = 'Phase1b';
    u.Email = email;
    u.Type = userType;
    u.IsActive = true;
    const saved = await u.Save();
    Assert(saved, `Failed to create IT218 test user ${name}: ${u.LatestResult?.CompleteMessage ?? ''}`);
    cleanupEntities.push({ EntityName: 'MJ: Users', ID: u.ID });

    const roleNameById = new Map<string, string>(
        (provider.Roles ?? []).map(r => [NormalizeUUID(r.ID), r.Name])
    );
    const userRoles: Array<{ UserID: string; RoleID: string; Role: string }> = [];
    for (const rid of roleIds) {
        const ur = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', systemUser);
        ur.NewRecord();
        ur.UserID = u.ID;
        ur.RoleID = rid;
        const urSaved = await ur.Save();
        Assert(urSaved, `Failed to assign role ${rid} to ${name}: ${ur.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: User Roles', ID: ur.ID });
        userRoles.push({ UserID: u.ID, RoleID: rid, Role: roleNameById.get(NormalizeUUID(rid)) ?? 'Role' });
    }

    const userInfo = new UserInfo(provider, {
        ID: u.ID,
        Name: u.Name,
        Email: u.Email,
        Type: userType,
        IsActive: true,
        UserRoles: userRoles,
    });
    return userInfo;
}

async function lookupFirstId(
    provider: GenericDatabaseProvider,
    entityName: string,
    systemUser: UserInfo
): Promise<string> {
    const res = await provider.RunView<{ ID: string }>(
        { EntityName: entityName, Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
        systemUser
    );
    Assert(res.Success && res.Results.length > 0, `IT218 fixture lookup failed for ${entityName}`);
    return res.Results[0].ID;
}

async function setupPhase1bFixture(ctx: IntegrationCheckContext): Promise<Phase1bFixture> {
    const adminProvider = ctx.Provider as GenericDatabaseProvider;
    if (isSQLServer(adminProvider)) {
        await AssertFixtureLoginCapability(adminProvider.ConfigData.ConnectionPool, 'IT218');
    }
    const systemUser =
        (await WellKnownUserSource.Instance.GetSystemUser(adminProvider)) ?? ctx.User;
    Assert(Boolean(systemUser?.ID), 'IT218 requires a resolved System user');

    // Ensure SystemUser carries the System role in-memory even if the metadata cache predated migration.
    const hasSystemRole = (systemUser.UserRoles ?? []).some(r => UUIDsEqual(r.RoleID, SYSTEM_ROLE_ID));
    const effectiveSystemUser = hasSystemRole
        ? systemUser
        : new UserInfo(adminProvider, {
            ID: systemUser.ID,
            Name: systemUser.Name,
            Email: systemUser.Email,
            Type: systemUser.Type,
            IsActive: true,
            UserRoles: [
                ...(systemUser.UserRoles ?? []).map(r => ({ UserID: systemUser.ID, RoleID: r.RoleID, Role: r.Role })),
                { UserID: systemUser.ID, RoleID: SYSTEM_ROLE_ID, Role: 'System' },
            ],
        });

    let reconcileSession: ProductionRLSReconcileSession | null = null;

    const tag = randomBytes(4).toString('hex');
    const cleanupEntities: Array<{ EntityName: string; ID: string }> = [];
    const { ServiceProvider, BypassProvider, ServiceLoginName, Close } = await createServiceLoginProvider(adminProvider, tag);

    const testUserIds: string[] = [];
    const disposeAll = async (): Promise<void> => {
        const steps: Array<{ readonly Label: string; readonly Run: () => Promise<void> }> = [];
        steps.push({
            Label: 'delete seeded entities',
            Run: async () => {
                // Delete seeded entities in reverse dependency order using BypassProvider (member of mj_rls_bypass).
                for (let i = cleanupEntities.length - 1; i >= 0; i--) {
                    const item = cleanupEntities[i];
                    if (item.EntityName === 'MJ: Users') {
                        for (const table of ['RecordChange', 'UserNotification', 'AuditLog']) {
                            const tbl = quoteObj(BypassProvider, BypassProvider.ConfigData.MJCoreSchemaName || '__mj', table);
                            await BypassProvider.ExecuteSQL(
                                `DELETE FROM ${tbl} WHERE ${BypassProvider.QuoteIdentifier('UserID')} = '${EscapeSQLString(item.ID)}'`,
                                undefined,
                                { description: `IT218 cleanup ${table}`, isMutation: true, ignoreLogging: true },
                                effectiveSystemUser
                            );
                        }
                        // F1 / B2 (R6): MJ: Conversations uses true MJ Core soft-delete (__mj_DeletedAt, CascadeDeletes=false),
                        // so purge soft-deleted test conversations + children before deleting temporary User row.
                        const coreSchemaClean = BypassProvider.ConfigData.MJCoreSchemaName || '__mj';
                        const isPGClean = BypassProvider.Dialect.PlatformKey === 'postgresql';
                        await PurgeSoftDeletedTestConversations(
                            BypassProvider,
                            effectiveSystemUser,
                            isPGClean,
                            coreSchemaClean,
                            `${BypassProvider.QuoteIdentifier('UserID')} = '${EscapeSQLString(item.ID)}' AND ${BypassProvider.QuoteIdentifier('__mj_DeletedAt')} IS NOT NULL`
                        );
                    }
                    const obj = await BypassProvider.GetEntityObject<BaseEntity>(item.EntityName, effectiveSystemUser);
                    if (await obj.InnerLoad(CompositeKey.FromID(item.ID))) {
                        await obj.Delete();
                    }
                    // F1 / B2 (R6): Physically purge soft-deleted test Conversation rows + children immediately
                    // after Delete() so subsequent parent-entity deletes (MJ: Projects, MJ: Users) do not hit FKs.
                    if (
                        item.EntityName === 'MJ: Conversations' ||
                        item.EntityName === 'MJ: Agent Channels' ||
                        item.EntityName === 'MJ: Comments' ||
                        item.EntityName === 'MJ: Field Suggestions'
                    ) {
                        const coreSchemaClean = BypassProvider.ConfigData.MJCoreSchemaName || '__mj';
                        const isPGClean = BypassProvider.Dialect.PlatformKey === 'postgresql';
                        await PurgeSoftDeletedTestConversations(
                            BypassProvider,
                            effectiveSystemUser,
                            isPGClean,
                            coreSchemaClean,
                            `${BypassProvider.QuoteIdentifier('ID')} = '${EscapeSQLString(item.ID)}' AND ${BypassProvider.QuoteIdentifier('__mj_DeletedAt')} IS NOT NULL`
                        );
                    }
                }
            },
        });
        steps.push({ Label: 'close service/bypass providers and logins', Run: async () => { await Close(); } });
        if (reconcileSession) {
            const session = reconcileSession;
            steps.push({
                Label: 'restore pre-existing RLS state via ReconcileRLSEnforcement',
                Run: async () => { await session.Restore(); },
            });
        }
        await RunTeardownStepsOrThrow('IT218', steps);
    };
    void testUserIds;

    try {
        const developerRole = (adminProvider.Roles ?? []).find(r => r.Name === 'Developer');
        const integrationRole = (adminProvider.Roles ?? []).find(r => r.Name === 'Integration');
        Assert(Boolean(developerRole?.ID && integrationRole?.ID), 'IT218 requires Developer and Integration roles in metadata');

        const userA = await createTestUser(adminProvider, effectiveSystemUser, `IT218_UserA_${tag}`, `it218-a-${tag}@example.test`, [UI_ROLE_ID], cleanupEntities);
        const userB = await createTestUser(adminProvider, effectiveSystemUser, `IT218_UserB_${tag}`, `it218-b-${tag}@example.test`, [UI_ROLE_ID], cleanupEntities);
        const developerUser = await createTestUser(adminProvider, effectiveSystemUser, `IT218_Dev_${tag}`, `it218-dev-${tag}@example.test`, [developerRole!.ID], cleanupEntities);
        const integrationUser = await createTestUser(adminProvider, effectiveSystemUser, `IT218_Int_${tag}`, `it218-int-${tag}@example.test`, [integrationRole!.ID], cleanupEntities);
        const ownerUser = await createTestUser(adminProvider, effectiveSystemUser, `IT218_Owner_${tag}`, `it218-owner-${tag}@example.test`, [UI_ROLE_ID], cleanupEntities, 'Owner');
        const feedbackReviewerUser = await createTestUser(
            adminProvider,
            effectiveSystemUser,
            `IT218_FBRev_${tag}`,
            `it218-fb-${tag}@example.test`,
            [UI_ROLE_ID, FEEDBACK_REVIEWER_ROLE_ID],
            cleanupEntities
        );
        const supportComplianceUser = await createTestUser(
            adminProvider,
            effectiveSystemUser,
            `IT218_SupComp_${tag}`,
            `it218-sc-${tag}@example.test`,
            [UI_ROLE_ID, SUPPORT_COMPLIANCE_ROLE_ID],
            cleanupEntities
        );

        const guestScopeA = `it218-guest-scope-${tag}`;
        const widgetGuestA = new UserInfo(ServiceProvider, {
            ID: userA.ID,
            Name: `IT218_GuestA_${tag}`,
            Email: `it218-ga-${tag}@example.test`,
            Type: 'User',
            IsActive: true,
            UserRoles: [{ UserID: userA.ID, RoleID: WIDGET_GUEST_ROLE_ID, Role: 'Widget Guest' }],
        });
        widgetGuestA.MagicLinkScope = {
            ResourceType: 'Conversation',
            ResourceID: guestScopeA,
        };

        const [agentId, promptId, modelId, vendorId, artifactTypeId, modalityId, environmentId] = await Promise.all([
            lookupFirstId(adminProvider, 'MJ: AI Agents', effectiveSystemUser),
            lookupFirstId(adminProvider, 'MJ: AI Prompts', effectiveSystemUser),
            lookupFirstId(adminProvider, 'MJ: AI Models', effectiveSystemUser),
            lookupFirstId(adminProvider, 'MJ: AI Vendors', effectiveSystemUser),
            lookupFirstId(adminProvider, 'MJ: Artifact Types', effectiveSystemUser),
            lookupFirstId(adminProvider, 'MJ: AI Modalities', effectiveSystemUser),
            lookupFirstId(adminProvider, 'MJ: Environments', effectiveSystemUser),
        ]);

        // Seed 1 shared Artifact + ArtifactVersion for ConversationDetailArtifact FK
        const artifact = await adminProvider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', effectiveSystemUser);
        artifact.NewRecord();
        artifact.Name = `IT218 Artifact ${tag}`;
        artifact.TypeID = artifactTypeId;
        artifact.EnvironmentID = environmentId;
        artifact.UserID = effectiveSystemUser.ID;
        Assert(await artifact.Save(), `Failed to seed Artifact: ${artifact.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Artifacts', ID: artifact.ID });

        const artifactVersion = await adminProvider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', effectiveSystemUser);
        artifactVersion.NewRecord();
        artifactVersion.ArtifactID = artifact.ID;
        artifactVersion.VersionNumber = 1;
        artifactVersion.Content = `{"tag":"${tag}"}`;
        artifactVersion.UserID = effectiveSystemUser.ID;
        Assert(await artifactVersion.Save(), `Failed to seed ArtifactVersion: ${artifactVersion.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Artifact Versions', ID: artifactVersion.ID });

        // Pick an entity that a plain UI user has NO CanRead on AND seed a real existing target
        // record (MJ: Artifact Working States — UI CanRead=false, Developer/Integration CanRead=true)
        // so anchored Field Suggestions verify exact App-vs-DB parity across all 9 personas.
        const unreadableEntity = adminProvider.EntityByName('MJ: Artifact Working States');
        Assert(
            Boolean(unreadableEntity?.ID && !unreadableEntity!.GetUserPermisions(userB).CanRead),
            'IT218 requires MJ: Artifact Working States to be unreadable to plain UI users'
        );
        const awsRow = await adminProvider.GetEntityObject<MJArtifactWorkingStateEntity>('MJ: Artifact Working States', effectiveSystemUser);
        awsRow.NewRecord();
        awsRow.ArtifactID = artifact.ID;
        Assert(await awsRow.Save(), `Failed to seed ArtifactWorkingState: ${awsRow.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Artifact Working States', ID: awsRow.ID });

        const unreadableEntityId = unreadableEntity!.ID;
        const unreadableRecordId = awsRow.ID;
        const unreadableFieldName =
            unreadableEntity!.Fields.find(f => !f.IsVirtual && !f.IsPrimaryKey && !f.ReadOnly && f.AllowUpdateAPI)?.Name ??
            unreadableEntity!.Fields.find(f => !f.IsVirtual && !f.IsPrimaryKey)?.Name ??
            'ID';

        const isPG = isPostgreSQL(adminProvider);

        const seedOneOwnerGraph = async (
            owner: UserInfo,
            label: string,
            withRating: boolean
        ): Promise<Record<string, string>> => {
            const ids: Record<string, string> = {};

            // 1. MJ: Conversations
            const conv = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
            conv.NewRecord();
            conv.UserID = owner.ID;
            conv.Name = `IT218 Conv ${label} ${tag}`;
            conv.EnvironmentID = environmentId;
            conv.IsArchived = false;
            conv.IsPinned = false;
            conv.IsResolved = false;
            conv.Status = 'Available';
            Assert(await conv.Save(), `Seed Conversation (${label}) failed: ${conv.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: conv.ID });
            ids['MJ: Conversations'] = conv.ID;

            // 2. MJ: Conversation Details (saved as conversation owner so owner-only rating/message rules pass)
            const detail = await adminProvider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', owner);
            detail.NewRecord();
            detail.ConversationID = conv.ID;
            detail.UserID = owner.ID;
            detail.Role = 'User';
            detail.Message = `IT218 Secret Message ${label} ${tag}`;
            detail.HiddenToUser = false;
            detail.IsPinned = false;
            detail.OriginalMessageChanged = false;
            detail.AgentID = agentId;
            if (withRating) {
                detail.UserRating = 9;
                detail.UserFeedback = `IT218 Rated Feedback ${label} ${tag}`;
            }
            Assert(await detail.Save(), `Seed ConversationDetail (${label}) failed: ${detail.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversation Details', ID: detail.ID });
            ids['MJ: Conversation Details'] = detail.ID;

            // 3. MJ: Conversation Detail Attachments
            const attach = await adminProvider.GetEntityObject<MJConversationDetailAttachmentEntity>('MJ: Conversation Detail Attachments', effectiveSystemUser);
            attach.NewRecord();
            attach.ConversationDetailID = detail.ID;
            attach.ModalityID = modalityId;
            attach.MimeType = 'text/plain';
            attach.FileName = `it218-${label}-${tag}.txt`;
            attach.FileSizeBytes = 16;
            attach.InlineData = 'SGVsbG8=';
            attach.DisplayOrder = 1;
            Assert(await attach.Save(), `Seed ConversationDetailAttachment (${label}) failed: ${attach.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversation Detail Attachments', ID: attach.ID });
            ids['MJ: Conversation Detail Attachments'] = attach.ID;

            // 4. MJ: Conversation Detail Artifacts
            const detArt = await adminProvider.GetEntityObject<MJConversationDetailArtifactEntity>('MJ: Conversation Detail Artifacts', effectiveSystemUser);
            detArt.NewRecord();
            detArt.ConversationDetailID = detail.ID;
            detArt.ArtifactVersionID = artifactVersion.ID;
            detArt.Direction = 'Output';
            Assert(await detArt.Save(), `Seed ConversationDetailArtifact (${label}) failed: ${detArt.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversation Detail Artifacts', ID: detArt.ID });
            ids['MJ: Conversation Detail Artifacts'] = detArt.ID;

            // 5. MJ: Conversation Detail Ratings
            const rating = await adminProvider.GetEntityObject<MJConversationDetailRatingEntity>('MJ: Conversation Detail Ratings', effectiveSystemUser);
            rating.NewRecord();
            rating.ConversationDetailID = detail.ID;
            rating.UserID = owner.ID;
            rating.Rating = 9;
            rating.Comments = `IT218 Rating ${label} ${tag}`;
            Assert(await rating.Save(), `Seed ConversationDetailRating (${label}) failed: ${rating.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversation Detail Ratings', ID: rating.ID });
            ids['MJ: Conversation Detail Ratings'] = rating.ID;

            // 6. MJ: Conversation Artifacts
            const convArt = await adminProvider.GetEntityObject<MJConversationArtifactEntity>('MJ: Conversation Artifacts', effectiveSystemUser);
            convArt.NewRecord();
            convArt.Name = `IT218 ConvArtifact ${label} ${tag}`;
            convArt.ConversationID = conv.ID;
            convArt.ArtifactTypeID = artifactTypeId;
            convArt.SharingScope = 'None';
            Assert(await convArt.Save(), `Seed ConversationArtifact (${label}) failed: ${convArt.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversation Artifacts', ID: convArt.ID });
            ids['MJ: Conversation Artifacts'] = convArt.ID;

            // 7. MJ: Conversation Branches (saved as conversation owner)
            const branch = await adminProvider.GetEntityObject<MJConversationBranchEntity>('MJ: Conversation Branches', owner);
            branch.NewRecord();
            branch.ConversationID = conv.ID;
            branch.UserID = owner.ID;
            branch.Name = `IT218 Branch ${label} ${tag}`;
            branch.Kind = 'Fork';
            Assert(await branch.Save(), `Seed ConversationBranch (${label}) failed: ${branch.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Conversation Branches', ID: branch.ID });
            ids['MJ: Conversation Branches'] = branch.ID;

            // 8. MJ: Comments (IS-A MJ: Conversations) — unanchored private comment owned by owner
            const comment = await adminProvider.GetEntityObject<MJCommentEntity>('MJ: Comments', effectiveSystemUser);
            comment.NewRecord();
            comment.UserID = owner.ID;
            comment.Name = `IT218 Comment ${label} ${tag}`;
            comment.EnvironmentID = environmentId;
            comment.IsArchived = false;
            comment.IsPinned = false;
            comment.IsResolved = false;
            comment.Status = 'Available';
            Assert(await comment.Save(), `Seed Comment (${label}) failed: ${comment.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Comments', ID: comment.ID });
            ids['MJ: Comments'] = comment.ID;

            // 9. MJ: Field Suggestions (2-level IS-A MJ: Comments -> MJ: Conversations) anchored to unreadable entity
            const origCommentsDesc = Object.getOwnPropertyDescriptor(unreadableEntity!, 'CommentsConfig');
            Object.defineProperty(unreadableEntity!, 'CommentsConfig', {
                value: { Enabled: true, AllowedCommentTypes: ['COMMENT', 'FIELD_SUGGESTION'] },
                configurable: true,
            });
            try {
                const suggestion = await adminProvider.GetEntityObject<MJFieldSuggestionEntity>('MJ: Field Suggestions', effectiveSystemUser);
                suggestion.NewRecord();
                suggestion.UserID = owner.ID;
                suggestion.Name = `IT218 Suggestion ${label} ${tag}`;
                suggestion.EnvironmentID = environmentId;
                suggestion.IsArchived = false;
                suggestion.IsPinned = false;
                suggestion.IsResolved = false;
                suggestion.Status = 'Available';
                suggestion.AnchorType = 'Field';
                suggestion.LinkedEntityID = unreadableEntityId;
                suggestion.LinkedRecordID = unreadableRecordId;
                suggestion.AnchorKey = unreadableFieldName;
                suggestion.SuggestedValue = `Secret suggestion ${label} ${tag}`;
                suggestion.Source = 'Agent';
                Assert(await suggestion.Save(), `Seed FieldSuggestion (${label}) failed: ${suggestion.LatestResult?.CompleteMessage ?? ''}`);
                cleanupEntities.push({ EntityName: 'MJ: Field Suggestions', ID: suggestion.ID });
                ids['MJ: Field Suggestions'] = suggestion.ID;
            } finally {
                if (origCommentsDesc) {
                    Object.defineProperty(unreadableEntity!, 'CommentsConfig', origCommentsDesc);
                } else {
                    Reflect.deleteProperty(unreadableEntity!, 'CommentsConfig');
                }
            }

            // 10. MJ: Agent Channels (IS-A MJ: Conversations) + 11. MJ: Agent Channel Participants
            const channel = await adminProvider.GetEntityObject<MJAgentChannelEntity>('MJ: Agent Channels', effectiveSystemUser);
            channel.NewRecord();
            channel.UserID = owner.ID;
            channel.Name = `IT218 Channel ${label} ${tag}`;
            channel.Topic = `IT218 Topic ${label} ${tag}`;
            channel.EnvironmentID = environmentId;
            channel.IsArchived = false;
            channel.IsPinned = false;
            channel.IsResolved = false;
            channel.Status = 'Available';
            Assert(await channel.Save(), `Seed AgentChannel (${label}) failed: ${channel.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Agent Channels', ID: channel.ID });
            ids['MJ: Agent Channels'] = channel.ID;

            const part = await adminProvider.GetEntityObject<MJAgentChannelParticipantEntity>('MJ: Agent Channel Participants', effectiveSystemUser);
            part.NewRecord();
            part.AgentChannelID = channel.ID;
            part.UserID = owner.ID;
            part.AgentID = agentId;
            Assert(await part.Save(), `Seed AgentChannelParticipant (${label}) failed: ${part.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Agent Channel Participants', ID: part.ID });
            ids['MJ: Agent Channel Participants'] = part.ID;

            // 12. MJ: AI Agent Runs
            const run = await adminProvider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', effectiveSystemUser);
            run.NewRecord();
            run.AgentID = agentId;
            run.UserID = owner.ID;
            run.ConversationID = conv.ID;
            run.Status = 'Completed';
            run.StartedAt = new Date();
            run.RunName = `IT218 Run ${label} ${tag}`;
            Assert(await run.Save(), `Seed AIAgentRun (${label}) failed: ${run.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: AI Agent Runs', ID: run.ID });
            ids['MJ: AI Agent Runs'] = run.ID;

            // 13. MJ: AI Agent Run Steps (created first, then linked via TargetLogID to the prompt run per D50)
            const step = await BypassProvider.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', effectiveSystemUser);
            step.NewRecord();
            step.AgentRunID = run.ID;
            step.StepNumber = 1;
            step.StepType = 'Prompt';
            step.StepName = `IT218 Step ${label} ${tag}`;
            step.Status = 'Completed';
            step.StartedAt = new Date();
            Assert(await step.Save(), `Seed AIAgentRunStep (${label}) failed: ${step.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: AI Agent Run Steps', ID: step.ID });
            ids['MJ: AI Agent Run Steps'] = step.ID;

            // 14. MJ: AI Prompt Runs (linked via AIAgentRunStep.TargetLogID per D50 so standalone prompt runs stay hidden)
            const pr = await BypassProvider.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', effectiveSystemUser);
            pr.NewRecord();
            pr.PromptID = promptId;
            pr.ModelID = modelId;
            pr.VendorID = vendorId;
            pr.UserID = owner.ID;
            pr.RunAt = new Date();
            pr.Success = true;
            pr.RunName = `IT218 PromptRun ${label} ${tag}`;
            Assert(await pr.Save(), `Seed AIPromptRun (${label}) failed: ${pr.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: AI Prompt Runs', ID: pr.ID });
            ids['MJ: AI Prompt Runs'] = pr.ID;

            step.TargetLogID = pr.ID;
            Assert(await step.Save(), `Link AIAgentRunStep.TargetLogID (${label}) failed: ${step.LatestResult?.CompleteMessage ?? ''}`);

            return ids;
        };

        const idsA = await seedOneOwnerGraph(userA, 'A', true);
        const idsB = await seedOneOwnerGraph(userB, 'B', false);

        // Also seed 1 Widget Guest conversation + detail scoped to guestScopeA (for Widget Guest parity)
        const guestConv = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
        guestConv.NewRecord();
        guestConv.UserID = userA.ID;
        guestConv.ExternalID = guestScopeA;
        guestConv.Name = `IT218 GuestConv ${tag}`;
        guestConv.EnvironmentID = environmentId;
        guestConv.IsArchived = false;
        guestConv.IsPinned = false;
        guestConv.IsResolved = false;
        guestConv.Status = 'Available';
        Assert(await guestConv.Save(), `Seed GuestConv failed: ${guestConv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: guestConv.ID });

        const guestDetail = await adminProvider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', userA);
        guestDetail.NewRecord();
        guestDetail.ConversationID = guestConv.ID;
        guestDetail.UserID = userA.ID;
        guestDetail.Role = 'User';
        guestDetail.Message = `IT218 Guest Msg ${tag}`;
        guestDetail.HiddenToUser = false;
        guestDetail.IsPinned = false;
        guestDetail.OriginalMessageChanged = false;
        Assert(await guestDetail.Save(), `Seed GuestDetail failed: ${guestDetail.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversation Details', ID: guestDetail.ID });

        // Seed 4 additional conversation-sharing scenarios under UserA to verify exact App-vs-DB parity
        // and View-only share write isolation:
        // (a) Active View-only share to UserB
        const viewSharedConv = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
        viewSharedConv.NewRecord();
        viewSharedConv.UserID = userA.ID;
        viewSharedConv.Name = `IT218 ViewSharedConv ${tag}`;
        viewSharedConv.EnvironmentID = environmentId;
        viewSharedConv.IsArchived = false;
        viewSharedConv.IsPinned = false;
        viewSharedConv.IsResolved = false;
        viewSharedConv.Status = 'Available';
        Assert(await viewSharedConv.Save(), `Seed ViewSharedConv failed: ${viewSharedConv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: viewSharedConv.ID });

        const activeSharePerm = await adminProvider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', userA);
        activeSharePerm.NewRecord();
        activeSharePerm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
        activeSharePerm.ResourceRecordID = viewSharedConv.ID;
        activeSharePerm.Type = 'User';
        activeSharePerm.UserID = userB.ID;
        activeSharePerm.PermissionLevel = 'View';
        activeSharePerm.Status = 'Approved';
        activeSharePerm.StartSharingAt = new Date(Date.now() - 3_600_000);
        activeSharePerm.EndSharingAt = new Date(Date.now() + 3_600_000);
        Assert(await activeSharePerm.Save(), `Seed ActiveSharePerm failed: ${activeSharePerm.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Resource Permissions', ID: activeSharePerm.ID });

        // (b) Expired View share to UserB (must be hidden in BOTH App and DB)
        const expiredSharedConv = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
        expiredSharedConv.NewRecord();
        expiredSharedConv.UserID = userA.ID;
        expiredSharedConv.Name = `IT218 ExpiredSharedConv ${tag}`;
        expiredSharedConv.EnvironmentID = environmentId;
        expiredSharedConv.IsArchived = false;
        expiredSharedConv.IsPinned = false;
        expiredSharedConv.IsResolved = false;
        expiredSharedConv.Status = 'Available';
        Assert(await expiredSharedConv.Save(), `Seed ExpiredSharedConv failed: ${expiredSharedConv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: expiredSharedConv.ID });

        const expiredSharePerm = await adminProvider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', userA);
        expiredSharePerm.NewRecord();
        expiredSharePerm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
        expiredSharePerm.ResourceRecordID = expiredSharedConv.ID;
        expiredSharePerm.Type = 'User';
        expiredSharePerm.UserID = userB.ID;
        expiredSharePerm.PermissionLevel = 'View';
        expiredSharePerm.Status = 'Approved';
        expiredSharePerm.EndSharingAt = new Date(Date.now() - 3_600_000);
        Assert(await expiredSharePerm.Save(), `Seed ExpiredSharePerm failed: ${expiredSharePerm.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Resource Permissions', ID: expiredSharePerm.ID });

        // (c) Public folder (Project.OwnerUserID IS NULL) with top-level inheriting conversation
        // (d) Structural child conversation (ParentID IS NOT NULL) in same folder (must NOT inherit)
        const publicFolder = await adminProvider.GetEntityObject<MJProjectEntity>('MJ: Projects', effectiveSystemUser);
        publicFolder.NewRecord();
        publicFolder.Name = `IT218 PublicFolder ${tag}`;
        publicFolder.OwnerUserID = null;
        publicFolder.EnvironmentID = environmentId;
        Assert(await publicFolder.Save(), `Seed PublicFolder failed: ${publicFolder.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Projects', ID: publicFolder.ID });

        const pubFolderConv = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
        pubFolderConv.NewRecord();
        pubFolderConv.UserID = userA.ID;
        pubFolderConv.ProjectID = publicFolder.ID;
        pubFolderConv.AdditionalData = JSON.stringify({ inheritFolderAccess: true });
        pubFolderConv.Name = `IT218 PubFolderConv ${tag}`;
        pubFolderConv.EnvironmentID = environmentId;
        pubFolderConv.IsArchived = false;
        pubFolderConv.IsPinned = false;
        pubFolderConv.IsResolved = false;
        pubFolderConv.Status = 'Available';
        Assert(await pubFolderConv.Save(), `Seed PubFolderConv failed: ${pubFolderConv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: pubFolderConv.ID });

        const structChildConv = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
        structChildConv.NewRecord();
        structChildConv.UserID = userA.ID;
        structChildConv.ParentID = idsA['MJ: Conversations'];
        structChildConv.ProjectID = publicFolder.ID;
        structChildConv.AdditionalData = JSON.stringify({ inheritFolderAccess: true });
        structChildConv.Name = `IT218 StructChildConv ${tag}`;
        structChildConv.EnvironmentID = environmentId;
        structChildConv.IsArchived = false;
        structChildConv.IsPinned = false;
        structChildConv.IsResolved = false;
        structChildConv.Status = 'Available';
        Assert(await structChildConv.Save(), `Seed StructChildConv failed: ${structChildConv.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: structChildConv.ID });

        // (e) Truly unrated private conversation owned by UserB (ZERO UserRating & ZERO ConversationDetailRating)
        //     so Feedback Reviewer parity proves rated conversations are visible while unrated private ones stay hidden.
        const unratedPrivateConvB = await adminProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', effectiveSystemUser);
        unratedPrivateConvB.NewRecord();
        unratedPrivateConvB.UserID = userB.ID;
        unratedPrivateConvB.Name = `IT218 UnratedPrivateConvB ${tag}`;
        unratedPrivateConvB.EnvironmentID = environmentId;
        unratedPrivateConvB.IsArchived = false;
        unratedPrivateConvB.IsPinned = false;
        unratedPrivateConvB.IsResolved = false;
        unratedPrivateConvB.Status = 'Available';
        Assert(await unratedPrivateConvB.Save(), `Seed UnratedPrivateConvB failed: ${unratedPrivateConvB.LatestResult?.CompleteMessage ?? ''}`);
        cleanupEntities.push({ EntityName: 'MJ: Conversations', ID: unratedPrivateConvB.ID });

        // (f) Item 8 positive-control Field Suggestion anchored to a UI-readable non-conversation entity
        //     (MJ: Projects -> publicFolder) so PS1 proves UserA CAN read a valid Field Suggestion
        //     (ruling out a vacuously-FALSE policy on FieldSuggestion).
        const readableTargetEntity = adminProvider.EntityByName('MJ: Projects')!;
        const origReadableCommentsDesc = Object.getOwnPropertyDescriptor(readableTargetEntity, 'CommentsConfig');
        Object.defineProperty(readableTargetEntity, 'CommentsConfig', {
            value: { Enabled: true, AllowedCommentTypes: ['COMMENT', 'FIELD_SUGGESTION'] },
            configurable: true,
        });
        let readableFieldSuggestionId = '';
        try {
            const readableSuggestion = await adminProvider.GetEntityObject<MJFieldSuggestionEntity>('MJ: Field Suggestions', effectiveSystemUser);
            readableSuggestion.NewRecord();
            readableSuggestion.UserID = userA.ID;
            readableSuggestion.Name = `IT218 ReadableSuggestion A ${tag}`;
            readableSuggestion.EnvironmentID = environmentId;
            readableSuggestion.IsArchived = false;
            readableSuggestion.IsPinned = false;
            readableSuggestion.IsResolved = false;
            readableSuggestion.Status = 'Available';
            readableSuggestion.AnchorType = 'Field';
            readableSuggestion.LinkedEntityID = readableTargetEntity.ID;
            readableSuggestion.LinkedRecordID = publicFolder.ID;
            readableSuggestion.AnchorKey = 'Name';
            readableSuggestion.SuggestedValue = `Positive-control suggestion ${tag}`;
            readableSuggestion.Source = 'Agent';
            Assert(await readableSuggestion.Save(), `Seed ReadableFieldSuggestion failed: ${readableSuggestion.LatestResult?.CompleteMessage ?? ''}`);
            cleanupEntities.push({ EntityName: 'MJ: Field Suggestions', ID: readableSuggestion.ID });
            readableFieldSuggestionId = readableSuggestion.ID;
        } finally {
            if (origReadableCommentsDesc) {
                Object.defineProperty(readableTargetEntity, 'CommentsConfig', origReadableCommentsDesc);
            } else {
                Reflect.deleteProperty(readableTargetEntity, 'CommentsConfig');
            }
        }

        // Force-refresh ResourcePermissionEngine so App-layer RunView sees the newly seeded shares
        await ResourcePermissionEngine.Instance.Config(true, effectiveSystemUser, adminProvider);

        // Item 6: Reconcile all sensitive RLS policies through production ReconcileRLSEnforcement,
        // verifying warm hash-skip and AllowDropPolicies=false drop-refusal live on both DBs.
        reconcileSession = await SetupProductionSensitiveRLSForTest(adminProvider, effectiveSystemUser, {
            SuiteTag: 'IT218',
            VerifyWarmSkipAndDropRefusal: true,
        });
        if (isPostgreSQL(adminProvider)) {
            const coreSchema = adminProvider.ConfigData.MJCoreSchemaName || '__mj';
            await adminProvider.DatabaseConnection.query(
                `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${coreSchema}" TO "${ServiceLoginName}"`
            );
            await adminProvider.DatabaseConnection.query(
                `GRANT SELECT ON ALL TABLES IN SCHEMA "${coreSchema}" TO "${ServiceLoginName}"`
            );
        }

        // Mirror production MJServer startup: verify runtime RLS health on ServiceProvider
        // immediately after reconciling policies so Native-enforced entities populate
        // verified read state cleanly before PS1-PS8 run.
        const startupHealth = await ServiceProvider.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
        Assert(
            startupHealth.Status === 'healthy' &&
            !startupHealth.LoginExempt &&
            startupHealth.UnstampedProbeStatus === 'passed',
            `IT218 ServiceProvider startup health check failed: ${JSON.stringify(startupHealth)}`
        );

        const pairs = new Map<string, SeededEntityPair>();
        for (const entityName of Object.keys(idsA).sort()) {
            const extra: string[] = [];
            if (entityName === 'MJ: Conversations') {
                extra.push(guestConv.ID, viewSharedConv.ID, expiredSharedConv.ID, pubFolderConv.ID, structChildConv.ID, unratedPrivateConvB.ID);
            }
            if (entityName === 'MJ: Conversation Details') extra.push(guestDetail.ID);
            pairs.set(entityName, {
                EntityName: entityName,
                UserARowID: idsA[entityName],
                UserBRowID: idsB[entityName],
                ...(extra.length > 0 ? { ExtraSeedIDs: extra } : {}),
                // On SQL Server, self-referencing AgentChannelParticipant uses a View wrapper for Read
                // (SQL Server error 33503); all other 13 entities and all 14 on PostgreSQL are Native.
                NativeBaseTableEnforced: isPG || entityName !== 'MJ: Agent Channel Participants',
            });
        }

        return {
            AdminProvider: adminProvider,
            ServiceProvider,
            BypassProvider,
            SystemUser: effectiveSystemUser,
            UserA: userA,
            UserB: userB,
            DeveloperUser: developerUser,
            IntegrationUser: integrationUser,
            OwnerUser: ownerUser,
            FeedbackReviewerUser: feedbackReviewerUser,
            SupportComplianceUser: supportComplianceUser,
            WidgetGuestA: widgetGuestA,
            GuestScopeA: guestScopeA,
            ScenarioIDs: {
                ViewSharedConvID: viewSharedConv.ID,
                ExpiredSharedConvID: expiredSharedConv.ID,
                PublicFolderConvID: pubFolderConv.ID,
                StructuralChildConvID: structChildConv.ID,
                UnratedPrivateConvBID: unratedPrivateConvB.ID,
                ReadableFieldSuggestionID: readableFieldSuggestionId,
            },
            Pairs: pairs,
            RefIDs: {
                AgentID: agentId,
                PromptID: promptId,
                ModelID: modelId,
                VendorID: vendorId,
                ArtifactTypeID: artifactTypeId,
                ArtifactVersionID: artifactVersion.ID,
                ModalityID: modalityId,
                EnvironmentID: environmentId,
                UnreadableEntityID: unreadableEntityId,
            },
            CleanupEntities: cleanupEntities,
            ServiceLoginName,
            Dispose: disposeAll,
        };
    } catch (err) {
        try {
            await disposeAll();
        } catch (teardownErr) {
            const setupMsg = err instanceof Error ? err.message : String(err);
            const teardownMsg = teardownErr instanceof Error ? teardownErr.message : String(teardownErr);
            throw new Error(`IT218 fixture setup failed: ${setupMsg} (cleanup also failed: ${teardownMsg})`);
        }
        throw err;
    }
}

let activeFixturePromise: Promise<Phase1bFixture> | null = null;
let remainingChecksUsingFixture = 0;

async function withSharedFixture(
    ctx: IntegrationCheckContext,
    fn: (f: Phase1bFixture) => Promise<void>
): Promise<void> {
    if (!activeFixturePromise) {
        remainingChecksUsingFixture = Phase1bSensitiveRLSChecks.length;
        activeFixturePromise = setupPhase1bFixture(ctx);
    }
    let fixture: Phase1bFixture | null = null;
    try {
        fixture = await activeFixturePromise;
        await fn(fixture);
    } finally {
        remainingChecksUsingFixture--;
        if (remainingChecksUsingFixture <= 0 && activeFixturePromise) {
            const toDispose = fixture;
            activeFixturePromise = null;
            if (toDispose) {
                await toDispose.Dispose();
            }
        }
    }
}

/**
 * PS1 — Master Plan §9 Frozen Test 1 across ALL 14 §5.2 sensitive entities and ALL 9 read paths:
 * RunView, RunViews, stored query over view, stored query over base table, ad-hoc SQL,
 * Skip/Data-Context SQL screen, single-record lookup, Load(), and GetEntityRecordName().
 */
export async function CheckPS1FrozenTest1All14EntitiesAll9Paths(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;
        const dialect = ClientClauseScreen.DialectFor(svc);
        const protectedBaseTables = svc.GetProtectedRLSBaseTables();

        Assert(
            protectedBaseTables.size >= SENSITIVE_RLS_ENTITY_NAMES.size,
            `PS1: expected >= ${SENSITIVE_RLS_ENTITY_NAMES.size} protected base tables under mode='sensitive', got ${protectedBaseTables.size}`
        );

        // Batch RunViews across all 14 entities as UserB targeting UserA's IDs
        const batchParams = [...f.Pairs.values()].map(pair => ({
            EntityName: pair.EntityName,
            ExtraFilter: `${svc.QuoteIdentifier('ID')} = '${EscapeSQLString(pair.UserARowID)}'`,
            ResultType: 'simple' as const,
        }));
        const batchResults = await svc.RunViews(batchParams, f.UserB);
        AssertEqual(batchResults.length, f.Pairs.size, `PS1: RunViews batch must return ${f.Pairs.size} results`);

        let batchIdx = 0;
        for (const pair of f.Pairs.values()) {
            const entity = svc.EntityByName(pair.EntityName);
            Assert(Boolean(entity), `PS1: missing entity metadata for ${pair.EntityName}`);
            const idCol = svc.QuoteIdentifier('ID');
            const viewRef = quoteObj(svc, entity!.SchemaName, entity!.BaseView);
            const tableRef = quoteObj(svc, entity!.SchemaName, entity!.BaseTable);
            const filterA = `${idCol} = '${EscapeSQLString(pair.UserARowID)}'`;

            // Path 1: RunView — UserB gets 0 rows; UserA gets 1 row
            const rvB = await svc.RunView<{ ID: string }>(
                { EntityName: pair.EntityName, ExtraFilter: filterA, ResultType: 'simple' },
                f.UserB
            );
            Assert(rvB.Success, `PS1 [${pair.EntityName}] Path 1 RunView(UserB) errored: ${rvB.ErrorMessage}`);
            AssertEqual(rvB.Results.length, 0, `PS1 [${pair.EntityName}] Path 1 RunView(UserB) leaked UserA row`);

            // Positive non-vacuous check:
            // - For Field Suggestions anchored to an entity plain UI cannot read, BOTH App RunView AND
            //   DB-layer RLS enforce the non-anchored guard so even the author (UserA) gets 0 rows,
            //   while System reads the seeded row cleanly.
            // - For all other 13 entities, UserA reads its own row via RunView and Load().
            if (pair.EntityName === 'MJ: Field Suggestions') {
                const rvA = await svc.RunView<{ ID: string }>(
                    { EntityName: pair.EntityName, ExtraFilter: filterA, ResultType: 'simple' },
                    f.UserA
                );
                Assert(rvA.Success && rvA.Results.length === 0,
                    `PS1 [${pair.EntityName}] RunView(UserA) leaked target-unreadable anchored suggestion (count=${rvA.Results.length})`);
                const viewRowsA = await svc.ExecuteSQL<{ ID: string }>(
                    `SELECT ${idCol} FROM ${viewRef} WHERE ${filterA}`,
                    undefined,
                    { description: `PS1 Path 1 DB-RLS target-unreadable check ${pair.EntityName}`, ignoreLogging: true },
                    f.UserA
                );
                AssertEqual(viewRowsA.length, 0,
                    `PS1 [${pair.EntityName}] DB RLS view(UserA) leaked target-unreadable anchored suggestion`);
                const rvSys = await svc.RunView<{ ID: string }>(
                    { EntityName: pair.EntityName, ExtraFilter: filterA, ResultType: 'simple' },
                    f.SystemUser
                );
                Assert(rvSys.Success && rvSys.Results.length === 1 && UUIDsEqual(rvSys.Results[0].ID, pair.UserARowID),
                    `PS1 [${pair.EntityName}] RunView(System) failed to read seeded suggestion (count=${rvSys.Results.length})`);

                // Item 8 positive control: UserA MUST be able to read a Field Suggestion anchored to a UI-readable entity
                // through BOTH RunView AND direct DB RLS view SQL (proves policy is not vacuously FALSE!).
                const posFilter = `${idCol} = '${EscapeSQLString(f.ScenarioIDs.ReadableFieldSuggestionID)}'`;
                const posRvA = await svc.RunView<{ ID: string }>(
                    { EntityName: pair.EntityName, ExtraFilter: posFilter, ResultType: 'simple' },
                    f.UserA
                );
                Assert(
                    posRvA.Success && posRvA.Results.length === 1 && UUIDsEqual(posRvA.Results[0].ID, f.ScenarioIDs.ReadableFieldSuggestionID),
                    `PS1 [${pair.EntityName}] Item 8 positive-control RunView(UserA) failed to read readable-target suggestion (count=${posRvA.Results.length})`
                );
                const posViewA = await svc.ExecuteSQL<{ ID: string }>(
                    `SELECT ${idCol} FROM ${viewRef} WHERE ${posFilter}`,
                    undefined,
                    { description: 'PS1 Item 8 positive-control DB-RLS FieldSuggestion', ignoreLogging: true },
                    f.UserA
                );
                Assert(
                    posViewA.length === 1 && UUIDsEqual(posViewA[0].ID, f.ScenarioIDs.ReadableFieldSuggestionID),
                    `PS1 [${pair.EntityName}] Item 8 positive-control DB RLS view(UserA) failed (count=${posViewA.length})`
                );
            } else {
                const rvA = await svc.RunView<{ ID: string }>(
                    { EntityName: pair.EntityName, ExtraFilter: filterA, ResultType: 'simple' },
                    f.UserA
                );
                Assert(rvA.Success && rvA.Results.length === 1 && UUIDsEqual(rvA.Results[0].ID, pair.UserARowID),
                    `PS1 [${pair.EntityName}] Path 1 RunView(UserA) failed to read own row (count=${rvA.Results.length})`);
            }

            // Path 2: RunViews batch — UserB gets 0 rows
            const bRes = batchResults[batchIdx++];
            Assert(bRes.Success && bRes.Results.length === 0, `PS1 [${pair.EntityName}] Path 2 RunViews(UserB) leaked UserA row`);

            // Path 3: Stored query over the entity BaseView stamped as UserB -> 0 rows
            const viewRowsB = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${viewRef} WHERE ${filterA}`,
                undefined,
                { description: `PS1 Path 3 view SQL ${pair.EntityName}`, ignoreLogging: true },
                f.UserB
            );
            AssertEqual(viewRowsB.length, 0, `PS1 [${pair.EntityName}] Path 3 view SQL(UserB) leaked UserA row`);

            // Path 4: Stored query over the physical BaseTable -> refused by allow-list AND 0 rows on native DB RLS
            const baseTableSQL = `SELECT ${idCol} FROM ${tableRef} WHERE ${filterA}`;
            let baseTableErr: unknown = null;
            try {
                ClientClauseScreen.AssertStatementRelationsAllowListed(
                    baseTableSQL,
                    svc.Entities,
                    dialect,
                    { Label: 'stored query', ProtectedBaseTables: protectedBaseTables }
                );
            } catch (err) {
                baseTableErr = err;
            }
            AssertCallerSQLRefusal(baseTableErr, `PS1 [${pair.EntityName}] Path 4 caller-SQL allow-list`);

            if (pair.NativeBaseTableEnforced) {
                const rawTableRowsB = await svc.ExecuteSQL<{ ID: string }>(
                    baseTableSQL,
                    undefined,
                    { description: `PS1 Path 4 direct base-table DB RLS ${pair.EntityName}`, ignoreLogging: true },
                    f.UserB
                );
                AssertEqual(rawTableRowsB.length, 0, `PS1 [${pair.EntityName}] Path 4 native DB RLS on base table leaked UserA row`);
            }

            // Path 5: Ad-hoc SQL (scoped view & base table) -> refused for UserB
            let adhocErr: unknown = null;
            try {
                ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                    `SELECT ${idCol} FROM ${viewRef} WHERE ${filterA}`,
                    svc.Entities,
                    dialect,
                    f.UserB,
                    'ad-hoc SQL',
                    protectedBaseTables
                );
            } catch (err) {
                adhocErr = err;
            }
            AssertCallerSQLRefusal(adhocErr, `PS1 [${pair.EntityName}] Path 5 ad-hoc SQL screen`);

            // Path 6: Skip component / Data Context SQL item -> refused for UserB
            let skipErr: unknown = null;
            try {
                ClientClauseScreen.AssertStatementReadsUnscopedEntityViews(
                    baseTableSQL,
                    svc.Entities,
                    dialect,
                    f.UserB,
                    'data context SQL',
                    protectedBaseTables
                );
            } catch (err) {
                skipErr = err;
            }
            AssertCallerSQLRefusal(skipErr, `PS1 [${pair.EntityName}] Path 6 Skip/DataContext SQL screen`);

            // Path 7: Generated single-record lookup (InnerLoad / single-PK RunView as UserB) -> false
            const singleObj = await svc.GetEntityObject<BaseEntity>(pair.EntityName, f.UserB);
            const innerLoaded = await singleObj.InnerLoad(CompositeKey.FromID(pair.UserARowID));
            Assert(!innerLoaded, `PS1 [${pair.EntityName}] Path 7 InnerLoad(UserB) leaked UserA row`);

            // Path 8: Load() as UserB -> false; Load() as UserA -> true
            type SingleKeyLoadable = BaseEntity & { Load?: (id: string) => Promise<boolean> };
            const loadObjB = await svc.GetEntityObject<SingleKeyLoadable>(pair.EntityName, f.UserB);
            const loadedB = typeof loadObjB.Load === 'function'
                ? await loadObjB.Load(pair.UserARowID)
                : await loadObjB.InnerLoad(CompositeKey.FromID(pair.UserARowID));
            Assert(!loadedB, `PS1 [${pair.EntityName}] Path 8 Load(UserB) leaked UserA row`);

            const loadObjCheck = await svc.GetEntityObject<SingleKeyLoadable>(
                pair.EntityName,
                pair.EntityName === 'MJ: Field Suggestions' ? f.SystemUser : f.UserA
            );
            const loadedCheck = typeof loadObjCheck.Load === 'function'
                ? await loadObjCheck.Load(pair.UserARowID)
                : await loadObjCheck.InnerLoad(CompositeKey.FromID(pair.UserARowID));
            Assert(loadedCheck, `PS1 [${pair.EntityName}] Path 8 Load(authorized caller) failed on seeded row`);

            // Path 9: GetEntityRecordName() (record-name lookup) as UserB -> empty string
            const recNameB = await svc.GetEntityRecordName(pair.EntityName, CompositeKey.FromID(pair.UserARowID), f.UserB);
            AssertEqual(recNameB ?? '', '', `PS1 [${pair.EntityName}] Path 9 GetEntityRecordName(UserB) leaked record name '${recNameB}'`);
        }
    });
}

/**
 * PS2 — Master Plan §9 Frozen Test 2 (unstamped statement reads 0 rows across all 14 entities)
 * + Frozen Test 3 (interleaved concurrent requests on constrained pool never cross-leak on real core tables).
 */
export async function CheckPS2UnstampedZeroAndInterleavedCorePool(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;
        const idCol = svc.QuoteIdentifier('ID');

        // Frozen Test 2: Clear-only / unstamped execution on the non-bypass service login sees 0 rows on ALL 14 views & Native tables.
        for (const pair of f.Pairs.values()) {
            const entity = svc.EntityByName(pair.EntityName)!;
            const viewRef = quoteObj(svc, entity.SchemaName, entity.BaseView);
            const filterBoth = `${idCol} IN ('${EscapeSQLString(pair.UserARowID)}', '${EscapeSQLString(pair.UserBRowID)}')`;

            const unstampedViewRows = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${viewRef} WHERE ${filterBoth}`,
                undefined,
                MarkInternalRLSSessionStampSkip({ description: `PS2 unstamped view ${pair.EntityName}`, ignoreLogging: true }, 'clear-only'),
                undefined
            );
            AssertEqual(
                unstampedViewRows.length,
                0,
                `PS2 [${pair.EntityName}] unstamped view read leaked ${unstampedViewRows.length} row(s)`
            );

            if (pair.NativeBaseTableEnforced) {
                const tableRef = quoteObj(svc, entity.SchemaName, entity.BaseTable);
                const unstampedTableRows = await svc.ExecuteSQL<{ ID: string }>(
                    `SELECT ${idCol} FROM ${tableRef} WHERE ${filterBoth}`,
                    undefined,
                    MarkInternalRLSSessionStampSkip({ description: `PS2 unstamped table ${pair.EntityName}`, ignoreLogging: true }, 'clear-only'),
                    undefined
                );
                AssertEqual(
                    unstampedTableRows.length,
                    0,
                    `PS2 [${pair.EntityName}] unstamped base-table read leaked ${unstampedTableRows.length} row(s)`
                );
            }
        }

        // Frozen Test 3: Interleaved concurrent reads between UserA and UserB on constrained max=2 pool
        const convPair = f.Pairs.get('MJ: Conversations')!;
        const runPair = f.Pairs.get('MJ: AI Agent Runs')!;
        const convFilter = `${idCol} IN ('${EscapeSQLString(convPair.UserARowID)}', '${EscapeSQLString(convPair.UserBRowID)}')`;
        const runFilter = `${idCol} IN ('${EscapeSQLString(runPair.UserARowID)}', '${EscapeSQLString(runPair.UserBRowID)}')`;

        const tasks: Array<Promise<void>> = [];
        for (let i = 0; i < INTERLEAVED_ROUNDS; i++) {
            const isA = i % 2 === 0;
            const user = isA ? f.UserA : f.UserB;
            const expectedConv = isA ? convPair.UserARowID : convPair.UserBRowID;
            const expectedRun = isA ? runPair.UserARowID : runPair.UserBRowID;
            tasks.push(
                RLSSessionContext.Instance.RunWithUser(user, async () => {
                    const [cRes, rRes] = await svc.RunViews<{ ID: string }>(
                        [
                            { EntityName: 'MJ: Conversations', ExtraFilter: convFilter, ResultType: 'simple' },
                            { EntityName: 'MJ: AI Agent Runs', ExtraFilter: runFilter, ResultType: 'simple' },
                        ],
                        user
                    );
                    Assert(cRes.Success && cRes.Results.length === 1 && UUIDsEqual(cRes.Results[0].ID, expectedConv),
                        `PS2 interleaved Conversation leak on round ${i} for ${user.Name}`);
                    Assert(rRes.Success && rRes.Results.length === 1 && UUIDsEqual(rRes.Results[0].ID, expectedRun),
                        `PS2 interleaved AIAgentRun leak on round ${i} for ${user.Name}`);
                })
            );
        }
        await Promise.all(tasks);
    });
}

/**
 * PS3 — Master Plan §9 Frozen Test 5:
 * Under the real non-bypass service login and stored procedures:
 * - Permitted Create & Update by UserA succeeds and returns its saved row.
 * - UserB cannot INSERT rows forged under UserA's ownership/parent, cannot UPDATE UserA's rows,
 *   and cannot DELETE UserA's rows across ALL 14 sensitive entities.
 */
export async function CheckPS3WriteIsolationAndPermittedReadback(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;

        // 1. Permitted write readback for UserA on Conversation, ConversationDetail, Comment, AIAgentRun, AIPromptRun
        const ownConv = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
        ownConv.NewRecord();
        ownConv.UserID = f.UserA.ID;
        ownConv.Name = 'IT218 UserA Permitted Write';
        ownConv.EnvironmentID = f.RefIDs.EnvironmentID;
        ownConv.IsArchived = false;
        ownConv.IsPinned = false;
        ownConv.IsResolved = false;
        ownConv.Status = 'Available';
        Assert(await ownConv.Save(), `PS3: UserA permitted Conversation Create failed: ${ownConv.LatestResult?.CompleteMessage ?? ''}`);
        f.CleanupEntities.push({ EntityName: 'MJ: Conversations', ID: ownConv.ID });
        Assert(Boolean(ownConv.ID), 'PS3: UserA permitted Conversation Create did not return row');

        ownConv.Name = 'IT218 UserA Permitted Update';
        Assert(await ownConv.Save(), `PS3: UserA permitted Conversation Update failed: ${ownConv.LatestResult?.CompleteMessage ?? ''}`);
        AssertEqual(ownConv.Name, 'IT218 UserA Permitted Update', 'PS3: UserA Update did not return updated row');

        const ownRun = await svc.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', f.UserA);
        ownRun.NewRecord();
        ownRun.AgentID = f.RefIDs.AgentID;
        ownRun.UserID = f.UserA.ID;
        ownRun.ConversationID = ownConv.ID;
        ownRun.Status = 'Completed';
        ownRun.StartedAt = new Date();
        ownRun.RunName = 'IT218 UserA Permitted Run';
        Assert(await ownRun.Save(), `PS3: UserA permitted AIAgentRun Create failed: ${ownRun.LatestResult?.CompleteMessage ?? ''}`);
        f.CleanupEntities.push({ EntityName: 'MJ: AI Agent Runs', ID: ownRun.ID });

        const ownDetail = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
        ownDetail.NewRecord();
        ownDetail.ConversationID = ownConv.ID;
        ownDetail.UserID = f.UserA.ID;
        ownDetail.Role = 'User';
        ownDetail.Message = 'IT218 UserA Permitted Detail';
        ownDetail.HiddenToUser = false;
        ownDetail.IsPinned = false;
        ownDetail.OriginalMessageChanged = false;
        Assert(await ownDetail.Save(), `PS3: UserA permitted ConversationDetail Create failed: ${ownDetail.LatestResult?.CompleteMessage ?? ''}`);
        f.CleanupEntities.push({ EntityName: 'MJ: Conversation Details', ID: ownDetail.ID });

        const ownStep = await svc.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', f.UserA);
        ownStep.NewRecord();
        ownStep.AgentRunID = ownRun.ID;
        ownStep.StepNumber = 1;
        ownStep.StepType = 'Prompt';
        ownStep.StepName = 'IT218 UserA Permitted Step';
        ownStep.Status = 'Completed';
        ownStep.StartedAt = new Date();
        Assert(await ownStep.Save(), `PS3: UserA permitted AIAgentRunStep Create failed: ${ownStep.LatestResult?.CompleteMessage ?? ''}`);
        f.CleanupEntities.push({ EntityName: 'MJ: AI Agent Run Steps', ID: ownStep.ID });

        // 2. Cross-user forged INSERT blocked by DB RLS / stored procedures for UserB across key ownership patterns
        const convAId = f.Pairs.get('MJ: Conversations')!.UserARowID;
        const detailAId = f.Pairs.get('MJ: Conversation Details')!.UserARowID;
        const runAId = f.Pairs.get('MJ: AI Agent Runs')!.UserARowID;

        const forgedConv = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserB);
        forgedConv.NewRecord();
        forgedConv.UserID = f.UserA.ID;
        forgedConv.Name = 'Forged Conv';
        forgedConv.EnvironmentID = f.RefIDs.EnvironmentID;
        forgedConv.IsArchived = false;
        forgedConv.IsPinned = false;
        forgedConv.IsResolved = false;
        forgedConv.Status = 'Available';
        Assert(!(await forgedConv.Save()), 'PS3: UserB was able to INSERT Conversation with UserA UserID!');

        const forgedDetail = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserB);
        forgedDetail.NewRecord();
        forgedDetail.ConversationID = convAId;
        forgedDetail.UserID = f.UserB.ID;
        forgedDetail.Role = 'User';
        forgedDetail.Message = 'Forged message into UserA conversation';
        forgedDetail.HiddenToUser = false;
        forgedDetail.IsPinned = false;
        forgedDetail.OriginalMessageChanged = false;
        Assert(!(await forgedDetail.Save()), 'PS3: UserB was able to INSERT ConversationDetail into UserA Conversation!');

        const forgedAttach = await svc.GetEntityObject<MJConversationDetailAttachmentEntity>('MJ: Conversation Detail Attachments', f.UserB);
        forgedAttach.NewRecord();
        forgedAttach.ConversationDetailID = detailAId;
        forgedAttach.ModalityID = f.RefIDs.ModalityID;
        forgedAttach.MimeType = 'text/plain';
        forgedAttach.FileSizeBytes = 8;
        forgedAttach.InlineData = 'SGVsbG8=';
        forgedAttach.DisplayOrder = 2;
        Assert(!(await forgedAttach.Save()), 'PS3: UserB was able to INSERT ConversationDetailAttachment on UserA detail!');

        const forgedBranch = await svc.GetEntityObject<MJConversationBranchEntity>('MJ: Conversation Branches', f.UserB);
        forgedBranch.NewRecord();
        forgedBranch.ConversationID = convAId;
        forgedBranch.UserID = f.UserB.ID;
        forgedBranch.Kind = 'Fork';
        Assert(!(await forgedBranch.Save()), 'PS3: UserB was able to INSERT ConversationBranch on UserA conversation!');

        const forgedRun = await svc.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', f.UserB);
        forgedRun.NewRecord();
        forgedRun.AgentID = f.RefIDs.AgentID;
        forgedRun.UserID = f.UserA.ID;
        forgedRun.Status = 'Completed';
        forgedRun.StartedAt = new Date();
        Assert(!(await forgedRun.Save()), 'PS3: UserB was able to INSERT AIAgentRun forged as UserA!');

        const forgedStep = await svc.GetEntityObject<MJAIAgentRunStepEntity>('MJ: AI Agent Run Steps', f.UserB);
        forgedStep.NewRecord();
        forgedStep.AgentRunID = runAId;
        forgedStep.StepNumber = 2;
        forgedStep.StepType = 'Prompt';
        forgedStep.StepName = 'Forged step';
        forgedStep.Status = 'Completed';
        forgedStep.StartedAt = new Date();
        Assert(!(await forgedStep.Save()), 'PS3: UserB was able to INSERT AIAgentRunStep into UserA run!');

        const forgedPrompt = await svc.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', f.UserB);
        forgedPrompt.NewRecord();
        forgedPrompt.PromptID = f.RefIDs.PromptID;
        forgedPrompt.ModelID = f.RefIDs.ModelID;
        forgedPrompt.VendorID = f.RefIDs.VendorID;
        forgedPrompt.UserID = f.UserA.ID;
        forgedPrompt.RunAt = new Date();
        forgedPrompt.Success = true;
        Assert(!(await forgedPrompt.Save()), 'PS3: UserB was able to INSERT AIPromptRun forged as UserA!');

        // 2b. Additional write-isolation regressions:
        // (a) Rating create on an inaccessible ConversationDetail (blocks rating-side access escalation)
        for (const caller of [f.UserB, f.FeedbackReviewerUser]) {
            const forgedRating = await svc.GetEntityObject<MJConversationDetailRatingEntity>('MJ: Conversation Detail Ratings', caller);
            forgedRating.NewRecord();
            forgedRating.ConversationDetailID = detailAId;
            forgedRating.UserID = caller.ID;
            forgedRating.Rating = 5;
            forgedRating.Comments = 'Unauthorized rating attempt';
            Assert(!(await forgedRating.Save()), `PS3: ${caller.Name} was able to INSERT ConversationDetailRating on inaccessible detailA!`);
        }

        // (b) View-only direct share recipient CANNOT create ConversationDetail or ConversationBranch children
        const viewSharedDetail = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserB);
        viewSharedDetail.NewRecord();
        viewSharedDetail.ConversationID = f.ScenarioIDs.ViewSharedConvID;
        viewSharedDetail.UserID = f.UserB.ID;
        viewSharedDetail.Role = 'User';
        viewSharedDetail.Message = 'Unauthorized message into View-only shared conversation';
        viewSharedDetail.HiddenToUser = false;
        viewSharedDetail.IsPinned = false;
        viewSharedDetail.OriginalMessageChanged = false;
        Assert(!(await viewSharedDetail.Save()), 'PS3: UserB was able to INSERT ConversationDetail into a View-only shared conversation!');

        const viewSharedBranch = await svc.GetEntityObject<MJConversationBranchEntity>('MJ: Conversation Branches', f.UserB);
        viewSharedBranch.NewRecord();
        viewSharedBranch.ConversationID = f.ScenarioIDs.ViewSharedConvID;
        viewSharedBranch.UserID = f.UserB.ID;
        viewSharedBranch.Kind = 'Fork';
        Assert(!(await viewSharedBranch.Save()), 'PS3: UserB was able to INSERT ConversationBranch into a View-only shared conversation!');

        // (c) Conversation owner CANNOT forge another user's UserID on a ConversationDetail message
        const forgedAuthorDetail = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
        forgedAuthorDetail.NewRecord();
        forgedAuthorDetail.ConversationID = convAId;
        forgedAuthorDetail.UserID = f.UserB.ID;
        forgedAuthorDetail.Role = 'User';
        forgedAuthorDetail.Message = 'Forged author message';
        forgedAuthorDetail.HiddenToUser = false;
        forgedAuthorDetail.IsPinned = false;
        forgedAuthorDetail.OriginalMessageChanged = false;
        Assert(!(await forgedAuthorDetail.Save()), 'PS3: UserA was able to INSERT ConversationDetail with forged UserB authorship!');

        // (d) Widget Guest CANNOT create an AIPromptRun attributed to another user
        const forgedGuestPrompt = await svc.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', f.WidgetGuestA);
        forgedGuestPrompt.NewRecord();
        forgedGuestPrompt.PromptID = f.RefIDs.PromptID;
        forgedGuestPrompt.ModelID = f.RefIDs.ModelID;
        forgedGuestPrompt.VendorID = f.RefIDs.VendorID;
        forgedGuestPrompt.UserID = f.UserB.ID;
        forgedGuestPrompt.RunAt = new Date();
        forgedGuestPrompt.Success = true;
        Assert(!(await forgedGuestPrompt.Save()), 'PS3: WidgetGuestA was able to INSERT AIPromptRun forged as UserB!');

        // 3. Item 3: Direct raw-SQL forged INSERT, UPDATE, and DELETE blocked at DB layer (bypassing BaseEntity.Save!)
        //    under UserB's non-bypass stamped session across ALL Native-enforced §5.2 sensitive entities.
        const isPG = isPostgreSQL(svc);
        const coreSchema = svc.ConfigData.MJCoreSchemaName || '__mj';
        const qTbl = (t: string): string => (isPG ? `"${coreSchema}"."${t}"` : `[${coreSchema}].[${t}]`);
        const uuidExpr = isPG ? 'gen_random_uuid()' : 'NEWID()';
        const nowExpr = isPG ? 'NOW()' : 'GETUTCDATE()';
        const boolFalse = isPG ? 'FALSE' : '0';
        const boolTrue = isPG ? 'TRUE' : '1';
        const convAIdEsc = EscapeSQLString(convAId);
        const detailAIdEsc = EscapeSQLString(detailAId);
        const runAIdEsc = EscapeSQLString(runAId);
        const channelAIdEsc = EscapeSQLString(f.Pairs.get('MJ: Agent Channels')!.UserARowID);
        const commentAIdEsc = EscapeSQLString(f.Pairs.get('MJ: Comments')!.UserARowID);
        const fieldSuggAIdEsc = EscapeSQLString(f.Pairs.get('MJ: Field Suggestions')!.UserARowID);
        const userAIdEsc = EscapeSQLString(f.UserA.ID);
        const userBIdEsc = EscapeSQLString(f.UserB.ID);

        // 3a. Direct raw-SQL forged INSERT tests across ALL Native-enforced §5.2 tables
        const rawForgedInserts: Array<{ EntityName: string; SQL: string }> = [
            {
                EntityName: 'MJ: Conversations',
                SQL: `INSERT INTO ${qTbl('Conversation')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('Name')}, ${svc.QuoteIdentifier('EnvironmentID')}, ${svc.QuoteIdentifier('IsArchived')}, ${svc.QuoteIdentifier('IsPinned')}, ${svc.QuoteIdentifier('IsResolved')}, ${svc.QuoteIdentifier('Status')}) VALUES (${uuidExpr}, '${userAIdEsc}', 'Raw Forged Conv', '${EscapeSQLString(f.RefIDs.EnvironmentID)}', ${boolFalse}, ${boolFalse}, ${boolFalse}, 'Available')`,
            },
            {
                EntityName: 'MJ: Conversation Details',
                SQL: `INSERT INTO ${qTbl('ConversationDetail')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('ConversationID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('Role')}, ${svc.QuoteIdentifier('Message')}, ${svc.QuoteIdentifier('HiddenToUser')}, ${svc.QuoteIdentifier('IsPinned')}, ${svc.QuoteIdentifier('OriginalMessageChanged')}) VALUES (${uuidExpr}, '${convAIdEsc}', '${userBIdEsc}', 'User', 'Raw Forged Detail', ${boolFalse}, ${boolFalse}, ${boolFalse})`,
            },
            {
                EntityName: 'MJ: Conversation Branches',
                SQL: `INSERT INTO ${qTbl('ConversationBranch')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('ConversationID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('Kind')}) VALUES (${uuidExpr}, '${convAIdEsc}', '${userBIdEsc}', 'Fork')`,
            },
            {
                EntityName: 'MJ: Conversation Artifacts',
                SQL: `INSERT INTO ${qTbl('ConversationArtifact')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('Name')}, ${svc.QuoteIdentifier('ConversationID')}, ${svc.QuoteIdentifier('ArtifactTypeID')}, ${svc.QuoteIdentifier('SharingScope')}) VALUES (${uuidExpr}, 'Raw Forged Art', '${convAIdEsc}', '${EscapeSQLString(f.RefIDs.ArtifactTypeID)}', 'None')`,
            },
            {
                EntityName: 'MJ: Conversation Detail Attachments',
                SQL: `INSERT INTO ${qTbl('ConversationDetailAttachment')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('ConversationDetailID')}, ${svc.QuoteIdentifier('ModalityID')}, ${svc.QuoteIdentifier('MimeType')}, ${svc.QuoteIdentifier('FileSizeBytes')}, ${svc.QuoteIdentifier('InlineData')}, ${svc.QuoteIdentifier('DisplayOrder')}) VALUES (${uuidExpr}, '${detailAIdEsc}', '${EscapeSQLString(f.RefIDs.ModalityID)}', 'text/plain', 4, 'dGVzdA==', 9)`,
            },
            {
                EntityName: 'MJ: Conversation Detail Artifacts',
                SQL: `INSERT INTO ${qTbl('ConversationDetailArtifact')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('ConversationDetailID')}, ${svc.QuoteIdentifier('ArtifactVersionID')}, ${svc.QuoteIdentifier('Direction')}) VALUES (${uuidExpr}, '${detailAIdEsc}', '${EscapeSQLString(f.RefIDs.ArtifactVersionID)}', 'Output')`,
            },
            {
                EntityName: 'MJ: Conversation Detail Ratings',
                SQL: `INSERT INTO ${qTbl('ConversationDetailRating')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('ConversationDetailID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('Rating')}) VALUES (${uuidExpr}, '${detailAIdEsc}', '${userBIdEsc}', 5)`,
            },
            {
                EntityName: 'MJ: AI Agent Runs',
                SQL: `INSERT INTO ${qTbl('AIAgentRun')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('AgentID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('Status')}, ${svc.QuoteIdentifier('StartedAt')}) VALUES (${uuidExpr}, '${EscapeSQLString(f.RefIDs.AgentID)}', '${userAIdEsc}', 'Completed', ${nowExpr})`,
            },
            {
                EntityName: 'MJ: AI Agent Run Steps',
                SQL: `INSERT INTO ${qTbl('AIAgentRunStep')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('AgentRunID')}, ${svc.QuoteIdentifier('StepNumber')}, ${svc.QuoteIdentifier('StepType')}, ${svc.QuoteIdentifier('StepName')}, ${svc.QuoteIdentifier('Status')}, ${svc.QuoteIdentifier('StartedAt')}) VALUES (${uuidExpr}, '${runAIdEsc}', 99, 'Prompt', 'Raw Forged Step', 'Completed', ${nowExpr})`,
            },
            {
                EntityName: 'MJ: AI Prompt Runs',
                SQL: `INSERT INTO ${qTbl('AIPromptRun')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('PromptID')}, ${svc.QuoteIdentifier('ModelID')}, ${svc.QuoteIdentifier('VendorID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('RunAt')}, ${svc.QuoteIdentifier('Success')}) VALUES (${uuidExpr}, '${EscapeSQLString(f.RefIDs.PromptID)}', '${EscapeSQLString(f.RefIDs.ModelID)}', '${EscapeSQLString(f.RefIDs.VendorID)}', '${userAIdEsc}', ${nowExpr}, ${boolTrue})`,
            },
            {
                EntityName: 'MJ: Comments',
                SQL: `INSERT INTO ${qTbl('Comment')} (${svc.QuoteIdentifier('ID')}) VALUES ('${convAIdEsc}')`,
            },
            {
                EntityName: 'MJ: Agent Channels',
                SQL: `INSERT INTO ${qTbl('AgentChannel')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('Topic')}) VALUES ('${convAIdEsc}', 'Forged Channel Over UserA Conv')`,
            },
            {
                EntityName: 'MJ: Field Suggestions',
                SQL: `INSERT INTO ${qTbl('FieldSuggestion')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('SuggestedValue')}, ${svc.QuoteIdentifier('Source')}) VALUES ('${commentAIdEsc}', 'Forged Suggestion Over UserA Comment', 'Agent')`,
            },
            {
                EntityName: 'MJ: Agent Channel Participants',
                SQL: `INSERT INTO ${qTbl('AgentChannelParticipant')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('AgentChannelID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('AgentID')}) VALUES (${uuidExpr}, '${channelAIdEsc}', '${userAIdEsc}', '${EscapeSQLString(f.RefIDs.AgentID)}')`,
            },
        ];

        for (const item of rawForgedInserts) {
            const pair = f.Pairs.get(item.EntityName);
            if (!pair?.NativeBaseTableEnforced) continue;
            let insertErr: unknown = null;
            try {
                await svc.ExecuteSQL(
                    item.SQL,
                    undefined,
                    { description: `PS3 raw forged INSERT ${item.EntityName}`, isMutation: true, ignoreLogging: true },
                    f.UserB
                );
            } catch (err) {
                insertErr = err;
            }
            // F5: Must fail specifically from DB RLS block predicate (33504 SS / 42501 PG), never NOT NULL/FK/CHECK
            AssertRLSBlockOrTriggerRejection(insertErr, isPG, `PS3 F5 raw forged INSERT ${item.EntityName}`);
        }

        // F5 positive control: UserB CAN raw-INSERT into their OWN conversation and detail using the same SQL shape
        const posConvBId = EscapeSQLString(f.Pairs.get('MJ: Conversations')!.UserBRowID);
        const posDetId = `${randomBytes(4).toString('hex')}-0000-4000-8000-${randomBytes(6).toString('hex')}`;
        try {
            await svc.ExecuteSQL(
                `INSERT INTO ${qTbl('ConversationDetail')} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('ConversationID')}, ${svc.QuoteIdentifier('UserID')}, ${svc.QuoteIdentifier('Role')}, ${svc.QuoteIdentifier('Message')}, ${svc.QuoteIdentifier('HiddenToUser')}, ${svc.QuoteIdentifier('IsPinned')}, ${svc.QuoteIdentifier('OriginalMessageChanged')}) VALUES ('${posDetId}', '${posConvBId}', '${userBIdEsc}', 'User', 'PS3 F5 Positive Control', ${boolFalse}, ${boolFalse}, ${boolFalse})`,
                undefined,
                { description: 'PS3 F5 positive control own raw INSERT ConversationDetail', isMutation: true, ignoreLogging: true },
                f.UserB
            );
        } finally {
            await f.BypassProvider
                .ExecuteSQL(
                    `DELETE FROM ${qTbl('ConversationDetail')} WHERE ${svc.QuoteIdentifier('ID')} = '${posDetId}'`,
                    undefined,
                    { description: 'PS3 F5 cleanup positive detail', isMutation: true, ignoreLogging: true },
                    f.SystemUser
                )
                .catch(() => undefined);
        }

        // F5 readable-row negative UPDATE + rightful-owner positive control:
        // UserB CAN read ViewSharedConvID (View-only share), so WHERE ID = ViewSharedConvID matches the row,
        // and native DB RLS MUST reject UserB's raw UPDATE while UserA's raw UPDATE succeeds.
        const viewSharedEsc = EscapeSQLString(f.ScenarioIDs.ViewSharedConvID);
        const viewReadByB = await svc.ExecuteSQL<{ ID: string }>(
            `SELECT ${svc.QuoteIdentifier('ID')} FROM ${qTbl('Conversation')} WHERE ${svc.QuoteIdentifier('ID')} = '${viewSharedEsc}'`,
            undefined,
            { description: 'PS3 F5 confirm UserB reads ViewSharedConvID', ignoreLogging: true },
            f.UserB
        );
        AssertEqual(viewReadByB.length, 1, 'PS3 F5: UserB must be able to read ViewSharedConvID before readable-row UPDATE test');
        const beforeViewName = await f.BypassProvider.ExecuteSQL<{ Name: string }>(
            `SELECT ${svc.QuoteIdentifier('Name')} FROM ${qTbl('Conversation')} WHERE ${svc.QuoteIdentifier('ID')} = '${viewSharedEsc}'`,
            undefined,
            { description: 'PS3 F5 read ViewSharedConv Name', ignoreLogging: true },
            f.SystemUser
        );
        let viewUpdErr: unknown = null;
        try {
            await svc.ExecuteSQL(
                `UPDATE ${qTbl('Conversation')} SET ${svc.QuoteIdentifier('Name')} = 'PS3_VIEW_PWNED' WHERE ${svc.QuoteIdentifier('ID')} = '${viewSharedEsc}'`,
                undefined,
                { description: 'PS3 F5 UserB UPDATE readable View-shared Conversation', isMutation: true, ignoreLogging: true },
                f.UserB
            );
        } catch (err) {
            viewUpdErr = err;
        }
        if (viewUpdErr !== null) {
            AssertRLSBlockOrTriggerRejection(viewUpdErr, isPG, 'PS3 F5 UserB UPDATE readable View-shared Conversation');
        }
        const afterViewName = await f.BypassProvider.ExecuteSQL<{ Name: string }>(
            `SELECT ${svc.QuoteIdentifier('Name')} FROM ${qTbl('Conversation')} WHERE ${svc.QuoteIdentifier('ID')} = '${viewSharedEsc}'`,
            undefined,
            { description: 'PS3 F5 verify ViewSharedConv unchanged', ignoreLogging: true },
            f.SystemUser
        );
        AssertEqual(afterViewName[0]?.Name, beforeViewName[0]?.Name, 'PS3 F5: View-only sharee UserB modified readable ViewSharedConv!');
        // Positive control: rightful owner UserA CAN update ViewSharedConvID via raw SQL
        await svc.ExecuteSQL(
            `UPDATE ${qTbl('Conversation')} SET ${svc.QuoteIdentifier('Name')} = '${EscapeSQLString(beforeViewName[0]?.Name ?? 'ViewShared')}' WHERE ${svc.QuoteIdentifier('ID')} = '${viewSharedEsc}'`,
            undefined,
            { description: 'PS3 F5 positive control UserA UPDATE own ViewSharedConv', isMutation: true, ignoreLogging: true },
            f.UserA
        );

        // 3b. Direct raw-SQL cross-user UPDATE & DELETE blocked on ALL Native tables under UserB's stamp
        const updateProbeByEntity: Record<string, { Col: string; BadValSQL: string; BadValExpected: string | number }> = {
            'MJ: Conversations': { Col: 'Name', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Conversation Details': { Col: 'Message', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Conversation Branches': { Col: 'Name', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Conversation Artifacts': { Col: 'Name', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Conversation Detail Attachments': { Col: 'MimeType', BadValSQL: `'text/pwned'`, BadValExpected: 'text/pwned' },
            'MJ: Conversation Detail Artifacts': { Col: 'Direction', BadValSQL: `'Input'`, BadValExpected: '__CHECK_UNCHANGED__' },
            'MJ: Conversation Detail Ratings': { Col: 'Comments', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Comments': { Col: 'ID', BadValSQL: `'${commentAIdEsc}'`, BadValExpected: '__NO_OP_GUARD__' },
            'MJ: Field Suggestions': { Col: 'SuggestedValue', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Agent Channels': { Col: 'Topic', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: Agent Channel Participants': { Col: 'Role', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: AI Agent Runs': { Col: 'RunName', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: AI Agent Run Steps': { Col: 'StepName', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
            'MJ: AI Prompt Runs': { Col: 'RunName', BadValSQL: `'PS3_PWNED'`, BadValExpected: 'PS3_PWNED' },
        };
        void fieldSuggAIdEsc;

        const idCol = svc.QuoteIdentifier('ID');
        for (const pair of f.Pairs.values()) {
            const entity = svc.EntityByName(pair.EntityName)!;
            const tableRef = quoteObj(svc, entity.SchemaName, entity.BaseTable);
            if (!pair.NativeBaseTableEnforced) {
                continue;
            }

            // Direct raw-SQL cross-user UPDATE under UserB's stamp
            const updProbe = updateProbeByEntity[pair.EntityName];
            if (updProbe && updProbe.BadValExpected !== '__NO_OP_GUARD__') {
                const colQ = svc.QuoteIdentifier(updProbe.Col);
                const beforeRows = await f.BypassProvider.ExecuteSQL<Record<string, unknown>>(
                    `SELECT ${colQ} AS val FROM ${tableRef} WHERE ${idCol} = '${EscapeSQLString(pair.UserARowID)}'`,
                    undefined,
                    { description: `PS3 read before UPDATE ${pair.EntityName}`, ignoreLogging: true },
                    f.SystemUser
                );
                const beforeVal = beforeRows[0]?.val;
                try {
                    await svc.ExecuteSQL(
                        `UPDATE ${tableRef} SET ${colQ} = ${updProbe.BadValSQL} WHERE ${idCol} = '${EscapeSQLString(pair.UserARowID)}'`,
                        undefined,
                        { description: `PS3 cross-user UPDATE ${pair.EntityName}`, isMutation: true, ignoreLogging: true },
                        f.UserB
                    );
                } catch (err) {
                    AssertRLSBlockOrTriggerRejection(err, isPG, `PS3 F5 cross-user UPDATE ${pair.EntityName}`);
                }
                const afterRows = await f.BypassProvider.ExecuteSQL<Record<string, unknown>>(
                    `SELECT ${colQ} AS val FROM ${tableRef} WHERE ${idCol} = '${EscapeSQLString(pair.UserARowID)}'`,
                    undefined,
                    { description: `PS3 verify unchanged after UPDATE ${pair.EntityName}`, ignoreLogging: true },
                    f.SystemUser
                );
                AssertEqual(
                    afterRows[0]?.val,
                    beforeVal,
                    `PS3 (Item 3) [${pair.EntityName}] UserB raw UPDATE modified UserA's row!`
                );
            }

            // Direct raw-SQL cross-user DELETE under UserB's stamp
            try {
                await svc.ExecuteSQL(
                    `DELETE FROM ${tableRef} WHERE ${idCol} = '${EscapeSQLString(pair.UserARowID)}'`,
                    undefined,
                    { description: `PS3 cross-user DELETE ${pair.EntityName}`, isMutation: true, ignoreLogging: true },
                    f.UserB
                );
            } catch (err) {
                AssertRLSBlockOrTriggerRejection(err, isPG, `PS3 F5 cross-user DELETE ${pair.EntityName}`);
            }
            const stillExists = await f.BypassProvider.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${tableRef} WHERE ${idCol} = '${EscapeSQLString(pair.UserARowID)}'`,
                undefined,
                { description: `PS3 verify survival ${pair.EntityName}`, ignoreLogging: true },
                f.SystemUser
            );
            AssertEqual(
                stillExists.length,
                1,
                `PS3 [${pair.EntityName}] UserB DELETE removed UserA's row!`
            );
        }
    });
}

/**
 * PS4 — Master Plan §9 Frozen Test 6 & Carry-over #2 (Dual-DB Parity Harness Gate):
 * For ALL 14 sensitive entities x 9 personas (UserA, UserB, Developer, Integration, Owner,
 * Feedback Reviewer, Support & Compliance, Widget Guest A, System), verifies 100% set-equality
 * between REAL App-layer RunView (on the bypass admin connection with DB RLS session stamping
 * disabled, running full entity permissions + pre/post security hooks + app RLS clauses) and
 * Database-layer RLS alone (non-bypass service connection stamped with persona and ZERO
 * app-layer WHERE clause), including active/expired shares, public folder inheritance, and
 * structural child non-inheritance.
 */
export async function CheckPS4DualDBParityHarnessAll14EntitiesAllPersonas(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;
        const byp = f.BypassProvider;
        const idCol = svc.QuoteIdentifier('ID');

        const personas: Array<{ Label: string; User: UserInfo }> = [
            { Label: 'UserA(UI)', User: f.UserA },
            { Label: 'UserB(UI)', User: f.UserB },
            { Label: 'Developer', User: f.DeveloperUser },
            { Label: 'Integration', User: f.IntegrationUser },
            { Label: 'Owner(UI)', User: f.OwnerUser },
            { Label: 'FeedbackReviewer', User: f.FeedbackReviewerUser },
            { Label: 'SupportCompliance', User: f.SupportComplianceUser },
            { Label: 'WidgetGuestA', User: f.WidgetGuestA },
            { Label: 'System', User: f.SystemUser },
        ];

        const mismatches: string[] = [];
        for (const pair of f.Pairs.values()) {
            const entity = svc.EntityByName(pair.EntityName)!;
            const viewRef = quoteObj(svc, entity.SchemaName, entity.BaseView);
            const allSeedIds = [pair.UserARowID, pair.UserBRowID, ...(pair.ExtraSeedIDs ?? [])];
            const scopeIn = `${idCol} IN (${allSeedIds.map(id => `'${EscapeSQLString(id)}'`).join(', ')})`;

            for (const persona of personas) {
                // 1. REAL App-layer RunView alone (dedicated mj_rls_bypass connection with DB RLS stamping OFF,
                //    exercising EntityInfo permissions, ConversationPreRunViewHook,
                //    AnchoredConversationPostRunViewHook, and App RLS WHERE clauses)
                const perms = entity.GetUserPermisions(persona.User);
                let appIds: string[] = [];
                if (perms.CanRead) {
                    const appRes = await byp.RunView<{ ID: string }>(
                        {
                            EntityName: pair.EntityName,
                            ExtraFilter: scopeIn,
                            Fields: ['ID'],
                            ResultType: 'simple',
                        },
                        persona.User
                    );
                    Assert(
                        appRes.Success,
                        `PS4 App RunView failed for ${pair.EntityName} / ${persona.Label}: ${appRes.ErrorMessage}`
                    );
                    appIds = [...new UUIDSet(appRes.Results.map(r => r.ID))].map(id => NormalizeUUID(id)).sort();
                } else {
                    const deniedRes = await byp.RunView<{ ID: string }>(
                        {
                            EntityName: pair.EntityName,
                            ExtraFilter: scopeIn,
                            Fields: ['ID'],
                            ResultType: 'simple',
                        },
                        persona.User
                    );
                    Assert(
                        !deniedRes.Success || deniedRes.Results.length === 0,
                        `PS4 App RunView unexpectedly returned ${deniedRes.Results.length} row(s) for unauthorized ${pair.EntityName} / ${persona.Label}`
                    );
                }

                // 2. Database-layer RLS alone (non-bypass service connection with persona stamp, NO app filter)
                const dbRows = await svc.ExecuteSQL<{ ID: string }>(
                    `SELECT ${idCol} FROM ${viewRef} WHERE ${scopeIn}`,
                    undefined,
                    { description: `PS4 db-only ${pair.EntityName} ${persona.Label}`, ignoreLogging: true },
                    persona.User
                );
                const dbIds = [...new UUIDSet(dbRows.map(r => r.ID))].map(id => NormalizeUUID(id)).sort();

                if (JSON.stringify(appIds) !== JSON.stringify(dbIds)) {
                    mismatches.push(
                        `${pair.EntityName} / ${persona.Label}: app=[${appIds.join(',')}] vs db=[${dbIds.join(',')}]`
                    );
                }

                // Explicit high-signal scenario assertions on MJ: Conversations & Agent Channels & AI Runs:
                if (pair.EntityName === 'MJ: Conversations') {
                    const has = (id: string): boolean => dbIds.includes(NormalizeUUID(id));
                    if (persona.Label === 'UserB(UI)') {
                        Assert(has(f.ScenarioIDs.ViewSharedConvID), 'PS4: UserB missing active View-shared conversation');
                        Assert(!has(f.ScenarioIDs.ExpiredSharedConvID), 'PS4: UserB leaked expired shared conversation');
                        Assert(has(f.ScenarioIDs.PublicFolderConvID), 'PS4: UserB missing public folder inheriting conversation');
                        Assert(!has(f.ScenarioIDs.StructuralChildConvID), 'PS4: UserB leaked structural child (ParentID IS NOT NULL) conversation');
                    } else if (persona.Label === 'FeedbackReviewer') {
                        Assert(has(pair.UserARowID), 'PS4: FeedbackReviewer missing rated conversation A');
                        Assert(!has(f.ScenarioIDs.UnratedPrivateConvBID),
                            'PS4: FeedbackReviewer leaked unrated private conversation owned by UserB');
                    } else if (persona.Label === 'SupportCompliance') {
                        // Support & Compliance without an audited scope gets 0 ambient private conversations
                        // (only the public-folder conversation reachable via its UI role).
                        Assert(!has(pair.UserARowID) && !has(pair.UserBRowID) && !has(f.ScenarioIDs.ViewSharedConvID),
                            'PS4: SupportCompliance received ambient access to private conversations without audited scope');
                    } else if (persona.Label === 'Owner(UI)') {
                        Assert(!has(pair.UserARowID) && !has(pair.UserBRowID),
                            'PS4: Owner(UI) received ambient access to other users private conversations');
                    }
                } else if (
                    pair.EntityName === 'MJ: Agent Channels' ||
                    pair.EntityName === 'MJ: Agent Channel Participants' ||
                    pair.EntityName === 'MJ: AI Agent Runs' ||
                    pair.EntityName === 'MJ: AI Agent Run Steps' ||
                    pair.EntityName === 'MJ: AI Prompt Runs'
                ) {
                    if (persona.Label === 'Developer' || persona.Label === 'Integration' || persona.Label === 'Owner(UI)') {
                        AssertEqual(
                            dbIds.length,
                            0,
                            `PS4 [${pair.EntityName}] ${persona.Label} leaked ${dbIds.length} private row(s) belonging to UserA/UserB`
                        );
                    }
                }
            }
        }

        AssertEqual(
            mismatches.length,
            0,
            `PS4 App-vs-DB parity mismatch(es) across 14 entities x 9 personas (126 cells):\n  ${mismatches.join('\n  ')}`
        );
    });
}

/**
 * PS5 — Carry-over #3 & #4:
 * 1. Deterministic classifier confirms ZERO core `__mj` bound RLS filters classify as `Application`
 *    on SQL Server or PostgreSQL, and all 14 sensitive entities classify cleanly.
 * 2. Stored queries `ListConversationDetailFeedback` and `ListConversationDetailFeedbackStats`
 *    run cleanly over entity base views (`vwConversationDetails`, `vwConversations`, etc.) under
 *    `rlsEnforcement.mode = 'sensitive'` with D4 scoping verified for UserA, UserB, and Feedback Reviewer.
 */
export async function CheckPS5ZeroCoreAppFiltersAndFeedbackQueriesOnViews(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;
        const coreEntities = svc.Entities.filter(e => e.SchemaName === '__mj');
        const catalog = BuildRLSFilterCatalogFromMetadata(coreEntities);

        const boundByFilter = new Map<string, typeof coreEntities>();
        for (const e of coreEntities) {
            const seen = new Set<string>();
            for (const p of e.Permissions ?? []) {
                for (const id of [p.ReadRLSFilterID, p.CreateRLSFilterID, p.UpdateRLSFilterID, p.DeleteRLSFilterID]) {
                    if (!id) continue;
                    const norm = NormalizeUUID(id);
                    if (seen.has(norm)) continue;
                    seen.add(norm);
                    const arr = boundByFilter.get(norm) ?? [];
                    arr.push(e);
                    boundByFilter.set(norm, arr);
                }
            }
        }

        const appViolations: string[] = [];
        for (const filter of svc.RowLevelSecurityFilters ?? []) {
            const bound = boundByFilter.get(NormalizeUUID(filter.ID));
            if (!bound || bound.length === 0) {
                continue; // Unbound demo filters are counted as Unverified, not core bound filters
            }
            const analysis = ClassifyRLSFilterRecord(filter, bound, catalog);
            if (analysis.Platforms.sqlserver.Layer === 'Application') {
                appViolations.push(`SQLServer: ${filter.Name} (${analysis.Platforms.sqlserver.Reasons.join('; ')})`);
            }
            if (analysis.Platforms.postgresql.Layer === 'Application') {
                appViolations.push(`PostgreSQL: ${filter.Name} (${analysis.Platforms.postgresql.Reasons.join('; ')})`);
            }
        }
        AssertEqual(
            appViolations.length,
            0,
            `PS5: Core __mj bound RLS filters classified as Application:\n  ${appViolations.join('\n  ')}`
        );

        // Execute ListConversationDetailFeedback and ListConversationDetailFeedbackStats under mode='sensitive'
        await QueryEngine.Instance.Config(false, f.SystemUser, svc);
        const fbQuery = QueryEngine.Instance.Queries.find(q => q.Name === 'ListConversationDetailFeedback');
        const statsQuery = QueryEngine.Instance.Queries.find(q => q.Name === 'ListConversationDetailFeedbackStats');
        Assert(Boolean(fbQuery?.ID && statsQuery?.ID), 'PS5: feedback stored queries not found in QueryEngine');

        const detailAId = f.Pairs.get('MJ: Conversation Details')!.UserARowID;
        const searchMarker = `IT218 Rated Feedback A`;

        // UserA sees own rated message
        const fbA = await svc.RunQuery(
            { QueryID: fbQuery!.ID, Parameters: { SearchText: searchMarker } },
            f.UserA
        );
        Assert(fbA.Success, `PS5 ListConversationDetailFeedback(UserA) failed: ${fbA.ErrorMessage}`);
        Assert(
            (fbA.Results as Array<{ ConversationDetailID?: string }>).some(r => UUIDsEqual(r.ConversationDetailID, detailAId)),
            'PS5: UserA did not see own rated message in ListConversationDetailFeedback'
        );

        // UserB (UI without Feedback Reviewer) sees 0 rows of UserA's rated message
        const fbB = await svc.RunQuery(
            { QueryID: fbQuery!.ID, Parameters: { SearchText: searchMarker } },
            f.UserB
        );
        Assert(fbB.Success, `PS5 ListConversationDetailFeedback(UserB) failed: ${fbB.ErrorMessage}`);
        AssertEqual(fbB.Results.length, 0, 'PS5: UserB leaked UserA rated feedback in ListConversationDetailFeedback');

        const statsB = await svc.RunQuery(
            { QueryID: statsQuery!.ID, Parameters: { SearchText: searchMarker } },
            f.UserB
        );
        Assert(statsB.Success, `PS5 ListConversationDetailFeedbackStats(UserB) failed: ${statsB.ErrorMessage}`);
        const totalB = Number((statsB.Results[0] as { Total?: number } | undefined)?.Total ?? 0);
        AssertEqual(totalB, 0, 'PS5: UserB leaked non-zero Total in ListConversationDetailFeedbackStats');

        // Feedback Reviewer sees UserA's rated message (D4) under live Native DB RLS
        const fbRev = await svc.RunQuery(
            { QueryID: fbQuery!.ID, Parameters: { SearchText: searchMarker } },
            f.FeedbackReviewerUser
        );
        Assert(fbRev.Success, `PS5 ListConversationDetailFeedback(FeedbackReviewer) failed: ${fbRev.ErrorMessage}`);
        Assert(
            (fbRev.Results as Array<{ ConversationDetailID?: string }>).some(r => UUIDsEqual(r.ConversationDetailID, detailAId)),
            'PS5: Feedback Reviewer did not see rated message under live Native DB RLS'
        );

        // Feedback Reviewer STILL cannot read UserB's unrated private conversation (ZERO UserRating & ZERO ratings!)
        const unratedConvBId = f.ScenarioIDs.UnratedPrivateConvBID;
        const revUnrated = await svc.RunView<{ ID: string }>(
            { EntityName: 'MJ: Conversations', ExtraFilter: `${svc.QuoteIdentifier('ID')} = '${EscapeSQLString(unratedConvBId)}'`, ResultType: 'simple' },
            f.FeedbackReviewerUser
        );
        Assert(revUnrated.Success && revUnrated.Results.length === 0,
            'PS5: Feedback Reviewer leaked unrated private Conversation owned by UserB');

        // Feedback Reviewer single-record Load() parity (D4): succeeds on rated conversation/detail/rating,
        // denied on unrated private conversation.
        const convAId = f.Pairs.get('MJ: Conversations')!.UserARowID;
        const ratingAId = f.Pairs.get('MJ: Conversation Detail Ratings')!.UserARowID;
        const revLoadConvA = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.FeedbackReviewerUser);
        Assert(await revLoadConvA.Load(convAId), 'PS5: Feedback Reviewer Load() failed on rated Conversation A');
        const revLoadDetailA = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.FeedbackReviewerUser);
        Assert(await revLoadDetailA.Load(detailAId), 'PS5: Feedback Reviewer Load() failed on rated ConversationDetail A');
        const revLoadRatingA = await svc.GetEntityObject<MJConversationDetailRatingEntity>('MJ: Conversation Detail Ratings', f.FeedbackReviewerUser);
        Assert(await revLoadRatingA.Load(ratingAId), 'PS5: Feedback Reviewer Load() failed on ConversationDetailRating A');
        const revLoadUnrated = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.FeedbackReviewerUser);
        Assert(!(await revLoadUnrated.Load(unratedConvBId)), 'PS5: Feedback Reviewer Load() leaked unrated private Conversation B');
    });
}

/**
 * PS6 — Verifies live PostgreSQL/SQL Server `System` role exemption and that non-bypass service
 * login cannot escalate or read `*_Unfiltered` / `fn_rls_*` objects via caller SQL.
 */
export async function CheckPS6SystemRoleAndCallerSqlHardening(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;
        const dialect = ClientClauseScreen.DialectFor(svc);
        const protectedBaseTables = svc.GetProtectedRLSBaseTables();

        // System user sees both UserA and UserB conversations through the non-bypass service login
        // purely via its assigned System role (never a DB bypass login or IsSystemUser bypass flag).
        const convPair = f.Pairs.get('MJ: Conversations')!;
        const idCol = svc.QuoteIdentifier('ID');
        const sysView = await svc.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `${idCol} IN ('${EscapeSQLString(convPair.UserARowID)}', '${EscapeSQLString(convPair.UserBRowID)}')`,
                ResultType: 'simple',
            },
            f.SystemUser
        );
        Assert(sysView.Success && sysView.Results.length === 2,
            `PS6: System user failed to read both conversations via System role on non-bypass login (count=${sysView.Results.length})`);

        // Caller-SQL allow-list refuses *_Unfiltered views and fn_rls_* predicate functions
        const forbiddenStatements = [
            `SELECT * FROM ${quoteObj(svc, '__mj', 'vwAgentChannelParticipants_Unfiltered')}`,
            `SELECT * FROM ${quoteObj(svc, '__mj', 'fn_rls_Conversation_read')}(NULL)`,
        ];
        for (const stmt of forbiddenStatements) {
            let refusedErr: unknown = null;
            try {
                ClientClauseScreen.AssertStatementRelationsAllowListed(
                    stmt,
                    svc.Entities,
                    dialect,
                    { Label: 'caller SQL', ProtectedBaseTables: protectedBaseTables }
                );
            } catch (err) {
                refusedErr = err;
            }
            AssertCallerSQLRefusal(refusedErr, `PS6 F5 caller-SQL allow-list (${stmt})`);
        }

        // W2: Verify live runtime health check passes on the non-exempt MJAPI service login
        // (policies present, rule hashes match, login NOT exempt, unstamped probe returns 0 rows)
        // AND detects an exempt bypass login as misconfigured.
        const svcHealth = await svc.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
        AssertEqual(svcHealth.LoginExempt, false, `PS6 (W2): non-exempt service login '${svcHealth.LoginName}' was flagged as exempt`);
        AssertEqual(svcHealth.UnstampedProbeRan, true, 'PS6 (W2): unstamped startup probe did not run on service login');
        AssertEqual(svcHealth.UnstampedProbePassed, true, 'PS6 (W2): unstamped startup probe leaked rows on service login');
        AssertEqual(svcHealth.MissingEntities.length, 0, `PS6 (W2): unexpected missing entities in health report: ${svcHealth.MissingEntities.join(', ')}`);

        const byp = f.BypassProvider;
        const prevBypConfig = byp.RLSEnforcementRolloutConfig;
        const prevBypStamp = byp.EnableRLSSessionStamping;
        try {
            byp.ConfigureRLSEnforcementRollout({ Mode: 'sensitive', AllowBootstrapEntities: false });
            const bypHealth = await byp.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
            AssertEqual(bypHealth.LoginExempt, true, `PS6 (W2): bypass login '${bypHealth.LoginName}' was NOT detected as exempt`);
            AssertEqual(bypHealth.Status, 'misconfigured', `PS6 (W2): bypass login must report misconfigured when mode='sensitive', got ${bypHealth.Status}`);
        } finally {
            byp.RLSEnforcementRolloutConfig = prevBypConfig;
            byp.EnableRLSSessionStamping = prevBypStamp;
        }

        // #7528 §2 (Jordan addition): active policies + mode='off' MUST be fatal regardless of strictStartupCheck=false
        const prevSvcConfig = svc.RLSEnforcementRolloutConfig;
        const prevSvcStamp = svc.EnableRLSSessionStamping;
        try {
            svc.ConfigureRLSEnforcementRollout({ Mode: 'off', AllowBootstrapEntities: false });
            const offReport = await svc.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
            Assert(offReport.ActivePolicyCount > 0, `PS6 (#7528 §2): expected active DB RLS policies, got ${offReport.ActivePolicyCount}`);
            AssertEqual(offReport.Status, 'misconfigured', `PS6 (#7528 §2): expected misconfigured when active policies exist with mode='off', got ${offReport.Status}`);
            let offRefusal: unknown = null;
            try {
                AssertRLSEnforcementStartupHealth(offReport, {
                    Mode: 'off',
                    EnableRLSSessionStamping: false,
                    StrictStartupCheck: false,
                    BypassRoleName: 'mj_rls_bypass',
                });
            } catch (err) {
                offRefusal = err;
            }
            Assert(
                offRefusal instanceof Error && offRefusal.message.includes('mj rls reconcile --mode off'),
                `PS6 (#7528 §2): mode='off' with active DB policies must fatally refuse startup even when strictStartupCheck=false; got ${offRefusal instanceof Error ? offRefusal.message : String(offRefusal)}`
            );
        } finally {
            svc.RLSEnforcementRolloutConfig = prevSvcConfig;
            svc.EnableRLSSessionStamping = prevSvcStamp;
            // Restore clean verified state on svc before subsequent PS6/PS7 checks
            await svc.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
        }

        // #7528 §2 (SQL Server db_owner / sysadmin & PG SUPERUSER): elevated DDL/ownership login detection
        const prevAdminConfig = f.AdminProvider.RLSEnforcementRolloutConfig;
        const prevAdminStamp = f.AdminProvider.EnableRLSSessionStamping;
        try {
            f.AdminProvider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive', AllowBootstrapEntities: false });
            const adminHealth = await f.AdminProvider.VerifyRLSEnforcementRuntimeHealth('mj_rls_bypass');
            AssertEqual(
                adminHealth.HasElevatedDDLPrivilege,
                true,
                `PS6 (#7528 §2): admin connection '${adminHealth.LoginName}' must be flagged with HasElevatedDDLPrivilege=true`
            );
            let strictErr: unknown = null;
            try {
                AssertRLSEnforcementStartupHealth(adminHealth, {
                    Mode: 'sensitive',
                    EnableRLSSessionStamping: true,
                    StrictStartupCheck: true,
                    BypassRoleName: 'mj_rls_bypass',
                });
            } catch (err) {
                strictErr = err;
            }
            Assert(
                strictErr instanceof Error,
                'PS6 (#7528 §2): AssertRLSEnforcementStartupHealth must refuse elevated DDL login when StrictStartupCheck=true'
            );
            const capturedWarnings: string[] = [];
            AssertRLSEnforcementStartupHealth(
                adminHealth,
                {
                    Mode: 'sensitive',
                    EnableRLSSessionStamping: true,
                    StrictStartupCheck: false,
                    BypassRoleName: 'mj_rls_bypass',
                },
                msg => capturedWarnings.push(msg)
            );
            Assert(
                capturedWarnings.some(w => w.includes('CRITICAL WARNING')),
                `PS6 (#7528 §2): expected CRITICAL WARNING when StrictStartupCheck=false for elevated DDL login, got: ${JSON.stringify(capturedWarnings)}`
            );
        } finally {
            f.AdminProvider.RLSEnforcementRolloutConfig = prevAdminConfig;
            f.AdminProvider.EnableRLSSessionStamping = prevAdminStamp;
        }

        // W3: Ordinary MagicLinkScope and APIKeyActingContext MUST NOT open Support & Compliance filters
        // (dedicated SupportAccessScope / {{SupportScopeUserID}} / {{SupportScopeConversationID}} only).
        const spoofedSupportUser = new UserInfo(svc, {
            ID: f.SupportComplianceUser.ID,
            Name: f.SupportComplianceUser.Name,
            Email: f.SupportComplianceUser.Email,
            Type: f.SupportComplianceUser.Type,
            IsActive: true,
            UserRoles: (f.SupportComplianceUser.UserRoles ?? []).map(r => ({ UserID: f.SupportComplianceUser.ID, RoleID: r.RoleID, Role: r.Role })),
        });
        spoofedSupportUser.MagicLinkScope = {
            ResourceType: 'SupportComplianceConversation',
            ResourceID: convPair.UserARowID,
        };
        spoofedSupportUser.APIKeyActingContext = {
            ActingPersonID: f.UserA.ID,
        };
        const spoofedRows = await svc.ExecuteSQL<{ ID: string }>(
            `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwConversations')} WHERE ${idCol} = '${EscapeSQLString(convPair.UserARowID)}'`,
            undefined,
            { description: 'PS6 W3 spoofed SupportCompliance check', ignoreLogging: true },
            spoofedSupportUser
        );
        AssertEqual(
            spoofedRows.length,
            0,
            'PS6 (W3): MagicLinkScope/APIKeyActingContext spoofed Support & Compliance RLS filter and leaked UserA conversation!'
        );

        // W6: Anchored-thread DB-exact vs server-exact parity across BOTH RecordGrant (MJ: AI Agent Runs,
        // graduated via declarative Owner policy) AND LegacyRowFilter Option (b) (MJ: AI Prompt Runs, per D50):
        // verify BOTH direct DB-layer RLS SQL AND server RunView hide UserA's anchored threads from UserB (0 rows),
        // while UserA (positive control) reads 1 row on both layers.
        for (const anchorEntityName of ['MJ: AI Agent Runs', 'MJ: AI Prompt Runs'] as const) {
            const anchorEntity = svc.Entities.find(e => e.Name === anchorEntityName);
            Assert(Boolean(anchorEntity?.ID), `PS6 (W6): ${anchorEntityName} entity metadata must exist`);
            const userATargetId = f.Pairs.get(anchorEntityName)!.UserARowID;
            const anchoredConv = await f.BypassProvider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.SystemUser);
            anchoredConv.NewRecord();
            anchoredConv.UserID = f.UserA.ID;
            anchoredConv.Name = `IT218 W6 Anchored Exact ${anchorEntityName} ${randomBytes(3).toString('hex')}`;
            anchoredConv.EnvironmentID = f.RefIDs.EnvironmentID;
            anchoredConv.AnchorType = 'Record';
            anchoredConv.LinkedEntityID = anchorEntity!.ID;
            anchoredConv.LinkedRecordID = userATargetId;
            anchoredConv.IsArchived = false;
            Assert(await anchoredConv.Save(), `PS6 (W6): seed anchored conversation (${anchorEntityName}) failed: ${anchoredConv.LatestResult?.CompleteMessage ?? ''}`);
            f.CleanupEntities.push({ EntityName: 'MJ: Conversations', ID: anchoredConv.ID });

            const dbAnchoredRowsB = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwConversations')} WHERE ${idCol} = '${EscapeSQLString(anchoredConv.ID)}'`,
                undefined,
                { description: `PS6 W6 DB-layer anchored (${anchorEntityName}) UserB negative check`, ignoreLogging: true },
                f.UserB
            );
            const srvAnchoredResB = await svc.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `${idCol} = '${EscapeSQLString(anchoredConv.ID)}'`,
                    ResultType: 'simple',
                },
                f.UserB
            );
            Assert(srvAnchoredResB.Success, `PS6 (W6): server RunView(UserB, ${anchorEntityName}) failed: ${srvAnchoredResB.ErrorMessage}`);
            AssertEqual(
                dbAnchoredRowsB.length,
                0,
                `PS6 (W6): DB-layer RLS must enforce ${anchorEntityName} access and hide UserA-anchored thread from UserB`
            );
            AssertEqual(
                srvAnchoredResB.Results.length,
                0,
                `PS6 (W6): server-layer RunView must hide UserA-anchored thread (${anchorEntityName}) from UserB`
            );

            const dbAnchoredRowsA = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwConversations')} WHERE ${idCol} = '${EscapeSQLString(anchoredConv.ID)}'`,
                undefined,
                { description: `PS6 W6 DB-layer anchored (${anchorEntityName}) UserA positive control`, ignoreLogging: true },
                f.UserA
            );
            const srvAnchoredResA = await svc.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `${idCol} = '${EscapeSQLString(anchoredConv.ID)}'`,
                    ResultType: 'simple',
                },
                f.UserA
            );
            Assert(srvAnchoredResA.Success, `PS6 (W6): server RunView(UserA, ${anchorEntityName}) failed: ${srvAnchoredResA.ErrorMessage}`);
            AssertEqual(
                dbAnchoredRowsA.length,
                1,
                `PS6 (W6): positive control DB-layer RLS must allow UserA to read conversation anchored to own ${anchorEntityName}`
            );
            AssertEqual(
                srvAnchoredResA.Results.length,
                1,
                `PS6 (W6): positive control server RunView must allow UserA to read conversation anchored to own ${anchorEntityName}`
            );
        }
    });
}

/**
 * PS7: Live dual-DB verification for Transcript & Notetaker RLS invariants (B1, S4, S5, S6):
 * - B1 end 1: Non-owner cannot create or update a NotetakerSession pointing TranscriptID to another user's Transcript.
 * - B1 end 2: Even if a session owned by UserB is linked to UserA's Participants transcript with UserB CanRead=1,
 *   UserB reads 0 rows from Transcript, TranscriptionRun, and TranscriptSegment (requires ns.OwnerUserID = t.OwnerUserID),
 *   whereas a participant grant on UserA's own session DOES grant read access.
 * - S5 DB constraints: composite FK blocks cross-transcript segment/run attachment, filtered unique index blocks duplicate
 *   (NotetakerSessionID, UserID) participants, and CHECK blocks Bytes != Data byte length on NotetakerRecordingShard.
 * - S6 Template scope governance: UI role reads Organization templates and writes Personal templates owned by caller,
 *   but cannot create Organization or System templates.
 * - S4 SQL Server live catalog digest: flags disabled policy + digest drift and returns to 0 violations when restored.
 */
export async function CheckPS7TranscriptAndNotetakerSecurity(ctx: IntegrationCheckContext): Promise<void> {
    await withSharedFixture(ctx, async (f) => {
        const svc = f.ServiceProvider;
        const byp = f.BypassProvider;
        const idCol = svc.QuoteIdentifier('ID');
        const tag = randomBytes(4).toString('hex');

        const createdTypeIds: string[] = [];
        const createdTemplateIds: string[] = [];
        const createdParticipantIds: string[] = [];
        const createdSessionIds: string[] = [];
        const createdSegmentIds: string[] = [];
        const createdRunIds: string[] = [];
        const createdTranscriptIds: string[] = [];

        const execBypassSQL = async (stmt: string): Promise<void> => {
            if (isSQLServer(f.AdminProvider)) {
                await f.AdminProvider.ExecuteSQL(
                    stmt,
                    undefined,
                    MarkInternalRLSSessionStampSkip({ description: 'PS7 admin SQL', ignoreLogging: true }, 'ddl-or-non-tx'),
                    undefined
                );
            } else if (isPostgreSQL(f.AdminProvider)) {
                await f.AdminProvider.DatabaseConnection.query(stmt);
            }
        };

        try {
            // Seed a NotetakerType owned by System
            const ntType = await byp.GetEntityObject<MJNotetakerTypeEntity>('MJ: Notetaker Types', f.SystemUser);
            ntType.NewRecord();
            ntType.Code = `PS7Test_${tag}`;
            ntType.Name = `PS7 Test Type ${tag}`;
            ntType.DriverClass = 'StandardNotetaker';
            ntType.IsActive = true;
            Assert(await ntType.Save(), `PS7: seed NotetakerType failed: ${ntType.LatestResult?.CompleteMessage ?? ''}`);
            createdTypeIds.push(ntType.ID);

            // Seed two Participants-scoped transcripts owned by UserA (txA1 and txA2) + runs + segments
            const seedTranscriptWithRunAndSegment = async (label: string) => {
                const tx = await byp.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', f.SystemUser);
                tx.NewRecord();
                tx.OwnerUserID = f.UserA.ID;
                tx.SourceKind = 'Notetaker';
                tx.VisibilityScope = 'Participants';
                tx.Status = 'Ready';
                tx.Title = `PS7 ${label} ${tag}`;
                Assert(await tx.Save(), `PS7: seed ${label} transcript failed: ${tx.LatestResult?.CompleteMessage ?? ''}`);
                createdTranscriptIds.push(tx.ID);

                const run = await byp.GetEntityObject<MJTranscriptionRunEntity>('MJ: Transcription Runs', f.SystemUser);
                run.NewRecord();
                run.TranscriptID = tx.ID;
                run.RunNumber = 1;
                run.RunKind = 'Initial';
                run.ExecutionLocation = 'Cloud';
                run.Status = 'Completed';
                Assert(await run.Save(), `PS7: seed ${label} run failed: ${run.LatestResult?.CompleteMessage ?? ''}`);
                createdRunIds.push(run.ID);

                tx.ActiveTranscriptionRunID = run.ID;
                Assert(await tx.Save(), `PS7: set ActiveTranscriptionRunID on ${label} failed: ${tx.LatestResult?.CompleteMessage ?? ''}`);

                const seg = await byp.GetEntityObject<MJTranscriptSegmentEntity>('MJ: Transcript Segments', f.SystemUser);
                seg.NewRecord();
                seg.TranscriptID = tx.ID;
                seg.TranscriptionRunID = run.ID;
                seg.Sequence = 0;
                seg.StartMs = 0;
                seg.EndMs = 1500;
                seg.AudioChannel = 'Mixed';
                seg.Text = `Confidential ${label} utterance ${tag}`;
                seg.IsFinal = true;
                Assert(await seg.Save(), `PS7: seed ${label} segment failed: ${seg.LatestResult?.CompleteMessage ?? ''}`);
                createdSegmentIds.push(seg.ID);

                return { tx, run, seg };
            };

            const a1 = await seedTranscriptWithRunAndSegment('A1');
            const a2 = await seedTranscriptWithRunAndSegment('A2');

            // ── B1 End 1: UserB CANNOT create or update a NotetakerSession pointing TranscriptID to UserA's transcript ──
            const hijackCreate = await svc.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', f.UserB);
            hijackCreate.NewRecord();
            hijackCreate.OwnerUserID = f.UserB.ID;
            hijackCreate.NotetakerTypeID = ntType.ID;
            hijackCreate.TranscriptID = a1.tx.ID;
            hijackCreate.Status = 'Preparing';
            hijackCreate.VisibilityScope = 'Participants';
            hijackCreate.AudioRetentionPolicy = 'Delete After Transcription';
            hijackCreate.Title = `PS7 Hijack Create ${tag}`;
            const hijackCreateOk = await hijackCreate.Save();
            if (hijackCreateOk && hijackCreate.ID) {
                createdSessionIds.push(hijackCreate.ID);
            }
            Assert(
                !hijackCreateOk,
                'PS7 (B1): UserB was able to create a NotetakerSession pointing TranscriptID at UserA transcript!'
            );

            // Seed UserB's own unlinked session via System (OwnerUserID is server-managed on create),
            // verify UserB can update an owner-editable field (Title), then verify UserB CANNOT
            // link TranscriptID to UserA's transcript via BaseEntity.Save() OR raw SQL INSERT/UPDATE!
            const userBSessSeed = await byp.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', f.SystemUser);
            userBSessSeed.NewRecord();
            userBSessSeed.OwnerUserID = f.UserB.ID;
            userBSessSeed.NotetakerTypeID = ntType.ID;
            userBSessSeed.TranscriptID = null;
            userBSessSeed.Status = 'Preparing';
            userBSessSeed.VisibilityScope = 'Participants';
            userBSessSeed.AudioRetentionPolicy = 'Delete After Transcription';
            userBSessSeed.Title = `PS7 UserB Unlinked ${tag}`;
            Assert(await userBSessSeed.Save(), `PS7 (B1): seed UserB unlinked session failed: ${userBSessSeed.LatestResult?.CompleteMessage ?? ''}`);
            createdSessionIds.push(userBSessSeed.ID);

            const userBSess = await svc.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', f.UserB);
            Assert(await userBSess.Load(userBSessSeed.ID), 'PS7 (B1): UserB must be able to load own unlinked NotetakerSession');
            userBSess.Title = `PS7 UserB Renamed ${tag}`;
            Assert(await userBSess.Save(), `PS7 (B1): UserB owner Title update should succeed: ${userBSess.LatestResult?.CompleteMessage ?? ''}`);

            userBSess.TranscriptID = a1.tx.ID;
            const hijackUpdateOk = await userBSess.Save();
            Assert(
                !hijackUpdateOk,
                'PS7 (B1): UserB was able to update own NotetakerSession.TranscriptID to point at UserA transcript!'
            );

            // Raw-SQL B1 DB-layer verification (bypassing BaseEntity validation) under non-bypass UserB stamp:
            const isPGNS = isPostgreSQL(svc);
            const coreSchemaNS = svc.ConfigData.MJCoreSchemaName || '__mj';
            const nsTbl = isPGNS ? `"${coreSchemaNS}"."NotetakerSession"` : `[${coreSchemaNS}].[NotetakerSession]`;
            const uuidSql = isPGNS ? 'gen_random_uuid()' : 'NEWID()';
            let rawHijackInsErr: unknown = null;
            try {
                await svc.ExecuteSQL(
                    `INSERT INTO ${nsTbl} (${svc.QuoteIdentifier('ID')}, ${svc.QuoteIdentifier('OwnerUserID')}, ${svc.QuoteIdentifier('NotetakerTypeID')}, ${svc.QuoteIdentifier('TranscriptID')}, ${svc.QuoteIdentifier('Status')}, ${svc.QuoteIdentifier('VisibilityScope')}, ${svc.QuoteIdentifier('AudioRetentionPolicy')}, ${svc.QuoteIdentifier('Title')}) ` +
                    `VALUES (${uuidSql}, '${EscapeSQLString(f.UserB.ID)}', '${EscapeSQLString(ntType.ID)}', '${EscapeSQLString(a1.tx.ID)}', 'Preparing', 'Participants', 'Delete After Transcription', 'PS7 Raw Hijack')`,
                    undefined,
                    { description: 'PS7 B1 raw SQL INSERT hijack', isMutation: true, ignoreLogging: true },
                    f.UserB
                );
            } catch (err) {
                rawHijackInsErr = err;
            }
            AssertRLSBlockOrTriggerRejection(rawHijackInsErr, isPGNS, 'PS7 (B1) raw SQL NotetakerSession INSERT TranscriptID hijack');

            try {
                await svc.ExecuteSQL(
                    `UPDATE ${nsTbl} SET ${svc.QuoteIdentifier('TranscriptID')} = '${EscapeSQLString(a1.tx.ID)}' WHERE ${idCol} = '${EscapeSQLString(userBSessSeed.ID)}'`,
                    undefined,
                    { description: 'PS7 B1 raw SQL UPDATE hijack', isMutation: true, ignoreLogging: true },
                    f.UserB
                );
            } catch (err) {
                AssertRLSBlockOrTriggerRejection(err, isPGNS, 'PS7 (B1) raw SQL NotetakerSession UPDATE TranscriptID hijack');
            }
            const afterRawUpd = await byp.ExecuteSQL<{ TranscriptID: string | null }>(
                `SELECT ${svc.QuoteIdentifier('TranscriptID')} AS ${svc.QuoteIdentifier('TranscriptID')} FROM ${nsTbl} WHERE ${idCol} = '${EscapeSQLString(userBSessSeed.ID)}'`,
                undefined,
                { description: 'PS7 B1 verify TranscriptID unchanged', ignoreLogging: true },
                f.SystemUser
            );
            AssertEqual(
                afterRawUpd[0]?.TranscriptID ?? null,
                null,
                'PS7 (B1): raw SQL UPDATE modified NotetakerSession.TranscriptID to UserA transcript!'
            );

            // ── B1 End 2: Even if a mismatched-owner session (OwnerUserID=UserB, TranscriptID=a2.tx.ID) exists with UserB CanRead=1,
            //    UserB MUST still read 0 rows from Transcript, TranscriptionRun, and TranscriptSegment! ──
            const mismatchedSess = await byp.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', f.SystemUser);
            mismatchedSess.NewRecord();
            mismatchedSess.OwnerUserID = f.UserB.ID;
            mismatchedSess.NotetakerTypeID = ntType.ID;
            mismatchedSess.TranscriptID = a2.tx.ID;
            mismatchedSess.Status = 'Preparing';
            mismatchedSess.VisibilityScope = 'Participants';
            mismatchedSess.AudioRetentionPolicy = 'Delete After Transcription';
            mismatchedSess.Title = `PS7 Mismatched Owner ${tag}`;
            Assert(await mismatchedSess.Save(), `PS7 (B1): admin seed mismatched session failed: ${mismatchedSess.LatestResult?.CompleteMessage ?? ''}`);
            createdSessionIds.push(mismatchedSess.ID);

            const mismatchPart = await byp.GetEntityObject<MJNotetakerSessionParticipantEntity>(
                'MJ: Notetaker Session Participants',
                f.SystemUser
            );
            mismatchPart.NewRecord();
            mismatchPart.NotetakerSessionID = mismatchedSess.ID;
            mismatchPart.UserID = f.UserB.ID;
            mismatchPart.DisplayName = 'User B Self-Grant';
            mismatchPart.Role = 'Attendee';
            mismatchPart.CanRead = true;
            Assert(await mismatchPart.Save(), `PS7 (B1): admin seed mismatched participant failed: ${mismatchPart.LatestResult?.CompleteMessage ?? ''}`);
            createdParticipantIds.push(mismatchPart.ID);

            const leakedTx = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwTranscripts')} WHERE ${idCol} = '${EscapeSQLString(a2.tx.ID)}'`,
                undefined,
                { description: 'PS7 B1 mismatched transcript check', ignoreLogging: true },
                f.UserB
            );
            AssertEqual(leakedTx.length, 0, 'PS7 (B1): UserB read UserA transcript via mismatched-owner session!');

            const leakedRuns = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwTranscriptionRuns')} WHERE ${idCol} = '${EscapeSQLString(a2.run.ID)}'`,
                undefined,
                { description: 'PS7 B1 mismatched run check', ignoreLogging: true },
                f.UserB
            );
            AssertEqual(leakedRuns.length, 0, 'PS7 (B1): UserB read UserA transcription run via mismatched-owner session!');

            const leakedSegs = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwTranscriptSegments')} WHERE ${idCol} = '${EscapeSQLString(a2.seg.ID)}'`,
                undefined,
                { description: 'PS7 B1 mismatched segment check', ignoreLogging: true },
                f.UserB
            );
            AssertEqual(leakedSegs.length, 0, 'PS7 (B1): UserB read UserA transcript segment via mismatched-owner session!');

            // Positive control: UserA's OWN session linked to a1.tx.ID with UserB CanRead=1 DOES allow UserB to read a1
            const legitSess = await byp.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', f.SystemUser);
            legitSess.NewRecord();
            legitSess.OwnerUserID = f.UserA.ID;
            legitSess.NotetakerTypeID = ntType.ID;
            legitSess.TranscriptID = a1.tx.ID;
            legitSess.Status = 'Preparing';
            legitSess.VisibilityScope = 'Participants';
            legitSess.AudioRetentionPolicy = 'Delete After Transcription';
            legitSess.Title = `PS7 Legit Owner ${tag}`;
            Assert(await legitSess.Save(), `PS7 (B1): seed legit session failed: ${legitSess.LatestResult?.CompleteMessage ?? ''}`);
            createdSessionIds.push(legitSess.ID);

            const legitPart = await byp.GetEntityObject<MJNotetakerSessionParticipantEntity>(
                'MJ: Notetaker Session Participants',
                f.SystemUser
            );
            legitPart.NewRecord();
            legitPart.NotetakerSessionID = legitSess.ID;
            legitPart.UserID = f.UserB.ID;
            legitPart.DisplayName = 'User B Legit Attendee';
            legitPart.Role = 'Attendee';
            legitPart.CanRead = true;
            Assert(await legitPart.Save(), `PS7 (B1): seed legit participant failed: ${legitPart.LatestResult?.CompleteMessage ?? ''}`);
            createdParticipantIds.push(legitPart.ID);

            const legitTx = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwTranscripts')} WHERE ${idCol} = '${EscapeSQLString(a1.tx.ID)}'`,
                undefined,
                { description: 'PS7 B1 positive transcript check', ignoreLogging: true },
                f.UserB
            );
            AssertEqual(legitTx.length, 1, 'PS7 (B1): UserB should read UserA Participants transcript when authorized on UserA own session');

            // ── S5 DB constraints: composite FK, filtered unique index, Data length CHECK ──
            const isPGAdmin = !isSQLServer(f.AdminProvider);
            let crossRunErr: unknown = null;
            try {
                if (isSQLServer(f.AdminProvider)) {
                    await execBypassSQL(
                        `INSERT INTO [__mj].[TranscriptSegment] ([TranscriptID], [TranscriptionRunID], [Sequence], [StartMs], [EndMs], [AudioChannel], [Text]) ` +
                        `VALUES ('${EscapeSQLString(a2.tx.ID)}', '${EscapeSQLString(a1.run.ID)}', 99, 0, 100, N'Mixed', N'cross-transcript')`
                    );
                } else {
                    await execBypassSQL(
                        `INSERT INTO __mj."TranscriptSegment" ("TranscriptID", "TranscriptionRunID", "Sequence", "StartMs", "EndMs", "AudioChannel", "Text") ` +
                        `VALUES ('${EscapeSQLString(a2.tx.ID)}', '${EscapeSQLString(a1.run.ID)}', 99, 0, 100, 'Mixed', 'cross-transcript')`
                    );
                }
            } catch (err) {
                crossRunErr = err;
            }
            AssertSpecificSQLStateOrNumber(crossRunErr, isPGAdmin, [547], ['23503'], 'PS7 (S5) FK_TranscriptSegment_TranscriptionRun');

            let dupPartErr: unknown = null;
            try {
                if (isSQLServer(f.AdminProvider)) {
                    await execBypassSQL(
                        `INSERT INTO [__mj].[NotetakerSessionParticipant] ([NotetakerSessionID], [UserID], [DisplayName], [Role], [CanRead]) ` +
                        `VALUES ('${EscapeSQLString(legitSess.ID)}', '${EscapeSQLString(f.UserB.ID)}', N'Dup', N'Attendee', 0)`
                    );
                } else {
                    await execBypassSQL(
                        `INSERT INTO __mj."NotetakerSessionParticipant" ("NotetakerSessionID", "UserID", "DisplayName", "Role", "CanRead") ` +
                        `VALUES ('${EscapeSQLString(legitSess.ID)}', '${EscapeSQLString(f.UserB.ID)}', 'Dup', 'Attendee', FALSE)`
                    );
                }
            } catch (err) {
                dupPartErr = err;
            }
            AssertSpecificSQLStateOrNumber(dupPartErr, isPGAdmin, [2601, 2627], ['23505'], 'PS7 (S5) UX_NotetakerSessionParticipant_Session_User');

            let badLenErr: unknown = null;
            try {
                if (isSQLServer(f.AdminProvider)) {
                    await execBypassSQL(
                        `INSERT INTO [__mj].[NotetakerRecordingShard] ([NotetakerSessionID], [AudioChannel], [ShardIndex], [StartSample], [SampleCount], [Bytes], [Sha256], [Data], [RecordedAt]) ` +
                        `VALUES ('${EscapeSQLString(legitSess.ID)}', N'Mic', 0, 0, 100, 999, REPLICATE(N'a', 64), 0x01020304, SYSUTCDATETIME())`
                    );
                } else {
                    await execBypassSQL(
                        `INSERT INTO __mj."NotetakerRecordingShard" ("NotetakerSessionID", "AudioChannel", "ShardIndex", "StartSample", "SampleCount", "Bytes", "Sha256", "Data", "RecordedAt") ` +
                        `VALUES ('${EscapeSQLString(legitSess.ID)}', 'Mic', 0, 0, 100, 999, repeat('a', 64), decode('01020304', 'hex'), NOW())`
                    );
                }
            } catch (err) {
                badLenErr = err;
            }
            AssertSpecificSQLStateOrNumber(badLenErr, isPGAdmin, [547], ['23514'], 'PS7 (S5) CK_NotetakerRecordingShard_DataLength');

            // ── S6 Template Scope governance: UI can read Organization & create Personal, cannot create Organization/System ──
            const orgTpl = await byp.GetEntityObject<MJNotetakerTemplateEntity>('MJ: Notetaker Templates', f.SystemUser);
            orgTpl.NewRecord();
            orgTpl.Name = `PS7 Org Template ${tag}`;
            orgTpl.Scope = 'Organization';
            orgTpl.OwnerUserID = null;
            orgTpl.SectionsJSON = '[]';
            orgTpl.IsDefault = false;
            Assert(await orgTpl.Save(), `PS7 (S6): System seed org template failed: ${orgTpl.LatestResult?.CompleteMessage ?? ''}`);
            createdTemplateIds.push(orgTpl.ID);

            const readableOrg = await svc.ExecuteSQL<{ ID: string }>(
                `SELECT ${idCol} FROM ${quoteObj(svc, '__mj', 'vwNotetakerTemplates')} WHERE ${idCol} = '${EscapeSQLString(orgTpl.ID)}'`,
                undefined,
                { description: 'PS7 S6 org template read check', ignoreLogging: true },
                f.UserA
            );
            AssertEqual(readableOrg.length, 1, 'PS7 (S6): UI role must be able to read Organization templates');

            const uiPersonalTpl = await svc.GetEntityObject<MJNotetakerTemplateEntity>('MJ: Notetaker Templates', f.UserA);
            uiPersonalTpl.NewRecord();
            uiPersonalTpl.Name = `PS7 UserA Personal ${tag}`;
            uiPersonalTpl.Scope = 'Personal';
            uiPersonalTpl.OwnerUserID = f.UserA.ID;
            uiPersonalTpl.SectionsJSON = '[]';
            uiPersonalTpl.IsDefault = false;
            Assert(await uiPersonalTpl.Save(), `PS7 (S6): UI creating Personal template should succeed: ${uiPersonalTpl.LatestResult?.CompleteMessage ?? ''}`);
            createdTemplateIds.push(uiPersonalTpl.ID);

            const uiOrgAttempt = await svc.GetEntityObject<MJNotetakerTemplateEntity>('MJ: Notetaker Templates', f.UserA);
            uiOrgAttempt.NewRecord();
            uiOrgAttempt.Name = `PS7 Unauthorized Org ${tag}`;
            uiOrgAttempt.Scope = 'Organization';
            uiOrgAttempt.OwnerUserID = null;
            uiOrgAttempt.SectionsJSON = '[]';
            uiOrgAttempt.IsDefault = false;
            const uiOrgOk = await uiOrgAttempt.Save();
            if (uiOrgOk && uiOrgAttempt.ID) {
                createdTemplateIds.push(uiOrgAttempt.ID);
            }
            Assert(!uiOrgOk, 'PS7 (S6): UI role must NOT be able to create Organization-scope NotetakerTemplate');

            // ── S4 SQL Server live catalog digest tamper detection ──
            if (isSQLServer(f.AdminProvider)) {
                const cleanState = await f.AdminProvider.IntrospectLiveRLSEnforcementState();
                AssertEqual(
                    (cleanState.IntegrityViolationsByTable?.get('__mj.transcript') ?? []).length,
                    0,
                    `PS7 (S4): Expected 0 SQL Server integrity violations on __mj.transcript before tamper, got: ${JSON.stringify(cleanState.IntegrityViolationsByTable?.get('__mj.transcript'))}`
                );
                try {
                    await execBypassSQL(`ALTER SECURITY POLICY [__mj].[sp_rls_Transcript] WITH (STATE = OFF);`);
                    const tamperedState = await f.AdminProvider.IntrospectLiveRLSEnforcementState();
                    const violations = tamperedState.IntegrityViolationsByTable?.get('__mj.transcript') ?? [];
                    Assert(
                        violations.some(v => v.includes('is disabled')) && violations.some(v => v.includes('drifted from compiled digest')),
                        `PS7 (S4): Expected SQL Server introspection to catch disabled policy + digest drift on __mj.transcript, got: ${JSON.stringify(violations)}`
                    );
                } finally {
                    await execBypassSQL(`ALTER SECURITY POLICY [__mj].[sp_rls_Transcript] WITH (STATE = ON);`);
                }
                const restoredState = await f.AdminProvider.IntrospectLiveRLSEnforcementState();
                AssertEqual(
                    (restoredState.IntegrityViolationsByTable?.get('__mj.transcript') ?? []).length,
                    0,
                    'PS7 (S4): Expected 0 SQL Server integrity violations after restoring sp_rls_Transcript STATE = ON'
                );
            }
        } finally {
            // Reverse-FK cleanup using admin bypass SQL so nothing lingers on either dialect
            const delById = async (table: string, ids: readonly string[]): Promise<void> => {
                if (ids.length === 0) return;
                const list = ids.map(id => `'${EscapeSQLString(id)}'`).join(',');
                await execBypassSQL(`DELETE FROM ${quoteObj(f.AdminProvider, '__mj', table)} WHERE ${idCol} IN (${list})`).catch(() => undefined);
            };
            await delById('NotetakerSessionParticipant', createdParticipantIds);
            await delById('NotetakerSession', createdSessionIds);
            await delById('TranscriptSegment', createdSegmentIds);
            if (createdTranscriptIds.length > 0) {
                const txList = createdTranscriptIds.map(id => `'${EscapeSQLString(id)}'`).join(',');
                const activeCol = f.AdminProvider.QuoteIdentifier('ActiveTranscriptionRunID');
                await execBypassSQL(
                    `UPDATE ${quoteObj(f.AdminProvider, '__mj', 'Transcript')} SET ${activeCol} = NULL WHERE ${idCol} IN (${txList})`
                ).catch(() => undefined);
            }
            await delById('TranscriptionRun', createdRunIds);
            await delById('Transcript', createdTranscriptIds);
            await delById('NotetakerTemplate', createdTemplateIds);
            await delById('NotetakerType', createdTypeIds);
        }
    });
}

export const Phase1bSensitiveRLSChecks: readonly NamedCheck[] = [
    {
        Id: 'phase1b-sensitive-rls.PS1',
        Name: 'PS1: (deterministic) Master Plan §9 Frozen Test 1 across all 14 sensitive entities and all 9 read paths',
        RequiresMutation: true,
        Fn: CheckPS1FrozenTest1All14EntitiesAll9Paths,
    },
    {
        Id: 'phase1b-sensitive-rls.PS2',
        Name: 'PS2: (deterministic) Frozen Tests 2 & 3 — unstamped reads 0 rows across all 14 entities & interleaved pool isolation',
        RequiresMutation: true,
        Fn: CheckPS2UnstampedZeroAndInterleavedCorePool,
    },
    {
        Id: 'phase1b-sensitive-rls.PS3',
        Name: 'PS3: (deterministic) Frozen Test 5 — write isolation through stored procedures & permitted write readback',
        RequiresMutation: true,
        Fn: CheckPS3WriteIsolationAndPermittedReadback,
    },
    {
        Id: 'phase1b-sensitive-rls.PS4',
        Name: 'PS4: (deterministic) Frozen Test 6 — dual-DB App-vs-DB parity harness across all 14 entities and 9 personas',
        RequiresMutation: true,
        Fn: CheckPS4DualDBParityHarnessAll14EntitiesAllPersonas,
    },
    {
        Id: 'phase1b-sensitive-rls.PS5',
        Name: 'PS5: (deterministic) Zero core Application filters & base-view feedback stored queries under mode=sensitive',
        RequiresMutation: true,
        Fn: CheckPS5ZeroCoreAppFiltersAndFeedbackQueriesOnViews,
    },
    {
        Id: 'phase1b-sensitive-rls.PS6',
        Name: 'PS6: (deterministic) System role exemption on non-bypass login & forbidden RLS object caller-SQL refusal',
        RequiresMutation: true,
        Fn: CheckPS6SystemRoleAndCallerSqlHardening,
    },
    {
        Id: 'phase1b-sensitive-rls.PS7',
        Name: 'PS7: (deterministic) Transcript & Notetaker dual-DB RLS isolation, cross-owner session link refusal, S5 constraints & S6 template scope',
        RequiresMutation: true,
        Fn: CheckPS7TranscriptAndNotetakerSecurity,
    },
];

for (const check of Phase1bSensitiveRLSChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
