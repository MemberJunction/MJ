import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PIIProtectionEngine, STAGE1_ENTITY_TYPES, STAGE2_SEMANTIC_ENTITY_TYPES, type PIIBatchExtractRequest } from '@memberjunction/pii-protection';
import {
    ChunkGLiNERText, CRASH_WINDOW_MS, DEFAULT_GLINER_CHUNK_CHARS, DEFAULT_GLINER_OVERLAP_CHARS,
    GLiNERWorkerHost, LocalGLiNEROnnxPIIDetector, MAX_CRASHES, MergeGLiNERSpans, ToGLiNERLabel,
    type GLiNERWorkerCall, type LocalGLiNEROnnxPIIDetectorOptions,
} from '../index.js';
import { DecodeGLiNERLogits, GLiNERInputs } from '../worker/GLiNERInference.js';

const workerScript = fileURLToPath(new URL('./test-worker.mjs', import.meta.url));
const hosts: Array<GLiNERWorkerHost | LocalGLiNEROnnxPIIDetector> = [];
const request: PIIBatchExtractRequest = { Texts: ['Ada'], EntityTypes: ['PERSON'], ScoreThreshold: 0.5 };

function host(idleTtlMs?: number): GLiNERWorkerHost {
    const instance = new GLiNERWorkerHost({ WorkerScriptPath: workerScript, IdleTtlMs: idleTtlMs });
    hosts.push(instance);
    return instance;
}

function detector(options: LocalGLiNEROnnxPIIDetectorOptions = {}): LocalGLiNEROnnxPIIDetector {
    const instance = new LocalGLiNEROnnxPIIDetector({ WorkerScriptPath: workerScript, ...options });
    hosts.push(instance);
    return instance;
}

function extract(text: string): GLiNERWorkerCall {
    return { Kind: 'Extract', Text: text, Labels: ['person'], ScoreThreshold: 0.5 };
}

afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(hosts.splice(0).map(instance => instance.Dispose()));
});

describe('GLiNER chunking', () => {
    it('prefers whitespace boundaries and preserves exact offsets in overlapped chunks', () => {
        expect(DEFAULT_GLINER_CHUNK_CHARS).toBe(1500);
        expect(DEFAULT_GLINER_OVERLAP_CHARS).toBe(200);
        expect(ChunkGLiNERText('')).toEqual([]);
        expect(ChunkGLiNERText('abc Ada xyz', 8, 5)).toEqual([
            { Start: 0, Text: 'abc Ada ' }, { Start: 4, Text: 'Ada xyz' },
        ]);
    });

    it('never drops a code unit or splits surrogate pairs under extreme overlap or hard splits', () => {
        const input = '123🦋你好🌻 '.repeat(20) + 'x'.repeat(80);
        for (const size of [2, 3, 7, 29]) {
            for (const overlap of [0, 1, size - 1]) {
                const chunks = ChunkGLiNERText(input, size, overlap);
                let end = 0;
                for (const chunk of chunks) {
                    if (chunk.Start > end || !chunk.Text.length || chunk.Text.length > size ||
                        chunk.Text !== input.slice(chunk.Start, chunk.Start + chunk.Text.length) ||
                        /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(chunk.Text)) throw new Error('Invalid chunk');
                    end = chunk.Start + chunk.Text.length;
                }
                expect(end).toBe(input.length);
            }
        }
    });

    it('rejects invalid limits and malformed worker offsets', () => {
        expect(() => ChunkGLiNERText('xx', 4, 4)).toThrow(RangeError);
        expect(() => ChunkGLiNERText('xx', 4, -1)).toThrow(RangeError);
        expect(() => ChunkGLiNERText('xx', 0, 0)).toThrow(RangeError);
        expect(() => MergeGLiNERSpans([{ Start: 0, Text: '🦋' }], [
            [{ Start: 0, End: 1, Score: 1, Priority: 0, EntityType: 'PERSON' }],
        ])).toThrow('Invalid GLiNER span');
    });
});

describe('GLiNER span checkpoint input and decoding', () => {
    const encode = (word: string) => word === 'Ada' ? [10, 11] : [12];
    const tokenID = (token: string) => ['[CLS]', '<<ENT>>', '<<SEP>>', '[SEP]'].indexOf(token);

    it('pools first subtokens, masks invalid spans, and decodes multiword logits with UTF-16 offsets', () => {
        const [input] = GLiNERInputs('🦋 Ada Lee!', ['person', 'location'], encode, tokenID);
        expect(input.InputIDs).toEqual([0, 1, 12, 1, 12, 2, 12, 10, 11, 12, 12, 3]);
        expect(input.WordsMask).toEqual([0, 0, 0, 0, 0, 0, 1, 2, 0, 3, 4, 0]);
        expect(input.SpanMask.length).toBe(4 * 12);
        const logits = new Float32Array(4 * 12 * 2).fill(-10);
        logits[(12 + 1) * 2] = 3;
        logits[logits.length - 1] = 4; // invalid padded span
        expect(DecodeGLiNERLogits(input, [1, 4, 12, 2], logits, 0.6)).toEqual([
            { Start: 3, End: 10, Label: 'person', Score: 1 / (1 + Math.exp(-3)) },
        ]);
        expect(() => DecodeGLiNERLogits(input, [1, 1], logits, 0.5)).toThrow(/shape/);
        logits[0] = NaN;
        expect(() => DecodeGLiNERLogits(input, [1, 4, 12, 2], logits, 0.5)).toThrow(/Non-finite/);
    });

    it('windows dense text, many labels and subwords without silent truncation', () => {
        const labels = Array.from({ length: 26 }, (_, index) => `label${index}`);
        const inputs = [...GLiNERInputs('Ada '.repeat(550), labels, encode, tokenID)];
        expect(inputs.every(input => input.InputIDs.length <= 512 && input.Words.length <= 384)).toBe(true);
        for (const label of [labels[0], labels[25]]) {
            const windows = inputs.filter(input => input.Labels.includes(label));
            expect(windows.length).toBeGreaterThan(1);
            expect(windows.at(-1)?.Words.at(-1)?.End).toBe(550 * 4 - 1);
        }
    });
});

describe('GLiNERWorkerHost', () => {
    it('starts lazily and multiplexes out-of-order replies on the same worker', async () => {
        const worker = host();
        expect(worker.IsRunning).toBe(false);
        const slow = worker.Run(extract('slow'));
        const fast = worker.Run(extract('fast'));
        expect(worker.IsRunning).toBe(true);
        const first = await fast;
        const second = await slow;
        expect(first[0].Label).toBe('fast');
        expect(second[0].Label).toBe('slow');
        expect(first[0].End).toBe(second[0].End);
    });

    it('terminates idle workers, keeping active work alive, and restarts on demand', async () => {
        const worker = host(10);
        const old = await worker.Run(extract('slow'));
        await vi.waitFor(() => expect(worker.IsRunning).toBe(false));
        expect((await worker.Run(extract('fast')))[0].End).not.toBe(old[0].End);
    });

    it('isolates abort and timeout, discarding stale replies without stopping other callers', async () => {
        const worker = host();
        const controller = new AbortController();
        const aborted = worker.Run(extract('slow'), controller.signal);
        const timeout = worker.Run(extract('hang'), undefined, 10);
        const surviving = worker.Run(extract('slow'));
        controller.abort('secret');
        await expect(aborted).rejects.toMatchObject({ name: 'AbortError', message: 'GLiNER request aborted' });
        await expect(timeout).rejects.toThrow(/timed out/);
        expect((await surviving)[0].Label).toBe('slow');
        await expect(worker.Run(extract('fast'), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('cancels orphaned work and reuses the host after a timeout', async () => {
        const worker = host();
        await expect(worker.Run(extract('hang'), undefined, 10)).rejects.toThrow(/timed out/);
        expect(worker.IsRunning).toBe(false);
        expect((await worker.Run(extract('fast')))[0].Label).toBe('fast');
    });

    it('rejects all calls on a crash, counts error and exit once, and retries after cooldown', async () => {
        const worker = host();
        for (let i = 0; i < MAX_CRASHES; i++) {
            const pending = worker.Run(extract('hang'));
            const crash = worker.Run(extract('crash'));
            await Promise.all([pending, crash].map(call => expect(call).rejects.toThrow(/^GLiNER worker stopped$/)));
            if (i < MAX_CRASHES - 1) expect((await worker.Run(extract('fast')))[0].Label).toBe('fast');
        }
        expect(worker.IsAvailable).toBe(false);
        await expect(worker.Run(extract('fast'))).rejects.toThrow(/circuit open/);
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CRASH_WINDOW_MS + 1);
        expect(worker.IsAvailable).toBe(true);
        expect((await worker.Run(extract('fast')))[0].Label).toBe('fast');
    });

    it('propagates safe failures and disposes idempotently, cancelling pending calls', async () => {
        const worker = host();
        await expect(worker.Run(extract('error'))).rejects.toThrow(/^GLiNER model unavailable or inference failed$/);
        const rejected = expect(worker.Run(extract('hang'))).rejects.toThrow(/disposed/);
        await worker.Dispose();
        await rejected;
        await worker.Dispose();
        await expect(worker.Run(extract('fast'))).rejects.toThrow(/disposed/);
    });
});

describe('LocalGLiNEROnnxPIIDetector', () => {
    it('maps all core entity types and preserves arbitrary custom labels', () => {
        for (const type of [...STAGE1_ENTITY_TYPES, ...STAGE2_SEMANTIC_ENTITY_TYPES]) {
            expect(ToGLiNERLabel(type).length).toBeGreaterThan(0);
        }
        expect(ToGLiNERLabel('CUSTOM:Employee ID')).toBe('Employee ID');
        expect(() => ToGLiNERLabel('CUSTOM:')).toThrow(/label/);
    });

    it('round-trips labels, reanchors and deduplicates identical spans by score, retaining different types', async () => {
        const model = detector({ ChunkChars: 8, OverlapChars: 5 });
        expect(model.TrustTier).toBe('Local');
        expect(model.EstimateBatchTimeoutMs(100, 0, ['abc Ada xyz'])).toBe(200);
        const spans = await model.ExtractSpans({
            ...request, Texts: ['', 'abc Ada xyz'], EntityTypes: ['PERSON', 'CUSTOM:person', 'CUSTOM:patient'],
        });
        expect(spans[0]).toEqual([]);
        expect(spans[1]).toEqual(['PERSON', 'CUSTOM:person', 'CUSTOM:patient'].map(type =>
            ({ Start: 4, End: 7, EntityType: type, Score: 0.95, Priority: 0 })));
        expect(await model.ExtractSpans({ ...request, ScoreThreshold: 0.99 })).toEqual([[]]);
        expect(await model.ExtractSpans({ ...request, EntityTypes: [] })).toEqual([[]]);
        const engine = new PIIProtectionEngine({ Stage2Model: model });
        const result = await engine.Redact('abc Ada xyz', { EntityTypes: ['PERSON'], EnableStage2: 'Always' });
        expect(result.RedactedText).toBe('abc [REDACTED_PERSON] xyz');
    });

    it('handles health, cancellation, deadlines, disposal, and missing scripts', async () => {
        const model = detector();
        expect(await model.HealthCheck()).toBe(true);
        expect(await model.HealthCheck(AbortSignal.abort())).toBe(false);
        await expect(model.ExtractSpans(request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
        await expect(model.ExtractSpans({ ...request, Texts: ['hang'], PerCallTimeoutMs: 10 })).rejects.toThrow(/timed out/);
        await model.Dispose();
        expect(await model.HealthCheck()).toBe(false);
        const missing = detector({ WorkerScriptPath: workerScript + '.missing' });
        expect(await missing.HealthCheck()).toBe(false);
    });
});
