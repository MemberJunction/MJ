import { AgentPayloadChangeRequest, ForEachOperation, WhileOperation, AgentResponseForm, ActionableCommand, AutomaticCommand, AgentScratchpad, AgentPipelineRequest, TaskGraphSpec, AgentDecisionRequest, AgentFinishIf, AgentHandoffRequest, ArtifactDirective } from "@memberjunction/ai-core-plus";
import { ArtifactToolCall } from "../ArtifactToolManager";
import { ConversationToolCall } from "../ConversationToolManager";
import { MemoryToolCall } from "../MemoryToolManager";
import { MemoryWriteRequest } from "../MemoryWriteManager";

// Re-export universal types for backward compatibility
export type { ForEachOperation, WhileOperation, ArtifactToolCall, ConversationToolCall, MemoryToolCall, MemoryWriteRequest, ArtifactDirective };

/**
 * Every value `nextStep.type` may take, in the canonical casing the dispatcher switches on.
 *
 * Exported because three things have to agree and used to agree only by hand: this union, the
 * validator's accept-list, and the exemplars shipped in `metadata/prompts/**` that teach models
 * what to emit. The compile-time checks below make the first two inseparable; the exemplar guard
 * in `__tests__/loop-exemplar-conformance.test.ts` binds the third to this constant, so a new step
 * type cannot be added without the exemplars being re-checked against it.
 *
 * Casing is load-bearing. `LoopAgentType.DetermineNextStep` switches on the raw value, so a
 * lower-cased `'chat'` passes validation (which compares case-insensitively) and then falls
 * through to `default:` — a forced Retry that costs a whole iteration.
 */
export const LOOP_NEXT_STEP_TYPES = [
    'Actions', 'ClientTools', 'Sub-Agent', 'Chat', 'Retry',
    'ForEach', 'While', 'Pipeline', 'Skill', 'Plan', 'Tasks', 'Handoff'
] as const;

/** The `nextStep.type` union, derived from the interface rather than restated. */
export type LoopNextStepType = NonNullable<LoopAgentResponse['nextStep']>['type'];

// Compile-time proof that LOOP_NEXT_STEP_TYPES and the interface's union are the SAME set.
// Both directions are checked: a plain `readonly LoopNextStepType[]` annotation accepts a SUBSET,
// so it catches an invented value but not a forgotten one — hence the second Exclude.
type _ListedButNotInTheUnion = Exclude<(typeof LOOP_NEXT_STEP_TYPES)[number], LoopNextStepType>;
type _InTheUnionButNotListed = Exclude<LoopNextStepType, (typeof LOOP_NEXT_STEP_TYPES)[number]>;
const _noInventedValues: _ListedButNotInTheUnion extends never ? true : never = true;
const _noForgottenValues: _InTheUnionButNotListed extends never ? true : never = true;

/**
 * Response structure for Loop Agent Type
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface LoopAgentResponse<P = any> {
    /**
     * Task completion status. true = terminate loop, false = continue
     */
    taskComplete?: boolean;
    
    /**
     * Plain text message (<100 words). Required for 'Chat' type, omit for others
     */
    message?: string;

    /**
     * Optional response form to collect structured user input.
     * When present, UI will render appropriate input controls.
     * @since 2.116.0
     */
    responseForm?: AgentResponseForm;

    /**
     * Optional actionable commands shown as clickable buttons/links.
     * Typically used after completing work to provide navigation to created/modified resources.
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
     * Payload changes. Omit if no changes needed
     */
    payloadChangeRequest?: AgentPayloadChangeRequest<P>;

    /**
     * Optional directive controlling how the agent's payload artifact is created or versioned
     * when the run completes (`behavior: 'create-new' | 'version-source' | 'suppress'`,
     * optional `targetArtifactId`, `name`, and `description`).
     */
    artifactDirective?: ArtifactDirective;
    
    /**
     * Private working memory — not shared with parent or sub-agents.
     * Processed inline on the same turn as other response fields (zero turn cost).
     * Use for internal reasoning notes and structured task tracking.
     * @since 2.46.0
     */
    scratchpad?: AgentScratchpad;

    /**
     * Decision requests answered inline on the same turn (zero turn cost)
     * by a fast decision model. Results arrive on the next turn.
     */
    decisions?: AgentDecisionRequest[];

    /**
     * Artifact tool invocations — explore input artifacts without
     * dumping full content into context. Processed inline on the same
     * turn as other response fields (zero turn cost). Results are
     * injected into the next turn's prompt via _ARTIFACT_TOOL_RESULTS.
     */
    artifactToolCalls?: ArtifactToolCall[];

    /**
     * Conversation-history retrieval tool invocations — page exact pre-summary
     * messages back into context by their persisted `Sequence` handles, or search
     * the full stored history. Processed inline on the same turn as other response
     * fields (zero turn cost); results are injected as a conversation message on
     * the next turn. Only honored when the run has a conversationId.
     */
    conversationToolCalls?: ConversationToolCall[];

    /**
     * In-flight memory search & graph expansion tool invocations. Processed inline
     * on the same turn (zero turn cost); results are injected into the next turn's
     * context. Only honored when the agent has `AllowInFlightMemorySearch` enabled.
     */
    memoryToolCalls?: MemoryToolCall[];

    /**
     * Durable memory writes — record facts/preferences that persist across
     * runs. Processed inline on the same turn as other response fields (zero
     * turn cost). Each write lands as a Provisional agent note — immediately
     * injectable into future runs, later hardened or pruned by the Memory
     * Manager. Only honored when the agent has AllowMemoryWrite enabled; the
     * framework enforces type restriction, scope clamping, deduplication,
     * and per-run caps.
     */
    memoryWrites?: MemoryWriteRequest[];

    /**
     * Internal reasoning for debugging
     */
    reasoning?: string;
    
    /**
     * Confidence level (0.0-1.0)
     */
    confidence?: number;

    /**
     * Next action. Required when taskComplete=false
     */
    nextStep?: {
        /**
         * Operation type: 'Actions' | 'ClientTools' | 'Sub-Agent' | 'Chat' | 'Retry' | 'ForEach' | 'While' | 'Pipeline' | 'Skill' | 'Plan' | 'Tasks' | 'Handoff'
         */
        type: 'Actions' | 'ClientTools' | 'Sub-Agent' | 'Chat' | 'Retry' | 'ForEach' | 'While' | 'Pipeline' | 'Skill' | 'Plan' | 'Tasks' | 'Handoff';

        /**
         * Actions to execute (when type='Actions')
         */
        actions?: Array<{
            name: string;
            params: Record<string, unknown>;
        }>;

        /**
         * Tool pipeline to run server-side (when type='Pipeline'). Like client tools, it is a
         * yield/await action: the agent cannot know the result until it executes, so the loop runs
         * the pipeline inline, injects the final output, and forces one more turn. Only the final
         * step's output enters the context window. Modeling it as a `nextStep.type` (rather than a
         * top-level field) makes it structurally mutually exclusive with Actions/Chat/etc. — the LLM
         * cannot accidentally request a pipeline AND another step in the same turn.
         */
        pipeline?: AgentPipelineRequest;

        /**
         * Index of a compacted message to expand (when type='Retry').
         * The message is restored to full content and the prompt re-runs.
         */
        messageIndex?: number;

        /**
         * Reason for expanding the message (when type='Retry')
         */
        reason?: string;

        /**
         * Sub-agent details (when type='Sub-Agent')
         */
        subAgent?: {
            name: string;

            /**
             * Instructions for the sub-agent, NOT the payload, that is handled elsewhere
             */
            message: string;

            /**
             * Extra parameters - NOT the payload, only use these if the sub-agent
             * specifically **defines** parameters in its metadata, otherwise these will be
             * ignored and waste tokens!
             */
            templateParameters?: Record<string, any>;

            /**
             * true=end parent, false=continue
             */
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
        };

        /**
         * Multiple sub-agents to run in parallel (when type='Sub-Agent')
         */
        subAgents?: Array<{
            name: string;
            message: string;
            templateParameters?: Record<string, any>;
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
        }>;

        /**
         * Client tools to invoke (when type='ClientTools').
         * Supports both PascalCase (spec) and camelCase (LLM convenience).
         */
        clientTools?: Array<{
            Name?: string;
            name?: string;
            Params?: Record<string, unknown>;
            params?: Record<string, unknown>;
            TimeoutMs?: number;
            timeoutMs?: number;
            Description?: string;
            description?: string;
        }>;

        /**
         * ForEach operation details (when type='ForEach')
         */
        forEach?: ForEachOperation;

        /**
         * While operation details (when type='While')
         */
        while?: WhileOperation;

        /**
         * Skills to activate (when type='Skill'). Reference by catalog Name only — you only ever
         * see name + description for skills you haven't activated yet (progressive disclosure).
         * Activating a skill appends its full instructions to your context and enables its
         * bundled Actions/sub-agents for the rest of this run. This is NOT a nested agent run.
         */
        skills?: Array<{
            name: string;
            /**
             * Brief (one sentence) rationale for why you are activating this skill — what the
             * current task needs that the skill provides. Recorded in the run's audit trail
             * (AIAgentRunStep.Skills) so humans can review why capabilities were expanded.
             */
            reason?: string;
        }>;

        /**
         * The proposed plan (when type='Plan', Plan Mode only). Presenting a plan pauses the run
         * and asks the human to approve or edit it via a response-form card before you may execute
         * any Actions or Sub-Agents. See the Plan Mode section for when this is required.
         */
        plan?: string;

        /**
         * Durable task graph to submit (when type='Tasks'). Required for that type.
         *
         * The distinction from `subAgents[]` is durability, not parallelism. `subAgents[]` is
         * *ephemeral* fan-out: it blocks this run and dies with it. `Tasks` is *durable* fan-out —
         * dependency-ordered, persisted as real Task rows, visible in the Tasks UI, resumable after
         * a restart, and able to wait on a human. Emitting one ends your turn; a server-side
         * dispatcher executes the graph independently and (per `continuation`) either posts the
         * results into the conversation or starts you a fresh turn with the outcome.
         */
        tasks?: TaskGraphSpec;

        /**
         * Conversation handoff details (when type='Handoff'). Required for that type.
         *
         * Transfers the conversation turn to another agent so that agent answers in this
         * conversation as itself, with its own settings. Emitting one ends your turn; put
         * everything the target agent needs in `brief`. Use `Handoff` when another agent
         * should own the request, and `Sub-Agent` when you need a result back.
         */
        handoff?: AgentHandoffRequest;

        /**
         * Conditional completion gate for Actions or Sub-Agent steps.
         * Evaluated inline after the step executes: if all questions pass the probability
         * threshold, the agent completes immediately with `message` without an extra turn.
         */
        finishIf?: AgentFinishIf;
    };
}

//\n{@include ../../../CorePlus/src/agent-payload-change-request.ts}
//\n{@include ../../../CorePlus/src/response-forms.ts}