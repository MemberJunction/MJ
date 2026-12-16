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
 * | `Multiple` | `<base>:run:<BatchID>` | collide inside one batch; a live run blocks the next |
 *
 * @module @memberjunction/task-graph
 */
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { TaskGraphFrame } from './types';
import {
    LIVE_ENROLLMENT_STATUSES,
    MAX_REENROLLMENT_KEY_LENGTH,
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

/** Derives the stored `ReenrollmentKey` for one enrollment from its policy (see the module table). */
export function BuildReenrollmentKey(policy: EffectiveReenrollmentPolicy, baseKey: string, nowMs: number, batchID: string): string {
    switch (policy.Policy) {
        case 'Cooldown':
            return `${baseKey}:cd:${Math.floor(nowMs / policy.CooldownMs)}`;
        case 'Multiple':
            return `${baseKey}:run:${NormalizeUUID(batchID) || batchID}`;
        case 'Once':
        default:
            return baseKey;
    }
}

/** Whether a stored key was derived from `baseKey` (the base itself, or the base plus a policy suffix). */
export function KeyDerivesFromBase(storedKey: string, baseKey: string): boolean {
    return storedKey === baseKey || storedKey.startsWith(`${baseKey}:`);
}

/** Whether an enrollment status is still live. */
export function IsLiveEnrollmentStatus(status: WorkflowEnrollmentStatus): boolean {
    return LIVE_ENROLLMENT_STATUSES.includes(status);
}

/**
 * Decides whether a subject may be enrolled now, given its prior rows for the same agent.
 *
 * `priorRows` must already be scoped to (AgentID, SubjectEntityID, SubjectRecordID).
 */
export function EvaluateReenrollment(
    policy: EffectiveReenrollmentPolicy,
    priorRows: ReadonlyArray<PriorEnrollmentRow>,
    baseKey: string,
    nowMs: number,
    batchID: string,
): ReenrollmentDecision {
    const key = BuildReenrollmentKey(policy, baseKey, nowMs, batchID);
    const related = priorRows.filter((r) => KeyDerivesFromBase(r.ReenrollmentKey, baseKey));
    if (related.some((r) => r.ReenrollmentKey === key)) return { Outcome: 'Skip', Reason: 'DuplicateKey' };
    if (policy.Policy === 'Once') return { Outcome: 'Enroll', ReenrollmentKey: key };
    if (related.some((r) => IsLiveEnrollmentStatus(r.Status))) return { Outcome: 'Skip', Reason: 'AlreadyActive' };
    if (policy.Policy === 'Cooldown' && related.some((r) => withinCooldown(r, policy.CooldownMs, nowMs))) {
        return { Outcome: 'Skip', Reason: 'CooldownActive' };
    }
    return { Outcome: 'Enroll', ReenrollmentKey: key };
}

function withinCooldown(row: PriorEnrollmentRow, cooldownMs: number, nowMs: number): boolean {
    const anchor = row.CompletedAt ?? row.EnrolledAt;
    const anchorMs = anchor instanceof Date ? anchor.getTime() : Date.parse(String(anchor));
    return Number.isFinite(anchorMs) && nowMs - anchorMs < cooldownMs;
}

/**
 * Normalizes a subject record key for in-request de-duplication: UUIDs compare case-insensitively
 * (SQL Server returns upper, PostgreSQL lower), every other key compares exactly, because a text
 * key is case-distinct on PostgreSQL.
 */
export function SubjectIdentity(recordID: string): string {
    const trimmed = recordID.trim();
    return IsValidUUID(trimmed) ? NormalizeUUID(trimmed) : trimmed;
}

/** Collapses subjects repeated in one request (same record + same base key). First wins. */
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
        unique.push({ ...subject, RecordID: subject.RecordID.trim() });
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
