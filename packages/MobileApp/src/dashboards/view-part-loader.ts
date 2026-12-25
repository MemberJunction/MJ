/**
 * @fileoverview Loader for `View` dashboard parts backed by `@memberjunction/viewing-core`
 * (`ViewerQueryPlanner` + `FieldFormatterCore`). Enforces entity-level read permissions,
 * FLS denied-field omission, and clean empty/not-found/permission-denied/error discrimination.
 */

import {
    CompositeKey,
    FormatDateOnly,
    IsDateOnlySQLType,
    Metadata,
    RunView,
    type EntityFieldInfo,
    type EntityInfo,
    type UserInfo,
} from '@memberjunction/core';
import type { MJUserViewEntityExtended, ViewGridState } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
    FieldFormatterCore,
    ViewerQueryPlanner,
    type ViewingFieldValue,
} from '@memberjunction/viewing-core';
import { IsPermissionDeniedMessage, MAX_PANEL_PREVIEW_ROWS, MAX_PANEL_ROW_COLUMNS } from './part-state';

/** Default maximum rows fetched for a dashboard `View` panel preview. */
export const DEFAULT_VIEW_PART_MAX_ROWS = MAX_PANEL_PREVIEW_ROWS * 4; // 20 rows allows accurate TotalRowCount preview without flooding mobile memory

/** One formatted row rendered inside a dashboard `View` panel. */
export interface DashboardViewPartRow {
    readonly RecordId: string;
    readonly Title: string;
    readonly Fields: ReadonlyArray<{ readonly Key: string; readonly Label: string; readonly Value: string }>;
}

/** Discriminated result returned by {@link LoadDashboardViewPart}. */
export type DashboardViewPartResult =
    | {
          readonly Status: 'ok';
          readonly EntityName: string;
          readonly ViewName: string;
          readonly Columns: readonly string[];
          readonly Rows: readonly DashboardViewPartRow[];
          readonly TotalRowCount: number | null;
          readonly OmittedFields: readonly string[];
      }
    | {
          readonly Status: 'empty';
          readonly EntityName: string;
          readonly ViewName: string;
          readonly Columns: readonly string[];
          readonly OmittedFields: readonly string[];
      }
    | {
          readonly Status: 'permission-denied';
          readonly Message: string;
          readonly EntityName?: string;
      }
    | {
          readonly Status: 'not-found';
          readonly Message: string;
      }
    | {
          readonly Status: 'error';
          readonly Message: string;
      };

function formatViewCellValue(value: unknown, field: EntityFieldInfo): string {
    if (IsDateOnlySQLType(field.Type) && typeof value === 'string') {
        return FormatDateOnly(value);
    }
    return FieldFormatterCore.FormatDisplayValue(value as ViewingFieldValue, field, {
        EmptyPlaceholder: '—',
        MaxTextLength: 0,
    });
}

function primaryFieldForEntity(entity: EntityInfo): EntityFieldInfo | undefined {
    return (
        entity.Fields.find((f) => f.Name === entity.NameField?.Name) ??
        entity.Fields.find((f) => f.Name.toLowerCase() === 'name') ??
        entity.Fields.find((f) => f.Type === 'nvarchar' && !f.IsPrimaryKey) ??
        entity.FirstPrimaryKey // first-pk-ok: card-title display fallback only; identity uses full CompositeKey
    );
}

function canReadEntity(entity: EntityInfo | undefined, user: UserInfo | undefined): boolean {
    if (!entity || !user || typeof entity.GetUserPermisions !== 'function') {
        return true;
    }
    return entity.GetUserPermisions(user).CanRead !== false;
}

function parseViewGridState(viewEntity: MJUserViewEntityExtended | null): ViewGridState | null {
    if (!viewEntity) {
        return null;
    }
    const maybeObj = viewEntity.GridStateObject as ViewGridState | null | undefined;
    if (maybeObj && typeof maybeObj === 'object' && !Array.isArray(maybeObj)) {
        return maybeObj;
    }
    const raw = typeof viewEntity.GridState === 'string' ? viewEntity.GridState.trim() : '';
    if (!raw) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw) as ViewGridState | null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
    } catch {
        // Ignore malformed GridState JSON and fall back to default entity columns.
    }
    return null;
}

function hasViewSort(viewEntity: MJUserViewEntityExtended | null, gridState: ViewGridState | null): boolean {
    if (typeof viewEntity?.OrderByClause === 'string' && viewEntity.OrderByClause.trim().length > 0) {
        return true;
    }
    if (viewEntity?.OrderByClause && typeof viewEntity.OrderByClause !== 'string') {
        return true;
    }
    return Boolean(gridState?.sortSettings?.some((s) => typeof s.field === 'string' && s.field.trim().length > 0));
}

function resolveDisplayFields(
    entity: EntityInfo,
    gridState: ViewGridState | null,
    omittedFields: readonly string[],
): EntityFieldInfo[] {
    const omitted = new Set(omittedFields.map((name) => name.toLowerCase()));
    const fieldsByLower = new Map(entity.Fields.map((f) => [f.Name.toLowerCase(), f]));

    if (gridState?.columnSettings?.length) {
        const configured: EntityFieldInfo[] = [];
        const seen = new Set<string>();
        const ordered = [...gridState.columnSettings].sort((a, b) => {
            const ao = typeof a.orderIndex === 'number' ? a.orderIndex : Number.MAX_SAFE_INTEGER;
            const bo = typeof b.orderIndex === 'number' ? b.orderIndex : Number.MAX_SAFE_INTEGER;
            return ao - bo;
        });
        for (const col of ordered) {
            if (col.hidden) continue;
            const colName = typeof col.Name === 'string' ? col.Name.trim() : '';
            if (!colName) continue;
            const key = colName.toLowerCase();
            if (seen.has(key) || omitted.has(key)) continue;
            const field = fieldsByLower.get(key);
            if (!field) continue;
            seen.add(key);
            configured.push(field);
        }
        if (configured.length > 0) {
            return configured.slice(0, MAX_PANEL_ROW_COLUMNS);
        }
    }

    const visible = entity.Fields.filter((f) => !f.IsPrimaryKey && !omitted.has(f.Name.toLowerCase()));
    const preferred = visible.filter((f) => f.DefaultInView || f.IsNameField);
    const chosen = preferred.length > 0 ? preferred : visible;
    return chosen.slice(0, MAX_PANEL_ROW_COLUMNS);
}

async function resolveTargetEntityAndView(
    md: Metadata,
    config: Record<string, unknown>,
    currentUser: UserInfo | undefined,
): Promise<
    | { Ok: true; Entity: EntityInfo; ViewEntity: MJUserViewEntityExtended | null; ViewName: string }
    | { Ok: false; Result: DashboardViewPartResult }
> {
    const viewId = typeof config['viewId'] === 'string' ? config['viewId'].trim() : '';
    const entityName = typeof config['entityName'] === 'string' ? config['entityName'].trim() : '';

    if (viewId) {
        const userViewsMeta = md.EntityByName('MJ: User Views');
        if (!canReadEntity(userViewsMeta, currentUser)) {
            return {
                Ok: false,
                Result: {
                    Status: 'permission-denied',
                    Message: 'You do not have permission to access saved views.',
                    EntityName: 'MJ: User Views',
                },
            };
        }

        const viewEntity = await md.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', currentUser);
        const loaded = await viewEntity.InnerLoad(CompositeKey.FromID(viewId));
        if (!loaded) {
            const detail = viewEntity.LatestResult?.CompleteMessage ?? '';
            if (IsPermissionDeniedMessage(detail)) {
                return {
                    Ok: false,
                    Result: {
                        Status: 'permission-denied',
                        Message: detail || 'You do not have permission to view this saved view.',
                        EntityName: 'MJ: User Views',
                    },
                };
            }
            return {
                Ok: false,
                Result: {
                    Status: 'not-found',
                    Message: detail || 'The saved view referenced by this panel could not be found.',
                },
            };
        }

        const byName = viewEntity.Entity ? md.EntityByName(viewEntity.Entity) : undefined;
        const entity =
            byName ??
            (viewEntity.EntityID
                ? md.Entities.find((e) => UUIDsEqual(e.ID, viewEntity.EntityID))
                : undefined);
        if (!entity) {
            return {
                Ok: false,
                Result: {
                    Status: 'not-found',
                    Message: `Entity "${viewEntity.Entity || viewEntity.EntityID}" is not available.`,
                },
            };
        }
        return { Ok: true, Entity: entity, ViewEntity: viewEntity, ViewName: viewEntity.Name || entity.Name };
    }

    if (entityName) {
        const entity = md.EntityByName(entityName);
        if (!entity) {
            return {
                Ok: false,
                Result: {
                    Status: 'not-found',
                    Message: `Entity "${entityName}" is not available.`,
                },
            };
        }
        return { Ok: true, Entity: entity, ViewEntity: null, ViewName: entity.DisplayName || entity.Name };
    }

    return {
        Ok: false,
        Result: {
            Status: 'not-found',
            Message: 'This view panel does not specify a saved view or entity.',
        },
    };
}

/**
 * Loads rows for a dashboard `View` panel using `@memberjunction/viewing-core`'s
 * {@link ViewerQueryPlanner} and formats values with {@link FieldFormatterCore}.
 */
export async function LoadDashboardViewPart(
    config: Record<string, unknown>,
    contextUser?: UserInfo,
): Promise<DashboardViewPartResult> {
    const md = new Metadata(); // global-provider-ok: single-provider mobile client
    const currentUser = contextUser ?? md.CurrentUser;

    try {
        const target = await resolveTargetEntityAndView(md, config, currentUser);
        if (!target.Ok) {
            return target.Result;
        }

        const { Entity: entity, ViewEntity: viewEntity, ViewName: viewName } = target;
        if (!canReadEntity(entity, currentUser)) {
            return {
                Status: 'permission-denied',
                Message: `You do not have permission to view ${entity.DisplayName || entity.Name}.`,
                EntityName: entity.Name,
            };
        }

        const gridState = parseViewGridState(viewEntity);
        const titleField = primaryFieldForEntity(entity);
        const deniedReadFields =
            currentUser && typeof entity.GetEffectiveDeniedReadFields === 'function'
                ? new Set(
                      Array.from(entity.GetEffectiveDeniedReadFields(currentUser)).map((name) => name.trim().toLowerCase()),
                  )
                : new Set<string>();
        const isTitleFieldReadable = Boolean(titleField && !deniedReadFields.has(titleField.Name.toLowerCase()));

        const hasGridColumns = Boolean(gridState?.columnSettings?.some((col) => !col.hidden && col.Name));
        const rawDisplayFields = resolveDisplayFields(entity, gridState, []);
        const hostFields = hasGridColumns
            ? undefined
            : Array.from(
                  new Set([
                      ...entity.PrimaryKeys.map((pk) => pk.Name),
                      ...(titleField ? [titleField.Name] : []),
                      ...rawDisplayFields.map((f) => f.Name),
                  ]),
              );

        const maxRowsRaw = config['maxRows'];
        const maxRows =
            typeof maxRowsRaw === 'number' && Number.isFinite(maxRowsRaw) && maxRowsRaw > 0
                ? Math.min(Math.floor(maxRowsRaw), DEFAULT_VIEW_PART_MAX_ROWS)
                : DEFAULT_VIEW_PART_MAX_ROWS;
        const extraFilter = typeof config['extraFilter'] === 'string' ? config['extraFilter'].trim() || null : null;
        const configOrderBy = typeof config['orderBy'] === 'string' ? config['orderBy'].trim() || null : null;
        const effectiveOrderBy =
            configOrderBy ??
            (!hasViewSort(viewEntity, gridState) && isTitleFieldReadable && titleField
                ? `${titleField.Name} ASC`
                : undefined);

        const flsUser = typeof entity.GetEffectiveDeniedReadFields === 'function' ? currentUser : undefined;
        const plan = ViewerQueryPlanner.Plan({
            EntityInfo: entity,
            User: flsUser,
            ViewEntity: viewEntity,
            GridState: gridState,
            HostColumnFields: hostFields,
            ExtraFilter: extraFilter,
            OrderBy: effectiveOrderBy,
            MaxRows: maxRows,
            StartRow: 0,
        });

        const rv = new RunView();
        let dataResult: { Success: boolean; Results?: Record<string, unknown>[]; ErrorMessage?: string; TotalRowCount?: number };
        let totalRowCount: number | null = null;

        if (plan.CountParams && typeof rv.RunViews === 'function') {
            const [rowsRes, countRes] = await rv.RunViews([plan.DataParams, plan.CountParams], currentUser);
            dataResult = rowsRes as typeof dataResult;
            if (countRes?.Success && typeof countRes.TotalRowCount === 'number') {
                totalRowCount = countRes.TotalRowCount;
            }
        } else {
            dataResult = await rv.RunView<Record<string, unknown>>(plan.DataParams, currentUser);
            if (typeof dataResult.TotalRowCount === 'number') {
                totalRowCount = dataResult.TotalRowCount;
            }
        }

        if (!dataResult.Success) {
            const msg = dataResult.ErrorMessage ?? `Failed to load ${viewName}.`;
            if (IsPermissionDeniedMessage(msg)) {
                return { Status: 'permission-denied', Message: msg, EntityName: entity.Name };
            }
            return { Status: 'error', Message: msg };
        }

        const displayFields = resolveDisplayFields(entity, gridState, plan.OmittedFields);
        const rawRows = dataResult.Results ?? [];
        const columns = displayFields.map((f) => f.DisplayName || f.Name);

        if (rawRows.length === 0) {
            return {
                Status: 'empty',
                EntityName: entity.Name,
                ViewName: viewName,
                Columns: columns,
                OmittedFields: plan.OmittedFields,
            };
        }

        const rows: DashboardViewPartRow[] = rawRows.map((row) => {
            const recordId =
                entity.PrimaryKeys.length > 0 ? CompositeKey.FromEntityRecord(entity, row).ToCompactURLSegment() : '';
            const omittedSet = new Set(plan.OmittedFields.map((name) => name.toLowerCase()));
            const safeTitleField =
                titleField && !omittedSet.has(titleField.Name.toLowerCase()) ? titleField : displayFields[0];
            const title = safeTitleField ? formatViewCellValue(row[safeTitleField.Name], safeTitleField) : recordId || viewName;
            const fields = displayFields.map((field) => ({
                Key: field.Name,
                Label: field.DisplayName || field.Name,
                Value: formatViewCellValue(row[field.Name], field),
            }));
            return { RecordId: recordId, Title: title, Fields: fields };
        });

        return {
            Status: 'ok',
            EntityName: entity.Name,
            ViewName: viewName,
            Columns: columns,
            Rows: rows,
            TotalRowCount: totalRowCount,
            OmittedFields: plan.OmittedFields,
        };
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (IsPermissionDeniedMessage(msg)) {
            return { Status: 'permission-denied', Message: msg };
        }
        return { Status: 'error', Message: msg };
    }
}
