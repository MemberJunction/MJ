/**
 * Tests for PayloadManager — deepMerge, applyAgentChangeRequest, autoCorrectStrayKeys,
 * and array operations.
 *
 * Test philosophy: Tests are written against the JSDoc CONTRACT, not the current code.
 * This means they can catch bugs where the code diverges from its documented intent.
 *
 * Informed by git history bug patterns:
 * - Array boundary bugs (empty array + updateElements, off-by-one)
 * - newElements append vs. replace semantics
 * - Deep merge object vs. array behavior divergence
 * - Stray key auto-correction (LLM output mistakes)
 * - Silent data loss from incorrect merge
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PayloadManager } from '../PayloadManager';

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
}));

describe('PayloadManager', () => {
    let pm: PayloadManager;

    beforeEach(() => {
        pm = new PayloadManager();
    });

    // ════════════════════════════════════════════════════════════════════
    // deepMerge
    // ════════════════════════════════════════════════════════════════════

    describe('deepMerge', () => {
        it('should merge two flat objects, source overriding destination', () => {
            const result = pm.deepMerge({ a: 1, b: 2 }, { b: 3, c: 4 });
            expect(result).toEqual({ a: 1, b: 3, c: 4 });
        });

        it('should recursively merge nested objects (documented example)', () => {
            // From JSDoc: dest = { decision: { Y: 4, Z: 2 } }, src = { decision: { x: "string" } }
            // Expected: { decision: { x: "string", Y: 4, Z: 2 } }
            const dest = { decision: { Y: 4, Z: 2 } };
            const src = { decision: { x: 'string' } };
            const result = pm.deepMerge(dest, src);
            expect(result).toEqual({ decision: { x: 'string', Y: 4, Z: 2 } });
        });

        it('should return destination when source is null', () => {
            const dest = { a: 1 };
            const result = pm.deepMerge(dest, null);
            expect(result).toEqual({ a: 1 });
        });

        it('should return deep clone of source when destination is null', () => {
            const src = { a: { b: 1 } };
            const result = pm.deepMerge(null, src);
            expect(result).toEqual({ a: { b: 1 } });
            // Should be a clone, not the same reference
            expect(result).not.toBe(src);
        });

        it('should REPLACE arrays entirely — NOT recursively merge them', () => {
            // This is documented: "Arrays of primitives still use replacement behavior"
            const dest = { items: [1, 2, 3] };
            const src = { items: [4, 5] };
            const result = pm.deepMerge(dest, src);
            expect(result.items).toEqual([4, 5]);
        });

        it('should not mutate original objects', () => {
            const dest = { a: { b: 1 } };
            const src = { a: { c: 2 } };
            pm.deepMerge(dest, src);
            expect(dest).toEqual({ a: { b: 1 } }); // dest unchanged
            expect(src).toEqual({ a: { c: 2 } });   // src unchanged
        });

        it('should handle deeply nested merge (3+ levels)', () => {
            const dest = { l1: { l2: { l3: { existing: true } } } };
            const src = { l1: { l2: { l3: { added: 'new' } } } };
            const result = pm.deepMerge(dest, src);
            expect(result.l1.l2.l3).toEqual({ existing: true, added: 'new' });
        });

        it('should replace object with primitive when source is primitive', () => {
            const dest = { x: { nested: true } };
            const src = { x: 'replaced' };
            const result = pm.deepMerge(dest, src);
            expect(result.x).toBe('replaced');
        });

        it('should replace primitive with object when source is object', () => {
            const dest = { x: 'was-string' };
            const src = { x: { now: 'object' } };
            const result = pm.deepMerge(dest, src);
            expect(result.x).toEqual({ now: 'object' });
        });

        it('should skip __proto__, constructor and prototype keys from parsed JSON', () => {
            const src = JSON.parse('{"__proto__":{"polluted":1},"a":{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}},"ok":true}}');
            const result = pm.DeepMerge<Record<string, unknown>>({ a: { b: 1 } }, src);
            expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
            expect(Object.getPrototypeOf(result.a)).toBe(Object.prototype);
            expect(result).toEqual({ a: { b: 1, ok: true } });
            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        });
    });

    // ════════════════════════════════════════════════════════════════════
    // applyAgentChangeRequest — Object Operations
    // ════════════════════════════════════════════════════════════════════

    describe('applyAgentChangeRequest — objects', () => {
        it('should add new top-level keys via newElements', () => {
            const result = pm.applyAgentChangeRequest(
                { existing: 'value' },
                { newElements: { added: 'new' } },
            );
            expect(result.result).toEqual({ existing: 'value', added: 'new' });
            expect(result.applied.additions).toBe(1);
        });

        it('should update existing keys via updateElements', () => {
            const result = pm.applyAgentChangeRequest(
                { status: 'draft' },
                { updateElements: { status: 'published' } },
            );
            expect(result.result.status).toBe('published');
            expect(result.applied.updates).toBe(1);
        });

        it('should remove keys via removeElements with __DELETE__ sentinel', () => {
            const result = pm.applyAgentChangeRequest(
                { keep: 'yes', remove: 'me' },
                { removeElements: { remove: '__DELETE__' } },
            );
            expect(result.result.keep).toBe('yes');
            expect('remove' in result.result).toBe(false);
            expect(result.applied.deletions).toBe(1);
        });

        it('should handle __DELETE__ in updateElements (deletion within update)', () => {
            const result = pm.applyAgentChangeRequest(
                { a: 1, b: 2, c: 3 },
                { updateElements: { a: 10, b: '__DELETE__' } },
            );
            expect(result.result.a).toBe(10);
            expect('b' in result.result).toBe(false);
            expect(result.result.c).toBe(3);
        });

        it('should deep-merge nested objects in updateElements', () => {
            const result = pm.applyAgentChangeRequest(
                { config: { host: 'localhost', port: 3000 } },
                { updateElements: { config: { port: 4000 } } },
            );
            // Host should be preserved, port updated
            expect(result.result.config).toEqual({ host: 'localhost', port: 4000 });
        });

        it('should replace entirely via replaceElements', () => {
            const result = pm.applyAgentChangeRequest(
                { data: { a: 1, b: 2, c: 3 } },
                { replaceElements: { data: { x: 99 } } },
            );
            // Replace should wipe old keys and set new value
            expect(result.result.data).toEqual({ x: 99 });
        });

        it('should not mutate the original payload', () => {
            const original = { status: 'draft', items: [1, 2] };
            const copy = JSON.parse(JSON.stringify(original));
            pm.applyAgentChangeRequest(original, { updateElements: { status: 'published' } });
            expect(original).toEqual(copy);
        });

        it('should handle combined newElements + updateElements + removeElements', () => {
            const result = pm.applyAgentChangeRequest(
                { a: 1, b: 2, c: 3 },
                {
                    newElements: { d: 4 },
                    updateElements: { a: 10 },
                    removeElements: { c: '__DELETE__' },
                },
            );
            expect(result.result).toEqual({ a: 10, b: 2, d: 4 });
        });
    });

    // ════════════════════════════════════════════════════════════════════
    // applyAgentChangeRequest — Array Operations
    // (Informed by git bug fix: commit 6c0250cd13)
    // ════════════════════════════════════════════════════════════════════

    describe('applyAgentChangeRequest — arrays', () => {
        it('should handle empty array + updateElements (the original bug)', () => {
            // Bug: When target array is empty and updateElements has items,
            // the overflow loop (i >= target.length) should add them all
            const result = pm.applyAgentChangeRequest(
                { facts: [] },
                { updateElements: { facts: [{ id: 1, text: 'fact one' }, { id: 2, text: 'fact two' }] } },
            );
            expect(result.result.facts).toHaveLength(2);
            expect(result.result.facts[0]).toEqual({ id: 1, text: 'fact one' });
            expect(result.result.facts[1]).toEqual({ id: 2, text: 'fact two' });
        });

        it('should append items via newElements (not positional replace)', () => {
            // Bug: newElements used to do positional replacement instead of append
            const result = pm.applyAgentChangeRequest(
                { items: ['a', 'b'] },
                { newElements: { items: ['c', 'd'] } },
            );
            expect(result.result.items).toEqual(['a', 'b', 'c', 'd']);
        });

        it('should positionally update existing array elements via updateElements', () => {
            const result = pm.applyAgentChangeRequest(
                { items: ['old1', 'old2', 'old3'] },
                { updateElements: { items: ['new1', undefined, 'new3'] } },
            );
            expect(result.result.items[0]).toBe('new1');
            expect(result.result.items[1]).toBe('old2'); // undefined = no change
            expect(result.result.items[2]).toBe('new3');
        });

        it('should deep-merge object elements in arrays (preserve existing properties)', () => {
            // Documented: Original [{id: 1, name: "Test", value: 100}] + Update [{value: 200}]
            // Result: [{id: 1, name: "Test", value: 200}]
            const result = pm.applyAgentChangeRequest(
                { items: [{ id: 1, name: 'Test', value: 100 }] },
                { updateElements: { items: [{ value: 200 }] } },
            );
            expect(result.result.items[0]).toEqual({ id: 1, name: 'Test', value: 200 });
        });

        it('should delete array elements via __DELETE__ sentinel in removeElements', () => {
            const result = pm.applyAgentChangeRequest(
                { items: ['a', 'b', 'c'] },
                { removeElements: { items: [undefined, '__DELETE__', undefined] } },
            );
            expect(result.result.items).toEqual(['a', 'c']);
        });

        it('should delete array elements via __DELETE__ in updateElements', () => {
            const result = pm.applyAgentChangeRequest(
                { items: ['a', 'b', 'c'] },
                { updateElements: { items: ['a', '__DELETE__', 'c'] } },
            );
            expect(result.result.items).toEqual(['a', 'c']);
        });

        it('should handle mixed update + append (overflow items treated as additions)', () => {
            const result = pm.applyAgentChangeRequest(
                { items: ['existing'] },
                { updateElements: { items: ['updated', 'new-via-overflow'] } },
            );
            expect(result.result.items).toEqual(['updated', 'new-via-overflow']);
            expect(result.applied.additions).toBeGreaterThanOrEqual(1);
        });

        it('should deep-merge nested arrays within object elements (positional update)', () => {
            // Deep merge semantics: updating facts[0] deep-merges the object.
            // Within that, citations array gets positional update:
            // position 0: 'cite1' → 'new-cite', position 1: 'cite2' stays
            const result = pm.applyAgentChangeRequest(
                {
                    facts: [
                        { text: 'Original fact', citations: ['cite1', 'cite2'] },
                    ],
                },
                {
                    updateElements: {
                        facts: [
                            { text: 'Updated fact', citations: ['new-cite'] },
                        ],
                    },
                },
            );
            expect(result.result.facts[0].text).toBe('Updated fact');
            // Positional: position 0 updated, position 1 preserved
            expect(result.result.facts[0].citations[0]).toBe('new-cite');
            expect(result.result.facts[0].citations[1]).toBe('cite2');
        });

        it('should NOT merge newElements into individual existing array elements', () => {
            // Bug fix: processChangeRequest for existing elements omits newElements
            // to prevent append semantics from being applied to individual items
            const result = pm.applyAgentChangeRequest(
                { items: [{ id: 1, tags: ['a'] }] },
                {
                    newElements: { items: [{ id: 2, tags: ['b'] }] },
                },
            );
            // The new item should be appended, not merged into items[0]
            expect(result.result.items).toHaveLength(2);
            expect(result.result.items[0].id).toBe(1);
            expect(result.result.items[1].id).toBe(2);
        });
    });

    // ════════════════════════════════════════════════════════════════════
    // autoCorrectStrayKeys (LLM output error recovery)
    // ════════════════════════════════════════════════════════════════════

    describe('autoCorrectStrayKeys', () => {
        it('should move stray keys to updateElements when key exists on payload', () => {
            const result = pm.applyAgentChangeRequest(
                { status: 'draft', title: 'Original' },
                {
                    updateElements: { title: 'Updated' },
                    status: 'published', // Stray key — exists on payload
                } as Record<string, unknown>,
            );
            expect(result.result.status).toBe('published');
            expect(result.warnings.length).toBeGreaterThan(0);
            expect(result.warnings.some(w => w.includes('stray key') || w.includes('Auto-corrected'))).toBe(true);
        });

        it('should move stray keys to newElements when key does NOT exist on payload', () => {
            const result = pm.applyAgentChangeRequest(
                { existing: 'value' },
                {
                    brandNew: 'data', // Stray key — NOT on payload
                } as Record<string, unknown>,
            );
            expect(result.result.brandNew).toBe('data');
        });

        it('should not auto-correct keys starting with _ or $', () => {
            const result = pm.applyAgentChangeRequest(
                { status: 'draft' },
                {
                    _internal: 'marker',
                    $meta: 'info',
                } as Record<string, unknown>,
            );
            // These should NOT be moved to updateElements or newElements
            // They won't appear in the result payload
            expect('_internal' in result.result).toBe(false);
            expect('$meta' in result.result).toBe(false);
        });

        it('should not overwrite explicit updateElements entries with stray values', () => {
            const result = pm.applyAgentChangeRequest(
                { title: 'Original' },
                {
                    updateElements: { title: 'Explicit Update' },
                    title: 'Stray Value', // Should not override explicit
                } as Record<string, unknown>,
            );
            expect(result.result.title).toBe('Explicit Update');
        });

        it('should skip auto-correction when ignoreStrayKeys is true', () => {
            const result = pm.applyAgentChangeRequest(
                { status: 'draft' },
                {
                    status: 'published', // Stray key
                } as Record<string, unknown>,
                { ignoreStrayKeys: true },
            );
            // With ignoreStrayKeys, the stray key should be ignored
            expect(result.result.status).toBe('draft');
        });

        it('should preserve recognized keys (reasoning, newElements, etc.)', () => {
            const result = pm.applyAgentChangeRequest(
                { data: 'original' },
                {
                    updateElements: { data: 'updated' },
                    reasoning: 'This is my reasoning', // Recognized key, not stray
                },
            );
            // reasoning should be preserved as-is, not moved
            expect(result.result.data).toBe('updated');
            // No warning about reasoning being stray
            expect(result.warnings.every(w => !w.includes('reasoning'))).toBe(true);
        });

        it('should unwrap LLM wrapper aliases like setFields into newElements/updateElements', () => {
            const result = pm.applyAgentChangeRequest(
                {} as Record<string, unknown>,
                {
                    setFields: {
                        name: 'Migration Sequence Validator',
                        description: 'Validates EntityField sequence numbers',
                        skillMd: '---\nname: migration-sequence-validator\n---',
                    },
                } as Record<string, unknown>,
                {
                    allowedPaths: ['name', 'description', 'skillMd', 'scripts', 'references', 'assets'],
                },
            );
            expect(result.result.name).toBe('Migration Sequence Validator');
            expect(result.result.description).toBe('Validates EntityField sequence numbers');
            expect(result.result.skillMd).toContain('migration-sequence-validator');
            expect('setFields' in result.result).toBe(false);
            expect(result.blockedOperations ?? []).toHaveLength(0);
        });
    });

    // ════════════════════════════════════════════════════════════════════
    // Edge cases from bug history
    // ════════════════════════════════════════════════════════════════════

    describe('edge cases (from bug history patterns)', () => {
        it('should handle completely empty changeRequest', () => {
            const result = pm.applyAgentChangeRequest(
                { data: 'value' },
                {},
            );
            expect(result.result).toEqual({ data: 'value' });
            expect(result.applied.additions).toBe(0);
            expect(result.applied.updates).toBe(0);
            expect(result.applied.deletions).toBe(0);
        });

        it('should handle null/undefined in updateElements gracefully', () => {
            const result = pm.applyAgentChangeRequest(
                { a: 1, b: 2 },
                { updateElements: { a: null } },
            );
            // null is a valid value — should be set
            expect(result.result.a).toBeNull();
            expect(result.result.b).toBe(2);
        });

        it('should handle deeply nested updateElements', () => {
            const result = pm.applyAgentChangeRequest(
                {
                    level1: {
                        level2: {
                            level3: { value: 'old', other: 'preserved' },
                        },
                    },
                },
                {
                    updateElements: {
                        level1: { level2: { level3: { value: 'new' } } },
                    },
                },
            );
            expect(result.result.level1.level2.level3.value).toBe('new');
            expect(result.result.level1.level2.level3.other).toBe('preserved');
        });
    });

    // ════════════════════════════════════════════════════════════════════
    // mergeUpstreamPayload — shells left by deletions vs. legitimately empty data
    // ════════════════════════════════════════════════════════════════════

    describe('mergeUpstreamPayload — array elements vacated by deletion', () => {
        interface Dependency {
            name?: string;
            namespace?: string;
            dataRequirements?: { entities: string[] };
            typeDefinitions?: Record<string, { properties: Record<string, string> }>;
            properties?: Array<{ name: string; constraints: Array<{ config: Record<string, number> }> }>;
        }
        interface DashboardPayload {
            name: string;
            dependencies: Dependency[];
        }

        /**
         * A sub-agent that legitimately drops one element returns a SHORTER array. Every scalar
         * under the now-vacant trailing index is deleted, and `_.unset` leaves the containers
         * that held them. The element must not survive as a nameless shell: downstream consumers
         * read array elements as real records.
         */
        it('should drop an element whose scalars were all deleted, leaving only empty containers', () => {
            const parent: DashboardPayload = {
                name: 'Dashboard',
                dependencies: [
                    { name: 'Cards', namespace: 'ns' },
                    { name: 'Chart', namespace: 'ns' },
                    {
                        name: 'Grid',
                        namespace: 'ns2',
                        dataRequirements: { entities: ['Events'] },
                        typeDefinitions: { ColumnDef: { properties: { field: 'string' } } },
                        properties: [{ name: 'columns', constraints: [{ config: { min: 1 } }] }],
                    },
                ],
            };
            // The sub-agent removed 'Cards' and returned the two survivors.
            const subAgent: Partial<DashboardPayload> = {
                name: 'Dashboard',
                dependencies: [
                    { name: 'Chart', namespace: 'ns' },
                    { name: 'Grid', namespace: 'ns2' },
                ],
            };

            const merged = pm.mergeUpstreamPayload<DashboardPayload>('TPM', parent, subAgent, ['dependencies.*']);

            expect(merged.result.dependencies.map((d) => d?.name)).toEqual(['Chart', 'Grid']);
        });

        it('should still drop a literally empty object element', () => {
            interface Item {
                keep?: string;
                gone?: string;
            }
            const parent: { items: Item[] } = { items: [{ keep: 'yes' }, { gone: 'value' }] };
            const subAgent: Partial<{ items: Item[] }> = { items: [{ keep: 'yes' }] };

            const merged = pm.mergeUpstreamPayload<{ items: Item[] }>('sub', parent, subAgent, ['items.*']);

            expect(merged.result.items).toEqual([{ keep: 'yes' }]);
        });

        it('should preserve elements holding falsy primitives, which are content', () => {
            interface Flag {
                enabled: boolean;
                label?: string;
            }
            const parent: { flags: Flag[] } = { flags: [{ enabled: true }, { enabled: false, label: '' }] };
            const subAgent: Partial<{ flags: Flag[] }> = {
                flags: [{ enabled: true }, { enabled: false, label: '' }],
            };

            const merged = pm.mergeUpstreamPayload<{ flags: Flag[] }>('sub', parent, subAgent, ['flags.*']);

            expect(merged.result.flags).toEqual([{ enabled: true }, { enabled: false, label: '' }]);
        });

        // ─── Regression: the vacancy criterion must never leave its scope ───
        //
        // Recursive vacancy ("no primitive content anywhere inside") is the right question to ask
        // about an element THIS merge just emptied, and the wrong question to ask about anything
        // else. An all-null query row, an element whose only fields are an empty array and an
        // empty object, a record under a path the sub-agent cannot write — every one of those is
        // data the parent owns. Applying the criterion as a global sweep silently deleted them.

        it('should preserve an all-null row through an identity merge', () => {
            interface OrderRow {
                MemberName: string | null;
                OrderTotal: number | null;
            }
            const parent: { rows: OrderRow[] } = {
                rows: [
                    { MemberName: 'Acme', OrderTotal: 1200 },
                    { MemberName: null, OrderTotal: null },
                    { MemberName: 'Zeta', OrderTotal: 300 },
                ],
            };
            // Byte-identical: the sub-agent changed nothing, so the merge must change nothing.
            const subAgent: Partial<{ rows: OrderRow[] }> = structuredClone(parent);

            const merged = pm.mergeUpstreamPayload<{ rows: OrderRow[] }>('sub', parent, subAgent, ['rows.*']);

            expect(merged.result.rows).toHaveLength(3);
            expect(merged.result).toEqual(parent);
        });

        it('should preserve an untouched element whose only fields are [], {} and null', () => {
            interface Node {
                name: string | null;
                tags: string[];
                config?: Record<string, unknown>;
                parentId?: string | null;
            }
            const parent: { rows: Node[] } = {
                rows: [
                    { name: 'keep', tags: ['x'] },
                    { name: null, tags: [], config: {}, parentId: null },
                ],
            };
            const subAgent: Partial<{ rows: Node[] }> = structuredClone(parent);

            const merged = pm.mergeUpstreamPayload<{ rows: Node[] }>('sub', parent, subAgent, ['rows.*']);

            expect(merged.result.rows).toHaveLength(2);
            expect(merged.result.rows[1]).toEqual({ name: null, tags: [], config: {}, parentId: null });
        });

        it('should preserve an empty-looking element under a path the sub-agent cannot write', () => {
            interface AuditEntry {
                note: string | null;
                extras: Record<string, unknown>;
            }
            interface GuardedPayload {
                rows: Array<{ name: string }>;
                audit: AuditEntry[];
            }
            const parent: GuardedPayload = {
                rows: [{ name: 'Acme' }],
                audit: [{ note: null, extras: {} }],
            };
            // 'audit' is absent from the sub-agent payload, which reads as a deletion attempt —
            // but 'audit' is not in upstreamPaths, so the guardrail must block it.
            const subAgent: Partial<GuardedPayload> = { rows: [{ name: 'Acme' }] };

            const merged = pm.mergeUpstreamPayload<GuardedPayload>('sub', parent, subAgent, ['rows.*']);

            expect(merged.result.audit).toEqual([{ note: null, extras: {} }]);
            // The guardrail recorded the refusal; the payload must agree with the record.
            expect(merged.blockedOperations?.map((op) => op.operation)).toEqual(['delete', 'delete']);
            expect(merged.blockedOperations?.every((op) => op.reason === 'path not allowed')).toBe(true);
        });

        it('should prune a nested array element vacated by deletion, not leave a [null, null] hole', () => {
            // `_.unset` on an array index deletes the slot without shortening the array, so the
            // vacated row survives as holes that serialize to nulls. The global sweep exempts
            // arrays; the scoped prune must not.
            const parent: { rows: string[][] } = { rows: [['a', 'b'], ['c', 'd']] };
            const subAgent: Partial<{ rows: string[][] }> = { rows: [['a', 'b']] };

            const merged = pm.mergeUpstreamPayload<{ rows: string[][] }>('sub', parent, subAgent, ['rows.*']);

            expect(merged.result.rows).toHaveLength(1);
            expect(JSON.stringify(merged.result)).toBe('{"rows":[["a","b"]]}');
        });

        it('should close the hole when a scalar array is shortened, not leave a trailing null', () => {
            // The vacated position IS the deleted leaf here — there is no emptied container above
            // it — so pruning only the leaf's ancestors would leave `["a","c",null]` behind.
            const parent: { tags: string[] } = { tags: ['a', 'b', 'c'] };
            const subAgent: Partial<{ tags: string[] }> = { tags: ['a', 'c'] };

            const merged = pm.mergeUpstreamPayload<{ tags: string[] }>('sub', parent, subAgent, ['tags.*']);

            expect(merged.result.tags).toEqual(['a', 'c']);
            expect(JSON.stringify(merged.result)).toBe('{"tags":["a","c"]}');
        });

        it('should keep surviving elements in order when non-adjacent elements are pruned', () => {
            interface Row {
                tags?: string[];
                a?: number;
                b?: number;
                c?: number;
                d?: number;
            }
            const parent: { rows: Row[] } = {
                rows: [{ a: 1 }, { tags: ['x'], b: 2 }, { c: 3 }, { tags: ['y'], d: 4 }],
            };
            // Rows 1 and 3 are emptied while row 2 survives between them. Pruning lowest index
            // first would shift row 3 down into slot 2, so the queued index 3 would run off the
            // end of the array and strand a shell — hence the descending removal order.
            const subAgent: Partial<{ rows: Row[] }> = {
                rows: [{ a: 1 }, { tags: [] }, { c: 3 }, { tags: [] }],
            };

            const merged = pm.mergeUpstreamPayload<{ rows: Row[] }>('sub', parent, subAgent, ['rows.*']);

            expect(merged.result.rows).toEqual([{ a: 1 }, { c: 3 }]);
        });

        it('should still remove a literal {} element under a path the merge never touched', () => {
            // Pre-existing global behavior, unrelated to this merge's deletions: a key-less object
            // element is swept wherever it sits. Kept for backward compatibility.
            interface Untouched {
                real?: number;
            }
            interface MixedPayload {
                rows: Array<{ name: string }>;
                untouched: Untouched[];
            }
            const parent: MixedPayload = {
                rows: [{ name: 'Acme' }],
                untouched: [{ real: 1 }, {}],
            };
            const subAgent: Partial<MixedPayload> = { rows: [{ name: 'Acme' }] };

            const merged = pm.mergeUpstreamPayload<MixedPayload>('sub', parent, subAgent, ['rows.*']);

            expect(merged.result.untouched).toEqual([{ real: 1 }]);
        });

        it('accurately counts additions, updates, and deletions against parentPayload rather than upstreamPaths', () => {
            interface AccountingPayload {
                existingUpdated: string;
                existingUnchanged: string;
                existingRemoved?: string;
                newlyAdded?: string;
                nested: {
                    count: number;
                    addedNested?: boolean;
                };
            }
            const parent: AccountingPayload = {
                existingUpdated: 'before',
                existingUnchanged: 'same',
                existingRemoved: 'to-delete',
                nested: {
                    count: 1,
                },
            };
            const subAgent: Partial<AccountingPayload> = {
                existingUpdated: 'after',
                existingUnchanged: 'same',
                newlyAdded: 'brand-new',
                nested: {
                    count: 2,
                    addedNested: true,
                },
            };

            const merged = pm.mergeUpstreamPayload<AccountingPayload>(
                'sub',
                parent,
                subAgent,
                ['existingUpdated', 'existingUnchanged', 'existingRemoved', 'newlyAdded', 'nested.*']
            );

            // 2 additions: newlyAdded + nested.addedNested
            // 2 updates: existingUpdated + nested.count (existingUnchanged was not modified)
            // 1 deletion: existingRemoved
            expect(merged.applied.additions).toBe(2);
            expect(merged.applied.updates).toBe(2);
            expect(merged.applied.deletions).toBe(1);
            expect(merged.result).toEqual({
                existingUpdated: 'after',
                existingUnchanged: 'same',
                newlyAdded: 'brand-new',
                nested: {
                    count: 2,
                    addedNested: true,
                },
            });
        });

        it('reuses cached pattern regexes and parsed path specs across repeated path/operation checks', () => {
            interface SpecPayload {
                metrics: {
                    revenue: number;
                    forecast?: number;
                };
                notes?: string;
            }
            const initial: SpecPayload = {
                metrics: { revenue: 100 },
            };

            const allowedSpecs = ['metrics.*:add,update', 'notes:add,update'];

            const first = pm.applyAgentChangeRequest<SpecPayload>(
                initial,
                {
                    newElements: { metrics: { forecast: 120 } as SpecPayload['metrics'], notes: 'Q1' },
                    updateElements: { metrics: { revenue: 110 } },
                },
                { allowedPaths: allowedSpecs }
            );
            expect(first.result).toEqual({
                metrics: { revenue: 110, forecast: 120 },
                notes: 'Q1',
            });

            // Second call hits the static caches for the same specs and enforces blocked delete on metrics.revenue
            const second = pm.applyAgentChangeRequest<SpecPayload>(
                first.result,
                {
                    removeElements: { metrics: { revenue: '__DELETE__' as unknown as number } },
                    updateElements: { notes: 'Q2' },
                },
                { allowedPaths: allowedSpecs }
            );
            expect(second.result.metrics.revenue).toBe(110);
            expect(second.result.notes).toBe('Q2');
            expect(second.blockedOperations?.some((b) => b.path === 'metrics.revenue' && b.operation === 'delete')).toBe(true);
        });
    });

    // ════════════════════════════════════════════════════════════════════
    // Keys containing '.' or '[' (WS2-A) and Empty Arrays in MergeUpstreamPayload (WS2-C)
    // ════════════════════════════════════════════════════════════════════

    describe('keys containing dots or brackets (WS2-A)', () => {
        interface BundlePayload {
            bundle: {
                targets: Record<string, {
                    files: Record<string, string>;
                    tags?: string[];
                }>;
            };
        }

        it('ApplyAgentChangeRequest preserves keys containing dots and colons in newElements, updateElements, and removeElements', () => {
            const initial: BundlePayload = {
                bundle: {
                    targets: {},
                },
            };

            const added = pm.ApplyAgentChangeRequest<BundlePayload>(
                initial,
                {
                    updateElements: {
                        bundle: {
                            targets: {
                                'web:desktop': {
                                    files: {
                                        'index.html': '<!doctype html><html><body>v1</body></html>',
                                        'styles/main.min.css': 'body{margin:0}',
                                        'chunk[0].js': 'console.log(1);',
                                    },
                                },
                            },
                        },
                    },
                },
                { allowedPaths: ['bundle.*'] }
            );

            expect(added.result.bundle.targets['web:desktop'].files).toEqual({
                'index.html': '<!doctype html><html><body>v1</body></html>',
                'styles/main.min.css': 'body{margin:0}',
                'chunk[0].js': 'console.log(1);',
            });

            const updated = pm.ApplyAgentChangeRequest<BundlePayload>(
                added.result,
                {
                    updateElements: {
                        bundle: {
                            targets: {
                                'web:desktop': {
                                    files: {
                                        'index.html': '<!doctype html><html><body>v2</body></html>',
                                    },
                                },
                            },
                        },
                    },
                    removeElements: {
                        bundle: {
                            targets: {
                                'web:desktop': {
                                    files: {
                                        'chunk[0].js': '__DELETE__',
                                    },
                                },
                            },
                        },
                    },
                },
                { allowedPaths: ['bundle.*'] }
            );

            expect(updated.result.bundle.targets['web:desktop'].files).toEqual({
                'index.html': '<!doctype html><html><body>v2</body></html>',
                'styles/main.min.css': 'body{margin:0}',
            });
        });

        it('MergeUpstreamPayload preserves literal keys containing dots without splitting them into nested objects', () => {
            const parent: BundlePayload = {
                bundle: {
                    targets: {},
                },
            };
            const subAgent: BundlePayload = {
                bundle: {
                    targets: {
                        '16:9': {
                            files: {
                                'index.html': '<!doctype html><html></html>',
                                'app.bundle.js': 'export default 1;',
                            },
                        },
                    },
                },
            };

            const merged = pm.MergeUpstreamPayload<BundlePayload>(
                'BuilderSubAgent',
                parent,
                subAgent,
                ['bundle.targets.*']
            );

            expect(merged.result.bundle.targets['16:9'].files).toEqual({
                'index.html': '<!doctype html><html></html>',
                'app.bundle.js': 'export default 1;',
            });
            expect(merged.result.bundle.targets['16:9'].files['index']).toBeUndefined();
        });
    });

    describe('empty arrays in MergeUpstreamPayload (WS2-C)', () => {
        interface PipelinePayload {
            config: {
                tracks?: string[];
                captions?: string[];
                filters: string[];
            };
        }

        it('copies newly added empty arrays [] from sub-agent payload on allowed paths', () => {
            const parent: PipelinePayload = {
                config: {
                    filters: ['normalize'],
                },
            };
            const subAgent: PipelinePayload = {
                config: {
                    tracks: [],
                    captions: [],
                    filters: ['normalize'],
                },
            };

            const merged = pm.MergeUpstreamPayload<PipelinePayload>(
                'AudioSubAgent',
                parent,
                subAgent,
                ['config.*']
            );

            expect(merged.result.config.tracks).toEqual([]);
            expect(merged.result.config.captions).toEqual([]);
            expect(merged.applied.additions).toBe(2);
        });

        it('clears a non-empty array to [] when element deletes are allowed (config.* and config.filters.*)', () => {
            const parent: PipelinePayload = {
                config: {
                    filters: ['eq', 'limiter'],
                },
            };
            const subAgent: PipelinePayload = {
                config: {
                    filters: [],
                },
            };

            const wildcardMerged = pm.MergeUpstreamPayload<PipelinePayload>(
                'AudioSubAgent',
                parent,
                subAgent,
                ['config.*']
            );
            expect(wildcardMerged.result.config.filters).toEqual([]);
            expect(wildcardMerged.applied.deletions).toBe(2);
            expect(wildcardMerged.applied.updates).toBe(0);

            const fieldWildcardMerged = pm.MergeUpstreamPayload<PipelinePayload>(
                'AudioSubAgent',
                parent,
                subAgent,
                ['config.filters.*']
            );
            expect(fieldWildcardMerged.result.config.filters).toEqual([]);
            expect(fieldWildcardMerged.applied.deletions).toBe(2);
            expect(fieldWildcardMerged.applied.updates).toBe(0);
        });

        it('adds a brand-new [] under an exact allowed path when parent lacked the key', () => {
            const parent: PipelinePayload = { config: {} };
            const subAgent: PipelinePayload = { config: { tracks: [] } };

            const exactAdded = pm.MergeUpstreamPayload<PipelinePayload>(
                'AudioSubAgent',
                parent,
                subAgent,
                ['config.tracks']
            );
            expect(exactAdded.result.config.tracks).toEqual([]);
            expect(exactAdded.applied.additions).toBe(1);
        });
    });

    describe('Adversarial edge cases: prototype pollution, dotted keys, and container traversal', () => {
        it('rejects __proto__, constructor, and prototype in MergeUpstreamPayload', () => {
            const parent: Record<string, unknown> = { data: { safe: 1 } };
            const maliciousSubAgent = JSON.parse(
                '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"data":{"safe":2,"__proto__":{"polluted":true}}}'
            );

            const merged = pm.MergeUpstreamPayload(
                'AttackerSubAgent',
                parent,
                maliciousSubAgent,
                ['*']
            );

            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.prototype.hasOwnProperty('polluted')).toBe(false);
            expect((merged.result as { data: { safe: number } }).data.safe).toBe(2);
        });

        it('rejects __proto__, constructor, and prototype in ApplyAgentChangeRequest', () => {
            const original = { data: { safe: 1 } };
            const maliciousChangeRequest = JSON.parse(
                '{"updateElements":{"__proto__":{"polluted":true},"data":{"safe":3}},"newElements":{"constructor":{"prototype":{"polluted":true}}}}'
            );

            const result = pm.ApplyAgentChangeRequest(original, maliciousChangeRequest, {
                allowedPaths: ['*'],
            });

            expect(({} as Record<string, unknown>).polluted).toBeUndefined();
            expect(Object.prototype.hasOwnProperty('polluted')).toBe(false);
            expect(result.result.data.safe).toBe(3);
            expect(result.warnings.length).toBeGreaterThan(0);
        });

        it('merges dotted file names under wildcard paths (Output.Source.*)', () => {
            const parent = {
                Output: {
                    Source: {
                        '16:9': {
                            Files: {
                                'index.html': '<html>v1</html>',
                            },
                        },
                    },
                },
            };

            const subAgent = {
                Output: {
                    Source: {
                        '16:9': {
                            Files: {
                                'index.html': '<html>v2</html>',
                                'styles.v2.css': 'body { margin: 0; }',
                                'bundle[0].chunk.js': 'console.log(0);',
                            },
                        },
                        '9:16': {
                            Files: {
                                'index.html': '<html>vertical</html>',
                            },
                        },
                    },
                    Forbidden: 'should not be copied',
                },
            };

            const merged = pm.MergeUpstreamPayload(
                'MotionEngineer',
                parent,
                subAgent,
                ['Output.Source.*']
            );

            expect(merged.result.Output.Source['16:9'].Files).toEqual({
                'index.html': '<html>v2</html>',
                'styles.v2.css': 'body { margin: 0; }',
                'bundle[0].chunk.js': 'console.log(0);',
            });
            expect(merged.result.Output.Source['9:16'].Files).toEqual({
                'index.html': '<html>vertical</html>',
            });
            expect((merged.result.Output as Record<string, unknown>).Forbidden).toBeUndefined();
            expect(merged.blockedOperations.some(b => b.path.includes('Forbidden'))).toBe(true);
        });

        it('handles new objects containing empty arrays without pruning them', () => {
            const parent = {
                Status: 'Draft',
            };

            const subAgent = {
                Status: 'Storyboarded',
                Assets: {
                    Approved: [],
                    Required: [],
                    NeverInvent: [],
                },
                DataBindings: [],
            };

            const merged = pm.MergeUpstreamPayload(
                'Storyboard',
                parent,
                subAgent,
                ['*']
            );

            expect(merged.result.Status).toBe('Storyboarded');
            expect(merged.result.Assets).toEqual({
                Approved: [],
                Required: [],
                NeverInvent: [],
            });
            expect(merged.result.DataBindings).toEqual([]);
        });

        it('handles nested arrays of objects where an inner array is emptied', () => {
            const parent = {
                Beats: [
                    {
                        Id: 'b1',
                        Layers: [
                            { Name: 'L1', Filters: ['blur', 'fade'] },
                        ],
                    },
                ],
            };

            const subAgent = {
                Beats: [
                    {
                        Id: 'b1',
                        Layers: [
                            { Name: 'L1', Filters: [] },
                        ],
                    },
                ],
            };

            const merged = pm.MergeUpstreamPayload(
                'MotionEngineer',
                parent,
                subAgent,
                ['Beats.*']
            );

            expect(merged.result.Beats[0].Layers[0].Filters).toEqual([]);
            expect(merged.result.Beats[0].Layers[0].Name).toBe('L1');
        });

        it.each([
            ['items.*:add,update'],
            ['items:add,update'],
            ['items:update'],
            ['items.*:update'],
            ['items'],
        ])('blocks emptying a non-empty array when element delete is not permitted (%s)', (upstreamRule) => {
            const parent = { items: ['a', 'b'] };
            const subAgent = { items: [] };

            const merged = pm.MergeUpstreamPayload(
                'RestrictedSubAgent',
                parent,
                subAgent,
                [upstreamRule]
            );

            expect(merged.result.items).toEqual(['a', 'b']);
            expect(merged.applied.updates).toBe(0);
            expect(merged.applied.deletions).toBe(0);
            expect(merged.blockedOperations).toHaveLength(2);
            expect(merged.blockedOperations.every((op) => op.operation === 'delete')).toBe(true);
        });

        it('counts only deletions when emptying a non-empty array with full permissions (*)', () => {
            const merged = pm.MergeUpstreamPayload(
                'FullSubAgent',
                { items: ['a', 'b'] },
                { items: [] },
                ['*']
            );

            expect(merged.result.items).toEqual([]);
            expect(merged.applied.updates).toBe(0);
            expect(merged.applied.deletions).toBe(2);
            expect(merged.blockedOperations).toEqual([]);
        });

        it.each([
            ['analysis.*:add,update'],
            ['analysis:add,update'],
            ['analysis:update'],
            ['analysis.*:update'],
            ['analysis'],
        ])('blocks emptying a non-empty object when property delete is not permitted (%s)', (upstreamRule) => {
            const parent = { analysis: { x: 'keep-me', y: 'also-keep' } };
            const subAgent = { analysis: {} };

            const merged = pm.MergeUpstreamPayload(
                'RestrictedSubAgent',
                parent,
                subAgent,
                [upstreamRule]
            );

            expect(merged.result.analysis).toEqual({ x: 'keep-me', y: 'also-keep' });
            expect(merged.applied.updates).toBe(0);
            expect(merged.applied.deletions).toBe(0);
            expect(merged.blockedOperations).toHaveLength(2);
            expect(merged.blockedOperations.every((op) => op.operation === 'delete')).toBe(true);
        });

        it('counts only deletions when emptying a non-empty object with delete permission (analysis.*)', () => {
            const merged = pm.MergeUpstreamPayload(
                'FullSubAgent',
                { analysis: { x: 'drop-me' } },
                { analysis: {} },
                ['analysis.*']
            );

            expect(merged.result.analysis).toEqual({});
            expect(merged.applied.updates).toBe(0);
            expect(merged.applied.deletions).toBe(1);
            expect(merged.blockedOperations).toEqual([]);
        });

        it.each([
            ['null', null],
            ['scalar string', 'wiped'],
            ['scalar number', 0],
            ['empty array', []],
            ['non-empty array', ['replaced']],
        ])('blocks replacing a non-empty object with %s when child delete is not permitted (analysis.*:add,update)', (_label, replacement) => {
            const parent = { analysis: { x: 'keep-me', y: 'also-keep' } };
            const merged = pm.MergeUpstreamPayload(
                'RestrictedSubAgent',
                parent,
                { analysis: replacement } as Record<string, unknown>,
                ['analysis.*:add,update']
            );

            expect(merged.result.analysis).toEqual({ x: 'keep-me', y: 'also-keep' });
            expect(merged.applied.updates).toBe(0);
            expect(merged.applied.deletions).toBe(0);
            expect(merged.blockedOperations.filter((op) => op.operation === 'delete')).toHaveLength(2);
        });

        it.each([
            ['empty object', {}],
            ['non-empty object', { item: 'replaced' }],
            ['null', null],
            ['scalar string', 'wiped'],
        ])('blocks replacing a non-empty array with %s when element delete is not permitted (items.*:add,update)', (_label, replacement) => {
            const parent = { items: ['a', 'b'] };
            const merged = pm.MergeUpstreamPayload(
                'RestrictedSubAgent',
                parent,
                { items: replacement } as Record<string, unknown>,
                ['items.*:add,update']
            );

            expect(merged.result.items).toEqual(['a', 'b']);
            expect(merged.applied.updates).toBe(0);
            expect(merged.applied.deletions).toBe(0);
            expect(merged.blockedOperations.filter((op) => op.operation === 'delete')).toHaveLength(2);
        });

        it('permits replacing a non-empty object or array with null/primitive/switched container when deletes and writes are granted', () => {
            const objToNull = pm.MergeUpstreamPayload(
                'FullSubAgent',
                { analysis: { x: 'drop' } },
                { analysis: null } as Record<string, unknown>,
                ['analysis.*']
            );
            expect(objToNull.result.analysis).toBeNull();
            expect(objToNull.applied.deletions).toBe(1);
            expect(objToNull.blockedOperations).toEqual([]);

            const objToArr = pm.MergeUpstreamPayload(
                'FullSubAgent',
                { analysis: { x: 'drop' } },
                { analysis: ['first'] } as Record<string, unknown>,
                ['analysis.*']
            );
            expect(objToArr.result.analysis).toEqual(['first']);
            expect(objToArr.applied.deletions).toBe(1);
            expect(objToArr.applied.additions).toBe(1);
            expect(objToArr.blockedOperations).toEqual([]);

            const arrToObj = pm.MergeUpstreamPayload(
                'FullSubAgent',
                { items: ['a', 'b'] },
                { items: { label: 'converted' } } as Record<string, unknown>,
                ['items.*']
            );
            expect(arrToObj.result.items).toEqual({ label: 'converted' });
            expect(arrToObj.applied.deletions).toBe(2);
            expect(arrToObj.applied.additions).toBe(1);
            expect(arrToObj.blockedOperations).toEqual([]);
        });

        it('skips deletion checks for parent paths omitted from childStartPayload while still blocking deletes of received keys and preserving unseen siblings', () => {
            const parent = {
                customer: { name: 'Acme' },
                analysis: { seen: 'visible', hidden: 'parent-only' },
                __marker: 'm1',
            };
            const childStartPayload = {
                customer: { name: 'Acme' },
                analysis: { seen: 'visible' },
            };

            // 1. Child returns only what it received with no changes -> zero false delete violations on __marker or analysis.hidden
            const untouched = pm.MergeUpstreamPayload(
                'ScopedChild',
                parent,
                { customer: { name: 'Acme' }, analysis: { seen: 'visible' } },
                ['analysis.*:add,update'],
                false,
                childStartPayload
            );
            expect(untouched.blockedOperations).toEqual([]);
            expect(untouched.result).toEqual(parent);

            // 2. Child tries to wipe `analysis` with null under full grant -> deletes `seen`, preserves unseen `hidden`
            const partialReplace = pm.MergeUpstreamPayload(
                'ScopedChild',
                parent,
                { customer: { name: 'Acme' }, analysis: null } as Record<string, unknown>,
                ['analysis.*'],
                false,
                childStartPayload
            );
            expect(partialReplace.result.analysis).toEqual({ hidden: 'parent-only' });
            expect(partialReplace.blockedOperations.some((op) => op.path === 'analysis' && op.operation === 'update')).toBe(true);

            // 3. Allowed delete of only received key leaves `{}` in child -> deletes `seen`, preserves unseen `hidden`, zero false `update` violations (1384)
            const allowedEmptyAfterDelete = pm.MergeUpstreamPayload(
                'ScopedChild',
                parent,
                { customer: { name: 'Acme' }, analysis: {} },
                ['analysis.*'],
                false,
                childStartPayload
            );
            expect(allowedEmptyAfterDelete.result.analysis).toEqual({ hidden: 'parent-only' });
            expect(allowedEmptyAfterDelete.applied.deletions).toBe(1);
            expect(allowedEmptyAfterDelete.blockedOperations).toEqual([]);
        });

        it('suppresses duplicate container update violations when a blocked child delete sits under an array element path', () => {
            const parent = { items: [{ sub: { a: 'keep' } }] };
            const merged = pm.MergeUpstreamPayload(
                'RestrictedSubAgent',
                parent,
                { items: [{ sub: 'wiped' }] } as Record<string, unknown>,
                ['items.*:add,update']
            );

            expect(merged.result).toEqual(parent);
            expect(merged.blockedOperations).toHaveLength(1);
            expect(merged.blockedOperations[0].operation).toBe('delete');
            expect(merged.blockedOperations[0].path).toBe('items.[0].sub.a');

            // Root-level array should likewise suppress duplicate update blocks on [0].sub
            const rootParent = [{ sub: { a: 'keep' } }];
            const rootMerged = pm.MergeUpstreamPayload(
                'RestrictedSubAgent',
                rootParent as unknown as Record<string, unknown>,
                [{ sub: 'wiped' }] as unknown as Record<string, unknown>,
                ['*:add,update']
            );
            expect(rootMerged.result).toEqual(rootParent);
            expect(rootMerged.blockedOperations).toHaveLength(1);
            expect(rootMerged.blockedOperations[0].operation).toBe('delete');
            expect(rootMerged.blockedOperations[0].path).toBe('[0].sub.a');
        });

        it.each([
            ['null', { items: [{ a: 1 }, { b: 2 }] }, { items: [null, { b: 2 }] }],
            ['primitive string', { items: [{ a: 1 }, { b: 2 }] }, { items: ['replaced', { b: 2 }] }],
            ['empty array', { items: [{ a: 1 }, { b: 2 }] }, { items: [[], { b: 2 }] }],
            ['object replacing inner array', { items: [['a'], ['b']] }, { items: [{ k: 'v' }, ['b']] }],
        ])('preserves non-last array element slot when replacing element 0 with %s under full grant', (_label, parent, child) => {
            const merged = pm.MergeUpstreamPayload(
                'FullSubAgent',
                parent as Record<string, unknown>,
                child as Record<string, unknown>,
                ['items.*']
            );

            expect(merged.result).toEqual(child);
            expect(merged.blockedOperations).toEqual([]);
        });

        it('keeps later deferred replacement slot aligned when an earlier element is emptied and pruned', () => {
            const merged = pm.MergeUpstreamPayload(
                'FullSubAgent',
                { items: [{ a: 1 }, { b: 2 }] },
                { items: [{}, null] } as Record<string, unknown>,
                ['items.*']
            );

            expect(merged.result.items).toEqual([null]);
            expect(merged.blockedOperations).toEqual([]);
        });

        it('ApplyAgentChangeRequest updates, adds, and removes dotted keys in nested objects under deep allowedPaths', () => {
            const original = {
                Output: {
                    Source: {
                        '16:9': {
                            Files: {
                                'index.html': '<html>v1</html>',
                                'old.css': 'body{}',
                            },
                        },
                    },
                },
            };

            const changeReq = {
                updateElements: {
                    Output: {
                        Source: {
                            '16:9': {
                                Files: {
                                    'index.html': '<html>v2</html>',
                                    'styles.v2.css': 'h1{}',
                                },
                            },
                        },
                    },
                },
                removeElements: {
                    Output: {
                        Source: {
                            '16:9': {
                                Files: {
                                    'old.css': '__DELETE__',
                                },
                            },
                        },
                    },
                },
            };

            const res = pm.ApplyAgentChangeRequest(original, changeReq, {
                allowedPaths: ['Output.Source.*'],
            });

            expect(res.result.Output.Source['16:9'].Files).toEqual({
                'index.html': '<html>v2</html>',
                'styles.v2.css': 'h1{}',
            });
            expect(res.result.Output.Source['16:9'].Files['old.css']).toBeUndefined();
            expect(res.result.Output.Source['16:9'].Files['index']).toBeUndefined();
            expect(res.applied.updates).toBe(1);
            expect(res.applied.additions).toBe(1);
            expect(res.applied.deletions).toBe(1);
        });

        it('blocks modifications outside allowedPaths when dotted keys are present', () => {
            const original = {
                Output: {
                    Source: {
                        '16:9': {
                            Files: {
                                'index.html': '<html>v1</html>',
                            },
                        },
                    },
                    Forbidden: 'original',
                },
            };

            const subAgent = {
                Output: {
                    Source: {
                        '16:9': {
                            Files: {
                                'index.html': '<html>v2</html>',
                            },
                        },
                    },
                    Forbidden: 'hacked',
                },
            };

            const merged = pm.MergeUpstreamPayload(
                'SubAgent',
                original,
                subAgent,
                ['Output.Source.*']
            );

            expect(merged.result.Output.Source['16:9'].Files['index.html']).toBe('<html>v2</html>');
            expect(merged.result.Output.Forbidden).toBe('original');
            expect(merged.blockedOperations.length).toBeGreaterThan(0);
        });
    });
});
