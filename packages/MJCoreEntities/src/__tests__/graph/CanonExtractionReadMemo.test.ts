import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
    GetActiveCanonExtractionReadMemo,
    GetExtractionMemoProviderPrefix,
    RegisterCanonExtractionReadMemoContextStore,
    RunWithCanonExtractionReadMemo,
    type CanonExtractionReadMemo,
} from '../../graph/canonProposalInternalScopes';

const GLOBAL_STORE_KEY = '__MJ_CANON_EXTRACTION_READ_MEMO_CONTEXT_STORE__';

describe('CanonExtractionReadMemo (Findings 1242, 1243 & 1256)', () => {
    const savedStore = GetGlobalObjectStore()?.[GLOBAL_STORE_KEY];

    afterEach(() => {
        const gs = GetGlobalObjectStore();
        if (gs) {
            if (savedStore === undefined) {
                delete gs[GLOBAL_STORE_KEY];
            } else {
                gs[GLOBAL_STORE_KEY] = savedStore;
            }
        }
    });

    it('is a safe browser-compatible no-op when no AsyncLocalStorage store is registered', async () => {
        const gs = GetGlobalObjectStore();
        if (gs) {
            delete gs[GLOBAL_STORE_KEY];
        }
        expect(GetActiveCanonExtractionReadMemo()).toBeNull();
        const result = await RunWithCanonExtractionReadMemo(async () => {
            expect(GetActiveCanonExtractionReadMemo()).toBeNull();
            return 'ok-without-store';
        });
        expect(result).toBe('ok-without-store');
    });

    it('isolates memo state across concurrent and sequential runs without leaking outside', async () => {
        RegisterCanonExtractionReadMemoContextStore(new AsyncLocalStorage<CanonExtractionReadMemo>());
        expect(GetActiveCanonExtractionReadMemo()).toBeNull();

        const [valA, valB] = await Promise.all([
            RunWithCanonExtractionReadMemo(async () => {
                const memo = GetActiveCanonExtractionReadMemo();
                expect(memo).not.toBeNull();
                memo!.ReadabilityByKey.set('p1:user-a:chunk-1', true);
                await new Promise((r) => setTimeout(r, 15));
                expect(memo!.ReadabilityByKey.has('p1:user-b:chunk-1')).toBe(false);
                return memo!.ReadabilityByKey.get('p1:user-a:chunk-1');
            }),
            RunWithCanonExtractionReadMemo(async () => {
                const memo = GetActiveCanonExtractionReadMemo();
                expect(memo).not.toBeNull();
                memo!.ReadabilityByKey.set('p1:user-b:chunk-1', false);
                await new Promise((r) => setTimeout(r, 5));
                expect(memo!.ReadabilityByKey.has('p1:user-a:chunk-1')).toBe(false);
                return memo!.ReadabilityByKey.get('p1:user-b:chunk-1');
            }),
        ]);
        expect(valA).toBe(true);
        expect(valB).toBe(false);
        expect(GetActiveCanonExtractionReadMemo()).toBeNull();

        // A subsequent run starts with a completely empty memo.
        await RunWithCanonExtractionReadMemo(async () => {
            const memo = GetActiveCanonExtractionReadMemo();
            expect(memo!.ReadabilityByKey.size).toBe(0);
            expect(memo!.ContentSourceFactsByKey.size).toBe(0);
        });
    });

    it('produces distinct stable prefixes per provider and isolates per-user readability entries', async () => {
        RegisterCanonExtractionReadMemoContextStore(new AsyncLocalStorage<CanonExtractionReadMemo>());
        const provider1 = { id: 'db-1' };
        const provider2 = { id: 'db-2' };
        const p1 = GetExtractionMemoProviderPrefix(provider1);
        const p2 = GetExtractionMemoProviderPrefix(provider2);
        expect(p1).toBe(GetExtractionMemoProviderPrefix(provider1));
        expect(p1).not.toBe(p2);

        await RunWithCanonExtractionReadMemo(async () => {
            const memo = GetActiveCanonExtractionReadMemo()!;
            memo.ReadabilityByKey.set(`${p1}u1:chunk:c1`, true);
            memo.ReadabilityByKey.set(`${p1}u2:chunk:c1`, false);
            memo.ReadabilityByKey.set(`${p2}u1:chunk:c1`, false);
            expect(memo.ReadabilityByKey.get(`${p1}u1:chunk:c1`)).toBe(true);
            expect(memo.ReadabilityByKey.get(`${p1}u2:chunk:c1`)).toBe(false);
            expect(memo.ReadabilityByKey.get(`${p2}u1:chunk:c1`)).toBe(false);
        });
    });
});
