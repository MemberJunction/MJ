/**
 * L3 live embed slot hydrator executing `EntityView`, `SavedQuery`, and nested `Artifact`
 * embed slots through `IMetadataProvider` with strict viewer FLS enforcement, canonical
 * dialect-aware `SQLExpressionValidator` / `ScanSQLForScreening` clause screening, and
 * `IMJDatasetSchema` adaptation for `@memberjunction/display-core` / `@memberjunction/display-react`.
 */

import {
    RunView,
    type EntityInfo,
    type IMetadataProvider,
    type IRunQueryProvider,
    type QueryInfo,
    type UserInfo,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    IsValidUUID,
    ScanSQLForScreening,
    SQL_SCREENING_DIALECTS,
    SQLExpressionValidator,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    ArtifactEmbedColumn,
    ArtifactEmbedSlotRequest,
} from '@memberjunction/artifacts-core';
import type { DisplayFieldValue, DisplayRecord } from '@memberjunction/display-core';
import {
    EntitySchemaAdapter,
    GetDeniedFieldSet,
    QuerySchemaAdapter,
    type IMJDatasetSchema,
} from '@memberjunction/viewing-core';
import { LoadLiveArtifact, type LoadedLiveArtifact } from './artifact-loader.js';

export type HydratedEmbedResult =
    | {
        Kind: 'tabular';
        Title: string;
        Schema: IMJDatasetSchema;
        Rows: DisplayRecord[];
        Columns: ArtifactEmbedColumn[];
        TotalRowCount: number;
    }
    | {
        Kind: 'artifact';
        Title: string;
        Artifact: LoadedLiveArtifact;
    }
    | {
        Kind: 'error';
        Title: string;
        ErrorMessage: string;
    };

const DEFAULT_EMBED_MAX_ROWS = 50; // Sensible preview row cap for live embedded data blocks when MaxRows is omitted
const MAX_EMBED_MAX_ROWS = 500; // Hard safety cap preventing document-authored MaxRows=0 or 1e9 from unbounded scans

/**
 * Clamp document-authored `MaxRows` strictly to `[1, MAX_EMBED_MAX_ROWS]` (M1).
 * `0`, negative, non-finite, or omitted values fall back to `DEFAULT_EMBED_MAX_ROWS`.
 */
export function ClampEmbedMaxRows(rawMaxRows: number | undefined): number {
    if (typeof rawMaxRows !== 'number' || !Number.isFinite(rawMaxRows) || rawMaxRows <= 0) {
        return DEFAULT_EMBED_MAX_ROWS;
    }
    return Math.min(MAX_EMBED_MAX_ROWS, Math.max(1, Math.floor(rawMaxRows)));
}

/**
 * Screen an untrusted document-authored `ExtraFilter` clause using `@memberjunction/global`'s
 * dialect-aware `SQLExpressionValidator` and `ScanSQLForScreening` across all SQL dialects
 * (SQL Server + PostgreSQL) plus balanced-parenthesis verification (M1).
 */
export function ValidateEmbedExtraFilter(clause: string | undefined): string | null {
    if (!clause) {
        return null;
    }
    const trimmed = clause.trim();
    if (!trimmed) {
        return null;
    }
    const validation = SQLExpressionValidator.Instance.validate(trimmed, {
        context: 'where_clause',
    });
    if (!validation.valid) {
        return validation.error || 'Embedded ExtraFilter was rejected by SQL safety validation.';
    }
    // Also verify clean classification, zero SQL comments, and balanced parentheses across all dialects
    for (const dialect of SQL_SCREENING_DIALECTS) {
        const scanned = ScanSQLForScreening(trimmed, dialect);
        if (!scanned.Classified) {
            return scanned.Error || 'Embedded ExtraFilter contains malformed SQL syntax.';
        }
        if (scanned.CommentCount > 0) {
            return 'SQL comments are not permitted in embedded ExtraFilter clauses.';
        }
        let depth = 0;
        for (let i = 0; i < scanned.Code.length; i += 1) {
            const ch = scanned.Code[i];
            if (ch === '(') depth += 1;
            else if (ch === ')') {
                depth -= 1;
                if (depth < 0) {
                    return 'Unbalanced parentheses in embedded ExtraFilter clause.';
                }
            }
        }
        if (depth !== 0) {
            return 'Unbalanced parentheses in embedded ExtraFilter clause.';
        }
    }
    return null;
}

function isRunQueryProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunQueryProvider {
    return 'RunQuery' in provider && typeof (provider as Partial<IRunQueryProvider>).RunQuery === 'function';
}

async function resolveViewAndEntityForEmbed(
    provider: IMetadataProvider,
    request: ArtifactEmbedSlotRequest,
    user: UserInfo,
): Promise<{ EntityInfo: EntityInfo | null; ResolvedViewID?: string; ErrorMessage?: string }> {
    // When ViewID or ViewName is supplied, ALWAYS resolve the saved view FIRST (ignoring any decoy
    // EntityName on the directive) so permission checks and RunView execute against the exact same view & entity (H2c/M5).
    if (request.ViewID || request.ViewName) {
        if (request.ViewID && !IsValidUUID(request.ViewID)) {
            return { EntityInfo: null, ErrorMessage: `Invalid ViewID "${request.ViewID}": expected a UUID.` };
        }
        const rv = RunView.FromMetadataProvider(provider);
        const viewRes = await rv.RunView<{ ID?: string; EntityID?: string; Entity?: string }>(
            {
                EntityName: 'MJ: User Views',
                Fields: ['ID', 'EntityID', 'Entity'],
                ExtraFilter: request.ViewID
                    ? `ID = '${request.ViewID}'`
                    : `Name = '${EscapeSQLString(request.ViewName ?? '')}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        const viewRow = viewRes.Success ? viewRes.Results?.[0] : undefined;
        if (!viewRow || !viewRow.ID) {
            return {
                EntityInfo: null,
                ErrorMessage: `Saved view "${request.ViewName ?? request.ViewID}" was not found or is not readable.`,
            };
        }
        const resolvedEntity =
            (viewRow.Entity ? provider.EntityByName(viewRow.Entity) : undefined) ??
            (viewRow.EntityID ? provider.Entities.find((e) => UUIDsEqual(e.ID, viewRow.EntityID)) : undefined) ??
            null;
        if (!resolvedEntity) {
            return {
                EntityInfo: null,
                ErrorMessage: `Entity metadata for view "${request.ViewName ?? request.ViewID}" was not found.`,
            };
        }
        return { EntityInfo: resolvedEntity, ResolvedViewID: viewRow.ID };
    }

    if (request.EntityName) {
        const direct = provider.EntityByName(request.EntityName);
        if (!direct) {
            return { EntityInfo: null, ErrorMessage: `Entity "${request.EntityName}" was not found in provider metadata.` };
        }
        return { EntityInfo: direct };
    }

    return { EntityInfo: null, ErrorMessage: 'EntityView embed requires EntityName, ViewID, or ViewName.' };
}

function findQueryMetadata(provider: IMetadataProvider, request: ArtifactEmbedSlotRequest): QueryInfo | null {
    const queries = provider.Queries ?? [];
    if (request.QueryID) {
        return queries.find((q) => UUIDsEqual(q.ID, request.QueryID)) ?? null;
    }
    if (request.QueryName) {
        const target = request.QueryName.trim().toLowerCase();
        return queries.find((q) => (q.Name ?? '').trim().toLowerCase() === target) ?? null;
    }
    return null;
}

/**
 * Hydrate an `ArtifactEmbedSlotRequest` against a live MJ `IMetadataProvider`.
 * Always requires an authenticated viewer (`contextUser ?? provider.CurrentUser`) so field-level
 * security (FLS), entity/query Read permissions, MaxRows bounds, and SQL screening are strictly enforced.
 */
export async function HydrateArtifactEmbedSlot(
    provider: IMetadataProvider,
    request: ArtifactEmbedSlotRequest,
    contextUser?: UserInfo,
): Promise<HydratedEmbedResult> {
    const user = contextUser ?? provider.CurrentUser;
    const title = request.Title || request.ViewName || request.QueryName || request.EntityName || request.Kind;
    const clampedMaxRows = ClampEmbedMaxRows(request.MaxRows);

    // Fail closed when no user identity is available to evaluate permissions & FLS (H2a)
    if (!user) {
        return {
            Kind: 'error',
            Title: title,
            ErrorMessage: 'Authentication required: no context user available to enforce permissions and field-level security.',
        };
    }

    try {
        if (request.Kind === 'Artifact' && request.ArtifactID) {
            const loaded = await LoadLiveArtifact(provider, request.ArtifactID, { ContextUser: user });
            return {
                Kind: 'artifact',
                Title: loaded.Artifact.Name || title,
                Artifact: loaded,
            };
        }

        if (request.Kind === 'EntityView' && (request.EntityName || request.ViewID || request.ViewName)) {
            const filterError = ValidateEmbedExtraFilter(request.ExtraFilter);
            if (filterError) {
                return { Kind: 'error', Title: title, ErrorMessage: filterError };
            }

            const {
                EntityInfo: entityInfo,
                ResolvedViewID: resolvedViewId,
                ErrorMessage: resolveErr,
            } = await resolveViewAndEntityForEmbed(provider, request, user);
            if (!entityInfo) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: resolveErr ?? `Entity "${request.EntityName}" was not found in provider metadata.`,
                };
            }

            // Compute FLS-aware schema BEFORE querying so denied entities & fields never leave the provider (H2)
            const rawSchema = EntitySchemaAdapter.FromEntity(entityInfo, {
                User: user,
                IncludeSystemFields: false,
                IncludeBinaryFields: false,
            });
            if (rawSchema.CanRead === false) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: `Access denied: you do not have permission to read "${entityInfo.Name}".`,
                };
            }

            const deniedFieldSet = GetDeniedFieldSet(rawSchema);
            const allowedFieldSpecs = rawSchema.Fields.filter(
                (f) => !f.MJ?.IsDeniedByFLS && !deniedFieldSet.has(f.Name.toLowerCase()),
            );
            const allowedFieldNames = allowedFieldSpecs.map((f) => f.Name);
            const allowedFieldLookup = new Set(allowedFieldNames.map((n) => n.toLowerCase()));
            const safeSchema: IMJDatasetSchema = {
                ...rawSchema,
                Fields: allowedFieldSpecs,
            };

            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: resolvedViewId ? undefined : entityInfo.Name,
                    ViewID: resolvedViewId,
                    ExtraFilter: request.ExtraFilter,
                    Fields: allowedFieldNames,
                    MaxRows: clampedMaxRows,
                    ResultType: 'simple',
                },
                user,
            );
            if (!result.Success) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: result.ErrorMessage || `Failed to load records for ${entityInfo.Name}.`,
                };
            }

            const rows = (result.Results ?? []).map((row) => projectDisplayRow(row, allowedFieldLookup, deniedFieldSet));
            const columns: ArtifactEmbedColumn[] = allowedFieldSpecs.map((f) => ({
                Name: f.Name,
                DisplayName: f.DisplayName,
                Type: f.DataType,
            }));
            return {
                Kind: 'tabular',
                Title: title,
                Schema: safeSchema,
                Rows: rows,
                Columns: columns,
                TotalRowCount: result.TotalRowCount ?? rows.length,
            };
        }

        if (request.Kind === 'SavedQuery' && (request.QueryID || request.QueryName)) {
            if (request.QueryID && !IsValidUUID(request.QueryID)) {
                return { Kind: 'error', Title: title, ErrorMessage: `Invalid QueryID "${request.QueryID}": expected a UUID.` };
            }
            if (!isRunQueryProvider(provider)) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: 'Current metadata provider does not implement RunQuery.',
                };
            }

            // Resolve real QueryInfo metadata BEFORE execution to enforce Run permission & field lineage FLS (H2b)
            const queryInfo = findQueryMetadata(provider, request);
            if (!queryInfo) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: `Saved query "${request.QueryName ?? request.QueryID}" was not found in provider metadata.`,
                };
            }
            const preSchema = QuerySchemaAdapter.FromQuery(queryInfo, {
                Provider: provider,
                User: user,
            });
            if (preSchema.CanRead === false) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: `Access denied: you do not have permission to execute query "${queryInfo.Name}".`,
                };
            }

            const queryResult = await provider.RunQuery(
                {
                    QueryID: queryInfo.ID,
                    Parameters: request.Parameters,
                    MaxRows: clampedMaxRows,
                },
                user,
            );
            if (!queryResult.Success) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: queryResult.ErrorMessage || `Query "${title}" failed.`,
                };
            }
            const rawRows = (queryResult.Results ?? []) as Record<string, unknown>[];
            const rawSchema = QuerySchemaAdapter.FromQuery(queryInfo, {
                Provider: provider,
                User: user,
                SampleRows: rawRows,
            });
            const deniedFieldSet = GetDeniedFieldSet(rawSchema);
            const allowedFieldSpecs = rawSchema.Fields.filter(
                (f) => !f.MJ?.IsDeniedByFLS && !deniedFieldSet.has(f.Name.toLowerCase()),
            );
            const allowedFieldLookup = new Set(allowedFieldSpecs.map((f) => f.Name.toLowerCase()));
            const safeSchema: IMJDatasetSchema = {
                ...rawSchema,
                Fields: allowedFieldSpecs,
            };
            const rows = rawRows.map((row) => projectDisplayRow(row, allowedFieldLookup, deniedFieldSet));
            const columns: ArtifactEmbedColumn[] = allowedFieldSpecs.map((f) => ({
                Name: f.Name,
                DisplayName: f.DisplayName,
                Type: f.DataType,
            }));
            return {
                Kind: 'tabular',
                Title: title,
                Schema: safeSchema,
                Rows: rows,
                Columns: columns,
                TotalRowCount: queryResult.TotalRowCount ?? rows.length,
            };
        }

        return {
            Kind: 'error',
            Title: title,
            ErrorMessage: `Unsupported or incomplete live embed configuration for kind "${request.Kind}".`,
        };
    } catch (error) {
        return {
            Kind: 'error',
            Title: title,
            ErrorMessage: error instanceof Error ? error.message : String(error),
        };
    }
}

function projectDisplayRow(
    row: Record<string, unknown>,
    allowedFieldsLower: ReadonlySet<string> | null,
    deniedFieldsLower: ReadonlySet<string>,
): DisplayRecord {
    const out: DisplayRecord = {};
    for (const [key, value] of Object.entries(row)) {
        const lower = key.toLowerCase();
        if (deniedFieldsLower.has(lower)) {
            continue;
        }
        if (allowedFieldsLower && !allowedFieldsLower.has(lower)) {
            continue;
        }
        out[key] = toDisplayFieldValue(value);
    }
    return out;
}

function toDisplayFieldValue(value: unknown): DisplayFieldValue {
    if (
        value === null ||
        value === undefined ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        value instanceof Date
    ) {
        return value;
    }
    return JSON.stringify(value);
}
