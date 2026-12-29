/**
 * @fileoverview Strict closed-schema projector for sanitized diagnostic events and safe
 * public tool results (`@memberjunction/computer-use/controls`).
 *
 * @module @memberjunction/computer-use/controls
 */

import type {
    BoundTarget,
    CompletionEvidence,
    ObservationPolicyMode,
    SafeComputerUseProjection,
    TrajectoryEvent,
    TrajectoryEventKind,
} from '../contracts/index.js';

/** Maximum character length for a sanitized identifier or reason code in trajectory events. */
export const MAX_SAFE_IDENTIFIER_CHARS = 96; // Compact closed-schema identifier ceiling for traj.jsonl events

/** Maximum character length for a safe user-facing summary line. */
export const MAX_SAFE_SUMMARY_CHARS = 280; // Bounded concise summary string for safe result projection

const ALLOWED_KINDS: ReadonlySet<TrajectoryEventKind> = new Set([
    'observe',
    'plan',
    'approval',
    'preflight',
    'dispatch',
    'reconcile',
    'assess',
    'end',
]);

const ALLOWED_TARGET_KINDS: ReadonlySet<BoundTarget['Kind']> = new Set(['widget', 'browser', 'desktop']);
const SAFE_CODE_REGEX = /^[a-zA-Z0-9_.:-]+$/;
const DATA_URI_PATTERN = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi;
const URL_QUERY_PATTERN = /(https?:\/\/[^\s?#]+)\?[^\s#]+/gi;
const SECRET_KV_PATTERN = /\b(password|passcode|secret|token|apikey|api_key|authorization|bearer|otp|cvv|ssn)\s*[:=]\s*[^\s,;]+/gi;

/** Projects an input trajectory event onto the strict closed schema (SchemaVersion: 1). */
export function ProjectSafeTrajectoryEvent(input: TrajectoryEvent): TrajectoryEvent {
    const kind: TrajectoryEventKind = ALLOWED_KINDS.has(input.Kind) ? input.Kind : 'end';
    const seq = Number.isInteger(input.Seq) && input.Seq >= 0 ? input.Seq : 0;
    const runId = sanitizeCode(input.RunID) ?? 'run_unknown';
    const effectId = sanitizeCode(input.EffectID);
    const observationId = sanitizeCode(input.ObservationID);
    const reason = sanitizeCode(input.Reason);
    const status = sanitizeCode(input.Status);
    const targetKind = input.TargetKind && ALLOWED_TARGET_KINDS.has(input.TargetKind) ? input.TargetKind : undefined;
    const durationMs =
        typeof input.DurationMs === 'number' && Number.isFinite(input.DurationMs) && input.DurationMs >= 0
            ? Math.round(input.DurationMs)
            : undefined;
    const generation =
        typeof input.Generation === 'number' && Number.isInteger(input.Generation) && input.Generation >= 0
            ? input.Generation
            : undefined;

    return Object.freeze({
        SchemaVersion: 1 as const,
        RunID: runId,
        Seq: seq,
        Kind: kind,
        ...(effectId ? { EffectID: effectId } : {}),
        ...(observationId ? { ObservationID: observationId } : {}),
        ...(targetKind ? { TargetKind: targetKind } : {}),
        ...(reason ? { Reason: reason } : {}),
        ...(status ? { Status: status } : {}),
        ...(durationMs !== undefined ? { DurationMs: durationMs } : {}),
        ...(generation !== undefined ? { Generation: generation } : {}),
    });
}

/** Strips base64 payloads, query secrets, and credential assignments from a short summary string. */
export function SanitizeSafeSummaryText(raw: string): string {
    const cleaned = raw
        .replace(DATA_URI_PATTERN, '[REDACTED_MEDIA]')
        .replace(URL_QUERY_PATTERN, '$1?[REDACTED]')
        .replace(SECRET_KV_PATTERN, '$1=[REDACTED]')
        .trim();
    return cleaned.slice(0, MAX_SAFE_SUMMARY_CHARS);
}

/** Builds a versioned, redacted {@link SafeComputerUseProjection} for tool, Action, and CDP boundaries. */
export function BuildSafeComputerUseProjection(params: {
    readonly Completion: CompletionEvidence;
    readonly StepsExecuted: number;
    readonly ObservationMode: ObservationPolicyMode;
    readonly PixelFramesCaptured: number;
}): SafeComputerUseProjection {
    const sanitizedSummary = SanitizeSafeSummaryText(params.Completion.Summary);
    const sanitizedCompletion: CompletionEvidence = {
        ...params.Completion,
        Summary: sanitizedSummary,
    };
    return Object.freeze({
        SchemaVersion: 1 as const,
        Completion: sanitizedCompletion,
        StepsExecuted: Math.max(0, Math.floor(params.StepsExecuted)),
        ObservationMode: params.ObservationMode,
        PixelFramesCaptured: Math.max(0, Math.floor(params.PixelFramesCaptured)),
    });
}

function sanitizeCode(raw: string | undefined): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim().slice(0, MAX_SAFE_IDENTIFIER_CHARS);
    if (!trimmed || !SAFE_CODE_REGEX.test(trimmed)) {
        return undefined;
    }
    return trimmed;
}
