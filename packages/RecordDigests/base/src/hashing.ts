/**
 * @fileoverview Deterministic SHA-256 canonical hashing utilities for Record Digest
 * evidence sets (`SourceHash`), recipes (`RecipeHash`), audience profiles (`ProfileHash`),
 * and verbatim evidence fingerprints.
 * @module @memberjunction/record-digests-base
 */

import type {
    RecordDigestEvidenceItem,
    RecordDigestProfileInput,
} from './types.js';

/**
 * Pure TypeScript SHA-256 implementation so `@memberjunction/record-digests-base` remains
 * 100% browser- and Node-portable with zero platform-specific crypto imports.
 */
const SHA256_K: readonly number[] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(value: number, bits: number): number {
    return (value >>> bits) | (value << (32 - bits));
}

function encodeUtf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

/** Computes a lowercase 64-character SHA-256 hex digest synchronously in any JS runtime. */
export function ComputeSha256Hex(input: string): string {
    const bytes = encodeUtf8(input);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;

    const view = new DataView(padded.buffer);
    const highBits = Math.floor(bitLen / 0x100000000);
    const lowBits = bitLen >>> 0;
    view.setUint32(paddedLen - 8, highBits, false);
    view.setUint32(paddedLen - 4, lowBits, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map((word) => word.toString(16).padStart(8, '0'))
        .join('');
}

function canonicalStringifyInner(value: unknown, seen: WeakSet<object>): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (value instanceof Date) {
        return JSON.stringify(value.toISOString());
    }
    if (seen.has(value)) {
        return '"[Circular]"';
    }
    seen.add(value);
    try {
        if (Array.isArray(value)) {
            return '[' + value.map((item) => canonicalStringifyInner(item, seen)).join(',') + ']';
        }
        const obj = value as Record<string, unknown>;
        const keys = Object.keys(obj).sort();
        const entries = keys
            .filter((k) => obj[k] !== undefined && typeof obj[k] !== 'function')
            .map((k) => `${JSON.stringify(k)}:${canonicalStringifyInner(obj[k], seen)}`);
        return '{' + entries.join(',') + '}';
    } finally {
        seen.delete(value);
    }
}

/** Stable JSON serialization with recursively sorted object keys, ISO dates, and cycle protection. */
export function CanonicalJSONStringify(value: unknown): string {
    return canonicalStringifyInner(value, new WeakSet<object>());
}

/** Computes a deterministic fingerprint for a single evidence excerpt + locator. */
export function ComputeEvidenceFingerprint(locator: string, excerptText: string, sourceDateISO?: string | null): string {
    return ComputeSha256Hex(CanonicalJSONStringify({
        locator: locator.trim(),
        excerpt: excerptText.trim(),
        sourceDate: sourceDateISO ?? null,
    }));
}

/** Computes the canonical `ProfileHash` isolating separate audience/exclusion histories. */
export function ComputeProfileHash(profile: RecordDigestProfileInput): string {
    return ComputeSha256Hex(CanonicalJSONStringify({
        purpose: profile.Purpose.trim().toLowerCase(),
        readerRoleId: profile.ReaderRoleID.trim().toLowerCase(),
        excludedEntities: [...(profile.ExcludedEntityNames ?? [])].map((s) => s.trim().toLowerCase()).sort(),
        excludedRecords: [...(profile.ExcludedRecordIDs ?? [])].map((s) => s.trim().toLowerCase()).sort(),
        excludedSources: [...(profile.ExcludedSourceKeys ?? [])].map((s) => s.trim().toLowerCase()).sort(),
        knowledgeCutoff: profile.KnowledgeCutoffISO ?? null,
        partition: profile.SecurityPartition ?? null,
    }));
}

/** Computes a deterministic `RecipeHash` over type revision, instructions, limits, and enabled sources. */
export function ComputeRecipeHash(recipe: {
    TypeKey: string;
    Revision: number;
    Purpose: string;
    Instructions?: string | null;
    TargetWords: number;
    Sources: ReadonlyArray<{
        SourceKey: string;
        OwnerApp: string;
        Kind: string;
        ProviderKey?: string | null;
        ProviderVersion?: string | null;
        PathExpression?: string | null;
        FilterExpression?: string | null;
        AllowedFieldsJSON?: string | null;
        ConfigurationJSON?: string | null;
        Sequence: number;
    }>;
}): string {
    const sortedSources = [...recipe.Sources]
        .map((s) => ({
            SourceKey: s.SourceKey,
            OwnerApp: s.OwnerApp,
            Kind: s.Kind,
            ProviderKey: s.ProviderKey ?? null,
            ProviderVersion: s.ProviderVersion ?? null,
            PathExpression: s.PathExpression ?? null,
            FilterExpression: s.FilterExpression ?? null,
            AllowedFieldsJSON: s.AllowedFieldsJSON ?? null,
            ConfigurationJSON: s.ConfigurationJSON ?? null,
            Sequence: s.Sequence,
        }))
        .sort((a, b) =>
            `${a.OwnerApp}:${a.SourceKey}`.localeCompare(`${b.OwnerApp}:${b.SourceKey}`),
        );
    return ComputeSha256Hex(CanonicalJSONStringify({
        typeKey: recipe.TypeKey.trim().toLowerCase(),
        revision: recipe.Revision,
        purpose: recipe.Purpose.trim(),
        instructions: recipe.Instructions ?? null,
        targetWords: recipe.TargetWords,
        sources: sortedSources,
    }));
}

/**
 * Computes the canonical `SourceHash` across root fields, sorted approved evidence fingerprints,
 * recipe hash, and policy hash. A change in ANY related deal, activity, form answer, or web page
 * alters `SourceHash` even when the root record is untouched.
 */
export function ComputeCanonicalSourceHash(params: {
    RootRecordFields: Record<string, unknown>;
    Evidence: readonly RecordDigestEvidenceItem[];
    RecipeHash: string;
    PolicyHash: string;
}): string {
    const evidenceDigests = [...params.Evidence]
        .map((item) => ({
            sourceKey: item.SourceKey,
            ownerApp: item.OwnerApp,
            locator: item.EvidenceLocator,
            title: item.Title,
            trustTier: item.TrustTier,
            confidenceScore: item.ConfidenceScore,
            fingerprint: item.ContentFingerprint,
            identityStatus: item.IdentityStatus,
            sourceDate: item.SourceDateISO ?? null,
        }))
        .sort((a, b) =>
            `${a.ownerApp}:${a.sourceKey}:${a.locator}:${a.fingerprint}`.localeCompare(
                `${b.ownerApp}:${b.sourceKey}:${b.locator}:${b.fingerprint}`,
            ),
        );

    return ComputeSha256Hex(CanonicalJSONStringify({
        root: params.RootRecordFields,
        evidence: evidenceDigests,
        recipeHash: params.RecipeHash,
        policyHash: params.PolicyHash,
    }));
}
