/**
 * L3 live embed slot hydrator executing `EntityView`, `SavedQuery`, and nested `Artifact`
 * embed slots through `IMetadataProvider` with viewer FLS enforcement and `IMJDatasetSchema`
 * adaptation for `@memberjunction/display-core` / `@memberjunction/display-react`.
 */

import {
    RunView,
    type IMetadataProvider,
    type IRunQueryProvider,
    type UserInfo,
} from '@memberjunction/core';
import type {
    ArtifactEmbedColumn,
    ArtifactEmbedSlotRequest,
} from '@memberjunction/artifacts-core';
import type { DisplayFieldValue, DisplayRecord } from '@memberjunction/display-core';
import {
    EntitySchemaAdapter,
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

/**
 * Hydrate an `ArtifactEmbedSlotRequest` against a live MJ `IMetadataProvider`.
 * Always executes using `provider.CurrentUser` (or explicit `contextUser`) so field-level
 * security and row-level permissions are strictly enforced.
 */
export async function HydrateArtifactEmbedSlot(
    provider: IMetadataProvider,
    request: ArtifactEmbedSlotRequest,
    contextUser?: UserInfo,
): Promise<HydratedEmbedResult> {
    const user = contextUser ?? provider.CurrentUser;
    const title = request.Title || request.ViewName || request.QueryName || request.EntityName || request.Kind;

    try {
        if (request.Kind === 'Artifact' && request.ArtifactID) {
            const loaded = await LoadLiveArtifact(provider, request.ArtifactID, { ContextUser: user });
            return {
                Kind: 'artifact',
                Title: loaded.Artifact.Name || title,
                Artifact: loaded,
            };
        }

        if (request.Kind === 'EntityView' && request.EntityName) {
            const entityInfo = provider.EntityByName(request.EntityName);
            if (!entityInfo) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: `Entity "${request.EntityName}" was not found in provider metadata.`,
                };
            }
            const rv = RunView.FromMetadataProvider(provider);
            const result = await rv.RunView<Record<string, unknown>>(
                {
                    EntityName: entityInfo.Name,
                    ExtraFilter: request.ExtraFilter,
                    MaxRows: request.MaxRows ?? DEFAULT_EMBED_MAX_ROWS,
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
            const schema = EntitySchemaAdapter.FromEntity(entityInfo, {
                User: user ?? null,
                IncludeSystemFields: false,
                IncludeBinaryFields: false,
            });
            const allowedFields = new Set(schema.Fields.map((f) => f.Name));
            const rows = (result.Results ?? []).map((row) => projectDisplayRow(row, allowedFields));
            const columns: ArtifactEmbedColumn[] = schema.Fields.map((f) => ({
                Name: f.Name,
                DisplayName: f.DisplayName,
                Type: f.DataType,
            }));
            return {
                Kind: 'tabular',
                Title: title,
                Schema: schema,
                Rows: rows,
                Columns: columns,
                TotalRowCount: result.TotalRowCount ?? rows.length,
            };
        }

        if (request.Kind === 'SavedQuery' && (request.QueryID || request.QueryName)) {
            const runQueryProvider = provider as unknown as IRunQueryProvider;
            if (typeof runQueryProvider.RunQuery !== 'function') {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: 'Current metadata provider does not implement RunQuery.',
                };
            }
            const queryResult = await runQueryProvider.RunQuery(
                {
                    QueryID: request.QueryID,
                    QueryName: request.QueryName,
                    Parameters: request.Parameters,
                    MaxRows: request.MaxRows ?? DEFAULT_EMBED_MAX_ROWS,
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
            const schema = QuerySchemaAdapter.FromResultFields(title, [], {
                Provider: provider,
                User: user ?? null,
                SampleRows: rawRows,
            });
            const rows = rawRows.map((row) => projectDisplayRow(row, null));
            const columns: ArtifactEmbedColumn[] = schema.Fields.map((f) => ({
                Name: f.Name,
                DisplayName: f.DisplayName,
                Type: f.DataType,
            }));
            return {
                Kind: 'tabular',
                Title: title,
                Schema: schema,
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
    allowedFields: ReadonlySet<string> | null,
): DisplayRecord {
    const out: DisplayRecord = {};
    for (const [key, value] of Object.entries(row)) {
        if (allowedFields && !allowedFields.has(key)) {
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
