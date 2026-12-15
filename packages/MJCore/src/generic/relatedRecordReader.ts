/**
 * @fileoverview The one database reader for related-record collections.
 *
 * Every path that fills a {@link RelatedRecordCollection} from the database comes through here:
 * `RelatedRecordCollection.Load()` (one collection, one parent), `BaseEntity.LoadRelatedRecords()`
 * (several collections, one parent) and `RunView`'s `IncludeRelatedRecords` batch loader (one or more
 * collections across a whole result set). They used to build their own queries, so every rule about
 * reading children — how the key is escaped, what a failure does, whether the entity's row cap
 * applies — had to be repeated in each, and drifted.
 *
 * The reader takes the collections to fill and does the rest: it groups them into one query per
 * distinct collection, reads ALL the children (the entity's `UserViewMaxRows` cap never applies — a
 * collection holds every child or the load throws), issues every query in a single `RunViews` round
 * trip, refuses to apply any of the results unless all of them succeeded, and hands each collection
 * the children of its own parent.
 *
 * @module @memberjunction/core
 */

import { EscapeSQLString } from '@memberjunction/global';
import type { RelatedRecordCollection } from './relatedRecordCollection';
import type { IRunViewProvider, RunViewResult } from './interfaces';
import type { UserInfo } from './securityInfo';
import type { RunViewParams } from '../views/runView';
import type { BaseEntity } from './baseEntity';

/** Collections that one query fills: same declaration, different parents. */
interface CollectionQuery {
    /** Any member — all members share the declaration the query is built from. */
    Template: RelatedRecordCollection;
    /** The collections to fill, each paired with its parent's normalised key. */
    Members: { Collection: RelatedRecordCollection; ParentKey: string }[];
    /** The distinct parent key values, as the database holds them. */
    ParentKeys: string[];
}

/**
 * Fills the given collections with their children from the database.
 *
 * Collections whose parent has no key value (an unsaved parent) are skipped and left as they are:
 * querying for them is guaranteed to return nothing, and adopting that "nothing" would discard any
 * children staged on them.
 *
 * @param collections - The collections to fill. They may belong to different parents and declare
 *                      different relationships.
 * @param provider - The provider that runs the queries.
 * @param contextUser - The acting user; required server-side.
 * @throws When any query fails. No collection is changed in that case, so a failure never leaves a
 *         populated parent looking childless or partly loaded.
 */
export async function ReadRelatedRecords(
    collections: readonly RelatedRecordCollection[],
    provider: IRunViewProvider,
    contextUser?: UserInfo,
): Promise<void> {
    const queries = groupIntoQueries(collections);
    if (queries.length === 0) {
        return;
    }

    const results = await provider.RunViews<BaseEntity>(queries.map(buildChildrenParams), contextUser);
    throwOnAnyFailure(queries, results);

    queries.forEach((query, i) => distributeChildren(query, results[i].Results ?? []));
}

/**
 * Groups the collections so that one query serves every collection with the same declaration.
 *
 * The grouping key includes the collection name, so two differently named collections of one parent
 * never share a query — and therefore never share child instances, which each collection is free to
 * mutate.
 */
function groupIntoQueries(collections: readonly RelatedRecordCollection[]): CollectionQuery[] {
    const byDeclaration = new Map<string, CollectionQuery>();
    for (const collection of collections) {
        const rawKey = collection.Owner.FirstPrimaryKey?.Value; // first-pk-ok: RelatedEntityJoinField is one FK column, so the parent key it holds is single-column by design
        if (rawKey === null || rawKey === undefined || rawKey === '') {
            continue;
        }
        const declaration = [
            collection.Name,
            collection.RelatedEntityName,
            collection.RelatedEntityJoinField,
            collection.OrderByClause ?? '',
        ].join('\u0000').toLowerCase();

        let query = byDeclaration.get(declaration);
        if (!query) {
            query = { Template: collection, Members: [], ParentKeys: [] };
            byDeclaration.set(declaration, query);
        }
        const parentKey = normalizeKey(rawKey);
        if (!query.Members.some(m => m.ParentKey === parentKey)) {
            query.ParentKeys.push(String(rawKey));
        }
        query.Members.push({ Collection: collection, ParentKey: parentKey });
    }
    return [...byDeclaration.values()];
}

/** The `RunView` that reads every child of the query's parents. */
function buildChildrenParams(query: CollectionQuery): RunViewParams {
    const template = query.Template;
    const keyList = query.ParentKeys.map(k => `'${EscapeSQLString(k)}'`).join(',');
    return {
        EntityName: template.RelatedEntityName,
        ExtraFilter: `${template.RelatedEntityJoinField} IN (${keyList})`,
        OrderBy: template.OrderByClause,
        ResultType: 'entity_object',
        // A parent's children are one unit of work, never a page. Without this the provider caps the
        // read at the child entity's UserViewMaxRows (1000 by default) — a limit meant for list views —
        // and a bigger parent silently comes back short; across a batch the cap even counts every
        // parent's children together (MJ#7823).
        IgnoreMaxRows: true,
    };
}

/** Throws one error naming every failed query, before any collection is changed. */
function throwOnAnyFailure(queries: CollectionQuery[], results: RunViewResult<BaseEntity>[] | undefined): void {
    const failures = queries
        .map((query, i) => ({ query, result: results?.[i] }))
        .filter(({ result }) => !result?.Success)
        .map(({ query, result }) => {
            const t = query.Template;
            return (
                `'${t.Name}' (${t.RelatedEntityName} for ${t.Owner.EntityInfo?.Name} ${query.ParentKeys.join(', ')}): ` +
                `${result?.ErrorMessage ?? 'no result returned'}`
            );
        });
    if (failures.length > 0) {
        throw new Error(`RelatedRecordCollection: failed to load related records — ${failures.join('; ')}`);
    }
}

/**
 * Hands each collection the children of its own parent, in query order.
 *
 * Every member is assigned a slice, an empty one included: that marks the collection loaded, so a
 * later read is known-empty rather than not-yet-loaded.
 */
function distributeChildren(query: CollectionQuery, children: BaseEntity[]): void {
    const foreignKey = query.Template.RelatedEntityJoinField;
    const byParent = new Map<string, BaseEntity[]>();
    for (const child of children) {
        const key = normalizeKey(child.Get(foreignKey));
        const bucket = byParent.get(key);
        if (bucket) {
            bucket.push(child);
        } else {
            byParent.set(key, [child]);
        }
    }
    for (const member of query.Members) {
        member.Collection.SetLoadedItems(byParent.get(member.ParentKey) ?? []);
    }
}

/**
 * Normalises a key value for matching: string form, trimmed, lower-cased. MJ keys are usually UUIDs,
 * and their casing does not survive every platform's round trip (SQL Server upper, PostgreSQL lower).
 */
function normalizeKey(value: unknown): string {
    return String(value ?? '').trim().toLowerCase();
}
