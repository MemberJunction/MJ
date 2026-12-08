import crypto from 'node:crypto';
import { IMetadataProvider, IRunViewProvider, RunView, ServerOperationScopeManager, UserInfo, UserRoleInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
    MJAIAgentRequestEntity,
    MJAIAgentRhythmTemplateEntity,
} from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
    BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
} from '@memberjunction/ai-core-plus';
import {
    EscapeSQLString,
    IndexByUUID,
    IsValidUUID,
    SafeJSONParse,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';

/** Input options for resolving a caller-anchored agent target without cross-agent spoofing. */
export interface ResolveCallerAnchoredAgentInput<
    TAgent extends { ID: string; Name?: string | null; BaseAgentID?: string | null }
> {
    Agents: ReadonlyArray<TAgent>;
    CallingAgentId: string | null | undefined;
    ExplicitAgentId?: string | null;
    ExplicitAgentName?: string | null;
    DefaultAgentName?: string;
    ResolveByName?: (name: string) => TAgent | undefined;
    ResolvePrototypeFallback?: (prototypeAgent: TAgent) => TAgent;
}

/** Result of resolving an agent with caller-context pinning and prototype inheritance checks. */
export type ResolveCallerAnchoredAgentOutcome<TAgent> =
    | { Status: 'resolved'; Agent: TAgent }
    | { Status: 'denied'; ResultCode: 'PERMISSION_DENIED'; Message: string }
    | { Status: 'not_found'; RequestedLabel: string };

/**
 * Safely reads `AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`, returning `null`
 * if the singleton or method is absent (e.g. in partial unit-test mocks).
 */
export function GetSafeActiveExecutingAgentID(): string | null {
    const engine = AgentUserPolicyEngine.Instance;
    if (engine && typeof engine.GetActiveExecutingAgentID === 'function') {
        const id = engine.GetActiveExecutingAgentID();
        return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
    }
    return null;
}

/**
 * Resolves the target agent strictly anchored to `CallingAgentId` when executing inside an
 * active agent context, refusing mismatched `ExplicitAgentId` or non-ancestor `ExplicitAgentName`
 * parameters instead of falling through to another agent (e.g. Chief of Staff).
 */
export function ResolveCallerAnchoredTargetAgent<
    TAgent extends { ID: string; Name?: string | null; BaseAgentID?: string | null }
>(input: ResolveCallerAnchoredAgentInput<TAgent>): ResolveCallerAnchoredAgentOutcome<TAgent> {
    const callingId = (input.CallingAgentId ?? '').trim() || null;
    const explicitId = (input.ExplicitAgentId ?? '').trim() || null;
    const explicitName = (input.ExplicitAgentName ?? '').trim() || null;
    const agentsById = IndexByUUID(input.Agents);

    if (callingId) {
        const callingAgent = agentsById.Get(callingId);
        if (!callingAgent) {
            return { Status: 'not_found', RequestedLabel: callingId };
        }
        if (explicitId && !UUIDsEqual(explicitId, callingAgent.ID)) {
            return {
                Status: 'denied',
                ResultCode: 'PERMISSION_DENIED',
                Message: `Agent "${callingAgent.Name || callingAgent.ID}" cannot target AgentID "${explicitId}" while running in agent context.`,
            };
        }
        if (explicitName && !DoesAgentMatchNameOrPrototype(callingAgent.ID, explicitName, input.Agents)) {
            return {
                Status: 'denied',
                ResultCode: 'PERMISSION_DENIED',
                Message: `Agent "${callingAgent.Name || callingAgent.ID}" cannot target AgentName "${explicitName}" while running in agent context.`,
            };
        }
        return { Status: 'resolved', Agent: callingAgent };
    }

    if (explicitId) {
        const byId = agentsById.Get(explicitId);
        if (byId) {
            return { Status: 'resolved', Agent: byId };
        }
    }

    const nameLookup = explicitName ?? input.DefaultAgentName?.trim() ?? null;
    if (nameLookup) {
        const resolved =
            input.ResolveByName?.(nameLookup) ??
            input.Agents.find((a) => (a.Name ?? '').trim().toLowerCase() === nameLookup.toLowerCase());
        if (resolved) {
            return {
                Status: 'resolved',
                Agent: input.ResolvePrototypeFallback ? input.ResolvePrototypeFallback(resolved) : resolved,
            };
        }
        if (explicitName) {
            return { Status: 'not_found', RequestedLabel: explicitName };
        }
    }

    return {
        Status: 'not_found',
        RequestedLabel: explicitId ?? explicitName ?? input.DefaultAgentName ?? 'unknown',
    };
}

function deduplicateUUIDs(rawIds: ReadonlyArray<string | null | undefined>): { ids: string[]; set: UUIDSet } {
    const ids: string[] = [];
    const set = new UUIDSet();
    for (const raw of rawIds) {
        const trimmed = (raw ?? '').trim();
        if (trimmed && !set.Has(trimmed)) {
            set.Add(trimmed);
            ids.push(trimmed);
        }
    }
    return { ids, set };
}

/**
 * Deduplicates non-empty agent IDs eligible to satisfy `VerifyApprovedAgentRequest` —
 * typically `[targetAgentId, callingAgentId]` so an action verifies approvals issued for
 * either the resolved target agent or the executing user-instance agent (without widening
 * to unrelated sibling instances).
 */
export function ResolveAllowedApprovalAgentIds(
    targetAgentId: string | null | undefined,
    callingAgentId?: string | null
): string[] {
    return deduplicateUUIDs([targetAgentId, callingAgentId]).ids;
}

/**
 * Returns `true` when `agentId` itself OR any prototype ancestor along its `BaseAgentID`
 * inheritance chain matches `targetName` (case-insensitive).
 */
export function DoesAgentMatchNameOrPrototype(
    agentId: string,
    targetName: string,
    agents: ReadonlyArray<{ ID: string; Name?: string | null; BaseAgentID?: string | null }>
): boolean {
    const normalizedTarget = targetName.trim().toLowerCase();
    if (!normalizedTarget || !agentId.trim()) {
        return false;
    }
    const agentsById = IndexByUUID(agents);
    const visited = new UUIDSet();
    let currentId: string | null | undefined = agentId;
    while (currentId) {
        if (visited.Has(currentId)) {
            break;
        }
        visited.Add(currentId);
        const current = agentsById.Get(currentId);
        if (!current) {
            break;
        }
        if ((current.Name ?? '').trim().toLowerCase() === normalizedTarget) {
            return true;
        }
        currentId = current.BaseAgentID ?? null;
    }
    return false;
}

/**
 * Verifies that `approvalRequestId` refers to a real `MJ: AI Agent Requests` row in the database
 * whose `Status === 'Approved'`, `RequestForUserID` matches `ownerUserId`, and `AgentID` matches
 * `targetAgentIdOrAllowed`. Never trusts self-attested boolean flags supplied by an executing LLM.
 */
export async function VerifyApprovedAgentRequest(
    approvalRequestId: string | null | undefined,
    ownerUserId: string,
    targetAgentIdOrAllowed: string | readonly string[],
    contextUser: UserInfo,
    md: IMetadataProvider
): Promise<boolean> {
    const trimmedId = (approvalRequestId ?? '').trim();
    const rawAllowed = Array.isArray(targetAgentIdOrAllowed) ? targetAgentIdOrAllowed : [targetAgentIdOrAllowed];
    const { ids: allowedIds, set: allowedSet } = deduplicateUUIDs(rawAllowed);
    if (!trimmedId || !ownerUserId.trim() || allowedIds.length === 0) {
        return false;
    }

    const agentFilter =
        allowedIds.length === 1
            ? `AgentID='${EscapeSQLString(allowedIds[0])}'`
            : `AgentID IN (${allowedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`;

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJAIAgentRequestEntity>(
        {
            EntityName: 'MJ: AI Agent Requests',
            ExtraFilter: `ID='${EscapeSQLString(trimmedId)}' AND RequestForUserID='${EscapeSQLString(
                ownerUserId
            )}' AND ${agentFilter} AND Status='Approved'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return false;
    }

    const row = res.Results[0];
    return (
        row.Status === 'Approved' &&
        UUIDsEqual(row.RequestForUserID, ownerUserId) &&
        allowedSet.Has(row.AgentID)
    );
}

/**
 * Verifies that `rhythmTemplateId` refers to an `Active` `MJ: AI Agent Rhythm Templates` row
 * owned by `targetAgentIdOrChain` (either the target agent itself or any prototype ancestor in its
 * `BaseAgentID` inheritance chain). Returns the verified template entity or `null` if invalid,
 * inactive, or belonging to an unrelated agent.
 */
export async function VerifyActiveRhythmTemplate(
    rhythmTemplateId: string | null | undefined,
    targetAgentIdOrChain: string | readonly string[],
    contextUser: UserInfo,
    md: IMetadataProvider
): Promise<MJAIAgentRhythmTemplateEntity | null> {
    const trimmedId = (rhythmTemplateId ?? '').trim();
    const allowedIds = (Array.isArray(targetAgentIdOrChain) ? targetAgentIdOrChain : [targetAgentIdOrChain])
        .map((id) => (id ?? '').trim())
        .filter((id) => id.length > 0);
    if (!trimmedId || allowedIds.length === 0) {
        return null;
    }

    const agentFilter =
        allowedIds.length === 1
            ? `AgentID='${EscapeSQLString(allowedIds[0])}'`
            : `AgentID IN (${allowedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`;

    const rv = RunView.FromMetadataProvider(md);
    const res = await rv.RunView<MJAIAgentRhythmTemplateEntity>(
        {
            EntityName: 'MJ: AI Agent Rhythm Templates',
            ExtraFilter: `ID='${EscapeSQLString(trimmedId)}' AND ${agentFilter} AND Status='Active'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return null;
    }

    const template = res.Results[0];
    if (template.Status !== 'Active' || !allowedIds.some((id) => UUIDsEqual(template.AgentID, id))) {
        return null;
    }
    return template;
}

/** Supported email operations covered by canonical content-bound approvals. */
export type EmailApprovalOperation = 'Send' | 'Reply' | 'Forward' | 'CreateDraft' | 'DeleteMessage';

/** Supported calendar write operations covered by canonical content-bound approvals. */
export type CalendarApprovalOperation = 'CreateEvent' | 'UpdateEvent' | 'CancelEvent' | 'RespondToEvent';

/** Canonical input fields bound into an outbound email or trash-delete approval digest. */
export interface EmailApprovalBindingInput {
    Channel: 'Email';
    Operation: EmailApprovalOperation;
    TargetMailbox: string;
    ProviderName?: string | null;
    To?: string | ReadonlyArray<string> | null;
    CCRecipients?: ReadonlyArray<string> | null;
    Subject?: string | null;
    Body?: string | null;
    IsHTML?: boolean | null;
    MessageID?: string | null;
    MessageIDs?: ReadonlyArray<string> | null;
}

/** Canonical input fields bound into a calendar mutation approval digest. */
export interface CalendarApprovalBindingInput {
    Channel: 'Calendar';
    Operation: CalendarApprovalOperation;
    TargetMailbox: string;
    ProviderName?: string | null;
    EventID?: string | null;
    Subject?: string | null;
    Body?: string | null;
    IsHTML?: boolean | null;
    Location?: string | null;
    StartTime?: string | Date | null;
    EndTime?: string | Date | null;
    TimeZone?: string | null;
    Attendees?: ReadonlyArray<string> | null;
    Response?: string | null;
    Comment?: string | null;
    IsOnlineMeeting?: boolean | null;
    SendResponse?: boolean | null;
}

/** Union of all communication payloads eligible for content-bound approval digests. */
export type CommunicationApprovalBindingInput = EmailApprovalBindingInput | CalendarApprovalBindingInput;

/** Persisted structured metadata describing the content-binding digest for an approval request. */
export interface ApprovalBindingRecord {
    Version: number;
    Channel: CommunicationApprovalBindingInput['Channel'];
    Operation: CommunicationApprovalBindingInput['Operation'];
    Digest: string;
}

/** Persisted consumption metadata written into `MJ: AI Agent Requests.ResponseData` upon claim. */
export interface ApprovalConsumptionMetadata {
    Consumed: boolean;
    ConsumedAtISO: string;
    BindingDigest: string;
    ConsumedByUserID: string;
    Operation: string;
}

/** Input options for {@link VerifyAndConsumeBoundApprovalRequest}. */
export interface VerifyBoundApprovalInput {
    ApprovalRequestId: string | null | undefined;
    OwnerUserId: string;
    AllowedAgentIds: string | readonly string[];
    CallingAgentId?: string | null;
    ExpectedBinding: CommunicationApprovalBindingInput;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

/** Outcome status returned by {@link VerifyAndConsumeBoundApprovalRequest}. */
export type VerifyBoundApprovalStatus =
    | 'approved_and_consumed'
    | 'not_approved'
    | 'already_consumed'
    | 'binding_missing'
    | 'binding_mismatch'
    | 'consume_save_failed';

/** Structured result returned by {@link VerifyAndConsumeBoundApprovalRequest}. */
export interface VerifyBoundApprovalResult {
    Status: VerifyBoundApprovalStatus;
    ExpectedDigest: string;
    Message: string;
}

/** Input options for {@link ClaimApprovalRequestConsumption}. */
export interface ClaimApprovalConsumptionInput {
    Row: MJAIAgentRequestEntity;
    OwnerUserId: string;
    UpdatedResponseData: string;
    ContextUser: UserInfo;
    Provider?: IMetadataProvider;
}

interface SqlCapableMetadataProvider {
    ExecuteSQL<T = Record<string, unknown>>(
        query: string,
        parameters?: unknown[],
        options?: { isMutation?: boolean; description?: string },
        contextUser?: UserInfo
    ): Promise<Array<T>>;
    PlatformKey?: string;
    ConfigData?: { MJCoreSchemaName?: string };
}

interface StoredApprovalPayloadShape {
    ApprovalBinding?: { Digest?: unknown };
    BindingDigest?: unknown;
    bindingDigest?: unknown;
    ApprovalConsumption?: { Consumed?: unknown };
    consumedByReplyAction?: unknown;
}

const APPROVAL_BINDING_VERSION = 1; // Schema version 1 for canonical SHA-256 content-binding digests
const SHA256_HEX_LENGTH = 64; // SHA-256 outputs 32 bytes encoded as 64 lowercase hexadecimal characters
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const TRAILING_APPROVAL_BINDING_TAG_PATTERN = /\[approval-binding:([0-9a-fA-F]{64})\]\s*$/;
const TRAILING_REPLY_BINDING_TAG_PATTERN = /\[reply-binding:([0-9a-fA-F]{64})\]\s*$/;
const SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Runs a server-side bound approval request creation inside {@link BOUND_APPROVAL_REQUEST_CREATE_OPERATION}
 * so `MJAIAgentRequestEntityServer.Validate()` recognizes it as server-authorized.
 */
export async function RunInBoundApprovalCreateScope<T>(
    userId: string | null | undefined,
    work: () => Promise<T>
): Promise<T> {
    const scopeManager = ServerOperationScopeManager?.Instance;
    if (scopeManager && typeof scopeManager.RunWithAuthority === 'function') {
        return scopeManager.RunWithAuthority(
            {
                operationKey: BOUND_APPROVAL_REQUEST_CREATE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Requests'],
                userId: userId ?? undefined,
            },
            work
        );
    }
    return work();
}

const inFlightApprovalClaims = new UUIDMap<Promise<void>>();

/**
 * Serializes concurrent in-process approval verification and claim operations targeting the same
 * `MJ: AI Agent Requests.ID`, releasing the entry deterministically once settled.
 */
export async function WithApprovalRequestLock<T>(
    approvalRequestId: string,
    work: () => Promise<T>
): Promise<T> {
    const prior = inFlightApprovalClaims.Get(approvalRequestId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const chained = prior.then(() => current);
    inFlightApprovalClaims.Set(approvalRequestId, chained);

    await prior;
    try {
        return await work();
    } finally {
        release();
        if (inFlightApprovalClaims.Get(approvalRequestId) === chained) {
            inFlightApprovalClaims.Delete(approvalRequestId);
        }
    }
}

function normalizeLineEndings(value: string | null | undefined): string {
    return (value ?? '').replace(/\r\n/g, '\n');
}

function normalizeTrimmedText(value: string | null | undefined): string {
    return normalizeLineEndings(value).trim();
}

function normalizeMailbox(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase();
}

function normalizeEmailList(input: string | ReadonlyArray<string> | null | undefined): string[] {
    const rawItems: string[] = Array.isArray(input)
        ? [...input]
        : typeof input === 'string'
          ? input.split(/[,;]/)
          : [];
    const normalized = rawItems
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0);
    return Array.from(new Set(normalized)).sort();
}

function normalizeTimestamp(value: string | Date | null | undefined): string {
    if (value == null) {
        return '';
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? '' : value.toISOString();
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return '';
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
}

function canonicalizeBindingInput(input: CommunicationApprovalBindingInput): Record<string, unknown> {
    if (input.Channel === 'Email') {
        const base: Record<string, unknown> = {
            version: APPROVAL_BINDING_VERSION,
            channel: 'Email',
            operation: input.Operation,
            targetMailbox: normalizeMailbox(input.TargetMailbox),
            providerName: (input.ProviderName ?? '').trim().toLowerCase(),
            to: normalizeEmailList(input.To),
            ccRecipients: normalizeEmailList(input.CCRecipients),
            subject: normalizeTrimmedText(input.Subject),
            body: normalizeLineEndings(input.Body),
            isHtml: Boolean(input.IsHTML),
            messageId: (input.MessageID ?? '').trim(),
        };
        if (input.MessageIDs && input.MessageIDs.length > 0) {
            base['messageIds'] = Array.from(
                new Set(input.MessageIDs.map((id) => id.trim()).filter((id) => id.length > 0))
            ).sort();
        }
        return base;
    }

    return {
        version: APPROVAL_BINDING_VERSION,
        channel: 'Calendar',
        operation: input.Operation,
        targetMailbox: normalizeMailbox(input.TargetMailbox),
        providerName: (input.ProviderName ?? '').trim().toLowerCase(),
        eventId: (input.EventID ?? '').trim(),
        subject: normalizeTrimmedText(input.Subject),
        body: normalizeLineEndings(input.Body),
        isHtml: input.IsHTML == null ? null : Boolean(input.IsHTML),
        location: normalizeTrimmedText(input.Location),
        startTime: normalizeTimestamp(input.StartTime),
        endTime: normalizeTimestamp(input.EndTime),
        timeZone: (input.TimeZone ?? '').trim(),
        attendees: normalizeEmailList(input.Attendees),
        response: (input.Response ?? '').trim().toLowerCase(),
        comment: normalizeLineEndings(input.Comment),
        isOnlineMeeting: input.IsOnlineMeeting == null ? null : Boolean(input.IsOnlineMeeting),
        sendResponse: input.SendResponse == null ? null : Boolean(input.SendResponse),
    };
}

const APPROVAL_BINDING_DOMAIN_KEY = 'mj-approval-binding-v1';
const APPROVAL_BINDING_DIGEST_BYTES = 32; // 32-byte (256-bit) scrypt digest encoded as 64 lowercase hex characters

/**
 * Computes the deterministic 256-bit (64-hex) scrypt content-binding digest for an email or
 * calendar operation requiring approval. Uses `MJ_APPROVAL_BINDING_SECRET` as the salt/key when
 * configured, falling back to the fixed domain-separation key `'mj-approval-binding-v1'`.
 */
export function ComputeApprovalBindingDigest(input: CommunicationApprovalBindingInput): string {
    const canonical = canonicalizeBindingInput(input);
    const bindingKey = process.env['MJ_APPROVAL_BINDING_SECRET']?.trim() || APPROVAL_BINDING_DOMAIN_KEY;
    return crypto.scryptSync(JSON.stringify(canonical), bindingKey, APPROVAL_BINDING_DIGEST_BYTES).toString('hex');
}

/**
 * Builds the structured {@link ApprovalBindingRecord} stored with an approval request.
 */
export function BuildApprovalBindingRecord(input: CommunicationApprovalBindingInput): ApprovalBindingRecord {
    return {
        Version: APPROVAL_BINDING_VERSION,
        Channel: input.Channel,
        Operation: input.Operation,
        Digest: ComputeApprovalBindingDigest(input),
    };
}

/** Formats the immutable digest tag embedded in `MJ: AI Agent Requests.Request`. */
export function FormatApprovalBindingTag(digest: string): string {
    return `[approval-binding:${digest.trim().toLowerCase()}]`;
}

/** Compares two hexadecimal digests in constant time using `crypto.timingSafeEqual`. */
export function TimingSafeHexEquals(expectedHex: string, actualHex: string): boolean {
    const a = expectedHex.trim().toLowerCase();
    const b = actualHex.trim().toLowerCase();
    if (a.length !== SHA256_HEX_LENGTH || b.length !== SHA256_HEX_LENGTH) {
        return false;
    }
    if (!SHA256_HEX_PATTERN.test(a) || !SHA256_HEX_PATTERN.test(b)) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function readDigestFromJsonString(raw: string | null | undefined): string | null {
    if (!raw) {
        return null;
    }
    const parsed = SafeJSONParse<StoredApprovalPayloadShape>(raw);
    if (!parsed || typeof parsed !== 'object') {
        return null;
    }
    const candidate =
        parsed.ApprovalBinding?.Digest ?? parsed.BindingDigest ?? parsed.bindingDigest ?? null;
    if (typeof candidate !== 'string') {
        return null;
    }
    const normalized = candidate.trim().toLowerCase();
    return SHA256_HEX_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Extracts the server-appended trailing `[approval-binding:<hex>]` or `[reply-binding:<hex>]`
 * digest from `requestText`. Anchoring to the end prevents body or subject content earlier in
 * `Request` from shadowing the canonical digest tag.
 */
export function ExtractTrailingBindingTag(
    requestText: string | null | undefined,
    tagName: 'approval-binding' | 'reply-binding' = 'approval-binding'
): string | null {
    if (typeof requestText !== 'string' || requestText.length === 0) {
        return null;
    }
    const pattern =
        tagName === 'reply-binding'
            ? TRAILING_REPLY_BINDING_TAG_PATTERN
            : TRAILING_APPROVAL_BINDING_TAG_PATTERN;
    const match = pattern.exec(requestText);
    return match ? match[1].toLowerCase() : null;
}

function resolveStoredBindingDigest(
    row: Pick<MJAIAgentRequestEntity, 'Request' | 'Comments' | 'ResponseData'>
): { Digest: string | null; HasConflict: boolean } {
    const digests: string[] = [];
    const trailingTag = ExtractTrailingBindingTag(row.Request, 'approval-binding');
    if (trailingTag) {
        digests.push(trailingTag);
    }
    const commentsDigest = readDigestFromJsonString(row.Comments);
    if (commentsDigest) {
        digests.push(commentsDigest);
    }
    const responseDataDigest = readDigestFromJsonString(row.ResponseData);
    if (responseDataDigest) {
        digests.push(responseDataDigest);
    }
    if (digests.length === 0) {
        return { Digest: null, HasConflict: false };
    }
    const first = digests[0];
    for (let i = 1; i < digests.length; i++) {
        if (!TimingSafeHexEquals(first, digests[i])) {
            return { Digest: null, HasConflict: true };
        }
    }
    return { Digest: first, HasConflict: false };
}

function isApprovalAlreadyConsumed(responseData: string | null | undefined): boolean {
    if (!responseData) {
        return false;
    }
    const parsed = SafeJSONParse<StoredApprovalPayloadShape>(responseData);
    if (!parsed || typeof parsed !== 'object') {
        return false;
    }
    return parsed.ApprovalConsumption?.Consumed === true || parsed.consumedByReplyAction === true;
}

function asSqlCapableProvider(provider: IMetadataProvider | undefined): SqlCapableMetadataProvider | null {
    const candidate = provider as Partial<SqlCapableMetadataProvider> | null | undefined;
    if (candidate && typeof candidate.ExecuteSQL === 'function') {
        return candidate as SqlCapableMetadataProvider;
    }
    return null;
}

function buildAtomicClaimSql(
    platformKey: string | undefined,
    schemaName: string,
    tableName: string
): string {
    if (platformKey === 'postgresql') {
        return (
            `UPDATE "${schemaName}"."${tableName}" ` +
            `SET "ResponseData" = $1 ` +
            `WHERE "ID" = $2 ` +
            `AND "RequestForUserID" = $3 ` +
            `AND "AgentID" = $4 ` +
            `AND "Status" = 'Approved' ` +
            `AND ("ResponseData" IS NULL OR (` +
            `POSITION('"ApprovalConsumption"' IN "ResponseData") = 0 ` +
            `AND POSITION('"consumedByReplyAction"' IN "ResponseData") = 0)) ` +
            `RETURNING "ID"`
        );
    }

    // OUTPUT goes INTO a table variable because AIAgentRequest has an enabled CodeGen
    // AFTER UPDATE trigger (trgUpdateAIAgentRequest); SQL Server raises Error 334 on bare OUTPUT.
    return (
        `DECLARE @Claimed TABLE ([ID] UNIQUEIDENTIFIER); ` +
        `UPDATE [${schemaName}].[${tableName}] ` +
        `SET [ResponseData] = ? ` +
        `OUTPUT INSERTED.[ID] INTO @Claimed ` +
        `WHERE [ID] = ? ` +
        `AND [RequestForUserID] = ? ` +
        `AND [AgentID] = ? ` +
        `AND [Status] = 'Approved' ` +
        `AND ([ResponseData] IS NULL OR (` +
        `CHARINDEX('"ApprovalConsumption"', [ResponseData]) = 0 ` +
        `AND CHARINDEX('"consumedByReplyAction"', [ResponseData]) = 0)); ` +
        `SELECT [ID] FROM @Claimed;`
    );
}

function resolveAgentRequestTableIdentifiers(
    provider: IMetadataProvider | undefined,
    sqlProvider: SqlCapableMetadataProvider
): { SchemaName: string; TableName: string } | null {
    const entityInfo =
        provider && typeof provider.EntityByName === 'function'
            ? provider.EntityByName('MJ: AI Agent Requests')
            : undefined;
    const schemaName = entityInfo?.SchemaName ?? sqlProvider.ConfigData?.MJCoreSchemaName ?? '__mj';
    const tableName = entityInfo?.BaseTable ?? 'AIAgentRequest';
    if (!SQL_IDENTIFIER_PATTERN.test(schemaName) || !SQL_IDENTIFIER_PATTERN.test(tableName)) {
        return null;
    }
    return { SchemaName: schemaName, TableName: tableName };
}

/**
 * Atomically persists single-use consumption metadata onto an approved `MJ: AI Agent Requests` row.
 * Uses a conditional database `UPDATE` (`OUTPUT INSERTED.[ID]` on SQL Server, `RETURNING "ID"` on
 * PostgreSQL) when the provider supports `ExecuteSQL`, falling back to `row.Save()` on non-SQL or
 * mock providers (serialized by {@link WithApprovalRequestLock}).
 */
export async function ClaimApprovalRequestConsumption(
    input: ClaimApprovalConsumptionInput
): Promise<'claimed' | 'already_consumed' | 'save_failed'> {
    const { Row: row, OwnerUserId: ownerUserId, UpdatedResponseData: updatedResponseData, ContextUser: contextUser, Provider: provider } = input;
    const sqlProvider = asSqlCapableProvider(provider);
    if (sqlProvider) {
        const identifiers = resolveAgentRequestTableIdentifiers(provider, sqlProvider);
        if (!identifiers) {
            return 'save_failed';
        }
        const sql = buildAtomicClaimSql(sqlProvider.PlatformKey, identifiers.SchemaName, identifiers.TableName);
        try {
            const rows = await sqlProvider.ExecuteSQL<{ ID?: string }>(
                sql,
                [updatedResponseData, row.ID, ownerUserId, row.AgentID],
                { isMutation: true, description: 'Atomic single-use approval claim' },
                contextUser
            );
            if (Array.isArray(rows) && rows.length > 0) {
                row.ResponseData = updatedResponseData;
                return 'claimed';
            }
            return 'already_consumed';
        } catch {
            return 'save_failed';
        }
    }

    row.ResponseData = updatedResponseData;
    if (typeof row.Save !== 'function') {
        return 'save_failed';
    }
    const scopeManager = ServerOperationScopeManager?.Instance;
    const saved =
        scopeManager && typeof scopeManager.RunWithAuthority === 'function'
            ? await scopeManager.RunWithAuthority(
                  {
                      operationKey: BOUND_APPROVAL_REQUEST_CONSUME_OPERATION,
                      source: 'ServerEngine',
                      allowedEntities: ['MJ: AI Agent Requests'],
                      userId: contextUser?.ID ?? ownerUserId,
                      targetRecordId: row.ID,
                  },
                  () => row.Save()
              )
            : await row.Save();
    return saved ? 'claimed' : 'save_failed';
}

function buildUpdatedResponseDataWithConsumption(
    priorRaw: string | null | undefined,
    consumption: ApprovalConsumptionMetadata
): string {
    const prior = priorRaw ? SafeJSONParse<Record<string, unknown>>(priorRaw) : null;
    const baseObject = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {};
    return JSON.stringify({
        ...baseObject,
        ApprovalConsumption: consumption,
    });
}

async function loadApprovedRequestBypassingCache(
    approvalRequestId: string,
    ownerUserId: string,
    allowedIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined
): Promise<MJAIAgentRequestEntity | null> {
    const agentFilter =
        allowedIds.length === 1
            ? `AgentID='${EscapeSQLString(allowedIds[0])}'`
            : `AgentID IN (${allowedIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`;

    const rv =
        provider && typeof RunView.FromMetadataProvider === 'function'
            ? RunView.FromMetadataProvider(provider)
            : new RunView();
    const res = await rv.RunView<MJAIAgentRequestEntity>(
        {
            EntityName: 'MJ: AI Agent Requests',
            ExtraFilter: `ID='${EscapeSQLString(approvalRequestId)}' AND RequestForUserID='${EscapeSQLString(
                ownerUserId
            )}' AND ${agentFilter} AND Status='Approved'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            BypassCache: true,
            ResultType: 'entity_object',
        },
        contextUser
    );
    if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
        return null;
    }
    return res.Results[0];
}

/**
 * Verifies an approved `MJ: AI Agent Requests` record against the acting user, allowed agent IDs
 * (and `CallingAgentId` when invoked by an agent), canonical SHA-256 content-binding digest, and
 * single-use state, then atomically claims consumption before returning `'approved_and_consumed'`.
 */
export async function VerifyAndConsumeBoundApprovalRequest(
    input: VerifyBoundApprovalInput
): Promise<VerifyBoundApprovalResult> {
    const expectedDigest = ComputeApprovalBindingDigest(input.ExpectedBinding);
    const trimmedId = (input.ApprovalRequestId ?? '').trim();
    const trimmedCallingAgentId = (input.CallingAgentId ?? '').trim() || null;
    const rawAllowed = Array.isArray(input.AllowedAgentIds) ? input.AllowedAgentIds : [input.AllowedAgentIds];
    const { ids: allowedIds, set: allowedSet } = deduplicateUUIDs(rawAllowed);

    if (!trimmedId || !input.OwnerUserId.trim() || allowedIds.length === 0) {
        return {
            Status: 'not_approved',
            ExpectedDigest: expectedDigest,
            Message: `ConfirmedApprovalRequestID '${trimmedId}' is not a valid approved MJ: AI Agent Requests record for this user and agent.`,
        };
    }

    return WithApprovalRequestLock(trimmedId, async () => {
        const row = await loadApprovedRequestBypassingCache(
            trimmedId,
            input.OwnerUserId,
            allowedIds,
            input.ContextUser,
            input.Provider
        );
        if (
            !row ||
            row.Status !== 'Approved' ||
            !UUIDsEqual(row.RequestForUserID, input.OwnerUserId) ||
            !allowedSet.Has(row.AgentID) ||
            (trimmedCallingAgentId !== null && !UUIDsEqual(row.AgentID, trimmedCallingAgentId))
        ) {
            return {
                Status: 'not_approved',
                ExpectedDigest: expectedDigest,
                Message: `ConfirmedApprovalRequestID '${trimmedId}' is not a valid approved MJ: AI Agent Requests record for this user and agent.`,
            };
        }

        if (isApprovalAlreadyConsumed(row.ResponseData)) {
            return {
                Status: 'already_consumed',
                ExpectedDigest: expectedDigest,
                Message: `ConfirmedApprovalRequestID '${trimmedId}' has already been consumed.`,
            };
        }

        const storedBinding = resolveStoredBindingDigest(row);
        if (storedBinding.HasConflict) {
            return {
                Status: 'binding_mismatch',
                ExpectedDigest: expectedDigest,
                Message: `ConfirmedApprovalRequestID '${trimmedId}' contains conflicting content-binding digests.`,
            };
        }
        if (!storedBinding.Digest) {
            return {
                Status: 'binding_missing',
                ExpectedDigest: expectedDigest,
                Message: `ConfirmedApprovalRequestID '${trimmedId}' does not carry a content-binding digest for this operation.`,
            };
        }
        if (!TimingSafeHexEquals(expectedDigest, storedBinding.Digest)) {
            return {
                Status: 'binding_mismatch',
                ExpectedDigest: expectedDigest,
                Message: `ConfirmedApprovalRequestID '${trimmedId}' is bound to different parameters than this invocation.`,
            };
        }

        const consumption: ApprovalConsumptionMetadata = {
            Consumed: true,
            ConsumedAtISO: new Date().toISOString(),
            BindingDigest: expectedDigest,
            ConsumedByUserID: input.ContextUser.ID,
            Operation: `${input.ExpectedBinding.Channel}:${input.ExpectedBinding.Operation}`,
        };
        const updatedResponseData = buildUpdatedResponseDataWithConsumption(row.ResponseData, consumption);
        const claimStatus = await ClaimApprovalRequestConsumption({
            Row: row,
            OwnerUserId: input.OwnerUserId,
            UpdatedResponseData: updatedResponseData,
            ContextUser: input.ContextUser,
            Provider: input.Provider,
        });

        if (claimStatus === 'already_consumed') {
            return {
                Status: 'already_consumed',
                ExpectedDigest: expectedDigest,
                Message: `ConfirmedApprovalRequestID '${trimmedId}' has already been consumed.`,
            };
        }
        if (claimStatus === 'save_failed') {
            return {
                Status: 'consume_save_failed',
                ExpectedDigest: expectedDigest,
                Message: `Failed to mark ConfirmedApprovalRequestID '${trimmedId}' as consumed; operation was not executed.`,
            };
        }

        return {
            Status: 'approved_and_consumed',
            ExpectedDigest: expectedDigest,
            Message: `Verified and consumed ConfirmedApprovalRequestID '${trimmedId}'.`,
        };
    });
}

/**
 * Resolves a target user's {@link UserInfo} (including role memberships) for template RBAC routing.
 * Checks `contextUser`, then `UserCache`, then falls back to `MJ: User Roles` via `md`; returns
 * `undefined` (failing closed) when the target user cannot be verified.
 */
export async function ResolveUserInfoForTemplateRouting(
    userId: string,
    contextUser: UserInfo | undefined,
    md: IMetadataProvider | undefined,
    queryUser?: UserInfo
): Promise<UserInfo | undefined> {
    if (!userId) {
        return undefined;
    }
    if (contextUser && UUIDsEqual(contextUser.ID, userId)) {
        return contextUser;
    }
    try {
        if (typeof UserCache.Instance?.FindUser === 'function') {
            const cached = await UserCache.Instance.FindUser({ ID: userId });
            if (cached) {
                return cached;
            }
        }
    } catch {
        // Ignore cache lookup errors and try DB fallback
    }
    try {
        if (md && IsValidUUID(userId) && typeof (md as Partial<IRunViewProvider>).RunView === 'function') {
            const rv = RunView.FromMetadataProvider(md);
            const safeUser = EscapeSQLString(userId);
            const rolesRes = await rv.RunView<{ RoleID: string }>(
                {
                    EntityName: 'MJ: User Roles',
                    ExtraFilter: `UserID='${safeUser}'`,
                    Fields: ['RoleID'],
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                queryUser ?? contextUser
            );
            if (rolesRes.Success && Array.isArray(rolesRes.Results)) {
                return new UserInfo(md, {
                    ID: userId,
                    UserRoles: rolesRes.Results.map((r) => new UserRoleInfo({ UserID: userId, RoleID: r.RoleID })),
                });
            }
        }
    } catch {
        // Fail closed when target user roles cannot be resolved
    }
    return undefined;
}
