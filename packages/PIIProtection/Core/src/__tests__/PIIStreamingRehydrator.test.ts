import { describe, it, expect } from 'vitest';
import { PIIStreamingRehydrator, PIIVault } from '../index.js';

/** Deterministic Mulberry32 PRNG for reproducible streaming fuzz tests. */
function createSeededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function streamWithChunks(
    vault: PIIVault,
    chunks: readonly string[],
    options?: ConstructorParameters<typeof PIIStreamingRehydrator>[1]
): string {
    const rehydrator = new PIIStreamingRehydrator(vault, options);
    const maxLen = options?.MaxTokenLength ?? PIIStreamingRehydrator.DEFAULT_MAX_TOKEN_LENGTH;
    let output = '';
    for (const chunk of chunks) {
        output += rehydrator.Push(chunk);
        expect(rehydrator.HoldbackLength).toBeLessThanOrEqual(maxLen);
    }
    output += rehydrator.Flush();
    expect(rehydrator.HoldbackLength).toBe(0);
    return output;
}

describe('PIIStreamingRehydrator', () => {
    function buildPopulatedVault(): PIIVault {
        const vault = new PIIVault();
        vault.GetOrCreateToken('PERSON', 'Jane Doe');
        vault.GetOrCreateToken('EMAIL_ADDRESS', 'jane.doe@example.org');
        vault.GetOrCreateToken('US_SSN', '123-45-6789');
        vault.GetOrCreateToken('CUSTOM:PATIENT_CODE', 'PT-998811');
        return vault;
    }

    it('uses zero-copy fast path and flushes normal Markdown brackets immediately', () => {
        const vault = buildPopulatedVault();
        const rehydrator = new PIIStreamingRehydrator(vault);

        // Plain text without '[' returns immediately
        expect(rehydrator.Push('Hello world! ')).toBe('Hello world! ');
        expect(rehydrator.HoldbackLength).toBe(0);

        // Normal Markdown citations and wikilinks flush immediately without stalling
        expect(rehydrator.Push('See [1] and [[Note]] and [link](url) ')).toBe(
            'See [1] and [[Note]] and [link](url) '
        );
        expect(rehydrator.HoldbackLength).toBe(0);

        // Partial real token is held back until completed
        expect(rehydrator.Push('Dear [[PII:PER')).toBe('Dear ');
        expect(rehydrator.HoldbackLength).toBe('[[PII:PER'.length);
        expect(rehydrator.Push('SON_1]], hi')).toBe('Jane Doe, hi');
        expect(rehydrator.HoldbackLength).toBe(0);
    });

    it('matches vault.Rehydrate byte-for-byte across exhaustive 1-, 2-, and 3-char partitions', () => {
        const vault = buildPopulatedVault();
        const corpus = [
            'Dear [[PII:PERSON_1]][[PII:EMAIL_ADDRESS_1]], your SSN [[PII:US_SSN_1]] and code [[PII:CUSTOM_PATIENT_CODE_1]].',
            'Nested [[[[[PII:PERSON_1]]]] and [1] and [[Note]] and [[PII:UNKNOWN_99]] and [[PII:BAD SPACE]] and [[PII:PERSON_1]x',
            '😀 [[PII:PERSON_1]] -> [[PII:EMAIL_ADDRESS_1]] [trailing',
            '[[PII:PERSON_1]]',
            '[[PII:A',
            '[[PII:PERSON_1]',
        ];

        for (const text of corpus) {
            for (const behavior of ['KeepLiteral', 'Redact'] as const) {
                const expected = vault.Rehydrate(text, { UnknownTokenBehavior: behavior }).Text;
                for (const size of [1, 2, 3]) {
                    const chunks: string[] = [];
                    for (let i = 0; i < text.length; i += size) {
                        chunks.push(text.slice(i, i + size));
                    }
                    const actual = streamWithChunks(vault, chunks, { UnknownTokenBehavior: behavior });
                    expect(actual).toBe(expected);
                }
            }
        }
    });

    it('passes 1,200 seeded randomized chunking fuzz trials with 100% byte-equality', () => {
        const vault = buildPopulatedVault();
        const rng = createSeededRandom(20261225);
        const samples = [
            'Hi [[PII:PERSON_1]], email [[PII:EMAIL_ADDRESS_1]] [[PII:US_SSN_1]]!',
            '[[[ [[PII:PERSON_1]][[PII:PERSON_1]] [1] [[Wiki]] [[PII:HALLUCINATED_7]] [[PII:PERSON_1]',
            'Prefix [not] [[PII:CUSTOM_PATIENT_CODE_1]] [[PII:' + 'A'.repeat(60) + ']] [[PII:US_SSN_1]] end',
            'Mix [[PII:PERSON_1]not_closed [[PII:EMAIL_ADDRESS_1]] 😀 [[PII:US_SSN_1]] [[',
        ];

        for (let trial = 0; trial < 1_200; trial++) {
            const text = samples[trial % samples.length];
            const behavior = trial % 3 === 0 ? 'Redact' : 'KeepLiteral';
            const expected = vault.Rehydrate(text, { UnknownTokenBehavior: behavior }).Text;

            const chunks: string[] = [];
            let pos = 0;
            while (pos < text.length) {
                const maxStep = Math.min(text.length - pos, 1 + Math.floor(rng() * 9));
                const step = rng() < 0.08 ? 0 : maxStep; // Also exercise empty chunks
                chunks.push(text.slice(pos, pos + step));
                pos += step;
            }

            const actual = streamWithChunks(vault, chunks, { UnknownTokenBehavior: behavior });
            expect(actual).toBe(expected);
        }
    });

    it('respects AllowedEntityTypes filter during streaming re-hydration', () => {
        const vault = buildPopulatedVault();
        const text = 'Name: [[PII:PERSON_1]], SSN: [[PII:US_SSN_1]]';
        const chunks = ['Name: [[PII:PER', 'SON_1]], SSN: [[PII:US_', 'SSN_1]]'];

        const restored = streamWithChunks(vault, chunks, {
            AllowedEntityTypes: ['PERSON'],
            UnknownTokenBehavior: 'KeepLiteral',
        });
        expect(restored).toBe('Name: Jane Doe, SSN: [[PII:US_SSN_1]]');
    });

    it('does not rehydrate tokens from an expired PIIVault during streaming (F-14)', () => {
        const expiredVault = new PIIVault({ CreatedAt: 1_000, ExpiresAt: 2_000 });
        const token = expiredVault.GetOrCreateToken('US_SSN', '123-45-6789');
        expect(expiredVault.IsExpired()).toBe(true);

        const chunks = ['SSN: ', token.slice(0, 7), token.slice(7), ' end'];
        expect(streamWithChunks(expiredVault, chunks, { UnknownTokenBehavior: 'KeepLiteral' })).toBe(
            `SSN: ${token} end`
        );
        expect(streamWithChunks(expiredVault, chunks, { UnknownTokenBehavior: 'Redact' })).toBe(
            'SSN: [REDACTED_UNKNOWN] end'
        );
    });
});
