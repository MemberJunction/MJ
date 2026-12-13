import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import { ConversationEngine } from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual, UUIDSet } from '@memberjunction/global';

/**
 * Outcome of checking whether an existing artifact version is already linked as `Output`
 * on a reply's active conversation/branch path.
 */
export type ExistingOutputLinkPathState = 'already_on_path' | 'not_on_path' | 'error';

/**
 * Recursively canonicalizes a JSON-compatible value by sorting object keys alphabetically while
 * preserving array element order, `toJSON()` conversions, and `JSON.stringify`'s omission of
 * `undefined` object properties. Guards against circular references safely.
 */
export function CanonicalizeJsonValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        return value;
    }
    seen.add(value);
    try {
        const maybeToJson = value as { toJSON?: unknown };
        if (typeof maybeToJson.toJSON === 'function') {
            const converted = (maybeToJson.toJSON as () => unknown).call(value);
            if (converted !== value) {
                return CanonicalizeJsonValue(converted, seen);
            }
        }
        if (Array.isArray(value)) {
            return value.map((item) => CanonicalizeJsonValue(item, seen));
        }
        const record = value as Record<string, unknown>;
        const sorted: Record<string, unknown> = {};
        for (const key of Object.keys(record).sort()) {
            const propVal = record[key];
            if (propVal !== undefined) {
                sorted[key] = CanonicalizeJsonValue(propVal, seen);
            }
        }
        return sorted;
    } finally {
        seen.delete(value);
    }
}

/**
 * Serializes a payload to deterministic pretty-printed JSON with recursively sorted object keys
 * so semantically identical payloads with different key insertion orders produce identical hashes.
 */
export function SerializeCanonicalJson(value: unknown): string {
    return JSON.stringify(CanonicalizeJsonValue(value), null, 2);
}

/**
 * Checks whether `versionId` already has an `Output` link in `MJ: Conversation Detail Artifacts`
 * on `conversationDetailId` itself or on another live, user-visible message along the same
 * conversation/branch path.
 *
 * Replaced (`ReplacedAt != null`) or hidden (`HiddenToUser === true`) details are ignored so a
 * live regenerated reply still receives the `Output` link and displays the artifact card.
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
        ReplacedAt?: Date | string | null;
        HiddenToUser?: boolean | null;
    }>({
        EntityName: 'MJ: Conversation Details',
        ExtraFilter: `ID IN (${inClause})`,
        Fields: ['ID', 'ConversationID', 'BranchID', 'Sequence', 'ReplacedAt', 'HiddenToUser'],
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
        (d) =>
            !UUIDsEqual(d.ID, currentDetailId) &&
            UUIDsEqual(d.ConversationID, currentDetail.ConversationID) &&
            !ConversationEngine.IsReplacedRow(d) &&
            !d.HiddenToUser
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
