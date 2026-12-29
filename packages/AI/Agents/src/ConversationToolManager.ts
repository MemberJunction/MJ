/**
 * @fileoverview Conversation-history retrieval tools (RLM-style addressable paging).
 *
 * The cross-turn summary (see ConversationCompactionManager) is deliberately lossy — a
 * compact handle over history that has left the context window. These tools are the
 * other half of the design (plans/agent-conversation-compaction.md §5): the full
 * history stays in an addressable external store (ConversationDetail rows keyed by the
 * persisted per-conversation `Sequence`), and the agent pages exact slices back in on
 * demand instead of trusting the summary. Zero turn cost — calls ride the
 * `conversationToolCalls` inline response field, mirroring `artifactToolCalls`.
 *
 * All reads are loaded fresh per agent run via `ConversationEngine.LoadWindowRowsFresh`
 * (respecting `contextUser` RLS and the run's `provider`) and memoized on the per-run
 * `ConversationToolManager` instance until `Clear()` runs at run teardown — never populating
 * `ConversationEngine`'s process-global UI detail cache on the server.
 *
 * @module @memberjunction/ai-agents
 */

import { CODE_FALLBACK_LIMITS, IMetadataProvider, LimitsConfigResolver, UserInfo } from '@memberjunction/core';
import { ConversationBranchRow, ConversationEngine, ConversationWindowSourceRow } from '@memberjunction/core-entities';
import { FormatSequencedHistoryLine } from './conversation-history-format';
import {
    CONVERSATION_TOOL_DOCS_TEMPLATE_NAME,
    RenderAgentDocTemplate,
} from './helpers/agent-doc-templates';

/**
 * The conversation-tool name vocabulary — single source of truth. The LLM is taught these
 * exact strings (GetToolDocumentation + the loop-agent system template's response-type
 * union), the dispatch switch matches them, and framework guidance messages enumerate them.
 * Add/rename tools HERE; everything else derives from this array.
 */
export const ConversationToolNames = ['getMessageBySequence', 'getMessagesByRange', 'searchConversation', 'summarizeRange'] as const;

/** Tool names available on `conversationToolCalls` (derived from {@link ConversationToolNames}). */
export type ConversationToolName = typeof ConversationToolNames[number];

/**
 * The seam through which `summarizeRange` runs its recursive LLM sub-call. Implemented by
 * BaseAgent (which owns prompt execution and run-step observability) so this manager stays
 * free of prompt-runner dependencies and trivially testable.
 */
export interface ConversationToolSummaryHost {
    /**
     * Runs the range-summary prompt over the rendered slice.
     * @param rangeText - The `[seq N] Role: text` rendering of the requested range
     * @param lens - The task-specific focus the summary must serve
     * @returns The summary text plus the AIPromptRun ID of the sub-call (for lineage)
     */
    RunSummaryPrompt(rangeText: string, lens: string): Promise<{ text: string; promptRunId?: string }>;
}

/**
 * One conversation-tool invocation from the LLM. A single input shape with per-tool
 * validation (mirrors the artifact tools' generic `input` while staying typed).
 */
export interface ConversationToolCall {
    tool: ConversationToolName;
    input: {
        /** getMessageBySequence: the exact Sequence to fetch */
        sequence?: number;
        /** getMessagesByRange / searchConversation: inclusive range start */
        startSequence?: number;
        /** getMessagesByRange / searchConversation: inclusive range end */
        endSequence?: number;
        /** searchConversation: keyword (default) or regex pattern */
        query?: string;
        /** searchConversation: treat `query` as a regular expression */
        isRegex?: boolean;
        /** searchConversation: restrict to a role ('User' | 'AI') */
        role?: string;
        /** searchConversation: result cap (default 20, max 50) */
        maxResults?: number;
        /** summarizeRange: the task-specific focus the summary must serve */
        lens?: string;
    };
}

/** A message as returned by the paging tools. */
export interface ConversationToolMessage {
    sequence: number;
    role: string;
    /** Responding agent's name when the row was produced by an agent */
    agent: string | null;
    message: string;
}

/** One search hit: enough to decide whether to page the full message in. */
export interface ConversationSearchHit {
    sequence: number;
    role: string;
    agent: string | null;
    snippet: string;
    matchType: 'keyword' | 'regex';
}

/** Execution record for one tool call (step OutputData + next-turn result message). */
export interface ConversationToolExecutionResult {
    tool: ConversationToolName;
    input: ConversationToolCall['input'];
    result: {
        success: boolean;
        data?: unknown;
        errorMessage?: string;
    };
    durationMs: number;
    /** summarizeRange only: the AIPromptRun of the recursive sub-call (step TargetLogID lineage) */
    promptRunId?: string;
}

/** Hard cap on messages returned by getMessagesByRange. */
const MAX_RANGE_MESSAGES = 50;
/** Hard cap on the span a single summarizeRange sub-call may cover. */
const MAX_SUMMARIZE_RANGE_MESSAGES = 500;
/** Character budget for the rendered slice fed to the summarizeRange sub-call. */
const MAX_SUMMARIZE_INPUT_CHARS = 100_000;
/** Total character budget for a range result — beyond it, messages are dropped with a note. */
const MAX_RANGE_TOTAL_CHARS = 32_000;
/** searchConversation result caps: default page size and per-call ceiling so one search response fits comfortably in context. */
const DEFAULT_SEARCH_RESULTS = 20;
const MAX_SEARCH_RESULTS = 50; // Per-call search hit ceiling; model pages narrower sequence slices for additional hits
/** Snippet length around a search match. */
const SNIPPET_CHARS = 300;
/**
 * Max characters for a searchConversation regex pattern. The pattern is model-authored
 * (and thus prompt-injection-steerable) — a length cap is the first line of ReDoS
 * surface control before it ever reaches `new RegExp`.
 */
const MAX_SEARCH_PATTERN_CHARS = 256;
/**
 * Per-message haystack cap for REGEX matching: patterns run against at most this many
 * characters of a message body (keyword search stays uncapped — indexOf is linear-safe).
 * Bounds the per-call work a pathological pattern can do against one huge message.
 */
const MAX_SEARCH_HAYSTACK_CHARS = 20_000;
/**
 * Total wall-clock budget for one search scan. Checked between messages — it cannot
 * interrupt a single pathological `match()` call (that would need RE2 or a worker
 * thread, both disproportionate here); together with the pattern/haystack caps it
 * bounds the blast radius to "one slow call, contained per-call".
 */
const MAX_SEARCH_SCAN_MS = 2_000;

/**
 * Max conversationToolCalls executed per LLM response. Each call is a run step (and
 * summarizeRange is a full LLM sub-call) — an unbounded Promise.all would let a single
 * response fan out arbitrary work/cost. Excess calls are reported back to the model as
 * skipped so it can re-request them next turn. Consumed by BaseAgent's executor.
 */
export const MAX_CONVERSATION_TOOL_CALLS_PER_TURN = CODE_FALLBACK_LIMITS.ResourceGuards.MaxConversationToolCallsPerTurn;

/** Resolves the effective per-turn conversation tool call cap from `LimitsConfigResolver.Instance`. */
export function GetMaxConversationToolCallsPerTurn(): number {
    return LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxConversationToolCallsPerTurn;
}

/**
 * Per-run manager for conversation-history retrieval tools. Initialized with the run's
 * conversationId (the availability gate — no conversation, no tools) and caching loaded
 * rows only on this manager instance for the lifetime of the single agent run.
 */
export class ConversationToolManager {
    private conversationId: string | null = null;
    private contextUser: UserInfo | null = null;
    private provider: IMetadataProvider | undefined = undefined;
    private summaryHost: ConversationToolSummaryHost | null = null;
    /** The run's history floor: rows written before it are never paged in. Null reads everything. */
    private historyFrom: Date | null = null;
    /** The run's branch; null is the trunk. */
    private branchId: string | null = null;
    /** The conversation's branch rows, loaded once per run by BaseAgent. */
    private branches: ConversationBranchRow[] = [];
    /** Per-run memoized ordered conversation rows; released on `Clear()` / next `Initialize()`. */
    private runDetailsCache: ConversationWindowSourceRow[] | null = null;

    /**
     * Arms the manager for a run. Pass null conversationId to disable (programmatic runs).
     *
     * @param historyFrom The run's history floor (`ExecuteAgentParams.ConversationHistoryFrom`).
     *   When set, every tool sees only the rows written at or after it — the same window the
     *   run's messages were loaded from — so a tool can't page back past it.
     * @param branchId The run's branch (`ExecuteAgentParams.ConversationBranchID`); null is the trunk.
     *   Every tool sees only the rows on that branch's path.
     * @param branches The conversation's branch rows, used to resolve the branch path.
     * @param provider Optional per-request metadata provider used for fresh RLS-scoped reads.
     */
    public Initialize(
        conversationId: string | null,
        contextUser: UserInfo,
        historyFrom: Date | null = null,
        branchId: string | null = null,
        branches: ConversationBranchRow[] = [],
        provider?: IMetadataProvider
    ): void {
        this.conversationId = conversationId;
        this.contextUser = contextUser;
        this.provider = provider;
        this.historyFrom = historyFrom;
        this.branchId = branchId;
        this.branches = branches;
        this.runDetailsCache = null;
    }

    /** Wires the recursive-sub-call seam (BaseAgent owns prompt execution). */
    public SetSummaryHost(host: ConversationToolSummaryHost | null): void {
        this.summaryHost = host;
    }

    /** Disarms the manager and releases any per-run cached conversation rows. */
    public Clear(): void {
        this.conversationId = null;
        this.contextUser = null;
        this.provider = undefined;
        this.summaryHost = null;
        this.historyFrom = null;
        this.branchId = null;
        this.branches = [];
        this.runDetailsCache = null;
    }

    /** True when the run has a conversation to page against. */
    public get IsAvailable(): boolean {
        return !!this.conversationId && !!this.contextUser;
    }

    /** Executes one tool call with timing + full error containment. */
    public async ExecuteSingleToolCall(call: ConversationToolCall): Promise<ConversationToolExecutionResult> {
        const start = Date.now();
        try {
            const { data, promptRunId } = await this.dispatch(call);
            return { tool: call.tool, input: call.input, result: { success: true, data }, durationMs: Date.now() - start, promptRunId };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            return { tool: call.tool, input: call.input, result: { success: false, errorMessage }, durationMs: Date.now() - start };
        }
    }

    /**
     * Markdown tool documentation injected into the system prompt (the
     * `{{ _CONVERSATION_TOOLS }}` template block), rendered only when the run has a
     * conversation.
     */
    public GetToolDocumentation(nativeTools: boolean = false): string {
        // Native-only mode calls these through the `conversation_tool` tool, answered on the same turn.
        const how = nativeTools
            ? 'Page exact messages back in by calling the `conversation_tool` tool with a `tool` and `input` from the table below — each result comes back as that call\'s result.'
            : 'Page exact messages back in with `conversationToolCalls` in your response — results arrive as a conversation message on your next turn.';
        return [
            '## Conversation History Tools',
            `Older parts of this conversation may have been replaced by a summary. The FULL history remains stored, addressable by the \`[seq N]\` sequence numbers the summary references. ${how} Prefer paging in exact messages over trusting the summary for precise wording, identifiers, numbers, or decisions.`,
            ...(this.historyFrom
                ? ['', 'This run may read the conversation only from a set point onward: the tools return only messages from that point, and earlier sequence numbers are not available.']
                : []),
            '',
            '| tool | input | returns |',
            '|---|---|---|',
            '| `getMessageBySequence` | `{ "sequence": 42 }` | the exact message at that sequence |',
            `| \`getMessagesByRange\` | \`{ "startSequence": 10, "endSequence": 20 }\` | the messages in the inclusive range (max ${MAX_RANGE_MESSAGES}) |`,
            `| \`searchConversation\` | \`{ "query": "text or regex", "isRegex"?: true, "role"?: "User"\\|"AI", "startSequence"?, "endSequence"?, "maxResults"? }\` | matching hits as \`{sequence, role, agent, snippet}\` (default ${DEFAULT_SEARCH_RESULTS}) — then page the hits you need |`,
            `| \`summarizeRange\` | \`{ "startSequence": 1, "endSequence": 120, "lens": "what the summary should focus on" }\` | a focused summary of the range through YOUR lens (max ${MAX_SUMMARIZE_RANGE_MESSAGES} messages) — use when a range is too big to page in raw |`,
            '',
            '',
            ...(nativeTools ? [] : [`Max ${MAX_CONVERSATION_TOOL_CALLS_PER_TURN} tool calls per response — excess calls are skipped and reported back; re-request them on your next turn.`]),
            '',
            nativeTools
                ? 'Example: call `conversation_tool` with `{ "tool": "searchConversation", "input": { "query": "budget approval" } }`'
                : 'Example: `"conversationToolCalls": [{ "tool": "searchConversation", "input": { "query": "budget approval" } }]`'
        ].join('\n');
    }

    /**
     * Renders conversation-history tool documentation from the seeded
     * `Agent Tool Docs - Conversation History` metadata template when available,
     * falling back to {@link GetToolDocumentation}.
     */
    public async GetToolDocumentationAsync(nativeTools: boolean = false, contextUser?: UserInfo): Promise<string> {
        const rendered = await RenderAgentDocTemplate(
            CONVERSATION_TOOL_DOCS_TEMPLATE_NAME,
            {
                nativeTools,
                hasHistoryFloor: Boolean(this.historyFrom),
                maxRangeMessages: MAX_RANGE_MESSAGES,
                defaultSearchResults: DEFAULT_SEARCH_RESULTS,
                maxSummarizeRangeMessages: MAX_SUMMARIZE_RANGE_MESSAGES,
                maxConversationToolCallsPerTurn: MAX_CONVERSATION_TOOL_CALLS_PER_TURN,
            },
            { contextUser: contextUser ?? this.contextUser ?? undefined, autoescape: false }
        );
        return rendered ?? this.GetToolDocumentation(nativeTools);
    }

    /** Routes a call to its tool implementation. */
    private async dispatch(call: ConversationToolCall): Promise<{ data: unknown; promptRunId?: string }> {
        const details = await this.loadOrderedDetails();
        switch (call.tool) {
            case 'getMessageBySequence':
                return { data: this.getMessageBySequence(details, call.input) };
            case 'getMessagesByRange':
                return { data: this.getMessagesByRange(details, call.input) };
            case 'searchConversation':
                return { data: this.searchConversation(details, call.input) };
            case 'summarizeRange':
                return this.summarizeRange(details, call.input);
            default:
                throw new Error(`Unknown conversation tool '${call.tool as string}'`);
        }
    }

    /**
     * The recursive sub-call (RLM pattern): renders the requested slice and hands it to
     * the host's summary prompt with the caller's lens. The agent is not limited to the
     * one baseline summary's framing — any window can be re-summarized however the
     * current task needs, on a cheap sub-call model.
     */
    private async summarizeRange(
        details: ConversationWindowSourceRow[],
        input: ConversationToolCall['input']
    ): Promise<{ data: unknown; promptRunId?: string }> {
        if (!this.summaryHost) {
            throw new Error('summarizeRange is unavailable: no summary host is wired for this run');
        }
        const { startSequence, endSequence } = input;
        if (typeof startSequence !== 'number' || typeof endSequence !== 'number' || startSequence > endSequence) {
            throw new Error(`summarizeRange requires numeric 'startSequence' <= 'endSequence'`);
        }
        if (!input.lens || input.lens.trim().length === 0) {
            throw new Error(`summarizeRange requires a 'lens' describing what the summary should focus on`);
        }
        if (endSequence - startSequence + 1 > MAX_SUMMARIZE_RANGE_MESSAGES) {
            throw new Error(`Range spans ${endSequence - startSequence + 1} messages — max ${MAX_SUMMARIZE_RANGE_MESSAGES} per summarizeRange call`);
        }
        const inRange = details.filter(d => d.Sequence >= startSequence && d.Sequence <= endSequence);
        if (inRange.length === 0) {
            throw new Error(`No messages found in sequence range ${startSequence}..${endSequence}`);
        }

        const rangeText = this.renderRangeForSummary(inRange);
        const summary = await this.summaryHost.RunSummaryPrompt(rangeText, input.lens.trim());
        return {
            data: {
                lens: input.lens.trim(),
                startSequence,
                endSequence,
                messageCount: inRange.length,
                summary: summary.text
            },
            promptRunId: summary.promptRunId
        };
    }

    /** `[seq N] Role: text` rendering (shared shape) with a total input budget for the sub-call model. */
    private renderRangeForSummary(details: ConversationWindowSourceRow[]): string {
        const lines: string[] = [];
        let usedChars = 0;
        for (const detail of details) {
            const line = FormatSequencedHistoryLine(detail.Sequence, detail.Role, detail.Message || '');
            usedChars += line.length;
            if (usedChars > MAX_SUMMARIZE_INPUT_CHARS && lines.length > 0) {
                lines.push(`[input capped at ~${MAX_SUMMARIZE_INPUT_CHARS.toLocaleString('en-US')} characters — messages from sequence ${detail.Sequence} onward omitted; summarize a narrower range to cover them]`);
                break;
            }
            lines.push(line);
        }
        return lines.join('\n');
    }

    /**
     * The conversation history the run may read — the rows on the run's branch path that no
     * rerun replaced (all of them, or from its floor) — ordered by Sequence and cached only on
     * this per-run manager instance (never on `ConversationEngine`'s process-global cache).
     */
    private async loadOrderedDetails(): Promise<ConversationWindowSourceRow[]> {
        if (!this.conversationId || !this.contextUser) {
            throw new Error('Conversation tools are unavailable: no conversation is associated with this run');
        }
        if (this.runDetailsCache) {
            return this.runDetailsCache;
        }
        const rows = await ConversationEngine.LoadWindowRowsFresh(
            this.conversationId,
            this.contextUser,
            this.provider,
            this.historyFrom,
            this.branchId
        );
        type MaybeBranchedRow = ConversationWindowSourceRow & { BranchID?: string | null };
        const branchedRows = rows as MaybeBranchedRow[];
        const onPath: ConversationWindowSourceRow[] = branchedRows.some(r => 'BranchID' in r)
            ? ConversationEngine.FilterRowsToBranchPath(branchedRows, this.branchId, this.branches)
            : rows;
        const live = onPath.filter(d => d.ReplacedAt == null);
        const floor = this.historyFrom;
        const visible = floor ? live.filter(d => ConversationToolManager.isAtOrAfter(d.__mj_CreatedAt, floor)) : live;
        this.runDetailsCache = [...visible].sort((a, b) => a.Sequence - b.Sequence);
        return this.runDetailsCache;
    }

    /**
     * True when a row was written at or after the floor. A row whose timestamp is missing or
     * unreadable can't be shown to be after it, so it is treated as before it.
     */
    private static isAtOrAfter(createdAt: Date | string | null | undefined, floor: Date): boolean {
        const time = createdAt ? new Date(createdAt).getTime() : Number.NaN;
        return !Number.isNaN(time) && time >= floor.getTime();
    }

    private getMessageBySequence(details: ConversationWindowSourceRow[], input: ConversationToolCall['input']): ConversationToolMessage {
        if (typeof input.sequence !== 'number') {
            throw new Error(`getMessageBySequence requires a numeric 'sequence' input`);
        }
        const detail = details.find(d => d.Sequence === input.sequence);
        if (!detail) {
            throw new Error(`No message found at sequence ${input.sequence} (valid range: ${this.historyFrom && details.length > 0 ? details[0].Sequence : 1}..${details.length > 0 ? details[details.length - 1].Sequence : 0})`);
        }
        return this.toToolMessage(detail);
    }

    private getMessagesByRange(details: ConversationWindowSourceRow[], input: ConversationToolCall['input']): { messages: ConversationToolMessage[]; truncated?: string } {
        const { startSequence, endSequence } = input;
        if (typeof startSequence !== 'number' || typeof endSequence !== 'number' || startSequence > endSequence) {
            throw new Error(`getMessagesByRange requires numeric 'startSequence' <= 'endSequence'`);
        }
        if (endSequence - startSequence + 1 > MAX_RANGE_MESSAGES) {
            throw new Error(`Range spans ${endSequence - startSequence + 1} messages — max ${MAX_RANGE_MESSAGES} per call. Narrow the range or make multiple calls.`);
        }
        const inRange = details.filter(d => d.Sequence >= startSequence && d.Sequence <= endSequence);

        // Enforce the total-character budget so one range call can't blow the context.
        const messages: ConversationToolMessage[] = [];
        let usedChars = 0;
        for (const detail of inRange) {
            const message = this.toToolMessage(detail);
            usedChars += message.message.length;
            if (usedChars > MAX_RANGE_TOTAL_CHARS && messages.length > 0) {
                return {
                    messages,
                    truncated: `Result capped at ~${MAX_RANGE_TOTAL_CHARS.toLocaleString('en-US')} characters — ${inRange.length - messages.length} message(s) from sequence ${message.sequence} onward omitted. Request a narrower range to read them.`
                };
            }
            messages.push(message);
        }
        return { messages };
    }

    private searchConversation(details: ConversationWindowSourceRow[], input: ConversationToolCall['input']): { hits: ConversationSearchHit[]; totalMatches: number; warning?: string } {
        if (!input.query || input.query.trim().length === 0) {
            throw new Error(`searchConversation requires a non-empty 'query'`);
        }
        const maxResults = Math.min(input.maxResults || DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS);
        const matchType: ConversationSearchHit['matchType'] = input.isRegex ? 'regex' : 'keyword';
        const regex = this.compileSearchRegex(input.query, input.isRegex);
        const needle = input.query.toLowerCase();

        const hits: ConversationSearchHit[] = [];
        let totalMatches = 0;
        let anyHaystackCapped = false;
        let warning: string | undefined;
        const deadline = Date.now() + MAX_SEARCH_SCAN_MS;
        for (const detail of details) {
            // Wall-clock budget checked between messages — bounds the total scan a
            // model-authored pattern can consume on the event loop (see the
            // MAX_SEARCH_SCAN_MS doc for what this deliberately cannot bound).
            if (Date.now() > deadline) {
                warning = `Search stopped after ${MAX_SEARCH_SCAN_MS}ms — results are partial (stopped before sequence ${detail.Sequence}). Narrow the sequence range or simplify the pattern.`;
                break;
            }
            if (!this.passesSearchFilters(detail, input)) continue;

            const text = detail.Message || '';
            // Regex mode matches a capped slice of long messages (keyword indexOf is
            // linear-safe and stays uncapped); snippets still render from full text.
            let haystack = text;
            if (regex && text.length > MAX_SEARCH_HAYSTACK_CHARS) {
                haystack = text.slice(0, MAX_SEARCH_HAYSTACK_CHARS);
                anyHaystackCapped = true;
            }
            // `??` (not the usual `||` fallback) — a match at index 0 is a valid hit
            const matchIndex = regex ? (haystack.match(regex)?.index ?? -1) : text.toLowerCase().indexOf(needle);
            if (matchIndex < 0) continue;

            totalMatches++;
            if (hits.length < maxResults) {
                hits.push({
                    sequence: detail.Sequence,
                    role: detail.Role || '',
                    agent: detail.Agent || null,
                    snippet: this.buildSnippet(text, matchIndex),
                    matchType
                });
            }
        }
        if (anyHaystackCapped && !warning) {
            warning = `Regex matching was limited to the first ${MAX_SEARCH_HAYSTACK_CHARS.toLocaleString('en-US')} characters of long messages — a match deeper in such a message would not be found. Page the message in by sequence to inspect it fully.`;
        }
        return warning ? { hits, totalMatches, warning } : { hits, totalMatches };
    }

    /** Compiles the query as a case-insensitive regex in regex mode; null in keyword mode. */
    private compileSearchRegex(query: string, isRegex: boolean | undefined): RegExp | null {
        if (!isRegex) {
            return null;
        }
        if (query.length > MAX_SEARCH_PATTERN_CHARS) {
            throw new Error(`Regex pattern is ${query.length} characters — max ${MAX_SEARCH_PATTERN_CHARS}. Use a shorter pattern or keyword search.`);
        }
        try {
            return new RegExp(query, 'i');
        } catch (error) {
            throw new Error(`Invalid regular expression '${query}': ${error instanceof Error ? error.message : error}`);
        }
    }

    /** Role and sequence-range filters applied to every candidate message in a search. */
    private passesSearchFilters(detail: ConversationWindowSourceRow, input: ConversationToolCall['input']): boolean {
        const roleFilter = input.role?.toLowerCase();
        if (roleFilter && (detail.Role || '').toLowerCase() !== roleFilter) return false;
        if (typeof input.startSequence === 'number' && detail.Sequence < input.startSequence) return false;
        if (typeof input.endSequence === 'number' && detail.Sequence > input.endSequence) return false;
        return true;
    }

    /** A ~300-char window centered on the match, with ellipses at cut edges. */
    private buildSnippet(text: string, matchIndex: number): string {
        const half = Math.floor(SNIPPET_CHARS / 2);
        const start = Math.max(0, matchIndex - half);
        const end = Math.min(text.length, start + SNIPPET_CHARS);
        const prefix = start > 0 ? '…' : '';
        const suffix = end < text.length ? '…' : '';
        return `${prefix}${text.slice(start, end)}${suffix}`;
    }

    private toToolMessage(detail: ConversationWindowSourceRow): ConversationToolMessage {
        return {
            sequence: detail.Sequence,
            role: detail.Role || '',
            agent: detail.Agent || null,
            message: detail.Message || ''
        };
    }
}
