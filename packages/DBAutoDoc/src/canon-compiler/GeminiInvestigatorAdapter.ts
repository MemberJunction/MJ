/**
 * Step 9 v2: Generalized Zero-PII Gemini Adapter for AI Pattern-Recognition Graph Refinement
 * and Recursive AI Structural Investigation (`GeminiInvestigatorAdapter.ts`).
 *
 * Strictly zero domain hardcoding — prompts express pure first-principles data architecture &
 * epistemic delineation (`K` vs `UK_local` vs `UK_valley` vs `E`).
 * Every SQL probe proposed by the model is still mechanically gated by `SafeAggregateSqlSandbox`
 * and every synthesized finding is mechanically gated by §0 `EpistemicSanitizer`!
 */

import type {
    AggregateProbeExecutionResult,
    GraphPriorSummary,
    GraphRefinementProposal,
    GraphRefinerCallback,
    InvestigatorFinding,
    InvestigatorProbeProposal,
    NodeInvestigationContext,
    StructuralInvestigatorCallback,
} from './types.js';

export interface GeminiInvestigatorConfig {
    ApiKey: string;
    Model?: string;
    MaxProbesPerNode?: number;
}

interface GeminiJsonResponse {
    candidates?: Array<{
        content?: {
            parts?: Array<{ text?: string }>;
        };
    }>;
    error?: { message?: string };
}

async function callGeminiJson<T>(apiKey: string, model: string, systemPrompt: string, userPayload: unknown): Promise<T> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
        systemInstruction: {
            parts: [{ text: systemPrompt }],
        },
        contents: [
            {
                role: 'user',
                parts: [{ text: JSON.stringify(userPayload) }],
            },
        ],
        generationConfig: {
            temperature: 0.15,
            responseMimeType: 'application/json',
        },
    };

    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });

    const data = (await res.json()) as GeminiJsonResponse;
    if (!res.ok || data.error) {
        throw new Error(`Gemini API error (${res.status}): ${data.error?.message ?? 'unknown error'}`);
    }
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
    return JSON.parse(text) as T;
}

/**
 * Creates a completely general, zero-hardcoding `GraphRefinerCallback` + `StructuralInvestigatorCallback`
 * backed by Gemini JSON mode.
 */
export function CreateGeminiCanonInvestigator(config: GeminiInvestigatorConfig): {
    GraphRefiner: GraphRefinerCallback;
    StructuralInvestigator: StructuralInvestigatorCallback;
} {
    const model = config.Model ?? 'gemini-2.5-flash';
    const maxProbes = config.MaxProbesPerNode ?? 5;

    const GraphRefiner: GraphRefinerCallback = async (prior: GraphPriorSummary): Promise<GraphRefinementProposal> => {
        const systemPrompt = [
            'You are a Principal Data Architect building the starting Quotient Graph of an enterprise database from zero-PII structural metadata.',
            'Study the table names, row counts, column names/types/null%/distinct counts, mathematical partition prior, and any doc titles.',
            'Return strict JSON matching: { "RefinedParts": [{ "Name": string, "RoleTag": string, "Rationale": string, "Tables": string[], "SpineTable": string }], "CandidateBridges": [{ "FromTable": string, "FromColumn": string, "ToTable": string, "ToColumn": string, "RelationHint": "fk"|"polymorphic"|"era-handoff"|"workflow", "Rationale": string }] }.',
            'Rules:',
            '1. Group tables into 4 to 10 cohesive functional business Parts (avoid giant "Isolated" buckets; separate legacy/archive schemas into their own era Part).',
            '2. OVERLAPPING membership is encouraged when a hub or transactional table genuinely bridges two functional mechanisms.',
            '3. Use exact qualified table names (`schema.Table`) and exact column names present in the input.',
            '4. Propose 6 to 20 high-value CandidateBridges (especially undeclared FKs, polymorphic reference columns pointing to subtype tables, and cross-schema/era identity bridges) that will be verified in SQL.',
        ].join('\n');

        // Compact zero-PII view so 100+ table schemas fit cleanly in a single fast call
        const compactPrior = {
            OrganizationName: prior.OrganizationName,
            DomainHint: prior.DomainHint,
            Tables: prior.Tables.map((t) => ({
                Table: t.QualifiedName,
                Rows: t.RowCount,
                Cols: t.Columns.slice(0, 18).map(
                    (c) =>
                        `${c.Name}:${c.DataType}${c.IsPrimaryKey ? '[PK]' : ''}${c.IsForeignKey ? '[FK]' : ''}${c.NullPct !== undefined ? `(null=${c.NullPct}%,dist=${c.DistinctCount ?? '?'})` : ''}`,
                ),
            })),
            PriorParts: prior.PriorParts.slice(0, 15),
            KnownLinks: prior.KnownLinks.slice(0, 40),
            DocTitles: prior.DocTitlesAndSnippets.slice(0, 15),
        };

        const raw = await callGeminiJson<Partial<GraphRefinementProposal>>(
            config.ApiKey,
            model,
            systemPrompt,
            compactPrior,
        );
        return {
            RefinedParts: Array.isArray(raw.RefinedParts) ? raw.RefinedParts : [],
            CandidateBridges: Array.isArray(raw.CandidateBridges) ? raw.CandidateBridges : [],
        };
    };

    const StructuralInvestigator: StructuralInvestigatorCallback = {
        ProposeProbes: async (ctx: NodeInvestigationContext): Promise<InvestigatorProbeProposal[]> => {
            const systemPrompt = [
                `You are a Principal Data Scientist investigating one functional Quotient Part of an organization's database (${ctx.DatabaseDialect}).`,
                'Your job is to study the zero-PII schema structure, column shapes (types, null %, distinct counts, min/max bounds), bridges, parent knowns, and doc snippets, and invent the highest-leverage notions/breakdowns to verify via read-only AGGREGATE SQL.',
                `Return strict JSON: { "Probes": [{ "ProbeId": string, "NotionTitle": string, "WhyInteresting": string, "TargetTable": string, "TargetAttribute": string, "AggregateSql": string, "IntendedTrackIfConfirmed": "K"|"UK_local"|"UK_valley"|"E" }] } (max ${maxProbes} probes).`,
                'CRITICAL SQL SANDBOX RULES:',
                '1. Strictly single read-only SELECT (or WITH ... SELECT). NEVER SELECT *, NEVER raw rows, NEVER DML/DDL, NEVER semicolons.',
                '2. MUST use aggregate functions (COUNT, SUM, AVG, MIN, MAX). For grouped text/code queries, ALWAYS include `HAVING COUNT(*) >= 10` and `TOP 20` (for SQL Server) or `LIMIT 20` (for PostgreSQL).',
                '3. NEVER query sensitive PII columns (email, phone, ssn, tax, password, address, dob, name).',
                '4. Use exact bracketed identifiers like [schema].[Table] and exact column names from the provided Tables.',
                '5. For huge unindexed tables (>50,000 rows), keep probes fast (single-table GROUP BY, `LEFT(col, 40)` on `nvarchar(max)` columns, or `TOP 50000` CTE sample if joining).',
                '6. Look broadly for whatever actually matters in THIS schema: hidden sub-populations or code-prefix tiers, nullable-key/parent-child or reversal chains, date clocks/offsets/cliffs, stale stored flags vs dates, flag-vs-attribute contradictions, mixed currencies/units, or zeroed/placeholder corruption.',
            ].join('\n');

            const raw = await callGeminiJson<{ Probes?: InvestigatorProbeProposal[] }>(
                config.ApiKey,
                model,
                systemPrompt,
                ctx,
            );
            return Array.isArray(raw.Probes) ? raw.Probes.slice(0, maxProbes) : [];
        },

        SynthesizeFindings: async (
            ctx: NodeInvestigationContext,
            probesAndResults: ReadonlyArray<{
                Proposal: InvestigatorProbeProposal;
                Result: AggregateProbeExecutionResult;
            }>,
        ): Promise<InvestigatorFinding[]> => {
            const systemPrompt = [
                'You are an Epistemic Canon Compiler Synthesizer. Strictly sanitize SQL aggregate receipts into four non-overlapping tracks:',
                '- `K` (Fact): ONLY when SQL proves a near-deterministic structural invariant (>= 98% satisfaction, fiscal boundary spike >= 2.5x, or verified join/schema law). Set `IsDeterministicProof: true` ONLY for these.',
                '- `UK_local` (Unknown 1 — Business-Rule Guesses & Ambiguities): Distinct cohorts, code-prefix tiers, nullable-key behavioral splits, reversal/umbrella rules, modality contradictions, or multi-currency traps where human confirmation is required before filtering KPIs. NEVER put business-intent guesses in `K`!',
                '- `UK_valley` (Unknown 2 — Missing Worlds / Data Cliffs): Abrupt historical start cliffs, missing legacy eras, or unmapped external data gaps.',
                '- `E` (Error / Input Hygiene): Sentinel placeholder dates, stale stored statuses past end dates, dead 100%-NULL columns, zeroed post-migration cells, or orphan rows.',
                'Discard any probe that failed, timed out, or showed no meaningful pattern.',
                'Return strict JSON: { "Findings": [{ "ProbeId": string, "Track": "K"|"UK_local"|"UK_valley"|"E", "Category": "business-rule"|"temporal-clock"|"process-dynamic"|"era-handoff"|"behavioral-regime"|"exploratory-guess"|"missing-source-socket"|"data-hygiene-defect", "Title": string, "Statement": string, "SqlPredicate": string, "TargetTable": string, "TargetAttribute": string, "ImpactScore": number, "SurpriseScore": number, "WitnessSummary": string, "CounterfactualNote": string, "CutoffDate": string, "SuspectedMissingOrigin": string, "IsDeterministicProof": boolean }] }.',
            ].join('\n');

            const payload = {
                NodeLabel: ctx.NodeLabel,
                OrganizationName: ctx.OrganizationName,
                DomainHint: ctx.DomainHint,
                ExecutedProbes: probesAndResults
                    .filter((x) => x.Result.Executed && x.Result.RowCountReturned > 0)
                    .map((x) => ({
                        ProbeId: x.Proposal.ProbeId,
                        NotionTitle: x.Proposal.NotionTitle,
                        TargetTable: x.Proposal.TargetTable,
                        TargetAttribute: x.Proposal.TargetAttribute,
                        AggregateRows: x.Result.AggregateRows,
                    })),
            };

            const raw = await callGeminiJson<{ Findings?: InvestigatorFinding[] }>(
                config.ApiKey,
                model,
                systemPrompt,
                payload,
            );
            return Array.isArray(raw.Findings) ? raw.Findings : [];
        },
    };

    return { GraphRefiner, StructuralInvestigator };
}
