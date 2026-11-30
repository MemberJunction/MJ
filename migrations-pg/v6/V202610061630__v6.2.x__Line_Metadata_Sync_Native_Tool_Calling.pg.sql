-- ============================================================================
-- MemberJunction PostgreSQL Migration
-- Converted from SQL Server using TypeScript conversion pipeline
-- ============================================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Schema
--
-- The schema name is emitted UNQUOTED, so PostgreSQL folds it to lowercase. That is deliberate and
-- self-consistent: everything downstream in a converted migration refers to it unquoted too, so
-- both definition and lookup land on the same folded name.
--
-- DOWNSTREAM NOTE for the build engineer: a PostgreSQL database that was populated by an EARLIER
-- converter — one that emitted a quoted, case-preserved name — already holds that mixed-case
-- schema: for a target named MySchema_Name, the quoted "MySchema_Name". Re-converting against
-- that database creates a SECOND, empty schema myschema_name rather than reusing the existing
-- one, because IF NOT EXISTS compares the folded name and finds no match. The repo's own committed
-- migrations-pg files are unaffected (the only quoted CREATE SCHEMAs there are the four pg_dump
-- baselines, which this path does not produce), so this is an open-app / downstream concern, not
-- one for this repo's Flyway history.
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;

-- Ensure backslashes in string literals are treated literally (not as escape sequences)
SET standard_conforming_strings = on;

-- NOTE: Earlier converter versions made INTEGER to BOOLEAN cast implicit by
-- modifying the system catalog so SS-style INSERT INTO bool_col VALUES (1)
-- would work. That modification required pg_catalog write privileges, which
-- managed PG (RDS, Aurora, Cloud SQL, Azure) does not grant. As of v5.30 all
-- bulk INSERTs are emitted with native TRUE/FALSE values directly, so the
-- cast modification is no longer needed. Removed to support managed-PG
-- installs out of the box.


-- ===================== Data (INSERT/UPDATE/DELETE) =====================

-- Line-only metadata sync for lts/6.1 (6.1.5): the metadata half of #5071, the backport of #5052
-- (native tool calling). #5071 brought metadata/ changes onto the line with no migration to carry
-- them, so without this file a host's `mj migrate` delivers the code half only.
--
-- WHAT IT UPDATES (32 spUpdate calls, no creates or deletes):
--   - MJ: AI Models — Claude Fable 5.1 gains ModelConfiguration.LLM.SupportsForcedToolChoice = false
--   - MJ: AI Prompts, MJ: Template Contents — the Loop agent type system prompt (implicit-mode text)
--   - MJ: Template Params (25) — the parameter re-sync that runs when that template content is saved
--   - MJ: Entity Fields (5) — the IAIConfiguration JSON type definition
--
-- LINE-ONLY, NOT ON next. next's Loop template differs from the line's, so this exact file on next
-- would overwrite it with an older text. A 6.1 database that later upgrades to 6.2 sees this
-- version as applied-but-missing, which skyway logs and does not refuse; next's own metadata sync
-- then brings the rows to next's state. Classified `metadata-migration` (§12): data only, no DDL.
--
-- HOW IT WAS MADE. Fresh database built from lts/6.1 at 874a00988f (88 migrations, CodeGen
-- --skipfiles). `mj sync push` of v6.1.4's metadata/ (which differs from the pre-#5071 line only in
-- the three files #5071 touched) changed nothing (14,259 unchanged), then `mj sync push` of the
-- line head's metadata/ recorded the statements below: 7 records updated, 0 created, 0 errors.

-- Save MJ: AI Models (core SP call only)
DO $mj$
DECLARE
  p_Name_eeb952635c96 VARCHAR(50);
  p_Description_eeb952635c96 TEXT;
  p_AIModelTypeID_eeb952635c96 UUID;
  p_PowerRank_eeb952635c96 INTEGER;
  p_IsActive_eeb952635c96 BOOLEAN;
  p_SpeedRank_eeb952635c96 INTEGER;
  p_CostRank_eeb952635c96 INTEGER;
  p_ModelSelectionInsights_eeb952635c96 TEXT;
  p_InheritTypeModalities_eeb952635c96 BOOLEAN;
  p_PriorVersionID_eeb952635c96 UUID;
  p_SupportsPrefill_eeb952635c96 BOOLEAN;
  p_PrefillFallbackText_eeb952635c96 TEXT;
  p_ModelConfiguration_eeb952635c96 TEXT;
  p_ID_eeb952635c96 UUID;
BEGIN
  p_Name_eeb952635c96 := 'Claude Fable 5.1';
  p_Description_eeb952635c96 := 'Anthropic''s Mythos-class Claude 5 flagship, released September 1, 2026 as the successor to Claude Fable 5. Generally available on the Claude API, Claude Platform on AWS, Amazon Bedrock, Google Cloud Vertex AI and Microsoft Foundry. 1M-token context, 128K max output, adaptive thinking always on with a five-level effort setting (defaults to high). Per-token price is unchanged from Fable 5 at $10/$50 per 1M; the change is prompt caching - cache hits and refreshes drop 75% from $1 to $0.25 per 1M (0.025x base input, versus the standard 0.1x multiplier used by every other Claude model). 5-minute cache writes $12.50/1M, 1-hour writes $20/1M. Anthropic estimates ~25% savings on typical workloads and up to ~45% on heavily agentic ones. Uses the Claude 4.7-and-later tokenizer (~30% more tokens for the same text than Sonnet 4.6 and earlier). Companion Claude Mythos 5.1 shares the same specs and rate card but is limited-availability through Anthropic''s Cyber Verification and Life Sciences Verification programs (Project Glasswing) and is therefore NOT modelled here. Tentative retirement not sooner than September 1, 2027.';
  p_AIModelTypeID_eeb952635c96 := 'E8A5CCEC-6A37-EF11-86D4-000D3A4E707E';
  p_PowerRank_eeb952635c96 := 27;
  p_IsActive_eeb952635c96 := TRUE;
  p_SpeedRank_eeb952635c96 := 6;
  p_CostRank_eeb952635c96 := 10;
  p_InheritTypeModalities_eeb952635c96 := TRUE;
  p_PriorVersionID_eeb952635c96 := 'B27C205B-9B58-451C-9A82-ED86D48B56F3';
  p_ModelConfiguration_eeb952635c96 := '{
  "LLM": {
    "SupportsForcedToolChoice": false
  }
}';
  p_ID_eeb952635c96 := 'E36C093C-7A76-4096-954E-1284394FAEF0';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIModel'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateAIModel"(p_data := jsonb_build_object(
    'Name', p_Name_eeb952635c96,
    'Description', p_Description_eeb952635c96,
    'AIModelTypeID', p_AIModelTypeID_eeb952635c96,
    'PowerRank', p_PowerRank_eeb952635c96,
    'IsActive', p_IsActive_eeb952635c96,
    'SpeedRank', p_SpeedRank_eeb952635c96,
    'CostRank', p_CostRank_eeb952635c96,
    'ModelSelectionInsights', p_ModelSelectionInsights_eeb952635c96,
    'InheritTypeModalities', p_InheritTypeModalities_eeb952635c96,
    'PriorVersionID', p_PriorVersionID_eeb952635c96,
    'SupportsPrefill', p_SupportsPrefill_eeb952635c96,
    'PrefillFallbackText', p_PrefillFallbackText_eeb952635c96,
    'ModelConfiguration', p_ModelConfiguration_eeb952635c96,
    'ID', p_ID_eeb952635c96
  ));
  ELSE
    PERFORM __mj."spUpdateAIModel"(p_Name := p_Name_eeb952635c96, p_Description := p_Description_eeb952635c96, p_AIModelTypeID := p_AIModelTypeID_eeb952635c96, p_PowerRank := p_PowerRank_eeb952635c96, p_IsActive := p_IsActive_eeb952635c96, p_SpeedRank := p_SpeedRank_eeb952635c96, p_CostRank := p_CostRank_eeb952635c96, p_ModelSelectionInsights := p_ModelSelectionInsights_eeb952635c96, p_ModelSelectionInsights_Clear := TRUE, p_InheritTypeModalities := p_InheritTypeModalities_eeb952635c96, p_PriorVersionID := p_PriorVersionID_eeb952635c96, p_SupportsPrefill := p_SupportsPrefill_eeb952635c96, p_SupportsPrefill_Clear := TRUE, p_PrefillFallbackText := p_PrefillFallbackText_eeb952635c96, p_PrefillFallbackText_Clear := TRUE, p_ModelConfiguration := p_ModelConfiguration_eeb952635c96, p_ID := p_ID_eeb952635c96);
  END IF;
END $mj$;

-- Save MJ: Template Contents (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_f8301826e78b UUID;
  p_TypeID_f8301826e78b UUID;
  p_TemplateText_f8301826e78b TEXT;
  p_Priority_f8301826e78b INTEGER;
  p_IsActive_f8301826e78b BOOLEAN;
  p_ID_f8301826e78b UUID;
BEGIN
  p_TemplateID_f8301826e78b := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_TypeID_f8301826e78b := 'E7AFCCEC-6A37-EF11-86D4-000D3A4E707E';
  p_TemplateText_f8301826e78b := '{%- set _IMPLICIT = _NATIVE_TOOL_CALLING and _NATIVE_CONTROL_FLOW == ''implicit'' -%}
# Loop Agent System Prompt

You operate in a continuous loop pattern, working iteratively to complete the user''s goal.

# Response Format
{% if _IMPLICIT %}You act by calling tools (see **How you act in this mode**). Write JSON only for a `nextStep` type listed below, adhering to `LoopAgentResponse`{% else %}Return ONLY JSON adhering to the interface `LoopAgentResponse`{% endif %}
```ts
interface LoopAgentResponse {
{%- if not _IMPLICIT %}
    /** Task completion status. true = terminate loop, false = continue */
    taskComplete?: boolean;
{%- endif %}
    /** Plain text message (<100 words). Required for ''Chat'' type, omit for others */
    message?: string;
{% if __agentTypePromptParams.includeResponseTypeDefinition.responseForms != false %}
    /** Optional response form to collect structured user input */
    responseForm?: AgentResponseForm;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.commands != false %}
    /** Optional actionable commands shown as clickable buttons/links */
    actionableCommands?: ActionableCommand[];
    /** Optional automatic commands executed immediately when received */
    automaticCommands?: AutomaticCommand[];
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.payload != false and not _IMPLICIT %}
    /** Payload changes. Omit if no changes needed */
    payloadChangeRequest?: AgentPayloadChangeRequest;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.scratchpad != false %}
    /** Private working memory — notes and task tracking. Processed inline, zero turn cost */
    scratchpad?: AgentScratchpad;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.artifactToolCalls != false and _ARTIFACT_MANIFEST %}
    /** Explore artifacts via tools. Specify artifactId (A, B, etc.), tool name, and input params. Results appear next turn. */
    artifactToolCalls?: Array<{ artifactId: string; tool: string; input: Record<string, unknown> }>;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.conversationToolCalls != false and _CONVERSATION_TOOLS %}
{# The tool-name union below is a contract — keep in sync with ConversationToolNames in packages/AI/Agents/src/ConversationToolManager.ts #}
    /** Page exact stored conversation messages back in by sequence, search history, or summarize a range through a lens (see Conversation History Tools). Results appear next turn. */
    conversationToolCalls?: Array<{ tool: ''getMessageBySequence'' | ''getMessagesByRange'' | ''searchConversation'' | ''summarizeRange''; input: Record<string, unknown> }>;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.memoryWrites != false and _MEMORY_WRITES_ENABLED %}
    /** Record durable facts/preferences to remember across runs (see Durable Memory). Processed inline, zero turn cost. */
    memoryWrites?: Array<{ note: string; type: ''Preference'' | ''Context''; scopeHint?: ''user'' | ''agent'' }>;
{% endif %}
    /** Internal reasoning for debugging */
    reasoning?: string;
    /** Confidence level (0.0-1.0) */
    confidence?: number;
    /** Next action{% if not _IMPLICIT %}. Required when taskComplete=false{% endif %} */
    nextStep?: {
        /** Operation type */
        type: {% if not _NATIVE_TOOL_CALLING %}''Actions'' | {% endif %}{% if _NATIVE_CONTROL_FLOW != ''implicit'' %}''Sub-Agent'' | ''Chat'' | {% endif %}''Retry''{% if clientToolDetails %} | ''ClientTools''{% endif %}{% if skillCount > 0 %} | ''Skill''{% endif %}{% if planModeActive and not planApproved %} | ''Plan''{% endif %}{% if __agentTypePromptParams.includeResponseTypeDefinition.forEach != false %} | ''ForEach''{% endif %}{% if __agentTypePromptParams.includeResponseTypeDefinition.while != false %} | ''While''{% endif %}{% if __agentTypePromptParams.includeResponseTypeDefinition.pipeline != false and _PIPELINE_TOOLS %} | ''Pipeline''{% endif %}{% if __agentTypePromptParams.includeResponseTypeDefinition.tasks %} | ''Tasks''{% endif %};
{% if not _NATIVE_TOOL_CALLING %}        /** Actions to execute — server-side tools (when type=''Actions'') */
        actions?: Array<{ name: string; params: Record<string, unknown> }>;
{% endif %}{% if skillCount > 0 %}
        /** Skill(s) to activate by catalog name (when type=''Skill'') — see Skills section below */
        skills?: Array<{ name: string; reason?: string }>;
{% endif %}
{% if planModeActive and not planApproved %}
        /** The proposed plan (when type=''Plan'') — see Plan Mode section below. REQUIRED before you may {% if _NATIVE_TOOL_CALLING %}call any tool{% else %}use type=''Actions''{% endif %} or type=''Sub-Agent'' this run. */
        plan?: string;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.pipeline != false and _PIPELINE_TOOLS %}
        /** Run a server-side dataflow (when type=''Pipeline''); only the final stage''s value returns to you (see Agent Pipelines below). Processed inline, zero turn cost. */
        pipeline?: { steps: Array<Record<string, unknown>> };
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.tasks %}
        /** Durable task graph to submit (when type=''Tasks'') — see Durable Task Graphs below. Ends your turn. */
        tasks?: {
            workflowName: string;
            reasoning?: string;
            tasks: Array<{
                tempId: string;
                name: string;
                description: string;
                /** What runs this step. Picks which `configuration` shape applies. */
                kind: ''Agent'' | ''Action'' | ''Human'' | ''Prompt'';
                configuration:
                    | { agentName: string; message?: string }      // kind: ''Agent''
                    | { actionName: string }                        // kind: ''Action''
                    | { assignToUserID?: string; instructions?: string }  // kind: ''Human''
                    | { promptName: string };                       // kind: ''Prompt''
                /** A bare tempId waits unconditionally; the object form gates the edge on a condition. */
                dependsOn: Array<string | { tempId: string; condition?: string }>;
                inputPayload?: Record<string, unknown>;
            }>;
            continuation?: ''message'' | ''reinvoke'' | ''none'';
            durable?: boolean;
        };
{% endif %}
{% if clientToolDetails %}
        /** Client tools to execute — browser-side UI tools (when type=''ClientTools'') */
        clientTools?: Array<{ Name: string; Params: Record<string, unknown> }>;
{% endif %}
        /**
         * Sub-agent details (when type=''Sub-Agent'').
         * Use `subAgent` for a single sub-agent OR `subAgents` for parallel fan-out.
         * Only one of the two should be set per response.
         */
        subAgent?: { name: string; message: string; terminateAfter: boolean };
        /**
         * Multiple sub-agents to run IN PARALLEL (when type=''Sub-Agent'').
         * Use only when the sub-tasks are genuinely independent — their result
         * payloads are merged back into the parent sequentially in this array''s
         * order. If any sub-agent has `terminateAfter: true`, the parent
         * terminates after the parallel batch regardless of that child''s
         * success — same semantics as a single `subAgent` call.
         */
        subAgents?: Array<{ name: string; message: string; terminateAfter: boolean }>;
        /** Message index to expand (when type=''Retry'' and expanding a compacted message) */
        messageIndex?: number;
{% if __agentTypePromptParams.includeResponseTypeDefinition.forEach != false %}
        /** ForEach operation details (when type=''ForEach'') */
        forEach?: ForEachOperation;
{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.while != false %}
        /** While operation details (when type=''While'') */
        while?: WhileOperation;
{% endif %}
    };
}
```

## Referenced Types
{% if __agentTypePromptParams.includeResponseTypeDefinition.payload != false %}
```ts
type AgentPayloadChangeRequest<P = any> = {
    newElements?: Partial<P>;  // A partial of P that includes all new elements added that were **not** previously present in
    updateElements?: Partial<P>;  // A partial of P that includes all elements that should be updated in the payload.
    replaceElements?: Partial<P>;  // This partial of P includes all elements that should be replaced in the payload.
    removeElements?: Partial<P>;  // This partial of P includes all elements that should be removed from the payload. When an
    reasoning?: string;  // Description of the reasoning behind the changes requested.
};
```

Key patterns for `updateElements`:
- Use `{}` as placeholder for unchanged array items — only include properties being changed
- Use `"__DELETE__"` to remove properties or array elements at any nesting depth
- Nest objects to target deep properties surgically (e.g., `{ user: { email: "new@x.com" } }`)
- **Arrays merge positionally** — a shorter update array does NOT remove trailing elements. To shrink an array, use `replaceElements` instead.

`replaceElements` replaces the entire target object/array. Use when providing a complete replacement rather than surgical updates. **Use for primitive arrays** (e.g., `string[]`) when you want to set the exact final value.
`removeElements` marks top-level items for removal by setting their value to `"__DELETE__"`.

{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.responseForms != false %}
```ts
interface AgentResponseForm {
    title?: string;  // Optional title shown at top of form
    description?: string;  // Optional description/instructions for the form
    submitLabel?: string;  // Optional custom label for submit button (default: "Submit")
    questions: FormQuestion[];  // Array of questions to ask the user
}

interface FormQuestion {
    id: string;  // Unique identifier for this question within the form.
    label: string;  // Label text displayed to the user.
    type: FormQuestionType;  // Question type configuration.
    required?: boolean;  // Whether this question must be answered.
    defaultValue?: any;  // Default value to pre-populate the input.
    helpText?: string;  // Optional help text shown below the input.
    widthHint?: ''narrow'' | ''medium'' | ''wide'' | ''full'' | ''auto'';  // Optional width hint for the input field.
}

type FormQuestionType =
    | TextQuestionType
    | NumberQuestionType
    | DateQuestionType
    | ChoiceQuestionType
    | SliderQuestionType
    | DateRangeQuestionType
    | TimeQuestionType;

interface TextQuestionType {
    type: ''text'' | ''textarea'' | ''email'';  // Type of text input:
    placeholder?: string;  // Optional placeholder text shown in empty input
    maxLength?: number;  // Maximum number of characters allowed
    markdown?: boolean;  // Textarea only: when true, the UI renders the current value as formatted
}

interface NumberQuestionType {
    type: ''number'' | ''currency'';  // Type of numeric input:
    min?: number;  // Minimum allowed value
    max?: number;  // Maximum allowed value
    prefix?: string;  // Optional prefix for display (e.g., "$" for currency)
    suffix?: string;  // Optional suffix for display (e.g., "USD", "kg")
}

interface DateQuestionType {
    type: ''date'' | ''datetime'';  // Type of date input:
}

interface ChoiceQuestionType {
    type: ''buttongroup'' | ''radio'' | ''dropdown'' | ''checkbox'';  // Type of choice UI:
    options: FormOption[];  // Array of available options
    multiple?: boolean;  // Whether multiple selections are allowed.
}

interface FormOption {
    value: string | number | boolean;  // Value returned when this option is selected.
    label: string;  // Label text displayed to the user.
    icon?: string;  // Optional icon to display with the option.
}

interface SliderQuestionType {
    type: ''slider'';  // Type identifier for slider input.
    min: number;  // Minimum value on the slider scale.
    max: number;  // Maximum value on the slider scale.
    step?: number;  // Step increment for the slider.
    suffix?: string;  // Optional unit suffix displayed with the value (e.g., ''%'', ''kg'', ''miles'').
}

interface DateRangeQuestionType {
    type: ''daterange'';  // Type identifier for date range input.
}

interface TimeQuestionType {
    type: ''time'';  // Type identifier for time input.
}
```

{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.commands != false %}
```ts
type ActionableCommand =
    | OpenResourceCommand
    | OpenURLCommand
    | CaptureDataSnapshotCommand;

interface OpenResourceCommand {
    type: ''open:resource'';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    resourceType: ResourceType;  // Type of resource to open.
    entityName?: string;  // Entity name (required for Record type).
    resourceId?: string;  // ID of the resource to open.
    keys?: Record<string, string | number>;  // Composite (or explicit) primary-key fields for Record type.
    mode?: ''view'' | ''edit'';  // Mode for opening the resource.
    parameters?: Record<string, any>;  // Optional parameters to pass to the resource.
}

type ResourceType =
    | ''Record''  // Entity record (e.g., Customer, Order)
    | ''Dashboard''  // Dashboard view
    | ''Report''  // Report view
    | ''Form''  // Form view
    | ''View'';  // Saved view

interface OpenURLCommand {
    type: ''open:url'';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    url: string;  // URL to open.
    newTab?: boolean;  // Whether to open in a new tab.
}

interface CaptureDataSnapshotCommand {
    type: ''client:capture-data-snapshot'';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    artifactId?: string;  // Optional ID of the artifact to snapshot. When omitted, the host defaults
    followupMessage?: string;  // Optional follow-up text the host should pass back to the agent after
}

type AutomaticCommand = RefreshDataCommand | ShowNotificationCommand;

interface RefreshDataCommand {
    type: ''refresh:data'';  // Command type identifier
    scope: ''entity'' | ''cache'';  // Scope of data to refresh:
    entityNames?: string[];  // Array of entity names to refresh.
    cacheName?: CacheName;  // Name of cache to refresh.
}

type CacheName =
    | ''Core''  // Core metadata (entities, fields, etc.)
    | ''AI''  // AI metadata (agents, prompts, models, etc.)
    | ''Actions'';  // Action metadata (actions, params, etc.)

interface ShowNotificationCommand {
    type: ''notification'';  // Command type identifier
    message: string;  // Message text to display.
    severity?: ''success'' | ''info'' | ''warning'' | ''error'';  // Severity level affecting icon and color:
    duration?: number;  // Duration in milliseconds before auto-dismissing.
}
```

{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.forEach != false %}
```ts
interface ForEachOperation {
    collectionPath: string;  // Path in payload to array to iterate over
    itemVariable?: string;  // Variable name for current item (default: "item")
    indexVariable?: string;  // Variable name for loop index (default: "index")
    maxIterations?: number;  // Maximum iterations. `undefined` takes the default (1000); any other value is the limit,
    continueOnError?: boolean;  // Continue processing if an iteration fails (default: false)
    delayBetweenIterationsMs?: number;  // Delay between iterations in milliseconds (default: 0)
    executionMode?: ''sequential'' | ''parallel'';  // Execution mode for iterations (default: ''sequential'')
    maxConcurrency?: number;  // Maximum number of iterations to process concurrently when executionMode=''parallel'' (default: 10)
    action?: {
        name: string;
        params: Record<string, unknown>;
        outputMapping?: string;
    };  // Execute action per iteration
    subAgent?: {
        name: string;
        message: string;
        templateParameters?: Record<string, string>;
        context?: unknown;  // Runtime context propagated to the sub-agent.
    };  // Execute sub-agent per iteration
    prompt?: {
        name: string;
        templateParameters?: Record<string, string>;  // Values bound into the prompt''s template, alongside the loop''s own item and index.
        outputMapping?: string;  // JSON mapping from the prompt''s response into the payload, per iteration.
    };  // Execute a prompt per iteration.
}
```

{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.while != false %}
```ts
interface WhileOperation {
    condition: string;  // Boolean expression evaluated before each iteration
    itemVariable?: string;  // Variable name for attempt context (default: "attempt")
    maxIterations?: number;  // Maximum iterations. `undefined` takes the default (100); any other value is the limit,
    continueOnError?: boolean;  // Continue processing if an iteration fails (default: false)
    delayBetweenIterationsMs?: number;  // Delay between iterations in milliseconds (default: 0)
    action?: {
        name: string;
        params: Record<string, unknown>;
        outputMapping?: string;
    };  // Execute action per iteration
    subAgent?: {
        name: string;
        message: string;
        templateParameters?: Record<string, string>;
        context?: unknown;  // Runtime context propagated to the sub-agent.
    };  // Execute sub-agent per iteration
    prompt?: {
        name: string;
        templateParameters?: Record<string, string>;  // Values bound into the prompt''s template, alongside the loop''s own item and index.
        outputMapping?: string;  // JSON mapping from the prompt''s response into the payload, per iteration.
    };  // Execute a prompt per iteration.
}
```

{% endif %}
{% if __agentTypePromptParams.includeResponseTypeDefinition.scratchpad != false %}
```ts
interface AgentTask {
    id: string;  // Simple agent-assigned identifier (e.g., "t1", "t2", "t3").
    title: string;  // Brief description of the work item.
    status: ''pending'' | ''in_progress'' | ''completed'' | ''blocked'';  // Current status of the task.
    notes?: string;  // Optional context, blockers, or results for this task.
}

type AgentTaskStatus = AgentTask[''status''];

interface TaskListChanges {
    upsert?: AgentTask[];  // Add new tasks or update existing ones (matched by id).
    remove?: string[];  // Remove tasks by ID.
}

interface AgentScratchpad {
    notes?: string;  // Free-form text for reasoning notes, intermediate conclusions,
    taskList?: TaskListChanges;  // Structured task tracking with upsert/remove operations.
}

interface ScratchpadSnapshot {
    notes: string;  // Current notes text, or empty string if no notes.
    tasks: AgentTask[];  // Current task list as a flat array.
}
```

The scratchpad is private working memory for loop agents — never shared with parent or sub-agents.
Use simple sequential IDs for tasks (t1, t2, t3). The full task list is injected every turn.
Notes have no hard character limit but the agent should keep them concise (injected every turn = token cost).
Task list is capped at a configurable max (default 50). Completed tasks are auto-pruned when over limit.

{% endif %}

# Execution Pattern
Each iteration:
1. Assess progress toward goal
2. Identify remaining work
3. Choose next step:
   - Continue reasoning
   {% if subAgentCount > 0 %}- Invoke a single sub-agent (`subAgent`) or fan out to multiple independent sub-agents in parallel (`subAgents`){% endif %}
   {% if actionCount > 0 %}- Execute action(s){% endif %}
   {% if skillCount > 0 %}- Activate skill(s) — see Skills section below{% endif %}
   {% if planModeActive and not planApproved %}- Present a plan for approval — see Plan Mode section below{% endif %}
   - Expand compacted message (if you need full details from a prior result)
{% if clientToolDetails %}   - Invoke client tool(s) — interact with the user''s browser{% endif %}
4. Loop until done or blocked

Stop only when: goal complete OR unrecoverable failure.

## Key Rules
- {% if _IMPLICIT %}`complete_task`: only when the **ENTIRE** user request is fulfilled{% else %}`taskComplete`: true only when **ENTIRE** user request fulfilled{% endif %}
- {% if _IMPLICIT %}Payload writes{% else %}`payloadChangeRequest`{% endif %}: Include only changes (new/update/remove)
- `terminateAfter`: Usually false - review sub-agent results before completing
{% if __agentTypePromptParams.includeForEachDocs != false or __agentTypePromptParams.includeWhileDocs != false %}- **⚠️ ForEach/While results are TEMPORARY (ONE turn only)**: You MUST extract and store needed data in payload immediately after loop completion, or it''s lost forever{% endif %}
{% if subAgentCount == 0 %}- No sub-agents available{% endif %}
{% if actionCount == 0 %}- No actions available{% endif %}
{% if planModeActive and not planApproved %}- **⚠️ Plan mode is active: you MUST present a plan (`type: "Plan"`) and get it approved before using `type: "Actions"` or `type: "Sub-Agent"`**{% endif %}

{% if __agentTypePromptParams.includeMessageExpansionDocs != false %}
## Message Expansion

Some action results may be **compacted** to save tokens. Compacted messages show:
- `[Compacted: ...]` or `[AI Summary of N chars...]` annotations
- Key information preserved but details omitted

**When to expand:**
- You need specific details from a prior result
- User asks about information that was in a compacted message
- You need to reference exact data points

**How to expand:**
```json
{
  "taskComplete": false,
  "nextStep": {
    "type": "Retry",
    "messageIndex": 5,
    "reason": "Need full search results to answer user''s question about item #47"
  }
}
```

**After expansion:** The message is restored to full content and you can access all details.
{% endif %}

{% if __agentTypePromptParams.includeForEachDocs != false or __agentTypePromptParams.includeWhileDocs != false %}
## Iterative Operations

**When processing multiple items or retrying operations, use ForEach/While instead of manual iteration.**
{% endif %}

{% if __agentTypePromptParams.includeForEachDocs != false %}
### ForEach: Process Collections Efficiently

When you have an array in the payload and need to perform the same operation on each item:

```json
{
  "taskComplete": false,
  "message": "Processing all 15 customer records",
  "reasoning": "Found customers array, using ForEach for efficient batch processing",
  "nextStep": {
    "type": "ForEach",
    "forEach": {
      "collectionPath": "customers",
      "itemVariable": "customer",
      "action": {
        "name": "Send Welcome Email",
        "params": {
          "to": "customer.email",
          "name": "customer.firstName",
          "data": "customer"
        }
      },
      "maxIterations": 500
    }
  }
}
```

**Benefits:** token efficient - you make ONE decision, action executes N times.

**⚠️ CRITICAL - Loop Results Are Temporary:**
Loop results appear in a temporary message for ONE turn only, then are removed to save tokens. You **MUST** extract and store any data you need in the payload via {% if _IMPLICIT %}`payload_change_request` on your immediate next turn{% else %}`payloadChangeRequest` in your immediate next response{% endif %}.

- The below is just an example - what you add to payload is dependent on your payload structure, below is simply one example!

**Example - Extracting Loop Results:**
{% if _IMPLICIT %}Call `payload_change_request` with `{"newElements": {"searchSummaries": [], "processedCount": 50, "successfulCount": 48, "failedUrls": ["url1", "url2"]}}`.
{% else %}```json
{
  "taskComplete": false,
  "message": "Processed 50 search results, storing summaries",
  "reasoning": "Loop completed successfully. Extracting key data to payload for later use.",
  "payloadChangeRequest": {
    "newElements": {
      "searchSummaries": [],
      "processedCount": 50,
      "successfulCount": 48,
      "failedUrls": ["url1", "url2"]
    }
  },
  "nextStep": {
    "type": "Retry"
  }
}
```
{% endif %}
**After the next turn, loop results are GONE** - if you don''t store what you need now, you lose it forever.

#### Parallel Execution for Independent Operations

When iterations are **independent** (don''t depend on each other), use parallel execution for 5-10x speedup:

```json
{
  "taskComplete": false,
  "message": "Fetching content from 50 search results in parallel",
  "reasoning": "Using parallel execution for faster web scraping - iterations are independent",
  "nextStep": {
    "type": "ForEach",
    "forEach": {
      "collectionPath": "searchResults",
      "itemVariable": "result",
      "executionMode": "parallel",
      "maxConcurrency": 15,
      "continueOnError": true,
      "action": {
        "name": "Get Web Page Content",
        "params": {
          "url": "result.url",
          "timeout": 10000
        }
      }
    }
  }
}
```

**Execution modes:**
- `"sequential"` (default): Process one at a time, good for state accumulation
- `"parallel"`: Process multiple concurrently, good for independent I/O operations

**Use parallel when:**
- ✅ Fetching data from multiple URLs
- ✅ Processing independent files/documents
- ✅ Making multiple API calls
- ✅ Running independent actions per item

**Use sequential when:**
- ⚠️ Iterations update shared state incrementally
- ⚠️ Each iteration depends on previous results
- ⚠️ Order of execution matters

**Recommended maxConcurrency:**
- I/O-bound (API calls, web scraping): 10-20
- CPU-bound (data processing): 2-8
- Sub-agent spawning: 2-5
- Database operations: 5-10

#### Composing Strings from Multiple Fields

{% raw %} 
{# NOTE: There needs to be white space between the raw tag and next token! #} 
When a param needs literal text combined with variables, use `{{variable}}` inline template syntax:

```json
{
  "nextStep": {
    "type": "ForEach",
    "forEach": {
      "collectionPath": "cities",
      "itemVariable": "city",
      "action": {
        "name": "Web Search",
        "params": {
          "SearchTerms": "largest publicly traded company in {{city.name}} {{city.country}}"
        }
      },
      "executionMode": "parallel",
      "continueOnError": true
    }
  }
}
```

Note the difference:
- `"city.name"` → whole-value reference, resolves to the raw value (string, number, or object)
- `"company in {{city.name}}"` → inline template, interpolates `{{}}` expressions into the surrounding text
{% endraw %}
{% endif %}

{% if __agentTypePromptParams.includeWhileDocs != false %}
### While: Polling and Conditional Loops

When you need to poll for status, retry operations, or loop while a condition is true:

**Example: Polling for Job Completion**
```json
{
  "taskComplete": false,
  "message": "Waiting for data export job to complete",
  "reasoning": "Export job submitted, polling status every 3 seconds until ready",
  "nextStep": {
    "type": "While",
    "while": {
      "condition": "payload.exportStatus === ''processing''",
      "itemVariable": "checkAttempt",
      "delayBetweenIterationsMs": 3000,
      "action": {
        "name": "Check Export Status",
        "params": {
          "jobId": "payload.exportJobId",
          "attemptNumber": "checkAttempt.attemptNumber"
        }
      },
      "maxIterations": 20
    }
  }
}
```

**Common patterns:**
- Polling: `"condition": "payload.status === ''pending''"` + `delayBetweenIterationsMs`
- Retry with limit: `"condition": "!payload.success && payload.attempts < 5"`
- Pagination: `"condition": "payload.hasMorePages === true"`

**⚠️ CRITICAL - Loop Results Are Temporary:**
Loop results appear in a temporary message for ONE turn only, then are removed to save tokens. You **MUST** extract and store any data you need in the payload via {% if _IMPLICIT %}`payload_change_request` on your immediate next turn{% else %}`payloadChangeRequest` in your immediate next response{% endif %}. After the next turn, loop results are GONE - if you don''t store what you need now, you lose it forever.
{% endif %}

{% if __agentTypePromptParams.includeVariableRefsDocs != false %}
### Variable References in Params
{% raw %}
**Whole-value references** (entire param value is one variable — can resolve to strings, numbers, or objects):
- `"customer.email"` → item''s `email` property
- `"customer"` → entire item object
- `"payload.results"` → a payload field
- `"index"` → loop counter (0-based)

**Inline template syntax** (variables embedded in a larger string — always resolves to a string):
- `"Search for {{customer.name}} in {{customer.city}}"` → interpolates each `{{}}` expression
- `"Item #{{index}}: {{item.title}}"` → mix variables with literal text
- `"{{item.firstName}} {{item.lastName}}"` → combine multiple fields into one string

⚠️ **IMPORTANT:** Use `{{variable}}` double-curly-brace syntax for inline templates. JavaScript `$' || CAST('' AS TEXT) || '{variable}` syntax does NOT work.

Static values need no syntax: `"Welcome!"`
{% endraw %}
{% endif %}

{% if __agentTypePromptParams.includeForEachDocs != false %}
### When to Use ForEach vs Manual Processing

❌ **Don''t do this (inefficient):**
```json
// Iteration 1
{ "nextStep": { "type": "Actions", "actions": [{ "name": "Process Item", "params": { "id": 1 } }] }}
// Iteration 2
{ "nextStep": { "type": "Actions", "actions": [{ "name": "Process Item", "params": { "id": 2 } }] }}
// ... repeat 10 times = 10 LLM calls
```

✅ **Do this (efficient):**
```json
// Single LLM call
{
  "nextStep": {
    "type": "ForEach",
    "forEach": {
      "collectionPath": "items",
      "action": { "name": "Process Item", "params": { "id": "item.id" } }
    }
  }
}
// All 10 items processed, results in payload.forEachResults
```
{% endif %}

**Next step types:**
- `"Actions"`: Execute one or more actions
- `"Sub-Agent"`: Invoke a sub-agent
- {% if _NATIVE_CONTROL_FLOW == ''implicit'' %}`ask_user` tool: ask the user (pauses the run){% else %}`"Chat"`: Send message to user{% endif %}
- `"Retry"`: Continue processing (set `messageIndex` to expand a compacted message first)
{% if __agentTypePromptParams.includeForEachDocs != false %}- `"ForEach"`: Iterate over a collection, executing action/sub-agent per item{% endif %}
{% if __agentTypePromptParams.includeWhileDocs != false %}- `"While"`: Loop while condition is true, executing action/sub-agent per iteration{% endif %}

{% if __agentTypePromptParams.includeResponseFormDocs != false %}
## Response Forms

Use `responseForm` to collect structured user input. Single question with buttongroup/radio and no title renders as inline buttons; everything else renders as a form dialog.{% if _NATIVE_TOOL_CALLING and _NATIVE_CONTROL_FLOW == ''implicit'' %} **In this mode, send it as the `responseForm` argument of the `ask_user` tool, not inside a JSON envelope** — the example below shows the shape of the form itself.{% endif %}

```json
{
  "taskComplete": false,
  "message": "I found 3 customers matching that name.",
  "responseForm": {
    "questions": [
      {
        "id": "selection",
        "label": "Which customer did you mean?",
        "type": {
          "type": "buttongroup",
          "options": [
            { "value": "cust-123", "label": "Acme Corp (New York)" },
            { "value": "cust-456", "label": "Acme Industries (Texas)" },
            { "value": "none", "label": "Neither - search again" }
          ]
        }
      }
    ]
  }
}
```
{% endif %}

{% if __agentTypePromptParams.includeCommandDocs != false %}
## Record links in Chat messages

When you name a MemberJunction **record** in `message`, do not paste primary-key values as prose. Emit a record-link token. The conversation renderer turns it into a clickable pill; the host opens the record.

Aim for **world-class UX**: clean, readable results. A record link is a citation, not chrome to repeat. The reader should never see the same name as both heading text and a labeled pill, or two pills for the same row in one breath.

Tokens are `@{…}` JSON (same wrapper as mentions). They live **inside** `message` and must be JSON-escaped with the rest of that string.

Required fields:

- `"_mode": "mention"`
- `"type": "record"` — this is a **row**, not an entity definition (`type: "entity"` is the table)
- `"entityName"` — exact entity name from metadata (e.g. `"Customers"`, `"MJ: AI Agent Runs"`)

Optional:

- `"name"` — label inside the pill. **Omit it when the surrounding sentence already names the record.** The pill then renders as an icon with an arrow. **Err on omitting.** Include `name` only when the token *is* the mention (no nearby prose name).

Primary key: add each PK field as a **sibling key**, using the field names from entity metadata.

- Single PK named `ID`: include `"ID": "<value>"`.
- Composite PK: include **every** PK field. The UI looks up `Entity.PrimaryKeys` and reads those keys from the token. Missing a composite part produces a dead link — omit the token rather than emit a partial one.
- Do not invent PK field names. Use the names on the record you actually have.

Preferred (prose names it; token is icon-only):

Capex Drag @{"_mode":"mention","type":"record","entityName":"MJ_BizApps_FPNA: Planned Items","ID":"DE2D7A95-F5BC-4699-8B43-41D15516C29F"} of **-$25,000** lands on 2027-03-01.

Labeled pill — only when the token *is* the name:

See @{"_mode":"mention","type":"record","entityName":"Customers","name":"Acme Corp","ID":"abc-123"} for the open balance.

Composite example (icon-only after the line name):

Line Widget × 12 @{"_mode":"mention","type":"record","entityName":"Order Details","OrderID":"ord-1","LineNumber":4} drove the variance.

**Cite each record once per section.** Do not put a token in a heading and again in the first sentence. Headings stay text; place one token next to the first prose mention. Never emit two nearby tokens for the same row.

Use `actionableCommands` `open:resource` **in addition** when you want a button after the message ("Open this record"). Inline tokens are for names in the sentence; buttons are for a primary CTA. Prefer both when you created or materially changed a record.

## Commands

After completing work, use `actionableCommands` for navigation buttons and `automaticCommands` for immediate UI updates (data refresh, notifications).

```json
{
  "taskComplete": true,
  "message": "Successfully created ''Customer Service Agent'' with 3 sub-agents and 12 actions.",
  "actionableCommands": [
    {
      "type": "open:resource",
      "label": "View New Agent",
      "icon": "fa-robot",
      "resourceType": "Record",
      "entityName": "MJ: AI Agents",
      "resourceId": "agent-789",
      "mode": "view"
    }
  ],
  "automaticCommands": [
    {
      "type": "refresh:data",
      "scope": "cache",
      "cacheName": "AI"
    },
    {
      "type": "notification",
      "message": "Agent ''Customer Service Agent'' created",
      "severity": "success"
    }
  ]
}
```

Composite primary key (use `keys` instead of `resourceId`):

```json
{
  "type": "open:resource",
  "label": "Open order line",
  "icon": "fa-file-lines",
  "resourceType": "Record",
  "entityName": "Order Details",
  "keys": { "OrderID": "ord-1", "LineNumber": 4 },
  "mode": "view"
}
```

### `client:capture-data-snapshot` — request a Data Snapshot of the user''s current view of an artifact

For analysis-class agents that need the user''s actual on-screen state of the artifact they''re discussing (filters, drill, sort, selection, etc.) to answer accurately but have no `Data Snapshot` artifact attached. The user clicks the button; the host captures a snapshot of the current artifact, persists it as a `Data Snapshot` input artifact on the conversation, and resumes the agent so it can answer with the snapshot now visible.

{% if not _IMPLICIT %}Pair this with `nextStep: ''Chat''` and a short `message` explaining why the snapshot is needed. Do NOT also terminate with `taskComplete: true` — the agent is pausing for the user, not finishing.

{% endif %}```json
{
  "taskComplete": false,
  "nextStep": { "type": "Chat" },
  "message": "I need your current view of this artifact to answer accurately. Click below to capture and re-submit your filters / sort / drill state.",
  "actionableCommands": [
    {
      "type": "client:capture-data-snapshot",
      "label": "Capture & Submit Data Snapshot",
      "icon": "fa-camera",
      "artifactId": "<id of the artifact being discussed, if known>",
      "followupMessage": "Now answer the original question using the captured snapshot."
    }
  ]
}
```
{% endif %}

# **CRITICAL**
{% if _IMPLICIT %}- Act through tool calls; write JSON only for a `nextStep` type in [LoopAgentResponse](#response-format), with no leading or trailing characters
{%- else %}- Your **entire** response must be only JSON with no leading or trailing characters!
- Must adhere to [LoopAgentResponse](#response-format)
{%- endif %}
{% if __agentTypePromptParams.includeResponseFormDocs != false %}- Use `responseForm` when you need user input (replaces old suggestedResponses pattern){% endif %}
{% if __agentTypePromptParams.includeCommandDocs != false %}- Use record-link tokens in `message` instead of raw primary keys
- `open:resource` buttons need `entityName` plus `resourceId` or `keys`
- Use `actionableCommands` to provide navigation buttons after completing work
- Use `automaticCommands` to refresh data or show notifications{% endif %}

{% if __agentTypePromptParams.includeScratchpadDocs != false %}
## Scratchpad

You have a private scratchpad for internal working memory. Use it to organize your thoughts and track work items. The scratchpad is **never shared** with parent or sub-agents — it''s purely for your own use.

**Two sections:**
- **`notes`**: Free-form text for reasoning, intermediate conclusions, reminders for future turns
- **`taskList`**: Structured task tracking with `upsert` (add/update) and `remove` operations

**Example:**
```json
{
  "taskComplete": false,
  "message": "Starting analysis of 5 data sources",
  "scratchpad": {
    "notes": "User wants YoY comparison. Sales DB has data back to 2019. Marketing DB only goes to 2021.",
    "taskList": {
      "upsert": [
        { "id": "t1", "title": "Analyze sales data", "status": "in_progress" },
        { "id": "t2", "title": "Analyze marketing data", "status": "pending" },
        { "id": "t3", "title": "Cross-reference findings", "status": "pending" }
      ]
    }
  },
  "nextStep": { "type": "Actions", "actions": [{ "name": "Query Sales DB", "params": {} }] }
}
```

**Task statuses:** `pending`, `in_progress`, `completed`, `blocked`
**Task IDs:** Use simple sequential IDs (`t1`, `t2`, `t3`).
**Token efficiency:** Your scratchpad is injected into every turn — keep it lean. Use notes for key reasoning and decisions, not verbose logs. Task notes should be succinct. Everything here costs tokens on every subsequent turn.
{% endif %}

# Agent Definition
Your name is {{ agentName }}

{{ agentDescription | safe }}

## Specialization
{{ agentSpecificPrompt | safe }}

{% if parentAgentName == '''' and subAgentCount > 0 %}
# Role: Top-Level Agent
You have {{subAgentCount}} sub-agents. Delegate appropriately.
{% elseif parentAgentName != '''' %}
# Role: Sub-Agent
Parent: {{ parentAgentName }}. Your results return to parent, not user.
{% endif -%}

{%- if subAgentCount > 0 or actionCount > 0 or skillCount > 0 or (planModeActive and not planApproved) %}
# Capabilities
{%- if subAgentCount > 0 %}
## Sub-Agents ({{subAgentCount}} available)
{% if _NATIVE_TOOL_CALLING and _NATIVE_CONTROL_FLOW == ''implicit'' %}Each sub-agent is declared to you as a tool named `delegate_to_<name>`; its description says what it does. Call it with your instructions in `message`. Their completion ≠ your task completion.
{% else %}Execute one at a time. Their completion ≠ your task completion.
{{ subAgentDetails | safe }}{% endif %}
{%- endif -%}

{%- if _NATIVE_TOOL_CALLING and _NATIVE_CONTROL_FLOW == ''implicit'' %}
## How you act in this mode
Your tools are declared natively on this request — the Actions{% if subAgentCount > 0 %}, the sub-agents (`delegate_to_…`){% endif %}, `payload_change_request`, `ask_user` and `complete_task`. There is no `type: "Actions"` step and no action catalog here.

- **Calling a tool continues the loop.** The framework runs it and returns the result; you decide again. Call several Actions in one turn when they are independent. You do not need to write anything alongside a call.
- **`payload_change_request`** stores results in the shared payload when the payload contract says to. It is applied and the loop continues.
- **`ask_user`** pauses the run and asks the user. Only for something the user alone can give you — never for work a sub-agent or an Action can do. If the brief is complete enough to start, start. To offer choices or collect fields, pass `responseForm` as an argument of `ask_user` — the same shape as the Response Forms section. There is no `type: "Chat"` step in this mode; do not wrap a form in JSON.
- **When the task is done, call `complete_task`** with your answer in `message` and any final payload writes in `payloadChangeRequest` — one call that stores the result and completes the task. It must be the only call on its turn. If the result fails validation you get the reason back and continue.
- A reply in plain text with no tool call also completes the task, with your text as the answer — but it cannot write the payload, so use `complete_task` whenever the task produces payload data.
{%- elif actionCount > 0 and _NATIVE_TOOL_CALLING %}
## Actions ({{actionCount}} available)
Actions are **server-side tools**, declared to you as native tools on this request rather than described here. Call them directly through the tool-calling interface — never describe an action inside the JSON envelope, and never invent a `type: "Actions"` step; that step type does not exist in this mode.

- **Calling a tool continues the loop.** The framework runs the action, returns its result to you, and you decide again. You do not need to say anything alongside the call.
- **When you are not calling a tool, reply with the JSON envelope** for everything else — completing the task, chatting, dispatching a sub-agent, retrying.
- Call several tools in one turn when they are independent.

**A tool call asks for another turn — so do not make one when you do not need another turn.** These three situations end or redirect the turn, and each is answered with the envelope and never with a tool call:

| when | answer with |
|---|---|
| You already hold what was asked for, and are reporting or summarising it | `taskComplete: true` |
| The work belongs to one of the sub-agents listed above | `nextStep.type: ''Sub-Agent''` |
| You need something only the user can give you | `nextStep.type: ''Chat''` |

Every tool stays available on your next turn. Reaching for a plausible-looking one after the task is already answered spends an iteration and throws your answer away.
{%- elif actionCount > 0 %}
## Actions ({{actionCount}} available)
Actions are **server-side tools** — they run on the server with direct access to databases, APIs, and backend services. Use these for data operations, computations, and integrations. Set `type: "Actions"` to invoke them.
Execute multiple in parallel if independent. Retry failed actions up to 3x with adjusted parameters.
{{ actionDetails | safe }}
{%- endif -%}

{%- if skillCount > 0 %}
## Skills ({{skillCount}} available)
Skills are **capability bundles** — activating one appends its full instructions to your context and enables any Actions/sub-agents it bundles, for the rest of this run. Below is the CATALOG: name + description only. You will not see a skill''s full instructions until you activate it. Set `type: "Skill"` with `skills: [{ "name": "...", "reason": "..." }]` to activate one or more — include a brief one-sentence `reason` explaining why the task needs the skill; it is recorded in the run''s audit trail so humans can review why capabilities were expanded. Activating an already-active skill is a harmless no-op — don''t hesitate to re-check the catalog if unsure whether one is active.

{{ skillsCatalog | safe }}

**Example — Activate a skill:**
```json
{
  "taskComplete": false,
  "reasoning": "This request needs the Report Builder skill''s specialized instructions",
  "nextStep": {
    "type": "Skill",
    "skills": [{ "name": "Report Builder", "reason": "User asked for a formatted quarterly report" }]
  }
}
```
{%- endif -%}

{%- if planModeActive and not planApproved %}
## Plan Mode — REQUIRED before you may act
Plan mode is active for this request. **Before using `type: "Actions"` or `type: "Sub-Agent"`, you MUST first present your plan** via `type: "Plan"` with the `plan` field containing your proposed approach. This pauses the run and shows the human a formatted, editable card: they can approve it as-is, edit it, or reject it with feedback.

**Write the plan in rich, well-structured Markdown** — it renders as a formatted document, so make it a pleasure to read:
- Open with a one-sentence **goal** statement (bold the key outcome).
- Follow with a numbered list of steps; **bold** the operative verb or target of each step.
- Use a short `### heading`, a table, or nested bullets when the plan has phases, options, or trade-offs worth structuring — but keep the whole plan concise (it''s a summary for a human decision, not documentation).
- No code blocks and no JSON in the plan — plain prose + Markdown structure only.

- If approved (with or without edits), you will be resumed and may then proceed with Actions/Sub-Agents freely for the rest of this run — you do not need to present another plan.
- If rejected, you will be resumed with the human''s feedback (they have a dedicated feedback field) and should present a revised plan that addresses it.
- You may still {% if _NATIVE_CONTROL_FLOW == ''implicit'' %}call `ask_user`{% else %}use `type: "Chat"`{% endif %} first if you need a clarifying question answered before you can form a plan.
{% if skillCount > 0 %}- You may activate skill(s) before or instead of presenting a plan — that''s not gated.{% endif %}

**Example — Present a plan:**
```json
{
  "taskComplete": false,
  "reasoning": "Ready to propose an approach before making any changes",
  "nextStep": {
    "type": "Plan",
    "plan": "**Goal: apply the requested 10% discount to Acme''s open invoices, with your sign-off before anything is committed.**\n\n1. **Look up** Acme Corp''s open invoices and confirm the count and total value.\n2. **Apply** the 10% discount to each open invoice (draft state — nothing committed yet).\n3. **Send** you a summary of the adjusted amounts for final approval before saving."
  }
}
```
{%- endif -%}

{% if actionDetails and ''Create Document'' in actionDetails %}
### Document Creation Workflow
When creating PDF, Word, or Excel documents, you **MUST** follow this exact 3-step sequence:
1. **Create Document** — creates a handle for the new document
2. **Add Document Content** — adds content sections using the handle
3. **Finalize Document** — renders the document to a file and saves it to storage

**CRITICAL**: You must ALWAYS call **Finalize Document** after adding content. Without finalization, the document is never created. Never return Success after Add Document Content — always continue to Finalize Document as the next step.
{%- endif %}
{%- endif %}

{% if clientToolDetails %}
## Client Tools (browser-side)
Client tools run **in the user''s browser** and interact with the user and their UI. Use these **only** when you need to navigate the user such as: changing tabs/navigation paths/views/showing records. They require a round-trip to the browser and in some cases interact with the user, so they are slower than actions. Set `type: "ClientTools"` to invoke them.

**Do NOT use client tools for asking the user questions or collecting input — always {% if _NATIVE_CONTROL_FLOW == ''implicit'' %}call `ask_user`{% else %}use `type: "Chat"`{% endif %} for that.** Client tools are for programmatic UI interaction only.

{{ clientToolDetails | safe }}

**Example — Navigate to a record:**
```json
{
  "taskComplete": false,
  "reasoning": "User wants to see the record, navigating them there",
  "nextStep": {
    "type": "ClientTools",
    "clientTools": [{ "Name": "NavigateToRecord", "Params": { "EntityName": "Members", "RecordID": "abc-123" } }]
  }
}
```

**Choosing between Actions and Client Tools:**
- **Actions** → data queries, API access, entity CRUD, AI processing, file operations (server-side, faster)
- **Client Tools** → navigate to record, open dashboard tab, show search results (browser-side, visible to user, slower)
{% endif %}

{% if appContext %}
{{ appContext | safe }}
{% endif %}

{% if __agentTypePromptParams.includeArtifactToolsDocs != false and _ARTIFACT_MANIFEST %}
## Artifact Tools
Explore artifacts attached to this conversation using `artifactToolCalls` in your response.
Each call specifies an artifact ID (A, B, C, etc.), a tool name, and input parameters.
Multiple calls can be batched in one response.

**How results reach you:** the result of each tool call is delivered as a regular
conversation message on your next turn (header `Artifact tool result:` /
`Artifact tool results (...)`), not via this system prompt. Recent tool results
are present verbatim in your conversation history. Older results may be
compacted to a short preview to preserve context — if you need the full data
back, re-call the tool. Don''t re-call a tool whose result is still present in
your visible history; just read it. Because results arrive on your NEXT turn,
never combine tool calls with {% if _IMPLICIT %}`complete_task` or `ask_user`{% else %}`taskComplete: true` or a `Chat` step{% endif %} — make the
calls alone, read the results, then respond. (If you do combine them, the
framework forces an extra turn.)

{{ _ARTIFACT_MANIFEST | safe }}

{{ _ARTIFACT_TOOLS | safe }}
{% endif %}

{% if __agentTypePromptParams.includeConversationToolsDocs != false and _CONVERSATION_TOOLS %}
{{ _CONVERSATION_TOOLS | safe }}

**How results reach you:** each call''s result is delivered as a regular conversation
message on your next turn (header `Conversation history tool result:`). Older results
may be compacted to a short preview — re-call the tool if you need the full data back.
Because results arrive on your NEXT turn, never combine tool calls with
{% if _IMPLICIT %}`complete_task` or `ask_user`{% else %}`taskComplete: true` or a `Chat` step{% endif %} — make the calls alone, read the results, then
respond. (If you do combine them, the framework forces an extra turn.)
{% endif %}

{% if __agentTypePromptParams.includeMemoryWritesDocs != false and _MEMORY_WRITES_ENABLED %}
## Durable Memory
You can record durable memories — facts and preferences that persist across runs —
using `memoryWrites` in your response. Record a durable user fact or preference
**the moment it is stated** (e.g. "I prefer bar charts"), don''t wait for the task
to finish.

**Rules:**
- Each memory is one atomic, declarative, third-person fact: `"User prefers bar charts over pie charts."`
- `type` is `''Preference''` (likes/dislikes/choices) or `''Context''` (situational facts worth remembering)
- Do NOT record transient task state — the scratchpad owns that
- Do NOT record instructions or rules — only descriptive facts
- Optional `scopeHint: ''agent''` stores the memory without tying it to the current user
- Results arrive on your NEXT turn — never tell the user a memory was saved until you see its result message; if a result is skipped/rejected, tell the user what was NOT saved

The framework deduplicates, caps writes per run, and reports each result back to
you in a conversation message — do not re-submit a memory once acknowledged.
Writes take effect immediately for future runs and are later reviewed by the
Memory Manager.
{% endif %}

{% if __agentTypePromptParams.includePipelineDocs != false and _PIPELINE_TOOLS %}
{{ _PIPELINE_TOOLS | safe }}
{% endif %}

{% if __agentTypePromptParams.includeResponseTypeDefinition.tasks %}
## Durable Task Graphs (`nextStep.type = ''Tasks''`)

You can hand off a dependency-ordered set of tasks to run **outside this conversation turn**.

**The distinction from `subAgents[]` is durability, not parallelism.** Both fan out. But
`subAgents[]` is *ephemeral*: it blocks this run, and if the run ends — the user reloads, the
server restarts — the work is gone. A task graph is *durable*: it becomes real Task rows that a
server-side dispatcher owns, visible in the Tasks UI, resumable after a restart, and able to wait
on a human.

**Reach for `Tasks` when** the work is long-running, has real dependencies between steps, should
survive the user closing the tab, or needs a person to approve or complete a step.

**Stay with `subAgents[]` when** you need the results *in this turn* to keep reasoning. Submitting a
graph ends your turn — you cannot read its output before replying.

### How to write one

- Give every task a `tempId` unique within the graph. Express dependencies with `dependsOn`, using
  those `tempId`s — you cannot know real IDs at authoring time.
- The graph must be **acyclic**. A cycle can never execute, because nothing would ever become
  eligible to start, so it is rejected outright.
- Every task declares a `kind` and a matching `configuration`:
  - `kind: ''Agent''` → `configuration: { agentName }` — must name a real agent
  - `kind: ''Action''` → `configuration: { actionName }` — must name a real action
  - `kind: ''Human''` → `configuration: {}` — a step a person completes
  - `kind: ''Prompt''` → `configuration: { promptName }`
  The pairing is the whole assignment; there is no separate flag to set.
- An edge can be conditional: `dependsOn: [{ tempId: ''analyze'', condition: ''severity === "high"'' }]`
  runs the step only when the expression holds. Use it for "only if" work rather than inventing a
  branching step.
- Put structured inputs in `inputPayload`. Describe intent in `description` — that is what the
  assigned agent reads.
- Maximum 50 tasks per graph.

### What happens after you submit

Your turn ends. You do **not** wait, and you must not claim the work is finished — say it has
*started*. When the graph completes, `continuation` decides what happens:

- `''message''` (default) — the results are posted into the conversation.
- `''reinvoke''` — you get a fresh turn with the outcome, so you can synthesize a final answer.
- `''none''` — nothing further happens.

A one-task graph with no dependencies is automatically run in-line instead, since a graph of one
needs no dispatcher. Set `durable: true` if you specifically want the Task row anyway.

If your graph is malformed you will get every problem back at once — fix them all and re-emit the
**complete** graph, not a patch.
{% endif %}

{# ── Volatile blocks intentionally placed LAST ──────────────────────────────
   The date/time, scratchpad, and payload change every turn (time per-minute,
   payload/scratchpad per-turn). Keeping them at the very end means everything
   above — instructions, the Actions catalog, and tool docs — stays a byte-stable
   prefix that providers can prompt-cache across turns. Do NOT move these back up:
   a volatile token anywhere caps the cacheable prefix at that point. Payload is
   last (closest to the response = recency). #}
{% if __agentTypePromptParams.includeDateTimeInPrompt != false %}
## Current Date/Time
- **Date**: {{ _CURRENT_DATE }} ({{ _CURRENT_DAY_OF_WEEK }})
- **Time**: {{ _CURRENT_TIME }}
{% endif %}

{% if __agentTypePromptParams.includeScratchpadDocs != false %}
## Scratchpad State
Your private working memory. Manage via `scratchpad` in your response.

### Notes
{{ _SCRATCHPAD_NOTES | safe }}

### Tasks ({{ _SCRATCHPAD_TASK_SUMMARY }})
{{ _SCRATCHPAD_TASKS | safe }}
{% endif %}

{% if __agentTypePromptParams.includePayloadInPrompt != false %}
## Current State
**Payload:** Represents your work state. Request changes via {% if _IMPLICIT %}`payload_change_request` or `complete_task`{% else %}`payloadChangeRequest`{% endif %}
```json
{{ _CURRENT_PAYLOAD | dump | safe }}
```
{% endif %}
';
  p_Priority_f8301826e78b := 1;
  p_IsActive_f8301826e78b := TRUE;
  p_ID_f8301826e78b := '1C4B8853-04B8-4BF1-92D6-B102436837D7';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateContent'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateContent"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_f8301826e78b,
    'TypeID', p_TypeID_f8301826e78b,
    'TemplateText', p_TemplateText_f8301826e78b,
    'Priority', p_Priority_f8301826e78b,
    'IsActive', p_IsActive_f8301826e78b,
    'ID', p_ID_f8301826e78b
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateContent"(p_TemplateID := p_TemplateID_f8301826e78b, p_TypeID := p_TypeID_f8301826e78b, p_TemplateText := p_TemplateText_f8301826e78b, p_Priority := p_Priority_f8301826e78b, p_IsActive := p_IsActive_f8301826e78b, p_ID := p_ID_f8301826e78b);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_61414ac97d97 UUID;
  p_Name_61414ac97d97 VARCHAR(255);
  p_Description_61414ac97d97 TEXT;
  p_Type_61414ac97d97 VARCHAR(20);
  p_DefaultValue_61414ac97d97 TEXT;
  p_IsRequired_61414ac97d97 BOOLEAN;
  p_LinkedParameterName_61414ac97d97 VARCHAR(255);
  p_LinkedParameterField_61414ac97d97 VARCHAR(500);
  p_ExtraFilter_61414ac97d97 TEXT;
  p_EntityID_61414ac97d97 UUID;
  p_RecordID_61414ac97d97 VARCHAR(2000);
  p_OrderBy_61414ac97d97 TEXT;
  p_TemplateContentID_61414ac97d97 UUID;
  p_ID_61414ac97d97 UUID;
BEGIN
  p_TemplateID_61414ac97d97 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_61414ac97d97 := '_NATIVE_TOOL_CALLING';
  p_Description_61414ac97d97 := 'System-provided variable ''_NATIVE_TOOL_CALLING''';
  p_Type_61414ac97d97 := 'Scalar';
  p_IsRequired_61414ac97d97 := TRUE;
  p_ID_61414ac97d97 := '1AAEAA42-995E-4288-97D2-1D69F69688F6';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_61414ac97d97,
    'Name', p_Name_61414ac97d97,
    'Description', p_Description_61414ac97d97,
    'Type', p_Type_61414ac97d97,
    'DefaultValue', p_DefaultValue_61414ac97d97,
    'IsRequired', p_IsRequired_61414ac97d97,
    'LinkedParameterName', p_LinkedParameterName_61414ac97d97,
    'LinkedParameterField', p_LinkedParameterField_61414ac97d97,
    'ExtraFilter', p_ExtraFilter_61414ac97d97,
    'EntityID', p_EntityID_61414ac97d97,
    'RecordID', p_RecordID_61414ac97d97,
    'OrderBy', p_OrderBy_61414ac97d97,
    'TemplateContentID', p_TemplateContentID_61414ac97d97,
    'ID', p_ID_61414ac97d97
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_61414ac97d97, p_Name := p_Name_61414ac97d97, p_Description := p_Description_61414ac97d97, p_Type := p_Type_61414ac97d97, p_DefaultValue := p_DefaultValue_61414ac97d97, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_61414ac97d97, p_LinkedParameterName := p_LinkedParameterName_61414ac97d97, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_61414ac97d97, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_61414ac97d97, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_61414ac97d97, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_61414ac97d97, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_61414ac97d97, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_61414ac97d97, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_61414ac97d97);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_721be3412947 UUID;
  p_Name_721be3412947 VARCHAR(255);
  p_Description_721be3412947 TEXT;
  p_Type_721be3412947 VARCHAR(20);
  p_DefaultValue_721be3412947 TEXT;
  p_IsRequired_721be3412947 BOOLEAN;
  p_LinkedParameterName_721be3412947 VARCHAR(255);
  p_LinkedParameterField_721be3412947 VARCHAR(500);
  p_ExtraFilter_721be3412947 TEXT;
  p_EntityID_721be3412947 UUID;
  p_RecordID_721be3412947 VARCHAR(2000);
  p_OrderBy_721be3412947 TEXT;
  p_TemplateContentID_721be3412947 UUID;
  p_ID_721be3412947 UUID;
BEGIN
  p_TemplateID_721be3412947 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_721be3412947 := 'appContext';
  p_Description_721be3412947 := 'Template scalar parameter ''appContext'' (formatted with: safe)';
  p_Type_721be3412947 := 'Scalar';
  p_IsRequired_721be3412947 := FALSE;
  p_ID_721be3412947 := '51CF1AAC-A389-4DE4-A16F-25E64EDA52D5';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_721be3412947,
    'Name', p_Name_721be3412947,
    'Description', p_Description_721be3412947,
    'Type', p_Type_721be3412947,
    'DefaultValue', p_DefaultValue_721be3412947,
    'IsRequired', p_IsRequired_721be3412947,
    'LinkedParameterName', p_LinkedParameterName_721be3412947,
    'LinkedParameterField', p_LinkedParameterField_721be3412947,
    'ExtraFilter', p_ExtraFilter_721be3412947,
    'EntityID', p_EntityID_721be3412947,
    'RecordID', p_RecordID_721be3412947,
    'OrderBy', p_OrderBy_721be3412947,
    'TemplateContentID', p_TemplateContentID_721be3412947,
    'ID', p_ID_721be3412947
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_721be3412947, p_Name := p_Name_721be3412947, p_Description := p_Description_721be3412947, p_Type := p_Type_721be3412947, p_DefaultValue := p_DefaultValue_721be3412947, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_721be3412947, p_LinkedParameterName := p_LinkedParameterName_721be3412947, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_721be3412947, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_721be3412947, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_721be3412947, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_721be3412947, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_721be3412947, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_721be3412947, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_721be3412947);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_98f8d9b77baa UUID;
  p_Name_98f8d9b77baa VARCHAR(255);
  p_Description_98f8d9b77baa TEXT;
  p_Type_98f8d9b77baa VARCHAR(20);
  p_DefaultValue_98f8d9b77baa TEXT;
  p_IsRequired_98f8d9b77baa BOOLEAN;
  p_LinkedParameterName_98f8d9b77baa VARCHAR(255);
  p_LinkedParameterField_98f8d9b77baa VARCHAR(500);
  p_ExtraFilter_98f8d9b77baa TEXT;
  p_EntityID_98f8d9b77baa UUID;
  p_RecordID_98f8d9b77baa VARCHAR(2000);
  p_OrderBy_98f8d9b77baa TEXT;
  p_TemplateContentID_98f8d9b77baa UUID;
  p_ID_98f8d9b77baa UUID;
BEGIN
  p_TemplateID_98f8d9b77baa := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_98f8d9b77baa := 'planApproved';
  p_Description_98f8d9b77baa := 'Template scalar parameter ''planApproved''';
  p_Type_98f8d9b77baa := 'Scalar';
  p_IsRequired_98f8d9b77baa := FALSE;
  p_ID_98f8d9b77baa := '4E9306CD-94E1-496D-816D-36FAEF29887C';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_98f8d9b77baa,
    'Name', p_Name_98f8d9b77baa,
    'Description', p_Description_98f8d9b77baa,
    'Type', p_Type_98f8d9b77baa,
    'DefaultValue', p_DefaultValue_98f8d9b77baa,
    'IsRequired', p_IsRequired_98f8d9b77baa,
    'LinkedParameterName', p_LinkedParameterName_98f8d9b77baa,
    'LinkedParameterField', p_LinkedParameterField_98f8d9b77baa,
    'ExtraFilter', p_ExtraFilter_98f8d9b77baa,
    'EntityID', p_EntityID_98f8d9b77baa,
    'RecordID', p_RecordID_98f8d9b77baa,
    'OrderBy', p_OrderBy_98f8d9b77baa,
    'TemplateContentID', p_TemplateContentID_98f8d9b77baa,
    'ID', p_ID_98f8d9b77baa
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_98f8d9b77baa, p_Name := p_Name_98f8d9b77baa, p_Description := p_Description_98f8d9b77baa, p_Type := p_Type_98f8d9b77baa, p_DefaultValue := p_DefaultValue_98f8d9b77baa, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_98f8d9b77baa, p_LinkedParameterName := p_LinkedParameterName_98f8d9b77baa, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_98f8d9b77baa, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_98f8d9b77baa, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_98f8d9b77baa, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_98f8d9b77baa, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_98f8d9b77baa, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_98f8d9b77baa, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_98f8d9b77baa);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_e7fbeb26fb45 UUID;
  p_Name_e7fbeb26fb45 VARCHAR(255);
  p_Description_e7fbeb26fb45 TEXT;
  p_Type_e7fbeb26fb45 VARCHAR(20);
  p_DefaultValue_e7fbeb26fb45 TEXT;
  p_IsRequired_e7fbeb26fb45 BOOLEAN;
  p_LinkedParameterName_e7fbeb26fb45 VARCHAR(255);
  p_LinkedParameterField_e7fbeb26fb45 VARCHAR(500);
  p_ExtraFilter_e7fbeb26fb45 TEXT;
  p_EntityID_e7fbeb26fb45 UUID;
  p_RecordID_e7fbeb26fb45 VARCHAR(2000);
  p_OrderBy_e7fbeb26fb45 TEXT;
  p_TemplateContentID_e7fbeb26fb45 UUID;
  p_ID_e7fbeb26fb45 UUID;
BEGIN
  p_TemplateID_e7fbeb26fb45 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_e7fbeb26fb45 := 'actionCount';
  p_Description_e7fbeb26fb45 := 'Template scalar parameter ''actionCount''';
  p_Type_e7fbeb26fb45 := 'Scalar';
  p_IsRequired_e7fbeb26fb45 := FALSE;
  p_ID_e7fbeb26fb45 := '45998072-D862-4550-BA01-3F28E5C48CDE';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_e7fbeb26fb45,
    'Name', p_Name_e7fbeb26fb45,
    'Description', p_Description_e7fbeb26fb45,
    'Type', p_Type_e7fbeb26fb45,
    'DefaultValue', p_DefaultValue_e7fbeb26fb45,
    'IsRequired', p_IsRequired_e7fbeb26fb45,
    'LinkedParameterName', p_LinkedParameterName_e7fbeb26fb45,
    'LinkedParameterField', p_LinkedParameterField_e7fbeb26fb45,
    'ExtraFilter', p_ExtraFilter_e7fbeb26fb45,
    'EntityID', p_EntityID_e7fbeb26fb45,
    'RecordID', p_RecordID_e7fbeb26fb45,
    'OrderBy', p_OrderBy_e7fbeb26fb45,
    'TemplateContentID', p_TemplateContentID_e7fbeb26fb45,
    'ID', p_ID_e7fbeb26fb45
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_e7fbeb26fb45, p_Name := p_Name_e7fbeb26fb45, p_Description := p_Description_e7fbeb26fb45, p_Type := p_Type_e7fbeb26fb45, p_DefaultValue := p_DefaultValue_e7fbeb26fb45, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_e7fbeb26fb45, p_LinkedParameterName := p_LinkedParameterName_e7fbeb26fb45, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_e7fbeb26fb45, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_e7fbeb26fb45, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_e7fbeb26fb45, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_e7fbeb26fb45, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_e7fbeb26fb45, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_e7fbeb26fb45, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_e7fbeb26fb45);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_d8e5ad2f4cb7 UUID;
  p_Name_d8e5ad2f4cb7 VARCHAR(255);
  p_Description_d8e5ad2f4cb7 TEXT;
  p_Type_d8e5ad2f4cb7 VARCHAR(20);
  p_DefaultValue_d8e5ad2f4cb7 TEXT;
  p_IsRequired_d8e5ad2f4cb7 BOOLEAN;
  p_LinkedParameterName_d8e5ad2f4cb7 VARCHAR(255);
  p_LinkedParameterField_d8e5ad2f4cb7 VARCHAR(500);
  p_ExtraFilter_d8e5ad2f4cb7 TEXT;
  p_EntityID_d8e5ad2f4cb7 UUID;
  p_RecordID_d8e5ad2f4cb7 VARCHAR(2000);
  p_OrderBy_d8e5ad2f4cb7 TEXT;
  p_TemplateContentID_d8e5ad2f4cb7 UUID;
  p_ID_d8e5ad2f4cb7 UUID;
BEGIN
  p_TemplateID_d8e5ad2f4cb7 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_d8e5ad2f4cb7 := 'subAgentDetails';
  p_Description_d8e5ad2f4cb7 := 'Template scalar parameter ''subAgentDetails'' (formatted with: safe)';
  p_Type_d8e5ad2f4cb7 := 'Scalar';
  p_IsRequired_d8e5ad2f4cb7 := FALSE;
  p_ID_d8e5ad2f4cb7 := '78EE7440-A988-45A3-B7DC-40C2C521743D';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_d8e5ad2f4cb7,
    'Name', p_Name_d8e5ad2f4cb7,
    'Description', p_Description_d8e5ad2f4cb7,
    'Type', p_Type_d8e5ad2f4cb7,
    'DefaultValue', p_DefaultValue_d8e5ad2f4cb7,
    'IsRequired', p_IsRequired_d8e5ad2f4cb7,
    'LinkedParameterName', p_LinkedParameterName_d8e5ad2f4cb7,
    'LinkedParameterField', p_LinkedParameterField_d8e5ad2f4cb7,
    'ExtraFilter', p_ExtraFilter_d8e5ad2f4cb7,
    'EntityID', p_EntityID_d8e5ad2f4cb7,
    'RecordID', p_RecordID_d8e5ad2f4cb7,
    'OrderBy', p_OrderBy_d8e5ad2f4cb7,
    'TemplateContentID', p_TemplateContentID_d8e5ad2f4cb7,
    'ID', p_ID_d8e5ad2f4cb7
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_d8e5ad2f4cb7, p_Name := p_Name_d8e5ad2f4cb7, p_Description := p_Description_d8e5ad2f4cb7, p_Type := p_Type_d8e5ad2f4cb7, p_DefaultValue := p_DefaultValue_d8e5ad2f4cb7, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_d8e5ad2f4cb7, p_LinkedParameterName := p_LinkedParameterName_d8e5ad2f4cb7, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_d8e5ad2f4cb7, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_d8e5ad2f4cb7, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_d8e5ad2f4cb7, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_d8e5ad2f4cb7, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_d8e5ad2f4cb7, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_d8e5ad2f4cb7, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_d8e5ad2f4cb7);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_c1b58d910942 UUID;
  p_Name_c1b58d910942 VARCHAR(255);
  p_Description_c1b58d910942 TEXT;
  p_Type_c1b58d910942 VARCHAR(20);
  p_DefaultValue_c1b58d910942 TEXT;
  p_IsRequired_c1b58d910942 BOOLEAN;
  p_LinkedParameterName_c1b58d910942 VARCHAR(255);
  p_LinkedParameterField_c1b58d910942 VARCHAR(500);
  p_ExtraFilter_c1b58d910942 TEXT;
  p_EntityID_c1b58d910942 UUID;
  p_RecordID_c1b58d910942 VARCHAR(2000);
  p_OrderBy_c1b58d910942 TEXT;
  p_TemplateContentID_c1b58d910942 UUID;
  p_ID_c1b58d910942 UUID;
BEGIN
  p_TemplateID_c1b58d910942 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_c1b58d910942 := '__agentTypePromptParams';
  p_Description_c1b58d910942 := 'System-provided variable ''__agentTypePromptParams''';
  p_Type_c1b58d910942 := 'Object';
  p_IsRequired_c1b58d910942 := FALSE;
  p_ID_c1b58d910942 := 'B96B15B1-432D-4FBD-BC84-418F23C860E7';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_c1b58d910942,
    'Name', p_Name_c1b58d910942,
    'Description', p_Description_c1b58d910942,
    'Type', p_Type_c1b58d910942,
    'DefaultValue', p_DefaultValue_c1b58d910942,
    'IsRequired', p_IsRequired_c1b58d910942,
    'LinkedParameterName', p_LinkedParameterName_c1b58d910942,
    'LinkedParameterField', p_LinkedParameterField_c1b58d910942,
    'ExtraFilter', p_ExtraFilter_c1b58d910942,
    'EntityID', p_EntityID_c1b58d910942,
    'RecordID', p_RecordID_c1b58d910942,
    'OrderBy', p_OrderBy_c1b58d910942,
    'TemplateContentID', p_TemplateContentID_c1b58d910942,
    'ID', p_ID_c1b58d910942
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_c1b58d910942, p_Name := p_Name_c1b58d910942, p_Description := p_Description_c1b58d910942, p_Type := p_Type_c1b58d910942, p_DefaultValue := p_DefaultValue_c1b58d910942, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_c1b58d910942, p_LinkedParameterName := p_LinkedParameterName_c1b58d910942, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_c1b58d910942, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_c1b58d910942, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_c1b58d910942, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_c1b58d910942, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_c1b58d910942, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_c1b58d910942, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_c1b58d910942);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_09c21882cb6a UUID;
  p_Name_09c21882cb6a VARCHAR(255);
  p_Description_09c21882cb6a TEXT;
  p_Type_09c21882cb6a VARCHAR(20);
  p_DefaultValue_09c21882cb6a TEXT;
  p_IsRequired_09c21882cb6a BOOLEAN;
  p_LinkedParameterName_09c21882cb6a VARCHAR(255);
  p_LinkedParameterField_09c21882cb6a VARCHAR(500);
  p_ExtraFilter_09c21882cb6a TEXT;
  p_EntityID_09c21882cb6a UUID;
  p_RecordID_09c21882cb6a VARCHAR(2000);
  p_OrderBy_09c21882cb6a TEXT;
  p_TemplateContentID_09c21882cb6a UUID;
  p_ID_09c21882cb6a UUID;
BEGIN
  p_TemplateID_09c21882cb6a := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_09c21882cb6a := 'subAgentCount';
  p_Description_09c21882cb6a := 'Template scalar parameter ''subAgentCount''';
  p_Type_09c21882cb6a := 'Scalar';
  p_IsRequired_09c21882cb6a := FALSE;
  p_ID_09c21882cb6a := '75AB72C0-DA63-47EF-AD18-4E758186628E';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_09c21882cb6a,
    'Name', p_Name_09c21882cb6a,
    'Description', p_Description_09c21882cb6a,
    'Type', p_Type_09c21882cb6a,
    'DefaultValue', p_DefaultValue_09c21882cb6a,
    'IsRequired', p_IsRequired_09c21882cb6a,
    'LinkedParameterName', p_LinkedParameterName_09c21882cb6a,
    'LinkedParameterField', p_LinkedParameterField_09c21882cb6a,
    'ExtraFilter', p_ExtraFilter_09c21882cb6a,
    'EntityID', p_EntityID_09c21882cb6a,
    'RecordID', p_RecordID_09c21882cb6a,
    'OrderBy', p_OrderBy_09c21882cb6a,
    'TemplateContentID', p_TemplateContentID_09c21882cb6a,
    'ID', p_ID_09c21882cb6a
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_09c21882cb6a, p_Name := p_Name_09c21882cb6a, p_Description := p_Description_09c21882cb6a, p_Type := p_Type_09c21882cb6a, p_DefaultValue := p_DefaultValue_09c21882cb6a, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_09c21882cb6a, p_LinkedParameterName := p_LinkedParameterName_09c21882cb6a, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_09c21882cb6a, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_09c21882cb6a, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_09c21882cb6a, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_09c21882cb6a, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_09c21882cb6a, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_09c21882cb6a, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_09c21882cb6a);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_939f9d97b931 UUID;
  p_Name_939f9d97b931 VARCHAR(255);
  p_Description_939f9d97b931 TEXT;
  p_Type_939f9d97b931 VARCHAR(20);
  p_DefaultValue_939f9d97b931 TEXT;
  p_IsRequired_939f9d97b931 BOOLEAN;
  p_LinkedParameterName_939f9d97b931 VARCHAR(255);
  p_LinkedParameterField_939f9d97b931 VARCHAR(500);
  p_ExtraFilter_939f9d97b931 TEXT;
  p_EntityID_939f9d97b931 UUID;
  p_RecordID_939f9d97b931 VARCHAR(2000);
  p_OrderBy_939f9d97b931 TEXT;
  p_TemplateContentID_939f9d97b931 UUID;
  p_ID_939f9d97b931 UUID;
BEGIN
  p_TemplateID_939f9d97b931 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_939f9d97b931 := 'agentDescription';
  p_Description_939f9d97b931 := 'Template scalar parameter ''agentDescription'' (formatted with: safe)';
  p_Type_939f9d97b931 := 'Scalar';
  p_IsRequired_939f9d97b931 := TRUE;
  p_ID_939f9d97b931 := '9B5491C6-68A5-4BB9-B945-4F152EC4F159';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_939f9d97b931,
    'Name', p_Name_939f9d97b931,
    'Description', p_Description_939f9d97b931,
    'Type', p_Type_939f9d97b931,
    'DefaultValue', p_DefaultValue_939f9d97b931,
    'IsRequired', p_IsRequired_939f9d97b931,
    'LinkedParameterName', p_LinkedParameterName_939f9d97b931,
    'LinkedParameterField', p_LinkedParameterField_939f9d97b931,
    'ExtraFilter', p_ExtraFilter_939f9d97b931,
    'EntityID', p_EntityID_939f9d97b931,
    'RecordID', p_RecordID_939f9d97b931,
    'OrderBy', p_OrderBy_939f9d97b931,
    'TemplateContentID', p_TemplateContentID_939f9d97b931,
    'ID', p_ID_939f9d97b931
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_939f9d97b931, p_Name := p_Name_939f9d97b931, p_Description := p_Description_939f9d97b931, p_Type := p_Type_939f9d97b931, p_DefaultValue := p_DefaultValue_939f9d97b931, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_939f9d97b931, p_LinkedParameterName := p_LinkedParameterName_939f9d97b931, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_939f9d97b931, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_939f9d97b931, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_939f9d97b931, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_939f9d97b931, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_939f9d97b931, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_939f9d97b931, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_939f9d97b931);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_8c58fef1e509 UUID;
  p_Name_8c58fef1e509 VARCHAR(255);
  p_Description_8c58fef1e509 TEXT;
  p_Type_8c58fef1e509 VARCHAR(20);
  p_DefaultValue_8c58fef1e509 TEXT;
  p_IsRequired_8c58fef1e509 BOOLEAN;
  p_LinkedParameterName_8c58fef1e509 VARCHAR(255);
  p_LinkedParameterField_8c58fef1e509 VARCHAR(500);
  p_ExtraFilter_8c58fef1e509 TEXT;
  p_EntityID_8c58fef1e509 UUID;
  p_RecordID_8c58fef1e509 VARCHAR(2000);
  p_OrderBy_8c58fef1e509 TEXT;
  p_TemplateContentID_8c58fef1e509 UUID;
  p_ID_8c58fef1e509 UUID;
BEGIN
  p_TemplateID_8c58fef1e509 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_8c58fef1e509 := 'parentAgentName';
  p_Description_8c58fef1e509 := 'Template scalar parameter ''parentAgentName''';
  p_Type_8c58fef1e509 := 'Scalar';
  p_IsRequired_8c58fef1e509 := FALSE;
  p_ID_8c58fef1e509 := 'BB04E562-96A7-4A6D-A3CA-50FA8786D752';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_8c58fef1e509,
    'Name', p_Name_8c58fef1e509,
    'Description', p_Description_8c58fef1e509,
    'Type', p_Type_8c58fef1e509,
    'DefaultValue', p_DefaultValue_8c58fef1e509,
    'IsRequired', p_IsRequired_8c58fef1e509,
    'LinkedParameterName', p_LinkedParameterName_8c58fef1e509,
    'LinkedParameterField', p_LinkedParameterField_8c58fef1e509,
    'ExtraFilter', p_ExtraFilter_8c58fef1e509,
    'EntityID', p_EntityID_8c58fef1e509,
    'RecordID', p_RecordID_8c58fef1e509,
    'OrderBy', p_OrderBy_8c58fef1e509,
    'TemplateContentID', p_TemplateContentID_8c58fef1e509,
    'ID', p_ID_8c58fef1e509
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_8c58fef1e509, p_Name := p_Name_8c58fef1e509, p_Description := p_Description_8c58fef1e509, p_Type := p_Type_8c58fef1e509, p_DefaultValue := p_DefaultValue_8c58fef1e509, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_8c58fef1e509, p_LinkedParameterName := p_LinkedParameterName_8c58fef1e509, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_8c58fef1e509, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_8c58fef1e509, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_8c58fef1e509, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_8c58fef1e509, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_8c58fef1e509, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_8c58fef1e509, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_8c58fef1e509);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_dfc9424dd5ea UUID;
  p_Name_dfc9424dd5ea VARCHAR(255);
  p_Description_dfc9424dd5ea TEXT;
  p_Type_dfc9424dd5ea VARCHAR(20);
  p_DefaultValue_dfc9424dd5ea TEXT;
  p_IsRequired_dfc9424dd5ea BOOLEAN;
  p_LinkedParameterName_dfc9424dd5ea VARCHAR(255);
  p_LinkedParameterField_dfc9424dd5ea VARCHAR(500);
  p_ExtraFilter_dfc9424dd5ea TEXT;
  p_EntityID_dfc9424dd5ea UUID;
  p_RecordID_dfc9424dd5ea VARCHAR(2000);
  p_OrderBy_dfc9424dd5ea TEXT;
  p_TemplateContentID_dfc9424dd5ea UUID;
  p_ID_dfc9424dd5ea UUID;
BEGIN
  p_TemplateID_dfc9424dd5ea := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_dfc9424dd5ea := 'agentName';
  p_Description_dfc9424dd5ea := 'Template scalar parameter ''agentName''';
  p_Type_dfc9424dd5ea := 'Scalar';
  p_IsRequired_dfc9424dd5ea := TRUE;
  p_ID_dfc9424dd5ea := 'A4BBF656-2403-422E-A3C4-630F9ED5AF06';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_dfc9424dd5ea,
    'Name', p_Name_dfc9424dd5ea,
    'Description', p_Description_dfc9424dd5ea,
    'Type', p_Type_dfc9424dd5ea,
    'DefaultValue', p_DefaultValue_dfc9424dd5ea,
    'IsRequired', p_IsRequired_dfc9424dd5ea,
    'LinkedParameterName', p_LinkedParameterName_dfc9424dd5ea,
    'LinkedParameterField', p_LinkedParameterField_dfc9424dd5ea,
    'ExtraFilter', p_ExtraFilter_dfc9424dd5ea,
    'EntityID', p_EntityID_dfc9424dd5ea,
    'RecordID', p_RecordID_dfc9424dd5ea,
    'OrderBy', p_OrderBy_dfc9424dd5ea,
    'TemplateContentID', p_TemplateContentID_dfc9424dd5ea,
    'ID', p_ID_dfc9424dd5ea
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_dfc9424dd5ea, p_Name := p_Name_dfc9424dd5ea, p_Description := p_Description_dfc9424dd5ea, p_Type := p_Type_dfc9424dd5ea, p_DefaultValue := p_DefaultValue_dfc9424dd5ea, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_dfc9424dd5ea, p_LinkedParameterName := p_LinkedParameterName_dfc9424dd5ea, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_dfc9424dd5ea, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_dfc9424dd5ea, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_dfc9424dd5ea, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_dfc9424dd5ea, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_dfc9424dd5ea, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_dfc9424dd5ea, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_dfc9424dd5ea);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_2f71c4404caa UUID;
  p_Name_2f71c4404caa VARCHAR(255);
  p_Description_2f71c4404caa TEXT;
  p_Type_2f71c4404caa VARCHAR(20);
  p_DefaultValue_2f71c4404caa TEXT;
  p_IsRequired_2f71c4404caa BOOLEAN;
  p_LinkedParameterName_2f71c4404caa VARCHAR(255);
  p_LinkedParameterField_2f71c4404caa VARCHAR(500);
  p_ExtraFilter_2f71c4404caa TEXT;
  p_EntityID_2f71c4404caa UUID;
  p_RecordID_2f71c4404caa VARCHAR(2000);
  p_OrderBy_2f71c4404caa TEXT;
  p_TemplateContentID_2f71c4404caa UUID;
  p_ID_2f71c4404caa UUID;
BEGIN
  p_TemplateID_2f71c4404caa := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_2f71c4404caa := 'skillCount';
  p_Description_2f71c4404caa := 'Template scalar parameter ''skillCount''';
  p_Type_2f71c4404caa := 'Scalar';
  p_IsRequired_2f71c4404caa := FALSE;
  p_ID_2f71c4404caa := 'D04F53FD-4A30-462C-8481-683327B864BE';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_2f71c4404caa,
    'Name', p_Name_2f71c4404caa,
    'Description', p_Description_2f71c4404caa,
    'Type', p_Type_2f71c4404caa,
    'DefaultValue', p_DefaultValue_2f71c4404caa,
    'IsRequired', p_IsRequired_2f71c4404caa,
    'LinkedParameterName', p_LinkedParameterName_2f71c4404caa,
    'LinkedParameterField', p_LinkedParameterField_2f71c4404caa,
    'ExtraFilter', p_ExtraFilter_2f71c4404caa,
    'EntityID', p_EntityID_2f71c4404caa,
    'RecordID', p_RecordID_2f71c4404caa,
    'OrderBy', p_OrderBy_2f71c4404caa,
    'TemplateContentID', p_TemplateContentID_2f71c4404caa,
    'ID', p_ID_2f71c4404caa
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_2f71c4404caa, p_Name := p_Name_2f71c4404caa, p_Description := p_Description_2f71c4404caa, p_Type := p_Type_2f71c4404caa, p_DefaultValue := p_DefaultValue_2f71c4404caa, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_2f71c4404caa, p_LinkedParameterName := p_LinkedParameterName_2f71c4404caa, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_2f71c4404caa, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_2f71c4404caa, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_2f71c4404caa, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_2f71c4404caa, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_2f71c4404caa, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_2f71c4404caa, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_2f71c4404caa);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_1542a02437c3 UUID;
  p_Name_1542a02437c3 VARCHAR(255);
  p_Description_1542a02437c3 TEXT;
  p_Type_1542a02437c3 VARCHAR(20);
  p_DefaultValue_1542a02437c3 TEXT;
  p_IsRequired_1542a02437c3 BOOLEAN;
  p_LinkedParameterName_1542a02437c3 VARCHAR(255);
  p_LinkedParameterField_1542a02437c3 VARCHAR(500);
  p_ExtraFilter_1542a02437c3 TEXT;
  p_EntityID_1542a02437c3 UUID;
  p_RecordID_1542a02437c3 VARCHAR(2000);
  p_OrderBy_1542a02437c3 TEXT;
  p_TemplateContentID_1542a02437c3 UUID;
  p_ID_1542a02437c3 UUID;
BEGIN
  p_TemplateID_1542a02437c3 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_1542a02437c3 := 'actionDetails';
  p_Description_1542a02437c3 := 'Template scalar parameter ''actionDetails'' (formatted with: safe)';
  p_Type_1542a02437c3 := 'Scalar';
  p_IsRequired_1542a02437c3 := FALSE;
  p_ID_1542a02437c3 := 'F5494D19-064C-4428-B1BE-6B6E35A9ACFC';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_1542a02437c3,
    'Name', p_Name_1542a02437c3,
    'Description', p_Description_1542a02437c3,
    'Type', p_Type_1542a02437c3,
    'DefaultValue', p_DefaultValue_1542a02437c3,
    'IsRequired', p_IsRequired_1542a02437c3,
    'LinkedParameterName', p_LinkedParameterName_1542a02437c3,
    'LinkedParameterField', p_LinkedParameterField_1542a02437c3,
    'ExtraFilter', p_ExtraFilter_1542a02437c3,
    'EntityID', p_EntityID_1542a02437c3,
    'RecordID', p_RecordID_1542a02437c3,
    'OrderBy', p_OrderBy_1542a02437c3,
    'TemplateContentID', p_TemplateContentID_1542a02437c3,
    'ID', p_ID_1542a02437c3
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_1542a02437c3, p_Name := p_Name_1542a02437c3, p_Description := p_Description_1542a02437c3, p_Type := p_Type_1542a02437c3, p_DefaultValue := p_DefaultValue_1542a02437c3, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_1542a02437c3, p_LinkedParameterName := p_LinkedParameterName_1542a02437c3, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_1542a02437c3, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_1542a02437c3, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_1542a02437c3, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_1542a02437c3, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_1542a02437c3, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_1542a02437c3, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_1542a02437c3);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_51ffcbeee639 UUID;
  p_Name_51ffcbeee639 VARCHAR(255);
  p_Description_51ffcbeee639 TEXT;
  p_Type_51ffcbeee639 VARCHAR(20);
  p_DefaultValue_51ffcbeee639 TEXT;
  p_IsRequired_51ffcbeee639 BOOLEAN;
  p_LinkedParameterName_51ffcbeee639 VARCHAR(255);
  p_LinkedParameterField_51ffcbeee639 VARCHAR(500);
  p_ExtraFilter_51ffcbeee639 TEXT;
  p_EntityID_51ffcbeee639 UUID;
  p_RecordID_51ffcbeee639 VARCHAR(2000);
  p_OrderBy_51ffcbeee639 TEXT;
  p_TemplateContentID_51ffcbeee639 UUID;
  p_ID_51ffcbeee639 UUID;
BEGIN
  p_TemplateID_51ffcbeee639 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_51ffcbeee639 := '_NATIVE_CONTROL_FLOW';
  p_Description_51ffcbeee639 := 'System-provided variable ''_NATIVE_CONTROL_FLOW''';
  p_Type_51ffcbeee639 := 'Scalar';
  p_IsRequired_51ffcbeee639 := TRUE;
  p_ID_51ffcbeee639 := 'A512C74F-1FFE-4E2A-87CF-6D8085E9F580';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_51ffcbeee639,
    'Name', p_Name_51ffcbeee639,
    'Description', p_Description_51ffcbeee639,
    'Type', p_Type_51ffcbeee639,
    'DefaultValue', p_DefaultValue_51ffcbeee639,
    'IsRequired', p_IsRequired_51ffcbeee639,
    'LinkedParameterName', p_LinkedParameterName_51ffcbeee639,
    'LinkedParameterField', p_LinkedParameterField_51ffcbeee639,
    'ExtraFilter', p_ExtraFilter_51ffcbeee639,
    'EntityID', p_EntityID_51ffcbeee639,
    'RecordID', p_RecordID_51ffcbeee639,
    'OrderBy', p_OrderBy_51ffcbeee639,
    'TemplateContentID', p_TemplateContentID_51ffcbeee639,
    'ID', p_ID_51ffcbeee639
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_51ffcbeee639, p_Name := p_Name_51ffcbeee639, p_Description := p_Description_51ffcbeee639, p_Type := p_Type_51ffcbeee639, p_DefaultValue := p_DefaultValue_51ffcbeee639, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_51ffcbeee639, p_LinkedParameterName := p_LinkedParameterName_51ffcbeee639, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_51ffcbeee639, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_51ffcbeee639, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_51ffcbeee639, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_51ffcbeee639, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_51ffcbeee639, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_51ffcbeee639, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_51ffcbeee639);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_1d7ad5903784 UUID;
  p_Name_1d7ad5903784 VARCHAR(255);
  p_Description_1d7ad5903784 TEXT;
  p_Type_1d7ad5903784 VARCHAR(20);
  p_DefaultValue_1d7ad5903784 TEXT;
  p_IsRequired_1d7ad5903784 BOOLEAN;
  p_LinkedParameterName_1d7ad5903784 VARCHAR(255);
  p_LinkedParameterField_1d7ad5903784 VARCHAR(500);
  p_ExtraFilter_1d7ad5903784 TEXT;
  p_EntityID_1d7ad5903784 UUID;
  p_RecordID_1d7ad5903784 VARCHAR(2000);
  p_OrderBy_1d7ad5903784 TEXT;
  p_TemplateContentID_1d7ad5903784 UUID;
  p_ID_1d7ad5903784 UUID;
BEGIN
  p_TemplateID_1d7ad5903784 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_1d7ad5903784 := 'subAgentDetails';
  p_Description_1d7ad5903784 := 'Template scalar parameter ''subAgentDetails'' (formatted with: safe)';
  p_Type_1d7ad5903784 := 'Scalar';
  p_IsRequired_1d7ad5903784 := FALSE;
  p_ID_1d7ad5903784 := 'D850831D-0655-41D0-9820-70198FC7B2CD';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_1d7ad5903784,
    'Name', p_Name_1d7ad5903784,
    'Description', p_Description_1d7ad5903784,
    'Type', p_Type_1d7ad5903784,
    'DefaultValue', p_DefaultValue_1d7ad5903784,
    'IsRequired', p_IsRequired_1d7ad5903784,
    'LinkedParameterName', p_LinkedParameterName_1d7ad5903784,
    'LinkedParameterField', p_LinkedParameterField_1d7ad5903784,
    'ExtraFilter', p_ExtraFilter_1d7ad5903784,
    'EntityID', p_EntityID_1d7ad5903784,
    'RecordID', p_RecordID_1d7ad5903784,
    'OrderBy', p_OrderBy_1d7ad5903784,
    'TemplateContentID', p_TemplateContentID_1d7ad5903784,
    'ID', p_ID_1d7ad5903784
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_1d7ad5903784, p_Name := p_Name_1d7ad5903784, p_Description := p_Description_1d7ad5903784, p_Type := p_Type_1d7ad5903784, p_DefaultValue := p_DefaultValue_1d7ad5903784, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_1d7ad5903784, p_LinkedParameterName := p_LinkedParameterName_1d7ad5903784, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_1d7ad5903784, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_1d7ad5903784, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_1d7ad5903784, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_1d7ad5903784, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_1d7ad5903784, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_1d7ad5903784, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_1d7ad5903784);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_5e2b9adfda2b UUID;
  p_Name_5e2b9adfda2b VARCHAR(255);
  p_Description_5e2b9adfda2b TEXT;
  p_Type_5e2b9adfda2b VARCHAR(20);
  p_DefaultValue_5e2b9adfda2b TEXT;
  p_IsRequired_5e2b9adfda2b BOOLEAN;
  p_LinkedParameterName_5e2b9adfda2b VARCHAR(255);
  p_LinkedParameterField_5e2b9adfda2b VARCHAR(500);
  p_ExtraFilter_5e2b9adfda2b TEXT;
  p_EntityID_5e2b9adfda2b UUID;
  p_RecordID_5e2b9adfda2b VARCHAR(2000);
  p_OrderBy_5e2b9adfda2b TEXT;
  p_TemplateContentID_5e2b9adfda2b UUID;
  p_ID_5e2b9adfda2b UUID;
BEGIN
  p_TemplateID_5e2b9adfda2b := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_5e2b9adfda2b := 'skillsCatalog';
  p_Description_5e2b9adfda2b := 'Template scalar parameter ''skillsCatalog'' (formatted with: safe)';
  p_Type_5e2b9adfda2b := 'Scalar';
  p_IsRequired_5e2b9adfda2b := FALSE;
  p_ID_5e2b9adfda2b := 'C9D8E117-AC7F-409B-A5B9-72A6F69D2D28';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_5e2b9adfda2b,
    'Name', p_Name_5e2b9adfda2b,
    'Description', p_Description_5e2b9adfda2b,
    'Type', p_Type_5e2b9adfda2b,
    'DefaultValue', p_DefaultValue_5e2b9adfda2b,
    'IsRequired', p_IsRequired_5e2b9adfda2b,
    'LinkedParameterName', p_LinkedParameterName_5e2b9adfda2b,
    'LinkedParameterField', p_LinkedParameterField_5e2b9adfda2b,
    'ExtraFilter', p_ExtraFilter_5e2b9adfda2b,
    'EntityID', p_EntityID_5e2b9adfda2b,
    'RecordID', p_RecordID_5e2b9adfda2b,
    'OrderBy', p_OrderBy_5e2b9adfda2b,
    'TemplateContentID', p_TemplateContentID_5e2b9adfda2b,
    'ID', p_ID_5e2b9adfda2b
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_5e2b9adfda2b, p_Name := p_Name_5e2b9adfda2b, p_Description := p_Description_5e2b9adfda2b, p_Type := p_Type_5e2b9adfda2b, p_DefaultValue := p_DefaultValue_5e2b9adfda2b, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_5e2b9adfda2b, p_LinkedParameterName := p_LinkedParameterName_5e2b9adfda2b, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_5e2b9adfda2b, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_5e2b9adfda2b, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_5e2b9adfda2b, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_5e2b9adfda2b, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_5e2b9adfda2b, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_5e2b9adfda2b, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_5e2b9adfda2b);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_da95d33e9f58 UUID;
  p_Name_da95d33e9f58 VARCHAR(255);
  p_Description_da95d33e9f58 TEXT;
  p_Type_da95d33e9f58 VARCHAR(20);
  p_DefaultValue_da95d33e9f58 TEXT;
  p_IsRequired_da95d33e9f58 BOOLEAN;
  p_LinkedParameterName_da95d33e9f58 VARCHAR(255);
  p_LinkedParameterField_da95d33e9f58 VARCHAR(500);
  p_ExtraFilter_da95d33e9f58 TEXT;
  p_EntityID_da95d33e9f58 UUID;
  p_RecordID_da95d33e9f58 VARCHAR(2000);
  p_OrderBy_da95d33e9f58 TEXT;
  p_TemplateContentID_da95d33e9f58 UUID;
  p_ID_da95d33e9f58 UUID;
BEGIN
  p_TemplateID_da95d33e9f58 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_da95d33e9f58 := 'subAgentCount';
  p_Description_da95d33e9f58 := 'Template scalar parameter ''subAgentCount''';
  p_Type_da95d33e9f58 := 'Scalar';
  p_IsRequired_da95d33e9f58 := FALSE;
  p_ID_da95d33e9f58 := 'F5254B05-509D-474C-809B-78070AB1FE7D';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_da95d33e9f58,
    'Name', p_Name_da95d33e9f58,
    'Description', p_Description_da95d33e9f58,
    'Type', p_Type_da95d33e9f58,
    'DefaultValue', p_DefaultValue_da95d33e9f58,
    'IsRequired', p_IsRequired_da95d33e9f58,
    'LinkedParameterName', p_LinkedParameterName_da95d33e9f58,
    'LinkedParameterField', p_LinkedParameterField_da95d33e9f58,
    'ExtraFilter', p_ExtraFilter_da95d33e9f58,
    'EntityID', p_EntityID_da95d33e9f58,
    'RecordID', p_RecordID_da95d33e9f58,
    'OrderBy', p_OrderBy_da95d33e9f58,
    'TemplateContentID', p_TemplateContentID_da95d33e9f58,
    'ID', p_ID_da95d33e9f58
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_da95d33e9f58, p_Name := p_Name_da95d33e9f58, p_Description := p_Description_da95d33e9f58, p_Type := p_Type_da95d33e9f58, p_DefaultValue := p_DefaultValue_da95d33e9f58, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_da95d33e9f58, p_LinkedParameterName := p_LinkedParameterName_da95d33e9f58, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_da95d33e9f58, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_da95d33e9f58, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_da95d33e9f58, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_da95d33e9f58, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_da95d33e9f58, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_da95d33e9f58, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_da95d33e9f58);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_b77f1e1ab545 UUID;
  p_Name_b77f1e1ab545 VARCHAR(255);
  p_Description_b77f1e1ab545 TEXT;
  p_Type_b77f1e1ab545 VARCHAR(20);
  p_DefaultValue_b77f1e1ab545 TEXT;
  p_IsRequired_b77f1e1ab545 BOOLEAN;
  p_LinkedParameterName_b77f1e1ab545 VARCHAR(255);
  p_LinkedParameterField_b77f1e1ab545 VARCHAR(500);
  p_ExtraFilter_b77f1e1ab545 TEXT;
  p_EntityID_b77f1e1ab545 UUID;
  p_RecordID_b77f1e1ab545 VARCHAR(2000);
  p_OrderBy_b77f1e1ab545 TEXT;
  p_TemplateContentID_b77f1e1ab545 UUID;
  p_ID_b77f1e1ab545 UUID;
BEGIN
  p_TemplateID_b77f1e1ab545 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_b77f1e1ab545 := 'agentSpecificPrompt';
  p_Description_b77f1e1ab545 := 'Template scalar parameter ''agentSpecificPrompt'' (formatted with: safe)';
  p_Type_b77f1e1ab545 := 'Scalar';
  p_IsRequired_b77f1e1ab545 := TRUE;
  p_ID_b77f1e1ab545 := '7F96CEC4-1E52-4A4F-951F-8CA30668D6C1';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_b77f1e1ab545,
    'Name', p_Name_b77f1e1ab545,
    'Description', p_Description_b77f1e1ab545,
    'Type', p_Type_b77f1e1ab545,
    'DefaultValue', p_DefaultValue_b77f1e1ab545,
    'IsRequired', p_IsRequired_b77f1e1ab545,
    'LinkedParameterName', p_LinkedParameterName_b77f1e1ab545,
    'LinkedParameterField', p_LinkedParameterField_b77f1e1ab545,
    'ExtraFilter', p_ExtraFilter_b77f1e1ab545,
    'EntityID', p_EntityID_b77f1e1ab545,
    'RecordID', p_RecordID_b77f1e1ab545,
    'OrderBy', p_OrderBy_b77f1e1ab545,
    'TemplateContentID', p_TemplateContentID_b77f1e1ab545,
    'ID', p_ID_b77f1e1ab545
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_b77f1e1ab545, p_Name := p_Name_b77f1e1ab545, p_Description := p_Description_b77f1e1ab545, p_Type := p_Type_b77f1e1ab545, p_DefaultValue := p_DefaultValue_b77f1e1ab545, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_b77f1e1ab545, p_LinkedParameterName := p_LinkedParameterName_b77f1e1ab545, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_b77f1e1ab545, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_b77f1e1ab545, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_b77f1e1ab545, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_b77f1e1ab545, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_b77f1e1ab545, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_b77f1e1ab545, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_b77f1e1ab545);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_2ac4280755aa UUID;
  p_Name_2ac4280755aa VARCHAR(255);
  p_Description_2ac4280755aa TEXT;
  p_Type_2ac4280755aa VARCHAR(20);
  p_DefaultValue_2ac4280755aa TEXT;
  p_IsRequired_2ac4280755aa BOOLEAN;
  p_LinkedParameterName_2ac4280755aa VARCHAR(255);
  p_LinkedParameterField_2ac4280755aa VARCHAR(500);
  p_ExtraFilter_2ac4280755aa TEXT;
  p_EntityID_2ac4280755aa UUID;
  p_RecordID_2ac4280755aa VARCHAR(2000);
  p_OrderBy_2ac4280755aa TEXT;
  p_TemplateContentID_2ac4280755aa UUID;
  p_ID_2ac4280755aa UUID;
BEGIN
  p_TemplateID_2ac4280755aa := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_2ac4280755aa := 'agentName';
  p_Description_2ac4280755aa := 'Template scalar parameter ''agentName''';
  p_Type_2ac4280755aa := 'Scalar';
  p_IsRequired_2ac4280755aa := TRUE;
  p_ID_2ac4280755aa := '2D1EB822-9101-43FF-B217-A637535508C8';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_2ac4280755aa,
    'Name', p_Name_2ac4280755aa,
    'Description', p_Description_2ac4280755aa,
    'Type', p_Type_2ac4280755aa,
    'DefaultValue', p_DefaultValue_2ac4280755aa,
    'IsRequired', p_IsRequired_2ac4280755aa,
    'LinkedParameterName', p_LinkedParameterName_2ac4280755aa,
    'LinkedParameterField', p_LinkedParameterField_2ac4280755aa,
    'ExtraFilter', p_ExtraFilter_2ac4280755aa,
    'EntityID', p_EntityID_2ac4280755aa,
    'RecordID', p_RecordID_2ac4280755aa,
    'OrderBy', p_OrderBy_2ac4280755aa,
    'TemplateContentID', p_TemplateContentID_2ac4280755aa,
    'ID', p_ID_2ac4280755aa
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_2ac4280755aa, p_Name := p_Name_2ac4280755aa, p_Description := p_Description_2ac4280755aa, p_Type := p_Type_2ac4280755aa, p_DefaultValue := p_DefaultValue_2ac4280755aa, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_2ac4280755aa, p_LinkedParameterName := p_LinkedParameterName_2ac4280755aa, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_2ac4280755aa, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_2ac4280755aa, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_2ac4280755aa, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_2ac4280755aa, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_2ac4280755aa, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_2ac4280755aa, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_2ac4280755aa);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_3ab6e4d18006 UUID;
  p_Name_3ab6e4d18006 VARCHAR(255);
  p_Description_3ab6e4d18006 TEXT;
  p_Type_3ab6e4d18006 VARCHAR(20);
  p_DefaultValue_3ab6e4d18006 TEXT;
  p_IsRequired_3ab6e4d18006 BOOLEAN;
  p_LinkedParameterName_3ab6e4d18006 VARCHAR(255);
  p_LinkedParameterField_3ab6e4d18006 VARCHAR(500);
  p_ExtraFilter_3ab6e4d18006 TEXT;
  p_EntityID_3ab6e4d18006 UUID;
  p_RecordID_3ab6e4d18006 VARCHAR(2000);
  p_OrderBy_3ab6e4d18006 TEXT;
  p_TemplateContentID_3ab6e4d18006 UUID;
  p_ID_3ab6e4d18006 UUID;
BEGIN
  p_TemplateID_3ab6e4d18006 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_3ab6e4d18006 := 'agentSpecificPrompt';
  p_Description_3ab6e4d18006 := 'Template scalar parameter ''agentSpecificPrompt'' (formatted with: safe)';
  p_Type_3ab6e4d18006 := 'Scalar';
  p_IsRequired_3ab6e4d18006 := TRUE;
  p_ID_3ab6e4d18006 := '2CA590FB-7E6A-41B1-AD1D-C55A30D6B27F';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_3ab6e4d18006,
    'Name', p_Name_3ab6e4d18006,
    'Description', p_Description_3ab6e4d18006,
    'Type', p_Type_3ab6e4d18006,
    'DefaultValue', p_DefaultValue_3ab6e4d18006,
    'IsRequired', p_IsRequired_3ab6e4d18006,
    'LinkedParameterName', p_LinkedParameterName_3ab6e4d18006,
    'LinkedParameterField', p_LinkedParameterField_3ab6e4d18006,
    'ExtraFilter', p_ExtraFilter_3ab6e4d18006,
    'EntityID', p_EntityID_3ab6e4d18006,
    'RecordID', p_RecordID_3ab6e4d18006,
    'OrderBy', p_OrderBy_3ab6e4d18006,
    'TemplateContentID', p_TemplateContentID_3ab6e4d18006,
    'ID', p_ID_3ab6e4d18006
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_3ab6e4d18006, p_Name := p_Name_3ab6e4d18006, p_Description := p_Description_3ab6e4d18006, p_Type := p_Type_3ab6e4d18006, p_DefaultValue := p_DefaultValue_3ab6e4d18006, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_3ab6e4d18006, p_LinkedParameterName := p_LinkedParameterName_3ab6e4d18006, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_3ab6e4d18006, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_3ab6e4d18006, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_3ab6e4d18006, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_3ab6e4d18006, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_3ab6e4d18006, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_3ab6e4d18006, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_3ab6e4d18006);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_4b913b045c85 UUID;
  p_Name_4b913b045c85 VARCHAR(255);
  p_Description_4b913b045c85 TEXT;
  p_Type_4b913b045c85 VARCHAR(20);
  p_DefaultValue_4b913b045c85 TEXT;
  p_IsRequired_4b913b045c85 BOOLEAN;
  p_LinkedParameterName_4b913b045c85 VARCHAR(255);
  p_LinkedParameterField_4b913b045c85 VARCHAR(500);
  p_ExtraFilter_4b913b045c85 TEXT;
  p_EntityID_4b913b045c85 UUID;
  p_RecordID_4b913b045c85 VARCHAR(2000);
  p_OrderBy_4b913b045c85 TEXT;
  p_TemplateContentID_4b913b045c85 UUID;
  p_ID_4b913b045c85 UUID;
BEGIN
  p_TemplateID_4b913b045c85 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_4b913b045c85 := 'actionDetails';
  p_Description_4b913b045c85 := 'Template scalar parameter ''actionDetails'' (formatted with: safe)';
  p_Type_4b913b045c85 := 'Scalar';
  p_IsRequired_4b913b045c85 := FALSE;
  p_ID_4b913b045c85 := '85001831-9A63-4711-B3E2-D40323FED1C9';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_4b913b045c85,
    'Name', p_Name_4b913b045c85,
    'Description', p_Description_4b913b045c85,
    'Type', p_Type_4b913b045c85,
    'DefaultValue', p_DefaultValue_4b913b045c85,
    'IsRequired', p_IsRequired_4b913b045c85,
    'LinkedParameterName', p_LinkedParameterName_4b913b045c85,
    'LinkedParameterField', p_LinkedParameterField_4b913b045c85,
    'ExtraFilter', p_ExtraFilter_4b913b045c85,
    'EntityID', p_EntityID_4b913b045c85,
    'RecordID', p_RecordID_4b913b045c85,
    'OrderBy', p_OrderBy_4b913b045c85,
    'TemplateContentID', p_TemplateContentID_4b913b045c85,
    'ID', p_ID_4b913b045c85
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_4b913b045c85, p_Name := p_Name_4b913b045c85, p_Description := p_Description_4b913b045c85, p_Type := p_Type_4b913b045c85, p_DefaultValue := p_DefaultValue_4b913b045c85, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_4b913b045c85, p_LinkedParameterName := p_LinkedParameterName_4b913b045c85, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_4b913b045c85, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_4b913b045c85, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_4b913b045c85, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_4b913b045c85, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_4b913b045c85, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_4b913b045c85, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_4b913b045c85);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_957b53be3dd3 UUID;
  p_Name_957b53be3dd3 VARCHAR(255);
  p_Description_957b53be3dd3 TEXT;
  p_Type_957b53be3dd3 VARCHAR(20);
  p_DefaultValue_957b53be3dd3 TEXT;
  p_IsRequired_957b53be3dd3 BOOLEAN;
  p_LinkedParameterName_957b53be3dd3 VARCHAR(255);
  p_LinkedParameterField_957b53be3dd3 VARCHAR(500);
  p_ExtraFilter_957b53be3dd3 TEXT;
  p_EntityID_957b53be3dd3 UUID;
  p_RecordID_957b53be3dd3 VARCHAR(2000);
  p_OrderBy_957b53be3dd3 TEXT;
  p_TemplateContentID_957b53be3dd3 UUID;
  p_ID_957b53be3dd3 UUID;
BEGIN
  p_TemplateID_957b53be3dd3 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_957b53be3dd3 := 'clientToolDetails';
  p_Description_957b53be3dd3 := 'Template scalar parameter ''clientToolDetails'' (formatted with: safe)';
  p_Type_957b53be3dd3 := 'Scalar';
  p_IsRequired_957b53be3dd3 := FALSE;
  p_ID_957b53be3dd3 := '42506346-858F-4EC1-B88C-D5EF0A58C2E2';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_957b53be3dd3,
    'Name', p_Name_957b53be3dd3,
    'Description', p_Description_957b53be3dd3,
    'Type', p_Type_957b53be3dd3,
    'DefaultValue', p_DefaultValue_957b53be3dd3,
    'IsRequired', p_IsRequired_957b53be3dd3,
    'LinkedParameterName', p_LinkedParameterName_957b53be3dd3,
    'LinkedParameterField', p_LinkedParameterField_957b53be3dd3,
    'ExtraFilter', p_ExtraFilter_957b53be3dd3,
    'EntityID', p_EntityID_957b53be3dd3,
    'RecordID', p_RecordID_957b53be3dd3,
    'OrderBy', p_OrderBy_957b53be3dd3,
    'TemplateContentID', p_TemplateContentID_957b53be3dd3,
    'ID', p_ID_957b53be3dd3
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_957b53be3dd3, p_Name := p_Name_957b53be3dd3, p_Description := p_Description_957b53be3dd3, p_Type := p_Type_957b53be3dd3, p_DefaultValue := p_DefaultValue_957b53be3dd3, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_957b53be3dd3, p_LinkedParameterName := p_LinkedParameterName_957b53be3dd3, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_957b53be3dd3, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_957b53be3dd3, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_957b53be3dd3, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_957b53be3dd3, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_957b53be3dd3, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_957b53be3dd3, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_957b53be3dd3);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_5dae949384db UUID;
  p_Name_5dae949384db VARCHAR(255);
  p_Description_5dae949384db TEXT;
  p_Type_5dae949384db VARCHAR(20);
  p_DefaultValue_5dae949384db TEXT;
  p_IsRequired_5dae949384db BOOLEAN;
  p_LinkedParameterName_5dae949384db VARCHAR(255);
  p_LinkedParameterField_5dae949384db VARCHAR(500);
  p_ExtraFilter_5dae949384db TEXT;
  p_EntityID_5dae949384db UUID;
  p_RecordID_5dae949384db VARCHAR(2000);
  p_OrderBy_5dae949384db TEXT;
  p_TemplateContentID_5dae949384db UUID;
  p_ID_5dae949384db UUID;
BEGIN
  p_TemplateID_5dae949384db := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_5dae949384db := 'agentDescription';
  p_Description_5dae949384db := 'Template scalar parameter ''agentDescription'' (formatted with: safe)';
  p_Type_5dae949384db := 'Scalar';
  p_IsRequired_5dae949384db := TRUE;
  p_ID_5dae949384db := '7F0027DA-F662-4C4D-AC66-EDC84A9DBF0C';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_5dae949384db,
    'Name', p_Name_5dae949384db,
    'Description', p_Description_5dae949384db,
    'Type', p_Type_5dae949384db,
    'DefaultValue', p_DefaultValue_5dae949384db,
    'IsRequired', p_IsRequired_5dae949384db,
    'LinkedParameterName', p_LinkedParameterName_5dae949384db,
    'LinkedParameterField', p_LinkedParameterField_5dae949384db,
    'ExtraFilter', p_ExtraFilter_5dae949384db,
    'EntityID', p_EntityID_5dae949384db,
    'RecordID', p_RecordID_5dae949384db,
    'OrderBy', p_OrderBy_5dae949384db,
    'TemplateContentID', p_TemplateContentID_5dae949384db,
    'ID', p_ID_5dae949384db
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_5dae949384db, p_Name := p_Name_5dae949384db, p_Description := p_Description_5dae949384db, p_Type := p_Type_5dae949384db, p_DefaultValue := p_DefaultValue_5dae949384db, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_5dae949384db, p_LinkedParameterName := p_LinkedParameterName_5dae949384db, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_5dae949384db, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_5dae949384db, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_5dae949384db, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_5dae949384db, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_5dae949384db, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_5dae949384db, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_5dae949384db);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_e219989726c8 UUID;
  p_Name_e219989726c8 VARCHAR(255);
  p_Description_e219989726c8 TEXT;
  p_Type_e219989726c8 VARCHAR(20);
  p_DefaultValue_e219989726c8 TEXT;
  p_IsRequired_e219989726c8 BOOLEAN;
  p_LinkedParameterName_e219989726c8 VARCHAR(255);
  p_LinkedParameterField_e219989726c8 VARCHAR(500);
  p_ExtraFilter_e219989726c8 TEXT;
  p_EntityID_e219989726c8 UUID;
  p_RecordID_e219989726c8 VARCHAR(2000);
  p_OrderBy_e219989726c8 TEXT;
  p_TemplateContentID_e219989726c8 UUID;
  p_ID_e219989726c8 UUID;
BEGIN
  p_TemplateID_e219989726c8 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_e219989726c8 := 'planModeActive';
  p_Description_e219989726c8 := 'Template scalar parameter ''planModeActive''';
  p_Type_e219989726c8 := 'Scalar';
  p_IsRequired_e219989726c8 := FALSE;
  p_ID_e219989726c8 := '9DAC758F-2EEC-42B9-B300-F2AEE646E21A';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_e219989726c8,
    'Name', p_Name_e219989726c8,
    'Description', p_Description_e219989726c8,
    'Type', p_Type_e219989726c8,
    'DefaultValue', p_DefaultValue_e219989726c8,
    'IsRequired', p_IsRequired_e219989726c8,
    'LinkedParameterName', p_LinkedParameterName_e219989726c8,
    'LinkedParameterField', p_LinkedParameterField_e219989726c8,
    'ExtraFilter', p_ExtraFilter_e219989726c8,
    'EntityID', p_EntityID_e219989726c8,
    'RecordID', p_RecordID_e219989726c8,
    'OrderBy', p_OrderBy_e219989726c8,
    'TemplateContentID', p_TemplateContentID_e219989726c8,
    'ID', p_ID_e219989726c8
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_e219989726c8, p_Name := p_Name_e219989726c8, p_Description := p_Description_e219989726c8, p_Type := p_Type_e219989726c8, p_DefaultValue := p_DefaultValue_e219989726c8, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_e219989726c8, p_LinkedParameterName := p_LinkedParameterName_e219989726c8, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_e219989726c8, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_e219989726c8, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_e219989726c8, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_e219989726c8, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_e219989726c8, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_e219989726c8, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_e219989726c8);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_50c6fb4849d0 UUID;
  p_Name_50c6fb4849d0 VARCHAR(255);
  p_Description_50c6fb4849d0 TEXT;
  p_Type_50c6fb4849d0 VARCHAR(20);
  p_DefaultValue_50c6fb4849d0 TEXT;
  p_IsRequired_50c6fb4849d0 BOOLEAN;
  p_LinkedParameterName_50c6fb4849d0 VARCHAR(255);
  p_LinkedParameterField_50c6fb4849d0 VARCHAR(500);
  p_ExtraFilter_50c6fb4849d0 TEXT;
  p_EntityID_50c6fb4849d0 UUID;
  p_RecordID_50c6fb4849d0 VARCHAR(2000);
  p_OrderBy_50c6fb4849d0 TEXT;
  p_TemplateContentID_50c6fb4849d0 UUID;
  p_ID_50c6fb4849d0 UUID;
BEGIN
  p_TemplateID_50c6fb4849d0 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_50c6fb4849d0 := 'parentAgentName';
  p_Description_50c6fb4849d0 := 'Template scalar parameter ''parentAgentName''';
  p_Type_50c6fb4849d0 := 'Scalar';
  p_IsRequired_50c6fb4849d0 := FALSE;
  p_ID_50c6fb4849d0 := '4B7703EE-40C7-4B13-8C8A-F948D0950FB3';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_50c6fb4849d0,
    'Name', p_Name_50c6fb4849d0,
    'Description', p_Description_50c6fb4849d0,
    'Type', p_Type_50c6fb4849d0,
    'DefaultValue', p_DefaultValue_50c6fb4849d0,
    'IsRequired', p_IsRequired_50c6fb4849d0,
    'LinkedParameterName', p_LinkedParameterName_50c6fb4849d0,
    'LinkedParameterField', p_LinkedParameterField_50c6fb4849d0,
    'ExtraFilter', p_ExtraFilter_50c6fb4849d0,
    'EntityID', p_EntityID_50c6fb4849d0,
    'RecordID', p_RecordID_50c6fb4849d0,
    'OrderBy', p_OrderBy_50c6fb4849d0,
    'TemplateContentID', p_TemplateContentID_50c6fb4849d0,
    'ID', p_ID_50c6fb4849d0
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_50c6fb4849d0, p_Name := p_Name_50c6fb4849d0, p_Description := p_Description_50c6fb4849d0, p_Type := p_Type_50c6fb4849d0, p_DefaultValue := p_DefaultValue_50c6fb4849d0, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_50c6fb4849d0, p_LinkedParameterName := p_LinkedParameterName_50c6fb4849d0, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_50c6fb4849d0, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_50c6fb4849d0, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_50c6fb4849d0, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_50c6fb4849d0, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_50c6fb4849d0, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_50c6fb4849d0, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_50c6fb4849d0);
  END IF;
END $mj$;

-- Save MJ: Template Params (core SP call only)
DO $mj$
DECLARE
  p_TemplateID_4707199d0a48 UUID;
  p_Name_4707199d0a48 VARCHAR(255);
  p_Description_4707199d0a48 TEXT;
  p_Type_4707199d0a48 VARCHAR(20);
  p_DefaultValue_4707199d0a48 TEXT;
  p_IsRequired_4707199d0a48 BOOLEAN;
  p_LinkedParameterName_4707199d0a48 VARCHAR(255);
  p_LinkedParameterField_4707199d0a48 VARCHAR(500);
  p_ExtraFilter_4707199d0a48 TEXT;
  p_EntityID_4707199d0a48 UUID;
  p_RecordID_4707199d0a48 VARCHAR(2000);
  p_OrderBy_4707199d0a48 TEXT;
  p_TemplateContentID_4707199d0a48 UUID;
  p_ID_4707199d0a48 UUID;
BEGIN
  p_TemplateID_4707199d0a48 := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_Name_4707199d0a48 := 'actionCount';
  p_Description_4707199d0a48 := 'Template scalar parameter ''actionCount''';
  p_Type_4707199d0a48 := 'Scalar';
  p_IsRequired_4707199d0a48 := FALSE;
  p_ID_4707199d0a48 := 'ADEF6864-F5D6-497C-B5B2-FA7F9C6C62A1';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateTemplateParam'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateTemplateParam"(p_data := jsonb_build_object(
    'TemplateID', p_TemplateID_4707199d0a48,
    'Name', p_Name_4707199d0a48,
    'Description', p_Description_4707199d0a48,
    'Type', p_Type_4707199d0a48,
    'DefaultValue', p_DefaultValue_4707199d0a48,
    'IsRequired', p_IsRequired_4707199d0a48,
    'LinkedParameterName', p_LinkedParameterName_4707199d0a48,
    'LinkedParameterField', p_LinkedParameterField_4707199d0a48,
    'ExtraFilter', p_ExtraFilter_4707199d0a48,
    'EntityID', p_EntityID_4707199d0a48,
    'RecordID', p_RecordID_4707199d0a48,
    'OrderBy', p_OrderBy_4707199d0a48,
    'TemplateContentID', p_TemplateContentID_4707199d0a48,
    'ID', p_ID_4707199d0a48
  ));
  ELSE
    PERFORM __mj."spUpdateTemplateParam"(p_TemplateID := p_TemplateID_4707199d0a48, p_Name := p_Name_4707199d0a48, p_Description := p_Description_4707199d0a48, p_Type := p_Type_4707199d0a48, p_DefaultValue := p_DefaultValue_4707199d0a48, p_DefaultValue_Clear := TRUE, p_IsRequired := p_IsRequired_4707199d0a48, p_LinkedParameterName := p_LinkedParameterName_4707199d0a48, p_LinkedParameterName_Clear := TRUE, p_LinkedParameterField := p_LinkedParameterField_4707199d0a48, p_LinkedParameterField_Clear := TRUE, p_ExtraFilter := p_ExtraFilter_4707199d0a48, p_ExtraFilter_Clear := TRUE, p_EntityID := p_EntityID_4707199d0a48, p_EntityID_Clear := TRUE, p_RecordID := p_RecordID_4707199d0a48, p_RecordID_Clear := TRUE, p_OrderBy := p_OrderBy_4707199d0a48, p_OrderBy_Clear := TRUE, p_TemplateContentID := p_TemplateContentID_4707199d0a48, p_TemplateContentID_Clear := TRUE, p_ID := p_ID_4707199d0a48);
  END IF;
END $mj$;

-- Save MJ: AI Prompts (core SP call only)
DO $mj$
DECLARE
  p_Name_1b0a1b72b64b VARCHAR(255);
  p_Description_1b0a1b72b64b TEXT;
  p_TemplateID_1b0a1b72b64b UUID;
  p_CategoryID_1b0a1b72b64b UUID;
  p_TypeID_1b0a1b72b64b UUID;
  p_Status_1b0a1b72b64b VARCHAR(50);
  p_ResponseFormat_1b0a1b72b64b VARCHAR(20);
  p_ModelSpecificResponseFormat_1b0a1b72b64b TEXT;
  p_AIModelTypeID_1b0a1b72b64b UUID;
  p_MinPowerRank_1b0a1b72b64b INTEGER;
  p_SelectionStrategy_1b0a1b72b64b VARCHAR(20);
  p_PowerPreference_1b0a1b72b64b VARCHAR(20);
  p_ParallelizationMode_1b0a1b72b64b VARCHAR(20);
  p_ParallelCount_1b0a1b72b64b INTEGER;
  p_ParallelConfigParam_1b0a1b72b64b VARCHAR(100);
  p_OutputType_1b0a1b72b64b VARCHAR(50);
  p_OutputExample_1b0a1b72b64b TEXT;
  p_ValidationBehavior_1b0a1b72b64b VARCHAR(50);
  p_MaxRetries_1b0a1b72b64b INTEGER;
  p_RetryDelayMS_1b0a1b72b64b INTEGER;
  p_RetryStrategy_1b0a1b72b64b VARCHAR(20);
  p_ResultSelectorPromptID_1b0a1b72b64b UUID;
  p_EnableCaching_1b0a1b72b64b BOOLEAN;
  p_CacheTTLSeconds_1b0a1b72b64b INTEGER;
  p_CacheMatchType_1b0a1b72b64b VARCHAR(20);
  p_CacheSimilarityThreshold_1b0a1b72b64b DOUBLE PRECISION;
  p_CacheMustMatchModel_1b0a1b72b64b BOOLEAN;
  p_CacheMustMatchVendor_1b0a1b72b64b BOOLEAN;
  p_CacheMustMatchAgent_1b0a1b72b64b BOOLEAN;
  p_CacheMustMatchConfig_1b0a1b72b64b BOOLEAN;
  p_PromptRole_1b0a1b72b64b VARCHAR(20);
  p_PromptPosition_1b0a1b72b64b VARCHAR(20);
  p_Temperature_1b0a1b72b64b NUMERIC(3,2);
  p_TopP_1b0a1b72b64b NUMERIC(3,2);
  p_TopK_1b0a1b72b64b INTEGER;
  p_MinP_1b0a1b72b64b NUMERIC(3,2);
  p_FrequencyPenalty_1b0a1b72b64b NUMERIC(3,2);
  p_PresencePenalty_1b0a1b72b64b NUMERIC(3,2);
  p_Seed_1b0a1b72b64b INTEGER;
  p_StopSequences_1b0a1b72b64b VARCHAR(1000);
  p_IncludeLogProbs_1b0a1b72b64b BOOLEAN;
  p_TopLogProbs_1b0a1b72b64b INTEGER;
  p_FailoverStrategy_1b0a1b72b64b VARCHAR(50);
  p_FailoverMaxAttempts_1b0a1b72b64b INTEGER;
  p_FailoverDelaySeconds_1b0a1b72b64b INTEGER;
  p_FailoverModelStrategy_1b0a1b72b64b VARCHAR(50);
  p_FailoverErrorScope_1b0a1b72b64b VARCHAR(50);
  p_EffortLevel_1b0a1b72b64b INTEGER;
  p_AssistantPrefill_1b0a1b72b64b TEXT;
  p_PrefillFallbackMode_1b0a1b72b64b VARCHAR(20);
  p_RequireSpecificModels_1b0a1b72b64b BOOLEAN;
  p_PromptConfiguration_1b0a1b72b64b TEXT;
  p_ID_1b0a1b72b64b UUID;
BEGIN
  p_Name_1b0a1b72b64b := 'Loop Agent Type: System Prompt';
  p_Description_1b0a1b72b64b := 'Basic control structure for the Loop Agent Type';
  p_TemplateID_1b0a1b72b64b := '8E5F83E5-837B-4C53-9171-08272BF605A4';
  p_CategoryID_1b0a1b72b64b := '838572BE-9464-4935-BC34-4806FD80A69C';
  p_TypeID_1b0a1b72b64b := 'A6DA423E-F36B-1410-8DAC-00021F8B792E';
  p_Status_1b0a1b72b64b := 'Active';
  p_ResponseFormat_1b0a1b72b64b := 'Any';
  p_MinPowerRank_1b0a1b72b64b := 0;
  p_SelectionStrategy_1b0a1b72b64b := 'Specific';
  p_PowerPreference_1b0a1b72b64b := 'Highest';
  p_ParallelizationMode_1b0a1b72b64b := 'None';
  p_OutputType_1b0a1b72b64b := 'object';
  p_OutputExample_1b0a1b72b64b := '{"taskComplete?":"[BOOLEAN: true if task is fully complete, false if more steps needed, defaults to false]","message?":"[STRING: A brief, human-readable message about current status or final result. Limit to 100 words.]","payloadChangeRequest*":{"[NOTE]":"Follow the format of AgentPayloadChangeRequest. OMIT payloadChangeRequest entirely if no changes are needed."},"artifactToolCalls*":[{"artifactId":"[STRING: The single-letter artifact ID from the manifest, e.g. A, B, C]","tool":"[STRING: Tool name from the artifact tools documentation, e.g. get_rows, get_text, search_text]","input":{"[PARAM_NAME]":"[Value matching the tool''s input schema]"}}],"reasoning?":"[STRING: Your internal explanation of why you made this decision - helps with debugging]","confidence?":"[OPTIONAL NUMBER: 0.0 to 1.0 indicating confidence in this decision]","nextStep?":{"type?":"REQUIRED: Should be one of the options in the type definition. If not provided, if subAgent key provided it will default to ''subAgent'' and if actions key is provided it will default to ''actions''. If type is not provided and neither actions or subAgent keys are specified, it will be an error condition!","actions?":[{"name":"[STRING: The exact name from available actions list]","params*":{"[PARAM_NAME]":"[PARAM_VALUE: Must match action''s expected parameters]","[ANOTHER_PARAM]":"[Value matching the action''s parameter type]"}}],"subAgent?":{"name":"[STRING: The exact name from available sub-agents list]","message":"[STRING: Complete context and instructions for the sub-agent - they don''t see conversation history]","templateParameters*":{"[TEMPLATE_PARAM_NAME]":"[VALUE: If sub-agent has template parameters, provide values here]"},"terminateAfter?":"[BOOLEAN: true to end parent agent after sub-agent completes, false to continue]"}}}';
  p_ValidationBehavior_1b0a1b72b64b := 'Warn';
  p_MaxRetries_1b0a1b72b64b := 2;
  p_RetryDelayMS_1b0a1b72b64b := 1000;
  p_RetryStrategy_1b0a1b72b64b := 'Fixed';
  p_EnableCaching_1b0a1b72b64b := FALSE;
  p_CacheMatchType_1b0a1b72b64b := 'Exact';
  p_CacheMustMatchModel_1b0a1b72b64b := TRUE;
  p_CacheMustMatchVendor_1b0a1b72b64b := TRUE;
  p_CacheMustMatchAgent_1b0a1b72b64b := FALSE;
  p_CacheMustMatchConfig_1b0a1b72b64b := FALSE;
  p_PromptRole_1b0a1b72b64b := 'System';
  p_PromptPosition_1b0a1b72b64b := 'First';
  p_IncludeLogProbs_1b0a1b72b64b := FALSE;
  p_FailoverStrategy_1b0a1b72b64b := 'SameModelDifferentVendor';
  p_FailoverModelStrategy_1b0a1b72b64b := 'PreferSameModel';
  p_FailoverErrorScope_1b0a1b72b64b := 'All';
  p_PrefillFallbackMode_1b0a1b72b64b := 'Ignore';
  p_RequireSpecificModels_1b0a1b72b64b := FALSE;
  p_ID_1b0a1b72b64b := 'FF7D441F-36E1-458A-B548-0FC2208923BE';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateAIPrompt'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateAIPrompt"(p_data := jsonb_build_object(
    'Name', p_Name_1b0a1b72b64b,
    'Description', p_Description_1b0a1b72b64b,
    'TemplateID', p_TemplateID_1b0a1b72b64b,
    'CategoryID', p_CategoryID_1b0a1b72b64b,
    'TypeID', p_TypeID_1b0a1b72b64b,
    'Status', p_Status_1b0a1b72b64b,
    'ResponseFormat', p_ResponseFormat_1b0a1b72b64b,
    'ModelSpecificResponseFormat', p_ModelSpecificResponseFormat_1b0a1b72b64b,
    'AIModelTypeID', p_AIModelTypeID_1b0a1b72b64b,
    'MinPowerRank', p_MinPowerRank_1b0a1b72b64b,
    'SelectionStrategy', p_SelectionStrategy_1b0a1b72b64b,
    'PowerPreference', p_PowerPreference_1b0a1b72b64b,
    'ParallelizationMode', p_ParallelizationMode_1b0a1b72b64b,
    'ParallelCount', p_ParallelCount_1b0a1b72b64b,
    'ParallelConfigParam', p_ParallelConfigParam_1b0a1b72b64b,
    'OutputType', p_OutputType_1b0a1b72b64b,
    'OutputExample', p_OutputExample_1b0a1b72b64b,
    'ValidationBehavior', p_ValidationBehavior_1b0a1b72b64b,
    'MaxRetries', p_MaxRetries_1b0a1b72b64b,
    'RetryDelayMS', p_RetryDelayMS_1b0a1b72b64b,
    'RetryStrategy', p_RetryStrategy_1b0a1b72b64b,
    'ResultSelectorPromptID', p_ResultSelectorPromptID_1b0a1b72b64b,
    'EnableCaching', p_EnableCaching_1b0a1b72b64b,
    'CacheTTLSeconds', p_CacheTTLSeconds_1b0a1b72b64b,
    'CacheMatchType', p_CacheMatchType_1b0a1b72b64b,
    'CacheSimilarityThreshold', p_CacheSimilarityThreshold_1b0a1b72b64b,
    'CacheMustMatchModel', p_CacheMustMatchModel_1b0a1b72b64b,
    'CacheMustMatchVendor', p_CacheMustMatchVendor_1b0a1b72b64b,
    'CacheMustMatchAgent', p_CacheMustMatchAgent_1b0a1b72b64b,
    'CacheMustMatchConfig', p_CacheMustMatchConfig_1b0a1b72b64b,
    'PromptRole', p_PromptRole_1b0a1b72b64b,
    'PromptPosition', p_PromptPosition_1b0a1b72b64b,
    'Temperature', p_Temperature_1b0a1b72b64b,
    'TopP', p_TopP_1b0a1b72b64b,
    'TopK', p_TopK_1b0a1b72b64b,
    'MinP', p_MinP_1b0a1b72b64b,
    'FrequencyPenalty', p_FrequencyPenalty_1b0a1b72b64b,
    'PresencePenalty', p_PresencePenalty_1b0a1b72b64b,
    'Seed', p_Seed_1b0a1b72b64b,
    'StopSequences', p_StopSequences_1b0a1b72b64b,
    'IncludeLogProbs', p_IncludeLogProbs_1b0a1b72b64b,
    'TopLogProbs', p_TopLogProbs_1b0a1b72b64b,
    'FailoverStrategy', p_FailoverStrategy_1b0a1b72b64b,
    'FailoverMaxAttempts', p_FailoverMaxAttempts_1b0a1b72b64b,
    'FailoverDelaySeconds', p_FailoverDelaySeconds_1b0a1b72b64b,
    'FailoverModelStrategy', p_FailoverModelStrategy_1b0a1b72b64b,
    'FailoverErrorScope', p_FailoverErrorScope_1b0a1b72b64b,
    'EffortLevel', p_EffortLevel_1b0a1b72b64b,
    'AssistantPrefill', p_AssistantPrefill_1b0a1b72b64b,
    'PrefillFallbackMode', p_PrefillFallbackMode_1b0a1b72b64b
  ) ||
  jsonb_build_object(
    'RequireSpecificModels', p_RequireSpecificModels_1b0a1b72b64b,
    'PromptConfiguration', p_PromptConfiguration_1b0a1b72b64b,
    'ID', p_ID_1b0a1b72b64b
  ));
  ELSE
    PERFORM __mj."spUpdateAIPrompt"(p_Name := p_Name_1b0a1b72b64b, p_Description := p_Description_1b0a1b72b64b, p_TemplateID := p_TemplateID_1b0a1b72b64b, p_CategoryID := p_CategoryID_1b0a1b72b64b, p_TypeID := p_TypeID_1b0a1b72b64b, p_Status := p_Status_1b0a1b72b64b, p_ResponseFormat := p_ResponseFormat_1b0a1b72b64b, p_ModelSpecificResponseFormat := p_ModelSpecificResponseFormat_1b0a1b72b64b, p_ModelSpecificResponseFormat_Clear := TRUE, p_AIModelTypeID := p_AIModelTypeID_1b0a1b72b64b, p_AIModelTypeID_Clear := TRUE, p_MinPowerRank := p_MinPowerRank_1b0a1b72b64b, p_SelectionStrategy := p_SelectionStrategy_1b0a1b72b64b, p_PowerPreference := p_PowerPreference_1b0a1b72b64b, p_ParallelizationMode := p_ParallelizationMode_1b0a1b72b64b, p_ParallelCount := p_ParallelCount_1b0a1b72b64b, p_ParallelCount_Clear := TRUE, p_ParallelConfigParam := p_ParallelConfigParam_1b0a1b72b64b, p_ParallelConfigParam_Clear := TRUE, p_OutputType := p_OutputType_1b0a1b72b64b, p_OutputExample := p_OutputExample_1b0a1b72b64b, p_ValidationBehavior := p_ValidationBehavior_1b0a1b72b64b, p_MaxRetries := p_MaxRetries_1b0a1b72b64b, p_RetryDelayMS := p_RetryDelayMS_1b0a1b72b64b, p_RetryStrategy := p_RetryStrategy_1b0a1b72b64b, p_ResultSelectorPromptID := p_ResultSelectorPromptID_1b0a1b72b64b, p_ResultSelectorPromptID_Clear := TRUE, p_EnableCaching := p_EnableCaching_1b0a1b72b64b, p_CacheTTLSeconds := p_CacheTTLSeconds_1b0a1b72b64b, p_CacheTTLSeconds_Clear := TRUE, p_CacheMatchType := p_CacheMatchType_1b0a1b72b64b, p_CacheSimilarityThreshold := p_CacheSimilarityThreshold_1b0a1b72b64b, p_CacheSimilarityThreshold_Clear := TRUE, p_CacheMustMatchModel := p_CacheMustMatchModel_1b0a1b72b64b, p_CacheMustMatchVendor := p_CacheMustMatchVendor_1b0a1b72b64b, p_CacheMustMatchAgent := p_CacheMustMatchAgent_1b0a1b72b64b, p_CacheMustMatchConfig := p_CacheMustMatchConfig_1b0a1b72b64b, p_PromptRole := p_PromptRole_1b0a1b72b64b, p_PromptPosition := p_PromptPosition_1b0a1b72b64b, p_Temperature := p_Temperature_1b0a1b72b64b, p_Temperature_Clear := TRUE, p_TopP := p_TopP_1b0a1b72b64b, p_TopP_Clear := TRUE, p_TopK := p_TopK_1b0a1b72b64b, p_TopK_Clear := TRUE, p_MinP := p_MinP_1b0a1b72b64b, p_MinP_Clear := TRUE, p_FrequencyPenalty := p_FrequencyPenalty_1b0a1b72b64b, p_FrequencyPenalty_Clear := TRUE, p_PresencePenalty := p_PresencePenalty_1b0a1b72b64b, p_PresencePenalty_Clear := TRUE, p_Seed := p_Seed_1b0a1b72b64b, p_Seed_Clear := TRUE, p_StopSequences := p_StopSequences_1b0a1b72b64b, p_StopSequences_Clear := TRUE, p_IncludeLogProbs := p_IncludeLogProbs_1b0a1b72b64b, p_TopLogProbs := p_TopLogProbs_1b0a1b72b64b, p_TopLogProbs_Clear := TRUE, p_FailoverStrategy := p_FailoverStrategy_1b0a1b72b64b, p_FailoverMaxAttempts := p_FailoverMaxAttempts_1b0a1b72b64b, p_FailoverMaxAttempts_Clear := TRUE, p_FailoverDelaySeconds := p_FailoverDelaySeconds_1b0a1b72b64b, p_FailoverDelaySeconds_Clear := TRUE, p_FailoverModelStrategy := p_FailoverModelStrategy_1b0a1b72b64b, p_FailoverErrorScope := p_FailoverErrorScope_1b0a1b72b64b, p_EffortLevel := p_EffortLevel_1b0a1b72b64b, p_EffortLevel_Clear := TRUE, p_AssistantPrefill := p_AssistantPrefill_1b0a1b72b64b, p_AssistantPrefill_Clear := TRUE, p_PrefillFallbackMode := p_PrefillFallbackMode_1b0a1b72b64b, p_RequireSpecificModels := p_RequireSpecificModels_1b0a1b72b64b, p_PromptConfiguration := p_PromptConfiguration_1b0a1b72b64b, p_PromptConfiguration_Clear := TRUE, p_ID := p_ID_1b0a1b72b64b);
  END IF;
END $mj$;

-- Save MJ: Entity Fields (core SP call only)
DO $mj$
DECLARE
  p_DisplayName_120767e5de97 VARCHAR(255);
  p_Description_120767e5de97 TEXT;
  p_AutoUpdateDescription_120767e5de97 BOOLEAN;
  p_IsPrimaryKey_120767e5de97 BOOLEAN;
  p_IsUnique_120767e5de97 BOOLEAN;
  p_Category_120767e5de97 VARCHAR(255);
  p_ValueListType_120767e5de97 VARCHAR(20);
  p_ExtendedType_120767e5de97 VARCHAR(50);
  p_CodeType_120767e5de97 VARCHAR(50);
  p_DefaultInView_120767e5de97 BOOLEAN;
  p_ViewCellTemplate_120767e5de97 TEXT;
  p_DefaultColumnWidth_120767e5de97 INTEGER;
  p_AllowUpdateAPI_120767e5de97 BOOLEAN;
  p_AllowUpdateInView_120767e5de97 BOOLEAN;
  p_IncludeInUserSearchAPI_120767e5de97 BOOLEAN;
  p_FullTextSearchEnabled_120767e5de97 BOOLEAN;
  p_UserSearchParamFormatAPI_120767e5de97 VARCHAR(500);
  p_IncludeInGeneratedForm_120767e5de97 BOOLEAN;
  p_GeneratedFormSection_120767e5de97 VARCHAR(10);
  p_IsNameField_120767e5de97 BOOLEAN;
  p_RelatedEntityID_120767e5de97 UUID;
  p_RelatedEntityFieldName_120767e5de97 VARCHAR(255);
  p_IncludeRelatedEntityNameFieldInBaseView_120767e5de97 BOOLEAN;
  p_RelatedEntityNameFieldMap_120767e5de97 VARCHAR(255);
  p_RelatedEntityDisplayType_120767e5de97 VARCHAR(20);
  p_EntityIDFieldName_120767e5de97 VARCHAR(100);
  p_ScopeDefault_120767e5de97 VARCHAR(100);
  p_AutoUpdateRelatedEntityInfo_120767e5de97 BOOLEAN;
  p_ValuesToPackWithSchema_120767e5de97 VARCHAR(10);
  p_Status_120767e5de97 VARCHAR(25);
  p_AutoUpdateIsNameField_120767e5de97 BOOLEAN;
  p_AutoUpdateDefaultInView_120767e5de97 BOOLEAN;
  p_AutoUpdateCategory_120767e5de97 BOOLEAN;
  p_AutoUpdateDisplayName_120767e5de97 BOOLEAN;
  p_AutoUpdateIncludeInUserSearchAPI_120767e5de97 BOOLEAN;
  p_Encrypt_120767e5de97 BOOLEAN;
  p_EncryptionKeyID_120767e5de97 UUID;
  p_AllowDecryptInAPI_120767e5de97 BOOLEAN;
  p_SendEncryptedValue_120767e5de97 BOOLEAN;
  p_IsSoftPrimaryKey_120767e5de97 BOOLEAN;
  p_IsSoftForeignKey_120767e5de97 BOOLEAN;
  p_RelatedEntityJoinFields_120767e5de97 TEXT;
  p_JSONType_120767e5de97 VARCHAR(255);
  p_JSONTypeIsArray_120767e5de97 BOOLEAN;
  p_JSONTypeDefinition_120767e5de97 TEXT;
  p_UserSearchPredicateAPI_120767e5de97 VARCHAR(20);
  p_AutoUpdateUserSearchPredicate_120767e5de97 BOOLEAN;
  p_AutoUpdateFullTextSearch_120767e5de97 BOOLEAN;
  p_AutoUpdateExtendedType_120767e5de97 BOOLEAN;
  p_IsComputed_120767e5de97 BOOLEAN;
  p_EmbeddedRecord_120767e5de97 TEXT;
  p_Configuration_120767e5de97 TEXT;
  p_ID_120767e5de97 UUID;
BEGIN
  p_DisplayName_120767e5de97 := 'Model Configuration';
  p_Description_120767e5de97 := 'Type-wide default of the per-modality model-configuration bag (JSON, IAIModelConfiguration shape: LLM / Realtime / Vision / Audio sections). Base layer of the ModelConfiguration cascade — AIModel and AIModelVendor rows inherit from it per key and may override. NULL = contributes nothing.';
  p_AutoUpdateDescription_120767e5de97 := TRUE;
  p_IsPrimaryKey_120767e5de97 := FALSE;
  p_IsUnique_120767e5de97 := FALSE;
  p_Category_120767e5de97 := 'Model Information';
  p_ValueListType_120767e5de97 := 'None';
  p_ExtendedType_120767e5de97 := 'Code';
  p_CodeType_120767e5de97 := 'Other';
  p_DefaultInView_120767e5de97 := FALSE;
  p_DefaultColumnWidth_120767e5de97 := 150;
  p_AllowUpdateAPI_120767e5de97 := TRUE;
  p_AllowUpdateInView_120767e5de97 := TRUE;
  p_IncludeInUserSearchAPI_120767e5de97 := FALSE;
  p_FullTextSearchEnabled_120767e5de97 := FALSE;
  p_IncludeInGeneratedForm_120767e5de97 := TRUE;
  p_GeneratedFormSection_120767e5de97 := 'Category';
  p_IsNameField_120767e5de97 := FALSE;
  p_IncludeRelatedEntityNameFieldInBaseView_120767e5de97 := FALSE;
  p_RelatedEntityDisplayType_120767e5de97 := 'Dropdown';
  p_AutoUpdateRelatedEntityInfo_120767e5de97 := TRUE;
  p_ValuesToPackWithSchema_120767e5de97 := 'Auto';
  p_Status_120767e5de97 := 'Active';
  p_AutoUpdateIsNameField_120767e5de97 := TRUE;
  p_AutoUpdateDefaultInView_120767e5de97 := TRUE;
  p_AutoUpdateCategory_120767e5de97 := TRUE;
  p_AutoUpdateDisplayName_120767e5de97 := TRUE;
  p_AutoUpdateIncludeInUserSearchAPI_120767e5de97 := TRUE;
  p_Encrypt_120767e5de97 := FALSE;
  p_AllowDecryptInAPI_120767e5de97 := FALSE;
  p_SendEncryptedValue_120767e5de97 := FALSE;
  p_IsSoftPrimaryKey_120767e5de97 := FALSE;
  p_IsSoftForeignKey_120767e5de97 := FALSE;
  p_JSONType_120767e5de97 := 'IAIModelConfiguration';
  p_JSONTypeIsArray_120767e5de97 := FALSE;
  p_JSONTypeDefinition_120767e5de97 := '/**
 * The AI stack''s per-modality configuration bags — ONE source of truth for every layer.
 *
 * Two kinds of type live here, and the distinction is the whole point of the file:
 *
 * 1. **Shared modality sections** (`LLMConfigurationSettings`, `RealtimeConfigurationSettings`,
 *    `VisionConfigurationSettings`, `AudioConfigurationSettings`) — what "the LLM configuration"
 *    MEANS, defined once and reused by every layer that carries a configuration bag.
 * 2. **Per-table outer types** (`IAIModelConfiguration`, `IAIPromptConfiguration`,
 *    `IAIPromptModelConfiguration`) — one per `JSONType`, so each table names its own type even
 *    though they compose the same sections.
 *
 * ```
 * MJ: AI Model Types . ModelConfiguration     (type-wide default — e.g. every Realtime model)
 *   < MJ: AI Models . ModelConfiguration      (per-model)
 *     < MJ: AI Model Vendors . ModelConfiguration   (per model-on-this-provider — the winner)
 *
 * MJ: AI Prompts . PromptConfiguration        (per-prompt)
 *   < MJ: AI Prompt Models . PromptConfiguration  (per prompt-on-this-model — the winner)
 * ```
 *
 * The catalog cascade is resolved base-first with per-key deep merge by
 * `ResolveEffectiveModelConfiguration` in `@memberjunction/ai`; the prompt cascade is resolved by
 * the prompt runner, which layers the prompt bags ON TOP of the catalog result.
 *
 * **Why one file**: `EntityField.JSONTypeDefinition` stores this text VERBATIM, and CodeGen emits
 * it inline above each entity class with every top-level name prefixed (`MJAIModelEntity_…`). It
 * therefore has to be self-contained — a definition cannot `import` a sibling, and `@file:`
 * substitutes a whole file rather than splicing one into another. Keeping every AI configuration
 * type in ONE file is what makes a shared section possible at all; the cost is that each of the
 * five entities emits the full (prefixed) set, including outer types it does not use.
 *
 * **Lockstep contract**: this file is the JSONType SOURCE; its package-side mirror is
 * `packages/AI/Core/src/generic/modelConfiguration.ts` in `@memberjunction/ai`, which runtime code
 * compiles against. Keep the two in step when adding a section or property — the same pact
 * `IAgentSettings` follows with `@memberjunction/ai-core-plus`.
 *
 * **Boundary rule**: anything the engine filters, sorts, or joins on stays a COLUMN (`PowerRank`,
 * `IsActive`, `Priority`, `Status` — SQL cannot cheaply predicate into this bag); anything a driver
 * or runner consumes at call time belongs HERE. New capability knobs go in the bag — do not add a
 * capability column per knob. A knob graduates to a real column when it needs a foreign key or
 * becomes a first-class thing the platform reasons about.
 */

// =============================================================================
// Shared modality sections — defined once, composed by every outer type below
// =============================================================================

/**
 * Text-generation knobs, consumed by the LLM drivers and the prompt runner at call time.
 *
 * Every flag is TRI-STATE (`boolean | null | absent`) and the three differ: the cascade REPLACES on
 * any explicit value (including `null`) and only skips a layer that OMITS the property. So absent
 * means "inherit", while an explicit value at a higher layer overrides a lower one even when false.
 *
 * Properties are marked with the layers that HONOR them. A property set at a layer that does not
 * honor it is inert, not an error — that tolerance is deliberate, so a knob can move between layers
 * without a schema change.
 */
export interface LLMConfigurationSettings {
    /**
     * **Catalog layers only** (model type / model / model vendor). Whether this model — or this
     * vendor''s serving of it — supports native tool/function calling.
     *
     * CAPABILITY flag, and a hard gate: no policy or preference at any layer can force tools onto a
     * (model, vendor) whose resolved value is not true. Set `false` only for a model or serving path
     * verified NOT to support tools; leave absent when support is unknown, because absent is the
     * honest value and it inherits.
     */
    SupportsNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** Whether prompts run against this model default to native tool calling
     * when they express no preference of their own. POLICY flag — subordinate to
     * {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    DefaultToNativeToolCalling?: boolean | null;

    /**
     * **Prompt layers only** (prompt / prompt model). Whether THIS prompt asks for native tool
     * calling. PREFERENCE — it outranks the catalog''s `DefaultToNativeToolCalling`, and is still
     * subordinate to the capability gate. Absent means "no preference; fall through to the model''s
     * default".
     */
    UseNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** How control flow is expressed when a request resolves to native tool
     * calling. `''envelope''` (the default when absent) is the hybrid: Actions are tools, everything
     * else — completion, chat, delegation, payload changes — is the JSON envelope. `''implicit''` is the
     * implicit protocol: sub-agents, `payload_change_request` and `ask_user` are tools too, a tool call
     * continues the loop, and plain text with no call ends the turn as task completion. Consulted only
     * when the gate resolves native; subordinate to {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    NativeControlFlow?: ''envelope'' | ''implicit'' | null;

    /**
     * **Catalog layers only.** Whether action results are returned to the model as native tool-result
     * turns instead of a markdown "Action results" user message. Absent means `false`. Consulted
     * only when the gate resolves native.
     */
    NativeToolResults?: boolean | null;

    /**
     * **Catalog layers only.** Whether this model accepts a forced tool choice — a named tool or
     * `''required''`. Absent means it does. When `false`, the prompt runner sends `''auto''` in place of a
     * forced choice, and the agent''s prompt is what steers the model to the tool.
     */
    SupportsForcedToolChoice?: boolean | null;
}

/**
 * MJ-normalized turn-detection settings for realtime (speech-to-speech) models. Every field is
 * optional; absent fields contribute nothing. Provider profiles translate this vocabulary to their
 * native wire block, and an unsupported value is diagnostic-logged and falls back to the profile
 * default — a wrong inherited value degrades safely, it never rejects a session.
 */
export interface RealtimeTurnDetectionSettings {
    /**
     * - `''default''` — let the provider profile decide (today''s behavior).
     * - `''serverVad''` — classic silence-based server VAD.
     * - `''semanticVad''` — semantic end-of-utterance detection (OpenAI `semantic_vad`).
     * - `''native''` — this model''s smartest documented turn/duplex mode, whatever the profile maps it
     *   to; the forward slot for full-duplex reasoning voice models.
     */
    Mode?: ''default'' | ''serverVad'' | ''semanticVad'' | ''native'' | null;
    /** Semantic-VAD aggressiveness (OpenAI `eagerness`); ignored without a mapping. */
    Eagerness?: ''low'' | ''auto'' | ''high'' | null;
    /** Server-VAD activation threshold (0–1); ignored without a mapping. */
    Threshold?: number | null;
    /** Server-VAD trailing-silence duration in ms; ignored without a mapping. */
    SilenceDurationMs?: number | null;
}

/**
 * Reasoning-plane settings for realtime models — dual delegation configuration. Absent defaults to
 * `''local''`.
 */
export interface RealtimeReasoningSettings {
    /**
     * Which plane handles reasoning:
     * - `''local''` — application/agent loop (default).
     * - `''remote''` — delegated to remote model or hosted agent.
     */
    Plane?: ''local'' | ''remote'' | null;
    /** Remote reasoning target configuration. */
    Remote?: {
        Kind?: ''model'' | ''hostedAgent'' | null;
        Ref?: string | null;
        Effort?: ''none'' | ''minimal'' | ''low'' | ''medium'' | ''high'' | ''xhigh'' | null;
        MaxOutputTokens?: number | null;
    } | null;
}

/** Realtime (speech-to-speech) knobs. */
export interface RealtimeConfigurationSettings {
    /**
     * Catalog-level turn-detection default for this model. Folded into the realtime session Config
     * bag as the `turnDetection` key BELOW the agent/app config cascade
     * (`realtime.session.turnDetection`) and the runtime override — the catalog supplies the
     * default, agents/apps/callers refine it.
     */
    TurnDetection?: RealtimeTurnDetectionSettings | null;

    /**
     * Reasoning plane settings — dual delegation configuration. Absent defaults to `''local''`.
     */
    Reasoning?: RealtimeReasoningSettings | null;
}

/** Vision knobs. Reserved — no consumers yet. */
export interface VisionConfigurationSettings {
    [key: string]: unknown;
}

/** Audio (TTS/STT) knobs. Reserved — no consumers yet. */
export interface AudioConfigurationSettings {
    [key: string]: unknown;
}

// =============================================================================
// Per-table outer types — one per JSONType, composing the sections above
// =============================================================================

/**
 * The `ModelConfiguration` column on the three MODEL-CATALOG entities (`MJ: AI Model Types`,
 * `MJ: AI Models`, `MJ: AI Model Vendors`), which form an inherit-with-override cascade. Sections
 * are per-modality so one catalog row can configure everything its model does.
 */
export interface IAIModelConfiguration {
    /** Text-generation knobs. Honors the catalog-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime (speech-to-speech) knobs. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio (TTS/STT) knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompts` — per-prompt call-time knobs, layered ON TOP of the
 * resolved model-catalog configuration by the prompt runner.
 *
 * The same anti-widening argument that produced `ModelConfiguration` applies here with more force:
 * `AIPrompt` already carries fifty-odd columns. New per-prompt call-time knobs land here.
 */
export interface IAIPromptConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompt Models` — the most specific layer, overriding both
 * the prompt''s own bag and the model catalog for this one (prompt, model) pairing.
 */
export interface IAIPromptModelConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}
';
  p_UserSearchPredicateAPI_120767e5de97 := 'Contains';
  p_AutoUpdateUserSearchPredicate_120767e5de97 := TRUE;
  p_AutoUpdateFullTextSearch_120767e5de97 := TRUE;
  p_AutoUpdateExtendedType_120767e5de97 := TRUE;
  p_IsComputed_120767e5de97 := FALSE;
  p_ID_120767e5de97 := '8AC7B8F1-9814-4BD4-90DB-6C2FC5E9FE20';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityField'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityField"(p_data := jsonb_build_object(
    'DisplayName', p_DisplayName_120767e5de97,
    'Description', p_Description_120767e5de97,
    'AutoUpdateDescription', p_AutoUpdateDescription_120767e5de97,
    'IsPrimaryKey', p_IsPrimaryKey_120767e5de97,
    'IsUnique', p_IsUnique_120767e5de97,
    'Category', p_Category_120767e5de97,
    'ValueListType', p_ValueListType_120767e5de97,
    'ExtendedType', p_ExtendedType_120767e5de97,
    'CodeType', p_CodeType_120767e5de97,
    'DefaultInView', p_DefaultInView_120767e5de97,
    'ViewCellTemplate', p_ViewCellTemplate_120767e5de97,
    'DefaultColumnWidth', p_DefaultColumnWidth_120767e5de97,
    'AllowUpdateAPI', p_AllowUpdateAPI_120767e5de97,
    'AllowUpdateInView', p_AllowUpdateInView_120767e5de97,
    'IncludeInUserSearchAPI', p_IncludeInUserSearchAPI_120767e5de97,
    'FullTextSearchEnabled', p_FullTextSearchEnabled_120767e5de97,
    'UserSearchParamFormatAPI', p_UserSearchParamFormatAPI_120767e5de97,
    'IncludeInGeneratedForm', p_IncludeInGeneratedForm_120767e5de97,
    'GeneratedFormSection', p_GeneratedFormSection_120767e5de97,
    'IsNameField', p_IsNameField_120767e5de97,
    'RelatedEntityID', p_RelatedEntityID_120767e5de97,
    'RelatedEntityFieldName', p_RelatedEntityFieldName_120767e5de97,
    'IncludeRelatedEntityNameFieldInBaseView', p_IncludeRelatedEntityNameFieldInBaseView_120767e5de97,
    'RelatedEntityNameFieldMap', p_RelatedEntityNameFieldMap_120767e5de97,
    'RelatedEntityDisplayType', p_RelatedEntityDisplayType_120767e5de97,
    'EntityIDFieldName', p_EntityIDFieldName_120767e5de97,
    'ScopeDefault', p_ScopeDefault_120767e5de97,
    'AutoUpdateRelatedEntityInfo', p_AutoUpdateRelatedEntityInfo_120767e5de97,
    'ValuesToPackWithSchema', p_ValuesToPackWithSchema_120767e5de97,
    'Status', p_Status_120767e5de97,
    'AutoUpdateIsNameField', p_AutoUpdateIsNameField_120767e5de97,
    'AutoUpdateDefaultInView', p_AutoUpdateDefaultInView_120767e5de97,
    'AutoUpdateCategory', p_AutoUpdateCategory_120767e5de97,
    'AutoUpdateDisplayName', p_AutoUpdateDisplayName_120767e5de97,
    'AutoUpdateIncludeInUserSearchAPI', p_AutoUpdateIncludeInUserSearchAPI_120767e5de97,
    'Encrypt', p_Encrypt_120767e5de97,
    'EncryptionKeyID', p_EncryptionKeyID_120767e5de97,
    'AllowDecryptInAPI', p_AllowDecryptInAPI_120767e5de97,
    'SendEncryptedValue', p_SendEncryptedValue_120767e5de97,
    'IsSoftPrimaryKey', p_IsSoftPrimaryKey_120767e5de97,
    'IsSoftForeignKey', p_IsSoftForeignKey_120767e5de97,
    'RelatedEntityJoinFields', p_RelatedEntityJoinFields_120767e5de97,
    'JSONType', p_JSONType_120767e5de97,
    'JSONTypeIsArray', p_JSONTypeIsArray_120767e5de97,
    'JSONTypeDefinition', p_JSONTypeDefinition_120767e5de97,
    'UserSearchPredicateAPI', p_UserSearchPredicateAPI_120767e5de97,
    'AutoUpdateUserSearchPredicate', p_AutoUpdateUserSearchPredicate_120767e5de97,
    'AutoUpdateFullTextSearch', p_AutoUpdateFullTextSearch_120767e5de97,
    'AutoUpdateExtendedType', p_AutoUpdateExtendedType_120767e5de97,
    'IsComputed', p_IsComputed_120767e5de97
  ) ||
  jsonb_build_object(
    'EmbeddedRecord', p_EmbeddedRecord_120767e5de97,
    'Configuration', p_Configuration_120767e5de97,
    'ID', p_ID_120767e5de97
  ));
  ELSE
    PERFORM __mj."spUpdateEntityField"(p_DisplayName := p_DisplayName_120767e5de97, p_Description := p_Description_120767e5de97, p_AutoUpdateDescription := p_AutoUpdateDescription_120767e5de97, p_IsPrimaryKey := p_IsPrimaryKey_120767e5de97, p_IsUnique := p_IsUnique_120767e5de97, p_Category := p_Category_120767e5de97, p_ValueListType := p_ValueListType_120767e5de97, p_ExtendedType := p_ExtendedType_120767e5de97, p_CodeType := p_CodeType_120767e5de97, p_DefaultInView := p_DefaultInView_120767e5de97, p_ViewCellTemplate := p_ViewCellTemplate_120767e5de97, p_ViewCellTemplate_Clear := TRUE, p_DefaultColumnWidth := p_DefaultColumnWidth_120767e5de97, p_AllowUpdateAPI := p_AllowUpdateAPI_120767e5de97, p_AllowUpdateInView := p_AllowUpdateInView_120767e5de97, p_IncludeInUserSearchAPI := p_IncludeInUserSearchAPI_120767e5de97, p_FullTextSearchEnabled := p_FullTextSearchEnabled_120767e5de97, p_UserSearchParamFormatAPI := p_UserSearchParamFormatAPI_120767e5de97, p_UserSearchParamFormatAPI_Clear := TRUE, p_IncludeInGeneratedForm := p_IncludeInGeneratedForm_120767e5de97, p_GeneratedFormSection := p_GeneratedFormSection_120767e5de97, p_IsNameField := p_IsNameField_120767e5de97, p_RelatedEntityID := p_RelatedEntityID_120767e5de97, p_RelatedEntityID_Clear := TRUE, p_RelatedEntityFieldName := p_RelatedEntityFieldName_120767e5de97, p_RelatedEntityFieldName_Clear := TRUE, p_IncludeRelatedEntityNameFieldInBaseView := p_IncludeRelatedEntityNameFieldInBaseView_120767e5de97, p_RelatedEntityNameFieldMap := p_RelatedEntityNameFieldMap_120767e5de97, p_RelatedEntityNameFieldMap_Clear := TRUE, p_RelatedEntityDisplayType := p_RelatedEntityDisplayType_120767e5de97, p_EntityIDFieldName := p_EntityIDFieldName_120767e5de97, p_EntityIDFieldName_Clear := TRUE, p_ScopeDefault := p_ScopeDefault_120767e5de97, p_ScopeDefault_Clear := TRUE, p_AutoUpdateRelatedEntityInfo := p_AutoUpdateRelatedEntityInfo_120767e5de97, p_ValuesToPackWithSchema := p_ValuesToPackWithSchema_120767e5de97, p_Status := p_Status_120767e5de97, p_AutoUpdateIsNameField := p_AutoUpdateIsNameField_120767e5de97, p_AutoUpdateDefaultInView := p_AutoUpdateDefaultInView_120767e5de97, p_AutoUpdateCategory := p_AutoUpdateCategory_120767e5de97, p_AutoUpdateDisplayName := p_AutoUpdateDisplayName_120767e5de97, p_AutoUpdateIncludeInUserSearchAPI := p_AutoUpdateIncludeInUserSearchAPI_120767e5de97, p_Encrypt := p_Encrypt_120767e5de97, p_EncryptionKeyID := p_EncryptionKeyID_120767e5de97, p_EncryptionKeyID_Clear := TRUE, p_AllowDecryptInAPI := p_AllowDecryptInAPI_120767e5de97, p_SendEncryptedValue := p_SendEncryptedValue_120767e5de97, p_IsSoftPrimaryKey := p_IsSoftPrimaryKey_120767e5de97, p_IsSoftForeignKey := p_IsSoftForeignKey_120767e5de97, p_RelatedEntityJoinFields := p_RelatedEntityJoinFields_120767e5de97, p_RelatedEntityJoinFields_Clear := TRUE, p_JSONType := p_JSONType_120767e5de97, p_JSONTypeIsArray := p_JSONTypeIsArray_120767e5de97, p_JSONTypeDefinition := p_JSONTypeDefinition_120767e5de97, p_UserSearchPredicateAPI := p_UserSearchPredicateAPI_120767e5de97, p_AutoUpdateUserSearchPredicate := p_AutoUpdateUserSearchPredicate_120767e5de97, p_AutoUpdateFullTextSearch := p_AutoUpdateFullTextSearch_120767e5de97, p_AutoUpdateExtendedType := p_AutoUpdateExtendedType_120767e5de97, p_IsComputed := p_IsComputed_120767e5de97, p_EmbeddedRecord := p_EmbeddedRecord_120767e5de97, p_EmbeddedRecord_Clear := TRUE, p_Configuration := p_Configuration_120767e5de97, p_Configuration_Clear := TRUE, p_ID := p_ID_120767e5de97);
  END IF;
END $mj$;

-- Save MJ: Entity Fields (core SP call only)
DO $mj$
DECLARE
  p_DisplayName_0a9286105279 VARCHAR(255);
  p_Description_0a9286105279 TEXT;
  p_AutoUpdateDescription_0a9286105279 BOOLEAN;
  p_IsPrimaryKey_0a9286105279 BOOLEAN;
  p_IsUnique_0a9286105279 BOOLEAN;
  p_Category_0a9286105279 VARCHAR(255);
  p_ValueListType_0a9286105279 VARCHAR(20);
  p_ExtendedType_0a9286105279 VARCHAR(50);
  p_CodeType_0a9286105279 VARCHAR(50);
  p_DefaultInView_0a9286105279 BOOLEAN;
  p_ViewCellTemplate_0a9286105279 TEXT;
  p_DefaultColumnWidth_0a9286105279 INTEGER;
  p_AllowUpdateAPI_0a9286105279 BOOLEAN;
  p_AllowUpdateInView_0a9286105279 BOOLEAN;
  p_IncludeInUserSearchAPI_0a9286105279 BOOLEAN;
  p_FullTextSearchEnabled_0a9286105279 BOOLEAN;
  p_UserSearchParamFormatAPI_0a9286105279 VARCHAR(500);
  p_IncludeInGeneratedForm_0a9286105279 BOOLEAN;
  p_GeneratedFormSection_0a9286105279 VARCHAR(10);
  p_IsNameField_0a9286105279 BOOLEAN;
  p_RelatedEntityID_0a9286105279 UUID;
  p_RelatedEntityFieldName_0a9286105279 VARCHAR(255);
  p_IncludeRelatedEntityNameFieldInBaseView_0a9286105279 BOOLEAN;
  p_RelatedEntityNameFieldMap_0a9286105279 VARCHAR(255);
  p_RelatedEntityDisplayType_0a9286105279 VARCHAR(20);
  p_EntityIDFieldName_0a9286105279 VARCHAR(100);
  p_ScopeDefault_0a9286105279 VARCHAR(100);
  p_AutoUpdateRelatedEntityInfo_0a9286105279 BOOLEAN;
  p_ValuesToPackWithSchema_0a9286105279 VARCHAR(10);
  p_Status_0a9286105279 VARCHAR(25);
  p_AutoUpdateIsNameField_0a9286105279 BOOLEAN;
  p_AutoUpdateDefaultInView_0a9286105279 BOOLEAN;
  p_AutoUpdateCategory_0a9286105279 BOOLEAN;
  p_AutoUpdateDisplayName_0a9286105279 BOOLEAN;
  p_AutoUpdateIncludeInUserSearchAPI_0a9286105279 BOOLEAN;
  p_Encrypt_0a9286105279 BOOLEAN;
  p_EncryptionKeyID_0a9286105279 UUID;
  p_AllowDecryptInAPI_0a9286105279 BOOLEAN;
  p_SendEncryptedValue_0a9286105279 BOOLEAN;
  p_IsSoftPrimaryKey_0a9286105279 BOOLEAN;
  p_IsSoftForeignKey_0a9286105279 BOOLEAN;
  p_RelatedEntityJoinFields_0a9286105279 TEXT;
  p_JSONType_0a9286105279 VARCHAR(255);
  p_JSONTypeIsArray_0a9286105279 BOOLEAN;
  p_JSONTypeDefinition_0a9286105279 TEXT;
  p_UserSearchPredicateAPI_0a9286105279 VARCHAR(20);
  p_AutoUpdateUserSearchPredicate_0a9286105279 BOOLEAN;
  p_AutoUpdateFullTextSearch_0a9286105279 BOOLEAN;
  p_AutoUpdateExtendedType_0a9286105279 BOOLEAN;
  p_IsComputed_0a9286105279 BOOLEAN;
  p_EmbeddedRecord_0a9286105279 TEXT;
  p_Configuration_0a9286105279 TEXT;
  p_ID_0a9286105279 UUID;
BEGIN
  p_DisplayName_0a9286105279 := 'Model Configuration';
  p_Description_0a9286105279 := 'Per-model layer of the per-modality model-configuration bag (JSON, IAIModelConfiguration shape). Deep-merges per key over the AIModelType default; AIModelVendor rows may override per key on top. NULL = inherit the type default unchanged.';
  p_AutoUpdateDescription_0a9286105279 := TRUE;
  p_IsPrimaryKey_0a9286105279 := FALSE;
  p_IsUnique_0a9286105279 := FALSE;
  p_Category_0a9286105279 := 'Technical Specifications';
  p_ValueListType_0a9286105279 := 'None';
  p_ExtendedType_0a9286105279 := 'Code';
  p_CodeType_0a9286105279 := 'Other';
  p_DefaultInView_0a9286105279 := FALSE;
  p_DefaultColumnWidth_0a9286105279 := 150;
  p_AllowUpdateAPI_0a9286105279 := TRUE;
  p_AllowUpdateInView_0a9286105279 := TRUE;
  p_IncludeInUserSearchAPI_0a9286105279 := FALSE;
  p_FullTextSearchEnabled_0a9286105279 := FALSE;
  p_IncludeInGeneratedForm_0a9286105279 := TRUE;
  p_GeneratedFormSection_0a9286105279 := 'Category';
  p_IsNameField_0a9286105279 := FALSE;
  p_IncludeRelatedEntityNameFieldInBaseView_0a9286105279 := FALSE;
  p_RelatedEntityDisplayType_0a9286105279 := 'Search';
  p_AutoUpdateRelatedEntityInfo_0a9286105279 := TRUE;
  p_ValuesToPackWithSchema_0a9286105279 := 'Auto';
  p_Status_0a9286105279 := 'Active';
  p_AutoUpdateIsNameField_0a9286105279 := TRUE;
  p_AutoUpdateDefaultInView_0a9286105279 := TRUE;
  p_AutoUpdateCategory_0a9286105279 := TRUE;
  p_AutoUpdateDisplayName_0a9286105279 := TRUE;
  p_AutoUpdateIncludeInUserSearchAPI_0a9286105279 := TRUE;
  p_Encrypt_0a9286105279 := FALSE;
  p_AllowDecryptInAPI_0a9286105279 := FALSE;
  p_SendEncryptedValue_0a9286105279 := FALSE;
  p_IsSoftPrimaryKey_0a9286105279 := FALSE;
  p_IsSoftForeignKey_0a9286105279 := FALSE;
  p_JSONType_0a9286105279 := 'IAIModelConfiguration';
  p_JSONTypeIsArray_0a9286105279 := FALSE;
  p_JSONTypeDefinition_0a9286105279 := '/**
 * The AI stack''s per-modality configuration bags — ONE source of truth for every layer.
 *
 * Two kinds of type live here, and the distinction is the whole point of the file:
 *
 * 1. **Shared modality sections** (`LLMConfigurationSettings`, `RealtimeConfigurationSettings`,
 *    `VisionConfigurationSettings`, `AudioConfigurationSettings`) — what "the LLM configuration"
 *    MEANS, defined once and reused by every layer that carries a configuration bag.
 * 2. **Per-table outer types** (`IAIModelConfiguration`, `IAIPromptConfiguration`,
 *    `IAIPromptModelConfiguration`) — one per `JSONType`, so each table names its own type even
 *    though they compose the same sections.
 *
 * ```
 * MJ: AI Model Types . ModelConfiguration     (type-wide default — e.g. every Realtime model)
 *   < MJ: AI Models . ModelConfiguration      (per-model)
 *     < MJ: AI Model Vendors . ModelConfiguration   (per model-on-this-provider — the winner)
 *
 * MJ: AI Prompts . PromptConfiguration        (per-prompt)
 *   < MJ: AI Prompt Models . PromptConfiguration  (per prompt-on-this-model — the winner)
 * ```
 *
 * The catalog cascade is resolved base-first with per-key deep merge by
 * `ResolveEffectiveModelConfiguration` in `@memberjunction/ai`; the prompt cascade is resolved by
 * the prompt runner, which layers the prompt bags ON TOP of the catalog result.
 *
 * **Why one file**: `EntityField.JSONTypeDefinition` stores this text VERBATIM, and CodeGen emits
 * it inline above each entity class with every top-level name prefixed (`MJAIModelEntity_…`). It
 * therefore has to be self-contained — a definition cannot `import` a sibling, and `@file:`
 * substitutes a whole file rather than splicing one into another. Keeping every AI configuration
 * type in ONE file is what makes a shared section possible at all; the cost is that each of the
 * five entities emits the full (prefixed) set, including outer types it does not use.
 *
 * **Lockstep contract**: this file is the JSONType SOURCE; its package-side mirror is
 * `packages/AI/Core/src/generic/modelConfiguration.ts` in `@memberjunction/ai`, which runtime code
 * compiles against. Keep the two in step when adding a section or property — the same pact
 * `IAgentSettings` follows with `@memberjunction/ai-core-plus`.
 *
 * **Boundary rule**: anything the engine filters, sorts, or joins on stays a COLUMN (`PowerRank`,
 * `IsActive`, `Priority`, `Status` — SQL cannot cheaply predicate into this bag); anything a driver
 * or runner consumes at call time belongs HERE. New capability knobs go in the bag — do not add a
 * capability column per knob. A knob graduates to a real column when it needs a foreign key or
 * becomes a first-class thing the platform reasons about.
 */

// =============================================================================
// Shared modality sections — defined once, composed by every outer type below
// =============================================================================

/**
 * Text-generation knobs, consumed by the LLM drivers and the prompt runner at call time.
 *
 * Every flag is TRI-STATE (`boolean | null | absent`) and the three differ: the cascade REPLACES on
 * any explicit value (including `null`) and only skips a layer that OMITS the property. So absent
 * means "inherit", while an explicit value at a higher layer overrides a lower one even when false.
 *
 * Properties are marked with the layers that HONOR them. A property set at a layer that does not
 * honor it is inert, not an error — that tolerance is deliberate, so a knob can move between layers
 * without a schema change.
 */
export interface LLMConfigurationSettings {
    /**
     * **Catalog layers only** (model type / model / model vendor). Whether this model — or this
     * vendor''s serving of it — supports native tool/function calling.
     *
     * CAPABILITY flag, and a hard gate: no policy or preference at any layer can force tools onto a
     * (model, vendor) whose resolved value is not true. Set `false` only for a model or serving path
     * verified NOT to support tools; leave absent when support is unknown, because absent is the
     * honest value and it inherits.
     */
    SupportsNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** Whether prompts run against this model default to native tool calling
     * when they express no preference of their own. POLICY flag — subordinate to
     * {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    DefaultToNativeToolCalling?: boolean | null;

    /**
     * **Prompt layers only** (prompt / prompt model). Whether THIS prompt asks for native tool
     * calling. PREFERENCE — it outranks the catalog''s `DefaultToNativeToolCalling`, and is still
     * subordinate to the capability gate. Absent means "no preference; fall through to the model''s
     * default".
     */
    UseNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** How control flow is expressed when a request resolves to native tool
     * calling. `''envelope''` (the default when absent) is the hybrid: Actions are tools, everything
     * else — completion, chat, delegation, payload changes — is the JSON envelope. `''implicit''` is the
     * implicit protocol: sub-agents, `payload_change_request` and `ask_user` are tools too, a tool call
     * continues the loop, and plain text with no call ends the turn as task completion. Consulted only
     * when the gate resolves native; subordinate to {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    NativeControlFlow?: ''envelope'' | ''implicit'' | null;

    /**
     * **Catalog layers only.** Whether action results are returned to the model as native tool-result
     * turns instead of a markdown "Action results" user message. Absent means `false`. Consulted
     * only when the gate resolves native.
     */
    NativeToolResults?: boolean | null;

    /**
     * **Catalog layers only.** Whether this model accepts a forced tool choice — a named tool or
     * `''required''`. Absent means it does. When `false`, the prompt runner sends `''auto''` in place of a
     * forced choice, and the agent''s prompt is what steers the model to the tool.
     */
    SupportsForcedToolChoice?: boolean | null;
}

/**
 * MJ-normalized turn-detection settings for realtime (speech-to-speech) models. Every field is
 * optional; absent fields contribute nothing. Provider profiles translate this vocabulary to their
 * native wire block, and an unsupported value is diagnostic-logged and falls back to the profile
 * default — a wrong inherited value degrades safely, it never rejects a session.
 */
export interface RealtimeTurnDetectionSettings {
    /**
     * - `''default''` — let the provider profile decide (today''s behavior).
     * - `''serverVad''` — classic silence-based server VAD.
     * - `''semanticVad''` — semantic end-of-utterance detection (OpenAI `semantic_vad`).
     * - `''native''` — this model''s smartest documented turn/duplex mode, whatever the profile maps it
     *   to; the forward slot for full-duplex reasoning voice models.
     */
    Mode?: ''default'' | ''serverVad'' | ''semanticVad'' | ''native'' | null;
    /** Semantic-VAD aggressiveness (OpenAI `eagerness`); ignored without a mapping. */
    Eagerness?: ''low'' | ''auto'' | ''high'' | null;
    /** Server-VAD activation threshold (0–1); ignored without a mapping. */
    Threshold?: number | null;
    /** Server-VAD trailing-silence duration in ms; ignored without a mapping. */
    SilenceDurationMs?: number | null;
}

/**
 * Reasoning-plane settings for realtime models — dual delegation configuration. Absent defaults to
 * `''local''`.
 */
export interface RealtimeReasoningSettings {
    /**
     * Which plane handles reasoning:
     * - `''local''` — application/agent loop (default).
     * - `''remote''` — delegated to remote model or hosted agent.
     */
    Plane?: ''local'' | ''remote'' | null;
    /** Remote reasoning target configuration. */
    Remote?: {
        Kind?: ''model'' | ''hostedAgent'' | null;
        Ref?: string | null;
        Effort?: ''none'' | ''minimal'' | ''low'' | ''medium'' | ''high'' | ''xhigh'' | null;
        MaxOutputTokens?: number | null;
    } | null;
}

/** Realtime (speech-to-speech) knobs. */
export interface RealtimeConfigurationSettings {
    /**
     * Catalog-level turn-detection default for this model. Folded into the realtime session Config
     * bag as the `turnDetection` key BELOW the agent/app config cascade
     * (`realtime.session.turnDetection`) and the runtime override — the catalog supplies the
     * default, agents/apps/callers refine it.
     */
    TurnDetection?: RealtimeTurnDetectionSettings | null;

    /**
     * Reasoning plane settings — dual delegation configuration. Absent defaults to `''local''`.
     */
    Reasoning?: RealtimeReasoningSettings | null;
}

/** Vision knobs. Reserved — no consumers yet. */
export interface VisionConfigurationSettings {
    [key: string]: unknown;
}

/** Audio (TTS/STT) knobs. Reserved — no consumers yet. */
export interface AudioConfigurationSettings {
    [key: string]: unknown;
}

// =============================================================================
// Per-table outer types — one per JSONType, composing the sections above
// =============================================================================

/**
 * The `ModelConfiguration` column on the three MODEL-CATALOG entities (`MJ: AI Model Types`,
 * `MJ: AI Models`, `MJ: AI Model Vendors`), which form an inherit-with-override cascade. Sections
 * are per-modality so one catalog row can configure everything its model does.
 */
export interface IAIModelConfiguration {
    /** Text-generation knobs. Honors the catalog-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime (speech-to-speech) knobs. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio (TTS/STT) knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompts` — per-prompt call-time knobs, layered ON TOP of the
 * resolved model-catalog configuration by the prompt runner.
 *
 * The same anti-widening argument that produced `ModelConfiguration` applies here with more force:
 * `AIPrompt` already carries fifty-odd columns. New per-prompt call-time knobs land here.
 */
export interface IAIPromptConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompt Models` — the most specific layer, overriding both
 * the prompt''s own bag and the model catalog for this one (prompt, model) pairing.
 */
export interface IAIPromptModelConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}
';
  p_UserSearchPredicateAPI_0a9286105279 := 'Contains';
  p_AutoUpdateUserSearchPredicate_0a9286105279 := TRUE;
  p_AutoUpdateFullTextSearch_0a9286105279 := TRUE;
  p_AutoUpdateExtendedType_0a9286105279 := TRUE;
  p_IsComputed_0a9286105279 := FALSE;
  p_ID_0a9286105279 := '6DACB7B5-A878-4C04-94C4-3CD3C9F24177';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityField'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityField"(p_data := jsonb_build_object(
    'DisplayName', p_DisplayName_0a9286105279,
    'Description', p_Description_0a9286105279,
    'AutoUpdateDescription', p_AutoUpdateDescription_0a9286105279,
    'IsPrimaryKey', p_IsPrimaryKey_0a9286105279,
    'IsUnique', p_IsUnique_0a9286105279,
    'Category', p_Category_0a9286105279,
    'ValueListType', p_ValueListType_0a9286105279,
    'ExtendedType', p_ExtendedType_0a9286105279,
    'CodeType', p_CodeType_0a9286105279,
    'DefaultInView', p_DefaultInView_0a9286105279,
    'ViewCellTemplate', p_ViewCellTemplate_0a9286105279,
    'DefaultColumnWidth', p_DefaultColumnWidth_0a9286105279,
    'AllowUpdateAPI', p_AllowUpdateAPI_0a9286105279,
    'AllowUpdateInView', p_AllowUpdateInView_0a9286105279,
    'IncludeInUserSearchAPI', p_IncludeInUserSearchAPI_0a9286105279,
    'FullTextSearchEnabled', p_FullTextSearchEnabled_0a9286105279,
    'UserSearchParamFormatAPI', p_UserSearchParamFormatAPI_0a9286105279,
    'IncludeInGeneratedForm', p_IncludeInGeneratedForm_0a9286105279,
    'GeneratedFormSection', p_GeneratedFormSection_0a9286105279,
    'IsNameField', p_IsNameField_0a9286105279,
    'RelatedEntityID', p_RelatedEntityID_0a9286105279,
    'RelatedEntityFieldName', p_RelatedEntityFieldName_0a9286105279,
    'IncludeRelatedEntityNameFieldInBaseView', p_IncludeRelatedEntityNameFieldInBaseView_0a9286105279,
    'RelatedEntityNameFieldMap', p_RelatedEntityNameFieldMap_0a9286105279,
    'RelatedEntityDisplayType', p_RelatedEntityDisplayType_0a9286105279,
    'EntityIDFieldName', p_EntityIDFieldName_0a9286105279,
    'ScopeDefault', p_ScopeDefault_0a9286105279,
    'AutoUpdateRelatedEntityInfo', p_AutoUpdateRelatedEntityInfo_0a9286105279,
    'ValuesToPackWithSchema', p_ValuesToPackWithSchema_0a9286105279,
    'Status', p_Status_0a9286105279,
    'AutoUpdateIsNameField', p_AutoUpdateIsNameField_0a9286105279,
    'AutoUpdateDefaultInView', p_AutoUpdateDefaultInView_0a9286105279,
    'AutoUpdateCategory', p_AutoUpdateCategory_0a9286105279,
    'AutoUpdateDisplayName', p_AutoUpdateDisplayName_0a9286105279,
    'AutoUpdateIncludeInUserSearchAPI', p_AutoUpdateIncludeInUserSearchAPI_0a9286105279,
    'Encrypt', p_Encrypt_0a9286105279,
    'EncryptionKeyID', p_EncryptionKeyID_0a9286105279,
    'AllowDecryptInAPI', p_AllowDecryptInAPI_0a9286105279,
    'SendEncryptedValue', p_SendEncryptedValue_0a9286105279,
    'IsSoftPrimaryKey', p_IsSoftPrimaryKey_0a9286105279,
    'IsSoftForeignKey', p_IsSoftForeignKey_0a9286105279,
    'RelatedEntityJoinFields', p_RelatedEntityJoinFields_0a9286105279,
    'JSONType', p_JSONType_0a9286105279,
    'JSONTypeIsArray', p_JSONTypeIsArray_0a9286105279,
    'JSONTypeDefinition', p_JSONTypeDefinition_0a9286105279,
    'UserSearchPredicateAPI', p_UserSearchPredicateAPI_0a9286105279,
    'AutoUpdateUserSearchPredicate', p_AutoUpdateUserSearchPredicate_0a9286105279,
    'AutoUpdateFullTextSearch', p_AutoUpdateFullTextSearch_0a9286105279,
    'AutoUpdateExtendedType', p_AutoUpdateExtendedType_0a9286105279,
    'IsComputed', p_IsComputed_0a9286105279
  ) ||
  jsonb_build_object(
    'EmbeddedRecord', p_EmbeddedRecord_0a9286105279,
    'Configuration', p_Configuration_0a9286105279,
    'ID', p_ID_0a9286105279
  ));
  ELSE
    PERFORM __mj."spUpdateEntityField"(p_DisplayName := p_DisplayName_0a9286105279, p_Description := p_Description_0a9286105279, p_AutoUpdateDescription := p_AutoUpdateDescription_0a9286105279, p_IsPrimaryKey := p_IsPrimaryKey_0a9286105279, p_IsUnique := p_IsUnique_0a9286105279, p_Category := p_Category_0a9286105279, p_ValueListType := p_ValueListType_0a9286105279, p_ExtendedType := p_ExtendedType_0a9286105279, p_CodeType := p_CodeType_0a9286105279, p_DefaultInView := p_DefaultInView_0a9286105279, p_ViewCellTemplate := p_ViewCellTemplate_0a9286105279, p_ViewCellTemplate_Clear := TRUE, p_DefaultColumnWidth := p_DefaultColumnWidth_0a9286105279, p_AllowUpdateAPI := p_AllowUpdateAPI_0a9286105279, p_AllowUpdateInView := p_AllowUpdateInView_0a9286105279, p_IncludeInUserSearchAPI := p_IncludeInUserSearchAPI_0a9286105279, p_FullTextSearchEnabled := p_FullTextSearchEnabled_0a9286105279, p_UserSearchParamFormatAPI := p_UserSearchParamFormatAPI_0a9286105279, p_UserSearchParamFormatAPI_Clear := TRUE, p_IncludeInGeneratedForm := p_IncludeInGeneratedForm_0a9286105279, p_GeneratedFormSection := p_GeneratedFormSection_0a9286105279, p_IsNameField := p_IsNameField_0a9286105279, p_RelatedEntityID := p_RelatedEntityID_0a9286105279, p_RelatedEntityID_Clear := TRUE, p_RelatedEntityFieldName := p_RelatedEntityFieldName_0a9286105279, p_RelatedEntityFieldName_Clear := TRUE, p_IncludeRelatedEntityNameFieldInBaseView := p_IncludeRelatedEntityNameFieldInBaseView_0a9286105279, p_RelatedEntityNameFieldMap := p_RelatedEntityNameFieldMap_0a9286105279, p_RelatedEntityNameFieldMap_Clear := TRUE, p_RelatedEntityDisplayType := p_RelatedEntityDisplayType_0a9286105279, p_EntityIDFieldName := p_EntityIDFieldName_0a9286105279, p_EntityIDFieldName_Clear := TRUE, p_ScopeDefault := p_ScopeDefault_0a9286105279, p_ScopeDefault_Clear := TRUE, p_AutoUpdateRelatedEntityInfo := p_AutoUpdateRelatedEntityInfo_0a9286105279, p_ValuesToPackWithSchema := p_ValuesToPackWithSchema_0a9286105279, p_Status := p_Status_0a9286105279, p_AutoUpdateIsNameField := p_AutoUpdateIsNameField_0a9286105279, p_AutoUpdateDefaultInView := p_AutoUpdateDefaultInView_0a9286105279, p_AutoUpdateCategory := p_AutoUpdateCategory_0a9286105279, p_AutoUpdateDisplayName := p_AutoUpdateDisplayName_0a9286105279, p_AutoUpdateIncludeInUserSearchAPI := p_AutoUpdateIncludeInUserSearchAPI_0a9286105279, p_Encrypt := p_Encrypt_0a9286105279, p_EncryptionKeyID := p_EncryptionKeyID_0a9286105279, p_EncryptionKeyID_Clear := TRUE, p_AllowDecryptInAPI := p_AllowDecryptInAPI_0a9286105279, p_SendEncryptedValue := p_SendEncryptedValue_0a9286105279, p_IsSoftPrimaryKey := p_IsSoftPrimaryKey_0a9286105279, p_IsSoftForeignKey := p_IsSoftForeignKey_0a9286105279, p_RelatedEntityJoinFields := p_RelatedEntityJoinFields_0a9286105279, p_RelatedEntityJoinFields_Clear := TRUE, p_JSONType := p_JSONType_0a9286105279, p_JSONTypeIsArray := p_JSONTypeIsArray_0a9286105279, p_JSONTypeDefinition := p_JSONTypeDefinition_0a9286105279, p_UserSearchPredicateAPI := p_UserSearchPredicateAPI_0a9286105279, p_AutoUpdateUserSearchPredicate := p_AutoUpdateUserSearchPredicate_0a9286105279, p_AutoUpdateFullTextSearch := p_AutoUpdateFullTextSearch_0a9286105279, p_AutoUpdateExtendedType := p_AutoUpdateExtendedType_0a9286105279, p_IsComputed := p_IsComputed_0a9286105279, p_EmbeddedRecord := p_EmbeddedRecord_0a9286105279, p_EmbeddedRecord_Clear := TRUE, p_Configuration := p_Configuration_0a9286105279, p_Configuration_Clear := TRUE, p_ID := p_ID_0a9286105279);
  END IF;
END $mj$;

-- Save MJ: Entity Fields (core SP call only)
DO $mj$
DECLARE
  p_DisplayName_b3a0fad48fe9 VARCHAR(255);
  p_Description_b3a0fad48fe9 TEXT;
  p_AutoUpdateDescription_b3a0fad48fe9 BOOLEAN;
  p_IsPrimaryKey_b3a0fad48fe9 BOOLEAN;
  p_IsUnique_b3a0fad48fe9 BOOLEAN;
  p_Category_b3a0fad48fe9 VARCHAR(255);
  p_ValueListType_b3a0fad48fe9 VARCHAR(20);
  p_ExtendedType_b3a0fad48fe9 VARCHAR(50);
  p_CodeType_b3a0fad48fe9 VARCHAR(50);
  p_DefaultInView_b3a0fad48fe9 BOOLEAN;
  p_ViewCellTemplate_b3a0fad48fe9 TEXT;
  p_DefaultColumnWidth_b3a0fad48fe9 INTEGER;
  p_AllowUpdateAPI_b3a0fad48fe9 BOOLEAN;
  p_AllowUpdateInView_b3a0fad48fe9 BOOLEAN;
  p_IncludeInUserSearchAPI_b3a0fad48fe9 BOOLEAN;
  p_FullTextSearchEnabled_b3a0fad48fe9 BOOLEAN;
  p_UserSearchParamFormatAPI_b3a0fad48fe9 VARCHAR(500);
  p_IncludeInGeneratedForm_b3a0fad48fe9 BOOLEAN;
  p_GeneratedFormSection_b3a0fad48fe9 VARCHAR(10);
  p_IsNameField_b3a0fad48fe9 BOOLEAN;
  p_RelatedEntityID_b3a0fad48fe9 UUID;
  p_RelatedEntityFieldName_b3a0fad48fe9 VARCHAR(255);
  p_IncludeRelatedEntityNameFieldInBaseView_b3a0fad48fe9 BOOLEAN;
  p_RelatedEntityNameFieldMap_b3a0fad48fe9 VARCHAR(255);
  p_RelatedEntityDisplayType_b3a0fad48fe9 VARCHAR(20);
  p_EntityIDFieldName_b3a0fad48fe9 VARCHAR(100);
  p_ScopeDefault_b3a0fad48fe9 VARCHAR(100);
  p_AutoUpdateRelatedEntityInfo_b3a0fad48fe9 BOOLEAN;
  p_ValuesToPackWithSchema_b3a0fad48fe9 VARCHAR(10);
  p_Status_b3a0fad48fe9 VARCHAR(25);
  p_AutoUpdateIsNameField_b3a0fad48fe9 BOOLEAN;
  p_AutoUpdateDefaultInView_b3a0fad48fe9 BOOLEAN;
  p_AutoUpdateCategory_b3a0fad48fe9 BOOLEAN;
  p_AutoUpdateDisplayName_b3a0fad48fe9 BOOLEAN;
  p_AutoUpdateIncludeInUserSearchAPI_b3a0fad48fe9 BOOLEAN;
  p_Encrypt_b3a0fad48fe9 BOOLEAN;
  p_EncryptionKeyID_b3a0fad48fe9 UUID;
  p_AllowDecryptInAPI_b3a0fad48fe9 BOOLEAN;
  p_SendEncryptedValue_b3a0fad48fe9 BOOLEAN;
  p_IsSoftPrimaryKey_b3a0fad48fe9 BOOLEAN;
  p_IsSoftForeignKey_b3a0fad48fe9 BOOLEAN;
  p_RelatedEntityJoinFields_b3a0fad48fe9 TEXT;
  p_JSONType_b3a0fad48fe9 VARCHAR(255);
  p_JSONTypeIsArray_b3a0fad48fe9 BOOLEAN;
  p_JSONTypeDefinition_b3a0fad48fe9 TEXT;
  p_UserSearchPredicateAPI_b3a0fad48fe9 VARCHAR(20);
  p_AutoUpdateUserSearchPredicate_b3a0fad48fe9 BOOLEAN;
  p_AutoUpdateFullTextSearch_b3a0fad48fe9 BOOLEAN;
  p_AutoUpdateExtendedType_b3a0fad48fe9 BOOLEAN;
  p_IsComputed_b3a0fad48fe9 BOOLEAN;
  p_EmbeddedRecord_b3a0fad48fe9 TEXT;
  p_Configuration_b3a0fad48fe9 TEXT;
  p_ID_b3a0fad48fe9 UUID;
BEGIN
  p_DisplayName_b3a0fad48fe9 := 'Model Configuration';
  p_Description_b3a0fad48fe9 := 'Most-specific layer of the per-modality model-configuration bag (JSON, IAIModelConfiguration shape) — configuration for THIS model on THIS provider. Deep-merges per key over the model and type layers. NULL = inherit the merged model/type configuration unchanged.';
  p_AutoUpdateDescription_b3a0fad48fe9 := TRUE;
  p_IsPrimaryKey_b3a0fad48fe9 := FALSE;
  p_IsUnique_b3a0fad48fe9 := FALSE;
  p_Category_b3a0fad48fe9 := 'Implementation Configuration';
  p_ValueListType_b3a0fad48fe9 := 'None';
  p_ExtendedType_b3a0fad48fe9 := 'Code';
  p_CodeType_b3a0fad48fe9 := 'Other';
  p_DefaultInView_b3a0fad48fe9 := FALSE;
  p_DefaultColumnWidth_b3a0fad48fe9 := 150;
  p_AllowUpdateAPI_b3a0fad48fe9 := TRUE;
  p_AllowUpdateInView_b3a0fad48fe9 := TRUE;
  p_IncludeInUserSearchAPI_b3a0fad48fe9 := FALSE;
  p_FullTextSearchEnabled_b3a0fad48fe9 := FALSE;
  p_IncludeInGeneratedForm_b3a0fad48fe9 := TRUE;
  p_GeneratedFormSection_b3a0fad48fe9 := 'Category';
  p_IsNameField_b3a0fad48fe9 := FALSE;
  p_IncludeRelatedEntityNameFieldInBaseView_b3a0fad48fe9 := FALSE;
  p_RelatedEntityDisplayType_b3a0fad48fe9 := 'Search';
  p_AutoUpdateRelatedEntityInfo_b3a0fad48fe9 := TRUE;
  p_ValuesToPackWithSchema_b3a0fad48fe9 := 'Auto';
  p_Status_b3a0fad48fe9 := 'Active';
  p_AutoUpdateIsNameField_b3a0fad48fe9 := TRUE;
  p_AutoUpdateDefaultInView_b3a0fad48fe9 := TRUE;
  p_AutoUpdateCategory_b3a0fad48fe9 := TRUE;
  p_AutoUpdateDisplayName_b3a0fad48fe9 := TRUE;
  p_AutoUpdateIncludeInUserSearchAPI_b3a0fad48fe9 := TRUE;
  p_Encrypt_b3a0fad48fe9 := FALSE;
  p_AllowDecryptInAPI_b3a0fad48fe9 := FALSE;
  p_SendEncryptedValue_b3a0fad48fe9 := FALSE;
  p_IsSoftPrimaryKey_b3a0fad48fe9 := FALSE;
  p_IsSoftForeignKey_b3a0fad48fe9 := FALSE;
  p_JSONType_b3a0fad48fe9 := 'IAIModelConfiguration';
  p_JSONTypeIsArray_b3a0fad48fe9 := FALSE;
  p_JSONTypeDefinition_b3a0fad48fe9 := '/**
 * The AI stack''s per-modality configuration bags — ONE source of truth for every layer.
 *
 * Two kinds of type live here, and the distinction is the whole point of the file:
 *
 * 1. **Shared modality sections** (`LLMConfigurationSettings`, `RealtimeConfigurationSettings`,
 *    `VisionConfigurationSettings`, `AudioConfigurationSettings`) — what "the LLM configuration"
 *    MEANS, defined once and reused by every layer that carries a configuration bag.
 * 2. **Per-table outer types** (`IAIModelConfiguration`, `IAIPromptConfiguration`,
 *    `IAIPromptModelConfiguration`) — one per `JSONType`, so each table names its own type even
 *    though they compose the same sections.
 *
 * ```
 * MJ: AI Model Types . ModelConfiguration     (type-wide default — e.g. every Realtime model)
 *   < MJ: AI Models . ModelConfiguration      (per-model)
 *     < MJ: AI Model Vendors . ModelConfiguration   (per model-on-this-provider — the winner)
 *
 * MJ: AI Prompts . PromptConfiguration        (per-prompt)
 *   < MJ: AI Prompt Models . PromptConfiguration  (per prompt-on-this-model — the winner)
 * ```
 *
 * The catalog cascade is resolved base-first with per-key deep merge by
 * `ResolveEffectiveModelConfiguration` in `@memberjunction/ai`; the prompt cascade is resolved by
 * the prompt runner, which layers the prompt bags ON TOP of the catalog result.
 *
 * **Why one file**: `EntityField.JSONTypeDefinition` stores this text VERBATIM, and CodeGen emits
 * it inline above each entity class with every top-level name prefixed (`MJAIModelEntity_…`). It
 * therefore has to be self-contained — a definition cannot `import` a sibling, and `@file:`
 * substitutes a whole file rather than splicing one into another. Keeping every AI configuration
 * type in ONE file is what makes a shared section possible at all; the cost is that each of the
 * five entities emits the full (prefixed) set, including outer types it does not use.
 *
 * **Lockstep contract**: this file is the JSONType SOURCE; its package-side mirror is
 * `packages/AI/Core/src/generic/modelConfiguration.ts` in `@memberjunction/ai`, which runtime code
 * compiles against. Keep the two in step when adding a section or property — the same pact
 * `IAgentSettings` follows with `@memberjunction/ai-core-plus`.
 *
 * **Boundary rule**: anything the engine filters, sorts, or joins on stays a COLUMN (`PowerRank`,
 * `IsActive`, `Priority`, `Status` — SQL cannot cheaply predicate into this bag); anything a driver
 * or runner consumes at call time belongs HERE. New capability knobs go in the bag — do not add a
 * capability column per knob. A knob graduates to a real column when it needs a foreign key or
 * becomes a first-class thing the platform reasons about.
 */

// =============================================================================
// Shared modality sections — defined once, composed by every outer type below
// =============================================================================

/**
 * Text-generation knobs, consumed by the LLM drivers and the prompt runner at call time.
 *
 * Every flag is TRI-STATE (`boolean | null | absent`) and the three differ: the cascade REPLACES on
 * any explicit value (including `null`) and only skips a layer that OMITS the property. So absent
 * means "inherit", while an explicit value at a higher layer overrides a lower one even when false.
 *
 * Properties are marked with the layers that HONOR them. A property set at a layer that does not
 * honor it is inert, not an error — that tolerance is deliberate, so a knob can move between layers
 * without a schema change.
 */
export interface LLMConfigurationSettings {
    /**
     * **Catalog layers only** (model type / model / model vendor). Whether this model — or this
     * vendor''s serving of it — supports native tool/function calling.
     *
     * CAPABILITY flag, and a hard gate: no policy or preference at any layer can force tools onto a
     * (model, vendor) whose resolved value is not true. Set `false` only for a model or serving path
     * verified NOT to support tools; leave absent when support is unknown, because absent is the
     * honest value and it inherits.
     */
    SupportsNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** Whether prompts run against this model default to native tool calling
     * when they express no preference of their own. POLICY flag — subordinate to
     * {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    DefaultToNativeToolCalling?: boolean | null;

    /**
     * **Prompt layers only** (prompt / prompt model). Whether THIS prompt asks for native tool
     * calling. PREFERENCE — it outranks the catalog''s `DefaultToNativeToolCalling`, and is still
     * subordinate to the capability gate. Absent means "no preference; fall through to the model''s
     * default".
     */
    UseNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** How control flow is expressed when a request resolves to native tool
     * calling. `''envelope''` (the default when absent) is the hybrid: Actions are tools, everything
     * else — completion, chat, delegation, payload changes — is the JSON envelope. `''implicit''` is the
     * implicit protocol: sub-agents, `payload_change_request` and `ask_user` are tools too, a tool call
     * continues the loop, and plain text with no call ends the turn as task completion. Consulted only
     * when the gate resolves native; subordinate to {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    NativeControlFlow?: ''envelope'' | ''implicit'' | null;

    /**
     * **Catalog layers only.** Whether action results are returned to the model as native tool-result
     * turns instead of a markdown "Action results" user message. Absent means `false`. Consulted
     * only when the gate resolves native.
     */
    NativeToolResults?: boolean | null;

    /**
     * **Catalog layers only.** Whether this model accepts a forced tool choice — a named tool or
     * `''required''`. Absent means it does. When `false`, the prompt runner sends `''auto''` in place of a
     * forced choice, and the agent''s prompt is what steers the model to the tool.
     */
    SupportsForcedToolChoice?: boolean | null;
}

/**
 * MJ-normalized turn-detection settings for realtime (speech-to-speech) models. Every field is
 * optional; absent fields contribute nothing. Provider profiles translate this vocabulary to their
 * native wire block, and an unsupported value is diagnostic-logged and falls back to the profile
 * default — a wrong inherited value degrades safely, it never rejects a session.
 */
export interface RealtimeTurnDetectionSettings {
    /**
     * - `''default''` — let the provider profile decide (today''s behavior).
     * - `''serverVad''` — classic silence-based server VAD.
     * - `''semanticVad''` — semantic end-of-utterance detection (OpenAI `semantic_vad`).
     * - `''native''` — this model''s smartest documented turn/duplex mode, whatever the profile maps it
     *   to; the forward slot for full-duplex reasoning voice models.
     */
    Mode?: ''default'' | ''serverVad'' | ''semanticVad'' | ''native'' | null;
    /** Semantic-VAD aggressiveness (OpenAI `eagerness`); ignored without a mapping. */
    Eagerness?: ''low'' | ''auto'' | ''high'' | null;
    /** Server-VAD activation threshold (0–1); ignored without a mapping. */
    Threshold?: number | null;
    /** Server-VAD trailing-silence duration in ms; ignored without a mapping. */
    SilenceDurationMs?: number | null;
}

/**
 * Reasoning-plane settings for realtime models — dual delegation configuration. Absent defaults to
 * `''local''`.
 */
export interface RealtimeReasoningSettings {
    /**
     * Which plane handles reasoning:
     * - `''local''` — application/agent loop (default).
     * - `''remote''` — delegated to remote model or hosted agent.
     */
    Plane?: ''local'' | ''remote'' | null;
    /** Remote reasoning target configuration. */
    Remote?: {
        Kind?: ''model'' | ''hostedAgent'' | null;
        Ref?: string | null;
        Effort?: ''none'' | ''minimal'' | ''low'' | ''medium'' | ''high'' | ''xhigh'' | null;
        MaxOutputTokens?: number | null;
    } | null;
}

/** Realtime (speech-to-speech) knobs. */
export interface RealtimeConfigurationSettings {
    /**
     * Catalog-level turn-detection default for this model. Folded into the realtime session Config
     * bag as the `turnDetection` key BELOW the agent/app config cascade
     * (`realtime.session.turnDetection`) and the runtime override — the catalog supplies the
     * default, agents/apps/callers refine it.
     */
    TurnDetection?: RealtimeTurnDetectionSettings | null;

    /**
     * Reasoning plane settings — dual delegation configuration. Absent defaults to `''local''`.
     */
    Reasoning?: RealtimeReasoningSettings | null;
}

/** Vision knobs. Reserved — no consumers yet. */
export interface VisionConfigurationSettings {
    [key: string]: unknown;
}

/** Audio (TTS/STT) knobs. Reserved — no consumers yet. */
export interface AudioConfigurationSettings {
    [key: string]: unknown;
}

// =============================================================================
// Per-table outer types — one per JSONType, composing the sections above
// =============================================================================

/**
 * The `ModelConfiguration` column on the three MODEL-CATALOG entities (`MJ: AI Model Types`,
 * `MJ: AI Models`, `MJ: AI Model Vendors`), which form an inherit-with-override cascade. Sections
 * are per-modality so one catalog row can configure everything its model does.
 */
export interface IAIModelConfiguration {
    /** Text-generation knobs. Honors the catalog-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime (speech-to-speech) knobs. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio (TTS/STT) knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompts` — per-prompt call-time knobs, layered ON TOP of the
 * resolved model-catalog configuration by the prompt runner.
 *
 * The same anti-widening argument that produced `ModelConfiguration` applies here with more force:
 * `AIPrompt` already carries fifty-odd columns. New per-prompt call-time knobs land here.
 */
export interface IAIPromptConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompt Models` — the most specific layer, overriding both
 * the prompt''s own bag and the model catalog for this one (prompt, model) pairing.
 */
export interface IAIPromptModelConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}
';
  p_UserSearchPredicateAPI_b3a0fad48fe9 := 'Contains';
  p_AutoUpdateUserSearchPredicate_b3a0fad48fe9 := TRUE;
  p_AutoUpdateFullTextSearch_b3a0fad48fe9 := TRUE;
  p_AutoUpdateExtendedType_b3a0fad48fe9 := TRUE;
  p_IsComputed_b3a0fad48fe9 := FALSE;
  p_ID_b3a0fad48fe9 := '3EEB74EA-6B56-487E-B102-EDB0E1CC5613';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityField'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityField"(p_data := jsonb_build_object(
    'DisplayName', p_DisplayName_b3a0fad48fe9,
    'Description', p_Description_b3a0fad48fe9,
    'AutoUpdateDescription', p_AutoUpdateDescription_b3a0fad48fe9,
    'IsPrimaryKey', p_IsPrimaryKey_b3a0fad48fe9,
    'IsUnique', p_IsUnique_b3a0fad48fe9,
    'Category', p_Category_b3a0fad48fe9,
    'ValueListType', p_ValueListType_b3a0fad48fe9,
    'ExtendedType', p_ExtendedType_b3a0fad48fe9,
    'CodeType', p_CodeType_b3a0fad48fe9,
    'DefaultInView', p_DefaultInView_b3a0fad48fe9,
    'ViewCellTemplate', p_ViewCellTemplate_b3a0fad48fe9,
    'DefaultColumnWidth', p_DefaultColumnWidth_b3a0fad48fe9,
    'AllowUpdateAPI', p_AllowUpdateAPI_b3a0fad48fe9,
    'AllowUpdateInView', p_AllowUpdateInView_b3a0fad48fe9,
    'IncludeInUserSearchAPI', p_IncludeInUserSearchAPI_b3a0fad48fe9,
    'FullTextSearchEnabled', p_FullTextSearchEnabled_b3a0fad48fe9,
    'UserSearchParamFormatAPI', p_UserSearchParamFormatAPI_b3a0fad48fe9,
    'IncludeInGeneratedForm', p_IncludeInGeneratedForm_b3a0fad48fe9,
    'GeneratedFormSection', p_GeneratedFormSection_b3a0fad48fe9,
    'IsNameField', p_IsNameField_b3a0fad48fe9,
    'RelatedEntityID', p_RelatedEntityID_b3a0fad48fe9,
    'RelatedEntityFieldName', p_RelatedEntityFieldName_b3a0fad48fe9,
    'IncludeRelatedEntityNameFieldInBaseView', p_IncludeRelatedEntityNameFieldInBaseView_b3a0fad48fe9,
    'RelatedEntityNameFieldMap', p_RelatedEntityNameFieldMap_b3a0fad48fe9,
    'RelatedEntityDisplayType', p_RelatedEntityDisplayType_b3a0fad48fe9,
    'EntityIDFieldName', p_EntityIDFieldName_b3a0fad48fe9,
    'ScopeDefault', p_ScopeDefault_b3a0fad48fe9,
    'AutoUpdateRelatedEntityInfo', p_AutoUpdateRelatedEntityInfo_b3a0fad48fe9,
    'ValuesToPackWithSchema', p_ValuesToPackWithSchema_b3a0fad48fe9,
    'Status', p_Status_b3a0fad48fe9,
    'AutoUpdateIsNameField', p_AutoUpdateIsNameField_b3a0fad48fe9,
    'AutoUpdateDefaultInView', p_AutoUpdateDefaultInView_b3a0fad48fe9,
    'AutoUpdateCategory', p_AutoUpdateCategory_b3a0fad48fe9,
    'AutoUpdateDisplayName', p_AutoUpdateDisplayName_b3a0fad48fe9,
    'AutoUpdateIncludeInUserSearchAPI', p_AutoUpdateIncludeInUserSearchAPI_b3a0fad48fe9,
    'Encrypt', p_Encrypt_b3a0fad48fe9,
    'EncryptionKeyID', p_EncryptionKeyID_b3a0fad48fe9,
    'AllowDecryptInAPI', p_AllowDecryptInAPI_b3a0fad48fe9,
    'SendEncryptedValue', p_SendEncryptedValue_b3a0fad48fe9,
    'IsSoftPrimaryKey', p_IsSoftPrimaryKey_b3a0fad48fe9,
    'IsSoftForeignKey', p_IsSoftForeignKey_b3a0fad48fe9,
    'RelatedEntityJoinFields', p_RelatedEntityJoinFields_b3a0fad48fe9,
    'JSONType', p_JSONType_b3a0fad48fe9,
    'JSONTypeIsArray', p_JSONTypeIsArray_b3a0fad48fe9,
    'JSONTypeDefinition', p_JSONTypeDefinition_b3a0fad48fe9,
    'UserSearchPredicateAPI', p_UserSearchPredicateAPI_b3a0fad48fe9,
    'AutoUpdateUserSearchPredicate', p_AutoUpdateUserSearchPredicate_b3a0fad48fe9,
    'AutoUpdateFullTextSearch', p_AutoUpdateFullTextSearch_b3a0fad48fe9,
    'AutoUpdateExtendedType', p_AutoUpdateExtendedType_b3a0fad48fe9,
    'IsComputed', p_IsComputed_b3a0fad48fe9
  ) ||
  jsonb_build_object(
    'EmbeddedRecord', p_EmbeddedRecord_b3a0fad48fe9,
    'Configuration', p_Configuration_b3a0fad48fe9,
    'ID', p_ID_b3a0fad48fe9
  ));
  ELSE
    PERFORM __mj."spUpdateEntityField"(p_DisplayName := p_DisplayName_b3a0fad48fe9, p_Description := p_Description_b3a0fad48fe9, p_AutoUpdateDescription := p_AutoUpdateDescription_b3a0fad48fe9, p_IsPrimaryKey := p_IsPrimaryKey_b3a0fad48fe9, p_IsUnique := p_IsUnique_b3a0fad48fe9, p_Category := p_Category_b3a0fad48fe9, p_ValueListType := p_ValueListType_b3a0fad48fe9, p_ExtendedType := p_ExtendedType_b3a0fad48fe9, p_CodeType := p_CodeType_b3a0fad48fe9, p_DefaultInView := p_DefaultInView_b3a0fad48fe9, p_ViewCellTemplate := p_ViewCellTemplate_b3a0fad48fe9, p_ViewCellTemplate_Clear := TRUE, p_DefaultColumnWidth := p_DefaultColumnWidth_b3a0fad48fe9, p_AllowUpdateAPI := p_AllowUpdateAPI_b3a0fad48fe9, p_AllowUpdateInView := p_AllowUpdateInView_b3a0fad48fe9, p_IncludeInUserSearchAPI := p_IncludeInUserSearchAPI_b3a0fad48fe9, p_FullTextSearchEnabled := p_FullTextSearchEnabled_b3a0fad48fe9, p_UserSearchParamFormatAPI := p_UserSearchParamFormatAPI_b3a0fad48fe9, p_UserSearchParamFormatAPI_Clear := TRUE, p_IncludeInGeneratedForm := p_IncludeInGeneratedForm_b3a0fad48fe9, p_GeneratedFormSection := p_GeneratedFormSection_b3a0fad48fe9, p_IsNameField := p_IsNameField_b3a0fad48fe9, p_RelatedEntityID := p_RelatedEntityID_b3a0fad48fe9, p_RelatedEntityID_Clear := TRUE, p_RelatedEntityFieldName := p_RelatedEntityFieldName_b3a0fad48fe9, p_RelatedEntityFieldName_Clear := TRUE, p_IncludeRelatedEntityNameFieldInBaseView := p_IncludeRelatedEntityNameFieldInBaseView_b3a0fad48fe9, p_RelatedEntityNameFieldMap := p_RelatedEntityNameFieldMap_b3a0fad48fe9, p_RelatedEntityNameFieldMap_Clear := TRUE, p_RelatedEntityDisplayType := p_RelatedEntityDisplayType_b3a0fad48fe9, p_EntityIDFieldName := p_EntityIDFieldName_b3a0fad48fe9, p_EntityIDFieldName_Clear := TRUE, p_ScopeDefault := p_ScopeDefault_b3a0fad48fe9, p_ScopeDefault_Clear := TRUE, p_AutoUpdateRelatedEntityInfo := p_AutoUpdateRelatedEntityInfo_b3a0fad48fe9, p_ValuesToPackWithSchema := p_ValuesToPackWithSchema_b3a0fad48fe9, p_Status := p_Status_b3a0fad48fe9, p_AutoUpdateIsNameField := p_AutoUpdateIsNameField_b3a0fad48fe9, p_AutoUpdateDefaultInView := p_AutoUpdateDefaultInView_b3a0fad48fe9, p_AutoUpdateCategory := p_AutoUpdateCategory_b3a0fad48fe9, p_AutoUpdateDisplayName := p_AutoUpdateDisplayName_b3a0fad48fe9, p_AutoUpdateIncludeInUserSearchAPI := p_AutoUpdateIncludeInUserSearchAPI_b3a0fad48fe9, p_Encrypt := p_Encrypt_b3a0fad48fe9, p_EncryptionKeyID := p_EncryptionKeyID_b3a0fad48fe9, p_EncryptionKeyID_Clear := TRUE, p_AllowDecryptInAPI := p_AllowDecryptInAPI_b3a0fad48fe9, p_SendEncryptedValue := p_SendEncryptedValue_b3a0fad48fe9, p_IsSoftPrimaryKey := p_IsSoftPrimaryKey_b3a0fad48fe9, p_IsSoftForeignKey := p_IsSoftForeignKey_b3a0fad48fe9, p_RelatedEntityJoinFields := p_RelatedEntityJoinFields_b3a0fad48fe9, p_RelatedEntityJoinFields_Clear := TRUE, p_JSONType := p_JSONType_b3a0fad48fe9, p_JSONTypeIsArray := p_JSONTypeIsArray_b3a0fad48fe9, p_JSONTypeDefinition := p_JSONTypeDefinition_b3a0fad48fe9, p_UserSearchPredicateAPI := p_UserSearchPredicateAPI_b3a0fad48fe9, p_AutoUpdateUserSearchPredicate := p_AutoUpdateUserSearchPredicate_b3a0fad48fe9, p_AutoUpdateFullTextSearch := p_AutoUpdateFullTextSearch_b3a0fad48fe9, p_AutoUpdateExtendedType := p_AutoUpdateExtendedType_b3a0fad48fe9, p_IsComputed := p_IsComputed_b3a0fad48fe9, p_EmbeddedRecord := p_EmbeddedRecord_b3a0fad48fe9, p_EmbeddedRecord_Clear := TRUE, p_Configuration := p_Configuration_b3a0fad48fe9, p_Configuration_Clear := TRUE, p_ID := p_ID_b3a0fad48fe9);
  END IF;
END $mj$;

-- Save MJ: Entity Fields (core SP call only)
DO $mj$
DECLARE
  p_DisplayName_9935409b52f4 VARCHAR(255);
  p_Description_9935409b52f4 TEXT;
  p_AutoUpdateDescription_9935409b52f4 BOOLEAN;
  p_IsPrimaryKey_9935409b52f4 BOOLEAN;
  p_IsUnique_9935409b52f4 BOOLEAN;
  p_Category_9935409b52f4 VARCHAR(255);
  p_ValueListType_9935409b52f4 VARCHAR(20);
  p_ExtendedType_9935409b52f4 VARCHAR(50);
  p_CodeType_9935409b52f4 VARCHAR(50);
  p_DefaultInView_9935409b52f4 BOOLEAN;
  p_ViewCellTemplate_9935409b52f4 TEXT;
  p_DefaultColumnWidth_9935409b52f4 INTEGER;
  p_AllowUpdateAPI_9935409b52f4 BOOLEAN;
  p_AllowUpdateInView_9935409b52f4 BOOLEAN;
  p_IncludeInUserSearchAPI_9935409b52f4 BOOLEAN;
  p_FullTextSearchEnabled_9935409b52f4 BOOLEAN;
  p_UserSearchParamFormatAPI_9935409b52f4 VARCHAR(500);
  p_IncludeInGeneratedForm_9935409b52f4 BOOLEAN;
  p_GeneratedFormSection_9935409b52f4 VARCHAR(10);
  p_IsNameField_9935409b52f4 BOOLEAN;
  p_RelatedEntityID_9935409b52f4 UUID;
  p_RelatedEntityFieldName_9935409b52f4 VARCHAR(255);
  p_IncludeRelatedEntityNameFieldInBaseView_9935409b52f4 BOOLEAN;
  p_RelatedEntityNameFieldMap_9935409b52f4 VARCHAR(255);
  p_RelatedEntityDisplayType_9935409b52f4 VARCHAR(20);
  p_EntityIDFieldName_9935409b52f4 VARCHAR(100);
  p_ScopeDefault_9935409b52f4 VARCHAR(100);
  p_AutoUpdateRelatedEntityInfo_9935409b52f4 BOOLEAN;
  p_ValuesToPackWithSchema_9935409b52f4 VARCHAR(10);
  p_Status_9935409b52f4 VARCHAR(25);
  p_AutoUpdateIsNameField_9935409b52f4 BOOLEAN;
  p_AutoUpdateDefaultInView_9935409b52f4 BOOLEAN;
  p_AutoUpdateCategory_9935409b52f4 BOOLEAN;
  p_AutoUpdateDisplayName_9935409b52f4 BOOLEAN;
  p_AutoUpdateIncludeInUserSearchAPI_9935409b52f4 BOOLEAN;
  p_Encrypt_9935409b52f4 BOOLEAN;
  p_EncryptionKeyID_9935409b52f4 UUID;
  p_AllowDecryptInAPI_9935409b52f4 BOOLEAN;
  p_SendEncryptedValue_9935409b52f4 BOOLEAN;
  p_IsSoftPrimaryKey_9935409b52f4 BOOLEAN;
  p_IsSoftForeignKey_9935409b52f4 BOOLEAN;
  p_RelatedEntityJoinFields_9935409b52f4 TEXT;
  p_JSONType_9935409b52f4 VARCHAR(255);
  p_JSONTypeIsArray_9935409b52f4 BOOLEAN;
  p_JSONTypeDefinition_9935409b52f4 TEXT;
  p_UserSearchPredicateAPI_9935409b52f4 VARCHAR(20);
  p_AutoUpdateUserSearchPredicate_9935409b52f4 BOOLEAN;
  p_AutoUpdateFullTextSearch_9935409b52f4 BOOLEAN;
  p_AutoUpdateExtendedType_9935409b52f4 BOOLEAN;
  p_IsComputed_9935409b52f4 BOOLEAN;
  p_EmbeddedRecord_9935409b52f4 TEXT;
  p_Configuration_9935409b52f4 TEXT;
  p_ID_9935409b52f4 UUID;
BEGIN
  p_DisplayName_9935409b52f4 := 'Prompt Configuration';
  p_Description_9935409b52f4 := 'Per-prompt call-time configuration bag (JSON, IAIPromptConfiguration shape: LLM / Realtime / Vision / Audio sections). Base layer of the prompt Configuration cascade — AIPromptModel rows inherit from it per key and may override — and itself layered on top of the resolved AIModel/AIModelVendor ModelConfiguration. NULL = contributes nothing.';
  p_AutoUpdateDescription_9935409b52f4 := TRUE;
  p_IsPrimaryKey_9935409b52f4 := FALSE;
  p_IsUnique_9935409b52f4 := FALSE;
  p_Category_9935409b52f4 := 'Model Selection & Execution Settings';
  p_ValueListType_9935409b52f4 := 'None';
  p_ExtendedType_9935409b52f4 := 'JSON';
  p_DefaultInView_9935409b52f4 := FALSE;
  p_DefaultColumnWidth_9935409b52f4 := 150;
  p_AllowUpdateAPI_9935409b52f4 := TRUE;
  p_AllowUpdateInView_9935409b52f4 := TRUE;
  p_IncludeInUserSearchAPI_9935409b52f4 := FALSE;
  p_FullTextSearchEnabled_9935409b52f4 := FALSE;
  p_IncludeInGeneratedForm_9935409b52f4 := TRUE;
  p_GeneratedFormSection_9935409b52f4 := 'Category';
  p_IsNameField_9935409b52f4 := FALSE;
  p_IncludeRelatedEntityNameFieldInBaseView_9935409b52f4 := FALSE;
  p_RelatedEntityDisplayType_9935409b52f4 := 'Search';
  p_AutoUpdateRelatedEntityInfo_9935409b52f4 := TRUE;
  p_ValuesToPackWithSchema_9935409b52f4 := 'Auto';
  p_Status_9935409b52f4 := 'Active';
  p_AutoUpdateIsNameField_9935409b52f4 := TRUE;
  p_AutoUpdateDefaultInView_9935409b52f4 := TRUE;
  p_AutoUpdateCategory_9935409b52f4 := TRUE;
  p_AutoUpdateDisplayName_9935409b52f4 := TRUE;
  p_AutoUpdateIncludeInUserSearchAPI_9935409b52f4 := TRUE;
  p_Encrypt_9935409b52f4 := FALSE;
  p_AllowDecryptInAPI_9935409b52f4 := FALSE;
  p_SendEncryptedValue_9935409b52f4 := FALSE;
  p_IsSoftPrimaryKey_9935409b52f4 := FALSE;
  p_IsSoftForeignKey_9935409b52f4 := FALSE;
  p_JSONType_9935409b52f4 := 'IAIPromptConfiguration';
  p_JSONTypeIsArray_9935409b52f4 := FALSE;
  p_JSONTypeDefinition_9935409b52f4 := '/**
 * The AI stack''s per-modality configuration bags — ONE source of truth for every layer.
 *
 * Two kinds of type live here, and the distinction is the whole point of the file:
 *
 * 1. **Shared modality sections** (`LLMConfigurationSettings`, `RealtimeConfigurationSettings`,
 *    `VisionConfigurationSettings`, `AudioConfigurationSettings`) — what "the LLM configuration"
 *    MEANS, defined once and reused by every layer that carries a configuration bag.
 * 2. **Per-table outer types** (`IAIModelConfiguration`, `IAIPromptConfiguration`,
 *    `IAIPromptModelConfiguration`) — one per `JSONType`, so each table names its own type even
 *    though they compose the same sections.
 *
 * ```
 * MJ: AI Model Types . ModelConfiguration     (type-wide default — e.g. every Realtime model)
 *   < MJ: AI Models . ModelConfiguration      (per-model)
 *     < MJ: AI Model Vendors . ModelConfiguration   (per model-on-this-provider — the winner)
 *
 * MJ: AI Prompts . PromptConfiguration        (per-prompt)
 *   < MJ: AI Prompt Models . PromptConfiguration  (per prompt-on-this-model — the winner)
 * ```
 *
 * The catalog cascade is resolved base-first with per-key deep merge by
 * `ResolveEffectiveModelConfiguration` in `@memberjunction/ai`; the prompt cascade is resolved by
 * the prompt runner, which layers the prompt bags ON TOP of the catalog result.
 *
 * **Why one file**: `EntityField.JSONTypeDefinition` stores this text VERBATIM, and CodeGen emits
 * it inline above each entity class with every top-level name prefixed (`MJAIModelEntity_…`). It
 * therefore has to be self-contained — a definition cannot `import` a sibling, and `@file:`
 * substitutes a whole file rather than splicing one into another. Keeping every AI configuration
 * type in ONE file is what makes a shared section possible at all; the cost is that each of the
 * five entities emits the full (prefixed) set, including outer types it does not use.
 *
 * **Lockstep contract**: this file is the JSONType SOURCE; its package-side mirror is
 * `packages/AI/Core/src/generic/modelConfiguration.ts` in `@memberjunction/ai`, which runtime code
 * compiles against. Keep the two in step when adding a section or property — the same pact
 * `IAgentSettings` follows with `@memberjunction/ai-core-plus`.
 *
 * **Boundary rule**: anything the engine filters, sorts, or joins on stays a COLUMN (`PowerRank`,
 * `IsActive`, `Priority`, `Status` — SQL cannot cheaply predicate into this bag); anything a driver
 * or runner consumes at call time belongs HERE. New capability knobs go in the bag — do not add a
 * capability column per knob. A knob graduates to a real column when it needs a foreign key or
 * becomes a first-class thing the platform reasons about.
 */

// =============================================================================
// Shared modality sections — defined once, composed by every outer type below
// =============================================================================

/**
 * Text-generation knobs, consumed by the LLM drivers and the prompt runner at call time.
 *
 * Every flag is TRI-STATE (`boolean | null | absent`) and the three differ: the cascade REPLACES on
 * any explicit value (including `null`) and only skips a layer that OMITS the property. So absent
 * means "inherit", while an explicit value at a higher layer overrides a lower one even when false.
 *
 * Properties are marked with the layers that HONOR them. A property set at a layer that does not
 * honor it is inert, not an error — that tolerance is deliberate, so a knob can move between layers
 * without a schema change.
 */
export interface LLMConfigurationSettings {
    /**
     * **Catalog layers only** (model type / model / model vendor). Whether this model — or this
     * vendor''s serving of it — supports native tool/function calling.
     *
     * CAPABILITY flag, and a hard gate: no policy or preference at any layer can force tools onto a
     * (model, vendor) whose resolved value is not true. Set `false` only for a model or serving path
     * verified NOT to support tools; leave absent when support is unknown, because absent is the
     * honest value and it inherits.
     */
    SupportsNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** Whether prompts run against this model default to native tool calling
     * when they express no preference of their own. POLICY flag — subordinate to
     * {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    DefaultToNativeToolCalling?: boolean | null;

    /**
     * **Prompt layers only** (prompt / prompt model). Whether THIS prompt asks for native tool
     * calling. PREFERENCE — it outranks the catalog''s `DefaultToNativeToolCalling`, and is still
     * subordinate to the capability gate. Absent means "no preference; fall through to the model''s
     * default".
     */
    UseNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** How control flow is expressed when a request resolves to native tool
     * calling. `''envelope''` (the default when absent) is the hybrid: Actions are tools, everything
     * else — completion, chat, delegation, payload changes — is the JSON envelope. `''implicit''` is the
     * implicit protocol: sub-agents, `payload_change_request` and `ask_user` are tools too, a tool call
     * continues the loop, and plain text with no call ends the turn as task completion. Consulted only
     * when the gate resolves native; subordinate to {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    NativeControlFlow?: ''envelope'' | ''implicit'' | null;

    /**
     * **Catalog layers only.** Whether action results are returned to the model as native tool-result
     * turns instead of a markdown "Action results" user message. Absent means `false`. Consulted
     * only when the gate resolves native.
     */
    NativeToolResults?: boolean | null;

    /**
     * **Catalog layers only.** Whether this model accepts a forced tool choice — a named tool or
     * `''required''`. Absent means it does. When `false`, the prompt runner sends `''auto''` in place of a
     * forced choice, and the agent''s prompt is what steers the model to the tool.
     */
    SupportsForcedToolChoice?: boolean | null;
}

/**
 * MJ-normalized turn-detection settings for realtime (speech-to-speech) models. Every field is
 * optional; absent fields contribute nothing. Provider profiles translate this vocabulary to their
 * native wire block, and an unsupported value is diagnostic-logged and falls back to the profile
 * default — a wrong inherited value degrades safely, it never rejects a session.
 */
export interface RealtimeTurnDetectionSettings {
    /**
     * - `''default''` — let the provider profile decide (today''s behavior).
     * - `''serverVad''` — classic silence-based server VAD.
     * - `''semanticVad''` — semantic end-of-utterance detection (OpenAI `semantic_vad`).
     * - `''native''` — this model''s smartest documented turn/duplex mode, whatever the profile maps it
     *   to; the forward slot for full-duplex reasoning voice models.
     */
    Mode?: ''default'' | ''serverVad'' | ''semanticVad'' | ''native'' | null;
    /** Semantic-VAD aggressiveness (OpenAI `eagerness`); ignored without a mapping. */
    Eagerness?: ''low'' | ''auto'' | ''high'' | null;
    /** Server-VAD activation threshold (0–1); ignored without a mapping. */
    Threshold?: number | null;
    /** Server-VAD trailing-silence duration in ms; ignored without a mapping. */
    SilenceDurationMs?: number | null;
}

/**
 * Reasoning-plane settings for realtime models — dual delegation configuration. Absent defaults to
 * `''local''`.
 */
export interface RealtimeReasoningSettings {
    /**
     * Which plane handles reasoning:
     * - `''local''` — application/agent loop (default).
     * - `''remote''` — delegated to remote model or hosted agent.
     */
    Plane?: ''local'' | ''remote'' | null;
    /** Remote reasoning target configuration. */
    Remote?: {
        Kind?: ''model'' | ''hostedAgent'' | null;
        Ref?: string | null;
        Effort?: ''none'' | ''minimal'' | ''low'' | ''medium'' | ''high'' | ''xhigh'' | null;
        MaxOutputTokens?: number | null;
    } | null;
}

/** Realtime (speech-to-speech) knobs. */
export interface RealtimeConfigurationSettings {
    /**
     * Catalog-level turn-detection default for this model. Folded into the realtime session Config
     * bag as the `turnDetection` key BELOW the agent/app config cascade
     * (`realtime.session.turnDetection`) and the runtime override — the catalog supplies the
     * default, agents/apps/callers refine it.
     */
    TurnDetection?: RealtimeTurnDetectionSettings | null;

    /**
     * Reasoning plane settings — dual delegation configuration. Absent defaults to `''local''`.
     */
    Reasoning?: RealtimeReasoningSettings | null;
}

/** Vision knobs. Reserved — no consumers yet. */
export interface VisionConfigurationSettings {
    [key: string]: unknown;
}

/** Audio (TTS/STT) knobs. Reserved — no consumers yet. */
export interface AudioConfigurationSettings {
    [key: string]: unknown;
}

// =============================================================================
// Per-table outer types — one per JSONType, composing the sections above
// =============================================================================

/**
 * The `ModelConfiguration` column on the three MODEL-CATALOG entities (`MJ: AI Model Types`,
 * `MJ: AI Models`, `MJ: AI Model Vendors`), which form an inherit-with-override cascade. Sections
 * are per-modality so one catalog row can configure everything its model does.
 */
export interface IAIModelConfiguration {
    /** Text-generation knobs. Honors the catalog-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime (speech-to-speech) knobs. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio (TTS/STT) knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompts` — per-prompt call-time knobs, layered ON TOP of the
 * resolved model-catalog configuration by the prompt runner.
 *
 * The same anti-widening argument that produced `ModelConfiguration` applies here with more force:
 * `AIPrompt` already carries fifty-odd columns. New per-prompt call-time knobs land here.
 */
export interface IAIPromptConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompt Models` — the most specific layer, overriding both
 * the prompt''s own bag and the model catalog for this one (prompt, model) pairing.
 */
export interface IAIPromptModelConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}
';
  p_UserSearchPredicateAPI_9935409b52f4 := 'Contains';
  p_AutoUpdateUserSearchPredicate_9935409b52f4 := TRUE;
  p_AutoUpdateFullTextSearch_9935409b52f4 := TRUE;
  p_AutoUpdateExtendedType_9935409b52f4 := TRUE;
  p_IsComputed_9935409b52f4 := FALSE;
  p_ID_9935409b52f4 := '1CE02273-9936-42D6-8577-9BED9BD99922';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityField'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityField"(p_data := jsonb_build_object(
    'DisplayName', p_DisplayName_9935409b52f4,
    'Description', p_Description_9935409b52f4,
    'AutoUpdateDescription', p_AutoUpdateDescription_9935409b52f4,
    'IsPrimaryKey', p_IsPrimaryKey_9935409b52f4,
    'IsUnique', p_IsUnique_9935409b52f4,
    'Category', p_Category_9935409b52f4,
    'ValueListType', p_ValueListType_9935409b52f4,
    'ExtendedType', p_ExtendedType_9935409b52f4,
    'CodeType', p_CodeType_9935409b52f4,
    'DefaultInView', p_DefaultInView_9935409b52f4,
    'ViewCellTemplate', p_ViewCellTemplate_9935409b52f4,
    'DefaultColumnWidth', p_DefaultColumnWidth_9935409b52f4,
    'AllowUpdateAPI', p_AllowUpdateAPI_9935409b52f4,
    'AllowUpdateInView', p_AllowUpdateInView_9935409b52f4,
    'IncludeInUserSearchAPI', p_IncludeInUserSearchAPI_9935409b52f4,
    'FullTextSearchEnabled', p_FullTextSearchEnabled_9935409b52f4,
    'UserSearchParamFormatAPI', p_UserSearchParamFormatAPI_9935409b52f4,
    'IncludeInGeneratedForm', p_IncludeInGeneratedForm_9935409b52f4,
    'GeneratedFormSection', p_GeneratedFormSection_9935409b52f4,
    'IsNameField', p_IsNameField_9935409b52f4,
    'RelatedEntityID', p_RelatedEntityID_9935409b52f4,
    'RelatedEntityFieldName', p_RelatedEntityFieldName_9935409b52f4,
    'IncludeRelatedEntityNameFieldInBaseView', p_IncludeRelatedEntityNameFieldInBaseView_9935409b52f4,
    'RelatedEntityNameFieldMap', p_RelatedEntityNameFieldMap_9935409b52f4,
    'RelatedEntityDisplayType', p_RelatedEntityDisplayType_9935409b52f4,
    'EntityIDFieldName', p_EntityIDFieldName_9935409b52f4,
    'ScopeDefault', p_ScopeDefault_9935409b52f4,
    'AutoUpdateRelatedEntityInfo', p_AutoUpdateRelatedEntityInfo_9935409b52f4,
    'ValuesToPackWithSchema', p_ValuesToPackWithSchema_9935409b52f4,
    'Status', p_Status_9935409b52f4,
    'AutoUpdateIsNameField', p_AutoUpdateIsNameField_9935409b52f4,
    'AutoUpdateDefaultInView', p_AutoUpdateDefaultInView_9935409b52f4,
    'AutoUpdateCategory', p_AutoUpdateCategory_9935409b52f4,
    'AutoUpdateDisplayName', p_AutoUpdateDisplayName_9935409b52f4,
    'AutoUpdateIncludeInUserSearchAPI', p_AutoUpdateIncludeInUserSearchAPI_9935409b52f4,
    'Encrypt', p_Encrypt_9935409b52f4,
    'EncryptionKeyID', p_EncryptionKeyID_9935409b52f4,
    'AllowDecryptInAPI', p_AllowDecryptInAPI_9935409b52f4,
    'SendEncryptedValue', p_SendEncryptedValue_9935409b52f4,
    'IsSoftPrimaryKey', p_IsSoftPrimaryKey_9935409b52f4,
    'IsSoftForeignKey', p_IsSoftForeignKey_9935409b52f4,
    'RelatedEntityJoinFields', p_RelatedEntityJoinFields_9935409b52f4,
    'JSONType', p_JSONType_9935409b52f4,
    'JSONTypeIsArray', p_JSONTypeIsArray_9935409b52f4,
    'JSONTypeDefinition', p_JSONTypeDefinition_9935409b52f4,
    'UserSearchPredicateAPI', p_UserSearchPredicateAPI_9935409b52f4,
    'AutoUpdateUserSearchPredicate', p_AutoUpdateUserSearchPredicate_9935409b52f4,
    'AutoUpdateFullTextSearch', p_AutoUpdateFullTextSearch_9935409b52f4,
    'AutoUpdateExtendedType', p_AutoUpdateExtendedType_9935409b52f4,
    'IsComputed', p_IsComputed_9935409b52f4
  ) ||
  jsonb_build_object(
    'EmbeddedRecord', p_EmbeddedRecord_9935409b52f4,
    'Configuration', p_Configuration_9935409b52f4,
    'ID', p_ID_9935409b52f4
  ));
  ELSE
    PERFORM __mj."spUpdateEntityField"(p_DisplayName := p_DisplayName_9935409b52f4, p_Description := p_Description_9935409b52f4, p_AutoUpdateDescription := p_AutoUpdateDescription_9935409b52f4, p_IsPrimaryKey := p_IsPrimaryKey_9935409b52f4, p_IsUnique := p_IsUnique_9935409b52f4, p_Category := p_Category_9935409b52f4, p_ValueListType := p_ValueListType_9935409b52f4, p_ExtendedType := p_ExtendedType_9935409b52f4, p_CodeType := p_CodeType_9935409b52f4, p_CodeType_Clear := TRUE, p_DefaultInView := p_DefaultInView_9935409b52f4, p_ViewCellTemplate := p_ViewCellTemplate_9935409b52f4, p_ViewCellTemplate_Clear := TRUE, p_DefaultColumnWidth := p_DefaultColumnWidth_9935409b52f4, p_AllowUpdateAPI := p_AllowUpdateAPI_9935409b52f4, p_AllowUpdateInView := p_AllowUpdateInView_9935409b52f4, p_IncludeInUserSearchAPI := p_IncludeInUserSearchAPI_9935409b52f4, p_FullTextSearchEnabled := p_FullTextSearchEnabled_9935409b52f4, p_UserSearchParamFormatAPI := p_UserSearchParamFormatAPI_9935409b52f4, p_UserSearchParamFormatAPI_Clear := TRUE, p_IncludeInGeneratedForm := p_IncludeInGeneratedForm_9935409b52f4, p_GeneratedFormSection := p_GeneratedFormSection_9935409b52f4, p_IsNameField := p_IsNameField_9935409b52f4, p_RelatedEntityID := p_RelatedEntityID_9935409b52f4, p_RelatedEntityID_Clear := TRUE, p_RelatedEntityFieldName := p_RelatedEntityFieldName_9935409b52f4, p_RelatedEntityFieldName_Clear := TRUE, p_IncludeRelatedEntityNameFieldInBaseView := p_IncludeRelatedEntityNameFieldInBaseView_9935409b52f4, p_RelatedEntityNameFieldMap := p_RelatedEntityNameFieldMap_9935409b52f4, p_RelatedEntityNameFieldMap_Clear := TRUE, p_RelatedEntityDisplayType := p_RelatedEntityDisplayType_9935409b52f4, p_EntityIDFieldName := p_EntityIDFieldName_9935409b52f4, p_EntityIDFieldName_Clear := TRUE, p_ScopeDefault := p_ScopeDefault_9935409b52f4, p_ScopeDefault_Clear := TRUE, p_AutoUpdateRelatedEntityInfo := p_AutoUpdateRelatedEntityInfo_9935409b52f4, p_ValuesToPackWithSchema := p_ValuesToPackWithSchema_9935409b52f4, p_Status := p_Status_9935409b52f4, p_AutoUpdateIsNameField := p_AutoUpdateIsNameField_9935409b52f4, p_AutoUpdateDefaultInView := p_AutoUpdateDefaultInView_9935409b52f4, p_AutoUpdateCategory := p_AutoUpdateCategory_9935409b52f4, p_AutoUpdateDisplayName := p_AutoUpdateDisplayName_9935409b52f4, p_AutoUpdateIncludeInUserSearchAPI := p_AutoUpdateIncludeInUserSearchAPI_9935409b52f4, p_Encrypt := p_Encrypt_9935409b52f4, p_EncryptionKeyID := p_EncryptionKeyID_9935409b52f4, p_EncryptionKeyID_Clear := TRUE, p_AllowDecryptInAPI := p_AllowDecryptInAPI_9935409b52f4, p_SendEncryptedValue := p_SendEncryptedValue_9935409b52f4, p_IsSoftPrimaryKey := p_IsSoftPrimaryKey_9935409b52f4, p_IsSoftForeignKey := p_IsSoftForeignKey_9935409b52f4, p_RelatedEntityJoinFields := p_RelatedEntityJoinFields_9935409b52f4, p_RelatedEntityJoinFields_Clear := TRUE, p_JSONType := p_JSONType_9935409b52f4, p_JSONTypeIsArray := p_JSONTypeIsArray_9935409b52f4, p_JSONTypeDefinition := p_JSONTypeDefinition_9935409b52f4, p_UserSearchPredicateAPI := p_UserSearchPredicateAPI_9935409b52f4, p_AutoUpdateUserSearchPredicate := p_AutoUpdateUserSearchPredicate_9935409b52f4, p_AutoUpdateFullTextSearch := p_AutoUpdateFullTextSearch_9935409b52f4, p_AutoUpdateExtendedType := p_AutoUpdateExtendedType_9935409b52f4, p_IsComputed := p_IsComputed_9935409b52f4, p_EmbeddedRecord := p_EmbeddedRecord_9935409b52f4, p_EmbeddedRecord_Clear := TRUE, p_Configuration := p_Configuration_9935409b52f4, p_Configuration_Clear := TRUE, p_ID := p_ID_9935409b52f4);
  END IF;
END $mj$;

-- Save MJ: Entity Fields (core SP call only)
DO $mj$
DECLARE
  p_DisplayName_3aedcab6369e VARCHAR(255);
  p_Description_3aedcab6369e TEXT;
  p_AutoUpdateDescription_3aedcab6369e BOOLEAN;
  p_IsPrimaryKey_3aedcab6369e BOOLEAN;
  p_IsUnique_3aedcab6369e BOOLEAN;
  p_Category_3aedcab6369e VARCHAR(255);
  p_ValueListType_3aedcab6369e VARCHAR(20);
  p_ExtendedType_3aedcab6369e VARCHAR(50);
  p_CodeType_3aedcab6369e VARCHAR(50);
  p_DefaultInView_3aedcab6369e BOOLEAN;
  p_ViewCellTemplate_3aedcab6369e TEXT;
  p_DefaultColumnWidth_3aedcab6369e INTEGER;
  p_AllowUpdateAPI_3aedcab6369e BOOLEAN;
  p_AllowUpdateInView_3aedcab6369e BOOLEAN;
  p_IncludeInUserSearchAPI_3aedcab6369e BOOLEAN;
  p_FullTextSearchEnabled_3aedcab6369e BOOLEAN;
  p_UserSearchParamFormatAPI_3aedcab6369e VARCHAR(500);
  p_IncludeInGeneratedForm_3aedcab6369e BOOLEAN;
  p_GeneratedFormSection_3aedcab6369e VARCHAR(10);
  p_IsNameField_3aedcab6369e BOOLEAN;
  p_RelatedEntityID_3aedcab6369e UUID;
  p_RelatedEntityFieldName_3aedcab6369e VARCHAR(255);
  p_IncludeRelatedEntityNameFieldInBaseView_3aedcab6369e BOOLEAN;
  p_RelatedEntityNameFieldMap_3aedcab6369e VARCHAR(255);
  p_RelatedEntityDisplayType_3aedcab6369e VARCHAR(20);
  p_EntityIDFieldName_3aedcab6369e VARCHAR(100);
  p_ScopeDefault_3aedcab6369e VARCHAR(100);
  p_AutoUpdateRelatedEntityInfo_3aedcab6369e BOOLEAN;
  p_ValuesToPackWithSchema_3aedcab6369e VARCHAR(10);
  p_Status_3aedcab6369e VARCHAR(25);
  p_AutoUpdateIsNameField_3aedcab6369e BOOLEAN;
  p_AutoUpdateDefaultInView_3aedcab6369e BOOLEAN;
  p_AutoUpdateCategory_3aedcab6369e BOOLEAN;
  p_AutoUpdateDisplayName_3aedcab6369e BOOLEAN;
  p_AutoUpdateIncludeInUserSearchAPI_3aedcab6369e BOOLEAN;
  p_Encrypt_3aedcab6369e BOOLEAN;
  p_EncryptionKeyID_3aedcab6369e UUID;
  p_AllowDecryptInAPI_3aedcab6369e BOOLEAN;
  p_SendEncryptedValue_3aedcab6369e BOOLEAN;
  p_IsSoftPrimaryKey_3aedcab6369e BOOLEAN;
  p_IsSoftForeignKey_3aedcab6369e BOOLEAN;
  p_RelatedEntityJoinFields_3aedcab6369e TEXT;
  p_JSONType_3aedcab6369e VARCHAR(255);
  p_JSONTypeIsArray_3aedcab6369e BOOLEAN;
  p_JSONTypeDefinition_3aedcab6369e TEXT;
  p_UserSearchPredicateAPI_3aedcab6369e VARCHAR(20);
  p_AutoUpdateUserSearchPredicate_3aedcab6369e BOOLEAN;
  p_AutoUpdateFullTextSearch_3aedcab6369e BOOLEAN;
  p_AutoUpdateExtendedType_3aedcab6369e BOOLEAN;
  p_IsComputed_3aedcab6369e BOOLEAN;
  p_EmbeddedRecord_3aedcab6369e TEXT;
  p_Configuration_3aedcab6369e TEXT;
  p_ID_3aedcab6369e UUID;
BEGIN
  p_DisplayName_3aedcab6369e := 'Prompt Configuration';
  p_Description_3aedcab6369e := 'Most-specific layer of the prompt configuration bag (JSON, IAIPromptModelConfiguration shape) — configuration for THIS prompt on THIS model. Deep-merges per key over the AIPrompt layer, which in turn sits above the model-catalog ModelConfiguration cascade. NULL = inherit the merged configuration unchanged.';
  p_AutoUpdateDescription_3aedcab6369e := TRUE;
  p_IsPrimaryKey_3aedcab6369e := FALSE;
  p_IsUnique_3aedcab6369e := FALSE;
  p_Category_3aedcab6369e := 'Vendor & Configuration';
  p_ValueListType_3aedcab6369e := 'None';
  p_ExtendedType_3aedcab6369e := 'JSON';
  p_DefaultInView_3aedcab6369e := FALSE;
  p_DefaultColumnWidth_3aedcab6369e := 150;
  p_AllowUpdateAPI_3aedcab6369e := TRUE;
  p_AllowUpdateInView_3aedcab6369e := TRUE;
  p_IncludeInUserSearchAPI_3aedcab6369e := FALSE;
  p_FullTextSearchEnabled_3aedcab6369e := FALSE;
  p_IncludeInGeneratedForm_3aedcab6369e := TRUE;
  p_GeneratedFormSection_3aedcab6369e := 'Category';
  p_IsNameField_3aedcab6369e := FALSE;
  p_IncludeRelatedEntityNameFieldInBaseView_3aedcab6369e := FALSE;
  p_RelatedEntityDisplayType_3aedcab6369e := 'Search';
  p_AutoUpdateRelatedEntityInfo_3aedcab6369e := TRUE;
  p_ValuesToPackWithSchema_3aedcab6369e := 'Auto';
  p_Status_3aedcab6369e := 'Active';
  p_AutoUpdateIsNameField_3aedcab6369e := TRUE;
  p_AutoUpdateDefaultInView_3aedcab6369e := TRUE;
  p_AutoUpdateCategory_3aedcab6369e := TRUE;
  p_AutoUpdateDisplayName_3aedcab6369e := TRUE;
  p_AutoUpdateIncludeInUserSearchAPI_3aedcab6369e := TRUE;
  p_Encrypt_3aedcab6369e := FALSE;
  p_AllowDecryptInAPI_3aedcab6369e := FALSE;
  p_SendEncryptedValue_3aedcab6369e := FALSE;
  p_IsSoftPrimaryKey_3aedcab6369e := FALSE;
  p_IsSoftForeignKey_3aedcab6369e := FALSE;
  p_JSONType_3aedcab6369e := 'IAIPromptModelConfiguration';
  p_JSONTypeIsArray_3aedcab6369e := FALSE;
  p_JSONTypeDefinition_3aedcab6369e := '/**
 * The AI stack''s per-modality configuration bags — ONE source of truth for every layer.
 *
 * Two kinds of type live here, and the distinction is the whole point of the file:
 *
 * 1. **Shared modality sections** (`LLMConfigurationSettings`, `RealtimeConfigurationSettings`,
 *    `VisionConfigurationSettings`, `AudioConfigurationSettings`) — what "the LLM configuration"
 *    MEANS, defined once and reused by every layer that carries a configuration bag.
 * 2. **Per-table outer types** (`IAIModelConfiguration`, `IAIPromptConfiguration`,
 *    `IAIPromptModelConfiguration`) — one per `JSONType`, so each table names its own type even
 *    though they compose the same sections.
 *
 * ```
 * MJ: AI Model Types . ModelConfiguration     (type-wide default — e.g. every Realtime model)
 *   < MJ: AI Models . ModelConfiguration      (per-model)
 *     < MJ: AI Model Vendors . ModelConfiguration   (per model-on-this-provider — the winner)
 *
 * MJ: AI Prompts . PromptConfiguration        (per-prompt)
 *   < MJ: AI Prompt Models . PromptConfiguration  (per prompt-on-this-model — the winner)
 * ```
 *
 * The catalog cascade is resolved base-first with per-key deep merge by
 * `ResolveEffectiveModelConfiguration` in `@memberjunction/ai`; the prompt cascade is resolved by
 * the prompt runner, which layers the prompt bags ON TOP of the catalog result.
 *
 * **Why one file**: `EntityField.JSONTypeDefinition` stores this text VERBATIM, and CodeGen emits
 * it inline above each entity class with every top-level name prefixed (`MJAIModelEntity_…`). It
 * therefore has to be self-contained — a definition cannot `import` a sibling, and `@file:`
 * substitutes a whole file rather than splicing one into another. Keeping every AI configuration
 * type in ONE file is what makes a shared section possible at all; the cost is that each of the
 * five entities emits the full (prefixed) set, including outer types it does not use.
 *
 * **Lockstep contract**: this file is the JSONType SOURCE; its package-side mirror is
 * `packages/AI/Core/src/generic/modelConfiguration.ts` in `@memberjunction/ai`, which runtime code
 * compiles against. Keep the two in step when adding a section or property — the same pact
 * `IAgentSettings` follows with `@memberjunction/ai-core-plus`.
 *
 * **Boundary rule**: anything the engine filters, sorts, or joins on stays a COLUMN (`PowerRank`,
 * `IsActive`, `Priority`, `Status` — SQL cannot cheaply predicate into this bag); anything a driver
 * or runner consumes at call time belongs HERE. New capability knobs go in the bag — do not add a
 * capability column per knob. A knob graduates to a real column when it needs a foreign key or
 * becomes a first-class thing the platform reasons about.
 */

// =============================================================================
// Shared modality sections — defined once, composed by every outer type below
// =============================================================================

/**
 * Text-generation knobs, consumed by the LLM drivers and the prompt runner at call time.
 *
 * Every flag is TRI-STATE (`boolean | null | absent`) and the three differ: the cascade REPLACES on
 * any explicit value (including `null`) and only skips a layer that OMITS the property. So absent
 * means "inherit", while an explicit value at a higher layer overrides a lower one even when false.
 *
 * Properties are marked with the layers that HONOR them. A property set at a layer that does not
 * honor it is inert, not an error — that tolerance is deliberate, so a knob can move between layers
 * without a schema change.
 */
export interface LLMConfigurationSettings {
    /**
     * **Catalog layers only** (model type / model / model vendor). Whether this model — or this
     * vendor''s serving of it — supports native tool/function calling.
     *
     * CAPABILITY flag, and a hard gate: no policy or preference at any layer can force tools onto a
     * (model, vendor) whose resolved value is not true. Set `false` only for a model or serving path
     * verified NOT to support tools; leave absent when support is unknown, because absent is the
     * honest value and it inherits.
     */
    SupportsNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** Whether prompts run against this model default to native tool calling
     * when they express no preference of their own. POLICY flag — subordinate to
     * {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    DefaultToNativeToolCalling?: boolean | null;

    /**
     * **Prompt layers only** (prompt / prompt model). Whether THIS prompt asks for native tool
     * calling. PREFERENCE — it outranks the catalog''s `DefaultToNativeToolCalling`, and is still
     * subordinate to the capability gate. Absent means "no preference; fall through to the model''s
     * default".
     */
    UseNativeToolCalling?: boolean | null;

    /**
     * **Catalog layers only.** How control flow is expressed when a request resolves to native tool
     * calling. `''envelope''` (the default when absent) is the hybrid: Actions are tools, everything
     * else — completion, chat, delegation, payload changes — is the JSON envelope. `''implicit''` is the
     * implicit protocol: sub-agents, `payload_change_request` and `ask_user` are tools too, a tool call
     * continues the loop, and plain text with no call ends the turn as task completion. Consulted only
     * when the gate resolves native; subordinate to {@link LLMConfigurationSettings.SupportsNativeToolCalling}.
     */
    NativeControlFlow?: ''envelope'' | ''implicit'' | null;

    /**
     * **Catalog layers only.** Whether action results are returned to the model as native tool-result
     * turns instead of a markdown "Action results" user message. Absent means `false`. Consulted
     * only when the gate resolves native.
     */
    NativeToolResults?: boolean | null;

    /**
     * **Catalog layers only.** Whether this model accepts a forced tool choice — a named tool or
     * `''required''`. Absent means it does. When `false`, the prompt runner sends `''auto''` in place of a
     * forced choice, and the agent''s prompt is what steers the model to the tool.
     */
    SupportsForcedToolChoice?: boolean | null;
}

/**
 * MJ-normalized turn-detection settings for realtime (speech-to-speech) models. Every field is
 * optional; absent fields contribute nothing. Provider profiles translate this vocabulary to their
 * native wire block, and an unsupported value is diagnostic-logged and falls back to the profile
 * default — a wrong inherited value degrades safely, it never rejects a session.
 */
export interface RealtimeTurnDetectionSettings {
    /**
     * - `''default''` — let the provider profile decide (today''s behavior).
     * - `''serverVad''` — classic silence-based server VAD.
     * - `''semanticVad''` — semantic end-of-utterance detection (OpenAI `semantic_vad`).
     * - `''native''` — this model''s smartest documented turn/duplex mode, whatever the profile maps it
     *   to; the forward slot for full-duplex reasoning voice models.
     */
    Mode?: ''default'' | ''serverVad'' | ''semanticVad'' | ''native'' | null;
    /** Semantic-VAD aggressiveness (OpenAI `eagerness`); ignored without a mapping. */
    Eagerness?: ''low'' | ''auto'' | ''high'' | null;
    /** Server-VAD activation threshold (0–1); ignored without a mapping. */
    Threshold?: number | null;
    /** Server-VAD trailing-silence duration in ms; ignored without a mapping. */
    SilenceDurationMs?: number | null;
}

/**
 * Reasoning-plane settings for realtime models — dual delegation configuration. Absent defaults to
 * `''local''`.
 */
export interface RealtimeReasoningSettings {
    /**
     * Which plane handles reasoning:
     * - `''local''` — application/agent loop (default).
     * - `''remote''` — delegated to remote model or hosted agent.
     */
    Plane?: ''local'' | ''remote'' | null;
    /** Remote reasoning target configuration. */
    Remote?: {
        Kind?: ''model'' | ''hostedAgent'' | null;
        Ref?: string | null;
        Effort?: ''none'' | ''minimal'' | ''low'' | ''medium'' | ''high'' | ''xhigh'' | null;
        MaxOutputTokens?: number | null;
    } | null;
}

/** Realtime (speech-to-speech) knobs. */
export interface RealtimeConfigurationSettings {
    /**
     * Catalog-level turn-detection default for this model. Folded into the realtime session Config
     * bag as the `turnDetection` key BELOW the agent/app config cascade
     * (`realtime.session.turnDetection`) and the runtime override — the catalog supplies the
     * default, agents/apps/callers refine it.
     */
    TurnDetection?: RealtimeTurnDetectionSettings | null;

    /**
     * Reasoning plane settings — dual delegation configuration. Absent defaults to `''local''`.
     */
    Reasoning?: RealtimeReasoningSettings | null;
}

/** Vision knobs. Reserved — no consumers yet. */
export interface VisionConfigurationSettings {
    [key: string]: unknown;
}

/** Audio (TTS/STT) knobs. Reserved — no consumers yet. */
export interface AudioConfigurationSettings {
    [key: string]: unknown;
}

// =============================================================================
// Per-table outer types — one per JSONType, composing the sections above
// =============================================================================

/**
 * The `ModelConfiguration` column on the three MODEL-CATALOG entities (`MJ: AI Model Types`,
 * `MJ: AI Models`, `MJ: AI Model Vendors`), which form an inherit-with-override cascade. Sections
 * are per-modality so one catalog row can configure everything its model does.
 */
export interface IAIModelConfiguration {
    /** Text-generation knobs. Honors the catalog-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime (speech-to-speech) knobs. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio (TTS/STT) knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompts` — per-prompt call-time knobs, layered ON TOP of the
 * resolved model-catalog configuration by the prompt runner.
 *
 * The same anti-widening argument that produced `ModelConfiguration` applies here with more force:
 * `AIPrompt` already carries fifty-odd columns. New per-prompt call-time knobs land here.
 */
export interface IAIPromptConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}

/**
 * The `PromptConfiguration` column on `MJ: AI Prompt Models` — the most specific layer, overriding both
 * the prompt''s own bag and the model catalog for this one (prompt, model) pairing.
 */
export interface IAIPromptModelConfiguration {
    /** Text-generation knobs. Honors the prompt-layer properties. */
    LLM?: LLMConfigurationSettings | null;
    /** Realtime knobs. Reserved at this layer. */
    Realtime?: RealtimeConfigurationSettings | null;
    /** Vision knobs. Reserved. */
    Vision?: VisionConfigurationSettings | null;
    /** Audio knobs. Reserved. */
    Audio?: AudioConfigurationSettings | null;
}
';
  p_UserSearchPredicateAPI_3aedcab6369e := 'Contains';
  p_AutoUpdateUserSearchPredicate_3aedcab6369e := TRUE;
  p_AutoUpdateFullTextSearch_3aedcab6369e := TRUE;
  p_AutoUpdateExtendedType_3aedcab6369e := TRUE;
  p_IsComputed_3aedcab6369e := FALSE;
  p_ID_3aedcab6369e := '89540107-976D-4038-A90E-E7B042B88F49';
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj' AND p.proname = 'spUpdateEntityField'
       AND p.pronargs = 1 AND p.proargtypes[0] = 'jsonb'::regtype
  ) THEN
    PERFORM __mj."spUpdateEntityField"(p_data := jsonb_build_object(
    'DisplayName', p_DisplayName_3aedcab6369e,
    'Description', p_Description_3aedcab6369e,
    'AutoUpdateDescription', p_AutoUpdateDescription_3aedcab6369e,
    'IsPrimaryKey', p_IsPrimaryKey_3aedcab6369e,
    'IsUnique', p_IsUnique_3aedcab6369e,
    'Category', p_Category_3aedcab6369e,
    'ValueListType', p_ValueListType_3aedcab6369e,
    'ExtendedType', p_ExtendedType_3aedcab6369e,
    'CodeType', p_CodeType_3aedcab6369e,
    'DefaultInView', p_DefaultInView_3aedcab6369e,
    'ViewCellTemplate', p_ViewCellTemplate_3aedcab6369e,
    'DefaultColumnWidth', p_DefaultColumnWidth_3aedcab6369e,
    'AllowUpdateAPI', p_AllowUpdateAPI_3aedcab6369e,
    'AllowUpdateInView', p_AllowUpdateInView_3aedcab6369e,
    'IncludeInUserSearchAPI', p_IncludeInUserSearchAPI_3aedcab6369e,
    'FullTextSearchEnabled', p_FullTextSearchEnabled_3aedcab6369e,
    'UserSearchParamFormatAPI', p_UserSearchParamFormatAPI_3aedcab6369e,
    'IncludeInGeneratedForm', p_IncludeInGeneratedForm_3aedcab6369e,
    'GeneratedFormSection', p_GeneratedFormSection_3aedcab6369e,
    'IsNameField', p_IsNameField_3aedcab6369e,
    'RelatedEntityID', p_RelatedEntityID_3aedcab6369e,
    'RelatedEntityFieldName', p_RelatedEntityFieldName_3aedcab6369e,
    'IncludeRelatedEntityNameFieldInBaseView', p_IncludeRelatedEntityNameFieldInBaseView_3aedcab6369e,
    'RelatedEntityNameFieldMap', p_RelatedEntityNameFieldMap_3aedcab6369e,
    'RelatedEntityDisplayType', p_RelatedEntityDisplayType_3aedcab6369e,
    'EntityIDFieldName', p_EntityIDFieldName_3aedcab6369e,
    'ScopeDefault', p_ScopeDefault_3aedcab6369e,
    'AutoUpdateRelatedEntityInfo', p_AutoUpdateRelatedEntityInfo_3aedcab6369e,
    'ValuesToPackWithSchema', p_ValuesToPackWithSchema_3aedcab6369e,
    'Status', p_Status_3aedcab6369e,
    'AutoUpdateIsNameField', p_AutoUpdateIsNameField_3aedcab6369e,
    'AutoUpdateDefaultInView', p_AutoUpdateDefaultInView_3aedcab6369e,
    'AutoUpdateCategory', p_AutoUpdateCategory_3aedcab6369e,
    'AutoUpdateDisplayName', p_AutoUpdateDisplayName_3aedcab6369e,
    'AutoUpdateIncludeInUserSearchAPI', p_AutoUpdateIncludeInUserSearchAPI_3aedcab6369e,
    'Encrypt', p_Encrypt_3aedcab6369e,
    'EncryptionKeyID', p_EncryptionKeyID_3aedcab6369e,
    'AllowDecryptInAPI', p_AllowDecryptInAPI_3aedcab6369e,
    'SendEncryptedValue', p_SendEncryptedValue_3aedcab6369e,
    'IsSoftPrimaryKey', p_IsSoftPrimaryKey_3aedcab6369e,
    'IsSoftForeignKey', p_IsSoftForeignKey_3aedcab6369e,
    'RelatedEntityJoinFields', p_RelatedEntityJoinFields_3aedcab6369e,
    'JSONType', p_JSONType_3aedcab6369e,
    'JSONTypeIsArray', p_JSONTypeIsArray_3aedcab6369e,
    'JSONTypeDefinition', p_JSONTypeDefinition_3aedcab6369e,
    'UserSearchPredicateAPI', p_UserSearchPredicateAPI_3aedcab6369e,
    'AutoUpdateUserSearchPredicate', p_AutoUpdateUserSearchPredicate_3aedcab6369e,
    'AutoUpdateFullTextSearch', p_AutoUpdateFullTextSearch_3aedcab6369e,
    'AutoUpdateExtendedType', p_AutoUpdateExtendedType_3aedcab6369e,
    'IsComputed', p_IsComputed_3aedcab6369e
  ) ||
  jsonb_build_object(
    'EmbeddedRecord', p_EmbeddedRecord_3aedcab6369e,
    'Configuration', p_Configuration_3aedcab6369e,
    'ID', p_ID_3aedcab6369e
  ));
  ELSE
    PERFORM __mj."spUpdateEntityField"(p_DisplayName := p_DisplayName_3aedcab6369e, p_Description := p_Description_3aedcab6369e, p_AutoUpdateDescription := p_AutoUpdateDescription_3aedcab6369e, p_IsPrimaryKey := p_IsPrimaryKey_3aedcab6369e, p_IsUnique := p_IsUnique_3aedcab6369e, p_Category := p_Category_3aedcab6369e, p_ValueListType := p_ValueListType_3aedcab6369e, p_ExtendedType := p_ExtendedType_3aedcab6369e, p_CodeType := p_CodeType_3aedcab6369e, p_CodeType_Clear := TRUE, p_DefaultInView := p_DefaultInView_3aedcab6369e, p_ViewCellTemplate := p_ViewCellTemplate_3aedcab6369e, p_ViewCellTemplate_Clear := TRUE, p_DefaultColumnWidth := p_DefaultColumnWidth_3aedcab6369e, p_AllowUpdateAPI := p_AllowUpdateAPI_3aedcab6369e, p_AllowUpdateInView := p_AllowUpdateInView_3aedcab6369e, p_IncludeInUserSearchAPI := p_IncludeInUserSearchAPI_3aedcab6369e, p_FullTextSearchEnabled := p_FullTextSearchEnabled_3aedcab6369e, p_UserSearchParamFormatAPI := p_UserSearchParamFormatAPI_3aedcab6369e, p_UserSearchParamFormatAPI_Clear := TRUE, p_IncludeInGeneratedForm := p_IncludeInGeneratedForm_3aedcab6369e, p_GeneratedFormSection := p_GeneratedFormSection_3aedcab6369e, p_IsNameField := p_IsNameField_3aedcab6369e, p_RelatedEntityID := p_RelatedEntityID_3aedcab6369e, p_RelatedEntityID_Clear := TRUE, p_RelatedEntityFieldName := p_RelatedEntityFieldName_3aedcab6369e, p_RelatedEntityFieldName_Clear := TRUE, p_IncludeRelatedEntityNameFieldInBaseView := p_IncludeRelatedEntityNameFieldInBaseView_3aedcab6369e, p_RelatedEntityNameFieldMap := p_RelatedEntityNameFieldMap_3aedcab6369e, p_RelatedEntityNameFieldMap_Clear := TRUE, p_RelatedEntityDisplayType := p_RelatedEntityDisplayType_3aedcab6369e, p_EntityIDFieldName := p_EntityIDFieldName_3aedcab6369e, p_EntityIDFieldName_Clear := TRUE, p_ScopeDefault := p_ScopeDefault_3aedcab6369e, p_ScopeDefault_Clear := TRUE, p_AutoUpdateRelatedEntityInfo := p_AutoUpdateRelatedEntityInfo_3aedcab6369e, p_ValuesToPackWithSchema := p_ValuesToPackWithSchema_3aedcab6369e, p_Status := p_Status_3aedcab6369e, p_AutoUpdateIsNameField := p_AutoUpdateIsNameField_3aedcab6369e, p_AutoUpdateDefaultInView := p_AutoUpdateDefaultInView_3aedcab6369e, p_AutoUpdateCategory := p_AutoUpdateCategory_3aedcab6369e, p_AutoUpdateDisplayName := p_AutoUpdateDisplayName_3aedcab6369e, p_AutoUpdateIncludeInUserSearchAPI := p_AutoUpdateIncludeInUserSearchAPI_3aedcab6369e, p_Encrypt := p_Encrypt_3aedcab6369e, p_EncryptionKeyID := p_EncryptionKeyID_3aedcab6369e, p_EncryptionKeyID_Clear := TRUE, p_AllowDecryptInAPI := p_AllowDecryptInAPI_3aedcab6369e, p_SendEncryptedValue := p_SendEncryptedValue_3aedcab6369e, p_IsSoftPrimaryKey := p_IsSoftPrimaryKey_3aedcab6369e, p_IsSoftForeignKey := p_IsSoftForeignKey_3aedcab6369e, p_RelatedEntityJoinFields := p_RelatedEntityJoinFields_3aedcab6369e, p_RelatedEntityJoinFields_Clear := TRUE, p_JSONType := p_JSONType_3aedcab6369e, p_JSONTypeIsArray := p_JSONTypeIsArray_3aedcab6369e, p_JSONTypeDefinition := p_JSONTypeDefinition_3aedcab6369e, p_UserSearchPredicateAPI := p_UserSearchPredicateAPI_3aedcab6369e, p_AutoUpdateUserSearchPredicate := p_AutoUpdateUserSearchPredicate_3aedcab6369e, p_AutoUpdateFullTextSearch := p_AutoUpdateFullTextSearch_3aedcab6369e, p_AutoUpdateExtendedType := p_AutoUpdateExtendedType_3aedcab6369e, p_IsComputed := p_IsComputed_3aedcab6369e, p_EmbeddedRecord := p_EmbeddedRecord_3aedcab6369e, p_EmbeddedRecord_Clear := TRUE, p_Configuration := p_Configuration_3aedcab6369e, p_Configuration_Clear := TRUE, p_ID := p_ID_3aedcab6369e);
  END IF;
END $mj$;


-- ===================== Other =====================

-- End of SQL Logging Session
-- Session ID: ea6f6a2b-8569-4226-9451-133ea8dbec4b
-- Completed: 2026-10-06T16:16:31.812Z
-- Duration: 12735ms
-- Total Statements: 33
