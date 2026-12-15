/**
 * @fileoverview The Agent Pipeline executor — runs a server-side dataflow over {@link PipeValue}s.
 *
 * Stage kinds:
 *  - operator (`where`/`select`/…) — pure, applied directly.
 *  - `tool` — an Action/artifact tool; params get `{{template}}` resolution + optional `pipeInto`
 *    (the whole upstream value injected into a named param).
 *  - `map` — run a sub-pipeline per element of an array (bounded concurrency, caps, fail-policy).
 *  - `let` — run a sub-pipeline, bind its result to a name for later `{{name}}` use; stream unchanged.
 *
 * Only top-level stages produce log records; `map`/`let` summarize. Fails fast with an agent-facing
 * message (never echoes a piped value; field-errors list available fields).
 *
 * @module @memberjunction/ai-agents
 */
import { CODE_FALLBACK_LIMITS, LimitsConfigResolver, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IsCanonContextResolverEnabled, ResolveCanonContextConfig } from '../canon/CanonContextConfig';
import { CanonContextResolver } from '../canon/CanonContextResolver';
import {
    ClampGraphDepth,
    ClampGraphMaxNodes,
    ComputeGraphPathWeight,
    FormatGraphNodeBreadcrumb,
    GetRegisteredGraphExpansionService,
    type GraphExpansionResult,
    type GraphSeedNode,
    type IGraphExpansionService,
} from '@memberjunction/core-entities';
import {
    PipeValue,
    PipelineStage,
    PipelineStepRecord,
    PipelineExecutionResult,
    PipelineProviderKind,
    GraphExpandPipelineStage,
} from './pipeline.types';
import { PipelineToolRegistry } from './pipeline-registry';
import { GetOperator, CONTROL_VERBS } from './operators';
import { ResolveParams, TemplateScope } from './template';
import { GetValue, GetValues } from './path';
import { SizeOf, PreviewOf, DescribeEmptyMatch } from './coerce';

export const MAX_PIPELINE_STAGES = CODE_FALLBACK_LIMITS.ResourceGuards.MaxPipelineStages;
export const MAX_MAP_ELEMENTS = CODE_FALLBACK_LIMITS.ResourceGuards.MaxMapElements;
export const MAP_CONCURRENCY = 8;
/** Default wall-clock budget for an entire pipeline (incl. all map/let sub-pipelines). */
export const DEFAULT_PIPELINE_DEADLINE_MS = CODE_FALLBACK_LIMITS.ResourceGuards.PipelineDeadlineMs;

/** Optional runtime controls for a pipeline execution. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PipelineExecutorOptions {
    /** Wall-clock budget for the whole pipeline. Checked between stages + map batches. */
    deadlineMs?: number;
    /** Caller cancellation; honored at the same checkpoints as the deadline. */
    signal?: AbortSignal;
    /** Optional initial stream value (`$`) before stage 0 runs. */
    initialValue?: PipeValue;
    /** Optional initial named variable bindings in `scope`. */
    initialScope?: TemplateScope;
    /** Optional graph expansion service override for `graphExpand` stages. */
    graphExpansionService?: IGraphExpansionService;
    /** Optional user context passed to `IGraphExpansionService` during `graphExpand`. */
    contextUser?: UserInfo;
    /** Optional metadata provider passed to `IGraphExpansionService` during `graphExpand`. */
    provider?: IMetadataProvider;
    /**
     * The run's audience beyond `contextUser` (`ExecuteAgentParams.Audience`, hydrated). `graphExpand`
     * hands them to the expansion service, which admits a node only when every one of them may see it.
     */
    audienceReaders?: readonly UserInfo[];
    /** Optional opt-out (`false`) disabling `CanonContextResolver` for `graphExpand` stages (cannot force ON when host flag is OFF). */
    useCanonContextResolver?: boolean;
}

/** Internal outcome of running a single stage (never throws). */
interface StageOutcome {
    output: PipeValue;
    success: boolean;
    error?: string;
    providerKind: PipelineProviderKind;
    toolName: string;
    actionExecutionLogId?: string;
    preview?: string;
}

export class PipelineExecutor {
    /**
     * Total bytes produced by every stage anywhere in the tree (incl. map/let sub-pipelines).
     * INSTANCE state, not shared: a fresh executor is created per pipeline run (see
     * `base-agent.executePipelineAsStep`), so concurrent agent turns each get their own counter —
     * this is never read/written across parallel runs. Do NOT make PipelineExecutor a singleton.
     */
    private producedBytes = 0;
    /** Absolute wall-clock deadline (epoch ms) for this run; set at the start of {@link Execute}. */
    private deadlineAt = Number.POSITIVE_INFINITY;
    private readonly deadlineMs: number;
    private readonly signal?: AbortSignal;
    private readonly initialValue: PipeValue;
    private readonly initialScope: TemplateScope;
    private readonly graphExpansionService?: IGraphExpansionService;
    private readonly contextUser?: UserInfo;
    private readonly provider?: IMetadataProvider;
    private readonly audienceReaders: readonly UserInfo[];
    private readonly useCanonContextResolver?: boolean;

    constructor(
        private readonly registry: PipelineToolRegistry,
        private readonly maxStages: number = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxPipelineStages,
        opts: PipelineExecutorOptions = {},
    ) {
        this.deadlineMs = opts.deadlineMs ?? LimitsConfigResolver.Resolve().Limits.ResourceGuards.PipelineDeadlineMs;
        this.signal = opts.signal;
        this.initialValue = opts.initialValue ?? null;
        this.initialScope = opts.initialScope ? { ...opts.initialScope } : {};
        this.graphExpansionService = opts.graphExpansionService;
        this.contextUser = opts.contextUser;
        this.provider = opts.provider;
        this.audienceReaders = opts.audienceReaders ?? [];
        this.useCanonContextResolver = opts.useCanonContextResolver;
    }

    /**
     * Throw if the run has been cancelled or has blown its wall-clock budget. Checked between
     * top-level stages, before each `map` batch, and before each sub-pipeline stage — so a long
     * `map` over many elements (or a chain of slow Actions) can't run unbounded. NOTE: this bounds
     * wall-clock *between* stage invocations; it does not interrupt a single in-flight Action mid-call
     * (that needs Action-level cancellation — a follow-up once the Action layer accepts an AbortSignal).
     */
    private checkAbort(): void {
        if (this.signal?.aborted) {
            throw new Error('Pipeline cancelled.');
        }
        if (Date.now() >= this.deadlineAt) {
            throw new Error(
                `Pipeline exceeded its ${this.deadlineMs}ms time budget. Narrow the work (fewer map elements, smaller fetches) or split across turns.`,
            );
        }
    }

    /** Validate + run a pipeline. Returns a structured result; never throws on stage failure. */
    public async Execute(stages: PipelineStage[]): Promise<PipelineExecutionResult> {
        this.registry.ResetTaint();
        const shapeError = this.validateShape(stages);
        if (shapeError) {
            return { success: false, finalOutput: null, steps: [], error: shapeError, contextBytesSaved: 0 };
        }

        const records: PipelineStepRecord[] = [];
        const scope: TemplateScope = { ...this.initialScope };
        let current: PipeValue = this.initialValue;
        scope['$'] = current;
        this.producedBytes = 0;
        this.deadlineAt = Date.now() + this.deadlineMs;
        let firstDiagnostic: string | undefined;

        for (let i = 0; i < stages.length; i++) {
            const inputValue = current;
            const inputSize = SizeOf(current);
            const startedAt = Date.now();
            const outcome = await this.runStage(stages[i], current, scope);
            const durationMs = Date.now() - startedAt;
            // A stage that turns a non-empty array into nothing useful — empty, or all-null
            // elements (the classic `map` clobber: `map` REPLACES the stream with each iteration's
            // final value, so a throwaway last sub-stage nulls every row) — is almost always a logic
            // error. Capture a self-correction hint so the agent fixes it next turn instead of
            // blindly retrying. Purely informational: it NEVER fails or alters the pipeline.
            const diagnostic = outcome.success
                ? stageDegenerationHint(stages[i], inputValue, outcome.output, outcome.toolName, i + 1)
                : undefined;
            if (diagnostic && !firstDiagnostic) {
                firstDiagnostic = diagnostic;
            }
            records.push({
                index: i,
                toolName: outcome.toolName,
                providerKind: outcome.providerKind,
                inputSize,
                outputSize: SizeOf(outcome.output),
                durationMs,
                success: outcome.success,
                error: outcome.error,
                diagnostic,
                logRef: {
                    providerKind: outcome.providerKind,
                    actionExecutionLogId: outcome.actionExecutionLogId,
                    preview: outcome.preview ?? PreviewOf(outcome.output),
                },
            });
            this.producedBytes += records[records.length - 1].outputSize;
            if (!outcome.success) {
                return this.failure(records, i, outcome.toolName, inputSize, outcome.error);
            }
            current = outcome.output;
            scope['$'] = current;
        }

        return {
            success: true,
            finalOutput: current,
            steps: records,
            contextBytesSaved: this.computeSaved(current),
            // Surface the hint only when the FINAL result is itself degenerate (empty, or all-null
            // elements); a deliberate empty result mid-pipeline that's later repopulated shouldn't nag.
            diagnostic: looksDegenerate(current) ? firstDiagnostic : undefined,
            ...(this.registry.HighestTaint ? { Taint: this.registry.HighestTaint } : {}),
        };
    }

    private validateShape(stages: PipelineStage[]): string | null {
        if (!Array.isArray(stages) || stages.length < 1) {
            return 'A pipeline needs at least 1 stage.';
        }
        if (stages.length > this.maxStages) {
            return `A pipeline may have at most ${this.maxStages} stages (got ${stages.length}).`;
        }
        return null;
    }

    /** Dispatch one stage. Never throws — converts errors into a failed outcome. */
    private async runStage(stage: PipelineStage, current: PipeValue, scope: TemplateScope): Promise<StageOutcome> {
        try {
            this.checkAbort(); // deadline/cancellation → failed outcome (caught below), never an uncaught throw
            if ('tool' in stage) {
                return await this.runToolStage(stage, current, scope);
            }
            if ('map' in stage) {
                return await this.runMapStage(stage, current, scope);
            }
            if ('let' in stage) {
                return await this.runLetStage(stage, current, scope);
            }
            if ('graphExpand' in stage || stage.stageType === 'graphExpand') {
                return await this.runGraphExpandStage(stage, current, scope);
            }
            return this.runOperatorStage(stage, current);
        } catch (e) {
            return { output: null, success: false, error: (e as Error).message, providerKind: 'Transform', toolName: stageVerb(stage) };
        }
    }

    private runOperatorStage(stage: PipelineStage, current: PipeValue): StageOutcome {
        const verbs = Object.keys(stage).filter((k) => GetOperator(k));
        if (verbs.length === 0) {
            throw new Error(`Stage has no known verb. Keys: ${Object.keys(stage).join(', ')}.`);
        }
        if (verbs.length > 1) {
            throw new Error(`A stage must have exactly one verb, but found: ${verbs.join(', ')}.`);
        }
        const op = GetOperator(verbs[0])!;
        const output = op.apply(current, stage[verbs[0]]);
        return { output, success: true, providerKind: 'Transform', toolName: op.name };
    }

    private async runToolStage(stage: PipelineStage, current: PipeValue, scope: TemplateScope): Promise<StageOutcome> {
        const toolName = String(stage.tool);
        const invocable = this.registry.Resolve(toolName);
        if (!invocable) {
            throw new Error(`Unknown pipeline tool "${toolName}". Available tools: ${this.registry.ToolNames().join(', ')}.`);
        }
        const params = ResolveParams((stage.with as Record<string, unknown>) ?? {}, { ...scope, $: current });
        if (typeof stage.pipeInto === 'string') {
            params[stage.pipeInto] = current;
        }
        const result = await invocable.invoke(current, params);
        return {
            output: result.output,
            success: result.success,
            error: result.error,
            providerKind: invocable.providerKind,
            toolName,
            actionExecutionLogId: result.logRef.actionExecutionLogId,
            preview: result.logRef.preview,
        };
    }

    private async runMapStage(stage: PipelineStage, current: PipeValue, scope: TemplateScope): Promise<StageOutcome> {
        const cfg = (stage.map ?? {}) as { as?: string; do?: PipelineStage[]; continueOnError?: boolean };
        const asName = cfg.as ?? 'item';
        const subStages = cfg.do ?? [];
        if (!Array.isArray(subStages) || subStages.length === 0) {
            throw new Error('"map" requires a non-empty "do" sub-pipeline.');
        }
        if (!Array.isArray(current)) {
            throw new Error(`"map" expects an array to iterate, but the upstream value is ${Array.isArray(current) ? 'an array' : typeof current}.`);
        }
        const maxMapElements = LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxMapElements;
        if (current.length > maxMapElements) {
            throw new Error(`"map" capped at ${maxMapElements} elements (got ${current.length}). Narrow upstream with where/first.`);
        }

        const failFast = cfg.continueOnError === false;
        // KNOWN LIMITATION: every element's final value is buffered here before returning. With
        // MAX_MAP_ELEMENTS=1000 and large per-element outputs this is real memory pressure — keep each
        // element's final sub-stage SMALL (select/count/grep), not whole fetched pages. A streaming /
        // chunked map that doesn't materialize the full array is a v2 candidate.
        const results: PipeValue[] = new Array(current.length).fill(null);
        let failures = 0;
        let firstError: string | undefined;

        for (let start = 0; start < current.length; start += MAP_CONCURRENCY) {
            this.checkAbort();
            const batch = current.slice(start, start + MAP_CONCURRENCY);
            await Promise.all(
                batch.map(async (element, j) => {
                    const idx = start + j;
                    const childScope: TemplateScope = { ...scope, [asName]: element };
                    const sub = await this.runStages(subStages, element, childScope);
                    if (sub.success) {
                        results[idx] = sub.value;
                    } else {
                        failures++;
                        firstError = firstError ?? sub.error;
                        results[idx] = null;
                    }
                }),
            );
            if (failFast && failures > 0) {
                throw new Error(`"map" failed on an element: ${firstError}`);
            }
        }

        const summary = failures > 0 ? `${failures} of ${current.length} elements failed (first: ${firstError})` : undefined;
        return {
            output: results,
            success: true,
            error: summary,
            providerKind: 'Transform',
            toolName: `map(${current.length})`,
            preview: PreviewOf(results),
        };
    }

    private async runLetStage(stage: PipelineStage, current: PipeValue, scope: TemplateScope): Promise<StageOutcome> {
        const cfg = (stage.let ?? {}) as { name?: string; value?: PipelineStage[] };
        if (!cfg.name || !Array.isArray(cfg.value) || cfg.value.length === 0) {
            throw new Error('"let" requires { "name": string, "value": [ sub-stages ] }.');
        }
        const sub = await this.runStages(cfg.value, current, { ...scope });
        if (!sub.success) {
            throw new Error(`"let ${cfg.name}" failed: ${sub.error}`);
        }
        scope[cfg.name] = sub.value; // bind for downstream {{name}}; stream passes through unchanged
        return { output: current, success: true, providerKind: 'Transform', toolName: `let ${cfg.name}` };
    }

    private async runGraphExpandStage(
        stage: PipelineStage,
        current: PipeValue,
        scope: TemplateScope,
    ): Promise<StageOutcome> {
        const cfg = this.extractGraphExpandConfig(stage);
        const seedInput = this.extractSeedInput(cfg.seedSource, current, scope);
        const effectiveUser = this.contextUser;

        // Findings 504 & 513: stage/executor `useCanonContextResolver` may ONLY opt OUT (`false`),
        // never force CanonContextResolver ON when the single host flag is OFF.
        const explicitlyOptedOut = cfg.useCanonContextResolver === false || this.useCanonContextResolver === false;
        const canonConfig = effectiveUser ? await ResolveCanonContextConfig(effectiveUser, this.provider) : null;
        const useCanonResolver =
            effectiveUser && !explicitlyOptedOut
                ? await IsCanonContextResolverEnabled(effectiveUser, this.provider)
                : false;
        if (useCanonResolver && effectiveUser && canonConfig) {
            return await this.runGraphExpandViaCanonContextResolver(
                cfg,
                seedInput,
                current,
                scope,
                effectiveUser,
                canonConfig.PipelineDefaultMaxNodes,
            );
        }

        // No registered service (no graph runtime in this process) means the stage is a no-op.
        const service = this.graphExpansionService ?? GetRegisteredGraphExpansionService();

        const seeds = effectiveUser
            ? await this.resolveGraphExpandSeeds(seedInput, cfg.graphNames, service, effectiveUser)
            : [];

        const expansion: GraphExpansionResult =
            service && effectiveUser && seeds.length > 0
                ? await service.Expand(
                      {
                          Seeds: seeds,
                          GraphNames: cfg.graphNames,
                          MaxDepth: ClampGraphDepth(cfg.maxDepth),
                          MaxNodes: ClampGraphMaxNodes(cfg.maxNodes, canonConfig?.PipelineDefaultMaxNodes),
                          EdgeTypeFilter: cfg.edgeTypeFilter,
                          AudienceReaders: this.audienceReaders,
                      },
                      effectiveUser,
                      this.provider,
                  )
                : { Nodes: [], Edges: [] };

        const formattedSubgraph: PipeValue = {
            graphNames: [...cfg.graphNames],
            // Only the seeds the expansion admitted (checked for the caller and every audience reader),
            // titled with the checked label; a requested seed a reader cannot see never reaches the output.
            seeds: (expansion.Seeds ?? []).map((s) => ({
                EntityName: s.EntityName,
                RecordID: s.RecordID,
                Title: s.Title ?? null,
                SeedScore: s.SeedScore ?? 1.0,
            })),
            nodes: expansion.Nodes.map((n) => ({
                nodeId: n.NodeID,
                entityName: n.EntityName,
                recordId: n.RecordID,
                title: n.Title,
                snippet: n.Snippet ?? null,
                nodeKind: n.NodeKind ?? 'Record',
                score: ComputeGraphPathWeight(n),
                breadcrumb: FormatGraphNodeBreadcrumb(n),
            })),
            edges: expansion.Edges.map((e) => ({
                fromNodeId: e.FromNodeID,
                toNodeId: e.ToNodeID,
                edgeType: e.EdgeType,
                weight: e.Weight,
                label: e.Label ?? e.EdgeType,
            })),
            breadcrumbs: expansion.Nodes.map((n) => FormatGraphNodeBreadcrumb(n)),
            messages: expansion.Messages ? [...expansion.Messages] : [],
        };

        scope[cfg.outputKey] = formattedSubgraph;
        const output: PipeValue =
            current !== null && typeof current === 'object' && !Array.isArray(current)
                ? { ...current, [cfg.outputKey]: formattedSubgraph }
                : { [cfg.outputKey]: formattedSubgraph };

        const label = cfg.id ? `graphExpand:${cfg.id}` : 'graphExpand';
        return {
            output,
            success: true,
            providerKind: 'Transform',
            toolName: label,
            preview: PreviewOf(formattedSubgraph),
        };
    }

    private extractGraphExpandConfig(stage: PipelineStage): GraphExpandPipelineStage {
        const raw = ('graphExpand' in stage ? stage.graphExpand : stage) as Partial<GraphExpandPipelineStage> | undefined;
        if (!raw || typeof raw !== 'object') {
            throw new Error('"graphExpand" requires a stage configuration object.');
        }
        if (!Array.isArray(raw.graphNames) || raw.graphNames.length === 0) {
            throw new Error('"graphExpand" requires a non-empty "graphNames" array.');
        }
        if (typeof raw.seedSource !== 'string' || raw.seedSource.trim().length === 0) {
            throw new Error('"graphExpand" requires a non-empty "seedSource" expression.');
        }
        if (typeof raw.outputKey !== 'string' || raw.outputKey.trim().length === 0) {
            throw new Error('"graphExpand" requires a non-empty "outputKey".');
        }
        return raw as GraphExpandPipelineStage;
    }

    private extractSeedInput(seedSource: string, current: PipeValue, scope: TemplateScope): unknown {
        const trimmed = seedSource.trim();
        const fullScope: TemplateScope = { ...scope, $: current };
        if (trimmed.includes('{{')) {
            return ResolveParams({ seed: trimmed }, fullScope).seed;
        }
        if (trimmed.startsWith('$')) {
            const values = GetValues(current, trimmed);
            if (values.length === 1) {
                return values[0];
            }
            if (values.length > 1) {
                return values;
            }
            return null;
        }
        if (trimmed in fullScope) {
            return fullScope[trimmed];
        }
        if (current !== null && typeof current === 'object') {
            const extracted = GetValue(current, trimmed);
            if (extracted !== undefined) {
                return extracted;
            }
        }
        return trimmed;
    }

    private async resolveGraphExpandSeeds(
        seedInput: unknown,
        graphNames: readonly string[],
        service: IGraphExpansionService | null,
        contextUser: UserInfo,
    ): Promise<GraphSeedNode[]> {
        if (seedInput == null) {
            return [];
        }
        const items = Array.isArray(seedInput) ? seedInput : [seedInput];
        const resolvedSeeds: GraphSeedNode[] = [];
        for (const item of items) {
            if (typeof item === 'string') {
                const queryText = item.trim();
                if (queryText.length > 0 && service) {
                    const seedsFromText = await service.ResolveSeeds(
                        queryText,
                        graphNames,
                        contextUser,
                        this.provider,
                        this.audienceReaders,
                    );
                    resolvedSeeds.push(...seedsFromText);
                }
            } else if (item !== null && typeof item === 'object') {
                const record = item as Record<string, unknown>;
                const entityName =
                    typeof record['EntityName'] === 'string'
                        ? record['EntityName']
                        : typeof record['entityName'] === 'string'
                          ? record['entityName']
                          : undefined;
                const recordId =
                    typeof record['RecordID'] === 'string'
                        ? record['RecordID']
                        : typeof record['recordId'] === 'string'
                          ? record['recordId']
                          : undefined;
                if (entityName && recordId) {
                    resolvedSeeds.push({
                        EntityName: entityName,
                        RecordID: recordId,
                        Title: typeof record['Title'] === 'string' ? record['Title'] : undefined,
                        SeedScore: typeof record['SeedScore'] === 'number' ? record['SeedScore'] : 1.0,
                    });
                }
            }
        }
        return resolvedSeeds;
    }

    /** Routes `graphExpand` through {@link CanonContextResolver} when enabled via the host flag or explicit override. */
    private async runGraphExpandViaCanonContextResolver(
        cfg: GraphExpandPipelineStage,
        seedInput: unknown,
        current: PipeValue,
        scope: TemplateScope,
        contextUser: UserInfo,
        defaultMaxNodes: number,
    ): Promise<StageOutcome> {
        const items = seedInput == null ? [] : Array.isArray(seedInput) ? seedInput : [seedInput];
        const textTerms: string[] = [];
        const recordSeeds: Array<{ EntityName: string; RecordID: string }> = [];
        for (const item of items) {
            if (typeof item === 'string' && item.trim().length > 0) {
                textTerms.push(item.trim());
            } else if (item !== null && typeof item === 'object') {
                const rec = item as Record<string, unknown>;
                const entityName =
                    typeof rec['EntityName'] === 'string'
                        ? rec['EntityName']
                        : typeof rec['entityName'] === 'string'
                          ? rec['entityName']
                          : undefined;
                const recordId =
                    typeof rec['RecordID'] === 'string'
                        ? rec['RecordID']
                        : typeof rec['recordId'] === 'string'
                          ? rec['recordId']
                          : undefined;
                if (entityName && recordId) {
                    recordSeeds.push({ EntityName: entityName, RecordID: recordId });
                }
            }
        }

        const resolved = await new CanonContextResolver().Resolve({
            Question: recordSeeds.length === 0 ? textTerms.join(' and ') : undefined,
            Terms: recordSeeds.length === 0 && textTerms.length > 0 ? textTerms : undefined,
            Seeds: recordSeeds.length > 0 ? recordSeeds : undefined,
            GraphNames: cfg.graphNames,
            MaxDepth: ClampGraphDepth(cfg.maxDepth),
            MaxNodes: ClampGraphMaxNodes(cfg.maxNodes, defaultMaxNodes),
            EdgeTypes: cfg.edgeTypeFilter,
            AudienceReaders: this.audienceReaders,
            ContextUser: contextUser,
            Provider: this.provider,
        });

        const formattedSubgraph: PipeValue = {
            graphNames: [...cfg.graphNames],
            promptText: resolved.PromptText,
            concepts: resolved.Concepts.map((c) => ({
                conceptId: c.ConceptID,
                name: c.Name,
                conceptType: c.ConceptType,
                status: c.Status,
                graphId: c.GraphID,
                graphName: c.GraphName,
                score: c.Score,
                citationToken: c.CitationToken,
            })),
            nodes: resolved.Subgraph.Nodes.map((n) => ({
                nodeId: n.Key,
                entityName: n.EntityName,
                recordId: n.RecordID,
                title: n.Label,
            })),
            edges: resolved.Subgraph.Edges.map((e) => ({
                fromNodeId: `${e.Source.EntityName}:${e.Source.RecordID}`,
                toNodeId: `${e.Target.EntityName}:${e.Target.RecordID}`,
                edgeType: e.TypeName,
                weight: e.Weight,
            })),
            answerability: {
                resolvedTerms: resolved.Answerability.ResolvedTerms.map((t) => ({
                    term: t.Term,
                    conceptId: t.ConceptID,
                    conceptName: t.ConceptName,
                    citationToken: t.CitationToken,
                    score: t.Score,
                })),
                ambiguousTerms: resolved.Answerability.AmbiguousTerms.map((a) => ({
                    term: a.Term,
                    candidateCount: a.Candidates.length,
                })),
                unknownTerms: [...resolved.Answerability.UnknownTerms],
                coverageScore: resolved.Answerability.CoverageScore,
            },
            // Finding 487 (D38): surface BudgetStats in pipeline stage output so caps are never silent.
            budgetStats: {
                totalItems: resolved.BudgetStats.TotalItems,
                totalChars: resolved.BudgetStats.TotalChars,
                droppedConcepts: resolved.BudgetStats.DroppedConcepts,
                droppedNotes: resolved.BudgetStats.DroppedNotes,
                droppedExamples: resolved.BudgetStats.DroppedExamples,
                droppedChunks: resolved.BudgetStats.DroppedChunks,
                duplicateConceptsCollapsed: resolved.BudgetStats.DuplicateConceptsCollapsed,
                itemsDroppedForBudget: resolved.BudgetStats.ItemsDroppedForBudget,
                charsLimitHit: resolved.BudgetStats.CharsLimitHit,
                capsHit: [...resolved.BudgetStats.CapsHit],
            },
        };

        scope[cfg.outputKey] = formattedSubgraph;
        const output: PipeValue =
            current !== null && typeof current === 'object' && !Array.isArray(current)
                ? { ...current, [cfg.outputKey]: formattedSubgraph }
                : { [cfg.outputKey]: formattedSubgraph };

        const label = cfg.id ? `graphExpand:${cfg.id}` : 'graphExpand';
        return {
            output,
            success: true,
            providerKind: 'Transform',
            toolName: label,
            preview: PreviewOf(formattedSubgraph),
        };
    }

    /** Run a sub-pipeline (map/let) with no top-level record-keeping; fails fast internally. */
    private async runStages(
        stages: PipelineStage[],
        initialValue: PipeValue,
        scope: TemplateScope,
    ): Promise<{ value: PipeValue; success: boolean; error?: string }> {
        let current = initialValue;
        scope['$'] = current;
        for (const stage of stages) {
            const outcome = await this.runStage(stage, current, scope);
            // Every sub-pipeline stage output is processed server-side and never surfaces to the
            // LLM directly (only the top-level final value does) — count it toward bytes saved.
            this.producedBytes += SizeOf(outcome.output);
            if (!outcome.success) {
                return { value: null, success: false, error: outcome.error };
            }
            current = outcome.output;
            scope['$'] = current;
        }
        return { value: current, success: true };
    }

    private failure(
        records: PipelineStepRecord[],
        zeroBasedIndex: number,
        toolName: string,
        inputSize: number,
        error: string | undefined,
    ): PipelineExecutionResult {
        const message =
            `Pipeline failed at stage ${zeroBasedIndex + 1} (${toolName}).\n` +
            `Upstream value size: ${inputSize} bytes\n` +
            `Error: ${error ?? 'unknown error'}`;
        return {
            success: false,
            finalOutput: null,
            steps: records,
            error: message,
            // 0-based to index straight into `steps` (steps[failedStepIndex] is the failing record).
            // The human-facing `message` above uses 1-based "stage N" since people count from 1.
            failedStepIndex: zeroBasedIndex,
            contextBytesSaved: this.computeSaved(null),
        };
    }

    /**
     * Bytes the LLM never saw: everything produced anywhere in the tree (top-level + every map/let
     * sub-pipeline stage) minus the single final value that is returned. Map/let internal fetches
     * (e.g. full pages fetched per element) are counted here, not just top-level stages.
     */
    private computeSaved(finalOutput: PipeValue): number {
        return Math.max(0, this.producedBytes - SizeOf(finalOutput));
    }
}

/** Whether a value is "no result" — empty array, empty string, or null. */
function isEmpty(v: PipeValue): boolean {
    if (v == null) return true;
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === 'string') return v.length === 0;
    return false;
}

/** An object with keys whose values are ALL null — a hollow row (e.g. `select`-ing absent fields). */
function isAllNullObject(v: PipeValue): boolean {
    return (
        v !== null &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.keys(v).length > 0 &&
        Object.values(v).every((x) => x == null)
    );
}

/** Degenerate = empty, OR a non-empty array whose every element is null / a hollow all-null object. */
function looksDegenerate(v: PipeValue): boolean {
    if (isEmpty(v)) return true;
    if (Array.isArray(v) && v.length > 0) {
        return v.every((el) => el == null || isAllNullObject(el));
    }
    return false;
}

/**
 * Self-correction hint for a stage that took a non-empty array and produced nothing useful — purely
 * informational, never alters execution. Two cases: (1) filtered down to empty (likely a wrong field
 * name / value casing → list the values present); (2) turned every element into null, the classic
 * `map` misuse (map REPLACES the stream with each iteration's final value — it does not add a field).
 */
function stageDegenerationHint(
    stage: PipelineStage,
    inputValue: PipeValue,
    output: PipeValue,
    toolName: string,
    oneBasedIndex: number,
): string | undefined {
    if (!Array.isArray(inputValue) || inputValue.length === 0) {
        return undefined;
    }
    if (isEmpty(output)) {
        return `Stage ${oneBasedIndex} ("${toolName}") ${DescribeEmptyMatch(inputValue)}`;
    }
    if (Array.isArray(output) && output.length > 0 && output.every((el) => el == null || isAllNullObject(el))) {
        const why =
            'map' in stage
                ? ' "map" REPLACES the array with each iteration\'s FINAL sub-stage value — it does NOT add a field to existing rows. Its last sub-stage returned null for every element. To add/keep fields, use select/groupBy directly; use map only for per-element actions.'
                : ' Check the field name/path — it resolved to null for every element (case-sensitive).';
        return `Stage ${oneBasedIndex} ("${toolName}") turned ${inputValue.length} item(s) into all-null.${why}`;
    }
    return undefined;
}

/** Best-effort verb label for a stage (for error messages). */
function stageVerb(stage: PipelineStage): string {
    if ('tool' in stage) return String(stage.tool);
    if ('map' in stage) return 'map';
    if ('let' in stage) return 'let';
    if ('graphExpand' in stage || stage.stageType === 'graphExpand') return 'graphExpand';
    const verbs = Object.keys(stage).filter((k) => !CONTROL_VERBS.has(k));
    return verbs[0] ?? 'unknown';
}
