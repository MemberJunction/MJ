/**
 * @fileoverview Deterministic Run Tape extractor and builder for `MJ: AI Agent Runs` and
 * `MJ: AI Prompt Runs`. Produces canonical, PII-redacted, FLS-projected step sequences with
 * SHA-256 digest provenance.
 * @module @memberjunction/testing-engine
 */

import { createHash } from 'crypto';
import {
    CompositeKey,
    type IMetadataProvider,
    ProjectEntityValueRowsForUser,
    ProjectEntityValuesForUser,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type {
    AgentRunStepTapeRow,
    AgentRunTapeRow,
    InspectableRunEntity,
    PromptRunTapeRow,
    RunTape,
    RunTapeFidelityMode,
    RunTapeStep,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import {
    CreateDefaultRedactionProfile,
    DEFAULT_REDACTION_PROFILE_ID,
    PIIScrubber,
    type RedactionProfile,
} from './pii-scrubber';

/** Current schema version emitted on newly constructed Run Tapes. */
export const RUN_TAPE_SCHEMA_VERSION = 1; // Initial v1 canonical Run Tape schema

const AGENT_STEP_PAGE_SIZE = 500; // Keyset batch size below entity UserViewMaxRows (1000) to avoid silent truncation

const DEFAULT_AGENT_RUN_FIELDS: readonly (keyof AgentRunTapeRow)[] = [
    'ID',
    'AgentID',
    'ParentRunID',
    'Status',
    'StartedAt',
    'CompletedAt',
    'Success',
    'ErrorMessage',
    'ConversationID',
    'UserID',
    'Result',
    'StartingPayload',
    'FinalPayload',
    'Message',
    'TotalTokensUsed',
    'TotalCost',
    'TotalPromptIterations',
    'ConfigurationID',
    'OverrideModelID',
    'OverrideVendorID',
];

const DEFAULT_AGENT_RUN_STEP_FIELDS: readonly (keyof AgentRunStepTapeRow)[] = [
    'ID',
    'AgentRunID',
    'StepNumber',
    'StepType',
    'StepName',
    'TargetID',
    'Status',
    'StartedAt',
    'CompletedAt',
    'Success',
    'ErrorMessage',
    'InputData',
    'OutputData',
    'TargetLogID',
    'PayloadAtStart',
    'PayloadAtEnd',
    'PayloadAtStartSourceStepID',
    'PayloadAtEndSourceStepID',
    'ToolCallingMode',
    'NativeToolCallCount',
];

const DEFAULT_PROMPT_RUN_FIELDS: readonly (keyof PromptRunTapeRow)[] = [
    'ID',
    'PromptID',
    'ModelID',
    'VendorID',
    'AgentID',
    'ConfigurationID',
    'RunAt',
    'CompletedAt',
    'ExecutionTimeMS',
    'Messages',
    'Result',
    'TokensUsed',
    'TokensPrompt',
    'TokensCompletion',
    'TotalCost',
    'Cost',
    'Success',
    'Status',
    'ErrorMessage',
    'RunType',
];

/** Options controlling Run Tape extraction and redaction. */
export interface RunTapeBuildOptions {
    /** Optional custom redaction profile; defaults to `mj-pii-strict-v2`. */
    RedactionProfile?: RedactionProfile;
    /** Optional redaction profile identifier used when `RedactionProfile` is omitted. */
    RedactionProfileId?: string;
    /** Fidelity label stored on the tape (defaults to `'RecordedReplay'`). */
    Fidelity?: RunTapeFidelityMode;
    /** Entity field names already omitted/masked by MJ field-level security. */
    FlsRedactedFields?: string[];
}

/** Input payload for building a tape from an in-memory agent run and its steps. */
export interface AgentRunTapeSource {
    /** Source `MJ: AI Agent Runs` record (entity object or FLS-projected plain row). */
    Run: AgentRunTapeRow;
    /** Source `MJ: AI Agent Run Steps` records for that run. */
    Steps: AgentRunStepTapeRow[];
}

/** Parameters for loading a run from MJ metadata provider and constructing its tape. */
export interface LoadAndBuildRunTapeParams {
    SourceEntity: InspectableRunEntity;
    SourceRunId: string;
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    RedactionProfileId?: string;
    IncludeSteps?: boolean;
    MaxSteps?: number;
}

/** Result returned by {@link LoadAndBuildRunTape}. */
export interface LoadedRunTapeResult {
    Tape: RunTape;
    RedactedFieldNames: string[];
    EntityFlsApplied: boolean;
    Truncated: boolean;
    TotalStepCount: number;
}

/**
 * Serializes any JSON-compatible value deterministically with recursively sorted object keys
 * so equivalent payloads always yield identical SHA-256 digests.
 */
export function CanonicalizeJSON(value: unknown): string {
    return JSON.stringify(normalizeForHash(value));
}

/** Computes a prefixed lowercase SHA-256 hex digest (`sha256:<hex>`) over canonical JSON. */
export function ComputeSha256Digest(value: unknown): string {
    const hash = createHash('sha256').update(CanonicalizeJSON(value), 'utf8').digest('hex');
    return `sha256:${hash}`;
}

/** Computes the canonical digest for a single redacted {@link RunTapeStep}. */
export function ComputeStepDigest(step: Omit<RunTapeStep, 'StepDigestSha256' | 'Diverged'>): string {
    return ComputeSha256Digest({
        StepNumber: step.StepNumber,
        SourceStepId: step.SourceStepId,
        StepType: step.StepType,
        StepName: step.StepName,
        Status: step.Status,
        Success: step.Success,
        TargetId: step.TargetId,
        TargetLogId: step.TargetLogId,
        Input: step.Input,
        Output: step.Output,
        PayloadAtStart: step.PayloadAtStart,
        PayloadAtEnd: step.PayloadAtEnd,
        ErrorMessage: step.ErrorMessage,
        ToolCallingMode: step.ToolCallingMode,
        NativeToolCallCount: step.NativeToolCallCount,
    });
}

/** Computes the canonical overall digest for a redacted {@link RunTape} from an explicit ordered list of step digests. */
export function ComputeTapeDigestWithStepDigests(
    sourceEntity: RunTape['SourceEntity'],
    sourceRunId: string,
    redactionProfileId: string,
    inputSummary: RunTapeValue,
    outputSummary: RunTapeValue,
    stepDigests: readonly string[],
): string {
    return ComputeSha256Digest({
        SchemaVersion: RUN_TAPE_SCHEMA_VERSION,
        SourceEntity: sourceEntity,
        SourceRunId: sourceRunId.toLowerCase(),
        RedactionProfileId: redactionProfileId,
        InputSummary: inputSummary,
        OutputSummary: outputSummary,
        StepDigests: [...stepDigests],
    });
}

/** Computes the canonical overall digest for a redacted {@link RunTape}. */
export function ComputeTapeDigest(
    sourceEntity: RunTape['SourceEntity'],
    sourceRunId: string,
    redactionProfileId: string,
    inputSummary: RunTapeValue,
    outputSummary: RunTapeValue,
    steps: RunTapeStep[],
): string {
    return ComputeTapeDigestWithStepDigests(
        sourceEntity,
        sourceRunId,
        redactionProfileId,
        inputSummary,
        outputSummary,
        steps.map((s) => s.StepDigestSha256),
    );
}

function normalizeForHash(value: unknown): unknown {
    if (value === null || value === undefined) {
        return null;
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    if (Array.isArray(value)) {
        return value.map((item) => normalizeForHash(item));
    }
    if (typeof value === 'object') {
        const out: Record<string, unknown> = {};
        const keys = Object.keys(value as Record<string, unknown>).sort();
        for (const key of keys) {
            out[key] = normalizeForHash((value as Record<string, unknown>)[key]);
        }
        return out;
    }
    return value;
}

function parseMaybeJSON(raw: string | null | undefined): unknown {
    if (raw === null || raw === undefined) {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return '';
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            return JSON.parse(trimmed) as unknown;
        } catch {
            return raw;
        }
    }
    return raw;
}

function computeDurationMS(startedAt: Date | string | null | undefined, completedAt: Date | string | null | undefined): number {
    if (!startedAt || !completedAt) {
        return 0;
    }
    const startMs = startedAt instanceof Date ? startedAt.getTime() : Date.parse(startedAt);
    const endMs = completedAt instanceof Date ? completedAt.getTime() : Date.parse(completedAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
        return 0;
    }
    return Math.round(endMs - startMs);
}

function sortAgentSteps(steps: AgentRunStepTapeRow[]): AgentRunStepTapeRow[] {
    return [...steps].sort((a, b) => {
        if (a.StepNumber !== b.StepNumber) {
            return a.StepNumber - b.StepNumber;
        }
        return a.ID.toLowerCase().localeCompare(b.ID.toLowerCase());
    });
}

function resolvePayloadRef(
    stepId: string | null | undefined,
    byId: UUIDMap<AgentRunStepTapeRow>,
    visited: Set<string>,
): string | null {
    if (!stepId) {
        return null;
    }
    const key = stepId.toLowerCase();
    if (visited.has(key)) {
        return null;
    }
    visited.add(key);
    const ref = byId.Get(stepId);
    if (!ref) {
        return null;
    }
    if (ref.PayloadAtEnd !== null && ref.PayloadAtEnd !== undefined) {
        return ref.PayloadAtEnd;
    }
    return resolvePayloadRef(ref.PayloadAtEndSourceStepID, byId, visited);
}

function buildScrubber(options?: RunTapeBuildOptions): PIIScrubber {
    const profile = options?.RedactionProfile
        ?? CreateDefaultRedactionProfile(options?.RedactionProfileId ?? DEFAULT_REDACTION_PROFILE_ID);
    return new PIIScrubber(profile);
}

function buildAgentStep(
    row: AgentRunStepTapeRow,
    byId: UUIDMap<AgentRunStepTapeRow>,
    scrubber: PIIScrubber,
    fidelity: RunTapeFidelityMode,
): RunTapeStep {
    const prefix = `steps[${row.StepNumber}]`;
    const resolvedStart = row.PayloadAtStart ?? resolvePayloadRef(row.PayloadAtStartSourceStepID, byId, new Set());
    const resolvedEnd = row.PayloadAtEnd ?? resolvePayloadRef(row.PayloadAtEndSourceStepID, byId, new Set());

    const rawStepName = row.StepName ?? `Step ${row.StepNumber}`;
    const stepName = scrubber.ScrubString(rawStepName, `${prefix}.stepName`);
    const input = scrubber.ScrubJsonValue(parseMaybeJSON(row.InputData), `${prefix}.input`);
    const output = scrubber.ScrubJsonValue(parseMaybeJSON(row.OutputData), `${prefix}.output`);
    const payloadAtStart = scrubber.ScrubJsonValue(parseMaybeJSON(resolvedStart), `${prefix}.payloadAtStart`);
    const payloadAtEnd = scrubber.ScrubJsonValue(parseMaybeJSON(resolvedEnd), `${prefix}.payloadAtEnd`);
    const errorMessage = row.ErrorMessage ? scrubber.ScrubString(row.ErrorMessage, `${prefix}.errorMessage`) : null;

    const baseStep: Omit<RunTapeStep, 'StepDigestSha256' | 'Diverged'> = {
        StepNumber: row.StepNumber,
        SourceStepId: row.ID,
        StepType: row.StepType ?? 'Custom',
        StepName: stepName,
        Status: row.Status ?? 'Completed',
        Success: row.Success ?? null,
        DurationMS: computeDurationMS(row.StartedAt, row.CompletedAt),
        TargetId: row.TargetID ?? null,
        TargetLogId: row.TargetLogID ?? null,
        Input: input,
        Output: output,
        PayloadAtStart: payloadAtStart,
        PayloadAtEnd: payloadAtEnd,
        ErrorMessage: errorMessage,
        ToolCallingMode: row.ToolCallingMode ?? null,
        NativeToolCallCount: row.NativeToolCallCount ?? null,
        Fidelity: fidelity,
    };
    return {
        ...baseStep,
        StepDigestSha256: ComputeStepDigest(baseStep),
        Diverged: false,
    };
}

/**
 * Builds a deterministic, PII-redacted {@link RunTape} from an `MJ: AI Agent Runs` row
 * and its ordered `MJ: AI Agent Run Steps`.
 */
export function BuildAgentRunTape(source: AgentRunTapeSource, options?: RunTapeBuildOptions): RunTape {
    const scrubber = buildScrubber(options);
    const fidelity: RunTapeFidelityMode = options?.Fidelity ?? 'RecordedReplay';
    const sorted = sortAgentSteps(source.Steps);
    const byId = new UUIDMap<AgentRunStepTapeRow>();
    for (const step of sorted) {
        byId.Set(step.ID, step);
    }

    const inputSummary = scrubber.ScrubJsonValue(parseMaybeJSON(source.Run.StartingPayload), 'inputSummary');
    const outputSummary = scrubber.ScrubJsonValue(
        {
            finalPayload: parseMaybeJSON(source.Run.FinalPayload ?? source.Run.Result),
            message: source.Run.Message ?? null,
            errorMessage: source.Run.ErrorMessage ?? null,
        },
        'outputSummary',
    );
    const steps = sorted.map((step) => buildAgentStep(step, byId, scrubber, fidelity));
    const verifiedClean = scrubber.VerifyClean(inputSummary)
        && scrubber.VerifyClean(outputSummary)
        && steps.every((s) =>
            scrubber.VerifyClean(s.StepName)
            && scrubber.VerifyClean(s.Input)
            && scrubber.VerifyClean(s.Output)
            && scrubber.VerifyClean(s.PayloadAtStart)
            && scrubber.VerifyClean(s.PayloadAtEnd)
            && scrubber.VerifyClean(s.ErrorMessage),
        );

    const runDuration = computeDurationMS(source.Run.StartedAt, source.Run.CompletedAt);
    const stepDurationSum = steps.reduce((acc, s) => acc + s.DurationMS, 0);
    const sourceDigest = ComputeTapeDigest(
        'MJ: AI Agent Runs',
        source.Run.ID,
        scrubber.ProfileId,
        inputSummary,
        outputSummary,
        steps,
    );

    return {
        SchemaVersion: RUN_TAPE_SCHEMA_VERSION,
        SourceEntity: 'MJ: AI Agent Runs',
        SourceRunId: source.Run.ID,
        SourceDigestSha256: sourceDigest,
        RedactionProfileId: scrubber.ProfileId,
        Redaction: {
            ProfileId: scrubber.ProfileId,
            Hits: scrubber.GetHits(),
            VerifiedClean: verifiedClean,
            FlsRedactedFields: [...(options?.FlsRedactedFields ?? [])].sort(),
            RedactedPaths: scrubber.GetRedactedPaths(),
        },
        Fidelity: fidelity,
        TotalDurationMS: runDuration > 0 ? runDuration : stepDurationSum,
        TotalCostUSD: source.Run.TotalCost ?? 0,
        TotalTokensUsed: source.Run.TotalTokensUsed ?? 0,
        ModelId: source.Run.OverrideModelID ?? null,
        VendorId: source.Run.OverrideVendorID ?? null,
        AgentId: source.Run.AgentID ?? null,
        PromptId: null,
        Status: source.Run.Status ?? 'Unknown',
        Success: source.Run.Success ?? null,
        InputSummary: inputSummary,
        OutputSummary: outputSummary,
        Steps: steps,
        ArtifactKind: 'Tape',
        Metadata: {
            totalPromptIterations: source.Run.TotalPromptIterations ?? 0,
            parentRunId: source.Run.ParentRunID ?? null,
            configurationId: source.Run.ConfigurationID ?? null,
        },
    };
}

/**
 * Builds a deterministic, PII-redacted single-step {@link RunTape} from an
 * `MJ: AI Prompt Runs` record.
 */
export function BuildPromptRunTape(run: PromptRunTapeRow, options?: RunTapeBuildOptions): RunTape {
    const scrubber = buildScrubber(options);
    const fidelity: RunTapeFidelityMode = options?.Fidelity ?? 'RecordedReplay';

    const inputSummary = scrubber.ScrubJsonValue(parseMaybeJSON(run.Messages), 'inputSummary');
    const outputSummary = scrubber.ScrubJsonValue(parseMaybeJSON(run.Result), 'outputSummary');
    const errorMessage = run.ErrorMessage ? scrubber.ScrubString(run.ErrorMessage, 'steps[1].errorMessage') : null;
    const stepName = scrubber.ScrubString(
        run.RunType ? `Prompt (${run.RunType})` : 'Prompt Execution',
        'steps[1].stepName',
    );
    const durationMS = run.ExecutionTimeMS ?? computeDurationMS(run.RunAt, run.CompletedAt);
    const stepStatus: RunTapeStep['Status'] = run.Status
        ?? (run.Success === true ? 'Completed' : run.Success === false ? 'Failed' : 'Completed');
    const tapeStatus: RunTape['Status'] = run.Status
        ?? (run.Success === true ? 'Completed' : run.Success === false ? 'Failed' : 'Unknown');

    const baseStep: Omit<RunTapeStep, 'StepDigestSha256' | 'Diverged'> = {
        StepNumber: 1,
        SourceStepId: run.ID,
        StepType: 'Prompt',
        StepName: stepName,
        Status: stepStatus,
        Success: run.Success ?? null,
        DurationMS: Math.max(0, Math.round(durationMS)),
        TargetId: run.PromptID ?? null,
        TargetLogId: run.ID,
        Input: inputSummary,
        Output: outputSummary,
        PayloadAtStart: null,
        PayloadAtEnd: null,
        ErrorMessage: errorMessage,
        ToolCallingMode: null,
        NativeToolCallCount: null,
        Fidelity: fidelity,
    };
    const step: RunTapeStep = {
        ...baseStep,
        StepDigestSha256: ComputeStepDigest(baseStep),
        Diverged: false,
    };
    const verifiedClean = scrubber.VerifyClean(inputSummary)
        && scrubber.VerifyClean(outputSummary)
        && scrubber.VerifyClean(step.StepName)
        && scrubber.VerifyClean(errorMessage);
    const sourceDigest = ComputeTapeDigest(
        'MJ: AI Prompt Runs',
        run.ID,
        scrubber.ProfileId,
        inputSummary,
        outputSummary,
        [step],
    );

    return {
        SchemaVersion: RUN_TAPE_SCHEMA_VERSION,
        SourceEntity: 'MJ: AI Prompt Runs',
        SourceRunId: run.ID,
        SourceDigestSha256: sourceDigest,
        RedactionProfileId: scrubber.ProfileId,
        Redaction: {
            ProfileId: scrubber.ProfileId,
            Hits: scrubber.GetHits(),
            VerifiedClean: verifiedClean,
            FlsRedactedFields: [...(options?.FlsRedactedFields ?? [])].sort(),
            RedactedPaths: scrubber.GetRedactedPaths(),
        },
        Fidelity: fidelity,
        TotalDurationMS: step.DurationMS,
        TotalCostUSD: run.TotalCost ?? run.Cost ?? 0,
        TotalTokensUsed: run.TokensUsed ?? 0,
        ModelId: run.ModelID ?? null,
        VendorId: run.VendorID ?? null,
        AgentId: run.AgentID ?? null,
        PromptId: run.PromptID ?? null,
        Status: tapeStatus,
        Success: run.Success ?? null,
        InputSummary: inputSummary,
        OutputSummary: outputSummary,
        Steps: [step],
        ArtifactKind: 'Tape',
        Metadata: {
            promptRunType: run.RunType ?? 'Single',
            tokensPrompt: run.TokensPrompt ?? 0,
            tokensCompletion: run.TokensCompletion ?? 0,
            configurationId: run.ConfigurationID ?? null,
        },
    };
}

function collectOmittedFieldNames(
    requestedFields: readonly string[],
    projectedRow: Record<string, unknown>,
): string[] {
    const omitted: string[] = [];
    for (const field of requestedFields) {
        if (!(field in projectedRow)) {
            omitted.push(field);
        }
    }
    return omitted;
}

/**
 * Loads an agent run or prompt run through the caller's metadata provider and `ContextUser`,
 * applies MJ field-level security projection explicitly before tape construction, and returns
 * a verified, redacted {@link RunTape}.
 */
export async function LoadAndBuildRunTape(params: LoadAndBuildRunTapeParams): Promise<LoadedRunTapeResult | null> {
    const runId = params.SourceRunId.trim();
    if (!IsValidUUID(runId)) {
        throw new Error(`Invalid SourceRunId UUID: '${params.SourceRunId}'`);
    }
    const rv = RunView.FromMetadataProvider(params.Provider);
    const includeSteps = params.IncludeSteps !== false;
    const escapedId = EscapeSQLString(runId);

    if (params.SourceEntity === 'MJ: AI Agent Runs') {
        return loadAgentRunTape(rv, escapedId, runId, includeSteps, params);
    }
    return loadPromptRunTape(rv, escapedId, runId, params);
}

async function loadAllAgentSteps(
    rv: RunView,
    escapedId: string,
    runId: string,
    contextUser: UserInfo,
): Promise<AgentRunStepTapeRow[]> {
    const collected: AgentRunStepTapeRow[] = [];
    let lastKey: CompositeKey | undefined;
    let previousLastId: string | undefined;

    while (true) {
        const stepResult = await rv.RunView<AgentRunStepTapeRow>(
            {
                EntityName: 'MJ: AI Agent Run Steps',
                ExtraFilter: `AgentRunID='${escapedId}'`,
                Fields: [...DEFAULT_AGENT_RUN_STEP_FIELDS],
                AfterKey: lastKey,
                MaxRows: AGENT_STEP_PAGE_SIZE,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!stepResult.Success) {
            throw new Error(`Failed to load MJ: AI Agent Run Steps for '${runId}': ${stepResult.ErrorMessage ?? 'unknown error'}`);
        }
        const batch = stepResult.Results ?? [];
        if (batch.length === 0) {
            break;
        }
        collected.push(...batch);
        if (batch.length < AGENT_STEP_PAGE_SIZE) {
            break;
        }
        const lastId = batch[batch.length - 1]?.ID;
        if (!lastId || (previousLastId && UUIDsEqual(lastId, previousLastId))) {
            break;
        }
        previousLastId = lastId;
        lastKey = CompositeKey.FromID(lastId); // first-pk-ok: literal MJ core entity 'MJ: AI Agent Run Steps'
    }

    return sortAgentSteps(collected);
}

async function loadAgentRunTape(
    rv: RunView,
    escapedId: string,
    runId: string,
    includeSteps: boolean,
    params: LoadAndBuildRunTapeParams,
): Promise<LoadedRunTapeResult | null> {
    const runResult = await rv.RunView<AgentRunTapeRow>(
        {
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: `ID='${escapedId}'`,
            Fields: [...DEFAULT_AGENT_RUN_FIELDS],
            ResultType: 'simple',
            MaxRows: 1,
        },
        params.ContextUser,
    );
    if (!runResult.Success) {
        throw new Error(`Failed to load MJ: AI Agent Runs '${runId}': ${runResult.ErrorMessage ?? 'unknown error'}`);
    }
    const rawRun = runResult.Results?.find((r) => UUIDsEqual(r.ID, runId)) ?? runResult.Results?.[0];
    if (!rawRun) {
        return null;
    }

    const runEntityInfo = params.Provider.EntityByName('MJ: AI Agent Runs');
    const stepEntityInfo = params.Provider.EntityByName('MJ: AI Agent Run Steps');
    const projectedRun = ProjectEntityValuesForUser(
        params.Provider,
        runEntityInfo,
        rawRun,
        params.ContextUser,
    ) ?? rawRun;
    const flsFields = new Set(
        collectOmittedFieldNames(DEFAULT_AGENT_RUN_FIELDS, projectedRun as Record<string, unknown>),
    );

    let allSteps: AgentRunStepTapeRow[] = [];
    let totalStepCount = 0;
    let truncated = false;
    if (includeSteps) {
        const rawSteps = await loadAllAgentSteps(rv, escapedId, runId, params.ContextUser);
        const projectedSteps = ProjectEntityValueRowsForUser(
            params.Provider,
            stepEntityInfo,
            rawSteps,
            params.ContextUser,
        ) ?? rawSteps;
        if (projectedSteps.length > 0) {
            for (const f of collectOmittedFieldNames(DEFAULT_AGENT_RUN_STEP_FIELDS, projectedSteps[0] as Record<string, unknown>)) {
                flsFields.add(`Step.${f}`);
            }
        }
        allSteps = projectedSteps;
        totalStepCount = projectedSteps.length;
        truncated = Boolean(params.MaxSteps && params.MaxSteps > 0 && projectedSteps.length > params.MaxSteps);
    }

    const flsRedactedFields = Array.from(flsFields).sort();
    // Always build the full tape first so SourceDigestSha256 and payload source-step references
    // remain invariant regardless of MaxSteps truncation.
    const fullTape = BuildAgentRunTape(
        { Run: projectedRun, Steps: allSteps },
        {
            RedactionProfileId: params.RedactionProfileId,
            FlsRedactedFields: flsRedactedFields,
        },
    );
    const retainedSteps = truncated && params.MaxSteps && params.MaxSteps > 0
        ? fullTape.Steps.slice(0, params.MaxSteps)
        : fullTape.Steps;
    const omittedStepDigests = truncated && params.MaxSteps && params.MaxSteps > 0
        ? fullTape.Steps.slice(params.MaxSteps).map((s) => s.StepDigestSha256)
        : [];
    const tape: RunTape = truncated && params.MaxSteps && params.MaxSteps > 0
        ? {
            ...fullTape,
            Steps: retainedSteps,
            Metadata: {
                ...fullTape.Metadata,
                truncated: true,
                totalStepCount,
                retainedStepCount: retainedSteps.length,
                omittedStepDigests,
            },
        }
        : fullTape;
    const entityFlsApplied = Boolean(
        runEntityInfo?.EffectiveReadFieldSecurityApplies || (includeSteps && stepEntityInfo?.EffectiveReadFieldSecurityApplies),
    );
    return {
        Tape: tape,
        RedactedFieldNames: flsRedactedFields,
        EntityFlsApplied: entityFlsApplied,
        Truncated: truncated,
        TotalStepCount: totalStepCount,
    };
}

async function loadPromptRunTape(
    rv: RunView,
    escapedId: string,
    runId: string,
    params: LoadAndBuildRunTapeParams,
): Promise<LoadedRunTapeResult | null> {
    const runResult = await rv.RunView<PromptRunTapeRow>(
        {
            EntityName: 'MJ: AI Prompt Runs',
            ExtraFilter: `ID='${escapedId}'`,
            Fields: [...DEFAULT_PROMPT_RUN_FIELDS],
            ResultType: 'simple',
            MaxRows: 1,
        },
        params.ContextUser,
    );
    if (!runResult.Success) {
        throw new Error(`Failed to load MJ: AI Prompt Runs '${runId}': ${runResult.ErrorMessage ?? 'unknown error'}`);
    }
    const rawRun = runResult.Results?.find((r) => UUIDsEqual(r.ID, runId)) ?? runResult.Results?.[0];
    if (!rawRun) {
        return null;
    }

    const entityInfo = params.Provider.EntityByName('MJ: AI Prompt Runs');
    const projectedRun = ProjectEntityValuesForUser(
        params.Provider,
        entityInfo,
        rawRun,
        params.ContextUser,
    ) ?? rawRun;
    const flsRedactedFields = collectOmittedFieldNames(
        DEFAULT_PROMPT_RUN_FIELDS,
        projectedRun as Record<string, unknown>,
    ).sort();
    const tape = BuildPromptRunTape(projectedRun, {
        RedactionProfileId: params.RedactionProfileId,
        FlsRedactedFields: flsRedactedFields,
    });
    return {
        Tape: tape,
        RedactedFieldNames: flsRedactedFields,
        EntityFlsApplied: Boolean(entityInfo?.EffectiveReadFieldSecurityApplies),
        Truncated: false,
        TotalStepCount: tape.Steps.length,
    };
}
