/**
 * Lints the worked examples in the shipped `Graph Concept Extraction` prompt.
 *
 * Few-shot examples steer the model more than the rules around them, so a sloppy example teaches sloppy output.
 * Following Google LangExtract's prompt-alignment check, every example is held to what we ask of the model: each
 * `evidenceQuote` occurs verbatim in the example section, items appear in order of their quotes, and the output
 * passes the production validator with nothing rejected.
 *
 * Two further checks keep the examples from distorting evaluation: no example concept may share a name with a
 * gold-set concept, and no example section text may come from a gold-set guide. Otherwise a model copying an
 * example would score as recall.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    EXTRACTION_CONTENT_ITEM_ALIAS,
    EXTRACTION_SECTION_ALIAS,
    ParseModelJSONObject,
    ValidateModelExtractionOutput,
} from '../../graph/ModelExtractionOutputValidator.js';
import { KNOWN_GRAPH_EDGE_TYPES } from '../../ManagedPromptConceptSynthesizer.js';
import { REAL_DOCS_GOLD_CORPUS } from '../../evaluation/gold-set/RealDocsGoldCorpus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../../../../..');
const TEMPLATE_PATH = resolve(REPO_ROOT, 'metadata/prompts/templates/knowledge-hub/graph-concept-extraction.template.md');

/** The concept types seeded in `metadata/graph-concept-types`. */
const SHIPPED_CONCEPT_TYPES = ['Policy', 'Metric', 'Process', 'Role', 'Domain', 'Term', 'Custom'];

interface PromptExample {
    readonly SectionText: string;
    readonly OutputJSON: string;
}

function readExamples(): PromptExample[] {
    const template = readFileSync(TEMPLATE_PATH, 'utf8')
        .replace(/\{\{\s*CurrentSectionRef\s*\}\}/g, EXTRACTION_SECTION_ALIAS)
        .replace(/\{\{\s*CurrentContentItemRef\s*\}\}/g, EXTRACTION_CONTENT_ITEM_ALIAS);
    const blocks = [...template.matchAll(/<!-- example:begin -->([\s\S]*?)<!-- example:end -->/g)].map((m) => m[1]);
    return blocks.map((block) => {
        const text = /```text\n([\s\S]*?)\n```/.exec(block);
        const json = /```json\n([\s\S]*?)\n```/.exec(block);
        if (!text || !json) {
            throw new Error(`Prompt example is missing a \`\`\`text or \`\`\`json block:\n${block.slice(0, 200)}`);
        }
        return { SectionText: text[1], OutputJSON: json[1] };
    });
}

function validateExample(example: PromptExample) {
    return ValidateModelExtractionOutput(example.OutputJSON, {
        GraphID: 'graph-example',
        ContentItemID: 'item-example',
        ContentSourceID: 'source-example',
        SectionID: 'chunk-example',
        HeadingPath: null,
        AuthorityTier: null,
        AuthorityTierID: null,
        DocumentTags: [],
        ExistingConcepts: [],
        ConceptTypes: SHIPPED_CONCEPT_TYPES.map((name, i) => ({ ID: `ct-${i}`, Name: name, Rank: i })),
        GroundingTargets: [],
        EdgeTypeRules: KNOWN_GRAPH_EDGE_TYPES,
        SectionText: example.SectionText,
        RejectUngroundedEvidence: true,
    });
}

describe('Graph Concept Extraction prompt examples', () => {
    const examples = readExamples();

    it('includes at least one example with output and one with nothing to extract', () => {
        expect(examples.length).toBeGreaterThanOrEqual(2);
        const counts = examples.map((e) => (ParseModelJSONObject(e.OutputJSON)?.concepts as object[] | undefined)?.length ?? 0);
        expect(counts.some((n) => n > 0)).toBe(true);
        expect(counts.some((n) => n === 0)).toBe(true);
    });

    it('every example output passes the production validator with nothing rejected', () => {
        for (const example of examples) {
            const result = validateExample(example);
            expect(result.PayloadParsed).toBe(true);
            expect(result.Rejected).toEqual([]);
        }
    });

    it('every evidence quote occurs verbatim in its example section', () => {
        for (const example of examples) {
            const result = validateExample(example);
            for (const concept of result.Concepts) {
                expect(concept.Citations[0].Evidence?.Status, `concept '${concept.Name}'`).toBe('Exact');
            }
            for (const edge of result.Edges) {
                expect(edge.EvidenceQuote, `edge ${edge.EdgeTypeName}`).toBeTruthy();
                expect(example.SectionText.includes(edge.EvidenceQuote ?? ''), `edge quote '${edge.EvidenceQuote}'`).toBe(true);
            }
        }
    });

    it('lists concepts in the order their evidence appears in the section', () => {
        for (const example of examples) {
            const offsets = validateExample(example).Concepts.map((c) => c.Citations[0].Evidence?.StartOffset ?? -1);
            expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
        }
    });

    it('shares no concept name with the gold set, so a copied example cannot score as recall', () => {
        const goldNames = new Set(
            REAL_DOCS_GOLD_CORPUS.Documents.flatMap((d) => d.Concepts.flatMap((c) => [c.CanonicalName, ...c.Synonyms])).map((n) =>
                n.trim().toLowerCase(),
            ),
        );
        for (const example of examples) {
            for (const concept of validateExample(example).Concepts) {
                expect(goldNames.has(concept.Name.trim().toLowerCase()), `example concept '${concept.Name}'`).toBe(false);
            }
        }
    });

    it('takes no example text from a gold-set guide', () => {
        const goldPaths = [...new Set(REAL_DOCS_GOLD_CORPUS.Documents.map((d) => d.RepoRelativePath))];
        const goldText = goldPaths.map((p) => readFileSync(resolve(REPO_ROOT, p), 'utf8')).join('\n');
        for (const example of examples) {
            for (const sentence of example.SectionText.split(/(?<=[.!?])\s+/).filter((s) => s.length > 30)) {
                expect(goldText.includes(sentence), `example sentence found in a gold guide: '${sentence}'`).toBe(false);
            }
        }
    });
});
