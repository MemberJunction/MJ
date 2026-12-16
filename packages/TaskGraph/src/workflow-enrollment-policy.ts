/**
 * @fileoverview The pure half of workflow enrollment: re-enrollment policy, key derivation, request
 * de-duplication, chunking, goal-exit rule matching and frame → status mapping.
 *
 * Decisions only — no I/O — so every rule here is tested without a database, and the service keeps
 * the loading and the guarded writes.
 *
 * ## How the three policies map onto `UQ_WorkflowEnrollment_Dedup`
 *
 * The table carries a hard unique constraint on `(AgentID, SubjectEntityID, SubjectRecordID,
 * ReenrollmentKey)`. Each policy derives the stored key so the constraint itself enforces the policy
 * under concurrency, and the pre-check only exists to give a precise skip reason:
 *
 * | Policy | Stored key | Concurrent duplicate inserts |
 * |---|---|---|
 * | `Once` | `<base>` | collide on the constraint — exactly one wins |
 * | `Cooldown` | `<base>:cd:<window index>` | collide inside one cooldown window |
 * | `Multiple` | `<base>:run:<EnrollmentEventID ?? BatchID>` | collide per membership event / batch |
 *
 * The constraint only protects IDENTICAL derived keys. The cross-key invariants — "at most one live
 * run per (agent, subject, base key)" for `Multiple`, "no new run inside the cooldown" for
 * `Cooldown` — are enforced by the worker re-evaluating under a per-subject lock (see
 * `workflow-enrollment-lock.ts`), so two concurrent batches can never both insert a live run.
 *
 * The cooldown window index is computed from the DELIVERY timestamp (`PublishedAt` of the chunk), not
 * the worker's clock, so a redelivery of the same chunk after the cooldown expired derives the same
 * key and is absorbed as a duplicate instead of starting a second journey.
 *
 * A REPUBLISH of the same batch is a different story: `EnrollAudience` stamps a fresh `PublishedAt`,
 * and once the queue's de-duplication ledger has forgotten the batch nothing upstream recognizes it.
 * So every enrollment also records the DELIVERY identity that created it (see
 * `ENROLLMENT_DELIVERY_IDENTITY_KEY`) — the subject's own `DeliveryID` when it carries one, else the
 * chunk's `BatchID` — and a related row carrying the same identity makes the delivery a
 * `DuplicateDelivery`, whatever window it lands in. The list watcher stamps a per-MEMBERSHIP-VERSION
 * `DeliveryID` (campaign + `MJ: List Details` ID + `__mj_UpdatedAt`), so a rescan whose page happens to
 * include other rows still recognizes an unchanged member, while a re-updated membership row gets a
 * fresh identity and is never mistaken for a replay.
 *
 * **Recovery never breaks the live-run invariant.** A row whose graph never started is RESUMED by the
 * next delivery of its key — but only when no OTHER related enrollment is running (or, under
 * `Cooldown`, inside its cooldown). Otherwise resuming an old failed batch would start a second live
 * journey next to a newer one.
 *
 * @module @memberjunction/task-graph
 */
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { TaskGraphFrame } from './types';
import {
    LIVE_ENROLLMENT_STATUSES,
    MAX_REENROLLMENT_KEY_LENGTH,
    MAX_SUBJECT_RECORD_ID_LENGTH,
    type GoalExitEngagementEvent,
    type PriorEnrollmentRow,
    type ReenrollmentDecision,
    type WorkflowEnrollmentConfiguration,
    type WorkflowEnrollmentStatus,
    type WorkflowEnrollmentSubject,
    type WorkflowGoalExitRule,
    type WorkflowReenrollmentPolicy,
} from './workflow-enrollment-types';

/** Milliseconds per hour — unit conversion for `CooldownHours`. */
const MS_PER_HOUR = 3_600_000;

/** Infix between the base key and the cooldown window index (`<base>:cd:<window index>`). */
const COOLDOWN_KEY_INFIX = ':cd:';

/** Infix between the base key and the run identity (`<base>:run:<EnrollmentEventID ?? BatchID>`). */
const RUN_KEY_INFIX = ':run:';

/** Longest suffix a policy appends (`:run:` + a 36-char UUID); the base key must leave room for it. */
const MAX_POLICY_KEY_SUFFIX_LENGTH = 41;

/** Longest base key a caller may supply so every derived key fits the NVARCHAR(200) column. */
export const MAX_REENROLLMENT_BASE_KEY_LENGTH = MAX_REENROLLMENT_KEY_LENGTH - MAX_POLICY_KEY_SUFFIX_LENGTH;

/** The effective policy settings for one enrollment. */
export interface EffectiveReenrollmentPolicy {
    Policy: WorkflowReenrollmentPolicy;
    /** Cooldown window in milliseconds; only meaningful for `'Cooldown'`. */
    CooldownMs: number;
}

/**
 * Resolves the effective policy. Absent means `'Once'`; a `'Cooldown'` without a positive
 * `CooldownHours` also degrades to `'Once'` — the strictest reading is the only safe one for a
 * misconfigured journey, since the permissive one would re-enroll on every list sync.
 */
export function ResolveReenrollmentPolicy(config: WorkflowEnrollmentConfiguration | null | undefined): EffectiveReenrollmentPolicy {
    const policy = config?.ReenrollmentPolicy ?? 'Once';
    if (policy === 'Cooldown') {
        const hours = config?.CooldownHours;
        if (typeof hours === 'number' && Number.isFinite(hours) && hours > 0) {
            return { Policy: 'Cooldown', CooldownMs: hours * MS_PER_HOUR };
        }
        return { Policy: 'Once', CooldownMs: 0 };
    }
    return { Policy: policy, CooldownMs: 0 };
}

/** Validates an enrollment configuration before anything is queued; returns the problems found. */
export function ValidateEnrollmentConfiguration(config: WorkflowEnrollmentConfiguration | null | undefined): string[] {
    const problems: string[] = [];
    if (!config) return problems;
    const policy = config.ReenrollmentPolicy;
    if (policy !== undefined && policy !== 'Once' && policy !== 'Cooldown' && policy !== 'Multiple') {
        problems.push(`ReenrollmentPolicy '${String(policy)}' is not one of Once, Cooldown, Multiple.`);
    }
    if (policy === 'Cooldown' && !(typeof config.CooldownHours === 'number' && config.CooldownHours > 0)) {
        problems.push('ReenrollmentPolicy Cooldown requires a positive CooldownHours.');
    }
    for (const [i, rule] of (config.GoalExitRules ?? []).entries()) {
        if (!rule.EventType && !rule.SourceEntityID && !rule.SourceRecordID) {
            problems.push(`GoalExitRules[${i}] matches nothing — set EventType, SourceEntityID or SourceRecordID.`);
        }
    }
    return problems;
}

/** Validates a caller-supplied base key; `null` when acceptable. */
export function ValidateReenrollmentBaseKey(baseKey: string): string | null {
    if (!baseKey.trim()) return 'ReenrollmentKey must not be empty.';
    if (baseKey.length > MAX_REENROLLMENT_BASE_KEY_LENGTH) {
        return `ReenrollmentKey '${baseKey.slice(0, 40)}…' exceeds ${MAX_REENROLLMENT_BASE_KEY_LENGTH} characters.`;
    }
    return null;
}

/**
 * Derives the stored `ReenrollmentKey` for one enrollment from its policy (see the module table).
 *
 * @param nowMs the DELIVERY timestamp (chunk `PublishedAt`), so redeliveries derive the same key
 * @param runIdentity the subject's `EnrollmentEventID` when it has one, else the chunk's `BatchID`
 */
export function BuildReenrollmentKey(policy: EffectiveReenrollmentPolicy, baseKey: string, nowMs: number, runIdentity: string): string {
    switch (policy.Policy) {
        case 'Cooldown':
            return `${baseKey}${COOLDOWN_KEY_INFIX}${Math.floor(nowMs / policy.CooldownMs)}`;
        case 'Multiple':
            return `${baseKey}${RUN_KEY_INFIX}${NormalizeUUID(runIdentity) || runIdentity}`;
        case 'Once':
        default:
            return baseKey;
    }
}

/**
 * Whether a stored key was derived from `baseKey` — the base itself, or the base plus a suffix THIS
 * module generates (`:cd:<digits>` / `:run:<identity>`).
 *
 * A caller-supplied key may itself contain colons (`spring:vip`), so "any colon-prefixed descendant"
 * is NOT a derivation: `spring:vip` is a distinct campaign from `spring`, and treating it as related
 * would let one campaign's enrollment suppress the other's as a `DuplicateDelivery`. Only the exact
 * policy suffix shapes count — a cooldown window index is all digits, and a run identity (a UUID or a
 * BatchID) never contains a colon.
 */
export function KeyDerivesFromBase(storedKey: string, baseKey: string): boolean {
    if (storedKey === baseKey) return true;
    const cooldownPrefix = `${baseKey}${COOLDOWN_KEY_INFIX}`;
    if (storedKey.startsWith(cooldownPrefix)) {
        const windowIndex = storedKey.slice(cooldownPrefix.length);
        return windowIndex.length > 0 && /^\d+$/.test(windowIndex);
    }
    const runPrefix = `${baseKey}${RUN_KEY_INFIX}`;
    if (storedKey.startsWith(runPrefix)) {
        const runIdentity = storedKey.slice(runPrefix.length);
        return runIdentity.length > 0 && !runIdentity.includes(':');
    }
    return false;
}

/** Whether a prior row belongs to campaign `baseKey`: prefers the exact recorded `BaseKey`, falling back to suffix parsing for legacy rows. */
export function RowBelongsToCampaign(row: Pick<PriorEnrollmentRow, 'ReenrollmentKey' | 'BaseKey'>, baseKey: string): boolean {
    if (row.BaseKey !== undefined && row.BaseKey !== null && row.BaseKey !== '') {
        return row.BaseKey === baseKey;
    }
    return KeyDerivesFromBase(row.ReenrollmentKey, baseKey);
}

/** Whether an enrollment status is still live. */
export function IsLiveEnrollmentStatus(status: WorkflowEnrollmentStatus): boolean {
    return LIVE_ENROLLMENT_STATUSES.includes(status);
}

/**
 * Whether a prior row is an enrollment whose graph was never created and linked — inserted by a
 * delivery whose graph start failed (`Failed`, no root) or whose worker died between insert and link
 * (`Active`, no root). Such a row is RESUMED by the next delivery of the same key or delivery identity
 * rather than counted as a duplicate; otherwise one transient start failure would consume the key forever.
 *
 * A graph that ran and failed always has a `RootTaskID`, so it is never mistaken for one of these.
 */
export function IsResumableEnrollment(row: Pick<PriorEnrollmentRow, 'Status' | 'RootTaskID'>): boolean {
    return !row.RootTaskID && (row.Status === 'Active' || row.Status === 'Failed');
}

/**
 * Decides whether a subject may be enrolled now, given its prior rows for the same agent.
 *
 * `priorRows` must already be scoped to (AgentID, SubjectEntityID, SubjectRecordID). The worker calls
 * this twice: once against the chunk's bulk-loaded rows (a cheap pre-filter) and once against rows
 * re-read under the subject lock — only the second verdict is acted on.
 */
export function EvaluateReenrollment(
    policy: EffectiveReenrollmentPolicy,
    priorRows: ReadonlyArray<PriorEnrollmentRow>,
    baseKey: string,
    nowMs: number,
    runIdentity: string,
    deliveryIdentity?: string,
    cooldownEvalMs: number = nowMs,
): ReenrollmentDecision {
    const key = BuildReenrollmentKey(policy, baseKey, nowMs, runIdentity);
    const related = priorRows.filter((r) => RowBelongsToCampaign(r, baseKey));
    const sameKey = related.find((r) => r.ReenrollmentKey === key);
    if (sameKey && !IsResumableEnrollment(sameKey)) return { Outcome: 'Skip', Reason: 'DuplicateKey' };
    const sameDelivery = deliveryIdentity
        ? related.find((r) => SameDeliveryIdentity(r.DeliveryIdentity, deliveryIdentity))
        : undefined;
    if (sameDelivery && !IsResumableEnrollment(sameDelivery)) {
        return { Outcome: 'Skip', Reason: 'DuplicateDelivery' };
    }
    const resumable =
        (sameKey && IsResumableEnrollment(sameKey) ? sameKey : null) ??
        (sameDelivery && IsResumableEnrollment(sameDelivery) ? sameDelivery : null);
    if (resumable) {
        // Recovering a never-started row must not start a SECOND live run, nor a run inside a cooldown.
        // Other never-started rows are not running (they are recoverable themselves), so they never block.
        const others = related.filter((r) => r !== resumable);
        const started = others.filter((r) => !IsResumableEnrollment(r));
        if (started.some((r) => IsLiveEnrollmentStatus(r.Status))) return { Outcome: 'Skip', Reason: 'AlreadyActive' };
        if (policy.Policy === 'Cooldown' && started.some((r) => withinCooldown(r, policy.CooldownMs, cooldownEvalMs))) {
            return { Outcome: 'Skip', Reason: 'CooldownActive' };
        }
        return { Outcome: 'Resume', ReenrollmentKey: key, EnrollmentID: resumable.ID };
    }
    if (policy.Policy === 'Once') return { Outcome: 'Enroll', ReenrollmentKey: key };
    if (related.some((r) => IsLiveEnrollmentStatus(r.Status))) return { Outcome: 'Skip', Reason: 'AlreadyActive' };
    if (policy.Policy === 'Cooldown' && related.some((r) => withinCooldown(r, policy.CooldownMs, cooldownEvalMs))) {
        return { Outcome: 'Skip', Reason: 'CooldownActive' };
    }
    return { Outcome: 'Enroll', ReenrollmentKey: key };
}

/** The normalized form of a delivery identity (a UUID is lower-cased; anything else is trimmed). */
export function NormalizeDeliveryIdentity(identity: string): string {
    const trimmed = identity.trim();
    return IsValidUUID(trimmed) ? NormalizeUUID(trimmed) : trimmed;
}

/** Whether a stored delivery identity names the same delivery (batch) as `identity`. */
export function SameDeliveryIdentity(stored: string | null | undefined, identity: string): boolean {
    if (!stored || !identity) return false;
    return recordKeysEqual(stored.trim(), identity.trim());
}

function withinCooldown(row: PriorEnrollmentRow, cooldownMs: number, nowMs: number): boolean {
    const anchor = row.CompletedAt ?? row.EnrolledAt;
    const anchorMs = anchor instanceof Date ? anchor.getTime() : Date.parse(String(anchor));
    return Number.isFinite(anchorMs) && nowMs - anchorMs < cooldownMs;
}

/**
 * The CANONICAL form of a subject record key — the form persisted in `SubjectRecordID` and used for
 * every lookup and in-request de-duplication. UUID-shaped keys are lower-cased (SQL Server returns
 * upper, PostgreSQL lower, and a PostgreSQL text comparison is case-sensitive, so one spelling must
 * win everywhere); every other key is only trimmed, because a text key IS case-distinct on PostgreSQL.
 */
export function SubjectIdentity(recordID: string): string {
    const trimmed = recordID.trim();
    return IsValidUUID(trimmed) ? NormalizeUUID(trimmed) : trimmed;
}

/**
 * Validates one subject — shared by `EnrollAudience` (request side) and the worker (wire side), so a
 * malformed subject is refused identically wherever it enters. Returns the problem, or `null`.
 */
export function ValidateEnrollmentSubject(subject: WorkflowEnrollmentSubject): string | null {
    const recordID = typeof subject.RecordID === 'string' ? subject.RecordID.trim() : '';
    if (!recordID) return 'SubjectRecordID must be a non-empty string.';
    if (recordID.length > MAX_SUBJECT_RECORD_ID_LENGTH) {
        return `SubjectRecordID '${recordID.slice(0, 40)}…' exceeds ${MAX_SUBJECT_RECORD_ID_LENGTH} characters.`;
    }
    if (subject.ReenrollmentKey !== undefined) {
        const keyProblem = ValidateReenrollmentBaseKey(subject.ReenrollmentKey);
        if (keyProblem) return keyProblem;
    }
    if (subject.EnrollmentEventID !== undefined && !IsValidUUID(subject.EnrollmentEventID)) {
        return `EnrollmentEventID '${String(subject.EnrollmentEventID).slice(0, 40)}' is not a valid UUID.`;
    }
    if (subject.DeliveryID !== undefined && !IsValidUUID(subject.DeliveryID)) {
        return `DeliveryID '${String(subject.DeliveryID).slice(0, 40)}' is not a valid UUID.`;
    }
    if (subject.EventAt !== undefined && (!subject.EventAt.trim() || !Number.isFinite(Date.parse(subject.EventAt)))) {
        return `EventAt '${String(subject.EventAt).slice(0, 40)}' is not a valid ISO timestamp.`;
    }
    return null;
}

/**
 * Collapses subjects repeated in one request (same record + same base key). First wins, and every
 * surviving subject carries its CANONICAL record key (see {@link SubjectIdentity}).
 */
export function DedupeSubjects(
    subjects: ReadonlyArray<WorkflowEnrollmentSubject>,
    defaultBaseKey: string,
): { Unique: WorkflowEnrollmentSubject[]; DuplicateCount: number } {
    const seen = new Set<string>();
    const unique: WorkflowEnrollmentSubject[] = [];
    for (const subject of subjects) {
        if (!subject.RecordID?.trim()) continue;
        const identity = `${SubjectIdentity(subject.RecordID)}\u0000${subject.ReenrollmentKey ?? defaultBaseKey}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        unique.push({ ...subject, RecordID: SubjectIdentity(subject.RecordID) });
    }
    return { Unique: unique, DuplicateCount: subjects.length - unique.length };
}

/** Splits items into consecutive chunks of at most `size` (size floors at 1). */
export function ChunkItems<T>(items: ReadonlyArray<T>, size: number): T[][] {
    const step = Math.max(1, Math.floor(size));
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += step) {
        chunks.push(items.slice(i, i + step));
    }
    return chunks;
}

const utf8 = new TextEncoder();

/** UTF-8 byte length of a value's JSON serialization — what the WorkQueue measures. */
export function SerializedJSONBytes(value: unknown): number {
    return utf8.encode(JSON.stringify(value)).length;
}

/**
 * Splits items into consecutive chunks bounded by BOTH a count and a serialized byte budget.
 *
 * `headerBytes` is the serialized size of the chunk payload with an EMPTY item array; each item adds
 * its own serialized size plus one byte for the separating comma. An item that cannot fit even alone
 * is returned in `Oversized` (never silently dropped or sent to be rejected by the queue).
 */
export function ChunkItemsByBudget<T>(
    items: ReadonlyArray<T>,
    maxCount: number,
    maxBytes: number,
    headerBytes: number,
): { Chunks: T[][]; Oversized: T[] } {
    const countLimit = Math.max(1, Math.floor(maxCount));
    const chunks: T[][] = [];
    const oversized: T[] = [];
    let current: T[] = [];
    let currentBytes = headerBytes;
    for (const item of items) {
        const itemBytes = SerializedJSONBytes(item) + 1;
        if (headerBytes + itemBytes > maxBytes) {
            oversized.push(item);
            continue;
        }
        if (current.length > 0 && (current.length >= countLimit || currentBytes + itemBytes > maxBytes)) {
            chunks.push(current);
            current = [];
            currentBytes = headerBytes;
        }
        current.push(item);
        currentBytes += itemBytes;
    }
    if (current.length > 0) chunks.push(current);
    return { Chunks: chunks, Oversized: oversized };
}

/**
 * Recognizes a unique-constraint violation from either dialect — the signal that a concurrent chunk
 * (or a concurrent host) inserted the same enrollment first. That is a dedup outcome, not a failure.
 */
export function IsUniqueConstraintViolation(message: string | null | undefined): boolean {
    if (!message) return false;
    const m = message.toLowerCase();
    return (
        m.includes('uq_workflowenrollment_dedup') ||
        m.includes('violation of unique key') ||
        m.includes('cannot insert duplicate key') ||
        m.includes('duplicate key value violates unique constraint') ||
        m.includes('23505')
    );
}

/** Compares two record keys: UUID-aware when both are UUIDs, exact otherwise. */
function recordKeysEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    return IsValidUUID(a) && IsValidUUID(b) ? UUIDsEqual(a, b) : a === b;
}

/**
 * The first goal-exit rule an engagement event satisfies, or `null`. Every field a rule SETS must
 * match; a rule that sets nothing matches nothing (it would otherwise exit every enrollment on any
 * event, which no author means).
 */
export function MatchGoalExitRule(
    rules: ReadonlyArray<WorkflowGoalExitRule> | null | undefined,
    event: GoalExitEngagementEvent,
): WorkflowGoalExitRule | null {
    for (const rule of rules ?? []) {
        if (!rule.EventType && !rule.SourceEntityID && !rule.SourceRecordID) continue;
        if (rule.EventType && rule.EventType !== event.EventType) continue;
        if (rule.SourceEntityID && !UUIDsEqual(rule.SourceEntityID, event.SourceEntityID)) continue;
        if (rule.SourceRecordID && !recordKeysEqual(rule.SourceRecordID, event.SourceRecordID)) continue;
        return rule;
    }
    return null;
}

/** What one dispatcher frame means for the enrollment that owns its graph, or `null` for nothing. */
export type EnrollmentFrameTransition =
    | { Kind: 'Step'; Status: 'Active' | 'Waiting'; TaskID: string; TaskName: string | null }
    | { Kind: 'Resumed' }
    | { Kind: 'Settled'; Status: Extract<WorkflowEnrollmentStatus, 'Completed' | 'Failed' | 'Cancelled'> };

/** Maps a dispatcher frame onto an enrollment transition. Frames about nothing a funnel shows map to `null`. */
export function EnrollmentTransitionForFrame(frame: TaskGraphFrame): EnrollmentFrameTransition | null {
    switch (frame.Kind) {
        case 'TaskStarted':
            return frame.TaskID ? { Kind: 'Step', Status: 'Active', TaskID: frame.TaskID, TaskName: frame.TaskName ?? null } : null;
        case 'TaskWaiting':
        case 'TaskAwaitingHuman':
            return frame.TaskID ? { Kind: 'Step', Status: 'Waiting', TaskID: frame.TaskID, TaskName: frame.TaskName ?? null } : null;
        case 'GraphResumed':
            return { Kind: 'Resumed' };
        case 'GraphSettled':
            return { Kind: 'Settled', Status: SettledEnrollmentStatus(frame.Status) };
        default:
            return null;
    }
}

/** Maps a settled graph's rolled-up `Status` onto the enrollment's terminal status. */
export function SettledEnrollmentStatus(graphStatus: string | null | undefined): 'Completed' | 'Failed' | 'Cancelled' {
    if (graphStatus === 'Complete') return 'Completed';
    if (graphStatus === 'Cancelled') return 'Cancelled';
    return 'Failed';
}
