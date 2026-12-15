/**
 * Step 9 v2 — Stage 3: True Uniform Recursive Resolver (`Resolve(Node N)`), Active Skeptic,
 * Five High-Surprise Discovery & AI Domain-Tagging Engines, & Incremental Living Updates (`ΔQ`).
 *
 * Every zoom level runs the exact same 4-move recursive step:
 *   1. Frame Down (↓): inherit parent `K` & generic docs as test hypotheses (never forced into `K`)
 *   2. Test Locally: Active Skeptic (`0 -> UK_valley`, `1 -> K`, `>=2 -> UK_local`, `<2%` law break -> `E`)
 *   3. Couple Across Siblings & Bridges (↔): Engines 1–5 (Connected-Component motifs, Cross-Part Story
 *      Unification, Bridge Dynamics, Valley Socket Snapping, & Sanitized AI Domain-Knowledge Tagging)
 *   4. Roll Up (↑): Unique-ID Set Union + Conflict Auto-Demotion + Systemic `E` Hygiene Rollup
 */

import { EmptyStateBundle, EpistemicSanitizer } from './Sanitizer.js';
import { SlugifyId, type UnpackedInputUniverse } from './Unpacker.js';
import { BuildSanitizedTableCards } from './QuotientGraphBuilder.js';
import type {
    AggregateProbeExecutionResult,
    AggregateTemporalObservation,
    BridgeDynamicInsight,
    CompilerPrivacyConfig,
    DomainTagSuggestion,
    DomainTaggerCallback,
    EpistemicAtom,
    EpistemicStateBundle,
    IncrementalEvidenceDelta,
    InvestigatorProbeProposal,
    NodeInvestigationContext,
    ProceduralMotif,
    QuotientNode,
    ReportBenchmarkTarget,
    SafeAggregateSqlExecutor,
    SanitizedDomainAnomalyPacket,
    StructuralInvestigatorCallback,
} from './types.js';

/** Default anonymized cross-tenant structural & procedural motifs (compounded over time via Procedural Memory). */
export const BUILTIN_PROCEDURAL_MOTIFS: readonly ProceduralMotif[] = [
    {
        MotifId: 'motif:structural:actor-tx-lineitem',
        Kind: 'structural',
        Name: 'Actor → Transaction Header → Line Item Ledger',
        Description: 'Core operational domains typically connect an Actor directory to transactional headers and granular line items.',
        RequiredRoles: ['actor', 'transaction', 'line-item'],
        ExpectedBridgePattern: 'actor <-> transaction <-> line-item',
        SuggestedGuessTemplate: 'Check whether this transactional component joins to an actor/billing ledger via an undeclared or organic key.',
        ConfirmationsCount: 12,
    },
    {
        MotifId: 'motif:structural:umbrella-hierarchy',
        Kind: 'structural',
        Name: 'Federated Umbrella / Parent-Child Flow-Down',
        Description: 'Organizations with parent-child entity hierarchies often bill at the parent level while granting $0 inherited benefits to child entities and staff.',
        RequiredRoles: ['actor', 'transaction'],
        ExpectedBridgePattern: 'self-parent-hierarchy + zero-dollar-child-billing',
        SuggestedGuessTemplate: 'Child entities with a populated parent reference and $0 invoices likely inherit active status/benefits from their paying parent organization.',
        ConfirmationsCount: 9,
    },
    {
        MotifId: 'motif:procedural:era-cutover-twin',
        Kind: 'procedural',
        Name: 'Cross-Era System Migration Twin',
        Description: 'When one operational domain shows a legacy-to-modern supersession at cutoff date t_cut, sibling domains starting abruptly at t_cut likely have pre-cutover history in the legacy source.',
        RequiredRoles: ['transaction'],
        ExpectedBridgePattern: 'legacy-schema --Supersedes--> modern-schema',
        SuggestedGuessTemplate: 'History prior to the migration cutoff date is likely housed in the legacy system or unmigrated archive.',
        ConfirmationsCount: 8,
    },
];

export interface ResolverContext {
    OrganizationName: string;
    Universe: UnpackedInputUniverse;
    Sanitizer: EpistemicSanitizer;
    Privacy: CompilerPrivacyConfig;
    ReportBenchmarks: readonly ReportBenchmarkTarget[];
    TemporalObservations: readonly AggregateTemporalObservation[];
    ProceduralMotifs: readonly ProceduralMotif[];
    DomainHint: string;
    StructuralInvestigator?: StructuralInvestigatorCallback;
    SqlSandbox?: SafeAggregateSqlExecutor;
    InvestigatedNodeIds: Set<string>;
    DomainTagger?: DomainTaggerCallback;
    LearnedMotifs: Map<string, ProceduralMotif>;
}

/**
 * Runs bounded fixed-point sweeps (`<= maxSweeps`) of uniform `ResolveNode` across the Quotient Graph.
 */
export async function RunRecursiveResolution(
    root: QuotientNode,
    ctx: ResolverContext,
    maxSweeps = 3,
): Promise<{ SweepsExecuted: number; Converged: boolean }> {
    let sweepsExecuted = 0;
    let converged = false;

    for (let sweep = 1; sweep <= maxSweeps; sweep++) {
        sweepsExecuted = sweep;
        const beforeSignature = snapshotAtomTracks(ctx.Sanitizer);

        await resolveNodeRecursive(root, [], ctx);

        // §0 Conflict Auto-Demotion: ensure zero contradicting rules remain simultaneously in K
        ctx.Sanitizer.DemoteContradictingKnowns();

        // Final clean rollup pass after conflict demotions so every ancestor bundle reflects exact tracks
        rollupNodeStates(root, ctx.Sanitizer);

        const afterSignature = snapshotAtomTracks(ctx.Sanitizer);
        if (beforeSignature === afterSignature) {
            converged = true;
            break;
        }
    }

    return { SweepsExecuted: sweepsExecuted, Converged: converged };
}

/**
 * §6.1 Uniform 4-Move Recursive Step `Resolve(Node N)` — identical at every zoom level.
 */
async function resolveNodeRecursive(
    node: QuotientNode,
    parentKnownIds: readonly string[],
    ctx: ResolverContext,
): Promise<void> {
    const localAdded = EmptyStateBundle();

    // -------------------------------------------------------------------------
    // MOVE 1 — FRAME DOWN (↓): Recurse into children passing parent's proven K
    // -------------------------------------------------------------------------
    const downwardKnown = [...new Set([...parentKnownIds, ...node.State.KIds])];
    for (const child of node.Children) {
        await resolveNodeRecursive(child, downwardKnown, ctx);
    }

    // -------------------------------------------------------------------------
    // MOVE 2 — TEST LOCALLY (Active Skeptic on Benchmarks + Bridge Dynamics + AI Structural Investigator)
    // -------------------------------------------------------------------------
    applyActiveSkepticBenchmarks(node, localAdded, ctx);
    applyBridgeDynamicsAndClocks(node, localAdded, ctx);
    await runStructuralInvestigatorOnNode(node, downwardKnown, localAdded, ctx);

    // -------------------------------------------------------------------------
    // MOVE 3 — COUPLE ACROSS SIBLINGS & BRIDGES (↔): Engines 1, 2, 4, 5
    // -------------------------------------------------------------------------
    if (node.Children.length >= 2) {
        // Engine 4b: Cross-Bridge Valley Socket Snapping (Sibling B resolves Sibling A's UK_valley -> Parent K!)
        snapCrossBridgeValleySockets(node, localAdded, ctx);

        // Engine 1: Connected-Component Structural & Procedural Wiring Pattern Discovery
        discoverConnectedComponentMotifGaps(node, localAdded, ctx);

        // Engine 2: Cross-Part Story Unification (The Mendeleev Move) + Lateral Sibling Transfer
        unifyCrossPartStoriesAndTransfer(node, localAdded, ctx);
    }

    // Engine 5: Conditioned Minority Outliers + Sanitized AI Domain-Knowledge Tagger (§5 Zero-PII)
    await runSanitizedDomainTagger(node, localAdded, ctx);

    // -------------------------------------------------------------------------
    // MOVE 4 — ROLL UP (↑): Systemic `E` Rollup + Unique-ID Set Union
    // -------------------------------------------------------------------------
    rollupSystemicErrorPatterns(node, localAdded, ctx);

    const bundlesToUnion: EpistemicStateBundle[] = [
        node.State,
        localAdded,
        ...node.Children.map((c) => c.State),
        ...node.Bridges.map((b) => b.State),
    ];
    node.State = ctx.Sanitizer.UnionStates(bundlesToUnion);
    node.ValleyUnknown.SocketIds = [...node.State.UKValleyIds];
    node.ValleyUnknown.Summary =
        node.ValleyUnknown.SocketIds.length > 0
            ? `${node.ValleyUnknown.SocketIds.length} bounded Valley socket(s) active at "${node.Label}"`
            : `No open Valley cliffs at "${node.Label}" (remains open for unseen external sources)`;
}

/**
 * Generalized Layer 2 + Layer 3 + Layer 4 Loop:
 * Lets the AI Structural Investigator study the clean zero-PII Quotient Node & Bridges, propose its OWN
 * domain-appropriate notions & read-only aggregate SQL probes, execute them inside the Locked Aggregate
 * SQL Sandbox, and route every verified outcome strictly through §0 Epistemic Sanitization!
 */
async function runStructuralInvestigatorOnNode(
    node: QuotientNode,
    parentKnownIds: readonly string[],
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): Promise<void> {
    if (!ctx.StructuralInvestigator || !ctx.SqlSandbox) return;
    // Investigate cohesive Domain Parts (`Depth === 1`) and the Root cross-bridge layer (`Depth === 0`) once
    if (node.Depth > 1 || node.MemberTables.length === 0) return;
    if (ctx.InvestigatedNodeIds.has(node.Id)) return;
    ctx.InvestigatedNodeIds.add(node.Id);

    const nodeTableSet = new Set(node.MemberTables.map((t) => t.toLowerCase()));
    const nodeProfiles = ctx.Universe.Tables.filter((t) => nodeTableSet.has(t.QualifiedName.toLowerCase()));
    // For root cross-bridge synthesis, pass top spine/largest tables so context stays crisp & bounded
    const selectedProfiles =
        node.Depth === 0
            ? [...nodeProfiles].sort((a, b) => b.RowCount - a.RowCount).slice(0, 18)
            : nodeProfiles.slice(0, 18);

    const parentKnownSummaries = parentKnownIds
        .map((id) => ctx.Sanitizer.GetAtom(id))
        .filter((a): a is EpistemicAtom => Boolean(a && a.Track === 'K' && !a.RetiredByAtomId && a.Category !== 'entity-definition'))
        .slice(0, 12)
        .map((a) => `${a.Title}: ${a.Statement.slice(0, 140)}`);

    const relevantDocs = ctx.Universe.DocClaims.filter(
        (d) =>
            d.MatchedTables.length === 0 ||
            d.MatchedTables.some((m) => nodeTableSet.has(m.toLowerCase())),
    )
        .slice(0, 8)
        .map((d) => `[${d.SourceTitle}] ${d.Term}: ${d.Definition.slice(0, 160)}`);

    const invCtx: NodeInvestigationContext = {
        OrganizationName: ctx.OrganizationName,
        DomainHint: ctx.DomainHint,
        NodeId: node.Id,
        NodeLabel: node.Label,
        Depth: node.Depth,
        Tables: BuildSanitizedTableCards(selectedProfiles, ctx.Sanitizer),
        Bridges: node.Bridges.slice(0, 12).map((b) => ({
            Label: b.Label,
            FromNode: b.FromNodeId,
            ToNode: b.ToNodeId,
            CrossingLinks: b.CrossingLinks.slice(0, 6).map((l) => ({
                From: `${l.FromTable}.${l.FromColumn}`,
                To: `${l.ToTable}.${l.ToColumn}`,
                ContainmentRatio: l.ContainmentRatio,
                IsTimeDecayTrap: l.IsCurrentStateOnlyTrap,
            })),
        })),
        ParentKnownSummaries: parentKnownSummaries,
        RelevantDocExcerpts: relevantDocs,
        DatabaseDialect: ctx.SqlSandbox.Dialect,
    };

    const proposals = await ctx.StructuralInvestigator.ProposeProbes(invCtx);
    if (!proposals || proposals.length === 0) return;

    const executed: Array<{ Proposal: InvestigatorProbeProposal; Result: AggregateProbeExecutionResult }> = [];
    for (const proposal of proposals.slice(0, 6)) {
        if (!proposal || typeof proposal.AggregateSql !== 'string' || typeof proposal.ProbeId !== 'string') continue;
        const result = await ctx.SqlSandbox.ExecuteAggregateProbe(proposal, ctx.Privacy);
        executed.push({ Proposal: proposal, Result: result });
    }

    const successfulProbes = executed.filter((e) => e.Result.Executed && e.Result.RowCountReturned > 0);
    if (successfulProbes.length === 0) return;

    const findings = await ctx.StructuralInvestigator.SynthesizeFindings(invCtx, executed);
    for (const f of findings ?? []) {
        if (!f || typeof f.Title !== 'string' || typeof f.Statement !== 'string' || typeof f.TargetTable !== 'string') continue;
        const sourceKind =
            f.Track === 'K' && f.IsDeterministicProof
                ? 'verified-statistical-proof'
                : f.Track === 'UK_valley'
                  ? 'evidential-cliff'
                  : f.Track === 'E'
                    ? 'dq-peel'
                    : 'ai-domain-guess';

        const atom = ctx.Sanitizer.AdmitAtom({
            Id: `inv:${SlugifyId(node.Id)}:${SlugifyId(f.ProbeId)}:${SlugifyId(f.Title).slice(0, 32)}`,
            Track: f.Track,
            Category: f.Category,
            Title: f.Title,
            Statement: f.CounterfactualNote ? `${f.Statement} (${f.CounterfactualNote})` : f.Statement,
            SqlPredicate: f.SqlPredicate,
            Target: {
                EntityOrTable: f.TargetTable,
                Attribute: f.TargetAttribute,
                SlicePredicate: f.TargetSlicePredicate,
            },
            SourceKind: sourceKind,
            GenericityScore: node.Depth === 0 ? 0.8 : 0.55,
            ImpactScore: Math.max(0.1, Math.min(0.99, f.ImpactScore)),
            SurpriseScore: Math.max(0.1, Math.min(0.99, f.SurpriseScore)),
            Witness: {
                Summary: f.WitnessSummary,
                CutoffDate: f.CutoffDate,
            },
            ...(f.Track === 'UK_valley'
                ? {
                      ValleySocket: {
                          SocketId: `socket:inv:${SlugifyId(f.ProbeId)}`,
                          EntityScope: f.TargetTable,
                          PredictedCutoffDate: f.CutoffDate,
                          SuspectedOrigin:
                              f.SuspectedMissingOrigin ?? 'Unconnected external system, legacy era, or undocumented policy source',
                          CliffEvidence: [f.WitnessSummary],
                      },
                  }
                : {}),
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });

        if (atom.Track === 'K') added.KIds.push(atom.Id);
        else if (atom.Track === 'UK_local') added.UKLocalIds.push(atom.Id);
        else if (atom.Track === 'UK_valley') added.UKValleyIds.push(atom.Id);
        else added.EIds.push(atom.Id);
    }
}

/**
 * Active Skeptic (`0 / 1 / >=2` + plain clause-count parsimony — ZERO magic 32-bit MDL!):
 * Evaluates report/slide benchmarks whose target table lives inside `node`.
 */
function applyActiveSkepticBenchmarks(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): void {
    const memberSet = new Set(node.MemberTables.map((t) => t.toLowerCase()));
    const relevant = ctx.ReportBenchmarks.filter((bm) => {
        if (!bm.TargetTableHint) return node.Depth === 0;
        // Bind benchmark to the tightest node containing its target table (leaf or immediate domain)
        const matchesTable = memberSet.has(bm.TargetTableHint.toLowerCase());
        if (!matchesTable) return false;
        return node.Children.length === 0 || !node.Children.some((c) => c.MemberTables.some((t) => t.toLowerCase() === bm.TargetTableHint!.toLowerCase()));
    });

    for (const bm of relevant) {
        const candidates = bm.CandidateWorlds ?? [];
        if (candidates.length === 0) continue;

        const tolerance = 0.02; // 2% relative L1 tolerance (or exact within small counts)
        const scored = candidates.map((w) => {
            const relErr = computeRelativeL1Error(w, bm);
            return { World: w, RelError: relErr };
        });

        // Sort by error first, then plain Occam clause parsimony (`ClauseCount`)
        scored.sort((a, b) => a.RelError - b.RelError || a.World.ClauseCount - b.World.ClauseCount);
        const admissible = scored.filter((s) => s.RelError <= tolerance);

        // Case 0: Zero reachable worlds AND unfiltered positive upper bound falls short (W_max < y_obs) -> UK_valley!
        if (admissible.length === 0) {
            const maxUpperBound = Math.max(
                ...candidates.map((c) => c.UnfilteredUpperBound ?? c.EvaluatedTotal),
            );
            const earliestDate = candidates.map((c) => c.EarliestDataDate).filter(Boolean).sort()[0];
            const deficit = Math.max(0, bm.TotalObserved - maxUpperBound);

            if (maxUpperBound < bm.TotalObserved * (1 - tolerance)) {
                const atom = ctx.Sanitizer.AdmitAtom({
                    Id: `ukv:benchmark-deficit:${SlugifyId(bm.BenchmarkId)}`,
                    Track: 'UK_valley',
                    Category: 'missing-source-socket',
                    Title: `Provable data deficit for "${bm.MetricName}" (${maxUpperBound.toLocaleString()} max in DB vs ${bm.TotalObserved.toLocaleString()} reported)`,
                    Statement: `Even the unfiltered upper bound on \`${bm.TargetTableHint ?? node.Label}\` (${maxUpperBound.toLocaleString()}) falls short of "${bm.SourceTitle}" (${bm.TotalObserved.toLocaleString()} as of ${bm.AsOfDate ?? 'report date'}) by ${deficit.toLocaleString()} records. This proves missing historical or external records rather than a SQL filter error.`,
                    Target: { EntityOrTable: bm.TargetTableHint ?? node.Label },
                    SourceKind: 'evidential-cliff',
                    GenericityScore: 0.55,
                    ImpactScore: 0.96,
                    SurpriseScore: 0.94,
                    Witness: {
                        Summary: `Upper bound W_max=${maxUpperBound.toLocaleString()} < observed y=${bm.TotalObserved.toLocaleString()} (deficit: ${deficit.toLocaleString()})`,
                        ObservedValue: bm.TotalObserved,
                        ReachableUpperBound: maxUpperBound,
                        CutoffDate: earliestDate,
                    },
                    ValleySocket: {
                        SocketId: `socket:deficit:${SlugifyId(bm.BenchmarkId)}`,
                        EntityScope: `${bm.MetricName} on ${bm.TargetTableHint ?? node.Label}`,
                        PredictedCutoffDate: earliestDate,
                        ObservedUpperBound: maxUpperBound,
                        DemandedTarget: bm.TotalObserved,
                        EstimatedMissingVolume: deficit,
                        SuspectedOrigin: earliestDate
                            ? `Unmigrated legacy system or external archive holding records prior to ${earliestDate}`
                            : 'External operational system or offline spreadsheet not yet connected to this warehouse',
                        CliffEvidence: [
                            `Unfiltered DB upper bound (${maxUpperBound.toLocaleString()}) < reported total (${bm.TotalObserved.toLocaleString()})`,
                            ...(earliestDate ? [`Warehouse history starts abruptly around ${earliestDate}`] : []),
                        ],
                        SafeRegionQualification: earliestDate
                            ? `Safe ONLY for records >= ${earliestDate}; refuse to extrapolate full historical totals without bridging the legacy source`
                            : `Do not report warehouse count as complete organizational total for "${bm.MetricName}"`,
                    },
                    DerivedFromIds: [],
                    RequiresHumanApproval: true,
                });
                added.UKValleyIds.push(atom.Id);
            }
            continue;
        }

        // Case 1: Unique winner (`|admissible| === 1`, or best strictly separates from next rival) -> K!
        const best = admissible[0];
        const distinctRivals = admissible.slice(1).filter(
            (r) => r.World.SqlPredicate.trim().toLowerCase() !== best.World.SqlPredicate.trim().toLowerCase(),
        );

        if (distinctRivals.length === 0) {
            const kAtom = ctx.Sanitizer.AdmitAtom({
                Id: `k:tomography:${SlugifyId(bm.BenchmarkId)}`,
                Track: 'K',
                Category: 'business-rule',
                Title: `${bm.MetricName} (Verified against "${bm.SourceTitle}")`,
                Statement: `Verified canonical rule for "${bm.MetricName}": \`${best.World.SqlPredicate}\` uniquely matches "${bm.SourceTitle}" (${best.World.EvaluatedTotal.toLocaleString()} vs ${bm.TotalObserved.toLocaleString()}, ${(best.RelError * 100).toFixed(2)}% L1 diff, ${best.World.ClauseCount} clause(s)) with 0 surviving Skeptic rivals.`,
                SqlPredicate: best.World.SqlPredicate,
                Target: {
                    EntityOrTable: bm.TargetTableHint ?? node.Label,
                    Attribute: bm.MetricName,
                },
                SourceKind: 'report-tomography-unique',
                GenericityScore: 0.55,
                ImpactScore: 0.94,
                SurpriseScore: 0.5,
                Witness: {
                    Summary: `Unique admissible rule matching ${bm.TotalObserved.toLocaleString()} within ${(best.RelError * 100).toFixed(2)}% L1 error (0 rivals)`,
                    ObservedValue: bm.TotalObserved,
                    ReachableUpperBound: best.World.UnfilteredUpperBound,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            added.KIds.push(kAtom.Id);
            continue;
        }

        // Case >=2: Active Skeptic picks rival maximizing behavioral/numeric disagreement -> UK_local counterfactual!
        let maxRival = distinctRivals[0];
        let maxDiff = Math.abs(maxRival.World.EvaluatedTotal - best.World.EvaluatedTotal);
        for (const r of distinctRivals) {
            const diff = Math.abs(r.World.EvaluatedTotal - best.World.EvaluatedTotal);
            if (diff > maxDiff) {
                maxDiff = diff;
                maxRival = r;
            }
        }

        const ukAtom = ctx.Sanitizer.AdmitAtom({
            Id: `uk:skeptic-tie:${SlugifyId(bm.BenchmarkId)}`,
            Track: 'UK_local',
            Category: 'exploratory-guess',
            Title: `Competing valid definitions for "${bm.MetricName}" (${admissible.length} rules tie on "${bm.SourceTitle}")`,
            Statement: `Both \`${best.World.SqlPredicate}\` (${best.World.EvaluatedTotal.toLocaleString()}) and rival \`${maxRival.World.SqlPredicate}\` (${maxRival.World.EvaluatedTotal.toLocaleString()}) match "${bm.SourceTitle}" within ${(tolerance * 100).toFixed(0)}% tolerance. Active Skeptic blocked premature promotion to K until SME confirms which slice belongs in "${bm.MetricName}".`,
            SqlPredicate: best.World.SqlPredicate,
            Target: {
                EntityOrTable: bm.TargetTableHint ?? node.Label,
                Attribute: bm.MetricName,
            },
            SourceKind: 'skeptic-tie',
            GenericityScore: 0.52,
            ImpactScore: 0.92,
            SurpriseScore: 0.86,
            Witness: {
                Summary: `${admissible.length} rival SQL rules tie within ${(tolerance * 100).toFixed(0)}% on "${bm.SourceTitle}" (${best.World.EvaluatedTotal.toLocaleString()} vs ${maxRival.World.EvaluatedTotal.toLocaleString()})`,
                ObservedValue: bm.TotalObserved,
            },
            Counterfactual: {
                PrimaryRule: best.World.SqlPredicate,
                RivalRule: maxRival.World.SqlPredicate,
                SeparatingSlice: `${best.World.Label} vs ${maxRival.World.Label}`,
                PrimaryOutcome: best.World.EvaluatedTotal,
                RivalOutcome: maxRival.World.EvaluatedTotal,
                MetricLabel: bm.MetricName,
                ClauseCountPrimary: best.World.ClauseCount,
                ClauseCountRival: maxRival.World.ClauseCount,
            },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });
        added.UKLocalIds.push(ukAtom.Id);
    }
}

/**
 * Engine 3 — Bridge Dynamics (*Loom Run Backwards*) + Temporal Clocks & Data Cliffs.
 */
function applyBridgeDynamicsAndClocks(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): void {
    const memberSet = new Set(node.MemberTables.map((t) => t.toLowerCase()));
    const relevant = ctx.TemporalObservations.filter((obs) => {
        const hasFrom = memberSet.has(obs.FromTable.toLowerCase());
        const hasTo = memberSet.has(obs.ToTable.toLowerCase());
        if (!hasFrom || !hasTo) return false;
        // Attach at the lowest node containing both endpoints
        return !node.Children.some(
            (c) =>
                c.MemberTables.some((t) => t.toLowerCase() === obs.FromTable.toLowerCase()) &&
                c.MemberTables.some((t) => t.toLowerCase() === obs.ToTable.toLowerCase()),
        );
    });

    for (const obs of relevant) {
        // Check for abrupt pre-cutoff cliff -> UK_valley socket!
        if (
            obs.CutoffDate &&
            typeof obs.PreCutoffRowCount === 'number' &&
            typeof obs.PostCutoffRowCount === 'number' &&
            obs.PostCutoffRowCount >= 20 &&
            obs.PreCutoffRowCount <= obs.PostCutoffRowCount * 0.05
        ) {
            const cliffAtom = ctx.Sanitizer.AdmitAtom({
                Id: `ukv:time-cliff:${SlugifyId(obs.ObservationId)}`,
                Track: 'UK_valley',
                Category: 'missing-source-socket',
                Title: `Abrupt historical cliff at ${obs.CutoffDate} on \`${obs.FromTable}\``,
                Statement: `Volume on \`${obs.FromTable}\` jumps from ${obs.PreCutoffRowCount.toLocaleString()} pre-${obs.CutoffDate} to ${obs.PostCutoffRowCount.toLocaleString()} post-${obs.CutoffDate}. Pre-cutoff organizational history appears absent from this schema.`,
                Target: { EntityOrTable: obs.FromTable },
                SourceKind: 'evidential-cliff',
                GenericityScore: 0.45,
                ImpactScore: 0.88,
                SurpriseScore: 0.84,
                Witness: {
                    Summary: `Volume cliff at ${obs.CutoffDate}: ${obs.PreCutoffRowCount.toLocaleString()} before vs ${obs.PostCutoffRowCount.toLocaleString()} after`,
                    CutoffDate: obs.CutoffDate,
                    RowCount: obs.PostCutoffRowCount,
                },
                ValleySocket: {
                    SocketId: `socket:cliff:${SlugifyId(obs.ObservationId)}`,
                    EntityScope: obs.FromTable,
                    PredictedCutoffDate: obs.CutoffDate,
                    SuspectedOrigin: `Legacy system / pre-migration archive active prior to ${obs.CutoffDate}`,
                    CliffEvidence: [
                        `Pre-${obs.CutoffDate} rows (${obs.PreCutoffRowCount}) < 5% of post-cutoff volume (${obs.PostCutoffRowCount})`,
                    ],
                    SafeRegionQualification: `Historical trend metrics on \`${obs.FromTable}\` are complete ONLY for dates >= ${obs.CutoffDate}`,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            added.UKValleyIds.push(cliffAtom.Id);
        }

        // High-confidence deterministic temporal invariant (`grace-offset` >= 98% or `fiscal-clock` >= 2.5x) -> K!
        const isProvenInvariant =
            (obs.Kind === 'grace-offset' && (obs.SatisfactionRate ?? 0) >= 0.98) ||
            (obs.Kind === 'fiscal-clock' && (obs.ConcentrationRatio ?? 0) >= 2.5);

        const atomId = isProvenInvariant
            ? `k:dynamic:${SlugifyId(obs.ObservationId)}`
            : `uk:dynamic:${SlugifyId(obs.ObservationId)}`;

        const atom = ctx.Sanitizer.AdmitAtom({
            Id: atomId,
            Track: isProvenInvariant ? 'K' : 'UK_local',
            Category: obs.Kind === 'fiscal-clock' ? 'temporal-clock' : 'process-dynamic',
            Title: buildDynamicHeadline(obs),
            Statement: obs.Description,
            Target: {
                EntityOrTable: obs.FromTable,
                Relation: obs.FromTable === obs.ToTable ? undefined : `${obs.FromTable} -> ${obs.ToTable}`,
            },
            SourceKind: isProvenInvariant ? 'verified-statistical-proof' : 'ungrounded-regime',
            GenericityScore: obs.Kind === 'fiscal-clock' ? 0.72 : 0.48,
            ImpactScore: isProvenInvariant ? 0.9 : 0.8,
            SurpriseScore: obs.Kind === 'behavioral-lift' ? 0.88 : 0.72,
            Witness: {
                Summary: buildDynamicWitnessSummary(obs),
                RowCount: obs.SupportCount,
                RatioOrLift: obs.LiftMultiplier ?? obs.ConcentrationRatio,
                AffectedShare: obs.SatisfactionRate,
            },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });

        if (atom.Track === 'K') added.KIds.push(atom.Id);
        else added.UKLocalIds.push(atom.Id);

        // If a proven >=98% invariant has <2% violator rows, peel those exact exceptions onto Track E!
        if (isProvenInvariant && typeof obs.SatisfactionRate === 'number' && obs.SatisfactionRate < 1.0 && obs.SupportCount > 0) {
            const violators = Math.max(1, Math.round(obs.SupportCount * (1 - obs.SatisfactionRate)));
            const outlierErr = ctx.Sanitizer.AdmitAtom({
                Id: `err:law-outlier:${SlugifyId(obs.ObservationId)}`,
                Track: 'E',
                Category: 'data-hygiene-defect',
                Title: `${violators.toLocaleString()} exception rows violating "${buildDynamicHeadline(obs)}"`,
                Statement: `Conditioned on proven invariant "${obs.Description}" (${(obs.SatisfactionRate * 100).toFixed(2)}% satisfaction), ${violators.toLocaleString()} outlier rows break the rule — high-precision Steward fix queue with zero false alarms.`,
                Target: { EntityOrTable: obs.FromTable },
                SourceKind: 'dq-peel',
                GenericityScore: 0.2,
                ImpactScore: 0.62,
                SurpriseScore: 0.58,
                Witness: {
                    Summary: `${violators.toLocaleString()} / ${obs.SupportCount.toLocaleString()} rows (${((1 - obs.SatisfactionRate) * 100).toFixed(2)}%) violate proven invariant`,
                    RowCount: violators,
                    AffectedShare: 1 - obs.SatisfactionRate,
                },
                DerivedFromIds: [atom.Id],
                RequiresHumanApproval: true,
            });
            added.EIds.push(outlierErr.Id);
        }

        const insight: BridgeDynamicInsight = {
            Id: `insight:${SlugifyId(obs.ObservationId)}`,
            NodeId: node.Id,
            Kind: obs.Kind,
            Headline: buildDynamicHeadline(obs),
            Explanation: obs.Description,
            MedianLagDays: obs.MedianLagDays,
            LiftMultiplier: obs.LiftMultiplier,
            SupportCount: obs.SupportCount,
            Track: atom.Track,
            AtomId: atom.Id,
        };
        if (!node.Dynamics.some((d) => d.Id === insight.Id)) {
            node.Dynamics.push(insight);
        }
        // Also attach directly onto the matching bridge when crossing between two children
        const matchingBridge = node.Bridges.find((b) => {
            const fromNode = node.Children.find((c) => c.Id === b.FromNodeId);
            const toNode = node.Children.find((c) => c.Id === b.ToNodeId);
            if (!fromNode || !toNode) return false;
            const fHasA = fromNode.MemberTables.some((t) => t.toLowerCase() === obs.FromTable.toLowerCase());
            const tHasB = toNode.MemberTables.some((t) => t.toLowerCase() === obs.ToTable.toLowerCase());
            const fHasB = fromNode.MemberTables.some((t) => t.toLowerCase() === obs.ToTable.toLowerCase());
            const tHasA = toNode.MemberTables.some((t) => t.toLowerCase() === obs.FromTable.toLowerCase());
            return (fHasA && tHasB) || (fHasB && tHasA);
        });
        if (matchingBridge && !matchingBridge.Dynamics.some((d) => d.Id === insight.Id)) {
            insight.BridgeId = matchingBridge.Id;
            matchingBridge.Dynamics.push(insight);
        }
    }
}

/**
 * Engine 4b — Cross-Bridge Valley Socket Snapping (`UK_valley` in Child A + Sibling B across Bridge -> Parent K!).
 */
function snapCrossBridgeValleySockets(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): void {
    for (const bridge of node.Bridges) {
        if (bridge.TemporalRelation !== 'era-handoff' && bridge.CrossingLinks.length === 0) continue;
        const childA = node.Children.find((c) => c.Id === bridge.FromNodeId);
        const childB = node.Children.find((c) => c.Id === bridge.ToNodeId);
        if (!childA || !childB) continue;

        const trySnap = (deficitChild: QuotientNode, donorChild: QuotientNode): void => {
            // Donor must have legacy/schema identity tables bridged across this bridge
            const donorHasBridgeData = bridge.CrossingLinks.some((l) => l.ContainmentRatio >= 0.7);
            if (!donorHasBridgeData && bridge.TemporalRelation !== 'era-handoff') return;

            for (const socketAtomId of [...deficitChild.State.UKValleyIds]) {
                const socketAtom = ctx.Sanitizer.GetAtom(socketAtomId);
                if (!socketAtom || socketAtom.RetiredByAtomId || !socketAtom.ValleySocket) continue;
                // Only snap time-cliff / missing-history sockets when donor is a distinct schema or legacy counterpart
                const isDistinctSystem =
                    deficitChild.Id !== donorChild.Id &&
                    (bridge.TemporalRelation === 'era-handoff' ||
                        donorChild.Label.toLowerCase().includes('legacy') ||
                        donorChild.Label.toLowerCase().includes('personify') ||
                        donorChild.Label.toLowerCase().includes('archive'));
                if (!isDistinctSystem) continue;

                const resolvedId = `k:era-snap:${SlugifyId(deficitChild.Id)}:${SlugifyId(donorChild.Id)}:${SlugifyId(socketAtomId)}`;
                const cutoff = socketAtom.ValleySocket.PredictedCutoffDate;
                const resolvedAtom = ctx.Sanitizer.AdmitAtom({
                    Id: resolvedId,
                    Track: 'K',
                    Category: 'era-handoff',
                    Title: `Cross-Era Bridge: \`${deficitChild.Label}\` Supersedes \`${donorChild.Label}\`${cutoff ? ` (cutover ${cutoff})` : ''}`,
                    Statement: `Connected sibling "${donorChild.Label}" across bridge "${bridge.Label}" snaps directly into "${deficitChild.Label}"'s Valley deficit socket ("${socketAtom.Title}"), retiring the missing-history gap via a verified \`Supersedes\` handoff.`,
                    Target: {
                        EntityOrTable: deficitChild.SpineTable ?? deficitChild.Label,
                        Relation: `${deficitChild.Label} Supersedes ${donorChild.Label}`,
                    },
                    SourceKind: 'cross-bridge-resolution',
                    GenericityScore: Math.min(0.95, node.GenericityScore),
                    ImpactScore: 0.96,
                    SurpriseScore: 0.92,
                    Witness: {
                        Summary: `Bridge overlap ${(bridge.OverlapScore * 100).toFixed(0)}% between "${donorChild.Label}" and "${deficitChild.Label}" resolves deficit socket "${socketAtom.ValleySocket.SocketId}"`,
                        CutoffDate: cutoff,
                        SupportingPartIds: [deficitChild.Id, donorChild.Id],
                    },
                    DerivedFromIds: [],
                    RequiresHumanApproval: true,
                });

                ctx.Sanitizer.RetireAtom(socketAtomId, resolvedAtom.Id);
                added.KIds.push(resolvedAtom.Id);
                bridge.State = ctx.Sanitizer.UnionStates([
                    bridge.State,
                    { KIds: [resolvedAtom.Id], UKLocalIds: [], UKValleyIds: [], EIds: [] },
                ]);
            }
        };

        trySnap(childA, childB);
        trySnap(childB, childA);
    }
}

/**
 * Engine 1 — Connected-Component Structural & Procedural Wiring Pattern Matching.
 * Finds disconnected components inside `node` and compares their wiring against sibling components
 * and cross-tenant `ProceduralMotif[]` to emit surgical missing-bridge / missing-twin hypotheses.
 */
function discoverConnectedComponentMotifGaps(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): void {
    // Compute connected components across `node.Children` via `node.Bridges`
    const adj = new Map<string, Set<string>>();
    for (const c of node.Children) adj.set(c.Id, new Set());
    for (const b of node.Bridges) {
        adj.get(b.FromNodeId)?.add(b.ToNodeId);
        adj.get(b.ToNodeId)?.add(b.FromNodeId);
    }

    const visited = new Set<string>();
    const components: QuotientNode[][] = [];
    for (const c of node.Children) {
        if (visited.has(c.Id)) continue;
        const comp: QuotientNode[] = [];
        const queue = [c];
        visited.add(c.Id);
        while (queue.length > 0) {
            const cur = queue.shift()!;
            comp.push(cur);
            for (const nbId of adj.get(cur.Id) ?? []) {
                if (!visited.has(nbId)) {
                    visited.add(nbId);
                    const nb = node.Children.find((x) => x.Id === nbId);
                    if (nb) queue.push(nb);
                }
            }
        }
        components.push(comp);
    }

    // 1a. Isolated / disconnected components sitting alongside connected domain components -> UK_local missing-bridge guess!
    if (components.length >= 2) {
        const largest = [...components].sort((a, b) => b.length - a.length)[0];
        const largestSpine = largest[0]?.SpineTable ?? largest[0]?.Label ?? 'core domain';
        for (const comp of components) {
            if (comp === largest) continue;
            const compRoot = comp[0];
            if (!compRoot) continue;
            const atom = ctx.Sanitizer.AdmitAtom({
                Id: `uk:comp-gap:${SlugifyId(node.Id)}:${SlugifyId(compRoot.Id)}`,
                Track: 'UK_local',
                Category: 'exploratory-guess',
                Title: `Disconnected component "${compRoot.Label}" has 0 declared bridges to "${largest[0]?.Label ?? 'main graph'}"`,
                Statement: `Connected-component analysis at "${node.Label}" found "${compRoot.Label}" (${compRoot.MemberTables.length} table(s)) structurally isolated from the primary connected cluster anchored on \`${largestSpine}\`. Check whether an undeclared organic key, view, or external sync links them — or if it represents an independent workflow.`,
                Target: {
                    EntityOrTable: compRoot.SpineTable ?? compRoot.Label,
                    Relation: `${compRoot.Label} ?-> ${largest[0]?.Label ?? 'Core'}`,
                },
                SourceKind: 'connected-component-motif',
                GenericityScore: Math.min(0.85, node.GenericityScore),
                ImpactScore: 0.74,
                SurpriseScore: 0.78,
                Witness: {
                    Summary: `${components.length} disconnected components inside "${node.Label}"; "${compRoot.Label}" has 0 bridges to main component (${largest.length} parts)`,
                    SupportingPartIds: [compRoot.Id, largest[0]?.Id ?? node.Id],
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            added.UKLocalIds.push(atom.Id);
        }
    }

    // 1b. Lateral Missing-Twin Socket: ONLY fire when sibling has a verified cross-bridge era-handoff Supersedes rule
    const eraSupersessions = node.State.KIds.map((id) => ctx.Sanitizer.GetAtom(id)).filter(
        (a): a is EpistemicAtom =>
            Boolean(
                a &&
                    !a.RetiredByAtomId &&
                    a.Category === 'era-handoff' &&
                    a.SourceKind === 'cross-bridge-resolution',
            ),
    );
    if (eraSupersessions.length > 0 && node.Depth > 0) {
        const cutoff = eraSupersessions.map((e) => e.Witness.CutoffDate).find(Boolean);
        for (const child of node.Children) {
            const hasEraBridge = node.Bridges.some(
                (b) => (b.FromNodeId === child.Id || b.ToNodeId === child.Id) && b.TemporalRelation === 'era-handoff',
            );
            const alreadyHasValley = child.State.UKValleyIds.length > 0;
            if (!hasEraBridge && !alreadyHasValley && child.RoleTag !== 'actor-directory' && child.RoleTag !== 'isolated-component') {
                const twinSocket = ctx.Sanitizer.AdmitAtom({
                    Id: `ukv:missing-twin:${SlugifyId(child.Id)}`,
                    Track: 'UK_valley',
                    Category: 'missing-source-socket',
                    Title: `Missing legacy twin suspected for "${child.Label}"${cutoff ? ` (prior to ${cutoff})` : ''}`,
                    Statement: `Sibling module(s) under "${node.Label}" show a verified cross-era cutover${cutoff ? ` around ${cutoff}` : ''}, yet "${child.Label}" has no linked legacy counterpart. Check whether pre-cutover "${child.Label}" history is missing or housed in an unconnected archive.`,
                    Target: { EntityOrTable: child.SpineTable ?? child.Label },
                    SourceKind: 'evidential-cliff',
                    GenericityScore: 0.55,
                    ImpactScore: 0.78,
                    SurpriseScore: 0.85,
                    Witness: {
                        Summary: `Procedural era-twin motif: sibling has verified Supersedes cutover while "${child.Label}" lacks a legacy bridge`,
                        CutoffDate: cutoff,
                        SupportingPartIds: [child.Id],
                    },
                    ValleySocket: {
                        SocketId: `socket:twin:${SlugifyId(child.Id)}`,
                        EntityScope: child.Label,
                        PredictedCutoffDate: cutoff,
                        SuspectedOrigin: `Unconnected pre-cutover legacy dataset mirroring "${child.Label}"`,
                        CliffEvidence: [`Sibling module has verified era handoff; "${child.Label}" has 0 era-handoff bridges`],
                    },
                    DerivedFromIds: [],
                    RequiresHumanApproval: true,
                });
                added.UKValleyIds.push(twinSocket.Id);
            }
        }
    }
}

/**
 * Engine 2 — Cross-Part Story Unification (*The Mendeleev Move*) + Lateral Sibling Transfer (`K -> UK_local`).
 */
function unifyCrossPartStoriesAndTransfer(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): void {
    // 2a. Self-Reference Story Unification: distinguishes Actor Umbrella Flow-Down vs Transaction Reversal/Amendment Chain!
    const partsWithSelfRef = node.Children.filter((c) =>
        c.MemberTables.some((t) => Boolean(ctx.Universe.TablesByQualified.get(t.toLowerCase())?.ParentSelfRefColumn)),
    );
    const partsWithDivergentRegime = node.Children.filter((c) =>
        c.State.UKLocalIds.some((id) => ctx.Sanitizer.GetAtom(id)?.Category === 'behavioral-regime'),
    );

    if (partsWithSelfRef.length > 0 && partsWithDivergentRegime.length > 0) {
        for (const hPart of partsWithSelfRef) {
            const hierTable = hPart.MemberTables.find((t) =>
                Boolean(ctx.Universe.TablesByQualified.get(t.toLowerCase())?.ParentSelfRefColumn),
            )!;
            const hierProfile = ctx.Universe.TablesByQualified.get(hierTable.toLowerCase())!;
            const hierCol = hierProfile.ParentSelfRefColumn!;
            const isReversalChain = hierProfile.SelfRefKind === 'reversal-amendment-chain';

            for (const rPart of partsWithDivergentRegime) {
                if (rPart.Id === hPart.Id) continue;
                const bridge = node.Bridges.find(
                    (b) =>
                        (b.FromNodeId === hPart.Id && b.ToNodeId === rPart.Id) ||
                        (b.FromNodeId === rPart.Id && b.ToNodeId === hPart.Id),
                );
                if (!bridge) continue;

                const regimeAtom = rPart.State.UKLocalIds.map((id) => ctx.Sanitizer.GetAtom(id)).find(
                    (a) =>
                        a &&
                        a.Category === 'behavioral-regime' &&
                        typeof a.Witness.RatioOrLift === 'number' &&
                        a.Witness.RatioOrLift >= 1.8,
                );
                if (!regimeAtom) continue;

                const storyAtom = ctx.Sanitizer.AdmitAtom({
                    Id: isReversalChain
                        ? `uk:story-reversal:${SlugifyId(hPart.Id)}:${SlugifyId(rPart.Id)}`
                        : `uk:story-umbrella:${SlugifyId(hPart.Id)}:${SlugifyId(rPart.Id)}`,
                    Track: 'UK_local',
                    Category: 'exploratory-guess',
                    Title: isReversalChain
                        ? `Unified Rule Guess: Reversal / Replacement Chain via \`${hierTable}.${hierCol}\` ↔ "${rPart.Label}"`
                        : `Unified Org Rule Guess: Parent-Child Flow-Down across "${hPart.Label}" ↔ "${rPart.Label}"`,
                    Statement: isReversalChain
                        ? `Cross-part unification links self-referential revision chain \`${hierTable}.${hierCol}\` across bridge "${bridge.Label}" to behavioral divergence "${regimeAtom.Title}" in "${rPart.Label}". Hypothesis: amended/reversed/replaced records must be netted or excluded so gross financial/claim totals do not double-count superseded entries.`
                        : `Cross-part unification links hierarchy column \`${hierTable}.${hierCol}\` in "${hPart.Label}" across bridge "${bridge.Label}" to the sharp behavioral cohort "${regimeAtom.Title}" in "${rPart.Label}". Hypothesis: parent entities pay/own canonical status while child entities inherit benefits or zero-dollar rates.`,
                    Target: {
                        EntityOrTable: hierTable,
                        Attribute: hierCol,
                        Relation: `${hPart.Label} -> ${rPart.Label}`,
                    },
                    SourceKind: 'connected-component-motif',
                    GenericityScore: 0.78,
                    ImpactScore: 0.91,
                    SurpriseScore: 0.93,
                    Witness: {
                        Summary: `Links ${isReversalChain ? 'reversal/amendment chain' : 'self-hierarchy'} \`${hierTable}.${hierCol}\` + bridged behavioral regime (${regimeAtom.Witness.Summary})`,
                        SupportingPartIds: [hPart.Id, rPart.Id],
                        RatioOrLift: regimeAtom.Witness.RatioOrLift,
                    },
                    DerivedFromIds: [regimeAtom.Id],
                    RequiresHumanApproval: true,
                });
                added.UKLocalIds.push(storyAtom.Id);

                // Project down laterally onto untouched 3rd sibling parts!
                for (const sibling of node.Children) {
                    if (sibling.Id === hPart.Id || sibling.Id === rPart.Id) continue;
                    if (sibling.RoleTag === 'isolated-component') continue;
                    const siblingProbe = ctx.Sanitizer.AdmitAtom({
                        Id: `uk:sibling-probe:${SlugifyId(storyAtom.Id)}:${SlugifyId(sibling.Id)}`,
                        Track: 'UK_local',
                        Category: 'exploratory-guess',
                        Title: isReversalChain
                            ? `Sibling Probe on "${sibling.Label}": Must reversed/superseded rows be excluded here too?`
                            : `Sibling Probe on "${sibling.Label}": Does Parent-Child Flow-Down apply here too?`,
                        Statement: isReversalChain
                            ? `Projected laterally from \`${hierTable}.${hierCol}\`: verify whether "${sibling.Label}" joins to reversed/replaced rows that must be netted out of standard KPI totals.`
                            : `Projected laterally from "${hPart.Label}" ↔ "${rPart.Label}": check whether "${sibling.Label}" also distinguishes direct paying entities (\`${hierCol} IS NULL\`) from sponsored/child entities.`,
                        Target: { EntityOrTable: sibling.SpineTable ?? sibling.Label },
                        SourceKind: 'sibling-transfer',
                        GenericityScore: 0.52,
                        ImpactScore: 0.72,
                        SurpriseScore: 0.82,
                        Witness: {
                            Summary: `Lateral transfer from unified rule across sibling parts "${hPart.Label}" and "${rPart.Label}"`,
                            SupportingPartIds: [hPart.Id, rPart.Id, sibling.Id],
                        },
                        DerivedFromIds: [storyAtom.Id],
                        RequiresHumanApproval: true,
                    });
                    added.UKLocalIds.push(siblingProbe.Id);
                }
            }
        }
    }

    // 2b. Lateral Transfer of Proven `K` Rules (e.g., Date-Window PreferredOver Stale Status -> sibling parts)
    const provenRules = node.Children.flatMap((c) =>
        c.State.KIds.map((id) => ({ Child: c, Atom: ctx.Sanitizer.GetAtom(id) })),
    ).filter(
        (x): x is { Child: QuotientNode; Atom: EpistemicAtom } =>
            Boolean(x.Atom && !x.Atom.RetiredByAtomId && x.Atom.Category === 'business-rule' && x.Atom.SqlPredicate),
    );

    for (const { Child: sourceChild, Atom: proven } of provenRules) {
        const usesDateWindow = /(date|grace|begin|end|cycle|fiscal)/i.test(proven.SqlPredicate ?? '');
        if (!usesDateWindow) continue;

        for (const sibling of node.Children) {
            if (sibling.Id === sourceChild.Id) continue;
            const siblingHasStatusAndDate = sibling.MemberTables.some((t) => {
                const tp = ctx.Universe.TablesByQualified.get(t.toLowerCase());
                return Boolean(
                    tp &&
                        tp.DateColumns.length > 0 &&
                        tp.SafeEnumColumns.some((e) => /status/i.test(e.ColumnName)),
                );
            });
            if (!siblingHasStatusAndDate) continue;

            const transferAtom = ctx.Sanitizer.AdmitAtom({
                Id: `uk:transfer-date-rule:${SlugifyId(proven.Id)}:${SlugifyId(sibling.Id)}`,
                Track: 'UK_local',
                Category: 'exploratory-guess',
                Title: `Sibling Rule Guess on "${sibling.Label}": Prefer date window over stored Status?`,
                Statement: `Verified rule "${proven.Title}" in sibling "${sourceChild.Label}" relies on date-window logic (\`${proven.SqlPredicate}\`). Check whether "${sibling.Label}" similarly requires date-window filtering instead of its stored status column.`,
                Target: { EntityOrTable: sibling.SpineTable ?? sibling.Label },
                SourceKind: 'sibling-transfer',
                GenericityScore: 0.48,
                ImpactScore: 0.76,
                SurpriseScore: 0.74,
                Witness: {
                    Summary: `Sibling "${sourceChild.Label}" uses verified date-window predicate; "${sibling.Label}" has matching date + status columns`,
                    SupportingPartIds: [sourceChild.Id, sibling.Id],
                },
                DerivedFromIds: [proven.Id],
                RequiresHumanApproval: true,
            });
            added.UKLocalIds.push(transferAtom.Id);
        }
    }
}

/**
 * Engine 5 — Zero-PII Sanitized AI Domain-Knowledge Tagger (§3 Engine 5 & §5).
 * Builds strictly anonymized aggregate anomaly packets and locks EVERY returned suggestion into
 * `UK_local` or `UK_valley` via `EpistemicSanitizer` (mechanically forbidden from entering `K`!).
 */
async function runSanitizedDomainTagger(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): Promise<void> {
    // Only invoke domain tagger at root or mid-level domain nodes (avoids per-leaf churn)
    if (node.Children.length === 0 && node.Depth > 1) return;

    const candidateRegimes = [...node.State.UKLocalIds, ...added.UKLocalIds]
        .map((id) => ctx.Sanitizer.GetAtom(id))
        .filter(
            (a): a is EpistemicAtom =>
                Boolean(
                    a &&
                        !a.RetiredByAtomId &&
                        !ctx.Sanitizer.GetAtom(`uk:ai-tag:${SlugifyId(a.Id)}`) &&
                        (a.Category === 'behavioral-regime' || a.Category === 'exploratory-guess') &&
                        a.SourceKind !== 'ai-domain-guess' &&
                        a.SurpriseScore >= 0.7,
                ),
        )
        .slice(0, 6);

    if (candidateRegimes.length === 0) return;

    const packets: SanitizedDomainAnomalyPacket[] = candidateRegimes.map((atom) => {
        const tp = ctx.Universe.TablesByQualified.get(atom.Target.EntityOrTable.toLowerCase());
        const safeCodes = tp ? tp.SafeEnumColumns.flatMap((c) => c.AllowedValues).slice(0, 10) : [];
        return {
            PacketId: `pkt:${SlugifyId(atom.Id)}`,
            OrgDomainContext: ctx.Sanitizer.ScrubText(ctx.DomainHint || 'General Enterprise'),
            NodeLabel: ctx.Sanitizer.ScrubText(node.Label),
            AnomalyKind:
                atom.Category === 'behavioral-regime'
                    ? 'conditioned-minority-outlier'
                    : 'cross-part-story',
            AggregateFacts: [ctx.Sanitizer.ScrubText(atom.Statement)],
            NumericWitness: {
                ...atom.Witness,
                Summary: ctx.Sanitizer.ScrubText(atom.Witness.Summary),
            },
            SafeEnumCodes: safeCodes,
        };
    });

    const suggestions: DomainTagSuggestion[] = ctx.DomainTagger
        ? await ctx.DomainTagger(packets)
        : deterministicDomainTaggerFallback(packets);

    for (const s of suggestions) {
        const sourceAtom = candidateRegimes.find((a) => `pkt:${SlugifyId(a.Id)}` === s.PacketId);
        if (!sourceAtom) continue;

        // §0 Enforcement: Even if an external tagger somehow attempted Track='K', AdmitAtom locks
        // `SourceKind: 'ai-domain-guess'` strictly into UK_local / UK_valley (`IsFact: false`)!
        const sliceRef = sourceAtom.SqlPredicate ? ` [Slice: \`${sourceAtom.SqlPredicate}\`]` : '';
        const taggedAtom = ctx.Sanitizer.AdmitAtom({
            Id: `uk:ai-tag:${SlugifyId(sourceAtom.Id)}`,
            Track: s.RecommendedTrack,
            Category: s.RecommendedTrack === 'UK_valley' ? 'missing-source-socket' : 'exploratory-guess',
            Title: s.SuggestedRuleTitle,
            Statement: `${s.SuggestedHypothesis}${sliceRef} (${s.CounterfactualImpactNote})`,
            SqlPredicate: sourceAtom.SqlPredicate,
            Target: sourceAtom.Target,
            SourceKind: 'ai-domain-guess',
            GenericityScore: Math.min(0.85, sourceAtom.GenericityScore + 0.15),
            ImpactScore: Math.max(sourceAtom.ImpactScore, 0.78),
            SurpriseScore: Math.min(0.99, Math.max(sourceAtom.SurpriseScore, s.SurpriseScore)),
            Witness: sourceAtom.Witness,
            Counterfactual: sourceAtom.Counterfactual,
            DerivedFromIds: [sourceAtom.Id],
            RequiresHumanApproval: true,
        });

        if (taggedAtom.Track === 'UK_valley') added.UKValleyIds.push(taggedAtom.Id);
        else added.UKLocalIds.push(taggedAtom.Id);
    }
}

/** Crisp zero-token deterministic domain tagger fallback so v2 shines even completely offline. */
function deterministicDomainTaggerFallback(
    packets: readonly SanitizedDomainAnomalyPacket[],
): DomainTagSuggestion[] {
    const out: DomainTagSuggestion[] = [];
    for (const p of packets) {
        const factText = p.AggregateFacts.join(' ');
        const share = p.NumericWitness.AffectedShare ?? 0.5;
        const ratio = p.NumericWitness.RatioOrLift ?? 1;
        const sliceMatch = factText.match(/Slice `([^`]+)`/);
        const sliceHint = sliceMatch?.[1] ?? p.NodeLabel;

        if (p.AnomalyKind === 'conditioned-minority-outlier' && share > 0 && share <= 0.18 && ratio >= 2.0) {
            out.push({
                PacketId: p.PacketId,
                SuggestedRuleTitle: `Domain Hypothesis: Exclude / Separate Non-Standard Slice \`${sliceHint}\` (${p.NodeLabel})`,
                SuggestedHypothesis: `Small coherent cohort \`${sliceHint}\` (${(share * 100).toFixed(1)}% of rows, ${ratio.toFixed(1)}× metric divergence) matches the classic enterprise signature of a discount/adjustment line, complimentary/sponsor tier, honorary status, or internal test cohort that skews standard KPIs unless isolated.`,
                CounterfactualImpactNote: `Including vs excluding \`${sliceHint}\` shifts headline averages by ~${((ratio - 1) * share * 100).toFixed(1)}%`,
                RecommendedTrack: 'UK_local',
                SurpriseScore: Math.min(0.96, 0.75 + Math.min(0.2, ratio * 0.04)),
            });
        } else if (/reversal|amendment|replaced|superseded/i.test(factText)) {
            const chainMatch = factText.match(/chain `([^`]+)`/i);
            const chainName = chainMatch?.[1] ?? p.NodeLabel;
            out.push({
                PacketId: p.PacketId,
                SuggestedRuleTitle: `Domain Hypothesis: Net Out Reversed / Replaced Ledger Chain (\`${chainName}\`)`,
                SuggestedHypothesis: `Self-referential transaction chain \`${chainName}\` paired with sharp financial divergence matches accounting/claims reversal semantics: superseded or reversed entries must be netted or excluded from gross paid/incurred totals.`,
                CounterfactualImpactNote: `Prevents double-counting voided payments, reversed ledger entries, or amended claim reserves`,
                RecommendedTrack: 'UK_local',
                SurpriseScore: 0.94,
            });
        } else if (/flow-down|umbrella|parent/i.test(factText)) {
            out.push({
                PacketId: p.PacketId,
                SuggestedRuleTitle: `Domain Hypothesis: Institutional Umbrella Billing vs Flow-Down Benefits (${p.NodeLabel})`,
                SuggestedHypothesis: `Pattern aligns with federated parent-subsidiary operating models where dues/contracts are billed solely to parent accounts while child units receive zero-dollar inherited entitlements.`,
                CounterfactualImpactNote: `Prevents double-counting child orgs in paying-customer counts or misclassifying them as unpaid churn`,
                RecommendedTrack: 'UK_local',
                SurpriseScore: 0.91,
            });
        }
    }
    return out;
}

/**
 * §1 & §6.1 Systemic `E` Hygiene Pattern Rollup:
 * Error stays strictly on Track `E` (never business truth), yet rolls up to expose recurring
 * operational habits across >= 2 distinct child parts (e.g., multi-module stale status lag!).
 */
function rollupSystemicErrorPatterns(
    node: QuotientNode,
    added: EpistemicStateBundle,
    ctx: ResolverContext,
): void {
    if (node.Children.length < 2) return;

    const defectPatternToParts = new Map<string, { Parts: Set<string>; AtomIds: string[] }>();
    for (const child of node.Children) {
        for (const errId of child.State.EIds) {
            const errAtom = ctx.Sanitizer.GetAtom(errId);
            if (!errAtom || errAtom.RetiredByAtomId || errAtom.Category === 'systemic-hygiene-pattern') continue;
            const patternKey = classifyErrorPattern(errAtom.Title);
            if (!patternKey) continue;
            const entry = defectPatternToParts.get(patternKey) ?? { Parts: new Set(), AtomIds: [] };
            entry.Parts.add(child.Label);
            entry.AtomIds.push(errAtom.Id);
            defectPatternToParts.set(patternKey, entry);
        }
    }

    for (const [patternKey, info] of defectPatternToParts.entries()) {
        if (info.Parts.size < 2) continue;
        const sysAtom = ctx.Sanitizer.AdmitAtom({
            Id: `err:systemic:${SlugifyId(node.Id)}:${SlugifyId(patternKey)}`,
            Track: 'E',
            Category: 'systemic-hygiene-pattern',
            Title: `Systemic Operational Hygiene Pattern: Recurring "${patternKey}" across ${info.Parts.size} parts`,
            Statement: `Detected "${patternKey}" independently across ${info.Parts.size} subsystems (${[...info.Parts].join(', ')}) — indicates a systemic ETL/sync or operational workflow habit rather than isolated one-off row bugs.`,
            Target: { EntityOrTable: node.Label },
            SourceKind: 'dq-peel',
            GenericityScore: Math.min(0.9, node.GenericityScore),
            ImpactScore: 0.86,
            SurpriseScore: 0.84,
            Witness: {
                Summary: `${info.AtomIds.length} defect instances repeating across ${info.Parts.size} subsystems`,
                SupportingPartIds: [...info.Parts],
            },
            DerivedFromIds: info.AtomIds,
            RequiresHumanApproval: true,
        });
        added.EIds.push(sysAtom.Id);
    }
}

/**
 * §6.3 Incremental Living Update (`ΔQ`):
 * Snaps a Steward approval, rejection, or newly connected legacy bridge directly into the
 * existing Quotient Graph and propagates ONLY along affected nodes/siblings!
 */
export function ApplyIncrementalDeltaToGraph(
    root: QuotientNode,
    delta: IncrementalEvidenceDelta,
    ctx: ResolverContext,
): { AffectedAtomIds: string[] } {
    const affected: string[] = [];

    if (delta.Kind === 'steward-approve-guess' && delta.TargetAtomId) {
        const promoted = ctx.Sanitizer.PromoteAtom(delta.TargetAtomId, 'steward-approved', delta.ChosenRule);
        if (promoted) {
            affected.push(promoted.Id);
            // Compound anonymized pattern into Cross-Tenant Procedural Memory!
            const motifId = `motif:learned:${SlugifyId(promoted.Category)}:${SlugifyId(promoted.Id)}`;
            ctx.LearnedMotifs.set(motifId, {
                MotifId: motifId,
                Kind: promoted.Category === 'process-dynamic' ? 'procedural' : 'structural',
                Name: promoted.Title.slice(0, 72),
                Description: `Confirmed organizational pattern (${promoted.Category}) verified via Steward approval.`,
                RequiredRoles: ['transaction'],
                ExpectedBridgePattern: promoted.Target.Relation ?? promoted.Category,
                SuggestedGuessTemplate: promoted.Statement,
                ConfirmationsCount: 1,
            });
        }
    } else if (delta.Kind === 'steward-reject-guess' && delta.TargetAtomId) {
        ctx.Sanitizer.RetireAtom(delta.TargetAtomId, `rejected:${delta.DeltaId}`);
        affected.push(delta.TargetAtomId);
    } else if (delta.Kind === 'attach-legacy-bridge' && delta.BridgeResolution) {
        const br = delta.BridgeResolution;
        const socketAtom = ctx.Sanitizer.GetAtom(br.ValleySocketAtomId);
        if (socketAtom && !socketAtom.RetiredByAtomId) {
            const kBridge = ctx.Sanitizer.AdmitAtom({
                Id: `k:delta-bridge:${SlugifyId(delta.DeltaId)}`,
                Track: 'K',
                Category: 'era-handoff',
                Title: `Connected Legacy Bridge: \`${br.ResolvingTableOrSystem}\` resolves "${socketAtom.Title}"`,
                Statement: `Incremental bridge on \`${br.JoinPredicate}\` (${(br.OverlapRatio * 100).toFixed(1)}% overlap) snaps \`${br.ResolvingTableOrSystem}\` directly into Valley socket "${socketAtom.ValleySocket?.SocketId ?? socketAtom.Id}", retiring the missing-history cliff.`,
                SqlPredicate: br.JoinPredicate,
                Target: {
                    EntityOrTable: socketAtom.Target.EntityOrTable,
                    Relation: `${socketAtom.Target.EntityOrTable} Supersedes ${br.ResolvingTableOrSystem}`,
                },
                SourceKind: 'cross-bridge-resolution',
                GenericityScore: 0.72,
                ImpactScore: 0.96,
                SurpriseScore: 0.9,
                Witness: {
                    Summary: `Verified ${(br.OverlapRatio * 100).toFixed(1)}% overlap joining \`${br.ResolvingTableOrSystem}\` into waiting Valley socket`,
                    CutoffDate: socketAtom.ValleySocket?.PredictedCutoffDate,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            ctx.Sanitizer.RetireAtom(socketAtom.Id, kBridge.Id);
            root.State = ctx.Sanitizer.UnionStates([
                root.State,
                { KIds: [kBridge.Id], UKLocalIds: [], UKValleyIds: [], EIds: [] },
            ]);
            affected.push(socketAtom.Id, kBridge.Id);
        }
    }

    rollupNodeStates(root, ctx.Sanitizer);
    return { AffectedAtomIds: affected };
}

function rollupNodeStates(node: QuotientNode, sanitizer: EpistemicSanitizer): void {
    for (const child of node.Children) {
        rollupNodeStates(child, sanitizer);
    }
    node.State = sanitizer.UnionStates([
        node.State,
        ...node.Children.map((c) => c.State),
        ...node.Bridges.map((b) => b.State),
    ]);
    node.ValleyUnknown.SocketIds = [...node.State.UKValleyIds];
}

function computeRelativeL1Error(
    world: { EvaluatedTotal: number; EvaluatedBreakdown?: Record<string, number> },
    bm: ReportBenchmarkTarget,
): number {
    if (bm.GroupBreakdown && world.EvaluatedBreakdown) {
        let l1 = 0;
        let denom = 0;
        for (const [k, obsVal] of Object.entries(bm.GroupBreakdown)) {
            const predVal = world.EvaluatedBreakdown[k] ?? 0;
            l1 += Math.abs(predVal - obsVal);
            denom += Math.abs(obsVal);
        }
        return denom > 0 ? l1 / denom : 0;
    }
    const denom = Math.max(1, Math.abs(bm.TotalObserved));
    return Math.abs(world.EvaluatedTotal - bm.TotalObserved) / denom;
}

function buildDynamicHeadline(obs: AggregateTemporalObservation): string {
    if (obs.Kind === 'fiscal-clock' && obs.FiscalStartMonth) {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const mName = months[(obs.FiscalStartMonth - 1) % 12] ?? `Month ${obs.FiscalStartMonth}`;
        return `Fiscal Calendar Clock: ${mName} 1 boundary on \`${obs.FromTable}\``;
    }
    if (obs.Kind === 'grace-offset' && typeof obs.MedianLagDays === 'number') {
        return `Deterministic ${obs.MedianLagDays}-Day Grace/Offset Law on \`${obs.FromTable}\``;
    }
    if (obs.Kind === 'behavioral-lift' && typeof obs.LiftMultiplier === 'number') {
        return `Cross-Bridge Behavioral Lift: ${obs.LiftMultiplier.toFixed(1)}× (${obs.FromTable} → ${obs.ToTable})`;
    }
    if (typeof obs.MedianLagDays === 'number') {
        return `Workflow Lag (${obs.MedianLagDays}d median): \`${obs.FromTable}\` → \`${obs.ToTable}\``;
    }
    return `Bridge Dynamic (${obs.Kind}): \`${obs.FromTable}\` → \`${obs.ToTable}\``;
}

function buildDynamicWitnessSummary(obs: AggregateTemporalObservation): string {
    const parts: string[] = [`n=${obs.SupportCount.toLocaleString()}`];
    if (typeof obs.MedianLagDays === 'number') parts.push(`median lag=${obs.MedianLagDays}d`);
    if (typeof obs.SatisfactionRate === 'number') parts.push(`satisfaction=${(obs.SatisfactionRate * 100).toFixed(2)}%`);
    if (typeof obs.LiftMultiplier === 'number') parts.push(`lift=${obs.LiftMultiplier.toFixed(2)}×`);
    if (typeof obs.ConcentrationRatio === 'number') parts.push(`boundary concentration=${obs.ConcentrationRatio.toFixed(1)}×`);
    return parts.join(' · ');
}

function classifyErrorPattern(title: string): string | null {
    const lower = title.toLowerCase();
    if (lower.includes('sentinel')) return 'Sentinel Placeholder Dates';
    if (lower.includes('stale') && lower.includes('status')) return 'Stale Stored Status Drift';
    if (lower.includes('dead') && lower.includes('null')) return 'Unpopulated / Dead Schema Columns';
    if (lower.includes('orphan')) return 'Orphan Foreign-Key References';
    if (lower.includes('migration')) return 'Zeroed Post-Migration Monetary Cells';
    return null;
}

function snapshotAtomTracks(sanitizer: EpistemicSanitizer): string {
    const all = sanitizer.GetAllAtomsRecord();
    return Object.keys(all)
        .sort()
        .map((id) => `${id}:${all[id].Track}:${all[id].RetiredByAtomId ?? ''}`)
        .join('|');
}
