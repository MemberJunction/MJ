/**
 * Bounded-holdback streaming re-hydrator (`PIIStreamingRehydrator`).
 *
 * Restores `[[PII:TYPE_N]]` placeholders split across arbitrary SSE/chunk boundaries
 * while flushing ordinary Markdown brackets (`[1]`, `[[Note]]`) immediately.
 */

import type { PIIEntityType, PIIStreamingRehydratorOptions, PIIUnknownTokenBehavior } from '../types.js';
import type { PIIVault } from './PIIVault.js';

const TOKEN_OPEN_PREFIX = '[[PII:';
const MAX_TOKEN_BODY_LENGTH = 48; // Matches `[[PII:[A-Z0-9_:]{1,48}]]` grammar cap

type CandidateStatus =
    | { Kind: 'Complete'; Length: number }
    | { Kind: 'Prefix' }
    | { Kind: 'Invalid' };

function isTokenBodyCharCode(code: number): boolean {
    return (
        (code >= 0x41 && code <= 0x5a) || // A-Z
        (code >= 0x30 && code <= 0x39) || // 0-9
        code === 0x5f || // _
        code === 0x3a // :
    );
}

/**
 * Classifies `buf.slice(start)` in strict linear time against the `[[PII:[A-Z0-9_:]{1,48}]]` grammar.
 */
function classifyCandidate(buf: string, start: number, maxBodyLength: number): CandidateStatus {
    const remaining = buf.length - start;
    const prefixCheckLen = Math.min(remaining, TOKEN_OPEN_PREFIX.length);
    for (let i = 0; i < prefixCheckLen; i++) {
        if (buf.charCodeAt(start + i) !== TOKEN_OPEN_PREFIX.charCodeAt(i)) {
            return { Kind: 'Invalid' };
        }
    }
    if (remaining < TOKEN_OPEN_PREFIX.length) {
        return { Kind: 'Prefix' };
    }

    let pos = start + TOKEN_OPEN_PREFIX.length;
    let bodyLen = 0;
    while (pos < buf.length) {
        const code = buf.charCodeAt(pos);
        if (code === 0x5d) { // ']'
            if (bodyLen === 0) {
                return { Kind: 'Invalid' };
            }
            if (pos + 1 >= buf.length) {
                return { Kind: 'Prefix' };
            }
            if (buf.charCodeAt(pos + 1) === 0x5d) {
                return { Kind: 'Complete', Length: pos + 2 - start };
            }
            return { Kind: 'Invalid' };
        }
        if (!isTokenBodyCharCode(code)) {
            return { Kind: 'Invalid' };
        }
        bodyLen++;
        if (bodyLen > maxBodyLength) {
            return { Kind: 'Invalid' };
        }
        pos++;
    }
    return { Kind: 'Prefix' };
}

/**
 * Streaming SSE/chunk re-hydrator with strictly bounded holdback memory and zero-copy fast path.
 */
export class PIIStreamingRehydrator {
    /** Bounds worst-case holdback buffer for longest `[[PII:TYPE_N]]` placeholder token. */
    public static readonly DEFAULT_MAX_TOKEN_LENGTH = 64; // Bounds worst-case holdback buffer for longest entity type + index

    private readonly vault: PIIVault;
    private readonly unknownTokenBehavior: PIIUnknownTokenBehavior;
    private readonly allowedEntityTypes: ReadonlySet<PIIEntityType> | null;
    private readonly maxBodyLength: number;
    private holdback = '';

    constructor(vault: PIIVault, options?: PIIStreamingRehydratorOptions) {
        this.vault = vault;
        this.unknownTokenBehavior = options?.UnknownTokenBehavior ?? 'KeepLiteral';
        this.allowedEntityTypes = options?.AllowedEntityTypes
            ? new Set<PIIEntityType>(options.AllowedEntityTypes)
            : null;
        const configuredMaxLen = options?.MaxTokenLength ?? PIIStreamingRehydrator.DEFAULT_MAX_TOKEN_LENGTH;
        const maxPossibleBody = Math.max(1, configuredMaxLen - TOKEN_OPEN_PREFIX.length - 2);
        this.maxBodyLength = Math.min(MAX_TOKEN_BODY_LENGTH, maxPossibleBody);
    }

    /** Feeds the next stream chunk and returns the safe-to-emit rehydrated prefix immediately. */
    public Push(chunk: string): string {
        if (chunk.length === 0) {
            return '';
        }
        // Zero-copy fast path when no holdback exists and chunk contains no `[`
        if (this.holdback.length === 0 && !chunk.includes('[')) {
            return chunk;
        }

        const combined = this.holdback.length > 0 ? this.holdback + chunk : chunk;
        this.holdback = '';
        return this.drainBuffer(combined);
    }

    /** Flushes any remaining buffered characters on stream completion or abort. */
    public Flush(): string {
        if (this.holdback.length === 0) {
            return '';
        }
        const remaining = this.holdback;
        this.holdback = '';
        return remaining;
    }

    /** Current buffered holdback length (useful for telemetry and invariant assertions). */
    public get HoldbackLength(): number {
        return this.holdback.length;
    }

    private drainBuffer(buf: string): string {
        let out = '';
        let cursor = 0;

        while (cursor < buf.length) {
            const bracketIdx = buf.indexOf('[', cursor);
            if (bracketIdx < 0) {
                out += buf.slice(cursor);
                return out;
            }
            if (bracketIdx > cursor) {
                out += buf.slice(cursor, bracketIdx);
                cursor = bracketIdx;
            }

            const status = classifyCandidate(buf, cursor, this.maxBodyLength);
            if (status.Kind === 'Complete') {
                const token = buf.slice(cursor, cursor + status.Length);
                out += this.resolveToken(token);
                cursor += status.Length;
            } else if (status.Kind === 'Prefix') {
                this.holdback = buf.slice(cursor);
                return out;
            } else {
                // Invalid candidate starting at cursor: emit single '[' and re-evaluate from cursor + 1
                out += '[';
                cursor++;
            }
        }
        return out;
    }

    private resolveToken(token: string): string {
        const entry = this.vault.ResolveToken(token);
        if (entry && (!this.allowedEntityTypes || this.allowedEntityTypes.has(entry.EntityType))) {
            return entry.OriginalValue;
        }
        return this.unknownTokenBehavior === 'Redact' ? '[REDACTED_UNKNOWN]' : token;
    }
}
