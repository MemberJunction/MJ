/**
 * Built-in Stage-1 linear-time credential & cryptographic secret recognizers
 * (`API_KEY`, `JWT`, `BEARER_TOKEN`, `PEM_PRIVATE_KEY`).
 */

import type { PIIEntityType } from '../types.js';
import type { IPIIRecognizer, PIIRawCandidate, PIIRecognizerContext } from './IPIIRecognizer.js';
import {
    HasJsonEscapeBefore,
    HasSyntheticLeftBoundary,
    IsAsciiWordCode,
} from './TokenBoundaries.js';

const MIN_JWT_SEGMENT_LENGTH = 11; // Minimum length of a valid base64url-encoded JSON JWT header/payload (`eyJ...`)
const MIN_JWT_SIGNATURE_LENGTH = 8; // Minimum length of a JWT signature segment
const MIN_BEARER_TOKEN_LENGTH = 8; // Minimum token length after HTTP `Bearer ` prefix
const MIN_MIXED_CASE_ALPHA_TOKEN_LENGTH = 12; // Shortest purely alphabetic mixed-case string treated as high-entropy token
const MIN_MIXED_CASE_TRANSITIONS = 3; // Case flips separating random alpha tokens (`aBcDeFgHiJkL`) from camelCase/TitleCase prose
const AUTHORIZATION_HEADER_WORD = 'authorization';
const AUTH_HEADER_LEFT_BOUNDARY_REGEX = /[\s,{["'(;-]/;

function makeCredentialCandidate(
    recognizer: IPIIRecognizer,
    start: number,
    end: number,
    baseScore: number
): PIIRawCandidate {
    return {
        Start: start,
        End: end,
        EntityType: recognizer.EntityType,
        BaseScore: baseScore,
        Priority: recognizer.Priority,
        RecognizerName: recognizer.Name,
        ChecksumValidated: false,
        PositiveContextWords: recognizer.PositiveContextWords,
        NegativeContextWords: recognizer.NegativeContextWords,
        ContextBoostDelta: recognizer.ContextBoostDelta,
        NegativeContextPenalty: recognizer.NegativeContextPenalty,
        SupersedesImmunity: recognizer.SupersedesImmunity,
    };
}

/** 13. Known API Key / Secret Token linear-time recognizer (aligned with `@memberjunction/diagnostics`). */
export class APIKeyRecognizer implements IPIIRecognizer {
    public readonly Name = 'APIKeyRecognizer';
    public readonly EntityType: PIIEntityType = 'API_KEY';
    public readonly Priority = 94;
    public readonly PositiveContextWords: readonly string[] = ['api', 'apikey', 'key', 'secret', 'token', 'credential'];
    public readonly NegativeContextWords: readonly string[] = [];
    public readonly ContextBoostDelta = 0.03;
    public readonly NegativeContextPenalty = 0;

    private static readonly KNOWN_API_KEY_REGEX =
        /(?:sk-proj-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|mj_sk_[A-Za-z0-9_-]{12,})\b/g;
    private static readonly BASE_SCORE = 0.96; // High-entropy known vendor key prefix

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        APIKeyRecognizer.KNOWN_API_KEY_REGEX.lastIndex = 0;
        let match = APIKeyRecognizer.KNOWN_API_KEY_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const leftOk =
                start === 0 ||
                HasSyntheticLeftBoundary(normalizedText, start, context) ||
                !IsAsciiWordCode(normalizedText.charCodeAt(start - 1));
            if (leftOk) {
                candidates.push(makeCredentialCandidate(this, start, start + match[0].length, APIKeyRecognizer.BASE_SCORE));
            }
            match = APIKeyRecognizer.KNOWN_API_KEY_REGEX.exec(normalizedText);
        }
        return candidates;
    }
}

/** 14. Linear-time 3-part JWT (`eyJ...`) scanner. */
export class JWTRecognizer implements IPIIRecognizer {
    public readonly Name = 'JWTRecognizer';
    public readonly EntityType: PIIEntityType = 'JWT';
    public readonly Priority = 95;
    public readonly PositiveContextWords: readonly string[] = ['jwt', 'token', 'bearer', 'authorization', 'id_token', 'access_token'];
    public readonly NegativeContextWords: readonly string[] = [];
    public readonly ContextBoostDelta = 0.03;
    public readonly NegativeContextPenalty = 0;

    private static readonly JWT_CANDIDATE_REGEX = /[A-Za-z0-9_.-]{32,}/g;
    private static readonly BASE_SCORE = 0.96; // Structural 3-part base64url JSON token

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        if (!normalizedText.includes('eyJ')) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        JWTRecognizer.JWT_CANDIDATE_REGEX.lastIndex = 0;
        let match = JWTRecognizer.JWT_CANDIDATE_REGEX.exec(normalizedText);
        while (match !== null) {
            if (match[0].includes('.eyJ')) {
                this.extractJwtsFromToken(normalizedText, match[0], match.index, candidates, context);
            }
            match = JWTRecognizer.JWT_CANDIDATE_REGEX.exec(normalizedText);
        }
        return candidates;
    }

    private extractJwtsFromToken(
        normalizedText: string,
        token: string,
        tokenOffset: number,
        out: PIIRawCandidate[],
        context?: PIIRecognizerContext
    ): void {
        const segments = token.split('.');
        const segmentOffsets: number[] = [];
        let cursor = 0;
        for (const seg of segments) {
            segmentOffsets.push(cursor);
            cursor += seg.length + 1;
        }

        let i = 0;
        while (i + 2 < segments.length) {
            const headerStart = this.findHeaderStart(
                normalizedText,
                tokenOffset + segmentOffsets[i],
                segments[i],
                context
            );
            const isValid =
                headerStart >= 0 &&
                segments[i + 1].startsWith('eyJ') &&
                segments[i + 1].length >= MIN_JWT_SEGMENT_LENGTH &&
                segments[i + 2].length >= MIN_JWT_SIGNATURE_LENGTH;

            if (isValid) {
                const start = tokenOffset + segmentOffsets[i] + headerStart;
                const end = tokenOffset + segmentOffsets[i + 2] + segments[i + 2].length;
                out.push(makeCredentialCandidate(this, start, end, JWTRecognizer.BASE_SCORE));
                i += 3;
            } else {
                i++;
            }
        }
    }

    private findHeaderStart(
        normalizedText: string,
        segmentStartOffset: number,
        segment: string,
        context?: PIIRecognizerContext
    ): number {
        let idx = segment.indexOf('eyJ');
        while (idx >= 0) {
            const absPos = segmentStartOffset + idx;
            const leftOk =
                idx === 0 ||
                segment[idx - 1] === '-' ||
                HasSyntheticLeftBoundary(normalizedText, absPos, context);
            if (leftOk && segment.length - idx >= MIN_JWT_SEGMENT_LENGTH) {
                return idx;
            }
            idx = segment.indexOf('eyJ', idx + 1);
        }
        return -1;
    }
}

/** 15. HTTP Bearer Token linear-time recognizer. */
export class BearerTokenRecognizer implements IPIIRecognizer {
    public readonly Name = 'BearerTokenRecognizer';
    public readonly EntityType: PIIEntityType = 'BEARER_TOKEN';
    public readonly Priority = 92;
    public readonly PositiveContextWords: readonly string[] = ['authorization', 'header', 'bearer', 'token', 'oauth'];
    public readonly NegativeContextWords: readonly string[] = [];
    public readonly ContextBoostDelta = 0.03;
    public readonly NegativeContextPenalty = 0;

    private static readonly BEARER_REGEX = /(Bearer)((?:[ \t]|\\+(?:t|u0009|u0020))+)([A-Za-z0-9._~+/=-]{8,})/gi;
    private static readonly HIGH_CONFIDENCE_SCORE = 0.96; // Explicit HTTP Bearer credential with token structure or Authorization header
    private static readonly PROSE_WORD_SCORE = 0.30; // Purely alphabetic dictionary-like word without Authorization header (below all profile thresholds)

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        BearerTokenRecognizer.BEARER_REGEX.lastIndex = 0;
        let match = BearerTokenRecognizer.BEARER_REGEX.exec(normalizedText);
        while (match !== null) {
            const bearerStart = match.index;
            const leftOk =
                bearerStart === 0 ||
                HasSyntheticLeftBoundary(normalizedText, bearerStart, context) ||
                !IsAsciiWordCode(normalizedText.charCodeAt(bearerStart - 1));
            if (leftOk) {
                const tokenStart = bearerStart + match[1].length + match[2].length;
                let rawToken = match[3];
                while (rawToken.endsWith('.')) {
                    rawToken = rawToken.slice(0, -1);
                }
                if (rawToken.length >= MIN_BEARER_TOKEN_LENGTH) {
                    const tokenEnd = tokenStart + rawToken.length;
                    const highConfidence =
                        this.isTokenLike(rawToken) || this.followsAuthorizationHeader(normalizedText, bearerStart, context);
                    if (highConfidence) {
                        candidates.push(
                            makeCredentialCandidate(this, tokenStart, tokenEnd, BearerTokenRecognizer.HIGH_CONFIDENCE_SCORE)
                        );
                    } else {
                        candidates.push({
                            ...makeCredentialCandidate(this, tokenStart, tokenEnd, BearerTokenRecognizer.PROSE_WORD_SCORE),
                            ContextBoostDelta: 0,
                        });
                    }
                }
            }
            match = BearerTokenRecognizer.BEARER_REGEX.exec(normalizedText);
        }
        return candidates;
    }

    private skipWhitespaceAndJsonEscapesBackward(text: string, pos: number): number {
        let cursor = pos;
        while (cursor > 0) {
            const code = text.charCodeAt(cursor - 1);
            if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
                cursor--;
                continue;
            }
            if (HasJsonEscapeBefore(text, cursor)) {
                cursor -= text.charCodeAt(cursor - 2) === 0x5c ? 2 : 6;
                while (cursor > 0 && text.charCodeAt(cursor - 1) === 0x5c) {
                    cursor--;
                }
                continue;
            }
            break;
        }
        return cursor;
    }

    private followsAuthorizationHeader(
        text: string,
        bearerStart: number,
        context?: PIIRecognizerContext
    ): boolean {
        let cursor = bearerStart;
        if (cursor > 0 && (text.charCodeAt(cursor - 1) === 0x22 || text.charCodeAt(cursor - 1) === 0x27)) {
            cursor--;
            while (cursor > 0 && text.charCodeAt(cursor - 1) === 0x5c) {
                cursor--;
            }
        }
        cursor = this.skipWhitespaceAndJsonEscapesBackward(text, cursor);
        if (cursor <= 0) {
            return false;
        }
        const sep = text.charCodeAt(cursor - 1);
        if (sep !== 0x3a && sep !== 0x3d) {
            return false;
        }
        cursor--;
        cursor = this.skipWhitespaceAndJsonEscapesBackward(text, cursor);
        if (cursor > 0 && (text.charCodeAt(cursor - 1) === 0x22 || text.charCodeAt(cursor - 1) === 0x27)) {
            cursor--;
            while (cursor > 0 && text.charCodeAt(cursor - 1) === 0x5c) {
                cursor--;
            }
        }
        const wordLen = AUTHORIZATION_HEADER_WORD.length;
        if (cursor < wordLen) {
            return false;
        }
        const authStart = cursor - wordLen;
        if (text.slice(authStart, cursor).toLowerCase() !== AUTHORIZATION_HEADER_WORD) {
            return false;
        }
        return (
            authStart === 0 ||
            HasSyntheticLeftBoundary(text, authStart, context) ||
            AUTH_HEADER_LEFT_BOUNDARY_REGEX.test(text[authStart - 1])
        );
    }

    private isTokenLike(token: string): boolean {
        let caseTransitions = 0;
        let prevCase = 0; // 1 = upper, -1 = lower
        for (let i = 0; i < token.length; i++) {
            const code = token.charCodeAt(i);
            const isUpper = code >= 0x41 && code <= 0x5a;
            const isLower = code >= 0x61 && code <= 0x7a;
            if (!isUpper && !isLower) {
                // Any ASCII digit or token punctuation (`._~+/=-`) confirms structured token
                return true;
            }
            const currCase = isUpper ? 1 : -1;
            if (prevCase !== 0 && currCase !== prevCase) {
                caseTransitions++;
            }
            prevCase = currCase;
        }
        return token.length >= MIN_MIXED_CASE_ALPHA_TOKEN_LENGTH && caseTransitions >= MIN_MIXED_CASE_TRANSITIONS;
    }
}

/** 16. PEM Private Key index-loop recognizer (supersedes embedded immune spans). */
export class PEMPrivateKeyRecognizer implements IPIIRecognizer {
    public readonly Name = 'PEMPrivateKeyRecognizer';
    public readonly EntityType: PIIEntityType = 'PEM_PRIVATE_KEY';
    public readonly Priority = 100;
    public readonly PositiveContextWords: readonly string[] = ['private', 'key', 'pem', 'rsa', 'ec', 'pkcs'];
    public readonly NegativeContextWords: readonly string[] = [];
    public readonly ContextBoostDelta = 0.01;
    public readonly NegativeContextPenalty = 0;
    public readonly SupersedesImmunity = true;

    private static readonly PEM_BEGIN_REGEX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
    private static readonly PEM_END_REGEX = /-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
    private static readonly BASE_SCORE = 0.99; // Unambiguous cryptographic private key envelope

    public Detect(normalizedText: string): PIIRawCandidate[] {
        if (!normalizedText.includes('PRIVATE KEY-----')) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        PEMPrivateKeyRecognizer.PEM_BEGIN_REGEX.lastIndex = 0;
        let begin = PEMPrivateKeyRecognizer.PEM_BEGIN_REGEX.exec(normalizedText);
        while (begin !== null) {
            PEMPrivateKeyRecognizer.PEM_END_REGEX.lastIndex = begin.index + begin[0].length;
            const end = PEMPrivateKeyRecognizer.PEM_END_REGEX.exec(normalizedText);
            if (end === null) {
                break; // No END after this BEGIN means no later BEGIN has one either -> strict O(n)
            }
            const blockEnd = end.index + end[0].length;
            candidates.push(makeCredentialCandidate(this, begin.index, blockEnd, PEMPrivateKeyRecognizer.BASE_SCORE));
            PEMPrivateKeyRecognizer.PEM_BEGIN_REGEX.lastIndex = blockEnd;
            begin = PEMPrivateKeyRecognizer.PEM_BEGIN_REGEX.exec(normalizedText);
        }
        return candidates;
    }
}
