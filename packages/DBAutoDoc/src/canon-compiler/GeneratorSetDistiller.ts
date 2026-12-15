/**
 * Step 9 v2 (Converged) — Stage 2B/3 Mechanical Epistemic Sanitizer, Generator-Set Union Rollup,
 * Emergent Cancellation, & Lossless Business-Layer MJ Canon Distiller.
 *
 * Enforces three mathematical invariants mechanically in deterministic TypeScript (zero LLM trust):
 *   1. Epistemic Track Separation: Any candidate `K` finding with 0 verified SQL probes OR an
 *      open human policy question is automatically demoted to `UK_local`; unbacked evictions route to `UK_valley`.
 *   2. Generator-Set Union & Emergent Cancellation (Zero Double-Counting across overlapping Parts):
 *      Identical atomic generators merge provenance & concrete code lists by canonical `GeneratorId`;
 *      child `UK_local` items resolved by a verified sibling `K` are cleanly retired.
 *   3. Lossless Stage-3 Business Distillation (Coverage Safety Net):
 *      Executive `ProposedCanonConcept` entries absorb Stage-2 Track-K generator handles (`K1..Km`).
 *      All `SupportingProbeIds`, `RelatedTables`, concrete `VerifiedCodesAndSentinels`, and Active-Skeptic
 *      `VerificationReceipt`s are mechanically unioned onto the parent concept; any non-plumbing Track-K
 *      generator omitted by the LLM is deterministically rescued onto its closest table-overlapping Concept.
 */

import type {
    CanonOpenQuestion,
    CanonProposalBundle,
    ProposedCanonConcept,
    ProposedCanonEdge,
} from '../generators/CanonEmitter.js';
import type { QuotientReshapeDelta } from './InfoMapQuotientBuilder.js';
import type { EpistemicTrack } from './types.js';

export interface PreShapedUnknownSocket {
    EntityScope: string;
    TimeWindow?: string;
    VolumeOrCountBounds: string;
    RivalHypotheses?: string[];
    RuntimeFenceForSkip?: string;
    AcceptanceTest?: string;
}

export interface Stage2CompiledFinding {
    GeneratorId?: string;
    Track: EpistemicTrack;
    Kind: string;
    Title: string;
    Statement: string;
    SqlPredicateOrFormula?: string;
    ConcreteCodesOrSentinels?: string[];
    WhyItMatters: string;
    SupportingProbeIds: string[];
    SupportingDocTitles: string[];
    TargetUnits: string[];
    FalsificationCheckDone?: string;
    QuestionForHuman?: string;
    EvictUnitFromPart?: string;
    SocketBounds?: PreShapedUnknownSocket;
    PartId?: string;
    PartLabel?: string;
    Sweep?: number;
    ResolvedByGeneratorId?: string;
}

export interface Stage2CompiledEdge {
    EdgeType: 'Preferred Over' | 'Related To' | 'Describes' | 'Measures' | 'Disjoint From';
    From: string;
    To: string;
    Rationale: string;
    SqlJoinOrRule?: string;
    SourcePart?: string;
}

export interface InducedOrgInvariant {
    PatternName: string;
    Description: string;
    ObservedInParts: string[];
}

export interface EmergentCancellationRecord {
    ChildUkTitle: string;
    ResolvedByPart: string;
    ResolutionEvidence: string;
}

export interface SystemicErrorRollupRecord {
    SystemicCause: string;
    AffectedTables: string[];
    LeafDefectCount: number;
    OperationalDiagnosis: string;
}

export interface Stage2CompilationResult {
    DatabaseName: string;
    OrganizationName: string;
    SweepsRun: number;
    TotalProbesAttempted: number;
    TotalProbesSucceeded: number;
    OrgExecutiveSummary: string;
    InducedInvariantsV: InducedOrgInvariant[];
    EmergentCancellations: EmergentCancellationRecord[];
    SystemicErrorRollups: SystemicErrorRollupRecord[];
    GraphReshapeDelta: QuotientReshapeDelta;
    Findings: Stage2CompiledFinding[];
    Edges: Stage2CompiledEdge[];
    SanitizerNotes: string[];
}

export interface Stage3LlmGroupingPayload {
    OrganizationOverview?: string;
    CanonDomains?: string[];
    DroppedPlumbingIds?: string[];
    ProposedConcepts?: Array<{
        ConceptName: string;
        Domain?: string;
        PlainEnglishDefinition: string;
        OperationalGuidance?: string;
        SuggestedSqlPredicate?: string;
        AbsorbedGeneratorIds?: string[];
        RelatedTables?: string[];
        SupportingProbeIds?: string[];
        Confidence?: number;
    }>;
    ProposedEdges?: Array<{
        EdgeType: 'Preferred Over' | 'Related To' | 'Describes' | 'Measures';
        FromLabel: string;
        ToLabel: string;
        PlainEnglishRationale: string;
        SqlRule?: string;
        SupportingProbeIds?: string[];
    }>;
    BusinessUnknownsUKLocal?: Array<{
        Title: string;
        Domain?: string;
        Category?: CanonOpenQuestion['category'];
        Priority?: 'high' | 'medium' | 'low';
        PlainEnglishTension: string;
        QuestionForSME: string;
        ImpactIfWrong: string;
        AbsorbedGeneratorIds?: string[];
        RelatedTables?: string[];
        SupportingProbeIds?: string[];
        SocketBounds?: PreShapedUnknownSocket;
    }>;
    MissingWorldsUKValley?: Array<{
        Title: string;
        Scope?: string;
        PlainEnglishGap: string;
        RuntimeFenceForSkip: string;
        OnboardingRequest: string;
        EvictedUnit?: string;
        AbsorbedGeneratorIds?: string[];
        SocketBounds?: PreShapedUnknownSocket;
    }>;
    DataHygieneTrackE?: Array<{
        Title: string;
        Category?: string;
        PlainEnglishDefect: string;
        DefensiveSqlShield?: string;
        AbsorbedGeneratorIds?: string[];
        AffectedTables?: string[];
        SupportingProbeIds?: string[];
    }>;
}

export interface VerifiedConceptSubRule {
    Title: string;
    Predicate?: string;
    Codes?: string[];
    Summary: string;
    VerificationReceipt?: string;
    Probes: string[];
}

export interface EnrichedProposedConcept extends ProposedCanonConcept {
    operationalGuidance: string;
    verifiedCodesAndSentinels?: string[];
    verifiedSubRules: VerifiedConceptSubRule[];
}

export interface ConvergedCanonBundle extends CanonProposalBundle {
    organizationName: string;
    organizationOverview: string;
    domains: string[];
    proposedConcepts: EnrichedProposedConcept[];
    inducedInvariantsV: InducedOrgInvariant[];
    emergentCancellations: EmergentCancellationRecord[];
    systemicErrorRollups: SystemicErrorRollupRecord[];
    graphReshapeDelta: QuotientReshapeDelta;
    openBusinessDecisionsUKLocal: Array<{
        questionId: string;
        isFact: false;
        title: string;
        domain: string;
        category: CanonOpenQuestion['category'];
        priority: 'high' | 'medium' | 'low';
        tension: string;
        questionForSME: string;
        impactIfWrong: string;
        relatedTables: string[];
        supportingProbeIds: string[];
        verifiedCodesAndSentinels?: string[];
        socketBounds?: PreShapedUnknownSocket;
    }>;
    missingExternalWorldsUKValley: Array<{
        socketId: string;
        isFact: false;
        title: string;
        scope: string;
        gap: string;
        runtimeFenceForSkip: string;
        onboardingRequest: string;
        evictedUnitFromQ0?: string;
        socketBounds?: PreShapedUnknownSocket;
    }>;
    stewardHygieneQueueTrackE: Array<{
        ticketId: string;
        isFact: false;
        title: string;
        category: string;
        defect: string;
        defensiveSqlShield?: string;
        affectedTables: string[];
        supportingProbeIds: string[];
        verifiedCodesAndSentinels?: string[];
    }>;
    compilationMetrics: {
        liveSqlProbesSucceeded: number;
        liveSqlProbesAttempted: number;
        sweepsRun: number;
        generatorDuplicatesMerged: number;
        emergentCancellationsCount: number;
        stage3RescuedKGenerators: number;
        stage3DroppedPlumbingCount: number;
        retiredPartitionRelocationsFromUKValley: number;
        sanitizerConceptDemotions: number;
        zeroPiiVerified: boolean;
    };
}

const VALID_TRACKS = new Set<EpistemicTrack>(['K', 'UK_local', 'UK_valley', 'E']);

function normalizeUnitKey(raw: string): string {
    return raw.replace(/^tbl:/i, '').replace(/[\[\]]/g, '').trim().toLowerCase();
}

function ensureValidSmeQuestion(rawQ: unknown, title: string): string {
    const cleaned = String(rawQ ?? '').trim();
    if (cleaned.length < 10 || /^(?:none|n\/a|null|undefined|unknown|tbd)$/i.test(cleaned)) {
        return `Clarify the authoritative organizational policy for "${title}".`;
    }
    return cleaned;
}

/**
 * Pure predicate identifying UK_valley items that are actually intra-database Q0 -> Q1
 * partition relocations (Destination === 'OtherPart' or ReattachedUnits) rather than
 * genuinely absent external worlds or historical data cliffs.
 */
function buildRelocatedIntraDbUnitSet(delta: QuotientReshapeDelta | undefined): Set<string> {
    const set = new Set<string>();
    if (!delta) return set;
    for (const ev of delta.EvictedUnits ?? []) {
        if (ev.Destination === 'OtherPart' && ev.Unit) {
            const norm = normalizeUnitKey(ev.Unit);
            set.add(norm);
            if (norm.includes('.')) set.add(norm.split('.').slice(1).join('.'));
        }
    }
    for (const re of delta.ReattachedUnits ?? []) {
        if (re.Unit) {
            const norm = normalizeUnitKey(re.Unit);
            set.add(norm);
            if (norm.includes('.')) set.add(norm.split('.').slice(1).join('.'));
        }
    }
    return set;
}

function isRelocatedIntraDbUnit(unit: string | undefined, relocatedSet: ReadonlySet<string>): boolean {
    if (!unit || relocatedSet.size === 0) return false;
    const norm = normalizeUnitKey(unit);
    if (relocatedSet.has(norm)) return true;
    if (norm.includes('.') && relocatedSet.has(norm.split('.').slice(1).join('.'))) return true;
    return false;
}

function slug(s: unknown): string {
    return String(s ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48);
}

/** Deterministic canonical Generator ID ensuring zero double-counting across overlapping Parts. */
export function MakeCanonicalGeneratorId(f: Stage2CompiledFinding): string {
    const track = VALID_TRACKS.has(f.Track) ? f.Track : 'UK_local';
    const primaryTarget =
        Array.isArray(f.TargetUnits) && f.TargetUnits.length > 0
            ? String(f.TargetUnits[0]).toLowerCase().replace(/[^a-z0-9._-]+/g, '')
            : 'org';
    return `gen:${track.toLowerCase()}:${primaryTarget || 'org'}:${slug(f.Title).slice(0, 28) || 'untitled'}`;
}

/**
 * Mechanical Epistemic Sanitizer Gate applied to every Part / Root submission:
 * normalizes malformed LLM items, strips fabricated probe IDs, demotes unverified `K` -> `UK_local`,
 * and routes unbacked evictions -> `UK_valley`.
 */
export function NormalizeAndSanitizeFindings(
    rawFindings: ReadonlyArray<Partial<Stage2CompiledFinding>>,
    validProbeIds: ReadonlySet<string>,
    partId: string,
    partLabel: string,
    sweep: number,
): { Findings: Stage2CompiledFinding[]; Notes: string[] } {
    const clean: Stage2CompiledFinding[] = [];
    const notes: string[] = [];

    for (const raw of rawFindings) {
        if (!raw || typeof raw !== 'object') continue;
        const title = String(raw.Title ?? '').trim();
        const stmt = String(raw.Statement ?? '').trim();
        if (!title && !stmt) continue;

        const track: EpistemicTrack = raw.Track && VALID_TRACKS.has(raw.Track) ? raw.Track : 'UK_local';
        const verifiedProbes = Array.isArray(raw.SupportingProbeIds)
            ? [...new Set(raw.SupportingProbeIds.map(String).filter((p) => validProbeIds.has(p)))]
            : [];

        const item: Stage2CompiledFinding = {
            Track: track,
            Kind: String(raw.Kind ?? 'base-concept'),
            Title: title || stmt.slice(0, 64),
            Statement: stmt,
            ...(raw.SqlPredicateOrFormula ? { SqlPredicateOrFormula: String(raw.SqlPredicateOrFormula) } : {}),
            ...(Array.isArray(raw.ConcreteCodesOrSentinels)
                ? { ConcreteCodesOrSentinels: [...new Set(raw.ConcreteCodesOrSentinels.map(String))] }
                : {}),
            WhyItMatters: String(raw.WhyItMatters ?? ''),
            SupportingProbeIds: verifiedProbes,
            SupportingDocTitles: Array.isArray(raw.SupportingDocTitles) ? [...new Set(raw.SupportingDocTitles.map(String))] : [],
            TargetUnits: Array.isArray(raw.TargetUnits) ? [...new Set(raw.TargetUnits.map(String))] : [],
            ...(raw.FalsificationCheckDone ? { FalsificationCheckDone: String(raw.FalsificationCheckDone) } : {}),
            ...(raw.QuestionForHuman ? { QuestionForHuman: String(raw.QuestionForHuman) } : {}),
            ...(raw.EvictUnitFromPart ? { EvictUnitFromPart: String(raw.EvictUnitFromPart) } : {}),
            ...(raw.SocketBounds ? { SocketBounds: raw.SocketBounds } : {}),
            PartId: partId,
            PartLabel: partLabel,
            Sweep: sweep,
        };

        // Mechanical Rule 1: Zero unverified K facts
        if (item.Track === 'K' && item.SupportingProbeIds.length === 0) {
            notes.push(`[${partId}] DEMOTED K->UK_local: "${item.Title}" (0 verified SQL probes)`);
            item.Track = 'UK_local';
        }
        // Mechanical Rule 2: Open human policy fork cannot sit in K
        if (item.Track === 'K' && item.QuestionForHuman && item.QuestionForHuman.trim().length > 18) {
            notes.push(`[${partId}] DEMOTED K->UK_local: "${item.Title}" (open human policy question)`);
            item.Track = 'UK_local';
        }
        // Mechanical Rule 3: Unbacked eviction routes to UK_valley
        if (item.EvictUnitFromPart && item.EvictUnitFromPart.trim() && item.Track !== 'UK_valley' && item.SupportingProbeIds.length === 0) {
            notes.push(`[${partId}] ROUTED -> UK_valley: "${item.Title}"`);
            item.Track = 'UK_valley';
        }

        item.GeneratorId = MakeCanonicalGeneratorId(item);
        clean.push(item);
    }

    return { Findings: clean, Notes: notes };
}

/**
 * Generator-Set Union Rollup + Emergent Cancellation:
 * Deduplicates atomic findings across overlapping Quotient Parts by `GeneratorId` (merging
 * provenance, concrete codes, and verification receipts) and retires any child `UK_local`
 * explicitly resolved by a sibling Part's verified Track `K`.
 */
export function GeneratorSetUnionRollup(
    allFindings: readonly Stage2CompiledFinding[],
    emergentCancellations: readonly EmergentCancellationRecord[],
): { ActiveFindings: Stage2CompiledFinding[]; MergedDuplicatesCount: number; CancelledCount: number } {
    const byId = new Map<string, Stage2CompiledFinding>();
    let mergedDuplicates = 0;

    for (const f of allFindings) {
        const gid = f.GeneratorId ?? MakeCanonicalGeneratorId(f);
        const prev = byId.get(gid);
        if (!prev) {
            byId.set(gid, { ...f, GeneratorId: gid });
        } else {
            mergedDuplicates++;
            prev.SupportingProbeIds = [...new Set([...prev.SupportingProbeIds, ...f.SupportingProbeIds])];
            prev.SupportingDocTitles = [...new Set([...prev.SupportingDocTitles, ...f.SupportingDocTitles])];
            prev.TargetUnits = [...new Set([...prev.TargetUnits, ...f.TargetUnits])];
            const mergedCodes = [...new Set([...(prev.ConcreteCodesOrSentinels ?? []), ...(f.ConcreteCodesOrSentinels ?? [])])];
            if (mergedCodes.length > 0) prev.ConcreteCodesOrSentinels = mergedCodes;
            if (f.Statement.length > prev.Statement.length) prev.Statement = f.Statement;
            if (!prev.SqlPredicateOrFormula && f.SqlPredicateOrFormula) prev.SqlPredicateOrFormula = f.SqlPredicateOrFormula;
            if (!prev.FalsificationCheckDone && f.FalsificationCheckDone) prev.FalsificationCheckDone = f.FalsificationCheckDone;
        }
    }

    const cancelSet = new Set(
        emergentCancellations
            .filter((c) => c && typeof c.ChildUkTitle === 'string')
            .map((c) => c.ChildUkTitle.trim().toLowerCase()),
    );

    const active: Stage2CompiledFinding[] = [];
    let cancelledCount = 0;
    for (const f of byId.values()) {
        if (f.Track === 'UK_local' && cancelSet.has(f.Title.trim().toLowerCase())) {
            cancelledCount++;
            continue;
        }
        active.push(f);
    }

    return { ActiveFindings: active, MergedDuplicatesCount: mergedDuplicates, CancelledCount: cancelledCount };
}

/** Automated Zero-PII Artifact Auditor (flags personal emails and SSN-like patterns). */
export function VerifyZeroPiiArtifact(
    serialized: string,
    allowedGenericEmails: readonly string[] = ['example@example.com'],
): { Passed: boolean; Violations: string[] } {
    const violations: string[] = [];
    const allowed = new Set(allowedGenericEmails.map((e) => e.toLowerCase()));
    const emailRe = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
    for (const m of serialized.matchAll(emailRe)) {
        const email = m[0].toLowerCase();
        if (!allowed.has(email) && !/^(?:support|info|noreply|help|contact)@/i.test(email)) {
            violations.push(`EMAIL:${email}`);
        }
    }
    const ssnRe = /\b\d{3}-\d{2}-\d{4}\b/g;
    for (const m of serialized.matchAll(ssnRe)) {
        violations.push(`SSN:${m[0]}`);
    }
    const unique = [...new Set(violations)];
    return { Passed: unique.length === 0, Violations: unique.slice(0, 20) };
}

/**
 * Deterministic Stage-3 Lossless Mechanical Generator-Set Union Distiller:
 * binds executive LLM concept groupings to exact Stage-2 Generator Handles (`K#`, `U#`, `V#`, `E#`),
 * unions all concrete codes / SQL predicates / Active Skeptic `VerificationReceipt`s, runs the
 * Coverage Safety Net (zero silent drops!), and enforces the Mechanical Probe Gate + Zero-PII Audit.
 */
export function DistillLosslessCanonBundle(params: {
    Stage2: Stage2CompilationResult;
    LlmGrouping: Stage3LlmGroupingPayload;
    TablesScanned: number;
    DocsScanned: number;
    MergedDuplicatesCount?: number;
    EmergentCancellationsCount?: number;
    NowIso?: string;
}): ConvergedCanonBundle {
    const { Stage2, LlmGrouping } = params;
    const kFindings = Stage2.Findings.filter((f) => f.Track === 'K');
    const uFindings = Stage2.Findings.filter((f) => f.Track === 'UK_local');
    const vFindings = Stage2.Findings.filter((f) => f.Track === 'UK_valley');
    const eFindings = Stage2.Findings.filter((f) => f.Track === 'E');

    const kByHandle = new Map<string, Stage2CompiledFinding>(kFindings.map((f, i) => [`K${i + 1}`, f]));
    const uByHandle = new Map<string, Stage2CompiledFinding>(uFindings.map((f, i) => [`U${i + 1}`, f]));
    const vByHandle = new Map<string, Stage2CompiledFinding>(vFindings.map((f, i) => [`V${i + 1}`, f]));
    const eByHandle = new Map<string, Stage2CompiledFinding>(eFindings.map((f, i) => [`E${i + 1}`, f]));

    const validKProbes = new Set<string>();
    for (const f of kFindings) for (const p of f.SupportingProbeIds) validKProbes.add(p);
    const validEdgePairs = new Set<string>();
    for (const e of Stage2.Edges) {
        validEdgePairs.add(`${e.From.toLowerCase()}|${e.To.toLowerCase()}`);
        validEdgePairs.add(`${e.To.toLowerCase()}|${e.From.toLowerCase()}`);
    }

    const droppedPlumbing = new Set<string>((LlmGrouping.DroppedPlumbingIds ?? []).map(String));
    const absorbedK = new Set<string>();
    const absorbedU = new Set<string>();
    const absorbedV = new Set<string>();
    const absorbedE = new Set<string>();

    interface DraftConcept {
        ConceptName: string;
        Domain: string;
        Definition: string;
        OperationalGuidance: string;
        SuggestedSqlPredicate?: string;
        RelatedTables: string[];
        SupportingProbeIds: string[];
        SupportingDocTitles: string[];
        VerifiedCodes: string[];
        VerifiedSubRules: VerifiedConceptSubRule[];
        Confidence: number;
    }

    const drafts: DraftConcept[] = [];
    for (const c of LlmGrouping.ProposedConcepts ?? []) {
        const handles = Array.isArray(c.AbsorbedGeneratorIds) ? c.AbsorbedGeneratorIds.map(String) : [];
        const probeSet = new Set<string>((c.SupportingProbeIds ?? []).map(String).filter((p) => validKProbes.has(p)));
        const docSet = new Set<string>();
        const tableSet = new Set<string>((c.RelatedTables ?? []).map(String));
        const codeSet = new Set<string>();
        const subRules: VerifiedConceptSubRule[] = [];

        for (const h of handles) {
            const gen = kByHandle.get(h);
            if (!gen) continue;
            absorbedK.add(h);
            for (const p of gen.SupportingProbeIds) if (validKProbes.has(p)) probeSet.add(p);
            for (const d of gen.SupportingDocTitles) docSet.add(d);
            for (const t of gen.TargetUnits) tableSet.add(t);
            for (const code of gen.ConcreteCodesOrSentinels ?? []) codeSet.add(code);
            subRules.push({
                Title: gen.Title,
                ...(gen.SqlPredicateOrFormula ? { Predicate: gen.SqlPredicateOrFormula } : {}),
                ...(gen.ConcreteCodesOrSentinels?.length ? { Codes: gen.ConcreteCodesOrSentinels } : {}),
                Summary: gen.Statement,
                ...(gen.FalsificationCheckDone ? { VerificationReceipt: gen.FalsificationCheckDone } : {}),
                Probes: gen.SupportingProbeIds,
            });
        }

        drafts.push({
            ConceptName: String(c.ConceptName ?? 'Untitled Concept'),
            Domain: String(c.Domain ?? 'Core Operations'),
            Definition: String(c.PlainEnglishDefinition ?? ''),
            OperationalGuidance: String(c.OperationalGuidance ?? ''),
            ...(c.SuggestedSqlPredicate ? { SuggestedSqlPredicate: String(c.SuggestedSqlPredicate) } : {}),
            RelatedTables: [...tableSet],
            SupportingProbeIds: [...probeSet],
            SupportingDocTitles: [...docSet],
            VerifiedCodes: [...codeSet],
            VerifiedSubRules: subRules,
            Confidence: Number(Math.min(0.99, Math.max(0.75, Number(c.Confidence ?? 0.93))).toFixed(2)),
        });
    }

    // Coverage Safety Net: deterministically rescue ANY non-plumbing Track-K generator omitted by LLM
    let rescuedK = 0;
    for (const [handle, gen] of kByHandle.entries()) {
        if (absorbedK.has(handle) || droppedPlumbing.has(handle)) continue;
        const genTables = new Set(gen.TargetUnits.map((t) => t.toLowerCase()));
        let best: DraftConcept | null = null;
        let bestOv = 0;
        for (const d of drafts) {
            let ov = 0;
            for (const t of d.RelatedTables) if (genTables.has(t.toLowerCase())) ov++;
            if (ov > bestOv) {
                bestOv = ov;
                best = d;
            }
        }
        const subRule: VerifiedConceptSubRule = {
            Title: gen.Title,
            ...(gen.SqlPredicateOrFormula ? { Predicate: gen.SqlPredicateOrFormula } : {}),
            ...(gen.ConcreteCodesOrSentinels?.length ? { Codes: gen.ConcreteCodesOrSentinels } : {}),
            Summary: gen.Statement,
            ...(gen.FalsificationCheckDone ? { VerificationReceipt: gen.FalsificationCheckDone } : {}),
            Probes: gen.SupportingProbeIds,
        };
        if (best) {
            rescuedK++;
            for (const p of gen.SupportingProbeIds) if (validKProbes.has(p) && !best.SupportingProbeIds.includes(p)) best.SupportingProbeIds.push(p);
            for (const t of gen.TargetUnits) if (!best.RelatedTables.includes(t)) best.RelatedTables.push(t);
            for (const code of gen.ConcreteCodesOrSentinels ?? []) if (!best.VerifiedCodes.includes(code)) best.VerifiedCodes.push(code);
            best.VerifiedSubRules.push(subRule);
        } else if (gen.SupportingProbeIds.some((p) => validKProbes.has(p))) {
            rescuedK++;
            drafts.push({
                ConceptName: gen.Title,
                Domain: gen.PartLabel?.split('·')[0]?.trim() || 'Cross-Domain Operations',
                Definition: gen.Statement,
                OperationalGuidance: gen.WhyItMatters || gen.Statement,
                ...(gen.SqlPredicateOrFormula ? { SuggestedSqlPredicate: gen.SqlPredicateOrFormula } : {}),
                RelatedTables: [...gen.TargetUnits],
                SupportingProbeIds: gen.SupportingProbeIds.filter((p) => validKProbes.has(p)),
                SupportingDocTitles: [...gen.SupportingDocTitles],
                VerifiedCodes: [...(gen.ConcreteCodesOrSentinels ?? [])],
                VerifiedSubRules: [subRule],
                Confidence: 0.91,
            });
        }
    }

    // Mechanical Probe Gate: ZERO concepts allowed in Track K without verified SQL probe provenance
    const orgSlug = slug(Stage2.OrganizationName);
    const sanConcepts: EnrichedProposedConcept[] = [];
    const ukItems: ConvergedCanonBundle['openBusinessDecisionsUKLocal'] = [];
    let demotedCount = 0;

    for (const d of drafts) {
        if (d.SupportingProbeIds.length === 0) {
            demotedCount++;
            ukItems.push({
                questionId: `ukl:${orgSlug}:dem-${ukItems.length + 1}-${slug(d.ConceptName)}`,
                isFact: false,
                title: d.ConceptName,
                domain: d.Domain,
                category: 'unmapped-business-term',
                priority: 'medium',
                tension: d.Definition,
                questionForSME: `Confirm whether "${d.ConceptName}" is an official organizational rule.`,
                impactIfWrong: d.OperationalGuidance,
                relatedTables: d.RelatedTables,
                supportingProbeIds: [],
            });
            continue;
        }
        sanConcepts.push({
            proposalKey: `canon:${orgSlug}:concept:${slug(d.ConceptName)}-${sanConcepts.length + 1}`,
            conceptName: d.ConceptName,
            domain: d.Domain,
            definition: d.Definition,
            operationalGuidance: d.OperationalGuidance,
            ...(d.SuggestedSqlPredicate ? { suggestedSqlPredicate: d.SuggestedSqlPredicate } : {}),
            relatedTables: d.RelatedTables,
            ...(d.VerifiedCodes.length > 0 ? { verifiedCodesAndSentinels: d.VerifiedCodes } : {}),
            verifiedSubRules: d.VerifiedSubRules,
            status: 'Proposed',
            rank: 20,
            confidence: d.Confidence,
            requiresHumanApproval: true,
            sourcedFrom: [
                ...d.SupportingProbeIds.map((pid) => ({
                    sourceType: 'db_autodoc_sample_query' as const,
                    sourceId: pid,
                    label: `Verified SQL Probe ${pid}`,
                })),
                ...d.SupportingDocTitles.map((doc) => ({
                    sourceType: 'markdown_doc' as const,
                    sourceId: slug(doc),
                    label: doc,
                })),
            ],
        });
    }

    // Sanitize Edges (drop invalid edge types, unverified edges, and A -> A self-loops!)
    const allowedEdgeTypes = new Set<ProposedCanonEdge['edgeType']>(['Preferred Over', 'Related To', 'Describes', 'Measures']);
    const sanEdges: ProposedCanonEdge[] = [];
    for (const e of LlmGrouping.ProposedEdges ?? []) {
        if (!allowedEdgeTypes.has(e.EdgeType)) continue;
        const fromNorm = normalizeUnitKey(String(e.FromLabel ?? ''));
        const toNorm = normalizeUnitKey(String(e.ToLabel ?? ''));
        if (!fromNorm || !toNorm || fromNorm === toNorm) continue;
        const vp = [...new Set((e.SupportingProbeIds ?? []).map(String).filter((p) => validKProbes.has(p)))];
        const pk = `${String(e.FromLabel ?? '').toLowerCase()}|${String(e.ToLabel ?? '').toLowerCase()}`;
        if (vp.length === 0 && !validEdgePairs.has(pk)) continue;
        sanEdges.push({
            proposalKey: `canon:${orgSlug}:edge:${slug(e.FromLabel)}:${slug(e.EdgeType)}:${slug(e.ToLabel)}-${sanEdges.length + 1}`,
            edgeType: e.EdgeType,
            fromLabel: e.FromLabel,
            toLabel: e.ToLabel,
            rationale: e.PlainEnglishRationale,
            status: 'Proposed',
            rank: 20,
            confidence: 0.94,
            requiresHumanApproval: true,
            sourcedFrom: vp.map((pid) => ({
                sourceType: 'db_autodoc_sample_query' as const,
                sourceId: pid,
                label: `Verified SQL Probe ${pid}`,
            })),
        });
    }

    // Distill & rescue UK_local, Track E, and UK_valley
    for (const u of LlmGrouping.BusinessUnknownsUKLocal ?? []) {
        const probes = new Set<string>((u.SupportingProbeIds ?? []).map(String));
        const tables = new Set<string>((u.RelatedTables ?? []).map(String));
        const codes = new Set<string>();
        let bounds = u.SocketBounds;
        for (const h of u.AbsorbedGeneratorIds ?? []) {
            const gen = uByHandle.get(h);
            if (!gen) continue;
            absorbedU.add(h);
            for (const p of gen.SupportingProbeIds) probes.add(p);
            for (const t of gen.TargetUnits) tables.add(t);
            for (const code of gen.ConcreteCodesOrSentinels ?? []) codes.add(code);
            if (!bounds && gen.SocketBounds) bounds = gen.SocketBounds;
        }
        ukItems.push({
            questionId: `ukl:${orgSlug}:${ukItems.length + 1}-${slug(u.Title)}`,
            isFact: false,
            title: u.Title,
            domain: u.Domain ?? 'Operations',
            category: u.Category ?? 'metric-definition-clarification',
            priority: u.Priority ?? 'medium',
            tension: u.PlainEnglishTension,
            questionForSME: ensureValidSmeQuestion(u.QuestionForSME, u.Title),
            impactIfWrong: u.ImpactIfWrong,
            relatedTables: [...tables],
            supportingProbeIds: [...probes],
            ...(codes.size > 0 ? { verifiedCodesAndSentinels: [...codes] } : {}),
            ...(bounds ? { socketBounds: bounds } : {}),
        });
    }

    const errItems: ConvergedCanonBundle['stewardHygieneQueueTrackE'] = [];
    for (const hItem of LlmGrouping.DataHygieneTrackE ?? []) {
        const probes = new Set<string>((hItem.SupportingProbeIds ?? []).map(String));
        const tables = new Set<string>((hItem.AffectedTables ?? []).map(String));
        const codes = new Set<string>();
        for (const h of hItem.AbsorbedGeneratorIds ?? []) {
            const gen = eByHandle.get(h) ?? uByHandle.get(h);
            if (!gen) continue;
            if (eByHandle.has(h)) absorbedE.add(h);
            if (uByHandle.has(h)) absorbedU.add(h);
            for (const p of gen.SupportingProbeIds) probes.add(p);
            for (const t of gen.TargetUnits) tables.add(t);
            for (const code of gen.ConcreteCodesOrSentinels ?? []) codes.add(code);
        }
        errItems.push({
            ticketId: `err:${orgSlug}:${errItems.length + 1}-${slug(hItem.Title)}`,
            isFact: false,
            title: hItem.Title,
            category: hItem.Category ?? 'data-hygiene-defect',
            defect: hItem.PlainEnglishDefect,
            ...(hItem.DefensiveSqlShield ? { defensiveSqlShield: hItem.DefensiveSqlShield } : {}),
            affectedTables: [...tables],
            supportingProbeIds: [...probes],
            ...(codes.size > 0 ? { verifiedCodesAndSentinels: [...codes] } : {}),
        });
    }

    // Rescue any unabsorbed UK_local / Track E / UK_valley items cleanly
    for (const [h, gen] of uByHandle.entries()) {
        if (absorbedU.has(h)) continue;
        ukItems.push({
            questionId: `ukl:${orgSlug}:${ukItems.length + 1}-${slug(gen.Title)}`,
            isFact: false,
            title: gen.Title,
            domain: gen.PartLabel?.split('·')[0]?.trim() || 'Operations',
            category: 'metric-definition-clarification',
            priority: 'medium',
            tension: gen.Statement,
            questionForSME: ensureValidSmeQuestion(gen.QuestionForHuman, gen.Title),
            impactIfWrong: gen.WhyItMatters,
            relatedTables: gen.TargetUnits,
            supportingProbeIds: gen.SupportingProbeIds,
            ...(gen.ConcreteCodesOrSentinels?.length ? { verifiedCodesAndSentinels: gen.ConcreteCodesOrSentinels } : {}),
            ...(gen.SocketBounds ? { socketBounds: gen.SocketBounds } : {}),
        });
    }
    for (const [h, gen] of eByHandle.entries()) {
        if (absorbedE.has(h)) continue;
        errItems.push({
            ticketId: `err:${orgSlug}:${errItems.length + 1}-${slug(gen.Title)}`,
            isFact: false,
            title: gen.Title,
            category: 'data-hygiene-defect',
            defect: gen.Statement,
            ...(gen.SqlPredicateOrFormula ? { defensiveSqlShield: gen.SqlPredicateOrFormula } : {}),
            affectedTables: gen.TargetUnits,
            supportingProbeIds: gen.SupportingProbeIds,
            ...(gen.ConcreteCodesOrSentinels?.length ? { verifiedCodesAndSentinels: gen.ConcreteCodesOrSentinels } : {}),
        });
    }

    // Reserve UK_valley strictly for genuinely absent external worlds or historical cliffs:
    // auto-retire any item whose evicted unit was relocated intra-DB (`Destination === 'OtherPart'` or `ReattachedUnits`).
    const relocatedIntraDbUnits = buildRelocatedIntraDbUnitSet(Stage2.GraphReshapeDelta);
    let retiredPartitionRelocations = 0;

    const valItems: ConvergedCanonBundle['missingExternalWorldsUKValley'] = [];
    for (const v of LlmGrouping.MissingWorldsUKValley ?? []) {
        let bounds = v.SocketBounds;
        let evictedUnit = v.EvictedUnit;
        const absorbedTargets: string[] = [];
        for (const h of v.AbsorbedGeneratorIds ?? []) {
            const gen = vByHandle.get(h);
            if (!gen) continue;
            absorbedV.add(h);
            if (!bounds && gen.SocketBounds) bounds = gen.SocketBounds;
            if (!evictedUnit && gen.EvictUnitFromPart) evictedUnit = gen.EvictUnitFromPart;
            absorbedTargets.push(...gen.TargetUnits);
        }
        const isIntraDbRelocation =
            isRelocatedIntraDbUnit(evictedUnit, relocatedIntraDbUnits) ||
            (absorbedTargets.length > 0 && absorbedTargets.every((t) => isRelocatedIntraDbUnit(t, relocatedIntraDbUnits)));
        if (isIntraDbRelocation) {
            retiredPartitionRelocations++;
            continue;
        }
        valItems.push({
            socketId: `ukv:${orgSlug}:${valItems.length + 1}-${slug(v.Title)}`,
            isFact: false,
            title: v.Title,
            scope: v.Scope ?? 'Enterprise',
            gap: v.PlainEnglishGap,
            runtimeFenceForSkip: v.RuntimeFenceForSkip,
            onboardingRequest: v.OnboardingRequest,
            ...(evictedUnit ? { evictedUnitFromQ0: evictedUnit } : {}),
            ...(bounds ? { socketBounds: bounds } : {}),
        });
    }
    for (const [h, gen] of vByHandle.entries()) {
        if (absorbedV.has(h)) continue;
        const isIntraDbRelocation =
            isRelocatedIntraDbUnit(gen.EvictUnitFromPart, relocatedIntraDbUnits) ||
            (gen.TargetUnits.length > 0 && gen.TargetUnits.every((t) => isRelocatedIntraDbUnit(t, relocatedIntraDbUnits)));
        if (isIntraDbRelocation) {
            retiredPartitionRelocations++;
            continue;
        }
        valItems.push({
            socketId: `ukv:${orgSlug}:${valItems.length + 1}-${slug(gen.Title)}`,
            isFact: false,
            title: gen.Title,
            scope: gen.PartLabel ?? 'Enterprise',
            gap: gen.Statement,
            runtimeFenceForSkip: gen.SocketBounds?.RuntimeFenceForSkip ?? `Do not infer missing data for "${gen.Title}".`,
            onboardingRequest: `Verify and onboard missing source for "${gen.Title}".`,
            ...(gen.EvictUnitFromPart ? { evictedUnitFromQ0: gen.EvictUnitFromPart } : {}),
            ...(gen.SocketBounds ? { socketBounds: gen.SocketBounds } : {}),
        });
    }

    const openQuestions: CanonOpenQuestion[] = ukItems.map((u) => ({
        questionId: u.questionId,
        category: u.category,
        priority: u.priority,
        question: u.questionForSME,
        whyItMatters: u.impactIfWrong,
        candidateTarget: u.relatedTables[0] ?? u.domain,
        hypothesisSeed: {
            isFact: false,
            statement: u.tension,
            targetEntity: u.relatedTables[0] ?? u.domain,
            confidence: 0.5,
        },
    }));

    const bundle: ConvergedCanonBundle = {
        databaseName: Stage2.DatabaseName,
        organizationName: Stage2.OrganizationName,
        generatedAt: params.NowIso ?? new Date().toISOString(),
        organizationOverview: LlmGrouping.OrganizationOverview ?? Stage2.OrgExecutiveSummary,
        domains: [...new Set([...(LlmGrouping.CanonDomains ?? []), ...sanConcepts.map((c) => c.domain ?? 'Core Operations')])],
        proposedConcepts: sanConcepts,
        proposedEdges: sanEdges,
        openQuestions,
        summary: {
            structuredTablesScanned: params.TablesScanned,
            unstructuredSourcesScanned: params.DocsScanned,
            proposedConceptsCount: sanConcepts.length,
            proposedEdgesCount: sanEdges.length,
            openQuestionsCount: openQuestions.length,
        },
        inducedInvariantsV: Stage2.InducedInvariantsV,
        emergentCancellations: Stage2.EmergentCancellations,
        systemicErrorRollups: Stage2.SystemicErrorRollups,
        graphReshapeDelta: Stage2.GraphReshapeDelta,
        openBusinessDecisionsUKLocal: ukItems,
        missingExternalWorldsUKValley: valItems,
        stewardHygieneQueueTrackE: errItems,
        compilationMetrics: {
            liveSqlProbesSucceeded: Stage2.TotalProbesSucceeded,
            liveSqlProbesAttempted: Stage2.TotalProbesAttempted,
            sweepsRun: Stage2.SweepsRun,
            generatorDuplicatesMerged: params.MergedDuplicatesCount ?? 0,
            emergentCancellationsCount: params.EmergentCancellationsCount ?? Stage2.EmergentCancellations.length,
            stage3RescuedKGenerators: rescuedK,
            stage3DroppedPlumbingCount: droppedPlumbing.size,
            retiredPartitionRelocationsFromUKValley: retiredPartitionRelocations,
            sanitizerConceptDemotions: demotedCount,
            zeroPiiVerified: true,
        },
    };

    const piiAudit = VerifyZeroPiiArtifact(JSON.stringify(bundle));
    bundle.compilationMetrics.zeroPiiVerified = piiAudit.Passed;
    return bundle;
}
