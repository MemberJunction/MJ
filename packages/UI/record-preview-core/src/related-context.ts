/**
 * @fileoverview Pure L0 headless models, section grouping, epistemic tier metadata, and immutable
 * optimistic state transitions for MemberJunction's reusable Related Context Panel.
 *
 * Strictly zero DOM, Angular, React, or MJ runtime dependencies — usable across Unified Inbox,
 * Notetaker, Docs/Artifacts, Record Forms, and custom web apps.
 *
 * @module @memberjunction/record-preview-core
 */

/** UI presentation section buckets aligned with Stage 2 Decision Model classifications. */
export type RelatedContextPanelSectionKey =
    | 'SimilarIssues'
    | 'RelatedDocsAndStorage'
    | 'PoliciesAndCanon'
    | 'PersonalMemory';

/** Non-noise semantic relation types displayed on cards. */
export type RelatedContextPanelRelationType =
    | 'SimilarIssue'
    | 'ReferencedDocument'
    | 'SameCustomer'
    | 'GoverningPolicy'
    | 'PriorCommitment'
    | 'ConfirmedRelated'
    | 'CandidateRelated'
    | 'ExternalDocument';

/** Selectable relation edge types accepted by `Graph.ConfirmRelatedContext`. */
export type RelatedContextSelectableRelationType = Exclude<
    RelatedContextPanelRelationType,
    'ExternalDocument' | 'CandidateRelated'
>;

/** Concrete federation target category across 3-Target Outbound Federation. */
export type RelatedContextPanelTargetKind =
    | 'CanonConcept'
    | 'SharedGraphConcept'
    | 'EntityRecord'
    | 'Artifact'
    | 'TrackedFile'
    | 'ExternalStorageFile'
    | 'PersonalMemory'
    | 'OwnPrivateItem';

/** Epistemic provenance tier shown on every Related Context card (icon + text, never color-only). */
export type RelatedContextPanelEpistemicTier =
    | 'GovernedCanon'
    | 'SharedRecord'
    | 'OwnItem'
    | 'PersonalMemory';

/** Framework-agnostic view model for a single ranked Related Context item. */
export interface RelatedContextPanelItem {
    readonly Key: string;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly EntityID?: string;
    readonly Title: string;
    readonly Snippet: string;
    readonly TargetKind: RelatedContextPanelTargetKind;
    readonly RelationType: RelatedContextPanelRelationType;
    readonly Section: RelatedContextPanelSectionKey;
    readonly EpistemicTier: RelatedContextPanelEpistemicTier;
    readonly Confidence: number;
    readonly Rationale: string;
    readonly IsConfirmed: boolean;
    readonly IsPrivate: boolean;
    readonly SourceLanes: ReadonlyArray<string>;
    readonly EntityIcon?: string | null;
    readonly EntityDisplayName?: string;
    readonly GraphID?: string | null;
    readonly GraphName?: string | null;
    readonly StorageAccountID?: string | null;
    readonly StorageObjectID?: string | null;
    readonly StoragePath?: string | null;
    readonly StorageContentType?: string | null;
    readonly EdgeID?: string | null;
    readonly EdgeTypeName?: string | null;
    readonly Weight?: number | null;
    readonly ContributorKey?: string | null;
}

/** Payload sent to hosts when a user confirms a Related Context item with a selected relation edge type. */
export interface RelatedContextConfirmRequest {
    readonly Item: RelatedContextPanelItem;
    readonly EdgeTypeName: RelatedContextSelectableRelationType;
}

/** Result returned by host persistence when confirming a Related Context link. */
export interface RelatedContextConfirmResult {
    readonly Success: boolean;
    readonly EdgeID?: string | null;
    readonly EdgeTypeName?: RelatedContextPanelRelationType | string | null;
    readonly Weight?: number | null;
    readonly ErrorMessage?: string;
}

/** Payload sent to hosts when a user dismisses a Related Context item. */
export interface RelatedContextDismissRequest {
    readonly Item: RelatedContextPanelItem;
    readonly Reason?: string;
}

/** Result returned by host persistence when dismissing a Related Context suggestion. */
export interface RelatedContextDismissResult {
    readonly Success: boolean;
    readonly ErrorMessage?: string;
}

/** Cancelable event args fired before a Confirm action executes. */
export interface BeforeRelatedContextConfirmEventArgs {
    readonly Item: RelatedContextPanelItem;
    readonly EdgeTypeName: RelatedContextSelectableRelationType;
    Cancel: boolean;
}

/** Cancelable event args fired before a Dismiss action executes. */
export interface BeforeRelatedContextDismissEventArgs {
    readonly Item: RelatedContextPanelItem;
    Cancel: boolean;
}

/** Display metadata for a Related Context section bucket. */
export interface RelatedContextSectionMeta {
    readonly Key: RelatedContextPanelSectionKey;
    readonly Title: string;
    readonly Icon: string;
    readonly EmptyHint: string;
}

/** Grouped items for one non-empty Related Context section. */
export interface RelatedContextSectionGroup {
    readonly Meta: RelatedContextSectionMeta;
    readonly Items: ReadonlyArray<RelatedContextPanelItem>;
}

/** Display metadata for a selectable relation edge type in the Confirm picker. */
export interface RelatedContextRelationOption {
    readonly Value: RelatedContextSelectableRelationType;
    readonly Label: string;
    readonly ShortLabel: string;
    readonly Icon: string;
}

/** Display metadata for an epistemic provenance badge. */
export interface RelatedContextEpistemicBadgeMeta {
    readonly Tier: RelatedContextPanelEpistemicTier;
    readonly Label: string;
    readonly Icon: string;
    readonly ToneClass: 'canon' | 'shared' | 'own' | 'memory';
}

/** Canonical display order of the four Related Context panel sections. */
export const RELATED_CONTEXT_SECTION_ORDER: ReadonlyArray<RelatedContextPanelSectionKey> = Object.freeze([
    'SimilarIssues',
    'RelatedDocsAndStorage',
    'PoliciesAndCanon',
    'PersonalMemory',
]);

/** Section titles, icons, and empty hints indexed by {@link RelatedContextPanelSectionKey}. */
export const RELATED_CONTEXT_SECTION_META: Readonly<Record<RelatedContextPanelSectionKey, RelatedContextSectionMeta>> =
    Object.freeze({
        SimilarIssues: {
            Key: 'SimilarIssues',
            Title: 'Similar Issues',
            Icon: 'fa-solid fa-layer-group',
            EmptyHint: 'No similar cases, threads, or customer records found.',
        },
        RelatedDocsAndStorage: {
            Key: 'RelatedDocsAndStorage',
            Title: 'Related Docs & Storage',
            Icon: 'fa-solid fa-file-lines',
            EmptyHint: 'No referenced artifacts, files, or cloud documents found.',
        },
        PoliciesAndCanon: {
            Key: 'PoliciesAndCanon',
            Title: 'Policies & Canon',
            Icon: 'fa-solid fa-scale-balanced',
            EmptyHint: 'No governing policies or Canon guidance matched.',
        },
        PersonalMemory: {
            Key: 'PersonalMemory',
            Title: 'Personal Memory',
            Icon: 'fa-solid fa-bookmark',
            EmptyHint: 'No prior commitments or personal graph notes matched.',
        },
    });

/** Selectable relation edge types offered in the 1-click Confirm relation picker. */
export const RELATED_CONTEXT_RELATION_OPTIONS: ReadonlyArray<RelatedContextRelationOption> = Object.freeze([
    { Value: 'SimilarIssue', Label: 'Similar Issue', ShortLabel: 'Similar Issue', Icon: 'fa-solid fa-clone' },
    { Value: 'ReferencedDocument', Label: 'Referenced Doc', ShortLabel: 'Doc', Icon: 'fa-solid fa-file-lines' },
    { Value: 'GoverningPolicy', Label: 'Governing Policy', ShortLabel: 'Policy', Icon: 'fa-solid fa-scale-balanced' },
    { Value: 'PriorCommitment', Label: 'Prior Commitment', ShortLabel: 'Commitment', Icon: 'fa-solid fa-handshake' },
    { Value: 'SameCustomer', Label: 'Same Customer', ShortLabel: 'Customer', Icon: 'fa-solid fa-building' },
    { Value: 'ConfirmedRelated', Label: 'Related', ShortLabel: 'Related', Icon: 'fa-solid fa-link' },
]);

const DEFAULT_CONFIRMED_WEIGHT = 1.0; // Canonical locked weight for person-confirmed federation edges
const PERCENT_MULTIPLIER = 100; // Converts normalized [0, 1] confidence to integer percentage

/** Returns the human-readable display metadata for a relation edge type. */
export function GetRelatedContextRelationMeta(
    relationType: RelatedContextPanelRelationType | string | null | undefined,
): { Value: RelatedContextPanelRelationType; Label: string; ShortLabel: string; Icon: string } {
    const clean = (relationType ?? '').trim().toLowerCase();
    const match = RELATED_CONTEXT_RELATION_OPTIONS.find((opt) => opt.Value.toLowerCase() === clean);
    if (match) {
        return match;
    }
    if (clean === 'externaldocument') {
        return { Value: 'ExternalDocument', Label: 'External Doc', ShortLabel: 'External Doc', Icon: 'fa-solid fa-cloud' };
    }
    if (clean === 'candidaterelated') {
        return { Value: 'CandidateRelated', Label: 'Candidate Related', ShortLabel: 'Candidate', Icon: 'fa-solid fa-link' };
    }
    return RELATED_CONTEXT_RELATION_OPTIONS[RELATED_CONTEXT_RELATION_OPTIONS.length - 1]!;
}

/** Returns accessible badge metadata (icon + label + semantic tone class) for an epistemic tier. */
export function GetRelatedContextEpistemicBadge(
    tier: RelatedContextPanelEpistemicTier,
): RelatedContextEpistemicBadgeMeta {
    switch (tier) {
        case 'GovernedCanon':
            return { Tier: tier, Label: 'Governed Canon', Icon: 'fa-solid fa-shield-halved', ToneClass: 'canon' };
        case 'PersonalMemory':
            return { Tier: tier, Label: 'Memory', Icon: 'fa-solid fa-bookmark', ToneClass: 'memory' };
        case 'OwnItem':
            return { Tier: tier, Label: 'Own', Icon: 'fa-solid fa-lock', ToneClass: 'own' };
        default:
            return { Tier: 'SharedRecord', Label: 'Shared', Icon: 'fa-solid fa-users', ToneClass: 'shared' };
    }
}

/** Resolves the UI presentation section for a `(relationType, targetKind)` pair. */
export function ResolveRelatedContextSection(
    relationType: RelatedContextPanelRelationType,
    targetKind: RelatedContextPanelTargetKind,
): RelatedContextPanelSectionKey {
    if (targetKind === 'PersonalMemory') {
        return 'PersonalMemory';
    }
    if (relationType === 'GoverningPolicy' || targetKind === 'CanonConcept') {
        return 'PoliciesAndCanon';
    }
    if (
        relationType === 'ReferencedDocument' ||
        relationType === 'ExternalDocument' ||
        targetKind === 'Artifact' ||
        targetKind === 'TrackedFile' ||
        targetKind === 'ExternalStorageFile'
    ) {
        return 'RelatedDocsAndStorage';
    }
    if (relationType === 'PriorCommitment') {
        return 'PersonalMemory';
    }
    return 'SimilarIssues';
}

/**
 * Groups `items` into canonical ordered sections, omitting empty sections and dismissed keys,
 * and sorting confirmed edges ahead of unconfirmed suggestions (then descending confidence).
 */
export function GroupRelatedContextItems(
    items: ReadonlyArray<RelatedContextPanelItem>,
    dismissedKeys?: ReadonlySet<string>,
): RelatedContextSectionGroup[] {
    const buckets = new Map<RelatedContextPanelSectionKey, RelatedContextPanelItem[]>();
    for (const key of RELATED_CONTEXT_SECTION_ORDER) {
        buckets.set(key, []);
    }

    for (const item of items) {
        if (dismissedKeys?.has(item.Key)) {
            continue;
        }
        const sectionKey = buckets.has(item.Section)
            ? item.Section
            : ResolveRelatedContextSection(item.RelationType, item.TargetKind);
        buckets.get(sectionKey)!.push(item);
    }

    const groups: RelatedContextSectionGroup[] = [];
    for (const sectionKey of RELATED_CONTEXT_SECTION_ORDER) {
        const list = buckets.get(sectionKey)!;
        if (list.length === 0) {
            continue;
        }
        list.sort((a, b) => {
            const aConf = a.IsConfirmed ? 1 : 0;
            const bConf = b.IsConfirmed ? 1 : 0;
            return bConf - aConf || b.Confidence - a.Confidence;
        });
        groups.push({
            Meta: RELATED_CONTEXT_SECTION_META[sectionKey],
            Items: list,
        });
    }
    return groups;
}

/**
 * Pure immutable transition applying a confirmed relation edge type and weight (`1.0` default)
 * onto the matching item so the UI updates edge type, weight, and section live.
 */
export function ApplyRelatedContextConfirm(
    items: ReadonlyArray<RelatedContextPanelItem>,
    itemKey: string,
    edgeTypeName: RelatedContextPanelRelationType,
    weight: number = DEFAULT_CONFIRMED_WEIGHT,
    edgeId?: string | null,
): RelatedContextPanelItem[] {
    const clampedWeight = Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : DEFAULT_CONFIRMED_WEIGHT;
    return items.map((item) => {
        if (item.Key !== itemKey) {
            return item;
        }
        const nextSection = ResolveRelatedContextSection(edgeTypeName, item.TargetKind);
        return {
            ...item,
            RelationType: edgeTypeName,
            EdgeTypeName: edgeTypeName,
            Section: nextSection,
            IsConfirmed: true,
            Weight: clampedWeight,
            Confidence: clampedWeight,
            EdgeID: edgeId ?? item.EdgeID ?? null,
        };
    });
}

/** Pure immutable transition removing a dismissed item from the visible list. */
export function ApplyRelatedContextDismiss(
    items: ReadonlyArray<RelatedContextPanelItem>,
    itemKey: string,
): RelatedContextPanelItem[] {
    return items.filter((item) => item.Key !== itemKey);
}

/** Formats a `[0, 1]` confidence score as a compact percentage string (e.g. `"94%"`). */
export function FormatRelatedContextConfidence(confidence: number): string {
    const clamped = Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0;
    return `${Math.round(clamped * PERCENT_MULTIPLIER)}%`;
}

/** Formats an edge weight cleanly (e.g. `"w=1.0"`). */
export function FormatRelatedContextWeight(weight: number | null | undefined): string {
    const val = typeof weight === 'number' && Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : DEFAULT_CONFIRMED_WEIGHT;
    return `w=${val.toFixed(1)}`;
}

/** Resolves a sensible fallback Font Awesome icon class for a Related Context item. */
export function ResolveRelatedContextItemIcon(item: RelatedContextPanelItem): string {
    if (item.EntityIcon?.trim()) {
        return item.EntityIcon.trim();
    }
    switch (item.TargetKind) {
        case 'CanonConcept':
            return 'fa-solid fa-scale-balanced';
        case 'SharedGraphConcept':
            return 'fa-solid fa-diagram-project';
        case 'Artifact':
            return 'fa-solid fa-file-lines';
        case 'TrackedFile':
            return 'fa-solid fa-file';
        case 'ExternalStorageFile':
            return 'fa-solid fa-cloud-arrow-down';
        case 'PersonalMemory':
            return 'fa-solid fa-bookmark';
        case 'OwnPrivateItem':
            return 'fa-solid fa-envelope';
        default:
            return 'fa-solid fa-cube';
    }
}
