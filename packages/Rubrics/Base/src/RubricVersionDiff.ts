import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import { CanonicalJson, CanonicalNumber, CompareCodePoints, ContentProjection, ScoringProjection } from './canonical.js';
import type { RubricNodeSnapshot, RubricVersionSnapshot, VersionBump, VersionChange, VersionDiffResult } from './types.js';

const RANK: Record<'Patch' | 'Minor' | 'Major', number> = { Patch: 1, Minor: 2, Major: 3 };

/** A version number used to choose the base a new draft or publish is measured against. */
export interface VersionNumberRow {
    id: string;
    status: string;
    major: number;
    minor: number;
    patch: number;
}

/**
 * The highest Published or Retired version. A Draft is not a base. Equal numbers
 * keep the first row. A rubric with only drafts returns null, and that publish
 * is 1.0.0.
 */
export function HighestNonDraftVersion(versions: VersionNumberRow[]): VersionNumberRow | null {
    const ranked = versions.filter(version => version.status !== 'Draft' && version.id.length > 0);
    if (ranked.length === 0) return null;
    return ranked.reduce((best, version) => {
        if (version.major !== best.major) return version.major > best.major ? version : best;
        if (version.minor !== best.minor) return version.minor > best.minor ? version : best;
        if (version.patch !== best.patch) return version.patch > best.patch ? version : best;
        return best;
    });
}

/**
 * Classifies a draft against the version it was cloned from.
 *
 * The bump describes whether scores stay comparable, not which rows moved.
 * Major: a non-advisory node was added or removed, or a non-advisory node's parent,
 * type, weight, scale, gate, gate minimum, not-applicable policy, rollup, or evaluator
 * config changed, or IsAdvisory flipped, or the version's not-applicable policy changed,
 * or a scale a non-advisory node uses changed its type, range, step, direction, or a
 * level's value or normalized value. A node that is advisory on both sides does not
 * produce a major bump from those scoring fields: they do not change ScoringHash.
 * Minor: the pass threshold or minimum completeness changed, a band's range or tone
 * changed, an advisory node was added or removed, or an advisory node's parent, type,
 * weight, scale, gate, rollup, or evaluator config changed, or evidence/rationale
 * requirements changed.
 * Bands match by label first. A clone's new id with the same label is not a bump.
 * A label rename of the same band is Patch. Sequence is Patch, so a sequence-only
 * edit is not identical.
 * Patch: wording, sequence, and display range only.
 *
 * The highest change wins. AppliedBump is the max of that and the author's request;
 * the author may go higher and may not go lower. The first publish, with no base,
 * is 1.0.0 and Initial. A draft identical to its base cannot be published.
 *
 * Parent links are compared by the parent key. A clone assigns new ids, so comparing
 * ParentID strings would mark every node major.
 */
export class RubricVersionDiff {
    public static Diff(
        base: RubricVersionSnapshot | null,
        draft: RubricVersionSnapshot,
        requestedBump?: 'Major' | 'Minor' | 'Patch' | null,
    ): VersionDiffResult {
        if (!base) {
            return {
                changes: [],
                computedBump: null,
                appliedBump: 'Initial',
                nextVersion: { major: 1, minor: 0, patch: 0 },
            };
        }
        const changes = RubricVersionDiff.collect(base, draft);
        const computedBump = RubricVersionDiff.highest(changes);
        if (!computedBump) {
            return { changes, computedBump: null, appliedBump: null, nextVersion: null };
        }
        const applied = RubricVersionDiff.applyRequest(computedBump, requestedBump ?? null);
        return {
            changes,
            computedBump,
            appliedBump: applied,
            nextVersion: RubricVersionDiff.nextNumber(base, applied),
        };
    }

        /** Canonical major-row projection. Hash this for ScoringHash. */
    public static ScoringCanonical(version: RubricVersionSnapshot): string {
        return CanonicalJson(ScoringProjection(version));
    }

        /** Canonical full projection. Hash this for ContentHash. */
    public static ContentCanonical(version: RubricVersionSnapshot): string {
        return CanonicalJson(ContentProjection(version));
    }

        private static collect(base: RubricVersionSnapshot, draft: RubricVersionSnapshot): VersionChange[] {
        const changes: VersionChange[] = [];
        if (base.notApplicablePolicy !== draft.notApplicablePolicy) {
            changes.push({ bump: 'Major', subject: 'version', property: 'NotApplicablePolicy', from: base.notApplicablePolicy, to: draft.notApplicablePolicy });
        }
        RubricVersionDiff.pushScalar(changes, 'Minor', 'version', 'PassThreshold', base.passThreshold ?? null, draft.passThreshold ?? null);
        RubricVersionDiff.pushScalar(changes, 'Minor', 'version', 'MinimumCompleteness', base.minimumCompleteness ?? null, draft.minimumCompleteness ?? null);
        RubricVersionDiff.pushScalar(changes, 'Patch', 'version', 'Instructions', base.instructions ?? null, draft.instructions ?? null);
        RubricVersionDiff.pushScalar(changes, 'Patch', 'version', 'ScoreDisplayMin', base.scoreDisplayMin, draft.scoreDisplayMin);
        RubricVersionDiff.pushScalar(changes, 'Patch', 'version', 'ScoreDisplayMax', base.scoreDisplayMax, draft.scoreDisplayMax);

        const baseNodes = new Map(base.nodes.map(node => [node.key, node]));
        const draftNodes = new Map(draft.nodes.map(node => [node.key, node]));
        for (const [key, node] of draftNodes) {
            const previous = baseNodes.get(key);
            if (!previous) {
                changes.push({ bump: node.isAdvisory ? 'Minor' : 'Major', subject: key, property: 'added', from: null, to: node.name });
                continue;
            }
            RubricVersionDiff.diffNode(changes, base, draft, previous, node);
        }
        for (const [key, node] of baseNodes) {
            if (!draftNodes.has(key)) {
                changes.push({ bump: node.isAdvisory ? 'Minor' : 'Major', subject: key, property: 'removed', from: node.name, to: null });
            }
        }
        RubricVersionDiff.diffBands(changes, base, draft);
        RubricVersionDiff.diffScales(changes, base, draft);
        return changes;
    }

    private static diffNode(
        changes: VersionChange[],
        base: RubricVersionSnapshot,
        draft: RubricVersionSnapshot,
        previous: RubricNodeSnapshot,
        node: RubricNodeSnapshot,
    ): void {
        const subject = node.key;
        const scoringBump = previous.isAdvisory && node.isAdvisory ? 'Minor' : 'Major';
        const parentWas = RubricVersionDiff.parentKey(base, previous);
        const parentNow = RubricVersionDiff.parentKey(draft, node);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'ParentID', parentWas, parentNow);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'NodeType', previous.nodeType, node.nodeType);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'Weight', previous.weight, node.weight);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'ScaleID', previous.scaleId ?? null, node.scaleId ?? null);
        RubricVersionDiff.pushScalar(changes, 'Major', subject, 'IsAdvisory', previous.isAdvisory, node.isAdvisory);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'IsGate', previous.isGate, node.isGate);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'GateMinimumScore', previous.gateMinimumScore ?? null, node.gateMinimumScore ?? null);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'NotApplicablePolicy', previous.notApplicablePolicy ?? null, node.notApplicablePolicy ?? null);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'RollupMethod', previous.rollupMethod ?? null, node.rollupMethod ?? null);
        RubricVersionDiff.pushScalar(changes, scoringBump, subject, 'EvaluatorConfig', CanonicalJson(previous.evaluatorConfig ?? null), CanonicalJson(node.evaluatorConfig ?? null));
        RubricVersionDiff.pushScalar(changes, 'Minor', subject, 'EvidenceRequired', previous.evidenceRequired, node.evidenceRequired);
        RubricVersionDiff.pushScalar(changes, 'Minor', subject, 'RationaleRequired', previous.rationaleRequired, node.rationaleRequired);
        RubricVersionDiff.pushScalar(changes, 'Patch', subject, 'Name', previous.name, node.name);
        RubricVersionDiff.pushScalar(changes, 'Patch', subject, 'Description', previous.description ?? null, node.description ?? null);
        RubricVersionDiff.pushScalar(changes, 'Patch', subject, 'Guidance', previous.guidance ?? null, node.guidance ?? null);
        RubricVersionDiff.pushScalar(changes, 'Patch', subject, 'Sequence', previous.sequence, node.sequence);
        const previousDescriptors = (previous.anchors ?? []).map(anchor => anchor.descriptor).join('\n');
        const descriptors = (node.anchors ?? []).map(anchor => anchor.descriptor).join('\n');
        RubricVersionDiff.pushScalar(changes, 'Patch', subject, 'Descriptor', previousDescriptors, descriptors);
        const previousExamples = RubricVersionDiff.canonicalExamples(base, previous);
        const currentExamples = RubricVersionDiff.canonicalExamples(draft, node);
        RubricVersionDiff.pushScalar(changes, 'Patch', subject, 'Examples', previousExamples, currentExamples);
    }

    private static canonicalExamples(version: RubricVersionSnapshot, node: RubricNodeSnapshot): string {
        const examples = node.examples ?? [];
        if (examples.length === 0) return '[]';
        const scale = node.scaleId ? IndexByUUID(version.scales, item => item.id).Get(node.scaleId) : undefined;
        const levelsById = scale ? IndexByUUID(scale.levels, item => item.id) : null;
        return CanonicalJson(
            [...examples]
                .map(example => {
                    const level = example.scaleLevelId && levelsById
                        ? levelsById.Get(example.scaleLevelId)
                        : undefined;
                    return {
                        normalizedValue: level ? CanonicalNumber(level.normalizedValue) : null,
                        numericValue: example.numericValue != null ? CanonicalNumber(example.numericValue) : null,
                        rationale: example.rationale,
                        sampleAnswer: example.sampleAnswer,
                        sequence: example.sequence,
                    };
                })
                .sort((a, b) =>
                    a.sequence - b.sequence
                    || CompareCodePoints(a.normalizedValue ?? '', b.normalizedValue ?? '')
                    || CompareCodePoints(a.numericValue ?? '', b.numericValue ?? '')
                    || CompareCodePoints(a.sampleAnswer, b.sampleAnswer),
                ),
        );
    }

    private static diffBands(changes: VersionChange[], base: RubricVersionSnapshot, draft: RubricVersionSnapshot): void {
        // Label is unique inside a version. Match on it so a clone's new id is not a bump.
        // A renamed label is the same band when the id survived, or when it is the only
        // unmatched pair. §5.2 makes that rename Patch, and Sequence Patch as well.
        const before = new Map(base.bands.map(band => [band.label, band]));
        const after = new Map(draft.bands.map(band => [band.label, band]));
        const unmatchedBefore: RubricVersionSnapshot['bands'] = [];
        const unmatchedAfter: RubricVersionSnapshot['bands'] = [];
        for (const [label, band] of after) {
            const previous = before.get(label);
            if (!previous) {
                unmatchedAfter.push(band);
                continue;
            }
            RubricVersionDiff.diffOneBand(changes, previous, band);
        }
        for (const [label, band] of before) {
            if (!after.has(label)) unmatchedBefore.push(band);
        }
        const claimed = new Set<string>();
        for (const previous of unmatchedBefore) {
            const byId = unmatchedAfter.find(band => band.id === previous.id && !claimed.has(band.id));
            const onlyPair = unmatchedBefore.length === 1 && unmatchedAfter.length === 1 ? unmatchedAfter[0] : undefined;
            const partner = byId ?? (onlyPair && !claimed.has(onlyPair.id) ? onlyPair : undefined);
            if (!partner) {
                changes.push({ bump: 'Minor', subject: previous.label, property: 'band removed', from: previous.label, to: null });
                continue;
            }
            claimed.add(partner.id);
            if (previous.label !== partner.label) {
                changes.push({ bump: 'Patch', subject: previous.label, property: 'band label', from: previous.label, to: partner.label });
            }
            RubricVersionDiff.diffOneBand(changes, previous, partner);
        }
        for (const band of unmatchedAfter) {
            if (claimed.has(band.id)) continue;
            changes.push({ bump: 'Minor', subject: band.label, property: 'band added', from: null, to: { minScore: band.minScore, maxScore: band.maxScore, displayTone: band.displayTone } });
        }
    }

    private static diffOneBand(changes: VersionChange[], previous: RubricVersionSnapshot['bands'][number], band: RubricVersionSnapshot['bands'][number]): void {
        if (previous.minScore !== band.minScore || previous.maxScore !== band.maxScore || previous.displayTone !== band.displayTone) {
            changes.push({ bump: 'Minor', subject: band.label, property: 'band range', from: { minScore: previous.minScore, maxScore: previous.maxScore, displayTone: previous.displayTone }, to: { minScore: band.minScore, maxScore: band.maxScore, displayTone: band.displayTone } });
        }
        if ((previous.description ?? null) !== (band.description ?? null)) {
            changes.push({ bump: 'Patch', subject: band.label, property: 'band wording', from: previous.description ?? null, to: band.description ?? null });
        }
        if (previous.sequence !== band.sequence) {
            changes.push({ bump: 'Patch', subject: band.label, property: 'Sequence', from: previous.sequence, to: band.sequence });
        }
    }

    private static diffScales(changes: VersionChange[], base: RubricVersionSnapshot, draft: RubricVersionSnapshot): void {
        const used = new Set<string>();
        for (const node of [...base.nodes, ...draft.nodes]) {
            if (!node.isAdvisory && node.scaleId) used.add(node.scaleId);
        }
        for (const id of used) {
            const previous = base.scales.find(scale => scale.id === id);
            const next = draft.scales.find(scale => scale.id === id);
            if (!previous || !next) continue;
            RubricVersionDiff.pushScalar(changes, 'Major', id, 'ScaleType', previous.scaleType, next.scaleType);
            RubricVersionDiff.pushScalar(changes, 'Major', id, 'MinValue', previous.minValue ?? null, next.minValue ?? null);
            RubricVersionDiff.pushScalar(changes, 'Major', id, 'MaxValue', previous.maxValue ?? null, next.maxValue ?? null);
            RubricVersionDiff.pushScalar(changes, 'Major', id, 'Step', previous.step ?? null, next.step ?? null);
            RubricVersionDiff.pushScalar(changes, 'Major', id, 'HigherIsBetter', previous.higherIsBetter, next.higherIsBetter);
            const beforeLevels = new Map(previous.levels.map(level => [level.id, level]));
            const afterLevels = new Map(next.levels.map(level => [level.id, level]));
            for (const [levelId, level] of afterLevels) {
                const was = beforeLevels.get(levelId);
                if (!was) {
                    changes.push({ bump: 'Major', subject: id, property: 'level added', from: null, to: level.label });
                    continue;
                }
                RubricVersionDiff.pushScalar(changes, 'Major', id, 'Value', was.value, level.value);
                RubricVersionDiff.pushScalar(changes, 'Major', id, 'NormalizedValue', was.normalizedValue, level.normalizedValue);
                RubricVersionDiff.pushScalar(changes, 'Patch', id, 'level label', was.label, level.label);
                RubricVersionDiff.pushScalar(changes, 'Patch', id, 'level description', was.description ?? null, level.description ?? null);
            }
            for (const levelId of beforeLevels.keys()) {
                if (!afterLevels.has(levelId)) changes.push({ bump: 'Major', subject: id, property: 'level removed', from: beforeLevels.get(levelId)?.label ?? null, to: null });
            }
        }
    }

    private static parentKey(version: RubricVersionSnapshot, node: RubricNodeSnapshot): string | null {
        if (!node.parentId) return null;
        return version.nodes.find(item => item.id === node.parentId)?.key ?? node.parentId;
    }

    private static pushScalar(
        changes: VersionChange[],
        bump: 'Major' | 'Minor' | 'Patch',
        subject: string,
        property: string,
        before: unknown,
        after: unknown,
    ): void {
        if (before === after) return;
        if (typeof before === 'number' && typeof after === 'number' && Object.is(before, after)) return;
        changes.push({ bump, subject, property, from: before ?? null, to: after ?? null });
    }

    private static highest(changes: VersionChange[]): 'Major' | 'Minor' | 'Patch' | null {
        let best: 'Major' | 'Minor' | 'Patch' | null = null;
        for (const change of changes) {
            if (!best || RANK[change.bump] > RANK[best]) best = change.bump;
        }
        return best;
    }

    private static applyRequest(
        computed: 'Major' | 'Minor' | 'Patch',
        requested: 'Major' | 'Minor' | 'Patch' | null,
    ): 'Major' | 'Minor' | 'Patch' {
        if (!requested || RANK[requested] <= RANK[computed]) return computed;
        return requested;
    }

    private static nextNumber(
        base: RubricVersionSnapshot,
        bump: VersionBump,
    ): { major: number; minor: number; patch: number } {
        const major = base.majorVersion ?? 0;
        const minor = base.minorVersion ?? 0;
        const patch = base.patchVersion ?? 0;
        if (bump === 'Major' || bump === 'Initial') return { major: major + 1, minor: 0, patch: 0 };
        if (bump === 'Minor') return { major, minor: minor + 1, patch: 0 };
        return { major, minor, patch: patch + 1 };
    }
}
