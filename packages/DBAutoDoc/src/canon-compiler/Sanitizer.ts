/**
 * Step 9 v2: §0 Epistemic Sanitization + §5 Privacy & Zero-PII Boundary Enforcer.
 *
 * Mechanical enforcement of the two most critical invariants:
 *   1. Epistemic Sanitization (§0):
 *      - Known stays strictly Known (`K`, `IsFact: true`).
 *      - Unknown stays strictly Unknown (`UK_local` / `UK_valley`, `IsFact: false`).
 *      - Error stays strictly Error (`E`, `IsFact: false`, separate rolling hygiene track).
 *      - Guesses, sibling transfers, top-down consensus, and AI domain tags are MECHANICALLY
 *        FORBIDDEN from writing to `K`.
 *      - Derived atoms obey strict taint propagation (`K + UK_local -> UK_local`, `K + UK_valley -> UK_valley`).
 *      - Contradicting `K` atoms automatically demote BOTH sides to a linked `UK_local` conflict pair.
 *   2. Zero-PII Privacy Boundary (§5):
 *      - Matches Skip's `judge-redaction.ts`, `privacyPolicy.ts`, `ScopeDefault`, and fail-closed
 *        `SkipDataSharingLevel`.
 *      - Enforces k-anonymous enum code gating and deterministic PII/secret text scrubbing.
 */

import {
    NON_FACT_SOURCE_KINDS,
    type CompilerPrivacyConfig,
    type EpistemicAtom,
    type EpistemicSourceKind,
    type EpistemicStateBundle,
    type EpistemicTrack,
    type SanitizationAuditReport,
} from './types.js';

export const DEFAULT_PRIVACY_CONFIG: CompilerPrivacyConfig = {
    DataSharingLevel: 'schema-and-profiles',
    KAnonymityFloor: 10,
    MaxEnumCardinality: 30,
};

const SENSITIVE_COLUMN_RE =
    /(ssn|social_?sec|tax_?id|ein|tin|password|passwd|pwd|secret|api_?key|access_?token|refresh_?token|credit_?card|card_?num|cvv|ach|routing_?num|bank_?acct|iban|dob|birth_?date|date_?of_?birth|email|e_?mail|phone|mobile|cell_?num|fax|street_?addr|address_?line|home_?addr|ip_?addr|passport|driver_?lic|salary|compensation|medical|diagnosis|hipaa)/i;

const BINARY_OR_BLOB_TYPE_RE = /(varbinary|binary|image|blob|bytea|geography|geometry|xml|hierarchyid)/i;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const PHONE_RE = /(?:\+1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
const CREDIT_CARD_RE = /\b(?:\d[ -]*?){13,16}\b/g;
const SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|gh[pousr]_[A-Za-z0-9]{20,})\b/gi;
const URL_CREDS_RE = /([a-z]+:\/\/)([^:@/\s]+):([^@/\s]+)@/gi;

export function IsSensitiveColumnName(columnName: string): boolean {
    return SENSITIVE_COLUMN_RE.test(columnName);
}

export function IsBlobOrBinaryType(sqlType: string | undefined): boolean {
    if (!sqlType) return false;
    return BINARY_OR_BLOB_TYPE_RE.test(sqlType) || /\(\s*max\s*\)/i.test(sqlType);
}

/** Deterministic PII & secret scrubber for all text crossing LLM boundaries or persisting to Canon (§5). */
export function ScrubPIIFromText(input: string): { CleanText: string; ScrubCount: number } {
    let scrubCount = 0;
    const replaceAndCount = (text: string, re: RegExp, token: string): string =>
        text.replace(re, () => {
            scrubCount++;
            return token;
        });

    let clean = input;
    clean = replaceAndCount(clean, URL_CREDS_RE, '$1[REDACTED_CREDS]@');
    clean = replaceAndCount(clean, SECRET_TOKEN_RE, '[REDACTED_SECRET]');
    clean = replaceAndCount(clean, EMAIL_RE, '[REDACTED_EMAIL]');
    clean = replaceAndCount(clean, SSN_RE, '[REDACTED_SSN]');
    clean = replaceAndCount(clean, PHONE_RE, '[REDACTED_PHONE]');
    clean = clean.replace(CREDIT_CARD_RE, (match) => {
        const digits = match.replace(/\D/g, '');
        // Avoid redacting legitimate timestamps, UUID hex chunks, or ordinary numeric IDs < 13 digits
        if (digits.length >= 13 && digits.length <= 16 && luhnCheck(digits)) {
            scrubCount++;
            return '[REDACTED_CARD]';
        }
        return match;
    });

    return { CleanText: clean, ScrubCount: scrubCount };
}

function luhnCheck(digits: string): boolean {
    let sum = 0;
    let alternate = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let n = parseInt(digits[i], 10);
        if (alternate) {
            n *= 2;
            if (n > 9) n -= 9;
        }
        sum += n;
        alternate = !alternate;
    }
    return sum % 10 === 0;
}

/**
 * §5 Rule 2 — k-Anonymous Enum-Code Gate.
 * Allows literal values only when either:
 *   (a) governed via `__mj.EntityFieldValue` / CHECK metadata (`isGovernedEnum = true`), OR
 *   (b) low cardinality, non-sensitive column, short code format, zero PII patterns, and each value
 *       appears in at least `kAnonymityFloor` rows.
 */
export function FilterKAnonymousEnumValues(params: {
    ColumnName: string;
    RawValues: readonly string[];
    ValueCounts?: ReadonlyMap<string, number>;
    IsGovernedEnum?: boolean;
    Privacy: CompilerPrivacyConfig;
}): { AllowedValues: string[]; SuppressedCount: number } {
    const { ColumnName, RawValues, ValueCounts, IsGovernedEnum, Privacy } = params;
    if (IsSensitiveColumnName(ColumnName)) {
        return { AllowedValues: [], SuppressedCount: RawValues.length };
    }
    if (Privacy.DataSharingLevel === 'schema' && !IsGovernedEnum) {
        return { AllowedValues: [], SuppressedCount: RawValues.length };
    }

    const unique = [...new Set(RawValues.map((v) => v.trim()).filter(Boolean))];
    if (!IsGovernedEnum && unique.length > Privacy.MaxEnumCardinality) {
        return { AllowedValues: [], SuppressedCount: unique.length };
    }

    const allowed: string[] = [];
    let suppressed = 0;

    for (const val of unique) {
        const scrub = ScrubPIIFromText(val);
        if (scrub.ScrubCount > 0) {
            suppressed++;
            continue;
        }
        if (!IsGovernedEnum) {
            // Short business-code shape only (no long free-text sentences or person full-name prose)
            if (val.length > 48 || /\s{2,}/.test(val) || val.split(/\s+/).length > 4) {
                suppressed++;
                continue;
            }
            if (ValueCounts) {
                const count = ValueCounts.get(val) ?? 0;
                if (count < Privacy.KAnonymityFloor) {
                    suppressed++;
                    continue;
                }
            }
        }
        allowed.push(val);
    }

    return { AllowedValues: allowed, SuppressedCount: suppressed };
}

/**
 * Mechanical enforcer of §0 Epistemic Sanitization across the entire compiler run.
 * Every atom created anywhere in the pipeline MUST pass through `AdmitAtom(...)`.
 */
export class EpistemicSanitizer {
    private readonly atoms = new Map<string, EpistemicAtom>();
    private blockedDirectKPromotions = 0;
    private demotedConflictsCount = 0;
    private taintedDerivationsContained = 0;
    private piiStringsScrubbed = 0;
    private hiddenFieldsExcluded = 0;
    private enumValuesSuppressed = 0;

    public RecordHiddenFieldExcluded(count = 1): void {
        this.hiddenFieldsExcluded += count;
    }

    public RecordEnumValuesSuppressed(count: number): void {
        this.enumValuesSuppressed += count;
    }

    public ScrubText(text: string): string {
        const res = ScrubPIIFromText(text);
        this.piiStringsScrubbed += res.ScrubCount;
        return res.CleanText;
    }

    /**
     * §0 Rule 3 — Strict Taint Propagation Algebra:
     *   - Un-peeled `E` in a semantic derivation -> blocks `K` (demotes to `UK_local` with taint note)
     *   - `K` + `UK_valley` -> `UK_valley`
     *   - `K` + `UK_local` -> `UK_local`
     *   - `K` + `K` -> `K`
     */
    public ComputePropagatedTrack(
        requestedTrack: EpistemicTrack,
        sourceKind: EpistemicSourceKind,
        derivedFromIds: readonly string[],
        explicitSafeRegionScoped = false,
    ): { FinalTrack: EpistemicTrack; TaintTrace: string[]; WasBlockedOrTainted: boolean } {
        const taintTrace: string[] = [];
        let track: EpistemicTrack = requestedTrack;
        let blockedOrTainted = false;

        // Rule 1: Mechanical prohibition on non-fact sources writing directly to K
        if (track === 'K' && NON_FACT_SOURCE_KINDS.has(sourceKind)) {
            track = sourceKind === 'evidential-cliff' ? 'UK_valley' : sourceKind === 'dq-peel' ? 'E' : 'UK_local';
            taintTrace.push(`BLOCKED_DIRECT_K: source '${sourceKind}' cannot write directly to K -> routed to ${track}`);
            this.blockedDirectKPromotions++;
            blockedOrTainted = true;
        }

        // Rule 2 & 3: Dependency taint propagation (only constrains semantic claims, not E-rollup itself)
        if (track !== 'E' && derivedFromIds.length > 0) {
            for (const depId of derivedFromIds) {
                const dep = this.atoms.get(depId);
                if (!dep || dep.RetiredByAtomId) continue;

                if (dep.Track === 'E') {
                    // Semantic derivation referencing an un-shielded E defect cannot be K
                    if (track === 'K') {
                        track = 'UK_local';
                        taintTrace.push(`TAINT_FROM_E: dependency '${depId}' is on Error track E -> contained in UK_local`);
                        this.taintedDerivationsContained++;
                        blockedOrTainted = true;
                    }
                } else if (dep.Track === 'UK_valley' && !explicitSafeRegionScoped) {
                    if (track === 'K' || track === 'UK_local') {
                        track = 'UK_valley';
                        taintTrace.push(`TAINT_FROM_UK_VALLEY: dependency '${depId}' touches Valley cliff -> fenced in UK_valley`);
                        this.taintedDerivationsContained++;
                        blockedOrTainted = true;
                    }
                } else if (dep.Track === 'UK_local') {
                    if (track === 'K') {
                        track = 'UK_local';
                        taintTrace.push(`TAINT_FROM_UK_LOCAL: dependency '${depId}' is unverified guess/tie -> contained in UK_local`);
                        this.taintedDerivationsContained++;
                        blockedOrTainted = true;
                    }
                }
            }
        }

        return { FinalTrack: track, TaintTrace: taintTrace, WasBlockedOrTainted: blockedOrTainted };
    }

    /** Admits a candidate atom through §0 Sanitization and §5 PII scrubbing. */
    public AdmitAtom(
        candidate: Omit<EpistemicAtom, 'IsFact' | 'TaintTrace'> & { ExplicitSafeRegionScoped?: boolean },
    ): EpistemicAtom {
        const { ExplicitSafeRegionScoped, ...base } = candidate;
        const prop = this.ComputePropagatedTrack(
            base.Track,
            base.SourceKind,
            base.DerivedFromIds,
            Boolean(ExplicitSafeRegionScoped),
        );

        const sanitizedAtom: EpistemicAtom = {
            ...base,
            Title: this.ScrubText(base.Title),
            Statement: this.ScrubText(base.Statement),
            Witness: {
                ...base.Witness,
                Summary: this.ScrubText(base.Witness.Summary),
            },
            Track: prop.FinalTrack,
            // Hard invariant: IsFact is TRUE if and only if Track === 'K'
            IsFact: prop.FinalTrack === 'K',
            TaintTrace: prop.TaintTrace,
            RequiresHumanApproval: true,
        };

        const existing = this.atoms.get(sanitizedAtom.Id);
        if (!existing) {
            this.atoms.set(sanitizedAtom.Id, sanitizedAtom);
            return sanitizedAtom;
        }

        // Never silently overwrite an approved/higher-certainty K with a weaker duplicate,
        // unless it's an explicit promotion (e.g. Steward approval or unique resolution)
        if (existing.Track !== 'K' && sanitizedAtom.Track === 'K') {
            this.atoms.set(sanitizedAtom.Id, sanitizedAtom);
            return sanitizedAtom;
        }
        return existing;
    }

    /**
     * §0 Rule 3 (Conflict Auto-Demotion):
     * If two active `K` atoms assert incompatible SQL predicates on the same
     * `(EntityOrTable, Attribute, Category)`, immediately demote BOTH out of `K` into a linked
     * `UK_local` conflict pair (`Contradicts`) so `K` remains 100% internally consistent!
     */
    public DemoteContradictingKnowns(): number {
        const activeK = [...this.atoms.values()].filter(
            (a) => a.Track === 'K' && !a.RetiredByAtomId && Boolean(a.SqlPredicate),
        );

        const byTargetKey = new Map<string, EpistemicAtom[]>();
        for (const atom of activeK) {
            const key = `${atom.Target.EntityOrTable.toLowerCase()}|${(atom.Target.Attribute ?? '*').toLowerCase()}|${atom.Category}`;
            const list = byTargetKey.get(key) ?? [];
            list.push(atom);
            byTargetKey.set(key, list);
        }

        let demotedPairs = 0;
        for (const group of byTargetKey.values()) {
            if (group.length < 2) continue;
            // Check pairwise normalized predicate mismatch
            for (let i = 0; i < group.length; i++) {
                for (let j = i + 1; j < group.length; j++) {
                    const a = group[i];
                    const b = group[j];
                    if (a.Track !== 'K' || b.Track !== 'K') continue;
                    const normA = normalizePredicate(a.SqlPredicate ?? '');
                    const normB = normalizePredicate(b.SqlPredicate ?? '');
                    if (normA && normB && normA !== normB) {
                        demoteAtomToConflict(a, b);
                        demoteAtomToConflict(b, a);
                        this.demotedConflictsCount++;
                        demotedPairs++;
                    }
                }
            }
        }
        return demotedPairs;
    }

    /** Retires an atom (e.g., when a Valley socket `UK_valley` is snapped & resolved into parent `K`). */
    public RetireAtom(atomId: string, resolvedByAtomId: string): void {
        const atom = this.atoms.get(atomId);
        if (atom) {
            atom.RetiredByAtomId = resolvedByAtomId;
        }
    }

    /** Explicitly promotes a `UK_local` or `UK_valley` atom to `K` ONLY via Steward approval or proof. */
    public PromoteAtom(atomId: string, sourceKind: 'steward-approved' | 'cross-bridge-resolution' | 'report-tomography-unique', updatedStatement?: string): EpistemicAtom | undefined {
        const existing = this.atoms.get(atomId);
        if (!existing) return undefined;
        const promoted: EpistemicAtom = {
            ...existing,
            Track: 'K',
            IsFact: true,
            SourceKind: sourceKind,
            Statement: updatedStatement ? this.ScrubText(updatedStatement) : existing.Statement,
            TaintTrace: [...existing.TaintTrace, `PROMOTED_TO_K via ${sourceKind}`],
        };
        this.atoms.set(atomId, promoted);
        return promoted;
    }

    public GetAtom(atomId: string): EpistemicAtom | undefined {
        return this.atoms.get(atomId);
    }

    public GetAllAtomsRecord(): Record<string, EpistemicAtom> {
        const out: Record<string, EpistemicAtom> = {};
        for (const [id, atom] of this.atoms.entries()) {
            out[id] = atom;
        }
        return out;
    }

    public GetActiveAtomsByTrack(track: EpistemicTrack): EpistemicAtom[] {
        return [...this.atoms.values()].filter((a) => a.Track === track && !a.RetiredByAtomId);
    }

    /**
     * Unique-ID Set Union Rollup across overlapping children & bridges (§1 & §6.1).
     * Filters out any retired IDs and guarantees zero duplicate IDs and zero cross-track leakage.
     */
    public UnionStates(bundles: readonly EpistemicStateBundle[]): EpistemicStateBundle {
        const k = new Set<string>();
        const ukLocal = new Set<string>();
        const ukValley = new Set<string>();
        const err = new Set<string>();

        const routeId = (id: string): void => {
            const atom = this.atoms.get(id);
            if (!atom || atom.RetiredByAtomId) return;
            if (atom.Track === 'K') k.add(id);
            else if (atom.Track === 'UK_local') ukLocal.add(id);
            else if (atom.Track === 'UK_valley') ukValley.add(id);
            else if (atom.Track === 'E') err.add(id);
        };

        for (const b of bundles) {
            for (const id of b.KIds) routeId(id);
            for (const id of b.UKLocalIds) routeId(id);
            for (const id of b.UKValleyIds) routeId(id);
            for (const id of b.EIds) routeId(id);
        }

        return {
            KIds: [...k].sort(),
            UKLocalIds: [...ukLocal].sort(),
            UKValleyIds: [...ukValley].sort(),
            EIds: [...err].sort(),
        };
    }

    /** Verifies every sanitization invariant across the final atom store & root rollup state. */
    public BuildAuditReport(rootState: EpistemicStateBundle): SanitizationAuditReport {
        const all = [...this.atoms.values()];
        const zeroFactContamination = all.every((a) => {
            if (a.Track === 'K') {
                return a.IsFact === true && !NON_FACT_SOURCE_KINDS.has(a.SourceKind);
            }
            return a.IsFact === false;
        });

        const zeroRollupDoubleCount =
            new Set(rootState.KIds).size === rootState.KIds.length &&
            new Set(rootState.UKLocalIds).size === rootState.UKLocalIds.length &&
            new Set(rootState.UKValleyIds).size === rootState.UKValleyIds.length &&
            new Set(rootState.EIds).size === rootState.EIds.length;

        return {
            BlockedDirectKPromotions: this.blockedDirectKPromotions,
            DemotedConflictsCount: this.demotedConflictsCount,
            TaintedDerivationsContained: this.taintedDerivationsContained,
            PiiStringsScrubbed: this.piiStringsScrubbed,
            HiddenFieldsExcluded: this.hiddenFieldsExcluded,
            EnumValuesSuppressedByKAnonymity: this.enumValuesSuppressed,
            ZeroRollupDoubleCountVerified: zeroRollupDoubleCount,
            ZeroFactContaminationVerified: zeroFactContamination,
        };
    }
}

function normalizePredicate(sql: string): string {
    return sql.replace(/\s+/g, ' ').replace(/["'`[\]]/g, '').trim().toLowerCase();
}

function demoteAtomToConflict(atom: EpistemicAtom, rival: EpistemicAtom): void {
    atom.Track = 'UK_local';
    atom.IsFact = false;
    atom.Category = 'policy-conflict';
    atom.ConflictWithAtomId = rival.Id;
    atom.TaintTrace.push(`DEMOTED_CONFLICT: contradicts '${rival.Id}' (${rival.SqlPredicate ?? rival.Title})`);
}

export function EmptyStateBundle(): EpistemicStateBundle {
    return { KIds: [], UKLocalIds: [], UKValleyIds: [], EIds: [] };
}
