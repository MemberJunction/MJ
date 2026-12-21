/**
 * @fileoverview Pure, browser-safe TypeScript contracts for MemberJunction's shared
 * ComputerUse control loop (`@memberjunction/computer-use/contracts`).
 *
 * Contains types ONLY — zero runtime imports from Node, Playwright, Electron, Chrome,
 * DOM globals, Angular, or MJ entity packages.
 *
 * @module @memberjunction/computer-use/contracts
 */

/** Explicit ownership lifecycle of a browser adapter passed into ComputerUseEngine. */
export type AdapterOwnershipMode = 'owned' | 'borrowed' | 'pooled';

/** Observation strategy selected from host capabilities and user grant. */
export type ObservationPolicyMode = 'structured_only' | 'structured_first' | 'vision_allowed';

/** Target identity bound inside the owning host for an observation stamp. */
export type BoundTarget =
    | { readonly Kind: 'widget'; readonly SurfaceID: string; readonly ComponentID: string }
    | { readonly Kind: 'browser'; readonly PageID: string; readonly FrameID: string; readonly DocumentID: string }
    | { readonly Kind: 'desktop'; readonly DisplayID: string; readonly LayoutEpoch: number; readonly WindowID: string };

/** Monotonic, host-issued stamp tying one observation to one binding, generation, and expiry. */
export interface ObservationStamp {
    readonly ObservationID: string;
    readonly GoalID: string;
    readonly BindingID: string;
    readonly Generation: number;
    readonly Target: BoundTarget;
    readonly ObservedAtTick: number;
    readonly ExpiresAtTick: number;
}

/** Sanitized, observation-scoped interactive handle exposed to the planner. */
export interface ObservationHandle {
    readonly HandleID: string;
    readonly ObservationID: string;
    readonly Role: string;
    readonly Label: string;
    readonly ScopeLabel?: string;
    readonly Disabled?: boolean;
    readonly Checked?: boolean;
    readonly Selected?: boolean;
    readonly ValueSummary?: string;
}

/** Base observation surface consumed by GuardedStepExecutor. */
export interface GuardedObservation {
    readonly Stamp: ObservationStamp;
    readonly Handles?: readonly ObservationHandle[];
    readonly HasPixelFrame?: boolean;
    readonly StateVersion?: number;
    readonly ValidationErrors?: readonly string[];
    readonly ReceiptIDs?: readonly string[];
}

/** Single action proposal bound to a specific observation and requirement set. */
export interface ProposedEffect<TAction> {
    readonly EffectID: string;
    readonly AttemptID: string;
    readonly ObservationID: string;
    readonly TargetHandle: string;
    readonly Action: TAction;
    readonly RequirementIDs: readonly string[];
    readonly Mutating?: boolean;
    readonly ApprovalID?: string;
}

/** Closed set of refusal reasons returned when an owner proves no input was issued. */
export type DispatchRefusalReason =
    | 'stale'
    | 'blocked'
    | 'cancelled'
    | 'approval_required'
    | 'policy_denied'
    | 'target_mismatch'
    | 'duplicate_effect'
    | 'unresolved_effect'
    | 'invalid_input'
    | 'audit_failed';

/** Dispatch receipt returned by the target owner at the final execution boundary. */
export type DispatchReceipt =
    | { readonly Kind: 'refused'; readonly Reason: DispatchRefusalReason; readonly Detail?: string }
    | { readonly Kind: 'issued'; readonly EffectID: string; readonly ReceiptID?: string }
    | { readonly Kind: 'uncertain'; readonly EffectID: string; readonly Reason?: string };

/** Durable/in-memory lifecycle state of a logical effect across reconciliation and resume. */
export type EffectState =
    | 'prepared'
    | 'issuing'
    | 'refused'
    | 'uncertain'
    | 'confirmed'
    | 'needs_user';

/** Minimal recovery record for a reserved logical effect (contains zero secrets or frames). */
export interface EffectRecord {
    readonly EffectID: string;
    readonly AttemptID: string;
    readonly BindingID: string;
    readonly OperationFingerprint: string;
    readonly State: EffectState;
    readonly Generation: number;
    readonly UpdatedAtTick: number;
    readonly ExpiresAtTick: number;
    readonly ReceiptID?: string;
    readonly EvidenceIDs?: readonly string[];
}

/** Result of attempting to atomically reserve a logical effect prior to dispatch. */
export interface EffectReservationResult {
    readonly Reserved: boolean;
    readonly Existing?: EffectRecord;
    readonly Conflict?: boolean;
}

/** Store tracking logical effects for single-effect admission and reconciliation. */
export interface IEffectStore {
    Get(effectId: string): Promise<EffectRecord | null>;
    Reserve(record: EffectRecord): Promise<EffectReservationResult>;
    Transition(
        effectId: string,
        expectedGeneration: number,
        nextState: EffectState,
        patch?: Partial<Pick<EffectRecord, 'ReceiptID' | 'EvidenceIDs' | 'UpdatedAtTick'>>
    ): Promise<boolean>;
    HasUnresolvedMutatingEffect(bindingId: string): Promise<EffectRecord | null>;
}

/** Host-owned controller invoked by GuardedStepExecutor. */
export interface IActionController<TAction, TObservation extends GuardedObservation> {
    Observe(signal: AbortSignal): Promise<TObservation>;
    Execute(request: ProposedEffect<TAction>, signal: AbortSignal): Promise<DispatchReceipt>;
    VerifyBinding?(stamp: ObservationStamp): Promise<{ readonly Valid: boolean; readonly Reason?: DispatchRefusalReason }>;
}

/** Evidence source classification. */
export type EvidenceKind = 'record' | 'receipt' | 'widget' | 'dom' | 'ax' | 'visual';

/** Single verifiable evidence assertion tied to a requirement and observation. */
export interface EvidenceItem {
    readonly EvidenceID: string;
    readonly RequirementID: string;
    readonly ObservationID: string;
    readonly Kind: EvidenceKind;
    readonly Passed: boolean;
    readonly SourceCode?: string;
}

/** Goal requirement admitted at the start of a goal and preserved across replans. */
export interface GoalRequirement {
    readonly RequirementID: string;
    readonly Kind: 'read' | 'ensure_state' | 'submit_once' | 'visual_check';
    readonly Description?: string;
}

/** Verified completion outcome discriminator. */
export type CompletionOutcome = 'changed' | 'already_satisfied' | 'read';

/** Non-verified terminal/interim statuses that always carry Success: false. */
export type FailureTerminalStatus =
    | 'unverified_no_change'
    | 'needs_user'
    | 'ambiguous'
    | 'blocked'
    | 'stopped'
    | 'limit'
    | 'failed';

/** Actionable next step returned on non-verified outcomes. */
export type FailureNextStep = 'observe' | 'ask_user' | 'stop';

/** Aggregate effect state reported in CompletionEvidence. */
export type AggregateEffectState = 'none' | 'confirmed' | 'unresolved';

/** Strict discriminated completion contract shared across realtime, chat, and async callers. */
export type CompletionEvidence = {
    readonly GoalID: string;
    readonly EvidenceIDs: readonly string[];
    readonly EffectState: AggregateEffectState;
    readonly Summary: string;
} & (
    | {
          readonly Status: 'verified_done';
          readonly Success: true;
          readonly EffectState: 'none' | 'confirmed';
          readonly Outcome: CompletionOutcome;
      }
    | {
          readonly Status: FailureTerminalStatus;
          readonly Success: false;
          readonly NextStep: FailureNextStep;
      }
);

/** Closed event kind union for sanitized traj.jsonl diagnostic sinks. */
export type TrajectoryEventKind =
    | 'observe'
    | 'plan'
    | 'approval'
    | 'preflight'
    | 'dispatch'
    | 'reconcile'
    | 'assess'
    | 'end';

/** Strict closed schema for sanitized diagnostic trajectory events (zero PII, text, URLs, or frames). */
export interface TrajectoryEvent {
    readonly SchemaVersion: 1;
    readonly RunID: string;
    readonly Seq: number;
    readonly Kind: TrajectoryEventKind;
    readonly EffectID?: string;
    readonly ObservationID?: string;
    readonly TargetKind?: BoundTarget['Kind'];
    readonly Reason?: string;
    readonly Status?: string;
    readonly DurationMs?: number;
    readonly Generation?: number;
}

/** Safe, versioned public projection attached to tool/Action/CDP results. */
export interface SafeComputerUseProjection {
    readonly SchemaVersion: 1;
    readonly Completion: CompletionEvidence;
    readonly StepsExecuted: number;
    readonly ObservationMode: ObservationPolicyMode;
    readonly PixelFramesCaptured: number;
}

/** Instrumentation hooks allowing the Core Reuse Gate to verify live executor call paths. */
export interface GuardedStepObserver {
    OnAdmission?(info: {
        readonly EffectID: string;
        readonly ObservationID: string;
        readonly Allowed: boolean;
        readonly Reason?: DispatchRefusalReason;
    }): void;
    OnReceipt?(info: { readonly EffectID: string; readonly Receipt: DispatchReceipt }): void;
    OnReconcile?(info: {
        readonly EffectID: string;
        readonly ObservationID?: string;
        readonly Confirmed: boolean;
    }): void;
    OnAssess?(info: { readonly Completion: CompletionEvidence }): void;
    OnEvent?(event: TrajectoryEvent): void;
}
