/**
 * @fileoverview Goal exits: an `MJ: Engagement Events` row that satisfies one of a live enrollment's
 * `Configuration.GoalExitRules` ends that enrollment as `'Exited Goal'` and cancels whatever its
 * root graph still had pending or waiting (a nurture email three days out, a Wait step, an open
 * External signal) — the contact converted, so the journey stops talking to them.
 *
 * **Order matters, and the intent is durable.** Under the enrollment lock, against a fresh read, the
 * enrollment is settled as `'Exited Goal'` BEFORE the graph is cancelled, and — when it has a graph —
 * its `ExitReason` carries {@link GOAL_EXIT_CANCEL_PENDING_MARKER} in the same write. The marker is
 * removed only once the cancel is CONFIRMED. A failed cancel therefore never leaves the journey
 * running silently: the next engagement event for the subject retries every marked enrollment, the
 * link path cancels a graph linked to an already-exited enrollment, and progress sync cancels an
 * exited enrollment's graph the moment it reports more work.
 *
 * Progress sync only ever writes live enrollments (re-checked under the same lock), so the
 * `GraphSettled: Cancelled` frame the cancel produces never overwrites the goal exit.
 *
 * **Tracking consent fails closed.** Machine (bot) events never exit anyone. When an event carries a
 * visitor, the visitor's consent must be AUTHORITATIVELY readable and must permit tracking: a failed
 * lookup, a missing or malformed visitor, a visitor row whose `TrackingConsentState` / `IsErased` is
 * absent or not a known value (unreadable to this principal, or corrupt), an erased visitor,
 * `TrackingConsentState = 'Denied'`, Global Privacy Control, or `ConsentCategories.analytics = false`
 * all refuse the decision. Only an EXPLICIT `'Granted'` or `'Unknown'` passes (`'Unknown'` consent is
 * not denial — the project's explicit policy for unprompted visitors).
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import {
    MJEnvironmentEntityExtended,
    type MJVisitorEntity,
    type MJVisitorEntity_IVisitorConfiguration,
    type MJWorkflowEnrollmentEntity,
} from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { ResolveServiceUser } from './queue-dispatch';
import { TaskGraphService } from './TaskGraphService';
import { EnrollmentRowLockResource, RunUnderEnrollmentLock } from './workflow-enrollment-lock';
import { IsLiveEnrollmentStatus, MatchGoalExitRule } from './workflow-enrollment-policy';
import { LoadEnrollmentsForSubject, ReloadEnrollment, SaveEnrollment } from './workflow-enrollment-store';
import {
    GOAL_EXIT_CANCEL_PENDING_MARKER,
    type GoalExitEngagementEvent,
    type GoalExitResult,
    type WorkflowEnrollmentGraphCanceller,
    type WorkflowEnrollmentStatus,
    type WorkflowGoalExitRule,
} from './workflow-enrollment-types';

/** `ExitReason` column width (NVARCHAR(500)). */
const MAX_EXIT_REASON_LENGTH = 500;

/** Statuses meaning "the enrollment left the journey early" — its graph must not keep running. */
export const EXITED_ENROLLMENT_STATUSES: ReadonlyArray<WorkflowEnrollmentStatus> = ['Exited Goal', 'Exited Suppressed'];

/** Whether an enrollment left its journey early (so its graph must be cancelled). */
export function IsExitedEnrollmentStatus(status: WorkflowEnrollmentStatus): boolean {
    return EXITED_ENROLLMENT_STATUSES.includes(status);
}

/** Whether an `ExitReason` records an outstanding graph cancellation. */
export function HasPendingCancelMarker(exitReason: string | null | undefined): boolean {
    return !!exitReason && exitReason.endsWith(GOAL_EXIT_CANCEL_PENDING_MARKER);
}

/** `ExitReason` with the pending-cancellation marker appended (the base is trimmed to fit the column). */
export function WithPendingCancelMarker(exitReason: string | null | undefined): string {
    const base = WithoutPendingCancelMarker(exitReason) ?? '';
    return `${base.slice(0, MAX_EXIT_REASON_LENGTH - GOAL_EXIT_CANCEL_PENDING_MARKER.length)}${GOAL_EXIT_CANCEL_PENDING_MARKER}`;
}

/** `ExitReason` with the pending-cancellation marker removed. */
export function WithoutPendingCancelMarker(exitReason: string | null | undefined): string | null {
    if (!exitReason) return exitReason ?? null;
    return HasPendingCancelMarker(exitReason) ? exitReason.slice(0, -GOAL_EXIT_CANCEL_PENDING_MARKER.length) : exitReason;
}

/** Default canceller: the same `TaskGraphService.Cancel` an operator's cancel uses. */
export class TaskGraphServiceEnrollmentCanceller implements WorkflowEnrollmentGraphCanceller {
    public async CancelEnrollmentGraph(
        rootTaskID: string,
        provider: IMetadataProvider,
        contextUser: UserInfo,
    ): Promise<{ Success: boolean; ErrorMessage?: string }> {
        const result = await new TaskGraphService().Cancel(rootTaskID, {
            EnvironmentID: MJEnvironmentEntityExtended.DefaultEnvironmentID,
            ContextUser: contextUser,
            Provider: provider,
        });
        return { Success: result.Success, ErrorMessage: result.ErrorMessage };
    }
}

/** Runs the canceller, turning a throw into a failed outcome. */
async function tryCancel(
    canceller: WorkflowEnrollmentGraphCanceller,
    rootTaskID: string,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{ Success: boolean; ErrorMessage?: string }> {
    try {
        const cancelled = await canceller.CancelEnrollmentGraph(rootTaskID, provider, user);
        return cancelled.Success ? { Success: true } : { Success: false, ErrorMessage: cancelled.ErrorMessage ?? 'Graph cancel failed.' };
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        LogError(`[WorkflowEnrollmentGoalExit] Cancel of graph ${rootTaskID} failed: ${message}`);
        return { Success: false, ErrorMessage: message };
    }
}

/**
 * Cancels the graph of an enrollment that already left its journey, for a caller that ALREADY HOLDS
 * the enrollment lock and has a fresh copy of the row. Records the intent (marker) first, cancels,
 * then clears the marker on confirmation — each step durably saved.
 */
export async function CancelExitedEnrollmentGraphHeld(
    enrollment: MJWorkflowEnrollmentEntity,
    canceller: WorkflowEnrollmentGraphCanceller,
    provider: IMetadataProvider,
    serviceUser: UserInfo,
): Promise<{ Cancelled: boolean; ErrorMessage?: string }> {
    if (!enrollment.RootTaskID) return { Cancelled: true };
    if (!HasPendingCancelMarker(enrollment.ExitReason)) {
        enrollment.ExitReason = WithPendingCancelMarker(enrollment.ExitReason);
        const marked = await SaveEnrollment(enrollment);
        if (!marked.Success) LogError(`[WorkflowEnrollmentGoalExit] Could not record cancel intent on ${enrollment.ID}: ${marked.ErrorMessage}`);
    }
    const cancelled = await tryCancel(canceller, enrollment.RootTaskID, provider, serviceUser);
    if (!cancelled.Success) return { Cancelled: false, ErrorMessage: cancelled.ErrorMessage };
    enrollment.ExitReason = WithoutPendingCancelMarker(enrollment.ExitReason);
    const cleared = await SaveEnrollment(enrollment);
    if (!cleared.Success) LogError(`[WorkflowEnrollmentGoalExit] Graph cancelled but marker not cleared on ${enrollment.ID}: ${cleared.ErrorMessage}`);
    return { Cancelled: true };
}

/** Verdict on whether an event may be used to make a decision about the person behind it. */
export type TrackingConsentVerdict = 'Allowed' | 'Denied' | 'Unverified';

type VisitorConsentRow = Pick<MJVisitorEntity, 'ID' | 'TrackingConsentState' | 'IsErased' | 'Configuration'>;

/**
 * The ONLY consent states that permit tracking. Anything else — `'Denied'`, a missing field, `null`,
 * or an unrecognized value — refuses (see {@link EvaluateTrackingConsent}).
 */
const TRACKING_PERMITTED_CONSENT_STATES: ReadonlyArray<VisitorConsentRow['TrackingConsentState']> = ['Granted', 'Unknown'];

/**
 * Evaluates tracking consent for an engagement event — FAIL CLOSED (see the module doc). An event
 * with no visitor at all is principal-attributed server-side traffic with no consent record to
 * consult, and is allowed. Exported for tests.
 */
export async function EvaluateTrackingConsent(
    event: Pick<GoalExitEngagementEvent, 'VisitorID'>,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<TrackingConsentVerdict> {
    if (event.VisitorID === null || event.VisitorID === undefined || event.VisitorID === '') return 'Allowed';
    if (!IsValidUUID(event.VisitorID)) return 'Unverified';
    const lookup = await RunView.FromMetadataProvider(provider).RunView<VisitorConsentRow>(
        {
            EntityName: 'MJ: Visitors',
            ExtraFilter: `ID='${event.VisitorID}'`,
            Fields: ['ID', 'TrackingConsentState', 'IsErased', 'Configuration'],
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    if (!lookup.Success) return 'Unverified';
    const visitor = lookup.Results?.[0];
    if (!visitor || !UUIDsEqual(visitor.ID, event.VisitorID)) return 'Unverified';
    if (visitor.IsErased === true) return 'Denied';
    if (visitor.TrackingConsentState === 'Denied') return 'Denied';
    // Fail closed on an ABSENT or unknown consent state / erasure flag: a row whose consent fields
    // did not come back (field-level security, a narrowed projection, corrupt data) proves nothing.
    if (visitor.IsErased !== false) return 'Unverified';
    if (!TRACKING_PERMITTED_CONSENT_STATES.includes(visitor.TrackingConsentState)) return 'Unverified';
    const config = parseVisitorConfiguration(visitor.Configuration);
    if (config === 'Malformed') return 'Unverified';
    if (config?.GlobalPrivacyControl === true) return 'Denied';
    if (config?.ConsentCategories?.['analytics'] === false) return 'Denied';
    return 'Allowed';
}

function parseVisitorConfiguration(raw: string | null | undefined): MJVisitorEntity_IVisitorConfiguration | null | 'Malformed' {
    if (!raw?.trim()) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'Malformed';
        return parsed as MJVisitorEntity_IVisitorConfiguration;
    } catch {
        return 'Malformed';
    }
}

/** Evaluates engagement events against live enrollments' goal-exit rules. */
export class WorkflowEnrollmentGoalExitHook {
    public constructor(private readonly resolveCanceller: () => WorkflowEnrollmentGraphCanceller) {}

    /** Applies goal exits for one engagement event. Never throws for a per-enrollment failure. */
    public async HandleEngagementEvent(event: GoalExitEngagementEvent, provider: IMetadataProvider, contextUser: UserInfo): Promise<GoalExitResult> {
        const result: GoalExitResult = { ExitedEnrollmentIDs: [], CancelledRootTaskIDs: [], PendingCancelEnrollmentIDs: [], Failures: [] };
        if (!event.PrincipalEntityID || !event.PrincipalRecordID) return { ...result, SkippedReason: 'NoPrincipal' };
        if (event.IsMachineEvent) return { ...result, SkippedReason: 'MachineEvent' };

        const serviceUser = ResolveServiceUser(contextUser);
        const candidates = await LoadEnrollmentsForSubject(
            provider, serviceUser, event.PrincipalEntityID, event.PrincipalRecordID, ['Active', 'Waiting', 'Exited Goal'],
        );

        // 1. Outstanding cancellations from earlier exits — retried on every event for the subject.
        for (const pending of candidates.filter((e) => e.Status === 'Exited Goal' && HasPendingCancelMarker(e.ExitReason))) {
            await this.confirmCancellation(pending.ID, pending.RootTaskID, provider, serviceUser, result);
        }

        // 2. New exits.
        const matches = candidates
            .filter((e) => IsLiveEnrollmentStatus(e.Status))
            .map((enrollment) => ({ enrollment, rule: MatchGoalExitRule(enrollment.ConfigurationObject?.GoalExitRules, event) }))
            .filter((m): m is { enrollment: MJWorkflowEnrollmentEntity; rule: WorkflowGoalExitRule } => m.rule !== null);
        if (matches.length === 0) return result;
        const consent = await EvaluateTrackingConsent(event, provider, serviceUser);
        if (consent === 'Denied') return { ...result, SkippedReason: 'TrackingDenied' };
        if (consent === 'Unverified') return { ...result, SkippedReason: 'ConsentUnverified' };

        for (const { enrollment, rule } of matches) {
            await this.exitOne(enrollment, rule, event, provider, serviceUser, result);
        }
        return result;
    }

    /** Settles one enrollment as `Exited Goal` (under its lock, against a fresh read), then cancels its graph. */
    private async exitOne(
        enrollment: MJWorkflowEnrollmentEntity,
        rule: WorkflowGoalExitRule,
        event: GoalExitEngagementEvent,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
        result: GoalExitResult,
    ): Promise<void> {
        let exited: { RootTaskID: string | null } | null;
        try {
            exited = await RunUnderEnrollmentLock(provider, serviceUser, EnrollmentRowLockResource(enrollment.ID), async () => {
                const current = await ReloadEnrollment(provider, serviceUser, enrollment.ID);
                if (!current || !IsLiveEnrollmentStatus(current.Status)) return null;
                const reason = (rule.ExitReason?.trim() || `Goal reached: ${event.EventType} (event ${event.ID}).`).slice(0, MAX_EXIT_REASON_LENGTH);
                current.Status = 'Exited Goal';
                current.CompletedAt = new Date();
                // The cancellation intent is written WITH the exit, so it survives a crash or a failed cancel.
                current.ExitReason = current.RootTaskID ? WithPendingCancelMarker(reason) : reason;
                const saved = await SaveEnrollment(current);
                if (!saved.Success) throw new Error(saved.ErrorMessage ?? 'Save failed.');
                return { RootTaskID: current.RootTaskID };
            });
        } catch (e) {
            result.Failures.push({ EnrollmentID: enrollment.ID, ErrorMessage: e instanceof Error ? e.message : String(e) });
            return;
        }
        if (!exited) return; // settled by someone else in the meantime — nothing to do
        result.ExitedEnrollmentIDs.push(enrollment.ID);
        // No RootTaskID yet: the enrollment is mid-start. Its link re-reads the row under this same
        // lock, sees `Exited Goal`, and cancels the graph it is about to link.
        if (exited.RootTaskID) await this.confirmCancellation(enrollment.ID, exited.RootTaskID, provider, serviceUser, result);
    }

    /** Cancels an exited enrollment's graph and, once confirmed, clears its pending-cancel marker. */
    private async confirmCancellation(
        enrollmentID: string,
        rootTaskID: string | null,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
        result: GoalExitResult,
    ): Promise<void> {
        if (!rootTaskID) return;
        const cancelled = await tryCancel(this.resolveCanceller(), rootTaskID, provider, serviceUser);
        if (!cancelled.Success) {
            result.PendingCancelEnrollmentIDs.push(enrollmentID);
            result.Failures.push({ EnrollmentID: enrollmentID, ErrorMessage: cancelled.ErrorMessage ?? 'Graph cancel failed.' });
            return;
        }
        result.CancelledRootTaskIDs.push(rootTaskID);
        try {
            await RunUnderEnrollmentLock(provider, serviceUser, EnrollmentRowLockResource(enrollmentID), async () => {
                const current = await ReloadEnrollment(provider, serviceUser, enrollmentID);
                if (!current || !HasPendingCancelMarker(current.ExitReason)) return;
                current.ExitReason = WithoutPendingCancelMarker(current.ExitReason);
                const saved = await SaveEnrollment(current);
                if (!saved.Success) throw new Error(saved.ErrorMessage ?? 'Save failed.');
            });
        } catch (e) {
            // The graph IS cancelled; the marker only makes the next event retry an idempotent cancel.
            LogError(`[WorkflowEnrollmentGoalExit] Cancel confirmed but marker not cleared on ${enrollmentID}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
}
