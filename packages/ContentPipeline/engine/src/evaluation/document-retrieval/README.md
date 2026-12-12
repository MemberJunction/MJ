# Document Retrieval Benchmark (`@memberjunction/content-pipeline`)

Measures how well a retriever finds the place in one long document that answers a question: the right
section, the right pages, and text that actually contains the answer. It compares passage search over
chunks with navigation by the document's outline, and takes any other retriever that implements
`IDocumentRetriever`, such as an LLM that reads the outline and picks sections.

The benchmark runs offline. It needs a document's chunks (with their headings and pages) and a question
set; it calls no model and touches no database.

## What it measures

Each retriever returns up to `k` hits per question (`DEFAULT_RETRIEVAL_K` = 3), best first. A hit names a
section, its heading path, its pages and the chunks a reader would be shown. A question names the expected
section (`ExpectedSectionPath`, compared case- and spacing-insensitively by `NormalizeHeadingPath`), the
expected pages, and a phrase the answer contains (`AnswerContains`).

| Metric | Meaning |
|---|---|
| `SectionHitAt1` | Share of questions whose top hit is the expected section |
| `SectionHitAtK` | Share of questions with the expected section among the `k` hits |
| `SectionMRR` | Mean of 1 / rank of the first hit in the expected section (0 when missed) |
| `PageHitAtK` | Share of questions with an expected page among the `k` hits, over questions that have pages |
| `AnswerFoundAtK` | Share of questions whose `k` hits' text contains the answer phrase, over questions that name one |

## The baselines

| Retriever | `Name` | How it ranks |
|---|---|---|
| `PassageSearchRetriever` | `Search` | BM25 over chunk text (k1 1.2, b 0.75); one hit per section |
| `OutlineRetriever()` | `Outline` | BM25 over each outline section: its heading path (counted twice), its summary and its preview |
| `OutlineRetriever({ UseSummaries: false, UsePreviews: false })` | `Outline (headings only)` | BM25 over heading paths alone, to measure what headings are worth by themselves |

Both use the same tokenizer (`RetrievalTerms`: lowercase words and numbers, stop words dropped). They are lexical
stand-ins for the two ways an agent can look for an answer: search, or read the outline and open a section.

## Plugging in another retriever

Implement `IDocumentRetriever` and pass it next to the baselines:

```typescript
import {
    BuildDocumentRetrievalCorpus, DocumentRetrievalCorpus, DocumentRetrievalQuestion, IDocumentRetriever,
    OutlineRetriever, PassageSearchRetriever, RetrievalHit, RunDocumentRetrievalBenchmark,
    FormatDocumentRetrievalReport,
} from '@memberjunction/content-pipeline';

class LlmOutlineRetriever implements IDocumentRetriever {
    public readonly Name = 'Outline + LLM';
    public async Retrieve(question: DocumentRetrievalQuestion, corpus: DocumentRetrievalCorpus, k: number): Promise<RetrievalHit[]> {
        // Show the model corpus.Outline.Sections (titles, summaries, pages), ask for the k best sections,
        // and return them as RetrievalHit objects (SectionID, HeadingPath, Pages, ChunkIDs, Score).
        return [];
    }
}

const corpus = BuildDocumentRetrievalCorpus('Handbook', chunks); // chunks: OutlineChunkRow & { Text }
const report = await RunDocumentRetrievalBenchmark({
    Questions: questions,
    Corpus: corpus,
    Retrievers: [new PassageSearchRetriever(), new OutlineRetriever(), new LlmOutlineRetriever()],
});
console.log(FormatDocumentRetrievalReport(report));
```

`BuildDocumentRetrievalCorpus` sorts the chunks, builds the outline (`BuildDocumentOutline`) and each
chunk's heading path (`BuildHeadingPaths`) from `@memberjunction/content-pipeline-base`. No LLM retriever
ships yet; it is the next step.

## How it runs

- **Unit tests** (`src/__tests__/evaluation/DocumentRetrieval.test.ts`): the scorer, both baselines and the
  harness, over small in-memory documents.
  ```bash
  cd packages/ContentPipeline/engine
  pnpm vitest run src/__tests__/evaluation/DocumentRetrieval.test.ts
  ```
- **Integration** (`IT237 - Document Structure: Pages, Outlines and Sections`, check `DS6`): runs the three
  baselines at `k` = 3 over the chunks the pipeline actually extracted from the CWRS Volunteer and Facility
  Handbook, with the 12 questions in
  `metadata-optional/canon-eval-demo/documents/document-structure-questions-v1.json`. It first checks that
  every question's section exists, holds the answer phrase and covers the expected pages, then prints the
  report and asserts that `Search` finds every answer, that `Outline` finds every section, and that headings
  alone miss at least one.

## Measured results

IT237 DS6, 12 questions, `k` = 3:

| Retriever | Section@1 | Section@3 | MRR | Page@3 | Answer@3 |
|---|---|---|---|---|---|
| Search | 100% | 100% | 1.00 | 100% | 100% |
| Outline | 100% | 100% | 1.00 | 100% | 100% |
| Outline (headings only) | 67% | 83% | 0.74 | 83% | 83% |

The handbook's sections are short, so a section's preview covers nearly all of its text and `Outline` reads
almost what `Search` reads. These numbers show that headings alone are not enough and that previews and
summaries close the gap; they do not show outline navigation beating search. A document with long
sections, where previews cover a small part of the text, is the case that would tell them apart.
