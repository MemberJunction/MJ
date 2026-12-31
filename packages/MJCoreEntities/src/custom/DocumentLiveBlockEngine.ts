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
import {
    BuildBlockIdentityBinding as CoreBuildBlockIdentityBinding,
    BuildFrozenSnapshotCacheKey as CoreBuildFrozenSnapshotCacheKey,
    BuildFrozenSnapshotCanonicalPayload as CoreBuildFrozenSnapshotCanonicalPayload,
    CanActorEditLockedRange as CoreCanActorEditLockedRange,
    ComputeFrozenSnapshotHash as CoreComputeFrozenSnapshotHash,
    DecodeDocumentUtf8Fallback as CoreDecodeDocumentUtf8Fallback,
    EncodeDocumentUtf8Fallback as CoreEncodeDocumentUtf8Fallback,
    GetFrozenSnapshotSigningSecret,
    IsProtectedDiagramArtifactBlock,
    NormalizeFrozenSnapshotIdentityBinding as CoreNormalizeFrozenSnapshotIdentityBinding,
    NormalizeProtectedDiagramLeafType,
    ParseArtifactCommentAnchor as CoreParseArtifactCommentAnchor,
    ParseDocumentBlocks as CoreParseDocumentBlocks,
    ParseDocumentLocks as CoreParseDocumentLocks,
    ProjectDiagramForFreeze,
    ReplaceDocumentBlock as CoreReplaceDocumentBlock,
    ProjectMarkdownFrozenBlocks,
    DocumentBlockSourceFingerprint,
    type DocumentExportDataOptions,
    ResolveFrozenSnapshotSigningSecret,
    ProjectDiagramJsonForFreeze,
    ValidateFrozenDiagramScenePayload,
    ResolveInlineDocumentArtifactIsolated,
    SpreadsheetEngine as CoreSpreadsheetEngine,
    SerializeDocumentBlock as CoreSerializeDocumentBlock,
    SetFrozenSnapshotSigningSecret,
    ToggleHeadingLockInMarkdown as CoreToggleHeadingLockInMarkdown,
    UnfreezeDocumentBlock as CoreUnfreezeDocumentBlock,
    ValidateDocumentEditAgainstLocks as CoreValidateDocumentEditAgainstLocks,
    ValidateFrozenBlockSnapshot as CoreValidateFrozenBlockSnapshot,
    VerifyProtectedDiagramFrozenBlock,
    WORKFLOW_CANONICAL_PAGE_ID,
    type ArtifactCommentAnchor as CoreArtifactCommentAnchor,
    type ArtifactCommentAnchorDomain as CoreArtifactCommentAnchorDomain,
    type ArtifactEmbedMode as CoreArtifactEmbedMode,
    type BlockDataValue as CoreBlockDataValue,
    type BlockRecord as CoreBlockRecord,
    type DocumentBlockColumn as CoreDocumentBlockColumn,
    type DocumentBlockExecutionResult as CoreDocumentBlockExecutionResult,
    type DocumentBlockKind as CoreDocumentBlockKind,
    type DocumentBlockMode as CoreDocumentBlockMode,
    type DocumentBlockSpec as CoreDocumentBlockSpec,
    type DocumentEmbedDisplayMode as CoreDocumentEmbedDisplayMode,
    type DocumentLockScope as CoreDocumentLockScope,
    type DocumentLockedRange as CoreDocumentLockedRange,
    type FrozenBlockSnapshot as CoreFrozenBlockSnapshot,
    type FrozenSnapshotCacheKeySpec as CoreFrozenSnapshotCacheKeySpec,
    type FrozenSnapshotHashablePayload as CoreFrozenSnapshotHashablePayload,
    type FrozenSnapshotIdentityBinding as CoreFrozenSnapshotIdentityBinding,
    type FrozenSnapshotViewerProjection as CoreFrozenSnapshotViewerProjection,
    type ParsedDocumentSegment as CoreParsedDocumentSegment,
    type SpreadsheetChartExtractResult as CoreSpreadsheetChartExtractResult,
    type SpreadsheetChartExtractorAsyncFn as CoreSpreadsheetChartExtractorAsyncFn,
    type SpreadsheetChartExtractorFn as CoreSpreadsheetChartExtractorFn,
    type SpreadsheetXlsxChartExtractorAsyncFn as CoreSpreadsheetXlsxChartExtractorAsyncFn,
    type SpreadsheetXlsxChartExtractorFn as CoreSpreadsheetXlsxChartExtractorFn,
    type SpreadsheetXlsxWorkbookExtractorAsyncFn as CoreSpreadsheetXlsxWorkbookExtractorAsyncFn,
    type SpreadsheetXlsxWorkbookExtractorFn as CoreSpreadsheetXlsxWorkbookExtractorFn,
} from '@memberjunction/artifacts-core';
import { ArtifactPermissionEngine } from './ArtifactPermissionDelegate';
import {
    BuildRedactedDeniedSnapshot,
    BuildSignedFrozenDiagramBlockSpec,
    VerifyAndProjectProtectedDiagramSnapshot,
} from './diagram-block-projection';
import { QueryEngine } from '../engines/QueryEngine';
import type { MJQueryEntityExtended } from './MJQueryEntityExtended';

export type BlockDataValue = CoreBlockDataValue;
export type BlockRecord = CoreBlockRecord;
export type ArtifactCommentAnchorDomain = CoreArtifactCommentAnchorDomain;
export type ArtifactCommentAnchor = CoreArtifactCommentAnchor;
export type SpreadsheetChartExtractResult = CoreSpreadsheetChartExtractResult;
export type SpreadsheetChartExtractorFn = CoreSpreadsheetChartExtractorFn;
export type SpreadsheetChartExtractorAsyncFn = CoreSpreadsheetChartExtractorAsyncFn;
export type SpreadsheetXlsxChartExtractorFn = CoreSpreadsheetXlsxChartExtractorFn;
export type SpreadsheetXlsxChartExtractorAsyncFn = CoreSpreadsheetXlsxChartExtractorAsyncFn;
export type SpreadsheetXlsxWorkbookExtractorFn = CoreSpreadsheetXlsxWorkbookExtractorFn;
export type SpreadsheetXlsxWorkbookExtractorAsyncFn = CoreSpreadsheetXlsxWorkbookExtractorAsyncFn;
export type DocumentBlockKind = CoreDocumentBlockKind;
export type DocumentBlockMode = CoreDocumentBlockMode;
export type DocumentEmbedDisplayMode = CoreDocumentEmbedDisplayMode;
export type ArtifactEmbedMode = CoreArtifactEmbedMode;
export type DocumentBlockColumn = CoreDocumentBlockColumn;
export type FrozenSnapshotIdentityBinding = CoreFrozenSnapshotIdentityBinding;
export type FrozenBlockSnapshot = CoreFrozenBlockSnapshot;
export type DocumentBlockSpec = CoreDocumentBlockSpec;
export type DocumentLockScope = CoreDocumentLockScope;
export type DocumentLockedRange = CoreDocumentLockedRange;
export type DocumentBlockExecutionResult = CoreDocumentBlockExecutionResult;
export type FrozenSnapshotViewerProjection = CoreFrozenSnapshotViewerProjection;
export type ParsedDocumentSegment = CoreParsedDocumentSegment;
export type FrozenSnapshotHashablePayload = CoreFrozenSnapshotHashablePayload;
export type FrozenSnapshotCacheKeySpec = CoreFrozenSnapshotCacheKeySpec;

export const NormalizeFrozenSnapshotIdentityBinding = CoreNormalizeFrozenSnapshotIdentityBinding;
export const BuildBlockIdentityBinding = CoreBuildBlockIdentityBinding;
export const ValidateFrozenBlockSnapshot = CoreValidateFrozenBlockSnapshot;
export const BuildFrozenSnapshotCanonicalPayload = CoreBuildFrozenSnapshotCanonicalPayload;
export const BuildFrozenSnapshotCacheKey = CoreBuildFrozenSnapshotCacheKey;
export const ComputeFrozenSnapshotHash = CoreComputeFrozenSnapshotHash;
export const EncodeDocumentUtf8Fallback = CoreEncodeDocumentUtf8Fallback;
export const DecodeDocumentUtf8Fallback = CoreDecodeDocumentUtf8Fallback;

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
        // fls-guard: filter EntityView live block columns and rows using GetEffectiveDeniedReadFields + ProjectEntityValueRowsForUser
        const deniedFields = entityInfo.EffectiveReadFieldSecurityApplies
            ? new Set(Array.from(entityInfo.GetEffectiveDeniedReadFields(user)).map((f) => f.trim().toLowerCase()))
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
            if (entityInfo.EffectiveReadFieldSecurityApplies) {
                for (const denied of entityInfo.GetEffectiveDeniedReadFields(user)) {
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

        const artifactRow =
            artifactRes.Success
                ? ((artifactRes.Results?.[0] as { ID: string; Name: string; Type: string } | undefined) ?? null)
                : null;
        const versionRow =
            versionRes.Success
                ? ((versionRes.Results?.[0] as
                      | {
                            ID: string;
                            ArtifactID?: string;
                            VersionNumber: number;
                            ContentMode?: string | null;
                            FileID?: string | null;
                            Content?: string | null;
                            Configuration?: string | null;
                        }
                      | undefined) ?? null)
                : null;

        if (!artifactRes.Success || !versionRes.Success) {
            return buildErrorResult(spec, 'Failed to query embedded artifact or version metadata.');
        }

        if (!artifactRow) {
            return buildErrorResult(spec, `Embedded artifact '${spec.ArtifactID}' was not found.`);
        }

        if (!versionRow || (versionRow.ArtifactID && !UUIDsEqual(versionRow.ArtifactID, artifactRow.ID))) {
            return buildErrorResult(spec, `Requested version for embedded artifact '${spec.ArtifactID}' was not found.`);
        }

        const resolvedType = artifactRow.Type || '';
        const protectedLeaf = NormalizeProtectedDiagramLeafType(resolvedType);
        if (protectedLeaf) {
            const rawContent = versionRow.Content ?? '';
            if (!rawContent.trim()) {
                return buildErrorResult(spec, `Embedded ${protectedLeaf} version has no content to render.`);
            }
            const pageId = protectedLeaf === 'Workflow' ? WORKFLOW_CANONICAL_PAGE_ID : spec.PageID;
            try {
                const safeScene = ProjectDiagramForFreeze(rawContent, {
                    SourceType: protectedLeaf,
                    SourceArtifactID: artifactRow.ID,
                    SourceVersionID: versionRow.ID,
                    PageID: pageId,
                    Title: spec.Title || artifactRow.Name,
                });
                return {
                    BlockID: spec.BlockID,
                    Kind: spec.Kind,
                    Mode: 'Live',
                    Success: true,
                    Columns: [],
                    Rows: [],
                    TotalRowCount: 0,
                    ArtifactContent: JSON.stringify(safeScene),
                    ArtifactType: protectedLeaf,
                    ArtifactName: artifactRow.Name,
                    ArtifactVersionNumber: versionRow.VersionNumber ?? 1,
                    CanEditArtifact: protectedLeaf === 'Diagram' && perms.CanEdit && !spec.VersionID,
                };
            } catch (err) {
                return buildErrorResult(
                    spec,
                    err instanceof Error ? err.message : `Embedded ${protectedLeaf} failed safe visual projection.`,
                );
            }
        }

        const resolvedNonProtectedType = resolvedType || spec.ArtifactType || '';
        let resolvedContent = versionRow.Content ?? '';
        let skipChartReEvaluate = false;
        if (versionRow.ContentMode === 'File' && !resolvedContent) {
            const fileBytes = versionRow.FileID
                ? await DocumentLiveBlockEngine.Instance.LoadArtifactFileBytes(versionRow.FileID, user, provider)
                : null;
            if (fileBytes) {
                if (spec.EmbedMode !== 'Inline' && (spec.SheetChartID || spec.SheetRange)) {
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
                    const slicedPayload = this.serializeSpreadsheetSlice(spec, dataset);
                    return {
                        BlockID: spec.BlockID,
                        Kind: spec.Kind,
                        Mode: 'Live',
                        Success: true,
                        Columns: dataset.Columns,
                        Rows: dataset.Rows,
                        TotalRowCount: dataset.Rows.length,
                        ArtifactContent: slicedPayload,
                        ArtifactType: resolvedNonProtectedType,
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
                    ArtifactType: resolvedNonProtectedType,
                    ArtifactName: artifactRow.Name,
                    ArtifactVersionNumber: versionRow.VersionNumber ?? 1,
                    CanEditArtifact: perms.CanEdit && !spec.VersionID
                };
            }
        }

        if (spec.EmbedMode === 'Inline') {
            const result = await ResolveInlineDocumentArtifactIsolated(
                new CoreSpreadsheetEngine(), { ...spec, ArtifactType: resolvedNonProtectedType }, resolvedContent, versionRow.Configuration, versionRow.ID
            );
            return {
                ...result,
                ArtifactContent: result.Success && (spec.SheetChartID || spec.SheetRange)
                    ? this.serializeSpreadsheetSlice(spec, result) : result.ArtifactContent,
                ArtifactName: artifactRow.Name,
                ArtifactVersionNumber: versionRow.VersionNumber ?? 1,
                CanEditArtifact: perms.CanEdit && !spec.VersionID
            };
        }

        if (spec.SheetChartID || spec.SheetRange) {
            const dataset = await DocumentLiveBlockEngine.Instance.ExtractSpreadsheetChartDatasetAsync(
                resolvedContent,
                versionRow.Configuration ?? null,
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
            const slicedPayload = this.serializeSpreadsheetSlice(spec, dataset);
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Live',
                Success: true,
                Columns: dataset.Columns,
                Rows: dataset.Rows,
                TotalRowCount: dataset.Rows.length,
                ArtifactContent: slicedPayload,
                ArtifactType: resolvedNonProtectedType,
                ArtifactName: artifactRow.Name,
                ArtifactVersionNumber: versionRow.VersionNumber ?? 1,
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
                    VersionNumber: versionRow.VersionNumber ?? 1
                }
            ],
            TotalRowCount: 1,
            ArtifactContent: versionRow.Content ?? '',
            ArtifactType: resolvedNonProtectedType,
            ArtifactName: artifactRow.Name,
            ArtifactVersionNumber: versionRow?.VersionNumber ?? 1,
            ...(versionRow?.ID ? { ArtifactVersionID: versionRow.ID } : {}),
            CanEditArtifact: perms.CanEdit && !spec.VersionID
        };
    }

    private serializeSpreadsheetSlice(spec: DocumentBlockSpec, dataset: SpreadsheetChartExtractResult): string {
        return JSON.stringify({
            Kind: 'SpreadsheetSlice',
            SheetID: spec.SheetID ?? null,
            ChartID: spec.SheetChartID ?? null,
            Range: spec.SheetRange ?? null,
            Columns: dataset.Columns,
            Rows: dataset.Rows
        });
    }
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
        SetFrozenSnapshotSigningSecret(secret);
    }

    /**
     * Returns the explicitly configured server HMAC signing secret, if any (`B7`).
     */
    public GetSigningSecret(): string | null {
        return GetFrozenSnapshotSigningSecret();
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
        return ResolveFrozenSnapshotSigningSecret(explicitSecret);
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
        serverParameters?: BlockRecord,
        hostArtifactId?: string | null
    ): Promise<DocumentBlockExecutionResult> {
        if (!user) {
            return buildErrorResult(spec, 'Authenticated user context is required to execute a block.');
        }
        if (spec.Mode === 'Frozen') {
            return buildFrozenExecutionResult(spec, provider ?? Metadata.Provider, user, hostArtifactId);
        }
        const activeProvider = provider ?? Metadata.Provider;
        if (!activeProvider) {
            return buildErrorResult(spec, 'Metadata provider is not initialized.');
        }
        const handler = this.GetBlockHandler(spec.Kind);
        if (!handler) {
            return buildErrorResult(spec, `Unsupported block kind '${spec.Kind}'.`);
        }
        const request = structuredClone(spec);
        const DescriptorFingerprint = DocumentBlockSourceFingerprint(request);
        const result = await handler.Execute(request, activeProvider, user, serverParameters);
        return { ...result, DescriptorFingerprint };
    }

    /**
     * Freezes a live block into a point-in-time snapshot (`Mode = 'Frozen'`, `O5`, §2.7.2).
     *
     * Requires `acknowledgeSecurityWarning === true` to confirm the user accepted the modal
     * warning that freezing bakes their currently visible rows into the artifact.
     * For protected `Diagram` and `Workflow` artifacts, resolves the authoritative leaf and
     * persisted version once as `user`, calls `ProjectDiagramForFreeze()` BEFORE HMAC signing,
     * masks every KPI card, and requires a trusted `hostArtifactId`.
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

        const activeProvider = provider ?? Metadata.Provider;
        if (spec.Kind === 'Artifact') {
            const protectedFreeze = await this.tryFreezeProtectedArtifactBlock(
                spec,
                user,
                activeProvider,
                signingSecret,
                hostArtifactId,
            );
            if (protectedFreeze) {
                return protectedFreeze;
            }
        }

        const liveSpec: DocumentBlockSpec = { ...spec, Mode: 'Live', FrozenSnapshot: undefined };
        const result = await this.ExecuteBlock(liveSpec, user, activeProvider, undefined, hostArtifactId);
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

        const resolvedArtifactType = (result.ArtifactType ?? spec.ArtifactType ?? '').trim();
        const isProtectedDiagram = spec.Kind === 'Artifact' && resolvedArtifactType.toLowerCase() === 'diagram';
        let projectedArtifactContent = result.ArtifactContent;
        let projectedColumns = result.Columns;
        let projectedRows = result.Rows;
        let projectedTotalRowCount = result.TotalRowCount;
        let resolvedVersionId = spec.VersionID ?? result.ArtifactVersionID ?? undefined;
        let resolvedPageId = spec.PageID ?? undefined;

        if (isProtectedDiagram) {
            if (!spec.ArtifactID || !resolvedVersionId) {
                return {
                    Success: false,
                    ErrorMessage: 'Cannot freeze Diagram block without verified ArtifactID and persisted VersionID.'
                };
            }
            try {
                const projected = ProjectDiagramJsonForFreeze(result.ArtifactContent ?? '', {
                    SourceType: 'Diagram',
                    SourceArtifactID: spec.ArtifactID,
                    SourceVersionID: resolvedVersionId,
                    PageID: resolvedPageId ?? undefined
                });
                projectedArtifactContent = JSON.stringify(projected);
                projectedColumns = [];
                projectedRows = [];
                projectedTotalRowCount = 0;
                resolvedPageId = projected.PageID;
            } catch (err) {
                return {
                    Success: false,
                    ErrorMessage: err instanceof Error ? err.message : 'Failed to project Diagram for frozen snapshot.'
                };
            }
        }

        const resolvedSpecForBinding: DocumentBlockSpec = {
            ...spec,
            ...(resolvedEntityName ? { EntityName: resolvedEntityName } : {}),
            ...(resolvedViewId ? { ViewID: resolvedViewId } : {}),
            ...(resolvedViewName ? { ViewName: resolvedViewName } : {}),
            ...(resolvedVersionId ? { VersionID: resolvedVersionId } : {}),
            ...(resolvedPageId ? { PageID: resolvedPageId } : {})
        };
        const binding = BuildBlockIdentityBinding(resolvedSpecForBinding, hostArtifactId);

        const snapshotBase: FrozenBlockSnapshot = {
            FrozenAt: new Date().toISOString(),
            FrozenByUserID: user.ID,
            FrozenByUserName: user.Name || user.Email || user.ID,
            Columns: projectedColumns,
            Rows: projectedRows,
            TotalRowCount: projectedTotalRowCount,
            ArtifactContentSnapshot: projectedArtifactContent,
            ArtifactTypeSnapshot: isProtectedDiagram ? 'Diagram' : result.ArtifactType,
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
                ...(resolvedVersionId ? { VersionID: resolvedVersionId } : {}),
                ...(resolvedPageId ? { PageID: resolvedPageId } : {}),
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

    private async tryFreezeProtectedArtifactBlock(
        spec: DocumentBlockSpec,
        user: UserInfo,
        provider: IMetadataProvider | null | undefined,
        signingSecret: string | undefined,
        hostArtifactId: string | null | undefined,
    ): Promise<{ Success: boolean; UpdatedSpec?: DocumentBlockSpec; ErrorMessage?: string } | null> {
        if (!user) {
            return IsProtectedDiagramArtifactBlock(spec)
                ? { Success: false, ErrorMessage: 'Authenticated user is required to freeze a protected embed.' }
                : null;
        }
        if (!provider) {
            // Allow unit-test / ExecuteBlock-driven Diagram freeze fallback (`ProjectDiagramJsonForFreeze`),
            // which still projects and HMAC-signs fail-closed before returning a frozen snapshot.
            return null;
        }
        const sourceId = spec.ArtifactID?.trim();
        if (!sourceId) {
            return { Success: false, ErrorMessage: 'Artifact block requires an ArtifactID.' };
        }
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, sourceId, user);
        if (!perms.CanRead) {
            return { Success: false, ErrorMessage: perms.Reason || 'Access denied reading embedded artifact for freeze.' };
        }

        const rv = RunView.FromMetadataProvider(provider);
        const safeArtifactId = EscapeSQLString(sourceId);
        // Preserve deliberate author VersionID pins across re-freezes; only clear the
        // VersionID when it was introduced by freezing an unpinned link (§2.7.3).
        const isRefreeze = spec.Mode === 'Frozen' || Boolean(spec.FrozenSnapshot);
        const hasVersionId = typeof spec.VersionID === 'string' && spec.VersionID.trim().length > 0;
        const versionPinnedByFreeze = isRefreeze
            ? spec.FrozenSnapshot?.VersionPinnedByFreeze === true || !hasVersionId
            : !hasVersionId;
        const hasPageId = typeof spec.PageID === 'string' && spec.PageID.trim().length > 0;
        const pagePinnedByFreeze = isRefreeze
            ? spec.FrozenSnapshot?.PagePinnedByFreeze === true || !hasPageId
            : !hasPageId;
        const requestedVersionId = versionPinnedByFreeze ? undefined : spec.VersionID?.trim();
        const versionFilter = requestedVersionId
            ? `ArtifactID='${safeArtifactId}' AND ID='${EscapeSQLString(requestedVersionId)}'`
            : `ArtifactID='${safeArtifactId}'`;
        const [artifactRes, versionRes] = await rv.RunViews(
            [
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${safeArtifactId}'`,
                    Fields: ['ID', 'Name', 'Type'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: versionFilter,
                    OrderBy: 'VersionNumber DESC',
                    Fields: ['ID', 'ArtifactID', 'VersionNumber', 'ContentMode', 'Content'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
            ],
            user,
        );
        if (!artifactRes.Success || !versionRes.Success) {
            return { Success: false, ErrorMessage: 'Failed to resolve embedded artifact or version for freeze.' };
        }
        const artifactRow = (artifactRes.Results?.[0] as { ID: string; Name: string; Type: string } | undefined) ?? null;
        const versionRow = (versionRes.Results?.[0] as { ID: string; ArtifactID?: string; VersionNumber: number; Content?: string | null } | undefined) ?? null;
        if (!artifactRow) {
            return { Success: false, ErrorMessage: `Embedded artifact '${sourceId}' was not found.` };
        }
        const authoritativeLeaf = NormalizeProtectedDiagramLeafType(artifactRow.Type);
        if (!authoritativeLeaf) {
            if (IsProtectedDiagramArtifactBlock(spec)) {
                return {
                    Success: false,
                    ErrorMessage: `Artifact '${sourceId}' has authoritative type '${artifactRow.Type}', not a protected Diagram or Workflow.`,
                };
            }
            return null;
        }
        if (!versionRow || (versionRow.ArtifactID && !UUIDsEqual(versionRow.ArtifactID, artifactRow.ID))) {
            return { Success: false, ErrorMessage: `Persisted version for ${authoritativeLeaf} '${sourceId}' was not found.` };
        }
        const { FrozenSnapshot: _droppedOldSnapshot, ...sanitizedSpec } = spec;
        return BuildSignedFrozenDiagramBlockSpec({
            Spec: {
                ...sanitizedSpec,
                Mode: 'Live',
                VersionID: versionPinnedByFreeze ? null : requestedVersionId ?? null,
                PageID: pagePinnedByFreeze ? undefined : spec.PageID?.trim(),
            },
            AuthoritativeLeaf: authoritativeLeaf,
            RawSourceContent: versionRow.Content ?? '',
            ResolvedArtifactID: artifactRow.ID,
            ResolvedArtifactName: artifactRow.Name,
            ResolvedVersionID: versionRow.ID,
            ActorUser: user,
            HostArtifactID: hostArtifactId,
            SigningSecret: signingSecret,
            VersionPinnedByFreeze: versionPinnedByFreeze,
            PagePinnedByFreeze: pagePinnedByFreeze,
        });
    }

    /**
     * Converts a frozen block back to `'Live'` mode, clearing its static `FrozenSnapshot`.
     */
    public UnfreezeBlock(spec: DocumentBlockSpec): DocumentBlockSpec {
        return CoreUnfreezeDocumentBlock(spec);
    }

    /**
     * Serializes a {@link DocumentBlockSpec} into a canonical Markdown `:::mj-block` fenced directive.
     */
    public SerializeBlockToMarkdownDirective(spec: DocumentBlockSpec): string {
        return CoreSerializeDocumentBlock(spec);
    }

    /**
     * Parses `<!-- mj-lock: owner-only -->` directives, `<!-- /mj-lock -->` spans, heading section locks,
     * and `"Locked": true` `:::mj-block` specs into 1-based {@link DocumentLockedRange} entries (`§6.2`).
     */
    public ParseDocumentLocks(markdown: string): DocumentLockedRange[] {
        return CoreParseDocumentLocks(markdown);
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
        return CoreCanActorEditLockedRange(lock, actorUserId, ownerUserId, isEditor);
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
        return CoreValidateDocumentEditAgainstLocks(originalMarkdown, nextMarkdown, actorUserId, ownerUserId, isEditor);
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
        return CoreToggleHeadingLockInMarkdown(markdown, headingLineNumber, locked, actorUserId, ownerUserId, isEditor);
    }

    /**
     * Parses structured comment/suggestion anchor metadata across Markdown, Spreadsheet,
     * Presentation, and Whiteboard artifacts (`NW-3`).
     */
    public ParseArtifactCommentAnchor(raw: BlockRecord | string | null | undefined): ArtifactCommentAnchor | null {
        return CoreParseArtifactCommentAnchor(raw);
    }

    /**
     * Parses a Markdown document into alternating `'markdown'` prose segments and `'mj-block'`
     * embedded block segments.
     */
    public ParseMarkdownDirectives(markdown: string): ParsedDocumentSegment[] {
        return CoreParseDocumentBlocks(markdown);
    }

    /**
     * Replaces or deletes an embedded `:::mj-block` in `markdown` by `blockId`.
     */
    public UpdateBlockInMarkdown(
        markdown: string,
        blockId: string,
        updatedSpec: DocumentBlockSpec | null
    ): { Found: boolean; Markdown: string } {
        return CoreReplaceDocumentBlock(markdown, blockId, updatedSpec);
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

    /** Verify host binding and project snapshot rows before handing Markdown to a transfer adapter. */
    public ProjectMarkdownForExport(
        markdown: string, user: UserInfo, provider: IMetadataProvider, hostArtifactId: string,
        policy?: Pick<DocumentExportDataOptions, 'Strict' | 'AllowSampledData'>
    ): string {
        return ProjectMarkdownFrozenBlocks(markdown, {
            ...policy, ...this.DocumentExportOptionsForViewer(user, provider, hostArtifactId),
        });
    }

    public DocumentExportOptionsForViewer(
        user: UserInfo, provider: IMetadataProvider, hostArtifactId: string
    ): DocumentExportDataOptions {
        return {
            VerifyFrozenSnapshot: spec =>
                IsProtectedDiagramArtifactBlock(spec)
                    ? VerifyAndProjectProtectedDiagramSnapshot(
                          spec,
                          hostArtifactId,
                          this.GetSigningSecret() ?? undefined
                      ).Allowed
                    : ValidateFrozenBlockSnapshot(
                          spec.FrozenSnapshot,
                          undefined,
                          BuildBlockIdentityBinding(spec, hostArtifactId)
                      ).Valid,
            ProjectFrozenSnapshot: spec => this.ProjectFrozenSnapshotForViewer(spec, user, provider, hostArtifactId)
        };
    }

    /** Compare the whole entity key, including fields fetched solely for record navigation.
     * Only names are resolved here. Both sets of values must come from viewer-projected rows. */
    public GetSnapshotPrimaryKeyFields(snapshot: FrozenBlockSnapshot, provider?: IMetadataProvider | null): string[] {
        const name = snapshot.EntityName?.trim() || boundSnapshotEntityName(snapshot);
        const entity = name ? provider?.EntityByName(name) : undefined;
        return entity?.PrimaryKeys?.map(field => field.Name) ?? [];
    }

    /**
     * Projects a frozen snapshot's columns and rows through viewer-scoped FLS.
     * Resolves entity metadata exclusively from authenticated snapshot identity (name or binding),
     * rejects conflicting outer metadata, enforces host-bound verification on protected Diagram and
     * Workflow scenes, and fails closed with a freshly redacted shell (`ArtifactContentSnapshot: ''`)
     * on EVERY denied branch (§2.7.3).
     */
    public ProjectFrozenSnapshotForViewer(
        spec: Pick<DocumentBlockSpec, 'Kind' | 'EntityName' | 'ViewID' | 'FrozenSnapshot'> &
            Partial<Pick<DocumentBlockSpec, 'BlockID' | 'ArtifactID' | 'ArtifactType' | 'VersionID' | 'PageID'>>,
        viewerUser: UserInfo | null | undefined,
        provider?: IMetadataProvider | null,
        hostArtifactId?: string | null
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
        if (IsProtectedDiagramArtifactBlock(spec)) {
            return VerifyAndProjectProtectedDiagramSnapshot(
                spec,
                hostArtifactId,
                this.GetSigningSecret() ?? undefined
            );
        }
        const activeProvider = provider ?? Metadata.Provider;
        const projected = scrubFrozenSnapshotForViewer(snap, spec, activeProvider, viewerUser ?? undefined);
        if (!projected.Allowed) {
            return {
                Allowed: false,
                Snapshot: BuildRedactedDeniedSnapshot(snap),
                Columns: [],
                Rows: [],
                ErrorMessage: projected.ErrorMessage
            };
        }
        return {
            Allowed: true,
            Snapshot: {
                ...snap,
                ...(projected.EntityName ? { EntityName: projected.EntityName } : {}),
                Columns: projected.Columns,
                Rows: projected.Rows
            },
            Columns: projected.Columns,
            Rows: projected.Rows
        };
    }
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

/** Legacy bindings can carry a bare entity name or an entity-view:<id>|<name> pair.
 * Query names and view-only identifiers do not identify an entity. */
function boundSnapshotEntityName(snapshot: FrozenBlockSnapshot): string | undefined {
    const binding = snapshot.Binding;
    const target = binding?.SourceTargetID?.trim();
    if (!target || (binding?.Kind && binding.Kind !== 'EntityView')) return undefined;
    if (/^entity-view:/i.test(target)) return target.split('|')[1]?.trim();
    return /^view-name:/i.test(target) || IsValidUUID(target) ? undefined : target;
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
): { Allowed: boolean; EntityName?: string; Columns: DocumentBlockColumn[]; Rows: BlockRecord[]; ErrorMessage?: string } {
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
    const visibleSnapshot = { Allowed: true, EntityName: identity.EntityName, Columns: snap.Columns, Rows: snap.Rows };
    if (!entityInfo.EffectiveReadFieldSecurityApplies) {
        return visibleSnapshot;
    }
    // fls-guard: project FrozenBlockSnapshot rows and columns against viewer FLS before returning
    const deniedFields = new Set(Array.from(entityInfo.GetEffectiveDeniedReadFields(user)).map((f) => f.trim().toLowerCase()));
    if (deniedFields.size === 0) {
        return visibleSnapshot;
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
    return { Allowed: true, EntityName: identity.EntityName, Columns: visibleColumns, Rows: scrubbedRows };
}

function buildFrozenExecutionResult(
    spec: DocumentBlockSpec,
    provider?: IMetadataProvider | null,
    user?: UserInfo,
    hostArtifactId?: string | null
): DocumentBlockExecutionResult {
    if (IsProtectedDiagramArtifactBlock(spec)) {
        const projected = VerifyAndProjectProtectedDiagramSnapshot(spec, hostArtifactId);
        if (!projected.Allowed || !projected.Snapshot || !spec.FrozenSnapshot) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Frozen',
                Success: false,
                AccessDenied: true,
                ErrorMessage: projected.ErrorMessage ?? 'Frozen Diagram/Workflow snapshot verification failed.',
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContent: ''
            };
        }
        const snap = spec.FrozenSnapshot;
        const frozenByUserName = snap.FrozenByUserName || snap.FrozenByUserID;
        const snapshotCacheKey = BuildFrozenSnapshotCacheKey(
            { ...spec, ViewerUserID: user?.ID },
            hostArtifactId
        );
        return {
            BlockID: spec.BlockID,
            Kind: spec.Kind,
            Mode: 'Frozen',
            Success: true,
            Columns: [],
            Rows: [],
            TotalRowCount: 0,
            EmbedDisplayMode: 'snapshot',
            ArtifactContent: projected.Snapshot.ArtifactContentSnapshot ?? '',
            ArtifactType: projected.Snapshot.ArtifactTypeSnapshot ?? spec.ArtifactType ?? 'Diagram',
            CanEditArtifact: false,
            FrozenMetadata: {
                FrozenAt: snap.FrozenAt,
                FrozenByUserID: snap.FrozenByUserID,
                FrozenByUserName: frozenByUserName,
                SnapshotVerified: true
            },
            FrozenSnapshot: {
                SnapshotVerified: true,
                FrozenAt: snap.FrozenAt,
                FrozenByUserID: snap.FrozenByUserID,
                FrozenByUserName: frozenByUserName,
                SnapshotContentHash: snap.SnapshotContentHash,
                SnapshotCacheKey: snapshotCacheKey
            }
        };
    }

    const validation = ValidateFrozenBlockSnapshot(
        spec.FrozenSnapshot,
        undefined,
        BuildBlockIdentityBinding(spec, hostArtifactId)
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
            TotalRowCount: 0,
            ArtifactContent: ''
        };
    }

    const snap = spec.FrozenSnapshot;
    const isProtectedDiagram =
        spec.Kind === 'Artifact' &&
        ((snap.ArtifactTypeSnapshot ?? spec.ArtifactType ?? '').trim().toLowerCase() === 'diagram');
    if (isProtectedDiagram) {
        const payloadCheck = ValidateFrozenDiagramScenePayload(snap.ArtifactContentSnapshot, {
            SourceType: 'Diagram',
            SourceArtifactID: spec.ArtifactID ?? '',
            SourceVersionID: spec.VersionID ?? undefined,
            PageID: spec.PageID ?? undefined
        });
        if (!validation.SnapshotVerified || !payloadCheck.Valid) {
            return {
                BlockID: spec.BlockID,
                Kind: spec.Kind,
                Mode: 'Frozen',
                Success: false,
                AccessDenied: true,
                ErrorMessage: payloadCheck.ErrorMessage ?? 'Frozen Diagram snapshot failed verification.',
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
                ArtifactContent: ''
            };
        }
    }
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
            TotalRowCount: 0,
            ArtifactContent: ''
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
    const snapshotCacheKey = BuildFrozenSnapshotCacheKey(spec, hostArtifactId);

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
