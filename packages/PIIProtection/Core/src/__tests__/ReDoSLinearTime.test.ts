import { describe, it, expect } from 'vitest';
import { PIIProtectionEngine } from '../index.js';

describe('ReDoS Linear-Time Budget Guard (< 25 ms on 100 KB adversarial inputs)', () => {
    const engine = new PIIProtectionEngine();

    // Warm up JIT once before timing assertions
    engine.DetectSync('Warmup 123-45-6789 jane@example.org 4111-1111-1111-1111');

    const adversarialCases: Array<{ Name: string; Input: string }> = [
        { Name: '100 KB digits flood', Input: '1'.repeat(100_000) },
        { Name: '100 KB @-sign email flood', Input: 'a@'.repeat(50_000) },
        { Name: '140 KB repeated SSN prefix flood', Input: '123-45-'.repeat(20_000) },
        { Name: '100 KB unclosed PEM BEGIN flood', Input: '-----BEGIN RSA PRIVATE KEY-----\n'.repeat(3_200) },
        { Name: '100 KB JWT-like eyJ flood', Input: 'eyJaaaaaaaaaaa.'.repeat(6_700) },
        { Name: '100 KB credit-card separator flood', Input: '4111-'.repeat(20_000) },
        { Name: '100 KB IBAN prefix flood', Input: 'DE89 '.repeat(20_000) },
        { Name: '100 KB colon IPv6 flood', Input: 'a:'.repeat(50_000) },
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
});
