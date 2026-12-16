/**
 * @fileoverview The document retrieval benchmark: its scorer, its two offline retrievers and the
 * harness. The corpus is built so each retriever has a question only it can answer: one whose words
 * appear only in a heading, and one whose words appear only in body text.
 */
import { describe, expect, it } from 'vitest';
import {
    BuildDocumentRetrievalCorpus,
    FormatDocumentRetrievalReport,
    NormalizeHeadingPath,
    OutlineRetriever,
    PassageSearchRetriever,
    RetrievalTerms,
    RunDocumentRetrievalBenchmark,
    ScoreDocumentRetrieval,
    type DocumentRetrievalQuestion,
    type RetrievalCorpusChunk,
} from '../../evaluation/document-retrieval/index.js';

const chunk = (id: string, seq: number, title: string | null, page: number, text: string, parent: string | null = null): RetrievalCorpusChunk => ({
    ID: id, Sequence: seq, SegmentTitle: title, ParentChunkID: parent, PageNumber: page, Description: null, Text: text,
});

/** Enough words that what follows falls outside a section's 240-character outline preview. */
const FILLER = 'Step through both basins on the way in and on the way out, every time, without exception. '.repeat(4);

const CORPUS = BuildDocumentRetrievalCorpus('Handbook', [
    chunk('C1', 1, 'Safety', 1, 'Safety\nRules for the floor.'),
    chunk('C2', 2, 'Footbaths', 1, `Footbaths\n${FILLER}Use a 1 to 32 dilution, refreshed every 4 hours.`, 'C1'),
    chunk('C3', 3, 'Power Outage Procedure', 2, 'Power Outage Procedure\nCall Marcus if the lights stay off.', 'C1'),
    chunk('C4', 4, 'Records', 3, 'Records\nHandoff logs are kept for 7 years.'),
]);

const Q_HEADING_ONLY: DocumentRetrievalQuestion = { ID: 'Q1', Question: 'What is the power outage procedure?', ExpectedSectionPath: 'Safety > Power Outage Procedure', ExpectedPages: [2] };
const Q_TEXT_ONLY: DocumentRetrievalQuestion = { ID: 'Q2', Question: 'What dilution is used, and how often is it refreshed?', ExpectedSectionPath: 'Safety > Footbaths', ExpectedPages: [1], AnswerContains: '1 to 32 dilution' };
const Q_BOTH: DocumentRetrievalQuestion = { ID: 'Q3', Question: 'How long are handoff records kept?', ExpectedSectionPath: 'Records', ExpectedPages: [3], AnswerContains: 'kept for 7 years' };

describe('RetrievalTerms', () => {
    it('lowercases, keeps numbers and drops stop words', () => {
        expect(RetrievalTerms('How long are the Handoff logs kept? 7 years')).toEqual(['long', 'handoff', 'logs', 'kept', '7', 'years']);
    });
});

describe('PassageSearchRetriever', () => {
    it('finds an answer by its body text, naming the chunk and its page', async () => {
        const hits = await new PassageSearchRetriever().Retrieve(Q_TEXT_ONLY, CORPUS, 3);
        expect(hits[0].HeadingPath).toBe('Safety > Footbaths');
        expect(hits[0].Pages).toEqual([1]);
        expect(hits[0].ChunkIDs).toEqual(['C2']);
    });
});

describe('OutlineRetriever', () => {
    it('finds a section by its heading and reports the section page range', async () => {
        const hits = await new OutlineRetriever().Retrieve(Q_HEADING_ONLY, CORPUS, 3);
        expect(hits[0].HeadingPath).toBe('Safety > Power Outage Procedure');
        expect(hits[0].Pages).toEqual([2]);
    });

    it('can read headings alone, which misses an answer only the section text names', async () => {
        const headingsOnly = new OutlineRetriever({ UseSummaries: false, UsePreviews: false });
        expect(headingsOnly.Name).toBe('Outline (headings only)');
        const hits = await headingsOnly.Retrieve({ ...Q_HEADING_ONLY, Question: 'Who do I call if the lights stay off?' }, CORPUS, 3);
        expect(hits.map((h) => h.HeadingPath)).not.toContain('Safety > Power Outage Procedure');
        const withPreviews = await new OutlineRetriever().Retrieve({ ...Q_HEADING_ONLY, Question: 'Who do I call if the lights stay off?' }, CORPUS, 3);
        expect(withPreviews[0].HeadingPath).toBe('Safety > Power Outage Procedure');
    });

    it('returns nothing it cannot ground: no shared words, no hits', async () => {
        const hits = await new OutlineRetriever().Retrieve({ ...Q_HEADING_ONLY, Question: 'zebra quokka' }, CORPUS, 3);
        expect(hits).toEqual([]);
    });
});

describe('ScoreDocumentRetrieval', () => {
    it('ranks the expected section and page, and checks the answer text', () => {
        const score = ScoreDocumentRetrieval(Q_BOTH, [
            { SectionID: 'C1', HeadingPath: 'Safety', Pages: [1], ChunkIDs: ['C1'], Score: 2 },
            { SectionID: 'C4', HeadingPath: ' records ', Pages: [3], ChunkIDs: ['C4'], Score: 1 },
        ], CORPUS);
        expect(score).toEqual({ QuestionID: 'Q3', SectionRank: 2, PageRank: 2, AnswerFound: true, TopHeadingPath: 'Safety' });
    });

    it('scores a miss as null ranks and no answer', () => {
        const score = ScoreDocumentRetrieval(Q_TEXT_ONLY, [], CORPUS);
        expect(score.SectionRank).toBeNull();
        expect(score.PageRank).toBeNull();
        expect(score.AnswerFound).toBe(false);
    });
});

describe('RunDocumentRetrievalBenchmark', () => {
    it('reports each retriever side by side, so their blind spots show', async () => {
        const report = await RunDocumentRetrievalBenchmark({
            Questions: [Q_HEADING_ONLY, Q_TEXT_ONLY, Q_BOTH],
            Corpus: CORPUS,
            Retrievers: [new PassageSearchRetriever(), new OutlineRetriever()],
            K: 1,
        });
        const byName = Object.fromEntries(report.Results.map((r) => [r.Summary.Retriever, r]));
        expect(byName.Search.Questions.map((q) => q.SectionRank)).toEqual([1, 1, 1]);
        expect(byName.Outline.Questions.map((q) => q.SectionRank)).toEqual([1, null, 1]);
        expect(byName.Outline.Summary.SectionHitAt1).toBeCloseTo(2 / 3);
        expect(byName.Search.Summary.AnswerFoundAtK).toBe(1);
        expect(FormatDocumentRetrievalReport(report)).toContain('Outline');
    });

    it('NormalizeHeadingPath collapses whitespace around separators in linear time without backtracking', () => {
        expect(NormalizeHeadingPath('  Safety\t>\t\tPower   Outage  ')).toBe('safety > power outage');
        expect(NormalizeHeadingPath('A>B>C')).toBe('a > b > c');
        expect(NormalizeHeadingPath(null)).toBe('');
        const pathological = `${'\t'.repeat(50_000)}Section`;
        expect(NormalizeHeadingPath(pathological)).toBe('section');
    });
});
