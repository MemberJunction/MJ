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

import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';
import type { RelatedRecordCollection } from './relatedRecordCollection';
import type { IMetadataProvider, IRunViewProvider, RunViewResult } from './interfaces';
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
    /** The normalised keys already in {@link ParentKeys}, so de-duplication stays linear. */
    SeenKeys: Set<string>;
}

/** One collection and the children it is about to adopt. */
interface Assignment {
    Collection: RelatedRecordCollection;
    Children: BaseEntity[];
}

/**
 * How many parent keys a failure message quotes before it only counts the rest. A batch can hold
 * thousands of parents; a handful is enough to find the failing read, and the full list would turn
 * one error line into hundreds of kilobytes.
 */
const ERROR_KEY_PREVIEW = 5;

/** A canonical UUID, the only key shape whose letter case carries no meaning. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    if (!provider) {
        const names = queries.map(q => `'${q.Template.Name}'`).join(', ');
        throw new Error(`RelatedRecordCollection: cannot load ${names} — there is no provider to read with.`);
    }

    const results = await provider.RunViews<BaseEntity>(queries.map(buildChildrenParams), contextUser);
    throwOnAnyFailure(queries, results);

    // Every copy is made before any collection changes, so a failed copy leaves them all as they were.
    const plans = await Promise.all(queries.map((query, i) => planAssignments(query, results[i].Results ?? [], contextUser)));
    for (const { Collection, Children } of plans.flat()) {
        Collection.SetLoadedItems(Children);
    }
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
            query = { Template: collection, Members: [], ParentKeys: [], SeenKeys: new Set<string>() };
            byDeclaration.set(declaration, query);
        }
        const parentKey = normalizeKey(rawKey);
        if (!query.SeenKeys.has(parentKey)) {
            query.SeenKeys.add(parentKey);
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
        // A database-sourced collection promises a fresh read (`Source: 'database'`), and its caller
        // may change the children it gets. `ProviderBase.RunViews` would otherwise replay an identical
        // read from the last few seconds with the SAME child instances: `Load(true)` would hand back
        // the very objects it was asked to discard, and two loads of one parent would share children.
        // Cached reads are what `Source: 'cache'` is for.
        BypassCache: true,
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
                `'${t.Name}' (${t.RelatedEntityName} for ${t.Owner.EntityInfo?.Name} ${previewKeys(query.ParentKeys)}): ` +
                `${result?.ErrorMessage ?? 'no result returned'}`
            );
        });
    if (failures.length > 0) {
        throw new Error(`RelatedRecordCollection: failed to load related records — ${failures.join('; ')}`);
    }
}

/** The first few keys, then a count of the rest. */
function previewKeys(keys: string[]): string {
    const shown = keys.slice(0, ERROR_KEY_PREVIEW).join(', ');
    const hidden = keys.length - ERROR_KEY_PREVIEW;
    return hidden > 0 ? `${shown} (+${hidden} more)` : shown;
}

/**
 * Works out which children each collection adopts, in query order.
 *
 * Every member is given a slice, an empty one included: that marks the collection loaded, so a
 * later read is known-empty rather than not-yet-loaded. When two members are the same parent record
 * (two instances of one row in a result set), the second and later get detached copies: each
 * collection is free to change its children, so two of them must never hold the same instances.
 */
async function planAssignments(query: CollectionQuery, children: BaseEntity[], contextUser?: UserInfo): Promise<Assignment[]> {
    const byParent = bucketByParent(query, children);
    const handedOut = new Set<string>();
    const plan: Assignment[] = [];
    for (const member of query.Members) {
        const mine = byParent.get(member.ParentKey) ?? [];
        const firstClaim = !handedOut.has(member.ParentKey);
        handedOut.add(member.ParentKey);
        plan.push({
            Collection: member.Collection,
            Children: firstClaim ? mine : await copyChildren(member.Collection, mine, contextUser),
        });
    }
    return plan;
}

/**
 * Buckets the children by the parent each one belongs to, keyed by the parent's normalised key.
 *
 * The database already decided that every returned row belongs to one of the query's parents, so a
 * row is never dropped. Its key is matched exactly first. If that fails, the row came back through a
 * case-insensitive collation (SQL Server's default), which treats `ACME-01` and `acme-01` as one key:
 * it then goes to the one parent whose key matches it ignoring case. If no parent, or more than one,
 * matches that way, the read throws rather than drop the row or guess its owner.
 */
function bucketByParent(query: CollectionQuery, children: BaseEntity[]): Map<string, BaseEntity[]> {
    const foreignKey = query.Template.RelatedEntityJoinField;
    const parentsIgnoringCase = new Map<string, string[]>();
    for (const parentKey of query.SeenKeys) {
        appendTo(parentsIgnoringCase, parentKey.toLowerCase(), parentKey);
    }

    const byParent = new Map<string, BaseEntity[]>();
    for (const child of children) {
        const childKey = normalizeKey(child.Get(foreignKey));
        const owner = query.SeenKeys.has(childKey)
            ? childKey
            : onlyParentIgnoringCase(query, childKey, parentsIgnoringCase.get(childKey.toLowerCase()) ?? []);
        appendTo(byParent, owner, child);
    }
    return byParent;
}

/** Appends in place. A collection is no longer capped, so copying the bucket per row would be quadratic. */
function appendTo<V>(map: Map<string, V[]>, key: string, value: V): void {
    const bucket = map.get(key);
    if (bucket) {
        bucket.push(value);
    } else {
        map.set(key, [value]);
    }
}

/** The single parent a child's key matches when case is ignored; throws when there is not exactly one. */
function onlyParentIgnoringCase(query: CollectionQuery, childKey: string, candidates: string[]): string {
    if (candidates.length === 1) {
        return candidates[0];
    }
    const t = query.Template;
    const problem = candidates.length === 0 ? 'matches none of the parents' : `matches ${candidates.length} parents when case is ignored`;
    throw new Error(
        `RelatedRecordCollection: failed to load related records — '${t.Name}' (${t.RelatedEntityName} for ` +
            `${t.Owner.EntityInfo?.Name}): a row with ${t.RelatedEntityJoinField} '${childKey}' ${problem}, so its parent ` +
            `cannot be told.`,
    );
}

/**
 * Makes detached copies of children for a second collection of the same parent record. Same values,
 * new instances: the copy takes the source's values as its saved baseline, and `Date` values are
 * cloned because `GetAll()` hands them over by reference. `RelatedRecordCollection.copyRecords` follows
 * the same rule for cache-sourced collections.
 */
async function copyChildren(collection: RelatedRecordCollection, children: BaseEntity[], contextUser?: UserInfo): Promise<BaseEntity[]> {
    const provider = collection.Owner.ProviderToUse as unknown as IMetadataProvider | undefined;
    const copies: BaseEntity[] = [];
    for (const source of children) {
        const copy = await provider?.GetEntityObject<BaseEntity>(collection.RelatedEntityName, contextUser);
        if (!copy) {
            throw new Error(
                `RelatedRecordCollection '${collection.Name}': cannot give a second instance of the same parent its own ` +
                    `'${collection.RelatedEntityName}' records, because no entity factory is available on the provider.`,
            );
        }
        const data = source.GetAll();
        for (const key of Object.keys(data)) {
            if (data[key] instanceof Date) {
                data[key] = new Date(data[key].getTime());
            }
        }
        await copy.LoadFromData(data, true);
        copies.push(copy);
    }
    return copies;
}

/**
 * Normalises a key value for matching. A UUID is case-folded, because its casing does not survive
 * every platform's round trip (SQL Server upper, PostgreSQL lower) and carries no meaning. Any other
 * key keeps its case: an external schema's key such as `001xx000003DGbY` and `001xx000003DGby` names
 * two different records.
 */
function normalizeKey(value: unknown): string {
    const key = String(value ?? '').trim();
    return UUID_PATTERN.test(key) ? NormalizeUUID(key) : key;
}
