/**
 * @fileoverview Data loading helpers for the Web Studio surfaces: typed slot extraction from a
 * batched `RunViews` call and keyset (`AfterKey`) pagination so dashboards never truncate at 1,000.
 */
import { CompositeKey, IMetadataProvider, RunView, RunViewParams, RunViewResult } from '@memberjunction/core';

/** Keyset batch size per `RunView` page when scanning full assignment / event sets. */
export const WEB_STUDIO_KEYSET_PAGE_SIZE = 500; // matches MJ RunView keyset seek batch convention

/** Rows of one `RunViews` slot, typed as the slot's entity / `Fields` projection. Throws when the slot failed. */
export function RowsOf<T>(result: RunViewResult | undefined, entityName: string): T[] {
    if (!result || !result.Success) {
        throw new Error(`Loading ${entityName} failed: ${result?.ErrorMessage || 'no result returned'}`);
    }
    // The slot's RunViewParams (EntityName + ResultType/Fields) decide the row shape; this is the
    // one place that shape is asserted for the single-generic RunViews batch.
    return (result.Results ?? []) as T[];
}

/** Extracts a `CompositeKey` from the last row of a `simple` or `entity_object` result page. */
function buildAfterKey(provider: IMetadataProvider, entityName: string, lastRow: Record<string, unknown>, prevKey: CompositeKey | undefined): CompositeKey | undefined {
    const baseEntity = lastRow as { PrimaryKey?: CompositeKey };
    let nextKey: CompositeKey | undefined;
    if (baseEntity.PrimaryKey instanceof CompositeKey) {
        nextKey = baseEntity.PrimaryKey;
    } else {
        const entityInfo = provider.EntityByName(entityName);
        nextKey = entityInfo ? CompositeKey.FromEntityRecord(entityInfo, lastRow) : undefined;
    }
    if (!nextKey || !nextKey.HasValue) {
        return undefined;
    }
    if (prevKey && prevKey.Equals(nextKey)) {
        return undefined;
    }
    return nextKey;
}

/**
 * Reads every matching row of an entity via keyset (`AfterKey`) pagination so dashboards over
 * multi-thousand-row tables (`MJ: Visitors`, `MJ: Split Test Assignments`, `MJ: Engagement Events`)
 * never silently truncate at the server's default `MaxRows`.
 *
 * `OrderBy` is intentionally omitted because keyset pagination requires PK ordering; callers that
 * need chronological order sort the returned array in memory.
 */
export async function LoadAllWithKeyset<T extends object>(
    provider: IMetadataProvider,
    params: Omit<RunViewParams, 'AfterKey' | 'MaxRows' | 'OrderBy' | 'EntityName'> & { EntityName: string },
): Promise<T[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const all: T[] = [];
    let afterKey: CompositeKey | undefined;
    let prevPageTail: CompositeKey | undefined;
    while (true) {
        const result = await rv.RunView<T>(
            { ...params, AfterKey: afterKey, MaxRows: WEB_STUDIO_KEYSET_PAGE_SIZE },
            provider.CurrentUser,
        );
        const page = RowsOf<T>(result, params.EntityName);
        if (page.length === 0) {
            break;
        }
        const nextKey = buildAfterKey(provider, params.EntityName, page[page.length - 1] as Record<string, unknown>, prevPageTail);
        // Stop before duplicating rows if a test stub ignored AfterKey and re-sent the previous page.
        if (afterKey && !nextKey) {
            break;
        }
        all.push(...page);
        if (page.length !== WEB_STUDIO_KEYSET_PAGE_SIZE || !nextKey) {
            break;
        }
        prevPageTail = nextKey;
        afterKey = nextKey;
    }
    return all;
}
