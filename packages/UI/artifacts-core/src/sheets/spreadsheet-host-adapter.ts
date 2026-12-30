/**
 * Narrow host adapter interface decoupling the pure L0 {@link SpreadsheetEngine}
 * from MemberJunction runtime data access (`RunView`, `QueryEngine`, `ArtifactPermissionEngine`,
 * `DocumentLiveBlockEngine`, `ArtifactEvaluateAiFormulaOperation`, and logging).
 *
 * Pure L0 callers can run all 90+ formula functions, dynamic arrays, spill ranges,
 * conditional formatting, data validation, sorts, filters, charts, freeze panes,
 * XLSX/ODS/CSV import/export, and frozen-snapshot validation with zero host adapter,
 * or inject a custom adapter for `=MJ.QUERY`, `=MJ.VIEW`, `=MJ.IMPORTRANGE`, `=MJ.AI`,
 * and FLS-projected `LiveTables`.
 */

import {
    IsProtectedDiagramArtifactBlock,
    type DocumentBlockExecutionResult,
    type DocumentBlockSpec,
    type FrozenBlockSnapshot,
    type FrozenSnapshotViewerProjection,
} from '../docs/document-blocks.js';

/** Minimal viewer/actor user shape required by spreadsheet host operations (`UserInfo` satisfies this). */
export interface SpreadsheetHostUser {
    ID: string;
    Name?: string | null;
}

/** Opaque metadata/data provider passed through to host operations (`IMetadataProvider` satisfies this). */
export type SpreadsheetHostProvider = object;

/** Single cell request sent to a host `=MJ.AI(...)` batch evaluator. */
export interface SpreadsheetAiFormulaCellRequest {
    SheetID: string;
    Address: string;
    Prompt: string;
    ContextValuesJSON: string;
    InputHash: string;
}

/** Single cell result returned by a host `=MJ.AI(...)` batch evaluator. */
export interface SpreadsheetAiFormulaCellResult {
    SheetID: string;
    Address: string;
    InputHash: string;
    Value: string;
    ErrorMessage?: string | null;
    AccessDenied?: boolean;
}

/** Batch response returned by {@link SpreadsheetHostAdapter.EvaluateAiFormulaBatch}. */
export interface SpreadsheetAiFormulaBatchResult {
    Success: boolean;
    ResultCode?: string;
    ErrorMessage?: string;
    Results?: SpreadsheetAiFormulaCellResult[];
}

/** Saved query metadata returned by {@link SpreadsheetHostAdapter.ResolveQueryMetadata}. */
export interface SpreadsheetResolvedQueryMetadata {
    QueryID?: string;
    QueryName?: string;
    /** Non-server-set client parameter names in positional declaration order. */
    ClientParameterNames: string[];
}

/** Artifact + version resolution returned by {@link SpreadsheetHostAdapter.ResolveImportRangeArtifact}. */
export interface SpreadsheetImportRangeArtifactResolution {
    Found: boolean;
    AccessDenied?: boolean;
    ErrorMessage?: string;
    ArtifactID?: string;
    ArtifactName?: string;
    VersionID?: string;
    ContentMode?: string | null;
    FileID?: string | null;
    Content?: string | null;
    Configuration?: string | null;
    FileBytes?: Uint8Array | ArrayBuffer | null;
}

/**
 * Narrow host adapter covering the ~4 MemberJunction runtime touchpoints of {@link SpreadsheetEngine}.
 */
export interface SpreadsheetHostAdapter {
    /** Returns the default host metadata provider when a caller omits `provider`. */
    GetDefaultProvider?: () => SpreadsheetHostProvider | null | undefined;
    /** Resolves saved-query metadata (ID, Name, client parameters) for `=MJ.QUERY`. */
    ResolveQueryMetadata?: (
        target: string,
        contextUser: SpreadsheetHostUser,
        provider?: SpreadsheetHostProvider | null,
    ) => Promise<SpreadsheetResolvedQueryMetadata | null>;
    /** Executes a `DocumentBlockSpec` for `=MJ.QUERY`, `=MJ.VIEW`, and `RefreshLiveTables`. */
    ExecuteDocumentBlock?: (
        spec: DocumentBlockSpec,
        contextUser: SpreadsheetHostUser,
        provider?: SpreadsheetHostProvider | null,
    ) => Promise<DocumentBlockExecutionResult>;
    /** Projects a frozen snapshot through viewer-scoped FLS (optional `hostArtifactId` required for protected Diagram/Workflow scenes). */
    ProjectFrozenSnapshotForViewer?: (
        spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'> &
            Partial<Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'ArtifactType' | 'VersionID' | 'PageID'>>,
        viewerUser: SpreadsheetHostUser | null | undefined,
        provider?: SpreadsheetHostProvider | null,
        hostArtifactId?: string | null,
    ) => FrozenSnapshotViewerProjection;
    /** Resolves a target artifact, checks read permission, and loads its version content/bytes for `=MJ.IMPORTRANGE`. */
    ResolveImportRangeArtifact?: (params: {
        PrimaryTarget: string;
        VersionNumber?: number;
        ContextUser: SpreadsheetHostUser;
        Provider?: SpreadsheetHostProvider | null;
        VisitedArtifactKeys: readonly string[];
        ResolveFileBytes?: (fileId: string, versionId: string) => Promise<Uint8Array | ArrayBuffer | null>;
    }) => Promise<SpreadsheetImportRangeArtifactResolution>;
    /** Evaluates a batch of `=MJ.AI(...)` cells via the host AI operation. */
    EvaluateAiFormulaBatch?: (params: {
        ArtifactID: string;
        Cells: SpreadsheetAiFormulaCellRequest[];
        ModelOverride?: string | null;
        ContextUser: SpreadsheetHostUser;
        Provider?: SpreadsheetHostProvider | null;
    }) => Promise<SpreadsheetAiFormulaBatchResult>;
    /** Optional error logger for engine diagnostics such as missing worker isolation (falls back to `console.error`). */
    LogError?: (message: string) => void;
}

/**
 * Default L0 fail-closed frozen snapshot projection when no MJ host adapter is attached:
 * - Entity-backed (`Kind === 'EntityView'`) snapshots fail closed (empty `Columns`/`Rows`, blanked `ArtifactContentSnapshot`)
 *   because entity FLS metadata is unavailable in pure L0 mode.
 * - Protected Diagram and Workflow snapshots fail closed (blanked `ArtifactContentSnapshot`) when no
 *   host-verified adapter is registered (§2.7.3, Pass 2B Patch 6).
 * - Other non-entity snapshots pass through their snapshot columns and rows intact.
 */
export function DefaultProjectFrozenSnapshotForViewer(
    spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'> &
        Partial<Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'ArtifactType' | 'VersionID' | 'PageID'>>,
    _viewerUser?: SpreadsheetHostUser | null,
    _provider?: SpreadsheetHostProvider | null,
    _hostArtifactId?: string | null,
): FrozenSnapshotViewerProjection {
    const snap: FrozenBlockSnapshot | null | undefined = spec.FrozenSnapshot;
    if (!snap) {
        return {
            Allowed: false,
            Snapshot: null,
            Columns: [],
            Rows: [],
            ErrorMessage: 'Frozen block is missing a valid FrozenSnapshot payload.',
        };
    }
    const buildRedactedShell = (): FrozenBlockSnapshot => ({
        FrozenAt: snap.FrozenAt,
        FrozenByUserID: snap.FrozenByUserID,
        FrozenByUserName: snap.FrozenByUserName,
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContentSnapshot: '',
        SecurityWarningAcknowledged: snap.SecurityWarningAcknowledged === true,
    });
    if (IsProtectedDiagramArtifactBlock(spec)) {
        return {
            Allowed: false,
            Snapshot: buildRedactedShell(),
            Columns: [],
            Rows: [],
            ErrorMessage:
                'Cannot verify protected Diagram or Workflow frozen snapshot without a registered host-verified adapter.',
        };
    }
    const isEntityBacked =
        spec.Kind === 'EntityView' ||
        Boolean((snap.EntityName ?? '').trim()) ||
        Boolean((spec.EntityName ?? '').trim()) ||
        Boolean((snap.ViewID ?? '').trim()) ||
        Boolean((spec.ViewID ?? '').trim());
    if (isEntityBacked) {
        return {
            Allowed: false,
            Snapshot: buildRedactedShell(),
            Columns: [],
            Rows: [],
            ErrorMessage:
                'Cannot enforce field-level security on frozen snapshot: viewer user or metadata provider is unavailable.',
        };
    }
    return {
        Allowed: true,
        Snapshot: {
            ...snap,
            Columns: snap.Columns,
            Rows: snap.Rows,
        },
        Columns: snap.Columns,
        Rows: snap.Rows,
    };
}

/** Maximum number of `=MJ.AI(...)` cells evaluated in a single batch request (matches server op ceiling). */
export const MAX_AI_FORMULA_BATCH_CELLS_DEFAULT = 50;
