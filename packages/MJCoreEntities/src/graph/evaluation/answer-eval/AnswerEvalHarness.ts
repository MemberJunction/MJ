/**
 * @fileoverview Per-Graph Answer Evaluation Harness Runner (D35 / Slice 0.6).
 *
 * Orchestrates executing fixed per-graph question sets through either
 * {@link DeterministicFixtureAnswerDriver} or {@link LiveModelWeeklyAnswerDriver} in paired
 * Canon-ON and Canon-OFF modes, scoring every answer with {@link ScoreQuestionPair}, and
 * aggregating per-graph and corpus-wide Canon lift reports.
 *
 * @module @memberjunction/core-entities/graph/evaluation/answer-eval
 */

import { NormalizeUUID, UUIDSet } from '@memberjunction/global';
import { LiveModelWeeklyAnswerDriver } from './AnswerEvalDrivers';
import {
    BuildAnswerEvalRunReport,
    ResolveAnswerEvalScorerOptions,
    ScoreQuestionPair,
} from './AnswerEvalScorer';
import type {
    AnswerEvalCorpus,
    AnswerEvalQuestion,
    AnswerEvalRunReport,
    AnswerEvalScorerOptions,
    IAnswerEvaluationDriver,
    PerGraphAnswerEvalSet,
    QuestionPairScoreReport,
} from './AnswerEvalTypes';
import { ValidateAnswerEvalSet } from './UserCorrectionIngestor';

/** Default concurrency used when a driver does not declare a stricter concurrency limit. */
const DEFAULT_HARNESS_CONCURRENCY = 4; // Keeps deterministic async runs fast without unbounded Promise.all fan-out

/** Execution options for {@link AnswerEvalHarness.RunCorpus} and {@link AnswerEvalHarness.RunGraphSet}. */
export interface AnswerEvalRunOptions {
    /** Optional list of GraphIDs to evaluate; evaluates all graphs in the corpus when omitted. */
    readonly GraphIDs?: readonly string[];
    /** Optional rubric threshold/weight overrides. */
    readonly ScorerOptions?: AnswerEvalScorerOptions;
    /** Optional concurrency override (capped by driver `RecommendedConcurrency` if lower). */
    readonly Concurrency?: number;
    /** Optional deterministic timestamp override (`EvaluatedAtIso`). */
    readonly EvaluatedAtIso?: string;
}

interface ScheduledQuestionItem {
    readonly Index: number;
    readonly Question: AnswerEvalQuestion;
    readonly EvalSet: PerGraphAnswerEvalSet;
}

/**
 * Coordinates paired Canon-ON vs Canon-OFF answer evaluations across one or more semantic graphs.
 */
export class AnswerEvalHarness {
    private readonly driver: IAnswerEvaluationDriver;

    public constructor(driver: IAnswerEvaluationDriver) {
        this.driver = driver;
    }

    /** Evaluates a single {@link PerGraphAnswerEvalSet}. */
    public async RunGraphSet(
        evalSet: PerGraphAnswerEvalSet,
        options: AnswerEvalRunOptions = {},
    ): Promise<AnswerEvalRunReport> {
        const corpus: AnswerEvalCorpus = {
            SchemaVersion: evalSet.SchemaVersion,
            CorpusName: evalSet.GraphName,
            Version: evalSet.Version,
            Graphs: [evalSet],
        };
        return this.RunCorpus(corpus, options);
    }

    /** Evaluates all selected graphs in an {@link AnswerEvalCorpus}. */
    public async RunCorpus(
        corpus: AnswerEvalCorpus,
        options: AnswerEvalRunOptions = {},
    ): Promise<AnswerEvalRunReport> {
        const selectedGraphs = selectGraphs(corpus.Graphs, options.GraphIDs);
        for (const graphSet of selectedGraphs) {
            ValidateAnswerEvalSet(graphSet);
        }

        const graphDomains = new Map<string, string>();
        const scheduled: ScheduledQuestionItem[] = [];
        for (const graphSet of selectedGraphs) {
            graphDomains.set(NormalizeUUID(graphSet.GraphID), graphSet.Domain);
            for (const question of graphSet.Questions) {
                scheduled.push({
                    Index: scheduled.length,
                    Question: question,
                    EvalSet: graphSet,
                });
            }
        }

        if (this.driver instanceof LiveModelWeeklyAnswerDriver) {
            this.driver.ResetRunCounters();
            this.driver.ValidateRunBudget(scheduled.length);
        }

        const resolvedScorerOptions = ResolveAnswerEvalScorerOptions(options.ScorerOptions);
        const concurrency = resolveEffectiveConcurrency(this.driver, options.Concurrency);

        const scoredResults = new Array<QuestionPairScoreReport>(scheduled.length);
        await runWithBoundedConcurrency(scheduled, concurrency, async (item) => {
            const pair = await this.driver.EvaluateQuestionPair(item.Question, item.EvalSet);
            scoredResults[item.Index] = ScoreQuestionPair(
                item.Question,
                pair.CanonOn,
                pair.CanonOff,
                resolvedScorerOptions,
            );
        });

        return BuildAnswerEvalRunReport({
            CorpusName: corpus.CorpusName,
            CorpusVersion: corpus.Version,
            Provenance: corpus.Provenance,
            DriverName: this.driver.Name,
            Tier: this.driver.Tier,
            EvaluatedAtIso: options.EvaluatedAtIso ?? new Date().toISOString(),
            Options: resolvedScorerOptions,
            GraphDomains: graphDomains,
            QuestionPairs: scoredResults,
        });
    }
}

function selectGraphs(
    graphs: readonly PerGraphAnswerEvalSet[],
    graphIds: readonly string[] | undefined,
): readonly PerGraphAnswerEvalSet[] {
    if (!graphIds || graphIds.length === 0) {
        return graphs;
    }
    const allowedIds = new UUIDSet(graphIds);
    return graphs.filter((g) => allowedIds.Has(g.GraphID));
}

function resolveEffectiveConcurrency(
    driver: IAnswerEvaluationDriver,
    requested: number | undefined,
): number {
    const driverLimit =
        driver instanceof LiveModelWeeklyAnswerDriver
            ? driver.RecommendedConcurrency
            : DEFAULT_HARNESS_CONCURRENCY;
    if (requested === undefined) {
        return driverLimit;
    }
    const clampedRequested = Math.max(1, Math.floor(requested));
    return driver instanceof LiveModelWeeklyAnswerDriver
        ? Math.min(clampedRequested, driverLimit)
        : clampedRequested;
}

async function runWithBoundedConcurrency<T>(
    items: readonly T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
): Promise<void> {
    if (items.length === 0) {
        return;
    }
    let cursor = 0;
    const workerCount = Math.min(Math.max(1, concurrency), items.length);
    const runners = Array.from({ length: workerCount }, async () => {
        while (cursor < items.length) {
            const currentIndex = cursor++;
            await worker(items[currentIndex]);
        }
    });
    await Promise.all(runners);
}
