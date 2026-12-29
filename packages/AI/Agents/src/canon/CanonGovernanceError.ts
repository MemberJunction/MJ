/**
 * @fileoverview Typed governance, authorization, separation, and cancellation errors for
 * Canon learning, proposal review, replay verification, and Agent Learning Cycle workflows.
 *
 * Throwing {@link CanonGovernanceError} (a standard `Error` subclass) preserves full backward
 * compatibility with callers inspecting `.message` while allowing workflow orchestrators and
 * actions to branch strictly on {@link Code} and log {@link SafeMessage} without regex matching
 * or leaking candidate titles, note excerpts, blind-sample details, or secret URLs.
 *
 * @module @memberjunction/ai-agents
 */

/** Machine-readable governance refusal / lifecycle code carried by {@link CanonGovernanceError}. */
export type CanonGovernanceErrorCode =
    | 'ACCESS_DENIED'
    | 'PROPOSER_SELF_REPLAY'
    | 'OUT_OF_SCOPE'
    | 'MODEL_SEPARATION_VIOLATION'
    | 'INVALID_PROPOSAL_STATE'
    | 'INVALID_CONFIGURATION'
    | 'PROVIDER_MODEL_BINDING_UNSUPPORTED'
    | 'NOT_FOUND'
    | 'CANCELLED';

/**
 * Typed error raised by compiled Canon learning/governance services on authorization,
 * scope, D33 model-separation, proposal-state, or cooperative `AbortSignal` refusals.
 */
export class CanonGovernanceError extends Error {
    public readonly Code: CanonGovernanceErrorCode;
    /** Guaranteed non-content, privacy-safe operational message suitable for logs and action results. */
    public readonly SafeMessage: string;
    /** Optional USD cost already incurred before the governance refusal fired (Opus R3-L1). */
    public readonly AccruedCostUSD?: number;
    /** True when a paid call prior to cancellation/refusal had indeterminate billing (Astra R5-H11 / Opus R5-L2). */
    public readonly HasUnknownCost?: boolean;

    constructor(
        code: CanonGovernanceErrorCode,
        message: string,
        safeMessage?: string,
        accruedCostUSD?: number,
        hasUnknownCost?: boolean,
    ) {
        super(message);
        this.name = 'CanonGovernanceError';
        this.Code = code;
        this.SafeMessage = safeMessage ?? defaultSafeMessageForCode(code);
        if (typeof accruedCostUSD === 'number' && Number.isFinite(accruedCostUSD) && accruedCostUSD >= 0) {
            this.AccruedCostUSD = accruedCostUSD;
        }
        if (hasUnknownCost === true) {
            this.HasUnknownCost = true;
        }
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function defaultSafeMessageForCode(code: CanonGovernanceErrorCode): string {
    switch (code) {
        case 'ACCESS_DENIED':
            return 'Operation refused: caller lacks required Canon authorization.';
        case 'PROPOSER_SELF_REPLAY':
            return 'Operation refused: proposal author cannot stamp counterfactual replay verification on their own proposal (Decision A64).';
        case 'OUT_OF_SCOPE':
            return 'Operation refused: target proposal is outside the caller authorized graph scope.';
        case 'MODEL_SEPARATION_VIOLATION':
            return 'Operation refused: independent judge/falsifier model must differ from the proposing model (D33).';
        case 'INVALID_PROPOSAL_STATE':
            return 'Operation refused: target proposal is not in an eligible status or review state.';
        case 'INVALID_CONFIGURATION':
            return 'Operation refused: invalid or out-of-range configuration parameter.';
        case 'PROVIDER_MODEL_BINDING_UNSUPPORTED':
            return 'Operation refused: executing provider model/vendor binding cannot be isolated on the current AI engine.';
        case 'NOT_FOUND':
            return 'Target Canon proposal or graph was not found or is not accessible.';
        case 'CANCELLED':
            return 'Canon learning operation was cancelled by AbortSignal.';
    }
}

/** Throws a typed `CANCELLED` {@link CanonGovernanceError} when `signal` has been aborted. */
export function AssertCanonOperationNotAborted(
    signal: AbortSignal | undefined,
    contextLabel: string,
): void {
    if (signal?.aborted) {
        throw new CanonGovernanceError(
            'CANCELLED',
            `${contextLabel}: operation cancelled by AbortSignal.`,
            `${contextLabel} cancelled by AbortSignal.`,
        );
    }
}
