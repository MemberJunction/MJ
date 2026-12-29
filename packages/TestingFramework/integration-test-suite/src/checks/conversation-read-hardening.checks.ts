/**
 * conversation-read-hardening.checks.ts — 'conversation-read-hardening' bundle (CRH1–CRH13).
 *
 * End-to-end live-database verification of conversation read authorization, child-entity
 * isolation, feedback-query scoping, single-record reads, count/paging accuracy, role grants
 * and support audit logging, mention gating, anchored thread write authorization, and
 * PostgreSQL caller-SQL session-mutator refusal. Also verifies Unicode message handling
 * and the SQL Server create permission check's input declaration.
 *
 * Runs identically against SQL Server and PostgreSQL. Creates isolated throwaway users and
 * conversation fixtures in Setup and cleans them up in Teardown.
 */
import {
    CompositeKey,
    RunQuery,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import { PurgeSoftDeletedTestConversations } from './rls-test-assertions.helpers.js';
import { AssertMessageBindings, ObserveMessageBindings, type MessageBindings } from './conversation-message-bindings.helpers.js';
import {
    BUILT_IN_COMMENT_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    DispatchConversationMentionNotifications,
    ResourcePermissionEngine,
    type MJAgentChannelEntity,
    type MJAgentChannelParticipantEntity,
    type MJAIAgentEntity,
    type MJAIModalityEntity,
    type MJArtifactEntity,
    type MJArtifactTypeEntity,
    type MJArtifactVersionEntity,
    type MJCommentEntity,
    type MJConversationArtifactEntity,
    type MJConversationBranchEntity,
    type MJConversationDetailArtifactEntity,
    type MJConversationDetailAttachmentEntity,
    type MJConversationDetailEntity,
    type MJConversationDetailRatingEntity,
    type MJConversationEntity,
    type MJFieldSuggestionEntity,
    type MJListEntity,
    type MJProjectEntity,
    type MJQueryEntity,
    type MJResourcePermissionEntity,
    type MJRoleEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    AttachSupportComplianceAccessContext,
    GetConversationAnchoredPreResolutionStats,
    ResetAnchoredOverflowLogForTest,
    ResetConversationAnchoredPreResolutionStats,
    RunWithConversationReadSecurityCache,
    SetAnchoredPrecomputeLimit,
} from '@memberjunction/core-entities-server';
import {
    GenericDatabaseProvider,
    UserCache,
} from '@memberjunction/generic-database-provider';
import { EscapeSQLString } from '@memberjunction/global';
import {
    Assert,
    IntegrationCheckRegistry,
    type BundleLifecycle,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';

const RUN_TAG = `crh-${Date.now().toString(36)}`;
const UNIQUE_SECRET_TOKEN = `CRH_PRIVATE_TOKEN_${RUN_TAG}`;

interface CrhFixtures {
    UserA: UserInfo;
    UserB: UserInfo;
    UserC: UserInfo;
    UserDevOnly: UserInfo;
    UserFeedbackReviewer: UserInfo | null;
    UserSupport: UserInfo | null;
    UserRecordIds: string[];
    UserRoleIds: string[];
    ConversationAId: string;
    DetailAId: string;
    DetailABindings: MessageBindings | null;
    AttachmentAId: string | null;
    DetailArtifactAId: string | null;
    DetailRatingAId: string | null;
    ConversationArtifactAId: string | null;
    BranchAId: string | null;
    ArtifactAId: string | null;
    ArtifactVersionAId: string | null;
    AnchoredConvAId: string | null;
    CommentAId: string | null;
    SuggestionAId: string | null;
    LinkedUnanchoredConvAId: string | null;
    ExpiredShareConvAId: string | null;
    ExpiredSharePermId: string | null;
    ExtraQueryIds: string[];
    NotificationIdsToClean: string[];
}

let fixtures: CrhFixtures | null = null;

function requireFixtures(): CrhFixtures {
    if (!fixtures) {
        throw new Error('conversation-read-hardening fixtures were not initialized by Setup');
    }
    return fixtures;
}

async function lookupRoleByName(ctx: IntegrationCheckContext, roleName: string): Promise<MJRoleEntity | null> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<MJRoleEntity>(
        {
            EntityName: 'MJ: Roles',
            ExtraFilter: `Name='${EscapeSQLString(roleName)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        ctx.User,
    );
    return res.Success && res.Results.length > 0 ? res.Results[0] : null;
}

async function createTestUser(
    ctx: IntegrationCheckContext,
    emailPrefix: string,
    roleEntities: ReadonlyArray<MJRoleEntity>,
    createdUserIds: string[],
    createdUserRoleIds: string[],
): Promise<string> {
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `CRH ${emailPrefix} ${RUN_TAG}`;
    userEntity.FirstName = 'CRH';
    userEntity.LastName = emailPrefix;
    userEntity.Email = `${emailPrefix}.${RUN_TAG}@crh.integration.test`;
    userEntity.Type = 'User';
    userEntity.IsActive = true;
    const saved = await userEntity.Save();
    Assert(saved, `Failed to create test user ${emailPrefix}: ${userEntity.LatestResult?.CompleteMessage ?? 'unknown'}`);
    createdUserIds.push(userEntity.ID);

    for (const role of roleEntities) {
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        ur.NewRecord();
        ur.UserID = userEntity.ID;
        ur.RoleID = role.ID;
        const urSaved = await ur.Save();
        Assert(urSaved, `Failed to assign role ${role.Name} to ${emailPrefix}: ${ur.LatestResult?.CompleteMessage ?? 'unknown'}`);
        createdUserRoleIds.push(ur.ID);
    }
    return userEntity.ID;
}

async function safeDelete(ctx: IntegrationCheckContext, entityName: string, id: string | null | undefined): Promise<void> {
    if (!id) return;
    try {
        const entity = await ctx.Provider.GetEntityObject(entityName, ctx.User);
        if (await entity.InnerLoad(CompositeKey.FromID(id))) {
            await entity.Delete();
        }
        // F1 / B2 (R6): Physically purge soft-deleted test Conversation rows + their children so subsequent
        // parent teardown deletes (MJ: Projects, MJ: Users) do not fail on foreign-key constraints.
        if (
            (entityName === 'MJ: Conversations' ||
                entityName === 'MJ: Agent Channels' ||
                entityName === 'MJ: Comments' ||
                entityName === 'MJ: Field Suggestions') &&
            ctx.Provider instanceof GenericDatabaseProvider
        ) {
            const schema = ctx.Provider.ConfigData.MJCoreSchemaName || '__mj';
            const isPG = ctx.Provider.PlatformKey === 'postgresql';
            const idCol = ctx.Provider.QuoteIdentifier('ID');
            const delCol = ctx.Provider.QuoteIdentifier('__mj_DeletedAt');
            await PurgeSoftDeletedTestConversations(
                ctx.Provider,
                ctx.User,
                isPG,
                schema,
                `${idCol} = '${EscapeSQLString(id)}' AND ${delCol} IS NOT NULL`
            );
        }
    } catch {
        // Best-effort cleanup in teardown
    }
}

const lifecycle: BundleLifecycle = {
    async Setup(ctx: IntegrationCheckContext): Promise<void> {
        const uiRole = await lookupRoleByName(ctx, 'UI');
        const devRole = await lookupRoleByName(ctx, 'Developer');
        const feedbackRole = await lookupRoleByName(ctx, 'Feedback Reviewer');
        const supportRole = await lookupRoleByName(ctx, 'Support & Compliance');
        Assert(uiRole !== null, 'UI role must exist in database');
        Assert(devRole !== null, 'Developer role must exist in database');

        const userRecordIds: string[] = [];
        const userRoleIds: string[] = [];

        const userAId = await createTestUser(ctx, 'user-a', [uiRole!], userRecordIds, userRoleIds);
        const userBId = await createTestUser(ctx, 'user-b', [uiRole!], userRecordIds, userRoleIds);
        const userCId = await createTestUser(ctx, 'user-c', [uiRole!], userRecordIds, userRoleIds);
        const userDevId = await createTestUser(ctx, 'dev-only', [devRole!], userRecordIds, userRoleIds);
        const userFeedbackId = feedbackRole
            ? await createTestUser(ctx, 'feedback-rev', [uiRole!, feedbackRole], userRecordIds, userRoleIds)
            : null;
        const userSupportId = supportRole
            ? await createTestUser(ctx, 'support-comp', [supportRole], userRecordIds, userRoleIds)
            : null;

        await UserCache.Instance.Refresh(ctx.Provider as unknown as GenericDatabaseProvider);

        const resolveCachedUser = (id: string): UserInfo => {
            const found = UserCache.Instance.Users.find((u) => u.ID.toLowerCase() === id.toLowerCase());
            Assert(found !== undefined, `Expected user ${id} in UserCache after refresh`);
            return found!;
        };

        const userA = resolveCachedUser(userAId);
        const userB = resolveCachedUser(userBId);
        const userC = resolveCachedUser(userCId);
        const userDevOnly = resolveCachedUser(userDevId);
        const userFeedbackReviewer = userFeedbackId ? resolveCachedUser(userFeedbackId) : null;
        const userSupport = userSupportId ? resolveCachedUser(userSupportId) : null;

        // 1. Ordinary private conversation + rated message owned by A
        const convA = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', userA);
        convA.NewRecord();
        convA.UserID = userA.ID;
        convA.Name = `Private Conv ${UNIQUE_SECRET_TOKEN}`;
        convA.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
        Assert(await convA.Save(), `Failed to save convA: ${convA.LatestResult?.CompleteMessage ?? 'unknown'}`);

        const detailA = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', userA);
        detailA.NewRecord();
        detailA.ConversationID = convA.ID;
        detailA.UserID = userA.ID;
        detailA.Role = 'User';
        detailA.Message = `Confidential text ${UNIQUE_SECRET_TOKEN}`;
        detailA.UserRating = 9;
        detailA.UserFeedback = `Feedback note ${UNIQUE_SECRET_TOKEN}`;
        // Observe this existing write, but assert in CRH13 after Setup publishes the cleanup IDs.
        const saveDetail = async (): Promise<void> => {
            Assert(await detailA.Save(), 'Failed to save detailA');
        };
        let detailABindings: MessageBindings | null = null;
        if (ctx.Provider instanceof GenericDatabaseProvider && ctx.Provider.PlatformKey === 'sqlserver') {
            detailABindings = await ObserveMessageBindings(ctx.Provider, detailA.Message, saveDetail);
        } else {
            await saveDetail();
        }

        // 2. Child records under convA / detailA
        let artifactAId: string | null = null;
        let artifactVersionAId: string | null = null;
        let detailArtifactAId: string | null = null;
        let conversationArtifactAId: string | null = null;
        let attachmentAId: string | null = null;
        let detailRatingAId: string | null = null;
        let branchAId: string | null = null;

        // Find a valid Artifact Type for test artifact
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const artTypeRes = await rv.RunView<MJArtifactTypeEntity>(
            { EntityName: 'MJ: Artifact Types', MaxRows: 1, ResultType: 'entity_object' },
            ctx.User,
        );
        if (artTypeRes.Success && artTypeRes.Results.length > 0) {
            const art = await ctx.Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', userA);
            art.NewRecord();
            art.Name = `Artifact ${RUN_TAG}`;
            art.TypeID = artTypeRes.Results[0].ID;
            art.UserID = userA.ID;
            art.Visibility = 'Always';
            if (await art.Save()) {
                artifactAId = art.ID;
                const ver = await ctx.Provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', userA);
                ver.NewRecord();
                ver.ArtifactID = art.ID;
                ver.VersionNumber = 1;
                ver.UserID = userA.ID;
                ver.Content = `Artifact content ${UNIQUE_SECRET_TOKEN}`;
                if (await ver.Save()) {
                    artifactVersionAId = ver.ID;

                    const cda = await ctx.Provider.GetEntityObject<MJConversationDetailArtifactEntity>(
                        'MJ: Conversation Detail Artifacts',
                        ctx.User,
                    );
                    cda.NewRecord();
                    cda.ConversationDetailID = detailA.ID;
                    cda.ArtifactVersionID = ver.ID;
                    cda.Direction = 'Output';
                    if (await cda.Save()) {
                        detailArtifactAId = cda.ID;
                    }

                    const ca = await ctx.Provider.GetEntityObject<MJConversationArtifactEntity>(
                        'MJ: Conversation Artifacts',
                        ctx.User,
                    );
                    ca.NewRecord();
                    ca.ConversationID = convA.ID;
                    ca.ArtifactTypeID = artTypeRes.Results[0].ID;
                    ca.Name = `ConvArtifact ${RUN_TAG}`;
                    ca.SharingScope = 'None';
                    if (await ca.Save()) {
                        conversationArtifactAId = ca.ID;
                    }
                }
            }
        }

        const modRes = await rv.RunView<MJAIModalityEntity>(
            { EntityName: 'MJ: AI Modalities', MaxRows: 1, ResultType: 'entity_object' },
            ctx.User,
        );
        if (modRes.Success && modRes.Results.length > 0) {
            const att = await ctx.Provider.GetEntityObject<MJConversationDetailAttachmentEntity>(
                'MJ: Conversation Detail Attachments',
                ctx.User,
            );
            att.NewRecord();
            att.ConversationDetailID = detailA.ID;
            att.ModalityID = modRes.Results[0].ID;
            att.FileName = `secret-${RUN_TAG}.txt`;
            att.MimeType = 'text/plain';
            att.FileSizeBytes = 12;
            att.InlineData = Buffer.from('secret-bytes').toString('base64');
            if (await att.Save()) {
                attachmentAId = att.ID;
            }
        }

        const rating = await ctx.Provider.GetEntityObject<MJConversationDetailRatingEntity>(
            'MJ: Conversation Detail Ratings',
            ctx.User,
        );
        rating.NewRecord();
        rating.ConversationDetailID = detailA.ID;
        rating.UserID = userA.ID;
        rating.Rating = 10;
        rating.Comments = `Private rating ${UNIQUE_SECRET_TOKEN}`;
        if (await rating.Save()) {
            detailRatingAId = rating.ID;
        }

        const branch = await ctx.Provider.GetEntityObject<MJConversationBranchEntity>(
            'MJ: Conversation Branches',
            userA,
        );
        branch.NewRecord();
        branch.ConversationID = convA.ID;
        branch.UserID = userA.ID;
        branch.Name = `Private Branch ${RUN_TAG}`;
        branch.Kind = 'Fork';
        if (await branch.Save()) {
            branchAId = branch.ID;
        }

        // 3. Anchored comment + field suggestion owned by A on MJ: Users (a record C can read)
        const usersEntity = ctx.Provider.EntityByName('MJ: Users');
        let anchoredConvAId: string | null = null;
        let commentAId: string | null = null;
        let suggestionAId: string | null = null;
        let linkedUnanchoredConvAId: string | null = null;
        let expiredShareConvAId: string | null = null;
        let expiredSharePermId: string | null = null;

        if (usersEntity) {
            const anchored = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
            anchored.NewRecord();
            anchored.UserID = userA.ID;
            anchored.Name = `Anchored Thread ${RUN_TAG}`;
            anchored.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
            anchored.LinkedEntityID = usersEntity.ID;
            anchored.LinkedRecordID = userA.ID;
            anchored.AnchorType = 'Record';
            anchored.AnchorMetadataObject = {
                anchorDisplayName: 'User Record',
                restrictedFields: ['Email'],
            };
            if (await anchored.Save()) {
                anchoredConvAId = anchored.ID;
            }

            // IS-A MJ: Comments owned by A (private conversation without public anchor)
            const comment = await ctx.Provider.GetEntityObject<MJCommentEntity>('MJ: Comments', ctx.User);
            comment.NewRecord();
            comment.UserID = userA.ID;
            comment.Name = `Private Comment ${RUN_TAG}`;
            comment.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
            comment.CommentTypeID = BUILT_IN_COMMENT_TYPE_IDS.COMMENT;
            comment.LinkedEntityID = null;
            comment.LinkedRecordID = null;
            comment.AnchorType = null;
            if (await comment.Save()) {
                commentAId = comment.ID;
            }

            // Linked-but-unanchored conversation (like a routine conversation) owned by A
            const linkedUnanchored = await ctx.Provider.GetEntityObject<MJConversationEntity>(
                'MJ: Conversations',
                ctx.User,
            );
            linkedUnanchored.NewRecord();
            linkedUnanchored.UserID = userA.ID;
            linkedUnanchored.Name = `Linked Unanchored ${RUN_TAG}`;
            linkedUnanchored.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
            linkedUnanchored.LinkedEntityID = usersEntity.ID;
            linkedUnanchored.LinkedRecordID = userA.ID;
            linkedUnanchored.AnchorType = null;
            if (await linkedUnanchored.Save()) {
                linkedUnanchoredConvAId = linkedUnanchored.ID;
            }
        }

        // Expired share conversation owned by A, shared to C with EndSharingAt in the past
        const expiredConv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
        expiredConv.NewRecord();
        expiredConv.UserID = userA.ID;
        expiredConv.Name = `Expired Share ${RUN_TAG}`;
        expiredConv.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
        if (await expiredConv.Save()) {
            expiredShareConvAId = expiredConv.ID;
            const perm = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>(
                'MJ: Resource Permissions',
                userA,
            );
            perm.NewRecord();
            perm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
            perm.ResourceRecordID = expiredConv.ID;
            perm.Type = 'User';
            perm.UserID = userC.ID;
            perm.PermissionLevel = 'View';
            perm.Status = 'Approved';
            perm.EndSharingAt = new Date(Date.now() - 3_600_000);
            if (await perm.Save()) {
                expiredSharePermId = perm.ID;
            }
        }

        fixtures = {
            UserA: userA,
            UserB: userB,
            UserC: userC,
            UserDevOnly: userDevOnly,
            UserFeedbackReviewer: userFeedbackReviewer,
            UserSupport: userSupport,
            UserRecordIds: userRecordIds,
            UserRoleIds: userRoleIds,
            ConversationAId: convA.ID,
            DetailAId: detailA.ID,
            DetailABindings: detailABindings,
            AttachmentAId: attachmentAId,
            DetailArtifactAId: detailArtifactAId,
            DetailRatingAId: detailRatingAId,
            ConversationArtifactAId: conversationArtifactAId,
            BranchAId: branchAId,
            ArtifactAId: artifactAId,
            ArtifactVersionAId: artifactVersionAId,
            AnchoredConvAId: anchoredConvAId,
            CommentAId: commentAId,
            SuggestionAId: suggestionAId,
            LinkedUnanchoredConvAId: linkedUnanchoredConvAId,
            ExpiredShareConvAId: expiredShareConvAId,
            ExpiredSharePermId: expiredSharePermId,
            ExtraQueryIds: [],
            NotificationIdsToClean: [],
        };
    },

    async Teardown(ctx: IntegrationCheckContext): Promise<void> {
        if (!fixtures) return;
        const f = fixtures;
        fixtures = null;

        for (const qId of f.ExtraQueryIds) {
            await safeDelete(ctx, 'MJ: Queries', qId);
        }
        for (const nId of f.NotificationIdsToClean) {
            await safeDelete(ctx, 'MJ: User Notifications', nId);
        }
        await safeDelete(ctx, 'MJ: Resource Permissions', f.ExpiredSharePermId);
        await safeDelete(ctx, 'MJ: Conversation Detail Attachments', f.AttachmentAId);
        await safeDelete(ctx, 'MJ: Conversation Detail Artifacts', f.DetailArtifactAId);
        await safeDelete(ctx, 'MJ: Conversation Detail Ratings', f.DetailRatingAId);
        await safeDelete(ctx, 'MJ: Conversation Artifacts', f.ConversationArtifactAId);
        await safeDelete(ctx, 'MJ: Conversation Branches', f.BranchAId);
        await safeDelete(ctx, 'MJ: Conversation Details', f.DetailAId);
        await safeDelete(ctx, 'MJ: Artifact Versions', f.ArtifactVersionAId);
        await safeDelete(ctx, 'MJ: Artifacts', f.ArtifactAId);
        await safeDelete(ctx, 'MJ: Field Suggestions', f.SuggestionAId);
        await safeDelete(ctx, 'MJ: Comments', f.CommentAId);
        await safeDelete(ctx, 'MJ: Conversations', f.AnchoredConvAId);
        await safeDelete(ctx, 'MJ: Conversations', f.LinkedUnanchoredConvAId);
        await safeDelete(ctx, 'MJ: Conversations', f.ExpiredShareConvAId);
        await safeDelete(ctx, 'MJ: Conversations', f.ConversationAId);

        for (const urId of f.UserRoleIds) {
            await safeDelete(ctx, 'MJ: User Roles', urId);
        }
        // F1 / B2 (R6): MJ: Conversations uses true MJ Core soft-delete (__mj_DeletedAt, CascadeDeletes=false),
        // so purge soft-deleted test conversations + children before deleting temporary User rows.
        if (ctx.Provider instanceof GenericDatabaseProvider) {
            const coreSchema = ctx.Provider.ConfigData.MJCoreSchemaName || '__mj';
            const isPG = ctx.Provider.Dialect.PlatformKey === 'postgresql';
            for (const uId of f.UserRecordIds) {
                await PurgeSoftDeletedTestConversations(
                    ctx.Provider,
                    ctx.User,
                    isPG,
                    coreSchema,
                    `${ctx.Provider.QuoteIdentifier('UserID')} = '${EscapeSQLString(uId)}' AND ${ctx.Provider.QuoteIdentifier('__mj_DeletedAt')} IS NOT NULL`
                );
            }
        }
        for (const uId of f.UserRecordIds) {
            await safeDelete(ctx, 'MJ: Users', uId);
        }
    },
};

export const ConversationReadHardeningChecks: NamedCheck[] = [
    {
        Id: 'conversation-read-hardening.CRH1',
        Name: 'CRH1: Non-owner UI user cannot read another user ordinary MJ: Conversation Details via RunView (filtered or unfiltered)',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rv = RunView.FromMetadataProvider(ctx.Provider);

            const filtered = await rv.RunView<{ ID: string; ConversationID: string }>(
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: `ConversationID='${EscapeSQLString(f.ConversationAId)}'`,
                    ResultType: 'simple',
                },
                f.UserB,
            );
            Assert(filtered.Success, `RunView filtered failed: ${filtered.ErrorMessage}`);
            Assert(
                filtered.Results.length === 0,
                `Expected 0 Conversation Details for non-owner B with ConversationID filter, got ${filtered.Results.length}`,
            );

            const unfiltered = await rv.RunView<{ ID: string; ConversationID: string }>(
                {
                    EntityName: 'MJ: Conversation Details',
                    ResultType: 'simple',
                },
                f.UserB,
            );
            Assert(unfiltered.Success, `RunView unfiltered failed: ${unfiltered.ErrorMessage}`);
            const leaked = unfiltered.Results.filter(
                (r) => r.ConversationID?.toLowerCase() === f.ConversationAId.toLowerCase(),
            );
            Assert(
                leaked.length === 0,
                `Expected 0 of A's Conversation Details in unfiltered RunView for B, got ${leaked.length}`,
            );
        },
    },
    {
        Id: 'conversation-read-hardening.CRH2',
        Name: 'CRH2: Non-owner UI user cannot read another user conversation child records (Attachments, Detail Artifacts, Ratings, Conversation Artifacts, Branches)',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rv = RunView.FromMetadataProvider(ctx.Provider);

            const checks: Array<{ entity: string; filter: string; targetId: string | null }> = [
                {
                    entity: 'MJ: Conversation Detail Attachments',
                    filter: `ConversationDetailID='${EscapeSQLString(f.DetailAId)}'`,
                    targetId: f.AttachmentAId,
                },
                {
                    entity: 'MJ: Conversation Detail Artifacts',
                    filter: `ConversationDetailID='${EscapeSQLString(f.DetailAId)}'`,
                    targetId: f.DetailArtifactAId,
                },
                {
                    entity: 'MJ: Conversation Detail Ratings',
                    filter: `ConversationDetailID='${EscapeSQLString(f.DetailAId)}'`,
                    targetId: f.DetailRatingAId,
                },
                {
                    entity: 'MJ: Conversation Artifacts',
                    filter: `ConversationID='${EscapeSQLString(f.ConversationAId)}'`,
                    targetId: f.ConversationArtifactAId,
                },
                {
                    entity: 'MJ: Conversation Branches',
                    filter: `ConversationID='${EscapeSQLString(f.ConversationAId)}'`,
                    targetId: f.BranchAId,
                },
            ];

            for (const c of checks) {
                Assert(c.targetId !== null, `Fixture record for ${c.entity} must be created in Setup`);
                const res = await rv.RunView<{ ID: string }>(
                    { EntityName: c.entity, ExtraFilter: c.filter, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(res.Success, `RunView on ${c.entity} failed: ${res.ErrorMessage}`);
                Assert(
                    res.Results.length === 0,
                    `Expected 0 rows for non-owner B on ${c.entity}, got ${res.Results.length}`,
                );

                const unfiltered = await rv.RunView<{ ID: string }>(
                    { EntityName: c.entity, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(unfiltered.Success, `Unfiltered RunView on ${c.entity} failed: ${unfiltered.ErrorMessage}`);
                const leaked = unfiltered.Results.filter((r) => r.ID?.toLowerCase() === c.targetId!.toLowerCase());
                Assert(leaked.length === 0, `Unfiltered RunView on ${c.entity} leaked A's row to B`);
            }
        },
    },
    {
        Id: 'conversation-read-hardening.CRH3',
        Name: 'CRH3: ListConversationDetailFeedback and Stats scope to caller own conversations unless caller holds Feedback Reviewer role',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rq = new RunQuery();

            // B (UI only) must NOT see A's rated message or stats
            const resB = await rq.RunQuery(
                {
                    QueryName: 'ListConversationDetailFeedback',
                    CategoryPath: 'MJ/Conversations',
                    Parameters: { SearchText: UNIQUE_SECRET_TOKEN },
                },
                f.UserB,
            );
            Assert(resB.Success, `ListConversationDetailFeedback failed for B: ${resB.ErrorMessage}`);
            Assert(
                resB.Results.length === 0,
                `Expected 0 feedback rows for non-owner UI user B, got ${resB.Results.length}`,
            );

            const statsB = await rq.RunQuery(
                {
                    QueryName: 'ListConversationDetailFeedbackStats',
                    CategoryPath: 'MJ/Conversations',
                    Parameters: { SearchText: UNIQUE_SECRET_TOKEN },
                },
                f.UserB,
            );
            Assert(statsB.Success, `ListConversationDetailFeedbackStats failed for B: ${statsB.ErrorMessage}`);
            const totalB = Number((statsB.Results[0] as Record<string, unknown> | undefined)?.['Total'] ?? 0);
            Assert(totalB === 0, `Expected Total=0 in feedback stats for non-owner UI user B, got ${totalB}`);

            // A (owner) sees A's own rating
            const resA = await rq.RunQuery(
                {
                    QueryName: 'ListConversationDetailFeedback',
                    CategoryPath: 'MJ/Conversations',
                    Parameters: { SearchText: UNIQUE_SECRET_TOKEN },
                },
                f.UserA,
            );
            Assert(resA.Success, `ListConversationDetailFeedback failed for A: ${resA.ErrorMessage}`);
            Assert(resA.Results.length === 1, `Expected 1 own feedback row for A, got ${resA.Results.length}`);

            // Feedback Reviewer sees A's rating
            Assert(f.UserFeedbackReviewer !== null, 'Feedback Reviewer role must exist and have a test user');
            const resF = await rq.RunQuery(
                {
                    QueryName: 'ListConversationDetailFeedback',
                    CategoryPath: 'MJ/Conversations',
                    Parameters: { SearchText: UNIQUE_SECRET_TOKEN },
                },
                f.UserFeedbackReviewer!,
            );
            Assert(resF.Success, `ListConversationDetailFeedback failed for Feedback Reviewer: ${resF.ErrorMessage}`);
            Assert(
                resF.Results.length === 1,
                `Expected 1 feedback row for Feedback Reviewer, got ${resF.Results.length}`,
            );
        },
    },
    {
        Id: 'conversation-read-hardening.CRH4',
        Name: 'CRH4: Single-record Load() on Details, Comments, Attachments, and Branches and GetEntityRecordName deny non-owner B',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();

            const detailAsB = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>(
                'MJ: Conversation Details',
                f.UserB,
            );
            Assert(!(await detailAsB.Load(f.DetailAId)), 'Non-owner B must not Load A conversation detail');

            if (f.CommentAId) {
                const commentAsB = await ctx.Provider.GetEntityObject<MJCommentEntity>('MJ: Comments', f.UserB);
                Assert(!(await commentAsB.Load(f.CommentAId)), 'Non-owner B must not Load A private comment');
            }

            if (f.AttachmentAId) {
                const attAsB = await ctx.Provider.GetEntityObject<MJConversationDetailAttachmentEntity>(
                    'MJ: Conversation Detail Attachments',
                    f.UserB,
                );
                Assert(!(await attAsB.Load(f.AttachmentAId)), 'Non-owner B must not Load A attachment');
            }

            if (f.BranchAId) {
                const branchAsB = await ctx.Provider.GetEntityObject<MJConversationBranchEntity>(
                    'MJ: Conversation Branches',
                    f.UserB,
                );
                Assert(!(await branchAsB.Load(f.BranchAId)), 'Non-owner B must not Load A branch');
            }

            const convNameAsB = await ctx.Provider.GetEntityRecordName(
                'MJ: Conversations',
                CompositeKey.FromID(f.ConversationAId),
                f.UserB,
            );
            Assert(!convNameAsB, `Expected empty record name for non-owner B, got '${convNameAsB}'`);
        },
    },
    {
        Id: 'conversation-read-hardening.CRH5',
        Name: 'CRH5: count_only and paged TotalRowCount never leak hidden conversations or messages to non-owner B',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rv = RunView.FromMetadataProvider(ctx.Provider);

            const privateConvCount = await rv.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `UserID='${EscapeSQLString(f.UserA.ID)}' AND AnchorType IS NULL`,
                    ResultType: 'count_only',
                },
                f.UserB,
            );
            Assert(privateConvCount.Success, `count_only on private Conversations failed: ${privateConvCount.ErrorMessage}`);
            Assert(
                privateConvCount.TotalRowCount === 0,
                `Expected count_only TotalRowCount=0 for B on A's private conversations, got ${privateConvCount.TotalRowCount}`,
            );

            // A also owns 1 anchored conversation on MJ: Users (which B can read via UI role).
            // Exact SQL count_only must count ONLY that 1 readable anchored conversation, hiding all 4 private ones.
            const allAConvCount = await rv.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `UserID='${EscapeSQLString(f.UserA.ID)}'`,
                    ResultType: 'count_only',
                },
                f.UserB,
            );
            Assert(allAConvCount.Success, `count_only on all A Conversations failed: ${allAConvCount.ErrorMessage}`);
            const expectedReadableA = f.AnchoredConvAId ? 1 : 0;
            Assert(
                allAConvCount.TotalRowCount === expectedReadableA,
                `Expected count_only TotalRowCount=${expectedReadableA} for B on A's conversations, got ${allAConvCount.TotalRowCount}`,
            );

            const detailCount = await rv.RunView(
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: `Message LIKE '%${EscapeSQLString(UNIQUE_SECRET_TOKEN)}%'`,
                    ResultType: 'count_only',
                },
                f.UserB,
            );
            Assert(detailCount.Success, `count_only on Details failed: ${detailCount.ErrorMessage}`);
            Assert(
                detailCount.TotalRowCount === 0,
                `Expected count_only TotalRowCount=0 for B on A's message text, got ${detailCount.TotalRowCount}`,
            );

            const paged = await rv.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `UserID='${EscapeSQLString(f.UserA.ID)}' AND AnchorType IS NULL`,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                f.UserB,
            );
            Assert(paged.Success, `Paged RunView failed: ${paged.ErrorMessage}`);
            Assert(
                paged.Results.length === 0 && (paged.TotalRowCount ?? 0) === 0,
                `Paged TotalRowCount (${paged.TotalRowCount}) and Results (${paged.Results.length}) must be 0 for B on A's private conversations`,
            );
        },
    },
    {
        Id: 'conversation-read-hardening.CRH6',
        Name: 'CRH6: Developer default conversation grants removed, role-less protected queries refused, and Support & Compliance reads are audited',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const platformKey = (ctx.Provider as unknown as GenericDatabaseProvider).PlatformKey;

            // 1. Developer-only user has no default CanRead on MJ: Conversations / MJ: Conversation Details
            const convEntity = ctx.Provider.EntityByName('MJ: Conversations');
            const detailEntity = ctx.Provider.EntityByName('MJ: Conversation Details');
            Assert(convEntity !== undefined && detailEntity !== undefined, 'Conversation entities must exist');
            Assert(
                !convEntity!.GetUserPermisions(f.UserDevOnly).CanRead,
                'Developer-only role must not have default Read permission on MJ: Conversations',
            );
            Assert(
                !detailEntity!.GetUserPermisions(f.UserDevOnly).CanRead,
                'Developer-only role must not have default Read permission on MJ: Conversation Details',
            );

            // 2. Role-less Approved query reading vwConversationDetails is refused for UI user B
            const q = await ctx.Provider.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
            q.NewRecord();
            q.Name = `CRH Protected Query ${RUN_TAG}`;
            q.Status = 'Approved';
            q.SQL =
                platformKey === 'postgresql'
                    ? 'SELECT "ID" FROM __mj."vwConversationDetails"'
                    : 'SELECT ID FROM [__mj].[vwConversationDetails]';
            Assert(await q.Save(), `Failed to save test query: ${q.LatestResult?.CompleteMessage ?? 'unknown'}`);
            f.ExtraQueryIds.push(q.ID);

            const rq = new RunQuery();
            const qRes = await rq.RunQuery({ QueryID: q.ID }, f.UserB);
            Assert(!qRes.Success, 'Role-less Approved query reading vwConversationDetails must be refused for UI user B');

            // 3. Support & Compliance role can read A's private conversation and records an MJ: Audit Logs entry
            Assert(f.UserSupport !== null, 'Support & Compliance role must exist and have a test user');
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const supRes = await rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID='${EscapeSQLString(f.ConversationAId)}'`,
                    ResultType: 'simple',
                },
                f.UserSupport!,
            );
            Assert(supRes.Success, `Support & Compliance read failed: ${supRes.ErrorMessage}`);
            Assert(
                supRes.Results.length === 1,
                `Expected Support & Compliance to read A's conversation, got ${supRes.Results.length} rows`,
            );

            const auditRes = await rv.RunView<{ ID: string; RecordID: string; UserID: string }>(
                {
                    EntityName: 'MJ: Audit Logs',
                    ExtraFilter: `UserID='${EscapeSQLString(f.UserSupport!.ID)}' AND RecordID='${EscapeSQLString(f.ConversationAId)}'`,
                    ResultType: 'simple',
                },
                ctx.User,
            );
            Assert(auditRes.Success, `Audit log query failed: ${auditRes.ErrorMessage}`);
            Assert(
                auditRes.Results.length >= 1,
                'Support & Compliance cross-user conversation read must record an MJ: Audit Logs entry',
            );
        },
    },
    {
        Id: 'conversation-read-hardening.CRH7',
        Name: 'CRH7: Mentions in linked-unanchored conversations and expired-share conversations deliver 0 notifications',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const mentionC = `@{"type":"user","id":"${f.UserC.ID}","name":"User C"}`;

            if (f.LinkedUnanchoredConvAId) {
                const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
                Assert(await conv.Load(f.LinkedUnanchoredConvAId), 'Failed to load linked-unanchored conv');
                const delivered = await DispatchConversationMentionNotifications({
                    Provider: ctx.Provider,
                    ContextUser: f.UserA,
                    ConversationID: conv.ID,
                    ConversationDetailID: f.DetailAId,
                    AuthorUserID: f.UserA.ID,
                    Message: `Ping ${mentionC} from routine thread`,
                    Conversation: conv,
                });
                Assert(delivered === 0, `Expected 0 notifications for linked-unanchored mention, got ${delivered}`);
            }

            if (f.ExpiredShareConvAId) {
                const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
                Assert(await conv.Load(f.ExpiredShareConvAId), 'Failed to load expired-share conv');
                const delivered = await DispatchConversationMentionNotifications({
                    Provider: ctx.Provider,
                    ContextUser: f.UserA,
                    ConversationID: conv.ID,
                    ConversationDetailID: f.DetailAId,
                    AuthorUserID: f.UserA.ID,
                    Message: `Ping ${mentionC} on expired share`,
                    Conversation: conv,
                });
                Assert(delivered === 0, `Expected 0 notifications for expired-share mention, got ${delivered}`);
            }
        },
    },
    {
        Id: 'conversation-read-hardening.CRH8',
        Name: 'CRH8: Non-author reader-commenter C cannot strip restrictedFields or rewrite A anchored conversation',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            Assert(f.AnchoredConvAId !== null, 'Anchored conversation fixture must exist');

            const convAsC = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserC);
            const loaded = await convAsC.Load(f.AnchoredConvAId!);
            if (loaded) {
                convAsC.AnchorMetadataObject = { anchorDisplayName: 'User Record' };
                const saved = await convAsC.Save();
                Assert(!saved, 'Non-author C must be refused when stripping restrictedFields from A anchored thread');
            }
            // Verify restrictedFields is still intact in DB
            const verify = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
            Assert(await verify.Load(f.AnchoredConvAId!), 'Anchored conversation must remain loadable');
            Assert(
                Array.isArray(verify.AnchorMetadataObject?.restrictedFields) &&
                    verify.AnchorMetadataObject!.restrictedFields.includes('Email'),
                'restrictedFields must remain intact after unauthorized save attempt',
            );
        },
    },
    {
        Id: 'conversation-read-hardening.CRH9',
        Name: 'CRH9: PostgreSQL caller SQL refuses set_config (verified on PG; SQL Server dialect verified via EXEC refusal)',
        RequiresMutation: false,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const rq = new RunQuery();
            const platformKey = (ctx.Provider as unknown as GenericDatabaseProvider).PlatformKey;
            const sql =
                platformKey === 'postgresql'
                    ? "SELECT set_config('mj.user_id', '00000000-0000-0000-0000-000000000001', true) AS X"
                    : "EXEC sp_set_session_context @key = N'mj.user_id', @value = N'00000000-0000-0000-0000-000000000001'";
            const res = await rq.ExecuteFromSpec({ SQL: sql, MaxRows: 1 }, ctx.User);
            Assert(!res.Success, `Caller SQL session-mutator must be refused on ${platformKey}`);
        },
    },
    {
        Id: 'conversation-read-hardening.CRH10',
        Name: 'CRH10: Positive controls — owner, active View-share, folder inheritance, agent-channel participant, anchored comment reader, and Field Suggestion accept',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const PROJECTS_RESOURCE_TYPE_ID = '88D0DF27-AF8F-43AC-9EC4-2AC314F49355';
            const cleanup: Array<[string, string]> = [];

            const refreshPermEngine = async (): Promise<void> => {
                const engine = ResourcePermissionEngine.GetProviderInstance<ResourcePermissionEngine>(
                    ctx.Provider,
                    ResourcePermissionEngine,
                ) as ResourcePermissionEngine;
                await engine.Config(true, ctx.User);
            };

            try {
                // 1. Owner positive control: User A reads own conversation via RunView + Load() and own Conversation Details
                const ownConvView = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `ID='${EscapeSQLString(f.ConversationAId)}'`,
                        ResultType: 'simple',
                    },
                    f.UserA,
                );
                Assert(ownConvView.Success && ownConvView.Results.length === 1, 'Owner A must read own conversation via RunView');
                const ownConvLoad = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
                Assert(await ownConvLoad.Load(f.ConversationAId), 'Owner A must load own conversation by ID');
                const ownDetails = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Conversation Details',
                        ExtraFilter: `ConversationID='${EscapeSQLString(f.ConversationAId)}'`,
                        ResultType: 'simple',
                    },
                    f.UserA,
                );
                Assert(ownDetails.Success && ownDetails.Results.length >= 1, 'Owner A must read own Conversation Details');

                // 2. Active View-share recipient inside share window: A shares conv to B, B reads conv + details
                const sharedConv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
                sharedConv.NewRecord();
                sharedConv.UserID = f.UserA.ID;
                sharedConv.Name = `CRH10 Active Share ${RUN_TAG}`;
                sharedConv.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
                Assert(await sharedConv.Save(), `Failed to save sharedConv: ${sharedConv.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Conversations', sharedConv.ID]);

                const sharedDetail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
                sharedDetail.NewRecord();
                sharedDetail.ConversationID = sharedConv.ID;
                sharedDetail.UserID = f.UserA.ID;
                sharedDetail.Role = 'User';
                sharedDetail.Message = `Shared body ${RUN_TAG}`;
                Assert(await sharedDetail.Save(), `Failed to save sharedDetail: ${sharedDetail.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Conversation Details', sharedDetail.ID]);

                const sharePerm = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', f.UserA);
                sharePerm.NewRecord();
                sharePerm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
                sharePerm.ResourceRecordID = sharedConv.ID;
                sharePerm.Type = 'User';
                sharePerm.UserID = f.UserB.ID;
                sharePerm.PermissionLevel = 'View';
                sharePerm.Status = 'Approved';
                sharePerm.StartSharingAt = new Date(Date.now() - 3_600_000);
                sharePerm.EndSharingAt = new Date(Date.now() + 3_600_000);
                Assert(await sharePerm.Save(), `Failed to save sharePerm: ${sharePerm.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Resource Permissions', sharePerm.ID]);
                await refreshPermEngine();

                const bSharedView = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversations', ExtraFilter: `ID='${EscapeSQLString(sharedConv.ID)}'`, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(bSharedView.Success && bSharedView.Results.length === 1, 'Active View-share recipient B must read shared conversation via RunView');
                const bSharedLoad = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserB);
                Assert(await bSharedLoad.Load(sharedConv.ID), 'Active View-share recipient B must Load() shared conversation');
                const bSharedDetails = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversation Details', ExtraFilter: `ConversationID='${EscapeSQLString(sharedConv.ID)}'`, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(bSharedDetails.Success && bSharedDetails.Results.length === 1, 'Active View-share recipient B must read shared Conversation Details');

                // 3. Folder inheritance: top-level conv with inheritFolderAccess=true in a readable folder
                //    (Public folder OwnerUserID=null on both DBs; plus private shared folder via MJ: Resource Permissions on SQL Server)
                const publicFolder = await ctx.Provider.GetEntityObject<MJProjectEntity>('MJ: Projects', ctx.User);
                publicFolder.NewRecord();
                publicFolder.Name = `CRH10 Public Folder ${RUN_TAG}`;
                publicFolder.OwnerUserID = null;
                Assert(await publicFolder.Save(), `Failed to save publicFolder: ${publicFolder.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Projects', publicFolder.ID]);

                const pubFolderConv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
                pubFolderConv.NewRecord();
                pubFolderConv.UserID = f.UserA.ID;
                pubFolderConv.Name = `CRH10 Public Folder Conv ${RUN_TAG}`;
                pubFolderConv.ProjectID = publicFolder.ID;
                pubFolderConv.AdditionalData = JSON.stringify({ inheritFolderAccess: true });
                pubFolderConv.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
                Assert(await pubFolderConv.Save(), `Failed to save pubFolderConv: ${pubFolderConv.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Conversations', pubFolderConv.ID]);

                const pubFolderDetail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
                pubFolderDetail.NewRecord();
                pubFolderDetail.ConversationID = pubFolderConv.ID;
                pubFolderDetail.UserID = f.UserA.ID;
                pubFolderDetail.Role = 'User';
                pubFolderDetail.Message = `Public folder inherited message ${RUN_TAG}`;
                Assert(await pubFolderDetail.Save(), `Failed to save pubFolderDetail: ${pubFolderDetail.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Conversation Details', pubFolderDetail.ID]);

                const bPubFolderView = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversations', ExtraFilter: `ID='${EscapeSQLString(pubFolderConv.ID)}'`, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(bPubFolderView.Success && bPubFolderView.Results.length === 1, 'User B must read conversation inheriting public folder access');
                const bPubFolderDetails = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversation Details', ExtraFilter: `ConversationID='${EscapeSQLString(pubFolderConv.ID)}'`, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(bPubFolderDetails.Success && bPubFolderDetails.Results.length === 1, 'User B must read details inheriting public folder access');

                if ((ctx.Provider as unknown as GenericDatabaseProvider).PlatformKey !== 'postgresql') {
                    const folder = await ctx.Provider.GetEntityObject<MJProjectEntity>('MJ: Projects', f.UserA);
                    folder.NewRecord();
                    folder.Name = `CRH10 Shared Folder ${RUN_TAG}`;
                    folder.OwnerUserID = f.UserA.ID;
                    Assert(await folder.Save(), `Failed to save folder: ${folder.LatestResult?.CompleteMessage ?? ''}`);
                    cleanup.push(['MJ: Projects', folder.ID]);

                    const folderPerm = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', f.UserA);
                    folderPerm.NewRecord();
                    folderPerm.ResourceTypeID = PROJECTS_RESOURCE_TYPE_ID;
                    folderPerm.ResourceRecordID = folder.ID;
                    folderPerm.Type = 'User';
                    folderPerm.UserID = f.UserB.ID;
                    folderPerm.PermissionLevel = 'View';
                    folderPerm.Status = 'Approved';
                    Assert(await folderPerm.Save(), `Failed to save folderPerm: ${folderPerm.LatestResult?.CompleteMessage ?? ''}`);
                    cleanup.push(['MJ: Resource Permissions', folderPerm.ID]);
                    await refreshPermEngine();

                    const folderConv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
                    folderConv.NewRecord();
                    folderConv.UserID = f.UserA.ID;
                    folderConv.Name = `CRH10 Inherited Conv ${RUN_TAG}`;
                    folderConv.ProjectID = folder.ID;
                    folderConv.AdditionalData = JSON.stringify({ inheritFolderAccess: true });
                    folderConv.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
                    Assert(await folderConv.Save(), `Failed to save folderConv: ${folderConv.LatestResult?.CompleteMessage ?? ''}`);
                    cleanup.push(['MJ: Conversations', folderConv.ID]);

                    const folderDetail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
                    folderDetail.NewRecord();
                    folderDetail.ConversationID = folderConv.ID;
                    folderDetail.UserID = f.UserA.ID;
                    folderDetail.Role = 'User';
                    folderDetail.Message = `Folder inherited message ${RUN_TAG}`;
                    Assert(await folderDetail.Save(), `Failed to save folderDetail: ${folderDetail.LatestResult?.CompleteMessage ?? ''}`);
                    cleanup.push(['MJ: Conversation Details', folderDetail.ID]);

                    const bFolderView = await rv.RunView<{ ID: string }>(
                        { EntityName: 'MJ: Conversations', ExtraFilter: `ID='${EscapeSQLString(folderConv.ID)}'`, ResultType: 'simple' },
                        f.UserB,
                    );
                    Assert(bFolderView.Success && bFolderView.Results.length === 1, 'Folder-share recipient B must read inheriting conversation');
                    const bFolderDetails = await rv.RunView<{ ID: string }>(
                        { EntityName: 'MJ: Conversation Details', ExtraFilter: `ConversationID='${EscapeSQLString(folderConv.ID)}'`, ResultType: 'simple' },
                        f.UserB,
                    );
                    Assert(bFolderDetails.Success && bFolderDetails.Results.length === 1, 'Folder-share recipient B must read inheriting Conversation Details');
                }

                // 4. Agent-channel participant: enroll B in an Agent Channel, B reads channel + details
                const agentRes = await rv.RunView<MJAIAgentEntity>(
                    { EntityName: 'MJ: AI Agents', MaxRows: 1, ResultType: 'entity_object' },
                    ctx.User,
                );
                Assert(agentRes.Success && agentRes.Results.length > 0, 'At least one MJ: AI Agents row must exist for channel test');
                const channel = await ctx.Provider.GetEntityObject<MJAgentChannelEntity>('MJ: Agent Channels', ctx.User);
                channel.NewRecord();
                channel.UserID = f.UserA.ID;
                channel.Name = `CRH10 Agent Channel ${RUN_TAG}`;
                channel.Topic = `CRH10 Topic ${RUN_TAG}`;
                channel.ChannelStatus = 'Open';
                channel.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.AGENT_CHANNEL;
                Assert(await channel.Save(), `Failed to save channel: ${channel.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Agent Channels', channel.ID]);

                const participant = await ctx.Provider.GetEntityObject<MJAgentChannelParticipantEntity>('MJ: Agent Channel Participants', ctx.User);
                participant.NewRecord();
                participant.AgentChannelID = channel.ID;
                participant.UserID = f.UserB.ID;
                participant.AgentID = agentRes.Results[0].ID;
                participant.Role = 'Participant';
                Assert(await participant.Save(), `Failed to save channel participant: ${participant.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Agent Channel Participants', participant.ID]);

                const channelDetail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserB);
                channelDetail.NewRecord();
                channelDetail.ConversationID = channel.ID;
                channelDetail.UserID = f.UserB.ID;
                channelDetail.Role = 'User';
                channelDetail.Message = `Agent channel message ${RUN_TAG}`;
                Assert(await channelDetail.Save(), `Failed to save channelDetail: ${channelDetail.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Conversation Details', channelDetail.ID]);

                const bChannelView = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversations', ExtraFilter: `ID='${EscapeSQLString(channel.ID)}'`, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(bChannelView.Success && bChannelView.Results.length === 1, 'Enrolled agent-channel participant B must read channel');
                const bChannelDetails = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversation Details', ExtraFilter: `ConversationID='${EscapeSQLString(channel.ID)}'`, ResultType: 'simple' },
                    f.UserB,
                );
                Assert(bChannelDetails.Success && bChannelDetails.Results.length === 1, 'Enrolled agent-channel participant B must read channel details');

                // 5. Reader of an anchored record comment: C reads non-restricted comment anchored to a readable record
                const usersEntity = ctx.Provider.EntityByName('MJ: Users');
                Assert(usersEntity !== undefined, 'MJ: Users entity must exist');
                const pubComment = await ctx.Provider.GetEntityObject<MJCommentEntity>('MJ: Comments', ctx.User);
                pubComment.NewRecord();
                pubComment.UserID = f.UserA.ID;
                pubComment.Name = `CRH10 Anchored Comment ${RUN_TAG}`;
                pubComment.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
                pubComment.CommentTypeID = BUILT_IN_COMMENT_TYPE_IDS.COMMENT;
                pubComment.LinkedEntityID = usersEntity!.ID;
                pubComment.LinkedRecordID = f.UserA.ID;
                pubComment.AnchorType = 'Record';
                pubComment.AnchorMetadata = JSON.stringify({ anchorDisplayName: 'User Record' });
                Assert(await pubComment.Save(), `Failed to save pubComment: ${pubComment.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Comments', pubComment.ID]);

                const pubCommentDetail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
                pubCommentDetail.NewRecord();
                pubCommentDetail.ConversationID = pubComment.ID;
                pubCommentDetail.UserID = f.UserA.ID;
                pubCommentDetail.Role = 'User';
                pubCommentDetail.Message = `Anchored comment text ${RUN_TAG}`;
                Assert(await pubCommentDetail.Save(), `Failed to save pubCommentDetail: ${pubCommentDetail.LatestResult?.CompleteMessage ?? ''}`);
                cleanup.push(['MJ: Conversation Details', pubCommentDetail.ID]);

                const cCommentView = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Comments', ExtraFilter: `ID='${EscapeSQLString(pubComment.ID)}'`, ResultType: 'simple' },
                    f.UserC,
                );
                Assert(cCommentView.Success && cCommentView.Results.length === 1, 'Reader C must read anchored record comment');
                const cCommentDetails = await rv.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversation Details', ExtraFilter: `ConversationID='${EscapeSQLString(pubComment.ID)}'`, ResultType: 'simple' },
                    f.UserC,
                );
                Assert(cCommentDetails.Success && cCommentDetails.Results.length === 1, 'Reader C must read anchored record comment details');

                // 6. Field Suggestion accept: A proposes and accepts a Field Suggestion on a writable record (MJ: Lists.Description)
                const listsEntity = ctx.Provider.EntityByName('MJ: Lists');
                Assert(listsEntity !== undefined, 'MJ: Lists entity must exist');
                const origCommentsConfigDesc = Object.getOwnPropertyDescriptor(listsEntity!, 'CommentsConfig');
                Object.defineProperty(listsEntity!, 'CommentsConfig', {
                    value: {
                        ...(listsEntity!.CommentsConfig ?? {}),
                        AllowedCommentTypes: ['COMMENT', 'FIELD_SUGGESTION'],
                    },
                    configurable: true,
                });
                try {
                    const targetList = await ctx.Provider.GetEntityObject<MJListEntity>('MJ: Lists', f.UserA);
                    targetList.NewRecord();
                    targetList.UserID = f.UserA.ID;
                    targetList.EntityID = usersEntity!.ID;
                    targetList.Name = `CRH10 Suggestion Target ${RUN_TAG}`;
                    targetList.Description = 'Initial description';
                    Assert(await targetList.Save(), `Failed to save targetList: ${targetList.LatestResult?.CompleteMessage ?? ''}`);
                    cleanup.push(['MJ: Lists', targetList.ID]);

                    const suggestion = await ctx.Provider.GetEntityObject<MJFieldSuggestionEntity>('MJ: Field Suggestions', f.UserA);
                    suggestion.NewRecord();
                    suggestion.UserID = f.UserA.ID;
                    suggestion.Name = `CRH10 Field Suggestion ${RUN_TAG}`;
                    suggestion.LinkedEntityID = listsEntity!.ID;
                    suggestion.LinkedRecordID = targetList.ID;
                    suggestion.AnchorType = 'Field';
                    suggestion.AnchorKey = 'Description';
                    suggestion.SuggestedValue = `Accepted description ${RUN_TAG}`;
                    suggestion.Source = 'Person';
                    suggestion.Confidence = 0.95;
                    Assert(await suggestion.Save(), `Failed to save pending Field Suggestion: ${suggestion.LatestResult?.CompleteMessage ?? ''}`);
                    cleanup.push(['MJ: Field Suggestions', suggestion.ID]);

                    suggestion.Outcome = 'Accepted';
                    Assert(await suggestion.Save(), `Failed to accept Field Suggestion: ${suggestion.LatestResult?.CompleteMessage ?? ''}`);

                    const reloadedList = await ctx.Provider.GetEntityObject<MJListEntity>('MJ: Lists', f.UserA);
                    Assert(await reloadedList.Load(targetList.ID), 'Target list must reload after Field Suggestion accept');
                    Assert(
                        reloadedList.Description === `Accepted description ${RUN_TAG}`,
                        `Expected Field Suggestion accept to update Description, got '${reloadedList.Description}'`,
                    );
                } finally {
                    if (origCommentsConfigDesc) {
                        Object.defineProperty(listsEntity!, 'CommentsConfig', origCommentsConfigDesc);
                    } else {
                        delete (listsEntity as unknown as Record<string, unknown>)['CommentsConfig'];
                    }
                }
            } finally {
                for (let i = cleanup.length - 1; i >= 0; i--) {
                    await safeDelete(ctx, cleanup[i][0], cleanup[i][1]);
                }
                await refreshPermEngine();
            }
        },
    },
    {
        Id: 'conversation-read-hardening.CRH11',
        Name: 'CRH11: Exact count_only above UserViewMaxRows, 3-page TotalRowCount, late-sorting unfiltered pages, and scoped/batched Support & Compliance audit',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const batchTag = `CRH11_${RUN_TAG}`;
            const createdConvIds: string[] = [];
            const convEntity = ctx.Provider.EntityByName('MJ: Conversations');
            Assert(convEntity !== undefined, 'MJ: Conversations entity must exist');
            const originalUserViewMaxRows = convEntity!.UserViewMaxRows;

            try {
                // Create 12 conversations for A sorting FIRST ('000_...') and 2 for B sorting LAST ('ZZZ_...')
                for (let i = 0; i < 12; i++) {
                    const c = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
                    c.NewRecord();
                    c.UserID = f.UserA.ID;
                    c.Name = `000_${batchTag}_A_${String(i).padStart(2, '0')}`;
                    c.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
                    Assert(await c.Save(), `Failed to save A pagination conv ${i}: ${c.LatestResult?.CompleteMessage ?? ''}`);
                    createdConvIds.push(c.ID);
                }
                const bOwnedIds: string[] = [];
                for (let i = 0; i < 2; i++) {
                    const c = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserB);
                    c.NewRecord();
                    c.UserID = f.UserB.ID;
                    c.Name = `ZZZ_${batchTag}_B_${String(i).padStart(2, '0')}`;
                    c.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
                    Assert(await c.Save(), `Failed to save B pagination conv ${i}: ${c.LatestResult?.CompleteMessage ?? ''}`);
                    createdConvIds.push(c.ID);
                    bOwnedIds.push(c.ID);
                }

                // 1. Item 1: Exact count_only ABOVE UserViewMaxRows (lower UserViewMaxRows temporarily to 5 in memory)
                Object.defineProperty(convEntity!, 'UserViewMaxRows', { value: 5, configurable: true, writable: true });
                const countRes = await rv.RunView(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `Name LIKE '000_${EscapeSQLString(batchTag)}_A_%'`,
                        ResultType: 'count_only',
                    },
                    f.UserA,
                );
                Assert(countRes.Success, `count_only failed: ${countRes.ErrorMessage}`);
                Assert(
                    countRes.TotalRowCount === 12,
                    `Expected exact count_only TotalRowCount=12 above UserViewMaxRows=5, got ${countRes.TotalRowCount}`,
                );
                Object.defineProperty(convEntity!, 'UserViewMaxRows', {
                    value: originalUserViewMaxRows,
                    configurable: true,
                    writable: true,
                });

                // 2. Item 2: Owner with 3 pages gets true TotalRowCount=12 on every page and all 12 distinct rows
                const seenA = new Set<string>();
                for (const startRow of [0, 4, 8]) {
                    const page = await rv.RunView<{ ID: string; Name: string }>(
                        {
                            EntityName: 'MJ: Conversations',
                            ExtraFilter: `Name LIKE '000_${EscapeSQLString(batchTag)}_A_%'`,
                            OrderBy: 'Name ASC',
                            MaxRows: 4,
                            StartRow: startRow,
                            ResultType: 'simple',
                        },
                        f.UserA,
                    );
                    Assert(page.Success, `Page startRow=${startRow} failed: ${page.ErrorMessage}`);
                    Assert(
                        page.Results.length === 4,
                        `Expected 4 rows on page startRow=${startRow}, got ${page.Results.length}`,
                    );
                    Assert(
                        page.TotalRowCount === 12,
                        `Expected true TotalRowCount=12 on page startRow=${startRow}, got ${page.TotalRowCount}`,
                    );
                    for (const row of page.Results) {
                        seenA.add(row.ID.toLowerCase());
                    }
                }
                Assert(seenA.size === 12, `Expected 12 unique rows across 3 pages, got ${seenA.size}`);

                // 3. Item 3: Paged read by B where 12 of A's rows ('000_...') sort BEFORE B's 2 rows ('ZZZ_...')
                //    returns BOTH of B's rows on page 1 with exact TotalRowCount=2 (never short/empty pages)
                const bBatchPage = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `Name LIKE '%${EscapeSQLString(batchTag)}%'`,
                        OrderBy: 'Name ASC',
                        MaxRows: 2,
                        StartRow: 0,
                        ResultType: 'simple',
                    },
                    f.UserB,
                );
                Assert(bBatchPage.Success, `Late-sorting paged read by B failed: ${bBatchPage.ErrorMessage}`);
                Assert(
                    bBatchPage.Results.length === 2 && bBatchPage.TotalRowCount === 2,
                    `Expected 2 rows and TotalRowCount=2 for B on page 1 despite 12 earlier A rows, got len=${bBatchPage.Results.length}, total=${bBatchPage.TotalRowCount}`,
                );
                const bReturnedIds = new Set(bBatchPage.Results.map((r) => r.ID.toLowerCase()));
                for (const bid of bOwnedIds) {
                    Assert(
                        bReturnedIds.has(bid.toLowerCase()),
                        `Expected B's late-sorting conversation ${bid} to appear on page 1`,
                    );
                }

                // Also verify a completely unfiltered paged read by B never leaks any of A's 12 '000_...' rows
                const bUnfilteredPage = await rv.RunView<{ ID: string; Name: string }>(
                    {
                        EntityName: 'MJ: Conversations',
                        OrderBy: 'Name ASC',
                        MaxRows: 5,
                        StartRow: 0,
                        ResultType: 'simple',
                    },
                    f.UserB,
                );
                Assert(bUnfilteredPage.Success, `Unfiltered paged read by B failed: ${bUnfilteredPage.ErrorMessage}`);
                Assert(
                    bUnfilteredPage.Results.length > 0 && (bUnfilteredPage.TotalRowCount ?? 0) >= 2,
                    `Expected non-empty unfiltered page for B, got len=${bUnfilteredPage.Results.length}, total=${bUnfilteredPage.TotalRowCount}`,
                );
                const leakedFromA = bUnfilteredPage.Results.filter((r) => r.Name?.startsWith(`000_${batchTag}_A_`));
                Assert(
                    leakedFromA.length === 0,
                    `Unfiltered paged read by B must never return any of A's '000_...' rows, got ${leakedFromA.length}`,
                );

                // 4. Item 5: Support & Compliance is NOT ambient, does NOT audit count_only, and writes ONE batched audit row with stated reason when scoped
                Assert(f.UserSupport !== null, 'Support & Compliance test user must exist');
                const countSupportAudits = async (): Promise<number> => {
                    const aRes = await rv.RunView<{ ID: string }>(
                        {
                            EntityName: 'MJ: Audit Logs',
                            ExtraFilter: `UserID='${EscapeSQLString(f.UserSupport!.ID)}'`,
                            ResultType: 'count_only',
                        },
                        ctx.User,
                    );
                    return aRes.TotalRowCount ?? 0;
                };

                const beforeAmbient = await countSupportAudits();
                const ambientRes = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `Name LIKE '000_${EscapeSQLString(batchTag)}_A_%'`,
                        ResultType: 'simple',
                    },
                    f.UserSupport!,
                );
                Assert(ambientRes.Success, `Ambient Support read failed: ${ambientRes.ErrorMessage}`);
                Assert(
                    ambientRes.Results.length === 0,
                    `Ambient Support & Compliance read without explicit scope must return 0 other-user conversations, got ${ambientRes.Results.length}`,
                );
                Assert(
                    (await countSupportAudits()) === beforeAmbient,
                    'Ambient Support & Compliance read must write 0 audit rows',
                );

                // count_only as Support & Compliance writes 0 audit rows
                await rv.RunView(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `UserID='${EscapeSQLString(f.UserA.ID)}'`,
                        ResultType: 'count_only',
                    },
                    f.UserSupport!,
                );
                Assert(
                    (await countSupportAudits()) === beforeAmbient,
                    'count_only by Support & Compliance must write 0 audit rows',
                );

                // Explicitly scoped read with stated reason returns rows and writes EXACTLY ONE batched audit row
                const scopedSupportParams = AttachSupportComplianceAccessContext(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `UserID='${EscapeSQLString(f.UserA.ID)}' AND Name LIKE '000_${EscapeSQLString(batchTag)}_A_%'`,
                        OrderBy: 'Name ASC',
                        MaxRows: 5,
                        ResultType: 'simple',
                    },
                    {
                        Reason: `IT216 ticket ${RUN_TAG}`,
                        OwnerUserID: f.UserA.ID,
                    },
                );
                const scopedSupportRes = await rv.RunView<{ ID: string }>(scopedSupportParams, f.UserSupport!);
                Assert(scopedSupportRes.Success, `Scoped Support read failed: ${scopedSupportRes.ErrorMessage}`);
                Assert(
                    scopedSupportRes.Results.length === 5 && scopedSupportRes.TotalRowCount === 12,
                    `Expected scoped Support read to return 5 rows with TotalRowCount=12, got ${scopedSupportRes.Results.length}/${scopedSupportRes.TotalRowCount}`,
                );
                const afterScoped = await countSupportAudits();
                Assert(
                    afterScoped === beforeAmbient + 1,
                    `Expected scoped Support read of 5 conversations to write EXACTLY 1 batched audit row (before=${beforeAmbient}, after=${afterScoped})`,
                );

                const latestAudit = await rv.RunView<{ Details: string; Description: string }>(
                    {
                        EntityName: 'MJ: Audit Logs',
                        ExtraFilter: `UserID='${EscapeSQLString(f.UserSupport!.ID)}' AND Description LIKE '%IT216 ticket ${EscapeSQLString(RUN_TAG)}%'`,
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                    ctx.User,
                );
                Assert(
                    latestAudit.Success && latestAudit.Results.length === 1,
                    'Batched Support & Compliance audit log must record the stated reason',
                );
                const parsedDetails = JSON.parse(latestAudit.Results[0].Details) as {
                    reason: string;
                    conversationCount: number;
                };
                Assert(
                    parsedDetails.reason === `IT216 ticket ${RUN_TAG}` && parsedDetails.conversationCount === 5,
                    `Expected audit Details with reason and conversationCount=5, got ${latestAudit.Results[0].Details}`,
                );
            } finally {
                Object.defineProperty(convEntity!, 'UserViewMaxRows', {
                    value: originalUserViewMaxRows,
                    configurable: true,
                    writable: true,
                });
                for (const id of createdConvIds) {
                    await safeDelete(ctx, 'MJ: Conversations', id);
                }
            }
        },
    },
    {
        Id: 'conversation-read-hardening.CRH12',
        Name: 'CRH12: Anchored pre-resolution overflow stays exact (count_only, 3-page TotalRowCount, full pages) and non-anchored / cached list reads avoid redundant queries',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const convEntity = ctx.Provider.EntityByName('MJ: Conversations');
            const usersEntity = ctx.Provider.EntityByName('MJ: Users');
            Assert(convEntity !== undefined && usersEntity !== undefined, 'MJ: Conversations and MJ: Users entities must exist');

            const overflowTag = `CRH12_${RUN_TAG}`;
            const createdConvIds: string[] = [];
            const readableAnchoredIds = new Set<string>();
            const deniedAnchoredIds = new Set<string>();
            const ownedNonAnchoredIds = new Set<string>();
            const originalUserViewMaxRows = convEntity!.UserViewMaxRows;

            // Lower the anchored pre-resolution limit to 3 and UserViewMaxRows to 5 so 8 anchored rows
            // force overflow while 12 total readable rows exceed UserViewMaxRows.
            SetAnchoredPrecomputeLimit(3);
            ResetAnchoredOverflowLogForTest();
            ResetConversationAnchoredPreResolutionStats();

            try {
                // 1. Seed 8 anchored conversations on MJ: Users (> limit 3):
                //    - 5 anchored to a readable record (UserA) -> readable by UserB
                //    - 3 anchored to a non-existent record UUID -> denied to UserB by FilterAnchoredConversationsForUser
                for (let i = 0; i < 8; i++) {
                    const isReadable = i < 5;
                    const c = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', ctx.User);
                    c.NewRecord();
                    c.UserID = f.UserA.ID;
                    c.Name = `${overflowTag}_${isReadable ? 'A_READ' : 'A_DENY'}_${String(i).padStart(2, '0')}`;
                    c.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
                    c.LinkedEntityID = usersEntity!.ID;
                    c.LinkedRecordID = isReadable
                        ? f.UserA.ID
                        : `00000000-0000-4000-8000-00000000de0${i}`;
                    c.AnchorType = 'Record';
                    c.AnchorMetadata = JSON.stringify({ anchorDisplayName: `Anchored ${i}` });
                    Assert(await c.Save(), `Failed to save CRH12 anchored conv ${i}: ${c.LatestResult?.CompleteMessage ?? ''}`);
                    createdConvIds.push(c.ID);
                    if (isReadable) {
                        readableAnchoredIds.add(c.ID.toLowerCase());
                    } else {
                        deniedAnchoredIds.add(c.ID.toLowerCase());
                    }
                }

                // 2. Seed 7 non-anchored conversations owned by UserB -> total readable for UserB = 7 + 5 = 12
                for (let i = 0; i < 7; i++) {
                    const c = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserB);
                    c.NewRecord();
                    c.UserID = f.UserB.ID;
                    c.Name = `${overflowTag}_B_OWN_${String(i).padStart(2, '0')}`;
                    c.TypeID = BUILT_IN_CONVERSATION_TYPE_IDS.CHAT;
                    Assert(await c.Save(), `Failed to save CRH12 owned conv ${i}: ${c.LatestResult?.CompleteMessage ?? ''}`);
                    createdConvIds.push(c.ID);
                    ownedNonAnchoredIds.add(c.ID.toLowerCase());
                }

                // Lower UserViewMaxRows to 5 to verify overflow count_only NEVER switches back to capped counts
                Object.defineProperty(convEntity!, 'UserViewMaxRows', {
                    value: 5,
                    configurable: true,
                    writable: true,
                });

                // 3. Exact count_only on overflow (12 = 7 non-anchored SQL + 5 keyset-paged anchored; > UserViewMaxRows=5)
                const countRes = await rv.RunView(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `Name LIKE '${EscapeSQLString(overflowTag)}_%'`,
                        ResultType: 'count_only',
                    },
                    f.UserB,
                );
                Assert(countRes.Success, `Overflow count_only failed: ${countRes.ErrorMessage}`);
                Assert(
                    countRes.TotalRowCount === 12,
                    `Expected exact split count_only TotalRowCount=12 under anchored overflow (limit=3, UserViewMaxRows=5), got ${countRes.TotalRowCount}`,
                );
                Assert(
                    GetConversationAnchoredPreResolutionStats().OverflowCount >= 1,
                    'Expected anchored pre-resolution overflow counter >= 1',
                );

                Object.defineProperty(convEntity!, 'UserViewMaxRows', {
                    value: originalUserViewMaxRows,
                    configurable: true,
                    writable: true,
                });

                // 4. Exact 3-page TotalRowCount=12 and FULL pages (4, 4, 4) under overflow + request-scoped cache
                ResetConversationAnchoredPreResolutionStats();
                const seenB = new Set<string>();
                await RunWithConversationReadSecurityCache(async () => {
                    for (const startRow of [0, 4, 8]) {
                        const page = await rv.RunView<{ ID: string; Name: string }>(
                            {
                                EntityName: 'MJ: Conversations',
                                ExtraFilter: `Name LIKE '${EscapeSQLString(overflowTag)}_%'`,
                                OrderBy: 'Name ASC',
                                MaxRows: 4,
                                StartRow: startRow,
                                ResultType: 'simple',
                            },
                            f.UserB,
                        );
                        Assert(page.Success, `Overflow page startRow=${startRow} failed: ${page.ErrorMessage}`);
                        Assert(
                            page.Results.length === 4,
                            `Expected full page of 4 rows under overflow at startRow=${startRow}, got ${page.Results.length}`,
                        );
                        Assert(
                            page.TotalRowCount === 12,
                            `Expected exact TotalRowCount=12 under overflow at startRow=${startRow}, got ${page.TotalRowCount}`,
                        );
                        for (const row of page.Results) {
                            const norm = row.ID.toLowerCase();
                            Assert(!deniedAnchoredIds.has(norm), `Denied anchored conversation ${norm} leaked on overflow page`);
                            seenB.add(norm);
                        }
                    }
                });
                Assert(seenB.size === 12, `Expected 12 unique readable rows across 3 overflow pages, got ${seenB.size}`);
                for (const id of [...readableAnchoredIds, ...ownedNonAnchoredIds]) {
                    Assert(seenB.has(id), `Expected readable conversation ${id} across 3 overflow pages`);
                }
                // Request-scoped cache must have resolved anchored candidates AT MOST ONCE across all 3 pages
                const cachedStats = GetConversationAnchoredPreResolutionStats();
                Assert(
                    cachedStats.CandidateQueryCount === 1 && cachedStats.CacheHitCount >= 2,
                    `Expected 1 candidate query and >=2 cache hits across 3 pages in one request, got queries=${cachedStats.CandidateQueryCount}, hits=${cachedStats.CacheHitCount}`,
                );

                // 5. Plain non-anchored list read (`AnchorType IS NULL`) must issue ZERO anchored candidate queries
                ResetConversationAnchoredPreResolutionStats();
                const nonAnchoredList = await rv.RunView<{ ID: string }>(
                    {
                        EntityName: 'MJ: Conversations',
                        ExtraFilter: `AnchorType IS NULL AND Name LIKE '${EscapeSQLString(overflowTag)}_%'`,
                        OrderBy: 'Name ASC',
                        MaxRows: 10,
                        ResultType: 'simple',
                    },
                    f.UserB,
                );
                Assert(nonAnchoredList.Success, `Non-anchored list read failed: ${nonAnchoredList.ErrorMessage}`);
                Assert(
                    nonAnchoredList.Results.length === 7 && nonAnchoredList.TotalRowCount === 7,
                    `Expected 7 non-anchored conversations for B, got len=${nonAnchoredList.Results.length}, total=${nonAnchoredList.TotalRowCount}`,
                );
                const nonAnchoredStats = GetConversationAnchoredPreResolutionStats();
                Assert(
                    nonAnchoredStats.CandidateQueryCount === 0 && nonAnchoredStats.SkippedByFilterCount === 1,
                    `Plain non-anchored list read must run 0 anchored candidate queries, got queries=${nonAnchoredStats.CandidateQueryCount}, skipped=${nonAnchoredStats.SkippedByFilterCount}`,
                );
            } finally {
                SetAnchoredPrecomputeLimit(null);
                Object.defineProperty(convEntity!, 'UserViewMaxRows', {
                    value: originalUserViewMaxRows,
                    configurable: true,
                    writable: true,
                });
                for (const id of createdConvIds) {
                    await safeDelete(ctx, 'MJ: Conversations', id);
                }
            }
        },
    },
    {
        Id: 'conversation-read-hardening.CRH13',
        Name: 'CRH13: Verify the owner save input declaration and Unicode lengths in synthetic rows',
        RequiresMutation: false,
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const f = requireFixtures();
            const provider = ctx.Provider;
            if (!(provider instanceof GenericDatabaseProvider)) {
                throw new Error('CRH13 requires the server database provider');
            }
            const isSqlServer = provider.PlatformKey === 'sqlserver';
            if (isSqlServer) {
                if (!f.DetailABindings) throw new Error('CRH13: fixture Save observation missing');
                AssertMessageBindings(f.DetailABindings);
            }

            // The real Save above is the authorization check. Exercise the same projection builder
            // read-only here and let the database verify the byte count across the nvarchar(n) limit.
            const detail = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserA);
            detail.NewRecord();
            detail.ConversationID = f.ConversationAId;
            detail.UserID = f.UserA.ID;
            detail.Role = 'User';
            const column = provider.QuoteIdentifier('Message');
            for (const message of ['好', '🦊 café', '界'.repeat(4000), '界'.repeat(4001)]) {
                detail.Message = message;
                const clause = isSqlServer
                    ? `DATALENGTH(${column}) = ${Buffer.byteLength(message, 'utf16le')}`
                    : `octet_length(${column}) = ${Buffer.byteLength(message, 'utf8')}`;
                const check = async (): Promise<void> => {
                    Assert(await provider.EvaluateSyntheticRowWhereClause(detail, clause, f.UserA),
                        'CRH13: synthetic Message byte count check failed');
                };
                if (isSqlServer) {
                    AssertMessageBindings(await ObserveMessageBindings(provider, message, check));
                } else {
                    await check();
                }
            }
        },
    },
];

for (const check of ConversationReadHardeningChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
IntegrationCheckRegistry.Instance.RegisterLifecycle('conversation-read-hardening', lifecycle);
