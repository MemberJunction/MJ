/**
 * @fileoverview Two offline retrievers the benchmark compares, both deterministic and model-free:
 *
 * - {@link PassageSearchRetriever} ranks chunks by how many of the question's rarer words they share
 *   (BM25-style). It stands in for passage search: it sees text, not structure.
 * - {@link OutlineRetriever} ranks sections by matching the question against the outline only —
 *   heading paths, summaries and previews — the way a reader scans a table of contents.
 *
 * Neither is a production retriever; they bound what each kind of evidence can do on its own, so a
 * model-driven retriever (an agent with Get Document Outline and Read Document Section) has a floor to
 * beat. Both implement {@link IDocumentRetriever}, as such a retriever would.
 *
 * @module @memberjunction/content-pipeline
 */

import { UUIDMap } from '@memberjunction/global';
import type { DocumentOutlineSection } from '@memberjunction/content-pipeline-base';
import type { DocumentRetrievalCorpus, DocumentRetrievalQuestion, IDocumentRetriever, RetrievalHit } from './DocumentRetrievalTypes.js';

/** BM25 term-frequency saturation. */
const BM25_K1 = 1.2; // The usual BM25 default: a word's second occurrence counts, its tenth barely more
/** BM25 length normalization. */
const BM25_B = 0.75; // The usual BM25 default
/** How much more a heading word counts than a summary or preview word, for the outline retriever. */
const HEADING_WEIGHT = 2; // A heading names what a section is about; its preview only samples it

/** Words too common to tell sections apart. */
const STOP_WORDS = new Set(
    'a an and are as at be by can do does for from how i in is it its many may me must my of on or our should that the their them they this to was we what when where which who whom why will with within you your'.split(' '),
);

/** Lowercased words and numbers, without stop words. */
export function RetrievalTerms(text: string | null | undefined): string[] {
    return (text ?? '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 1 || /\d/.test(t))
        .filter((t) => !STOP_WORDS.has(t));
}

/** A small BM25 index over documents given as term lists. */
class TermIndex {
    private readonly docFrequency = new Map<string, number>();
    private readonly averageLength: number;

    public constructor(private readonly docs: readonly string[][]) {
        docs.forEach((terms) => new Set(terms).forEach((t) => this.docFrequency.set(t, (this.docFrequency.get(t) ?? 0) + 1)));
        this.averageLength = docs.reduce((n, d) => n + d.length, 0) / Math.max(docs.length, 1);
    }

    /** BM25 score of document `index` for the query terms. */
    public Score(index: number, query: readonly string[]): number {
        const terms = this.docs[index];
        const counts = new Map<string, number>();
        terms.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1));
        let score = 0;
        for (const term of new Set(query)) {
            const tf = counts.get(term) ?? 0;
            if (tf === 0) {
                continue;
            }
            const df = this.docFrequency.get(term) ?? 0;
            const idf = Math.log(1 + (this.docs.length - df + 0.5) / (df + 0.5));
            const norm = tf + BM25_K1 * (1 - BM25_B + (BM25_B * terms.length) / (this.averageLength || 1));
            score += (idf * tf * (BM25_K1 + 1)) / norm;
        }
        return score;
    }
}

/** The section each chunk belongs to. */
function sectionsByChunk(corpus: DocumentRetrievalCorpus): UUIDMap<DocumentOutlineSection> {
    const map = new UUIDMap<DocumentOutlineSection>();
    corpus.Outline.Sections.forEach((s) => s.ChunkIDs.forEach((id) => map.Set(id, s)));
    return map;
}

/** Passage search: the chunks sharing the most of the question's rarer words, one hit per section. */
export class PassageSearchRetriever implements IDocumentRetriever {
    public readonly Name = 'Search';

    public async Retrieve(question: DocumentRetrievalQuestion, corpus: DocumentRetrievalCorpus, k: number): Promise<RetrievalHit[]> {
        const index = new TermIndex(corpus.Chunks.map((c) => RetrievalTerms(c.Text)));
        const query = RetrievalTerms(question.Question);
        const sectionOf = sectionsByChunk(corpus);
        const ranked = corpus.Chunks.map((chunk, i) => ({ chunk, score: index.Score(i, query) }))
            .filter((r) => r.score > 0)
            .sort((a, b) => b.score - a.score || a.chunk.Sequence - b.chunk.Sequence);
        const hits: RetrievalHit[] = [];
        const seen = new Set<string>();
        for (const { chunk, score } of ranked) {
            const section = sectionOf.Get(chunk.ID);
            const key = (section?.SectionID ?? chunk.ID).toLowerCase();
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            hits.push({
                SectionID: section?.SectionID ?? chunk.ID,
                HeadingPath: corpus.HeadingPaths.Get(chunk.ID) ?? null,
                Pages: chunk.PageNumber != null ? [chunk.PageNumber] : [],
                ChunkIDs: [chunk.ID],
                Score: score,
            });
            if (hits.length >= k) {
                break;
            }
        }
        return hits;
    }
}

/** What {@link OutlineRetriever} reads besides each section's heading path. */
export interface OutlineRetrieverOptions {
    /** Read section summaries (default true). */
    UseSummaries?: boolean;
    /** Read section previews, the opening words of each section (default true). */
    UsePreviews?: boolean;
}

/**
 * Outline navigation: the sections whose heading path, summary and preview best match the question.
 * Turn summaries and previews off to measure what headings alone are worth.
 */
export class OutlineRetriever implements IDocumentRetriever {
    public readonly Name: string;
    private readonly useSummaries: boolean;
    private readonly usePreviews: boolean;

    public constructor(options: OutlineRetrieverOptions = {}) {
        this.useSummaries = options.UseSummaries !== false;
        this.usePreviews = options.UsePreviews !== false;
        this.Name = this.useSummaries || this.usePreviews ? 'Outline' : 'Outline (headings only)';
    }

    public async Retrieve(question: DocumentRetrievalQuestion, corpus: DocumentRetrievalCorpus, k: number): Promise<RetrievalHit[]> {
        const sections = corpus.Outline.Sections;
        const docs = sections.map((s) => {
            const heading = RetrievalTerms(s.HeadingPath ?? s.Title);
            return [
                ...Array.from({ length: HEADING_WEIGHT }, () => heading).flat(),
                ...(this.useSummaries ? RetrievalTerms(s.Summary) : []),
                ...(this.usePreviews ? RetrievalTerms(s.Preview) : []),
            ];
        });
        const index = new TermIndex(docs);
        const query = RetrievalTerms(question.Question);
        return sections
            .map((section, i) => ({ section, score: index.Score(i, query) }))
            .filter((r) => r.score > 0)
            .sort((a, b) => b.score - a.score || a.section.Number - b.section.Number)
            .slice(0, k)
            .map(({ section, score }) => ({
                SectionID: section.SectionID,
                HeadingPath: section.HeadingPath ?? (section.ChunkIDs[0] ? corpus.HeadingPaths.Get(section.ChunkIDs[0]) ?? null : null),
                Pages: pageRange(section.StartPage, section.EndPage),
                ChunkIDs: [...section.ChunkIDs],
                Score: score,
            }));
    }
}

/** Every page from start to end, or none. */
function pageRange(start: number | null, end: number | null): number[] {
    if (start === null) {
        return [];
    }
    const last = end ?? start;
    return Array.from({ length: last - start + 1 }, (_, i) => start + i);
}
