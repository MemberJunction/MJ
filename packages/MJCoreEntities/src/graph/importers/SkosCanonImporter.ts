/**
 * @fileoverview W3C SKOS taxonomy importer — first implementation of
 * {@link ICanonTaxonomyImporter} (Wave 8 Slice 8.1 & Decision D48).
 *
 * Supports:
 * - **SKOS JSON-LD** (`@graph` array or single `skos:Concept` / `Concept` document with
 *   `skos:prefLabel`, `skos:altLabel`, `skos:definition`, `skos:scopeNote`, `skos:broader`,
 *   `skos:narrower`, `skos:related`).
 * - **SKOS RDF/XML** (`<skos:Concept rdf:about="...">` elements with `<skos:prefLabel>`,
 *   `<skos:altLabel>`, `<skos:definition>`, `<skos:scopeNote>`, `<skos:broader rdf:resource="..."/>`,
 *   `<skos:narrower rdf:resource="..."/>`, `<skos:related rdf:resource="..."/>`).
 *
 * Maps SKOS concepts to `CanonImportConceptItem` (`ConceptType: 'Term'` by default, or valid
 * `mj:conceptType` when specified) and SKOS semantic relations to `Subsets` (`broader`/`narrower`)
 * and `RelatedTo` (`related`). Always runs through {@link RunCanonTaxonomyImport} (dry run by
 * default, `Proposed` rows through the ledger only).
 *
 * @module @memberjunction/core-entities
 */

import {
    NormalizeCanonConceptType,
    type CanonImportConceptItem,
    type CanonImportEdgeItem,
    type CanonImportValidationError,
    type CanonParsedImportModel,
    type ICanonTaxonomyImporter,
} from './CanonTaxonomyImporter';

export const SKOS_IMPORTER_FORMAT = 'SKOS';
export const SKOS_SPEC_VERSION = 'W3C-SKOS-2009';

interface SkosRawConcept {
    readonly Uri: string;
    readonly PrefLabel: string;
    readonly AltLabels: readonly string[];
    readonly Definition: string | null;
    readonly ScopeNote: string | null;
    readonly ConceptType: string | null;
    readonly BroaderUris: readonly string[];
    readonly NarrowerUris: readonly string[];
    readonly RelatedUris: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function extractStringValues(value: unknown): string[] {
    if (typeof value === 'string') {
        const t = value.trim();
        return t ? [t] : [];
    }
    if (Array.isArray(value)) {
        const out: string[] = [];
        for (const item of value) {
            out.push(...extractStringValues(item));
        }
        return out;
    }
    if (isRecord(value)) {
        if (typeof value['@value'] === 'string') {
            const t = value['@value'].trim();
            return t ? [t] : [];
        }
        if (typeof value.value === 'string') {
            const t = value.value.trim();
            return t ? [t] : [];
        }
    }
    return [];
}

function extractUriValues(value: unknown): string[] {
    if (typeof value === 'string') {
        const t = value.trim();
        return t ? [t] : [];
    }
    if (Array.isArray(value)) {
        const out: string[] = [];
        for (const item of value) {
            out.push(...extractUriValues(item));
        }
        return out;
    }
    if (isRecord(value)) {
        const id = value['@id'] ?? value.id ?? value.uri;
        if (typeof id === 'string' && id.trim()) {
            return [id.trim()];
        }
    }
    return [];
}

function getField(node: Record<string, unknown>, keys: readonly string[]): unknown {
    for (const key of keys) {
        if (key in node && node[key] !== undefined && node[key] !== null) {
            return node[key];
        }
    }
    return undefined;
}

function isSkosConceptNode(node: Record<string, unknown>): boolean {
    const rawType = node['@type'] ?? node.type;
    const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
    return types.some((t) => {
        if (typeof t !== 'string') return false;
        const lower = t.toLowerCase();
        return (
            lower === 'skos:concept' ||
            lower === 'concept' ||
            lower.endsWith('#concept') ||
            lower.endsWith('/concept')
        );
    });
}

function decodeXmlEntities(text: string): string {
    return text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&')
        .trim();
}

function parseSkosRdfXml(xml: string): {
    concepts: SkosRawConcept[];
    title: string | null;
    errors: CanonImportValidationError[];
} {
    const errors: CanonImportValidationError[] = [];
    const concepts: SkosRawConcept[] = [];

    const titleMatch = xml.match(/<(?:dc|dcterms|dct):title[^>]*>([\s\S]*?)<\/(?:dc|dcterms|dct):title>/i);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : null;

    const conceptBlockRegex = /<skos:Concept\b([^>]*)>([\s\S]*?)<\/skos:Concept>/gi;
    let match: RegExpExecArray | null = conceptBlockRegex.exec(xml);
    let idx = 0;

    while (match !== null) {
        idx += 1;
        const attrs = match[1] ?? '';
        const body = match[2] ?? '';
        const aboutMatch = attrs.match(/rdf:about\s*=\s*["']([^"']+)["']/i);
        const uri = aboutMatch ? aboutMatch[1].trim() : `urn:skos:concept:${idx}`;

        const readTagValues = (localName: string): string[] => {
            const re = new RegExp(`<skos:${localName}\\b[^>]*>([\\s\\S]*?)<\\/skos:${localName}>`, 'gi');
            const vals: string[] = [];
            let m: RegExpExecArray | null = re.exec(body);
            while (m !== null) {
                const decoded = decodeXmlEntities(m[1]);
                if (decoded) vals.push(decoded);
                m = re.exec(body);
            }
            return vals;
        };

        const readResourceRefs = (localName: string): string[] => {
            const re = new RegExp(`<skos:${localName}\\b[^>]*rdf:resource\\s*=\\s*["']([^"']+)["'][^>]*\\/?>`, 'gi');
            const refs: string[] = [];
            let m: RegExpExecArray | null = re.exec(body);
            while (m !== null) {
                const ref = m[1].trim();
                if (ref) refs.push(ref);
                m = re.exec(body);
            }
            return refs;
        };

        const prefLabels = readTagValues('prefLabel');
        if (prefLabels.length === 0) {
            errors.push({
                Path: `skos:Concept[${idx}] (${uri})`,
                Message: 'Missing required <skos:prefLabel> element.',
            });
        } else {
            const altLabels = readTagValues('altLabel');
            const definitions = readTagValues('definition');
            const scopeNotes = readTagValues('scopeNote');
            const mjTypeMatch = body.match(/<mj:conceptType[^>]*>([\s\S]*?)<\/mj:conceptType>/i);
            concepts.push({
                Uri: uri,
                PrefLabel: prefLabels[0],
                AltLabels: altLabels,
                Definition: definitions[0] ?? null,
                ScopeNote: scopeNotes[0] ?? null,
                ConceptType: mjTypeMatch ? decodeXmlEntities(mjTypeMatch[1]) : null,
                BroaderUris: readResourceRefs('broader'),
                NarrowerUris: readResourceRefs('narrower'),
                RelatedUris: readResourceRefs('related'),
            });
        }

        match = conceptBlockRegex.exec(xml);
    }

    if (concepts.length === 0 && errors.length === 0) {
        errors.push({
            Path: 'root',
            Message: 'No <skos:Concept> elements found in SKOS RDF/XML document.',
        });
    }

    return { concepts, title, errors };
}

function parseSkosJsonLd(doc: Record<string, unknown>): {
    concepts: SkosRawConcept[];
    title: string | null;
    errors: CanonImportValidationError[];
} {
    const errors: CanonImportValidationError[] = [];
    const concepts: SkosRawConcept[] = [];

    const titleVals = extractStringValues(
        getField(doc, ['dct:title', 'dcterms:title', 'dc:title', 'title', 'skos:prefLabel']),
    );
    const title = titleVals[0] ?? null;

    const rawNodes: unknown[] = Array.isArray(doc['@graph'])
        ? doc['@graph']
        : Array.isArray(doc.concepts)
          ? doc.concepts
          : [doc];

    for (let i = 0; i < rawNodes.length; i += 1) {
        const node = rawNodes[i];
        if (!isRecord(node)) {
            continue;
        }
        const hasType = '@type' in node || 'type' in node;
        if (hasType && !isSkosConceptNode(node)) {
            continue;
        }
        const prefLabels = extractStringValues(
            getField(node, ['skos:prefLabel', 'prefLabel', 'http://www.w3.org/2004/02/skos/core#prefLabel']),
        );
        const uri =
            (typeof node['@id'] === 'string' && node['@id'].trim()) ||
            (typeof node.id === 'string' && node.id.trim()) ||
            (typeof node.uri === 'string' && node.uri.trim()) ||
            `urn:skos:concept:${i + 1}`;

        if (prefLabels.length === 0) {
            if (isSkosConceptNode(node)) {
                errors.push({
                    Path: `@graph[${i}] (${uri})`,
                    Message: 'skos:Concept is missing required skos:prefLabel.',
                });
            }
            continue;
        }

        const altLabels = extractStringValues(
            getField(node, ['skos:altLabel', 'altLabel', 'http://www.w3.org/2004/02/skos/core#altLabel']),
        );
        const definitions = extractStringValues(
            getField(node, ['skos:definition', 'definition', 'http://www.w3.org/2004/02/skos/core#definition']),
        );
        const scopeNotes = extractStringValues(
            getField(node, ['skos:scopeNote', 'scopeNote', 'http://www.w3.org/2004/02/skos/core#scopeNote']),
        );
        const conceptTypeVals = extractStringValues(getField(node, ['mj:conceptType', 'conceptType']));

        concepts.push({
            Uri: uri,
            PrefLabel: prefLabels[0],
            AltLabels: altLabels,
            Definition: definitions[0] ?? null,
            ScopeNote: scopeNotes[0] ?? null,
            ConceptType: conceptTypeVals[0] ?? null,
            BroaderUris: extractUriValues(
                getField(node, ['skos:broader', 'broader', 'http://www.w3.org/2004/02/skos/core#broader']),
            ),
            NarrowerUris: extractUriValues(
                getField(node, ['skos:narrower', 'narrower', 'http://www.w3.org/2004/02/skos/core#narrower']),
            ),
            RelatedUris: extractUriValues(
                getField(node, ['skos:related', 'related', 'http://www.w3.org/2004/02/skos/core#related']),
            ),
        });
    }

    if (concepts.length === 0 && errors.length === 0) {
        errors.push({
            Path: 'root',
            Message: 'No valid skos:Concept entries with skos:prefLabel found in SKOS JSON-LD payload.',
        });
    }

    return { concepts, title, errors };
}

/** W3C SKOS implementation of {@link ICanonTaxonomyImporter}. */
export class SkosCanonImporter implements ICanonTaxonomyImporter {
    public readonly Format = SKOS_IMPORTER_FORMAT;
    public readonly SpecVersion = SKOS_SPEC_VERSION;
    public readonly DefaultTrustCeiling = 'Untrusted External' as const;

    public ParseAndValidate(rawInput: string | Record<string, unknown>): CanonParsedImportModel {
        let parsed: { concepts: SkosRawConcept[]; title: string | null; errors: CanonImportValidationError[] };

        if (typeof rawInput === 'string') {
            const trimmed = rawInput.trim();
            if (!trimmed) {
                return {
                    Format: this.Format,
                    SpecVersion: this.SpecVersion,
                    Concepts: [],
                    Edges: [],
                    Warnings: [],
                    ValidationErrors: [{ Path: 'root', Message: 'SKOS input payload is empty.' }],
                };
            }
            if (trimmed.startsWith('<')) {
                parsed = parseSkosRdfXml(trimmed);
            } else {
                try {
                    const obj: unknown = JSON.parse(trimmed);
                    if (!isRecord(obj)) {
                        return {
                            Format: this.Format,
                            SpecVersion: this.SpecVersion,
                            Concepts: [],
                            Edges: [],
                            Warnings: [],
                            ValidationErrors: [{ Path: 'root', Message: 'SKOS JSON-LD input must be a JSON object.' }],
                        };
                    }
                    parsed = parseSkosJsonLd(obj);
                } catch (err: unknown) {
                    return {
                        Format: this.Format,
                        SpecVersion: this.SpecVersion,
                        Concepts: [],
                        Edges: [],
                        Warnings: [],
                        ValidationErrors: [
                            {
                                Path: 'root',
                                Message: `Invalid SKOS JSON-LD: ${err instanceof Error ? err.message : String(err)}`,
                            },
                        ],
                    };
                }
            }
        } else if (isRecord(rawInput)) {
            parsed = parseSkosJsonLd(rawInput);
        } else {
            return {
                Format: this.Format,
                SpecVersion: this.SpecVersion,
                Concepts: [],
                Edges: [],
                Warnings: [],
                ValidationErrors: [{ Path: 'root', Message: 'SKOS input must be an object or JSON-LD/RDF-XML string.' }],
            };
        }

        if (parsed.errors.length > 0) {
            return {
                Format: this.Format,
                SpecVersion: this.SpecVersion,
                Title: parsed.title,
                Concepts: [],
                Edges: [],
                Warnings: [],
                ValidationErrors: parsed.errors,
            };
        }

        const uriToName = new Map<string, string>();
        const conceptItems: CanonImportConceptItem[] = [];
        const warnings: string[] = [];

        for (const c of parsed.concepts) {
            uriToName.set(c.Uri, c.PrefLabel);
            const descriptionParts = [c.Definition, c.ScopeNote].filter((s): s is string => Boolean(s));
            conceptItems.push({
                Name: c.PrefLabel,
                ConceptType: NormalizeCanonConceptType(c.ConceptType, 'Term'),
                Description: descriptionParts.length > 0 ? descriptionParts.join('\n\n') : null,
                Synonyms: c.AltLabels,
                ExternalUri: c.Uri,
            });
        }

        const edgeItems: CanonImportEdgeItem[] = [];
        const seenEdges = new Set<string>();
        const addEdge = (edgeTypeName: string, srcName: string, tgtName: string, relation: string): void => {
            if (srcName.toLowerCase() === tgtName.toLowerCase()) {
                return;
            }
            const k = `${edgeTypeName}|${srcName.toLowerCase()}|${tgtName.toLowerCase()}`;
            if (seenEdges.has(k)) {
                return;
            }
            seenEdges.add(k);
            edgeItems.push({
                EdgeTypeName: edgeTypeName,
                Source: { Kind: 'Concept', ConceptName: srcName },
                Target: { Kind: 'Concept', ConceptName: tgtName },
                Description: `Imported from SKOS ${relation} relation.`,
            });
        };

        for (const c of parsed.concepts) {
            for (const broaderUri of c.BroaderUris) {
                const parentName = uriToName.get(broaderUri);
                if (!parentName) {
                    warnings.push(`SKOS broader target '${broaderUri}' referenced by '${c.PrefLabel}' was not found in payload.`);
                    continue;
                }
                addEdge('Subsets', c.PrefLabel, parentName, 'skos:broader');
            }
            for (const narrowerUri of c.NarrowerUris) {
                const childName = uriToName.get(narrowerUri);
                if (!childName) {
                    warnings.push(`SKOS narrower target '${narrowerUri}' referenced by '${c.PrefLabel}' was not found in payload.`);
                    continue;
                }
                addEdge('Subsets', childName, c.PrefLabel, 'skos:narrower');
            }
            for (const relatedUri of c.RelatedUris) {
                const otherName = uriToName.get(relatedUri);
                if (!otherName) {
                    warnings.push(`SKOS related target '${relatedUri}' referenced by '${c.PrefLabel}' was not found in payload.`);
                    continue;
                }
                addEdge('RelatedTo', c.PrefLabel, otherName, 'skos:related');
            }
        }

        return {
            Format: this.Format,
            SpecVersion: this.SpecVersion,
            Title: parsed.title,
            Concepts: conceptItems,
            Edges: edgeItems,
            Warnings: warnings,
            ValidationErrors: [],
        };
    }
}
