/**
 * @fileoverview Per-request CSP nonce generation and strict page Content-Security-Policy building.
 * @module @memberjunction/public-pages-core
 */

/** Bytes of entropy in a generated nonce. */
export const CSP_NONCE_BYTES = 16; // CSP3 §7.1 recommends at least 128 bits of nonce entropy

/** Base64 (standard or URL-safe) nonce of 16–128 characters. */
const NONCE_PATTERN = /^[A-Za-z0-9+/_-]{16,128}={0,2}$/;

/** Allowed island/frame origins: `https://host[:port]`, plus `http://localhost` for local dev. */
const ORIGIN_PATTERN = /^(?:https:\/\/[a-z0-9.-]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)$/;

/** Generates a fresh base64 nonce from the platform CSPRNG (Web Crypto; Node 20+ and browsers). */
export function GenerateCspNonce(): string {
    const bytes = new Uint8Array(CSP_NONCE_BYTES);
    globalThis.crypto.getRandomValues(bytes);
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
}

/** True when the nonce is a syntactically valid base64 token (never contains quotes or spaces). */
export function IsValidCspNonce(nonce: string | null | undefined): nonce is string {
    return typeof nonce === 'string' && NONCE_PATTERN.test(nonce);
}

/** Normalizes an origin allowlist entry (`https://x.example.com/path` → `https://x.example.com`); null when unsafe. */
export function NormalizeCspOrigin(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    try {
        const url = new URL(raw.trim());
        const origin = url.origin.toLowerCase();
        return ORIGIN_PATTERN.test(origin) ? origin : null;
    } catch {
        return null;
    }
}

/** Filters an origin list down to unique, normalized, safe origins. */
export function NormalizeCspOrigins(origins: readonly string[] | null | undefined): string[] {
    const out = new Set<string>();
    for (const origin of origins ?? []) {
        const normalized = NormalizeCspOrigin(origin);
        if (normalized) out.add(normalized);
    }
    return Array.from(out);
}

/** Input to {@link BuildPageCspHeader}. */
export interface PageCspOptions {
    /** Required in nonce mode and ignored in hash mode. */
    Nonce?: string;
    CspMode?: 'nonce' | 'hash';
    /** SHA-256 base64 digests of the exact inline element bodies. */
    StyleHashes?: readonly string[];
    ScriptHashes?: readonly string[];
    AllowMediaSelf?: boolean;
    AllowInlineStyleAttr?: boolean;
    /** `frame-ancestors` sources; empty/undefined → `'none'`. Accepts `'self'` and safe origins. */
    FrameAncestors?: readonly string[];
    /** Origins allowed to serve island modules, frames, and form/connect targets. */
    AllowedIslandOrigins?: readonly string[];
    /** Extra image origins (CDNs). `https:` images are already allowed. */
    ImageOrigins?: readonly string[];
    /** Extra `connect-src` origins (for example a separate beacon host). */
    ConnectOrigins?: readonly string[];
    /** When true (pages with embed/widget islands), allows same-origin iframes via `frame-src 'self'`. */
    AllowSameOriginFrames?: boolean;
}

function buildFrameAncestors(sources: readonly string[] | undefined): string {
    const tokens = new Set<string>();
    for (const source of sources ?? []) {
        const trimmed = source.trim();
        if (trimmed === "'self'") tokens.add("'self'");
        else if (trimmed === "'none'") return "'none'";
        else {
            const origin = NormalizeCspOrigin(trimmed);
            if (origin) tokens.add(origin);
        }
    }
    return tokens.size > 0 ? Array.from(tokens).join(' ') : "'none'";
}

// FIPS 180-4 section 4.2.2 round constants, shared algorithm with the frozen-document signer.
const SHA256_K: ReadonlyArray<number> = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** FIPS 180-4 section 6.2.2. Uint32Array assignments reduce each sum modulo 2^32. */
function compress(state: Uint32Array, data: DataView, offset: number, words: Uint32Array): void {
    for (let i = 0; i < 16; i++) words[i] = data.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
        const x = words[i - 15], y = words[i - 2];
        const s0 = rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3);
        const s1 = rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10);
        words[i] = words[i - 16] + s0 + words[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
        const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
        const t1 = h + sum1 + ((e & f) ^ (~e & g)) + SHA256_K[i] + words[i];
        const t2 = sum0 + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((word, i) => state[i] += word);
}

/** Synchronous SHA-256 of UTF-8 text for CSP in browsers and Node. */
export function Sha256Base64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n);
    const state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const words = new Uint32Array(64);
    for (let offset = 0; offset < padded.length; offset += 64) compress(state, view, offset, words);
    state.forEach((word, i) => view.setUint32(i * 4, word));
    return btoa(String.fromCharCode(...padded.subarray(0, 32)));
}

function hashSources(hashes: readonly string[] = []): string {
    const sources = new Set<string>();
    for (const digest of hashes) {
        const match = /^(?:sha256-)?([A-Za-z0-9+/]{43}=)$/.exec(digest) ?? /^'sha256-([A-Za-z0-9+/]{43}=)'$/.exec(digest);
        if (!match) throw new Error('Invalid SHA-256 CSP digest.');
        sources.add(`'sha256-${match[1]}'`);
    }
    return sources.size ? [...sources].join(' ') : "'none'";
}

/** Build a strict nonce or static hash profile. Reject invalid authorization tokens. */
export function BuildPageCspHeader(options: PageCspOptions): string {
    const hash = options.CspMode === 'hash';
    if (!hash && !IsValidCspNonce(options.Nonce)) {
        throw new Error('BuildPageCspHeader requires a valid base64 nonce.');
    }
    const nonce = `'nonce-${options.Nonce}'`;
    const islands = NormalizeCspOrigins(options.AllowedIslandOrigins);
    const images = NormalizeCspOrigins(options.ImageOrigins);
    const connect = NormalizeCspOrigins(options.ConnectOrigins);
    const join = (...parts: Array<string | string[]>): string => parts.flat().filter((p) => p.length > 0).join(' ');
    const directives = [
        "default-src 'none'",
        `script-src ${hash ? hashSources(options.ScriptHashes) : join(nonce, "'strict-dynamic'", islands)}`,
        `style-src ${hash ? hashSources(options.StyleHashes) : nonce}`,
        ...(options.AllowInlineStyleAttr === true ? ["style-src-attr 'unsafe-inline'"] : []),
        ...(options.AllowMediaSelf === true ? ["media-src 'self'"] : []),
        `img-src ${join("'self'", 'https:', 'data:', images)}`,
        `font-src ${join("'self'", 'https:', 'data:')}`,
        `connect-src ${join("'self'", islands, connect)}`,
        `frame-src ${options.AllowSameOriginFrames ? join("'self'", islands) : islands.length > 0 ? join(islands) : "'none'"}`,
        `form-action ${join("'self'", islands)}`,
        `frame-ancestors ${buildFrameAncestors(options.FrameAncestors)}`,
        "base-uri 'none'",
        "object-src 'none'",
        "manifest-src 'self'",
    ];
    return directives.join('; ');
}
