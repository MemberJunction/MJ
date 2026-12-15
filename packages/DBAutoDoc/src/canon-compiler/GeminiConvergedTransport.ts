/**
 * Step 9 v2 (Converged) — Production Gemini Transport (`GeminiConvergedTransport.ts`).
 *
 * Implements `ConvergedCompilerTransport` against any `SafeAggregateSqlExecutor`
 * (such as `SqlServerAggregateSandbox`) using `gemini-2.5-pro` (empirically locked after
 * Phase-3 ablations proved `flash` leaves under-probed and collapsed subtle trap recall):
 *
 *   1. `InvestigatePart`: 2-Beat Active-Skeptic SQL loop (`run_aggregate_sql` + `submit_part_findings`)
 *      fed by the pre-computed Zero-PII `PartInformationField`.
 *   2. `RunRootMendeleevPass`: Depth-0 cross-Part synthesis inducing org-wide invariants `V`,
 *      Emergent Cancellations, Systemic Track-E Rollups, `Q_0 -> Q_1` Reshape Deltas, and 0-2
 *      surgical Sweep-2 Downward Tickets.
 *   3. `DistillBusinessCanon`: Handle-bound (`K#`/`U#`/`V#`/`E#`) executive grouping consumed by
 *      the deterministic `DistillLosslessCanonBundle` post-processor.
 */

import type {
    ConvergedCompilerTransport,
    PartInvestigationInput,
    PartInvestigationOutput,
    RootMendeleevInput,
    RootMendeleevOutput,
} from './ConvergedCanonCompilerV2.js';
import type {
    Stage2CompilationResult,
    Stage2CompiledEdge,
    Stage2CompiledFinding,
    Stage3LlmGroupingPayload,
} from './GeneratorSetDistiller.js';
import type { PartInformationField } from './ShannonInformationField.js';
import { DEFAULT_PRIVACY_CONFIG } from './Sanitizer.js';
import type { CompilerPrivacyConfig, SafeAggregateSqlExecutor } from './types.js';

export interface GeminiTokenUsageEvent {
    Phase: 'part' | 'root' | 'stage3';
    Model: string;
    PromptTokens: number;
    OutputTokens: number;
    ThoughtTokens: number;
}

export interface GeminiConvergedTransportConfig {
    ApiKey: string;
    SqlSandbox: SafeAggregateSqlExecutor;
    /** Model name (defaults to `gemini-2.5-pro`, locked via Phase-3 ablations). */
    Model?: string;
    PrivacyConfig?: Partial<CompilerPrivacyConfig>;
    /** Optional table schema lookup returning visible columns per qualified table name. */
    ResolveTableSchemas?: (tables: readonly string[]) => Promise<Array<{ Table: string; Rows?: number; Columns: string[] }>>;
    /** Optional unstructured document text lookup keyed by unit title. */
    DocTextByTitle?: ReadonlyMap<string, string>;
    /** Optional hook for token/cost accounting and budget enforcement. */
    OnTokenUsage?: (usage: GeminiTokenUsageEvent) => void;
    /** Optional max SQL turns on >5-table Parts (default 5). */
    MaxPartTurns?: number;
}

interface GeminiPart {
    text?: string;
    thought?: boolean;
    functionCall?: { name: string; args?: Record<string, unknown> };
    functionResponse?: { name: string; response: Record<string, unknown> };
}

interface GeminiContent {
    role: 'user' | 'model';
    parts: GeminiPart[];
}

/** Compacts a `PartInformationField` into a lean, zero-PII JSON brief for Stage-2B Turn 0. */
export function FormatInformationFieldPacket(field?: PartInformationField): Record<string, unknown> | undefined {
    if (!field) return undefined;
    const dead: Record<string, string[]> = {};
    for (const [tbl, cols] of Object.entries(field.DeadOrConstantByTable)) {
        dead[tbl] = cols.slice(0, 12);
    }
    return {
        DeadOrConstantChannels: dead,
        UnivariateEntropySurprises: field.UnivariateSurprises.slice(0, 10).map((u) => ({
            Table: u.Table,
            Column: u.Column,
            Kind: u.AnomalyKind,
            ScoreBits: u.AnomalyScoreBits,
            Distinct: u.DistinctCount,
            TopBuckets: u.TopBuckets.slice(0, 5),
            ...(u.MinVal && u.MaxVal ? { Range: `${u.MinVal}..${u.MaxVal}` } : {}),
        })),
        TemporalRegimeKinks: field.TemporalKinks.slice(0, 8).map((k) => ({
            Table: k.Table,
            Column: k.Column,
            KinkType: k.KinkType,
            SpikeMonth: k.SpikeMonth,
            SpikeCount: k.SpikeCount,
            SpikePct: k.SpikePct,
            RatioToMedian: k.RatioToMedian,
            Range: `${k.MinMonth}..${k.MaxMonth}`,
        })),
        CrossTableEdgeAndLiftedSignals: field.FunctionalSignals.filter((s) => s.Scope !== 'intra-table')
            .slice(0, 14)
            .map((s) => ({
                Scope: s.Scope,
                Regime: s.Regime,
                Score: s.Score,
                Table: s.Table,
                PredictorX: s.PredictorX,
                TargetY: s.TargetY,
                I_bits: s.MutualInfoBits,
                H_Y_given_X: s.CondEntropyYGivenX,
                U: s.UncertaintyCoeffU,
                Asym: s.AsymmetricSpreadBits,
                Breakdown: s.Breakdown.slice(0, 9),
            })),
        IntraTableFunctionalSignals: field.FunctionalSignals.filter((s) => s.Scope === 'intra-table')
            .slice(0, 8)
            .map((s) => ({
                Regime: s.Regime,
                Score: s.Score,
                Table: s.Table,
                PredictorX: s.PredictorX,
                TargetY: s.TargetY,
                I_bits: s.MutualInfoBits,
                U: s.UncertaintyCoeffU,
                Asym: s.AsymmetricSpreadBits,
                Breakdown: s.Breakdown.slice(0, 7),
            })),
        VerifiedEdges: field.VerifiedEdges.slice(0, 18).map(
            (e) => `${e.FromTable}.${e.FromCol} -> ${e.ToTable}.${e.ToCol} (${(e.SurvivalRate * 100).toFixed(1)}%, ${e.MatchedFromRows}/${e.FromRows})`,
        ),
    };
}

const PART_SYSTEM_PROMPT = [
    'You are a Principal Scientific Investigator compiling ONE Quotient Part of an enterprise organization into a strictly sanitized Institutional Knowledge Model (`K` Fact / `UK_local` Unknown-1 / `UK_valley` Unknown-2 / `E` Error).',
    '',
    'FOLLOW A 2-BEAT SCIENTIFIC ARC (100% DOMAIN-AGNOSTIC):',
    '1. BEAT 1 (Base Operating Model): Verify core entities, grains/PKs, canonical `Preferred Over` tables, doc-to-SQL alignments, verified joins, and operational clocks.',
    '2. BEAT 2 (Shannon Information Field Diagnosis & Active Skeptic Falsification):',
    '   - Probe EVERY top-ranked anomaly in `ShannonInformationField` (0%-vs-100% edge exclusions, asymmetric flag contradictions, sentinel mode collapses, zero-mass measures, temporal kinks).',
    '   - Preserve concrete excluded/included codes and sentinel dates in `ConcreteCodesOrSentinels` and `SqlPredicateOrFormula`.',
    '   - Actively attempt to BREAK candidate `K` rules by querying exceptions; record your empirical stress test in `FalsificationCheckDone`.',
    '',
    'STRICT EPISTEMIC SEPARATION:',
    '- `K`: ONLY empirically verified facts backed by executed SQL probes (cite exact `SupportingProbeIds` verbatim).',
    '- `UK_local`: Genuine business-policy forks, unexplained exclusions, or contradictory flags requiring SME confirmation — MUST include a crisp `QuestionForHuman` and bounded `SocketBounds`.',
    '- `UK_valley`: ONLY truly absent external systems/tables or unmigrated historical cliffs with `0` database backing — do NOT put tables that simply belong in another Part into `UK_valley`!',
    '- `E`: Dead/constant flags, migration sentinel dates, truncated snapshots, or orphan/duplicate defects.',
    '',
    'SQL SANDBOX: Read-only aggregate SQL ONLY (`COUNT/SUM/AVG/MIN/MAX`, `TOP 25`, `LEFT(col, 60)` on max-length text). Call 2-4 probes in parallel per turn.',
].join('\n');

const ROOT_SYSTEM_PROMPT = [
    'You are the Organization-Level (Depth 0) Scientific Investigator performing Cross-Part Synthesis + the Mendeleev Structural Symmetry Pass.',
    '',
    'MISSIONS (2-5 interactive SQL turns):',
    '1. Induce org-wide structural invariants `V` (`InducedInvariantsV`).',
    '2. Emit `EmergentCancellations` whenever a child Part `UK_local` is resolved by another sibling Part\'s verified `K`.',
    '3. Emit `SystemicErrorRollups` consolidating recurring Track-E operational root causes across tables.',
    '4. Emit `GraphReshapeDelta` (`EvictedUnits`, `ReattachedUnits`, `RegimeSplitRecommendations`). Tables relocated to another existing Part (`Destination = "OtherPart"`) are reshape moves — NEVER missing-world `UK_valley` cliffs.',
    '5. Emit 0-2 surgical `DownwardTickets` ONLY for high-value unresolved cross-domain questions.',
].join('\n');

const STAGE3_SYSTEM_PROMPT = [
    'You are a Principal Enterprise Architect performing Handle-Bound Lossless MJ Canon Distillation.',
    'Group `TrackKFindings` (`K1..Km`) into crisp executive `ProposedConcepts` (plain English!) citing `AbsorbedGeneratorIds: ["K1", ...]` for EVERY business rule, exclusion list, and caveat belonging to that concept.',
    'Put ONLY trivial physical storage metadata in `DroppedPlumbingIds`.',
    'Distill `RawUKLocal` (`U#`) with a crisp `QuestionForSME` and `SocketBounds`, `RawUKValley` (`V#`) strictly for genuinely absent external systems/eras, and `RawTrackE` (`E#`) with `DefensiveSqlShield`s.',
    'Return strict JSON matching: { "OrganizationOverview": string, "CanonDomains": string[], "DroppedPlumbingIds": string[], "ProposedConcepts": [{ "ConceptName": string, "Domain": string, "PlainEnglishDefinition": string, "OperationalGuidance": string, "SuggestedSqlPredicate": string, "AbsorbedGeneratorIds": string[], "RelatedTables": string[], "Confidence": number }], "ProposedEdges": [{ "EdgeType": "Preferred Over"|"Related To"|"Describes"|"Measures", "FromLabel": string, "ToLabel": string, "PlainEnglishRationale": string, "SqlRule": string, "SupportingProbeIds": string[] }], "BusinessUnknownsUKLocal": [{ "Title": string, "Domain": string, "Category": "ambiguous-discriminator"|"legacy-table-preference"|"organic-join-bridge"|"unmapped-business-term"|"metric-definition-clarification", "Priority": "high"|"medium"|"low", "PlainEnglishTension": string, "QuestionForSME": string, "ImpactIfWrong": string, "AbsorbedGeneratorIds": string[], "RelatedTables": string[], "SocketBounds": { "EntityScope": string, "TimeWindow": string, "VolumeOrCountBounds": string, "RivalHypotheses": string[], "AcceptanceTest": string } }], "MissingWorldsUKValley": [{ "Title": string, "Scope": string, "PlainEnglishGap": string, "RuntimeFenceForSkip": string, "OnboardingRequest": string, "EvictedUnit": string, "AbsorbedGeneratorIds": string[], "SocketBounds": { "EntityScope": string, "TimeWindow": string, "VolumeOrCountBounds": string } }], "DataHygieneTrackE": [{ "Title": string, "Category": string, "PlainEnglishDefect": string, "DefensiveSqlShield": string, "AbsorbedGeneratorIds": string[], "AffectedTables": string[] }] }.',
].join('\n');

const RUN_SQL_TOOL = {
    name: 'run_aggregate_sql',
    description: 'Run a read-only aggregate SQL query inside the Zero-PII Sandbox (COUNT/SUM/AVG/MIN/MAX, max 25 rows, k>=10 on string buckets). Call 2-4 probes in parallel.',
    parameters: {
        type: 'OBJECT',
        properties: {
            hypothesis: { type: 'STRING' },
            sql: { type: 'STRING' },
        },
        required: ['hypothesis', 'sql'],
    },
};

const FINDING_ITEM_SCHEMA = {
    type: 'OBJECT',
    properties: {
        Track: { type: 'STRING', enum: ['K', 'UK_local', 'UK_valley', 'E'] },
        Kind: { type: 'STRING' },
        Title: { type: 'STRING' },
        Statement: { type: 'STRING' },
        SqlPredicateOrFormula: { type: 'STRING' },
        ConcreteCodesOrSentinels: { type: 'ARRAY', items: { type: 'STRING' } },
        WhyItMatters: { type: 'STRING' },
        SupportingProbeIds: { type: 'ARRAY', items: { type: 'STRING' } },
        SupportingDocTitles: { type: 'ARRAY', items: { type: 'STRING' } },
        TargetUnits: { type: 'ARRAY', items: { type: 'STRING' } },
        FalsificationCheckDone: { type: 'STRING' },
        QuestionForHuman: { type: 'STRING' },
        EvictUnitFromPart: { type: 'STRING' },
        SocketBounds: {
            type: 'OBJECT',
            properties: {
                EntityScope: { type: 'STRING' },
                TimeWindow: { type: 'STRING' },
                VolumeOrCountBounds: { type: 'STRING' },
                RivalHypotheses: { type: 'ARRAY', items: { type: 'STRING' } },
                RuntimeFenceForSkip: { type: 'STRING' },
                AcceptanceTest: { type: 'STRING' },
            },
        },
    },
    required: ['Track', 'Kind', 'Title', 'Statement', 'WhyItMatters', 'SupportingProbeIds', 'SupportingDocTitles', 'TargetUnits'],
};

const EDGE_ITEM_SCHEMA = {
    type: 'OBJECT',
    properties: {
        EdgeType: { type: 'STRING', enum: ['Preferred Over', 'Related To', 'Describes', 'Measures', 'Disjoint From'] },
        From: { type: 'STRING' },
        To: { type: 'STRING' },
        Rationale: { type: 'STRING' },
        SqlJoinOrRule: { type: 'STRING' },
    },
    required: ['EdgeType', 'From', 'To', 'Rationale'],
};

const PART_TOOLS = [
    RUN_SQL_TOOL,
    {
        name: 'submit_part_findings',
        description: 'Submit verified Base Operating Model + Information Field findings and edges.',
        parameters: {
            type: 'OBJECT',
            properties: {
                ExecutiveSummary: { type: 'STRING' },
                CanonEdges: { type: 'ARRAY', items: EDGE_ITEM_SCHEMA },
                Findings: { type: 'ARRAY', items: FINDING_ITEM_SCHEMA },
            },
            required: ['ExecutiveSummary', 'CanonEdges', 'Findings'],
        },
    },
];

const ROOT_TOOLS = [
    RUN_SQL_TOOL,
    {
        name: 'submit_root_synthesis',
        description: 'Submit org-wide Mendeleev invariants, emergent cancellations, systemic Track-E rollups, Q0->Q1 reshape delta, and 0-2 surgical Downward Tickets.',
        parameters: {
            type: 'OBJECT',
            properties: {
                OrgExecutiveSummary: { type: 'STRING' },
                CrossPartEdges: { type: 'ARRAY', items: EDGE_ITEM_SCHEMA },
                Findings: { type: 'ARRAY', items: FINDING_ITEM_SCHEMA },
                InducedInvariantsV: {
                    type: 'ARRAY',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            PatternName: { type: 'STRING' },
                            Description: { type: 'STRING' },
                            ObservedInParts: { type: 'ARRAY', items: { type: 'STRING' } },
                        },
                        required: ['PatternName', 'Description', 'ObservedInParts'],
                    },
                },
                EmergentCancellations: {
                    type: 'ARRAY',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            ChildUkTitle: { type: 'STRING' },
                            ResolvedByPart: { type: 'STRING' },
                            ResolutionEvidence: { type: 'STRING' },
                        },
                        required: ['ChildUkTitle', 'ResolvedByPart', 'ResolutionEvidence'],
                    },
                },
                SystemicErrorRollups: {
                    type: 'ARRAY',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            SystemicCause: { type: 'STRING' },
                            AffectedTables: { type: 'ARRAY', items: { type: 'STRING' } },
                            LeafDefectCount: { type: 'NUMBER' },
                            OperationalDiagnosis: { type: 'STRING' },
                        },
                        required: ['SystemicCause', 'AffectedTables', 'LeafDefectCount', 'OperationalDiagnosis'],
                    },
                },
                GraphReshapeDelta: {
                    type: 'OBJECT',
                    properties: {
                        ReattachedUnits: {
                            type: 'ARRAY',
                            items: {
                                type: 'OBJECT',
                                properties: { Unit: { type: 'STRING' }, TargetPartId: { type: 'STRING' }, Evidence: { type: 'STRING' } },
                                required: ['Unit', 'TargetPartId', 'Evidence'],
                            },
                        },
                        EvictedUnits: {
                            type: 'ARRAY',
                            items: {
                                type: 'OBJECT',
                                properties: {
                                    Unit: { type: 'STRING' },
                                    FromPartId: { type: 'STRING' },
                                    Destination: { type: 'STRING', enum: ['UK_valley', 'OtherPart'] },
                                    Reason: { type: 'STRING' },
                                },
                                required: ['Unit', 'FromPartId', 'Destination', 'Reason'],
                            },
                        },
                        RegimeSplitRecommendations: {
                            type: 'ARRAY',
                            items: {
                                type: 'OBJECT',
                                properties: {
                                    Table: { type: 'STRING' },
                                    DiscriminatorCol: { type: 'STRING' },
                                    Regimes: { type: 'ARRAY', items: { type: 'STRING' } },
                                    Reason: { type: 'STRING' },
                                },
                                required: ['Table', 'DiscriminatorCol', 'Regimes', 'Reason'],
                            },
                        },
                    },
                },
                DownwardTickets: {
                    type: 'ARRAY',
                    items: {
                        type: 'OBJECT',
                        properties: {
                            TargetPartId: { type: 'STRING' },
                            EmptySlotFromV: { type: 'STRING' },
                            Question: { type: 'STRING' },
                            ContextFromSiblings: { type: 'STRING' },
                        },
                        required: ['TargetPartId', 'EmptySlotFromV', 'Question', 'ContextFromSiblings'],
                    },
                },
            },
            required: ['OrgExecutiveSummary', 'CrossPartEdges', 'Findings', 'InducedInvariantsV', 'EmergentCancellations', 'SystemicErrorRollups', 'DownwardTickets'],
        },
    },
];

async function invokeGemini(params: {
    apiKey: string;
    model: string;
    phase: GeminiTokenUsageEvent['Phase'];
    systemPrompt: string;
    contents: GeminiContent[];
    tools?: unknown[];
    jsonMode?: boolean;
    onTokenUsage?: (usage: GeminiTokenUsageEvent) => void;
}): Promise<{ content: GeminiContent; text?: string }> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
    for (let attempt = 1; attempt <= 4; attempt++) {
        const body: Record<string, unknown> = {
            systemInstruction: { parts: [{ text: params.systemPrompt }] },
            contents: params.contents,
            generationConfig: {
                temperature: params.jsonMode ? 0.15 : 0.2,
                ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
            },
        };
        if (params.tools && params.tools.length > 0) {
            body.tools = [{ functionDeclarations: params.tools }];
        }
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (res.status === 429 || res.status >= 500) {
            await new Promise((r) => setTimeout(r, 2000 * attempt));
            continue;
        }
        const data = (await res.json()) as {
            candidates?: Array<{ content?: GeminiContent }>;
            usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
            error?: { message?: string };
        };
        if (data.usageMetadata && params.onTokenUsage) {
            params.onTokenUsage({
                Phase: params.phase,
                Model: params.model,
                PromptTokens: data.usageMetadata.promptTokenCount ?? 0,
                OutputTokens: data.usageMetadata.candidatesTokenCount ?? 0,
                ThoughtTokens: data.usageMetadata.thoughtsTokenCount ?? 0,
            });
        }
        if (!res.ok || data.error || !data.candidates?.[0]?.content) {
            if (attempt < 4) {
                await new Promise((r) => setTimeout(r, 1500 * attempt));
                continue;
            }
            throw new Error(`Gemini (${params.model}) error ${res.status}: ${data.error?.message ?? 'empty'}`);
        }
        const content = data.candidates[0].content;
        const text = content.parts.find((p) => p.text && !p.thought)?.text;
        return { content, text };
    }
    throw new Error(`Gemini (${params.model}) failed after retries`);
}

function parseSafeEdges(raw: unknown): Stage2CompiledEdge[] {
    if (!Array.isArray(raw)) return [];
    const allowed = new Set(['Preferred Over', 'Related To', 'Describes', 'Measures', 'Disjoint From']);
    const out: Stage2CompiledEdge[] = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const e = item as Record<string, unknown>;
        if (!e.From || !e.To) continue;
        const edgeType = allowed.has(String(e.EdgeType)) ? (String(e.EdgeType) as Stage2CompiledEdge['EdgeType']) : 'Related To';
        out.push({
            EdgeType: edgeType,
            From: String(e.From),
            To: String(e.To),
            Rationale: String(e.Rationale ?? ''),
            ...(e.SqlJoinOrRule ? { SqlJoinOrRule: String(e.SqlJoinOrRule) } : {}),
        });
    }
    return out;
}

/** Creates a production `ConvergedCompilerTransport` backed by Gemini 2.5 Pro + `SafeAggregateSqlExecutor`. */
export function CreateGeminiConvergedTransport(config: GeminiConvergedTransportConfig): ConvergedCompilerTransport {
    const model = config.Model ?? 'gemini-2.5-pro';
    const privacy: CompilerPrivacyConfig = { ...DEFAULT_PRIVACY_CONFIG, ...(config.PrivacyConfig ?? {}) };
    const maxPartTurns = config.MaxPartTurns ?? 5;

    return {
        InvestigatePart: async (input: PartInvestigationInput): Promise<PartInvestigationOutput> => {
            const tables = input.Part.Units.filter((u) => u.Modality === 'table').map((u) => u.Title);
            const docs = input.Part.Units.filter((u) => u.Modality !== 'table')
                .sort((a, b) => b.Genericity - a.Genericity)
                .map((u) => ({
                    Title: u.Title,
                    Genericity: u.Genericity,
                    Text: (config.DocTextByTitle?.get(u.Title) ?? '').slice(0, 4200),
                }));
            const schemas = config.ResolveTableSchemas
                ? await config.ResolveTableSchemas(tables)
                : tables.map((t) => ({ Table: t, Columns: [] }));

            const minTurns = input.DownwardTicket ? 2 : tables.length <= 5 ? 2 : 3;
            const maxTurns = input.DownwardTicket ? 3 : tables.length <= 5 ? Math.min(4, maxPartTurns) : maxPartTurns;

            const brief: Record<string, unknown> = {
                PartId: input.Part.Id,
                PartLabel: input.Part.Label,
                Sweep: input.Sweep,
                Tables: schemas,
                DocsSortedByGenericity: docs,
                ...(input.InformationField ? { ShannonInformationField: FormatInformationFieldPacket(input.InformationField) } : {}),
                ...(input.DownwardTicket ? { DownwardTicketFromRootMendeleevV: input.DownwardTicket } : {}),
                Instruction: input.DownwardTicket
                    ? `Resolve this surgical Root Mendeleev ticket in ${minTurns}-${maxTurns} SQL turns, then call submit_part_findings with NEW verified findings.`
                    : `Run Beat 1 (Base Operating Model) + Beat 2 (diagnosing top ShannonInformationField anomalies + Active Skeptic falsification) in ${minTurns}-${maxTurns} turns (2-4 parallel probes/turn), then call submit_part_findings.`,
            };

            const contents: GeminiContent[] = [{ role: 'user', parts: [{ text: JSON.stringify(brief) }] }];
            const okProbes = new Set<string>();
            let probeCount = 0;
            let sqlTurns = 0;
            let submitted: { ExecutiveSummary: string; CanonEdges: Stage2CompiledEdge[]; Findings: Partial<Stage2CompiledFinding>[] } | null = null;

            for (let turn = 1; turn <= maxTurns + 2; turn++) {
                if (turn === maxTurns + 1 && !submitted) {
                    contents.push({ role: 'user', parts: [{ text: 'Turn budget reached. Call `submit_part_findings` NOW.' }] });
                }
                const { content } = await invokeGemini({
                    apiKey: config.ApiKey,
                    model,
                    phase: 'part',
                    systemPrompt: PART_SYSTEM_PROMPT,
                    contents,
                    tools: PART_TOOLS,
                    onTokenUsage: config.OnTokenUsage,
                });
                contents.push(content);
                const fcs = content.parts.filter((p) => p.functionCall).map((p) => p.functionCall!);
                if (fcs.length === 0) {
                    contents.push({ role: 'user', parts: [{ text: 'Call `run_aggregate_sql` or `submit_part_findings` now.' }] });
                    continue;
                }
                const respParts: GeminiPart[] = [];
                let ranSql = false;
                for (const fc of fcs) {
                    const args = fc.args ?? {};
                    if (fc.name === 'run_aggregate_sql') {
                        ranSql = true;
                        probeCount++;
                        const pid = `${input.Part.Id}.S${input.Sweep}.P${probeCount}`;
                        const res = await config.SqlSandbox.ExecuteAggregateProbe(
                            {
                                ProbeId: pid,
                                NotionTitle: String(args.hypothesis ?? '').slice(0, 80),
                                WhyInteresting: String(args.hypothesis ?? ''),
                                TargetTable: input.Part.Label,
                                AggregateSql: String(args.sql ?? ''),
                                IntendedTrackIfConfirmed: 'UK_local',
                            },
                            privacy,
                        );
                        if (res.Executed) okProbes.add(pid);
                        respParts.push({
                            functionResponse: {
                                name: fc.name,
                                response: res.Executed
                                    ? { ProbeId: pid, Executed: true, RowCount: res.RowCountReturned, SuppressedSmallBuckets: res.SuppressedSmallBuckets, AggregateRows: res.AggregateRows }
                                    : { ProbeId: pid, Executed: false, Error: res.RejectedReason ?? res.ErrorMessage ?? 'SQL error' },
                            },
                        });
                    } else if (fc.name === 'submit_part_findings') {
                        if (sqlTurns < minTurns && turn < maxTurns) {
                            respParts.push({
                                functionResponse: { name: fc.name, response: { Accepted: false, Reason: `Only ${sqlTurns}/${minTurns} SQL turns completed.` } },
                            });
                        } else {
                            submitted = {
                                ExecutiveSummary: String(args.ExecutiveSummary ?? ''),
                                CanonEdges: parseSafeEdges(args.CanonEdges),
                                Findings: Array.isArray(args.Findings) ? (args.Findings as Partial<Stage2CompiledFinding>[]) : [],
                            };
                            respParts.push({ functionResponse: { name: fc.name, response: { Accepted: true } } });
                        }
                    }
                }
                if (ranSql) sqlTurns++;
                contents.push({ role: 'user', parts: respParts });
                if (submitted) break;
            }

            return {
                PartId: input.Part.Id,
                PartLabel: input.Part.Label,
                ExecutiveSummary: submitted?.ExecutiveSummary ?? '',
                Findings: submitted?.Findings ?? [],
                Edges: submitted?.CanonEdges ?? [],
                ExecutedProbeIds: Array.from(okProbes),
                ProbesAttempted: probeCount,
            };
        },

        RunRootMendeleevPass: async (input: RootMendeleevInput): Promise<RootMendeleevOutput> => {
            const compressed = input.PartSummaries.map((ps) => ({
                PartId: ps.PartId,
                PartLabel: ps.PartLabel,
                Summary: ps.ExecutiveSummary.slice(0, 500),
                ProvenK: ps.Findings.filter((f) => f.Track === 'K').map((f) => ({ Title: f.Title, Codes: f.ConcreteCodesOrSentinels, Statement: f.Statement.slice(0, 220) })),
                OpenUKLocal: ps.Findings.filter((f) => f.Track === 'UK_local').map((f) => ({ Title: f.Title, Q: f.QuestionForHuman ?? f.Statement.slice(0, 160) })),
                OpenUKValley: ps.Findings.filter((f) => f.Track === 'UK_valley').map((f) => ({ Title: f.Title, Evict: f.EvictUnitFromPart })),
                ErrorsE: ps.Findings.filter((f) => f.Track === 'E').map((f) => ({ Title: f.Title, Targets: f.TargetUnits })),
                Edges: ps.Edges.slice(0, 8),
            }));

            const contents: GeminiContent[] = [
                {
                    role: 'user',
                    parts: [
                        {
                            text: JSON.stringify({
                                Organization: input.OrganizationName,
                                CompressedChildParts: compressed,
                                TopBridges: input.QuotientGraph.Bridges.slice(0, 18),
                            }),
                        },
                    ],
                },
            ];
            const okProbes = new Set<string>();
            let probeCount = 0;
            const maxRootTurns = input.PartSummaries.length <= 2 ? 3 : 5;
            let submitted: RootMendeleevOutput | null = null;

            for (let turn = 1; turn <= maxRootTurns + 2; turn++) {
                if (turn === maxRootTurns + 1 && !submitted) {
                    contents.push({ role: 'user', parts: [{ text: 'Call `submit_root_synthesis` NOW.' }] });
                }
                const { content } = await invokeGemini({
                    apiKey: config.ApiKey,
                    model,
                    phase: 'root',
                    systemPrompt: ROOT_SYSTEM_PROMPT,
                    contents,
                    tools: ROOT_TOOLS,
                    onTokenUsage: config.OnTokenUsage,
                });
                contents.push(content);
                const fcs = content.parts.filter((p) => p.functionCall).map((p) => p.functionCall!);
                if (fcs.length === 0) {
                    contents.push({ role: 'user', parts: [{ text: 'Call `run_aggregate_sql` or `submit_root_synthesis` now.' }] });
                    continue;
                }
                const respParts: GeminiPart[] = [];
                for (const fc of fcs) {
                    const args = fc.args ?? {};
                    if (fc.name === 'run_aggregate_sql') {
                        probeCount++;
                        const pid = `root.P${probeCount}`;
                        const res = await config.SqlSandbox.ExecuteAggregateProbe(
                            {
                                ProbeId: pid,
                                NotionTitle: String(args.hypothesis ?? '').slice(0, 80),
                                WhyInteresting: String(args.hypothesis ?? ''),
                                TargetTable: 'OrganizationRoot',
                                AggregateSql: String(args.sql ?? ''),
                                IntendedTrackIfConfirmed: 'UK_local',
                            },
                            privacy,
                        );
                        if (res.Executed) okProbes.add(pid);
                        respParts.push({
                            functionResponse: {
                                name: fc.name,
                                response: res.Executed
                                    ? { ProbeId: pid, Executed: true, RowCount: res.RowCountReturned, AggregateRows: res.AggregateRows }
                                    : { ProbeId: pid, Executed: false, Error: res.RejectedReason ?? res.ErrorMessage ?? 'SQL error' },
                            },
                        });
                    } else if (fc.name === 'submit_root_synthesis') {
                        const rawDelta = (args.GraphReshapeDelta ?? {}) as Record<string, unknown>;
                        submitted = {
                            OrgExecutiveSummary: String(args.OrgExecutiveSummary ?? ''),
                            CrossPartEdges: parseSafeEdges(args.CrossPartEdges),
                            Findings: Array.isArray(args.Findings) ? (args.Findings as Partial<Stage2CompiledFinding>[]) : [],
                            ExecutedProbeIds: Array.from(okProbes),
                            ProbesAttempted: probeCount,
                            InducedInvariantsV: Array.isArray(args.InducedInvariantsV) ? (args.InducedInvariantsV as RootMendeleevOutput['InducedInvariantsV']) : [],
                            EmergentCancellations: Array.isArray(args.EmergentCancellations) ? (args.EmergentCancellations as RootMendeleevOutput['EmergentCancellations']) : [],
                            SystemicErrorRollups: Array.isArray(args.SystemicErrorRollups) ? (args.SystemicErrorRollups as RootMendeleevOutput['SystemicErrorRollups']) : [],
                            GraphReshapeDelta: {
                                ReattachedUnits: Array.isArray(rawDelta.ReattachedUnits) ? (rawDelta.ReattachedUnits as RootMendeleevOutput['GraphReshapeDelta']['ReattachedUnits']) : [],
                                EvictedUnits: Array.isArray(rawDelta.EvictedUnits) ? (rawDelta.EvictedUnits as RootMendeleevOutput['GraphReshapeDelta']['EvictedUnits']) : [],
                                RegimeSplitRecommendations: Array.isArray(rawDelta.RegimeSplitRecommendations)
                                    ? (rawDelta.RegimeSplitRecommendations as RootMendeleevOutput['GraphReshapeDelta']['RegimeSplitRecommendations'])
                                    : [],
                            },
                            DownwardTickets: Array.isArray(args.DownwardTickets) ? (args.DownwardTickets as RootMendeleevOutput['DownwardTickets']) : [],
                        };
                        respParts.push({ functionResponse: { name: fc.name, response: { Accepted: true } } });
                    }
                }
                contents.push({ role: 'user', parts: respParts });
                if (submitted) break;
            }

            return (
                submitted ?? {
                    OrgExecutiveSummary: '',
                    Findings: [],
                    CrossPartEdges: [],
                    ExecutedProbeIds: Array.from(okProbes),
                    ProbesAttempted: probeCount,
                    InducedInvariantsV: [],
                    EmergentCancellations: [],
                    SystemicErrorRollups: [],
                    GraphReshapeDelta: { ReattachedUnits: [], EvictedUnits: [], RegimeSplitRecommendations: [] },
                    DownwardTickets: [],
                }
            );
        },

        DistillBusinessCanon: async (stage2: Stage2CompilationResult): Promise<Stage3LlmGroupingPayload> => {
            const kFindings = stage2.Findings.filter((f) => f.Track === 'K').map((f, i) => ({ Handle: `K${i + 1}`, ...f }));
            const uFindings = stage2.Findings.filter((f) => f.Track === 'UK_local').map((f, i) => ({ Handle: `U${i + 1}`, ...f }));
            const vFindings = stage2.Findings.filter((f) => f.Track === 'UK_valley').map((f, i) => ({ Handle: `V${i + 1}`, ...f }));
            const eFindings = stage2.Findings.filter((f) => f.Track === 'E').map((f, i) => ({ Handle: `E${i + 1}`, ...f }));

            const { text } = await invokeGemini({
                apiKey: config.ApiKey,
                model,
                phase: 'stage3',
                systemPrompt: STAGE3_SYSTEM_PROMPT,
                contents: [
                    {
                        role: 'user',
                        parts: [
                            {
                                text: JSON.stringify({
                                    OrgSummary: stage2.OrgExecutiveSummary,
                                    InducedInvariantsV: stage2.InducedInvariantsV,
                                    SystemicErrorRollups: stage2.SystemicErrorRollups,
                                    TrackKFindings: kFindings,
                                    VerifiedEdges: stage2.Edges.slice(0, 80),
                                    RawUKLocal: uFindings,
                                    RawUKValley: vFindings,
                                    RawTrackE: eFindings,
                                }),
                            },
                        ],
                    },
                ],
                jsonMode: true,
                onTokenUsage: config.OnTokenUsage,
            });

            try {
                const clean = (text ?? '{}').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
                return JSON.parse(clean) as Stage3LlmGroupingPayload;
            } catch {
                return {};
            }
        },
    };
}
