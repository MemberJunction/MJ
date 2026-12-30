/**
 * Pure L0 Diagram live-card validation, display-safe result DTOs, mask policy,
 * recursive embed cycle/hop/fan-out budget guards, and viewer-scoped ephemeral cache
 * keying (§2.7.1–2.7.2).
 *
 * Zero framework, zero DOM, and zero MemberJunction runtime dependencies.
 */

import { RESTRICTED_CARD_PLACEHOLDER_LABEL, type DiagramCard } from '@memberjunction/diagram-core';
import { NormalizeUuid } from '../common/uuid.js';
import type { BlockRecord, DocumentBlockColumn } from '../docs/document-blocks.js';

/** Default maximum live embed recursion depth across nested artifacts (§2.7.1). */
export const DEFAULT_MAX_LIVE_EMBED_HOPS = 3; // Configurable initial hop ceiling per §2.7.1.
/** Default maximum visible live descendants per render pass (§2.7.1). */
export const DEFAULT_MAX_LIVE_EMBED_DESCENDANTS = 32; // Configurable initial visible fan-out budget per §2.7.1.
/** Maximum allowed parameter entries on a persisted SavedQuery card (§2.7.1). */
export const MAX_DIAGRAM_CARD_PARAMETERS = 32; // Bounds persisted card parameter dictionaries.
/** Maximum string length for any single SavedQuery card parameter literal. */
export const MAX_DIAGRAM_CARD_PARAMETER_LENGTH = 512; // Prevents raw SQL or huge payloads inside card parameter literals.
/** Maximum number of summary rows carried in a display-safe live card DTO. */
export const MAX_DIAGRAM_CARD_SUMMARY_ROWS = 25; // Keeps live card preview tiles compact and bounded.

const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor']);
const DISALLOWED_CARD_LITERAL_RE = /(?:\b(?:javascript|vbscript|data):|<script\b|;\s*(?:drop|delete|insert|update|exec|union)\b)/i;

/** Why a card is rendered as a masked placeholder instead of live values. */
export type DiagramCardMaskReason =
    | 'frozen'
    | 'access-denied'
    | 'unprovenanced-query'
    | 'cycle-detected'
    | 'hop-budget-exceeded'
    | 'fanout-budget-exceeded'
    | 'offscreen-deferred'
    | 'invalid-card'
    | 'unavailable';

/** Display-safe preview payload for a linked Docs/Sheets/Slides/Diagram/Workflow artifact card. */
export interface DiagramCardArtifactPreview {
    ArtifactID: string;
    ArtifactType: string;
    Title: string;
    VersionID?: string | null;
    SafeSvg?: string;
    SummaryText?: string;
    CanNavigate: boolean;
}

/** Display-safe live card evaluation result handed to `<mj-diagram-studio>` host card slots (§2.7.1, §5.1). */
export interface DiagramCardDisplayResult {
    OwnerID: string;
    CardKind: DiagramCard['Kind'];
    Display: 'kpi' | 'summary' | 'table' | 'link' | 'preview' | 'live-record';
    Status: 'ok' | 'masked' | 'denied' | 'loading' | 'error';
    Title: string;
    PlaceholderText?: typeof RESTRICTED_CARD_PLACEHOLDER_LABEL;
    MaskReason?: DiagramCardMaskReason;
    MetricLabel?: string;
    MetricValue?: string;
    Columns?: readonly DocumentBlockColumn[];
    Rows?: readonly BlockRecord[];
    TotalRowCount?: number;
    ArtifactPreview?: DiagramCardArtifactPreview;
    ErrorMessage?: string;
}

/** Validation outcome for a persisted {@link DiagramCard} reference. */
export interface DiagramCardValidationResult {
    Valid: boolean;
    ErrorMessage?: string;
}

/** Immutable traversal state tracking cycle detection and fan-out budgets during live embedding (§2.7.1). */
export interface DiagramEmbedTraversalState {
    /** Canonical `providerId::normalizedArtifactId` keys on the active ancestor chain. */
    AncestorKeys: readonly string[];
    /** Current recursion depth (0 at root host). */
    HopDepth: number;
    /** Total visible live descendants admitted so far in this render pass. */
    VisibleDescendants: number;
}

/** Configurable initial traversal budget ceilings (§2.7.1). */
export interface DiagramEmbedTraversalBudget {
    MaxHops?: number;
    MaxVisibleDescendants?: number;
}

/** Decision returned by {@link AdmitDiagramLiveEmbedTraversal}. */
export interface DiagramEmbedTraversalDecision {
    Allowed: boolean;
    MaskReason?: Extract<DiagramCardMaskReason, 'cycle-detected' | 'hop-budget-exceeded' | 'fanout-budget-exceeded'>;
    NextState?: DiagramEmbedTraversalState;
}

/** Inputs required to derive a viewer- and authorization-scoped ephemeral card cache key (§2.7.1). */
export interface DiagramCardCacheKeyInput {
    ProviderID: string | null | undefined;
    UserID: string | null | undefined;
    PermissionEpoch: string | number | null | undefined;
    SourceArtifactID: string | null | undefined;
    SourceVersionID: string | null | undefined;
    ProjectionKey: string | null | undefined;
}

function isNonEmptySafeString(value: unknown, maxLen = MAX_DIAGRAM_CARD_PARAMETER_LENGTH): value is string {
    return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen && !DISALLOWED_CARD_LITERAL_RE.test(value);
}

/**
 * Validates that a persisted {@link DiagramCard} contains only approved references and
 * non-sensitive scalar parameter literals — never raw SQL, scripts, URLs, or cached results (§2.7.1).
 */
export function ValidateDiagramCardSpec(card: DiagramCard | null | undefined): DiagramCardValidationResult {
    if (!card || typeof card !== 'object') {
        return { Valid: false, ErrorMessage: 'Card specification is missing.' };
    }
    if (card.Kind === 'EntityView') {
        if (!isNonEmptySafeString(card.ViewID, 128)) {
            return { Valid: false, ErrorMessage: 'EntityView card requires a valid ViewID.' };
        }
        if (!isNonEmptySafeString(card.EntityName, 200)) {
            return { Valid: false, ErrorMessage: 'EntityView card requires a valid EntityName.' };
        }
        if (card.ValueField !== undefined && !isNonEmptySafeString(card.ValueField, 128)) {
            return { Valid: false, ErrorMessage: 'EntityView card ValueField must be a safe field name.' };
        }
        if (card.Display !== 'kpi' && card.Display !== 'summary' && card.Display !== 'table') {
            return { Valid: false, ErrorMessage: 'EntityView card Display must be kpi, summary, or table.' };
        }
        return { Valid: true };
    }
    if (card.Kind === 'SavedQuery') {
        if (!isNonEmptySafeString(card.QueryID, 128)) {
            return { Valid: false, ErrorMessage: 'SavedQuery card requires a valid QueryID.' };
        }
        if (card.ValueField !== undefined && !isNonEmptySafeString(card.ValueField, 128)) {
            return { Valid: false, ErrorMessage: 'SavedQuery card ValueField must be a safe field name.' };
        }
        if (card.Display !== 'kpi' && card.Display !== 'summary' && card.Display !== 'table') {
            return { Valid: false, ErrorMessage: 'SavedQuery card Display must be kpi, summary, or table.' };
        }
        if (card.Parameters !== undefined) {
            if (!card.Parameters || typeof card.Parameters !== 'object' || Array.isArray(card.Parameters)) {
                return { Valid: false, ErrorMessage: 'SavedQuery card Parameters must be a flat scalar dictionary.' };
            }
            const entries = Object.entries(card.Parameters);
            if (entries.length > MAX_DIAGRAM_CARD_PARAMETERS) {
                return { Valid: false, ErrorMessage: `SavedQuery card exceeds maximum of ${MAX_DIAGRAM_CARD_PARAMETERS} parameters.` };
            }
            for (const [k, v] of entries) {
                if (!k.trim() || UNSAFE_OBJECT_KEYS.has(k)) {
                    return { Valid: false, ErrorMessage: `SavedQuery card contains unsafe parameter key '${k}'.` };
                }
                if (typeof v === 'string') {
                    if (v.length > MAX_DIAGRAM_CARD_PARAMETER_LENGTH || DISALLOWED_CARD_LITERAL_RE.test(v)) {
                        return { Valid: false, ErrorMessage: `SavedQuery card parameter '${k}' contains a disallowed value.` };
                    }
                } else if (typeof v === 'number') {
                    if (!Number.isFinite(v)) {
                        return { Valid: false, ErrorMessage: `SavedQuery card parameter '${k}' must be a finite number.` };
                    }
                } else if (typeof v !== 'boolean') {
                    return { Valid: false, ErrorMessage: `SavedQuery card parameter '${k}' must be a string, number, or boolean literal.` };
                }
            }
        }
        return { Valid: true };
    }
    if (card.Kind === 'Artifact') {
        if (!isNonEmptySafeString(card.ArtifactID, 128)) {
            return { Valid: false, ErrorMessage: 'Artifact card requires a valid ArtifactID.' };
        }
        if (card.VersionID !== undefined && !isNonEmptySafeString(card.VersionID, 128)) {
            return { Valid: false, ErrorMessage: 'Artifact card VersionID must be a safe identifier.' };
        }
        if (card.Display !== 'link' && card.Display !== 'preview') {
            return { Valid: false, ErrorMessage: 'Artifact card Display must be link or preview.' };
        }
        return { Valid: true };
    }
    return { Valid: false, ErrorMessage: 'Unsupported DiagramCard Kind.' };
}

/**
 * Builds a masked {@link DiagramCardDisplayResult} using the constant `'Restricted card'`
 * placeholder — never leaking card values, entity/query identifiers, or error details derived
 * from sensitive data (§2.7.1–2.7.2).
 */
export function BuildMaskedDiagramCardResult(
    ownerId: string,
    card: { Kind: DiagramCard['Kind']; Display?: DiagramCardDisplayResult['Display'] },
    reason: DiagramCardMaskReason,
): DiagramCardDisplayResult {
    return {
        OwnerID: ownerId,
        CardKind: card.Kind,
        Display: card.Display ?? 'live-record',
        Status: reason === 'access-denied' ? 'denied' : 'masked',
        Title: RESTRICTED_CARD_PLACEHOLDER_LABEL,
        PlaceholderText: RESTRICTED_CARD_PLACEHOLDER_LABEL,
        MaskReason: reason,
    };
}

/**
 * Formats an already viewer-FLS-projected tabular/KPI result into a bounded, display-safe
 * {@link DiagramCardDisplayResult}. Fails closed to a masked placeholder whenever a saved query
 * lacks verifiable entity/column provenance or the requested `ValueField` is absent/denied (§2.7.1).
 */
export function BuildDisplaySafeCardResult(params: {
    OwnerID: string;
    Card: Extract<DiagramCard, { Kind: 'EntityView' | 'SavedQuery' }>;
    Title: string;
    Columns: readonly DocumentBlockColumn[];
    Rows: readonly BlockRecord[];
    TotalRowCount: number;
    ProvenanceVerified: boolean;
}): DiagramCardDisplayResult {
    if (params.Card.Kind === 'SavedQuery' && !params.ProvenanceVerified) {
        return BuildMaskedDiagramCardResult(params.OwnerID, params.Card, 'unprovenanced-query');
    }

    const visibleColumnNames = new Set(params.Columns.map((c) => c.Name.trim().toLowerCase()));
    const requestedValueField = params.Card.ValueField?.trim();
    if (requestedValueField && !visibleColumnNames.has(requestedValueField.toLowerCase())) {
        return BuildMaskedDiagramCardResult(params.OwnerID, params.Card, 'access-denied');
    }

    const boundedRows = params.Rows.slice(0, MAX_DIAGRAM_CARD_SUMMARY_ROWS).map((row) => {
        const clean: BlockRecord = {};
        for (const col of params.Columns) {
            if (Object.prototype.hasOwnProperty.call(row, col.Name)) {
                clean[col.Name] = row[col.Name];
            }
        }
        return clean;
    });

    if (params.Card.Display === 'kpi') {
        const firstRow = boundedRows[0];
        const targetCol = requestedValueField
            ? params.Columns.find((c) => c.Name.trim().toLowerCase() === requestedValueField.toLowerCase())
            : params.Columns[0];
        const rawVal = firstRow && targetCol ? firstRow[targetCol.Name] : undefined;
        const formatted = rawVal === null || rawVal === undefined ? '—' : String(rawVal);
        return {
            OwnerID: params.OwnerID,
            CardKind: params.Card.Kind,
            Display: 'kpi',
            Status: 'ok',
            Title: params.Title.trim() || params.Card.Kind,
            MetricLabel: targetCol?.DisplayName || targetCol?.Name || 'Value',
            MetricValue: formatted,
            TotalRowCount: params.TotalRowCount,
        };
    }

    return {
        OwnerID: params.OwnerID,
        CardKind: params.Card.Kind,
        Display: params.Card.Display,
        Status: 'ok',
        Title: params.Title.trim() || params.Card.Kind,
        Columns: [...params.Columns],
        Rows: boundedRows,
        TotalRowCount: params.TotalRowCount,
    };
}

/** Creates an initial root traversal state for a host artifact render pass. */
export function CreateDiagramEmbedTraversalState(
    hostProviderId: string,
    hostArtifactId: string,
): DiagramEmbedTraversalState {
    const rootKey = buildTraversalKey(hostProviderId, hostArtifactId);
    return {
        AncestorKeys: rootKey ? [rootKey] : [],
        HopDepth: 0,
        VisibleDescendants: 0,
    };
}

function buildTraversalKey(providerId: string, artifactId: string): string {
    const p = (providerId ?? '').trim().toLowerCase();
    const a = NormalizeUuid(artifactId);
    if (!a) return '';
    return `${p || 'default'}::${a}`;
}

/**
 * Checks whether a live nested embed may proceed under cycle detection (keyed by provider and
 * normalized artifact ID) and configurable hop / visible-descendant budgets (§2.7.1).
 */
export function AdmitDiagramLiveEmbedTraversal(
    state: DiagramEmbedTraversalState,
    nextProviderId: string,
    nextArtifactId: string,
    budget?: DiagramEmbedTraversalBudget,
): DiagramEmbedTraversalDecision {
    const maxHops = budget?.MaxHops !== undefined && budget.MaxHops >= 0 ? budget.MaxHops : DEFAULT_MAX_LIVE_EMBED_HOPS;
    const maxDescendants =
        budget?.MaxVisibleDescendants !== undefined && budget.MaxVisibleDescendants >= 0
            ? budget.MaxVisibleDescendants
            : DEFAULT_MAX_LIVE_EMBED_DESCENDANTS;

    const nextKey = buildTraversalKey(nextProviderId, nextArtifactId);
    if (!nextKey || state.AncestorKeys.includes(nextKey)) {
        return { Allowed: false, MaskReason: 'cycle-detected' };
    }
    const nextHop = state.HopDepth + 1;
    if (nextHop > maxHops) {
        return { Allowed: false, MaskReason: 'hop-budget-exceeded' };
    }
    const nextDescendants = state.VisibleDescendants + 1;
    if (nextDescendants > maxDescendants) {
        return { Allowed: false, MaskReason: 'fanout-budget-exceeded' };
    }
    return {
        Allowed: true,
        NextState: {
            AncestorKeys: [...state.AncestorKeys, nextKey],
            HopDepth: nextHop,
            VisibleDescendants: nextDescendants,
        },
    };
}

/**
 * Builds an ephemeral viewer-scoped cache key for live card resolution (§2.7.1).
 * Returns `null` (do not cache) whenever provider, user, source artifact, version, or projection
 * identity is missing — enforcing the FLS user-keyed cache invariant.
 */
export function BuildDiagramCardCacheKey(input: DiagramCardCacheKeyInput): string | null {
    const providerId = (input.ProviderID ?? '').trim();
    const userId = NormalizeUuid(input.UserID);
    const artifactId = NormalizeUuid(input.SourceArtifactID);
    const versionId = NormalizeUuid(input.SourceVersionID);
    const projectionKey = (input.ProjectionKey ?? '').trim();
    const epoch = input.PermissionEpoch === null || input.PermissionEpoch === undefined
        ? ''
        : String(input.PermissionEpoch).trim();

    if (!providerId || !userId || !artifactId || !versionId || !projectionKey || !epoch) {
        return null;
    }
    return `card:${providerId}|u:${userId}|e:${epoch}|a:${artifactId}|v:${versionId}|p:${projectionKey}`;
}
