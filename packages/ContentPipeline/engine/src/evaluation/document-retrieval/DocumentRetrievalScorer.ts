/**
 * @fileoverview Scores where retrievers say an answer is against where it really is: section rank, page
 * rank and whether the retrieved text holds the answer, per question and in total.
 *
 * @module @memberjunction/content-pipeline
 */

import { UUIDMap } from '@memberjunction/global';
import type {
    DocumentRetrievalCorpus,
    DocumentRetrievalQuestion,
    DocumentRetrievalQuestionScore,
    DocumentRetrievalSummary,
    RetrievalHit,
} from './DocumentRetrievalTypes.js';

/** Heading paths compared case- and spacing-insensitively (linear-time, no regex backtracking). */
export function NormalizeHeadingPath(path: string | null | undefined): string {
    return (path ?? '')
        .toLowerCase()
        .split('>')
        .map((segment) => segment.trim().split(/\s+/).filter(Boolean).join(' '))
        .join(' > ')
        .trim();
}

/** Score one question's hits. */
export function ScoreDocumentRetrieval(
    question: DocumentRetrievalQuestion,
    hits: readonly RetrievalHit[],
    corpus: DocumentRetrievalCorpus,
): DocumentRetrievalQuestionScore {
    const expectedPath = NormalizeHeadingPath(question.ExpectedSectionPath);
    const expectedPages = new Set(question.ExpectedPages);
    const sectionAt = hits.findIndex((h) => NormalizeHeadingPath(h.HeadingPath) === expectedPath);
    const pageAt = expectedPages.size === 0 ? -1 : hits.findIndex((h) => h.Pages.some((p) => expectedPages.has(p)));
    return {
        QuestionID: question.ID,
        SectionRank: sectionAt >= 0 ? sectionAt + 1 : null,
        PageRank: pageAt >= 0 ? pageAt + 1 : null,
        AnswerFound: question.AnswerContains ? HitsContain(hits, corpus, question.AnswerContains) : null,
        TopHeadingPath: hits[0]?.HeadingPath ?? null,
    };
}

/** True when the text of the hits' chunks contains `phrase` (case-insensitive). */
export function HitsContain(hits: readonly RetrievalHit[], corpus: DocumentRetrievalCorpus, phrase: string): boolean {
    const textByID = new UUIDMap<string>();
    corpus.Chunks.forEach((c) => textByID.Set(c.ID, c.Text));
    const wanted = phrase.toLowerCase().replace(/\s+/g, ' ');
    return hits.some((h) =>
        h.ChunkIDs.map((id) => textByID.Get(id) ?? '')
            .join(' ')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .includes(wanted),
    );
}

/** A retriever's totals over its question scores. */
export function SummarizeDocumentRetrieval(
    retriever: string,
    questions: readonly DocumentRetrievalQuestion[],
    scores: readonly DocumentRetrievalQuestionScore[],
): DocumentRetrievalSummary {
    const count = scores.length;
    const share = (n: number, of: number) => (of === 0 ? 0 : n / of);
    const withPages = questions.filter((q) => q.ExpectedPages.length > 0).map((q) => q.ID);
    const withAnswer = scores.filter((s) => s.AnswerFound !== null);
    return {
        Retriever: retriever,
        QuestionCount: count,
        SectionHitAt1: share(scores.filter((s) => s.SectionRank === 1).length, count),
        SectionHitAtK: share(scores.filter((s) => s.SectionRank !== null).length, count),
        SectionMRR: share(scores.reduce((sum, s) => sum + (s.SectionRank ? 1 / s.SectionRank : 0), 0), count),
        PageHitAtK: share(scores.filter((s) => withPages.includes(s.QuestionID) && s.PageRank !== null).length, withPages.length),
        AnswerFoundAtK: share(withAnswer.filter((s) => s.AnswerFound).length, withAnswer.length),
    };
}
