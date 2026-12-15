/**
 * General-Purpose MJ Canon Emitter for DBAutoDoc (Project Scale Step 9 v1).
 *
 * Bridges DBAutoDoc's structured database discovery (`DatabaseDocumentation`) AND optional
 * unstructured institutional sources (Markdown docs, legacy Skip Notes, Ground-Truth Queries)
 * into idempotent, human-governed `CanonProposalLedger` drafts (`Status='Proposed'`, `Rank=20`)
 * plus plain, intuitive `OpenQuestions[]` that feed downstream agents (Skip / Betty) for natural
 * conversational resolution.
 *
 * Design principles:
 *   - Strictly human-governed: never auto-approves proposals to `Rank 10`.
 *   - Completely general-purpose: zero client/domain hardcoding; works on any SQL Server,
 *     PostgreSQL, MySQL, or Oracle database documented by DBAutoDoc.
 *   - Idempotent: re-running on the same inputs yields identical deterministic `ProposalKey`s.
 */

import type { ColumnDefinition, DatabaseDocumentation, TableDefinition } from '../types/state.js';
import { MemberColumns } from '../types/organic-keys.js';

export type UnstructuredSourceType = 'markdown_doc' | 'legacy_note' | 'ground_truth_query';

export interface UnstructuredCanonSource {
    sourceType: UnstructuredSourceType;
    sourceId: string;
    title: string;
    content: string;
    /** Optional SQL text when `sourceType === 'ground_truth_query'`. */
    sql?: string;
    /** Optional category path for GTQs (e.g. `'Finance/Dues'`). */
    categoryPath?: string;
}

export interface CanonProposalProvenance {
    sourceType: 'db_autodoc_table' | 'db_autodoc_column' | 'db_autodoc_organic_key' | 'db_autodoc_sample_query' | UnstructuredSourceType;
    sourceId: string;
    label: string;
    excerpt?: string;
}

export interface ProposedCanonConcept {
    proposalKey: string;
    conceptName: string;
    definition: string;
    domain?: string;
    suggestedSqlPredicate?: string;
    relatedTables: string[];
    status: 'Proposed';
    rank: 20;
    confidence: number;
    requiresHumanApproval: true;
    sourcedFrom: CanonProposalProvenance[];
}

export type ProposedCanonEdgeType = 'Describes' | 'Measures' | 'Preferred Over' | 'Related To';

export interface ProposedCanonEdge {
    proposalKey: string;
    edgeType: ProposedCanonEdgeType;
    fromLabel: string;
    toLabel: string;
    rationale: string;
    status: 'Proposed';
    rank: 20;
    confidence: number;
    requiresHumanApproval: true;
    sourcedFrom: CanonProposalProvenance[];
}

export type OpenQuestionCategory =
    | 'ambiguous-discriminator'
    | 'legacy-table-preference'
    | 'organic-join-bridge'
    | 'unmapped-business-term'
    | 'metric-definition-clarification';

export interface CanonOpenQuestion {
    questionId: string;
    category: OpenQuestionCategory;
    priority: 'high' | 'medium' | 'low';
    question: string;
    whyItMatters: string;
    candidateTarget: string;
    /** Plain exploratory seed compatible with Skip 7C's `HypothesisStore` (`isFact: false`). */
    hypothesisSeed: {
        isFact: false;
        statement: string;
        targetEntity: string;
        confidence: number;
    };
}

export interface CanonProposalBundle {
    databaseName: string;
    generatedAt: string;
    proposedConcepts: ProposedCanonConcept[];
    proposedEdges: ProposedCanonEdge[];
    openQuestions: CanonOpenQuestion[];
    summary: {
        structuredTablesScanned: number;
        unstructuredSourcesScanned: number;
        proposedConceptsCount: number;
        proposedEdgesCount: number;
        openQuestionsCount: number;
    };
}

export interface CanonEmitterOptions {
    /** Optional unstructured docs, legacy Notes, or GTQs to fuse with DBAutoDoc output. */
    unstructuredSources?: readonly UnstructuredCanonSource[];
    /** Optional deterministic timestamp override (useful for tests/snapshots). */
    nowIso?: string;
}

const LEGACY_TABLE_SUFFIX_RE = /^(.+?)[_\s-]?(legacy|old|archive|archived|bak|backup|v1|deprecated|staging)$/i;
const LEGACY_TABLE_PREFIX_RE = /^(legacy|old|archive|archived|bak|tmp|staging)[_\s-]?(.+)$/i;
const DISCRIMINATOR_COL_RE = /(status|type|kind|category|tier|class|flag|is_?active|is_?deleted|is_?void|is_?test|is_?virtual|is_?edp|is_?precon)/i;

function slugify(input: string): string {
    return input
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 96);
}

function tableKey(schemaName: string, tableName: string): string {
    return `${schemaName}.${tableName}`;
}

function getColumnValues(col: ColumnDefinition): string[] {
    const raw: unknown[] = [];
    if (Array.isArray(col.possibleValues)) {
        for (const v of col.possibleValues) {
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                raw.push(String(v));
            } else if (v && typeof v === 'object' && 'value' in v) {
                raw.push(String((v as { value: unknown }).value));
            }
        }
    }
    if (Array.isArray(col.valueListVerdict?.values)) {
        for (const v of col.valueListVerdict.values) {
            if (typeof v === 'string' && v.trim()) raw.push(v);
        }
    }
    if (col.statistics?.sampleValues && Array.isArray(col.statistics.sampleValues)) {
        for (const sv of col.statistics.sampleValues) {
            if (sv != null) raw.push(String(sv));
        }
    }
    return [...new Set(raw.map((x) => String(x).trim()).filter(Boolean))].slice(0, 12);
}

/**
 * Emits idempotent MJ Canon proposals (`Status='Proposed'`, `Rank=20`) and plain `OpenQuestions[]`
 * from a DBAutoDoc `DatabaseDocumentation` object + optional unstructured docs/notes/GTQs.
 */
export class CanonEmitter {
    public Emit(doc: DatabaseDocumentation, options: CanonEmitterOptions = {}): CanonProposalBundle {
        const nowIso = options.nowIso ?? new Date().toISOString();
        const unstructured = options.unstructuredSources ?? [];

        const conceptsByKey = new Map<string, ProposedCanonConcept>();
        const edgesByKey = new Map<string, ProposedCanonEdge>();
        const questionsById = new Map<string, CanonOpenQuestion>();

        const addConcept = (c: ProposedCanonConcept): void => {
            const existing = conceptsByKey.get(c.proposalKey);
            if (!existing) {
                conceptsByKey.set(c.proposalKey, c);
                return;
            }
            existing.relatedTables = [...new Set([...existing.relatedTables, ...c.relatedTables])];
            existing.sourcedFrom = [...existing.sourcedFrom, ...c.sourcedFrom];
            if (!existing.suggestedSqlPredicate && c.suggestedSqlPredicate) {
                existing.suggestedSqlPredicate = c.suggestedSqlPredicate;
            }
            existing.confidence = Math.max(existing.confidence, c.confidence);
        };

        const addEdge = (e: ProposedCanonEdge): void => {
            if (!edgesByKey.has(e.proposalKey)) {
                edgesByKey.set(e.proposalKey, e);
            }
        };

        const addQuestion = (q: CanonOpenQuestion): void => {
            if (!questionsById.has(q.questionId)) {
                questionsById.set(q.questionId, q);
            }
        };

        // Index all tables across schemas for fast matching and legacy-pair detection
        const allTables: Array<{ schema: string; table: TableDefinition; qualified: string; domain?: string }> = [];
        const tablesByLowerName = new Map<string, { schema: string; table: TableDefinition; qualified: string }>();

        for (const schema of doc.schemas ?? []) {
            const domain = schema.businessDomains?.[0] ?? doc.seedContext?.businessDomains?.[0];
            for (const table of schema.tables ?? []) {
                const qualified = tableKey(schema.name, table.name);
                allTables.push({ schema: schema.name, table, qualified, domain });
                tablesByLowerName.set(table.name.toLowerCase(), { schema: schema.name, table, qualified });
            }
        }

        // 1. Structured DB tables -> Entity concepts + Describes edges + Enum/Discriminator OpenQuestions
        for (const entry of allTables) {
            const { table, qualified, domain } = entry;
            const desc = (table.userDescription || table.description || '').trim();
            const conceptName = humanizeTableName(table.name);
            const cKey = `concept:entity:${slugify(qualified)}`;

            addConcept({
                proposalKey: cKey,
                conceptName,
                definition:
                    desc ||
                    `Core entity backed by \`${qualified}\` (${table.rowCount.toLocaleString()} rows, ${table.columns.length} columns).`,
                ...(domain ? { domain } : {}),
                relatedTables: [qualified],
                status: 'Proposed',
                rank: 20,
                confidence: desc ? 0.8 : 0.55,
                requiresHumanApproval: true,
                sourcedFrom: [
                    {
                        sourceType: 'db_autodoc_table',
                        sourceId: qualified,
                        label: qualified,
                        ...(desc ? { excerpt: desc.slice(0, 180) } : {}),
                    },
                ],
            });

            addEdge({
                proposalKey: `edge:describes:${slugify(conceptName)}:${slugify(qualified)}`,
                edgeType: 'Describes',
                fromLabel: conceptName,
                toLabel: qualified,
                rationale: `DBAutoDoc mapped business entity "${conceptName}" to table \`${qualified}\`.`,
                status: 'Proposed',
                rank: 20,
                confidence: 0.85,
                requiresHumanApproval: true,
                sourcedFrom: [{ sourceType: 'db_autodoc_table', sourceId: qualified, label: qualified }],
            });

            // 1a. Detect legacy / archive table pairs -> Preferred Over proposal + OpenQuestion
            const legacyBase = extractBaseNameFromLegacy(table.name);
            if (legacyBase) {
                const preferred = tablesByLowerName.get(legacyBase.toLowerCase());
                if (preferred && preferred.qualified !== qualified) {
                    addEdge({
                        proposalKey: `edge:preferred-over:${slugify(preferred.qualified)}:${slugify(qualified)}`,
                        edgeType: 'Preferred Over',
                        fromLabel: preferred.qualified,
                        toLabel: qualified,
                        rationale: `Table \`${qualified}\` appears to be an archive/legacy counterpart of \`${preferred.qualified}\`.`,
                        status: 'Proposed',
                        rank: 20,
                        confidence: 0.78,
                        requiresHumanApproval: true,
                        sourcedFrom: [{ sourceType: 'db_autodoc_table', sourceId: qualified, label: qualified }],
                    });
                    addQuestion({
                        questionId: `q:legacy:${slugify(qualified)}`,
                        category: 'legacy-table-preference',
                        priority: 'high',
                        question: `Should reporting queries always prefer \`${preferred.qualified}\` over \`${qualified}\`?`,
                        whyItMatters: `Preventing agents from querying legacy/archive table \`${qualified}\` avoids stale or duplicate counts.`,
                        candidateTarget: qualified,
                        hypothesisSeed: {
                            isFact: false,
                            statement: `\`${preferred.qualified}\` is preferred over legacy table \`${qualified}\` for standard reporting.`,
                            targetEntity: qualified,
                            confidence: 0.78,
                        },
                    });
                }
            }

            // 1b. Detect discriminator / status / flag columns with multiple values -> OpenQuestions
            for (const col of table.columns ?? []) {
                if (!DISCRIMINATOR_COL_RE.test(col.name)) continue;
                const values = getColumnValues(col);
                const colDesc = (col.userDescription || col.description || '').trim();
                const isEnumLike =
                    values.length >= 2 ||
                    col.valueListVerdict?.isEnum === true ||
                    /^is_?/i.test(col.name);
                if (!isEnumLike) continue;
                // Only raise an open question when no explicit inclusion/exclusion policy is documented yet
                const alreadySpecifiesDefault = /\b(exclude|only\s+include|default\s+filter|standard\s+reporting)\b/i.test(colDesc);
                if (!alreadySpecifiesDefault) {
                    const valsText = values.length > 0 ? ` (${values.slice(0, 6).join(', ')})` : '';
                    addQuestion({
                        questionId: `q:disc:${slugify(qualified)}:${slugify(col.name)}`,
                        category: 'ambiguous-discriminator',
                        priority: table.rowCount >= 1_000 ? 'high' : 'medium',
                        question: `In \`${qualified}\`, which values of \`${col.name}\`${valsText} should be included or excluded in standard KPI totals?`,
                        whyItMatters: `Undocumented status/type/flag columns are the #1 cause of inflated or mismatched metric totals across BI reports.`,
                        candidateTarget: `${qualified}.${col.name}`,
                        hypothesisSeed: {
                            isFact: false,
                            statement: `\`${qualified}.${col.name}\`${valsText} likely requires a default inclusion/exclusion rule in standard reporting.`,
                            targetEntity: qualified,
                            confidence: 0.65,
                        },
                    });
                }
            }
        }

        // 2. DBAutoDoc Organic Key Clusters (non-FK statistical bridges) -> Related To + OpenQuestion
        for (const cluster of doc.organicKeyClusters ?? []) {
            const members = cluster.members ?? [];
            if (members.length < 2) continue;
            const anchor = members[0];
            const anchorCols = MemberColumns(anchor);
            const anchorQual = tableKey(anchor.schema, anchor.table);
            for (let i = 1; i < members.length; i++) {
                const other = members[i];
                const otherCols = MemberColumns(other);
                const otherQual = tableKey(other.schema, other.table);
                const clusterLabel = cluster.concept || anchorCols.join('_');
                const edgeKey = `edge:organic:${slugify(anchorQual)}:${slugify(otherQual)}:${slugify(clusterLabel)}`;
                addEdge({
                    proposalKey: edgeKey,
                    edgeType: 'Related To',
                    fromLabel: anchorQual,
                    toLabel: otherQual,
                    rationale: `DBAutoDoc organic key cluster "${clusterLabel}" links \`${anchorQual}(${anchorCols.join(', ')})\` <-> \`${otherQual}(${otherCols.join(', ')})\`.`,
                    status: 'Proposed',
                    rank: 20,
                    confidence: cluster.confidence ?? 0.65,
                    requiresHumanApproval: true,
                    sourcedFrom: [
                        {
                            sourceType: 'db_autodoc_organic_key',
                            sourceId: cluster.id,
                            label: clusterLabel,
                        },
                    ],
                });
                addQuestion({
                    questionId: `q:organic:${slugify(anchorQual)}:${slugify(otherQual)}`,
                    category: 'organic-join-bridge',
                    priority: 'medium',
                    question: `Is the non-FK key match between \`${anchorQual}.${anchorCols.join(',')}\` and \`${otherQual}.${otherCols.join(',')}\` a valid join path?`,
                    whyItMatters: `No declared foreign key exists; confirming this bridge unlocks cross-table joins safely.`,
                    candidateTarget: `${anchorQual} <-> ${otherQual}`,
                    hypothesisSeed: {
                        isFact: false,
                        statement: `\`${anchorQual}\` joins to \`${otherQual}\` via organic key (${anchorCols.join(', ')} = ${otherCols.join(', ')}).`,
                        targetEntity: anchorQual,
                        confidence: cluster.confidence ?? 0.65,
                    },
                });
            }
        }

        // 3. DBAutoDoc Sample Queries -> Measures edges
        for (const sq of doc.sampleQueries?.queries ?? []) {
            const primary = sq.primaryEntities?.[0];
            if (!primary) continue;
            const targetQual = `${primary.schema}.${primary.table}`;
            addEdge({
                proposalKey: `edge:measures:sample:${slugify(sq.name)}:${slugify(targetQual)}`,
                edgeType: 'Measures',
                fromLabel: sq.name,
                toLabel: targetQual,
                rationale: sq.description || `DBAutoDoc sample query "${sq.name}" measures \`${targetQual}\`.`,
                status: 'Proposed',
                rank: 20,
                confidence: sq.validated ? 0.85 : 0.7,
                requiresHumanApproval: true,
                sourcedFrom: [
                    {
                        sourceType: 'db_autodoc_sample_query',
                        sourceId: sq.id,
                        label: sq.name,
                    },
                ],
            });
        }

        // 4. Unstructured Sources (Markdown Docs, Legacy Skip Notes, Ground-Truth Queries)
        for (const src of unstructured) {
            const extracted = extractTermsFromUnstructuredSource(src, allTables);
            for (const item of extracted) {
                const cKey = `concept:doc:${slugify(item.term)}`;
                addConcept({
                    proposalKey: cKey,
                    conceptName: item.term,
                    definition: item.definition,
                    ...(item.sqlPredicate ? { suggestedSqlPredicate: item.sqlPredicate } : {}),
                    relatedTables: item.matchedTables,
                    status: 'Proposed',
                    rank: 20,
                    confidence: item.matchedTables.length > 0 ? 0.82 : 0.58,
                    requiresHumanApproval: true,
                    sourcedFrom: [
                        {
                            sourceType: src.sourceType,
                            sourceId: src.sourceId,
                            label: src.title,
                            excerpt: item.definition.slice(0, 180),
                        },
                    ],
                });

                for (const tbl of item.matchedTables) {
                    addEdge({
                        proposalKey: `edge:${src.sourceType === 'ground_truth_query' ? 'measures' : 'describes'}:${slugify(item.term)}:${slugify(tbl)}`,
                        edgeType: src.sourceType === 'ground_truth_query' ? 'Measures' : 'Describes',
                        fromLabel: item.term,
                        toLabel: tbl,
                        rationale: `Extracted from ${src.sourceType} "${src.title}".`,
                        status: 'Proposed',
                        rank: 20,
                        confidence: 0.8,
                        requiresHumanApproval: true,
                        sourcedFrom: [{ sourceType: src.sourceType, sourceId: src.sourceId, label: src.title }],
                    });
                }

                // If a business term in a doc/note matches NO table in the database, surface a crisp OpenQuestion!
                if (item.matchedTables.length === 0) {
                    addQuestion({
                        questionId: `q:unmapped:${slugify(item.term)}`,
                        category: 'unmapped-business-term',
                        priority: 'high',
                        question: `Which table(s) and filter rules implement "${item.term}" (cited in "${src.title}")?`,
                        whyItMatters: `Unmapped organizational terms cause agents to guess schema tables or invent incompatible filters.`,
                        candidateTarget: item.term,
                        hypothesisSeed: {
                            isFact: false,
                            statement: `"${item.term}" is defined in "${src.title}" as "${item.definition.slice(0, 120)}" but is not yet bound to a schema table.`,
                            targetEntity: item.term,
                            confidence: 0.55,
                        },
                    });
                }
            }
        }

        const proposedConcepts = [...conceptsByKey.values()];
        const proposedEdges = [...edgesByKey.values()];
        const openQuestions = [...questionsById.values()].sort((a, b) => {
            const p = (x: CanonOpenQuestion['priority']) => (x === 'high' ? 0 : x === 'medium' ? 1 : 2);
            return p(a.priority) - p(b.priority) || a.questionId.localeCompare(b.questionId);
        });

        return {
            databaseName: doc.database?.name || 'UnknownDatabase',
            generatedAt: nowIso,
            proposedConcepts,
            proposedEdges,
            openQuestions,
            summary: {
                structuredTablesScanned: allTables.length,
                unstructuredSourcesScanned: unstructured.length,
                proposedConceptsCount: proposedConcepts.length,
                proposedEdgesCount: proposedEdges.length,
                openQuestionsCount: openQuestions.length,
            },
        };
    }
}

/** Renders a human-friendly SME review packet for a `CanonProposalBundle`. */
export function RenderCanonProposalMarkdown(bundle: CanonProposalBundle): string {
    const s = bundle.summary;
    const lines: string[] = [
        `# MJ Canon Proposal Bundle — ${bundle.databaseName}`,
        '',
        `Generated: \`${bundle.generatedAt}\` · Tables Scanned: **${s.structuredTablesScanned}** · Unstructured Sources: **${s.unstructuredSourcesScanned}**`,
        `Proposed Concepts: **${s.proposedConceptsCount}** (Rank 20, pending review) · Proposed Edges: **${s.proposedEdgesCount}** · Open Questions: **${s.openQuestionsCount}**`,
        '',
        '## Proposed Concepts (Requires Human Approval)',
        '',
        ...bundle.proposedConcepts.map((c) => {
            const pred = c.suggestedSqlPredicate ? ` | SQL: \`${c.suggestedSqlPredicate}\`` : '';
            const tables = c.relatedTables.length > 0 ? ` [${c.relatedTables.join(', ')}]` : ' [unmapped]';
            return `- **${c.conceptName}**${tables}: ${c.definition}${pred}`;
        }),
        '',
        '## Proposed Relationships',
        '',
        ...bundle.proposedEdges.map(
            (e) => `- \`${e.fromLabel}\` —[${e.edgeType}]→ \`${e.toLabel}\` (${e.rationale})`,
        ),
        '',
        '## Open Questions for SME / Conversational Resolution',
        '',
        ...bundle.openQuestions.map(
            (q, i) => `${i + 1}. **[${q.priority.toUpperCase()} / ${q.category}]** ${q.question}\n   - _Why it matters:_ ${q.whyItMatters}`,
        ),
    ];
    return lines.join('\n');
}

function humanizeTableName(name: string): string {
    return name
        .replace(/^vw/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim();
}

function extractBaseNameFromLegacy(name: string): string | null {
    const suf = name.match(LEGACY_TABLE_SUFFIX_RE);
    if (suf && suf[1].length >= 3) return suf[1];
    const pre = name.match(LEGACY_TABLE_PREFIX_RE);
    if (pre && pre[2].length >= 3) return pre[2];
    return null;
}

interface ExtractedUnstructuredTerm {
    term: string;
    definition: string;
    sqlPredicate?: string;
    matchedTables: string[];
}

function matchMentionedTables(
    text: string,
    allTables: ReadonlyArray<{ schema: string; table: TableDefinition; qualified: string }>,
): string[] {
    const lower = text.toLowerCase();
    const matched: string[] = [];
    for (const t of allTables) {
        const tblLower = t.table.name.toLowerCase();
        const singular = tblLower.endsWith('s') && tblLower.length > 4 ? tblLower.slice(0, -1) : tblLower;
        const qualLower = t.qualified.toLowerCase();
        if (
            lower.includes(qualLower) ||
            new RegExp(`\\b${escapeRe(tblLower)}\\b`, 'i').test(lower) ||
            new RegExp(`\\b${escapeRe(singular)}\\b`, 'i').test(lower)
        ) {
            matched.push(t.qualified);
        }
    }
    return [...new Set(matched)];
}

function extractWherePredicate(sql?: string): string | undefined {
    if (!sql) return undefined;
    const m = sql.match(/\bWHERE\b([\s\S]+?)(?:\bGROUP\s+BY\b|\bORDER\s+BY\b|\bHAVING\b|;|$)/i);
    return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 240) : undefined;
}

function extractTermsFromUnstructuredSource(
    src: UnstructuredCanonSource,
    allTables: ReadonlyArray<{ schema: string; table: TableDefinition; qualified: string }>,
): ExtractedUnstructuredTerm[] {
    if (src.sourceType === 'ground_truth_query') {
        const combined = `${src.title} ${src.content} ${src.sql ?? ''}`;
        return [
            {
                term: src.title.trim(),
                definition: src.content.trim() || `Ground-truth query "${src.title}".`,
                sqlPredicate: extractWherePredicate(src.sql),
                matchedTables: matchMentionedTables(combined, allTables),
            },
        ];
    }

    const results: ExtractedUnstructuredTerm[] = [];
    const lines = src.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
        // Match `- **Term**: Definition`, `**Term** - Definition`, or `Term: Definition`
        const m = line.match(/^(?:[-*]\s+)?(?:\*\*([^*]{2,64})\*\*|([A-Z][A-Za-z0-9\s/&-]{2,50}))\s*[:—-]\s+(.{8,})$/);
        if (!m) continue;
        const term = (m[1] || m[2] || '').trim();
        const definition = m[3].trim();
        if (!term || /^(note|example|warning|source|http)/i.test(term)) continue;
        const inlineSqlMatch = definition.match(/`([^`]+(?:=|<>|!=|IN|IS\s+NOT\s+NULL)[^`]*)`/i);
        results.push({
            term,
            definition,
            sqlPredicate: inlineSqlMatch?.[1]?.trim(),
            matchedTables: matchMentionedTables(`${term} ${definition}`, allTables),
        });
    }

    // Fallback for a single-paragraph legacy Skip Note without explicit "Term: Definition" syntax
    if (results.length === 0 && src.content.trim().length >= 8) {
        results.push({
            term: src.title.trim(),
            definition: src.content.trim(),
            matchedTables: matchMentionedTables(`${src.title} ${src.content}`, allTables),
        });
    }

    return results;
}

function escapeRe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
