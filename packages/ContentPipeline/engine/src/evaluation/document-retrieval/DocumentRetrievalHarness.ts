/**
 * @fileoverview Runs the document retrieval benchmark: every retriever answers every question, each
 * answer is scored against the question's expected section and pages, and the totals are reported
 * side by side.
 *
 * @example
 * ```ts
 * const corpus = BuildDocumentRetrievalCorpus('Volunteer Handbook', chunkRows);
 * const report = await RunDocumentRetrievalBenchmark({
 *     Questions: questions,
 *     Corpus: corpus,
 *     Retrievers: [new PassageSearchRetriever(), new OutlineRetriever()],
 * });
 * console.log(FormatDocumentRetrievalReport(report));
 * ```
 *
 * @module @memberjunction/content-pipeline
 */

import { BuildDocumentOutline, BuildHeadingPaths } from '@memberjunction/content-pipeline-base';
import { ScoreDocumentRetrieval, SummarizeDocumentRetrieval } from './DocumentRetrievalScorer.js';
import type {
    DocumentRetrievalCorpus,
    DocumentRetrievalQuestion,
    DocumentRetrievalQuestionScore,
    DocumentRetrievalReport,
    IDocumentRetriever,
    RetrievalCorpusChunk,
} from './DocumentRetrievalTypes.js';

/** Hits each retriever returns per question, unless the caller says otherwise. */
export const DEFAULT_RETRIEVAL_K = 3; // A reader looks at the first few places, not the tenth

/** A document's chunks as a benchmark corpus: its outline and each chunk's heading path. */
export function BuildDocumentRetrievalCorpus(name: string, chunks: readonly RetrievalCorpusChunk[]): DocumentRetrievalCorpus {
    const ordered = [...chunks].sort((a, b) => a.Sequence - b.Sequence);
    return { Name: name, Chunks: ordered, Outline: BuildDocumentOutline(ordered), HeadingPaths: BuildHeadingPaths(ordered) };
}

/** What to benchmark. */
export interface DocumentRetrievalBenchmarkRequest {
    Questions: readonly DocumentRetrievalQuestion[];
    Corpus: DocumentRetrievalCorpus;
    Retrievers: readonly IDocumentRetriever[];
    /** Hits per question. Default {@link DEFAULT_RETRIEVAL_K}. */
    K?: number;
}

/** Run every retriever on every question and score the results. */
export async function RunDocumentRetrievalBenchmark(request: DocumentRetrievalBenchmarkRequest): Promise<DocumentRetrievalReport> {
    const k = request.K ?? DEFAULT_RETRIEVAL_K;
    const results: DocumentRetrievalReport['Results'] = [];
    for (const retriever of request.Retrievers) {
        const scores: DocumentRetrievalQuestionScore[] = [];
        for (const question of request.Questions) {
            const hits = (await retriever.Retrieve(question, request.Corpus, k)).slice(0, k);
            scores.push(ScoreDocumentRetrieval(question, hits, request.Corpus));
        }
        results.push({ Summary: SummarizeDocumentRetrieval(retriever.Name, request.Questions, scores), Questions: scores });
    }
    return { Document: request.Corpus.Name, K: k, Results: results };
}

/** Width of the report's retriever-name column. */
const RETRIEVER_COLUMN_WIDTH = 24; // Fits 'Outline (headings only)' and leaves a space

/** The report as a small text table, one row per retriever. */
export function FormatDocumentRetrievalReport(report: DocumentRetrievalReport): string {
    const pct = (n: number) => `${Math.round(n * 100)}%`.padStart(5);
    const lines = [
        `Document retrieval: '${report.Document}', k=${report.K}`,
        `${'Retriever'.padEnd(RETRIEVER_COLUMN_WIDTH)} Section@1  Section@k  MRR    Page@k  Answer@k`,
    ];
    for (const { Summary: s } of report.Results) {
        lines.push(
            `${s.Retriever.padEnd(RETRIEVER_COLUMN_WIDTH)} ${pct(s.SectionHitAt1)}      ${pct(s.SectionHitAtK)}      ${s.SectionMRR.toFixed(2)}  ${pct(s.PageHitAtK)}   ${pct(s.AnswerFoundAtK)}`,
        );
    }
    return lines.join('\n');
}
