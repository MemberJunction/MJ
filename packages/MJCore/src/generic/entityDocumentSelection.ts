import { NormalizeUUID, ToEpochMs } from '@memberjunction/global';

/** The columns of an `MJ: Entity Documents` row that {@link PickPreferredEntityDocument} reads. */
export interface EntityDocumentCandidate {
    ID: string;
    VectorIndexID: string | null;
    /** A `Date` on an entity object; a string on a row that came from a cache or over the wire. */
    __mj_CreatedAt: Date | string | null;
}

/**
 * Whether an Entity Document names the vector store its vectors are read from: an index, or a vector
 * database the reader can find the index in. One that names neither (a `Context` document, or a
 * `Canon` one, whose index Canon holds in its own configuration) cannot be vectorized, queried or
 * clustered through the document, so a list of documents to do that with leaves it out (#7923).
 */
export function HasVectorStore(document: { VectorIndexID: string | null; VectorDatabaseID: string | null }): boolean {
    return !!(document.VectorIndexID || document.VectorDatabaseID);
}

/**
 * The Entity Document to use for an entity when the caller names none.
 *
 * An entity can have several Active documents, and only some of them have vectors: a `Context` or
 * `Canon` document has no vector index of its own. Taking "the first row" picked one of those at
 * random, and the caller then read an empty vector pool (#7923). So a document with a vector index
 * wins over one without; among equals the oldest wins, so adding a document never silently changes
 * which one an entity uses; the ID breaks a tie, so the choice is the same on every call.
 *
 * Filter by entity, Status and (where it matters) Type first: this decides only between documents
 * the caller would accept.
 *
 * @returns the document, or null when the list is empty
 */
export function PickPreferredEntityDocument<T extends EntityDocumentCandidate>(documents: readonly T[]): T | null {
    return [...documents].sort(comparePreferredFirst)[0] ?? null;
}

function comparePreferredFirst(a: EntityDocumentCandidate, b: EntityDocumentCandidate): number {
    const byIndex = Number(!!b.VectorIndexID) - Number(!!a.VectorIndexID);
    if (byIndex !== 0) return byIndex;
    const byAge = ToEpochMs(a.__mj_CreatedAt) - ToEpochMs(b.__mj_CreatedAt);
    return byAge !== 0 ? byAge : NormalizeUUID(a.ID).localeCompare(NormalizeUUID(b.ID));
}
