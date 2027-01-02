import type { AgentCapabilityEnvelope } from './agent-capability-envelope';
/**
 * @fileoverview Type definitions for AI Agent execution results.
 *
 * This module contains type definitions for agent execution results that are
 * shared between server and client code. These types provide strongly-typed
 * interfaces for agent execution results and the complete execution history.
 *
 * @module @memberjunction/aiengine
 * @author MemberJunction.com
 * @since 2.50.0
 */

import { MJAIAgentTypeEntity,  } from '@memberjunction/core-entities';
import { ChatMessage, ChatReasoningBlock, ChatToolCall } from '@memberjunction/ai';
import {  } from '@memberjunction/core-entities';
import { CODE_FALLBACK_LIMITS, LimitsConfigResolver, UserInfo, IMetadataProvider, type MJLimitsOverride } from '@memberjunction/core';
import type {
    CanonAsOfDateParseOptions,
    CanonClarifiedTermsMap,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import type { LimitsDiagnosticsSnapshot } from './limits-diagnostics';
import type { RealtimeToolPolicy } from './realtime-host-narrowing';
import type { WorkflowBudgetBreachDiagnostic } from './workflow-budget';
import type {
    BudgetBreachDetail,
    FastConvergenceJudgeResult,
    HumanResumeApproval,
    OwnerPauseNotificationPayload,
    ProgressEvaluationResult,
    RunawayCheckpointState,
    RunawayPauseReason,
} from './runaway-governance';
import { AgentPayloadChangeRequest } from './agent-payload-change-request';
import { AgentScratchpad } from './agent-scratchpad';
import { AgentDecisionRequest, AgentDecisionResult, AgentFinishIf } from './agent-decisions';
import { AIAPIKey, AICredentialScope } from '@memberjunction/ai';
import { AgentResponseForm } from './response-forms';
import { ActionParam, type ActionOutputTrustLevel } from '@memberjunction/actions-base';
import { ActionableCommand, AutomaticCommand } from './ui-commands';
import { AgentRequestAssignmentStrategy } from './assignment-strategy';
import { MJAIAgentRunEntityExtended } from './MJAIAgentRunEntityExtended';
import type { TaskSecurityEnvelope } from './task-graph/task-security-envelope';
import { MJAIAgentEntityExtended } from './MJAIAgentEntityExtended';
import { MJAIPromptEntityExtended } from './MJAIPromptEntityExtended';
import { type AIPromptParams, MediaModality } from './prompt.types.js';
import type { AgentHelperPluginEntry } from './agent-instantiation';

/**
 * Value type for secondary scope dimensions.
 * Supports strings, numbers, booleans, and string arrays (for multi-valued dimensions).
 */
export type SecondaryScopeValue = string | number | boolean | string[];

/**
 * Configuration for secondary scope dimensions on an AI Agent.
 *
 * Defines what secondary scope dimensions are valid for an agent and how they
 * should behave for memory retrieval and storage. This configuration is stored
 * in the `SecondaryScopeConfig` JSON field on the AIAgent entity.
 *
 * @since 2.131.0
 *
 * @example Customer Service App (entity-backed dimensions)
 * ```json
 * {
 *     "dimensions": [
 *         {"name": "ContactID", "entityId": "uuid-for-contacts", "inheritanceMode": "cascading"},
 *         {"name": "TeamID", "entityId": "uuid-for-teams", "inheritanceMode": "strict"}
 *     ],
 *     "allowSecondaryOnly": false
 * }
 * ```
 *
 * @example Analytics App (arbitrary value dimensions)
 * ```json
 * {
 *     "dimensions": [
 *         {"name": "Region", "inheritanceMode": "cascading"},
 *         {"name": "DealStage", "inheritanceMode": "strict"}
 *     ],
 *     "allowSecondaryOnly": true
 * }
 * ```
 */
export interface SecondaryScopeConfig {
    /**
     * Array of dimension definitions.
     * Each dimension defines a scope key that can be provided at runtime via
     * `ExecuteAgentParams.SecondaryScopes`.
     */
    dimensions: SecondaryDimension[];

    /**
     * Default inheritance mode for dimensions that don't specify one.
     * - 'cascading': Notes without a dimension match queries with that dimension (broader retrieval)
     * - 'strict': Notes must exactly match the dimension value or be absent
     * @default 'cascading'
     */
    defaultInheritanceMode?: 'cascading' | 'strict';

    /**
     * Whether to allow secondary-only scoping (no primary scope required).
     * When true, the agent can function with only secondary dimensions provided
     * in `ExecuteAgentParams.SecondaryScopes` without requiring `PrimaryScopeRecordID`.
     * @default false
     */
    allowSecondaryOnly?: boolean;

    /**
     * Whether to validate runtime scope values against this config.
     * When true, extra dimensions not defined in `dimensions` array will cause validation errors.
     * When false, extra dimensions are accepted and stored but may not be used in filtering.
     * @default false
     */
    strictValidation?: boolean;
}

/**
 * Definition of a single secondary scope dimension.
 *
 * Secondary dimensions allow fine-grained scoping beyond the primary scope level.
 * Each dimension can be configured for validation, inheritance behavior, and defaults.
 *
 * @since 2.131.0
 */
export interface SecondaryDimension {
    /**
     * Dimension name/key (e.g., "ContactID", "TeamName", "Region").
     * This is the key used in `ExecuteAgentParams.SecondaryScopes` and stored
     * in the `SecondaryScopes` JSON field on notes/examples/runs.
     */
    name: string;

    /**
     * Optional MemberJunction Entity ID for validation.
     * When provided, runtime values can be validated as existing records in that entity.
     * When null/omitted, the dimension accepts any string value (useful for non-entity
     * dimensions like "Region", "DealStage", "ProductLine", etc.).
     */
    entityId?: string | null;

    /**
     * Whether this dimension is required at runtime.
     * When true, `ExecuteAgentParams.SecondaryScopes` must include this dimension
     * or have a `defaultValue` defined.
     * @default false
     */
    required?: boolean;

    /**
     * Inheritance mode for this specific dimension, overrides `defaultInheritanceMode`.
     * - 'cascading': Notes without this dimension match queries with it (broader retrieval).
     *   For example, if querying with ContactID=123, notes without any ContactID will match.
     * - 'strict': Notes must exactly match the provided dimension value.
     *   Notes without the dimension do NOT match queries that include it.
     */
    inheritanceMode?: 'cascading' | 'strict';

    /**
     * Default value if not provided at runtime.
     * Only used when `required=false`. If the dimension is not in the runtime scope
     * and a defaultValue is set, this value will be used.
     */
    defaultValue?: string | null;

    /**
     * Human-readable description of this dimension for documentation.
     */
    description?: string;
}

// Import loop operation types from their dedicated modules
// These are in separate files so they can be @include'd in prompt templates
// Exported directly from index.ts, not re-exported here
import type { ForEachOperation } from './foreach-operation';
import type { WhileOperation } from './while-operation';
import type { TaskGraphSpec } from './task-graph/task-graph-spec';

/**
 * Represents a media output that an agent has explicitly promoted to its outputs.
 * This is the interface used in ExecuteAgentResult.mediaOutputs.
 *
 * Media can come from two sources:
 * 1. Promoted from a prompt run (has promptRunMediaId)
 * 2. Generated directly by agent code (has data or url)
 *
 * @since 3.1.0
 */
export interface MediaOutput {
    /** Reference to source AIPromptRunMedia (if promoted from prompt execution) */
    promptRunMediaId?: string;

    /** The modality type */
    modality: MediaModality;

    /** MIME type of the media (e.g., 'image/png', 'audio/mp3') */
    mimeType: string;

    /** Base64 encoded data (only if NOT from prompt run) */
    data?: string;

    /**
     * `MJ: Files` ID set once the media bytes are in MJStorage; downstream consumers
     * reuse it instead of uploading the same bytes again.
     */
    fileId?: string;

    /** URL if available (some providers return URLs) */
    url?: string;

    /** Width in pixels (for images/video) */
    width?: number;

    /** Height in pixels (for images/video) */
    height?: number;

    /** Duration in seconds (for audio/video) */
    durationSeconds?: number;

    /** Agent-provided label for UI display */
    label?: string;

    /** Provider-specific metadata */
    metadata?: Record<string, unknown>;

    /**
     * Placeholder reference ID for the ${media:xxx} pattern.
     * Used to look up media when resolving placeholders in agent output.
     * @since 3.1.0
     */
    refId?: string;

    /**
     * Agent notes describing what this media represents.
     * Used for internal tracking, debugging, and can be persisted for audit purposes.
     * @since 3.1.0
     */
    description?: string;
}

/**
 * A lightweight reference to a file produced by an agent action (PDF, Excel, Word, etc.).
 * Collected during execution and processed by AgentRunner into MJ: Artifacts after the run.
 *
 * Distinct from MediaOutput (images/audio/video embedded in the LLM conversation).
 * FileOutputRef represents document files that are archived as versioned artifacts —
 * they are never injected into the LLM context.
 *
 * @since 5.22.0
 */
export interface FileOutputRef {
    /** Original filename (e.g. "report.xlsx") */
    fileName: string;
    /** MIME type (e.g. "application/pdf") */
    mimeType: string;
    /** Base64-encoded file content — present when the action returned the file inline */
    fileData?: string;
    /** MJ: Files record ID — present when the action already saved the file to MJStorage */
    fileId?: string;
    /** File size in bytes */
    sizeBytes?: number;
    /**
     * How the artifact MJ creates for this file is shown. `Always` (default): a normal artifact, with a
     * card on the message and the viewer. `System Only`: the artifact, its version and its download URL
     * exist, but the chat keeps it out of the message cards (a host opts in with `showSystemArtifacts`).
     * An action whose file is a DOWNLOAD — an export the user asked for and will open elsewhere — says
     * so here, instead of the host having to hide a card that opens an empty viewer.
     * @since 6.1.0
     */
    visibility?: FileOutputVisibility;
}

/** The visibility an action can ask for on the artifact made from its file output. */
export type FileOutputVisibility = 'Always' | 'System Only';

/**
 * Attempts to parse an unknown value as a FileOutputRef by checking its shape.
 * Returns null if the value doesn't have the required fields (fileName, mimeType,
 * and either fileData or fileId).
 *
 * Detection is shape-based, not name-based — works regardless of what the action
 * named its output parameter.
 *
 * @since 5.22.0
 */
export function ParseFileOutputRef(raw: unknown): FileOutputRef | null {
    let fo: Record<string, unknown> | null = null;
    if (typeof raw === 'string') {
        try { fo = JSON.parse(raw) as Record<string, unknown>; } catch { return null; }
    } else if (raw && typeof raw === 'object') {
        fo = raw as Record<string, unknown>;
    }
    if (!fo) return null;

    const fileName = fo['fileName'];
    const mimeType = fo['mimeType'];
    if (typeof fileName !== 'string' || typeof mimeType !== 'string') return null;

    const fileData = typeof fo['fileData'] === 'string' ? fo['fileData'] : undefined;
    const fileId = typeof fo['fileId'] === 'string' ? fo['fileId'] : undefined;
    if (!fileData && !fileId) return null;

    const rawVisibility = fo['visibility'];
    const visibility: FileOutputVisibility | undefined =
        rawVisibility === 'Always' || rawVisibility === 'System Only' ? rawVisibility : undefined;

    return {
        fileName,
        mimeType,
        fileData,
        fileId,
        sizeBytes: typeof fo['sizeBytes'] === 'number' ? fo['sizeBytes'] : undefined,
        visibility
    };
}

/**
 * Represents a single action to be executed.
 */
export type AgentAction = {
    /** Name of the action */
    name: string;
    /** Parameters to pass to the action */
    params: Record<string, unknown>;
    /** The native tool call (ChatToolCall.id) this action answers — set only on native turns. */
    toolCallId?: string;
    /** Mapping of action outputs to payload fields */
    outputMapping?: string;   
}

// ============================================================================
// Client Tool Types
// ============================================================================

/**
 * Metadata definition for a client tool. Stored in agent configuration
 * or a dedicated entity. The LLM sees Name + Description + InputSchema
 * in its system prompt to know how to invoke the tool.
 */
/**
 * One external or semi-trusted source a run ingested: which step, what produced it, and how far it is
 * trusted. A run with any of these is tainted — its memory writes land `Pending`, and a parent run
 * absorbs its sub-agents' sources so delegation cannot launder external content.
 */
export interface AgentTaintedSource {
    /** The step that ingested the source, numbered as the run's steps are. */
    stepNumber: number;
    /** `action:<name>`, `client-tool:<name>`, or `sub-agent:<name>/<the child's source>`. */
    sourceName: string;
    /** How far the source is trusted; `'Trusted'` sources are not recorded. */
    trustLevel: Exclude<ActionOutputTrustLevel, 'Trusted'>;
}

export interface ClientToolMetadata {
    /** Unique identifier for this tool */
    Name: string;
    /** Human-readable description — this is what the LLM reads to decide when to use it */
    Description: string;
    /** JSON Schema describing the input parameters */
    InputSchema: Record<string, unknown>;
    /** JSON Schema describing what the tool returns (optional, for LLM context) */
    OutputSchema?: Record<string, unknown>;
    /** Category for grouping in prompts (e.g., 'navigation', 'display', 'data') */
    Category?: string;
    /** Default timeout in ms for this specific tool (overrides agent default) */
    DefaultTimeoutMs?: number;
    /** Optional output trust classification; when 'Untrusted' or 'SemiTrusted', tool output is wrapped in <untrusted_external_data> */
    TrustLevel?: ActionOutputTrustLevel;
    /**
     * Authoritative side-effect declaration for client-executed tools. Defaults to `false` (fail-closed)
     * when omitted so `'read-only'` sessions only admit client tools explicitly declared read-only.
     */
    ReadOnly?: boolean;
}

/**
 * A single client tool invocation request from the LLM.
 * Uses the tool's Name to look up the full metadata (description, schema).
 */
export type AgentClientToolInvocation = {
    /** Name of the client tool (must match a registered ClientToolMetadata.Name) */
    Name: string;
    /** Parameters to pass to the tool (validated against InputSchema) */
    Params: Record<string, unknown>;
    /** Override timeout for this specific invocation */
    TimeoutMs?: number;
    /** Human-readable description of why the agent is invoking this tool */
    Description?: string;
};

/**
 * A single stage of an Agent Pipeline: an object with exactly one verb key + its args. Either a
 * capability (`{ tool, with?, pipeInto? }`), a pure operator (`{ where: "..." }`,
 * `{ select: [...] }`, `{ sort, first, last, count, distinct, flatten, jsonpath, lines, grep,
 * head, tail }`), or a control construct (`{ map: { as, do } }`, `{ let: { name, value } }`).
 * Structured JSON values flow between stages; the server validates the precise shape.
 */
export interface AgentPipelineStage {
    [verb: string]: unknown;
}

/**
 * An Agent Pipeline emitted by the agent: a server-side dataflow whose stages run sequentially,
 * each stage's structured value feeding the next. Only the FINAL stage's value is returned to the
 * agent — intermediate values never enter the context window.
 */
export interface AgentPipelineRequest {
    steps: AgentPipelineStage[];
}

/**
 * One image a client tool returns for the model to see. `Base64` is raw base64 without a data
 * URL prefix.
 */
export interface ClientToolMediaItem {
    MimeType: string;
    Base64: string;
    Width?: number;
    Height?: number;
}

/**
 * Response from a client tool execution — returned to the server when
 * the client finishes running the tool.
 */
export interface ClientToolResponse {
    /** Must match the RequestID from the original request */
    RequestID: string;
    /** Whether the tool executed successfully */
    Success: boolean;
    /** The tool result (if successful) */
    Result?: unknown;
    /** Images for the model, when the tool returns any. */
    Media?: ClientToolMediaItem[];
    /** Error message (if failed) */
    ErrorMessage?: string;
}

/**
 * Summary of a client tool execution result, used in conversation messages.
 */
export interface ClientToolResultSummary {
    /** Name of the tool that was executed */
    ToolName: string;
    /** Whether the execution succeeded */
    Success: boolean;
    /** Result data from the tool */
    Result?: unknown;
    /** Images for the model, when the tool returns any. */
    Media?: ClientToolMediaItem[];
    /** Error message if the tool failed */
    ErrorMessage?: string;
    /** Optional output trust classification; when 'Untrusted' or 'SemiTrusted', tool output is wrapped in <untrusted_external_data> */
    TrustLevel?: ActionOutputTrustLevel;
    /**
     * Authoritative side-effect declaration for client-executed tools. Defaults to `false` (fail-closed)
     * when omitted so `'read-only'` sessions only admit client tools explicitly declared read-only.
     */
    ReadOnly?: boolean;
}

/**
 * Represents a sub-agent invocation request.
 *
 * @template TContext - Type of the context object passed to the sub-agent.
 *                      This allows for type-safe context propagation from parent to sub-agent.
 *                      Defaults to any for backward compatibility.
 * 
 * @example
 * ```typescript
 * // Define a typed context
 * interface MyContext {
 *   apiEndpoint: string;
 *   authToken: string;
 * }
 * 
 * // Use in sub-agent request
 * const subAgentRequest: AgentSubAgentRequest<MyContext> = {
 *   id: 'sub-agent-uuid',
 *   name: 'DataProcessorAgent',
 *   message: 'Process the uploaded data',
 *   terminateAfter: false,
 *   context: {
 *     apiEndpoint: 'https://api.example.com',
 *     authToken: 'bearer-token'
 *   }
 * };
 * ```
 */
export type AgentSubAgentRequest<TContext = any> = {
    /** Name of the sub-agent */
    name: string;
    /** Context and instructions for the sub-agent */
    message: string;
    /** Whether to terminate the parent agent after sub-agent completes */
    terminateAfter: boolean;
    /**
     * The ID of this sub-agent's earlier run that ended with a question to this agent;
     * set it only to answer that question; the framework resumes that run (its payload,
     * its question, then your message).
     */
    resumeRunId?: string;
    /**
     * Optional configuration preset of the target sub-agent, by name (or display name).
     * Overrides the relationship's default `ConfigurationPresetID` and the parent's `configurationId`.
     */
    presetName?: string;
    /** The native tool call (ChatToolCall.id) this dispatch answers — set only on native turns. */
    toolCallId?: string;
    /** Optional template parameters for sub-agent invocation */
    templateParameters?: Record<string, string>;
    /**
     * Context data passed to the sub-agent by the parent agent.
     * This context flows through the entire execution hierarchy,
     * allowing sub-agents to access runtime-specific configuration,
     * environment settings, and shared state from their parent agents.
     * Optional because AI determines sub-agent invocation, context comes from execution params.
     */
    context?: TContext;
}

/**
 * Why BaseAgent's `filterAvailableSkills` hook is being asked. `catalog` is the set the model is
 * OFFERED (the auto-activatable skills rendered into the prompt); `auto-activation` is a
 * model-initiated Skill step being validated or executed; `requested` is a user's explicit
 * `/skill` request arriving through `ExecuteAgentParams.requestedSkillIDs`.
 */
export type SkillAvailabilityPurpose = 'catalog' | 'auto-activation' | 'requested';

/**
 * A skill the agent's response requested be activated (by catalog name — the agent only
 * ever sees name + description in its prompt, per progressive disclosure).
 */
export type AgentSkillActivationRequest = {
    /** Name of the skill (MJ: AI Skills.Name) to activate */
    name: string;
    /**
     * Brief agent-stated rationale for why this skill is being activated. Optional — supplied
     * by the LLM when it self-activates a skill mid-run, and carried through to the run step's
     * {@link AgentSkillInvocation} record for observability. User-requested activations
     * (/skill mentions) don't carry a reason.
     */
    reason?: string;
}

/**
 * One skill's involvement in an agent run step, recorded in `AIAgentRunStep.Skills`
 * (a JSON array of these, or null when no skills are in play). This is the observability
 * contract for skills: every step touched by a skill records WHICH skill, HOW it entered
 * the run, and the PROVENANCE OF AUTHORITY that admitted it.
 *
 * Population rules (implemented in BaseAgent):
 * - **Skill steps** record the activation(s) that step performed (with {@link Reason} when
 *   agent-initiated).
 * - **Prompt steps** record the full set of skills in effect for that turn, so prompt
 *   injection is always visible.
 * - **Actions / Sub-Agent steps** record the skill(s) through which the executed tool
 *   became available; null/absent means the tool was a native agent grant.
 *
 * The canonical JSON-type interface for CodeGen lives at
 * `metadata/entities/JSONType-interfaces/AgentSkillInvocation.ts` — keep the two in sync.
 */
export type AgentSkillInvocation = {
    /** ID of the activated skill (MJ: AI Skills.ID) */
    SkillID: string;
    /** Name of the activated skill at activation time */
    SkillName: string;
    /** How the skill entered the run: explicit user request (/skill mention) or agent self-activation */
    ActivationType: 'requested' | 'auto';
    /** The gate values that admitted this skill — the provenance of authority */
    Provenance: AgentSkillInvocationProvenance;
    /** Agent-stated rationale (only for ActivationType='auto', from skillActivations[].reason) */
    Reason?: string;
}

/**
 * The gate values in effect when a skill was admitted to a run — recorded so an auditor can
 * see exactly which configuration allowed the activation, even if the configuration has
 * since changed.
 */
export type AgentSkillInvocationProvenance = {
    /** The agent's AcceptsSkills value at activation ('All' or 'Limited' — 'None' can never activate) */
    AgentAcceptsSkills: string;
    /** The skill's ActivationMode at activation ('Auto' | 'RequestedOnly') */
    SkillActivationMode: string;
    /** The agent's SkillActivationMode at activation ('Auto' | 'RequestedOnly') */
    AgentSkillActivationMode: string;
    /** Who pulled the trigger: the user's /skill request or the agent's own decision */
    RequestedBy: 'user-request' | 'agent-decision';
}

/**
 * How the framework should persist a step's payload as an artifact. Set by the agent — the only
 * party that knows whether the payload is a finished deliverable, a draft awaiting feedback, or a
 * plan proposal. When absent, `AgentRunner.ProcessAgentArtifacts` applies its legacy priority chain
 * (run's sourceArtifactId → previous artifact on the message → new artifact), so existing agents are
 * unaffected.
 *
 * Precedence: caller `createArtifacts=false` → agent `ArtifactCreationMode='Never'` → this directive
 * → legacy chain. The two vetoes still win.
 * @since 6.1.0
 */
export type ArtifactDirective = {
    /**
     * - 'create-new': create a new artifact (version 1) even when the run carries a sourceArtifactId.
     * - 'version-source': add a version to `targetArtifactId`, else to the run's sourceArtifactId,
     *   else fall back to the legacy chain.
     * - 'suppress': create or version nothing for this step — not the payload artifact, and not the
     *   artifacts that would wrap the step's generated files or media. (The run's media audit rows
     *   are still written; suppression governs what the user is shown, not lineage.)
     *
     * An unrecognized value is treated as no directive at all — not merely as no targeting — and
     * logged. `name` and `description` are discarded with it: a `behavior` this consumer cannot
     * parse means the producer disagrees with it about the wire format, which is no basis for
     * trusting the object's other fields.
     */
    behavior: 'create-new' | 'version-source' | 'suppress';
    /**
     * Artifact to version when behavior is 'version-source' and it differs from the run's sourceArtifactId.
     *
     * This is model output, so the framework does not take it on trust. It is honored only if it is
     * a UUID-shaped string naming an artifact that exists AND that the run's user either owns or
     * holds an explicit `CanEdit` grant on. Any of those failing logs and falls back to the run's
     * `sourceArtifactId`, then to the legacy chain — a named target can never widen what the user
     * is already allowed to write.
     */
    targetArtifactId?: string;
    /**
     * Name for an artifact this step CREATES. Applies whenever the step creates a new artifact
     * header — 'create-new', and equally the legacy fallback when no previous artifact was found —
     * and is ignored when an existing artifact is versioned, which keeps the name it already has.
     *
     * Trimmed, and clamped to the column's 255 characters rather than rejected, so an over-long
     * model-written title costs a truncation instead of the whole artifact. When supplied, it also
     * takes precedence over the name attribute extracted from the first version's content.
     */
    name?: string;
    /** Description for an artifact this step creates. Same applicability as {@link name}. */
    description?: string;
};

/** A native call to one of an agent's own tools, as the loop carries it from the turn to execution. */
export interface AgentToolCallRequest {
    /** The provider's call id, answered by the call's tool result. */
    toolCallId: string;
    /** The declared tool name. */
    toolName: string;
    /** The parsed arguments the model sent. */
    arguments: Record<string, unknown>;
}

/**
 * Maximum number of agent-to-agent handoffs allowed within a single user turn.
 * Shared across `BaseAgent` handoff validation/execution and messaging adapters.
 */
export const MAX_HANDOFF_HOPS = CODE_FALLBACK_LIMITS.ResourceGuards.MaxHandoffHops;

/** Resolves the effective handoff hop ceiling from `LimitsConfigResolver.Instance`. */
export function GetMaxHandoffHops(): number {
    return LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxHandoffHops;
}

/**
 * Request emitted by an agent to transfer the conversation turn to another agent (`step === 'Handoff'`).
 * The target agent runs as itself in the same conversation rather than as a nested sub-agent.
 */
export type AgentHandoffRequest = {
    /** Name of the target agent to transfer the conversation to. */
    agentName: string;
    /** Self-contained brief carrying the context and requirements the target agent needs to handle the turn. */
    brief: string;
    /** Explanation of why the source agent is transferring the turn to the target agent. */
    reason: string;
};

/**
 * Outcome recorded when a run ends with a `'Handoff'` step, read by the host to execute the transfer.
 */
export type AgentHandoffResult = {
    /** Resolved ID of the target agent receiving the handoff. */
    targetAgentId: string;
    /** Canonical Name of the target agent receiving the handoff. */
    targetAgentName: string;
    /** ID of the source agent that initiated the handoff. */
    sourceAgentId: string;
    /** Self-contained brief passed from the source agent to the target agent. */
    brief: string;
    /** Explanation of why the turn was transferred. */
    reason: string;
    /** ID of the recorded `AIAgentRunStep` row (`StepType = 'Handoff'`). */
    runStepId: string;
};

/**
 * Represents the next step determination from an agent type.
 * 
 * Agent types analyze the output of prompt execution and determine what should
 * happen next in the agent workflow. This type encapsulates that decision along
 * with any necessary context for the determined action.
 * 
 * @template P - Type of the payload value, allowing flexibility in the type of data returned
 * @template TContext - Type of the context object used for sub-agent requests.
 *                      This ensures type safety when passing context to sub-agents.
 *                      Defaults to any for backward compatibility.
 */
/**
 * All 14 built-in next-step keys recognized by `BaseAgent` and `AgentStepTypeRegistry`.
 * Combines the terminal `MJAIAgentRun.FinalStep` values with non-terminal control steps.
 */
export type BuiltInAgentNextStepKey =
    | NonNullable<MJAIAgentRunEntityExtended['FinalStep']>
    | 'Skill'
    | 'Plan'
    | 'Tasks'
    | 'Handoff'
    | 'ClientTools'
    | 'Decision';

/**
 * Next-step key emitted by an agent type or custom pluggable step handler.
 * Preserves IDE autocomplete for all 14 built-in keys while accepting OpenApp step keys
 * registered in `MJ: AI Agent Step Types` / `AgentStepTypeRegistry` without cast hacks.
 */
export type AgentNextStepKey = BuiltInAgentNextStepKey | (string & {});

/**
 * Converts a runtime {@link AgentNextStepKey} into a valid schema-backed
 * `MJAIAgentRun.FinalStep` value (`null` for custom/non-terminal step keys).
 */
export function ToAgentRunFinalStep(
    step: AgentNextStepKey | null | undefined
): MJAIAgentRunEntityExtended['FinalStep'] {
    switch (step) {
        case 'Actions':
            return 'Actions';
        case 'Chat':
            return 'Chat';
        case 'Failed':
            return 'Failed';
        case 'ForEach':
            return 'ForEach';
        case 'Retry':
            return 'Retry';
        case 'Sub-Agent':
            return 'Sub-Agent';
        case 'Success':
            return 'Success';
        case 'While':
            return 'While';
        default:
            return null;
    }
}

export type BaseAgentNextStep<P = any, TContext = any> = {
    /** Whether to terminate the agent execution after this step */
    terminate: boolean;
    /**
     * The determined next step:
     * - 'success': The agent has completed its task successfully
     * - 'failed': The agent has failed to complete its task
     * - 'retry': The agent should re-run to either:
     *   a) Process new results from completed actions or sub-agents
     *   b) Retry after a failure condition
     *   c) Continue processing with updated context
     *   d) Process after expanding a compacted message (when messageIndex is set)
     * - 'sub-agent': The agent should spawn a sub-agent to handle a specific task
     * - 'actions': The agent should perform one or more actions using the Actions framework
     * - 'chat': The agent needs to communicate with the user before proceeding
     * - 'Skill' / 'Plan': non-terminal steps (like 'ClientTools') that never conclude a run, so
     *   they are NOT part of the generated `MJAIAgentRun.FinalStep` union below. Use an explicit
     *   `'Skill' as typeof nextStep.step` / `'Plan' as typeof nextStep.step` assertion at
     *   assignment/switch sites, mirroring the existing 'ClientTools' pattern.
     * - 'Decision': non-terminal in the same way. Runs {@link decisions} as `Decision` run steps with
     *   no LLM turn, and returns a 'Retry' carrying {@link decisionResults}. A Flow agent's Decision
     *   step emits it.
     * - 'Handoff': detaches by recording a `Handoff` run step, storing {@link AgentHandoffResult} on
     *   `ExecuteAgentResult.handoff`, and concluding the source agent's run with `'Success'`. Use
     *   `'Handoff' as typeof nextStep.step` at assignment and switch sites.
     *
     * Note: To expand a compacted message, set step to 'Retry', set messageIndex to the message to expand,
     * and optionally set expandReason to explain why expansion is needed. The framework will expand the message
     * and then continue with the retry.
     */
    step: AgentNextStepKey;
    /** Optional foreign key referencing `MJ: AI Agent Step Types` when executing a registered/custom step type. */
    stepTypeID?: string;
    /** Optional structured input payload carried for custom pluggable step handlers. */
    customStepData?: Record<string, unknown>;
    /** Result from the prior step, useful for retry or sub-agent context */
    priorStepResult?: any;
    /** 
     * Payload change request from the agent.
     * Framework will apply these changes to the previous payload to create the new state.
     * This approach ensures safe state mutations and prevents data loss from LLM truncation.
     */
    payloadChangeRequest?: AgentPayloadChangeRequest<P>;
    /**
     * When true on a rejected `Retry` or `Failed` step returned by a validator, any pending or
     * held `payloadChangeRequest` from this turn is discarded rather than held for future
     * completion attempts, and any native payload tool call on the turn is answered as rejected.
     */
    discardHeldCompletionChange?: boolean;
    /** 
     * The payload that was passed into this step execution.
     * Useful for debugging and understanding what state the agent was working with.
     * @deprecated Use payloadChangeRequest instead for state mutations
     */
    previousPayload?: P;
    /**
     * This represents the new payload after the step was executed after the payloadChangeRequest is applied.
     */
    newPayload?: P;
    /** Error message when step is 'failed' */
    errorMessage?: string;
    /** Reason for retry when step is 'retry' (e.g., "Processing action results", "Handling error condition") */
    retryReason?: string;
    /** Instructions for the retry attempt, including any new context or results */
    retryInstructions?: string;
    /** Sub-agent details when step is 'sub-agent' */
    subAgent?: AgentSubAgentRequest<TContext>;
    /** Multiple sub-agents executing in parallel when step is 'sub-agent' */
    subAgents?: AgentSubAgentRequest<TContext>[];
    /** Array of actions to execute when step is 'actions' */
    actions?: AgentAction[];
    /**
     * The model's own turn when this step was derived from native tool calls. The loop replays
     * it into history (once per turn) before answering the calls with tool-result turns, because
     * every provider requires the assistant's call turn to precede the results.
     */
    nativeTurn?: {
        /** The model's text on the turn, if any (narration; never an envelope on this path). */
        text: string;
        /** Every call the model made, ids included, in order. */
        toolCalls: ChatToolCall[];
        /** Whether results go back as native tool-result turns — the runner's recorded decision. */
        sendResultsNatively: boolean;
        /**
         * The provider's reasoning blocks from the turn, replayed with the call turn so the model
         * keeps its reasoning across the tool loop. Opaque to the loop.
         */
        reasoning?: ChatReasoningBlock[];
    };
    /** On the payload-only Retry, the call id of the `payload_change_request` being answered. */
    payloadToolCallId?: string;
    /**
     * When a native loop step-transition tool (`run_foreach`, `run_while`, `run_pipeline`,
     * `activate_skill`, `submit_task_graph`, `handoff_conversation`, `submit_plan`,
     * `run_client_tools`, `expand_message`) initiated this step, carries the tool call's
     * identity so step execution answers it with a `tool_result` block rather than leaving it unanswered.
     */
    stepToolCall?: { toolCallId: string; toolName: string };
    /**
     * Native calls to the agent's own tools on this turn, in the order the model made them. The
     * loop runs them before the step itself, each as a `Tool` run step, and answers each call with
     * its result. Can accompany any step a tool-call turn produces.
     */
    agentToolCalls?: AgentToolCallRequest[];
    /**
     * Native calls on this turn the loop chose not to run, each answered with an error result
     * carrying its reason, so the model can make the call again on a later turn.
     */
    declinedToolCalls?: Array<{ toolCallId: string; toolName: string; reason: string }>;
    /** Message to send to user when step is 'chat' */
    message?: string;
    /**
     * Optional response form to collect structured user input.
     * When present, the UI will render appropriate input controls based on question types.
     * Use for collecting information from users during agent execution.
     * @since 2.116.0
     */
    responseForm?: AgentResponseForm;
    /**
     * Optional actionable commands shown as clickable buttons/links.
     * Typically used after completing work to provide easy navigation to created/modified resources.
     * @since 2.116.0
     */
    actionableCommands?: ActionableCommand[];
    /**
     * Optional automatic commands executed immediately when received.
     * Used for refreshing data, showing notifications, and updating UI state.
     * @since 2.116.0
     */
    automaticCommands?: AutomaticCommand[];
    /**
     * Optional per-step artifact handling for `newPayload`. See {@link ArtifactDirective}.
     * Absent ⇒ AgentRunner's legacy artifact priority chain.
     * @since 6.1.0
     */
    artifactDirective?: ArtifactDirective;
    /**
     * Artifact type ID (`MJ: Artifact Types.ID`) to use when persisting this step's payload as an
     * artifact. Propagated on `ParentID` child (and folded 1-node task-graph) `Sub-Agent` steps
     * when terminating the parent run — preferring the child's `payloadArtifactTypeID`, else the
     * child agent's `DefaultArtifactTypeID` (unless `ArtifactCreationMode === 'Never'`) — so a
     * router/orchestrator whose own `DefaultArtifactTypeID` differs from the specialist's does not
     * overwrite the specialist's artifact type. Not stamped on `AgentRelationships` related-agent
     * merges (where the payload retains the parent's shape) or parallel `subAgents` fan-out.
     */
    payloadArtifactTypeID?: string;
    /** Index of the message to expand when step is 'expand-message' */
    messageIndex?: number;
    /** Reason for expanding the message when step is 'expand-message' */
    expandReason?: string;
    /** Optional, reasoning information from the agent */
    reasoning?: string;
    /** Optional confidence level in the decision (0.0 to 1.0) */
    confidence?: number;
    /** ForEach operation details when step is 'ForEach' (v2.112+) */
    forEach?: ForEachOperation;
    /** While operation details when step is 'While' (v2.112+) */
    while?: WhileOperation;
    /**
     * Scratchpad changes from the agent's response.
     * Processed inline (zero turn cost) alongside payload changes.
     * @since 2.46.0
     */
    scratchpad?: AgentScratchpad;
    /**
     * Decision requests from the agent's response.
     * Processed inline (zero turn cost) alongside payload and scratchpad changes.
     * Results are injected into the next turn's conversation.
     *
     * On a `'Decision'` step these are the step's own requests instead, and their results come back
     * on {@link decisionResults} rather than into the conversation.
     */
    decisions?: AgentDecisionRequest[];
    /**
     * The decision prompt a `'Decision'` step's {@link decisions} run on, by name. Omitted means
     * `Default Decision`.
     */
    decisionPromptName?: string;
    /**
     * The results of a `'Decision'` step's {@link decisions}, on the `'Retry'` BaseAgent returns once
     * it has run them.
     *
     * These go back to the agent type, which routes on them, rather than to a model. So each Choice's
     * and Score's answer keeps its whole distribution in `probabilities` (the shape of
     * `TaskGraphDecisionAnswer`), which a path condition may read.
     */
    decisionResults?: AgentDecisionResult[];
    /**
     * Artifact tool calls from the agent's response.
     * Each entry identifies an artifact and the tool to execute against it.
     * Processed inline (zero turn cost) alongside payload and scratchpad changes.
     */
    artifactToolCalls?: { artifactId: string; tool: string; input: Record<string, unknown> }[];
    /**
     * Conversation-history retrieval tool calls from the agent's response — page exact
     * stored messages back in by their persisted Sequence handles, or search history.
     * Processed inline (zero turn cost) alongside artifact tool calls; only honored
     * when the run has a conversationId.
     * NOTE: structural duplicate of ConversationToolCall in @memberjunction/ai-agents
     * (CorePlus sits below Agents and cannot import from it), mirroring how
     * artifactToolCalls duplicates ArtifactToolCall above.
     */
    conversationToolCalls?: { tool: string; input: Record<string, unknown> }[];
    /**
     * In-flight memory search & graph expansion tool calls from the agent's response.
     * Processed inline (zero turn cost) alongside conversation tool calls; only honored
     * when the agent has `AllowInFlightMemorySearch` enabled (Wave 6 / Slice 6.3).
     */
    memoryToolCalls?: { tool: string; input: Record<string, unknown> }[];
    /**
     * Durable memory writes from the agent's response. Each entry records a
     * fact/preference that persists across runs as a provisional agent note.
     * Processed inline (zero turn cost) alongside artifact tool calls; only
     * honored when the agent has AllowMemoryWrite enabled.
     * NOTE: structural duplicate of MemoryWriteRequest in @memberjunction/ai-agents
     * (CorePlus sits below Agents and cannot import from it), mirroring how
     * artifactToolCalls duplicates ArtifactToolCall above.
     */
    memoryWrites?: { note: string; type: 'Preference' | 'Context'; scopeHint?: 'user' | 'agent' }[];
    /**
     * A tool pipeline from the agent's response. Chains tool invocations server-side so
     * intermediate outputs never enter the context window — only the final step's output is
     * returned to the agent. Processed inline (zero turn cost) alongside artifact tool calls.
     */
    pipeline?: AgentPipelineRequest;
    /**
     * Media outputs to promote to the agent's final outputs.
     * When set, these media items will be added to the agent's mediaOutputs collection
     * and stored in AIAgentRunMedia.
     * @since 3.1.0
     */
    promoteMediaOutputs?: MediaOutput[];
    /**
     * Client-side tools to execute when step is 'ClientTools'.
     * Each invocation maps to a registered ClientToolMetadata by Name.
     */
    clientTools?: AgentClientToolInvocation[];
    /**
     * Skills to activate when step is 'Skill'. Each activation appends the skill's Instructions
     * to context and enables its bundled Actions/sub-agents for the remainder of the run — it
     * does not spawn a nested agent run.
     */
    skillActivations?: AgentSkillActivationRequest[];
    /**
     * The plan text when step is 'Plan' (Plan Mode). Presented to the human for approval/edit
     * via the standard response-form HITL flow before the agent may execute Actions/Sub-Agents.
     */
    planDetails?: { plan: string };
    /**
     * The emitted task graph, set whenever a Loop agent produced one — whether it was dispatched
     * (`step === 'Tasks'`) or constant-folded into an in-run `'Sub-Agent'` call (D9).
     *
     * **The fold is recorded, not silent.** The `TaskGraph` run step is written for every emitted
     * graph, so run forensics show why a graph did or did not reach the dispatcher; a user who
     * edits a two-node graph down to one can read the durability change off the run record instead
     * of inferring it; and Save as Workflow (D17) attaches to the recorded spec, which makes the
     * single-node case — the shape most likely to be worth promoting — promotable like any other.
     */
    taskGraph?: {
        spec: TaskGraphSpec;
        /** True when the graph was flattened to an in-run sub-agent call rather than dispatched. */
        folded: boolean;
        /** Why it folded. Absent when it did not. */
        foldReason?: string;
    };
    /**
     * Request to transfer the conversation turn to another agent when `step` is `'Handoff'`.
     * Records a `Handoff` run step and terminates the current agent run with `Success` so the
     * host can invoke the target agent in the same conversation.
     */
    handoff?: AgentHandoffRequest;
    /**
     * When true, the agent should terminate after executing the current step.
     * Used by ClientTools: the main loop needs `terminate: false` so it continues
     * to dispatch the tool execution, but `executeClientToolsStep` checks this
     * to decide whether to return Success or continue to another prompt.
     */
    terminateAfterExecution?: boolean;
    /**
     * Conditional completion gate for Actions or Sub-Agent steps.
     * When present, if all questions evaluate to a probability >= threshold after the step completes,
     * the run finishes immediately with `finishIf.message` at zero extra turn cost.
     */
    finishIf?: AgentFinishIf;
}

/**
 * Result returned from executing an AI Agent with comprehensive execution history.
 *
 * This result structure provides complete visibility into the agent's execution flow,
 * including all prompts executed, actions taken, sub-agents invoked, and decisions made.
 * The agentRun property contains the full execution history with all steps.
 *
 * @template P - Generic type parameter for payload value, allowing flexibility in the type of data returned by the agent
 */
export type ExecuteAgentResult<P = any> = {
    /** Whether the agent execution was successful */
    success: boolean;
    /**
     * Transport-level failure text when {@link agentRun} is missing (lost WebSocket,
     * fire-and-forget timeout). Prefer `agentRun.ErrorMessage` when the run exists.
     */
    errorMessage?: string;
    /**
     * True when the fire-and-forget mutation returned an ACK before the transport
     * died (server has the run). False when the request never left the browser.
     * Undefined when the caller does not know.
     */
    requestAcknowledged?: boolean;
    /** Optional payload returned by the agent */
    payload?: P;
    /**
     * The agent run entity with full execution history.
     * - Use agentRun.ErrorMessage for error details
     * - Use agentRun.Status === 'Cancelled' to check if cancelled
     * - Use agentRun.CancellationReason for cancellation reason
     * - Use agentRun.Steps for the execution step history
     */
    agentRun: MJAIAgentRunEntityExtended;
    /**
     * The artifact type ID for the returned payload.
     * This identifies what type of artifact the payload represents (e.g., JSON, Markdown, HTML).
     * Used by UI to determine how to render the payload and which extract rules to apply.
     * If not specified, falls back to the agent's default artifact type configuration.
     */
    payloadArtifactTypeID?: string;
    /**
     * Optional response form to collect structured user input.
     * When present, the UI will render appropriate input controls based on question types.
     * Populated from the agent's final step.
     * @since 2.116.0
     */
    responseForm?: AgentResponseForm;
    /**
     * Optional actionable commands shown as clickable buttons/links.
     * Typically used after completing work to provide easy navigation to created/modified resources.
     * Populated from the agent's final step.
     * @since 2.116.0
     */
    actionableCommands?: ActionableCommand[];
    /**
     * Optional automatic commands executed immediately when received.
     * Used for refreshing data, showing notifications, and updating UI state.
     * Populated from the agent's final step.
     * @since 2.116.0
     */
    automaticCommands?: AutomaticCommand[];
    /**
     * Artifact handling requested by the agent's final step. See {@link ArtifactDirective}.
     * Populated from the agent's final step.
     * @since 6.1.0
     */
    artifactDirective?: ArtifactDirective;
    /**
     * Optional memory context that was injected into the agent execution.
     * Includes the notes and examples that were retrieved and used for context.
     */
    memoryContext?: {
        notes: any[]; // MJAIAgentNoteEntity[] - using any to avoid circular dependency
        examples: any[]; // MJAIAgentExampleEntity[] - using any to avoid circular dependency
    };

    /**
     * Multi-modal outputs generated by the agent.
     * Contains media that the agent explicitly promoted to its outputs.
     * All media items are persisted by default (flows through `AgentRunner` to
     * `AIAgentRunMedia` + `ConversationDetailAttachment`, then auto-paired to
     * `MJ: Artifact Versions` via the server-side hook).
     *
     * Media items with `refId` are used for placeholder resolution (`${media:xxx}`)
     * in structured payload / actionable commands.
     * Sub-agents return their mediaOutputs to parents for bubbling up.
     *
     * @since 3.1.0
     */
    mediaOutputs?: MediaOutput[];

    /**
     * File outputs (PDF, Excel, Word, etc.) produced by file-generation actions during this run.
     * Collected by BaseAgent during action execution and processed by AgentRunner into
     * MJ: Artifacts (ContentMode='File') after the run completes.
     *
     * Unlike mediaOutputs (which are injected into the LLM conversation as multimodal content),
     * file outputs are archived as versioned artifacts and never sent to the LLM.
     * Sub-agents bubble their fileOutputs up to the parent for unified artifact creation.
     *
     * @since 5.22.0
     */
    fileOutputs?: FileOutputRef[];

    /**
     * When a Chat step fires, BaseAgent creates a persistent AIAgentRequest row and
     * returns the new record's ID here. Callers use this to:
     * - Send notifications to the assigned user
     * - Track conversation-request sync (resolver marks the request as Responded when the user replies)
     * - Deep-link into the Agent Requests dashboard
     *
     * Null/undefined when the agent did not terminate on a Chat step.
     * @since 5.12.0
     */
    feedbackRequestId?: string;

    /**
     * The untrusted and semi-trusted sources this run ingested, when there were any. A parent run
     * folds these into its own taint when the sub-agent step completes, so a run that delegated web
     * search is as tainted as one that searched itself.
     */
    taintedSources?: AgentTaintedSource[];

    /**
     * Populated when the run concluded with a `'Handoff'` step. Carries the resolved target agent
     * and brief so the conversation host can execute the transfer in the same conversation.
     */
    handoff?: AgentHandoffResult;

    /**
     * The resolved FileStorageAccount ID for file artifact storage, determined during
     * agent execution via the hierarchical resolution chain:
     * Runtime → Agent → Category tree → Type → system fallback.
     *
     * Used by AgentRunner to route file artifact uploads to the correct storage account.
     * Null when no storage account could be resolved (e.g., no accounts configured).
     * @since 5.24.0
     */
    resolvedStorageAccountId?: string;

    /**
     * Collaborative governed `MJ: Artifacts` (Docs, Slides, Sheets, Whiteboards) created,
     * synthesized, or mutated mid-run via `artifact_tool` or `GovernedArtifactService` actions.
     * Ensures `AgentRunner` and realtime delegation link these artifacts even when `payload` is empty.
     */
    touchedArtifacts?: GovernedRunArtifactSummary[];

    /**
     * Structured diagnostic snapshot of the resolved 5-tier limits and tier provenance
     * active for this agent run.
     */
    limitsSnapshot?: LimitsDiagnosticsSnapshot;

    /**
     * True when the run paused non-destructively (e.g. budget exhaustion or progress stall)
     * awaiting human approval/extension to resume.
     */
    paused?: boolean;

    /**
     * True when a non-destructive pause was triggered and its safe-point checkpoint is retained
     * in memory awaiting storage recovery to persist `Status = 'Paused'`.
     */
    pausePersistencePending?: boolean;

    /**
     * Categorized reason the run paused non-destructively.
     */
    pausedReason?: RunawayPauseReason;

    /**
     * Persisted resumable checkpoint captured at pause time.
     */
    runawayCheckpoint?: RunawayCheckpointState;

    /**
     * Budget breach details when paused due to dollar or wall-clock budget exhaustion.
     */
    budgetBreach?: BudgetBreachDetail;

    /**
     * Latest deterministic progress detector (and optional fast judge) evaluation result.
     */
    progressEvaluation?: ProgressEvaluationResult;

    /**
     * ID of the `MJ: User Notifications` record emitted to notify the run owner of pause.
     */
    ownerNotificationId?: string;

    /**
     * Optional ID of the `MJ: AI Agent Requests` record created for human pause approval.
     */
    approvalRequestId?: string;

    /**
     * Structured whole-workflow or root-tree limit-exceeded diagnostics populated when execution
     * halts or pauses due to a USD cost, wall-clock duration, token, or step ceiling breach.
     */
    limitExceeded?: WorkflowBudgetBreachDiagnostic;
}

/**
 * Summary of a governed `MJ: Artifacts` record touched during an agent run via workspace tools
 * or governed CoreActions. Carried on {@link ExecuteAgentResult.touchedArtifacts} so conversation
 * detail links and realtime delegation channels can surface collaborative Docs/Slides/Sheets.
 */
export interface GovernedRunArtifactSummary {
    /** `MJ: Artifacts` primary key UUID. */
    ArtifactID: string;
    /** Latest `MJ: Artifact Versions` primary key UUID produced or updated during the run. */
    ArtifactVersionID: string;
    /** Monotonic version number corresponding to {@link ArtifactVersionID}. */
    VersionNumber: number;
    /** Display name of the artifact. */
    Name: string;
    /** Canonical `MJ: Artifact Types` Name (e.g. `'Markdown Document'`, `'Presentation'`, `'Excel Spreadsheet'`). */
    ArtifactTypeName: string;
    /** Optional `DriverClass` from `MJ: Artifact Types` (used for channel partitioning). */
    DriverClass?: string;
    /** Highest-precedence operation performed on this artifact during the run. */
    Operation: 'created' | 'mutated' | 'synthesized';
}

/**
 * The decision made about what to do next after a step completes.
 * 
 * This captures not just what was decided, but why it was decided and what
 * will happen next, providing transparency into the agent's decision-making.
 */
export type NextStepDecision = {
    /** The next step type that was decided */
    decision: BaseAgentNextStep['step'];
    /** Human-readable explanation of why this decision was made */
    reasoning?: string;
    /** Details about what will be executed next (if not terminating) */
    nextStepDetails?: NextStepDetails;
}

/**
 * Details about what will be executed in the next step.
 * 
 * Union type that provides specific information based on the type of next step,
 * enabling proper preparation and execution of the subsequent operation.
 */
export type NextStepDetails <P = any> = 
    | { type: 'Prompt'; promptId: string; promptName: string; payload?: P }
    | { type: 'Actions'; actions: AgentAction[]; payload?: P }
    | { type: 'Sub-Agent'; subAgent?: AgentSubAgentRequest; subAgents?: AgentSubAgentRequest[]; payload?: P }
    | { type: 'Retry'; retryReason: string; retryInstructions: string; payload?: P }
    | { type: 'Chat'; message: string; payload?: P }
    | { type: 'Complete'; payload?: P };


/**
 * Callback function type for agent execution progress updates
 */
export type AgentExecutionProgressCallback = (progress: {
    /** Current step in the agent execution process */
    step: 'initialization' | 'validation' | 'prompt_execution' | 'action_execution' | 'subagent_execution' | 'decision_processing' | 'finalization';
    /** @deprecated Progress percentage (0-100) - Use metadata.stepCount instead for actual progress tracking */
    percentage?: number;
    /** Human-readable status message */
    message: string;
    /** Additional metadata about the current step. Use metadata.stepCount for accurate step tracking. */
    metadata?: Record<string, unknown>;
    /** When this progress message should be displayed */
    displayMode?: 'live' | 'historical' | 'both';
}) => void;

/**
 * Callback function type for streaming content updates during agent execution
 */
export type AgentExecutionStreamingCallback = (chunk: {
    /** The content chunk received */
    content: string;
    /** Whether this is the final chunk */
    isComplete: boolean;
    /** Which step is producing this content */
    stepType?: 'prompt' | 'action' | 'subagent' | 'chat';
    /** Specific step entity ID producing this content */
    stepEntityId?: string;
    /** Model name producing this content (for prompt steps) */
    modelName?: string;
    /**
     * Content discriminator for chat-client rendering. `'final-response'` marks chunks
     * that are deltas of the user-facing final reply — safe for the conversation client
     * to accumulate and render into the message bubble as they arrive. Chunks WITHOUT a
     * kind are raw prompt output (e.g. a Loop agent's streamed JSON turn envelope) and
     * are not rendered by the conversation client. Emitters that compose the final
     * answer as plain prose (outside the turn envelope) set this on their compose
     * stream; future kinds (e.g. inter-turn progress narration) extend this union.
     */
    kind?: 'final-response';
}) => void;

/**
 * An input artifact attached to an agent run. Surfaced to the agent via the
 * artifact tool manifest and reached through artifact tool calls (json_path,
 * json_search, etc.) rather than inlined into the prompt.
 *
 * This is the typed contract for `ExecuteAgentParams.inputArtifacts`. Lives in
 * core-plus rather than ai-agents so callers (AgentRunner, base-agent, external
 * orchestrators) can construct params without importing the runtime package.
 */
export interface InputArtifact {
    name: string;
    typeName: string;
    content: string | Buffer;
    /** Optional MJ: Artifacts record ID (UUID) when backed by a persisted artifact. */
    artifactId?: string;
    /** Optional MJ: Artifact Versions record ID (UUID) when backed by a persisted artifact version. */
    versionId?: string;
    /** Optional 1-based version number on the parent artifact (e.g., 1, 2, 3). */
    versionNumber?: number;
    /** Optional human-readable description of the artifact or version. */
    description?: string;
    /** MIME type of the artifact content (e.g., 'application/pdf').
     *  Populated for file-backed artifacts from ArtifactVersion.MimeType. */
    mimeType?: string;
    /** Optional: class name from ArtifactType.ToolLibraryClass metadata.
     *  When set, used for plugin-based resolution via ClassFactory. */
    toolLibraryClass?: string;
    /** Optional annotation surfaced verbatim on the artifact's manifest entry
     *  (e.g. "configured for Inline but exceeds inline size cap; delivered via
     *  tools"). Lets the resolver communicate routing decisions to the LLM. */
    annotation?: string;
    /** Resolved DefaultDeliveryMode for this artifact's type. When 'ToolsOnly',
     *  the agent reaches the content via tool calls and we MUST NOT also offer
     *  it as a native file input (otherwise we double-deliver: 1 MB JSON would
     *  go through both the tool manager AND the native-file-input text fallback,
     *  leaking the full content into the prompt). */
    deliveryMode?: 'Inline' | 'ToolsOnly';
    /** Per-instance override that forces ToolsOnly regardless of type default. */
    forceToolsOnly?: boolean;
    /** Optional output trust classification when the artifact originated from an action or external source. */
    trustLevel?: ActionOutputTrustLevel;
    /** Provenance identifier (e.g. `'action:Web Search'`) used when wrapping untrusted tool reads. */
    sourceName?: string;
}

/**
 * How a run's audience bounds what the run may show. See {@link ExecuteAgentParams.Audience}.
 * - `'Caller'` — the caller's own reach, exactly as if no audience were set. `UserIDs` must be empty.
 * - `'Intersection'` — only what the caller **and** every user in `UserIDs` may see.
 * - `'ScopeCommonReach'` — structural common-reach mode: the host asserts the run scope
 *   (`PrimaryScopeEntityName` / `PrimaryScopeRecordID` / `SecondaryScopes` / `SearchScopeIDs`)
 *   is already the common reach of all readers, enabling O(1) startup without enumerating `UserIDs`
 *   while keeping all audience restrictions (classification, tool/artifact boundaries, policy checks)
 *   unconditionally enforced.
 *
 * Union, anchor and narrowing modes are not offered: a run bounded by a shared record or a tenant
 * uses `PrimaryScope*` / `SecondaryScopes`.
 *
 * @since 6.2.0
 */
export type AgentAudienceMode = 'Caller' | 'Intersection' | 'ScopeCommonReach';

/**
 * Caller-only audience (`Mode: 'Caller'`): behaves as if no audience were set.
 */
export interface AgentCallerAudience {
    /** Caller-only reach. */
    Mode: 'Caller';
    /** Must be absent or empty for `'Caller'`. */
    UserIDs?: string[];
}

/**
 * Enumerated-reader audience (`Mode: 'Intersection'`): only what the caller and every user in
 * `UserIDs` may see.
 */
export interface AgentIntersectionAudience {
    /** Enumerated intersection reach. */
    Mode: 'Intersection';
    /**
     * `MJ: Users` IDs of everyone besides the caller who will see the output — for a shared
     * conversation, its other participants. Required and non-empty, with no blank entry, for
     * `'Intersection'`. Listing the caller, or an ID twice, is harmless. Each ID must name an
     * existing user: a run whose audience names an unknown ID is refused.
     */
    UserIDs: string[];
}

/**
 * Structural common-reach audience (`Mode: 'ScopeCommonReach'`): the host asserts the run scope
 * is already the common reach of every eligible reader. Starts in O(1) time without enumerating
 * or hydrating a reader `UserIDs` list while unconditionally enforcing all audience restrictions.
 *
 * Explicitly distinct from `{ Mode: 'Intersection', UserIDs: [] }`, which remains fail-closed
 * and rejected so an empty enumerated reader array can never silently imply common reach.
 */
export interface AgentScopeCommonReachAudience {
    /** Structural scope common-reach assertion. */
    Mode: 'ScopeCommonReach';
    /**
     * Optional explicit confirmation flag (`true` when supplied; `false` is rejected). Omitting
     * it is valid because `Mode: 'ScopeCommonReach'` itself asserts scope common reach.
     */
    ScopeAsserted?: true;
    /** Disallowed on `'ScopeCommonReach'`: structural mode never enumerates reader IDs. */
    UserIDs?: never;
}

/**
 * The people, besides the caller, who will see a run's output. See {@link ExecuteAgentParams.Audience}.
 *
 * Backwards-compatible discriminated union across `'Caller'`, `'Intersection'`, and `'ScopeCommonReach'`.
 *
 * @since 6.2.0
 */
export type AgentRunAudience =
    | AgentCallerAudience
    | AgentIntersectionAudience
    | AgentScopeCommonReachAudience;

/** Own-key lookup table so inherited Object.prototype names (`'toString'`, `'__proto__'`, ...) are never accepted. */
const AGENT_AUDIENCE_MODES: Record<AgentAudienceMode, true> = {
    Caller: true,
    Intersection: true,
    ScopeCommonReach: true,
};

/**
 * Runtime value accepted by {@link ValidateAgentRunAudience} and {@link IsStructuralCommonReachAudience}
 * when validating host-assembled audience payloads without resorting to `unknown`.
 */
export type AgentRunAudienceInput =
    | AgentRunAudience
    | object
    | string
    | number
    | boolean
    | null
    | undefined;

interface AgentAudienceCandidateShape {
    Mode?: AgentAudienceMode | string | number | boolean | object | null;
    UserIDs?: ReadonlyArray<string | number | boolean | object | null | undefined> | string | number | boolean | object | null;
    ScopeAsserted?: boolean | string | number | object | null;
}

type AgentAudienceCandidateValue =
    | ReadonlyArray<string | number | boolean | object | null | undefined>
    | string
    | number
    | boolean
    | object
    | null
    | undefined;

/**
 * Type guard for {@link AgentScopeCommonReachAudience} (`Mode === 'ScopeCommonReach'`).
 */
export function IsStructuralCommonReachAudience(audience: AgentRunAudienceInput): audience is AgentScopeCommonReachAudience {
    if (audience === null || typeof audience !== 'object' || Array.isArray(audience)) {
        return false;
    }
    const candidate = audience as AgentAudienceCandidateShape;
    return 'Mode' in candidate && candidate.Mode === 'ScopeCommonReach';
}

/**
 * Builds a well-formed structural common-reach audience (`Mode: 'ScopeCommonReach'`).
 */
export function CreateScopeCommonReachAudience(): AgentScopeCommonReachAudience {
    return { Mode: 'ScopeCommonReach', ScopeAsserted: true };
}

/**
 * Validates a run's audience, returning `null` when absent or well formed and a diagnostic error
 * string otherwise. Shared single source of truth across `@memberjunction/ai-core-plus` and
 * `@memberjunction/ai-agents`.
 */
export function ValidateAgentRunAudience(audience: AgentRunAudienceInput): string | null {
    if (audience === undefined) return null;
    if (audience === null || typeof audience !== 'object' || Array.isArray(audience)) {
        return `expected { Mode, UserIDs }, got ${describeAudienceValue(audience)}. Omit Audience for a run with no audience.`;
    }
    const candidate = audience as AgentAudienceCandidateShape;
    const mode = 'Mode' in candidate ? candidate.Mode : undefined;
    if (typeof mode !== 'string' || !Object.prototype.hasOwnProperty.call(AGENT_AUDIENCE_MODES, mode)) {
        return `Mode must be 'Caller' or 'Intersection', got ${typeof mode === 'string' ? `'${mode}'` : describeAudienceValue(mode)} (or use 'ScopeCommonReach').`;
    }
    const ids = 'UserIDs' in candidate ? candidate.UserIDs : undefined;
    if (mode === 'Caller') {
        return callerAudienceIDsProblem(ids);
    }
    if (mode === 'ScopeCommonReach') {
        return structuralAudienceProblem(candidate, ids);
    }
    return intersectionAudienceIDsProblem(ids);
}

function callerAudienceIDsProblem(ids: AgentAudienceCandidateValue): string | null {
    if (ids === undefined || (Array.isArray(ids) && ids.length === 0)) return null;
    return `Mode 'Caller' takes no UserIDs (got ${Array.isArray(ids) ? `${ids.length} ID(s)` : describeAudienceValue(ids)}); use 'Intersection' to name readers.`;
}

function intersectionAudienceIDsProblem(ids: AgentAudienceCandidateValue): string | null {
    if (!Array.isArray(ids)) {
        return `Mode 'Intersection' needs UserIDs, an array of MJ: Users IDs; got ${describeAudienceValue(ids)}.`;
    }
    if (ids.length === 0) {
        return "Mode 'Intersection' needs at least one ID in UserIDs; use 'Caller' (or omit Audience) for a run with no other readers.";
    }
    const blank = ids.findIndex(id => typeof id !== 'string' || id.trim() === '');
    return blank === -1 ? null : `UserIDs[${blank}] is blank or not a string — every reader must be an MJ: Users ID.`;
}

function structuralAudienceProblem(audience: AgentAudienceCandidateShape, ids: AgentAudienceCandidateValue): string | null {
    if (ids !== undefined) {
        return "Mode 'ScopeCommonReach' takes no UserIDs; omit UserIDs when asserting structural common reach.";
    }
    if ('ScopeAsserted' in audience && audience.ScopeAsserted !== undefined && audience.ScopeAsserted !== true) {
        return "Mode 'ScopeCommonReach' requires ScopeAsserted to be true when provided.";
    }
    return null;
}

function describeAudienceValue(value: AgentAudienceCandidateValue): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'an array';
    return typeof value;
}

/**
 * How a run carries forward the work of a predecessor the user stopped.
 * - `'full_stack'`: the stopped run's own message stack (its prompts' turns, its action invocations and
 *   results, delegations) is resumed into this run in the same shape the loop builds while running, so
 *   the agent picks up where it left off. Falls back to `'summary'` when the stack cannot be resumed.
 * - `'summary'`: the stopped run's completed action and tool results are rendered into one
 *   carried-forward message.
 *
 * The default is `'full_stack'` (`BaseAgent.DefaultStopContinuationMode`); a caller sets
 * `ExecuteAgentParams.stopContinuationMode` only to choose `'summary'`.
 */
export type StopContinuationMode = 'full_stack' | 'summary';

/**
 * Configuration for background post-run conversation compaction, memory extraction,
 * and scratchpad pruning after an agent run completes (`finalizeAgentRun`), so the
 * next user turn starts with a pre-compacted message window and zero compaction latency.
 *
 * When enabled via {@link ExecuteAgentParams.compactAfterRun}, `BaseAgent.finalizeAgentRun`
 * runs post-run maintenance after flushing step saves and persisting the run record:
 * 1. **Message Window Pre-Compaction**: Compacts older conversation messages when the
 *    conversation length reaches {@link messageCountThreshold} (default: `20`), preserving
 *    the initial goal message (`index 0`) and the most recent messages.
 * 2. **Scratchpad Pruning**: When {@link maxScratchpadNotes} is specified, prunes excess
 *    low-priority scratchpad note lines and completed tasks down to the configured limit.
 * 3. **Memory Extraction Trigger**: When {@link extractMemories} is enabled (default: `true`)
 *    and the run succeeded, triggers asynchronous memory extraction via `MemoryManagerAgent`.
 *
 * All post-run maintenance runs inside defensive error boundaries so failures are logged
 * diagnostically without ever failing a completed agent run.
 */
export interface AgentPostRunCompactionConfig {
    /** Whether post-run compaction is enabled */
    enabled: boolean;
    /** Minimum conversation message count before post-run compaction triggers (default: 20) */
    messageCountThreshold?: number;
    /** Whether to trigger async note/example extraction via MemoryManager (default: true) */
    extractMemories?: boolean;
    /** Maximum number of scratchpad notes to retain after pruning expired/excess notes (optional) */
    maxScratchpadNotes?: number;
}

/**
 * Parameters required to execute an AI Agent.
 *
 * @template TContext - Type of the context object passed through agent and action execution.
 *                      This allows for type-safe context propagation throughout the execution hierarchy.
 *                      TContext may be a class instance with getters and methods — never spread it.
 *                      Defaults to any for backward compatibility.
 * @template P - Type of the payload passed to the agent execution
 * @template TAgentTypeParams - Type of agent-type-specific execution parameters.
 *                              Flow agents use FlowAgentExecuteParams, Loop agents could define their own.
 *                              Defaults to unknown for backward compatibility.
 *
 * @example
 * ```typescript
 * // Define a typed context
 * interface MyAgentContext {
 *   apiEndpoint: string;
 *   userPreferences: { language: string; timezone: string };
 *   sessionId: string;
 * }
 *
 * // Use with type safety
 * const params: ExecuteAgentParams<MyAgentContext> = {
 *   agent: myAgent,
 *   conversationMessages: messages,
 *   context: {
 *     apiEndpoint: 'https://api.example.com',
 *     userPreferences: { language: 'en', timezone: 'UTC' },
 *     sessionId: 'abc123'
 *   }
 * };
 *
 * // Flow agent with type-specific params
 * import { FlowAgentExecuteParams } from '@memberjunction/ai-agents';
 * const flowParams: ExecuteAgentParams<any, any, FlowAgentExecuteParams> = {
 *   agent: myFlowAgent,
 *   conversationMessages: messages,
 *   agentTypeParams: {
 *     executionMode: 'inRun',       // startAtStep and skipSteps are honoured only in-run
 *     startAtStep: someStepEntity,  // Start at a specific step
 *     skipSteps: [stepToSkip]       // Skip certain steps
 *   }
 * };
 * ```
 */
export type ExecuteAgentParams<TContext = any, P = any, TAgentTypeParams = unknown> = {
    /** The agent entity to execute, containing all metadata and configuration */
    agent: MJAIAgentEntityExtended;
    /** Array of chat messages representing the conversation history */
    conversationMessages: ChatMessage[];
    /** Optional user context for permission checking and personalization */
    contextUser?: UserInfo;
    /** Optional user ID for scoping context memory (notes/examples). If not provided, uses contextUser.ID */
    userId?: string;
    /** Optional company ID for scoping context memory (notes/examples) */
    companyId?: string;
    /**
     * Primary scope entity name (e.g., 'Organizations', 'Skip Tenants').
     * Resolved to PrimaryScopeEntityID on the AIAgentRun record.
     * Used by external applications for multi-tenant memory scoping.
     * Not used by MJ's own chat infrastructure.
     *
     * @since 2.132.0
     */
    PrimaryScopeEntityName?: string;
    /**
     * Primary scope record ID — the actual record ID within the primary entity.
     * Stored as an indexed column on AIAgentRun/AIAgentNote for fast filtering.
     * Used by external applications for multi-tenant memory scoping.
     * Not used by MJ's own chat infrastructure.
     *
     * @since 2.132.0
     */
    PrimaryScopeRecordID?: string;
    /**
     * Arbitrary key/value dimensions for external-app scoping.
     * Stored as JSON in the SecondaryScopes column on AIAgentRun/AIAgentNote.
     * Used by external applications (Skip, Izzy, etc.) to segment agent memory
     * by custom dimensions. MJ's own chat infrastructure does not use this.
     *
     * @since 2.132.0
     *
     * @example
     * ```typescript
     * params.SecondaryScopes = {
     *     ContactID: 'contact-456',
     *     TeamID: 'team-alpha',
     *     Region: 'EMEA'
     * };
     * ```
     */
    SecondaryScopes?: Record<string, SecondaryScopeValue>;

    /**
     * Search scopes the HOST assigns to this run (for example the space a conversation belongs to). Scoped Search,
     * called by this agent or any sub-agent it runs, then searches only these (the first when the model names none),
     * and the host's assignment stands in for the agent's own `SearchScopeAccess` and assigned-scope list, so any agent
     * the host runs can search what the host allows. It never grants: the acting user's own permission on the scope,
     * the scope's dimension rules and row-level security still apply. Server code sets it; it is never read from `data`.
     *
     * What it covers: the Scoped Search action, in this run and in every agent it starts (sub-agents, `Execute Agent`,
     * realtime delegation, runtime actions). The plain Search action refuses in such a run. A task graph the run submits
     * carries them in its security envelope (`TaskSecurityEnvelope.RunScope.SearchScopeIDs`) to every node; on a host
     * whose submitter does not enforce envelopes the run is not offered graphs. Pre-execution RAG still uses only the agent's own `PreExecution`
     * scopes. It is not written to the run row, so a continuation (`lastRunId`) must pass it again, as with `actionChanges`.
     *
     * An empty list means not assigned: the agent's own search access applies. To forbid search in a run, remove Scoped
     * Search (and Search) with `actionChanges`.
     */
    SearchScopeIDs?: string[];
    /** Optional cancellation token to abort the agent execution */
    cancellationToken?: AbortSignal;
    /** Optional callback for receiving execution progress updates */
    onProgress?: AgentExecutionProgressCallback;
    /** Optional callback for receiving streaming content updates */
    onStreaming?: AgentExecutionStreamingCallback;
    /** Optional parent agent hierarchy for sub-agent execution */
    parentAgentHierarchy?: string[];
    /** Optional parent depth for sub-agent execution */
    parentDepth?: number;

    /**
     * How many task-graph continuations led to this run, persisted to
     * `AIAgentRun.ContinuationDepth`.
     *
     * Set only by the continuation deliverer when a finished graph restarts its submitting agent.
     * Any graph this run subsequently submits inherits the value, which is what allows
     * `MAX_REINVOKE_DEPTH` to bound a graph-reinvokes-agent-emits-graph chain — before this existed
     * the depth restarted at zero on every hop and the cap could never fire.
     *
     * Distinct from `parentDepth`, which measures sub-agent nesting inside a single turn. A
     * continuation is a NEW top-level turn caused by work that already completed.
     */
    continuationDepth?: number;
    /**
     * Optional parent step counts from root to immediate parent agent.
     * Used to build hierarchical step display (e.g., "2.1.3" for nested agents).
     * @internal - Managed automatically by agent execution framework
     */
    parentStepCounts?: number[];
    /** Optional parent agent run entity for nested sub-agent execution */
    parentRun?: MJAIAgentRunEntityExtended;
    /**
     * The skills active in the PARENT run when this sub-agent was invoked. Skills activate on the root
     * agent only, so a sub-agent's own activated set is always empty; this is how the root's active
     * skills reach the actions a sub-agent runs (`Context.ActiveSkillIDs`), e.g. a retrieval sub-agent's
     * Scoped Search binding its skill principal to the run. Set by `ExecuteSubAgent`; hosts need not.
     */
    parentActivatedSkillIDs?: readonly string[];
    /**
     * Ancestor agent IDs whose narrowed `MJ: AI Agent User Policies` apply as strict policy ceilings
     * for this sub-agent run (for example Chief of Staff delegating to `Strategic Planning Coach`).
     * Set automatically by `BaseAgent.ExecuteSubAgent`; enforced by both `BaseAgent.checkUserActionPolicy`
     * and `TypedActionPolicyGuard`.
     */
    policyCeilingAgentIDs?: readonly string[];
    /**
     * Authoritative execution tool policy ceiling for this run (`'full'` or `'read-only'`).
     * Propagates monotonically to every child sub-agent (`'read-only'` is sticky and can never
     * widen back to `'full'`). When `'read-only'`, non-read actions are pruned from prompts,
     * refused at execution time with `POLICY_DENIED`, and enforced via a virtual `'ReadOnly'`
     * `AgentUserPolicy` ceiling across `TypedActionPolicyGuard` and `AgentDataPolicyGuard`.
     */
    ToolPolicy?: RealtimeToolPolicy;
    /**
     * Set when the PARENT run was tainted (had read untrusted content) when it invoked this sub-agent and
     * runs outside any task graph. It starts this run tainted, so its memory writes land `Pending` and any
     * graph it submits carries the taint, but unlike a tainted {@link SecurityEnvelope} it does not turn on
     * the `disallowWhenTainted` egress gate: a sub-agent of a run outside a graph is held to what its parent
     * is. Set by `ExecuteSubAgent`; hosts need not. It only ever adds a constraint.
     */
    ParentRunTainted?: boolean;
    /**
     * Set when the turn originated from an unverified external sender (`senderTrustLevel === 'untrusted_external'`)
     * or observed third-party content. Enforced in code (never prompt text alone): governed, outbound,
     * and state-mutating actions are refused without explicit owner approval regardless of channel mode,
     * and the flag propagates monotonically to child sub-agents.
     */
    UntrustedExternalSender?: boolean;
    /**
     * Optional data for template rendering and prompt execution, passed to the agent's prompt as well as all sub-agents.
     *
     * Its reserved keys (`RESERVED_AGENT_RUN_DATA_KEYS`: `PrimaryScopeEntityName`, `PrimaryScopeEntityID`,
     * `PrimaryScopeRecordID`, `SecondaryScopes`, `__agentTypePromptParams`) are read only when
     * {@link TrustReservedRunData} is set; otherwise `BaseAgent.Execute` removes them. Set a run's scope with
     * {@link PrimaryScopeEntityName}, {@link PrimaryScopeRecordID} and {@link SecondaryScopes} instead.
     */
    data?: Record<string, any>;
    /**
     * **Server-only — never set it from client input.** Lets this run read the reserved keys of {@link data}: the
     * fallbacks for the run's scope (`PrimaryScopeEntityName`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`,
     * `SecondaryScopes`) and its highest-precedence agent-type parameters (`__agentTypePromptParams`, which can turn
     * on capabilities such as the Loop type's `enableTaskGraphs`).
     *
     * Without it, `BaseAgent.Execute` removes those keys from `data` before the run starts and logs their names
     * (never their values). So whatever reaches `data` from a browser, an action call (Execute Agent, including one a
     * model makes inside a run), an MCP or A2A request or a Runtime Action script cannot choose a run's tenant, the
     * memory it reads or what it may do — whichever entry point started it.
     *
     * Server code sets a run's scope with the first-class fields — {@link PrimaryScopeEntityName},
     * {@link PrimaryScopeRecordID}, {@link SecondaryScopes} — which need no marker. Set this only when `data` itself
     * comes from a caller the server has authenticated as trusted: MJServer's agent-run resolvers set it for the
     * system user and for an API key that holds the `agent:trusted` scope (never for a widget guest), and a sub-agent
     * inherits its parent's value
     * (the model-authored `templateParameters` merged into the child's `data` lose the reserved keys regardless).
     *
     * @since 6.2.0
     */
    TrustReservedRunData?: boolean;
    /**
     * **Server-only — never populate from client input.** The principal that owns client-tool
     * sessions and requests for this run, separated from {@link contextUser} when a host elevates
     * execution (for example, a public widget guest runs as the system user while its client-tool
     * subscription, tool definitions, and responses remain bound to the guest).
     *
     * Mirrors `PushStatusResolver`'s `StatusUpdateOwnerID` (`userPayload.ElevatedFrom ?? userPayload.userRecord`).
     * Propagated automatically to sub-agents, handoffs, and realtime delegation targets.
     * When omitted, client-tool ownership falls back to {@link contextUser}.
     */
    clientToolOwnerUser?: UserInfo;
    /**
     * Optional input artifacts for this run. Consumed by the agent's
     * ArtifactToolManager: each artifact is registered, surfaced in the
     * `_ARTIFACT_MANIFEST` template variable, and reached by the LLM via
     * artifact tool calls (json_path, json_search, etc.).
     *
     * Not propagated to sub-agents — sub-agents that need artifact access
     * gather their own from the conversation in `AgentRunner`.
     *
     * @see InputArtifact
     */
    inputArtifacts?: InputArtifact[];
    /** Optional payload to pass to the agent execution, type depends on agent implementation. Payload is the ongoing dynamic state of the agent run. */
    payload?: P;
    /**
     * Optional additional context data to pass to the agent execution.
     * This context is propagated to all sub-agents and actions throughout
     * the execution hierarchy. Use this for runtime-specific data such as:
     * - Environment-specific configuration (API endpoints, feature flags)
     * - User-specific settings or preferences
     * - Session-specific data (request IDs, correlation IDs)
     * - External service credentials or connection information
     *
     * **IMPORTANT — class instances are supported and must be preserved.**
     * TContext may be a class with getters, methods, and private state
     * (e.g., Skip's `SkipAgentContext`). Any code that touches this object
     * must NOT spread it into a plain object (`{...context}`) because the
     * spread operator strips the prototype chain, destroying all getters
     * and methods. Instead, mutate properties directly on the original
     * object when augmentation is needed.
     *
     * Note: Avoid including sensitive data like passwords or API keys
     * unless absolutely necessary, as context may be passed to multiple
     * agents and actions.
     */
    context?: TContext;
    /** 
     * Optional runtime override for agent execution.
     * When specified, these values take precedence over all other model selection methods.
     * Currently supports model and vendor overrides, but can be extended in the future.
     * 
     * Model selection precedence (highest to lowest):
     * 1. Runtime override (this parameter)
     * 2. Agent's ModelSelectionMode configuration:
     *    - If "Agent": Uses the agent's specific prompt model configuration
     *    - If "Agent Type" (default): Uses the agent type's system prompt model configuration
     * 3. Default model selection based on prompt configuration
     * 
     * This override is passed to all prompt executions within the agent, allowing
     * consistent model usage throughout the agent's execution hierarchy.
     */
    override?: {
        modelId?: string;
        vendorId?: string;
        /**
         * Runtime override for the file storage account used when creating file artifacts.
         * Highest priority in the resolution chain: Runtime → Agent → Category tree → Type → system fallback.
         * Resolves to a FileStorageAccount record which carries both the provider driver
         * (via ProviderID) and credentials (via CredentialID).
         */
        storageAccountId?: string;
    };
    /** 
     * Optional flag to enable verbose logging during agent execution.
     * When true, detailed information about agent decision-making, action selection,
     * sub-agent invocations, and execution flow will be logged.
     * Can also be controlled via MJ_VERBOSE environment variable.
     */
    verbose?: boolean;
    /**
     * Optional array of API keys to use for AI provider access during agent execution.
     * When provided, these keys will be used instead of the default keys configured
     * in the system. This allows for runtime-specific API key usage, useful for:
     * - Multi-tenant scenarios where different users have different API keys
     * - Testing with different API key configurations
     * - Isolating API usage by application or user
     * 
     * Each key should specify the driverClass (e.g., 'OpenAILLM', 'AnthropicLLM')
     * and the corresponding apiKey value.
     */
    apiKeys?: AIAPIKey[];
    /**
     * Which credentials the run may spend; omitted means `'Any'`. `'RuntimeOnly'` restricts the run's
     * model calls to {@link apiKeys}: a vendor the run carries no key for is not used, rather than
     * falling back to the platform's credentials. See `AICredentialScope` in `@memberjunction/ai`.
     *
     * Covered: every prompt the agent runs and the ones it starts on its own behalf (JSON repair, the
     * result-selector judge, summarize, compaction, naming), decision calls, self-check rubrics,
     * sub-agents, realtime sessions and actions. An action that calls a vendor directly gets the run's
     * key through `RunActionParams.RuntimeAPIKeyResolver`; one that runs its own prompt or agent is
     * handed only the scope, not the keys, so under `'RuntimeOnly'` it fails rather than spending the
     * platform's.
     *
     * Not covered: retrieval reranking (`AIRerankerRunner`, the search rerankers) and vector
     * embeddings outside a prompt run, which are platform infrastructure and resolve their own keys.
     */
    CredentialScope?: AICredentialScope;
    /**
     * Everyone besides the caller who will see this run's output — a shared conversation's other
     * participants. With `Mode: 'Intersection'` the run may show only what the caller **and** every
     * reader may see: the caller's reach is the ceiling, each reader's reach lowers it. Omitted (or
     * `'Caller'`), the run is bounded by the caller alone, as before.
     *
     * **Server-only.** Set it from the host's own record of who is in the room (the conversation's
     * participants), never from client input: it is a typed field and is never read from `data`, so
     * nothing a client sends through GraphQL, MCP or A2A (whose agent runners pass named fields and put
     * client JSON in `data`) can set or clear it.
     *
     * **Validation fails the run** before any prompt, as a refused permission does: an unknown `Mode`
     * (including a name `Object.prototype` carries, such as `'toString'`); `'Intersection'` whose
     * `UserIDs` is empty, not an array, or holds a blank entry; `'Caller'` with any `UserIDs`; or an ID
     * no user has (after one refresh of the server's user cache). An inactive user is accepted: a reader
     * only narrows what the run may show. Every gate below fires only when the audience adds a reader
     * **other than the caller**, so an `'Intersection'` whose only reader is the caller behaves exactly
     * as `'Caller'`.
     *
     * **What it bounds.** Each run (sub-agents included — they inherit it and re-hydrate the IDs) loads
     * the readers from the user cache and then:
     * - pre-execution RAG checks every reader's scope permission (a refused reader skips that scope and
     *   writes a `Forbidden` search-log row naming them) and passes the readers to the search, which
     *   keeps only results every reader may read;
     * - agent notes and examples are injected only when shared (`UserID` empty); scope matching still applies;
     * - agent data-source preloading and the previous turn's tool-result carry-forward are skipped;
     * - every action call carries `RunActionParams.Audience`. Only the Search and Scoped Search actions
     *   declare they can honour it; any other action is refused (`AUDIENCE_UNSUPPORTED`) without running
     *   and is locked out for the run (the model is told it is unavailable in a shared conversation), so an
     *   agent with other actions is limited to search in a shared room. A malformed audience on an action
     *   call refuses every action;
     * - a task graph the run submits carries the audience (and a tenant-scoped run's scope) in its security
     *   envelope to every node; where the registered submitter does not enforce envelopes
     *   (`TaskGraphSubmitter.SupportsSecurityEnvelope`), graphs are not offered and one the model writes is refused;
     * - client tools are not offered and a client-tools step is refused (they run in the caller's browser),
     *   and the caller's app context (`data.appContext`) is not injected into the prompt;
     * - memory writes are not saved (a write's reply is read against the caller's own notes);
     * - no out-of-conversation `MJ: AI Agent Requests` row is raised for a Chat or Plan step: answered on
     *   the dashboard or through the API, it would resume the run without the audience. The room answers in
     *   the conversation, where the host starts the next run with the audience;
     * - session-driven (realtime / voice / bridge) agent types are refused.
     *
     * **Not covered (documented limits).**
     * - Scope expansion queries and `ServerDerived` dimensions resolve for the caller only
     *   (`ScopeDimensionResolver` binds one `UserID`); the per-reader result filter covers scopes whose
     *   lanes carry per-user row filters.
     * - A run is never resumed with its audience (`MJAIAgentRequestEntityServer.resumeAgent` has no field to
     *   read it from), so a run with one raises no request to resume from (above); persisting the audience
     *   needs a column, an open design point shared with bound action parameters. An agent with
     *   `RequirePlanMode` therefore cannot have a plan approved in a shared conversation.
     * - The conversation history and artifacts the host passes in are the host's to choose.
     *
     * @since 6.2.0
     */
    Audience?: AgentRunAudience;
    /**
     * Optional ID of the last run in a run chain.
     * When provided, this links the new run to a previous run, allowing
     * agents to maintain context across multiple interactions.
     * Different from parentRun which is for sub-agent hierarchy.
     */
    lastRunId?: string;

    /**
     * Optional conversation detail ID to associate with this agent execution.
     * When provided, this value is stored in the ConversationDetailID column within
     * the to be created AIAgentRun record. This allows for linking the agent run
     * to a specific conversation detail for tracking and reporting purposes.
     */
    conversationDetailId?: string;

    /**
     * Optional conversation ID — the PREFERRED input for conversation-driven runs.
     * All durable cross-turn context features (persistent summary compaction, the
     * summary-windowed context assembly via `ConversationEngine.AssembleContextWindow`
     * over `LoadWindowRowsFresh` rows, and conversation-history retrieval tools) are
     * gated on this being present.
     * When absent, the agent behaves exactly as before: the caller supplies
     * `conversationMessages` and only in-turn (per-run) context management applies —
     * programmatic runs, internal sub-agent invocations, and tests need no change.
     * When present alongside caller-supplied `conversationMessages`, the supplied
     * messages win (deliberate override/escape hatch); the id still flows to the run
     * record and gates the compaction/retrieval features.
     */
    conversationId?: string;

    /** Explicit override shared by action result scrubbing and the prompt runner. */
    piiPolicy?: AIPromptParams['piiPolicy'];

    /** Vault scope inherited by delegated runs. Unlike conversationId this grants no history or artifact access. */
    PIIConversationID?: string;

    /**
     * Optional `MJ: AI Privacy Requirements.ID` demanded by this agent run.
     * Monotonic tighten-only: composes via field-wise strictness lattice join with any
     * instance, `AIConfiguration`, `BaseAgent`, `AIAgent`, or parent-agent requirements.
     */
    PrivacyRequirementID?: string;

    /**
     * Internal monotonic list of `MJ: AI Privacy Requirements.ID` values inherited from
     * parent agents during delegation. Tightens only; never loosens.
     */
    InheritedPrivacyRequirementIDs?: string[];

    /**
     * Optional history floor for a conversation run: the first moment of the conversation
     * this run may read. Meaningful only with {@link conversationId}.
     *
     * The caller is responsible for `conversationMessages` starting there (the agent resolver
     * loads them through `ConversationEngine.LoadWindowRowsFresh` with the same floor). The
     * framework holds the floor everywhere else it reads the conversation on the run's behalf:
     * - the conversation-history retrieval tools page only rows written at or after it;
     * - the conversation's artifacts offered to the run are those of rows at or after it;
     * - cross-turn compaction is skipped, since a summary folds in history from before it;
     * - the previous turn's tool results are not carried forward, since they can quote history
     *   from before it.
     *
     * Omitted (the default), the run reads the whole conversation, as before.
     */
    ConversationHistoryFrom?: Date;

    /**
     * The conversation branch this run belongs to. Meaningful only with {@link conversationId}.
     * The framework reads the conversation on the run's behalf only along that branch's path:
     * history retrieval tools, offered artifacts, cross-turn compaction and the previous
     * turn's tool results. Omitted, the run reads the trunk (rows with no branch).
     */
    ConversationBranchID?: string;

    /**
     * Ordered list of agent IDs that have already handed this user turn on, oldest first.
     *
     * A host that carries out handoffs sets this property, even to `[]` on the initial run.
     * When absent (`undefined`), this host does not carry out handoffs (e.g., MCP, scheduled jobs,
     * evals, or API-key callers), so the run is not offered the `Handoff` step type.
     */
    handoffChain?: string[];

    /**
     * Optional flag to automatically populate the payload from the last run.
     * When true and lastRunId is provided, the framework will:
     * 1. Load the last run's FinalPayload
     * 2. Set it as the StartingPayload for the new run
     * 3. Use it as the initial payload if no payload is explicitly provided
     * This helps maintain state across run chains and reduces
     * bandwidth by avoiding passing large payloads back and forth.
     */
    autoPopulateLastRunPayload?: boolean;

    /**
     * How this run carries forward a predecessor the user stopped (see {@link StopContinuationMode}).
     * Defaults to `'full_stack'`: the stopped run's message stack is resumed so the agent continues
     * where it left off. `'summary'` carries only its completed results, for callers that want that.
     */
    stopContinuationMode?: StopContinuationMode;

    /**
     * Per-request Plan Mode toggle. Defaults OFF (undefined/false) — no behavior change unless
     * explicitly set. When true AND `agent.SupportsPlanMode` is on (the agent-level capability
     * gate, default ON/opt-out) AND this is a root agent (depth 0), the agent must present a
     * `Plan` next step and get human approval via the standard `MJ: AI Agent Requests` /
     * response-form HITL flow before it may execute Actions or Sub-Agents. Ignored entirely for
     * Realtime/session-driven and Proxy agents (those opt the capability OFF at the agent level).
     *
     * On a continuation run (`lastRunId` set, after the user responds to the plan-approval
     * request), the framework re-resolves whether that prior run's plan was approved — callers
     * do not need to re-derive or persist this themselves.
     *
     * @since 5.44.0
     */
    planMode?: boolean;

    /**
     * When this run submits a task graph, seed `$.debug` on the parent at insert.
     * `paused: true` is start-paused — nothing is claimed until Resume/Step.
     * Must travel with the submit; Pause-after-submit races the first dispatcher poll.
     */
    taskGraphDebug?: { paused?: boolean; breakpointStepIDs?: string[] };

    /**
     * The security envelope of the task-graph node this run executes, set by the task-graph agent runner
     * (MJServer's `TaskGraphAgentRunner`) and nowhere else: server-side only, no GraphQL input reaches it.
     * It only ever adds constraints. A tainted envelope (`IsRunTainted`) starts the run tainted, and a
     * graph this run submits carries the envelope merged with the run's own bindings, audience and scope
     * (`MergeTaskSecurityEnvelopes`, which keeps the stricter of each). Whether the run may submit a graph
     * at all is decided by the registered `TaskGraphSubmitter` (`SupportsSecurityEnvelope`), never by this.
     *
     * @since 6.2.0
     */
    SecurityEnvelope?: TaskSecurityEnvelope;


    /**
     * Skills the caller (typically an end user via a `/skill-name` mention in the composer)
     * explicitly requests be active for this run, identified by `AISkill.ID`. The framework
     * treats these as pre-activation hints: at run start each requested skill is activated
     * (its Instructions appended + bundled Actions/sub-agents surfaced) **only if it survives
     * the guard** — it must be in the set the agent accepts ({@link MJAIAgentEntityExtended.AcceptsSkills}
     * gate) AND the requesting user must have Run permission on it (through
     * `AISkillPermissionHelper`: creator, Everyone, User or Role grant). Requested skills that fail either check are silently dropped,
     * never surfaced to the model — so a client can never smuggle in a skill the user or agent
     * isn't entitled to. Root-agent only (skills don't cascade to sub-agents). Defaults to none.
     *
     * @since 5.44.0
     */
    requestedSkillIDs?: string[];

    /**
     * Optional AI Configuration ID to use for this agent execution.
     * When provided, this configuration will be passed to all prompts executed
     * by this agent, enabling environment-specific model selection (e.g., Prod vs Dev configurations).
     * Sub-agents inherit this configuration ID by default unless overridden by a
     * per-call `presetName` or the relationship's `ConfigurationPresetID`.
     * 
     * The configuration ID filters which AI models are available for prompt
     * execution and can provide configuration parameters for dynamic behavior.
     */
    configurationId?: string;
    
    /**
     * Optional callback fired immediately after the AgentRun record is created and saved.
     * Provides the AgentRun ID for immediate tracking/monitoring purposes.
     * 
     * This callback is useful for:
     * - Linking the AgentRun to parent records (e.g., AIAgentRunStep.TargetLogID for sub-agents)
     * - Real-time monitoring and tracking
     * - Early logging and debugging
     * 
     * The callback is invoked after the AgentRun is successfully saved but before
     * the actual agent execution begins. If the callback throws an error, it will
     * be logged but won't fail the agent execution.
     * 
     * @param agentRunId - The ID of the newly created AIAgentRun record
     * 
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   onAgentRunCreated: async (agentRunId) => {
     *     console.log(`Agent run started: ${agentRunId}`);
     *     // Update parent records, send monitoring events, etc.
     *   }
     * };
     * ```
     */
    onAgentRunCreated?: (agentRunId: string) => void | Promise<void>;

    /**
     * Optional effort level for all prompt executions in this agent run (1-100).
     *
     * Higher values request more thorough reasoning and analysis from AI models.
     * This effort level takes precedence over the agent's DefaultPromptEffortLevel
     * and individual prompt EffortLevel settings for all prompts executed during
     * this agent run.
     *
     * Each provider maps the 1-100 scale to their specific effort parameters:
     * - OpenAI: Maps to reasoning_effort (1-33=low, 34-66=medium, 67-100=high)
     * - Anthropic: Maps to thinking mode with token budgets
     * - Groq: Maps to reasoning_effort parameter (experimental)
     * - Gemini: Controls reasoning mode intensity
     *
     * This setting is inherited by all sub-agents unless they explicitly override it.
     *
     * Precedence hierarchy (highest to lowest priority):
     * 1. This effortLevel parameter (runtime override - highest priority)
     * 2. Agent's DefaultPromptEffortLevel (agent default)
     * 3. Prompt's EffortLevel property (prompt default)
     * 4. No effort level (provider default behavior - lowest priority)
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   effortLevel: 85, // High effort for thorough analysis across all prompts
     *   contextUser: user
     * };
     *
     * const result = await agent.Execute(params);
     * ```
     */
    effortLevel?: number;

    /**
     * Optional runtime override for message expiration behavior.
     * When specified, these values take precedence over the AIAgentAction configuration
     * for all action results in this agent run. Useful for testing, debugging, or
     * implementing custom expiration strategies.
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   messageExpirationOverride: {
     *     expirationTurns: 2,
     *     expirationMode: 'Compact',
     *     compactMode: 'First N Chars',
     *     compactLength: 500,
     *     preserveOriginalContent: true
     *   }
     * };
     * ```
     */
    messageExpirationOverride?: MessageExpirationOverride;

    /**
     * Optional callback for message lifecycle events.
     * Called when messages are expired, compacted, removed, or expanded during agent execution.
     * Useful for monitoring, debugging, and tracking token savings.
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   onMessageLifecycle: (event) => {
     *     console.log(`[Turn ${event.turn}] ${event.type}: ${event.reason}`);
     *     if (event.tokensSaved) {
     *       console.log(`  Tokens saved: ${event.tokensSaved}`);
     *     }
     *   }
     * };
     * ```
     */
    onMessageLifecycle?: MessageLifecycleCallback;

    /**
     * Optional flag to disable data preloading from AIAgentDataSource metadata.
     * When true, the agent will not automatically preload data sources even if
     * they are configured in the database. This is useful for:
     * - Performance optimization when preloaded data is not needed
     * - Testing scenarios where you want to control data explicitly
     * - Cases where the caller provides all necessary data manually
     *
     * Default: false (data preloading is enabled)
     *
     * Note: Caller-provided data in the data parameter always takes precedence
     * over preloaded data, even when preloading is enabled.
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   disableDataPreloading: true,  // Skip automatic data preloading
     *   data: { CUSTOM_DATA: myData }  // Use only caller-provided data
     * };
     * ```
     */
    disableDataPreloading?: boolean;

    /** Optional opt-out to skip injecting the owner-only Agent Inbox prompt digest for this run. */
    disableInboxDigest?: boolean;

    /**
     * Optional absolute maximum number of iterations (steps) for the agent run.
     * This provides a hard limit safety net to prevent infinite loops in case of
     * configuration errors or unexpected agent behavior. This value overrides any
     * agent-level MaxIterationsPerRun setting if it is lower.
     *
     * If not specified, defaults to 5000 iterations as a safety measure.
     * Use a higher value only if you have a legitimate need for very long-running agents.
     *
     * This is different from MaxIterationsPerRun (agent metadata guardrail):
     * - MaxIterationsPerRun: Configurable per-agent business rule
     * - absoluteMaxIterations: System-wide safety limit (default: 5000)
     *
     * @default 5000
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   absoluteMaxIterations: 10000,  // Allow more iterations for this specific run
     * };
     * ```
     */
    absoluteMaxIterations?: number;

    /**
     * Optional test run ID to associate with this agent execution.
     * When provided, this value is stored in the TestRunID column within
     * the AIAgentRun record, linking the agent run to a specific test run
     * from the MemberJunction testing framework for tracking and reporting purposes.
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   testRunId: '12345678-1234-1234-1234-123456789012',  // Link to test run
     * };
     * ```
     */
    testRunId?: string;

    /**
     * Optional per-run helper plugin overrides (Extension Point #3).
     * Merged after any admin-configured `helperPlugins` on the agent's configuration JSON.
     * Code-only security/invariant seams (`limits`, `actionPolicy`, `setup`, `steps`, `actions`, `subAgents`)
     * are always rejected regardless of source.
     */
    helperPlugins?: ReadonlyArray<AgentHelperPluginEntry>;

    /**
     * Optional per-run opt-out for the unified `CanonContextResolver` (Wave 4, Slice 4.3 / Findings 485 & 504).
     * May ONLY turn the resolver OFF (`false`); setting `true` or omitting it defers to the single
     * host setting `canon.contextResolver.enabled` (Knowledge Hub application setting or
     * `MJ_CANON_CONTEXT_RESOLVER_ENABLED`, **OFF by default**).
     */
    useCanonContextResolver?: boolean;

    /**
     * Optional settings forwarded to `CanonContextResolver` when enabled.
     */
    canonContextOptions?: {
        graphName?: string;
        graphNames?: readonly string[];
        /**
         * SERVER-CALLER-ONLY explicit graph seed references. Never expose as a model-facing tool
         * input or populate from test/fixture answer keys; question-driven runs must omit `seeds`.
         */
        seeds?: ReadonlyArray<{ entityName: string; recordId: string; entityId?: string }>;
        maxDepth?: number;
        maxNodes?: number;
        includeProposed?: boolean;
        asOfDate?: Date | string;
        /**
         * When `true` and `asOfDate` is omitted, deterministically parse explicit time intent from
         * the user's input via `ParseCanonAsOfDate` before D16 effective-date filtering (default `false`).
         */
        autoParseAsOfDate?: boolean;
        /** Optional parser settings (`Now`, `FiscalYearStartMonth`, `RangeAnchor`) used when `autoParseAsOfDate` is `true`. */
        asOfDateParseOptions?: CanonAsOfDateParseOptions;
        /**
         * Conversation-scoped disambiguation memory (`term -> chosen ConceptID + optional PolicyHint`).
         * Re-verified per turn against `usableGraphIds`, `FilterNodesForUser`, FLS, `IncludeProposed`, and `AsOfDate`.
         */
        clarifiedTerms?: CanonClarifiedTermsMap;
        /**
         * When `true`, verified `clarifiedTerms` remain active on follow-up turns even when the term
         * is not repeated verbatim (default `false`).
         */
        stickyClarifiedTerms?: boolean;
        includeSynonymsInPrompt?: boolean;
        recordRetrievedTelemetry?: boolean;
        emitGapAlerts?: boolean;
        gapAlertPolicy?: 'all-unknown' | 'hidden-only';
        maxTotalItems?: number;
        maxTotalChars?: number;
        maxConcepts?: number;
        maxNotes?: number;
        maxExamples?: number;
        maxSearchResults?: number;
    };

    /**
     * Optional flag to convert UI markup (@{...} syntax) in user messages to plain text
     * before passing to the agent.
     *
     * When true (default), special UI syntax like mentions (@{_mode:"mention",...}) and
     * form responses (@{_mode:"form",...}) are converted to human-readable plain text:
     * - Mentions: "@Agent Name" or "@User Name"
     * - Forms: "Field1: Value1, Field2: Value2"
     *
     * When false, the raw @{...} JSON is preserved in conversation history.
     *
     * This prevents agents from:
     * - Getting confused by UI-specific JSON syntax
     * - Wasting tokens on markup that doesn't provide useful context
     * - Trying to replicate or interpret UI-specific formatting
     *
     * @default true
     *
     * @example
     * ```typescript
     * // Default behavior - convert to plain text
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,  // "@{_mode:"mention",...}" becomes "@Agent Name"
     * };
     *
     * // Preserve raw markup (not recommended)
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   convertUIMarkupToPlainText: false,  // Keep raw @{...} syntax
     * };
     * ```
     */
    convertUIMarkupToPlainText?: boolean;

    /**
     * Optional runtime modifications to the agent's available actions.
     *
     * Action changes allow dynamic customization of which actions are available
     * to agents at runtime, without modifying database configuration. This is
     * particularly useful for:
     * - Multi-tenant scenarios where different executions need different integrations
     * - Security restrictions where sub-agents should have limited action access
     * - Testing scenarios with controlled action availability
     *
     * Changes are applied in order. For each agent in the hierarchy:
     * 1. Start with the agent's configured actions (from AIAgentAction table)
     * 2. Apply each ActionChange that matches the agent's scope
     * 3. The resulting action set is what the agent sees and can invoke
     *
     * Changes are propagated to sub-agents based on scope:
     * - 'global': Propagated as-is to all sub-agents
     * - 'root': Not propagated (only applies to root)
     * - 'all-subagents': Propagated as 'global' to sub-agents
     * - 'specific': Propagated as-is, each agent checks if it's in agentIds
     *
     * @example
     * ```typescript
     * // Add LMS and CRM integrations for a specific tenant
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   actionChanges: [
     *     {
     *       scope: 'global',
     *       mode: 'add',
     *       actionIds: ['lms-query-action-id', 'crm-search-action-id']
     *     }
     *   ]
     * };
     *
     * // Remove dangerous actions from sub-agents
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   actionChanges: [
     *     {
     *       scope: 'all-subagents',
     *       mode: 'remove',
     *       actionIds: ['delete-record-action-id', 'execute-sql-action-id']
     *     }
     *   ]
     * };
     *
     * // Different actions for specific sub-agent
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   actionChanges: [
     *     { scope: 'global', mode: 'add', actionIds: ['common-action-id'] },
     *     {
     *       scope: 'specific',
     *       mode: 'add',
     *       actionIds: ['special-data-action-id'],
     *       agentIds: ['data-gatherer-sub-agent-id']
     *     }
     *   ]
     * };
     * ```
     *
     * @since 2.123.0
     */
    actionChanges?: ActionChange[];

    /**
     * Optional runtime modifications to the agent's available **sub-agents**.
     *
     * The sub-agent counterpart of {@link actionChanges}. Lets callers dynamically add or remove
     * which sub-agents are available to agents at runtime, without modifying database configuration.
     * Changes are applied per agent in the hierarchy and propagated to sub-agents by the same scope
     * rules as action changes ('global'/'root'/'all-subagents'/'specific').
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   subAgentChanges: [
     *     { scope: 'global', mode: 'add', subAgentIds: ['fraud-specialist-agent-id'] }
     *   ]
     * };
     * ```
     *
     * @since 2.132.0
     */
    subAgentChanges?: SubAgentChange[];

    /**
     * Optional values the caller fixes for actions' input parameters, keyed by Action ID and then by
     * parameter name (IDs compare as UUIDs, names case-insensitively).
     *
     * A bound parameter is **hidden from the model**: it is left out of the action's description in the
     * prompt catalog and out of its native tool schema. At dispatch the bound value is used whatever the
     * model (or a Flow step's input mapping) sent under that name; a value the model wrote is discarded
     * and the override is logged with the run and step IDs. A required parameter bound to `null` or
     * `undefined` refuses the action; an optional one bound to nothing is hidden and the action gets no
     * value for it. A name that is not one of the action's input parameters refuses the action too, so a
     * misspelled binding fails loudly instead of leaving the parameter open to the model, and a key that
     * is not a known Action ID fails the run at its start. A refused action is locked out for the rest of
     * the run and the model is told only that it is unavailable. Bindings reach every sub-agent run
     * unchanged, the way {@link actionChanges} do; the action's execution log marks each bound parameter
     * (`ActionParam.Bound`); and the action `Context` carries them as `BoundActionParams`, so the actions
     * that describe other actions hide the same names.
     *
     * This is how a host fixes *which record* an action acts on (a space's chapter, a tenant, a folder)
     * so the model can neither see nor choose it, within these **limits**. Server-side only: no GraphQL
     * input reaches this field. A task graph the run submits carries the bindings in its security envelope
     * and every action node applies them; where the registered submitter does not enforce envelopes, a run
     * with bindings has task graphs withheld (`enableTaskGraphs` is ignored). A run
     * stores its bindings on `MJ: AI Agent Runs.BoundActionParams`, and a run that continues another
     * (`lastRunId`, including a resume from a stored request) applies them when its caller passes none;
     * a prior run that cannot be read (missing, hidden from the context user, or holding bindings that do
     * not parse to an object) fails the continuing run. {@link actionChanges} are not persisted, so a
     * resumed run starts without them. The realtime client-direct action path and the `Execute Agent`
     * action (along with Loop, Conditional, Retry and Parallel Execute when run without a `RunScope` that
     * refuses them) dispatch without forwarding `boundActionParams`, so do not grant them to a bound
     * agent. An action's own message text may mention a bound value.
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent,
     *   conversationMessages,
     *   boundActionParams: { [listMembersActionID]: { ChapterID: space.ChapterID } }
     * };
     * ```
     *
     * @since 6.2.0
     */
    boundActionParams?: BoundActionParams;
    /**
     * First-class persisted capability envelope restricting allowed actions, sub-agents, skills,
     * bound parameters, taint, and context isolation (`CleanContext` vs `HomeThread`).
     * Persisted to `MJ: AI Agent Runs.CapabilityEnvelopeJSON` and monotonically narrowed on resume
     * and sub-agent delegation so capabilities can never widen.
     */
    CapabilityEnvelope?: AgentCapabilityEnvelope;
  // case-violation-ok-legacy-back-compat: named to match its siblings actionChanges and subAgentChanges, which predate the rule, and the plan (#4789 § 2) that names it

    /**
     * Optional agent-type-specific execution parameters.
     *
     * Different agent types can define their own parameter interfaces for
     * type-specific configuration that doesn't belong in the general ExecuteAgentParams.
     *
     * Examples:
     * - Flow agents: FlowAgentExecuteParams with executionMode, startAtStep, skipSteps. A Flow run
     *   on the task-graph dispatcher (the default for a top-level run) refuses startAtStep and a
     *   non-empty skipSteps; set executionMode to 'inRun' to use them.
     * - Loop agents: Could define LoopAgentExecuteParams with custom iteration controls
     *
     * The type is determined by the TAgentTypeParams generic parameter.
     * When using a specific agent type, import and use its params interface for type safety.
     *
     * @example
     * ```typescript
     * import { FlowAgentExecuteParams } from '@memberjunction/ai-agents';
     *
     * const params: ExecuteAgentParams<any, any, FlowAgentExecuteParams> = {
     *   agent: myFlowAgent,
     *   conversationMessages: messages,
     *   agentTypeParams: {
     *     executionMode: 'inRun',
     *     startAtStep: AIEngine.Instance.GetAgentSteps(agentId).find(s => s.Name === 'Approval'),
     *     skipSteps: [debugStep, testStep]
     *   }
     * };
     * ```
     *
     * @since 2.127.0
     */
    agentTypeParams?: TAgentTypeParams;

    /**
     * Optional per-invocation override for feedback request assignment.
     * Takes highest precedence over all metadata-driven defaults
     * (agent type, category, request type).
     *
     * When an agent creates a feedback request via Chat step, this strategy
     * determines who the request is assigned to and how. If not provided,
     * the framework walks the resolution chain:
     * 1. This field (highest precedence)
     * 2. Agent Type's AssignmentStrategy
     * 3. Agent's Category AssignmentStrategy (walks up ParentID tree)
     * 4. Request Type's DefaultAssignmentStrategy
     * 5. Fallback: assign to contextUser + console warning
     *
     * @since 5.12.0
     *
     * @example
     * ```typescript
     * const params: ExecuteAgentParams = {
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   assignmentStrategy: {
     *     type: 'SpecificUser',
     *     userID: 'finance-manager-user-id',
     *     priority: 75,
     *     expirationMinutes: 1440
     *   }
     * };
     * ```
     */
    assignmentStrategy?: AgentRequestAssignmentStrategy;

    /**
     * Optional per-request metadata provider for multi-user server isolation.
     * Pass the request-scoped provider from the GraphQL context so agent DB operations
     * never share the global singleton's transaction state with concurrent requests.
     * When omitted, falls back to the global Metadata.Provider (safe for single-user/client-side use).
     */
    provider?: IMetadataProvider;

    /**
     * Optional session ID for client tool communication.
     * When provided, enables the agent to invoke client-side tools via PubSub.
     * The session ID correlates tool requests/responses between server and client.
     */
    sessionID?: string;

    /**
     * The persisted MJ: AI Agent Sessions record ID this run belongs to, if the run is part of
     * a real-time/long-lived session. Distinct from the transport `sessionID` (per-connection
     * correlation id). Used to group the multiple AIAgentRuns of one session and to stamp
     * ConversationDetail/AIAgentRun rows.
     */
    agentSessionID?: string;

    /**
     * Optional runtime override for client tool timeout (ms).
     * Takes precedence over the agent's DefaultClientToolTimeoutMs config.
     */
    clientToolTimeoutMs?: number;

    /**
     * Optional wall-clock timeout for the entire agent run, in milliseconds.
     * When set, BaseAgent wraps the execution in an internal AbortController
     * that fires after this many ms. The abort propagates through the existing
     * `cancellationToken` chain — sub-agents, pending prompt calls, and
     * actions (which carry their own `RunActionParams.AbortSignal`) all see
     * the cancellation. On timeout, the run terminates with an Aborted result
     * whose message identifies the timeout origin.
     *
     * When omitted, BaseAgent falls back to its `DefaultAgentTimeoutMS`
     * (currently 2 hours) — generous by default because some Loop agents do
     * legitimate long iteration; tighten per-run for anything interactive.
     */
    maxExecutionTimeMs?: number;

    /**
     * When true, signals that `conversationId` was just created for this run and therefore has no
     * prior turns, stopped runs, or persisted conversation-scoped skills. `BaseAgent` uses this
     * hint to skip unnecessary prior-turn DB lookups on turn 1.
     */
    isNewConversation?: boolean;

    /**
     * Shared cumulative budget and live usage counters across an entire root-to-leaf
     * agent execution tree (including sequential child/related sub-agents and parallel
     * sub-agent fan-outs).
     *
     * When omitted on a root agent run, `BaseAgent.Execute()` automatically initializes
     * a root `AgentTreeBudget` instance (seeding any limits from `maxTreeSteps`,
     * `maxTreeTokens`, `maxTreeCost`, and `maxTreeDurationMs`) and propagates the
     * shared object reference to every sub-agent invocation via `ExecuteAgentParams.treeBudget`.
     *
     * Because the budget object is passed by reference in-process, all agents in the
     * hierarchy increment and evaluate the exact same live counters (`totalSteps`,
     * `totalTokens`, `totalCost`, `startedAtMs`, `breachedReason`), preventing deep or
     * wide sub-agent trees from multiplying per-agent guardrails without bound.
     *
     * @example
     * ```typescript
     * const treeBudget: AgentTreeBudget = {
     *   maxTreeSteps: 25,
     *   maxTreeTokens: 100_000,
     *   maxTreeCost: 2.50,
     *   maxTreeDurationMs: 120_000,
     *   totalSteps: 0,
     *   totalTokens: 0,
     *   totalCost: 0,
     *   startedAtMs: Date.now()
     * };
     * const result = await runner.RunAgent({
     *   agent: rootAgent,
     *   conversationMessages: messages,
     *   contextUser,
     *   treeBudget
     * });
     * ```
     */
    treeBudget?: AgentTreeBudget;

    /**
     * Convenience top-level limit for the maximum total steps allowed across the entire
     * root-to-leaf agent execution tree (root agent + all sequential and parallel sub-agents).
     *
     * Unlike per-agent `MaxIterationsPerRun` (which applies independently to each individual
     * agent run), `maxTreeSteps` caps the cumulative number of steps created across the
     * whole hierarchy. When `treeBudget` is not pre-initialized by the caller, `BaseAgent`
     * copies this value into `treeBudget.maxTreeSteps`.
     */
    maxTreeSteps?: number;

    /**
     * Convenience top-level limit for the maximum cumulative tokens (prompt + completion)
     * allowed across the entire root-to-leaf agent execution tree.
     *
     * Unlike per-agent `MaxTokensPerRun`, `maxTreeTokens` caps the combined token consumption
     * across the root agent and all descendant sub-agents. When `treeBudget` is not
     * pre-initialized by the caller, `BaseAgent` copies this value into `treeBudget.maxTreeTokens`.
     */
    maxTreeTokens?: number;

    /**
     * Convenience top-level limit for the maximum cumulative LLM cost (in USD) allowed
     * across the entire root-to-leaf agent execution tree.
     *
     * Unlike per-agent `MaxCostPerRun`, `maxTreeCost` caps the combined cost accumulated
     * across the root agent and all descendant sub-agents. When `treeBudget` is not
     * pre-initialized by the caller, `BaseAgent` copies this value into `treeBudget.maxTreeCost`.
     */
    maxTreeCost?: number;

    /**
     * Convenience top-level limit for the maximum wall-clock duration (in milliseconds)
     * allowed across the entire root-to-leaf agent execution tree, measured from the
     * root run's `startedAtMs` timestamp.
     *
     * When `treeBudget` is not pre-initialized by the caller, `BaseAgent` copies this
     * value into `treeBudget.maxTreeDurationMs`.
     */
    maxTreeDurationMs?: number;

    /**
     * Optional whole-workflow USD cost ceiling across the entire root agent + sub-agent
     * execution (and parent TaskGraph when invoked from a workflow node). Synchronized
     * with `treeBudget.workflowMaxCostUsd` / `maxTreeCost`.
     */
    workflowMaxCostUsd?: number;

    /**
     * Optional whole-workflow wall-clock duration cap in milliseconds measured from
     * `workflowStartedAtMs` (or the root run's start timestamp). Synchronized with
     * `treeBudget.workflowMaxDurationMs` / `maxTreeDurationMs`.
     */
    workflowMaxDurationMs?: number;

    /**
     * Optional epoch timestamp (`Date.now()`) marking when the enclosing workflow started.
     */
    workflowStartedAtMs?: number;

    /**
     * Optional per-run ceiling (in UTF-8 bytes) for the working payload.
     *
     * Checked every step alongside `MaxIterationsPerRun`, `MaxCostPerRun`, `MaxTokensPerRun`,
     * and `MaxTimePerRun`, as well as at payload serialization boundaries. When the measured
     * payload reaches this ceiling, the single run terminates with `step: 'Failed'` and
     * guardrail type `'payload'` before runaway payload growth can exhaust the Node V8 heap (#4539).
     * Conversation messages are not measured.
     *
     * When omitted, `BaseAgent` enforces `BaseAgent.DEFAULT_ABSOLUTE_MAX_PAYLOAD_BYTES` (16 MiB).
     */
    maxPayloadBytes?: number;

    /**
     * Convenience top-level limit for the maximum payload bytes allowed in any
     * single run of the root-to-leaf agent execution tree.
     *
     * When `treeBudget` is not pre-initialized by the caller, `BaseAgent` copies this
     * value into `treeBudget.maxTreePayloadBytes`.
     */
    maxTreePayloadBytes?: number;

    /**
     * Optional post-run conversation compaction, memory extraction, and scratchpad pruning
     * configuration.
     *
     * When set to `true` or an {@link AgentPostRunCompactionConfig} with `enabled: true`,
     * `BaseAgent.finalizeAgentRun` executes post-run maintenance after flushing step saves
     * and saving the completed `AIAgentRun` record:
     * - Compacts older messages in `conversationMessages` when the message count reaches
     *   `messageCountThreshold` (default: `20`), preserving the initial goal message
     *   (`index 0`) and the most recent messages.
     * - Prunes excess scratchpad notes and completed tasks down to `maxScratchpadNotes`
     *   when specified.
     * - Triggers asynchronous memory extraction via `MemoryManagerAgent` when
     *   `extractMemories` is enabled (default: `true`) and the run succeeded.
     *
     * Moving compaction to the end of `finalizeAgentRun` shifts maintenance off the
     * critical user-waiting path so the next user turn starts with a pre-compacted
     * message window and zero pre-turn compaction latency. Errors during post-run
     * maintenance are caught and logged diagnostically without ever failing the run.
     *
     * @example
     * ```typescript
     * // Enable with defaults (messageCountThreshold: 20, extractMemories: true)
     * const result = await agent.Execute({
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   compactAfterRun: true
     * });
     *
     * // Fine-grained post-run compaction and scratchpad pruning
     * const result = await agent.Execute({
     *   agent: myAgent,
     *   conversationMessages: messages,
     *   compactAfterRun: {
     *     enabled: true,
     *     messageCountThreshold: 12,
     *     extractMemories: true,
     *     maxScratchpadNotes: 10
     *   }
     * });
     * ```
     */
    compactAfterRun?: boolean | AgentPostRunCompactionConfig;

    /**
     * Optional Tier 5 (`RunOverride`) limits override for this specific agent run.
     */
    limitsOverride?: MJLimitsOverride;

    /**
     * Optional scheduled routine / recurring workstream identifier for `PerRoutine` budget tracking.
     */
    routineId?: string;

    /**
     * Optional `MJ: Scheduled Job Runs.ID` associated with this run.
     */
    scheduledJobRunId?: string;

    /**
     * Optional user-agent policy entity contributing Tier 4 (`UserAgentPolicy`) limits.
     */
    userPolicy?: MJAIAgentUserPolicyEntity | null;

    /**
     * Optional structured Tier 4 (`UserAgentPolicy`) limits override.
     */
    userPolicyLimitsOverride?: MJLimitsOverride | null;

    /**
     * Optional ID of a paused `MJ: AI Agent Runs` record to resume non-destructively from its
     * persisted {@link RunawayCheckpointState}.
     */
    resumeCheckpointRunId?: string;

    /**
     * Optional human approval & budget extension grant authorizing resumption of a paused run.
     */
    humanResumeApproval?: HumanResumeApproval;

    /**
     * Optional custom evaluator callback for the sub-200ms `FastConvergenceJudge` when
     * `DeterministicProgressDetector` classifies a window as `Ambiguous`.
     */
    fastConvergenceJudgeEvaluator?: (input: {
        StateSummary: string;
        Iteration: number;
        Signal?: AbortSignal;
    }) => Promise<FastConvergenceJudgeResult>;

    /**
     * Optional callback invoked when a run pauses non-destructively and emits an owner notification.
     */
    onOwnerPauseNotification?: (payload: OwnerPauseNotificationPayload) => Promise<void> | void;

    /**
     * Explicit switch enabling or disabling Slice 3 non-destructive runaway governance pause
     * for agent-level limits (`MaxCostPerRun`, `MaxTimePerRun`) in addition to 5-tier `Budgets`.
     */
    enableRunawayGovernance?: boolean;

}

/**
 * Shared cumulative budget and live usage counters across an entire root-to-leaf
 * agent execution tree (including sequential and parallel sub-agents).
 *
 * A single `AgentTreeBudget` instance is created at the root of an agent execution
 * (or supplied by the caller on `ExecuteAgentParams.treeBudget`) and passed by
 * reference into every child, related, and parallel sub-agent invocation. Every
 * agent in the hierarchy increments the shared counters (`totalSteps`, `totalTokens`,
 * `totalCost`, `peakPayloadBytes`) and checks the shared ceilings (`maxTreeSteps`,
 * `maxTreeTokens`, `maxTreeCost`, `maxTreeDurationMs`, `maxTreePayloadBytes`) before
 * and after executing steps.
 */
export interface AgentTreeBudget {
    /** Maximum total steps allowed across the entire root-to-leaf agent tree */
    maxTreeSteps?: number;
    /** Maximum total tokens (prompt + completion) allowed across the entire agent tree */
    maxTreeTokens?: number;
    /** Maximum cumulative LLM cost (in USD) allowed across the entire agent tree */
    maxTreeCost?: number;
    /** Maximum wall-clock duration (in milliseconds) allowed for the entire agent tree */
    maxTreeDurationMs?: number;
    /** Maximum payload size (in UTF-8 bytes) allowed for any run in the agent tree */
    maxTreePayloadBytes?: number;
    /** Whole-workflow USD cost ceiling propagated across root and nested sub-agent invocations */
    workflowMaxCostUsd?: number;
    /** Whole-workflow wall-clock duration cap in milliseconds propagated from workflow start */
    workflowMaxDurationMs?: number;
    /** Authoritative epoch timestamp (Date.now()) when the enclosing workflow started */
    workflowStartedAtMs?: number;
    /** Live cumulative step counter shared by reference across the agent tree (initialized to 0) */
    totalSteps: number;
    /** Live cumulative token counter shared by reference across the agent tree (initialized to 0) */
    totalTokens: number;
    /** Live cumulative cost accumulator shared by reference across the agent tree (initialized to 0) */
    totalCost: number;
    /** Peak payload size (in UTF-8 bytes) observed across the agent tree */
    peakPayloadBytes?: number;
    /** Mirror of cumulative USD cost across the workflow/tree for explicit workflow budget readers */
    cumulativeCostUsd?: number;
    /** Epoch timestamp (Date.now()) when the root agent run started */
    startedAtMs: number;
    /** Epoch timestamp of the latest usage update on this shared budget tracker */
    lastUpdatedAtMs?: number;
    /** Shared AbortController fired immediately when any concurrent branch breaches the budget */
    abortController?: AbortController;
    /** Set to the breach reason once any tree limit is exceeded */
    breachedReason?: string;
    /** Structured breach diagnostics stamped atomically when any workflow/tree cap is breached */
    breachDiagnostic?: WorkflowBudgetBreachDiagnostic;
}


/**
 * Context data provided to agent prompts during execution.
 * 
 * This data structure is passed to the prompt templates and contains information
 * about the agent, its sub-agents, and available actions. The sub-agent and action
 * details are JSON stringified to work with the template engine.
 */
export type AgentContextData = {
    /** The name of the agent being executed */
    agentName: string | null;
    /** Description of the agent's purpose and capabilities */
    agentDescription: string | null;
    /** Optional parent agent name for sub-agent context */
    parentAgentName?: string | null;
    /** Number of sub-agents available to this agent */
    subAgentCount: number;
    /** Markdown formatted list of sub-agent names and descriptions */
    subAgentDetails: string;
    /** Number of directly discoverable, user-runnable top-level agents preloaded into context */
    availableAgentCount?: number;
    /** Compact markdown formatted directory of user-runnable top-level agents (name + 1-line summary) */
    availableAgentDetails?: string;
    /** Number of actions available to this agent */
    actionCount: number;
    /** Markdown formatted details of available actions (name, params, result codes) */
    actionDetails: string;
    /** Markdown formatted details of available client tools (name, category, description, input schema) */
    clientToolDetails?: string;
    /** Number of skills available to this agent (per AIAgent.AcceptsSkills — 0 when 'None') */
    skillCount?: number;
    /**
     * Markdown formatted CATALOG of available skills — name + description ONLY (progressive
     * disclosure). Full `Instructions` are never injected here; they're appended to context only
     * on activation (see `executeSkillStep` in `@memberjunction/ai-agents`).
     */
    skillsCatalog?: string;
    /** Whether Plan Mode is active for this run (SupportsPlanMode + per-request planMode + root agent) */
    planModeActive?: boolean;
    /** Whether Plan Mode's gate has already been satisfied (a prior plan was approved on this run chain) */
    planApproved?: boolean;
    /** Whether ChatHandlingOption='Consult' is active for at least one listed sub-agent */
    subAgentConsultEnabled?: boolean;
    /** Whether this sub-agent's parent resolves ChatHandlingOption='Consult' for this pairing */
    parentConsults?: boolean;
    /** Whether at least one listed sub-agent has one or more active configuration presets */
    subAgentPresetsAvailable?: boolean;
    /** Markdown formatted snapshot of the user's current application context */
    appContext?: string;
}

/**
 * Configuration loaded for agent execution.
 */
export type AgentConfiguration = {
    /** Whether configuration was loaded successfully */
    success: boolean;
    /** Error message if configuration failed */
    errorMessage?: string;
    /** The loaded agent type entity */
    agentType?: MJAIAgentTypeEntity;
    /** The loaded system prompt entity */
    systemPrompt?: MJAIPromptEntityExtended;
    /** The loaded child prompt entity */
    childPrompt?: MJAIPromptEntityExtended;
}

/**
 * Typed metadata for agent conversation messages.
 * Extends ChatMessage<M> to provide agent-specific metadata for message lifecycle management.
 */
export type AgentChatMessageMetadata = {
    /** Turn number when this message was added to the conversation */
    turnAdded?: number;
    /** Number of turns after which this message expires */
    expirationTurns?: number;
    /** Mode for handling expired messages */
    expirationMode?: 'None' | 'Remove' | 'Compact';
    /** Mode for compacting expired messages */
    compactMode?: 'First N Chars' | 'AI Summary';
    /** Number of characters to keep when using 'First N Chars' mode */
    compactLength?: number;
    /** Prompt ID to use for AI Summary compaction */
    compactPromptId?: string;
    /** Whether this message has been compacted */
    wasCompacted?: boolean;
    /** Original content before compaction (for expansion) */
    originalContent?: ChatMessage['content'];
    /** Original length in characters before compaction */
    originalLength?: number;
    /** Number of tokens saved by compaction */
    tokensSaved?: number;
    /** Whether this message can be expanded back to original */
    canExpand?: boolean;
    /** Whether this message has expired */
    isExpired?: boolean;
    /** Type of message (for lifecycle management and logging) */
    messageType?: 'action-result' | 'client-tool-result' | 'tool-result' | 'loop-result' | 'sub-agent-result' | 'sub-agent-consult' | 'skill-activation' | 'skill-activation-refused' | 'chat' | 'system' | 'user';
    /** Name of the sub-agent (only for sub-agent-result and sub-agent-consult messages) */
    subAgentName?: string;
    /** ID of the sub-agent (only for sub-agent-result and sub-agent-consult messages) */
    subAgentId?: string;
    /**
     * `ConversationDetail.Sequence` of the row this message came from. Stamped by
     * `ConversationEngine.AssembleContextWindow` (kept assignment-compatible with its
     * locally-defined `ConversationContextMetadata` — that package cannot import this
     * type without creating a cycle). The symbolic handle for conversation-history
     * retrieval tools.
     */
    sequence?: number;
    /** ID of the `ConversationDetail` row this message came from (window-assembled messages only) */
    conversationDetailId?: string;
    /** True only on the synthetic first message carrying the persisted cross-turn conversation summary */
    isConversationSummary?: boolean;
    /** On the summary message: the boundary row's Sequence — the summary covers all rows below it */
    summaryBoundarySequence?: number;
    /** ID of the user who wrote this message, when populated on `ConversationDetail` */
    userId?: string | null;
    /** Display name of the user who wrote this message, when available */
    userName?: string | null;
    /** ID of the AI agent that wrote this message, when populated on `ConversationDetail` */
    agentId?: string | null;
    /** Display name of the AI agent that wrote this message, when available */
    agentName?: string | null;
    /** Parent `ConversationDetail.ID` when this message replies to an earlier row */
    parentId?: string | null;
    /** Un-prefixed `ConversationDetail.Message` text when speaker attribution formatted `content` */
    rawContent?: string;
    /** True when this persisted message originated from an unverified/untrusted external sender (P1b). */
    isUntrustedExternal?: boolean;
    /** Preserved sender trust level for persisted inbound messages (`'verified_owner'` | `'untrusted_external'`). */
    senderTrustLevel?: 'verified_owner' | 'untrusted_external';
    /** True when raw untrusted external content was withheld from a subsequent trusted turn's LLM history (P1b-2). */
    contentWithheld?: boolean;
    /**
     * Alpha-sequence artifact IDs (e.g. `['A']`, `['A', 'B']`) registered in `ArtifactToolManager`
     * for this action/tool result message's large or expirable outputs. Preserved across message
     * compaction and removal so the compacted or stubbed message can remind the model which
     * artifact handle(s) hold the full queryable data (`get_rows`, `search_rows`, `filter`,
     * `aggregate`, `grep`, `get_lines`, `json_path`, `json_iterate`, `get_full`).
     */
    artifactIds?: string[];
    /**
     * True on the framework-authored trailing message that carries the loop agent's volatile
     * per-iteration state (date/time, Scratchpad, Payload, and a relocated specialization) as the
     * final message of each request. It is appended to a COPY of the history for a
     * single request and never persisted. Provider adapters may use it to place prompt-cache
     * breakpoints on the message BEFORE it, so the stable history caches and only this fragment
     * is re-processed each iteration.
     */
    volatileState?: boolean;
}

/**
 * Agent conversation message with typed metadata.
 */
export type AgentChatMessage = ChatMessage<AgentChatMessageMetadata>;

/**
 * Event types for message lifecycle callbacks.
 */
export type MessageLifecycleEventType = 'message-expired' | 'message-compacted' | 'message-removed' | 'message-expanded';

/**
 * Event data for message lifecycle callbacks.
 */
export type MessageLifecycleEvent = {
    /** Type of lifecycle event */
    type: MessageLifecycleEventType;
    /** Turn number when the event occurred */
    turn: number;
    /** Index of the message in the conversation array */
    messageIndex: number;
    /** The message that was affected */
    message: AgentChatMessage;
    /** Human-readable reason for the event */
    reason: string;
    /** Number of tokens saved (for compaction events) */
    tokensSaved?: number;
}

/**
 * Callback function type for message lifecycle events.
 */
export type MessageLifecycleCallback = (event: MessageLifecycleEvent) => void;

/**
 * Runtime override for message expiration behavior.
 * When specified in ExecuteAgentParams, these values take precedence over
 * the AIAgentAction configuration for all action results in this agent run.
 */
export type MessageExpirationOverride = {
    /** Number of turns before expiration (overrides AIAgentAction.ResultExpirationTurns) */
    expirationTurns?: number;
    /** Mode for handling expired messages (overrides AIAgentAction.ResultExpirationMode) */
    expirationMode?: 'None' | 'Remove' | 'Compact';
    /** Mode for compacting expired messages (overrides AIAgentAction.CompactMode) */
    compactMode?: 'First N Chars' | 'AI Summary';
    /** Number of characters to keep when using 'First N Chars' mode (overrides AIAgentAction.CompactLength) */
    compactLength?: number;
    /** Prompt ID to use for AI Summary compaction (overrides AIAgentAction.CompactPromptID) */
    compactPromptId?: string;
    /** Whether to preserve original content for expansion (default: true) */
    preserveOriginalContent?: boolean;
}

/**
 * Request to expand a compacted message to its original content.
 */
export interface ExpandMessageRequest {
    /** Step type identifier */
    step: 'expand-message';
    /** Index of the message to expand in the conversation array */
    messageIndex: number;
    /** Optional reason for expanding the message */
    reason?: string;
}

/**
 * Values fixed by the caller for actions' input parameters: Action ID → parameter name → value.
 * {@link ExecuteAgentParams.boundActionParams} states the rules the agent applies to them.
 *
 * @since 6.2.0
 */
export type BoundActionParams = Record<string, Record<string, unknown>>;

/**
 * Scope options for runtime action changes.
 * Determines which agents in the execution hierarchy the change applies to.
 *
 * @since 2.123.0
 */
export type ActionChangeScope =
    /** Applies to all agents in the hierarchy (root + all sub-agents) */
    | 'global'
    /** Applies only to the root agent */
    | 'root'
    /** Applies to all sub-agents but NOT the root agent */
    | 'all-subagents'
    /** Applies only to specific agents identified by agentIds */
    | 'specific';

/**
 * Mode options for runtime action changes.
 * Determines how the action change is applied.
 *
 * @since 2.123.0
 */
export type ActionChangeMode =
    /** Add actions to the existing set */
    | 'add'
    /** Remove actions from the existing set */
    | 'remove';

/**
 * Represents a runtime modification to an agent's available actions.
 *
 * Action changes allow callers to dynamically customize which actions are available
 * to agents at runtime, without modifying the agent's database configuration.
 * This is particularly useful for multi-tenant scenarios where different executions
 * of the same agent need access to different integrations.
 *
 * @example
 * ```typescript
 * // Add CRM and LMS actions to all agents in the hierarchy
 * const change: ActionChange = {
 *   scope: 'global',
 *   mode: 'add',
 *   actionIds: ['crm-search-action-id', 'lms-query-action-id']
 * };
 *
 * // Remove dangerous actions from sub-agents only
 * const restrictChange: ActionChange = {
 *   scope: 'all-subagents',
 *   mode: 'remove',
 *   actionIds: ['delete-record-action-id', 'execute-sql-action-id']
 * };
 *
 * // Add special actions to a specific sub-agent
 * const specificChange: ActionChange = {
 *   scope: 'specific',
 *   mode: 'add',
 *   actionIds: ['special-data-action-id'],
 *   agentIds: ['data-gatherer-sub-agent-id']
 * };
 * ```
 *
 * @since 2.123.0
 */
export interface ActionChange {
    /**
     * Scope of the action change - determines which agents it applies to.
     * - 'global': All agents in the hierarchy
     * - 'root': Only the root agent
     * - 'all-subagents': All sub-agents but not the root
     * - 'specific': Only agents listed in agentIds
     */
    scope: ActionChangeScope;

    /**
     * Mode of the action change.
     * - 'add': Add actions to the agent's available actions
     * - 'remove': Remove actions from the agent's available actions
     */
    mode: ActionChangeMode;

    /**
     * Array of Action entity IDs to add or remove.
     * These must be valid Action IDs from the Actions table.
     */
    actionIds: string[];

    /**
     * Array of Agent IDs that this change applies to.
     * Required when scope is 'specific', ignored otherwise.
     */
    agentIds?: string[];

    /**
     * Optional execution limits for actions being added.
     * Maps action IDs to their maximum executions per agent run.
     * Only applies when mode is 'add'. Ignored for 'remove' mode.
     *
     * @example
     * ```typescript
     * const change: ActionChange = {
     *   scope: 'global',
     *   mode: 'add',
     *   actionIds: ['search-action-id', 'email-action-id'],
     *   actionLimits: {
     *     'search-action-id': 10,    // Max 10 searches per run
     *     'email-action-id': 5       // Max 5 emails per run
     *   }
     * };
     * ```
     */
    actionLimits?: Record<string, number>;
}

/**
 * Represents a runtime modification to an agent's available **sub-agents**.
 *
 * The direct counterpart of {@link ActionChange}, for sub-agents instead of actions. Lets callers
 * dynamically add or remove which sub-agents an agent can delegate to at runtime, without modifying
 * the agent's database configuration (`AIAgent.ParentID` / `MJ: AI Agent Relationships`). Useful for
 * multi-tenant scenarios, security restrictions, and testing — mirroring action overrides.
 *
 * Scope/propagation semantics are identical to {@link ActionChange}:
 * - 'global': applies to all agents in the hierarchy (propagated as-is to sub-agents)
 * - 'root': applies only to the root agent (not propagated)
 * - 'all-subagents': applies to all sub-agents but not the root (propagated as 'global')
 * - 'specific': applies only to agents listed in `agentIds`
 *
 * @example
 * ```typescript
 * // Make an extra specialist sub-agent available to the whole hierarchy for this run
 * const change: SubAgentChange = {
 *   scope: 'global',
 *   mode: 'add',
 *   subAgentIds: ['fraud-specialist-agent-id']
 * };
 *
 * // Remove a sub-agent from a specific agent only
 * const restrict: SubAgentChange = {
 *   scope: 'specific',
 *   mode: 'remove',
 *   subAgentIds: ['risky-sub-agent-id'],
 *   agentIds: ['triage-agent-id']
 * };
 * ```
 *
 * @since 2.132.0
 */
export interface SubAgentChange {
    /** Scope — which agents this change applies to (see {@link ActionChangeScope}). */
    scope: ActionChangeScope;

    /** Mode — 'add' to make sub-agents available, 'remove' to take them away. */
    mode: ActionChangeMode;

    /**
     * Array of sub-agent (AIAgent) entity IDs to add or remove from the agent's available set.
     * These must be valid Agent IDs from the AI Agents table.
     */
    subAgentIds: string[];

    /**
     * Array of Agent IDs that this change applies to.
     * Required when scope is 'specific', ignored otherwise.
     */
    agentIds?: string[];
}

