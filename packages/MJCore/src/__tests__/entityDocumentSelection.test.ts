import { describe, it, expect } from 'vitest';
import { HasVectorStore, PickPreferredEntityDocument, type EntityDocumentCandidate } from '../generic/entityDocumentSelection';

const doc = (ID: string, created: Date | string, VectorIndexID: string | null = 'index-1'): EntityDocumentCandidate =>
    ({ ID, VectorIndexID, __mj_CreatedAt: created });

const OLD = new Date('2026-07-09T18:24:30Z');
const NEW = new Date('2026-12-01T00:00:00Z');

describe('PickPreferredEntityDocument', () => {
    it('returns null when there is no document', () => {
        expect(PickPreferredEntityDocument([])).toBeNull();
    });

    it('picks the document that has a vector index, even when the other one is older', () => {
        const indexed = doc('b', NEW), noIndex = doc('a', OLD, null);
        expect(PickPreferredEntityDocument([noIndex, indexed])).toBe(indexed);
        expect(PickPreferredEntityDocument([indexed, noIndex])).toBe(indexed);
    });

    it('picks the oldest document, whatever order the rows arrive in', () => {
        const first = doc('b', OLD), second = doc('a', NEW);
        expect(PickPreferredEntityDocument([first, second])).toBe(first);
        expect(PickPreferredEntityDocument([second, first])).toBe(first);
    });

    it('breaks a creation-time tie by ID, ignoring the case the database returns IDs in', () => {
        const a = doc('AAAA', OLD), b = doc('bbbb', OLD);
        expect(PickPreferredEntityDocument([b, a])).toBe(a);
        expect(PickPreferredEntityDocument([doc('BBBB', OLD), doc('aaaa', OLD)])?.ID).toBe('aaaa');
    });

    it('reads a creation time that arrives as a string, as rows from a cache do', () => {
        const first = doc('b', OLD.toISOString()), second = doc('a', NEW.toISOString());
        expect(PickPreferredEntityDocument([second, first])).toBe(first);
    });

    it('still returns a document when none has a vector index', () => {
        const only = doc('a', OLD, null);
        expect(PickPreferredEntityDocument([only])).toBe(only);
    });

    it('does not reorder the caller\'s array, which can be an engine\'s live cache', () => {
        const rows = [doc('b', NEW), doc('a', OLD)];
        PickPreferredEntityDocument(rows);
        expect(rows.map((r) => r.ID)).toEqual(['b', 'a']);
    });
});

describe('HasVectorStore', () => {
    it('is false for a document that names no index and no vector database, such as a Canon one', () => {
        expect(HasVectorStore({ VectorIndexID: null, VectorDatabaseID: null })).toBe(false);
    });

    it('is true for an index, and for a database alone, which readers resolve an index from', () => {
        expect(HasVectorStore({ VectorIndexID: 'index-1', VectorDatabaseID: null })).toBe(true);
        expect(HasVectorStore({ VectorIndexID: null, VectorDatabaseID: 'db-1' })).toBe(true);
    });
});
