/**
 * Live dual-database (SQL Server & PostgreSQL) verification helpers for post-merge
 * fixes F1–F4, B1–B2, and SF1–SF5, invoked from `IT220` (`rls-security-pentest.checks.ts`).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
    BuildRLSSessionStamp,
    MarkInternalRLSSessionStampSkip,
    RLSSessionContext,
    UserInfo,
} from '@memberjunction/core';
import {
    MJConversationDetailEntity,
    MJConversationEntity,
} from '@memberjunction/core-entities';
import {
    LoadLiveRLSEnforcementState,
    ReconcileRLSEnforcement,
} from '@memberjunction/codegen-lib';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    PostgreSQLDataProvider,
} from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { Assert } from '@memberjunction/testing-integration';
import {
    CreateCodeGenConnectionForProvider,
    type ProductionRLSReconcileSession,
} from './rls-test-reconcile-helper.js';
import {
    AssertCallerSQLRefusal,
    AssertRLSBlockOrTriggerRejection,
    AssertSpecificDBRejection,
    AssertSpecificSQLStateOrNumber,
} from './rls-test-assertions.helpers.js';
import {
    CleanupF1Fixture,
    SeedNotetakerTranscriptFixture,
    SeedOwnedAgentRun,
    SeedOwnedConversation,
    SeedOwnedConversationDetailId,
    SeedOwnedTranscript,
    VerifyAgentChannelSoftDeleteHidden,
    VerifyAgentRunInFlightAndUnownedFirstBind,
    VerifyPostgreSQLMinimalCdpUIChildWrite,
    VerifySQLServerNoViewDefinitionStillEnforced,
} from './rls-ownership-fixtures.helpers.js';

export {
    AssertCallerSQLRefusal,
    AssertRLSBlockOrTriggerRejection,
    AssertSpecificDBRejection,
    AssertSpecificSQLStateOrNumber,
};

export interface OwnershipHardeningTestContext {
    readonly Tag: string;
    readonly IsPG: boolean;
    readonly CoreSchema: string;
    readonly AdminProvider: GenericDatabaseProvider;
    readonly ServiceProvider: GenericDatabaseProvider;
    readonly ReconcileSession: ProductionRLSReconcileSession;
    readonly SystemUser: UserInfo;
    readonly UserA: UserInfo;
    readonly UserB: UserInfo;
    readonly ConvA: MJConversationEntity;
    readonly ConvB: MJConversationEntity;
    readonly DetailA: { readonly ID: string };
    readonly FieldAnchoredConvA: MJConversationEntity;
    readonly RefIDs: {
        readonly EnvironmentID: string;
        readonly AgentID: string;
    };
}

/**
 * F1 / B2 / SF1 / SF2: Verifies true MJ Core soft-delete on MJ: Conversations (`DeleteType = 'Soft'`,
 * `CascadeDeletes = false`), child read invisibility, soft-deleted write blocking (UPDATE Conversation,
 * INSERT ConversationDetail, INSERT AIAgentRun), owner restore bringing back both Conversation and
 * children intact, and owner-only detach/first-bind rules on AIAgentRun and NotetakerSession.
 */
export async function VerifyF1SoftDeleteAndTriggerAlignment(f: OwnershipHardeningTestContext): Promise<void> {
    const svc = f.ServiceProvider;
    const admin = f.AdminProvider;
    const convName = `PT220_F1_Conv_${f.Tag}`;
    const convToDelete = await SeedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, convName);
    const attachedDetailId = await SeedOwnedConversationDetailId(admin, f.SystemUser, f.UserA, convToDelete.ID, `PT220_F1_Detail_${f.Tag}`);
    const attachedRun = await SeedOwnedAgentRun(admin, f.SystemUser, f.UserA.ID, f.RefIDs.AgentID, convToDelete.ID, `PT220_F1_Run_${f.Tag}`);
    // N2 fixture: a run owned by UserB bound to UserA's conversation — UserB owns the run so RLS allows UPDATE,
    // exercising the N2 trigger guard that blocks non-parent-owner X -> NULL detach.
    const crossParentRun = await SeedOwnedAgentRun(admin, f.SystemUser, f.UserB.ID, f.RefIDs.AgentID, f.ConvA.ID, `PT220_F1_N2_Run_${f.Tag}`);
    const { t1, t2, ns } = await SeedNotetakerTranscriptFixture(admin, f.SystemUser, f.UserA.ID, f.Tag);
    const tOtherUser = await SeedOwnedTranscript(admin, f.SystemUser, f.UserB.ID, `PT220_F1_TB_${f.Tag}`);

    try {
        // Positive controls BEFORE soft-delete (I6 + SF1): UserSearchString finds live conversation and RunView finds child detail
        const ownerSearchBefore = await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.RunView<{ ID: string }>(
                { EntityName: 'MJ: Conversations', UserSearchString: convName, Fields: ['ID'], ResultType: 'simple' },
                f.UserA
            )
        );
        Assert(
            ownerSearchBefore.Success && ownerSearchBefore.Results.some(r => UUIDsEqual(r.ID, convToDelete.ID)),
            `PT4 F1(c) positive control: UserSearchString '${convName}' must find live conversation before soft-delete`
        );
        const ownerDetailBefore = await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.RunView<{ ID: string }>(
                { EntityName: 'MJ: Conversation Details', ExtraFilter: `ID = '${attachedDetailId}'`, Fields: ['ID'], ResultType: 'simple' },
                f.UserA
            )
        );
        Assert(
            ownerDetailBefore.Success && ownerDetailBefore.Results.length === 1,
            'PT4 SF1 positive control: UserA must see own ConversationDetail before parent soft-delete'
        );

        // 1. Reassigning AIAgentRun.ConversationID to another conversation (X -> Y) MUST fail with trigger error
        const reassignRunSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."AIAgentRun" SET "ConversationID" = '${f.ConvA.ID}'::uuid WHERE "ID" = '${attachedRun.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[AIAgentRun] SET [ConversationID] = '${f.ConvA.ID}' WHERE [ID] = '${attachedRun.ID}'`;
        let reassignRunErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(reassignRunSQL, undefined, { description: 'PT4 F1 reassign AIAgentRun.ConversationID', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            reassignRunErr = err;
        }
        AssertSpecificDBRejection(reassignRunErr, f.IsPG, 'Immutable ownership or parent columns on AIAgentRun', 'PT4 F1 reassign AIAgentRun.ConversationID');

        // 2. Owner soft-deletes conversation with attached ConversationDetail + AIAgentRun via ORM (spDeleteConversation) as non-exempt login
        const ownerConv = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
        const loaded = await RLSSessionContext.Instance.RunWithUser(f.UserA, () => ownerConv.Load(convToDelete.ID));
        Assert(loaded, 'PT4 F1: UserA must load own conversation before deleting');
        const deleted = await RLSSessionContext.Instance.RunWithUser(f.UserA, () => ownerConv.Delete());
        Assert(deleted, `PT4 F1: UserA failed to soft-delete own conversation with attached AIAgentRun: ${ownerConv.LatestResult?.CompleteMessage ?? ''}`);

        // 3. Verify true soft-delete invisibility (F1c + SF1): invisible via vwConversations for owner/UserB/System,
        //    BaseEntity.Load, UserSearchString, AND child ConversationDetail invisible via vwConversationDetails!
        for (const [label, user] of [
            ['owner UserA', f.UserA],
            ['second user UserB', f.UserB],
            ['System', f.SystemUser],
        ] as const) {
            const viewCheck = await RLSSessionContext.Instance.RunWithUser(user, () =>
                svc.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversations', ExtraFilter: `ID = '${convToDelete.ID}'`, Fields: ['ID'], ResultType: 'simple' },
                    user
                )
            );
            Assert(viewCheck.Success && viewCheck.Results.length === 0, `PT4 F1(c): soft-deleted conversation must not appear in vwConversations for ${label}`);
        }

        for (const [label, user] of [['owner UserA', f.UserA], ['second user UserB', f.UserB]] as const) {
            const childViewCheck = await RLSSessionContext.Instance.RunWithUser(user, () =>
                svc.RunView<{ ID: string }>(
                    { EntityName: 'MJ: Conversation Details', ExtraFilter: `ID = '${attachedDetailId}'`, Fields: ['ID'], ResultType: 'simple' },
                    user
                )
            );
            Assert(
                childViewCheck.Success && childViewCheck.Results.length === 0,
                `PT4 SF1: ConversationDetail of soft-deleted conversation must be hidden from ${label}`
            );
        }

        const ownerSearchAfter = await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.RunView<{ ID: string }>(
                { EntityName: 'MJ: Conversations', UserSearchString: convName, Fields: ['ID'], ResultType: 'simple' },
                f.UserA
            )
        );
        Assert(ownerSearchAfter.Success && ownerSearchAfter.Results.length === 0, 'PT4 F1(c): soft-deleted conversation must not appear in UserSearchString');

        const reloadAfterDel = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
        Assert(!(await RLSSessionContext.Instance.RunWithUser(f.UserA, () => reloadAfterDel.Load(convToDelete.ID))), 'PT4 F1(c): Load must return false');

        // 4. B2 true soft-delete check: physical Conversation (__mj_DeletedAt stamped), ConversationDetail,
        //    AND AIAgentRun (with ConversationID intact!) all survive in base tables for observability & restore.
        const rawConvSQL = f.IsPG
            ? `SELECT "ID", "__mj_DeletedAt" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = '${convToDelete.ID}'::uuid`
            : `SELECT [ID], [__mj_DeletedAt] FROM [${f.CoreSchema}].[Conversation] WHERE [ID] = '${convToDelete.ID}'`;
        const sysRawRows = await RLSSessionContext.Instance.RunWithUser(f.SystemUser, () =>
            svc.ExecuteSQL<{ ID: string; __mj_DeletedAt: Date | string | null }>(
                rawConvSQL,
                undefined,
                { description: 'PT4 F1/B2 System raw observability check', ignoreLogging: true },
                f.SystemUser
            )
        );
        Assert(
            (sysRawRows?.length ?? 0) === 1 && sysRawRows![0].__mj_DeletedAt !== null,
            'PT4 F1/B2: soft-deleted Conversation row must remain retained with __mj_DeletedAt stamped'
        );

        const prevStamp = admin.EnableRLSSessionStamping;
        admin.EnableRLSSessionStamping = true;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.SystemUser, async () => {
                const detRows = await admin.ExecuteSQL<{ ID: string }>(
                    f.IsPG
                        ? `SELECT "ID" FROM "${f.CoreSchema}"."ConversationDetail" WHERE "ID" = '${attachedDetailId}'::uuid`
                        : `SELECT [ID] FROM [${f.CoreSchema}].[ConversationDetail] WHERE [ID] = '${attachedDetailId}'`,
                    undefined,
                    { description: 'PT4 B2 verify ConversationDetail preserved', ignoreLogging: true },
                    f.SystemUser
                );
                Assert((detRows?.length ?? 0) === 1, 'PT4 B2: true soft-delete must preserve child ConversationDetail rows intact');

                const runRows = await admin.ExecuteSQL<{ ID: string; ConversationID: string | null }>(
                    f.IsPG
                        ? `SELECT "ID", "ConversationID" FROM "${f.CoreSchema}"."AIAgentRun" WHERE "ID" = '${attachedRun.ID}'::uuid`
                        : `SELECT [ID], [ConversationID] FROM [${f.CoreSchema}].[AIAgentRun] WHERE [ID] = '${attachedRun.ID}'`,
                    undefined,
                    { description: 'PT4 B2 verify AIAgentRun link preserved', ignoreLogging: true },
                    f.SystemUser
                );
                Assert(
                    (runRows?.length ?? 0) === 1 && UUIDsEqual(runRows![0].ConversationID, convToDelete.ID),
                    'PT4 B2: true soft-delete must preserve AIAgentRun row with ConversationID intact'
                );
            });
        } finally {
            admin.EnableRLSSessionStamping = prevStamp;
        }

        // 5. SF1 write-blocking on soft-deleted conversation & children:
        //    (a) UPDATE soft-deleted Conversation (without clearing __mj_DeletedAt) MUST fail
        const mutSoftDelConvSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."Conversation" SET "Name" = 'Mutated While Deleted' WHERE "ID" = '${convToDelete.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[Conversation] SET [Name] = N'Mutated While Deleted' WHERE [ID] = '${convToDelete.ID}'`;
        let mutSoftDelErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(mutSoftDelConvSQL, undefined, { description: 'PT4 SF1 update soft-deleted Conversation', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            mutSoftDelErr = err;
        }
        AssertSpecificDBRejection(
            mutSoftDelErr,
            f.IsPG,
            'Soft-deleted Conversation rows cannot be modified unless being restored by the owner',
            'PT4 SF1 update soft-deleted Conversation'
        );

        //    (b) INSERT ConversationDetail referencing soft-deleted Conversation MUST fail
        const badDetId = randomUUID();
        const insSoftDelDetSQL = f.IsPG
            ? `INSERT INTO "${f.CoreSchema}"."ConversationDetail" ("ID", "ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged") VALUES ('${badDetId}'::uuid, '${convToDelete.ID}'::uuid, '${f.UserA.ID}'::uuid, 'User', 'into deleted conv', FALSE, FALSE, FALSE)`
            : `INSERT INTO [${f.CoreSchema}].[ConversationDetail] ([ID], [ConversationID], [UserID], [Role], [Message], [HiddenToUser], [IsPinned], [OriginalMessageChanged]) VALUES ('${badDetId}', '${convToDelete.ID}', '${f.UserA.ID}', N'User', N'into deleted conv', 0, 0, 0)`;
        let insSoftDelDetErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(insSoftDelDetSQL, undefined, { description: 'PT4 SF1 insert ConversationDetail into soft-deleted conv', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            insSoftDelDetErr = err;
        }
        AssertRLSBlockOrTriggerRejection(insSoftDelDetErr, f.IsPG, 'PT4 SF1 insert ConversationDetail into soft-deleted Conversation');

        //    (c) INSERT AIAgentRun referencing soft-deleted Conversation MUST fail
        const badRunId = randomUUID();
        const insSoftDelRunSQL = f.IsPG
            ? `INSERT INTO "${f.CoreSchema}"."AIAgentRun" ("ID", "AgentID", "UserID", "ConversationID", "Status", "StartedAt", "RunName") VALUES ('${badRunId}'::uuid, '${f.RefIDs.AgentID}'::uuid, '${f.UserA.ID}'::uuid, '${convToDelete.ID}'::uuid, 'Completed', NOW(), 'into deleted conv')`
            : `INSERT INTO [${f.CoreSchema}].[AIAgentRun] ([ID], [AgentID], [UserID], [ConversationID], [Status], [StartedAt], [RunName]) VALUES ('${badRunId}', '${f.RefIDs.AgentID}', '${f.UserA.ID}', '${convToDelete.ID}', N'Completed', GETUTCDATE(), N'into deleted conv')`;
        let insSoftDelRunErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(insSoftDelRunSQL, undefined, { description: 'PT4 SF1 insert AIAgentRun into soft-deleted conv', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            insSoftDelRunErr = err;
        }
        AssertSpecificDBRejection(
            insSoftDelRunErr,
            f.IsPG,
            'Cannot write records referencing a soft-deleted Conversation',
            'PT4 SF1 insert AIAgentRun into soft-deleted Conversation'
        );

        // 6. B2 owner restore proof: owner clears __mj_DeletedAt -> Conversation AND intact child ConversationDetail reappear!
        const restoreConvSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."Conversation" SET "__mj_DeletedAt" = NULL WHERE "ID" = '${convToDelete.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[Conversation] SET [__mj_DeletedAt] = NULL WHERE [ID] = '${convToDelete.ID}'`;
        await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.ExecuteSQL(restoreConvSQL, undefined, { description: 'PT4 B2 owner restore soft-deleted Conversation', isMutation: true, ignoreLogging: true }, f.UserA)
        );
        const restoredDetailView = await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.RunView<{ ID: string }>(
                { EntityName: 'MJ: Conversation Details', ExtraFilter: `ID = '${attachedDetailId}'`, Fields: ['ID'], ResultType: 'simple' },
                f.UserA
            )
        );
        Assert(
            restoredDetailView.Success && restoredDetailView.Results.length === 1,
            'PT4 B2: restoring a soft-deleted Conversation must bring back intact child ConversationDetail rows'
        );

        // Soft-delete convToDelete again so subsequent B1 soft-deleted target rebind check exercises it
        const resoftDelConv = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
        Assert(await RLSSessionContext.Instance.RunWithUser(f.UserA, () => resoftDelConv.Load(convToDelete.ID)), 'PT4 B2: reload restored conv');
        Assert(await RLSSessionContext.Instance.RunWithUser(f.UserA, () => resoftDelConv.Delete()), 'PT4 B2: re-soft-delete conv');

        // 6b. Verify AgentChannel soft-delete hiding + restore (SF1) and in-flight AIAgentRun finalization + unowned first-bind rejection (SF2)
        await VerifyAgentChannelSoftDeleteHidden(admin, svc, f.SystemUser, f.UserA, f.RefIDs.EnvironmentID, f.RefIDs.AgentID, f.IsPG, f.CoreSchema, f.Tag);
        await VerifyAgentRunInFlightAndUnownedFirstBind(
            admin,
            svc,
            f.SystemUser,
            f.UserA,
            convToDelete.ID,
            f.ConvA.ID,
            f.RefIDs.AgentID,
            f.IsPG,
            f.CoreSchema,
            f.Tag
        );
        if (f.IsPG && admin instanceof PostgreSQLDataProvider) {
            await VerifyPostgreSQLMinimalCdpUIChildWrite(admin, f.SystemUser, f.UserA, f.ConvA.ID, convToDelete.ID, f.CoreSchema, f.Tag);
        }

        // 7. Owner-only detach (own X -> NULL) & first-bind (NULL -> own active Y) on AIAgentRun (B1 + N2 + SF2)
        const detachOwnRunSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."AIAgentRun" SET "ConversationID" = NULL WHERE "ID" = '${attachedRun.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[AIAgentRun] SET [ConversationID] = NULL WHERE [ID] = '${attachedRun.ID}'`;
        await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.ExecuteSQL(detachOwnRunSQL, undefined, { description: 'PT4 F1 owner detach AIAgentRun.ConversationID', isMutation: true, ignoreLogging: true }, f.UserA)
        );

        const rebindOtherConvSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."AIAgentRun" SET "ConversationID" = '${f.ConvB.ID}'::uuid WHERE "ID" = '${attachedRun.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[AIAgentRun] SET [ConversationID] = '${f.ConvB.ID}' WHERE [ID] = '${attachedRun.ID}'`;
        let rebindOtherConvErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(rebindOtherConvSQL, undefined, { description: 'PT4 F1 B1 2-step rebind AIAgentRun to ConvB', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            rebindOtherConvErr = err;
        }
        AssertSpecificDBRejection(
            rebindOtherConvErr,
            f.IsPG,
            'ConversationID on AIAgentRun may only be bound to an active Conversation owned by the current user',
            'PT4 F1 B1 2-step AIAgentRun rebind to ConvB'
        );

        const rebindSoftDeletedSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."AIAgentRun" SET "ConversationID" = '${convToDelete.ID}'::uuid WHERE "ID" = '${attachedRun.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[AIAgentRun] SET [ConversationID] = '${convToDelete.ID}' WHERE [ID] = '${attachedRun.ID}'`;
        let rebindSoftDelErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(rebindSoftDeletedSQL, undefined, { description: 'PT4 F1 B1 rebind AIAgentRun to soft-deleted conv', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            rebindSoftDelErr = err;
        }
        AssertSpecificDBRejection(
            rebindSoftDelErr,
            f.IsPG,
            'ConversationID on AIAgentRun may only be bound to an active Conversation owned by the current user',
            'PT4 F1 B1 AIAgentRun rebind to soft-deleted Conversation'
        );

        // N3 B1 positive control: UserA CAN bind a detached AIAgentRun (NULL -> own active ConvA)
        const rebindOwnConvSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."AIAgentRun" SET "ConversationID" = '${f.ConvA.ID}'::uuid WHERE "ID" = '${attachedRun.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[AIAgentRun] SET [ConversationID] = '${f.ConvA.ID}' WHERE [ID] = '${attachedRun.ID}'`;
        await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.ExecuteSQL(rebindOwnConvSQL, undefined, { description: 'PT4 F1 B1 positive bind AIAgentRun to own active ConvA', isMutation: true, ignoreLogging: true }, f.UserA)
        );

        // N2 negative control: UserB (owner of crossParentRun, NOT owner of ConvA) CANNOT detach ConversationID (X -> NULL)
        const detachOtherParentRunSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."AIAgentRun" SET "ConversationID" = NULL WHERE "ID" = '${crossParentRun.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[AIAgentRun] SET [ConversationID] = NULL WHERE [ID] = '${crossParentRun.ID}'`;
        let detachOtherErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserB, () =>
                svc.ExecuteSQL(detachOtherParentRunSQL, undefined, { description: 'PT4 F1 N2 non-parent-owner detach AIAgentRun.ConversationID', isMutation: true, ignoreLogging: true }, f.UserB)
            );
        } catch (err) {
            detachOtherErr = err;
        }
        AssertSpecificDBRejection(
            detachOtherErr,
            f.IsPG,
            'ConversationID on AIAgentRun may only be detached by the owner of the bound Conversation',
            'PT4 F1 N2 non-parent-owner detach AIAgentRun.ConversationID'
        );

        // 8. NotetakerSession.TranscriptID: reject direct X -> Y reassignment, allow owner X -> NULL detach,
        //    reject two-step NULL -> UserB's Transcript, and allow owner NULL -> own Transcript t2.
        const reassignTranscriptSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."NotetakerSession" SET "TranscriptID" = '${t2.ID}'::uuid WHERE "ID" = '${ns.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[NotetakerSession] SET [TranscriptID] = '${t2.ID}' WHERE [ID] = '${ns.ID}'`;
        let reassignTranscriptErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(reassignTranscriptSQL, undefined, { description: 'PT4 F1 reassign NotetakerSession.TranscriptID', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            reassignTranscriptErr = err;
        }
        AssertSpecificDBRejection(reassignTranscriptErr, f.IsPG, 'Immutable ownership or transcript binding on NotetakerSession', 'PT4 F1 reassign NotetakerSession.TranscriptID');

        const detachTranscriptSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."NotetakerSession" SET "TranscriptID" = NULL WHERE "ID" = '${ns.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[NotetakerSession] SET [TranscriptID] = NULL WHERE [ID] = '${ns.ID}'`;
        await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.ExecuteSQL(detachTranscriptSQL, undefined, { description: 'PT4 F1 detach NotetakerSession.TranscriptID', isMutation: true, ignoreLogging: true }, f.UserA)
        );

        const rebindOtherTranscriptSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."NotetakerSession" SET "TranscriptID" = '${tOtherUser.ID}'::uuid WHERE "ID" = '${ns.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[NotetakerSession] SET [TranscriptID] = '${tOtherUser.ID}' WHERE [ID] = '${ns.ID}'`;
        let rebindOtherTranscriptErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(rebindOtherTranscriptSQL, undefined, { description: 'PT4 F1 B1 2-step rebind NotetakerSession to UserB transcript', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            rebindOtherTranscriptErr = err;
        }
        if (f.IsPG) {
            AssertSpecificDBRejection(
                rebindOtherTranscriptErr,
                true,
                'TranscriptID on NotetakerSession may only be bound to a Transcript owned by the current user',
                'PT4 F1 B1 2-step NotetakerSession rebind to UserB Transcript'
            );
        } else {
            AssertRLSBlockOrTriggerRejection(
                rebindOtherTranscriptErr,
                false,
                'PT4 F1 B1 2-step NotetakerSession rebind to UserB Transcript'
            );
        }

        const rebindOwnTranscriptSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."NotetakerSession" SET "TranscriptID" = '${t2.ID}'::uuid WHERE "ID" = '${ns.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[NotetakerSession] SET [TranscriptID] = '${t2.ID}' WHERE [ID] = '${ns.ID}'`;
        await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.ExecuteSQL(rebindOwnTranscriptSQL, undefined, { description: 'PT4 F1 B1 positive bind NotetakerSession to own Transcript t2', isMutation: true, ignoreLogging: true }, f.UserA)
        );
    } finally {
        await CleanupF1Fixture(admin, f.SystemUser, f.IsPG, f.CoreSchema, convToDelete.ID, attachedDetailId, attachedRun.ID, crossParentRun.ID, ns.ID, t1.ID, t2.ID, tOtherUser.ID);
    }
}

/**
 * F2 (incl. B2 + N1): Verifies that attempting to modify primary-key `ID` in an UPDATE statement is
 * rejected with the trigger's specific error on both SQL Server (51002) and PostgreSQL (42501),
 * and that non-owners cannot soft-delete ANY conversation (regular Edit-shared or field-anchored)
 * either via raw UPDATE or via direct `spDeleteConversation`.
 */
export async function VerifyF2PrimaryKeyAndSoftDeleteGuards(
    f: OwnershipHardeningTestContext,
    editSharedConvId: string
): Promise<void> {
    const svc = f.ServiceProvider;
    const admin = f.AdminProvider;
    const childlessConv = await SeedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F2_Childless_${f.Tag}`);
    const childlessDetailConv = await SeedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F2_DetParent_${f.Tag}`);
    const childlessDetailId = await SeedOwnedConversationDetailId(admin, f.SystemUser, f.UserA, childlessDetailConv.ID, `PT220_F2_Det_${f.Tag}`);
    const fakeConvId = randomUUID();
    const fakeDetailId = randomUUID();

    try {
        // 1. Primary-key ID mutation on childless Conversation -> 51002 / 42501
        const convIdMutSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."Conversation" SET "ID" = '${fakeConvId}'::uuid WHERE "ID" = '${childlessConv.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[Conversation] SET [ID] = '${fakeConvId}' WHERE [ID] = '${childlessConv.ID}'`;
        let convIdErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(convIdMutSQL, undefined, { description: 'PT4 F2 Conversation ID change', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            convIdErr = err;
        }
        AssertSpecificDBRejection(convIdErr, f.IsPG, 'Primary key column ID on Conversation cannot be modified', 'PT4 F2 Conversation ID change');

        // 2. Primary-key ID + ConversationID mutation between two UserA-owned conversations -> 51002 / 42501
        const detailIdMutSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."ConversationDetail" SET "ID" = '${fakeDetailId}'::uuid, "ConversationID" = '${childlessConv.ID}'::uuid WHERE "ID" = '${childlessDetailId}'::uuid`
            : `UPDATE [${f.CoreSchema}].[ConversationDetail] SET [ID] = '${fakeDetailId}', [ConversationID] = '${childlessConv.ID}' WHERE [ID] = '${childlessDetailId}'`;
        let detailIdErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
                svc.ExecuteSQL(detailIdMutSQL, undefined, { description: 'PT4 F2 ConversationDetail ID change', isMutation: true, ignoreLogging: true }, f.UserA)
            );
        } catch (err) {
            detailIdErr = err;
        }
        AssertSpecificDBRejection(detailIdErr, f.IsPG, 'Primary key column ID on ConversationDetail cannot be modified', 'PT4 F2 ConversationDetail ID change');

        // 3. Non-owner attempting to soft-delete a field-anchored conversation -> owner-only trigger error
        const softDelNonOwnerSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."Conversation" SET "__mj_DeletedAt" = NOW() WHERE "ID" = '${f.FieldAnchoredConvA.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[Conversation] SET [__mj_DeletedAt] = GETUTCDATE() WHERE [ID] = '${f.FieldAnchoredConvA.ID}'`;
        let softDelErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.UserB, () =>
                svc.ExecuteSQL(softDelNonOwnerSQL, undefined, { description: 'PT4 F2 non-owner soft-delete field-anchored', isMutation: true, ignoreLogging: true }, f.UserB)
            );
        } catch (err) {
            softDelErr = err;
        }
        AssertSpecificDBRejection(softDelErr, f.IsPG, 'Only the conversation owner may soft-delete or restore a Conversation', 'PT4 F2 non-owner soft-delete field-anchored');

        // 4. B2 + N3 + N1: Regular Edit-shared conversation — prove UserB CAN update Name and CAN delete
        //    UserB's own detail, then verify raw __mj_DeletedAt UPDATE and direct spDeleteConversation both
        //    fail with owner-only trigger error and leave the conversation + UserB's child detail intact.
        const shareeControlDetailId = await SeedOwnedConversationDetailId(admin, f.SystemUser, f.UserB, editSharedConvId, `PT220_F2_N1_PosCtrl_${f.Tag}`);
        const sharedChildId = await SeedOwnedConversationDetailId(admin, f.SystemUser, f.UserB, editSharedConvId, `PT220_F2_N1_Child_${f.Tag}`);
        try {
            const posEditNameSQL = f.IsPG
                ? `UPDATE "${f.CoreSchema}"."Conversation" SET "Name" = 'PT220_EditSharee_Updated_${f.Tag}' WHERE "ID" = '${editSharedConvId}'::uuid`
                : `UPDATE [${f.CoreSchema}].[Conversation] SET [Name] = N'PT220_EditSharee_Updated_${f.Tag}' WHERE [ID] = '${editSharedConvId}'`;
            await RLSSessionContext.Instance.RunWithUser(f.UserB, () =>
                svc.ExecuteSQL(posEditNameSQL, undefined, { description: 'PT4 F2 B2/N3 positive control Edit-sharee update Name', isMutation: true, ignoreLogging: true }, f.UserB)
            );

            const posCtrlDetail = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserB);
            Assert(await RLSSessionContext.Instance.RunWithUser(f.UserB, () => posCtrlDetail.Load(shareeControlDetailId)), 'PT4 F2 N1 positive control: UserB load own detail');
            Assert(await RLSSessionContext.Instance.RunWithUser(f.UserB, () => posCtrlDetail.Delete()), 'PT4 F2 N1 positive control: UserB delete own detail');

            const softDelSharedSQL = f.IsPG
                ? `UPDATE "${f.CoreSchema}"."Conversation" SET "__mj_DeletedAt" = NOW() WHERE "ID" = '${editSharedConvId}'::uuid`
                : `UPDATE [${f.CoreSchema}].[Conversation] SET [__mj_DeletedAt] = GETUTCDATE() WHERE [ID] = '${editSharedConvId}'`;
            let softDelSharedErr: unknown = null;
            try {
                await RLSSessionContext.Instance.RunWithUser(f.UserB, () =>
                    svc.ExecuteSQL(softDelSharedSQL, undefined, { description: 'PT4 F2 B2 Edit-sharee soft-delete regular shared conv', isMutation: true, ignoreLogging: true }, f.UserB)
                );
            } catch (err) {
                softDelSharedErr = err;
            }
            AssertSpecificDBRejection(
                softDelSharedErr,
                f.IsPG,
                'Only the conversation owner may soft-delete or restore a Conversation',
                'PT4 F2 B2 Edit-sharee soft-delete regular shared conv'
            );

            const directSpDeleteSQL = f.IsPG
                ? `SELECT * FROM "${f.CoreSchema}"."spDeleteConversation"('${editSharedConvId}'::uuid)`
                : `EXEC [${f.CoreSchema}].[spDeleteConversation] @ID = '${editSharedConvId}'`;
            let spDelErr: unknown = null;
            try {
                await RLSSessionContext.Instance.RunWithUser(f.UserB, () =>
                    svc.ExecuteSQL(directSpDeleteSQL, undefined, { description: 'PT4 F2 N1 direct spDeleteConversation as Edit-sharee', isMutation: true, ignoreLogging: true }, f.UserB)
                );
            } catch (err) {
                spDelErr = err;
            }
            AssertSpecificDBRejection(
                spDelErr,
                f.IsPG,
                'Only the conversation owner may soft-delete or restore a Conversation',
                'PT4 F2 N1 direct spDeleteConversation as Edit-sharee'
            );

            const prevStampCheck = admin.EnableRLSSessionStamping;
            admin.EnableRLSSessionStamping = true;
            try {
                await RLSSessionContext.Instance.RunWithUser(f.SystemUser, async () => {
                    const sharedDelRows = await admin.ExecuteSQL<{ __mj_DeletedAt: Date | string | null }>(
                        f.IsPG
                            ? `SELECT "__mj_DeletedAt" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = '${editSharedConvId}'::uuid`
                            : `SELECT [__mj_DeletedAt] FROM [${f.CoreSchema}].[Conversation] WHERE [ID] = '${editSharedConvId}'`,
                        undefined,
                        { description: 'PT4 F2 B2 verify Edit-shared conv not soft-deleted', ignoreLogging: true },
                        f.SystemUser
                    );
                    Assert(
                        (sharedDelRows?.length ?? 0) === 1 && sharedDelRows![0].__mj_DeletedAt === null,
                        'PT4 F2 B2: Edit-sharee UserB was able to soft-delete UserA regular shared conversation!'
                    );

                    const childRows = await admin.ExecuteSQL<{ ID: string }>(
                        f.IsPG
                            ? `SELECT "ID" FROM "${f.CoreSchema}"."ConversationDetail" WHERE "ID" = '${sharedChildId}'::uuid`
                            : `SELECT [ID] FROM [${f.CoreSchema}].[ConversationDetail] WHERE [ID] = '${sharedChildId}'`,
                        undefined,
                        { description: 'PT4 F2 N1 verify UserB-authored child survived rejected spDeleteConversation', ignoreLogging: true },
                        f.SystemUser
                    );
                    Assert((childRows?.length ?? 0) === 1, 'PT4 F2 N1: Rejected non-owner spDeleteConversation deleted child row!');
                });
            } finally {
                admin.EnableRLSSessionStamping = prevStampCheck;
            }
        } finally {
            const prevChildClean = admin.EnableRLSSessionStamping;
            admin.EnableRLSSessionStamping = true;
            try {
                await RLSSessionContext.Instance.RunWithUser(f.SystemUser, async () => {
                    for (const id of [shareeControlDetailId, sharedChildId]) {
                        const delChildSQL = f.IsPG
                            ? `DELETE FROM "${f.CoreSchema}"."ConversationDetail" WHERE "ID" = '${id}'::uuid`
                            : `DELETE FROM [${f.CoreSchema}].[ConversationDetail] WHERE [ID] = '${id}'`;
                        await admin.ExecuteSQL(delChildSQL, undefined, { description: 'PT4 F2 N1 cleanup child', isMutation: true, ignoreLogging: true }, f.SystemUser).catch(() => undefined);
                    }
                });
            } finally {
                admin.EnableRLSSessionStamping = prevChildClean;
            }
        }
    } finally {
        const cleanups = [
            f.IsPG ? `DELETE FROM "${f.CoreSchema}"."ConversationDetail" WHERE "ID" = '${childlessDetailId}'::uuid` : `DELETE FROM [${f.CoreSchema}].[ConversationDetail] WHERE [ID] = '${childlessDetailId}'`,
            f.IsPG ? `DELETE FROM "${f.CoreSchema}"."Conversation" WHERE "ID" IN ('${childlessConv.ID}'::uuid, '${childlessDetailConv.ID}'::uuid)` : `DELETE FROM [${f.CoreSchema}].[Conversation] WHERE [ID] IN ('${childlessConv.ID}', '${childlessDetailConv.ID}')`,
        ];
        const prevClean = admin.EnableRLSSessionStamping;
        admin.EnableRLSSessionStamping = true;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.SystemUser, async () => {
                for (const stmt of cleanups) {
                    await admin.ExecuteSQL(stmt, undefined, { description: 'PT4 F2 cleanup', isMutation: true, ignoreLogging: true }, f.SystemUser).catch(() => undefined);
                }
            });
        } finally {
            admin.EnableRLSSessionStamping = prevClean;
        }
    }
}

/**
 * F3 / SF5: Verifies that (a) under full `rlsEnforcement.mode = 'off'` across all entities, a
 * non-`db_owner`, non-bypass login with NO session stamping can both update covered columns AND
 * execute F1's conversation delete with an attached AIAgentRun without trigger rejection; and
 * (b) once RLS is re-enabled, even a SQL Server login lacking `VIEW DEFINITION` is still blocked.
 */
export async function VerifyF3ModeOffInertAndNoViewDefEnforcement(f: OwnershipHardeningTestContext): Promise<void> {
    const admin = f.AdminProvider;
    const svc = f.ServiceProvider;
    const testConv = await SeedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F3_ModeOff_${f.Tag}`);
    const modeOffDelConv = await SeedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F3_ModeOffDel_${f.Tag}`);
    const modeOffRun = await SeedOwnedAgentRun(admin, f.SystemUser, f.UserA.ID, f.RefIDs.AgentID, modeOffDelConv.ID, `PT220_F3_ModeOffRun_${f.Tag}`);
    const { conn, platform } = CreateCodeGenConnectionForProvider(admin);
    const before = await LoadLiveRLSEnforcementState(conn, platform, 'mj_rls_bypass', f.CoreSchema);
    const skipExemption = !before.LoginExempt;

    try {
        try {
            // 1. SF5: Reconcile into full rlsEnforcement.mode = 'off' across all 26 entities
            const offRes = await ReconcileRLSEnforcement(
                admin,
                f.SystemUser,
                {
                    mode: 'off',
                    entityOverrides: {},
                    allowBootstrapEntities: false,
                    bypassRoleName: 'mj_rls_bypass',
                    classifyFilters: false,
                },
                null,
                conn,
                { AllowDropPolicies: true, SkipExemptionCheck: skipExemption }
            );
            Assert(offRes.Success, `PT4 F3/SF5: failed to reconcile rlsEnforcement.mode='off': ${offRes.Warnings.join('; ')}`);

            // 2. Non-db_owner, non-bypass login with NO session stamping updates Conversation.UserID -> MUST SUCCEED
            const swapOwnerToB = f.IsPG
                ? `UPDATE "${f.CoreSchema}"."Conversation" SET "UserID" = '${f.UserB.ID}'::uuid WHERE "ID" = '${testConv.ID}'::uuid`
                : `UPDATE [${f.CoreSchema}].[Conversation] SET [UserID] = '${f.UserB.ID}' WHERE [ID] = '${testConv.ID}'`;
            const swapOwnerBackToA = f.IsPG
                ? `UPDATE "${f.CoreSchema}"."Conversation" SET "UserID" = '${f.UserA.ID}'::uuid WHERE "ID" = '${testConv.ID}'::uuid`
                : `UPDATE [${f.CoreSchema}].[Conversation] SET [UserID] = '${f.UserA.ID}' WHERE [ID] = '${testConv.ID}'`;

            await svc.ExecuteSQL(
                swapOwnerToB,
                undefined,
                MarkInternalRLSSessionStampSkip({ description: 'PT4 F3 mode=off unstamped owner update to B', isMutation: true, ignoreLogging: true }, 'clear-only'),
                undefined
            );
            await svc.ExecuteSQL(
                swapOwnerBackToA,
                undefined,
                MarkInternalRLSSessionStampSkip({ description: 'PT4 F3 mode=off unstamped owner update back to A', isMutation: true, ignoreLogging: true }, 'clear-only'),
                undefined
            );

            // 3. SF5: Run F1's conversation soft-delete directly in mode='off' on unstamped non-exempt login -> MUST SUCCEED
            const modeOffDelSQL = f.IsPG
                ? `SELECT * FROM "${f.CoreSchema}"."spDeleteConversation"('${modeOffDelConv.ID}'::uuid)`
                : `EXEC [${f.CoreSchema}].[spDeleteConversation] @ID = '${modeOffDelConv.ID}'`;
            await svc.ExecuteSQL(
                modeOffDelSQL,
                undefined,
                MarkInternalRLSSessionStampSkip({ description: 'PT4 F3/SF5 mode=off unstamped spDeleteConversation', isMutation: true, ignoreLogging: true }, 'clear-only'),
                undefined
            );
        } finally {
            // 4. Always restore full sensitive RLS across all 26 entities
            await f.ReconcileSession.ReapplyAll();
        }

        // 5. SQL Server: verify a least-privilege login WITHOUT VIEW DEFINITION is still blocked by the trigger
        if (!f.IsPG && admin instanceof SQLServerDataProvider) {
            await VerifySQLServerNoViewDefinitionStillEnforced(admin, f.CoreSchema, testConv.ID, f.UserA, f.Tag);
        }
    } finally {
        const cleanups = [
            f.IsPG ? `DELETE FROM "${f.CoreSchema}"."AIAgentRun" WHERE "ID" = '${modeOffRun.ID}'::uuid` : `DELETE FROM [${f.CoreSchema}].[AIAgentRun] WHERE [ID] = '${modeOffRun.ID}'`,
            f.IsPG
                ? `DELETE FROM "${f.CoreSchema}"."Conversation" WHERE "ID" IN ('${testConv.ID}'::uuid, '${modeOffDelConv.ID}'::uuid)`
                : `DELETE FROM [${f.CoreSchema}].[Conversation] WHERE [ID] IN ('${testConv.ID}', '${modeOffDelConv.ID}')`,
        ];
        const prevClean = admin.EnableRLSSessionStamping;
        admin.EnableRLSSessionStamping = true;
        try {
            await RLSSessionContext.Instance.RunWithUser(f.SystemUser, async () => {
                for (const stmt of cleanups) {
                    await admin.ExecuteSQL(stmt, undefined, { description: 'PT4 F3 cleanup', isMutation: true, ignoreLogging: true }, f.SystemUser).catch(() => undefined);
                }
            });
        } finally {
            admin.EnableRLSSessionStamping = prevClean;
        }
    }
}

/**
 * F4 (PostgreSQL): Verifies that a role granted table DML privileges AFTER initial reconcile
 * (1) is detected by `IntrospectLiveRLSEnforcementState` as missing helper `EXECUTE` ACL,
 * (2) is repaired automatically on the next idempotent `ReconcileRLSEnforcement` run without
 *     requiring force,
 * (3) can subsequently read through the RLS policy without permission-denied errors, and
 * (4) preserves warm-twice idempotency on the following reconcile run.
 */
export async function VerifyF4PostgreSQLLateRoleHelperGrantReconcile(f: OwnershipHardeningTestContext): Promise<void> {
    if (!f.IsPG || !(f.AdminProvider instanceof PostgreSQLDataProvider)) {
        return;
    }
    const pool = f.AdminProvider.DatabaseConnection;
    const lateRole = `mj_pt220_f4_${randomBytes(4).toString('hex')}`;
    const stampA = BuildRLSSessionStamp(f.UserA);

    await pool.query(`CREATE ROLE "${lateRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    try {
        await pool.query(`GRANT USAGE ON SCHEMA "${f.CoreSchema}" TO "${lateRole}"`);
        await pool.query(`GRANT SELECT ON "${f.CoreSchema}"."Conversation" TO "${lateRole}"`);

        const clientBefore = await pool.connect();
        let beforeErr: unknown = null;
        try {
            await clientBefore.query(BuildFoldedPostgreSQLBeginAndStampSQL(stampA, s => clientBefore.escapeLiteral(s), { ReadOnly: true }));
            await clientBefore.query(`SET LOCAL ROLE "${lateRole}"`);
            await clientBefore.query(`SELECT "ID" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = $1::uuid`, [f.ConvA.ID]);
            await clientBefore.query('COMMIT;');
        } catch (err) {
            beforeErr = err;
            await clientBefore.query('ROLLBACK;').catch(() => undefined);
        } finally {
            clientBefore.release();
        }
        AssertSpecificDBRejection(beforeErr, true, 'permission denied for function', 'PT3 F4 lateRole before reconcile');

        const liveState = await f.AdminProvider.IntrospectLiveRLSEnforcementState();
        const convViolations = liveState.IntegrityViolationsByTable?.get(`${f.CoreSchema.toLowerCase()}.conversation`) ?? [];
        Assert(
            convViolations.some(v => v.includes(lateRole) && v.includes('EXECUTE')),
            `PT3 F4: IntrospectLiveRLSEnforcementState must flag missing helper EXECUTE grant for '${lateRole}', got: [${convViolations.join('; ')}]`
        );

        const { conn } = CreateCodeGenConnectionForProvider(f.AdminProvider);
        const reconcileRes = await ReconcileRLSEnforcement(
            f.AdminProvider,
            f.SystemUser,
            {
                mode: 'sensitive',
                entityOverrides: {},
                allowBootstrapEntities: false,
                bypassRoleName: 'mj_rls_bypass',
                classifyFilters: false,
            },
            null,
            conn,
            { AllowDropPolicies: false, SkipExemptionCheck: true }
        );
        Assert(reconcileRes.Success, `PT3 F4: idempotent reconcile failed: ${reconcileRes.Warnings.join('; ')}`);
        Assert(
            reconcileRes.PoliciesApplied.includes('MJ: Conversations'),
            `PT3 F4: idempotent reconcile must re-apply MJ: Conversations to repair '${lateRole}' helper EXECUTE grant; applied=[${reconcileRes.PoliciesApplied.join(', ')}]`
        );

        const clientAfter = await pool.connect();
        try {
            await clientAfter.query(BuildFoldedPostgreSQLBeginAndStampSQL(stampA, s => clientAfter.escapeLiteral(s), { ReadOnly: true }));
            await clientAfter.query(`SET LOCAL ROLE "${lateRole}"`);
            const res = await clientAfter.query<{ ID: string }>(
                `SELECT "ID" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = $1::uuid`,
                [f.ConvA.ID]
            );
            await clientAfter.query('COMMIT;');
            Assert(res.rows.length === 1 && UUIDsEqual(res.rows[0].ID, f.ConvA.ID), 'PT3 F4: lateRole must read UserA ConvA after idempotent reconcile');
        } catch (err) {
            await clientAfter.query('ROLLBACK;').catch(() => undefined);
            throw err;
        } finally {
            clientAfter.release();
        }

        const secondRes = await ReconcileRLSEnforcement(
            f.AdminProvider,
            f.SystemUser,
            {
                mode: 'sensitive',
                entityOverrides: {},
                allowBootstrapEntities: false,
                bypassRoleName: 'mj_rls_bypass',
                classifyFilters: false,
            },
            null,
            conn,
            { AllowDropPolicies: false, SkipExemptionCheck: true }
        );
        Assert(
            secondRes.Success && secondRes.PoliciesApplied.length === 0,
            `PT3 F4: second reconcile must skip all unchanged entities; applied=[${secondRes.PoliciesApplied.join(', ')}]`
        );
    } finally {
        await pool.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${f.CoreSchema}" FROM "${lateRole}"`).catch(() => undefined);
        await pool.query(`REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${f.CoreSchema}" FROM "${lateRole}"`).catch(() => undefined);
        await pool.query(`REVOKE USAGE ON SCHEMA "${f.CoreSchema}" FROM "${lateRole}"`).catch(() => undefined);
        await pool.query(`DROP ROLE IF EXISTS "${lateRole}"`).catch(() => undefined);
    }
}
