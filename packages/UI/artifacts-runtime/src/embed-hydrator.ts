/**
 * L3 live embed slot hydrator executing `EntityView`, `SavedQuery`, and nested `Artifact`
 * embed slots through `IMetadataProvider` with viewer FLS enforcement and `IMJDatasetSchema`
 * adaptation for `@memberjunction/display-core` / `@memberjunction/display-react`.
 */

import {
    RunView,
    type EntityInfo,
    type IMetadataProvider,
    type IRunQueryProvider,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID } from '@memberjunction/global';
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

const FORBIDDEN_CLAUSE_KEYWORDS_RE =
    /\b(?:UNION|SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|EXEC|EXECUTE|MERGE|TRUNCATE|GRANT|REVOKE|INTO|OUTFILE|DUMPFILE|XP_|SP_)\b/i;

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
 * Screen an untrusted document-authored `ExtraFilter` clause before execution (M1).
 * Rejects SQL comments, statement terminators, backslash escapes, unbalanced parentheses,
 * and DDL/DML/subquery keywords outside single-quoted string literals.
 */
export function ValidateEmbedExtraFilter(clause: string | undefined): string | null {
    if (!clause) {
        return null;
    }
    const trimmed = clause.trim();
    if (!trimmed) {
        return null;
    }
    let inSingleQuote = false;
    let parenDepth = 0;
    let strippedOfStrings = '';

    for (let i = 0; i < trimmed.length; i += 1) {
        const ch = trimmed[i];
        const next = trimmed[i + 1];
        if (inSingleQuote) {
            if (ch === '\\') {
                return 'Backslash escapes are not permitted inside embedded ExtraFilter clauses.';
            }
            if (ch === "'" && next === "'") {
                i += 1;
                continue;
            }
            if (ch === "'") {
                inSingleQuote = false;
                strippedOfStrings += "''";
            }
            continue;
        }
        if (ch === "'") {
            inSingleQuote = true;
            continue;
        }
        if (ch === ';') {
            return 'Statement terminators (;) are not permitted in embedded ExtraFilter clauses.';
        }
        if (ch === '\\') {
            return 'Backslash characters are not permitted in embedded ExtraFilter clauses.';
        }
        if ((ch === '-' && next === '-') || (ch === '/' && next === '*') || (ch === '*' && next === '/')) {
            return 'SQL comments (-- or /* */) are not permitted in embedded ExtraFilter clauses.';
        }
        if (ch === '(') {
            parenDepth += 1;
        } else if (ch === ')') {
            parenDepth -= 1;
            if (parenDepth < 0) {
                return 'Unbalanced parentheses in embedded ExtraFilter clause.';
            }
        }
        strippedOfStrings += ch;
    }

    if (inSingleQuote) {
        return 'Unterminated string literal in embedded ExtraFilter clause.';
    }
    if (parenDepth !== 0) {
        return 'Unbalanced parentheses in embedded ExtraFilter clause.';
    }
    if (FORBIDDEN_CLAUSE_KEYWORDS_RE.test(strippedOfStrings)) {
        return 'Subqueries and DDL/DML keywords are not permitted in embedded ExtraFilter clauses.';
    }
    return null;
}

function isRunQueryProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunQueryProvider {
    return 'RunQuery' in provider && typeof (provider as Partial<IRunQueryProvider>).RunQuery === 'function';
}

async function resolveEntityForEmbed(
    provider: IMetadataProvider,
    request: ArtifactEmbedSlotRequest,
    user: UserInfo | undefined,
): Promise<{ EntityInfo: EntityInfo | null; ErrorMessage?: string }> {
    if (request.EntityName) {
        const direct = provider.EntityByName(request.EntityName);
        if (!direct) {
            return { EntityInfo: null, ErrorMessage: `Entity "${request.EntityName}" was not found in provider metadata.` };
        }
        return { EntityInfo: direct };
    }
    if (request.ViewID || request.ViewName) {
        if (request.ViewID && !IsValidUUID(request.ViewID)) {
            return { EntityInfo: null, ErrorMessage: `Invalid ViewID "${request.ViewID}": expected a UUID.` };
        }
        const rv = RunView.FromMetadataProvider(provider);
        const viewRes = await rv.RunView<{ EntityID?: string; Entity?: string }>(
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
        if (!viewRow) {
            return {
                EntityInfo: null,
                ErrorMessage: `Saved view "${request.ViewName ?? request.ViewID}" was not found or is not readable.`,
            };
        }
        const resolvedEntity =
            (viewRow.Entity ? provider.EntityByName(viewRow.Entity) : undefined) ??
            (viewRow.EntityID ? provider.Entities.find((e) => e.ID.toLowerCase() === viewRow.EntityID?.toLowerCase()) : undefined) ??
            null;
        if (!resolvedEntity) {
            return {
                EntityInfo: null,
                ErrorMessage: `Entity metadata for view "${request.ViewName ?? request.ViewID}" was not found.`,
            };
        }
        return { EntityInfo: resolvedEntity };
    }
    return { EntityInfo: null, ErrorMessage: 'EntityView embed requires EntityName, ViewID, or ViewName.' };
}

/**
 * Hydrate an `ArtifactEmbedSlotRequest` against a live MJ `IMetadataProvider`.
 * Always executes using `provider.CurrentUser` (or explicit `contextUser`) so field-level
 * security (FLS), entity Read permissions, MaxRows bounds, and ExtraFilter screening are
 * strictly enforced.
 */
export async function HydrateArtifactEmbedSlot(
    provider: IMetadataProvider,
    request: ArtifactEmbedSlotRequest,
    contextUser?: UserInfo,
): Promise<HydratedEmbedResult> {
    const user = contextUser ?? provider.CurrentUser;
    const title = request.Title || request.ViewName || request.QueryName || request.EntityName || request.Kind;
    const clampedMaxRows = ClampEmbedMaxRows(request.MaxRows);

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
            if (request.ViewID && !IsValidUUID(request.ViewID)) {
                return { Kind: 'error', Title: title, ErrorMessage: `Invalid ViewID "${request.ViewID}": expected a UUID.` };
            }

            const { EntityInfo: entityInfo, ErrorMessage: resolveErr } = await resolveEntityForEmbed(provider, request, user);
            if (!entityInfo) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: resolveErr ?? `Entity "${request.EntityName}" was not found in provider metadata.`,
                };
            }

            // Compute FLS-aware schema BEFORE querying so denied entities & fields never leave the provider (H2)
            const rawSchema = EntitySchemaAdapter.FromEntity(entityInfo, {
                User: user ?? null,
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
                    EntityName: request.ViewID || request.ViewName ? undefined : entityInfo.Name,
                    ViewID: request.ViewID,
                    ViewName: request.ViewID ? undefined : request.ViewName,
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
            const queryResult = await provider.RunQuery(
                {
                    QueryID: request.QueryID,
                    QueryName: request.QueryName,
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
            const rawSchema = QuerySchemaAdapter.FromResultFields(title, [], {
                Provider: provider,
                User: user ?? null,
                SampleRows: rawRows,
            });
            if (rawSchema.CanRead === false) {
                return {
                    Kind: 'error',
                    Title: title,
                    ErrorMessage: `Access denied: you do not have permission to read query "${title}".`,
                };
            }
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
