/**
 * Server-side optional asynchronous Stage-2 PII scrubbing for `.mjdiag` diagnostic bundles.
 *
 * Composes `@memberjunction/diagnostics`'s always-on Stage-1 credential & SQL scrubber with
 * `@memberjunction/pii-protection`'s async `PIIProtectionEngine.ScrubStructured()` using an
 * injectable `IPIIDecisionModel` (for semantic NER / unstructured PHI scrubbing on the server).
 */

import {
    type DiagnosticBundleData,
    ScrubBundleDataWithCount,
    type ScrubOptions,
} from '@memberjunction/diagnostics';
import {
    type IPIIDecisionModel,
    type PIIEntityType,
    type PIIOperatorType,
    type PIIPolicyProfile,
    PIIProtectionEngine,
    type PIIStage2FailureMode,
    type PIIStage2Mode,
} from '@memberjunction/pii-protection';

/** Options controlling asynchronous Stage-2 server-side diagnostic bundle PII scrubbing. */
export interface DiagnosticStage2ScrubOptions {
    /** Optional Stage-1/Core scrubber options (always runs first so credentials are never missed). */
    CoreScrubOptions?: ScrubOptions;
    /** Injectable Stage-2 decision model (e.g., local Gemma 4 E2B, Presidio, GLiNER, or test double). */
    DecisionModel?: IPIIDecisionModel;
    /** PII policy profile (default `'EnterpriseNER'` when a `DecisionModel` is provided, else `'StructuredPII'`). */
    Profile?: PIIPolicyProfile;
    /** Optional explicit entity type subset. */
    EntityTypes?: readonly PIIEntityType[];
    /** Redaction operator mode (default `'redact'`). */
    Mode?: PIIOperatorType;
    /** Stage-2 escalation mode (default `'AmbiguousOnly'` when `DecisionModel` is provided, else `'Off'`). */
    EnableStage2?: PIIStage2Mode;
    /** Stage-2 failure behavior (default `'FallbackToStage1'`). */
    Stage2FailureMode?: PIIStage2FailureMode;
    /** Optional allow-list terms exempted from redaction. */
    AllowList?: readonly string[];
    /** Optional paths exempted from structured PII scrubbing (in addition to safe metadata paths). */
    AllowPaths?: readonly string[];
    /** Optional cancellation signal. */
    Signal?: AbortSignal;
}

/** Result of server-side Stage-2 diagnostic bundle PII scrubbing. */
export interface DiagnosticStage2ScrubResult {
    Data: DiagnosticBundleData;
    CredentialsScrubbedCount: number;
    PIIRedactionCount: number;
    TouchedPaths: string[];
    EntityCounts: Partial<Record<PIIEntityType, number>>;
    Stage2Used: boolean;
    Stage2Degraded: boolean;
}

/** Diagnostic bundle structural metadata paths that never carry user PII and should stay intact. */
const DEFAULT_DIAGNOSTIC_ALLOW_PATHS: readonly string[] = [
    'environment.mjVersion',
    'environment.gitCommit',
    'environment.nodeVersion',
    'environment.osPlatform',
    'environment.osRelease',
    'environment.osArch',
    'environment.databasePlatform',
    'environment.databaseVersion',
    'environment.timezone',
];

/**
 * Scrubs a `DiagnosticBundleData` payload asynchronously on the server:
 * 1. Runs always-on Stage-1 credential & SQL literal scrubbing via `ScrubBundleDataWithCount`.
 * 2. Runs batched async L0+Stage-2 `PIIProtectionEngine.ScrubStructured` across the bundle.
 */
export async function ScrubDiagnosticBundleStage2(
    data: DiagnosticBundleData,
    options: DiagnosticStage2ScrubOptions = {}
): Promise<DiagnosticStage2ScrubResult> {
    const stage1 = ScrubBundleDataWithCount(data, {
        scrubberProfile: 'Standard',
        piiProfile: 'Off',
        ...options.CoreScrubOptions,
    });

    const hasDecisionModel = options.DecisionModel !== undefined;
    const engine = new PIIProtectionEngine({
        DefaultProfile: options.Profile ?? (hasDecisionModel ? 'EnterpriseNER' : 'StructuredPII'),
        ...(options.DecisionModel ? { Stage2Model: options.DecisionModel } : {}),
    });

    const allowPaths = [
        ...DEFAULT_DIAGNOSTIC_ALLOW_PATHS,
        ...(options.AllowPaths ?? []),
    ];

    const scrubbed = await engine.ScrubStructured(stage1.Data, {
        Profile: options.Profile ?? (hasDecisionModel ? 'EnterpriseNER' : 'StructuredPII'),
        EntityTypes: options.EntityTypes,
        Mode: options.Mode ?? 'redact',
        EnableStage2: options.EnableStage2 ?? (hasDecisionModel ? 'AmbiguousOnly' : 'Off'),
        Stage2FailureMode: options.Stage2FailureMode ?? 'FallbackToStage1',
        AllowList: options.AllowList,
        AllowPaths: allowPaths,
        SkipUUIDValues: true,
        Signal: options.Signal,
    });

    return {
        Data: scrubbed.ScrubbedData,
        CredentialsScrubbedCount: stage1.CredentialsScrubbedCount,
        PIIRedactionCount: scrubbed.RedactionCount,
        TouchedPaths: scrubbed.TouchedPaths,
        EntityCounts: scrubbed.EntityCounts,
        Stage2Used: scrubbed.Stage2Used,
        Stage2Degraded: scrubbed.Stage2Degraded,
    };
}
