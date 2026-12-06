/**
 * Live dual-database (SQL Server & PostgreSQL) verification helpers for post-merge
 * fixes F1, F2, F3, and F4, invoked from `IT220` (`rls-security-pentest.checks.ts`).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import sql from 'mssql';
import {
    MarkInternalRLSSessionStampSkip,
    RLSSessionContext,
    UserInfo,
} from '@memberjunction/core';
import {
    MJAIAgentRunEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJNotetakerSessionEntity,
    MJTranscriptEntity,
} from '@memberjunction/core-entities';
import {
    LoadLiveRLSEnforcementState,
    ReconcileRLSEnforcement,
} from '@memberjunction/codegen-lib';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    PostgreSQLDataProvider,
} from '@memberjunction/postgresql-dataprovider';
import { BuildRLSSessionStamp } from '@memberjunction/core';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';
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
 * F1 (R6): Verifies that (a) owners can delete a conversation that has attached AIAgentRun rows
 * under a non-exempt login, soft-deleting the Conversation (__mj_DeletedAt stamped, hidden from
 * vwConversations) while preserving the AIAgentRun row with ConversationID detached to NULL;
 * (b) reassigning AIAgentRun.ConversationID (X -> Y) remains rejected with 51002/42501; and
 * (c) NotetakerSession.TranscriptID permits X -> NULL detach while rejecting X -> Y reassignment.
 */
export async function VerifyF1SoftDeleteAndTriggerAlignment(f: OwnershipHardeningTestContext): Promise<void> {
    const svc = f.ServiceProvider;
    const admin = f.AdminProvider;
    const convName = `PT220_F1_Conv_${f.Tag}`;
    const convToDelete = await seedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, convName);
    const attachedRun = await seedOwnedAgentRun(admin, f.SystemUser, f.UserA.ID, f.RefIDs.AgentID, convToDelete.ID, `PT220_F1_Run_${f.Tag}`);
    // N2 fixture: a run owned by UserB bound to UserA's conversation — UserB owns the run so RLS allows UPDATE,
    // exercising the N2 trigger guard that blocks non-parent-owner X -> NULL detach.
    const crossParentRun = await seedOwnedAgentRun(admin, f.SystemUser, f.UserB.ID, f.RefIDs.AgentID, f.ConvA.ID, `PT220_F1_N2_Run_${f.Tag}`);
    const { t1, t2, ns } = await seedNotetakerTranscriptFixture(admin, f.SystemUser, f.UserA.ID, f.Tag);
    const tOtherUser = await seedOwnedTranscript(admin, f.SystemUser, f.UserB.ID, `PT220_F1_TB_${f.Tag}`);

    try {
        // Positive control BEFORE delete (I6): UserSearchString finds the live conversation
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

        // 1. Reassigning AIAgentRun.ConversationID to another conversation (X -> Y) MUST still fail with trigger error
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

        // 2. Owner deletes conversation with attached AIAgentRun through ORM (spDeleteConversation) as non-exempt login
        const ownerConv = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
        const loaded = await RLSSessionContext.Instance.RunWithUser(f.UserA, () => ownerConv.Load(convToDelete.ID));
        Assert(loaded, 'PT4 F1: UserA must load own conversation before deleting');
        const deleted = await RLSSessionContext.Instance.RunWithUser(f.UserA, () => ownerConv.Delete());
        Assert(deleted, `PT4 F1: UserA failed to delete own conversation with attached AIAgentRun: ${ownerConv.LatestResult?.CompleteMessage ?? ''}`);

        // 3. Verify MJ Core soft-delete (F1c): invisible via vwConversations across RunView (owner,
        //    second user, System), BaseEntity.Load, and UserSearchString search, while physical row
        //    shell remains retained with __mj_DeletedAt stamped for admin observability.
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

        const ownerSearchAfter = await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.RunView<{ ID: string }>(
                { EntityName: 'MJ: Conversations', UserSearchString: convName, Fields: ['ID'], ResultType: 'simple' },
                f.UserA
            )
        );
        Assert(
            ownerSearchAfter.Success && ownerSearchAfter.Results.length === 0,
            'PT4 F1(c): soft-deleted conversation must not appear in UserSearchString search results'
        );

        const reloadAfterDel = await svc.GetEntityObject<MJConversationEntity>('MJ: Conversations', f.UserA);
        const reloaded = await RLSSessionContext.Instance.RunWithUser(f.UserA, () => reloadAfterDel.Load(convToDelete.ID));
        Assert(!reloaded, 'PT4 F1(c): BaseEntity.Load must return false for soft-deleted conversation');

        const rawConvSQL = f.IsPG
            ? `SELECT "ID", "__mj_DeletedAt" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = '${convToDelete.ID}'::uuid`
            : `SELECT [ID], [__mj_DeletedAt] FROM [${f.CoreSchema}].[Conversation] WHERE [ID] = '${convToDelete.ID}'`;
        const sysRawRows = await RLSSessionContext.Instance.RunWithUser(f.SystemUser, () =>
            svc.ExecuteSQL<{ ID: string; __mj_DeletedAt: Date | string | null }>(
                rawConvSQL,
                undefined,
                { description: 'PT4 F1 System raw observability check on non-exempt login', ignoreLogging: true },
                f.SystemUser
            )
        );
        Assert(
            (sysRawRows?.length ?? 0) === 1 && sysRawRows![0].__mj_DeletedAt !== null,
            'PT4 F1: soft-deleted Conversation row must remain visible to System role in base table with __mj_DeletedAt stamped for observability'
        );

        // 4. Verify AIAgentRun survived with ConversationID detached to NULL, AND (B1) two-step rebinding
        //    to another user's conversation (NULL -> ConvB) or to the soft-deleted conversation MUST fail!
        const rawRunSQL = f.IsPG
            ? `SELECT "ID", "ConversationID" FROM "${f.CoreSchema}"."AIAgentRun" WHERE "ID" = '${attachedRun.ID}'::uuid`
            : `SELECT [ID], [ConversationID] FROM [${f.CoreSchema}].[AIAgentRun] WHERE [ID] = '${attachedRun.ID}'`;
        const rawRunRows = await admin.ExecuteSQL<{ ID: string; ConversationID: string | null }>(
            rawRunSQL,
            undefined,
            MarkInternalRLSSessionStampSkip({ description: 'PT4 F1 verify AIAgentRun preserved', ignoreLogging: true }, 'clear-only'),
            undefined
        );
        Assert(
            (rawRunRows?.length ?? 0) === 1 && rawRunRows![0].ConversationID === null,
            'PT4 F1: AIAgentRun must survive parent conversation delete with ConversationID = NULL'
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

        // 5. NotetakerSession.TranscriptID: reject direct X -> Y reassignment, allow X -> NULL detach,
        //    AND (B1) reject two-step NULL -> other user's Transcript rebinding!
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

        // N3 B1 positive control: UserA CAN bind a detached NotetakerSession (NULL -> own Transcript t2)
        const rebindOwnTranscriptSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."NotetakerSession" SET "TranscriptID" = '${t2.ID}'::uuid WHERE "ID" = '${ns.ID}'::uuid`
            : `UPDATE [${f.CoreSchema}].[NotetakerSession] SET [TranscriptID] = '${t2.ID}' WHERE [ID] = '${ns.ID}'`;
        await RLSSessionContext.Instance.RunWithUser(f.UserA, () =>
            svc.ExecuteSQL(rebindOwnTranscriptSQL, undefined, { description: 'PT4 F1 B1 positive bind NotetakerSession to own Transcript t2', isMutation: true, ignoreLogging: true }, f.UserA)
        );
    } finally {
        await cleanupF1Fixture(admin, f.SystemUser, f.IsPG, f.CoreSchema, convToDelete.ID, attachedRun.ID, crossParentRun.ID, ns.ID, t1.ID, t2.ID, tOtherUser.ID);
    }
}

/**
 * F2 (incl. B2): Verifies that attempting to modify primary-key `ID` in an UPDATE statement is explicitly
 * rejected with the trigger's specific error on both SQL Server (51002) and PostgreSQL (42501),
 * and that non-owners cannot stamp `__mj_DeletedAt` on ANY conversation (regular Edit-shared or field-anchored).
 */
export async function VerifyF2PrimaryKeyAndSoftDeleteGuards(
    f: OwnershipHardeningTestContext,
    editSharedConvId: string
): Promise<void> {
    const svc = f.ServiceProvider;
    const admin = f.AdminProvider;
    // Seed a childless Conversation (and childless ConversationDetail) so FK constraints
    // do not intercept the UPDATE before the AFTER UPDATE ownership trigger fires.
    const childlessConv = await seedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F2_Childless_${f.Tag}`);
    const childlessDetailConv = await seedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F2_DetParent_${f.Tag}`);
    const childlessDetailId = await seedOwnedConversationDetailId(admin, f.SystemUser, f.UserA, childlessDetailConv.ID, `PT220_F2_Det_${f.Tag}`);
    const fakeConvId = randomUUID();
    const fakeDetailId = randomUUID();

    try {
        // 1. Primary-key ID mutation on childless Conversation (keeping UserID valid for RLS so
        //    the AFTER UPDATE ownership trigger is exercised directly) MUST fail with 51002 / 42501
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

        // 2. Primary-key ID + ConversationID mutation between two UserA-owned conversations (so RLS
        //    block predicates pass and ONLY the F2 trigger check blocks it) MUST fail with 51002 / 42501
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

        // 3. Non-owner attempting to soft-delete a field-anchored conversation via __mj_DeletedAt MUST fail with owner-only trigger error
        const softDelNonOwnerSQL = f.IsPG
            ? `UPDATE "${f.CoreSchema}"."Conversation" SET "__mj_DeletedAt" = NOW() AT TIME ZONE 'UTC' WHERE "ID" = '${f.FieldAnchoredConvA.ID}'::uuid`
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

        // 4. B2 + N3 + N1: Regular Edit-shared conversation — first prove UserB CAN update Name
        //    (positive control proving RLS grants UPDATE on editSharedConvId) and CAN delete a
        //    UserB-authored ConversationDetail in editSharedConvId (proving cascade DELETE of
        //    UserB's child would succeed without an atomic rollback), then verify:
        //    (a) raw UPDATE setting __mj_DeletedAt is rejected by the B2 owner-only trigger, and
        //    (b) calling ORM Delete() (spDeleteConversation) as UserB fails with the exact owner-only
        //        trigger error AND rolls back atomically so UserB's surviving child detail is intact (N1).
        const shareeControlDetailId = await seedOwnedConversationDetailId(admin, f.SystemUser, f.UserB, editSharedConvId, `PT220_F2_N1_PosCtrl_${f.Tag}`);
        const sharedChildId = await seedOwnedConversationDetailId(admin, f.SystemUser, f.UserB, editSharedConvId, `PT220_F2_N1_Child_${f.Tag}`);
        try {
            const posEditNameSQL = f.IsPG
                ? `UPDATE "${f.CoreSchema}"."Conversation" SET "Name" = 'PT220_EditSharee_Updated_${f.Tag}' WHERE "ID" = '${editSharedConvId}'::uuid`
                : `UPDATE [${f.CoreSchema}].[Conversation] SET [Name] = N'PT220_EditSharee_Updated_${f.Tag}' WHERE [ID] = '${editSharedConvId}'`;
            await RLSSessionContext.Instance.RunWithUser(f.UserB, () =>
                svc.ExecuteSQL(posEditNameSQL, undefined, { description: 'PT4 F2 B2/N3 positive control Edit-sharee update Name', isMutation: true, ignoreLogging: true }, f.UserB)
            );

            // N1 positive control: UserB CAN delete their own ConversationDetail in editSharedConvId
            const posCtrlDetail = await svc.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', f.UserB);
            const posCtrlLoaded = await RLSSessionContext.Instance.RunWithUser(f.UserB, () => posCtrlDetail.Load(shareeControlDetailId));
            Assert(posCtrlLoaded, 'PT4 F2 N1 positive control: UserB must load own detail in Edit-shared conversation');
            const posCtrlDeleted = await RLSSessionContext.Instance.RunWithUser(f.UserB, () => posCtrlDetail.Delete());
            Assert(posCtrlDeleted, `PT4 F2 N1 positive control: UserB must be able to delete own detail in Edit-shared conversation: ${posCtrlDetail.LatestResult?.CompleteMessage ?? ''}`);

            const softDelSharedSQL = f.IsPG
                ? `UPDATE "${f.CoreSchema}"."Conversation" SET "__mj_DeletedAt" = NOW() AT TIME ZONE 'UTC' WHERE "ID" = '${editSharedConvId}'::uuid`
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

            // N1: Edit-sharee invokes spDeleteConversation directly at DB layer — the cascade has RLS
            // permission to delete UserB's own ConversationDetail, then the soft-delete UPDATE hits the
            // B2 owner-only trigger and MUST roll back atomically so UserB's child detail survives!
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
                    const checkSharedNotDeletedSQL = f.IsPG
                        ? `SELECT "__mj_DeletedAt" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = '${editSharedConvId}'::uuid`
                        : `SELECT [__mj_DeletedAt] FROM [${f.CoreSchema}].[Conversation] WHERE [ID] = '${editSharedConvId}'`;
                    const sharedDelRows = await admin.ExecuteSQL<{ __mj_DeletedAt: Date | string | null }>(
                        checkSharedNotDeletedSQL,
                        undefined,
                        { description: 'PT4 F2 B2 verify Edit-shared conv not soft-deleted', ignoreLogging: true },
                        f.SystemUser
                    );
                    Assert(
                        (sharedDelRows?.length ?? 0) === 1 && sharedDelRows![0].__mj_DeletedAt === null,
                        'PT4 F2 B2: Edit-sharee UserB was able to soft-delete UserA regular shared conversation!'
                    );

                    const checkChildSurvivedSQL = f.IsPG
                        ? `SELECT "ID" FROM "${f.CoreSchema}"."ConversationDetail" WHERE "ID" = '${sharedChildId}'::uuid`
                        : `SELECT [ID] FROM [${f.CoreSchema}].[ConversationDetail] WHERE [ID] = '${sharedChildId}'`;
                    const childRows = await admin.ExecuteSQL<{ ID: string }>(
                        checkChildSurvivedSQL,
                        undefined,
                        { description: 'PT4 F2 N1 verify UserB-authored child ConversationDetail survived rejected Delete()', ignoreLogging: true },
                        f.SystemUser
                    );
                    Assert(
                        (childRows?.length ?? 0) === 1,
                        'PT4 F2 N1: Rejected non-owner spDeleteConversation deleted UserB-authored child ConversationDetail without atomic rollback!'
                    );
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
 * F3: Verifies that (a) when RLS is disabled on a table (`rlsEnforcement.mode = 'off'`, no enabled
 * policy), a non-`db_owner`, non-bypass login with NO session stamping can update covered columns
 * without trigger rejection; and (b) once RLS is re-enabled, even a SQL Server login lacking
 * `VIEW DEFINITION` is still blocked by the trigger (verifying `WITH EXECUTE AS OWNER` catalog check).
 */
export async function VerifyF3ModeOffInertAndNoViewDefEnforcement(f: OwnershipHardeningTestContext): Promise<void> {
    const admin = f.AdminProvider;
    const svc = f.ServiceProvider;
    const testConv = await seedOwnedConversation(admin, f.SystemUser, f.UserA.ID, f.RefIDs.EnvironmentID, `PT220_F3_ModeOff_${f.Tag}`);
    const { conn, platform } = CreateCodeGenConnectionForProvider(admin);
    const before = await LoadLiveRLSEnforcementState(conn, platform, 'mj_rls_bypass', f.CoreSchema);
    const skipExemption = !before.LoginExempt;

    try {
        try {
            // 1. Temporarily disable RLS ONLY on MJ: Conversations (simulating mode='off' for that table)
            const offRes = await ReconcileRLSEnforcement(
                admin,
                f.SystemUser,
                {
                    mode: 'sensitive',
                    entityOverrides: { 'MJ: Conversations': 'off' },
                    allowBootstrapEntities: false,
                    bypassRoleName: 'mj_rls_bypass',
                    classifyFilters: false,
                },
                null,
                conn,
                { AllowDropPolicies: true, SkipExemptionCheck: skipExemption }
            );
            Assert(offRes.Success, `PT4 F3: failed to drop RLS on MJ: Conversations for mode=off test: ${offRes.Warnings.join('; ')}`);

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
        } finally {
            // 3. Always re-enable RLS on MJ: Conversations before returning or checking enforcement
            await f.ReconcileSession.ReapplyAll();
        }

        // 4. SQL Server: verify a least-privilege login WITHOUT VIEW DEFINITION is still blocked by the trigger
        if (!f.IsPG && admin instanceof SQLServerDataProvider) {
            await verifySQLServerNoViewDefinitionStillEnforced(admin, f.CoreSchema, testConv.ID, f.UserA, f.Tag);
        }
    } finally {
        // Cleanup throwaway conversation row physically even if a check throws
        const delSQL = f.IsPG
            ? `DELETE FROM "${f.CoreSchema}"."Conversation" WHERE "ID" = '${testConv.ID}'::uuid`
            : `DELETE FROM [${f.CoreSchema}].[Conversation] WHERE [ID] = '${testConv.ID}'`;
        await admin
            .ExecuteSQL(
                delSQL,
                undefined,
                MarkInternalRLSSessionStampSkip({ description: 'PT4 F3 cleanup conversation', isMutation: true, ignoreLogging: true }, 'clear-only'),
                undefined
            )
            .catch(() => undefined);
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

        // 1. Before next reconcile: direct read under lateRole fails with 42501 on helper function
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

        // 2. Introspection detects the missing helper EXECUTE grant on __mj.conversation
        const liveState = await f.AdminProvider.IntrospectLiveRLSEnforcementState();
        const convViolations = liveState.IntegrityViolationsByTable?.get(`${f.CoreSchema.toLowerCase()}.conversation`) ?? [];
        Assert(
            convViolations.some(v => v.includes(lateRole) && v.includes('lacks EXECUTE on RLS helper function')),
            `PT3 F4: IntrospectLiveRLSEnforcementState missed stale helper EXECUTE grant for '${lateRole}'; got: [${convViolations.join('; ')}]`
        );

        // 3. Next idempotent ReconcileRLSEnforcement repairs the grant (does NOT skip MJ: Conversations)
        const repairRes = await f.ReconcileSession.ReapplyAll();
        Assert(
            repairRes.PoliciesApplied.includes('MJ: Conversations'),
            `PT3 F4: ReconcileRLSEnforcement skipped MJ: Conversations despite missing helper grant for '${lateRole}'!`
        );

        // 4. After reconcile: lateRole reads through the policy cleanly (sees ConvA, never ConvB)
        const clientAfter = await pool.connect();
        try {
            await clientAfter.query(BuildFoldedPostgreSQLBeginAndStampSQL(stampA, s => clientAfter.escapeLiteral(s), { ReadOnly: true }));
            await clientAfter.query(`SET LOCAL ROLE "${lateRole}"`);
            const res = await clientAfter.query<{ ID: string }>(
                `SELECT "ID" FROM "${f.CoreSchema}"."Conversation" WHERE "ID" IN ($1::uuid, $2::uuid)`,
                [f.ConvA.ID, f.ConvB.ID]
            );
            await clientAfter.query('COMMIT;');
            AssertEqual(res.rows.length, 1, 'PT3 F4: lateRole should see exactly UserA ConvA after reconcile');
            Assert(UUIDsEqual(res.rows[0].ID, f.ConvA.ID), 'PT3 F4: lateRole returned wrong conversation row');
        } finally {
            await clientAfter.query('ROLLBACK;').catch(() => undefined);
            clientAfter.release();
        }

        // 5. Warm-twice idempotency: second reconcile skips MJ: Conversations cleanly
        const warmRes = await f.ReconcileSession.ReapplyAll();
        Assert(
            warmRes.PoliciesSkippedUnchanged.includes('MJ: Conversations'),
            'PT3 F4: second ReconcileRLSEnforcement did not hash-skip MJ: Conversations after helper grant repair'
        );
    } finally {
        await pool.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${f.CoreSchema}" FROM "${lateRole}"`).catch(() => undefined);
        await pool.query(`REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA "${f.CoreSchema}" FROM "${lateRole}"`).catch(() => undefined);
        await pool.query(`REVOKE USAGE ON SCHEMA "${f.CoreSchema}" FROM "${lateRole}"`).catch(() => undefined);
        await pool.query(`DROP ROLE IF EXISTS "${lateRole}"`).catch(() => undefined);
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

async function seedOwnedConversation(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    environmentId: string,
    name: string
): Promise<MJConversationEntity> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const c = await admin.GetEntityObject<MJConversationEntity>('MJ: Conversations', sysUser);
            c.NewRecord();
            c.UserID = ownerUserId;
            c.Name = name;
            c.EnvironmentID = environmentId;
            c.IsArchived = false;
            c.IsPinned = false;
            c.IsResolved = false;
            c.Status = 'Available';
            Assert(await c.Save(), `Seed ${name} failed: ${c.LatestResult?.CompleteMessage ?? ''}`);
            return c;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

async function seedOwnedConversationDetailId(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUser: UserInfo,
    conversationId: string,
    message: string
): Promise<string> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const d = await admin.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', ownerUser);
            d.NewRecord();
            d.ConversationID = conversationId;
            d.UserID = ownerUser.ID;
            d.Role = 'User';
            d.Message = message;
            d.HiddenToUser = false;
            d.IsPinned = false;
            d.OriginalMessageChanged = false;
            Assert(
                await RLSSessionContext.Instance.RunWithUser(ownerUser, () => d.Save()),
                `Seed ${message} failed: ${d.LatestResult?.CompleteMessage ?? ''}`
            );
            return d.ID;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

async function seedOwnedAgentRun(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    agentId: string,
    conversationId: string,
    runName: string
): Promise<MJAIAgentRunEntity> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const r = await admin.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', sysUser);
            r.NewRecord();
            r.AgentID = agentId;
            r.UserID = ownerUserId;
            r.ConversationID = conversationId;
            r.Status = 'Completed';
            r.StartedAt = new Date();
            r.RunName = runName;
            Assert(await r.Save(), `Seed ${runName} failed: ${r.LatestResult?.CompleteMessage ?? ''}`);
            return r;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

async function seedNotetakerTranscriptFixture(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    tag: string
): Promise<{ t1: MJTranscriptEntity; t2: MJTranscriptEntity; ns: MJNotetakerSessionEntity }> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const ntTypes = await admin.RunView<{ ID: string }>(
                { EntityName: 'MJ: Notetaker Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
                sysUser
            );
            Assert(ntTypes.Success && ntTypes.Results.length > 0, 'PT4 F1: requires at least one MJ: Notetaker Types row');

            const t1 = await admin.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', sysUser);
            t1.NewRecord();
            t1.OwnerUserID = ownerUserId;
            t1.Title = `PT220_F1_T1_${tag}`;
            t1.SourceKind = 'FileUpload';
            t1.Status = 'Ready';
            t1.VisibilityScope = 'Private';
            t1.SegmentCount = 0;
            t1.WordCount = 0;
            Assert(await t1.Save(), `Seed t1 failed: ${t1.LatestResult?.CompleteMessage ?? ''}`);

            const t2 = await admin.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', sysUser);
            t2.NewRecord();
            t2.OwnerUserID = ownerUserId;
            t2.Title = `PT220_F1_T2_${tag}`;
            t2.SourceKind = 'FileUpload';
            t2.Status = 'Ready';
            t2.VisibilityScope = 'Private';
            t2.SegmentCount = 0;
            t2.WordCount = 0;
            Assert(await t2.Save(), `Seed t2 failed: ${t2.LatestResult?.CompleteMessage ?? ''}`);

            const ns = await admin.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', sysUser);
            ns.NewRecord();
            ns.OwnerUserID = ownerUserId;
            ns.NotetakerTypeID = ntTypes.Results[0].ID;
            ns.Title = `PT220_F1_NS_${tag}`;
            ns.TranscriptID = t1.ID;
            ns.Status = 'Completed';
            ns.CaptureSurface = 'Import';
            ns.DisclosureMethod = 'Calendar Invite Notice';
            ns.DisclosurePostedAt = new Date();
            ns.VisibilityScope = 'Private';
            ns.AudioRetentionPolicy = 'Delete After Transcription';
            Assert(await ns.Save(), `Seed ns failed: ${ns.LatestResult?.CompleteMessage ?? ''}`);

            return { t1, t2, ns };
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

async function seedOwnedTranscript(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    title: string
): Promise<MJTranscriptEntity> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const t = await admin.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', sysUser);
            t.NewRecord();
            t.OwnerUserID = ownerUserId;
            t.Title = title;
            t.SourceKind = 'FileUpload';
            t.Status = 'Ready';
            t.VisibilityScope = 'Private';
            t.SegmentCount = 0;
            t.WordCount = 0;
            Assert(await t.Save(), `Seed ${title} failed: ${t.LatestResult?.CompleteMessage ?? ''}`);
            return t;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

async function cleanupF1Fixture(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    isPG: boolean,
    coreSchema: string,
    convId: string,
    runId: string,
    crossParentRunId: string,
    nsId: string,
    t1Id: string,
    t2Id: string,
    tOtherUserId: string
): Promise<void> {
    const statements = [
        isPG ? `DELETE FROM "${coreSchema}"."NotetakerSession" WHERE "ID" = '${nsId}'::uuid` : `DELETE FROM [${coreSchema}].[NotetakerSession] WHERE [ID] = '${nsId}'`,
        isPG
            ? `DELETE FROM "${coreSchema}"."Transcript" WHERE "ID" IN ('${t1Id}'::uuid, '${t2Id}'::uuid, '${tOtherUserId}'::uuid)`
            : `DELETE FROM [${coreSchema}].[Transcript] WHERE [ID] IN ('${t1Id}', '${t2Id}', '${tOtherUserId}')`,
        isPG
            ? `DELETE FROM "${coreSchema}"."AIAgentRun" WHERE "ID" IN ('${runId}'::uuid, '${crossParentRunId}'::uuid)`
            : `DELETE FROM [${coreSchema}].[AIAgentRun] WHERE [ID] IN ('${runId}', '${crossParentRunId}')`,
        isPG ? `DELETE FROM "${coreSchema}"."Conversation" WHERE "ID" = '${convId}'::uuid` : `DELETE FROM [${coreSchema}].[Conversation] WHERE [ID] = '${convId}'`,
    ];
    const prevStamp = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            for (const stmt of statements) {
                await admin
                    .ExecuteSQL(stmt, undefined, { description: 'PT4 F1 cleanup', isMutation: true, ignoreLogging: true }, sysUser)
                    .catch(() => undefined);
            }
        });
    } finally {
        admin.EnableRLSSessionStamping = prevStamp;
    }
}

async function verifySQLServerNoViewDefinitionStillEnforced(
    admin: SQLServerDataProvider,
    coreSchema: string,
    convId: string,
    userA: UserInfo,
    tag: string
): Promise<void> {
    const adminPool = admin.ConfigData.ConnectionPool;
    const noVdLogin = `mj_pt220_novd_${tag}`;
    const noVdPwd = `NoVd#${randomBytes(6).toString('hex')}!`;
    let noVdPool: sql.ConnectionPool | undefined;

    try {
        await adminPool.request().query(`CREATE LOGIN [${noVdLogin}] WITH PASSWORD = N'${EscapeSQLString(noVdPwd)}', CHECK_POLICY = OFF`);
        await adminPool.request().query(`CREATE USER [${noVdLogin}] FOR LOGIN [${noVdLogin}]`);
        // Deliberately NO VIEW DEFINITION grant on schema or database!
        await adminPool.request().query(`GRANT SELECT, UPDATE ON [${coreSchema}].[Conversation] TO [${noVdLogin}]`);

        const poolCfg = (adminPool as sql.ConnectionPool & { config: sql.config }).config;
        noVdPool = await new sql.ConnectionPool({
            ...poolCfg,
            user: noVdLogin,
            password: noVdPwd,
            pool: { max: 1, min: 1, idleTimeoutMillis: 15000 },
        }).connect();

        const roleIds = (userA.UserRoles ?? []).map(r => r.RoleID.toLowerCase()).join(',');
        const fakeNewId = randomUUID();
        let errCaught: unknown = null;
        try {
            // Mutate primary key ID on childless testConv (keeping UserID = UserA so the RLS
            // AFTER UPDATE block predicate passes and no CHECK/FK constraint fires, forcing
            // the AFTER UPDATE trigger and its WITH EXECUTE AS OWNER catalog check to fire and
            // reject with 51002 even without VIEW DEFINITION).
            await noVdPool
                .request()
                .input('uid', sql.NVarChar(4000), userA.ID.toLowerCase())
                .input('rids', sql.NVarChar(4000), roleIds)
                .input('cid', sql.UniqueIdentifier, convId)
                .input('newId', sql.UniqueIdentifier, fakeNewId)
                .query(
                    `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
                     EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
                     UPDATE [${coreSchema}].[Conversation] SET [ID] = @newId WHERE [ID] = @cid;`
                );
        } catch (err) {
            errCaught = err;
        }
        AssertSpecificDBRejection(
            errCaught,
            false,
            'Primary key column ID on Conversation cannot be modified',
            'PT4 F3 SQL Server least-privilege login without VIEW DEFINITION'
        );
    } finally {
        if (noVdPool) await noVdPool.close().catch(() => undefined);
        await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${noVdLogin}') DROP USER [${noVdLogin}]`).catch(() => undefined);
        await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${noVdLogin}') DROP LOGIN [${noVdLogin}]`).catch(() => undefined);
    }
}
