import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import { ConversationEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual, UUIDSet } from '@memberjunction/global';

/**
 * Outcome of checking whether an existing artifact version is already linked as `Output`
 * on a reply's active conversation/branch path.
 */
export type ExistingOutputLinkPathState = 'already_on_path' | 'not_on_path' | 'error';

/**
 * Checks whether `versionId` already has an `Output` link in `MJ: Conversation Detail Artifacts`
 * on `conversationDetailId` itself or on another message along the same conversation/branch path.
 *
 * Prevents unchanged agent payloads from creating duplicate `ConversationDetailArtifact` links
 * on every subsequent chat turn while still allowing a forked branch to link a version that only
 * existed on a sibling branch outside its scope.
 *
 * Fails closed (`'error'`) on database read failure so no duplicate link is ever written blindly.
 */
export async function CheckExistingOutputLinksOnConversationPath(
    conversationDetailId: string,
    versionId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<ExistingOutputLinkPathState> {
    const safeVersionId = EscapeSQLString(versionId.trim());
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<{ ID: string; ConversationDetailID?: string }>({
        EntityName: 'MJ: Conversation Detail Artifacts',
        ExtraFilter: `ArtifactVersionID='${safeVersionId}' AND Direction='Output'`,
        Fields: ['ID', 'ConversationDetailID'],
        IgnoreMaxRows: true,
        SkipTotalRowCount: true,
        ResultType: 'simple'
    }, contextUser);

    if (!result.Success) {
        LogError(
            `Could not check for existing artifact links on conversation detail ${conversationDetailId} ` +
            `(no link written): ${result.ErrorMessage}`
        );
        return 'error';
    }
    if (result.Results.length === 0) {
        return 'not_on_path';
    }

    const otherLinkedDetailIds: string[] = [];
    const seenOtherIds = new UUIDSet();
    for (const row of result.Results) {
        const linkedId = row.ConversationDetailID?.trim();
        if (!linkedId || UUIDsEqual(linkedId, conversationDetailId)) {
            return 'already_on_path';
        }
        if (!seenOtherIds.Has(linkedId)) {
            seenOtherIds.Add(linkedId);
            otherLinkedDetailIds.push(linkedId);
        }
    }

    return areAnyDetailsOnConversationPath(conversationDetailId, otherLinkedDetailIds, contextUser, provider);
}

async function areAnyDetailsOnConversationPath(
    currentDetailId: string,
    candidateDetailIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<ExistingOutputLinkPathState> {
    const idsToLoad = [currentDetailId, ...candidateDetailIds]
        .map((id) => id.trim())
        .filter((id) => IsValidUUID(id));
    if (idsToLoad.length === 0) {
        return 'already_on_path';
    }

    const rv = RunView.FromMetadataProvider(provider);
    const inClause = idsToLoad.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const detailsResult = await rv.RunView<{
        ID: string;
        ConversationID: string;
        BranchID?: string | null;
        Sequence: number;
    }>({
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: `ID IN (${inClause})`,
        Fields: ['ID', 'ConversationID', 'BranchID', 'Sequence'],
        IgnoreMaxRows: true,
        SkipTotalRowCount: true,
        ResultType: 'simple'
    }, contextUser);

    if (!detailsResult.Success) {
        LogError(
            `Could not verify conversation path for duplicate artifact check on detail ${currentDetailId} ` +
            `(no link written): ${detailsResult.ErrorMessage}`
        );
        return 'error';
    }

    const currentDetail = detailsResult.Results.find((d) => UUIDsEqual(d.ID, currentDetailId));
    if (!currentDetail) {
        return 'already_on_path';
    }

    const sameConvLinked = detailsResult.Results.filter(
        (d) => !UUIDsEqual(d.ID, currentDetailId) && UUIDsEqual(d.ConversationID, currentDetail.ConversationID)
    );
    if (sameConvLinked.length === 0) {
        return 'not_on_path';
    }

    if (!currentDetail.BranchID) {
        return sameConvLinked.some((d) => !d.BranchID) ? 'already_on_path' : 'not_on_path';
    }

    const branches = await ConversationEngine.LoadBranchesFresh(
        currentDetail.ConversationID,
        contextUser,
        provider
    );
    const scope = {
        ConversationID: currentDetail.ConversationID,
        BranchID: currentDetail.BranchID,
        Branches: branches,
    };
    return sameConvLinked.some((d) => ConversationEngine.IsInScope(scope, d))
        ? 'already_on_path'
        : 'not_on_path';
}
