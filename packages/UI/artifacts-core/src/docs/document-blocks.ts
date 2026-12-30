/**
 * Pure L0 Document Live Block data structures, `:::mj-block` fence parsing/serialization,
 * document lock parsing & validation, comment anchor parsing, and frozen-snapshot identity,
 * canonical hashing, HMAC-SHA256 signing, and verification helpers.
 *
 * Zero framework, zero DOM, zero MemberJunction runtime dependencies.
 */

import type { EmbeddingInstanceOptions } from '../common/embed-policy.js';
import { TokenizeDocument } from './document-tokenizer.js';
import { GetArtifactsGlobalStore } from '../common/global-store.js';
import { IsValidUuid, NormalizeUuid, UuidsEqual } from '../common/uuid.js';
import {
    IsProtectedDiagramLeafType,
    NormalizeProtectedDiagramLeafType,
    ValidateProjectedFrozenDiagramScene,
    type ProjectedFrozenDiagramScene,
} from '../diagram/project-for-freeze.js';

/**
 * Strongly-typed scalar/object value stored inside live block rows, parameters, and specs.
 */
export type BlockDataValue = string | number | boolean | Date | object | null | undefined;

/**
 * Strongly-typed row/parameter record used across document blocks, sheets, and slides.
 */
export type BlockRecord = Record<string, BlockDataValue>;

/**
 * Target domain for an anchored artifact comment or suggestion (`NW-3`, §2.6).
 */
export type ArtifactCommentAnchorDomain = 'doc' | 'sheet' | 'slide' | 'whiteboard' | 'diagram' | 'workflow';

/**
 * Typed anchor payload shared across Markdown docs, Spreadsheets, Presentations, Whiteboards, Diagrams, and Workflows (`NW-3`, §2.6).
 */
export interface ArtifactCommentAnchor {
    Domain: ArtifactCommentAnchorDomain;
    SegmentID?: string;
    BlockID?: string;
    SheetID?: string;
    Range?: string;
    SlideID?: string;
    RegionID?: string;
    PageID?: string;
    ElementKind?: 'node' | 'edge' | 'group' | 'annotation' | 'canvas';
    ElementID?: string;
    Point?: { X: number; Y: number };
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

export type SpreadsheetChartExtractorAsyncFn = (
    content: string,
    configuration: string | null,
    sheetId: string | undefined,
    chartId: string | undefined,
    sheetRange: string | undefined,
    options?: { skipEvaluate?: boolean }
) => Promise<SpreadsheetChartExtractResult | null>;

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
 * Static snapshot stored inside a block when `Mode === 'Frozen'` (`O5`).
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
    /**
     * True when freezing an unpinned Diagram/Workflow embed (`VersionID` was `null`/`undefined`)
     * wrote the resolved `VersionID` solely to pin the frozen snapshot (§2.7.2–2.7.3).
     * `false` when the author deliberately pinned `VersionID` before freezing.
     */
    VersionPinnedByFreeze?: boolean;
    /** True when PageID was blank before freezing and was pinned solely by freezing (§2.7.3). */
    PagePinnedByFreeze?: boolean;
    /** Optional identity binding covered by `SnapshotContentHash` to stop snapshot transplants (`S3`). */
    Binding?: FrozenSnapshotIdentityBinding;
    /** Deterministic HMAC-SHA256 content hash over the snapshot payload computed at freeze time (`B7`). */
    SnapshotContentHash?: string;
}

/**
 * Serializable specification for an embedded MJ block inside a Document (`:::mj-block`),
 * Slide region, or Sheet workbook.
 */
export interface DocumentBlockSpec extends EmbeddingInstanceOptions {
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
    /** Explicit category and measure roles in projected data. */
    XColumn?: string;
    YColumns?: string[];
    /** Category and value roles used by the Docs live-block tool. */
    CategoryField?: string;
    ValueFields?: string[];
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

    // --- OLE Artifact Configuration (§ 3.4.1, § 2.7.1) ---
    /** Target `MJ: Artifacts` ID when `Kind === 'Artifact'`. */
    ArtifactID?: string;
    /** Target artifact type name (e.g., `'Whiteboard'`, `'Presentation'`, `'Excel Spreadsheet'`, `'Diagram'`, `'Workflow'`). */
    ArtifactType?: string;
    /** Optional pinned `MJ: Artifact Versions` ID (`null`/`undefined` tracks latest version). */
    VersionID?: string | null;
    /** Optional selected/pinned page ID for `Diagram` embeds (or `'flow'` for `Workflow`, §2.7.1). */
    PageID?: string | null;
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

const supportedKinds: Record<DocumentBlockKind, true> = {
    EntityView: true, SavedQuery: true, InteractiveComponent: true, DashboardPart: true, Artifact: true,
};

export function IsDocumentBlockKind(value: string): value is DocumentBlockKind {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(supportedKinds, value);
}

/** Return the missing source contract before an editor or tool mutates the document. */
export function ValidateDocumentBlockSource(spec: DocumentBlockSpec): string | null {
    const present = (value?: string) => typeof value === 'string' && !!value.trim();
    switch (spec.Kind) {
        case 'EntityView': return [spec.EntityName, spec.ViewID, spec.ViewName].some(present)
            ? null : 'EntityView requires entityName, viewId or viewName.';
        case 'SavedQuery': return present(spec.QueryID) || present(spec.QueryName)
            ? null : 'SavedQuery requires queryId or queryName.';
        case 'InteractiveComponent': return present(spec.ComponentID) || present(spec.ComponentName)
            ? null : 'InteractiveComponent requires componentId or componentName.';
        case 'DashboardPart': return present(spec.DashboardID) && present(spec.DashboardPartID)
            ? null : 'DashboardPart requires dashboardId and dashboardPartId.';
        case 'Artifact': return present(spec.ArtifactID) ? null : 'Artifact requires artifactId.';
        default: return 'Unsupported document block kind.';
    }
}

/** Legacy JSON may have non-text labels. Resolve display text without changing the signed payload. */
export function ResolveDocumentBlockTitle(block: DocumentBlockSpec, regionLabel?: string, fallback: string = block.Kind): string {
    return [block.Title, regionLabel, fallback].find(value => typeof value === 'string' && value.trim()) || 'Data unavailable';
}

/** Prefer a readable header, falling back to the verified column name for legacy snapshots. */
export function DocumentBlockColumnLabel(column: DocumentBlockColumn): string {
    return typeof column.DisplayName === 'string' && column.DisplayName.trim() ? column.DisplayName : column.Name;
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
    /** Canonical identity of the source at dispatch, independent of resolved display metadata. */
    DescriptorFingerprint?: string;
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
    /** Source worksheet chart type when a live inline chart has been resolved. */
    ArtifactChartType?: DocumentBlockSpec['ChartType'];
    /** Resolved artifact content when `Kind === 'Artifact'`. */
    ArtifactContent?: string;
    /** Resolved artifact type name when `Kind === 'Artifact'`. */
    ArtifactType?: string;
    /** Resolved artifact display name when `Kind === 'Artifact'`. */
    ArtifactName?: string;
    /** Resolved artifact version number when `Kind === 'Artifact'`. */
    ArtifactVersionNumber?: number;
    ArtifactVersionID?: string;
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
 * Result returned by frozen snapshot viewer projection helpers.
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
 * Segment produced when splitting a Markdown document into prose chunks and `:::mj-block` directives.
 */
export interface ParsedDocumentSegment {
    Type: 'markdown' | 'mj-block' | 'malformed_mj_block';
    RawText: string;
    BlockSpec?: DocumentBlockSpec;
    StartLine: number;
    EndLine: number;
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
    | 'VersionPinnedByFreeze'
    | 'PagePinnedByFreeze'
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
    | 'XColumn'
    | 'YColumns'
    | 'EmbedDisplayMode'
    | 'QueryID'
    | 'QueryName'
    | 'DashboardID'
    | 'DashboardName'
    | 'ComponentID'
    | 'ComponentName'
    | 'ArtifactID'
    | 'ArtifactType'
    | 'VersionID'
    | 'PageID'
    | 'FrozenSnapshot'
> & {
    SourceType?: string;
    SourceID?: string;
    ViewerUserID?: string;
    AuthorizationEpoch?: string | number;
};

// RFC 2104 / NIST SP 800-107 minimum key length for HMAC-SHA256 frozen-snapshot signing (256 bits = 32 bytes).
const MIN_FROZEN_SNAPSHOT_SECRET_BYTES = 32;
const FROZEN_SIGNING_SECRET_STORE_KEY = '___MJ_FROZEN_BLOCK_HMAC_SECRET___';

/**
 * Configures (or clears when `null`/empty) the process-wide HMAC-SHA256 signing secret
 * used by {@link ComputeFrozenSnapshotHash} and {@link ValidateFrozenBlockSnapshot}.
 */
export function SetFrozenSnapshotSigningSecret(secret: string | null): void {
    const store = GetArtifactsGlobalStore();
    const trimmed = secret?.trim() || '';
    if (trimmed.length > 0) {
        store[FROZEN_SIGNING_SECRET_STORE_KEY] = trimmed;
    } else {
        delete store[FROZEN_SIGNING_SECRET_STORE_KEY];
    }
}

/**
 * Returns the configured process-wide frozen-snapshot HMAC signing secret, or `null` if unset.
 */
export function GetFrozenSnapshotSigningSecret(): string | null {
    const store = GetArtifactsGlobalStore();
    const val = store[FROZEN_SIGNING_SECRET_STORE_KEY];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

/**
 * Resolves the effective frozen-snapshot HMAC-SHA256 signing secret from an explicit argument,
 * the process-wide configured secret, or `process.env.MJ_FROZEN_BLOCK_HMAC_SECRET` /
 * `MJ_FROZEN_SNAPSHOT_SECRET`. Returns `null` when missing or shorter than 32 UTF-8 bytes.
 */
export function ResolveFrozenSnapshotSigningSecret(explicitSecret?: string): string | null {
    const explicitTrimmed = explicitSecret?.trim() || '';
    if (explicitTrimmed.length > 0) {
        return utf8EncodeBytes(explicitTrimmed).length >= MIN_FROZEN_SNAPSHOT_SECRET_BYTES ? explicitTrimmed : null;
    }
    const configuredTrimmed = GetFrozenSnapshotSigningSecret() || '';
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

/**
 * Checks whether the frozen-snapshot signing secret is configured and meets minimum entropy length.
 */
export function CheckFrozenSnapshotStartupSecrets(): {
    SigningSecretConfigured: boolean;
    WarningMessage?: string;
} {
    const secret = ResolveFrozenSnapshotSigningSecret();
    if (!secret) {
        return {
            SigningSecretConfigured: false,
            WarningMessage:
                '[DocumentLiveBlockEngine] Startup warning: MJ_FROZEN_BLOCK_HMAC_SECRET is unset or shorter than 32 UTF-8 bytes; frozen-snapshot signing is disabled until a >= 32-byte secret is configured.'
        };
    }
    return { SigningSecretConfigured: true };
}

/** Make a detached copy, preserving extension fields. An explicitly undefined patch removes a field. */
export function PatchDocumentBlockSpec(original: DocumentBlockSpec, patch: Partial<DocumentBlockSpec>): DocumentBlockSpec {
    const copy = structuredClone({ ...original, ...patch });
    for (const key of Object.keys(patch) as (keyof DocumentBlockSpec)[]) {
        if (patch[key] === undefined) delete copy[key];
    }
    return copy;
}

/**
 * Converts a frozen block back to `'Live'` mode, clearing its static `FrozenSnapshot`,
 * restoring an unpinned `VersionID` when the pin was introduced solely by freezing (§2.7.3),
 * and reverting `EmbedDisplayMode: 'snapshot'` back to `'live'`.
 */
export function UnfreezeDocumentBlock(spec: DocumentBlockSpec): DocumentBlockSpec {
    const clearFreezePinnedVersion = spec.FrozenSnapshot?.VersionPinnedByFreeze === true;
    const clearFreezePinnedPage = spec.FrozenSnapshot?.PagePinnedByFreeze === true;
    const copy: DocumentBlockSpec = {
        ...spec,
        Mode: 'Live'
    };
    delete copy.FrozenSnapshot;
    if (clearFreezePinnedVersion) {
        copy.VersionID = null;
    }
    if (clearFreezePinnedPage) {
        delete copy.PageID;
    }
    if (copy.EmbedDisplayMode === 'snapshot') {
        copy.EmbedDisplayMode = 'live';
    }
    return copy;
}

/**
 * Serializes a {@link DocumentBlockSpec} into a canonical Markdown `:::mj-block` fenced directive.
 */
export function SerializeDocumentBlock(spec: DocumentBlockSpec): string {
    const json = JSON.stringify(spec, null, 2);
    return `:::mj-block\n${json}\n:::`;
}

/**
 * Parses a Markdown document into alternating `'markdown'` prose segments and `'mj-block'`
 * embedded block segments.
 *
 * Respects fenced code blocks (` ``` ` / ` ~~~ ` of length >= 3) so example `:::mj-block`
 * snippets inside code fences are never parsed as live directives, and treats unterminated
 * `:::mj-block` fences as malformed segments without fabricating a closing `:::` (`D6`).
 */
export function ParseDocumentBlocks(markdown: string, onHeading?: (level: number) => void): ParsedDocumentSegment[] {
    const lines = (markdown ?? '').split(/\r?\n/);
    const segments: ParsedDocumentSegment[] = [];
    let first = 1;
    function flush(last: number): void {
        if (last >= first) {
            segments.push({
                Type: 'markdown',
                RawText: lines.slice(first - 1, last).join('\n'),
                StartLine: first,
                EndLine: last,
            });
        }
    }
    for (const token of TokenizeDocument(markdown)) {
        const { StartLine, EndLine } = token;
        const rawText = lines.slice(StartLine - 1, EndLine).join('\n');
        if (token.Kind === 'mj-block' && token.BlockSpec) {
            const spec = token.BlockSpec;
            const valid = typeof spec.BlockID === 'string' && spec.BlockID.trim().length > 0 && IsDocumentBlockKind(spec.Kind);
            flush(StartLine - 1);
            if (valid) {
                segments.push({ Type: 'mj-block', RawText: rawText, BlockSpec: spec, StartLine, EndLine });
            } else {
                segments.push({ Type: 'malformed_mj_block', RawText: rawText, StartLine, EndLine });
            }
            first = EndLine + 1;
        } else if (token.Kind === 'markdown' && /^\s*:::mj-block(?:\s|$)/.test(rawText)) {
            flush(StartLine - 1);
            segments.push({ Type: 'malformed_mj_block', RawText: rawText, StartLine, EndLine });
            first = EndLine + 1;
        } else if (onHeading && token.Kind === 'markdown') {
            for (const visibleLine of token.VisibleText.split(/\r?\n/)) {
                const heading = /^ {0,3}(#{1,6})(?:\s|$)/.exec(visibleLine);
                if (heading) onHeading(heading[1].length);
            }
        }
    }
    flush(lines.length);
    return segments;
}

/**
 * Replaces or deletes an embedded `:::mj-block` in `markdown` by `blockId`.
 */
export function ReplaceDocumentBlock(
    markdown: string,
    blockId: string,
    updatedSpec: DocumentBlockSpec | null
): { Found: boolean; Markdown: string } {
    const segments = ParseDocumentBlocks(markdown);
    let found = false;
    const outputParts: string[] = [];

    for (const seg of segments) {
        if (seg.Type === 'mj-block' && seg.BlockSpec && seg.BlockSpec.BlockID === blockId) {
            found = true;
            if (updatedSpec) {
                outputParts.push(SerializeDocumentBlock(updatedSpec));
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
 * Parses `<!-- mj-lock: owner-only -->` directives, `<!-- /mj-lock -->` spans, heading section locks,
 * and `"Locked": true` `:::mj-block` specs into 1-based {@link DocumentLockedRange} entries (`§6.2`).
 */
export function ParseDocumentLocks(markdown: string): DocumentLockedRange[] {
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

    const segments = ParseDocumentBlocks(markdown);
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
export function CanActorEditLockedRange(
    lock: DocumentLockedRange,
    actorUserId?: string | null,
    ownerUserId?: string | null,
    isEditor = false
): boolean {
    const actor = (actorUserId ?? '').trim();
    if (actor && ownerUserId && UuidsEqual(actor, ownerUserId)) {
        return true;
    }
    if (actor && lock.LockedByUserID && UuidsEqual(actor, lock.LockedByUserID)) {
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
export function ValidateDocumentEditAgainstLocks(
    originalMarkdown: string,
    nextMarkdown: string,
    actorUserId?: string | null,
    ownerUserId?: string | null,
    isEditor = false
): { Allowed: boolean; ViolationReason?: string; ViolatedLock?: DocumentLockedRange } {
    const originalLocks = ParseDocumentLocks(originalMarkdown);
    if (originalLocks.length === 0) {
        return { Allowed: true };
    }

    const origLines = (originalMarkdown ?? '').replace(/\r\n/g, '\n').split('\n');
    const nextNormalized = (nextMarkdown ?? '').replace(/\r\n/g, '\n');
    const nextLines = nextNormalized.split('\n');
    const nextLocks = ParseDocumentLocks(nextNormalized);

    let searchFromIdx = 0;
    for (const lock of originalLocks) {
        if (CanActorEditLockedRange(lock, actorUserId, ownerUserId, isEditor)) {
            continue;
        }
        const lockedSlice = origLines.slice(lock.StartLine - 1, lock.EndLine).join('\n');
        let matchedIdx = -1;
        for (let k = searchFromIdx; k < nextLocks.length; k++) {
            const nl = nextLocks[k];
            if (
                nl.Kind !== lock.Kind ||
                nl.Scope !== lock.Scope ||
                !UuidsEqual(nl.LockedByUserID ?? null, lock.LockedByUserID ?? null)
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
 * Removing an existing lock requires {@link CanActorEditLockedRange} permission (throws on unauthorized removal).
 */
export function ToggleHeadingLockInMarkdown(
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
        const existingLocks = ParseDocumentLocks(markdown);
        const targetLock =
            existingLocks.find((l) => l.StartLine === idx) ??
            existingLocks.find((l) => headingLineNumber >= l.StartLine && headingLineNumber <= l.EndLine);
        if (targetLock && !CanActorEditLockedRange(targetLock, actorUserId, ownerUserId, isEditor)) {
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
export function ParseArtifactCommentAnchor(raw: BlockRecord | string | null | undefined): ArtifactCommentAnchor | null {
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
    if (
        domainLower !== 'doc' &&
        domainLower !== 'sheet' &&
        domainLower !== 'slide' &&
        domainLower !== 'whiteboard' &&
        domainLower !== 'diagram' &&
        domainLower !== 'workflow'
    ) {
        return null;
    }
    const readStr = (pascal: string, camel: string): string | undefined => {
        const val = parsed![pascal] ?? parsed![camel];
        return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
    };
    const rawKind = readStr('ElementKind', 'elementKind');
    const elementKind =
        rawKind === 'node' || rawKind === 'edge' || rawKind === 'group' || rawKind === 'annotation' || rawKind === 'canvas'
            ? rawKind
            : undefined;
    const rawPoint = parsed.Point ?? parsed.point;
    let point: { X: number; Y: number } | undefined;
    if (rawPoint && typeof rawPoint === 'object' && !Array.isArray(rawPoint)) {
        const ptRec = rawPoint as Record<string, unknown>;
        const x = typeof ptRec.X === 'number' ? ptRec.X : typeof ptRec.x === 'number' ? ptRec.x : NaN;
        const y = typeof ptRec.Y === 'number' ? ptRec.Y : typeof ptRec.y === 'number' ? ptRec.y : NaN;
        if (Number.isFinite(x) && Number.isFinite(y)) {
            point = { X: x, Y: y };
        }
    }
    return {
        Domain: domainLower,
        SegmentID: readStr('SegmentID', 'segmentId'),
        BlockID: readStr('BlockID', 'blockId'),
        SheetID: readStr('SheetID', 'sheetId'),
        Range: readStr('Range', 'range'),
        SlideID: readStr('SlideID', 'slideId'),
        RegionID: readStr('RegionID', 'regionId'),
        ...(readStr('PageID', 'pageId') ? { PageID: readStr('PageID', 'pageId') } : {}),
        ...(elementKind ? { ElementKind: elementKind } : {}),
        ...(readStr('ElementID', 'elementId') ? { ElementID: readStr('ElementID', 'elementId') } : {}),
        ...(point ? { Point: point } : {})
    };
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
        out.ArtifactID = NormalizeUuid(binding.ArtifactID);
    }
    if (typeof binding.BlockID === 'string' && binding.BlockID.trim().length > 0) {
        out.BlockID = binding.BlockID.trim();
    }
    if (typeof binding.Kind === 'string' && binding.Kind.trim().length > 0) {
        out.Kind = binding.Kind.trim();
    }
    if (typeof binding.SourceTargetID === 'string' && binding.SourceTargetID.trim().length > 0) {
        out.SourceTargetID = NormalizeUuid(binding.SourceTargetID);
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/** Legacy persisted JSON can bypass the source editor's type checks. Never coerce a
 * malformed identity into a different valid binding or a reusable verification key. */
export function HasValidBlockIdentity(
    spec: FrozenSnapshotCacheKeySpec, hostArtifactId?: string | null, snapshot = spec.FrozenSnapshot
): boolean {
    const binding = snapshot?.Binding;
    if (binding != null && (typeof binding !== 'object' || Array.isArray(binding))) return false;
    return typeof spec.BlockID === 'string' && !!spec.BlockID.trim() && typeof spec.Kind === 'string' && !!spec.Kind.trim() &&
        (hostArtifactId == null || typeof hostArtifactId === 'string') &&
        [spec.QueryID, spec.QueryName, spec.ViewID, spec.ViewName, spec.EntityName, spec.ViewTypeID, spec.ViewTypeName,
            spec.DashboardID, spec.DashboardName, spec.ComponentID, spec.ComponentName, spec.ArtifactID,
            spec.ArtifactType, spec.PageID, spec.SourceID, spec.SourceType, snapshot?.EntityName, snapshot?.ViewID, snapshot?.ViewName,
            snapshot?.ViewTypeID, snapshot?.ViewTypeName, binding?.ArtifactID, binding?.BlockID, binding?.Kind,
            binding?.SourceTargetID].every(value => value === undefined || typeof value === 'string') &&
        (spec.VersionID === undefined || spec.VersionID === null || typeof spec.VersionID === 'string');
}

/** Builds the canonical identity binding. An empty expected binding fails verification. */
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
    if (!HasValidBlockIdentity(spec, hostArtifactId)) return {};
    let sourceTargetId: string | undefined;
    switch (spec.Kind) {
        case 'SavedQuery':
            sourceTargetId = spec.QueryID?.trim() || spec.QueryName?.trim() || undefined;
            break;
        case 'EntityView': {
            const normalizedViewId = spec.ViewID?.trim() ? NormalizeUuid(spec.ViewID.trim()) : '';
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
        ...(snap.VersionPinnedByFreeze !== undefined ? { VersionPinnedByFreeze: snap.VersionPinnedByFreeze } : {}),
        ...(snap.PagePinnedByFreeze !== undefined ? { PagePinnedByFreeze: snap.PagePinnedByFreeze } : {}),
        ...(normalizedBinding ? { Binding: normalizedBinding } : {})
    });
}

/**
 * Builds a deterministic SHA-256 verification cache key over EVERY HMAC-signed snapshot field
 * (via {@link BuildFrozenSnapshotCanonicalPayload}), the snapshot signature, and the block's
 * expected identity binding and presentation metadata.
 */
export function BuildFrozenSnapshotCacheKey(
    spec: FrozenSnapshotCacheKeySpec,
    hostArtifactId?: string | null,
    explicitSnapshot?: FrozenBlockSnapshot | null
): string {
    const snap = explicitSnapshot ?? spec.FrozenSnapshot;
    if (!snap || !HasValidBlockIdentity(spec, hostArtifactId, snap)) {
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
        SpecSourceID: spec.SourceID ? NormalizeUuid(spec.SourceID) : null,
        SpecEntityName: spec.EntityName ?? null,
        SpecViewID: spec.ViewID ? NormalizeUuid(spec.ViewID) : null,
        SpecViewName: spec.ViewName ?? null,
        SpecViewTypeID: spec.ViewTypeID ? NormalizeUuid(spec.ViewTypeID) : null,
        SpecViewTypeName: spec.ViewTypeName ?? null,
        SpecViewTypeOverride: spec.ViewTypeOverride ?? null,
        SpecDisplayState: spec.DisplayState ?? null,
        ...(spec.XColumn !== undefined ? { SpecXColumn: spec.XColumn } : {}),
        ...(spec.YColumns !== undefined ? { SpecYColumns: spec.YColumns } : {}),
        SpecEmbedDisplayMode: spec.EmbedDisplayMode ?? null,
        SpecQueryID: spec.QueryID ? NormalizeUuid(spec.QueryID) : null,
        SpecQueryName: spec.QueryName ?? null,
        SpecArtifactID: spec.ArtifactID ? NormalizeUuid(spec.ArtifactID) : null,
        ...(spec.ArtifactType !== undefined ? { SpecArtifactType: spec.ArtifactType } : {}),
        ...(spec.VersionID ? { SpecVersionID: NormalizeUuid(spec.VersionID) } : {}),
        ...(spec.PageID !== undefined ? { SpecPageID: spec.PageID } : {}),
        ...(spec.ViewerUserID ? { ViewerUserID: NormalizeUuid(spec.ViewerUserID) } : {}),
        ...(spec.AuthorizationEpoch !== undefined ? { AuthorizationEpoch: spec.AuthorizationEpoch } : {}),
        SpecComponentID: spec.ComponentID ? NormalizeUuid(spec.ComponentID) : null,
        SpecDashboardID: spec.DashboardID ? NormalizeUuid(spec.DashboardID) : null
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
    const secret = ResolveFrozenSnapshotSigningSecret(signingSecret);
    if (!secret) {
        throw new Error(
            'MJ_FROZEN_BLOCK_HMAC_SECRET (>= 32 bytes) must be configured on the server before signing or verifying frozen block snapshots.'
        );
    }
    const payload = BuildFrozenSnapshotCanonicalPayload(snap);
    return `hmac-sha256:${hmacSha256HexUtf8(secret, payload)}`;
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

    const secret = ResolveFrozenSnapshotSigningSecret(signingSecret);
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
        if (!normExpected) {
            return { Valid: false, SnapshotVerified: false, ErrorMessage: 'Invalid expected block identity.' };
        }
        if (normExpected) {
            if (!normActual) {
                return {
                    Valid: false,
                    SnapshotVerified: false,
                    ErrorMessage: 'FrozenSnapshot is missing required identity Binding metadata.'
                };
            }
            if (normExpected.ArtifactID) {
                if (!normActual.ArtifactID || !UuidsEqual(normExpected.ArtifactID, normActual.ArtifactID)) {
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
            // Sheets version-save & guest-share validators pass `Kind: 'EmbeddedArtifact'` for
            // worksheet `EmbeddedArtifacts` whose snapshots are signed through `FreezeBlock`
            // with canonical block `Kind: 'Artifact'`. Allow ONLY that one-way sheet alias while
            // still enforcing exact host `ArtifactID`, `BlockID`, `SourceTargetID`, and HMAC.
            const kindMatches =
                normActual.Kind === normExpected.Kind ||
                (normExpected.Kind === 'EmbeddedArtifact' && normActual.Kind === 'Artifact');
            if (normExpected.Kind && !kindMatches) {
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
 * Returns `true` when a block spec or snapshot references a protected `Diagram` or `Workflow`
 * leaf type (either via outer `ArtifactType`, `ArtifactTypeSnapshot`, or scene payload).
 */
export function IsProtectedDiagramArtifactBlock(
    spec: Pick<DocumentBlockSpec, 'Kind' | 'ArtifactType' | 'FrozenSnapshot'>,
): boolean {
    if (IsProtectedDiagramLeafType(spec.ArtifactType)) {
        return true;
    }
    const snap = spec.FrozenSnapshot;
    if (!snap) {
        return false;
    }
    if (IsProtectedDiagramLeafType(snap.ArtifactTypeSnapshot)) {
        return true;
    }
    if (spec.Kind === 'Artifact' && typeof snap.ArtifactContentSnapshot === 'string') {
        const trimmed = snap.ArtifactContentSnapshot.trim();
        if (trimmed.startsWith('{') && (/"SceneSchema"\s*:/.test(trimmed) || /"StepsByID"\s*:/.test(trimmed) || /"Nodes"\s*:/.test(trimmed))) {
            try {
                const parsed = JSON.parse(trimmed) as Record<string, unknown>;
                if (parsed.SceneSchema !== undefined && IsProtectedDiagramLeafType(typeof parsed.SourceType === 'string' ? parsed.SourceType : null)) {
                    return true;
                }
                if (parsed.Kind === 'Flow' && typeof parsed.StepsByID === 'object') {
                    return true;
                }
                if (Array.isArray(parsed.Nodes) && Array.isArray(parsed.Edges) && typeof parsed.ID === 'string') {
                    return true;
                }
            } catch {
                // Ignore non-JSON content
            }
        }
    }
    return false;
}

/**
 * Verifies a frozen Diagram or Workflow block end-to-end: requires a non-empty `hostArtifactId`,
 * validates the HMAC-SHA256 signature and host-bound identity, enforces closed projected scene
 * schema without duplicate keys or tampered card masks, and verifies outer selectors (`ArtifactID`,
 * `ArtifactType`, `VersionID`, `PageID`) against the signed inner `ProjectedFrozenDiagramScene` (§2.7.3).
 */
export function VerifyProtectedDiagramFrozenBlock(
    spec: DocumentBlockSpec,
    hostArtifactId: string | null | undefined,
    signingSecret?: string,
): {
    Valid: boolean;
    SnapshotVerified: boolean;
    Scene?: ProjectedFrozenDiagramScene;
    ErrorMessage?: string;
} {
    const normalizedHostId = typeof hostArtifactId === 'string' ? hostArtifactId.trim() : '';
    if (!normalizedHostId) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Host artifact ID is required to verify a frozen Diagram or Workflow snapshot.',
        };
    }
    const snap = spec.FrozenSnapshot;
    if (!snap) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Frozen block is missing a valid FrozenSnapshot payload.',
        };
    }
    const expectedBinding = BuildBlockIdentityBinding(spec, normalizedHostId);
    const sigCheck = ValidateFrozenBlockSnapshot(snap, signingSecret, expectedBinding);
    if (!sigCheck.Valid || !sigCheck.SnapshotVerified) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: sigCheck.ErrorMessage ?? 'Frozen snapshot HMAC verification failed.',
        };
    }
    const snapLeaf = NormalizeProtectedDiagramLeafType(snap.ArtifactTypeSnapshot);
    if (!snapLeaf) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Frozen Diagram/Workflow snapshot is missing authoritative ArtifactTypeSnapshot.',
        };
    }
    if (spec.ArtifactType) {
        const outerLeaf = NormalizeProtectedDiagramLeafType(spec.ArtifactType);
        if (outerLeaf !== snapLeaf) {
            return {
                Valid: false,
                SnapshotVerified: false,
                ErrorMessage: `Frozen block ArtifactType '${spec.ArtifactType}' does not match signed '${snapLeaf}'.`,
            };
        }
    }
    if (!spec.ArtifactID || !spec.ArtifactID.trim()) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Frozen Diagram/Workflow block requires ArtifactID.',
        };
    }
    if (typeof spec.VersionID !== 'string' || !spec.VersionID.trim()) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Frozen Diagram/Workflow block requires pinned VersionID matching the signed scene.',
        };
    }
    if (typeof spec.PageID !== 'string' || !spec.PageID.trim()) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: 'Frozen Diagram/Workflow block requires pinned PageID matching the signed scene.',
        };
    }
    const sceneCheck = ValidateProjectedFrozenDiagramScene(snap.ArtifactContentSnapshot, {
        SourceType: snapLeaf,
        SourceArtifactID: spec.ArtifactID,
        SourceVersionID: spec.VersionID,
        PageID: spec.PageID,
    });
    if (!sceneCheck.Valid || !sceneCheck.Scene) {
        return {
            Valid: false,
            SnapshotVerified: false,
            ErrorMessage: sceneCheck.ErrorMessage ?? 'Frozen Diagram/Workflow scene validation failed.',
        };
    }
    return {
        Valid: true,
        SnapshotVerified: true,
        Scene: sceneCheck.Scene,
    };
}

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
    if (IsValidUuid(trimmed)) {
        return {
            ViewID: NormalizeUuid(trimmed),
            IsLegacyViewIdOnly: true
        };
    }
    return {
        EntityNameLower: trimmed.toLowerCase(),
        IsLegacyViewIdOnly: false
    };
}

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

    if (!expectedParsed.ViewID || !actualParsed.ViewID || !UuidsEqual(expectedParsed.ViewID, actualParsed.ViewID)) {
        return false;
    }
    if (snapViewId && !UuidsEqual(snapViewId, expectedParsed.ViewID)) {
        return false;
    }

    if (actualParsed.IsLegacyViewIdOnly) {
        if (expectedParsed.EntityNameLower && snapEntityLower && expectedParsed.EntityNameLower !== snapEntityLower) {
            return false;
        }
        return true;
    }

    if (expectedParsed.EntityNameLower && actualParsed.EntityNameLower) {
        return expectedParsed.EntityNameLower === actualParsed.EntityNameLower;
    }
    if (!expectedParsed.EntityNameLower && actualParsed.EntityNameLower) {
        if (snapEntityLower && snapEntityLower !== actualParsed.EntityNameLower) {
            return false;
        }
        return true;
    }
    if (expectedParsed.EntityNameLower && !actualParsed.EntityNameLower) {
        return snapEntityLower.length > 0 && snapEntityLower === expectedParsed.EntityNameLower;
    }
    return true;
}

/** Compare ordered result rows independently of JSON property insertion order. */
export function BlockRowsEqual(left: BlockRecord[], right: BlockRecord[]): boolean {
    return left.length === right.length &&
        left.every((row, i) => canonicalizeForHash(row) === canonicalizeForHash(right[i]));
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
