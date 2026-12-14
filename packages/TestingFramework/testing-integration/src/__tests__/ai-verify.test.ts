/**
 * ai-verify.test.ts — WI4 regression guard for issue #3251's secondary item.
 *
 * fetchById's bounded poll used to fail with "... not found after bounded poll (fire-and-forget
 * write never landed)" — asserting data loss as fact. In the release build the writes DID land
 * (42 + 186 rows); the poll window just closed first on a loaded box. These tests pin the corrected
 * contract: the failure states the actual bound it waited and names the MJ_IT_FETCH_POLL_MS knob,
 * and that knob actually resizes the poll budget.
 *
 * The tests set a SHORT MJ_IT_FETCH_POLL_MS so the real-timer poll finishes fast — which is itself
 * the proof the knob is honored (the pre-fix code ignored it and always polled ~12s over 24 tries).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';

// RunView is used as `new RunView().RunView(...)`; a class mock whose RunView always returns an
// empty successful result forces fetchById to exhaust its poll and throw.
const runViewMock = vi.hoisted(() => vi.fn(async () => ({ Success: true, Results: [], ErrorMessage: '' })));
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...actual, RunView: class { RunView = runViewMock; } };
});

import { VerifyPromptRun } from '../ai-verify';

const user = { ID: 'user-1' } as Partial<UserInfo> as UserInfo;

describe('ai-verify fetchById bounded poll (WI4, #3251)', () => {
    beforeEach(() => {
        runViewMock.mockClear();
    });
    afterEach(() => {
        delete process.env.MJ_IT_FETCH_POLL_MS;
    });

    it('failure states the actual bound waited and names MJ_IT_FETCH_POLL_MS (not "write never landed")', async () => {
        process.env.MJ_IT_FETCH_POLL_MS = '500';
        const err: Error = await VerifyPromptRun('missing-id', user).catch((e: Error) => e);
        expect(err.message).toMatch(/within 500ms/);
        expect(err.message).toMatch(/MJ_IT_FETCH_POLL_MS/);
        expect(err.message).not.toMatch(/write never landed/);
    });

    it('MJ_IT_FETCH_POLL_MS resizes the poll budget (fewer RunView attempts)', async () => {
        process.env.MJ_IT_FETCH_POLL_MS = '1000';
        await VerifyPromptRun('missing-id', user).catch(() => undefined);
        // 1000ms budget / 500ms interval = 2 attempts (vs. the 24 of the 12000ms default the
        // pre-fix code always ran, which ignored this env var entirely).
        expect(runViewMock).toHaveBeenCalledTimes(2);
    });

    it('states the ACTUAL polled bound, not the nominal budget, for a non-multiple-of-500ms budget', async () => {
        // 700ms nominal → round(700/500)=1 attempt → the poll actually waits 500ms. The message
        // must report what it waited (500ms), not the nominal 700ms it was configured with.
        process.env.MJ_IT_FETCH_POLL_MS = '700';
        const err: Error = await VerifyPromptRun('missing-id', user).catch((e: Error) => e);
        expect(err.message).toMatch(/within 500ms/);
        expect(err.message).not.toMatch(/within 700ms/);
    });
});

describe('VerifyPromptRun native tool-call empty-text acceptance (L1)', () => {
    beforeEach(() => {
        runViewMock.mockReset();
    });

    const mockPromptRunRow = (overrides: Record<string, unknown>) => {
        runViewMock.mockResolvedValue({
            Success: true,
            ErrorMessage: '',
            Results: [
                {
                    ID: 'pr-1',
                    Status: 'Completed',
                    CompletedAt: new Date().toISOString(),
                    Success: true,
                    Result: '',
                    ExecutionTimeMS: 120,
                    ToolCallingMode: null,
                    ErrorMessage: null,
                    ...overrides,
                },
            ],
        });
    };

    it.each(['NativeImplicit', 'Native', 'NativeRecovered'])(
        'passes when Result is empty on a clean %s tool-call turn (no ErrorMessage)',
        async (mode) => {
            mockPromptRunRow({ Result: '', ToolCallingMode: mode, ErrorMessage: null });
            const row = await VerifyPromptRun('pr-native', user);
            expect(row.ToolCallingMode).toBe(mode);
        }
    );

    it('passes when Result is null on a clean NativeImplicit tool-call turn', async () => {
        mockPromptRunRow({ Result: null, ToolCallingMode: 'NativeImplicit', ErrorMessage: '' });
        const row = await VerifyPromptRun('pr-native-null', user);
        expect(row.ToolCallingMode).toBe('NativeImplicit');
    });

    it.each([null, 'Envelope', 'NativeFallback'])(
        'still fails when Result is empty in non-native mode (%s)',
        async (mode) => {
            mockPromptRunRow({ Result: '', ToolCallingMode: mode, ErrorMessage: null });
            await expect(VerifyPromptRun('pr-empty-non-native', user)).rejects.toThrow(
                /succeeded but Result is empty/
            );
        }
    );

    it('still fails when Result is empty in NativeImplicit mode AND ErrorMessage was recorded (broken empty non-tool-call turn)', async () => {
        mockPromptRunRow({
            Result: '',
            ToolCallingMode: 'NativeImplicit',
            ErrorMessage: 'Failed to parse result into expected format; raw output saved instead',
        });
        await expect(VerifyPromptRun('pr-broken-empty', user)).rejects.toThrow(
            /succeeded but Result is empty/
        );
    });

    it('still fails when ExecutionTimeMS is not recorded even on a NativeImplicit tool-call turn', async () => {
        mockPromptRunRow({ Result: '', ToolCallingMode: 'NativeImplicit', ErrorMessage: null, ExecutionTimeMS: 0 });
        await expect(VerifyPromptRun('pr-no-timing', user)).rejects.toThrow(
            /ExecutionTimeMS not recorded/
        );
    });
});
