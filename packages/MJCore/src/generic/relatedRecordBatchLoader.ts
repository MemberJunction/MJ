/**
 * @fileoverview Batched child-collection loading for result sets.
 *
 * Populates a named {@link RelatedRecordCollection} across every row of a `RunView` result using **one**
 * query per collection, rather than one per row.
 *
 * ## The N+1 this exists to prevent
 *
 * The intuitive way to make children load automatically is to do it in `BaseEntity.LoadFromData()`.
 * That method is also how every row of `RunView(ResultType:'entity_object')` is materialised, so the
 * intuitive implementation silently multiplies a single view into one child query per row. This is
 * not theoretical: `JournalEntryEntityServer.LoadFromData()` overrides the method to call
 * `LoadLines()`, so listing 500 journal entries issues 500 line queries — plus another 500 for line
 * dimensions.
 *
 * Companion eager loading is therefore excluded from `LoadFromData()` by design, and set-oriented
 * loading goes through here: gather each parent's declared collection and hand them all to the
 * related-record reader (`relatedRecordReader.ts`), which issues one `WHERE fk IN (...)` per
 * collection, buckets the rows by parent, and hands each parent its own slice.
 *
 * @module @memberjunction/core
 */

import type { BaseEntity } from './baseEntity';
import { RelatedRecordCollection } from './relatedRecordCollection';
import type { IRunViewProvider } from './interfaces';
import type { UserInfo } from './securityInfo';
import { LogError } from './logging';
import { ReadRelatedRecords } from './relatedRecordReader';

/**
 * Populates the named child collections across a set of already-materialised parent entities.
 *
 * Unknown collection names are logged and skipped rather than thrown, so a caller asking for a
 * collection that a particular subclass does not declare degrades to "no children loaded" instead of
 * failing the whole view.
 *
 * @param parents - The entity objects returned by the view. Entities that do not declare a named
 *                  collection are left untouched.
 * @param collectionNames - The companion names to populate.
 * @param provider - The provider used to issue the batched queries.
 * @param contextUser - The acting user, required server-side.
 */
export async function LoadRelatedRecordsBatched(
    parents: BaseEntity[],
    collectionNames: string[],
    provider: IRunViewProvider,
    contextUser?: UserInfo,
): Promise<void> {
    if (!parents?.length || !collectionNames?.length) {
        return;
    }

    const collections: RelatedRecordCollection[] = [];
    for (const name of collectionNames) {
        collections.push(...declaredCollections(parents, name));
    }
    // One reader, one round trip for every named collection across every parent.
    await ReadRelatedRecords(collections, provider, contextUser);
}

/**
 * The named collection of every parent that declares it. Parents in one result set are normally the
 * same entity, but a mixed set (or a subclass that declares conditionally) must not take the whole
 * load down, so parents without it are skipped and a name no parent declares is logged.
 *
 * @param parents - The parent entities.
 * @param collectionName - The companion name to look up.
 * @returns The declared collections, possibly none.
 */
function declaredCollections(parents: BaseEntity[], collectionName: string): RelatedRecordCollection[] {
    const collections = parents
        .map(p => p.GetCompanion<RelatedRecordCollection>(collectionName))
        .filter((c): c is RelatedRecordCollection => c instanceof RelatedRecordCollection);

    if (collections.length === 0) {
        LogError(
            `RunView.IncludeRelatedRecords: no RelatedRecordCollection named '${collectionName}' is declared on ` +
            `${parents[0]?.EntityInfo?.Name ?? 'the returned entity'}; skipping.`,
        );
    }
    return collections;
}
