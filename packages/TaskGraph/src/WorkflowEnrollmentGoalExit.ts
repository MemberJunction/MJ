/**
 * @fileoverview Goal exits: an `MJ: Engagement Events` row that satisfies one of a live enrollment's
 * `Configuration.GoalExitRules` ends that enrollment as `'Exited Goal'` and cancels whatever its
 * root graph still had pending or waiting (a nurture email three days out, a Wait step, an open
 * External signal) — the contact converted, so the journey stops talking to them.
 *
 * **Order matters.** The enrollment is settled BEFORE the graph is cancelled. Progress sync only
 * ever loads live enrollments, so the `GraphSettled: Cancelled` frame the cancel produces finds
 * nothing to overwrite and the funnel keeps the goal exit rather than a cancellation.
 *
 * **Tracking consent is honoured.** Machine (bot) events never exit anyone, and an event from a
 * visitor whose `TrackingConsentState` is `'Denied'` is not used to make a decision about them.
 *
 * @module @memberjunction/task-graph
 */
import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import { MJEnvironmentEntityExtended, type MJVisitorEntity, type MJWorkflowEnrollmentEntity } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';
import { ResolveServiceUser } from './queue-dispatch';
import { TaskGraphService } from './TaskGraphService';
import { MatchGoalExitRule } from './workflow-enrollment-policy';
import { LoadLiveEnrollmentsForSubject, SaveEnrollment } from './workflow-enrollment-store';
import type {
    GoalExitEngagementEvent,
    GoalExitResult,
    WorkflowEnrollmentGraphCanceller,
    WorkflowGoalExitRule,
} from './workflow-enrollment-types';

/** `ExitReason` column width (NVARCHAR(500)). */
const MAX_EXIT_REASON_LENGTH = 500;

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

/** Evaluates engagement events against live enrollments' goal-exit rules. */
export class WorkflowEnrollmentGoalExitHook {
    public constructor(private readonly resolveCanceller: () => WorkflowEnrollmentGraphCanceller) {}

    /** Applies goal exits for one engagement event. Never throws for a per-enrollment failure. */
    public async HandleEngagementEvent(event: GoalExitEngagementEvent, provider: IMetadataProvider, contextUser: UserInfo): Promise<GoalExitResult> {
        const result: GoalExitResult = { ExitedEnrollmentIDs: [], CancelledRootTaskIDs: [], Failures: [] };
        if (!event.PrincipalEntityID || !event.PrincipalRecordID) return { ...result, SkippedReason: 'NoPrincipal' };
        if (event.IsMachineEvent) return { ...result, SkippedReason: 'MachineEvent' };

        const serviceUser = ResolveServiceUser(contextUser);
        const live = await LoadLiveEnrollmentsForSubject(provider, serviceUser, event.PrincipalEntityID, event.PrincipalRecordID);
        const matches = live
            .map((enrollment) => ({ enrollment, rule: MatchGoalExitRule(enrollment.ConfigurationObject?.GoalExitRules, event) }))
            .filter((m): m is { enrollment: MJWorkflowEnrollmentEntity; rule: WorkflowGoalExitRule } => m.rule !== null);
        if (matches.length === 0) return result;
        if (!(await this.trackingAllowed(event, provider, serviceUser))) return { ...result, SkippedReason: 'TrackingDenied' };

        for (const { enrollment, rule } of matches) {
            await this.exitOne(enrollment, rule, event, provider, serviceUser, result);
        }
        return result;
    }

    private async exitOne(
        enrollment: MJWorkflowEnrollmentEntity,
        rule: WorkflowGoalExitRule,
        event: GoalExitEngagementEvent,
        provider: IMetadataProvider,
        serviceUser: UserInfo,
        result: GoalExitResult,
    ): Promise<void> {
        enrollment.Status = 'Exited Goal';
        enrollment.CompletedAt = new Date();
        enrollment.ExitReason = (rule.ExitReason?.trim() || `Goal reached: ${event.EventType} (event ${event.ID}).`).slice(0, MAX_EXIT_REASON_LENGTH);
        const saved = await SaveEnrollment(enrollment);
        if (!saved.Success) {
            result.Failures.push({ EnrollmentID: enrollment.ID, ErrorMessage: saved.ErrorMessage ?? 'Save failed.' });
            return;
        }
        result.ExitedEnrollmentIDs.push(enrollment.ID);
        if (!enrollment.RootTaskID) return;
        try {
            const cancel = await this.resolveCanceller().CancelEnrollmentGraph(enrollment.RootTaskID, provider, serviceUser);
            if (cancel.Success) result.CancelledRootTaskIDs.push(enrollment.RootTaskID);
            else result.Failures.push({ EnrollmentID: enrollment.ID, ErrorMessage: cancel.ErrorMessage ?? 'Graph cancel failed.' });
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`[WorkflowEnrollmentGoalExit] Cancel of graph ${enrollment.RootTaskID} failed: ${message}`);
            result.Failures.push({ EnrollmentID: enrollment.ID, ErrorMessage: message });
        }
    }

    /** False only when the event's visitor explicitly denied tracking. Unknown consent is not denial. */
    private async trackingAllowed(event: GoalExitEngagementEvent, provider: IMetadataProvider, user: UserInfo): Promise<boolean> {
        if (!event.VisitorID || !IsValidUUID(event.VisitorID)) return true;
        const visitor = await RunView.FromMetadataProvider(provider).RunView<Pick<MJVisitorEntity, 'ID' | 'TrackingConsentState'>>(
            { EntityName: 'MJ: Visitors', ExtraFilter: `ID='${event.VisitorID}'`, Fields: ['ID', 'TrackingConsentState'], ResultType: 'simple' },
            user,
        );
        return visitor.Results?.[0]?.TrackingConsentState !== 'Denied';
    }
}
