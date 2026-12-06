import crypto from 'node:crypto';
import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRequestEntity,
    MJAIAgentRhythmTemplateEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

const APPROVAL_IN_FLIGHT_STORE_KEY = '__MJ_COMMUNICATION_APPROVAL_FLIGHTS__';
const CONSUMED_APPROVAL_CACHE_KEY = '__MJ_CONSUMED_COMMUNICATION_APPROVALS__';
/** Bounded local defense-in-depth cap preventing duplicate replay even if status persistence races. */
const CONSUMED_APPROVAL_CACHE_CAP = 10_000;

export type CommunicationApprovalOperation =
    | 'Send'
    | 'Reply'
    | 'Forward'
    | 'CreateCalendarEvent'
    | 'UpdateCalendarEvent'
    | 'RespondToCalendarEvent'
    | 'CancelCalendarEvent';

export interface CommunicationApprovalBindingInput {
    readonly Operation: CommunicationApprovalOperation;
    readonly To?: string | null;
    readonly CCRecipients?: readonly string[] | null;
    readonly Subject?: string | null;
    readonly Body?: string | null;
    readonly MessageID?: string | null;
    readonly EventID?: string | null;
    readonly StartTime?: string | null;
    readonly EndTime?: string | null;
    readonly AttendeeEmails?: readonly string[] | null;
    readonly Location?: string | null;
    readonly Response?: string | null;
    readonly Comment?: string | null;
}

export interface VerifiedCommunicationApprovalHandle {
    readonly RequestEntity: MJAIAgentRequestEntity;
    ReleaseLock(): void;
}

interface StoredCommunicationApprovalComments {
    Operation?: unknown;
    To?: unknown;
    CCRecipients?: unknown;
    Subject?: unknown;
    Body?: unknown;
    BodyHash?: unknown;
    MessageID?: unknown;
    EventID?: unknown;
    StartTime?: unknown;
    EndTime?: unknown;
    AttendeeEmails?: unknown;
    Location?: unknown;
    Response?: unknown;
    Comment?: unknown;
}

/** Computes a normalized SHA-256 hex digest of an approved message/event body or empty string. */
export function HashCommunicationApprovalBody(body: string | null | undefined): string {
    return crypto
        .createHash('sha256')
        .update((body ?? '').replace(/\r\n/g, '\n').trim(), 'utf8')
        .digest('hex');
}

function normalizeEmailList(list: unknown): string[] {
    if (!Array.isArray(list)) {
        return [];
    }
    return list
        .map((item) => String(item ?? '').trim().toLowerCase())
        .filter((item) => item.length > 0)
        .sort();
}

function normalizeOptionalString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeOptionalEmail(value: unknown): string {
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeIsoInstant(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) {
        return '';
    }
    const parsed = Date.parse(value.trim());
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value.trim();
}

function constantTimeDigestEquals(a: string, b: string): boolean {
    const aBuf = Buffer.from(a, 'utf8');
    const bBuf = Buffer.from(b, 'utf8');
    return aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
}

function computeCanonicalBindingDigest(fields: {
    Operation: CommunicationApprovalOperation;
    To: string;
    CCRecipients: string[];
    Subject: string;
    BodyHash: string;
    MessageID: string;
    EventID: string;
    StartTime: string;
    EndTime: string;
    AttendeeEmails: string[];
    Location: string;
    Response: string;
    Comment: string;
}): string {
    return crypto.createHash('sha256').update(JSON.stringify(fields), 'utf8').digest('hex');
}

function extractStoredBindingDigest(
    stored: StoredCommunicationApprovalComments,
    expectedOp: CommunicationApprovalOperation
): string | null {
    const storedOp = normalizeOptionalString(stored.Operation);
    if (!storedOp || storedOp !== expectedOp) {
        return null;
    }

    if (expectedOp === 'Send' || expectedOp === 'Reply' || expectedOp === 'Forward') {
        const hasBody = typeof stored.Body === 'string';
        const hasBodyHash = typeof stored.BodyHash === 'string' && stored.BodyHash.trim().length > 0;
        if (!hasBody && !hasBodyHash) {
            return null;
        }
        const storedBodyHash = hasBodyHash
            ? String(stored.BodyHash).trim().toLowerCase()
            : HashCommunicationApprovalBody(stored.Body as string);
        return computeCanonicalBindingDigest({
            Operation: expectedOp,
            To: normalizeOptionalEmail(stored.To),
            CCRecipients: normalizeEmailList(stored.CCRecipients),
            Subject: normalizeOptionalString(stored.Subject),
            BodyHash: storedBodyHash,
            MessageID: normalizeOptionalString(stored.MessageID),
            EventID: '',
            StartTime: '',
            EndTime: '',
            AttendeeEmails: [],
            Location: '',
            Response: '',
            Comment: '',
        });
    }

    const storedEventId = normalizeOptionalString(stored.EventID);
    const hasCalBodyHash = typeof stored.BodyHash === 'string' && stored.BodyHash.trim().length > 0;
    const hasCalBody = typeof stored.Body === 'string';
    if (expectedOp !== 'CreateCalendarEvent' && !storedEventId) {
        return null;
    }
    if ((expectedOp === 'CreateCalendarEvent' || expectedOp === 'UpdateCalendarEvent') && !hasCalBody && !hasCalBodyHash) {
        return null;
    }
    const calBodyHash = hasCalBodyHash
        ? String(stored.BodyHash).trim().toLowerCase()
        : HashCommunicationApprovalBody(hasCalBody ? (stored.Body as string) : '');

    return computeCanonicalBindingDigest({
        Operation: expectedOp,
        To: '',
        CCRecipients: [],
        Subject: normalizeOptionalString(stored.Subject),
        BodyHash: expectedOp === 'CreateCalendarEvent' || expectedOp === 'UpdateCalendarEvent' ? calBodyHash : '',
        MessageID: '',
        EventID: storedEventId,
        StartTime: normalizeIsoInstant(stored.StartTime),
        EndTime: normalizeIsoInstant(stored.EndTime),
        AttendeeEmails: normalizeEmailList(stored.AttendeeEmails),
        Location: normalizeOptionalString(stored.Location),
        Response: normalizeOptionalString(stored.Response),
        Comment: normalizeOptionalString(stored.Comment),
    });
}

function computeExpectedBindingDigest(expected: CommunicationApprovalBindingInput): string {
    if (expected.Operation === 'Send' || expected.Operation === 'Reply' || expected.Operation === 'Forward') {
        return computeCanonicalBindingDigest({
            Operation: expected.Operation,
            To: normalizeOptionalEmail(expected.To),
            CCRecipients: normalizeEmailList(expected.CCRecipients ?? []),
            Subject: normalizeOptionalString(expected.Subject),
            BodyHash: HashCommunicationApprovalBody(expected.Body),
            MessageID: normalizeOptionalString(expected.MessageID),
            EventID: '',
            StartTime: '',
            EndTime: '',
            AttendeeEmails: [],
            Location: '',
            Response: '',
            Comment: '',
        });
    }
    return computeCanonicalBindingDigest({
        Operation: expected.Operation,
        To: '',
        CCRecipients: [],
        Subject: normalizeOptionalString(expected.Subject),
        BodyHash:
            expected.Operation === 'CreateCalendarEvent' || expected.Operation === 'UpdateCalendarEvent'
                ? HashCommunicationApprovalBody(expected.Body)
                : '',
        MessageID: '',
        EventID: normalizeOptionalString(expected.EventID),
        StartTime: normalizeIsoInstant(expected.StartTime),
        EndTime: normalizeIsoInstant(expected.EndTime),
        AttendeeEmails: normalizeEmailList(expected.AttendeeEmails ?? []),
        Location: normalizeOptionalString(expected.Location),
        Response: normalizeOptionalString(expected.Response),
        Comment: normalizeOptionalString(expected.Comment),
    });
}

function getApprovalFlightMap(): Map<string, Promise<void>> {
    const store = GetGlobalObjectStore();
    const existing = store[APPROVAL_IN_FLIGHT_STORE_KEY];
    if (existing instanceof Map) {
        return existing as Map<string, Promise<void>>;
    }
    const created = new Map<string, Promise<void>>();
    store[APPROVAL_IN_FLIGHT_STORE_KEY] = created;
    return created;
}

function getConsumedApprovalSet(): Set<string> {
    const store = GetGlobalObjectStore();
    const existing = store[CONSUMED_APPROVAL_CACHE_KEY];
    if (existing instanceof Set) {
        return existing as Set<string>;
    }
    const created = new Set<string>();
    store[CONSUMED_APPROVAL_CACHE_KEY] = created;
    return created;
}

async function acquireApprovalExecutionLock(approvalRequestId: string): Promise<() => void> {
    const key = NormalizeUUID(approvalRequestId);
    const flights = getApprovalFlightMap();
    while (flights.has(key)) {
        const prior = flights.get(key);
        if (prior) {
            await prior;
        }
    }
    let resolveFlight!: () => void;
    const promise = new Promise<void>((resolve) => {
        resolveFlight = resolve;
    });
    flights.set(key, promise);
    let released = false;
    return () => {
        if (released) {
            return;
        }
        released = true;
        flights.delete(key);
        resolveFlight();
    };
}

/**
 * Verifies that `approvalRequestId` refers to a real `MJ: AI Agent Requests` row in the database
 * whose `Status === 'Approved'`, `RequestForUserID` matches `ownerUserId`, and `AgentID` matches
 * `targetAgentId`. Never trusts self-attested boolean flags supplied by an executing LLM.
 */
export async function VerifyApprovedAgentRequest(
    approvalRequestId: string | null | undefined,
    ownerUserId: string,
    targetAgentId: string,
    contextUser: UserInfo,
    md?: IMetadataProvider
): Promise<boolean> {
    const trimmedId = (approvalRequestId ?? '').trim();
    if (!trimmedId || !ownerUserId.trim() || !targetAgentId.trim()) {
        return false;
    }

    const rv = md ? RunView.FromMetadataProvider(md) : new RunView();
    const res = await rv.RunView<MJAIAgentRequestEntity>(
        {
            EntityName: 'MJ: AI Agent Requests',
            ExtraFilter: `ID='${EscapeSQLString(trimmedId)}' AND RequestForUserID='${EscapeSQLString(
                ownerUserId
            )}' AND AgentID='${EscapeSQLString(targetAgentId)}' AND Status='Approved'`,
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
        UUIDsEqual(row.AgentID, targetAgentId)
    );
}

/**
 * Security (M-4): Verifies an `Approved` `MJ: AI Agent Requests` row under a per-request execution
 * mutex AND binds its stored `Comments` JSON payload (operation, recipients, subject, SHA-256 body hash,
 * and email/calendar IDs) against the active action parameters before returning a single-use handle.
 */
export async function VerifyAndBindApprovedCommunicationRequest(
    approvalRequestId: string | null | undefined,
    ownerUserId: string,
    targetAgentId: string,
    expectedBinding: CommunicationApprovalBindingInput,
    contextUser: UserInfo,
    md?: IMetadataProvider
): Promise<VerifiedCommunicationApprovalHandle | null> {
    const trimmedId = (approvalRequestId ?? '').trim();
    if (!trimmedId || !ownerUserId.trim() || !targetAgentId.trim()) {
        return null;
    }

    const normalizedKey = NormalizeUUID(trimmedId);
    const consumedSet = getConsumedApprovalSet();
    if (consumedSet.has(normalizedKey)) {
        return null;
    }

    const releaseLock = await acquireApprovalExecutionLock(trimmedId);
    try {
        if (consumedSet.has(normalizedKey)) {
            releaseLock();
            return null;
        }

        const rv = md ? RunView.FromMetadataProvider(md) : new RunView();
        const res = await rv.RunView<MJAIAgentRequestEntity>(
            {
                EntityName: 'MJ: AI Agent Requests',
                ExtraFilter: `ID='${EscapeSQLString(trimmedId)}' AND RequestForUserID='${EscapeSQLString(
                    ownerUserId
                )}' AND AgentID='${EscapeSQLString(targetAgentId)}' AND Status='Approved'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
            releaseLock();
            return null;
        }

        const row = res.Results[0];
        if (
            row.Status !== 'Approved' ||
            !UUIDsEqual(row.RequestForUserID, ownerUserId) ||
            !UUIDsEqual(row.AgentID, targetAgentId)
        ) {
            releaseLock();
            return null;
        }

        const storedComments = SafeJSONParse<StoredCommunicationApprovalComments>(row.Comments ?? '');
        if (!storedComments || typeof storedComments !== 'object') {
            releaseLock();
            return null;
        }

        const storedDigest = extractStoredBindingDigest(storedComments, expectedBinding.Operation);
        if (!storedDigest) {
            releaseLock();
            return null;
        }

        const expectedDigest = computeExpectedBindingDigest(expectedBinding);
        if (!constantTimeDigestEquals(storedDigest, expectedDigest)) {
            releaseLock();
            return null;
        }

        return {
            RequestEntity: row,
            ReleaseLock: releaseLock,
        };
    } catch (error) {
        releaseLock();
        throw error;
    }
}

/**
 * Transitions an approved `MJ: AI Agent Requests` row to terminal status `'Expired'` immediately
 * after the approved email/calendar action executes so the same `ApprovalRequestID` cannot be replayed.
 */
export async function ConsumeApprovedAgentRequest(requestEntity: MJAIAgentRequestEntity): Promise<void> {
    const normalizedKey = NormalizeUUID(requestEntity.ID);
    const consumedSet = getConsumedApprovalSet();
    if (consumedSet.size >= CONSUMED_APPROVAL_CACHE_CAP) {
        const oldest = consumedSet.values().next().value;
        if (oldest) {
            consumedSet.delete(oldest);
        }
    }
    consumedSet.add(normalizedKey);

    try {
        requestEntity.Status = 'Expired';
        if (typeof requestEntity.Save === 'function') {
            const saved = await requestEntity.Save();
            if (!saved) {
                LogError(
                    `Failed to mark consumed approval request '${requestEntity.ID}' as Expired: ${
                        requestEntity.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
        }
    } catch (error) {
        LogError(
            `Error marking consumed approval request '${requestEntity.ID}' as Expired: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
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
