/**
 * @fileoverview Shared Core Reuse Gate conformance fixture suite
 * (`@memberjunction/computer-use/controls`).
 *
 * @module @memberjunction/computer-use/controls
 */

import type {
    DispatchReceipt,
    EvidenceItem,
    GuardedObservation,
    IActionController,
    ObservationStamp,
    ProposedEffect,
} from '../contracts/index.js';
import { EvaluateCompletionEvidence } from './EvidenceEvaluator.js';
import { GuardedStepExecutor } from './GuardedStepExecutor.js';
import { InMemoryEffectStore } from './InMemoryEffectStore.js';

/** Result of executing one conformance fixture case. */
export interface ConformanceCaseResult {
    readonly Passed: boolean;
    readonly Detail: string;
}

/** Single reusable Core Reuse Gate conformance fixture. */
export interface ConformanceCase {
    readonly Name: string;
    readonly Run: () => Promise<ConformanceCaseResult>;
}

interface FixtureAction {
    readonly Kind: 'click' | 'read';
}

function makeStamp(now: number, overrides: Partial<ObservationStamp> = {}): ObservationStamp {
    return {
        ObservationID: 'obs-1',
        GoalID: 'goal-1',
        BindingID: 'bind-1',
        Generation: 1,
        Target: { Kind: 'browser', PageID: 'p1', FrameID: 'f1', DocumentID: 'd1' },
        ObservedAtTick: now,
        ExpiresAtTick: now + 5_000,
        ...overrides,
    };
}

function makeObs(now: number, overrides: Partial<ObservationStamp> = {}): GuardedObservation {
    const stamp = makeStamp(now, overrides);
    return {
        Stamp: stamp,
        Handles: [{ HandleID: 'h-save', ObservationID: stamp.ObservationID, Role: 'button', Label: 'Save' }],
    };
}

function makeProposal(overrides: Partial<ProposedEffect<FixtureAction>> = {}): ProposedEffect<FixtureAction> {
    return {
        EffectID: 'eff-1',
        AttemptID: 'att-1',
        ObservationID: 'obs-1',
        TargetHandle: 'h-save',
        Action: { Kind: 'click' },
        RequirementIDs: ['req-1'],
        Mutating: true,
        ...overrides,
    };
}

/** Returns the standard suite of Core Conformance Fixtures covering all NOCA control invariants. */
export function BuildCoreConformanceCases(): readonly ConformanceCase[] {
    return [
        {
            Name: 'stale_expired_observation_refuses_zero_dispatch',
            Run: async () => {
                let dispatches = 0;
                const now = 10_000;
                const obs = makeObs(1_000, { ObservedAtTick: 1_000, ExpiresAtTick: 5_000 });
                const controller: IActionController<FixtureAction, GuardedObservation> = {
                    Observe: async () => makeObs(now, { ObservationID: 'obs-2' }),
                    Execute: async () => {
                        dispatches += 1;
                        return { Kind: 'issued', EffectID: 'eff-1' };
                    },
                };
                const exec = new GuardedStepExecutor({
                    RunID: 'r1',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: controller,
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                });
                const res = await exec.ExecuteStep(obs, makeProposal(), new AbortController().signal);
                const passed = dispatches === 0 && res.Receipt.Kind === 'refused' && res.Receipt.Reason === 'stale';
                return { Passed: passed, Detail: `dispatches=${dispatches}, receipt=${res.Receipt.Kind}` };
            },
        },
        {
            Name: 'generation_mismatch_refuses_zero_dispatch',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r2',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now),
                        Execute: async () => {
                            dispatches += 1;
                            return { Kind: 'issued', EffectID: 'eff-1' };
                        },
                    },
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 2,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                });
                const res = await exec.ExecuteStep(makeObs(now, { Generation: 1 }), makeProposal(), new AbortController().signal);
                const passed = dispatches === 0 && res.Receipt.Kind === 'refused' && res.Receipt.Reason === 'stale';
                return { Passed: passed, Detail: `dispatches=${dispatches}` };
            },
        },
        {
            Name: 'cross_binding_isolation_refuses_target_mismatch',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r3',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now),
                        Execute: async () => {
                            dispatches += 1;
                            return { Kind: 'issued', EffectID: 'eff-1' };
                        },
                    },
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                });
                const res = await exec.ExecuteStep(makeObs(now, { BindingID: 'bind-other' }), makeProposal(), new AbortController().signal);
                const passed = dispatches === 0 && res.Receipt.Kind === 'refused' && res.Receipt.Reason === 'target_mismatch';
                return { Passed: passed, Detail: `dispatches=${dispatches}` };
            },
        },
        {
            Name: 'pre_aborted_signal_refuses_without_dispatch',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const ac = new AbortController();
                ac.abort();
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r4',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now),
                        Execute: async () => {
                            dispatches += 1;
                            return { Kind: 'issued', EffectID: 'eff-1' };
                        },
                    },
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                });
                const res = await exec.ExecuteStep(makeObs(now), makeProposal(), ac.signal);
                const passed = dispatches === 0 && res.Completion.Status === 'stopped';
                return { Passed: passed, Detail: `dispatches=${dispatches}, status=${res.Completion.Status}` };
            },
        },
        {
            Name: 'invalid_nan_timestamps_rejected',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r5',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now),
                        Execute: async () => {
                            dispatches += 1;
                            return { Kind: 'issued', EffectID: 'eff-1' };
                        },
                    },
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                });
                const res = await exec.ExecuteStep(makeObs(now, { ExpiresAtTick: Number.NaN }), makeProposal(), new AbortController().signal);
                const passed = dispatches === 0 && res.Receipt.Kind === 'refused' && res.Receipt.Reason === 'invalid_input';
                return { Passed: passed, Detail: `dispatches=${dispatches}` };
            },
        },
        {
            Name: 'uncertain_dispatch_blocks_duplicate_write_when_unconfirmed',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const store = new InMemoryEffectStore(() => now);
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r6',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now, { ObservationID: 'obs-2' }),
                        Execute: async (): Promise<DispatchReceipt> => {
                            dispatches += 1;
                            return { Kind: 'uncertain', EffectID: 'eff-1', Reason: 'reply_lost' };
                        },
                    },
                    EffectStore: store,
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                    ReconcileUncertainEffect: async () => [],
                });
                const first = await exec.ExecuteStep(makeObs(now), makeProposal(), new AbortController().signal);
                const second = await exec.ExecuteStep(makeObs(now), makeProposal({ EffectID: 'eff-2' }), new AbortController().signal);
                const passed =
                    dispatches === 1 &&
                    first.Completion.Status === 'ambiguous' &&
                    second.Receipt.Kind === 'refused' &&
                    second.Receipt.Reason === 'unresolved_effect';
                return { Passed: passed, Detail: `dispatches=${dispatches}, first=${first.Completion.Status}` };
            },
        },
        {
            Name: 'proven_pre_dispatch_refusal_permits_fresh_retry',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const store = new InMemoryEffectStore(() => now);
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r7',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now, { ObservationID: 'obs-2' }),
                        Execute: async (): Promise<DispatchReceipt> => {
                            dispatches += 1;
                            if (dispatches === 1) {
                                return { Kind: 'refused', Reason: 'stale' };
                            }
                            return { Kind: 'issued', EffectID: 'eff-1', ReceiptID: 'rcpt-ok' };
                        },
                    },
                    EffectStore: store,
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                    EvaluateEvidence: async (obs): Promise<readonly EvidenceItem[]> => [
                        { EvidenceID: 'ev-ok', RequirementID: 'req-1', ObservationID: obs.Stamp.ObservationID, Kind: 'receipt', Passed: true },
                    ],
                });
                const first = await exec.ExecuteStep(makeObs(now), makeProposal(), new AbortController().signal);
                const second = await exec.ExecuteStep(makeObs(now, { ObservationID: 'obs-2' }), makeProposal({ ObservationID: 'obs-2', AttemptID: 'att-2' }), new AbortController().signal);
                const passed = dispatches === 2 && first.Receipt.Kind === 'refused' && second.Completion.Status === 'verified_done';
                return { Passed: passed, Detail: `dispatches=${dispatches}, second=${second.Completion.Status}` };
            },
        },
        {
            Name: 'required_audit_failure_refuses_mutation_before_dispatch',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r8',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now),
                        Execute: async () => {
                            dispatches += 1;
                            return { Kind: 'issued', EffectID: 'eff-1' };
                        },
                    },
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                    RecordRequiredAudit: async () => false,
                });
                const res = await exec.ExecuteStep(makeObs(now), makeProposal(), new AbortController().signal);
                const passed = dispatches === 0 && res.Receipt.Kind === 'refused' && res.Receipt.Reason === 'audit_failed';
                return { Passed: passed, Detail: `dispatches=${dispatches}` };
            },
        },
        {
            Name: 'optional_observer_sink_failure_never_repeats_effect',
            Run: async () => {
                let dispatches = 0;
                const now = 1_000;
                const exec = new GuardedStepExecutor<FixtureAction, GuardedObservation>({
                    RunID: 'r9',
                    GoalID: 'goal-1',
                    BindingID: 'bind-1',
                    Controller: {
                        Observe: async () => makeObs(now, { ObservationID: 'obs-2' }),
                        Execute: async () => {
                            dispatches += 1;
                            return { Kind: 'issued', EffectID: 'eff-1' };
                        },
                    },
                    EffectStore: new InMemoryEffectStore(() => now),
                    Clock: () => now,
                    GetActiveGeneration: () => 1,
                    Requirements: [{ RequirementID: 'req-1', Kind: 'submit_once' }],
                    EvaluateEvidence: async (obs) => [
                        { EvidenceID: 'ev-1', RequirementID: 'req-1', ObservationID: obs.Stamp.ObservationID, Kind: 'dom', Passed: true },
                    ],
                    Observer: {
                        OnEvent: () => {
                            throw new Error('disk full');
                        },
                    },
                });
                const res = await exec.ExecuteStep(makeObs(now), makeProposal(), new AbortController().signal);
                const passed = dispatches === 1 && res.Completion.Status === 'verified_done';
                return { Passed: passed, Detail: `dispatches=${dispatches}, status=${res.Completion.Status}` };
            },
        },
        {
            Name: 'deterministic_failure_vetoes_positive_visual_evidence',
            Run: async () => {
                const res = EvaluateCompletionEvidence({
                    GoalID: 'goal-1',
                    CurrentObservationID: 'obs-2',
                    Requirements: [{ RequirementID: 'req-1', Kind: 'ensure_state' }],
                    Evidence: [
                        { EvidenceID: 'ev-vis', RequirementID: 'req-1', ObservationID: 'obs-2', Kind: 'visual', Passed: true },
                        { EvidenceID: 'ev-dom', RequirementID: 'req-1', ObservationID: 'obs-2', Kind: 'dom', Passed: false },
                    ],
                    EffectState: 'confirmed',
                    MutatingActionsIssued: 1,
                });
                const passed = res.Success === false && res.Status === 'unverified_no_change';
                return { Passed: passed, Detail: `status=${res.Status}` };
            },
        },
    ];
}
