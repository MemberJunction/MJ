/**
 * Built-in Stage-1 linear-time credential & cryptographic secret recognizers
 * (`API_KEY`, `JWT`, `BEARER_TOKEN`, `PEM_PRIVATE_KEY`).
 */

import type { PIIEntityType } from '../types.js';
import type { IPIIRecognizer, PIIRawCandidate } from './IPIIRecognizer.js';

const MIN_JWT_SEGMENT_LENGTH = 11; // Minimum length of a valid base64url-encoded JSON JWT header/payload (`eyJ...`)
const MIN_JWT_SIGNATURE_LENGTH = 8; // Minimum length of a JWT signature segment
const MIN_BEARER_TOKEN_LENGTH = 8; // Minimum token length after HTTP `Bearer ` prefix
const MIN_MIXED_CASE_ALPHA_TOKEN_LENGTH = 12; // Shortest purely alphabetic mixed-case string treated as high-entropy token
const MIN_MIXED_CASE_TRANSITIONS = 3; // Case flips separating random alpha tokens (`aBcDeFgHiJkL`) from camelCase/TitleCase prose
const AUTH_HEADER_LOOKBEHIND_CHARS = 32; // Window directly preceding `Bearer ` to detect `Authorization:` header syntax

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
        /\b(?:sk-proj-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|mj_sk_[A-Za-z0-9_-]{12,})\b/g;
    private static readonly BASE_SCORE = 0.96; // High-entropy known vendor key prefix

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        APIKeyRecognizer.KNOWN_API_KEY_REGEX.lastIndex = 0;
        let match = APIKeyRecognizer.KNOWN_API_KEY_REGEX.exec(normalizedText);
        while (match !== null) {
            candidates.push(makeCredentialCandidate(this, match.index, match.index + match[0].length, APIKeyRecognizer.BASE_SCORE));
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        if (!normalizedText.includes('eyJ')) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        JWTRecognizer.JWT_CANDIDATE_REGEX.lastIndex = 0;
        let match = JWTRecognizer.JWT_CANDIDATE_REGEX.exec(normalizedText);
        while (match !== null) {
            if (match[0].includes('.eyJ')) {
                this.extractJwtsFromToken(match[0], match.index, candidates);
            }
            match = JWTRecognizer.JWT_CANDIDATE_REGEX.exec(normalizedText);
        }
        return candidates;
    }

    private extractJwtsFromToken(token: string, tokenOffset: number, out: PIIRawCandidate[]): void {
        const segments = token.split('.');
        const segmentOffsets: number[] = [];
        let cursor = 0;
        for (const seg of segments) {
            segmentOffsets.push(cursor);
            cursor += seg.length + 1;
        }

        let i = 0;
        while (i + 2 < segments.length) {
            const headerStart = this.findHeaderStart(segments[i]);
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

    private findHeaderStart(segment: string): number {
        let idx = segment.indexOf('eyJ');
        while (idx >= 0) {
            if ((idx === 0 || segment[idx - 1] === '-') && segment.length - idx >= MIN_JWT_SEGMENT_LENGTH) {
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

    private static readonly BEARER_REGEX = /\b(Bearer[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;
    private static readonly AUTH_HEADER_PREFIX_REGEX = /(?:^|[\s,{["'(;-])authorization["']?\s*[:=]\s*["']?$/i;
    private static readonly HIGH_CONFIDENCE_SCORE = 0.96; // Explicit HTTP Bearer credential with token structure or Authorization header
    private static readonly PROSE_WORD_SCORE = 0.30; // Purely alphabetic dictionary-like word without Authorization header (below all profile thresholds)

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        BearerTokenRecognizer.BEARER_REGEX.lastIndex = 0;
        let match = BearerTokenRecognizer.BEARER_REGEX.exec(normalizedText);
        while (match !== null) {
            const tokenStart = match.index + match[1].length;
            let rawToken = match[2];
            while (rawToken.endsWith('.')) {
                rawToken = rawToken.slice(0, -1);
            }
            if (rawToken.length >= MIN_BEARER_TOKEN_LENGTH) {
                const tokenEnd = tokenStart + rawToken.length;
                const highConfidence =
                    this.isTokenLike(rawToken) || this.followsAuthorizationHeader(normalizedText, match.index);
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
            match = BearerTokenRecognizer.BEARER_REGEX.exec(normalizedText);
        }
        return candidates;
    }

    private followsAuthorizationHeader(text: string, bearerStart: number): boolean {
        const prefixStart = Math.max(0, bearerStart - AUTH_HEADER_LOOKBEHIND_CHARS);
        return BearerTokenRecognizer.AUTH_HEADER_PREFIX_REGEX.test(text.slice(prefixStart, bearerStart));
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
