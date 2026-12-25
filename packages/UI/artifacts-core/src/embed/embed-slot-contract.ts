/**
 * Pure L0 live-embed host slot contract shared across MJ Docs, MJ Sheets, and MJ Slides.
 *
 * Allows any framework host (Vanilla DOM, React, Angular, Svelte, Mobile WebView) to hydrate
 * live MJ Entity Views, Saved Queries, Dashboards, Interactive Components, or nested OLE
 * Artifacts/Whiteboards into L1-managed slot containers while guaranteeing deterministic fallback
 * rendering for frozen point-in-time snapshots when offline or unmounted.
 */

export type ArtifactEmbedKind =
    | 'EntityView'
    | 'SavedQuery'
    | 'DashboardPart'
    | 'InteractiveComponent'
    | 'Artifact';

export type ArtifactEmbedMode = 'Live' | 'Frozen';
export type ArtifactEmbedDisplayMode = 'live' | 'card' | 'snapshot';

export type ArtifactEmbedScalar = string | number | boolean | null | undefined;
export type ArtifactEmbedRow = Record<string, ArtifactEmbedScalar | Record<string, unknown> | unknown[]>;

export interface ArtifactEmbedColumn {
    Name: string;
    DisplayName: string;
    Type?: string;
    IsPrimaryKey?: boolean;
    IsNameField?: boolean;
    IsForeignKey?: boolean;
    TargetEntityName?: string;
}

export interface ArtifactEmbedFrozenSnapshot {
    CapturedAt?: string;
    CapturedByUserName?: string;
    Columns?: ArtifactEmbedColumn[];
    Rows?: ArtifactEmbedRow[];
    TotalRowCount?: number;
    SummaryText?: string;
    ContentPreview?: string;
    ArtifactTypeName?: string;
    ImageDataUri?: string;
}

/**
 * Pure L0 descriptor of an embedded MJ Block (`:::mj-block`, Slide `mj-block` region, or
 * Sheet `LiveTable`/`EmbeddedArtifact`). Structurally compatible with `DocumentBlockSpec`.
 */
export interface ArtifactEmbedSlotRequest {
    BlockID: string;
    Kind: ArtifactEmbedKind;
    Title?: string;
    Mode?: ArtifactEmbedMode;
    DisplayMode?: ArtifactEmbedDisplayMode;
    EntityName?: string;
    ViewID?: string;
    ViewName?: string;
    QueryID?: string;
    QueryName?: string;
    DashboardID?: string;
    DashboardName?: string;
    ComponentID?: string;
    ComponentName?: string;
    ArtifactID?: string;
    ArtifactVersionID?: string | null;
    ArtifactTypeName?: string;
    ViewTypeOverride?: string | null;
    ExtraFilter?: string;
    MaxRows?: number;
    Parameters?: Record<string, unknown>;
    FrozenSnapshot?: ArtifactEmbedFrozenSnapshot | null;
    InlineContentJSON?: string | null;
}

/** Optional cleanup callback returned by a host embed slot renderer. */
export type ArtifactEmbedCleanupFn = () => void;

/**
 * Normalizes a raw parsed JSON object (e.g. from a `:::mj-block` directive or Slide `BlockSpec`)
 * into a strongly-typed {@link ArtifactEmbedSlotRequest}.
 */
export function NormalizeArtifactEmbedSlotRequest(
    raw: Record<string, unknown>,
    fallbackBlockId: string,
): ArtifactEmbedSlotRequest {
    const kind = normalizeEmbedKind(raw['Kind']);
    const mode = raw['Mode'] === 'Frozen' ? 'Frozen' : 'Live';
    const displayMode =
        raw['DisplayMode'] === 'card' || raw['DisplayMode'] === 'snapshot'
            ? raw['DisplayMode']
            : mode === 'Frozen'
              ? 'snapshot'
              : 'live';

    return {
        BlockID: asNonEmptyString(raw['BlockID']) ?? fallbackBlockId,
        Kind: kind,
        Title: asNonEmptyString(raw['Title']),
        Mode: mode,
        DisplayMode: displayMode,
        EntityName: asNonEmptyString(raw['EntityName']),
        ViewID: asNonEmptyString(raw['ViewID']),
        ViewName: asNonEmptyString(raw['ViewName']),
        QueryID: asNonEmptyString(raw['QueryID']),
        QueryName: asNonEmptyString(raw['QueryName']),
        DashboardID: asNonEmptyString(raw['DashboardID']),
        DashboardName: asNonEmptyString(raw['DashboardName']),
        ComponentID: asNonEmptyString(raw['ComponentID']),
        ComponentName: asNonEmptyString(raw['ComponentName']),
        ArtifactID: asNonEmptyString(raw['ArtifactID']),
        ArtifactVersionID: asNonEmptyString(raw['ArtifactVersionID']) ?? null,
        ArtifactTypeName: asNonEmptyString(raw['ArtifactTypeName']),
        ViewTypeOverride: asNonEmptyString(raw['ViewTypeOverride']) ?? null,
        ExtraFilter: asNonEmptyString(raw['ExtraFilter']),
        MaxRows: typeof raw['MaxRows'] === 'number' && Number.isFinite(raw['MaxRows']) ? raw['MaxRows'] : undefined,
        Parameters:
            raw['Parameters'] && typeof raw['Parameters'] === 'object' && !Array.isArray(raw['Parameters'])
                ? (raw['Parameters'] as Record<string, unknown>)
                : undefined,
        FrozenSnapshot:
            raw['FrozenSnapshot'] && typeof raw['FrozenSnapshot'] === 'object' && !Array.isArray(raw['FrozenSnapshot'])
                ? (raw['FrozenSnapshot'] as ArtifactEmbedFrozenSnapshot)
                : null,
        InlineContentJSON: asNonEmptyString(raw['InlineContentJSON']) ?? null,
    };
}

function normalizeEmbedKind(raw: unknown): ArtifactEmbedKind {
    switch (raw) {
        case 'EntityView':
        case 'SavedQuery':
        case 'DashboardPart':
        case 'InteractiveComponent':
        case 'Artifact':
            return raw;
        default:
            return 'EntityView';
    }
}

function asNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}
