import {
    EntityInfo,
    IMetadataProvider,
    IRunQueryProvider,
    LogError,
    Metadata,
    ProjectEntityValueRowsForUser,
    RunQuery,
    RunQueryParams,
    RunView,
    RunViewParams,
    StripServerOnlyRunQueryParams,
    UserInfo
} from '@memberjunction/core';
import {
    BaseSingleton,
    EscapeSQLString,
    IndexByUUID,
    IsValidUUID,
    MJGlobal,
    NormalizeUUID,
    RegisterClass,
    ScanSQLForScreening,
    SQL_SCREENING_DIALECTS,
    SQLScreeningSpan,
    UUIDsEqual
} from '@memberjunction/global';
import { ArtifactPermissionEngine } from './ArtifactPermissionDelegate';
import { QueryEngine } from '../engines/QueryEngine';
import type { MJQueryEntityExtended } from './MJQueryEntityExtended';

/**
 * Strongly-typed scalar/object value stored inside live block rows, parameters, and specs.
 */
export type BlockDataValue = string | number | boolean | Date | object | null | undefined;

/**
 * Strongly-typed row/parameter record used across {@link DocumentLiveBlockEngine}.
 */
export type BlockRecord = Record<string, BlockDataValue>;

/**
 * Target domain for an anchored artifact comment or suggestion (`NW-3`).
 */
export type ArtifactCommentAnchorDomain = 'doc' | 'sheet' | 'slide' | 'whiteboard';

/**
 * Typed anchor payload shared across Markdown docs, Spreadsheets, Presentations, and Whiteboards (`NW-3`).
 */
export interface ArtifactCommentAnchor {
    Domain: ArtifactCommentAnchorDomain;
    SegmentID?: string;
    BlockID?: string;
    SheetID?: string;
    Range?: string;
    SlideID?: string;
    RegionID?: string;
}

/**
 * Extracted tabular/chart dataset returned by a registered spreadsheet chart extractor (`D5`).
 */
export interface SpreadsheetChartExtractResult {
    Columns: DocumentBlockColumn[];
    Rows: BlockRecord[];
}

/**
 * Callback registered by `SpreadsheetEngine` so `DocumentLiveBlockEngine` can resolve
 * embedded spreadsheet chart/range blocks without a circular module import (`D5`).
 */
export type SpreadsheetChartExtractorFn = (
    content: string,
    configuration: string | null,
    sheetId: string | undefined,
    chartId: string | undefined,
    sheetRange: string | undefined
) => SpreadsheetChartExtractResult | null;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type SpreadsheetChartExtractorAsyncFn = (
    content: string,
    configuration: string | null,
    sheetId: string | undefined,
    chartId: string | undefined,
    sheetRange: string | undefined,
    options?: { skipEvaluate?: boolean }
) => Promise<SpreadsheetChartExtractResult | null>;

/**
 * Callback registered by host/storage layers so `DocumentLiveBlockEngine` and `SpreadsheetEngine`
 * can load binary bytes for `ContentMode = 'File'` artifacts (e.g., `.xlsx` workbooks) without a
 * direct storage-package dependency inside `@memberjunction/core-entities`.
 */
export type ArtifactFileBytesLoaderFn = (
    fileId: string,
    user: UserInfo,
    provider: IMetadataProvider
) => Promise<Uint8Array | ArrayBuffer | null>;

/**
 * Callback registered by `SpreadsheetEngine` to extract a chart or cell-range dataset directly
 * from binary `.xlsx` file bytes (`ContentMode = 'File'`).
 */
export type SpreadsheetXlsxChartExtractorFn = (
    bytes: Uint8Array | ArrayBuffer,
    configuration: string | null,
    sheetId: string | undefined,
    chartId: string | undefined,
    sheetRange: string | undefined
) => SpreadsheetChartExtractResult | null;

export type SpreadsheetXlsxChartExtractorAsyncFn = (
    bytes: Uint8Array | ArrayBuffer,
    configuration: string | null,
    sheetId: string | undefined,
    chartId: string | undefined,
    sheetRange: string | undefined
) => Promise<SpreadsheetChartExtractResult | null>;

/**
 * Callback registered by `SpreadsheetEngine` to parse binary `.xlsx` file bytes into a serialized
 * `WorkbookSpec` JSON string for `ContentMode = 'File'` artifact execution.
 */
export type SpreadsheetXlsxWorkbookExtractorFn = (
    bytes: Uint8Array | ArrayBuffer,
    configuration: string | null
) => string | null;

export type SpreadsheetXlsxWorkbookExtractorAsyncFn = (
    bytes: Uint8Array | ArrayBuffer,
    configuration: string | null
) => Promise<string | null>;

/**
 * Discriminator for the 5 canonical block types embeddable across MJ Docs, Slides, and Sheets.
 */
export type DocumentBlockKind =
    | 'EntityView'
    | 'SavedQuery'
    | 'DashboardPart'
    | 'InteractiveComponent'
    | 'Artifact';

/**
 * Execution mode of an embedded MJ block:
 * - `'Live'`: Evaluates dynamically as the viewing user (`contextUser`) on open/refresh.
 * - `'Frozen'`: Renders a static point-in-time snapshot captured by a specific user.
 */
export type DocumentBlockMode = 'Live' | 'Frozen';

/**
 * Visual presentation mode for embedded views and artifacts (`live` interactive, `card` compact, or `snapshot` frozen).
 */
export type DocumentEmbedDisplayMode = 'live' | 'card' | 'snapshot';

/**
 * OLE embedding mode for `Kind === 'Artifact'` blocks:
 * - `'Link'`: Links to an existing standalone `MJ: Artifacts` record.
 * - `'Inline'`: Owns a child `MJ: Artifacts` record whose `DelegateEntityID = 'MJ: Artifacts'`
 *   and `DelegateRecordID` points to the host document/slide/sheet artifact.
 */
export type ArtifactEmbedMode = 'Link' | 'Inline';

/**
 * Column descriptor for tabular/chart live block results and frozen snapshots.
 */
export interface DocumentBlockColumn {
    /** Field or column programmatic name. */
    Name: string;
    /** Human-readable column header. */
    DisplayName: string;
    /** Optional data type hint (`'string' | 'number' | 'boolean' | 'date'`). */
    Type?: string;
    /** True when this column is the entity's primary key. */
    IsPrimaryKey?: boolean;
    /** True when this column is the entity's primary NameField (links to this record). */
    IsNameField?: boolean;
    /** True when this column is a foreign key or companion virtual name field for a foreign key. */
    IsForeignKey?: boolean;
    /** Target entity name to open when a cell in this column is clicked. */
    TargetEntityName?: string;
    /** Row field name holding the target record's primary key ID (e.g. `'ID'` or `'UserID'`). */
    RecordIDFieldName?: string;
    /** Optional Font Awesome icon class for the target entity. */
    TargetEntityIcon?: string;
}

/**
 * Identity binding stored inside a {@link FrozenBlockSnapshot} and covered by its HMAC-SHA256
 * signature so a signed snapshot from one block/query/artifact cannot be transplanted into another (`S3`).
 */
export interface FrozenSnapshotIdentityBinding {
    /** Normalized host `MJ: Artifacts.ID` when bound to a persisted artifact. */
    ArtifactID?: string;
    /** Block ID or Spreadsheet live table ID that owns this snapshot. */
    BlockID?: string;
    /** Block or live table kind (`SavedQuery`, `EntityView`, `DashboardPart`, `InteractiveComponent`, `Artifact`, etc.). */
    Kind?: string;
    /** Canonical target identifier (`QueryID`/`QueryName`, `ViewID`/`EntityName`, `DashboardID`, `ComponentID`, or `ArtifactID`). */
    SourceTargetID?: string;
}

/**
 * Normalizes a {@link FrozenSnapshotIdentityBinding} for deterministic HMAC hashing and comparison.
 */
export function NormalizeFrozenSnapshotIdentityBinding(
    binding: FrozenSnapshotIdentityBinding | null | undefined
): FrozenSnapshotIdentityBinding | undefined {
    if (!binding || typeof binding !== 'object') {
        return undefined;
    }
    const out: FrozenSnapshotIdentityBinding = {};
    if (typeof binding.ArtifactID === 'string' && binding.ArtifactID.trim().length > 0) {
        out.ArtifactID = NormalizeUUID(binding.ArtifactID);
    }
    if (typeof binding.BlockID === 'string' && binding.BlockID.trim().length > 0) {
        out.BlockID = binding.BlockID.trim();
    }
    if (typeof binding.Kind === 'string' && binding.Kind.trim().length > 0) {
        out.Kind = binding.Kind.trim();
    }
    if (typeof binding.SourceTargetID === 'string' && binding.SourceTargetID.trim().length > 0) {
        out.SourceTargetID = NormalizeUUID(binding.SourceTargetID);
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Builds the canonical {@link FrozenSnapshotIdentityBinding} for a {@link DocumentBlockSpec} (`S3`).
 */
export function BuildBlockIdentityBinding(
    spec: Pick<
        DocumentBlockSpec,
        | 'BlockID'
        | 'Kind'
        | 'QueryID'
        | 'QueryName'
        | 'ViewID'
        | 'ViewName'
        | 'EntityName'
        | 'DashboardID'
        | 'DashboardName'
        | 'ComponentID'
        | 'ComponentName'
        | 'ArtifactID'
    >,
    hostArtifactId?: string | null
): FrozenSnapshotIdentityBinding {
    let sourceTargetId: string | undefined;
    switch (spec.Kind) {
        case 'SavedQuery':
            sourceTargetId = spec.QueryID?.trim() || spec.QueryName?.trim() || undefined;
            break;
        case 'EntityView': {
            const normalizedViewId = spec.ViewID?.trim() ? NormalizeUUID(spec.ViewID.trim()) : '';
            const normalizedEntityName = spec.EntityName?.trim().toLowerCase() || '';
            const normalizedViewName = spec.ViewName?.trim().toLowerCase() || '';
            if (normalizedViewId && normalizedEntityName) {
                sourceTargetId = `entity-view:${normalizedViewId}|${normalizedEntityName}`;
            } else if (normalizedViewId) {
                sourceTargetId = `entity-view:${normalizedViewId}`;
            } else if (normalizedEntityName) {
                sourceTargetId = normalizedEntityName;
            } else if (normalizedViewName) {
                sourceTargetId = `view-name:${normalizedViewName}`;
            }
            break;
        }
        case 'DashboardPart':
            sourceTargetId = spec.DashboardID?.trim() || spec.DashboardName?.trim() || undefined;
            break;
        case 'InteractiveComponent':
            sourceTargetId = spec.ComponentID?.trim() || spec.ComponentName?.trim() || undefined;
            break;
        case 'Artifact':
            sourceTargetId = spec.ArtifactID?.trim() || undefined;
            break;
    }
    return NormalizeFrozenSnapshotIdentityBinding({
        ...(hostArtifactId && hostArtifactId.trim().length > 0 ? { ArtifactID: hostArtifactId } : {}),
        BlockID: spec.BlockID,
        Kind: spec.Kind,
        ...(sourceTargetId ? { SourceTargetID: sourceTargetId } : {})
    }) ?? {};
}

/**
 * Static snapshot stored inside a block when `Mode === 'Frozen'` (`O5`).
 *
 * Freezing bakes the freezing user's visible rows into the artifact payload so any user
 * who can read the artifact will see those frozen values. Freezing therefore requires
 * explicit user acknowledgment (`SecurityWarningAcknowledged: true`).
 */
export interface FrozenBlockSnapshot {
    /** ISO 8601 UTC timestamp when the snapshot was captured. */
    FrozenAt: string;
    /** `UserInfo.ID` of the user who froze the block. */
    FrozenByUserID: string;
    /** Display name of the user who froze the block. */
    FrozenByUserName: string;
    /** Projected column definitions at freeze time. */
    Columns: DocumentBlockColumn[];
    /** Projected data rows at freeze time (already FLS-filtered for the freezing user). */
    Rows: BlockRecord[];
    /** Total row count at freeze time. */
    TotalRowCount: number;
    /** Serialized artifact content snapshot when freezing an `Artifact` block (e.g., Whiteboard JSON). */
    ArtifactContentSnapshot?: string;
    /** Content type / artifact type name for `ArtifactContentSnapshot`. */
    ArtifactTypeSnapshot?: string;
    /** Must be `true` to confirm the user accepted the RLS/FLS visibility warning modal (`O5`). */
    SecurityWarningAcknowledged: boolean;
    /** Target MJ entity name captured at freeze time for `EntityView` blocks. */
    EntityName?: string;
    /** Target `MJ: User Views.ID` captured at freeze time for `EntityView` blocks. */
    ViewID?: string;
    /** Target `MJ: User Views.Name` captured at freeze time for `EntityView` blocks. */
    ViewName?: string;
    /** Resolved `MJ: View Types.ID` captured at freeze time so frozen blocks retain their visual type. */
    ViewTypeID?: string;
    /** Resolved `MJ: View Types.Name` (e.g. `'Chart'`, `'Pivot'`, `'Kanban'`) captured at freeze time. */
    ViewTypeName?: string;
    /** Optional per-embed ViewType override active at freeze time. */
    ViewTypeOverride?: string | null;
    /** Serialized or parsed `MJ: User Views.DisplayState` preserved inside the HMAC-signed snapshot. */
    DisplayState?: string | BlockRecord;
    /** Embed presentation mode active when the snapshot was captured (`'live' | 'card' | 'snapshot'`). */
    EmbedDisplayMode?: DocumentEmbedDisplayMode;
    /** Optional identity binding covered by `SnapshotContentHash` to stop snapshot transplants (`S3`). */
    Binding?: FrozenSnapshotIdentityBinding;
    /** Deterministic HMAC-SHA256 content hash over the snapshot payload computed at freeze time (`B7`). */
    SnapshotContentHash?: string;
}

/**
 * Serializable specification for an embedded MJ block inside a Document (`:::mj-block`),
 * Slide region, or Sheet workbook.
 */
export interface DocumentBlockSpec {
    /** Stable unique identifier for this block instance within the host artifact. */
    BlockID: string;
    /** Block type discriminator. */
    Kind: DocumentBlockKind;
    /** Optional display title shown in the block header bar. */
    Title?: string;
    /** `'Live'` (viewer-scoped dynamic evaluation) or `'Frozen'` (static snapshot). */
    Mode: DocumentBlockMode;

    // --- EntityView Configuration ---
    /** Target MJ entity name when `Kind === 'EntityView'`. */
    EntityName?: string;
    /** Optional saved `MJ: User Views` ID when `Kind === 'EntityView'`. */
    ViewID?: string;
    /** Optional saved `MJ: User Views` name when `Kind === 'EntityView'`. */
    ViewName?: string;
    /** Optional SQL filter expression (`ExtraFilter`) when `Kind === 'EntityView'`. */
    ExtraFilter?: string;
    /** Optional `OrderBy` clause when `Kind === 'EntityView'`. */
    OrderBy?: string;
    /** Explicit list of field names to project when `Kind === 'EntityView'`. */
    Fields?: string[];
    /** Presentation layout for `EntityView` or `SavedQuery` (`'grid' | 'cards' | 'summary' | 'table' | 'chart' | 'kpi'`). */
    DisplayMode?: 'grid' | 'cards' | 'summary' | 'table' | 'chart' | 'kpi';
    /** Optional `MJ: View Types.ID` associated with the referenced `MJ: User Views` record. */
    ViewTypeID?: string;
    /** Optional `MJ: View Types.Name` (e.g., `'Grid'`, `'Chart'`, `'Pivot'`, `'Kanban'`). */
    ViewTypeName?: string;
    /** Optional serialized or parsed `MJ: User Views.DisplayState` JSON payload. */
    DisplayState?: string | BlockRecord;
    /** Optional per-embed ViewType override (e.g., render a Grid view as `'Chart'` or `'Pivot'`). */
    ViewTypeOverride?: string | null;
    /** Universal embed presentation mode (`'live' | 'card' | 'snapshot'`). */
    EmbedDisplayMode?: DocumentEmbedDisplayMode;

    // --- SavedQuery Configuration ---
    /** Target `MJ: Queries` ID when `Kind === 'SavedQuery'`. */
    QueryID?: string;
    /** Target `MJ: Queries` name when `Kind === 'SavedQuery'`. */
    QueryName?: string;
    /** Optional query category path for disambiguation when `Kind === 'SavedQuery'`. */
    CategoryPath?: string;
    /** User-supplied query parameters (`IsServerSet` parameters are stripped automatically). */
    Parameters?: BlockRecord;
    /** Chart type when `DisplayMode === 'chart'`. */
    ChartType?: 'bar' | 'line' | 'pie' | 'area';

    // --- DashboardPart Configuration ---
    /** Target `MJ: Dashboards` ID when `Kind === 'DashboardPart'`. */
    DashboardID?: string;
    /** Optional sub-part identifier within the dashboard. */
    DashboardPartID?: string;
    /** Display name of the referenced dashboard. */
    DashboardName?: string;

    // --- InteractiveComponent Configuration ---
    /** Target `MJ: Components` ID when `Kind === 'InteractiveComponent'`. */
    ComponentID?: string;
    /** Target component name when `Kind === 'InteractiveComponent'`. */
    ComponentName?: string;
    /** Serialized component specification/inputs when `Kind === 'InteractiveComponent'`. */
    ComponentSpec?: BlockRecord;

    // --- OLE Artifact Configuration (§ 3.4.1) ---
    /** Target `MJ: Artifacts` ID when `Kind === 'Artifact'`. */
    ArtifactID?: string;
    /** Target artifact type name (e.g., `'Whiteboard'`, `'Presentation'`, `'Excel Spreadsheet'`). */
    ArtifactType?: string;
    /** Optional pinned `MJ: Artifact Versions` ID (`null`/`undefined` tracks latest version). */
    VersionID?: string | null;
    /** `'Link'` (standalone artifact) or `'Inline'` (delegated child artifact). */
    EmbedMode?: ArtifactEmbedMode;
    /** Optional height in pixels for inline canvas/viewer rendering. */
    HeightPx?: number;
    /** Optional worksheet ID or name when embedding a chart or cell range from an `Excel Spreadsheet` artifact (`§ 6.3`, `Accept #5`). */
    SheetID?: string;
    /** Optional A1 range (`'A1:C6'`) when embedding a range or chart from an `Excel Spreadsheet` artifact (`§ 6.3`, `Accept #5`). */
    SheetRange?: string;
    /** Optional chart ID (`'chart-1'`) when embedding a range chart from an `Excel Spreadsheet` artifact (`§ 6.3`, `Accept #5`). */
    SheetChartID?: string;

    // --- Row Limits, Pagination, Collapse & Frozen State ---
    /** Maximum rows to fetch in live mode (defaults to 100). */
    MaxRows?: number;
    /** Default client-side page size for tabular display (defaults to 10). */
    PageSize?: number;
    /** Whether the block starts collapsed by default in the document (`false` when omitted). */
    Collapsed?: boolean;
    /** When true, modifying or removing this block is restricted to owner/locker (`§6.2`). */
    Locked?: boolean;
    /** Optional `UserInfo.ID` of the user who locked this block. */
    LockedByUserID?: string;
    /** Point-in-time snapshot used when `Mode === 'Frozen'`. */
    FrozenSnapshot?: FrozenBlockSnapshot | null;
}

/**
 * Governance lock mode parsed from `<!-- mj-lock: ... -->` directives in Markdown documents (`§6.2`).
 */
export type DocumentLockScope = 'owner-only' | 'editors-allowed';

/**
 * Represents a locked Markdown section, block directive, or fenced span in a Document (`§6.2`).
 */
export interface DocumentLockedRange {
    /** 1-based inclusive start line containing the lock directive or heading. */
    StartLine: number;
    /** 1-based inclusive end line covered by the lock. */
    EndLine: number;
    /** Lock enforcement mode (`'owner-only'` by default). */
    Scope: DocumentLockScope;
    /** Optional user ID encoded in the directive (`user=<id>`). */
    LockedByUserID?: string;
    /** Optional target kind (`'fenced' | 'heading' | 'block'`). */
    Kind: 'fenced' | 'heading' | 'block';
    /** Heading title or block ID covered by the lock, for clear error messages. */
    Label: string;
}

/**
 * Standardized execution result returned when evaluating a {@link DocumentBlockSpec} for a viewer.
 */
export interface DocumentBlockExecutionResult {
    /** Block identifier echoed from the input spec. */
    BlockID: string;
    /** Block kind echoed from the input spec. */
    Kind: DocumentBlockKind;
    /** Effective mode (`'Live'` or `'Frozen'`). */
    Mode: DocumentBlockMode;
    /** Whether execution succeeded. */
    Success: boolean;
    /** True when the block failed specifically due to RLS, entity permission, or artifact permission denial. */
    AccessDenied?: boolean;
    /** Human-readable error or permission denial message when `Success === false`. */
    ErrorMessage?: string;
    /** Visible columns after FLS projection. */
    Columns: DocumentBlockColumn[];
    /** Visible rows after RLS + FLS projection. */
    Rows: BlockRecord[];
    /** Total matching rows. */
    TotalRowCount: number;
    /** Resolved target entity name when `Kind === 'EntityView'`. */
    EntityName?: string;
    /** Resolved `MJ: User Views.ID` when `Kind === 'EntityView'`. */
    ViewID?: string;
    /** Resolved `MJ: User Views.Name` when `Kind === 'EntityView'`. */
    ViewName?: string;
    /** Resolved `MJ: View Types.ID` when `Kind === 'EntityView'`. */
    ViewTypeID?: string;
    /** Resolved `MJ: View Types.Name` (e.g., `'Grid'`, `'Chart'`, `'Pivot'`, `'Kanban'`). */
    ViewTypeName?: string;
    /** Resolved `MJ: User Views.DisplayState` when `Kind === 'EntityView'`. */
    DisplayState?: string | BlockRecord;
    /** Optional per-embed ViewType override echoed from the spec or snapshot. */
    ViewTypeOverride?: string | null;
    /** Effective embed presentation mode (`'live' | 'card' | 'snapshot'`). */
    EmbedDisplayMode?: DocumentEmbedDisplayMode;
    /** Names of any client-supplied parameters that were stripped because `IsServerSet === true`. */
    StrippedServerSetParameters?: string[];
    /** Resolved artifact content when `Kind === 'Artifact'`. */
    ArtifactContent?: string;
    /** Resolved artifact type name when `Kind === 'Artifact'`. */
    ArtifactType?: string;
    /** Resolved artifact display name when `Kind === 'Artifact'`. */
    ArtifactName?: string;
    /** Resolved artifact version number when `Kind === 'Artifact'`. */
    ArtifactVersionNumber?: number;
    /** Whether the current viewer may edit the embedded artifact inline (`Kind === 'Artifact'`). */
    CanEditArtifact?: boolean;
    /** Metadata about the frozen snapshot when `Mode === 'Frozen'`. */
    FrozenMetadata?: {
        FrozenAt: string;
        FrozenByUserID: string;
        FrozenByUserName: string;
        SnapshotVerified?: boolean;
    };
    /** Verification summary for the frozen snapshot when `Mode === 'Frozen'` (`B7`). */
    FrozenSnapshot?: {
        SnapshotVerified: boolean;
        FrozenAt: string;
        FrozenByUserID: string;
        FrozenByUserName: string;
        SnapshotContentHash?: string;
        SnapshotCacheKey?: string;
    };
}

/**
 * Result returned by {@link DocumentLiveBlockEngine.ProjectFrozenSnapshotForViewer}.
 */
export interface FrozenSnapshotViewerProjection {
    /** True when identity checks passed and viewer-scoped FLS projection succeeded. */
    Allowed: boolean;
    /** Projected snapshot (with empty Columns/Rows when `Allowed === false`), or `null` when missing. */
    Snapshot: FrozenBlockSnapshot | null;
    /** Visible columns after viewer FLS projection (empty when failed closed). */
    Columns: DocumentBlockColumn[];
    /** Visible rows after viewer FLS projection (empty when failed closed). */
    Rows: BlockRecord[];
    /** Reason when projection failed closed (`Allowed === false`). */
    ErrorMessage?: string;
}

/**
 * Base class for pluggable block handlers registered via `@RegisterClass(BaseDocumentBlock, '<Kind>')`.
 */
export abstract class BaseDocumentBlock {
    public abstract readonly Kind: DocumentBlockKind;

    /**
     * Validates a block specification prior to insertion or execution.
     */
    public abstract ValidateSpec(spec: DocumentBlockSpec): { Valid: boolean; ErrorMessage?: string };

    /**
     * Executes or resolves the block for `user` using `provider`.
     */
    public abstract Execute(
        spec: DocumentBlockSpec,
        provider: IMetadataProvider,
        user: UserInfo,
        serverParameters?: BlockRecord
    ): Promise<DocumentBlockExecutionResult>;
}

/**
 * Handler for `Kind === 'EntityView'` live blocks.
 * Enforces entity `CanRead`, Row-Level Security (via `RunView`), and Field-Level Security
 * (via `ProjectEntityValueRowsForUser` + column header filtering).
 */
@RegisterClass(BaseDocumentBlock, 'EntityView')
export class EntityViewDocumentBlock extends BaseDocumentBlock {
    public readonly Kind: DocumentBlockKind = 'EntityView';

    public ValidateSpec(spec: DocumentBlockSpec): { Valid: boolean; ErrorMessage?: string } {
        if (!spec.EntityName && !spec.ViewID && !spec.ViewName) {
            return {
                Valid: false,
                ErrorMessage: 'EntityView block requires at least one of EntityName, ViewID, or ViewName.'
            };
        }
        return { Valid: true };
    }

    public async Execute(
        spec: DocumentBlockSpec,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<DocumentBlockExecutionResult> {
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec, provider, user);
        }

        const validation = this.ValidateSpec(spec);
        if (!validation.Valid) {
            return buildErrorResult(spec, validation.ErrorMessage ?? 'Invalid EntityView specification.');
        }

        const rv = RunView.FromMetadataProvider(provider);
        const viewMeta = await resolveEntityViewMetadata(rv, spec, provider, user);
        const targetEntityName = viewMeta.EntityName;
        const resolvedViewId = viewMeta.ViewID;
        const resolvedViewName = viewMeta.ViewName;
        const resolvedViewTypeId = viewMeta.ViewTypeID;
        const resolvedViewTypeName = viewMeta.ViewTypeName;
        const resolvedDisplayState = viewMeta.DisplayState;

        const entityInfo = targetEntityName ? provider.EntityByName(targetEntityName) : undefined;

        if (!entityInfo) {
            return buildErrorResult(spec, `Entity '${targetEntityName || spec.ViewName || spec.ViewID}' was not found.`);
        }

        const perms = entityInfo.GetUserPermisions(user);
        if (!perms?.CanRead) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: false,
                AccessDenied: true,
                ErrorMessage: `You do not have permission to read ${entityInfo.DisplayNameOrName} records.`,
                Columns: [],
                Rows: [],
                TotalRowCount: 0
            };
        }

        // Determine allowed fields after FLS denied-read filtering
        // fls-guard: filter EntityView live block columns and rows using GetDeniedReadFields + ProjectEntityValueRowsForUser
        const deniedFields = entityInfo.FieldLevelSecurityApplies
            ? new Set(Array.from(entityInfo.GetDeniedReadFields(user)).map((f) => f.trim().toLowerCase()))
            : new Set<string>();

        if (typeof spec.OrderBy === 'string' && spec.OrderBy.trim().length > 0) {
            const orderCheck = validateEntityViewOrderBy(spec.OrderBy, entityInfo, deniedFields);
            if (!orderCheck.Valid) {
                return {
                    BlockID: spec.BlockID,
                    Kind: spec.Kind,
                    Mode: 'Live',
                    Success: false,
                    AccessDenied: true,
                    ErrorMessage: orderCheck.ErrorMessage ?? 'Invalid or unauthorized OrderBy expression.',
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0
                };
            }
        }

        if (typeof spec.ExtraFilter === 'string' && spec.ExtraFilter.trim().length > 0) {
            const filterCheck = validateEntityViewExtraFilter(spec.ExtraFilter, entityInfo, deniedFields);
            if (!filterCheck.Valid) {
                return {
                    BlockID: spec.BlockID,
                    Kind: spec.Kind,
                    Mode: 'Live',
                    Success: false,
                    AccessDenied: true,
                    ErrorMessage: filterCheck.ErrorMessage ?? 'Invalid or unauthorized ExtraFilter expression.',
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0
                };
            }
        }

        let requestedFields: string[] = [];
        if (Array.isArray(spec.Fields) && spec.Fields.length > 0) {
            requestedFields = spec.Fields;
        } else {
            const defaultInView = entityInfo.Fields.filter((f) => f.DefaultInView && !f.IsBinaryFieldType);
            if (defaultInView.length > 0) {
                requestedFields = defaultInView.slice(0, 12).map((f) => f.Name);
            } else {
                const nonSystemFields = entityInfo.Fields.filter(
                    (f) => !f.IsBinaryFieldType && !f.Name.startsWith('__mj_') && f.Name !== 'ID'
                );
                requestedFields = (nonSystemFields.length > 0 ? nonSystemFields : entityInfo.Fields.filter((f) => !f.IsBinaryFieldType))
                    .slice(0, 8)
                    .map((f) => f.Name);
            }
        }

        const visibleFieldNames = requestedFields.filter((f) => !deniedFields.has(f.trim().toLowerCase()));

        // Ensure Primary Key and companion FK ID columns are fetched so PK/FK cells are linkable
        const primaryKeys = entityInfo.PrimaryKeys ?? [];
        const singlePkFieldName = primaryKeys.length === 1 ? entityInfo.FirstPrimaryKey?.Name : primaryKeys.length === 0 ? 'ID' : undefined; // first-pk-ok: guarded by primaryKeys.length === 1
        const pkFieldNames = primaryKeys.length > 0 ? primaryKeys.map((pk) => pk.Name) : ['ID'];
        const fetchFieldSet = new Set<string>(visibleFieldNames);
        for (const pkName of pkFieldNames) {
            if (!deniedFields.has(pkName.trim().toLowerCase())) {
                fetchFieldSet.add(pkName);
            }
        }
        for (const fName of visibleFieldNames) {
            const companionFk = entityInfo.Fields.find(
                (f) => f.Name.trim().toLowerCase() === `${fName.trim().toLowerCase()}id` && Boolean(f.RelatedEntity)
            );
            if (companionFk && !deniedFields.has(companionFk.Name.trim().toLowerCase())) {
                fetchFieldSet.add(companionFk.Name);
            }
        }
        const fetchFields = Array.from(fetchFieldSet);

        const runParams: RunViewParams = {
            EntityName: entityInfo.Name,
            ViewID: resolvedViewId,
            ViewName: spec.ViewName,
            ExtraFilter: spec.ExtraFilter,
            OrderBy: spec.OrderBy,
            Fields: fetchFields.length > 0 ? fetchFields : undefined,
            MaxRows: clampBlockMaxRows(spec.MaxRows),
            ResultType: 'simple'
        };

        const viewResult = await rv.RunView<BlockRecord>(runParams, user);
        if (!viewResult.Success) {
            LogError(`DocumentLiveBlockEngine: view on ${entityInfo.Name} failed: ${viewResult.ErrorMessage ?? 'unknown error'}`);
            return buildErrorResult(spec, `Failed to run view on ${entityInfo.Name}.`);
        }

        const rawRows = viewResult.Results ?? [];
        // fls-guard: project EntityView live block rows for viewer FLS
        const projectedRows = (ProjectEntityValueRowsForUser(provider, entityInfo, rawRows, user) ?? []) as BlockRecord[];

        const columns: DocumentBlockColumn[] = visibleFieldNames.map((fieldName) => {
            const fInfo = entityInfo.Fields.find((f) => f.Name.trim().toLowerCase() === fieldName.trim().toLowerCase());
            const isPk =
                Boolean(fInfo?.IsPrimaryKey) ||
                Boolean(singlePkFieldName && fieldName.trim().toLowerCase() === singlePkFieldName.toLowerCase());
            const isNameField = Boolean(fInfo?.IsNameField) || fieldName.trim().toLowerCase() === 'name';
            const directFkEntity = fInfo?.RelatedEntity ? fInfo.RelatedEntity : undefined;
            const companionFkField = !directFkEntity
                ? entityInfo.Fields.find(
                      (f) =>
                          f.Name.trim().toLowerCase() === `${fieldName.trim().toLowerCase()}id` &&
                          Boolean(f.RelatedEntity)
                  )
                : undefined;

            const isFk = Boolean(directFkEntity || companionFkField?.RelatedEntity);
            const targetEntityName = isFk
                ? directFkEntity || companionFkField?.RelatedEntity
                : (isPk || isNameField) && singlePkFieldName
                  ? entityInfo.Name
                  : undefined;
            const recordIdFieldName = isFk
                ? fInfo?.Name && directFkEntity
                    ? fInfo.Name
                    : companionFkField?.Name
                : isPk || isNameField
                  ? singlePkFieldName
                  : undefined;

            return {
                Name: fInfo?.Name ?? fieldName,
                DisplayName: fInfo?.DisplayNameOrName ?? fieldName,
                Type: fInfo?.TSType?.toLowerCase() ?? 'string',
                IsPrimaryKey: isPk || undefined,
                IsNameField: isNameField || undefined,
                IsForeignKey: isFk || undefined,
                TargetEntityName: targetEntityName,
                RecordIDFieldName: recordIdFieldName,
                TargetEntityIcon: entityInfo.Icon || undefined
            };
        });

        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Live',
            Success: true,
            Columns: columns,
            Rows: projectedRows,
            TotalRowCount: viewResult.TotalRowCount ?? projectedRows.length,
            EntityName: entityInfo.Name,
            ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
            ...(resolvedViewName ? { ViewName: resolvedViewName } : {}),
            ...(resolvedViewTypeId ? { ViewTypeID: resolvedViewTypeId } : {}),
            ...(resolvedViewTypeName ? { ViewTypeName: resolvedViewTypeName } : {}),
            ...(resolvedDisplayState !== undefined ? { DisplayState: resolvedDisplayState } : {}),
            ...(spec.ViewTypeOverride !== undefined ? { ViewTypeOverride: spec.ViewTypeOverride } : {}),
            EmbedDisplayMode: spec.EmbedDisplayMode ?? 'live'
        };
    }
}

/**
 * Handler for `Kind === 'SavedQuery'` live blocks.
 * Enforces query execution permissions, strips `SERVER_ONLY_RUN_QUERY_PARAMS` and any parameter
 * marked `IsServerSet === true` on `MJ: Query Parameters`, and applies FLS output projection
 * across any entities referenced by the query (its `QueryEntities` rows).
 */
@RegisterClass(BaseDocumentBlock, 'SavedQuery')
export class SavedQueryDocumentBlock extends BaseDocumentBlock {
    public readonly Kind: DocumentBlockKind = 'SavedQuery';

    public ValidateSpec(spec: DocumentBlockSpec): { Valid: boolean; ErrorMessage?: string } {
        if (!spec.QueryID && !spec.QueryName) {
            return {
                Valid: false,
                ErrorMessage: 'SavedQuery block requires either QueryID or QueryName.'
            };
        }
        return { Valid: true };
    }

    public async Execute(
        spec: DocumentBlockSpec,
        provider: IMetadataProvider,
        user: UserInfo,
        serverParameters?: BlockRecord
    ): Promise<DocumentBlockExecutionResult> {
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec);
        }

        const validation = this.ValidateSpec(spec);
        if (!validation.Valid) {
            return buildErrorResult(spec, validation.ErrorMessage ?? 'Invalid SavedQuery specification.');
        }

        const queryInfo = await resolveSavedQuery(provider, user, spec.QueryID, spec.QueryName, spec.CategoryPath);
        if (!queryInfo) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: false,
                AccessDenied: true,
                ErrorMessage: 'SavedQuery was not found or access is denied.',
                Columns: [],
                Rows: [],
                TotalRowCount: 0
            };
        }
        if (!queryInfo.UserCanRun(user).canRun) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: false,
                AccessDenied: true,
                ErrorMessage: `You do not have permission to run query '${queryInfo.Name}'.`,
                Columns: [],
                Rows: [],
                TotalRowCount: 0
            };
        }

        const { cleanParameters, strippedNames } = sanitizeClientQueryParameters(queryInfo, spec.Parameters);

        const baseRunParams = StripServerOnlyRunQueryParams({
            QueryID: queryInfo.ID,
            Parameters: cleanParameters,
            MaxRows: clampBlockMaxRows(spec.MaxRows)
        });

        const finalRunParams: RunQueryParams =
            serverParameters && Object.keys(serverParameters).length > 0
                ? { ...baseRunParams, ServerParameters: serverParameters }
                : baseRunParams;

        const rq = new RunQuery(resolveRunQueryProvider(provider));
        const queryResult = await rq.RunQuery(finalRunParams, user);
        if (!queryResult.Success) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: false,
                ErrorMessage: queryResult.ErrorMessage || 'SavedQuery execution failed.',
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                StrippedServerSetParameters: strippedNames
            };
        }

        let rows = (queryResult.Results ?? []) as BlockRecord[];

        // Apply FLS output projection for every entity referenced by the query
        const referencedEntities = resolveReferencedEntitiesForQuery(provider, queryInfo);
        const deniedColumnNames = new Set<string>();
        for (const entityInfo of referencedEntities) {
            // fls-guard: project SavedQuery live block rows against referenced entity FLS
            if (entityInfo.FieldLevelSecurityApplies) {
                for (const denied of entityInfo.GetDeniedReadFields(user)) {
                    deniedColumnNames.add(denied.trim().toLowerCase());
                }
                rows = (ProjectEntityValueRowsForUser(provider, entityInfo, rows, user) ?? []) as BlockRecord[];
            }
        }

        if (deniedColumnNames.size > 0) {
            rows = rows.map((row) => {
                const filteredRow: BlockRecord = {};
                for (const [k, v] of Object.entries(row)) {
                    if (!deniedColumnNames.has(k.trim().toLowerCase())) {
                        filteredRow[k] = v;
                    }
                }
                return filteredRow;
            });
        }

        const firstRow = rows[0] ?? {};
        const columnKeys = Object.keys(firstRow).filter((k) => !deniedColumnNames.has(k.trim().toLowerCase()));
        const primaryQueryEntity = referencedEntities[0];
        const hasIdCol = columnKeys.some((k) => k.trim().toLowerCase() === 'id');
        const columns: DocumentBlockColumn[] = columnKeys.map((key) => {
            const lowerKey = key.trim().toLowerCase();
            let isPk = false;
            let isName = false;
            let isFk = false;
            let targetEntityName: string | undefined;
            let recordIdFieldName: string | undefined;

            if (primaryQueryEntity) {
                const matchField = primaryQueryEntity.Fields.find((f) => f.Name.trim().toLowerCase() === lowerKey);
                if (matchField?.IsPrimaryKey || lowerKey === 'id') {
                    isPk = true;
                    targetEntityName = primaryQueryEntity.Name;
                    recordIdFieldName = key;
                } else if ((matchField?.IsNameField || lowerKey === 'name') && hasIdCol) {
                    isName = true;
                    targetEntityName = primaryQueryEntity.Name;
                    recordIdFieldName = columnKeys.find((k) => k.trim().toLowerCase() === 'id') ?? 'ID';
                } else if (matchField?.RelatedEntity) {
                    isFk = true;
                    targetEntityName = matchField.RelatedEntity;
                    recordIdFieldName = key;
                } else {
                    const companionFk = primaryQueryEntity.Fields.find(
                        (f) => f.Name.trim().toLowerCase() === `${lowerKey}id` && Boolean(f.RelatedEntity)
                    );
                    const companionColKey = companionFk
                        ? columnKeys.find((k) => k.trim().toLowerCase() === companionFk.Name.trim().toLowerCase())
                        : undefined;
                    if (companionFk?.RelatedEntity && companionColKey) {
                        isFk = true;
                        targetEntityName = companionFk.RelatedEntity;
                        recordIdFieldName = companionColKey;
                    }
                }
            }

            return {
                Name: key,
                DisplayName: key,
                Type:
                    typeof firstRow[key] === 'number'
                        ? 'number'
                        : typeof firstRow[key] === 'boolean'
                          ? 'boolean'
                          : 'string',
                IsPrimaryKey: isPk || undefined,
                IsNameField: isName || undefined,
                IsForeignKey: isFk || undefined,
                TargetEntityName: targetEntityName,
                RecordIDFieldName: recordIdFieldName
            };
        });

        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Live',
            Success: true,
            Columns: columns,
            Rows: rows,
            TotalRowCount: queryResult.TotalRowCount ?? rows.length,
            StrippedServerSetParameters: strippedNames
        };
    }
}

/**
 * Handler for `Kind === 'DashboardPart'` blocks.
 */
@RegisterClass(BaseDocumentBlock, 'DashboardPart')
export class DashboardPartDocumentBlock extends BaseDocumentBlock {
    public readonly Kind: DocumentBlockKind = 'DashboardPart';

    public ValidateSpec(spec: DocumentBlockSpec): { Valid: boolean; ErrorMessage?: string } {
        if (!spec.DashboardID && !spec.DashboardName) {
            return { Valid: false, ErrorMessage: 'DashboardPart block requires DashboardID or DashboardName.' };
        }
        return { Valid: true };
    }

    public async Execute(
        spec: DocumentBlockSpec,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<DocumentBlockExecutionResult> {
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec);
        }
        const validation = this.ValidateSpec(spec);
        if (!validation.Valid) {
            return buildErrorResult(spec, validation.ErrorMessage ?? 'Invalid DashboardPart specification.');
        }

        const rv = RunView.FromMetadataProvider(provider);
        const filter = spec.DashboardID
            ? `ID='${EscapeSQLString(spec.DashboardID)}'`
            : `Name='${EscapeSQLString(spec.DashboardName ?? '')}'`;
        const res = await rv.RunView<{ ID: string; Name: string; Description?: string | null }>(
            {
                EntityName: 'MJ: Dashboards',
                ExtraFilter: filter,
                Fields: ['ID', 'Name', 'Description'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            },
            user
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: false,
                AccessDenied: true,
                ErrorMessage: 'Dashboard not found or access denied.',
                Columns: [],
                Rows: [],
                TotalRowCount: 0
            };
        }
        const dash = res.Results[0];
        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Live',
            Success: true,
            Columns: [
                { Name: 'ID', DisplayName: 'Dashboard ID' },
                { Name: 'Name', DisplayName: 'Dashboard Name' },
                { Name: 'PartID', DisplayName: 'Part ID' }
            ],
            Rows: [{ ID: dash.ID, Name: dash.Name, PartID: spec.DashboardPartID ?? 'default' }],
            TotalRowCount: 1
        };
    }
}

/**
 * Handler for `Kind === 'InteractiveComponent'` blocks.
 */
@RegisterClass(BaseDocumentBlock, 'InteractiveComponent')
export class InteractiveComponentDocumentBlock extends BaseDocumentBlock {
    public readonly Kind: DocumentBlockKind = 'InteractiveComponent';

    public ValidateSpec(spec: DocumentBlockSpec): { Valid: boolean; ErrorMessage?: string } {
        if (!spec.ComponentID && !spec.ComponentName && !spec.ComponentSpec) {
            return {
                Valid: false,
                ErrorMessage: 'InteractiveComponent block requires ComponentID, ComponentName, or ComponentSpec.'
            };
        }
        return { Valid: true };
    }

    public async Execute(
        spec: DocumentBlockSpec,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<DocumentBlockExecutionResult> {
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec);
        }
        const validation = this.ValidateSpec(spec);
        if (!validation.Valid) {
            return buildErrorResult(spec, validation.ErrorMessage ?? 'Invalid InteractiveComponent specification.');
        }

        const compEntity = provider.EntityByName('MJ: Components');
        if (compEntity) {
            const perms = compEntity.GetUserPermisions(user);
            if (!perms?.CanRead) {
                return {
                    BlockID: spec.BlockID,
                    Kind: spec.Kind,
                    Mode: 'Live',
                    Success: false,
                    AccessDenied: true,
                    ErrorMessage: 'You do not have permission to access MJ: Components.',
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0
                };
            }
        }

        let resolvedComponentId: string | null = spec.ComponentID ?? null;
        let resolvedComponentName: string = spec.ComponentName ?? 'Interactive Component';

        if (spec.ComponentID || spec.ComponentName) {
            const rv = RunView.FromMetadataProvider(provider);
            const filter = spec.ComponentID
                ? `ID='${EscapeSQLString(spec.ComponentID)}'`
                : `Name='${EscapeSQLString(spec.ComponentName!)}'`;
            const compResult = await rv.RunView<{ ID: string; Name?: string | null }>(
                {
                    EntityName: 'MJ: Components',
                    ExtraFilter: filter,
                    Fields: ['ID', 'Name'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            const matchedComp = compResult.Success ? compResult.Results?.[0] : undefined;
            if (!compResult.Success || !matchedComp) {
                return {
                    BlockID: spec.BlockID,
                    Kind: spec.Kind,
                    Mode: 'Live',
                    Success: false,
                    AccessDenied: true,
                    ErrorMessage: `Interactive component '${spec.ComponentName || spec.ComponentID}' was not found or access is denied.`,
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0
                };
            }
            resolvedComponentId = matchedComp.ID;
            resolvedComponentName = matchedComp.Name ?? resolvedComponentName;
        }

        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Live',
            Success: true,
            Columns: [{ Name: 'ComponentName', DisplayName: 'Component' }],
            Rows: [{ ComponentID: resolvedComponentId, ComponentName: resolvedComponentName }],
            TotalRowCount: 1
        };
    }
}

/**
 * Handler for `Kind === 'Artifact'` ("MS OLE" Inline Artifact Blocks, § 3.4.1).
 * Evaluates viewer permissions on the target artifact via {@link ArtifactPermissionEngine}
 * (including parent-artifact delegation for inline Whiteboards) and loads the pinned or latest
 * `MJ: Artifact Versions` payload.
 */
@RegisterClass(BaseDocumentBlock, 'Artifact')
export class ArtifactDocumentBlock extends BaseDocumentBlock {
    public readonly Kind: DocumentBlockKind = 'Artifact';

    public ValidateSpec(spec: DocumentBlockSpec): { Valid: boolean; ErrorMessage?: string } {
        if (!spec.ArtifactID) {
            return { Valid: false, ErrorMessage: 'Artifact block requires an ArtifactID.' };
        }
        return { Valid: true };
    }

    public async Execute(
        spec: DocumentBlockSpec,
        provider: IMetadataProvider,
        user: UserInfo
    ): Promise<DocumentBlockExecutionResult> {
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec);
        }

        const validation = this.ValidateSpec(spec);
        if (!validation.Valid) {
            return buildErrorResult(spec, validation.ErrorMessage ?? 'Invalid Artifact block specification.');
        }

        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, spec.ArtifactID, user);
        if (!perms.CanRead) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: false,
                AccessDenied: true,
                ErrorMessage: perms.Reason || 'You do not have permission to view this embedded artifact.',
                Columns: [],
                Rows: [],
                TotalRowCount: 0
            };
        }

        const rv = RunView.FromMetadataProvider(provider);
        const safeArtifactId = EscapeSQLString(spec.ArtifactID!);
        const versionFilter = spec.VersionID
            ? `ArtifactID='${safeArtifactId}' AND ID='${EscapeSQLString(spec.VersionID)}'`
            : `ArtifactID='${safeArtifactId}'`;

        const [artifactRes, versionRes] = await rv.RunViews(
            [
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${safeArtifactId}'`,
                    Fields: ['ID', 'Name', 'Type'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: versionFilter,
                    OrderBy: 'VersionNumber DESC',
                    Fields: ['ID', 'ArtifactID', 'VersionNumber', 'ContentMode', 'FileID', 'Content', 'Configuration'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                }
            ],
            user
        );

        const artifactRow = (artifactRes.Results?.[0] as { ID: string; Name: string; Type: string } | undefined) ?? null;
        const versionRow =
            (versionRes.Results?.[0] as
                | {
                      ID: string;
                      VersionNumber: number;
                      ContentMode?: string | null;
                      FileID?: string | null;
                      Content?: string | null;
                      Configuration?: string | null;
                  }
                | undefined) ?? null;

        if (!artifactRow) {
            return buildErrorResult(spec, `Embedded artifact '${spec.ArtifactID}' was not found.`);
        }

        const resolvedType = artifactRow.Type || spec.ArtifactType || '';
        let resolvedContent = versionRow?.Content ?? '';
        let skipChartReEvaluate = false;
        if (versionRow?.ContentMode === 'File' && !resolvedContent) {
            const fileBytes = versionRow.FileID
                ? await DocumentLiveBlockEngine.Instance.LoadArtifactFileBytes(versionRow.FileID, user, provider)
                : null;
            if (fileBytes) {
                if (spec.SheetChartID || spec.SheetRange) {
                    const dataset = await DocumentLiveBlockEngine.Instance.ExtractSpreadsheetXlsxChartDatasetAsync(
                        fileBytes,
                        versionRow.Configuration ?? null,
                        spec.SheetID,
                        spec.SheetChartID,
                        spec.SheetRange
                    );
                    if (!dataset) {
                        return buildErrorResult(
                            spec,
                            `Requested spreadsheet chart or range (${spec.SheetChartID || spec.SheetRange}) could not be extracted from File-backed workbook.`
                        );
                    }
                    const slicedPayload = JSON.stringify({
                        Kind: 'SpreadsheetSlice',
                        SheetID: spec.SheetID ?? null,
                        ChartID: spec.SheetChartID ?? null,
                        Range: spec.SheetRange ?? null,
                        Columns: dataset.Columns,
                        Rows: dataset.Rows
                    });
                    return {
                        BlockID: spec.BlockID,
                        Kind: spec.Kind,
                        Mode: 'Live',
                        Success: true,
                        Columns: dataset.Columns,
                        Rows: dataset.Rows,
                        TotalRowCount: dataset.Rows.length,
                        ArtifactContent: slicedPayload,
                        ArtifactType: resolvedType,
                        ArtifactName: artifactRow.Name,
                        ArtifactVersionNumber: versionRow.VersionNumber ?? 1,
                        CanEditArtifact: perms.CanEdit && !spec.VersionID
                    };
                }
                const materializedJson = await DocumentLiveBlockEngine.Instance.ExtractSpreadsheetXlsxWorkbookJsonAsync(
                    fileBytes,
                    versionRow.Configuration ?? null
                );
                if (materializedJson) {
                    resolvedContent = materializedJson;
                    skipChartReEvaluate = true;
                }
            }
            if (!resolvedContent) {
                return {
                    BlockID: spec.BlockID,
                    Kind: spec.Kind,
                    Mode: 'Live',
                    Success: false,
                    ErrorMessage:
                        'File-backed artifact versions (ContentMode=File) cannot be embedded or sliced inline without materialized content.',
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0,
                    ArtifactType: resolvedType,
                    ArtifactName: artifactRow.Name,
                    ArtifactVersionNumber: versionRow.VersionNumber ?? 1,
                    CanEditArtifact: perms.CanEdit && !spec.VersionID
                };
            }
        }

        if (spec.SheetChartID || spec.SheetRange) {
            const dataset = await DocumentLiveBlockEngine.Instance.ExtractSpreadsheetChartDatasetAsync(
                resolvedContent,
                versionRow?.Configuration ?? null,
                spec.SheetID,
                spec.SheetChartID,
                spec.SheetRange,
                skipChartReEvaluate ? { skipEvaluate: true } : undefined
            );
            if (!dataset) {
                return buildErrorResult(
                    spec,
                    `Requested spreadsheet chart or range (${spec.SheetChartID || spec.SheetRange}) could not be extracted.`
                );
            }
            const slicedPayload = JSON.stringify({
                Kind: 'SpreadsheetSlice',
                SheetID: spec.SheetID ?? null,
                ChartID: spec.SheetChartID ?? null,
                Range: spec.SheetRange ?? null,
                Columns: dataset.Columns,
                Rows: dataset.Rows
            });
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: true,
                Columns: dataset.Columns,
                Rows: dataset.Rows,
                TotalRowCount: dataset.Rows.length,
                ArtifactContent: slicedPayload,
                ArtifactType: resolvedType,
                ArtifactName: artifactRow.Name,
                ArtifactVersionNumber: versionRow?.VersionNumber ?? 1,
                CanEditArtifact: perms.CanEdit && !spec.VersionID
            };
        }

        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Live',
            Success: true,
            Columns: [
                { Name: 'ArtifactID', DisplayName: 'Artifact ID' },
                { Name: 'Name', DisplayName: 'Name' },
                { Name: 'Type', DisplayName: 'Type' },
                { Name: 'VersionNumber', DisplayName: 'Version' }
            ],
            Rows: [
                {
                    ArtifactID: artifactRow.ID,
                    Name: artifactRow.Name,
                    Type: artifactRow.Type,
                    VersionNumber: versionRow?.VersionNumber ?? 1
                }
            ],
            TotalRowCount: 1,
            ArtifactContent: versionRow?.Content ?? '',
            ArtifactType: artifactRow.Type || spec.ArtifactType,
            ArtifactName: artifactRow.Name,
            ArtifactVersionNumber: versionRow?.VersionNumber ?? 1,
            CanEditArtifact: perms.CanEdit && !spec.VersionID
        };
    }
}

/**
 * Segment produced when parsing a Markdown Document containing `:::mj-block` directives.
 */
export interface ParsedDocumentSegment {
    /** `'markdown'` for standard prose or `'mj-block'` for an embedded MJ live/frozen block. */
    Type: 'markdown' | 'mj-block';
    /** Raw Markdown text for `'markdown'` segments, or raw directive string for `'mj-block'`. */
    RawText: string;
    /** Parsed {@link DocumentBlockSpec} when `Type === 'mj-block'`. */
    BlockSpec?: DocumentBlockSpec;
    /** Line number (1-based) where the segment starts in the source Markdown. */
    StartLine: number;
    /** Line number (1-based) where the segment ends in the source Markdown. */
    EndLine: number;
}

/**
 * Central engine for validating, executing, freezing, unfreezing, and serializing
 * embedded MJ blocks (`EntityView`, `SavedQuery`, `DashboardPart`, `InteractiveComponent`, `Artifact`)
 * across MJ Docs, Slides, and Sheets.
 */
export class DocumentLiveBlockEngine extends BaseSingleton<DocumentLiveBlockEngine> {
    private _spreadsheetChartExtractor: SpreadsheetChartExtractorFn | null = null;
    private _spreadsheetChartExtractorAsync: SpreadsheetChartExtractorAsyncFn | null = null;
    private _spreadsheetXlsxChartExtractor: SpreadsheetXlsxChartExtractorFn | null = null;
    private _spreadsheetXlsxChartExtractorAsync: SpreadsheetXlsxChartExtractorAsyncFn | null = null;
    private _spreadsheetXlsxWorkbookExtractor: SpreadsheetXlsxWorkbookExtractorFn | null = null;
    private _spreadsheetXlsxWorkbookExtractorAsync: SpreadsheetXlsxWorkbookExtractorAsyncFn | null = null;
    private _artifactFileBytesLoader: ArtifactFileBytesLoaderFn | null = null;
    private _signingSecret: string | null = null;

    protected constructor() {
        super();
    }

    /** Returns the process-wide singleton instance of {@link DocumentLiveBlockEngine}. */
    public static get Instance(): DocumentLiveBlockEngine {
        return super.getInstance<DocumentLiveBlockEngine>();
    }

    /**
     * Configures an explicit server HMAC signing secret for {@link FreezeBlock},
     * {@link ComputeFrozenSnapshotHash}, and {@link ValidateFrozenBlockSnapshot} (`B7`).
     */
    public SetSigningSecret(secret: string | null): void {
        const trimmed = secret?.trim() || '';
        this._signingSecret = trimmed.length > 0 ? trimmed : null;
    }

    /**
     * Returns the explicitly configured server HMAC signing secret, if any (`B7`).
     */
    public GetSigningSecret(): string | null {
        return this._signingSecret;
    }

    /**
     * Resolves the active `>= 32`-byte HMAC signing secret using consistent `.trim() || ...` fallback
     * semantics across explicit secret, configured secret, `MJ_FROZEN_BLOCK_HMAC_SECRET`, and
     * `MJ_FROZEN_SNAPSHOT_SECRET` (`R5-8`).
     */
    public ResolveSigningSecret(explicitSecret?: string): string | null {
        return this.getSigningSecret(explicitSecret);
    }

    /**
     * Checks whether a valid `>= 32`-byte frozen-block HMAC signing secret is configured at startup (`E1` / `R5-8`),
     * using the exact same `.trim() || ...` resolution rules as runtime signing/verification so empty or
     * whitespace-only environment variables are treated identically as unset.
     */
    public CheckStartupSecrets(): {
        FrozenBlockSecretConfigured: boolean;
        Warnings: string[];
    } {
        const warnings: string[] = [];
        const secret = this.getSigningSecret();
        const frozenBlockSecretConfigured = secret !== null;
        if (!frozenBlockSecretConfigured) {
            warnings.push(
                '[DocumentLiveBlockEngine] Startup warning: MJ_FROZEN_BLOCK_HMAC_SECRET is unset or shorter than 32 UTF-8 bytes; frozen-snapshot signing is disabled until a >= 32-byte secret is configured.'
            );
        }
        return {
            FrozenBlockSecretConfigured: frozenBlockSecretConfigured,
            Warnings: warnings
        };
    }

    private getSigningSecret(explicitSecret?: string): string | null {
        return resolveFrozenSnapshotSigningSecret(explicitSecret);
    }

    /**
     * Registers the spreadsheet chart/range dataset extractor (`SpreadsheetEngine`), avoiding a circular
     * module import between `DocumentLiveBlockEngine` and `SpreadsheetEngine` (`D5`).
     */
    public RegisterSpreadsheetChartExtractor(fn: SpreadsheetChartExtractorFn): void {
        this._spreadsheetChartExtractor = fn;
    }

    /**
     * Registers an async worker-isolated spreadsheet chart/range dataset extractor (`R9-2`).
     */
    public RegisterSpreadsheetChartExtractorAsync(fn: SpreadsheetChartExtractorAsyncFn | null): void {
        this._spreadsheetChartExtractorAsync = fn;
    }

    /**
     * Invokes the registered spreadsheet chart/range dataset extractor if available (`D5`).
     */
    public ExtractSpreadsheetChartDataset(
        content: string,
        configuration: string | null,
        sheetId?: string,
        chartId?: string,
        sheetRange?: string
    ): SpreadsheetChartExtractResult | null {
        if (!this._spreadsheetChartExtractor) {
            return null;
        }
        return this._spreadsheetChartExtractor(content, configuration, sheetId, chartId, sheetRange);
    }

    /**
     * Async worker-isolated chart/range dataset extraction (`R9-2`).
     */
    public async ExtractSpreadsheetChartDatasetAsync(
        content: string,
        configuration: string | null,
        sheetId?: string,
        chartId?: string,
        sheetRange?: string,
        options?: { skipEvaluate?: boolean }
    ): Promise<SpreadsheetChartExtractResult | null> {
        if (this._spreadsheetChartExtractorAsync) {
            return this._spreadsheetChartExtractorAsync(content, configuration, sheetId, chartId, sheetRange, options);
        }
        return this.ExtractSpreadsheetChartDataset(content, configuration, sheetId, chartId, sheetRange);
    }

    /**
     * Registers a binary `.xlsx` chart/range dataset extractor (`SpreadsheetEngine`).
     */
    public RegisterSpreadsheetXlsxChartExtractor(fn: SpreadsheetXlsxChartExtractorFn | null): void {
        this._spreadsheetXlsxChartExtractor = fn;
    }

    /**
     * Registers an async binary `.xlsx` chart/range dataset extractor (`SpreadsheetEngine`).
     */
    public RegisterSpreadsheetXlsxChartExtractorAsync(fn: SpreadsheetXlsxChartExtractorAsyncFn | null): void {
        this._spreadsheetXlsxChartExtractorAsync = fn;
    }

    /**
     * Extracts a chart or range dataset from `.xlsx` binary bytes using the registered extractor.
     */
    public ExtractSpreadsheetXlsxChartDataset(
        bytes: Uint8Array | ArrayBuffer,
        configuration: string | null,
        sheetId?: string,
        chartId?: string,
        sheetRange?: string
    ): SpreadsheetChartExtractResult | null {
        if (!this._spreadsheetXlsxChartExtractor) {
            return null;
        }
        return this._spreadsheetXlsxChartExtractor(bytes, configuration, sheetId, chartId, sheetRange);
    }

    /**
     * Async worker-isolated extraction of a chart or range dataset from `.xlsx` bytes (`R6-1`).
     */
    public async ExtractSpreadsheetXlsxChartDatasetAsync(
        bytes: Uint8Array | ArrayBuffer,
        configuration: string | null,
        sheetId?: string,
        chartId?: string,
        sheetRange?: string
    ): Promise<SpreadsheetChartExtractResult | null> {
        if (this._spreadsheetXlsxChartExtractorAsync) {
            return this._spreadsheetXlsxChartExtractorAsync(bytes, configuration, sheetId, chartId, sheetRange);
        }
        return this.ExtractSpreadsheetXlsxChartDataset(bytes, configuration, sheetId, chartId, sheetRange);
    }

    /**
     * Registers a binary `.xlsx` workbook-JSON extractor (`SpreadsheetEngine`).
     */
    public RegisterSpreadsheetXlsxWorkbookExtractor(fn: SpreadsheetXlsxWorkbookExtractorFn | null): void {
        this._spreadsheetXlsxWorkbookExtractor = fn;
    }

    /**
     * Registers an async binary `.xlsx` workbook-JSON extractor (`SpreadsheetEngine`).
     */
    public RegisterSpreadsheetXlsxWorkbookExtractorAsync(fn: SpreadsheetXlsxWorkbookExtractorAsyncFn | null): void {
        this._spreadsheetXlsxWorkbookExtractorAsync = fn;
    }

    /**
     * Materializes serialized workbook JSON from `.xlsx` binary bytes using the registered extractor.
     */
    public ExtractSpreadsheetXlsxWorkbookJson(
        bytes: Uint8Array | ArrayBuffer,
        configuration: string | null
    ): string | null {
        if (!this._spreadsheetXlsxWorkbookExtractor) {
            return null;
        }
        return this._spreadsheetXlsxWorkbookExtractor(bytes, configuration);
    }

    /**
     * Async worker-isolated materialization of serialized workbook JSON from `.xlsx` bytes (`R6-1`).
     */
    public async ExtractSpreadsheetXlsxWorkbookJsonAsync(
        bytes: Uint8Array | ArrayBuffer,
        configuration: string | null
    ): Promise<string | null> {
        if (this._spreadsheetXlsxWorkbookExtractorAsync) {
            return this._spreadsheetXlsxWorkbookExtractorAsync(bytes, configuration);
        }
        return this.ExtractSpreadsheetXlsxWorkbookJson(bytes, configuration);
    }

    /**
     * Registers a host loader callback for `ContentMode = 'File'` binary artifact payloads (`MJ: Files`).
     */
    public RegisterArtifactFileBytesLoader(fn: ArtifactFileBytesLoaderFn | null): void {
        this._artifactFileBytesLoader = fn;
    }

    /**
     * Loads binary bytes for `fileId` via the registered host file-bytes loader, or `null` when unset.
     */
    public async LoadArtifactFileBytes(
        fileId: string,
        user: UserInfo,
        provider: IMetadataProvider
    ): Promise<Uint8Array | ArrayBuffer | null> {
        if (!this._artifactFileBytesLoader || !fileId) {
            return null;
        }
        return this._artifactFileBytesLoader(fileId, user, provider);
    }

    /**
     * Resolves the registered {@link BaseDocumentBlock} handler for `kind`.
     */
    public GetBlockHandler(kind: DocumentBlockKind): BaseDocumentBlock | null {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseDocumentBlock>(BaseDocumentBlock, kind);
        if (instance && instance.constructor !== BaseDocumentBlock) {
            return instance;
        }
        switch (kind) {
            case 'EntityView':
                return new EntityViewDocumentBlock();
            case 'SavedQuery':
                return new SavedQueryDocumentBlock();
            case 'DashboardPart':
                return new DashboardPartDocumentBlock();
            case 'InteractiveComponent':
                return new InteractiveComponentDocumentBlock();
            case 'Artifact':
                return new ArtifactDocumentBlock();
            default:
                return null;
        }
    }

    /**
     * Executes a {@link DocumentBlockSpec} as `user` with full RLS, FLS, and `IsServerSet` parameter protection.
     */
    public async ExecuteBlock(
        spec: DocumentBlockSpec,
        user: UserInfo,
        provider?: IMetadataProvider | null,
        serverParameters?: BlockRecord
    ): Promise<DocumentBlockExecutionResult> {
        if (!user) {
            return buildErrorResult(spec, 'Authenticated user context is required to execute a block.');
        }
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec, provider ?? Metadata.Provider, user);
        }
        const activeProvider = provider ?? Metadata.Provider;
        if (!activeProvider) {
            return buildErrorResult(spec, 'Metadata provider is not initialized.');
        }
        const handler = this.GetBlockHandler(spec.Kind);
        if (!handler) {
            return buildErrorResult(spec, `Unsupported block kind '${spec.Kind}'.`);
        }
        return await handler.Execute(spec, activeProvider, user, serverParameters);
    }

    /**
     * Freezes a live block into a point-in-time snapshot (`Mode = 'Frozen'`, `O5`).
     *
     * Requires `acknowledgeSecurityWarning === true` to confirm the user accepted the modal
     * warning that freezing bakes their currently visible rows into the artifact.
     */
    public async FreezeBlock(
        spec: DocumentBlockSpec,
        user: UserInfo,
        acknowledgeSecurityWarning: boolean,
        provider?: IMetadataProvider | null,
        signingSecret?: string,
        hostArtifactId?: string | null
    ): Promise<{ Success: boolean; UpdatedSpec?: DocumentBlockSpec; ErrorMessage?: string }> {
        if (!acknowledgeSecurityWarning) {
            return {
                Success: false,
                ErrorMessage:
                    'Freezing a live block requires explicit acknowledgment (acknowledgeSecurityWarning = true) because frozen data is visible to all readers of this artifact.'
            };
        }

        const liveSpec: DocumentBlockSpec = { ...spec, Mode: 'Live' };
        const result = await this.ExecuteBlock(liveSpec, user, provider);
        if (!result.Success) {
            return {
                Success: false,
                ErrorMessage: result.ErrorMessage || 'Cannot freeze block because live execution failed.'
            };
        }

        const resolvedEntityName = result.EntityName ?? spec.EntityName;
        const resolvedViewId = result.ViewID ?? spec.ViewID;
        const resolvedViewName = result.ViewName ?? spec.ViewName;
        const resolvedViewTypeId = result.ViewTypeID ?? spec.ViewTypeID;
        const resolvedViewTypeName = result.ViewTypeName ?? spec.ViewTypeName;
        const resolvedViewTypeOverride = result.ViewTypeOverride !== undefined ? result.ViewTypeOverride : spec.ViewTypeOverride;
        const resolvedDisplayState = result.DisplayState !== undefined ? result.DisplayState : spec.DisplayState;
        const resolvedEmbedDisplayMode: DocumentEmbedDisplayMode | undefined =
            spec.EmbedDisplayMode ?? (result.Kind === 'EntityView' ? 'snapshot' : undefined);

        const resolvedSpecForBinding: DocumentBlockSpec = {
            ...spec,
            ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
            ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
            ...(resolvedViewName ? { ViewName: resolvedViewName } : {})
        };
        const binding = BuildBlockIdentityBinding(resolvedSpecForBinding, hostArtifactId);

        const snapshotBase: FrozenBlockSnapshot = {
            FrozenAt: new Date().toISOString(),
            FrozenByUserID: user.ID,
            FrozenByUserName: user.Name || user.Email || user.ID,
            Columns: result.Columns,
            Rows: result.Rows,
            TotalRowCount: result.TotalRowCount,
            ArtifactContentSnapshot: result.ArtifactContent,
            ArtifactTypeSnapshot: result.ArtifactType,
            SecurityWarningAcknowledged: true,
            ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
            ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
            ...(resolvedViewName ? { ViewName: resolvedViewName } : {}),
            ...(resolvedViewTypeId ? { ViewTypeID: resolvedViewTypeId } : {}),
            ...(resolvedViewTypeName ? { ViewTypeName: resolvedViewTypeName } : {}),
            ...(resolvedViewTypeOverride !== undefined ? { ViewTypeOverride: resolvedViewTypeOverride } : {}),
            ...(resolvedDisplayState !== undefined ? { DisplayState: resolvedDisplayState } : {}),
            ...(resolvedEmbedDisplayMode ? { EmbedDisplayMode: resolvedEmbedDisplayMode } : {}),
            Binding: binding
        };
        const snapshot: FrozenBlockSnapshot = {
            ...snapshotBase,
            SnapshotContentHash: ComputeFrozenSnapshotHash(snapshotBase, signingSecret)
        };

        return {
            Success: true,
            UpdatedSpec: {
                ...spec,
                Mode: 'Frozen',
                ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
                ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
                ...(resolvedViewName ? { ViewName: resolvedViewName } : {}),
                ...(resolvedViewTypeId ? { ViewTypeID: resolvedViewTypeId } : {}),
                ...(resolvedViewTypeName ? { ViewTypeName: resolvedViewTypeName } : {}),
                ...(resolvedDisplayState !== undefined ? { DisplayState: resolvedDisplayState } : {}),
                FrozenSnapshot: snapshot
            }
        };
    }

    /**
     * Converts a frozen block back to `'Live'` mode, clearing its static `FrozenSnapshot`.
     */
    public UnfreezeBlock(spec: DocumentBlockSpec): DocumentBlockSpec {
        const copy: DocumentBlockSpec = {
            ...spec,
            Mode: 'Live'
        };
        delete copy.FrozenSnapshot;
        return copy;
    }

    /**
     * Serializes a {@link DocumentBlockSpec} into a canonical Markdown `:::mj-block` fenced directive.
     */
    public SerializeBlockToMarkdownDirective(spec: DocumentBlockSpec): string {
        const json = JSON.stringify(spec, null, 2);
        return `:::mj-block\n${json}\n:::`;
    }

    /**
     * Parses `<!-- mj-lock: owner-only -->` directives, `<!-- /mj-lock -->` spans, heading section locks,
     * and `"Locked": true` `:::mj-block` specs into 1-based {@link DocumentLockedRange} entries (`§6.2`).
     */
    public ParseDocumentLocks(markdown: string): DocumentLockedRange[] {
        const lines = (markdown ?? '').replace(/\r\n/g, '\n').split('\n');
        const locks: DocumentLockedRange[] = [];
        const lockDirectiveRe = /^\s*<!--\s*mj-lock\s*:\s*([a-zA-Z0-9_-]+)(?:\s+user=([^\s>]+))?\s*-->\s*$/i;
        const unlockDirectiveRe = /^\s*<!--\s*\/mj-lock\s*-->\s*$/i;
        const headingRe = /^(#{1,6})\s+([^\n]*)$/;
        const openFenceRe = /^\s*(`{3,}|~{3,})/;
        const advanceFenceState = (
            line: string,
            current: { char: '`' | '~'; len: number } | null
        ): { next: { char: '`' | '~'; len: number } | null; isFenceBoundary: boolean } => {
            const trimmed = line.trim();
            if (!current) {
                const m = openFenceRe.exec(trimmed);
                if (m) {
                    const ch = m[1][0] === '~' ? '~' : '`';
                    return { next: { char: ch, len: m[1].length }, isFenceBoundary: true };
                }
                return { next: null, isFenceBoundary: false };
            }
            const closeRe = new RegExp(`^\\s*${current.char}{${current.len},}\\s*$`);
            if (closeRe.test(trimmed)) {
                return { next: null, isFenceBoundary: true };
            }
            return { next: current, isFenceBoundary: false };
        };

        let inCodeFence: { char: '`' | '~'; len: number } | null = null;
        let i = 0;
        while (i < lines.length) {
            const fenceStep = advanceFenceState(lines[i], inCodeFence);
            inCodeFence = fenceStep.next;
            if (fenceStep.isFenceBoundary || inCodeFence) {
                i++;
                continue;
            }

            const match = lockDirectiveRe.exec(lines[i]);
            if (!match) {
                i++;
                continue;
            }

            const rawScope = match[1].toLowerCase();
            const scope: DocumentLockScope = rawScope === 'editors-allowed' ? 'editors-allowed' : 'owner-only';
            const lockedByUserId = match[2]?.trim() || undefined;
            const startLine = i + 1;

            // Check if there is a closing <!-- /mj-lock --> ahead (ignoring code fences)
            let explicitCloseIdx = -1;
            let scanFence: { char: '`' | '~'; len: number } | null = null;
            for (let j = i + 1; j < lines.length; j++) {
                const innerStep = advanceFenceState(lines[j], scanFence);
                scanFence = innerStep.next;
                if (innerStep.isFenceBoundary || scanFence) {
                    continue;
                }
                if (unlockDirectiveRe.test(lines[j])) {
                    explicitCloseIdx = j;
                    break;
                }
            }
            if (explicitCloseIdx >= 0) {
                locks.push({
                    StartLine: startLine,
                    EndLine: explicitCloseIdx + 1,
                    Scope: scope,
                    LockedByUserID: lockedByUserId,
                    Kind: 'fenced',
                    Label: `lines ${startLine}-${explicitCloseIdx + 1}`
                });
                i = explicitCloseIdx + 1;
                continue;
            }

            // Otherwise check next non-empty line: heading -> lock entire section; :::mj-block -> lock block
            let nextIdx = i + 1;
            while (nextIdx < lines.length && lines[nextIdx].trim() === '') {
                nextIdx++;
            }
            const nextLine = nextIdx < lines.length ? lines[nextIdx] : '';
            const headingMatch = headingRe.exec(nextLine);
            if (headingMatch) {
                const headingLevel = headingMatch[1].length;
                let endIdx = lines.length - 1;
                let headingFence: { char: '`' | '~'; len: number } | null = null;
                for (let j = nextIdx + 1; j < lines.length; j++) {
                    const innerStep = advanceFenceState(lines[j], headingFence);
                    headingFence = innerStep.next;
                    if (innerStep.isFenceBoundary || headingFence) {
                        continue;
                    }
                    const h = headingRe.exec(lines[j]);
                    if (h && h[1].length <= headingLevel) {
                        endIdx = j - 1;
                        break;
                    }
                }
                locks.push({
                    StartLine: startLine,
                    EndLine: endIdx + 1,
                    Scope: scope,
                    LockedByUserID: lockedByUserId,
                    Kind: 'heading',
                    Label: headingMatch[2].trim()
                });
                i = endIdx + 1;
                continue;
            }

            if (nextLine.trim().startsWith(':::mj-block')) {
                let endIdx = nextIdx;
                let blockFence: { char: '`' | '~'; len: number } | null = null;
                for (let j = nextIdx + 1; j < lines.length; j++) {
                    const innerStep = advanceFenceState(lines[j], blockFence);
                    blockFence = innerStep.next;
                    if (innerStep.isFenceBoundary || blockFence) {
                        continue;
                    }
                    if (lines[j].trim() === ':::') {
                        endIdx = j;
                        break;
                    }
                }
                locks.push({
                    StartLine: startLine,
                    EndLine: endIdx + 1,
                    Scope: scope,
                    LockedByUserID: lockedByUserId,
                    Kind: 'block',
                    Label: `block at line ${nextIdx + 1}`
                });
                i = endIdx + 1;
                continue;
            }

            // Fallback: single-line / trailing paragraph lock
            locks.push({
                StartLine: startLine,
                EndLine: Math.min(lines.length, nextIdx + 1),
                Scope: scope,
                LockedByUserID: lockedByUserId,
                Kind: 'fenced',
                Label: `line ${startLine}`
            });
            i = Math.max(i + 1, nextIdx + 1);
        }

        // Also detect JSON-level `"Locked": true` inside :::mj-block segments
        const segments = this.ParseMarkdownDirectives(markdown);
        for (const seg of segments) {
            if (seg.Type === 'mj-block' && seg.BlockSpec?.Locked) {
                const alreadyCovered = locks.some(
                    (l) => seg.StartLine >= l.StartLine && seg.EndLine <= l.EndLine
                );
                if (!alreadyCovered) {
                    locks.push({
                        StartLine: seg.StartLine,
                        EndLine: seg.EndLine,
                        Scope: 'owner-only',
                        LockedByUserID: seg.BlockSpec.LockedByUserID,
                        Kind: 'block',
                        Label: seg.BlockSpec.Title || seg.BlockSpec.BlockID
                    });
                }
            }
        }

        return locks;
    }

    /**
     * Checks whether a given actor can edit a parsed {@link DocumentLockedRange}.
     */
    public CanActorEditLockedRange(
        lock: DocumentLockedRange,
        actorUserId?: string | null,
        ownerUserId?: string | null,
        isEditor = false
    ): boolean {
        const actor = (actorUserId ?? '').trim();
        if (actor && ownerUserId && UUIDsEqual(actor, ownerUserId)) {
            return true;
        }
        if (actor && lock.LockedByUserID && UUIDsEqual(actor, lock.LockedByUserID)) {
            return true;
        }
        if (lock.Scope === 'editors-allowed' && isEditor) {
            return true;
        }
        return false;
    }

    /**
     * Verifies that an edit transitioning `originalMarkdown` -> `nextMarkdown` does not alter
     * any locked section or strip any `<!-- mj-lock -->` marker without owner permission (`§6.2`).
     */
    public ValidateDocumentEditAgainstLocks(
        originalMarkdown: string,
        nextMarkdown: string,
        actorUserId?: string | null,
        ownerUserId?: string | null,
        isEditor = false
    ): { Allowed: boolean; ViolationReason?: string; ViolatedLock?: DocumentLockedRange } {
        const originalLocks = this.ParseDocumentLocks(originalMarkdown);
        if (originalLocks.length === 0) {
            return { Allowed: true };
        }

        const origLines = (originalMarkdown ?? '').replace(/\r\n/g, '\n').split('\n');
        const nextNormalized = (nextMarkdown ?? '').replace(/\r\n/g, '\n');
        const nextLines = nextNormalized.split('\n');
        const nextLocks = this.ParseDocumentLocks(nextNormalized);

        // Enforce ordered 1-to-1 multiplicity matching so duplicate locked sections cannot be
        // removed, reordered, or stripped of lock directives/scope.
        let searchFromIdx = 0;
        for (const lock of originalLocks) {
            if (this.CanActorEditLockedRange(lock, actorUserId, ownerUserId, isEditor)) {
                continue;
            }
            const lockedSlice = origLines.slice(lock.StartLine - 1, lock.EndLine).join('\n');
            let matchedIdx = -1;
            for (let k = searchFromIdx; k < nextLocks.length; k++) {
                const nl = nextLocks[k];
                if (
                    nl.Kind !== lock.Kind ||
                    nl.Scope !== lock.Scope ||
                    !UUIDsEqual(nl.LockedByUserID ?? null, lock.LockedByUserID ?? null)
                ) {
                    continue;
                }
                const nlSlice = nextLines.slice(nl.StartLine - 1, nl.EndLine).join('\n');
                if (nlSlice === lockedSlice) {
                    matchedIdx = k;
                    break;
                }
            }
            if (matchedIdx < 0) {
                return {
                    Allowed: false,
                    ViolationReason: `Cannot modify, reorder, or unlock protected region '${lock.Label}' (${lock.Scope}).`,
                    ViolatedLock: lock
                };
            }
            searchFromIdx = matchedIdx + 1;
        }

        return { Allowed: true };
    }

    /**
     * Toggles `<!-- mj-lock: owner-only -->` immediately above a 1-based heading line in Markdown (`§6.2`).
     * Removing an existing lock requires `CanActorEditLockedRange` permission (throws on unauthorized removal).
     */
    public ToggleHeadingLockInMarkdown(
        markdown: string,
        headingLineNumber: number,
        locked: boolean,
        actorUserId?: string,
        ownerUserId?: string,
        isEditor = false
    ): string {
        const lines = (markdown ?? '').replace(/\r\n/g, '\n').split('\n');
        const idx = headingLineNumber - 1;
        if (idx < 0 || idx >= lines.length) {
            return markdown;
        }
        const lockRe = /^\s*<!--\s*mj-lock\s*:/i;
        const prevIsLock = idx > 0 && lockRe.test(lines[idx - 1]);
        if (locked && !prevIsLock) {
            const directive = actorUserId
                ? `<!-- mj-lock: owner-only user=${actorUserId} -->`
                : '<!-- mj-lock: owner-only -->';
            lines.splice(idx, 0, directive);
        } else if (!locked && prevIsLock) {
            const existingLocks = this.ParseDocumentLocks(markdown);
            const targetLock =
                existingLocks.find((l) => l.StartLine === idx) ??
                existingLocks.find((l) => headingLineNumber >= l.StartLine && headingLineNumber <= l.EndLine);
            if (targetLock && !this.CanActorEditLockedRange(targetLock, actorUserId, ownerUserId, isEditor)) {
                throw new Error(
                    `Unauthorized: user cannot remove lock on '${targetLock.Label}' (${targetLock.Scope}).`
                );
            }
            lines.splice(idx - 1, 1);
        }
        return lines.join('\n');
    }

    /**
     * Parses structured comment/suggestion anchor metadata across Markdown, Spreadsheet,
     * Presentation, and Whiteboard artifacts (`NW-3`).
     */
    public ParseArtifactCommentAnchor(raw: BlockRecord | string | null | undefined): ArtifactCommentAnchor | null {
        if (!raw) {
            return null;
        }
        let parsed: BlockRecord | null = null;
        if (typeof raw === 'string') {
            try {
                const candidate = JSON.parse(raw) as BlockDataValue;
                if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
                    parsed = candidate as BlockRecord;
                }
            } catch {
                return null;
            }
        } else if (typeof raw === 'object' && !Array.isArray(raw)) {
            parsed = raw;
        }
        if (!parsed) {
            return null;
        }
        const rawDomain = typeof parsed.Domain === 'string' ? parsed.Domain : typeof parsed.domain === 'string' ? parsed.domain : '';
        const domainLower = rawDomain.trim().toLowerCase();
        if (domainLower !== 'doc' && domainLower !== 'sheet' && domainLower !== 'slide' && domainLower !== 'whiteboard') {
            return null;
        }
        const readStr = (pascal: string, camel: string): string | undefined => {
            const val = parsed![pascal] ?? parsed![camel];
            return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
        };
        return {
            Domain: domainLower,
            SegmentID: readStr('SegmentID', 'segmentId'),
            BlockID: readStr('BlockID', 'blockId'),
            SheetID: readStr('SheetID', 'sheetId'),
            Range: readStr('Range', 'range'),
            SlideID: readStr('SlideID', 'slideId'),
            RegionID: readStr('RegionID', 'regionId')
        };
    }

    /**
     * Parses a Markdown document into alternating `'markdown'` prose segments and `'mj-block'`
     * embedded block segments.
     *
     * Respects fenced code blocks (` ``` ` / ` ~~~ ` of length >= 3) so example `:::mj-block`
     * snippets inside code fences are never parsed as live directives, and treats unterminated
     * `:::mj-block` fences as plain `'markdown'` without fabricating a closing `:::` (`D6`).
     */
    public ParseMarkdownDirectives(markdown: string): ParsedDocumentSegment[] {
        const lines = (markdown ?? '').split(/\r?\n/);
        const segments: ParsedDocumentSegment[] = [];
        let proseLines: string[] = [];
        let proseStartLine = 1;
        let activeFenceChar: '`' | '~' | null = null;
        let activeFenceLen = 0;

        let i = 0;
        while (i < lines.length) {
            const rawLine = lines[i];
            const trimmed = rawLine.trim();

            if (activeFenceChar !== null) {
                if (proseLines.length === 0) {
                    proseStartLine = i + 1;
                }
                proseLines.push(rawLine);
                const closeFenceMatch = /^\s*(`{3,}|~{3,})\s*$/.exec(rawLine);
                if (
                    closeFenceMatch &&
                    closeFenceMatch[1][0] === activeFenceChar &&
                    closeFenceMatch[1].length >= activeFenceLen
                ) {
                    activeFenceChar = null;
                    activeFenceLen = 0;
                }
                i++;
                continue;
            }

            const openFenceMatch = /^\s*(`{3,}|~{3,})/.exec(rawLine);
            if (openFenceMatch) {
                activeFenceChar = openFenceMatch[1][0] as '`' | '~';
                activeFenceLen = openFenceMatch[1].length;
                if (proseLines.length === 0) {
                    proseStartLine = i + 1;
                }
                proseLines.push(rawLine);
                i++;
                continue;
            }

            if (trimmed === ':::mj-block' || trimmed.startsWith(':::mj-block ')) {
                // Scan ahead to verify a matching closing ':::' exists before EOF
                let closeIdx = i + 1;
                while (closeIdx < lines.length && lines[closeIdx].trim() !== ':::') {
                    closeIdx++;
                }

                // Unterminated :::mj-block reaching EOF: emit raw lines verbatim as markdown without fabricating ':::'
                if (closeIdx >= lines.length) {
                    if (proseLines.length === 0) {
                        proseStartLine = i + 1;
                    }
                    while (i < lines.length) {
                        proseLines.push(lines[i]);
                        i++;
                    }
                    break;
                }

                if (proseLines.length > 0) {
                    segments.push({
                        Type: 'markdown',
                        RawText: proseLines.join('\n'),
                        StartLine: proseStartLine,
                        EndLine: i
                    });
                    proseLines = [];
                }

                const blockStartLine = i + 1;
                const blockJsonLines = lines.slice(i + 1, closeIdx);
                const blockEndLine = closeIdx + 1;
                const rawJson = blockJsonLines.join('\n').trim();
                let parsedSpec: DocumentBlockSpec | undefined;
                try {
                    const candidate = JSON.parse(rawJson) as DocumentBlockSpec;
                    if (candidate && typeof candidate === 'object' && candidate.BlockID && candidate.Kind) {
                        parsedSpec = candidate;
                    }
                } catch {
                    parsedSpec = undefined;
                }
                const rawDirective = [rawLine, ...blockJsonLines, lines[closeIdx]].join('\n');
                if (parsedSpec) {
                    segments.push({
                        Type: 'mj-block',
                        RawText: rawDirective,
                        BlockSpec: parsedSpec,
                        StartLine: blockStartLine,
                        EndLine: blockEndLine
                    });
                } else {
                    segments.push({
                        Type: 'markdown',
                        RawText: rawDirective,
                        StartLine: blockStartLine,
                        EndLine: blockEndLine
                    });
                }
                i = closeIdx + 1;
                proseStartLine = i + 1;
            } else {
                if (proseLines.length === 0) {
                    proseStartLine = i + 1;
                }
                proseLines.push(rawLine);
                i++;
            }
        }

        if (proseLines.length > 0) {
            segments.push({
                Type: 'markdown',
                RawText: proseLines.join('\n'),
                StartLine: proseStartLine,
                EndLine: lines.length
            });
        }

        return segments;
    }

    /**
     * Replaces or deletes an embedded `:::mj-block` in `markdown` by `blockId`.
     */
    public UpdateBlockInMarkdown(
        markdown: string,
        blockId: string,
        updatedSpec: DocumentBlockSpec | null
    ): { Found: boolean; Markdown: string } {
        const segments = this.ParseMarkdownDirectives(markdown);
        let found = false;
        const outputParts: string[] = [];

        for (const seg of segments) {
            if (seg.Type === 'mj-block' && seg.BlockSpec && seg.BlockSpec.BlockID === blockId) {
                found = true;
                if (updatedSpec) {
                    outputParts.push(this.SerializeBlockToMarkdownDirective(updatedSpec));
                }
            } else {
                outputParts.push(seg.RawText);
            }
        }

        return {
            Found: found,
            Markdown: outputParts.join('\n')
        };
    }

    /**
     * Validates an `EntityView` `ExtraFilter` predicate against SQL injection, disallowed SQL globals/functions
     * (on either side of an operator), reserved niladic SQL keywords (`R8-5`), and optional entity/FLS field allowlists.
     */
    public ValidateExtraFilter(
        extraFilter: string,
        entityInfo?: EntityInfo,
        deniedFields: ReadonlySet<string> = new Set<string>()
    ): { Valid: boolean; ErrorMessage?: string } {
        return validateEntityViewExtraFilter(extraFilter, entityInfo, deniedFields);
    }

    /**
     * Validates an `EntityView` `OrderBy` clause against SQL injection, reserved unbracketed niladic SQL keywords
     * (`USER`, `CURRENT_USER`, `SESSION_USER`, `SYSTEM_USER`), and entity/FLS field allowlists (`R8-5`).
     */
    public ValidateOrderBy(
        orderBy: string,
        entityInfo: EntityInfo,
        deniedFields: ReadonlySet<string> = new Set<string>()
    ): { Valid: boolean; ErrorMessage?: string } {
        return validateEntityViewOrderBy(orderBy, entityInfo, deniedFields);
    }

    /**
     * Builds the single canonical deterministic payload string signed by {@link ComputeFrozenSnapshotHash}.
     */
    public BuildFrozenSnapshotCanonicalPayload(snap: FrozenSnapshotHashablePayload): string {
        return BuildFrozenSnapshotCanonicalPayload(snap);
    }

    /**
     * Builds the canonical SHA-256 verification cache key covering every HMAC-signed snapshot field,
     * its signature, and the outer block identity binding.
     */
    public BuildFrozenSnapshotCacheKey(
        spec: FrozenSnapshotCacheKeySpec,
        hostArtifactId?: string | null,
        explicitSnapshot?: FrozenBlockSnapshot | null
    ): string {
        return BuildFrozenSnapshotCacheKey(spec, hostArtifactId, explicitSnapshot);
    }

    /**
     * Projects a frozen snapshot's columns and rows through viewer-scoped FLS.
     * Resolves entity metadata exclusively from authenticated snapshot identity (`snap.EntityName`),
     * rejects conflicting outer metadata, and fails closed (returning empty `Columns` and `Rows`)
     * whenever FLS projection cannot be established for an entity-backed block.
     */
    public ProjectFrozenSnapshotForViewer(
        spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'>,
        viewerUser: UserInfo | null | undefined,
        provider?: IMetadataProvider | null
    ): FrozenSnapshotViewerProjection {
        const snap = spec.FrozenSnapshot;
        if (!snap) {
            return {
                Allowed: false,
                Snapshot: null,
                Columns: [],
                Rows: [],
                ErrorMessage: 'Frozen block is missing a valid FrozenSnapshot payload.'
            };
        }
        const activeProvider = provider ?? Metadata.Provider;
        const projected = scrubFrozenSnapshotForViewer(snap, spec, activeProvider, viewerUser ?? undefined);
        if (!projected.Allowed) {
            return {
                Allowed: false,
                Snapshot: {
                    ...snap,
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0
                },
                Columns: [],
                Rows: [],
                ErrorMessage: projected.ErrorMessage
            };
        }
        return {
            Allowed: true,
            Snapshot: {
                ...snap,
                Columns: projected.Columns,
                Rows: projected.Rows
            },
            Columns: projected.Columns,
            Rows: projected.Rows
        };
    }
}

/**
 * Validates the structure, security acknowledgement, and HMAC-SHA256 signature of a {@link FrozenBlockSnapshot} (`B7`).
 */
export function ValidateFrozenBlockSnapshot(
    snap: FrozenBlockSnapshot | null | undefined,
    signingSecret?: string,
    expectedBinding?: FrozenSnapshotIdentityBinding
): {
    Valid: boolean;
    SnapshotVerified: boolean;
    ErrorMessage?: string;
} {
    if (!snap || typeof snap !== 'object') {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Frozen block is missing a valid FrozenSnapshot payload.'
        };
    }
    if (snap.SecurityWarningAcknowledged !== true) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage:
                'Security violation: Frozen block snapshots require explicit acknowledgement of the RLS/FLS security warning (SecurityWarningAcknowledged: true).'
        };
    }
    if (typeof snap.FrozenByUserID !== 'string' || snap.FrozenByUserID.trim().length === 0) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Invalid FrozenSnapshot: FrozenByUserID is required.'
        };
    }
    if (
        typeof snap.FrozenAt !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T/.test(snap.FrozenAt.trim()) ||
        Number.isNaN(Date.parse(snap.FrozenAt))
    ) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Invalid FrozenSnapshot: FrozenAt must be a valid ISO 8601 timestamp.'
        };
    }
    if (!Array.isArray(snap.Columns) || !Array.isArray(snap.Rows)) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Invalid FrozenSnapshot: Columns and Rows must be arrays.'
        };
    }

    const secret = resolveFrozenSnapshotSigningSecret(signingSecret);
    if (!secret) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage:
                'Cannot verify FrozenSnapshot HMAC signature: MJ_FROZEN_BLOCK_HMAC_SECRET is not configured or shorter than 32 bytes.'
        };
    }

    if (
        typeof snap.SnapshotContentHash !== 'string' ||
        !snap.SnapshotContentHash.startsWith('hmac-sha256:')
    ) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'FrozenSnapshot HMAC signature is required when a signing secret is configured.'
        };
    }

    const expectedHash = ComputeFrozenSnapshotHash(snap, secret);
    const snapshotVerified = constantTimeStringEqual(snap.SnapshotContentHash, expectedHash);
    if (!snapshotVerified) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'FrozenSnapshot HMAC verification failed: snapshot payload may have been tampered.'
        };
    }

    if (expectedBinding) {
        const normExpected = NormalizeFrozenSnapshotIdentityBinding(expectedBinding);
        const normActual = NormalizeFrozenSnapshotIdentityBinding(snap.Binding);
        if (normExpected) {
            if (!normActual) {
                return {
                    Valid: false,
                    SnapshotVerified: false,
                    ErrorMessage: 'FrozenSnapshot is missing required identity Binding metadata.'
                };
            }
            if (normExpected.ArtifactID) {
                if (!normActual.ArtifactID || !UUIDsEqual(normExpected.ArtifactID, normActual.ArtifactID)) {
                    return {
                        Valid: false,
                        SnapshotVerified: false,
                        ErrorMessage: 'FrozenSnapshot ArtifactID binding mismatch.'
                    };
                }
            }
            if (normExpected.BlockID && normActual.BlockID !== normExpected.BlockID) {
                return {
                    Valid: false,
                    SnapshotVerified: false,
                    ErrorMessage: 'FrozenSnapshot BlockID binding mismatch.'
                };
            }
            if (normExpected.Kind && normActual.Kind !== normExpected.Kind) {
                return {
                    Valid: false,
                    SnapshotVerified: false,
                    ErrorMessage: 'FrozenSnapshot Kind binding mismatch.'
                };
            }
            if (!isCompatibleSourceTargetID(normExpected, normActual, snap)) {
                return {
                    Valid: false,
                    SnapshotVerified: false,
                    ErrorMessage: 'FrozenSnapshot SourceTargetID binding mismatch.'
                };
            }
        }
    }

    return {
        Valid: true,
        SnapshotVerified: true
    };
}

/**
 * Subset of {@link FrozenBlockSnapshot} fields covered by the canonical HMAC-SHA256 payload.
 */
export type FrozenSnapshotHashablePayload = Pick<
    FrozenBlockSnapshot,
    | 'FrozenAt'
    | 'FrozenByUserID'
    | 'FrozenByUserName'
    | 'Columns'
    | 'Rows'
    | 'TotalRowCount'
    | 'ArtifactContentSnapshot'
    | 'ArtifactTypeSnapshot'
    | 'SecurityWarningAcknowledged'
    | 'EntityName'
    | 'ViewID'
    | 'ViewName'
    | 'ViewTypeID'
    | 'ViewTypeName'
    | 'ViewTypeOverride'
    | 'DisplayState'
    | 'EmbedDisplayMode'
    | 'Binding'
>;

/**
 * Subset of {@link DocumentBlockSpec} fields covered by {@link BuildFrozenSnapshotCacheKey}.
 */
export type FrozenSnapshotCacheKeySpec = Pick<
    DocumentBlockSpec,
    | 'BlockID'
    | 'Kind'
    | 'EntityName'
    | 'ViewID'
    | 'ViewName'
    | 'ViewTypeID'
    | 'ViewTypeName'
    | 'ViewTypeOverride'
    | 'DisplayState'
    | 'EmbedDisplayMode'
    | 'QueryID'
    | 'QueryName'
    | 'DashboardID'
    | 'DashboardName'
    | 'ComponentID'
    | 'ComponentName'
    | 'ArtifactID'
    | 'FrozenSnapshot'
> & {
    SourceType?: string;
    SourceID?: string;
};

/**
 * Builds the single canonical deterministic payload string signed by {@link ComputeFrozenSnapshotHash}
 * and reused by browser verification caching ({@link BuildFrozenSnapshotCacheKey}).
 */
export function BuildFrozenSnapshotCanonicalPayload(snap: FrozenSnapshotHashablePayload): string {
    const normalizedBinding = NormalizeFrozenSnapshotIdentityBinding(snap.Binding);
    return canonicalizeForHash({
        FrozenAt: snap.FrozenAt,
        FrozenByUserID: snap.FrozenByUserID,
        FrozenByUserName: snap.FrozenByUserName ?? null,
        Columns: snap.Columns,
        Rows: snap.Rows,
        TotalRowCount: snap.TotalRowCount,
        ArtifactContentSnapshot: snap.ArtifactContentSnapshot ?? null,
        ArtifactTypeSnapshot: snap.ArtifactTypeSnapshot ?? null,
        SecurityWarningAcknowledged: snap.SecurityWarningAcknowledged === true,
        ...(snap.EntityName !== undefined ? { EntityName: snap.EntityName } : {}),
        ...(snap.ViewID !== undefined ? { ViewID: snap.ViewID } : {}),
        ...(snap.ViewName !== undefined ? { ViewName: snap.ViewName } : {}),
        ...(snap.ViewTypeID !== undefined ? { ViewTypeID: snap.ViewTypeID } : {}),
        ...(snap.ViewTypeName !== undefined ? { ViewTypeName: snap.ViewTypeName } : {}),
        ...(snap.ViewTypeOverride !== undefined ? { ViewTypeOverride: snap.ViewTypeOverride } : {}),
        ...(snap.DisplayState !== undefined ? { DisplayState: snap.DisplayState } : {}),
        ...(snap.EmbedDisplayMode !== undefined ? { EmbedDisplayMode: snap.EmbedDisplayMode } : {}),
        ...(normalizedBinding ? { Binding: normalizedBinding } : {})
    });
}

/**
 * Builds a deterministic SHA-256 verification cache key over EVERY HMAC-signed snapshot field
 * (via {@link BuildFrozenSnapshotCanonicalPayload}), the snapshot signature, and the block's
 * expected identity binding and presentation metadata.
 *
 * Modifying any signed or identity-bound field produces a distinct cache key so the browser
 * never reuses a stale verification verdict for a modified snapshot.
 */
export function BuildFrozenSnapshotCacheKey(
    spec: FrozenSnapshotCacheKeySpec,
    hostArtifactId?: string | null,
    explicitSnapshot?: FrozenBlockSnapshot | null
): string {
    const snap = explicitSnapshot ?? spec.FrozenSnapshot;
    if (!snap) {
        return '';
    }
    const canonicalPayload = BuildFrozenSnapshotCanonicalPayload(snap);
    const expectedBinding = BuildBlockIdentityBinding(spec, hostArtifactId);
    const envelope = canonicalizeForHash({
        CanonicalPayload: canonicalPayload,
        SnapshotContentHash: snap.SnapshotContentHash ?? '',
        ExpectedBinding: expectedBinding,
        SpecBlockID: spec.BlockID,
        SpecKind: spec.Kind,
        SpecSourceType: spec.SourceType ?? null,
        SpecSourceID: spec.SourceID ? NormalizeUUID(spec.SourceID) : null,
        SpecEntityName: spec.EntityName ?? null,
        SpecViewID: spec.ViewID ? NormalizeUUID(spec.ViewID) : null,
        SpecViewName: spec.ViewName ?? null,
        SpecViewTypeID: spec.ViewTypeID ? NormalizeUUID(spec.ViewTypeID) : null,
        SpecViewTypeName: spec.ViewTypeName ?? null,
        SpecViewTypeOverride: spec.ViewTypeOverride ?? null,
        SpecDisplayState: spec.DisplayState ?? null,
        SpecEmbedDisplayMode: spec.EmbedDisplayMode ?? null,
        SpecQueryID: spec.QueryID ? NormalizeUUID(spec.QueryID) : null,
        SpecQueryName: spec.QueryName ?? null,
        SpecArtifactID: spec.ArtifactID ? NormalizeUUID(spec.ArtifactID) : null,
        SpecComponentID: spec.ComponentID ? NormalizeUUID(spec.ComponentID) : null,
        SpecDashboardID: spec.DashboardID ? NormalizeUUID(spec.DashboardID) : null
    });
    const digest = sha256Bytes(utf8EncodeBytes(envelope));
    const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${spec.BlockID}:sha256:${hex}`;
}

/**
 * Computes an HMAC-SHA256 signature (`'hmac-sha256:<hex>'`) over the canonical payload of a
 * {@link FrozenBlockSnapshot}, including `FrozenByUserName` (`B7`) and optional identity `Binding` (`S3`).
 */
export function ComputeFrozenSnapshotHash(
    snap: FrozenSnapshotHashablePayload,
    signingSecret?: string
): string {
    const secret = resolveFrozenSnapshotSigningSecret(signingSecret);
    if (!secret) {
        throw new Error(
            'MJ_FROZEN_BLOCK_HMAC_SECRET (>= 32 bytes) must be configured on the server before signing or verifying frozen block snapshots.'
        );
    }
    const payload = BuildFrozenSnapshotCanonicalPayload(snap);
    return `hmac-sha256:${hmacSha256HexUtf8(secret, payload)}`;
}

const MIN_FROZEN_SNAPSHOT_SECRET_BYTES = 32;

/**
 * Pure-ECMAScript WHATWG-compliant UTF-8 encoder fallback for bare VMs without `TextEncoder` or `Buffer`.
 * Replaces any lone high or low UTF-16 surrogate with `0xEF 0xBF 0xBD` (`U+FFFD`).
 */
export function EncodeDocumentUtf8Fallback(str: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code < 0x80) {
            out.push(code);
        } else if (code < 0x800) {
            out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        } else if (code >= 0xd800 && code <= 0xdbff) {
            if (i + 1 < str.length) {
                const next = str.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) {
                    const cp = 0x10000 + (((code & 0x3ff) << 10) | (next & 0x3ff));
                    out.push(
                        0xf0 | (cp >> 18),
                        0x80 | ((cp >> 12) & 0x3f),
                        0x80 | ((cp >> 6) & 0x3f),
                        0x80 | (cp & 0x3f)
                    );
                    i++;
                    continue;
                }
            }
            out.push(0xef, 0xbf, 0xbd);
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            out.push(0xef, 0xbf, 0xbd);
        } else {
            out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        }
    }
    return new Uint8Array(out);
}

/**
 * Pure-ECMAScript WHATWG §8.1.1 UTF-8 decoder fallback (`fatal: false`) for bare VMs without `TextDecoder` or `Buffer`.
 * Validates continuation bytes, rejects overlongs, UTF-16 surrogates, and `> U+10FFFF`, emitting `\uFFFD` per
 * invalid maximal subpart without consuming valid follow bytes.
 */
export function DecodeDocumentUtf8Fallback(bytes: Uint8Array): string {
    const chunks: string[] = [];
    let chunk = '';
    let codePoint = 0;
    let bytesSeen = 0;
    let bytesNeeded = 0;
    let lowerBoundary = 0x80;
    let upperBoundary = 0xbf;

    for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i];
        if (bytesNeeded === 0) {
            if (byte <= 0x7f) {
                chunk += String.fromCharCode(byte);
            } else if (byte >= 0xc2 && byte <= 0xdf) {
                bytesNeeded = 1;
                codePoint = byte & 0x1f;
            } else if (byte >= 0xe0 && byte <= 0xef) {
                if (byte === 0xe0) lowerBoundary = 0xa0;
                else if (byte === 0xed) upperBoundary = 0x9f;
                bytesNeeded = 2;
                codePoint = byte & 0x0f;
            } else if (byte >= 0xf0 && byte <= 0xf4) {
                if (byte === 0xf0) lowerBoundary = 0x90;
                else if (byte === 0xf4) upperBoundary = 0x8f;
                bytesNeeded = 3;
                codePoint = byte & 0x07;
            } else {
                chunk += '\ufffd';
            }
        } else if (byte < lowerBoundary || byte > upperBoundary) {
            codePoint = 0;
            bytesNeeded = 0;
            bytesSeen = 0;
            lowerBoundary = 0x80;
            upperBoundary = 0xbf;
            chunk += '\ufffd';
            i--;
        } else {
            lowerBoundary = 0x80;
            upperBoundary = 0xbf;
            codePoint = (codePoint << 6) | (byte & 0x3f);
            bytesSeen++;
            if (bytesSeen === bytesNeeded) {
                chunk += codePoint <= 0xffff ? String.fromCharCode(codePoint) : String.fromCodePoint(codePoint);
                codePoint = 0;
                bytesNeeded = 0;
                bytesSeen = 0;
            }
        }
        if (chunk.length >= 8192) {
            chunks.push(chunk);
            chunk = '';
        }
    }
    if (bytesNeeded !== 0) {
        chunk += '\ufffd';
    }
    if (chunk.length > 0) {
        chunks.push(chunk);
    }
    return chunks.join('');
}

function utf8EncodeBytes(str: string): Uint8Array {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(str);
    }
    if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(str, 'utf8'));
    }
    return EncodeDocumentUtf8Fallback(str);
}

function resolveFrozenSnapshotSigningSecret(explicitSecret?: string): string | null {
    const explicitTrimmed = explicitSecret?.trim() || '';
    if (explicitTrimmed.length > 0) {
        return utf8EncodeBytes(explicitTrimmed).length >= MIN_FROZEN_SNAPSHOT_SECRET_BYTES ? explicitTrimmed : null;
    }
    const configuredTrimmed = DocumentLiveBlockEngine.Instance.GetSigningSecret()?.trim() || '';
    if (configuredTrimmed.length > 0) {
        return utf8EncodeBytes(configuredTrimmed).length >= MIN_FROZEN_SNAPSHOT_SECRET_BYTES ? configuredTrimmed : null;
    }
    const env =
        typeof globalThis !== 'undefined' && 'process' in globalThis
            ? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
            : undefined;
    const candidate = env?.MJ_FROZEN_BLOCK_HMAC_SECRET?.trim() || env?.MJ_FROZEN_SNAPSHOT_SECRET?.trim() || '';
    if (utf8EncodeBytes(candidate).length < MIN_FROZEN_SNAPSHOT_SECRET_BYTES) {
        return null;
    }
    return candidate;
}

function constantTimeStringEqual(a: string, b: string): boolean {
    const aBytes = utf8EncodeBytes(a);
    const bBytes = utf8EncodeBytes(b);
    if (aBytes.length !== bBytes.length) {
        return false;
    }
    let diff = 0;
    for (let i = 0; i < aBytes.length; i++) {
        diff |= aBytes[i] ^ bBytes[i];
    }
    return diff === 0;
}

function parseEntityViewSourceTargetId(raw: string): {
    ViewID?: string;
    EntityNameLower?: string;
    IsLegacyViewIdOnly: boolean;
} {
    const trimmed = raw.trim();
    if (!trimmed) {
        return { IsLegacyViewIdOnly: false };
    }
    if (trimmed.toLowerCase().startsWith('entity-view:')) {
        const rest = trimmed.slice('entity-view:'.length);
        const pipeIdx = rest.indexOf('|');
        if (pipeIdx >= 0) {
            const viewPart = rest.slice(0, pipeIdx).trim();
            const entityPart = rest.slice(pipeIdx + 1).trim().toLowerCase();
            return {
                ViewID: viewPart || undefined,
                EntityNameLower: entityPart || undefined,
                IsLegacyViewIdOnly: false
            };
        }
        return {
            ViewID: rest.trim() || undefined,
            IsLegacyViewIdOnly: false
        };
    }
    if (IsValidUUID(trimmed)) {
        return {
            ViewID: NormalizeUUID(trimmed),
            IsLegacyViewIdOnly: true
        };
    }
    return {
        EntityNameLower: trimmed.toLowerCase(),
        IsLegacyViewIdOnly: false
    };
}

/**
 * Compares normalized `SourceTargetID` identity bindings, accepting legacy Round-1 ViewID-only
 * normalized UUID bindings for `EntityView` blocks PROVIDED the normalized `ViewID` matches AND
 * entity consistency holds (conflicting outer `EntityName` is still rejected).
 */
function isCompatibleSourceTargetID(
    normExpected: FrozenSnapshotIdentityBinding,
    normActual: FrozenSnapshotIdentityBinding,
    snap: FrozenBlockSnapshot
): boolean {
    if (normExpected.SourceTargetID === normActual.SourceTargetID) {
        return true;
    }
    if (
        normExpected.Kind !== 'EntityView' ||
        normActual.Kind !== 'EntityView' ||
        !normExpected.SourceTargetID ||
        !normActual.SourceTargetID
    ) {
        return false;
    }

    const expectedParsed = parseEntityViewSourceTargetId(normExpected.SourceTargetID);
    const actualParsed = parseEntityViewSourceTargetId(normActual.SourceTargetID);
    const snapEntityLower = (snap.EntityName ?? '').trim().toLowerCase();
    const snapViewId = (snap.ViewID ?? '').trim();

    if (!expectedParsed.ViewID || !actualParsed.ViewID || !UUIDsEqual(expectedParsed.ViewID, actualParsed.ViewID)) {
        return false;
    }
    if (snapViewId && !UUIDsEqual(snapViewId, expectedParsed.ViewID)) {
        return false;
    }

    // Legacy Round-1 ViewID-only normalized UUID binding (e.g. `11111111-...` without `entity-view:` prefix)
    if (actualParsed.IsLegacyViewIdOnly) {
        if (expectedParsed.EntityNameLower && snapEntityLower && expectedParsed.EntityNameLower !== snapEntityLower) {
            return false;
        }
        return true;
    }

    // Both use `entity-view:` prefix with matching ViewID: check entity consistency
    if (expectedParsed.EntityNameLower && actualParsed.EntityNameLower) {
        return expectedParsed.EntityNameLower === actualParsed.EntityNameLower;
    }
    if (!expectedParsed.EntityNameLower && actualParsed.EntityNameLower) {
        // Outer spec was ViewID-only while signed snapshot authenticated the resolved EntityName
        if (snapEntityLower && snapEntityLower !== actualParsed.EntityNameLower) {
            return false;
        }
        return true;
    }
    if (expectedParsed.EntityNameLower && !actualParsed.EntityNameLower) {
        // Signed binding had ViewID-only; require signed snap.EntityName to confirm outer EntityName
        return snapEntityLower.length > 0 && snapEntityLower === expectedParsed.EntityNameLower;
    }
    return true;
}

function canonicalizeForHash(value: BlockDataValue): string {
    if (value === null || value === undefined) {
        return 'null';
    }
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? 'null' : JSON.stringify(value.toISOString());
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalizeForHash(item as BlockDataValue)).join(',')}]`;
    }
    if (typeof value === 'object') {
        const rec = value as BlockRecord;
        const keys = Object.keys(rec)
            .filter((k) => rec[k] !== undefined)
            .sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeForHash(rec[k])}`).join(',')}}`;
    }
    return JSON.stringify(String(value));
}

const SHA256_K: ReadonlyArray<number> = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function sha256Bytes(bytes: Uint8Array): Uint8Array {
    const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
    const bitLenLo = (bytes.length * 8) >>> 0;
    const paddedLen = ((bytes.length + 9 + 63) >>> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes, 0);
    buf[bytes.length] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, bitLenHi, false);
    dv.setUint32(paddedLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    const rotr = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0;

    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = dv.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
            const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let a = h0;
        let b = h1;
        let c = h2;
        let d = h3;
        let e = h4;
        let f = h5;
        let g = h6;
        let h = h7;

        for (let i = 0; i < 64; i++) {
            const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
            const ch = ((e & f) ^ (~e & g)) >>> 0;
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
            const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
            const temp2 = (S0 + maj) >>> 0;

            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    const digest = new Uint8Array(32);
    const outView = new DataView(digest.buffer);
    outView.setUint32(0, h0, false);
    outView.setUint32(4, h1, false);
    outView.setUint32(8, h2, false);
    outView.setUint32(12, h3, false);
    outView.setUint32(16, h4, false);
    outView.setUint32(20, h5, false);
    outView.setUint32(24, h6, false);
    outView.setUint32(28, h7, false);
    return digest;
}

function hmacSha256HexUtf8(key: string, message: string): string {
    const rawKey = utf8EncodeBytes(key);
    const msgBytes = utf8EncodeBytes(message);
    const keyBlock = new Uint8Array(64);
    if (rawKey.length > 64) {
        keyBlock.set(sha256Bytes(rawKey), 0);
    } else {
        keyBlock.set(rawKey, 0);
    }

    const ipadMsg = new Uint8Array(64 + msgBytes.length);
    const opadInner = new Uint8Array(64 + 32);
    for (let i = 0; i < 64; i++) {
        ipadMsg[i] = keyBlock[i] ^ 0x36;
        opadInner[i] = keyBlock[i] ^ 0x5c;
    }
    ipadMsg.set(msgBytes, 64);
    const innerDigest = sha256Bytes(ipadMsg);
    opadInner.set(innerDigest, 64);
    const finalDigest = sha256Bytes(opadInner);
    return Array.from(finalDigest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function clampBlockMaxRows(rawMaxRows?: number): number {
    if (typeof rawMaxRows !== 'number' || !Number.isFinite(rawMaxRows) || rawMaxRows <= 0) {
        return 100;
    }
    return Math.min(500, Math.max(1, Math.floor(rawMaxRows)));
}

const NILADIC_SQL_PRINCIPAL_KEYWORDS: ReadonlySet<string> = new Set([
    'user',
    'current_user',
    'session_user',
    'system_user',
    'current_role',
    'current_catalog',
    'current_schema'
]);

function validateEntityViewOrderBy(
    orderBy: string,
    entityInfo: EntityInfo,
    deniedFields: ReadonlySet<string>
): { Valid: boolean; ErrorMessage?: string } {
    const allowedFieldNames = new Set(entityInfo.Fields.map((f) => f.Name.trim().toLowerCase()));
    const clauses = orderBy.split(',');
    for (const rawClause of clauses) {
        const clause = rawClause.trim();
        if (!clause) {
            return { Valid: false, ErrorMessage: 'Invalid empty clause in OrderBy.' };
        }
        const match = /^(?:\[((?:\]\]|[^\]])+)\]|([A-Za-z_][A-Za-z0-9_]*))(?:\s+(ASC|DESC))?$/i.exec(clause);
        if (!match) {
            return { Valid: false, ErrorMessage: `Invalid OrderBy clause '${clause}'.` };
        }
        const isBracketed = match[1] !== undefined;
        const rawField = isBracketed ? match[1].replace(/\]\]/g, () => ']') : match[2];
        const fieldName = rawField.trim().toLowerCase();
        if (!isBracketed && NILADIC_SQL_PRINCIPAL_KEYWORDS.has(fieldName)) {
            return {
                Valid: false,
                ErrorMessage: `Reserved SQL niladic keyword '${rawField}' must be bracketed (e.g. '[${rawField}]') in OrderBy.`
            };
        }
        if (!allowedFieldNames.has(fieldName) || deniedFields.has(fieldName)) {
            return {
                Valid: false,
                ErrorMessage: `Field '${rawField}' is not permitted or does not exist in OrderBy.`
            };
        }
    }
    return { Valid: true };
}

function hasQualifiedSqlIdentifier(maskedSql: string): boolean {
    let searchFrom = 0;
    while (searchFrom < maskedSql.length) {
        const dotIdx = maskedSql.indexOf('.', searchFrom);
        if (dotIdx === -1) {
            return false;
        }
        let left = dotIdx - 1;
        while (left >= 0 && /\s/.test(maskedSql[left])) {
            left--;
        }
        let right = dotIdx + 1;
        while (right < maskedSql.length && /\s/.test(maskedSql[right])) {
            right++;
        }
        if (left >= 0 && right < maskedSql.length && /[A-Za-z_]/.test(maskedSql[right])) {
            let identStart = left;
            while (identStart > 0 && /[A-Za-z0-9_]/.test(maskedSql[identStart - 1])) {
                identStart--;
            }
            if (/[A-Za-z_]/.test(maskedSql[identStart]) && identStart <= left) {
                return true;
            }
        }
        searchFrom = dotIdx + 1;
    }
    return false;
}

/** Start and end of each string literal span. */
function stringSpanKeys(spans: SQLScreeningSpan[]): string {
    return spans
        .filter((s) => s.Kind === 'string')
        .map((s) => `${s.Start}:${s.End}`)
        .join(',');
}

/**
 * Reads the filter with the shared scanner under every SQL dialect. Returns an error message when a
 * dialect cannot read it, it has a comment, its string literals differ between dialects (as with
 * PostgreSQL `$$` or `E''` strings), or it has a quoted identifier other than SQL Server `[...]`.
 * Returns null when every dialect reads the filter the way the block validator does.
 */
function screenExtraFilterReading(extraFilter: string): string | null {
    let stringSpans: string | null = null;
    for (const dialect of SQL_SCREENING_DIALECTS) {
        const scan = ScanSQLForScreening(extraFilter, dialect);
        if (!scan.Classified || scan.CommentCount > 0) {
            return 'ExtraFilter must be plain SQL with no comments.';
        }
        const otherIdentifier = scan.Spans.some((s) => s.Kind === 'identifier' && extraFilter[s.Start] !== '[');
        if (otherIdentifier) {
            return 'Only [bracketed] identifiers are permitted in ExtraFilter.';
        }
        const keys = stringSpanKeys(scan.Spans);
        if (stringSpans !== null && keys !== stringSpans) {
            return "Only '...' and N'...' string literals are permitted in ExtraFilter.";
        }
        stringSpans = keys;
    }
    return null;
}

function validateEntityViewExtraFilter(
    extraFilter: string,
    entityInfo?: EntityInfo,
    deniedFields: ReadonlySet<string> = new Set<string>()
): { Valid: boolean; ErrorMessage?: string } {
    const readingError = screenExtraFilterReading(extraFilter);
    if (readingError) {
        return { Valid: false, ErrorMessage: readingError };
    }
    // Character-by-character scan to mask bracketed column identifiers (`[First Name]`),
    // Unicode string literals (`N'Renée'`), and standard single-quoted literals (`'Ada'`),
    // verifying balanced quotes and brackets before inspecting SQL tokens (`R7-9`).
    const bracketedIdents: string[] = [];
    let masked = '';
    for (let i = 0; i < extraFilter.length; i++) {
        const ch = extraFilter[i];
        if (ch === '[') {
            let j = i + 1;
            let closed = false;
            let inner = '';
            while (j < extraFilter.length) {
                if (extraFilter[j] === ']') {
                    if (j + 1 < extraFilter.length && extraFilter[j + 1] === ']') {
                        inner += ']';
                        j += 2;
                        continue;
                    }
                    closed = true;
                    break;
                }
                inner += extraFilter[j];
                j++;
            }
            if (!closed || inner.trim().length === 0) {
                return { Valid: false, ErrorMessage: 'Invalid or unclosed bracketed identifier in ExtraFilter.' };
            }
            const idx = bracketedIdents.length;
            bracketedIdents.push(inner);
            masked += `__BRACKET_ID_${idx}__`;
            i = j;
        } else if (
            (ch === 'N' || ch === 'n') &&
            i + 1 < extraFilter.length &&
            extraFilter[i + 1] === "'" &&
            (i === 0 || !/[A-Za-z0-9_]/.test(extraFilter[i - 1]))
        ) {
            let j = i + 2;
            let closed = false;
            while (j < extraFilter.length) {
                if (extraFilter[j] === "'") {
                    if (j + 1 < extraFilter.length && extraFilter[j + 1] === "'") {
                        j += 2;
                        continue;
                    }
                    closed = true;
                    break;
                }
                j++;
            }
            if (!closed) {
                return { Valid: false, ErrorMessage: 'Unclosed Unicode string literal in ExtraFilter.' };
            }
            masked += "'__STR__'";
            i = j;
        } else if (ch === "'") {
            let j = i + 1;
            let closed = false;
            while (j < extraFilter.length) {
                if (extraFilter[j] === "'") {
                    if (j + 1 < extraFilter.length && extraFilter[j + 1] === "'") {
                        j += 2;
                        continue;
                    }
                    closed = true;
                    break;
                }
                j++;
            }
            if (!closed) {
                return { Valid: false, ErrorMessage: 'Unclosed string literal in ExtraFilter.' };
            }
            masked += "'__STR__'";
            i = j;
        } else {
            masked += ch;
        }
    }

    if (/--|\/\*|\*\/|;/.test(masked)) {
        return { Valid: false, ErrorMessage: 'SQL comments and statement terminators are not permitted in ExtraFilter.' };
    }

    if (
        /\b(SELECT|UNION|DROP|DELETE|UPDATE|INSERT|EXEC|EXECUTE|ALTER|CREATE|TRUNCATE|MERGE|GRANT|REVOKE|WAITFOR|OPENROWSET|OPENQUERY|OPENDATASOURCE)\b/i.test(
            masked
        ) ||
        /\bxp_[A-Za-z0-9_]*/i.test(masked)
    ) {
        return { Valid: false, ErrorMessage: 'Subqueries, DDL, DML, and system procedures are not permitted in ExtraFilter.' };
    }

    // Reject SQL global/local variables anywhere outside string literals (e.g. 'M' < @@VERSION, @@SERVERNAME, @var)
    if (/@@?[A-Za-z_]/.test(masked)) {
        return {
            Valid: false,
            ErrorMessage: 'SQL global and local variables (e.g. @@VERSION) are not permitted in ExtraFilter.'
        };
    }

    // Reject schema/table-qualified identifiers (e.g. __mj.fnSecret(ID), dbo.Users.ID, or [dbo].[Users]) and SQL function calls
    if (hasQualifiedSqlIdentifier(masked)) {
        return {
            Valid: false,
            ErrorMessage: 'Schema- or table-qualified identifiers and user-defined functions are not permitted in ExtraFilter.'
        };
    }
    const allowedLogicalParenKeywords = new Set(['AND', 'OR', 'NOT', 'IN']);
    if (/__BRACKET_ID_\d+__\s*\(/.test(masked)) {
        return {
            Valid: false,
            ErrorMessage: 'Scalar or user-defined SQL function calls are not permitted in ExtraFilter.'
        };
    }
    const fnCallRegex = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let fnMatch: RegExpExecArray | null;
    while ((fnMatch = fnCallRegex.exec(masked)) !== null) {
        if (!allowedLogicalParenKeywords.has(fnMatch[1].toUpperCase())) {
            return {
                Valid: false,
                ErrorMessage: 'Scalar or user-defined SQL function calls are not permitted in ExtraFilter.'
            };
        }
    }

    const allowedSqlPredicateKeywords = new Set([
        'and',
        'or',
        'not',
        'in',
        'is',
        'null',
        'like',
        'between',
        'escape',
        'true',
        'false'
    ]);
    const allowedFieldNames = entityInfo
        ? new Set(entityInfo.Fields.map((f) => f.Name.trim().toLowerCase()))
        : null;
    const standaloneDisallowedBuiltinTokens = new Set([
        'suser_sname',
        'suser_name',
        'suser_id',
        'suser_sid',
        'original_login',
        'user_name',
        'user_id',
        'host_name',
        'host_id',
        'object_name',
        'object_id',
        'schema_name',
        'permissions',
        'has_perms_by_name',
        'is_member',
        'is_srvrolemember'
    ]);

    // Verify EVERY identifier token anywhere outside string literals (both LHS and RHS) against FLS deniedFields and entityInfo.Fields
    const allIdentsRegex = /__BRACKET_ID_(\d+)__|(?<![0-9])([A-Za-z_][A-Za-z0-9_]*)/g;
    let identMatch: RegExpExecArray | null;
    while ((identMatch = allIdentsRegex.exec(masked)) !== null) {
        const isBracketed = identMatch[1] !== undefined;
        const rawIdent = isBracketed
            ? (bracketedIdents[Number(identMatch[1])] ?? '')
            : identMatch[2];
        const token = rawIdent.trim().toLowerCase();
        if (!isBracketed && token === '__str__') continue;
        if (!isBracketed && allowedSqlPredicateKeywords.has(token)) continue;
        if (!isBracketed && NILADIC_SQL_PRINCIPAL_KEYWORDS.has(token)) {
            return {
                Valid: false,
                ErrorMessage: `Disallowed unbracketed SQL niladic keyword '${rawIdent}' in ExtraFilter; bracket entity columns as '[${rawIdent}]'.`
            };
        }
        if (isBracketed && NILADIC_SQL_PRINCIPAL_KEYWORDS.has(token) && (!allowedFieldNames || !allowedFieldNames.has(token))) {
            return {
                Valid: false,
                ErrorMessage: `Bracketed niladic keyword '[${rawIdent}]' is only permitted when '${rawIdent}' exists on ${entityInfo?.Name ?? 'entity'}.`
            };
        }
        if (!isBracketed && !allowedFieldNames && standaloneDisallowedBuiltinTokens.has(token)) {
            return {
                Valid: false,
                ErrorMessage: 'Disallowed SQL system globals and functions (e.g. SYSTEM_USER) are not permitted in ExtraFilter.'
            };
        }
        if (deniedFields.has(token)) {
            return {
                Valid: false,
                ErrorMessage: `Access denied: ExtraFilter cannot reference restricted field '${rawIdent}'.`
            };
        }
        if (allowedFieldNames && !allowedFieldNames.has(token)) {
            return {
                Valid: false,
                ErrorMessage: `Field '${rawIdent}' in ExtraFilter does not exist on ${entityInfo?.Name ?? 'entity'} or access is denied.`
            };
        }
    }

    return { Valid: true };
}

interface ResolvedEntityViewMetadata {
    EntityName: string;
    ViewID?: string;
    ViewName?: string;
    ViewTypeID?: string;
    ViewTypeName?: string;
    DisplayState?: string | BlockRecord;
}

/**
 * Loads `MJ: User Views` visual metadata (`ViewTypeID`, `DisplayState`, `Entity`, `Name`)
 * and resolves `ViewTypeName` from `MJ: View Types` as `user` (`contextUser`).
 */
async function resolveEntityViewMetadata(
    rv: RunView,
    spec: DocumentBlockSpec,
    provider: IMetadataProvider,
    user: UserInfo
): Promise<ResolvedEntityViewMetadata> {
    let targetEntityName = (spec.EntityName ?? '').trim();
    let resolvedViewId = spec.ViewID?.trim() || undefined;
    let resolvedViewName = spec.ViewName?.trim() || undefined;
    let resolvedViewTypeId = spec.ViewTypeID?.trim() || undefined;
    let resolvedViewTypeName = spec.ViewTypeName?.trim() || undefined;
    let resolvedDisplayState: string | BlockRecord | undefined = spec.DisplayState;

    if (resolvedViewId || resolvedViewName) {
        const viewFilter = resolvedViewId
            ? `ID='${EscapeSQLString(resolvedViewId)}'`
            : `Name='${EscapeSQLString(resolvedViewName ?? '')}'`;
        const viewLookup = await rv.RunView<{
            ID?: string;
            Name?: string;
            Entity?: string;
            EntityID?: string;
            ViewTypeID?: string | null;
            DisplayState?: string | BlockRecord | null;
        }>(
            {
                EntityName: 'MJ: User Views',
                ExtraFilter: viewFilter,
                Fields: ['ID', 'Name', 'Entity', 'EntityID', 'ViewTypeID', 'DisplayState'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            },
            user
        );
        if (viewLookup.Success && viewLookup.Results && viewLookup.Results.length > 0) {
            const matchedView = viewLookup.Results[0];
            if (!targetEntityName) {
                targetEntityName = (matchedView.Entity ?? '').trim();
                if (!targetEntityName && matchedView.EntityID) {
                    const matchedEntity = provider.EntityByID(matchedView.EntityID);
                    if (matchedEntity) {
                        targetEntityName = matchedEntity.Name;
                    }
                }
            }
            if (!resolvedViewId && matchedView.ID) {
                resolvedViewId = matchedView.ID;
            }
            if (!resolvedViewName && matchedView.Name) {
                resolvedViewName = matchedView.Name;
            }
            if (!resolvedViewTypeId && matchedView.ViewTypeID) {
                resolvedViewTypeId = matchedView.ViewTypeID;
            }
            if (resolvedDisplayState === undefined && matchedView.DisplayState != null && matchedView.DisplayState !== '') {
                resolvedDisplayState = matchedView.DisplayState;
            }
        }
    }

    if (resolvedViewTypeId && !resolvedViewTypeName) {
        const typeLookup = await rv.RunView<{ ID?: string; Name?: string }>(
            {
                EntityName: 'MJ: View Types',
                ExtraFilter: `ID='${EscapeSQLString(resolvedViewTypeId)}'`,
                Fields: ['ID', 'Name'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            },
            user
        );
        if (typeLookup.Success && typeLookup.Results && typeLookup.Results.length > 0 && typeLookup.Results[0].Name) {
            resolvedViewTypeName = typeLookup.Results[0].Name;
        }
    }

    return {
        EntityName: targetEntityName,
        ViewID: resolvedViewId,
        ViewName: resolvedViewName,
        ViewTypeID: resolvedViewTypeId,
        ViewTypeName: resolvedViewTypeName,
        DisplayState: resolvedDisplayState
    };
}

/**
 * Resolves the authenticated entity name for a frozen snapshot exclusively from signed snapshot
 * metadata (`snap.EntityName` or an entity-authenticated `snap.Binding.SourceTargetID`), rejecting
 * any conflict with the unsigned outer `spec.EntityName` or `spec.ViewID`.
 */
function resolveAuthenticatedFrozenEntityName(
    snap: FrozenBlockSnapshot,
    spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID'>
): {
    Valid: boolean;
    IsEntityBacked: boolean;
    EntityName?: string;
    ErrorMessage?: string;
} {
    const snapEntityName = (snap.EntityName ?? '').trim();
    const specEntityName = (spec.EntityName ?? '').trim();

    if (snapEntityName.length > 0 && specEntityName.length > 0 && snapEntityName.toLowerCase() !== specEntityName.toLowerCase()) {
        return {
            Valid: false,
            IsEntityBacked: true,
            ErrorMessage: `FrozenSnapshot entity identity mismatch: snapshot belongs to '${snapEntityName}' but block specifies '${specEntityName}'.`
        };
    }

    const snapViewId = (snap.ViewID ?? '').trim();
    const specViewId = (spec.ViewID ?? '').trim();
    if (snapViewId.length > 0 && specViewId.length > 0 && !UUIDsEqual(snapViewId, specViewId)) {
        return {
            Valid: false,
            IsEntityBacked: true,
            ErrorMessage: 'FrozenSnapshot ViewID mismatch between outer block specification and authenticated snapshot.'
        };
    }

    const isEntityBacked = spec.Kind === 'EntityView' || snapEntityName.length > 0;
    if (!isEntityBacked) {
        return { Valid: true, IsEntityBacked: false };
    }

    if (snapEntityName.length > 0) {
        return { Valid: true, IsEntityBacked: true, EntityName: snapEntityName };
    }

    // Legacy EntityView snapshot without snap.EntityName: accept spec.EntityName ONLY if authenticated by snap.Binding
    const boundSource = (snap.Binding?.SourceTargetID ?? '').trim().toLowerCase();
    if (
        specEntityName.length > 0 &&
        boundSource.length > 0 &&
        (boundSource === specEntityName.toLowerCase() || boundSource.endsWith(`|${specEntityName.toLowerCase()}`))
    ) {
        return { Valid: true, IsEntityBacked: true, EntityName: specEntityName };
    }

    return {
        Valid: false,
        IsEntityBacked: true,
        ErrorMessage: 'Cannot enforce field-level security: frozen EntityView snapshot is missing authenticated EntityName metadata.'
    };
}

/**
 * Projects frozen snapshot columns and rows through viewer-scoped FLS so denied entity fields
 * never leak to a restricted viewer. Resolves entity metadata exclusively from authenticated
 * snapshot identity and fails closed whenever FLS projection cannot be established.
 */
function scrubFrozenSnapshotForViewer(
    snap: FrozenBlockSnapshot,
    spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID'>,
    provider?: IMetadataProvider | null,
    user?: UserInfo
): { Allowed: boolean; Columns: DocumentBlockColumn[]; Rows: BlockRecord[]; ErrorMessage?: string } {
    const identity = resolveAuthenticatedFrozenEntityName(snap, spec);
    if (!identity.Valid) {
        return { Allowed: false, Columns: [], Rows: [], ErrorMessage: identity.ErrorMessage };
    }
    if (!identity.IsEntityBacked) {
        return { Allowed: true, Columns: snap.Columns, Rows: snap.Rows };
    }
    if (!provider || typeof provider.EntityByName !== 'function' || !user) {
        return {
            Allowed: false,
            Columns: [],
            Rows: [],
            ErrorMessage: 'Cannot enforce field-level security on frozen snapshot: viewer user or metadata provider is unavailable.'
        };
    }
    const entityInfo = provider.EntityByName(identity.EntityName!);
    if (!entityInfo) {
        return {
            Allowed: false,
            Columns: [],
            Rows: [],
            ErrorMessage: `Cannot enforce field-level security: entity metadata for '${identity.EntityName}' could not be resolved.`
        };
    }
    if (!entityInfo.FieldLevelSecurityApplies) {
        return { Allowed: true, Columns: snap.Columns, Rows: snap.Rows };
    }
    // fls-guard: project FrozenBlockSnapshot rows and columns against viewer FLS before returning
    const deniedFields = new Set(Array.from(entityInfo.GetDeniedReadFields(user)).map((f) => f.trim().toLowerCase()));
    if (deniedFields.size === 0) {
        return { Allowed: true, Columns: snap.Columns, Rows: snap.Rows };
    }
    const visibleColumns = snap.Columns.filter((col) => !deniedFields.has(col.Name.trim().toLowerCase()));
    const projected = (ProjectEntityValueRowsForUser(provider, entityInfo, snap.Rows, user) ?? []) as BlockRecord[];
    const scrubbedRows = projected.map((row) => {
        const clean: BlockRecord = {};
        for (const [k, v] of Object.entries(row)) {
            if (!deniedFields.has(k.trim().toLowerCase())) {
                clean[k] = v;
            }
        }
        return clean;
    });
    return { Allowed: true, Columns: visibleColumns, Rows: scrubbedRows };
}

function buildFrozenExecutionResult(
    spec: DocumentBlockSpec,
    provider?: IMetadataProvider | null,
    user?: UserInfo
): DocumentBlockExecutionResult {
    const validation = ValidateFrozenBlockSnapshot(
        spec.FrozenSnapshot,
        undefined,
        BuildBlockIdentityBinding(spec)
    );
    if (!validation.Valid || !spec.FrozenSnapshot) {
        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Frozen',
            Success: false,
            ErrorMessage: validation.ErrorMessage ?? 'Invalid FrozenSnapshot.',
            Columns: [],
            Rows: [],
            TotalRowCount: 0
        };
    }

    const snap = spec.FrozenSnapshot;
    const projection = scrubFrozenSnapshotForViewer(snap, spec, provider, user);
    if (!projection.Allowed) {
        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Frozen',
            Success: false,
            AccessDenied: true,
            ErrorMessage: projection.ErrorMessage ?? 'Cannot enforce field-level security on frozen snapshot.',
            Columns: [],
            Rows: [],
            TotalRowCount: 0
        };
    }
    const { Columns: safeColumns, Rows: safeRows } = projection;
    const frozenByUserName = snap.FrozenByUserName || snap.FrozenByUserID;
    const entityName = snap.EntityName ?? spec.EntityName;
    const viewId = snap.ViewID ?? spec.ViewID;
    const viewName = snap.ViewName ?? spec.ViewName;
    const viewTypeId = snap.ViewTypeID ?? spec.ViewTypeID;
    const viewTypeName = snap.ViewTypeName ?? spec.ViewTypeName;
    const displayState = snap.DisplayState !== undefined ? snap.DisplayState : spec.DisplayState;
    const viewTypeOverride = snap.ViewTypeOverride !== undefined ? snap.ViewTypeOverride : spec.ViewTypeOverride;
    const embedDisplayMode = snap.EmbedDisplayMode ?? spec.EmbedDisplayMode ?? 'snapshot';
    const snapshotCacheKey = BuildFrozenSnapshotCacheKey(spec);

    return {
        BlockID: spec.BlockID,
        Kind: spec.Kind,
        Mode: 'Frozen',
        Success: true,
        Columns: safeColumns,
        Rows: safeRows,
        TotalRowCount: snap.TotalRowCount ?? safeRows.length,
        ...(entityName ? { EntityName: entityName } : {}),
        ...(viewId ? { ViewID: viewId } : {}),
        ...(viewName ? { ViewName: viewName } : {}),
        ...(viewTypeId ? { ViewTypeID: viewTypeId } : {}),
        ...(viewTypeName ? { ViewTypeName: viewTypeName } : {}),
        ...(displayState !== undefined ? { DisplayState: displayState } : {}),
        ...(viewTypeOverride !== undefined ? { ViewTypeOverride: viewTypeOverride } : {}),
        EmbedDisplayMode: embedDisplayMode,
        ArtifactContent: snap.ArtifactContentSnapshot,
        ArtifactType: snap.ArtifactTypeSnapshot ?? spec.ArtifactType,
        CanEditArtifact: false,
        FrozenMetadata: {
            FrozenAt: snap.FrozenAt,
            FrozenByUserID: snap.FrozenByUserID,
            FrozenByUserName: frozenByUserName,
            SnapshotVerified: validation.SnapshotVerified
        },
        FrozenSnapshot: {
            SnapshotVerified: validation.SnapshotVerified,
            FrozenAt: snap.FrozenAt,
            FrozenByUserID: snap.FrozenByUserID,
            FrozenByUserName: frozenByUserName,
            SnapshotContentHash: snap.SnapshotContentHash,
            SnapshotCacheKey: snapshotCacheKey
        }
    };
}

function buildErrorResult(spec: DocumentBlockSpec, message: string): DocumentBlockExecutionResult {
    return {
        BlockID: spec.BlockID,
        Kind: spec.Kind,
        Mode: spec.Mode ?? 'Live',
        Success: false,
        ErrorMessage: message,
        Columns: [],
        Rows: [],
        TotalRowCount: 0
    };
}

function resolveRunQueryProvider(provider: IMetadataProvider): IRunQueryProvider | null {
    if ('RunQuery' in provider && typeof (provider as Partial<IRunQueryProvider>).RunQuery === 'function') {
        return provider as IMetadataProvider & IRunQueryProvider;
    }
    return null;
}

/**
 * The saved query a block names — by ID, else by name (narrowed by category path when given) — from the
 * `QueryEngine` bound to `provider`, loaded as `user`. Returns `undefined` when the engine cannot load, so
 * the block fails closed with the same result as a query that does not exist.
 */
async function resolveSavedQuery(
    provider: IMetadataProvider,
    user: UserInfo,
    queryId?: string,
    queryName?: string,
    categoryPath?: string
): Promise<MJQueryEntityExtended | undefined> {
    const engine = QueryEngine.GetProviderInstance(provider, QueryEngine) as QueryEngine;
    try {
        await engine.Config(false, user, provider);
    } catch (error: unknown) {
        LogError(`DocumentLiveBlockEngine: saved queries could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
    }
    const queries = engine.Queries;
    if (queryId) {
        return queries.find((q) => UUIDsEqual(q.ID, queryId));
    }
    if (queryName) {
        const lowerName = queryName.trim().toLowerCase();
        if (categoryPath) {
            const lowerCat = categoryPath.trim().toLowerCase();
            return queries.find(
                (q) => q.Name.trim().toLowerCase() === lowerName && (q.CategoryPath ?? '').trim().toLowerCase() === lowerCat
            );
        }
        return queries.find((q) => q.Name.trim().toLowerCase() === lowerName);
    }
    return undefined;
}

function sanitizeClientQueryParameters(
    queryInfo: MJQueryEntityExtended | undefined,
    rawParameters: BlockRecord | undefined
): { cleanParameters: BlockRecord; strippedNames: string[] } {
    if (!rawParameters || typeof rawParameters !== 'object') {
        return { cleanParameters: {}, strippedNames: [] };
    }

    const serverSetNamesLower = new Set<string>(['context']);
    if (queryInfo) {
        for (const param of queryInfo.QueryParameters) {
            if (param.IsServerSet) {
                serverSetNamesLower.add(param.Name.trim().toLowerCase());
            }
        }
    }

    const cleanParameters: BlockRecord = {};
    const strippedNames: string[] = [];

    for (const [key, value] of Object.entries(rawParameters)) {
        if (serverSetNamesLower.has(key.trim().toLowerCase())) {
            strippedNames.push(key);
        } else {
            cleanParameters[key] = value;
        }
    }

    return { cleanParameters, strippedNames };
}

function resolveReferencedEntitiesForQuery(provider: IMetadataProvider, queryInfo: MJQueryEntityExtended | undefined): EntityInfo[] {
    if (!queryInfo || !provider.Entities) {
        return [];
    }
    const entityById = IndexByUUID(provider.Entities);
    const entityByName = new Map<string, EntityInfo>();
    for (const e of provider.Entities) {
        entityByName.set(e.Name, e);
    }
    const results: EntityInfo[] = [];
    for (const qe of queryInfo.QueryEntities) {
        const found = (qe.EntityID ? entityById.Get(qe.EntityID) : undefined) ?? entityByName.get(qe.Entity);
        if (found) {
            results.push(found);
        }
    }
    return results;
}

/** Tree-shaking prevention loader for {@link BaseDocumentBlock} registrations. */
export function LoadDocumentLiveBlocks(): void {
    // Intentionally empty — ensures @RegisterClass decorators in this module execute.
}
