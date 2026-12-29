/**
 * @fileoverview Strongly-typed, UI-safe Run Tape and PII redaction models shared between
 * `@memberjunction/testing-engine` and Angular widgets (`@memberjunction/ng-testing`).
 * @module @memberjunction/testing-engine-base
 */

import type {
    MJAIAgentRunEntity,
    MJAIAgentRunStepEntity,
    MJAIPromptRunEntity,
    MJTestEntity_ITestConfiguration,
    MJTestRunOutputEntity_ITestRunOutputConfiguration,
} from '@memberjunction/core-entities';

/** Derived source entity union matching `MJ: Tests.Configuration.replay.sourceEntity`. */
export type RunTapeSourceEntity = NonNullable<
    NonNullable<MJTestEntity_ITestConfiguration['replay']>['sourceEntity']
>;

/** Derived fidelity mode union matching `MJ: Tests.Configuration.replay.mode`. */
export type RunTapeFidelityMode = NonNullable<
    NonNullable<MJTestEntity_ITestConfiguration['replay']>['mode']
>;

/** Redaction rule category emitted by the deterministic PII scrubber. */
export type RedactionCategory =
    | 'email'
    | 'ssn'
    | 'token'
    | 'api_key'
    | 'phone'
    | 'credit_card'
    | 'secret_field'
    | 'custom';

/** Counts of redacted values grouped by category. */
export interface RedactionHitsSummary {
    Emails: number;
    Ssns: number;
    Tokens: number;
    ApiKeys: number;
    Phones: number;
    CreditCards: number;
    SecretFields: number;
    Custom: number;
    Total: number;
}

/** Provenance and verification proof attached to every built Run Tape. */
export interface RunTapeRedactionInfo {
    /** Identifier of the redaction profile applied (e.g. `mj-pii-strict-v2`). */
    ProfileId: string;
    /** Aggregated count of replacements performed during scrubbing. */
    Hits: RedactionHitsSummary;
    /** `true` only when a post-scrub verification scan detected zero remaining matches. */
    VerifiedClean: boolean;
    /** Entity field names omitted by MJ field-level security before tape construction. */
    FlsRedactedFields: string[];
    /** Object property paths redacted by the PII scrubber (e.g. `steps[1].input.authHeader`). */
    RedactedPaths: string[];
}

/** Structured JSON-safe value stored inside a Run Tape step or summary. */
export type RunTapeValue =
    | string
    | number
    | boolean
    | null
    | RunTapeValue[]
    | { [key: string]: RunTapeValue };

/** One deterministic, redacted step inside a recorded Run Tape. */
export interface RunTapeStep {
    /** 1-based deterministic step sequence number. */
    StepNumber: number;
    /** Source step primary key when extracted from `MJ: AI Agent Run Steps`. */
    SourceStepId: string | null;
    /** Step type derived from `MJAIAgentRunStepEntity['StepType']` or `'Prompt'` for prompt runs. */
    StepType: MJAIAgentRunStepEntity['StepType'];
    /** Human-readable step label. */
    StepName: string;
    /** Step execution status derived from `MJAIAgentRunStepEntity['Status']` or `MJAIPromptRunEntity['Status']`. */
    Status: MJAIAgentRunStepEntity['Status'] | MJAIPromptRunEntity['Status'];
    /** Whether the step succeeded, when recorded. */
    Success: boolean | null;
    /** Step duration in milliseconds (non-negative). */
    DurationMS: number;
    /** Optional target record ID (prompt, action, or sub-agent). */
    TargetId: string | null;
    /** Optional child execution log ID (`ActionExecutionLog`, sub-agent run, or prompt run). */
    TargetLogId: string | null;
    /** Redacted input data captured for this step. */
    Input: RunTapeValue;
    /** Redacted output data captured for this step. */
    Output: RunTapeValue;
    /** Redacted starting payload snapshot (with source-step references resolved). */
    PayloadAtStart: RunTapeValue;
    /** Redacted ending payload snapshot (with source-step references resolved). */
    PayloadAtEnd: RunTapeValue;
    /** Redacted error message if the step failed. */
    ErrorMessage: string | null;
    /** Tool calling mode recorded on the step, when available. */
    ToolCallingMode: MJAIAgentRunStepEntity['ToolCallingMode'];
    /** Native tool call count recorded on the step, when available. */
    NativeToolCallCount: number | null;
    /** Per-step replay fidelity classification. */
    Fidelity: RunTapeFidelityMode;
    /** Deterministic SHA-256 digest of this redacted step (`sha256:<hex>`). */
    StepDigestSha256: string;
    /** `true` when this step diverged from a baseline tape during replay/comparison. */
    Diverged: boolean;
}

/**
 * Deterministic, PII-redacted Run Tape extracted from an `MJ: AI Agent Runs` or
 * `MJ: AI Prompt Runs` execution record.
 */
export interface RunTape {
    /** Tape schema version for forward compatibility. */
    SchemaVersion: number;
    /** Source entity name (`'MJ: AI Agent Runs'`, `'MJ: AI Prompt Runs'`, or `'Import'`). */
    SourceEntity: RunTapeSourceEntity;
    /** Primary key of the source execution record. */
    SourceRunId: string;
    /** Canonical SHA-256 digest of the normalized, redacted source tape (`sha256:<hex>`). */
    SourceDigestSha256: string;
    /** Redaction profile identifier applied during extraction. */
    RedactionProfileId: string;
    /** Redaction proof and FLS omission metadata. */
    Redaction: RunTapeRedactionInfo;
    /** Highest fidelity mode represented by this tape. */
    Fidelity: RunTapeFidelityMode;
    /** Total observed execution duration in milliseconds. */
    TotalDurationMS: number;
    /** Total observed execution cost in USD. */
    TotalCostUSD: number;
    /** Total tokens consumed by the source run. */
    TotalTokensUsed: number;
    /** Model ID recorded on the source run, when available (never hardcoded). */
    ModelId: string | null;
    /** Vendor ID recorded on the source run, when available. */
    VendorId: string | null;
    /** Agent ID recorded on the source run, when available. */
    AgentId: string | null;
    /** Prompt ID recorded on the source run, when available. */
    PromptId: string | null;
    /** Source run status (agent or prompt run status union, or `'Unknown'`). */
    Status: MJAIAgentRunEntity['Status'] | MJAIPromptRunEntity['Status'] | 'Unknown';
    /** Whether the source run succeeded, when known. */
    Success: boolean | null;
    /** Redacted high-level input summary for the source run. */
    InputSummary: RunTapeValue;
    /** Redacted high-level output summary for the source run. */
    OutputSummary: RunTapeValue;
    /** Deterministic, ordered sequence of redacted steps. */
    Steps: RunTapeStep[];
    /** Derived output artifact kind aligned with `MJ: Test Run Outputs`. */
    ArtifactKind: NonNullable<MJTestRunOutputEntity_ITestRunOutputConfiguration['artifactKind']>;
    /** Additional non-sensitive metadata (e.g. `promptRunType`, `totalPromptIterations`). */
    Metadata: Record<string, RunTapeValue>;
}

/** Source entity types supported for live `Testing.InspectEvidence` loading. */
export type InspectableRunEntity = Extract<
    RunTapeSourceEntity,
    'MJ: AI Agent Runs' | 'MJ: AI Prompt Runs'
>;

/** Plain projected shape of an `MJ: AI Agent Runs` row used to build a tape. */
export type AgentRunTapeRow = Partial<
    Pick<
        MJAIAgentRunEntity,
        | 'ID'
        | 'AgentID'
        | 'ParentRunID'
        | 'Status'
        | 'StartedAt'
        | 'CompletedAt'
        | 'Success'
        | 'ErrorMessage'
        | 'ConversationID'
        | 'UserID'
        | 'Result'
        | 'StartingPayload'
        | 'FinalPayload'
        | 'Message'
        | 'TotalTokensUsed'
        | 'TotalCost'
        | 'TotalPromptIterations'
        | 'ConfigurationID'
        | 'OverrideModelID'
        | 'OverrideVendorID'
    >
> & {
    ID: string;
};

/** Plain projected shape of an `MJ: AI Agent Run Steps` row used to build a tape. */
export type AgentRunStepTapeRow = Partial<
    Pick<
        MJAIAgentRunStepEntity,
        | 'ID'
        | 'AgentRunID'
        | 'StepNumber'
        | 'StepType'
        | 'StepName'
        | 'TargetID'
        | 'Status'
        | 'StartedAt'
        | 'CompletedAt'
        | 'Success'
        | 'ErrorMessage'
        | 'InputData'
        | 'OutputData'
        | 'TargetLogID'
        | 'PayloadAtStart'
        | 'PayloadAtEnd'
        | 'PayloadAtStartSourceStepID'
        | 'PayloadAtEndSourceStepID'
        | 'ToolCallingMode'
        | 'NativeToolCallCount'
    >
> & {
    ID: string;
    StepNumber: number;
};

/** Plain projected shape of an `MJ: AI Prompt Runs` row used to build a tape. */
export type PromptRunTapeRow = Partial<
    Pick<
        MJAIPromptRunEntity,
        | 'ID'
        | 'PromptID'
        | 'ModelID'
        | 'VendorID'
        | 'AgentID'
        | 'ConfigurationID'
        | 'RunAt'
        | 'CompletedAt'
        | 'ExecutionTimeMS'
        | 'Messages'
        | 'Result'
        | 'TokensUsed'
        | 'TokensPrompt'
        | 'TokensCompletion'
        | 'TotalCost'
        | 'Cost'
        | 'Success'
        | 'Status'
        | 'ErrorMessage'
        | 'RunType'
    >
> & {
    ID: string;
};

/** Step-by-step diff entry comparing a baseline Run Tape against a replay/fork tape. */
export interface RunTapeStepDiff {
    StepNumber: number;
    StepName: string;
    Status: 'match' | 'modified' | 'added' | 'removed';
    BaseDigestSha256: string | null;
    CandidateDigestSha256: string | null;
    BaseStep: RunTapeStep | null;
    CandidateStep: RunTapeStep | null;
    ChangedFields: Array<'Input' | 'Output' | 'PayloadAtStart' | 'PayloadAtEnd' | 'Status' | 'Success' | 'ErrorMessage' | 'StepName' | 'StepType'>;
}
