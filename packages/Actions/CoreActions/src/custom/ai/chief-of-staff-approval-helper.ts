/**
 * @fileoverview Content-bound, single-use verification of `MJ: AI Agent Requests` approvals for the
 * user-scoped email and calendar actions.
 *
 * An approval request stores a digest of the exact operation it approves. Executing the operation
 * requires an `Approved` request owned by the acting user and agent whose digest matches the
 * invocation, and atomically marks it consumed so it cannot be used twice.
 *
 * @module @memberjunction/core-actions
 */

import crypto from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { RunInBoundApprovalConsumeScope } from '@memberjunction/ai-agents';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** Supported outbound email operations covered by canonical content-bound approvals. */
export type EmailApprovalOperation = 'Send' | 'Reply' | 'Forward' | 'CreateDraft';

/** Supported calendar write operations covered by canonical content-bound approvals. */
export type CalendarApprovalOperation = 'CreateEvent' | 'UpdateEvent' | 'CancelEvent' | 'RespondToEvent';

/** Canonical input fields bound into an outbound email approval digest. */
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
}

const APPROVAL_BINDING_VERSION = 1; // Schema version 1 for canonical content-binding digests
const DIGEST_HEX_LENGTH = 64; // 32-byte digest encoded as 64 lowercase hexadecimal characters
const DIGEST_HEX_PATTERN = /^[0-9a-f]{64}$/;
const TRAILING_APPROVAL_BINDING_TAG_PATTERN = /\[approval-binding:([0-9a-fA-F]{64})\]\s*$/;
const SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const APPROVAL_BINDING_DOMAIN_KEY = 'mj-approval-binding-v1';
const APPROVAL_BINDING_DIGEST_BYTES = 32;

/**
 * Resolves the agent IDs an approval may belong to. On this line only the resolved policy agent
 * creates approval requests, so that is the only allowed agent.
 */
export function ResolveAllowedApprovalAgentIds(agentId: string | null | undefined): string[] {
    return deduplicateUUIDs([agentId]).ids;
}

function deduplicateUUIDs(rawIds: ReadonlyArray<string | null | undefined>): { ids: string[]; set: UUIDSet } {
    const set = new UUIDSet();
    const ids: string[] = [];
    for (const raw of rawIds) {
        const trimmed = (raw ?? '').trim();
        if (trimmed && !set.Has(trimmed)) {
            set.Add(trimmed);
            ids.push(trimmed);
        }
    }
    return { ids, set };
}

const inFlightApprovalClaims = new UUIDMap<Promise<void>>();

/**
 * Serializes concurrent in-process approval verification and claim operations targeting the same
 * `MJ: AI Agent Requests.ID`, releasing the entry deterministically once settled.
 */
export async function WithApprovalRequestLock<T>(approvalRequestId: string, work: () => Promise<T>): Promise<T> {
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
    const rawItems: string[] = Array.isArray(input) ? [...input] : typeof input === 'string' ? input.split(/[,;]/) : [];
    const normalized = rawItems.map((item) => item.trim().toLowerCase()).filter((item) => item.length > 0);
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
        return {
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

/** Builds the structured {@link ApprovalBindingRecord} stored with an approval request. */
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
    if (a.length !== DIGEST_HEX_LENGTH || b.length !== DIGEST_HEX_LENGTH) {
        return false;
    }
    if (!DIGEST_HEX_PATTERN.test(a) || !DIGEST_HEX_PATTERN.test(b)) {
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
    const candidate = parsed.ApprovalBinding?.Digest ?? parsed.BindingDigest ?? parsed.bindingDigest ?? null;
    if (typeof candidate !== 'string') {
        return null;
    }
    const normalized = candidate.trim().toLowerCase();
    return DIGEST_HEX_PATTERN.test(normalized) ? normalized : null;
}

/**
 * Extracts the server-appended trailing `[approval-binding:<hex>]` digest from `requestText`.
 * Anchoring to the end prevents body or subject content earlier in `Request` from shadowing it.
 */
export function ExtractTrailingBindingTag(requestText: string | null | undefined): string | null {
    if (typeof requestText !== 'string' || requestText.length === 0) {
        return null;
    }
    const match = TRAILING_APPROVAL_BINDING_TAG_PATTERN.exec(requestText);
    return match ? match[1].toLowerCase() : null;
}

function resolveStoredBindingDigest(
    row: Pick<MJAIAgentRequestEntity, 'Request' | 'Comments' | 'ResponseData'>
): { Digest: string | null; HasConflict: boolean } {
    const digests = [
        ExtractTrailingBindingTag(row.Request),
        readDigestFromJsonString(row.Comments),
        readDigestFromJsonString(row.ResponseData),
    ].filter((d): d is string => d !== null);
    if (digests.length === 0) {
        return { Digest: null, HasConflict: false };
    }
    const first = digests[0];
    const conflict = digests.some((d) => !TimingSafeHexEquals(first, d));
    return conflict ? { Digest: null, HasConflict: true } : { Digest: first, HasConflict: false };
}

function isApprovalAlreadyConsumed(responseData: string | null | undefined): boolean {
    if (!responseData) {
        return false;
    }
    const parsed = SafeJSONParse<StoredApprovalPayloadShape>(responseData);
    if (!parsed || typeof parsed !== 'object') {
        return false;
    }
    return parsed.ApprovalConsumption?.Consumed === true;
}

function asSqlCapableProvider(provider: IMetadataProvider | undefined): SqlCapableMetadataProvider | null {
    const candidate = provider as Partial<SqlCapableMetadataProvider> | null | undefined;
    return candidate && typeof candidate.ExecuteSQL === 'function' ? (candidate as SqlCapableMetadataProvider) : null;
}

function buildAtomicClaimSql(platformKey: string | undefined, schemaName: string, tableName: string): string {
    if (platformKey === 'postgresql') {
        return (
            `UPDATE "${schemaName}"."${tableName}" ` +
            `SET "ResponseData" = $1 ` +
            `WHERE "ID" = $2 ` +
            `AND "RequestForUserID" = $3 ` +
            `AND "AgentID" = $4 ` +
            `AND "Status" = 'Approved' ` +
            `AND ("ResponseData" IS NULL OR POSITION('"ApprovalConsumption"' IN "ResponseData") = 0) ` +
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
        `AND ([ResponseData] IS NULL OR CHARINDEX('"ApprovalConsumption"', [ResponseData]) = 0); ` +
        `SELECT [ID] FROM @Claimed;`
    );
}

function resolveAgentRequestTableIdentifiers(
    provider: IMetadataProvider | undefined,
    sqlProvider: SqlCapableMetadataProvider
): { SchemaName: string; TableName: string } | null {
    const entityInfo =
        provider && typeof provider.EntityByName === 'function' ? provider.EntityByName('MJ: AI Agent Requests') : undefined;
    const schemaName = entityInfo?.SchemaName ?? sqlProvider.ConfigData?.MJCoreSchemaName ?? '__mj';
    const tableName = entityInfo?.BaseTable ?? 'AIAgentRequest';
    if (!SQL_IDENTIFIER_PATTERN.test(schemaName) || !SQL_IDENTIFIER_PATTERN.test(tableName)) {
        return null;
    }
    return { SchemaName: schemaName, TableName: tableName };
}

async function claimWithSql(
    input: ClaimApprovalConsumptionInput,
    sqlProvider: SqlCapableMetadataProvider
): Promise<'claimed' | 'already_consumed' | 'save_failed'> {
    const identifiers = resolveAgentRequestTableIdentifiers(input.Provider, sqlProvider);
    if (!identifiers) {
        logClaimFailure(input.Row.ID, 'invalid schema or table identifier');
        return 'save_failed';
    }
    const sql = buildAtomicClaimSql(sqlProvider.PlatformKey, identifiers.SchemaName, identifiers.TableName);
    try {
        const rows = await sqlProvider.ExecuteSQL<{ ID?: string }>(
            sql,
            [input.UpdatedResponseData, input.Row.ID, input.OwnerUserId, input.Row.AgentID],
            { isMutation: true, description: 'Atomic single-use approval claim' },
            input.ContextUser
        );
        if (Array.isArray(rows) && rows.length > 0) {
            input.Row.ResponseData = input.UpdatedResponseData;
            return 'claimed';
        }
        return 'already_consumed';
    } catch (error) {
        logClaimFailure(input.Row.ID, error instanceof Error ? error.message : String(error));
        return 'save_failed';
    }
}

function logClaimFailure(requestId: string, reason: string): void {
    LogError(`Failed to claim approval request ${requestId}: ${reason}`);
}

/**
 * Atomically persists single-use consumption metadata onto an approved `MJ: AI Agent Requests` row.
 * Uses a conditional database `UPDATE` (`OUTPUT INSERTED.[ID]` on SQL Server, `RETURNING "ID"` on
 * PostgreSQL) when the provider supports `ExecuteSQL`, falling back to `row.Save()` inside the
 * consume authority scope on non-SQL providers (serialized by {@link WithApprovalRequestLock}).
 */
export async function ClaimApprovalRequestConsumption(
    input: ClaimApprovalConsumptionInput
): Promise<'claimed' | 'already_consumed' | 'save_failed'> {
    const sqlProvider = asSqlCapableProvider(input.Provider);
    if (sqlProvider) {
        return claimWithSql(input, sqlProvider);
    }
    const row = input.Row;
    if (typeof row.Save !== 'function') {
        return 'save_failed';
    }
    row.ResponseData = input.UpdatedResponseData;
    const saved = await RunInBoundApprovalConsumeScope(row.ID, () => row.Save());
    return saved ? 'claimed' : 'save_failed';
}

function buildUpdatedResponseDataWithConsumption(
    priorRaw: string | null | undefined,
    consumption: ApprovalConsumptionMetadata
): string {
    const prior = priorRaw ? SafeJSONParse<Record<string, unknown>>(priorRaw) : null;
    const baseObject = prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {};
    return JSON.stringify({ ...baseObject, ApprovalConsumption: consumption });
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

    const rv = provider && typeof RunView.FromMetadataProvider === 'function' ? RunView.FromMetadataProvider(provider) : new RunView();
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

function result(status: VerifyBoundApprovalStatus, expectedDigest: string, message: string): VerifyBoundApprovalResult {
    return { Status: status, ExpectedDigest: expectedDigest, Message: message };
}

function checkStoredBinding(
    row: MJAIAgentRequestEntity,
    trimmedId: string,
    expectedDigest: string
): VerifyBoundApprovalResult | null {
    if (isApprovalAlreadyConsumed(row.ResponseData)) {
        return result('already_consumed', expectedDigest, `ConfirmedApprovalRequestID '${trimmedId}' has already been consumed.`);
    }
    const storedBinding = resolveStoredBindingDigest(row);
    if (storedBinding.HasConflict) {
        return result('binding_mismatch', expectedDigest, `ConfirmedApprovalRequestID '${trimmedId}' contains conflicting content-binding digests.`);
    }
    if (!storedBinding.Digest) {
        return result(
            'binding_missing',
            expectedDigest,
            `ConfirmedApprovalRequestID '${trimmedId}' does not carry a content-binding digest for this operation.`
        );
    }
    if (!TimingSafeHexEquals(expectedDigest, storedBinding.Digest)) {
        return result(
            'binding_mismatch',
            expectedDigest,
            `ConfirmedApprovalRequestID '${trimmedId}' is bound to different parameters than this invocation.`
        );
    }
    return null;
}

/**
 * Verifies an approved `MJ: AI Agent Requests` record against the acting user, allowed agent IDs,
 * canonical content-binding digest, and single-use state, then atomically claims consumption before
 * returning `'approved_and_consumed'`.
 */
export async function VerifyAndConsumeBoundApprovalRequest(input: VerifyBoundApprovalInput): Promise<VerifyBoundApprovalResult> {
    const expectedDigest = ComputeApprovalBindingDigest(input.ExpectedBinding);
    const trimmedId = (input.ApprovalRequestId ?? '').trim();
    const rawAllowed = Array.isArray(input.AllowedAgentIds) ? input.AllowedAgentIds : [input.AllowedAgentIds];
    const { ids: allowedIds, set: allowedSet } = deduplicateUUIDs(rawAllowed);
    const notApprovedMessage = `ConfirmedApprovalRequestID '${trimmedId}' is not a valid approved MJ: AI Agent Requests record for this user and agent.`;

    if (!trimmedId || !input.OwnerUserId.trim() || allowedIds.length === 0) {
        return result('not_approved', expectedDigest, notApprovedMessage);
    }

    return WithApprovalRequestLock(trimmedId, async () => {
        const row = await loadApprovedRequestBypassingCache(trimmedId, input.OwnerUserId, allowedIds, input.ContextUser, input.Provider);
        if (!row || row.Status !== 'Approved' || !UUIDsEqual(row.RequestForUserID, input.OwnerUserId) || !allowedSet.Has(row.AgentID)) {
            return result('not_approved', expectedDigest, notApprovedMessage);
        }

        const bindingFailure = checkStoredBinding(row, trimmedId, expectedDigest);
        if (bindingFailure) {
            return bindingFailure;
        }

        const consumption: ApprovalConsumptionMetadata = {
            Consumed: true,
            ConsumedAtISO: new Date().toISOString(),
            BindingDigest: expectedDigest,
            ConsumedByUserID: input.ContextUser.ID,
            Operation: `${input.ExpectedBinding.Channel}:${input.ExpectedBinding.Operation}`,
        };
        const claimStatus = await ClaimApprovalRequestConsumption({
            Row: row,
            OwnerUserId: input.OwnerUserId,
            UpdatedResponseData: buildUpdatedResponseDataWithConsumption(row.ResponseData, consumption),
            ContextUser: input.ContextUser,
            Provider: input.Provider,
        });

        if (claimStatus === 'already_consumed') {
            return result('already_consumed', expectedDigest, `ConfirmedApprovalRequestID '${trimmedId}' has already been consumed.`);
        }
        if (claimStatus === 'save_failed') {
            return result(
                'consume_save_failed',
                expectedDigest,
                `Failed to mark ConfirmedApprovalRequestID '${trimmedId}' as consumed; operation was not executed.`
            );
        }
        return result('approved_and_consumed', expectedDigest, `Verified and consumed ConfirmedApprovalRequestID '${trimmedId}'.`);
    });
}
