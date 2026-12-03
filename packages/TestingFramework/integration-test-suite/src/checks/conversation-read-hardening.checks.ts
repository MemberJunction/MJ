/**
 * conversation-read-hardening.checks.ts — 'conversation-read-hardening' bundle (CRH1–CRH9).
 *
 * End-to-end live-database verification of conversation read authorization, child-entity
 * isolation, feedback-query scoping, single-record reads, count/paging accuracy, role grants
 * and support audit logging, mention gating, anchored thread write authorization, and
 * PostgreSQL caller-SQL session-mutator refusal.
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
import {
    BUILT_IN_COMMENT_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    CONVERSATIONS_RESOURCE_TYPE_ID,
    DispatchConversationMentionNotifications,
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
    type MJQueryEntity,
    type MJResourcePermissionEntity,
    type MJRoleEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    UserCache,
    type GenericDatabaseProvider,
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
        Assert(await detailA.Save(), `Failed to save detailA: ${detailA.LatestResult?.CompleteMessage ?? 'unknown'}`);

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

            const convCount = await rv.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `UserID='${EscapeSQLString(f.UserA.ID)}'`,
                    ResultType: 'count_only',
                },
                f.UserB,
            );
            Assert(convCount.Success, `count_only on Conversations failed: ${convCount.ErrorMessage}`);
            Assert(
                convCount.TotalRowCount === 0,
                `Expected count_only TotalRowCount=0 for B on A's conversations, got ${convCount.TotalRowCount}`,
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
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                f.UserB,
            );
            Assert(paged.Success, `Paged RunView failed: ${paged.ErrorMessage}`);
            Assert(
                (paged.TotalRowCount ?? 0) <= paged.Results.length,
                `Paged TotalRowCount (${paged.TotalRowCount}) must not exceed rows visible to B (${paged.Results.length})`,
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
];

for (const check of ConversationReadHardeningChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
IntegrationCheckRegistry.Instance.RegisterLifecycle('conversation-read-hardening', lifecycle);
