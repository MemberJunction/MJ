import { describe, expect, it } from 'vitest';
import { ComputeBytesSha256, ComputeTaskDigestSha256 } from '../digest.js';
import type { HarborBundleFile } from '../types.js';

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('digest', () => {
    it('computes a lowercase sha256:<64-hex> digest for raw bytes', () => {
        const digest = ComputeBytesSha256(enc('hello harbor'));
        expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(digest).toBe(ComputeBytesSha256(enc('hello harbor')));
        expect(digest).not.toBe(ComputeBytesSha256(enc('hello harbor!')));
    });

    it('computes deterministic taskDigestSha256 independent of file order', () => {
        const filesA: HarborBundleFile[] = [
            { Path: 'task.toml', Content: enc('[task]\nid = "t1"\n') },
            { Path: 'instruction.md', Content: enc('# Task\n') },
            { Path: 'tests/test.sh', Content: enc('echo ok\n') },
        ];
        const filesB: HarborBundleFile[] = [filesA[2], filesA[0], filesA[1]];
        const filesC: HarborBundleFile[] = [filesA[1], filesA[2], filesA[0]];

        const digestA = ComputeTaskDigestSha256(filesA);
        expect(digestA).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(ComputeTaskDigestSha256(filesB)).toBe(digestA);
        expect(ComputeTaskDigestSha256(filesC)).toBe(digestA);
    });

    it('changes digest on single-byte content or path changes', () => {
        const base: HarborBundleFile[] = [
            { Path: 'a.txt', Content: enc('hello') },
        ];
        const contentChanged: HarborBundleFile[] = [
            { Path: 'a.txt', Content: enc('hellO') },
        ];
        const pathChanged: HarborBundleFile[] = [
            { Path: 'b.txt', Content: enc('hello') },
        ];
        const d0 = ComputeTaskDigestSha256(base);
        expect(ComputeTaskDigestSha256(contentChanged)).not.toBe(d0);
        expect(ComputeTaskDigestSha256(pathChanged)).not.toBe(d0);
    });

    it('prevents boundary collision between shifted paths and contents', () => {
        const left: HarborBundleFile[] = [{ Path: 'ab', Content: enc('c') }];
        const right: HarborBundleFile[] = [{ Path: 'a', Content: enc('bc') }];
        expect(ComputeTaskDigestSha256(left)).not.toBe(ComputeTaskDigestSha256(right));
    });
});
