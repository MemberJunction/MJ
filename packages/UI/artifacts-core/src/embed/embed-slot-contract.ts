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
        FrozenSnapshot: normalizeFrozenSnapshot(raw['FrozenSnapshot']),
        InlineContentJSON: asNonEmptyString(raw['InlineContentJSON']) ?? null,
    };
}

function normalizeFrozenSnapshot(raw: unknown): ArtifactEmbedFrozenSnapshot | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const obj = raw as Record<string, unknown>;
    const rawCols = Array.isArray(obj['Columns']) ? obj['Columns'] : undefined;
    const columns: ArtifactEmbedColumn[] | undefined = rawCols
        ? rawCols
            .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object' && !Array.isArray(c)))
            .map((c) => ({
                Name: typeof c['Name'] === 'string' ? c['Name'] : '',
                DisplayName:
                    typeof c['DisplayName'] === 'string'
                        ? c['DisplayName']
                        : typeof c['Name'] === 'string'
                          ? c['Name']
                          : '',
                Type: typeof c['Type'] === 'string' ? c['Type'] : undefined,
                IsPrimaryKey: typeof c['IsPrimaryKey'] === 'boolean' ? c['IsPrimaryKey'] : undefined,
                IsNameField: typeof c['IsNameField'] === 'boolean' ? c['IsNameField'] : undefined,
                IsForeignKey: typeof c['IsForeignKey'] === 'boolean' ? c['IsForeignKey'] : undefined,
                TargetEntityName: typeof c['TargetEntityName'] === 'string' ? c['TargetEntityName'] : undefined,
            }))
            .filter((c) => c.Name.length > 0)
        : undefined;

    const rawRows = Array.isArray(obj['Rows']) ? obj['Rows'] : undefined;
    const rows: ArtifactEmbedRow[] | undefined = rawRows
        ? rawRows
            .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
            .map((r) => {
                const row: ArtifactEmbedRow = {};
                for (const [k, v] of Object.entries(r)) {
                    if (
                        v === null ||
                        v === undefined ||
                        typeof v === 'string' ||
                        typeof v === 'number' ||
                        typeof v === 'boolean' ||
                        Array.isArray(v) ||
                        typeof v === 'object'
                    ) {
                        row[k] = v as ArtifactEmbedRow[string];
                    }
                }
                return row;
            })
        : undefined;

    return {
        CapturedAt: typeof obj['CapturedAt'] === 'string' ? obj['CapturedAt'] : undefined,
        CapturedByUserName: typeof obj['CapturedByUserName'] === 'string' ? obj['CapturedByUserName'] : undefined,
        Columns: columns,
        Rows: rows,
        TotalRowCount: typeof obj['TotalRowCount'] === 'number' && Number.isFinite(obj['TotalRowCount']) ? obj['TotalRowCount'] : undefined,
        SummaryText: typeof obj['SummaryText'] === 'string' ? obj['SummaryText'] : undefined,
        ContentPreview: typeof obj['ContentPreview'] === 'string' ? obj['ContentPreview'] : undefined,
        ArtifactTypeName: typeof obj['ArtifactTypeName'] === 'string' ? obj['ArtifactTypeName'] : undefined,
        ImageDataUri: typeof obj['ImageDataUri'] === 'string' ? obj['ImageDataUri'] : undefined,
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
