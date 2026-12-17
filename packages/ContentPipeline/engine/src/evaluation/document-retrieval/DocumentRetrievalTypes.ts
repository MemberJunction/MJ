/**
 * @fileoverview Types for the document retrieval benchmark: does a retriever find the section and the
 * pages that answer a question? It compares ways of finding an answer inside one long document —
 * passage search, outline navigation, or anything else that implements {@link IDocumentRetriever}.
 *
 * @module @memberjunction/content-pipeline
 */

import type { DocumentOutline, OutlineChunkRow } from '@memberjunction/content-pipeline-base';
import type { UUIDMap } from '@memberjunction/global';

/** A question about where an answer lives in a document. */
export interface DocumentRetrievalQuestion {
    ID: string;
    Question: string;
    /** The answer's section, as its heading path ("Volunteer Onboarding > Orientation Schedule"). */
    ExpectedSectionPath: string;
    /** The pages the answer is on. Empty for a document with no pages. */
    ExpectedPages: number[];
    /** A phrase the answer text contains, to check the retrieved text really holds it. */
    AnswerContains?: string;
}

/** A chunk of the document, with its text. */
export type RetrievalCorpusChunk = OutlineChunkRow & { Text: string };

/** The document a retriever searches: its chunks, its outline, and each chunk's heading path. */
export interface DocumentRetrievalCorpus {
    Name: string;
    Chunks: readonly RetrievalCorpusChunk[];
    Outline: DocumentOutline;
    /** Each chunk's heading path (a chunk under no heading has none). */
    HeadingPaths: UUIDMap<string>;
}

/** One place a retriever says the answer may be, best first. */
export interface RetrievalHit {
    /** The section's ID (its first chunk's ID). */
    SectionID: string;
    HeadingPath: string | null;
    Pages: number[];
    /** The chunks this hit points at; their text is what a reader would be shown. */
    ChunkIDs: string[];
    Score: number;
}

/** A way of finding an answer in a document. */
export interface IDocumentRetriever {
    /** A short name for reports ("Search", "Outline", "Outline + LLM"). */
    readonly Name: string;
    /** The `k` best places for the answer, best first. */
    Retrieve(question: DocumentRetrievalQuestion, corpus: DocumentRetrievalCorpus, k: number): Promise<RetrievalHit[]>;
}

/** How one retriever did on one question. */
export interface DocumentRetrievalQuestionScore {
    QuestionID: string;
    /** 1-based rank of the first hit in the expected section, or null when none of the k hits is. */
    SectionRank: number | null;
    /** 1-based rank of the first hit on an expected page, or null. Null too when the question has no pages. */
    PageRank: number | null;
    /** True when the text of the k hits contains the answer phrase; null when the question names none. */
    AnswerFound: boolean | null;
    /** The heading path of the top hit, for reading a report. */
    TopHeadingPath: string | null;
}

/** A retriever's totals over a question set. */
export interface DocumentRetrievalSummary {
    Retriever: string;
    QuestionCount: number;
    /** Share of questions whose top hit is the expected section. */
    SectionHitAt1: number;
    /** Share of questions with the expected section among the k hits. */
    SectionHitAtK: number;
    /** Mean of 1 / section rank (0 when missed). */
    SectionMRR: number;
    /** Share of questions with an expected page among the k hits, over questions that have pages. */
    PageHitAtK: number;
    /** Share of questions whose k hits contain the answer phrase, over questions that name one. */
    AnswerFoundAtK: number;
}

/** The benchmark's report. */
export interface DocumentRetrievalReport {
    Document: string;
    K: number;
    Results: { Summary: DocumentRetrievalSummary; Questions: DocumentRetrievalQuestionScore[] }[];
}
