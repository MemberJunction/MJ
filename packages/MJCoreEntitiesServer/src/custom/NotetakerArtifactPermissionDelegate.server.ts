import { LogError, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    ArtifactDelegateContext,
    BaseArtifactPermissionDelegate,
    DelegatePermissionDecision,
    MJNotetakerSessionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const NOTETAKER_SESSION_ENTITY_NAME = 'MJ: Notetaker Sessions';
const NOTETAKER_PARTICIPANT_ENTITY_NAME = 'MJ: Notetaker Session Participants';

/**
 * Fail-closed {@link BaseArtifactPermissionDelegate} for MJ Docs published from
 * `MJ: Notetaker Notes` (`DelegateEntityName = 'MJ: Notetaker Sessions'`).
 *
 * Authorization rules:
 * - Session owner (`OwnerUserID`) receives Read, Edit, Delete, and Share.
 * - When `VisibilityScope = 'Private'`, every non-owner is hard-denied (`false`).
 * - When `VisibilityScope = 'Participants'`, non-owners receive `CanRead = true` ONLY if they
 *   hold a `MJ: Notetaker Session Participants` row with `CanRead = 1` for that session;
 *   all write/delete/share actions are denied (`false`).
 * - When `VisibilityScope = 'Shared'`, `CanRead = 1` participants receive `CanRead = true` and
 *   other users `'Defer'` so explicit `MJ: Artifact Permissions` / `MJ: Resource Permissions`
 *   govern read access; write/delete/share remain owner-only (`false`).
 */
@RegisterClass(BaseArtifactPermissionDelegate, NOTETAKER_SESSION_ENTITY_NAME)
export class NotetakerArtifactPermissionDelegate extends BaseArtifactPermissionDelegate {
    public async CanRead(context: ArtifactDelegateContext, user: UserInfo): Promise<DelegatePermissionDecision> {
        const session = await this.loadSession(context, user);
        if (!session) {
            return false;
        }
        if (UUIDsEqual(session.OwnerUserID, user.ID)) {
            return true;
        }
        if (session.VisibilityScope === 'Private') {
            return false;
        }
        if (await this.isReadableParticipant(context, session.ID, user)) {
            return true;
        }
        return session.VisibilityScope === 'Shared' ? 'Defer' : false;
    }

    public async CanEdit(context: ArtifactDelegateContext, user: UserInfo): Promise<DelegatePermissionDecision> {
        return this.isOwner(context, user);
    }

    public override async CanDelete(context: ArtifactDelegateContext, user: UserInfo): Promise<DelegatePermissionDecision> {
        return this.isOwner(context, user);
    }

    public override async CanShare(context: ArtifactDelegateContext, user: UserInfo): Promise<DelegatePermissionDecision> {
        return this.isOwner(context, user);
    }

    private async isOwner(context: ArtifactDelegateContext, user: UserInfo): Promise<boolean> {
        const session = await this.loadSession(context, user);
        if (!session) {
            return false;
        }
        return UUIDsEqual(session.OwnerUserID, user.ID);
    }

    private async loadSession(
        context: ArtifactDelegateContext,
        user: UserInfo
    ): Promise<Pick<MJNotetakerSessionEntity, 'ID' | 'OwnerUserID' | 'VisibilityScope'> | null> {
        if (!IsValidUUID(context.DelegateRecordID)) {
            return null;
        }
        try {
            const lookupUser = (await WellKnownUserSource.Instance.GetSystemUser(context.Provider)) ?? user;
            const session = await context.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                NOTETAKER_SESSION_ENTITY_NAME,
                lookupUser
            );
            const loaded = await session.Load(context.DelegateRecordID);
            if (!loaded) {
                return null;
            }
            return {
                ID: session.ID,
                OwnerUserID: session.OwnerUserID,
                VisibilityScope: session.VisibilityScope,
            };
        } catch (error) {
            LogError(
                `NotetakerArtifactPermissionDelegate.loadSession failed closed for session '${context.DelegateRecordID}': ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return null;
        }
    }

    private async isReadableParticipant(
        context: ArtifactDelegateContext,
        sessionId: string,
        user: UserInfo
    ): Promise<boolean> {
        if (!IsValidUUID(sessionId) || !IsValidUUID(user.ID)) {
            return false;
        }
        try {
            const lookupUser = (await WellKnownUserSource.Instance.GetSystemUser(context.Provider)) ?? user;
            const rv = RunView.FromMetadataProvider(context.Provider);
            const res = await rv.RunView<{ ID: string }>(
                {
                    EntityName: NOTETAKER_PARTICIPANT_ENTITY_NAME,
                    ExtraFilter:
                        `NotetakerSessionID = '${EscapeSQLString(sessionId)}' ` +
                        `AND UserID = '${EscapeSQLString(user.ID)}' ` +
                        `AND CanRead = 1`,
                    Fields: ['ID'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                lookupUser
            );
            return res.Success && Array.isArray(res.Results) && res.Results.length > 0;
        } catch (error) {
            LogError(
                `NotetakerArtifactPermissionDelegate.isReadableParticipant failed closed for session '${sessionId}': ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return false;
        }
    }
}
