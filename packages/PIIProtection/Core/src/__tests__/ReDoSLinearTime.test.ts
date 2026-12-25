import { describe, it, expect } from 'vitest';
import { PIIProtectionEngine, ResolveSpanConflicts, type PIISpan } from '../index.js';

const BUDGET_MS = 25; // Maximum acceptable minimum latency on 100 KB hostile input
const WARMUP_RUNS = 2; // Warmups per input shape to stabilize JIT and inline caches before timing
const TIMING_RUNS = 7; // Independent samples per round; taking the running minimum filters OS/CI CPU contention spikes
const MAX_ADAPTIVE_ROUNDS = 10; // Bounded retry rounds carrying running minimums forward when transient CPU contention inflates a round
const RETRY_YIELD_MS = 5; // Brief timer yield between adaptive retry rounds so the OS scheduler can grant a fresh CPU slice
const MIN_RATIO_DENOMINATOR_MS = 0.5; // Floor on 100 KB denominator to prevent sub-millisecond timer-quantization division noise
const MAX_LINEAR_SCALING_RATIO = 3.5; // O(n) doubling yields ~2x; < 3.5x cleanly distinguishes linear from O(n^2) (>= 4x)

function yieldToScheduler(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, RETRY_YIELD_MS));
}

function timeSingleCall<T>(runFn: () => T): { ElapsedMs: number; Result: T } {
    const start = performance.now();
    const result = runFn();
    return { ElapsedMs: performance.now() - start, Result: result };
}

async function measureMinMs<T>(
    warmupFn: () => T,
    runFn: () => T,
    budgetMs: number = BUDGET_MS,
    runsPerRound: number = TIMING_RUNS,
    maxRounds: number = MAX_ADAPTIVE_ROUNDS
): Promise<{ MinMs: number; Result: T }> {
    for (let i = 0; i < WARMUP_RUNS; i++) {
        warmupFn();
    }
    let minMs = Number.POSITIVE_INFINITY;
    let lastResult!: T;
    for (let round = 0; round < maxRounds; round++) {
        for (let i = 0; i < runsPerRound; i++) {
            const sample = timeSingleCall(runFn);
            lastResult = sample.Result;
            if (sample.ElapsedMs < minMs) {
                minMs = sample.ElapsedMs;
            }
        }
        if (minMs < budgetMs) {
            break;
        }
        if (round + 1 < maxRounds) {
            await yieldToScheduler();
        }
    }
    return { MinMs: minMs, Result: lastResult };
}

function runInterleavedRound<T>(
    smallFn: () => T,
    largeFn: () => T,
    runsPerRound: number,
    roundIndex: number,
    smallMinMs: number,
    largeMinMs: number
): { SmallMinMs: number; LargeMinMs: number } {
    let bestSmall = smallMinMs;
    let bestLarge = largeMinMs;
    for (let i = 0; i < runsPerRound; i++) {
        if (((i + roundIndex) & 1) === 0) {
            bestSmall = Math.min(bestSmall, timeSingleCall(smallFn).ElapsedMs);
            bestLarge = Math.min(bestLarge, timeSingleCall(largeFn).ElapsedMs);
        } else {
            bestLarge = Math.min(bestLarge, timeSingleCall(largeFn).ElapsedMs);
            bestSmall = Math.min(bestSmall, timeSingleCall(smallFn).ElapsedMs);
        }
    }
    return { SmallMinMs: bestSmall, LargeMinMs: bestLarge };
}

async function measureInterleavedPairMinMs<T>(
    smallFn: () => T,
    largeFn: () => T,
    budgetMs: number = BUDGET_MS,
    maxRatio: number = MAX_LINEAR_SCALING_RATIO,
    runsPerRound: number = TIMING_RUNS,
    maxRounds: number = MAX_ADAPTIVE_ROUNDS
): Promise<{ SmallMinMs: number; LargeMinMs: number }> {
    for (let i = 0; i < WARMUP_RUNS; i++) {
        smallFn();
        largeFn();
    }
    let smallMinMs = Number.POSITIVE_INFINITY;
    let largeMinMs = Number.POSITIVE_INFINITY;
    for (let round = 0; round < maxRounds; round++) {
        const updated = runInterleavedRound(smallFn, largeFn, runsPerRound, round, smallMinMs, largeMinMs);
        smallMinMs = updated.SmallMinMs;
        largeMinMs = updated.LargeMinMs;
        const ratio = largeMinMs / Math.max(smallMinMs, MIN_RATIO_DENOMINATOR_MS);
        if (smallMinMs < budgetMs && ratio < maxRatio) {
            break;
        }
        if (round + 1 < maxRounds) {
            await yieldToScheduler();
        }
    }
    return { SmallMinMs: smallMinMs, LargeMinMs: largeMinMs };
}

describe('ReDoS Linear-Time Budget Guard (< 25 ms on 100 KB adversarial inputs)', () => {
    const engine = new PIIProtectionEngine();

    // Warm up JIT once before timing assertions
    engine.DetectSync('Warmup 123-45-6789 jane@example.org 4111-1111-1111-1111 8.8.8.8 703-555-0199');

    const adversarialCases: Array<{ Name: string; Input: string }> = [
        { Name: '100 KB digits flood', Input: '1'.repeat(100_000) },
        { Name: '100 KB @-sign email flood', Input: 'a@'.repeat(50_000) },
        { Name: '140 KB repeated SSN prefix flood', Input: '123-45-'.repeat(20_000) },
        { Name: '100 KB unclosed PEM BEGIN flood', Input: '-----BEGIN RSA PRIVATE KEY-----\n'.repeat(3_200) },
        { Name: '100 KB JWT-like eyJ flood', Input: 'eyJaaaaaaaaaaa.'.repeat(6_700) },
        { Name: '100 KB credit-card separator flood', Input: '4111-'.repeat(20_000) },
        { Name: '100 KB single-digit Visa prefix flood', Input: '4 '.repeat(50_000) },
        { Name: '100 KB IBAN prefix flood', Input: 'DE89 '.repeat(20_000) },
        { Name: '100 KB colon IPv6 flood', Input: 'a:'.repeat(50_000) },
        { Name: '100 KB email trailing-hyphen flood (F-2, F-3)', Input: 'a@b.co-'.repeat(14_000) },
        { Name: '100 KB email trailing-numeric-label flood (F-2)', Input: 'a@b.c.1.2.3.'.repeat(8_000) },
        { Name: '98 KB match-dense 14,000 short emails (F-15)', Input: 'a@b.co '.repeat(14_000) },
        { Name: '100 KB match-dense public IPs (F-15)', Input: '8.8.8.8 '.repeat(12_500) },
        { Name: '100 KB match-dense NANP phones (F-15)', Input: '703-555-0199 '.repeat(7_700) },
        { Name: '100 KB match-dense glued-ext +1( phones (Cycle 4 F-1)', Input: '+1(703)555-0199x12 '.repeat(5_200) },
        { Name: '100 KB match-dense bare 9-digit EIN/SSN runs (Cycle 4 F-3)', Input: '123456789 '.repeat(10_000) },
        { Name: '80 KB match-dense Unicode/IDN emails (F-4)', Input: 'é@ü.рф '.repeat(10_000) },
        { Name: '96 KB ZWSP-suffixed email flood (F-5)', Input: 'a@b.co\u200b1 '.repeat(10_000) },
        { Name: '100 KB ZWSP-separated Visa digit flood (F-4)', Input: '4\u200b'.repeat(50_000) },
        { Name: '96 KB CJK-suffixed email flood (F-2)', Input: 'a@b.co電話03- '.repeat(8_000) },
        { Name: '100 KB backslash run flood (Repair F-1)', Input: '\\'.repeat(100_000) },
        { Name: '96 KB JSON-escaped card prefix flood (Repair F-1)', Input: '\\n4111-'.repeat(16_000) },
        { Name: '96 KB JSON-escaped email flood (Repair F-1)', Input: '\\na@b.co'.repeat(12_000) },
        { Name: '96 KB JSON-escaped \\u0020 bare 9-digit flood (Repair F-1)', Input: '\\u0020123456789 '.repeat(6_000) },
    ];

    for (const testCase of adversarialCases) {
        it(`processes ${testCase.Name} in strictly linear time (min < 25 ms)`, async () => {
            const { MinMs, Result } = await measureMinMs(
                () => engine.DetectSync(testCase.Input),
                () => engine.DetectSync(testCase.Input)
            );

            expect(Result).toBeDefined();
            expect(MinMs).toBeLessThan(BUDGET_MS);
        });
    }

    it('exhibits linear O(n) scaling ratio from 100 KB to 200 KB across hostile flood shapes (F-3)', async () => {
        const scalingCases: Array<{ Name: string; Small: string; Large: string }> = [
            {
                Name: 'email trailing-hyphen flood',
                Small: 'a@b.co-'.repeat(14_000),
                Large: 'a@b.co-'.repeat(28_000),
            },
            {
                Name: 'match-dense short emails',
                Small: 'a@b.co '.repeat(14_000),
                Large: 'a@b.co '.repeat(28_000),
            },
            {
                Name: 'match-dense public IPs',
                Small: '8.8.8.8 '.repeat(12_500),
                Large: '8.8.8.8 '.repeat(25_000),
            },
            {
                Name: 'credit-card separator flood',
                Small: '4111-'.repeat(20_000),
                Large: '4111-'.repeat(40_000),
            },
            {
                Name: 'ZWSP-suffixed email flood',
                Small: 'a@b.co\u200b1 '.repeat(10_000),
                Large: 'a@b.co\u200b1 '.repeat(20_000),
            },
            {
                Name: 'bare 9-digit EIN/SSN flood',
                Small: '123456789 '.repeat(10_000),
                Large: '123456789 '.repeat(20_000),
            },
        ];

        for (const sc of scalingCases) {
            const { SmallMinMs, LargeMinMs } = await measureInterleavedPairMinMs(
                () => engine.DetectSync(sc.Small),
                () => engine.DetectSync(sc.Large)
            );
            const ratio = LargeMinMs / Math.max(SmallMinMs, MIN_RATIO_DENOMINATOR_MS);
            expect(SmallMinMs, `100 KB ${sc.Name} exceeded budget`).toBeLessThan(BUDGET_MS);
            expect(
                ratio,
                `200 KB / 100 KB scaling ratio for ${sc.Name} (${LargeMinMs.toFixed(2)}ms / ${SmallMinMs.toFixed(2)}ms)`
            ).toBeLessThan(MAX_LINEAR_SCALING_RATIO);
        }
    });

    it('resolves 14,000 alternating-priority overlapping spans in O(k log k) (< 25 ms) (F-15)', async () => {
        const spans: PIISpan[] = [];
        for (let i = 0; i < 14_000; i++) {
            const start = i * 7;
            spans.push({
                Start: start,
                End: start + (i % 2 === 0 ? 6 : 5),
                EntityType: 'EMAIL_ADDRESS',
                Score: 0.90,
                Priority: i % 2 === 0 ? 80 : 79,
            });
        }
        // Add an extra overlapping lower-priority span to bypass the zero-overlap fast path
        spans.push({
            Start: 2,
            End: 10,
            EntityType: 'PERSON',
            Score: 0.85,
            Priority: 60,
        });

        const { MinMs, Result: resolved } = await measureMinMs(
            () => ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 }),
            () => ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 })
        );

        // 14,000 EMAIL_ADDRESS spans + 1 uncovered PERSON gap fragment at [6, 7) (F-4 zero-exposure invariant)
        expect(resolved).toHaveLength(14_001);
        expect(resolved[1]).toMatchObject({ Start: 6, End: 7, EntityType: 'PERSON' });
        expect(MinMs).toBeLessThan(BUDGET_MS);
    });

    it('resolves 4,000 nested huge spans over 4,000 small spans in strictly O(k log k) (< 25 ms) (F-4)', async () => {
        const spans: PIISpan[] = [];
        for (let i = 0; i < 4_000; i++) {
            spans.push({
                Start: i * 10,
                End: i * 10 + 5,
                EntityType: 'EMAIL_ADDRESS',
                Score: 0.90,
                Priority: 80,
            });
        }
        for (let i = 0; i < 4_000; i++) {
            spans.push({
                Start: 0,
                End: 40_000,
                EntityType: 'PERSON',
                Score: 0.85,
                Priority: 60,
            });
        }

        const { MinMs, Result: resolved } = await measureMinMs(
            () => ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 }),
            () => ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 })
        );

        expect(resolved).toHaveLength(8_000);
        expect(MinMs).toBeLessThan(BUDGET_MS);
    });
});
