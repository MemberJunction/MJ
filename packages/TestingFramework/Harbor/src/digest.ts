import { createHash } from 'node:crypto';
import type { HarborBundleFile } from './types.js';

const DIGEST_DOMAIN_TAG = 'mj-harbor-bundle-v1\n';

/**
 * Computes a lowercase SHA-256 digest (`sha256:<64-hex>`) for raw bytes.
 */
export function ComputeBytesSha256(bytes: Uint8Array): string {
    const hash = createHash('sha256');
    hash.update(bytes);
    return `sha256:${hash.digest('hex')}`;
}

/**
 * Computes a deterministic, order-independent SHA-256 `taskDigestSha256`
 * (`sha256:<64-hex>`) over a Harbor bundle's files.
 *
 * Entries are sorted canonically by POSIX path and domain-separated using
 * explicit byte lengths for both path and content so boundary shifts
 * (e.g. `"ab" + "c"` vs `"a" + "bc"`) can never collide.
 */
export function ComputeTaskDigestSha256(files: HarborBundleFile[]): string {
    const sorted = [...files].sort((a, b) =>
        a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0,
    );
    const hash = createHash('sha256');
    hash.update(DIGEST_DOMAIN_TAG);
    for (const file of sorted) {
        const pathBytes = Buffer.from(file.Path, 'utf8');
        hash.update(`${pathBytes.byteLength}:`);
        hash.update(pathBytes);
        hash.update(`\n${file.Content.byteLength}:`);
        hash.update(file.Content);
        hash.update('\n');
    }
    return `sha256:${hash.digest('hex')}`;
}
