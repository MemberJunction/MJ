import { describe, it, expect } from 'vitest';
import { PIIProtectionEngine, ResolveSpanConflicts, type PIISpan } from '../index.js';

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
        { Name: '100 KB email trailing-hyphen flood (F-2)', Input: 'a@b.co-'.repeat(14_000) },
        { Name: '100 KB email trailing-numeric-label flood (F-2)', Input: 'a@b.c.1.2.3.'.repeat(8_000) },
        { Name: '98 KB match-dense 14,000 short emails (F-15)', Input: 'a@b.co '.repeat(14_000) },
        { Name: '100 KB match-dense public IPs (F-15)', Input: '8.8.8.8 '.repeat(12_500) },
        { Name: '100 KB match-dense NANP phones (F-15)', Input: '703-555-0199 '.repeat(7_700) },
        { Name: '80 KB match-dense Unicode/IDN emails (F-4)', Input: 'é@ü.рф '.repeat(10_000) },
        { Name: '96 KB ZWSP-suffixed email flood (F-5)', Input: 'a@b.co\u200b1 '.repeat(10_000) },
    ];

    for (const testCase of adversarialCases) {
        it(`processes ${testCase.Name} in strictly linear time (< 25 ms)`, () => {
            const start = performance.now();
            const result = engine.DetectSync(testCase.Input);
            const elapsedMs = performance.now() - start;

            expect(result).toBeDefined();
            expect(elapsedMs).toBeLessThan(25);
        });
    }

    it('resolves 14,000 alternating-priority overlapping spans in O(k log k) (< 25 ms) (F-15)', () => {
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

        const start = performance.now();
        const resolved = ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 });
        const elapsedMs = performance.now() - start;

        // 14,000 EMAIL_ADDRESS spans + 1 uncovered PERSON gap fragment at [6, 7) (F-4 zero-exposure invariant)
        expect(resolved).toHaveLength(14_001);
        expect(resolved[1]).toMatchObject({ Start: 6, End: 7, EntityType: 'PERSON' });
        expect(elapsedMs).toBeLessThan(25);
    });

    it('resolves 4,000 nested huge spans over 4,000 small spans in strictly O(k log k) (< 25 ms) (F-4)', () => {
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

        const start = performance.now();
        const resolved = ResolveSpanConflicts(spans, { ScoreThreshold: 0.70 });
        const elapsedMs = performance.now() - start;

        expect(resolved).toHaveLength(8_000);
        expect(elapsedMs).toBeLessThan(25);
    });
});
