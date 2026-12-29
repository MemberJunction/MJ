/**
 * @fileoverview Single shared NOCA-inspired guarded step executor exported from
 * `@memberjunction/computer-use/controls` and reused by `ComputerUseEngine`, browser
 * extension channels, shared-tab hosts, and desktop main-process coordinators.
 *
 * @module @memberjunction/computer-use/controls
 */

import type {
    CompletionEvidence,
    DispatchReceipt,
    DispatchRefusalReason,
    EvidenceItem,
    GoalRequirement,
    GuardedObservation,
    GuardedStepObserver,
    IActionController,
    IEffectStore,
    ObservationStamp,
    ProposedEffect,
    TrajectoryEvent,
    TrajectoryEventKind,
} from '../contracts/index.js';
import { EvaluateCompletionEvidence } from './EvidenceEvaluator.js';
import { ProjectSafeTrajectoryEvent } from './SafeEventProjector.js';

/** Default effect reservation TTL in ticks/milliseconds when caller does not supply one. */
export const DEFAULT_EFFECT_RESERVATION_TTL_MS = 300_000; // 5-minute effect reservation retention window

/** Configuration constructing {@link GuardedStepExecutor}. */
export interface GuardedStepExecutorOptions<TAction, TObservation extends GuardedObservation> {
    readonly RunID: string;
    readonly GoalID: string;
    readonly BindingID: string;
    readonly Controller: IActionController<TAction, TObservation>;
    readonly EffectStore: IEffectStore;
    readonly Clock: () => number;
    readonly GetActiveGeneration: () => number;
    readonly Requirements: readonly GoalRequirement[];
    readonly EffectReservationTtlMs?: number;
    readonly ComputeOperationFingerprint?: (proposal: ProposedEffect<TAction>) => string;
    readonly VerifyApproval?: (
        proposal: ProposedEffect<TAction>,
        observation: TObservation
    ) => Promise<{ readonly Allowed: boolean; readonly Reason?: DispatchRefusalReason }>;
    readonly RecordRequiredAudit?: (
        proposal: ProposedEffect<TAction>,
        observation: TObservation
    ) => Promise<boolean>;
    readonly EvaluateEvidence?: (
        observation: TObservation,
        proposal: ProposedEffect<TAction>
    ) => Promise<readonly EvidenceItem[]>;
    readonly ReconcileUncertainEffect?: (
        observation: TObservation,
        proposal: ProposedEffect<TAction>
    ) => Promise<readonly EvidenceItem[]>;
    readonly Observer?: GuardedStepObserver;
}

/** Result of executing one guarded step through {@link GuardedStepExecutor.ExecuteStep}. */
export interface GuardedStepResult<TObservation extends GuardedObservation> {
    readonly Receipt: DispatchReceipt;
    readonly SuccessorObservation?: TObservation;
    readonly Completion: CompletionEvidence;
    readonly MutatingActionIssued: boolean;
}

/** Shared, browser-safe single-step guarded control executor. */
export class GuardedStepExecutor<TAction, TObservation extends GuardedObservation> {
    private readonly options: GuardedStepExecutorOptions<TAction, TObservation>;
    private seq = 0;
    private reserveChain: Promise<void> = Promise.resolve();

    public constructor(options: GuardedStepExecutorOptions<TAction, TObservation>) {
        this.options = options;
    }

    /** Executes one observation-bound proposal through preflight, single-effect admission, dispatch, and verification. */
    public async ExecuteStep(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        signal: AbortSignal
    ): Promise<GuardedStepResult<TObservation>> {
        const startTick = this.options.Clock();
        const refusal = await this.runPreflightChecks(observation, proposal, signal);
        if (refusal) {
            return this.buildRefusalResult(proposal, observation, refusal, startTick);
        }

        const isMutating = proposal.Mutating !== false;
        const generation = observation.Stamp.Generation;
        const existingResult = await this.reserveEffectIfMutating(observation, proposal, isMutating, generation, startTick, signal);
        if (existingResult) {
            return existingResult;
        }

        const gateFailure = this.checkLiveGate(observation, signal);
        if (gateFailure) {
            if (isMutating) {
                await this.options.EffectStore.Transition(proposal.EffectID, generation, 'refused');
            }
            return this.buildRefusalResult(proposal, observation, gateFailure, startTick);
        }

        const receipt = await this.dispatchOnController(proposal, isMutating, signal);
        this.safeNotify(() => this.options.Observer?.OnReceipt?.({ EffectID: proposal.EffectID, Receipt: receipt }));
        this.emitEvent('dispatch', observation.Stamp, proposal.EffectID, receipt.Kind, startTick);

        if (receipt.Kind === 'refused') {
            if (isMutating) {
                await this.options.EffectStore.Transition(proposal.EffectID, generation, 'refused');
            }
            return this.buildRefusalResult(proposal, observation, receipt.Reason, startTick, true);
        }

        if (receipt.Kind === 'uncertain') {
            return this.handleUncertainReceipt(observation, proposal, isMutating, generation, signal, startTick, receipt);
        }

        return this.handleIssuedReceipt(observation, proposal, isMutating, generation, signal, startTick, receipt);
    }

    private async runPreflightChecks(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        signal: AbortSignal
    ): Promise<DispatchRefusalReason | null> {
        if (signal.aborted) {
            return 'cancelled';
        }
        const stampReason = this.validateStamp(observation.Stamp, proposal);
        if (stampReason) {
            return stampReason;
        }
        if (!this.validateTargetHandle(observation, proposal)) {
            return 'stale';
        }

        const isMutating = proposal.Mutating !== false;
        if (isMutating) {
            const unresolved = await this.options.EffectStore.HasUnresolvedMutatingEffect(this.options.BindingID);
            if (unresolved && unresolved.EffectID !== proposal.EffectID) {
                return 'unresolved_effect';
            }
        }

        const bindingFailure = await this.verifyBindingAndApproval(observation, proposal, signal);
        if (bindingFailure) {
            return bindingFailure;
        }

        return this.verifyRequiredAudit(observation, proposal, isMutating, signal);
    }

    private async verifyBindingAndApproval(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        signal: AbortSignal
    ): Promise<DispatchRefusalReason | null> {
        if (this.options.Controller.VerifyBinding) {
            const bindingCheck = await this.options.Controller.VerifyBinding(observation.Stamp);
            if (!bindingCheck.Valid) {
                return bindingCheck.Reason ?? 'stale';
            }
            const gateFailure = this.checkLiveGate(observation, signal);
            if (gateFailure) {
                return gateFailure;
            }
        }

        if (this.options.VerifyApproval) {
            const approval = await this.options.VerifyApproval(proposal, observation);
            if (!approval.Allowed) {
                return approval.Reason ?? 'approval_required';
            }
            const gateFailure = this.checkLiveGate(observation, signal);
            if (gateFailure) {
                return gateFailure;
            }
        }
        return null;
    }

    private async verifyRequiredAudit(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        isMutating: boolean,
        signal: AbortSignal
    ): Promise<DispatchRefusalReason | null> {
        if (!isMutating || !this.options.RecordRequiredAudit) {
            return null;
        }
        try {
            const recorded = await this.options.RecordRequiredAudit(proposal, observation);
            if (!recorded) {
                return 'audit_failed';
            }
        } catch {
            return 'audit_failed';
        }
        return this.checkLiveGate(observation, signal);
    }

    private checkLiveGate(observation: TObservation, signal: AbortSignal): DispatchRefusalReason | null {
        if (signal.aborted) {
            return 'cancelled';
        }
        if (this.options.GetActiveGeneration() !== observation.Stamp.Generation) {
            return 'stale';
        }
        if (this.options.Clock() >= observation.Stamp.ExpiresAtTick) {
            return 'stale';
        }
        return null;
    }

    private validateStamp(stamp: ObservationStamp, proposal: ProposedEffect<TAction>): DispatchRefusalReason | null {
        const now = this.options.Clock();
        if (
            !Number.isFinite(now) ||
            !Number.isFinite(stamp.ObservedAtTick) ||
            !Number.isFinite(stamp.ExpiresAtTick) ||
            !Number.isInteger(stamp.Generation) ||
            stamp.Generation < 0 ||
            stamp.ExpiresAtTick <= stamp.ObservedAtTick
        ) {
            return 'invalid_input';
        }
        if (stamp.GoalID !== this.options.GoalID || stamp.BindingID !== this.options.BindingID) {
            return 'target_mismatch';
        }
        if (stamp.ObservationID !== proposal.ObservationID) {
            return 'stale';
        }
        if (stamp.Generation !== this.options.GetActiveGeneration()) {
            return 'stale';
        }
        if (now >= stamp.ExpiresAtTick) {
            return 'stale';
        }
        return null;
    }

    private validateTargetHandle(observation: TObservation, proposal: ProposedEffect<TAction>): boolean {
        if (!proposal.TargetHandle || !observation.Handles) {
            return true;
        }
        return observation.Handles.some(
            (h) => h.HandleID === proposal.TargetHandle && h.ObservationID === observation.Stamp.ObservationID
        );
    }

    private withReserveLock<T>(fn: () => Promise<T>): Promise<T> {
        const prev = this.reserveChain;
        let release!: () => void;
        this.reserveChain = new Promise<void>((resolve) => {
            release = resolve;
        });
        return prev.then(fn).finally(release);
    }

    private async reserveEffectIfMutating(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        isMutating: boolean,
        generation: number,
        startTick: number,
        signal: AbortSignal
    ): Promise<GuardedStepResult<TObservation> | null> {
        if (!isMutating) {
            this.notifyAdmission(proposal.EffectID, observation.Stamp.ObservationID, true);
            this.emitEvent('preflight', observation.Stamp, proposal.EffectID, 'admitted', startTick);
            return null;
        }

        return this.withReserveLock(async () => {
            const gateFailure = this.checkLiveGate(observation, signal);
            if (gateFailure) {
                return this.buildRefusalResult(proposal, observation, gateFailure, startTick);
            }

            const unresolved = await this.options.EffectStore.HasUnresolvedMutatingEffect(this.options.BindingID);
            if (unresolved && unresolved.EffectID !== proposal.EffectID) {
                return this.buildRefusalResult(proposal, observation, 'unresolved_effect', startTick);
            }

            const fingerprint = this.options.ComputeOperationFingerprint
                ? this.options.ComputeOperationFingerprint(proposal)
                : `${proposal.EffectID}:${proposal.TargetHandle}`;
            const ttlMs = this.options.EffectReservationTtlMs ?? DEFAULT_EFFECT_RESERVATION_TTL_MS;
            const reservation = await this.options.EffectStore.Reserve({
                EffectID: proposal.EffectID,
                AttemptID: proposal.AttemptID,
                BindingID: this.options.BindingID,
                OperationFingerprint: fingerprint,
                State: 'issuing',
                Generation: generation,
                UpdatedAtTick: startTick,
                ExpiresAtTick: startTick + ttlMs,
            });

            if (reservation.Reserved) {
                this.notifyAdmission(proposal.EffectID, observation.Stamp.ObservationID, true);
                this.emitEvent('preflight', observation.Stamp, proposal.EffectID, 'reserved', startTick);
                return null;
            }

            if (reservation.Conflict) {
                return this.buildRefusalResult(proposal, observation, 'duplicate_effect', startTick);
            }

            if (reservation.Existing?.EffectID === proposal.EffectID && reservation.Existing?.State === 'confirmed') {
                const completion: CompletionEvidence = {
                    GoalID: this.options.GoalID,
                    Status: 'verified_done',
                    Success: true,
                    EffectState: 'confirmed',
                    Outcome: 'changed',
                    EvidenceIDs: reservation.Existing.EvidenceIDs ?? [],
                    Summary: 'Effect was already confirmed in an earlier attempt.',
                };
                this.safeNotify(() => this.options.Observer?.OnAssess?.({ Completion: completion }));
                return {
                    Receipt: { Kind: 'issued', EffectID: proposal.EffectID, ReceiptID: reservation.Existing.ReceiptID },
                    Completion: completion,
                    MutatingActionIssued: false,
                };
            }

            return this.buildRefusalResult(proposal, observation, 'unresolved_effect', startTick);
        });
    }

    private async dispatchOnController(
        proposal: ProposedEffect<TAction>,
        isMutating: boolean,
        signal: AbortSignal
    ): Promise<DispatchReceipt> {
        try {
            return await this.options.Controller.Execute(proposal, signal);
        } catch {
            if (isMutating) {
                return { Kind: 'uncertain', EffectID: proposal.EffectID, Reason: 'dispatch_error' };
            }
            return { Kind: 'refused', Reason: 'blocked', Detail: 'Read operation failed.' };
        }
    }

    private async handleUncertainReceipt(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        isMutating: boolean,
        generation: number,
        signal: AbortSignal,
        startTick: number,
        receipt: Extract<DispatchReceipt, { readonly Kind: 'uncertain' }>
    ): Promise<GuardedStepResult<TObservation>> {
        if (isMutating) {
            await this.options.EffectStore.Transition(proposal.EffectID, generation, 'uncertain');
        }

        const { successor, evidence } = await this.tryObserveAndReconcile(proposal, signal);
        const evalIfReconciled = successor
            ? EvaluateCompletionEvidence({
                  GoalID: this.options.GoalID,
                  CurrentObservationID: successor.Stamp.ObservationID,
                  Requirements: this.options.Requirements,
                  Evidence: evidence,
                  EffectState: 'confirmed',
                  MutatingActionsIssued: isMutating ? 1 : 0,
                  ValidationErrors: successor.ValidationErrors,
              })
            : null;

        if (evalIfReconciled && evalIfReconciled.Status === 'verified_done') {
            if (isMutating) {
                await this.options.EffectStore.Transition(proposal.EffectID, generation, 'confirmed', {
                    EvidenceIDs: evalIfReconciled.EvidenceIDs,
                });
            }
            this.notifyReconcileAndAssess(proposal.EffectID, successor?.Stamp ?? observation.Stamp, true, 'confirmed', startTick, evalIfReconciled);
            return {
                Receipt: receipt,
                SuccessorObservation: successor,
                Completion: evalIfReconciled,
                MutatingActionIssued: isMutating,
            };
        }

        const ambiguous = EvaluateCompletionEvidence({
            GoalID: this.options.GoalID,
            CurrentObservationID: successor?.Stamp.ObservationID ?? observation.Stamp.ObservationID,
            Requirements: this.options.Requirements,
            Evidence: evidence,
            EffectState: 'unresolved',
            MutatingActionsIssued: isMutating ? 1 : 0,
            ValidationErrors: successor?.ValidationErrors,
        });
        this.notifyReconcileAndAssess(
            proposal.EffectID,
            successor?.Stamp ?? observation.Stamp,
            false,
            receipt.Reason ?? 'receipt_missing',
            startTick,
            ambiguous
        );
        return {
            Receipt: receipt,
            ...(successor ? { SuccessorObservation: successor } : {}),
            Completion: ambiguous,
            MutatingActionIssued: isMutating,
        };
    }

    private async tryObserveAndReconcile(
        proposal: ProposedEffect<TAction>,
        signal: AbortSignal
    ): Promise<{ readonly successor?: TObservation; readonly evidence: readonly EvidenceItem[] }> {
        try {
            if (signal.aborted) {
                return { evidence: [] };
            }
            const successor = await this.options.Controller.Observe(signal);
            const reconciler = this.options.ReconcileUncertainEffect ?? this.options.EvaluateEvidence;
            const evidence = reconciler ? await reconciler(successor, proposal) : [];
            return { successor, evidence };
        } catch {
            return { evidence: [] };
        }
    }

    private notifyReconcileAndAssess(
        effectId: string,
        stamp: ObservationStamp,
        confirmed: boolean,
        reason: string,
        startTick: number,
        completion: CompletionEvidence
    ): void {
        this.safeNotify(() =>
            this.options.Observer?.OnReconcile?.({
                EffectID: effectId,
                ObservationID: stamp.ObservationID,
                Confirmed: confirmed,
            })
        );
        this.emitEvent('reconcile', stamp, effectId, reason, startTick);
        this.safeNotify(() => this.options.Observer?.OnAssess?.({ Completion: completion }));
    }

    private async handleIssuedReceipt(
        observation: TObservation,
        proposal: ProposedEffect<TAction>,
        isMutating: boolean,
        generation: number,
        signal: AbortSignal,
        startTick: number,
        receipt: Extract<DispatchReceipt, { readonly Kind: 'issued' }>
    ): Promise<GuardedStepResult<TObservation>> {
        if (signal.aborted) {
            if (isMutating) {
                await this.options.EffectStore.Transition(proposal.EffectID, generation, 'uncertain');
            }
            const stopped: CompletionEvidence = {
                GoalID: this.options.GoalID,
                Status: 'stopped',
                Success: false,
                EffectState: isMutating ? 'unresolved' : 'none',
                EvidenceIDs: [],
                NextStep: 'stop',
                Summary: isMutating
                    ? 'Execution stopped after dispatch; the last change remains unconfirmed.'
                    : 'Execution stopped.',
            };
            this.safeNotify(() => this.options.Observer?.OnAssess?.({ Completion: stopped }));
            return { Receipt: receipt, Completion: stopped, MutatingActionIssued: isMutating };
        }

        let successor: TObservation;
        try {
            successor = await this.options.Controller.Observe(signal);
        } catch {
            if (isMutating) {
                await this.options.EffectStore.Transition(proposal.EffectID, generation, 'uncertain');
            }
            const ambiguous: CompletionEvidence = {
                GoalID: this.options.GoalID,
                Status: 'ambiguous',
                Success: false,
                EffectState: isMutating ? 'unresolved' : 'none',
                EvidenceIDs: [],
                NextStep: 'ask_user',
                Summary: 'Post-action observation failed; outcome could not be confirmed.',
            };
            this.safeNotify(() => this.options.Observer?.OnAssess?.({ Completion: ambiguous }));
            return { Receipt: receipt, Completion: ambiguous, MutatingActionIssued: isMutating };
        }

        const evidence = this.options.EvaluateEvidence
            ? await this.options.EvaluateEvidence(successor, proposal)
            : [];
        const completion = EvaluateCompletionEvidence({
            GoalID: this.options.GoalID,
            CurrentObservationID: successor.Stamp.ObservationID,
            Requirements: this.options.Requirements,
            Evidence: evidence,
            EffectState: isMutating ? 'confirmed' : 'none',
            MutatingActionsIssued: isMutating ? 1 : 0,
            ValidationErrors: successor.ValidationErrors,
        });

        if (isMutating) {
            const nextState = completion.Status === 'verified_done' ? 'confirmed' : 'uncertain';
            await this.options.EffectStore.Transition(proposal.EffectID, generation, nextState, {
                ReceiptID: receipt.ReceiptID,
                EvidenceIDs: completion.EvidenceIDs,
            });
        }

        this.emitEvent('assess', successor.Stamp, proposal.EffectID, completion.Status, startTick);
        this.safeNotify(() => this.options.Observer?.OnAssess?.({ Completion: completion }));
        return {
            Receipt: receipt,
            SuccessorObservation: successor,
            Completion: completion,
            MutatingActionIssued: isMutating,
        };
    }

    private buildRefusalResult(
        proposal: ProposedEffect<TAction>,
        observation: TObservation,
        reason: DispatchRefusalReason,
        startTick: number,
        alreadyNotifiedReceipt: boolean = false
    ): GuardedStepResult<TObservation> {
        const receipt: DispatchReceipt = { Kind: 'refused', Reason: reason };
        if (!alreadyNotifiedReceipt) {
            this.notifyAdmission(proposal.EffectID, observation.Stamp.ObservationID, false, reason);
        }
        this.emitEvent('preflight', observation.Stamp, proposal.EffectID, reason, startTick);

        const completion: CompletionEvidence = {
            GoalID: this.options.GoalID,
            Status: mapRefusalToStatus(reason),
            Success: false,
            EffectState: reason === 'unresolved_effect' ? 'unresolved' : 'none',
            EvidenceIDs: [],
            NextStep: mapRefusalToNextStep(reason),
            Summary: mapRefusalToSummary(reason),
        };
        this.safeNotify(() => this.options.Observer?.OnAssess?.({ Completion: completion }));
        return { Receipt: receipt, Completion: completion, MutatingActionIssued: false };
    }

    private notifyAdmission(
        effectId: string,
        observationId: string,
        allowed: boolean,
        reason?: DispatchRefusalReason
    ): void {
        this.safeNotify(() =>
            this.options.Observer?.OnAdmission?.({
                EffectID: effectId,
                ObservationID: observationId,
                Allowed: allowed,
                ...(reason ? { Reason: reason } : {}),
            })
        );
    }

    private emitEvent(
        kind: TrajectoryEventKind,
        stamp: ObservationStamp,
        effectId: string | undefined,
        reason: string | undefined,
        startTick: number
    ): void {
        this.seq += 1;
        const duration = Math.max(0, this.options.Clock() - startTick);
        const event: TrajectoryEvent = ProjectSafeTrajectoryEvent({
            SchemaVersion: 1,
            RunID: this.options.RunID,
            Seq: this.seq,
            Kind: kind,
            ...(effectId ? { EffectID: effectId } : {}),
            ObservationID: stamp.ObservationID,
            TargetKind: stamp.Target.Kind,
            ...(reason ? { Reason: reason } : {}),
            DurationMs: duration,
            Generation: stamp.Generation,
        });
        this.safeNotify(() => this.options.Observer?.OnEvent?.(event));
    }

    private safeNotify(fn: () => void): void {
        try {
            fn();
        } catch {
            // Optional diagnostic/observer sink failures MUST NEVER repeat or fail an effect.
        }
    }
}

function mapRefusalToStatus(
    reason: DispatchRefusalReason
): 'stopped' | 'needs_user' | 'ambiguous' | 'blocked' | 'unverified_no_change' {
    switch (reason) {
        case 'cancelled':
            return 'stopped';
        case 'approval_required':
            return 'needs_user';
        case 'unresolved_effect':
            return 'ambiguous';
        case 'stale':
            return 'unverified_no_change';
        default:
            return 'blocked';
    }
}

function mapRefusalToNextStep(reason: DispatchRefusalReason): 'observe' | 'ask_user' | 'stop' {
    switch (reason) {
        case 'stale':
            return 'observe';
        case 'approval_required':
        case 'unresolved_effect':
            return 'ask_user';
        default:
            return 'stop';
    }
}

function mapRefusalToSummary(reason: DispatchRefusalReason): string {
    switch (reason) {
        case 'stale':
            return 'Observation expired or drifted; fresh observation required before acting.';
        case 'cancelled':
            return 'Action cancelled before dispatch.';
        case 'approval_required':
            return 'Explicit user approval is required before executing this action.';
        case 'unresolved_effect':
            return 'A previous write is still unconfirmed; refusing to submit again.';
        case 'audit_failed':
            return 'Required audit logging failed; action refused before dispatch.';
        case 'duplicate_effect':
            return 'Conflicting operation under an existing effect identifier.';
        case 'target_mismatch':
            return 'Observation does not match the active target binding.';
        case 'invalid_input':
            return 'Invalid observation or action parameters rejected.';
        default:
            return 'Action blocked by policy before dispatch.';
    }
}
