import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    BaseEntity,
    CompositeKey,
    EntityFieldTSType,
    EntityInfo,
    EntityTransactionScope,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    Metadata,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    BUILT_IN_COMMENT_TYPE_IDS,
    BUILT_IN_CONVERSATION_TYPE_IDS,
    COMMENT_TYPE_CODES,
    CONVERSATION_TYPE_CODES,
    ConversationEngine,
    MJConversationDetailEntity,
    MJFieldSuggestionEntity,
} from '@memberjunction/core-entities';
import {
    BuildLinkedRecordIdCandidates,
    CollectISAFamilyEntityIds,
    GetTrustedSuggestionConfidence,
    GetTrustedSuggestionGroupID,
    IsValidEvidencePassageRef,
    MintSuggestionGroupID,
    RunWithTrustedSuggestionAutoApply,
    RunWithTrustedSuggestionGroup,
} from '@memberjunction/core-entities-server';
import {
    AgentUserPolicyEngine,
    EvaluateFieldSuggestionAutoApplyPolicy,
    UNTRUSTED_SENDER_ACTION_BLOCKED,
} from '@memberjunction/ai-core-plus';
import { EscapeSQLString, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSIGNEE_USER_FIELDS = ['AssignedToUserID', 'AssigneeUserID'] as const;

type ActionOutputValue = string | number | boolean | object | null | undefined;

type EntityTransactionCapableProvider = IMetadataProvider &
    Partial<IEntityDataProvider> & {
        SupportsEntityTransactions?: boolean;
        BeginEntityTransaction?: () => Promise<EntityTransactionScope>;
    };

interface ActionRunContext {
    AgentID?: string;
    UntrustedExternalSender?: boolean;
    SenderTrustLevel?: string;
}

function isUntrustedExternalSenderContext(context: ActionRunContext | null | undefined): boolean {
    if (!context || typeof context !== 'object') {
        return false;
    }
    return context.UntrustedExternalSender === true || context.SenderTrustLevel === 'untrusted_external';
}

function readStringParam(params: RunActionParams, name: string): string | undefined {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (found?.Value == null) {
        return undefined;
    }
    const str = String(found.Value).trim();
    return str.length > 0 ? str : undefined;
}

function readRawStringOrNullParam(params: RunActionParams, name: string): string | null {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!found || found.Value === null || found.Value === undefined) {
        return null;
    }
    return String(found.Value);
}

function readOptionalNumberParam(params: RunActionParams, name: string): number | null {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (found?.Value == null || found.Value === '') {
        return null;
    }
    const parsed = typeof found.Value === 'number' ? found.Value : Number(String(found.Value).trim());
    return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function readOptionalBooleanParam(params: RunActionParams, name: string): boolean | undefined {
    const found = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (found?.Value == null || found.Value === '') {
        return undefined;
    }
    if (typeof found.Value === 'boolean') {
        return found.Value;
    }
    const normalized = String(found.Value).trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
    }
    return undefined;
}

function setOutputParam(params: ActionParam[], name: string, value: ActionOutputValue): ActionParam[] {
    const existing = params.find(
        (p) =>
            p.Name.trim().toLowerCase() === name.toLowerCase() &&
            (p.Type === 'Output' || p.Type === 'Both')
    );
    if (existing) {
        existing.Value = value;
        return params;
    }
    return [...params, { Name: name, Type: 'Output', Value: value }];
}

function resolveEntityInfo(
    provider: IMetadataProvider,
    entityId?: string,
    entityName?: string
): EntityInfo | null {
    if (entityId) {
        const byId =
            (typeof provider.EntityByID === 'function' ? provider.EntityByID(entityId) : undefined) ??
            provider.Entities?.find((e) => UUIDsEqual(e.ID, entityId)) ??
            null;
        if (byId) {
            return byId;
        }
    }
    if (entityName) {
        const lower = entityName.trim().toLowerCase();
        const byName =
            (typeof provider.EntityByName === 'function' ? provider.EntityByName(entityName) : undefined) ??
            provider.Entities?.find((e) => e.Name.trim().toLowerCase() === lower) ??
            null;
        if (byName) {
            return byName;
        }
    }
    return null;
}

function buildCompositeKey(entityInfo: EntityInfo, recordId: string): CompositeKey | null {
    const raw = recordId.trim();
    if (!raw) {
        return null;
    }
    if (raw.includes('|')) {
        const ck = new CompositeKey();
        ck.LoadFromConcatenatedString(raw);
        if (ck.KeyValuePairs.length > 0 && ck.KeyValuePairs.every((kv) => kv.FieldName && kv.Value !== undefined)) {
            return ck;
        }
    }
    if (entityInfo.PrimaryKeys.length === 1) {
        const pk = entityInfo.FirstPrimaryKey; // first-pk-ok: guarded by PrimaryKeys.length === 1
        const val: string | number = pk.TSType === EntityFieldTSType.Number ? Number(raw) : raw;
        if (pk.TSType === EntityFieldTSType.Number && !Number.isFinite(val)) {
            return null;
        }
        const ck = new CompositeKey();
        ck.KeyValuePairs = [{ FieldName: pk.Name, Value: val }];
        return ck;
    }
    return null;
}

/**
 * Verifies server-side that the target record belongs to `contextUser` before auto-apply can ever
 * be considered. Enforces explicit ownership precedence directly on the loaded target record —
 * never trusting an unverified caller flag alone:
 * 1. If any assignee field (`AssignedToUserID`, `AssigneeUserID`) is populated, all populated
 *    assignee fields must match `contextUser.ID`.
 * 2. Otherwise, if `OwnerUserID` is populated, it must match `contextUser.ID`.
 * 3. Otherwise, `UserID` must be populated and match `contextUser.ID`.
 */
async function verifyTargetRecordOwnedByUser(
    provider: IMetadataProvider,
    targetEntityInfo: EntityInfo,
    recordId: string,
    contextUser: UserInfo
): Promise<boolean> {
    const ck = buildCompositeKey(targetEntityInfo, recordId);
    if (!ck) {
        return false;
    }
    const targetRecord = await provider.GetEntityObject<BaseEntity>(targetEntityInfo.Name, contextUser);
    const loaded = await targetRecord.InnerLoad(ck);
    if (!loaded) {
        return false;
    }

    const readUserField = (fieldName: string): string | null => {
        const rawVal = targetRecord.GetFieldByName(fieldName)?.Value;
        return typeof rawVal === 'string' && rawVal.trim().length > 0 ? rawVal.trim() : null;
    };

    const populatedAssignees = ASSIGNEE_USER_FIELDS.map(readUserField).filter((v): v is string => v !== null);
    if (populatedAssignees.length > 0) {
        return populatedAssignees.every((assigneeId) => UUIDsEqual(assigneeId, contextUser.ID));
    }

    const ownerUserId = readUserField('OwnerUserID');
    if (ownerUserId !== null) {
        return UUIDsEqual(ownerUserId, contextUser.ID);
    }

    const userId = readUserField('UserID');
    return userId !== null && UUIDsEqual(userId, contextUser.ID);
}

function extractContextAgentId(context: ActionRunContext | null | undefined): string | undefined {
    if (!context || typeof context !== 'object') {
        return undefined;
    }
    const val = context.AgentID;
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function hasActiveAgentContext(params: RunActionParams): boolean {
    return Boolean(
        AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID() ??
            extractContextAgentId(params.Context as ActionRunContext | null | undefined)
    );
}

interface VerifiedAutoApplyConfidence {
    confidence: number;
    aiPromptRunId: string | null;
}

/**
 * Resolves server-verified confidence provenance for auto-apply evaluation.
 * Returns `null` whenever confidence was not established inside
 * `RunWithTrustedSuggestionConfidence(...)` or when any bound scope field mismatches
 * the current suggestion target, ensuring unverified agent-supplied confidence parameters
 * can never trigger auto-apply.
 */
function resolveVerifiedConfidenceForAutoApply(
    targetEntityInfo: EntityInfo,
    recordId: string,
    fieldName: string,
    callerConfidence: number | null,
    callerPromptRunId: string | null
): VerifiedAutoApplyConfidence | null {
    const trusted = GetTrustedSuggestionConfidence();
    if (!trusted) {
        return null;
    }
    if (
        typeof trusted.Confidence !== 'number' ||
        !Number.isFinite(trusted.Confidence) ||
        trusted.Confidence < 0 ||
        trusted.Confidence > 1
    ) {
        return null;
    }
    const boundEntity = typeof trusted.EntityName === 'string' ? trusted.EntityName.trim() : '';
    const boundRecord = typeof trusted.RecordID === 'string' ? trusted.RecordID.trim() : '';
    const boundField = typeof trusted.FieldName === 'string' ? trusted.FieldName.trim() : '';
    if (!boundEntity || !boundRecord || !boundField) {
        return null;
    }
    if (boundEntity.toLowerCase() !== targetEntityInfo.Name.trim().toLowerCase()) {
        return null;
    }
    const expectedCandidates = new Set(
        BuildLinkedRecordIdCandidates(targetEntityInfo, recordId).map((r) => r.toLowerCase())
    );
    const boundCandidates = BuildLinkedRecordIdCandidates(targetEntityInfo, boundRecord).map((r) =>
        r.toLowerCase()
    );
    if (!boundCandidates.some((c) => expectedCandidates.has(c))) {
        return null;
    }
    if (boundField.toLowerCase() !== fieldName.trim().toLowerCase()) {
        return null;
    }
    if (
        trusted.AIPromptRunID &&
        callerPromptRunId &&
        !UUIDsEqual(trusted.AIPromptRunID, callerPromptRunId)
    ) {
        return null;
    }
    const effectiveConfidence =
        callerConfidence !== null ? Math.min(trusted.Confidence, callerConfidence) : trusted.Confidence;
    return {
        confidence: effectiveConfidence,
        aiPromptRunId: callerPromptRunId ?? trusted.AIPromptRunID ?? null,
    };
}

interface ExistingGroupVerificationRow {
    ID: string;
    LinkedEntityID: string | null;
    LinkedRecordID: string | null;
    UserID: string | null;
    Outcome: MJFieldSuggestionEntity['Outcome'];
}

type GroupResolutionResult =
    | { ok: true; groupId: string | null; wrapInTrustedScope: boolean }
    | { ok: false; resultCode: string; message: string };

/**
 * Resolves and authorizes `SuggestionGroupID` for `SuggestFieldChangeAction`:
 * - Active server `RunWithTrustedSuggestionGroup(...)` scope is authoritative.
 * - `'new'` (or `CreateNewGroup = true`) mints a fresh server UUID.
 * - Supplying an existing UUID is permitted for `System` or when a `contextUser`-scoped read
 *   confirms an existing open group owned by `contextUser` on the exact same target record;
 *   arbitrary client-forged UUIDs are rejected with a uniform non-oracle error.
 */
async function resolveAuthorizedSuggestionGroupId(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    targetEntityInfo: EntityInfo,
    recordId: string,
    rawGroupParam: string | undefined,
    createNewGroup: boolean | undefined
): Promise<GroupResolutionResult> {
    const activeTrustedGroupId = GetTrustedSuggestionGroupID();
    const isNewSentinel = rawGroupParam?.toLowerCase() === 'new';

    if (activeTrustedGroupId) {
        if (rawGroupParam && !isNewSentinel && !UUIDsEqual(rawGroupParam, activeTrustedGroupId)) {
            return {
                ok: false,
                resultCode: 'GROUP_ID_MISMATCH',
                message: 'SuggestionGroupID does not match the active server-stamped suggestion group.',
            };
        }
        return { ok: true, groupId: activeTrustedGroupId, wrapInTrustedScope: false };
    }

    if (isNewSentinel || createNewGroup === true) {
        if (rawGroupParam && !isNewSentinel) {
            return {
                ok: false,
                resultCode: 'INVALID_GROUP_ID',
                message: 'Cannot combine CreateNewGroup with an explicit SuggestionGroupID.',
            };
        }
        return { ok: true, groupId: MintSuggestionGroupID(), wrapInTrustedScope: true };
    }

    if (!rawGroupParam) {
        return { ok: true, groupId: null, wrapInTrustedScope: false };
    }

    if (!UUID_REGEX.test(rawGroupParam)) {
        return {
            ok: false,
            resultCode: 'INVALID_GROUP_ID',
            message: 'SuggestionGroupID must be a valid UUID or "new".',
        };
    }

    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return { ok: true, groupId: rawGroupParam, wrapInTrustedScope: true };
    }

    // Verify existing open group strictly under contextUser (zero System read) so callers
    // can append only to groups they already own on the same record without any existence oracle.
    const untrustedError: GroupResolutionResult = {
        ok: false,
        resultCode: 'UNTRUSTED_GROUP_ID',
        message:
            'SuggestionGroupID is server-stamped; pass "new" to start a group or supply an existing open SuggestionGroupID owned by you on this record.',
    };
    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<ExistingGroupVerificationRow>(
        {
            EntityName: 'MJ: Field Suggestions',
            ExtraFilter: `SuggestionGroupID='${EscapeSQLString(rawGroupParam)}'`,
            Fields: ['ID', 'LinkedEntityID', 'LinkedRecordID', 'UserID', 'Outcome'],
            ResultType: 'simple',
        },
        contextUser
    );
    if (!existingRes.Success || !Array.isArray(existingRes.Results) || existingRes.Results.length === 0) {
        return untrustedError;
    }

    const allowedEntityIds = new Set(
        CollectISAFamilyEntityIds(targetEntityInfo, targetEntityInfo.ID).map((id) => NormalizeUUID(id))
    );
    const allowedRecordIds = new Set(
        BuildLinkedRecordIdCandidates(targetEntityInfo, recordId).map((r) => r.toLowerCase())
    );
    for (const member of existingRes.Results) {
        if (member.Outcome !== null) {
            return untrustedError;
        }
        if (!member.UserID || !UUIDsEqual(member.UserID, contextUser.ID)) {
            return untrustedError;
        }
        const memberEntityNorm = member.LinkedEntityID ? NormalizeUUID(member.LinkedEntityID) : '';
        const memberRecordNorm = (member.LinkedRecordID ?? '').trim().toLowerCase();
        if (!allowedEntityIds.has(memberEntityNorm) || !allowedRecordIds.has(memberRecordNorm)) {
            return untrustedError;
        }
    }

    return { ok: true, groupId: rawGroupParam, wrapInTrustedScope: true };
}

async function beginOuterEntityTransaction(
    provider: IMetadataProvider
): Promise<EntityTransactionScope | null> {
    const txProvider = provider as EntityTransactionCapableProvider;
    if (
        txProvider.SupportsEntityTransactions === true &&
        typeof txProvider.BeginEntityTransaction === 'function'
    ) {
        return txProvider.BeginEntityTransaction();
    }
    return null;
}

interface PendingGroupIdRow {
    ID: string;
}

/**
 * Loads all pending (`Outcome IS NULL`) `MJ: Field Suggestions` rows in `suggestionGroupId` under
 * `contextUser`, and verifies no hidden/inaccessible pending members exist in the group (so group
 * accept/reject never partially disposes across RLS/FLS boundaries) and that all members target the
 * same entity record.
 */
async function loadAndVerifyPendingSuggestionGroup(
    provider: IMetadataProvider,
    suggestionGroupId: string,
    contextUser: UserInfo
): Promise<{
    ok: true;
    members: MJFieldSuggestionEntity[];
} | {
    ok: false;
    resultCode: string;
    message: string;
}> {
    const safeGroupId = EscapeSQLString(suggestionGroupId);
    const rv = RunView.FromMetadataProvider(provider);

    const visibleRes = await rv.RunView<MJFieldSuggestionEntity>(
        {
            EntityName: 'MJ: Field Suggestions',
            ExtraFilter: `SuggestionGroupID='${safeGroupId}' AND Outcome IS NULL`,
            OrderBy: '__mj_CreatedAt ASC, ID ASC',
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!visibleRes.Success) {
        return {
            ok: false,
            resultCode: 'GROUP_LOAD_FAILED',
            message: visibleRes.ErrorMessage || 'Failed to load pending suggestions for the specified group.',
        };
    }

    const visibleMembers = Array.isArray(visibleRes.Results) ? visibleRes.Results : [];

    // Fail closed with GROUP_EMPTY BEFORE any System-user completeness check so callers with
    // zero visible members never trigger a System read and cannot probe whether another user's
    // private SuggestionGroupID exists or is pending.
    if (visibleMembers.length === 0) {
        return {
            ok: false,
            resultCode: 'GROUP_EMPTY',
            message: `No pending field suggestions were found for SuggestionGroupID '${suggestionGroupId}'.`,
        };
    }

    // Narrowly scoped System read justified: the caller already has >= 1 visible pending member
    // in this group (proving read access to the group's target record). We compare ONLY the
    // total pending ID count so FLS-hidden pending siblings on that same record abort the whole
    // atomic group rather than silently applying a partial group. Zero row values are returned.
    const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
    if (!isSystem && provider.ProviderType === 'Database') {
        const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!systemUser) {
            return {
                ok: false,
                resultCode: 'GROUP_VERIFICATION_FAILED',
                message: 'Unable to verify complete suggestion group membership.',
            };
        }
        const totalRes = await rv.RunView<PendingGroupIdRow>(
            {
                EntityName: 'MJ: Field Suggestions',
                ExtraFilter: `SuggestionGroupID='${safeGroupId}' AND Outcome IS NULL`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            systemUser
        );
        if (!totalRes.Success) {
            return {
                ok: false,
                resultCode: 'GROUP_VERIFICATION_FAILED',
                message: totalRes.ErrorMessage || 'Failed to verify complete suggestion group membership.',
            };
        }
        const totalRows = Array.isArray(totalRes.Results) ? totalRes.Results : [];
        const visibleIds = new Set(visibleMembers.map((m) => NormalizeUUID(m.ID)));
        const hasHiddenPendingSibling = totalRows.some((row) => !visibleIds.has(NormalizeUUID(row.ID)));
        if (hasHiddenPendingSibling) {
            return {
                ok: false,
                resultCode: 'GROUP_ACCESS_DENIED',
                message:
                    'One or more pending suggestions in this group are not accessible to you; the group cannot be partially disposed.',
            };
        }
    }

    // Verify every member in the group targets the same record (IS-A family + normalized PK).
    const anchor = visibleMembers[0];
    const anchorEntityInfo = resolveEntityInfo(provider, anchor.LinkedEntityID ?? undefined);
    const allowedEntityIds = new Set(
        CollectISAFamilyEntityIds(anchorEntityInfo, anchor.LinkedEntityID).map((id) => NormalizeUUID(id))
    );
    const allowedRecordIds = new Set(
        BuildLinkedRecordIdCandidates(anchorEntityInfo, anchor.LinkedRecordID ?? '').map((r) => r.toLowerCase())
    );

    for (const member of visibleMembers) {
        const memberEntityNorm = member.LinkedEntityID ? NormalizeUUID(member.LinkedEntityID) : '';
        const memberRecordNorm = (member.LinkedRecordID ?? '').trim().toLowerCase();
        if (!allowedEntityIds.has(memberEntityNorm) || !allowedRecordIds.has(memberRecordNorm)) {
            return {
                ok: false,
                resultCode: 'GROUP_RECORD_MISMATCH',
                message:
                    'Suggestion group contains suggestions targeting different records and cannot be disposed as a group.',
            };
        }
    }

    return { ok: true, members: visibleMembers };
}

/**
 * Creates a field suggestion on a record field as the calling user (`ContextUser`).
 * Supports grouping (`SuggestionGroupID`), polymorphic evidence by reference
 * (`EvidenceEntityName`/`EvidenceEntityID`, `EvidenceRecordID`, `EvidencePassageRef`),
 * `AIPromptRunID` provenance, and fail-closed own-task auto-apply evaluation via
 * `MJ: AI Agent User Policies`.
 */
@RegisterClass(BaseAction, 'Suggest Field Change')
export class SuggestFieldChangeAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Suggest Field Change requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const entityIdParam = readStringParam(params, 'EntityID');
            const entityNameParam = readStringParam(params, 'EntityName');
            const recordId = readStringParam(params, 'RecordID');
            const fieldName = readStringParam(params, 'FieldName');

            if ((!entityIdParam && !entityNameParam) || !recordId || !fieldName) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'EntityName (or EntityID), RecordID, and FieldName are required.',
                    Params: params.Params,
                };
            }

            const targetEntityInfo = resolveEntityInfo(provider, entityIdParam, entityNameParam);
            if (!targetEntityInfo) {
                return {
                    Success: false,
                    ResultCode: 'ENTITY_NOT_FOUND',
                    Message: `Target entity '${entityNameParam ?? entityIdParam}' was not found.`,
                    Params: params.Params,
                };
            }

            const confidence = readOptionalNumberParam(params, 'Confidence');
            if (confidence !== null && (Number.isNaN(confidence) || confidence < 0 || confidence > 1)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_CONFIDENCE',
                    Message: 'Confidence must be a number between 0 and 1 when specified.',
                    Params: params.Params,
                };
            }

            const rawGroupParam = readStringParam(params, 'SuggestionGroupID');
            const createNewGroup = readOptionalBooleanParam(params, 'CreateNewGroup');
            const groupResolution = await resolveAuthorizedSuggestionGroupId(
                provider,
                contextUser,
                targetEntityInfo,
                recordId,
                rawGroupParam,
                createNewGroup
            );
            if (groupResolution.ok === false) {
                return {
                    Success: false,
                    ResultCode: groupResolution.resultCode,
                    Message: groupResolution.message,
                    Params: params.Params,
                };
            }
            const suggestionGroupId = groupResolution.groupId;

            const evidenceEntityName = readStringParam(params, 'EvidenceEntityName');
            const evidenceEntityIdParam = readStringParam(params, 'EvidenceEntityID');
            const evidenceRecordId = readStringParam(params, 'EvidenceRecordID') ?? null;
            const evidencePassageRef = readStringParam(params, 'EvidencePassageRef') ?? null;
            let resolvedEvidenceEntityId: string | null = null;
            if (evidenceEntityIdParam || evidenceEntityName) {
                const evidenceEntityInfo = resolveEntityInfo(provider, evidenceEntityIdParam, evidenceEntityName);
                if (!evidenceEntityInfo) {
                    return {
                        Success: false,
                        ResultCode: 'EVIDENCE_ENTITY_NOT_FOUND',
                        Message: `Evidence entity '${evidenceEntityName ?? evidenceEntityIdParam}' was not found.`,
                        Params: params.Params,
                    };
                }
                resolvedEvidenceEntityId = evidenceEntityInfo.ID;
            }
            if (evidencePassageRef !== null) {
                if (!IsValidEvidencePassageRef(evidencePassageRef)) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_EVIDENCE_PASSAGE_REF',
                        Message:
                            'EvidencePassageRef must be a structured positional locator only (e.g. seg:4, char:0-120, ms:12000-18500, 00:00:57-00:01:15, L12-L18, or UUID) and must not contain free text or quoted prose.',
                        Params: params.Params,
                    };
                }
                if (!resolvedEvidenceEntityId || !evidenceRecordId) {
                    return {
                        Success: false,
                        ResultCode: 'INVALID_EVIDENCE_PASSAGE_REF',
                        Message:
                            'EvidencePassageRef requires both EvidenceEntityName/EvidenceEntityID and EvidenceRecordID.',
                        Params: params.Params,
                    };
                }
            }

            const aiPromptRunId = readStringParam(params, 'AIPromptRunID') ?? null;
            const suggestedValue = readRawStringOrNullParam(params, 'SuggestedValue');
            const rationale = readStringParam(params, 'Rationale');
            const title = readStringParam(params, 'Title');
            const changeType = readStringParam(params, 'ChangeType') ?? null;
            const explicitIsOwnTask = readOptionalBooleanParam(params, 'IsOwnTask');

            // Evaluate optional own-task auto-apply policy (strictly fail-closed).
            // Security:
            // 1. Bind policy evaluation strictly to the server-trusted AsyncLocalStorage executing
            //    agent context — never allow a caller-supplied AgentID or untrusted Context object
            //    to override an executing agent's identity or shop for a looser policy.
            // 2. Require server-verified confidence provenance (RunWithTrustedSuggestionConfidence)
            //    so an agent's self-reported Confidence parameter can never bypass human review.
            // 3. Enforce FieldName <-> ChangeType correspondence via EvaluateFieldSuggestionAutoApplyPolicy.
            let shouldAutoApply = false;
            let effectiveConfidence = confidence;
            let effectivePromptRunId = aiPromptRunId;
            if (changeType && explicitIsOwnTask !== false) {
                const activeContextAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
                const paramAgentId = readStringParam(params, 'AgentID');

                if (activeContextAgentId && paramAgentId && !UUIDsEqual(paramAgentId, activeContextAgentId)) {
                    return {
                        Success: false,
                        ResultCode: 'AGENT_CONTEXT_MISMATCH',
                        Message:
                            'AgentID parameter does not match the active executing agent context.',
                        Params: params.Params,
                    };
                }

                const untrustedOrigin = isUntrustedExternalSenderContext(params.Context as ActionRunContext | undefined);
                const verifiedAutoApply = resolveVerifiedConfidenceForAutoApply(
                    targetEntityInfo,
                    recordId,
                    fieldName,
                    confidence,
                    aiPromptRunId
                );
                if (activeContextAgentId && verifiedAutoApply && !untrustedOrigin) {
                    const agentChain =
                        AgentUserPolicyEngine.Instance.GetEffectivePolicyAgentChain(activeContextAgentId);
                    if (agentChain.length > 0) {
                        const effectivePolicy =
                            await AgentUserPolicyEngine.Instance.GetEffectivePolicyForAgentChain(
                                agentChain,
                                contextUser.ID,
                                contextUser,
                                { provider }
                            );
                        if (effectivePolicy?.AutoApplyOwnTaskSuggestions === true) {
                            const verifiedOwnTask = await verifyTargetRecordOwnedByUser(
                                provider,
                                targetEntityInfo,
                                recordId,
                                contextUser
                            );
                            const evaluation = EvaluateFieldSuggestionAutoApplyPolicy({
                                policy: effectivePolicy,
                                isOwnTask: verifiedOwnTask,
                                confidence: verifiedAutoApply.confidence,
                                confidenceVerified: true,
                                changeType,
                                fieldName,
                                entityName: targetEntityInfo.Name,
                            });
                            if (evaluation.allowed) {
                                shouldAutoApply = true;
                                effectiveConfidence = verifiedAutoApply.confidence;
                                effectivePromptRunId = verifiedAutoApply.aiPromptRunId;
                            }
                        }
                    }
                }
            }

            const suggestion = await provider.GetEntityObject<MJFieldSuggestionEntity>(
                'MJ: Field Suggestions',
                contextUser
            );
            suggestion.NewRecord();
            suggestion.Name = (title ?? `${fieldName} Suggestion`).slice(0, 255);
            suggestion.UserID = contextUser.ID;
            suggestion.TypeID =
                ConversationEngine.Instance.ResolveConversationTypeID(CONVERSATION_TYPE_CODES.COMMENT) ??
                BUILT_IN_CONVERSATION_TYPE_IDS.COMMENT;
            suggestion.CommentTypeID =
                ConversationEngine.Instance.ResolveCommentTypeID(COMMENT_TYPE_CODES.FIELD_SUGGESTION) ??
                BUILT_IN_COMMENT_TYPE_IDS.FIELD_SUGGESTION;
            suggestion.ApplicationScope = 'Global';
            suggestion.LinkedEntityID = targetEntityInfo.ID;
            suggestion.LinkedRecordID = recordId;
            suggestion.AnchorType = 'Field';
            suggestion.AnchorKey = fieldName;
            suggestion.AnchorMetadata = JSON.stringify({ fieldName });
            suggestion.SuggestedValue = suggestedValue;
            suggestion.Confidence = effectiveConfidence;
            suggestion.AIPromptRunID = effectivePromptRunId;
            suggestion.SuggestionGroupID = suggestionGroupId;
            suggestion.EvidenceEntityID = resolvedEvidenceEntityId;
            suggestion.EvidenceRecordID = evidenceRecordId;
            suggestion.EvidencePassageRef = evidencePassageRef;
            suggestion.Outcome = shouldAutoApply ? 'Auto Applied' : null;

            const performSave = (): Promise<boolean> =>
                shouldAutoApply
                    ? RunWithTrustedSuggestionAutoApply(suggestion, () => suggestion.Save())
                    : suggestion.Save();

            const saved =
                groupResolution.wrapInTrustedScope && suggestionGroupId
                    ? await RunWithTrustedSuggestionGroup(suggestionGroupId, performSave)
                    : await performSave();

            if (!saved) {
                return {
                    Success: false,
                    ResultCode: 'SAVE_FAILED',
                    Message:
                        suggestion.LatestResult?.CompleteMessage ||
                        suggestion.LatestResult?.Message ||
                        'Failed to save field suggestion.',
                    Params: params.Params,
                };
            }

            if (rationale) {
                const detail = await provider.GetEntityObject<MJConversationDetailEntity>(
                    'MJ: Conversation Details',
                    contextUser
                );
                detail.NewRecord();
                detail.ConversationID = suggestion.ID;
                detail.UserID = contextUser.ID;
                detail.Role = 'User';
                detail.Message = rationale;
                const detailSaved = await detail.Save();
                if (!detailSaved) {
                    LogError(
                        `SuggestFieldChangeAction: suggestion '${suggestion.ID}' saved, but rationale detail failed: ${
                            detail.LatestResult?.CompleteMessage || detail.LatestResult?.Message || 'unknown error'
                        }`
                    );
                }
            }

            let outParams = setOutputParam(params.Params, 'SuggestionID', suggestion.ID);
            outParams = setOutputParam(outParams, 'Outcome', suggestion.Outcome ?? 'Pending');
            outParams = setOutputParam(outParams, 'AutoApplied', suggestion.Outcome === 'Auto Applied');
            if (suggestion.SuggestionGroupID) {
                outParams = setOutputParam(outParams, 'SuggestionGroupID', suggestion.SuggestionGroupID);
            }

            return {
                Success: true,
                ResultCode: suggestion.Outcome === 'Auto Applied' ? 'AUTO_APPLIED' : 'SUCCESS',
                Message:
                    suggestion.Outcome === 'Auto Applied'
                        ? `Field suggestion auto-applied to ${targetEntityInfo.DisplayNameOrName}.${fieldName}.`
                        : `Field suggestion created for ${targetEntityInfo.DisplayNameOrName}.${fieldName}.`,
                Params: outParams,
            };
        } catch (err) {
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: err instanceof Error ? err.message : String(err),
                Params: params.Params,
            };
        }
    }
}

/**
 * Accepts a pending `MJ: Field Suggestions` record as `ContextUser`, applying `SuggestedValue`
 * to the target record and snapshotting `PreviousValue` transactionally.
 */
@RegisterClass(BaseAction, 'Accept Field Suggestion')
export class AcceptFieldSuggestionAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Accept Field Suggestion requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            if (isUntrustedExternalSenderContext(params.Context as ActionRunContext | undefined)) {
                return {
                    Success: false,
                    ResultCode: UNTRUSTED_SENDER_ACTION_BLOCKED,
                    Message:
                        'Accept Field Suggestion refused: turns originating from an unverified external sender cannot apply suggestions without explicit owner approval.',
                    Params: params.Params,
                };
            }

            if (hasActiveAgentContext(params)) {
                return {
                    Success: false,
                    ResultCode: 'AGENT_ACCEPT_FORBIDDEN',
                    Message:
                        'Executing agents cannot invoke Accept Field Suggestion directly; autonomous changes must satisfy auto-apply policy.',
                    Params: params.Params,
                };
            }

            const suggestionId = readStringParam(params, 'SuggestionID');
            if (!suggestionId) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'SuggestionID is required.',
                    Params: params.Params,
                };
            }

            const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const suggestion = await provider.GetEntityObject<MJFieldSuggestionEntity>(
                'MJ: Field Suggestions',
                contextUser
            );
            const loaded = await suggestion.Load(suggestionId);
            if (!loaded) {
                return {
                    Success: false,
                    ResultCode: 'NOT_FOUND',
                    Message: `Field suggestion '${suggestionId}' was not found or is not accessible.`,
                    Params: params.Params,
                };
            }

            suggestion.Outcome = 'Accepted';
            const saved = await suggestion.Save();
            if (!saved) {
                return {
                    Success: false,
                    ResultCode: 'ACCEPT_FAILED',
                    Message:
                        suggestion.LatestResult?.CompleteMessage ||
                        suggestion.LatestResult?.Message ||
                        'Failed to accept field suggestion.',
                    Params: params.Params,
                };
            }

            let outParams = setOutputParam(params.Params, 'SuggestionID', suggestion.ID);
            outParams = setOutputParam(outParams, 'Outcome', suggestion.Outcome);
            outParams = setOutputParam(outParams, 'PreviousValue', suggestion.PreviousValue);
            outParams = setOutputParam(
                outParams,
                'AppliedAt',
                suggestion.AppliedAt ? suggestion.AppliedAt.toISOString() : null
            );

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Accepted field suggestion '${suggestion.ID}'.`,
                Params: outParams,
            };
        } catch (err) {
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: err instanceof Error ? err.message : String(err),
                Params: params.Params,
            };
        }
    }
}

/**
 * Rejects a pending `MJ: Field Suggestions` record as `ContextUser`.
 */
@RegisterClass(BaseAction, 'Reject Field Suggestion')
export class RejectFieldSuggestionAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Reject Field Suggestion requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            if (isUntrustedExternalSenderContext(params.Context as ActionRunContext | undefined)) {
                return {
                    Success: false,
                    ResultCode: UNTRUSTED_SENDER_ACTION_BLOCKED,
                    Message:
                        'Reject Field Suggestion refused: turns originating from an unverified external sender cannot dispose suggestions without explicit owner approval.',
                    Params: params.Params,
                };
            }

            const suggestionId = readStringParam(params, 'SuggestionID');
            if (!suggestionId) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'SuggestionID is required.',
                    Params: params.Params,
                };
            }

            const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const suggestion = await provider.GetEntityObject<MJFieldSuggestionEntity>(
                'MJ: Field Suggestions',
                contextUser
            );
            const loaded = await suggestion.Load(suggestionId);
            if (!loaded) {
                return {
                    Success: false,
                    ResultCode: 'NOT_FOUND',
                    Message: `Field suggestion '${suggestionId}' was not found or is not accessible.`,
                    Params: params.Params,
                };
            }

            suggestion.Outcome = 'Rejected';
            const saved = await suggestion.Save();
            if (!saved) {
                return {
                    Success: false,
                    ResultCode: 'REJECT_FAILED',
                    Message:
                        suggestion.LatestResult?.CompleteMessage ||
                        suggestion.LatestResult?.Message ||
                        'Failed to reject field suggestion.',
                    Params: params.Params,
                };
            }

            let outParams = setOutputParam(params.Params, 'SuggestionID', suggestion.ID);
            outParams = setOutputParam(outParams, 'Outcome', suggestion.Outcome);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Rejected field suggestion '${suggestion.ID}'.`,
                Params: outParams,
            };
        } catch (err) {
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: err instanceof Error ? err.message : String(err),
                Params: params.Params,
            };
        }
    }
}

/**
 * Undoes an `Accepted` or `Auto Applied` `MJ: Field Suggestions` record as `ContextUser`,
 * restoring `PreviousValue` onto the target record in a single transaction.
 */
@RegisterClass(BaseAction, 'Undo Field Suggestion')
export class UndoFieldSuggestionAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Undo Field Suggestion requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            if (isUntrustedExternalSenderContext(params.Context as ActionRunContext | undefined)) {
                return {
                    Success: false,
                    ResultCode: UNTRUSTED_SENDER_ACTION_BLOCKED,
                    Message:
                        'Undo Field Suggestion refused: turns originating from an unverified external sender cannot mutate records without explicit owner approval.',
                    Params: params.Params,
                };
            }

            const suggestionId = readStringParam(params, 'SuggestionID');
            if (!suggestionId) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'SuggestionID is required.',
                    Params: params.Params,
                };
            }

            const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const suggestion = await provider.GetEntityObject<MJFieldSuggestionEntity>(
                'MJ: Field Suggestions',
                contextUser
            );
            const loaded = await suggestion.Load(suggestionId);
            if (!loaded) {
                return {
                    Success: false,
                    ResultCode: 'NOT_FOUND',
                    Message: `Field suggestion '${suggestionId}' was not found or is not accessible.`,
                    Params: params.Params,
                };
            }

            suggestion.Outcome = 'Undone';
            const saved = await suggestion.Save();
            if (!saved) {
                return {
                    Success: false,
                    ResultCode: 'UNDO_FAILED',
                    Message:
                        suggestion.LatestResult?.CompleteMessage ||
                        suggestion.LatestResult?.Message ||
                        'Failed to undo field suggestion.',
                    Params: params.Params,
                };
            }

            let outParams = setOutputParam(params.Params, 'SuggestionID', suggestion.ID);
            outParams = setOutputParam(outParams, 'Outcome', suggestion.Outcome);
            outParams = setOutputParam(outParams, 'RestoredValue', suggestion.PreviousValue);
            outParams = setOutputParam(
                outParams,
                'UndoneAt',
                suggestion.UndoneAt ? suggestion.UndoneAt.toISOString() : null
            );

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Undid field suggestion '${suggestion.ID}'.`,
                Params: outParams,
            };
        } catch (err) {
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: err instanceof Error ? err.message : String(err),
                Params: params.Params,
            };
        }
    }
}

/**
 * Accepts every pending suggestion sharing a `SuggestionGroupID` in ONE atomic transaction
 * as `ContextUser`. If any member is refused (permission, FLS, RLS, validation, or save error),
 * the entire transaction rolls back and the whole group is refused.
 */
@RegisterClass(BaseAction, 'Accept Suggestion Group')
export class AcceptSuggestionGroupAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Accept Suggestion Group requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            if (isUntrustedExternalSenderContext(params.Context as ActionRunContext | undefined)) {
                return {
                    Success: false,
                    ResultCode: UNTRUSTED_SENDER_ACTION_BLOCKED,
                    Message:
                        'Accept Suggestion Group refused: turns originating from an unverified external sender cannot apply suggestions without explicit owner approval.',
                    Params: params.Params,
                };
            }

            if (hasActiveAgentContext(params)) {
                return {
                    Success: false,
                    ResultCode: 'AGENT_ACCEPT_FORBIDDEN',
                    Message:
                        'Executing agents cannot invoke Accept Suggestion Group directly; autonomous changes must satisfy auto-apply policy.',
                    Params: params.Params,
                };
            }

            const suggestionGroupId = readStringParam(params, 'SuggestionGroupID');
            if (!suggestionGroupId || !UUID_REGEX.test(suggestionGroupId)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'A valid UUID SuggestionGroupID is required.',
                    Params: params.Params,
                };
            }

            const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const loadedGroup = await loadAndVerifyPendingSuggestionGroup(
                provider,
                suggestionGroupId,
                contextUser
            );
            if (loadedGroup.ok === false) {
                return {
                    Success: false,
                    ResultCode: loadedGroup.resultCode,
                    Message: loadedGroup.message,
                    Params: params.Params,
                };
            }

            // Guard against ambiguous duplicate-field mutations inside a single group accept.
            const seenFields = new Set<string>();
            for (const member of loadedGroup.members) {
                const key = (member.AnchorKey ?? '').trim().toLowerCase();
                if (key && seenFields.has(key)) {
                    return {
                        Success: false,
                        ResultCode: 'GROUP_DUPLICATE_FIELD',
                        Message: `Suggestion group contains multiple pending suggestions for field '${member.AnchorKey}'; resolve the conflict before accepting the group.`,
                        Params: params.Params,
                    };
                }
                if (key) {
                    seenFields.add(key);
                }
            }

            const outerScope = await beginOuterEntityTransaction(provider);
            const acceptedIds: string[] = [];
            try {
                for (const member of loadedGroup.members) {
                    member.Outcome = 'Accepted';
                    const saved = await member.Save();
                    if (!saved) {
                        const detail =
                            member.LatestResult?.CompleteMessage ||
                            member.LatestResult?.Message ||
                            `Failed to accept suggestion '${member.ID}' in group '${suggestionGroupId}'.`;
                        await outerScope?.Rollback();
                        return {
                            Success: false,
                            ResultCode: 'GROUP_ACCEPT_REFUSED',
                            Message: `Group accept aborted and rolled back: ${detail}`,
                            Params: params.Params,
                        };
                    }
                    acceptedIds.push(member.ID);
                }
                await outerScope?.Commit();
            } catch (err) {
                await outerScope?.Rollback().catch((rollbackErr: unknown) => {
                    LogError(
                        `AcceptSuggestionGroupAction: rollback failed for group '${suggestionGroupId}': ${
                            rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                        }`
                    );
                });
                return {
                    Success: false,
                    ResultCode: 'GROUP_ACCEPT_REFUSED',
                    Message: `Group accept aborted and rolled back: ${err instanceof Error ? err.message : String(err)}`,
                    Params: params.Params,
                };
            }

            let outParams = setOutputParam(params.Params, 'SuggestionGroupID', suggestionGroupId);
            outParams = setOutputParam(outParams, 'AcceptedCount', acceptedIds.length);
            outParams = setOutputParam(outParams, 'AcceptedSuggestionIDs', JSON.stringify(acceptedIds));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Accepted ${acceptedIds.length} field suggestion(s) in group '${suggestionGroupId}'.`,
                Params: outParams,
            };
        } catch (err) {
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: err instanceof Error ? err.message : String(err),
                Params: params.Params,
            };
        }
    }
}

/**
 * Rejects every pending suggestion sharing a `SuggestionGroupID` in ONE atomic transaction
 * as `ContextUser`. If any member is refused, the transaction rolls back cleanly.
 */
@RegisterClass(BaseAction, 'Reject Suggestion Group')
export class RejectSuggestionGroupAction extends BaseAction {
    public static override readonly AuthorizesCaller = true;

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser?.ID) {
                return {
                    Success: false,
                    ResultCode: 'MISSING_USER_CONTEXT',
                    Message: 'Reject Suggestion Group requires a valid ContextUser.',
                    Params: params.Params,
                };
            }

            if (isUntrustedExternalSenderContext(params.Context as ActionRunContext | undefined)) {
                return {
                    Success: false,
                    ResultCode: UNTRUSTED_SENDER_ACTION_BLOCKED,
                    Message:
                        'Reject Suggestion Group refused: turns originating from an unverified external sender cannot dispose suggestions without explicit owner approval.',
                    Params: params.Params,
                };
            }

            const suggestionGroupId = readStringParam(params, 'SuggestionGroupID');
            if (!suggestionGroupId || !UUID_REGEX.test(suggestionGroupId)) {
                return {
                    Success: false,
                    ResultCode: 'INVALID_PARAMS',
                    Message: 'A valid UUID SuggestionGroupID is required.',
                    Params: params.Params,
                };
            }

            const provider: IMetadataProvider = params.Provider ?? Metadata.Provider;
            const loadedGroup = await loadAndVerifyPendingSuggestionGroup(
                provider,
                suggestionGroupId,
                contextUser
            );
            if (loadedGroup.ok === false) {
                return {
                    Success: false,
                    ResultCode: loadedGroup.resultCode,
                    Message: loadedGroup.message,
                    Params: params.Params,
                };
            }

            const outerScope = await beginOuterEntityTransaction(provider);
            const rejectedIds: string[] = [];
            try {
                for (const member of loadedGroup.members) {
                    member.Outcome = 'Rejected';
                    const saved = await member.Save();
                    if (!saved) {
                        const detail =
                            member.LatestResult?.CompleteMessage ||
                            member.LatestResult?.Message ||
                            `Failed to reject suggestion '${member.ID}' in group '${suggestionGroupId}'.`;
                        await outerScope?.Rollback();
                        return {
                            Success: false,
                            ResultCode: 'GROUP_REJECT_REFUSED',
                            Message: `Group reject aborted and rolled back: ${detail}`,
                            Params: params.Params,
                        };
                    }
                    rejectedIds.push(member.ID);
                }
                await outerScope?.Commit();
            } catch (err) {
                await outerScope?.Rollback().catch((rollbackErr: unknown) => {
                    LogError(
                        `RejectSuggestionGroupAction: rollback failed for group '${suggestionGroupId}': ${
                            rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                        }`
                    );
                });
                return {
                    Success: false,
                    ResultCode: 'GROUP_REJECT_REFUSED',
                    Message: `Group reject aborted and rolled back: ${err instanceof Error ? err.message : String(err)}`,
                    Params: params.Params,
                };
            }

            let outParams = setOutputParam(params.Params, 'SuggestionGroupID', suggestionGroupId);
            outParams = setOutputParam(outParams, 'RejectedCount', rejectedIds.length);
            outParams = setOutputParam(outParams, 'RejectedSuggestionIDs', JSON.stringify(rejectedIds));

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Rejected ${rejectedIds.length} field suggestion(s) in group '${suggestionGroupId}'.`,
                Params: outParams,
            };
        } catch (err) {
            return {
                Success: false,
                ResultCode: 'UNEXPECTED_ERROR',
                Message: err instanceof Error ? err.message : String(err),
                Params: params.Params,
            };
        }
    }
}
