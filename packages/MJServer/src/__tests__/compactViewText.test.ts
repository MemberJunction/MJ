import { describe, expect, it, vi } from 'vitest';
import { LocalCacheManager } from '@memberjunction/core';
import { ViewResponseSignature } from '../generic/viewResponseSignature.js';
import { CompactViewText } from '../generic/compactViewText.js';
import { ColumnarMemo } from '../generic/columnarMemo.js';

function fixture(kib: number, value = 'é“🧪”', projected = false) {
    const rotated = vi.fn();
    const memo = new ColumnarMemo(kib * 1024, rotated);
    function view(tag: string, mapped: boolean) {
        const date = new Date('2025-12-01');
        const ID = tag + value + 'x'.repeat(2320);
        const rows = [{ ID, Date: date }];
        LocalCacheManager.FreezeSharedCachePayload({ results: rows });
        const Columns = ['ID', 'Date'];
        const tuple = JSON.stringify([[ID, date]]);
        const text = JSON.stringify({ tag, Columns, RowsJSON: tuple });
        const encode = vi.fn(() => ({ Columns, RowsJSON: JSON.stringify([[ID, date]]) }));
        const read = () => memo.GetOrEncode(rows, encode, mapped);
        const serialize = vi.fn(() => text);
        const reply = (signature = tag) => memo.TryStringifyView((json, columns, converted) =>
            CompactViewText.Matches(json, tuple) && converted === mapped && columns.join() === Columns.join()
                ? { Text: signature, IsBatch: !mapped } : undefined, serialize);
        if (projected && !mapped) memo.NoteRepeatedProjection(rows);
        for (let i = 0; i < 3; i++) read();
        // Apollo falls back to its normal serializer if we decline the view.
        expect(reply() ?? text).toBe(text);
        return { read, reply, serialize, text, tuple, date, rows };
    }
    const first = view('A', true);
    const other = view('B', false);
    return { memo, first, other, rotated };
}

describe('Two large views compete for one memo allowance', () => {
    it.each([true, false])('packs only the new reply when a single view and one-item batch share rows (batch first %s)', batchFirst => {
        // 8,000 ASCII characters fit as a tuple and one reply in both
        // allowances. Only the larger allowance can fit a second compact
        // reply as well, without changing the shared row representation.
        const rows = [{ ID: 'é🧪' + 'x'.repeat(8000) }];
        LocalCacheManager.FreezeSharedCachePayload({ results: rows });
        const expected = JSON.stringify([[rows[0].ID]]);
        for (const kib of [37, 43]) {
            const rotate = vi.fn();
            const memo = new ColumnarMemo(kib * 1024, rotate);
            const read = () => memo.GetOrEncode(rows, () => ({ Columns: ['ID'], RowsJSON: expected }), true);
            read();
            read();
            const serialize = vi.fn((body: string) => body);
            const reply = (batch: boolean) => {
                const view = { ...read(), Success: true };
                const payload = { data: batch ? { RunViews: [view] } : { RunDynamicView: view } };
                const body = JSON.stringify(payload) + '\n';
                const result = memo.TryStringifyView((json, columns, mapped) => {
                    expect(json).toBe(expected);
                    return ViewResponseSignature(payload, json, columns, mapped);
                }, () => serialize(body));
                expect(result).toBe(body);
                return memo.ReplyIdentity(body);
            };
            const first = reply(batchFirst);
            expect(first).toBeDefined();
            const next = reply(!batchFirst);
            if (kib === 43) expect(next).toBeDefined();
            else expect(next).toBeUndefined();
            expect(next).not.toBe(first);
            expect(reply(batchFirst)).toBe(first);
            expect(reply(!batchFirst)).toBe(next);
            expect(serialize).toHaveBeenCalledTimes(kib === 43 ? 2 : 3);
            expect(rotate).not.toHaveBeenCalled();
        }
    });

    it('declines replacements, UTF-8 expansion and accounting below the exact allocation', () => {
        const ascii = 'A'.repeat(2048);
        const needed = 2 * (512 + ascii.length) - 2 * ascii.length;
        expect(CompactViewText.TryFit(ascii, ascii, needed - 1)).toBeUndefined();
        const compact = CompactViewText.TryFit(ascii, ascii, needed);
        expect(compact && CompactViewText.Value(compact.Rows)).toBe(ascii);
        expect(compact?.Text.Read()).toBe(ascii);
        expect(CompactViewText.TryFit(ascii + '\ud800', ascii, 4096)).toBeUndefined();
        expect(CompactViewText.TryFit(ascii, ascii + '\udc00', 4096)).toBeUndefined();
        expect(CompactViewText.TryFit('界'.repeat(2048), ascii, 8192)).toBeUndefined();
        expect(CompactViewText.TryFit(ascii, '界'.repeat(2048), 8192)).toBeUndefined();
        if (!compact) throw new Error('Expected an exact fit');
        const second = CompactViewText.TryFit(compact.Rows, ascii, 512 + ascii.length);
        expect(second?.Saved).toBe(0);
        expect(second?.Rows).toBe(compact.Rows);
    });

    it('does not decode a previous large tuple or reply for an unrelated response', () => {
        const { memo } = fixture(18);
        const spy = vi.spyOn(CompactViewText.prototype, 'Read');
        try {
            const result = { data: { Query: 'x'.repeat(1200) } };
            const serialize = vi.fn(() => JSON.stringify(result));
            expect(memo.TryStringifyView((rows, columns, mapped) =>
                ViewResponseSignature(result, rows, columns, mapped), serialize)).toBeUndefined();
            expect(memo.ReplyIdentity(JSON.stringify(result))).toBeUndefined();
            expect(spy).not.toHaveBeenCalled();
            expect(serialize).not.toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
    });

    it('keeps the incumbent and fits a UTF-8 challenger, preserving exact bodies and dates', () => {
        const { first, other, memo, rotated } = fixture(18);
        for (const view of [other, first, other]) {
            const body = view.read();
            expect(body.RowsJSON).toBe(view.tuple);
            body.Columns.reverse();
            expect(view.reply()).toBe(view.text);
            expect(view.serialize).toHaveBeenCalledTimes(1);
            const identity = memo.ReplyIdentity(view.text);
            expect(identity).toBeDefined();
            expect(memo.ReplyIdentity(view.text)).toBe(identity);
            expect(memo.ReplyIdentity(view.text + '\n')).toBeUndefined();
            expect(view.reply('changed')).toBeUndefined();
        }
        expect(rotated).not.toHaveBeenCalled();
        other.date.setTime(0);
        expect(other.read().RowsJSON).not.toBe(other.tuple);
        expect(other.rows[0].Date.getTime()).toBe(0);
        first.read();
        expect(first.reply()).toBe(first.text);
    });

    it('reclaims compact replies only once and keeps their row bytes readable', () => {
        const { memo, other, first, rotated } = fixture(18);
        expect(memo.ReplyIdentity(other.text)).toBeDefined();
        expect(memo.Reserve(4096)).toBe(true);
        expect(rotated).not.toHaveBeenCalled();
        for (const view of [other, first]) {
            expect(view.read().RowsJSON).toBe(view.tuple);
            expect(memo.ReplyIdentity(view.text)).toBeUndefined();
        }
        expect(memo.Reserve(7 * 1024)).toBe(true);
        expect(rotated).toHaveBeenCalledOnce();
    });

    it('keeps the previous entry when a lossless compact copy still cannot fit', () => {
        const { memo, other, first, rotated } = fixture(16);
        expect(memo.ReplyIdentity(other.text)).toBeUndefined();
        first.read();
        expect(first.reply()).toBe(first.text);
        expect(first.serialize).toHaveBeenCalledOnce();
        expect(rotated).not.toHaveBeenCalled();
    });

    it('does not refund a tuple that already has a deferred checked-projection credit', () => {
        const { memo, other, first } = fixture(18, 'é', true);
        expect(memo.ReplyIdentity(other.text)).toBeUndefined();
        first.read();
        expect(first.reply()).toBe(first.text);
        expect(first.serialize).toHaveBeenCalledOnce();
    });
});
