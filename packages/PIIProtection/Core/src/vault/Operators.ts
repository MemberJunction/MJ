/**
 * Five built-in PII transformation operators (`redact`, `mask`, `hash`, `replace`, `pseudonymize`)
 * plus a pure-TypeScript synchronous FIPS 180-4 SHA-256 implementation (zero `node:crypto`).
 */

import type {
    IPIIRedactionOperator,
    PIIOperatorApplyContext,
} from './PIIRedactionOperatorRegistry.js';

/** Default visible trailing characters preserved by `MaskOperator`. */
export const DEFAULT_MASK_VISIBLE_TAIL_CHARS = 4; // Standard PCI/SSN last-4 visibility convention

/** Default SHA-256 hex prefix length emitted by `HashOperator`. */
export const DEFAULT_HASH_HEX_LENGTH = 12; // 48 bits of digest balances log compactness with low collision rate

/** Minimum allowed hex prefix length for `HashOperator`. */
export const MIN_HASH_HEX_LENGTH = 4; // Prevents degenerate 1-3 hex char collisions

/** Maximum allowed hex prefix length for `HashOperator` (full SHA-256 hex digest). */
export const MAX_HASH_HEX_LENGTH = 64; // Full 256-bit SHA-256 hexadecimal representation

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const SHA256_INIT = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

/** Encodes a JavaScript UTF-16 string to UTF-8 bytes without any Node built-in dependencies. */
function encodeUtf8(input: string): Uint8Array {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(input);
    }
    const bytes: number[] = [];
    for (let i = 0; i < input.length; i++) {
        let codePoint = input.charCodeAt(i);
        if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < input.length) {
            const low = input.charCodeAt(i + 1);
            if (low >= 0xdc00 && low <= 0xdfff) {
                codePoint = ((codePoint - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
                i++;
            }
        }
        if (codePoint < 0x80) {
            bytes.push(codePoint);
        } else if (codePoint < 0x800) {
            bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
        } else if (codePoint < 0x10000) {
            bytes.push(
                0xe0 | (codePoint >> 12),
                0x80 | ((codePoint >> 6) & 0x3f),
                0x80 | (codePoint & 0x3f)
            );
        } else {
            bytes.push(
                0xf0 | (codePoint >> 18),
                0x80 | ((codePoint >> 12) & 0x3f),
                0x80 | ((codePoint >> 6) & 0x3f),
                0x80 | (codePoint & 0x3f)
            );
        }
    }
    return new Uint8Array(bytes);
}

function rotr32(x: number, n: number): number {
    return (x >>> n) | (x << (32 - n));
}

/** Builds a FIPS 180-4 padded 64-byte-aligned message buffer for SHA-256. */
function padSha256Message(bytes: Uint8Array): Uint8Array {
    const bitLen = bytes.length * 8;
    const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(totalLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;

    const view = new DataView(padded.buffer);
    const highBits = Math.floor(bitLen / 0x100000000);
    const lowBits = bitLen >>> 0;
    view.setUint32(totalLen - 8, highBits, false);
    view.setUint32(totalLen - 4, lowBits, false);
    return padded;
}

/**
 * Computes a synchronous pure-TypeScript FIPS 180-4 SHA-256 hex digest.
 * Runs identically in Node, browsers, and Edge workers with zero `node:crypto` dependency.
 */
export function ComputeSha256Hex(input: string): string {
    const padded = padSha256Message(encodeUtf8(input));
    const view = new DataView(padded.buffer);
    const h = new Uint32Array(SHA256_INIT);
    const w = new Uint32Array(64);

    for (let offset = 0; offset < padded.length; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }

        let [a, b, c, d, e, f, g, hh] = h;
        for (let i = 0; i < 64; i++) {
            const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + maj) >>> 0;

            hh = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        h[0] = (h[0] + a) >>> 0;
        h[1] = (h[1] + b) >>> 0;
        h[2] = (h[2] + c) >>> 0;
        h[3] = (h[3] + d) >>> 0;
        h[4] = (h[4] + e) >>> 0;
        h[5] = (h[5] + f) >>> 0;
        h[6] = (h[6] + g) >>> 0;
        h[7] = (h[7] + hh) >>> 0;
    }

    let hex = '';
    for (let i = 0; i < 8; i++) {
        hex += h[i].toString(16).padStart(8, '0');
    }
    return hex;
}

/** 1. Irreversible redaction operator emitting `[REDACTED_{TYPE}]` (or custom template). */
export class RedactOperator implements IPIIRedactionOperator {
    public readonly Name = 'redact';
    public readonly IsReversible = false;
    public readonly Description = 'Replaces sensitive spans with a standardized [REDACTED_{TYPE}] marker.';

    public Apply(context: PIIOperatorApplyContext): string {
        const template = context.Config.Template ?? '[REDACTED_{TYPE}]';
        return template.replace(/\{TYPE\}/g, () => context.EntityType);
    }
}

const UNICODE_LETTER_OR_NUMBER_REGEX = /[\p{L}\p{N}]/u;
const UNICODE_COMBINING_MARK_REGEX = /\p{M}/u;

/** 2. Format-preserving partial masking operator (`***-**-6789`, `j***@aha.org`). */
export class MaskOperator implements IPIIRedactionOperator {
    public readonly Name = 'mask';
    public readonly IsReversible = false;
    public readonly Description = 'Masks sensitive characters while preserving structural separators or trailing characters.';

    public Apply(context: PIIOperatorApplyContext): string {
        const maskChar =
            context.Config.MaskChar && context.Config.MaskChar.length > 0
                ? Array.from(context.Config.MaskChar)[0]
                : '*';
        const visibleTail = Math.max(0, context.Config.MaskVisibleTailChars ?? DEFAULT_MASK_VISIBLE_TAIL_CHARS);
        const value = context.OriginalValue;

        if (context.EntityType === 'EMAIL_ADDRESS') {
            return this.maskEmail(value, maskChar);
        }
        return this.maskPreservingSeparators(value, maskChar, visibleTail);
    }

    private maskEmail(email: string, maskChar: string): string {
        const atIdx = email.indexOf('@');
        if (atIdx <= 0) {
            return maskChar.repeat(Math.max(3, Array.from(email).length));
        }
        const localChars = Array.from(email.slice(0, atIdx));
        const domain = email.slice(atIdx);
        if (localChars.length === 1) {
            return `${maskChar}${domain}`;
        }
        return `${localChars[0]}${maskChar.repeat(Math.min(3, localChars.length - 1))}${domain}`;
    }

    private maskPreservingSeparators(value: string, maskChar: string, visibleTail: number): string {
        const chars = Array.from(value);
        const alnumIndices: number[] = [];
        for (let i = 0; i < chars.length; i++) {
            if (UNICODE_LETTER_OR_NUMBER_REGEX.test(chars[i])) {
                alnumIndices.push(i);
            }
        }
        if (alnumIndices.length === 0) {
            return maskChar.repeat(chars.length);
        }
        const effectiveVisible = Math.min(visibleTail, Math.floor(alnumIndices.length / 2));
        const maskCount = alnumIndices.length - effectiveVisible;
        const toMask = new Set(alnumIndices.slice(0, maskCount));

        let out = '';
        let prevWasMasked = false;
        for (let i = 0; i < chars.length; i++) {
            const ch = chars[i];
            if (toMask.has(i)) {
                out += maskChar;
                prevWasMasked = true;
            } else if (prevWasMasked && UNICODE_COMBINING_MARK_REGEX.test(ch)) {
                continue;
            } else {
                out += ch;
                prevWasMasked = false;
            }
        }
        return out;
    }
}

/** 3. Deterministic salted SHA-256 hash operator (`[HASH:{TYPE}:{hex}]`). */
export class HashOperator implements IPIIRedactionOperator {
    public readonly Name = 'hash';
    public readonly IsReversible = false;
    public readonly Description = 'Replaces sensitive spans with a deterministic salted SHA-256 prefix preserving coreference.';

    public Apply(context: PIIOperatorApplyContext): string {
        const salt = context.Config.HashSalt ?? '';
        const requestedLen = context.Config.HashLength ?? DEFAULT_HASH_HEX_LENGTH;
        const hexLen = Math.max(MIN_HASH_HEX_LENGTH, Math.min(MAX_HASH_HEX_LENGTH, requestedLen));
        const digest = ComputeSha256Hex(`${salt}${context.OriginalValue}`).slice(0, hexLen);
        return `[HASH:${context.EntityType}:${digest}]`;
    }
}

/** 4. Static replacement operator (`<{TYPE}>` or custom template). */
export class ReplaceOperator implements IPIIRedactionOperator {
    public readonly Name = 'replace';
    public readonly IsReversible = false;
    public readonly Description = 'Replaces sensitive spans with a static placeholder template.';

    public Apply(context: PIIOperatorApplyContext): string {
        const template = context.Config.Template ?? '<{TYPE}>';
        return template.replace(/\{TYPE\}/g, () => context.EntityType);
    }
}

/** 5. Reversible coreference-preserving pseudonymization operator (`[[PII:{TYPE}_{N}]]`). */
export class PseudonymizeOperator implements IPIIRedactionOperator {
    public readonly Name = 'pseudonymize';
    public readonly IsReversible = true;
    public readonly Description = 'Replaces sensitive spans with reversible coreference-preserving [[PII:TYPE_N]] tokens stored in a PIIVault.';

    public Apply(context: PIIOperatorApplyContext): string {
        if (!context.Vault) {
            throw new Error(
                `Operator 'pseudonymize' requires a PIIVault instance in PIIOperatorApplyContext.`
            );
        }
        return context.Vault.GetOrCreateToken(context.EntityType, context.OriginalValue);
    }
}

/** Instantiates all 5 built-in operators. */
export function CreateBuiltInOperators(): IPIIRedactionOperator[] {
    return [
        new RedactOperator(),
        new MaskOperator(),
        new HashOperator(),
        new ReplaceOperator(),
        new PseudonymizeOperator(),
    ];
}
