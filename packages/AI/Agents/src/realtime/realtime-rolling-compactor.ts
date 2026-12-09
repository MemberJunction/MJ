/**
 * @fileoverview Rolling summary compaction for 60+ minute realtime calls.
 *
 * Prevents silent middle-turn eviction in {@link RealtimeConversationMemory} across long calls
 * and mid-call provider rollovers (OpenAI 3600s, xAI 7200s, Gemini fallback reseed) by folding
 * the prior `rolling_call_summary` state note plus the oldest uncompacted batch of turns into a
 * compact structured summary written back under `StateKey: 'rolling_call_summary'` (dedicated
 * `MaxStateChars` budget, never evicted by raw turns).
 *
 * Where the underlying session supports wire-level item deletion (`DeleteConversationItem`, e.g.
 * OpenAI `conversation.item.delete`), compacted provider item IDs are also pruned from the active
 * socket context to keep token consumption lean before rollover.
 *
 * @module @memberjunction/ai-agents
 */

import {
    BaseRealtimeSession,
    IRealtimeSession,
    RealtimeConversationMemory,
    RealtimeMemoryEntry,
    RealtimeUsage,
    RenderRealtimeMemoryEntry,
} from '@memberjunction/ai';

/** Replaceable `StateKey` under which the pinned rolling call summary lives in `RealtimeConversationMemory`. */
export const ROLLING_CALL_SUMMARY_STATE_KEY = 'rolling_call_summary';

/** Default character budget of recent raw turns kept uncompacted at the tail of conversation memory. */
export const DEFAULT_ROLLING_COMPACTION_RETAIN_RECENT_CHARS = 8_000; // ~5-8 minutes of recent speech kept verbatim

/** Default input-token utilization ratio (65%) of the model context window that triggers rolling compaction. */
export const DEFAULT_ROLLING_COMPACTION_HIGH_WATER_RATIO = 0.65; // leaves 35% headroom for tools and active turn output

/** Default character ceiling for the rendered rolling summary stored under `StateKey: 'rolling_call_summary'`. */
export const DEFAULT_ROLLING_COMPACTION_SUMMARY_MAX_CHARS = 2_400; // fits comfortably inside MaxStateChars (4,000) with room for other states

/** Why a rolling compaction cycle fired. */
export type RealtimeRollingCompactionTriggerReason =
    | 'memory-watermark'
    | 'usage-high-water'
    | 'pre-rollover'
    | 'manual';

/** Input passed to an injected LLM summarizer function when folding older turns into the rolling summary. */
export interface RealtimeRollingSummaryPromptInput {
    /** Existing `rolling_call_summary` text (empty string on the first compaction cycle). */
    readonly PriorSummary: string;
    /** Rendered chronological transcript lines for the oldest batch being folded. */
    readonly BatchLines: readonly string[];
    /** Maximum character budget for the returned summary. */
    readonly MaxSummaryChars: number;
    /** Trigger reason for diagnostics/telemetry. */
    readonly Reason: RealtimeRollingCompactionTriggerReason;
}

/** Injectable async summarizer (LLM prompt call in production; deterministic fake in unit tests). */
export type RealtimeRollingSummarizer = (input: RealtimeRollingSummaryPromptInput) => Promise<string>;

/** Minimal wire target surface used to push updated summary notes and prune compacted wire items. */
export interface RealtimeCompactionSessionTarget {
    SendContextNote?: IRealtimeSession['SendContextNote'];
    DeleteConversationItem?: IRealtimeSession['DeleteConversationItem'];
}

/** Configuration options for {@link RealtimeRollingCompactor}. */
export interface RealtimeRollingCompactorOptions {
    /** Optional async LLM summarizer; when absent or failing, falls back to structured extractive folding. */
    Summarizer?: RealtimeRollingSummarizer;
    /** Recent raw-turn character budget retained verbatim after compaction. Default `8_000`. */
    RetainRecentChars?: number;
    /** Input-token ratio of `modelContextWindowTokens` triggering usage-based compaction. Default `0.65`. */
    HighWaterRatio?: number;
    /** Maximum characters for the stored summary. Default `2_400`. */
    MaxSummaryChars?: number;
    /** Optional diagnostic logger (never receives secrets). */
    Log?: (message: string) => void;
}

/** Per-invocation options for {@link RealtimeRollingCompactor.CompactMemory}. */
export interface CompactRealtimeMemoryOptions {
    /** Why compaction was triggered. */
    Reason: RealtimeRollingCompactionTriggerReason;
    /** Optional live session/client target for `SendContextNote` + `DeleteConversationItem` wire pruning. */
    Session?: RealtimeCompactionSessionTarget | null;
    /** Optional override of retained tail chars for this compaction pass. */
    RetainRecentChars?: number;
}

/** Structured outcome of a {@link RealtimeRollingCompactor.CompactMemory} invocation. */
export interface RealtimeRollingCompactionResult {
    /** `true` when older entries were folded into `rolling_call_summary`. */
    readonly Compacted: boolean;
    /** Reason skipped when `Compacted` is `false`. */
    readonly SkippedReason?: 'in-flight' | 'no-eligible-entries';
    /** Number of older entries consumed and folded into the rolling summary. */
    readonly EntriesCompacted: number;
    /** Provider conversation item IDs pruned via `DeleteConversationItem` (e.g. OpenAI `conversation.item.delete`). */
    readonly PrunedItemIds: readonly string[];
    /** Resulting summary text stored under `StateKey: 'rolling_call_summary'`, when compacted. */
    readonly SummaryText?: string;
    /** `true` when deterministic fallback folding was used instead of the LLM summarizer. */
    readonly UsedFallback?: boolean;
}

/**
 * Coordinates rolling call-memory compaction for long-running realtime sessions:
 * - Evaluates high-water `OnUsage` token thresholds and `RealtimeConversationMemory` watermarks,
 * - Folds prior `rolling_call_summary` + oldest turns into a compact structured summary preserving
 *   participants, decisions, verified entity IDs, open questions, and shown/dismissed cards,
 * - Writes the summary into `StateKey: 'rolling_call_summary'` (protected from raw-turn eviction),
 * - Optionally prunes compacted provider `ItemId`s via `DeleteConversationItem` (`conversation.item.delete`),
 * - Wires into `BaseRealtimeSession.SetPreRolloverHook` so rollovers always carry full semantic continuity.
 */
export class RealtimeRollingCompactor {
    private readonly summarizer?: RealtimeRollingSummarizer;
    private readonly retainRecentChars: number;
    private readonly highWaterRatio: number;
    private readonly maxSummaryChars: number;
    private readonly log?: (message: string) => void;
    private inFlight = false;

    constructor(options: RealtimeRollingCompactorOptions = {}) {
        this.summarizer = options.Summarizer;
        this.retainRecentChars = options.RetainRecentChars ?? DEFAULT_ROLLING_COMPACTION_RETAIN_RECENT_CHARS;
        this.highWaterRatio = options.HighWaterRatio ?? DEFAULT_ROLLING_COMPACTION_HIGH_WATER_RATIO;
        this.maxSummaryChars = options.MaxSummaryChars ?? DEFAULT_ROLLING_COMPACTION_SUMMARY_MAX_CHARS;
        this.log = options.Log;
    }

    /** Returns `true` when `usage.InputTokens` meets or exceeds the configured high-water context ratio. */
    public ShouldCompactOnUsage(
        usage: RealtimeUsage | { InputTokens?: number } | null | undefined,
        modelContextWindowTokens: number | null | undefined
    ): boolean {
        const inputTokens = usage?.InputTokens;
        if (
            typeof inputTokens !== 'number' ||
            !Number.isFinite(inputTokens) ||
            typeof modelContextWindowTokens !== 'number' ||
            !Number.isFinite(modelContextWindowTokens) ||
            modelContextWindowTokens <= 0
        ) {
            return false;
        }
        return inputTokens >= modelContextWindowTokens * this.highWaterRatio;
    }

    /**
     * Folds the oldest uncompacted batch of entries in `memory` together with any existing
     * `rolling_call_summary` state note, persists the updated summary under
     * `StateKey: 'rolling_call_summary'`, and prunes compacted provider item IDs on `options.Session`.
     */
    public async CompactMemory(
        memory: RealtimeConversationMemory,
        options: CompactRealtimeMemoryOptions
    ): Promise<RealtimeRollingCompactionResult> {
        if (this.inFlight) {
            return { Compacted: false, SkippedReason: 'in-flight', EntriesCompacted: 0, PrunedItemIds: [] };
        }
        this.inFlight = true;
        try {
            const retainChars = options.RetainRecentChars ?? this.retainRecentChars;
            const batch = memory.ConsumeOldestBatchForCompaction(retainChars);
            if (batch.Entries.length === 0) {
                return { Compacted: false, SkippedReason: 'no-eligible-entries', EntriesCompacted: 0, PrunedItemIds: [] };
            }

            const priorSummary = memory.GetKeyedState(ROLLING_CALL_SUMMARY_STATE_KEY) ?? '';
            const batchLines = batch.Entries.map((entry) => this.formatEntryForSummary(entry));
            const { summary, usedFallback } = await this.produceSummary(priorSummary, batchLines, options.Reason);
            const boundedSummary = this.clampSummaryLength(summary);

            memory.Record({
                Kind: 'note',
                Text: boundedSummary,
                StateKey: ROLLING_CALL_SUMMARY_STATE_KEY,
            });

            options.Session?.SendContextNote?.(boundedSummary, {
                StateKey: ROLLING_CALL_SUMMARY_STATE_KEY,
            });

            const prunedItemIds = this.pruneWireItems(options.Session, batch.ItemIds);

            this.log?.(
                `[RealtimeRollingCompactor] Compacted ${batch.Entries.length} entries (${batch.CharsConsumed} chars, ` +
                `reason=${options.Reason}, prunedItems=${prunedItemIds.length}, fallback=${usedFallback})`
            );

            return {
                Compacted: true,
                EntriesCompacted: batch.Entries.length,
                PrunedItemIds: prunedItemIds,
                SummaryText: boundedSummary,
                UsedFallback: usedFallback,
            };
        } finally {
            this.inFlight = false;
        }
    }

    /**
     * Attaches this compactor to a server-hosted {@link BaseRealtimeSession}'s pre-rollover hook
     * so planned reconnects always fold older turns before building the seed. Returns a detach callback.
     */
    public AttachToSession(session: BaseRealtimeSession): () => void {
        const target: RealtimeCompactionSessionTarget = session as IRealtimeSession;
        session.SetPreRolloverHook(async (memory) => {
            await this.CompactMemory(memory, {
                Reason: 'pre-rollover',
                Session: target,
            });
        });
        return () => {
            session.SetPreRolloverHook(null);
        };
    }

    private async produceSummary(
        priorSummary: string,
        batchLines: readonly string[],
        reason: RealtimeRollingCompactionTriggerReason
    ): Promise<{ summary: string; usedFallback: boolean }> {
        if (this.summarizer) {
            try {
                const candidate = (
                    await this.summarizer({
                        PriorSummary: priorSummary,
                        BatchLines: batchLines,
                        MaxSummaryChars: this.maxSummaryChars,
                        Reason: reason,
                    })
                ).trim();
                if (candidate.length > 0) {
                    return { summary: candidate, usedFallback: false };
                }
            } catch (error) {
                const msg = error instanceof Error ? error.message : String(error);
                this.log?.(`[RealtimeRollingCompactor] Summarizer failed, using deterministic fallback: ${msg}`);
            }
        }
        return {
            summary: BuildDeterministicRollingCallSummary(priorSummary, batchLines, this.maxSummaryChars),
            usedFallback: true,
        };
    }

    private pruneWireItems(
        session: RealtimeCompactionSessionTarget | null | undefined,
        itemIds: readonly string[]
    ): string[] {
        if (!session?.DeleteConversationItem || itemIds.length === 0) {
            return [];
        }
        const pruned: string[] = [];
        for (const itemId of itemIds) {
            if (session.DeleteConversationItem(itemId)) {
                pruned.push(itemId);
            }
        }
        return pruned;
    }

    private formatEntryForSummary(entry: RealtimeMemoryEntry): string {
        const rendered = RenderRealtimeMemoryEntry(entry);
        if (entry.Kind === 'assistant') {
            return `[Assistant]: ${rendered}`;
        }
        if (entry.Kind === 'user' && !entry.SpeakerRole && !entry.SpeakerLabel) {
            return `[Speaker]: ${rendered}`;
        }
        return rendered;
    }

    private clampSummaryLength(summary: string): string {
        if (summary.length <= this.maxSummaryChars) {
            return summary;
        }
        const suffix = '\n…[summary truncated]';
        const keep = Math.max(0, this.maxSummaryChars - suffix.length);
        return summary.slice(0, keep) + suffix;
    }
}

/**
 * Deterministic structured fallback folding when no LLM summarizer is configured or when a transient
 * summarizer error occurs. Preserves prior summary context plus the newest compact lines from the batch
 * within `maxChars` so rollover continuity never loses key decisions, IDs, or card states.
 */
export function BuildDeterministicRollingCallSummary(
    priorSummary: string,
    batchLines: readonly string[],
    maxChars: number = DEFAULT_ROLLING_COMPACTION_SUMMARY_MAX_CHARS
): string {
    const header = '[Rolling Call Summary]';
    const cleanPrior = priorSummary.replace(/^\[Rolling Call Summary\]\s*/i, '').trim();
    const sections: string[] = [header];
    if (cleanPrior.length > 0) {
        sections.push(cleanPrior);
    }
    const newLines = batchLines
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .filter((line) => line.length > 0);
    if (newLines.length > 0) {
        sections.push(...newLines.map((line) => `- ${line}`));
    }
    const joined = sections.join('\n');
    if (joined.length <= maxChars) {
        return joined;
    }
    // Keep header + tail of combined lines so the most recent compacted facts survive under tight caps.
    const available = Math.max(0, maxChars - header.length - 12);
    const tail = joined.slice(joined.length - available).replace(/^[^\n]*\n/, '');
    return `${header}\n[earlier]\n${tail}`;
}
