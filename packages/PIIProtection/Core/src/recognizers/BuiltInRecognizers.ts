/**
 * Built-in Stage-1 deterministic PII and credential recognizers.
 *
 * Every recognizer runs in strict linear `O(n)` time (zero nested quantifiers,
 * zero catastrophic backtracking) so 100 KB hostile inputs finish in milliseconds.
 */

import { IsUnicodeDashCodeUnit } from '../normalizer/OffsetMappedNormalizer.js';
import type { PIIEntityType } from '../types.js';
import {
    IBAN_COUNTRY_LENGTHS,
    VALID_EIN_PREFIXES,
    ValidateCreditCardDigits,
    ValidateIBAN,
    ValidateIPv4,
    ValidateIPv6,
    ValidateUSEIN,
    ValidateUSITIN,
    ValidateUSSSN,
} from './Checksums.js';
import { DEFAULT_NEGATIVE_CONTEXT_WORDS } from './ContextBooster.js';
import {
    APIKeyRecognizer,
    BearerTokenRecognizer,
    JWTRecognizer,
    PEMPrivateKeyRecognizer,
} from './CredentialRecognizers.js';
import type {
    DocumentDigitRunIndex,
    IPIIRecognizer,
    PIIRawCandidate,
    PIIRecognizerContext,
} from './IPIIRecognizer.js';
import {
    FindJsonEscapeRetryOffset,
    HasJsonEscapeBefore,
    HasStrippedZeroWidthBefore,
    HasSyntheticLeftBoundary,
} from './TokenBoundaries.js';

const MAX_EMAIL_LOCAL_LENGTH = 64; // RFC 5321 maximum email local-part length
const MAX_EMAIL_DOMAIN_LENGTH = 253; // RFC 1035 maximum DNS domain name length
const MAX_EMAIL_LABEL_LENGTH = 63; // RFC 1035 maximum single DNS label length
const MIN_TLD_LENGTH = 2; // Shortest valid IANA top-level domain length
const MAX_TLD_LENGTH = 24; // Longest practical top-level domain length
const MIN_CREDIT_CARD_DIGITS = 13; // Shortest valid Visa/PAN length
const MAX_CREDIT_CARD_DIGITS = 19; // ISO/IEC 7812 maximum PAN length
const MAX_CREDIT_CARD_GROUPS = 6; // Real formatted PANs use at most 5 groups (e.g. 4-4-4-4-3); 6 bounds adversarial single-digit floods
const CMS_NPI_PREFIX_LUHN_SUM = 24; // Constant Luhn weighted sum of the fixed '80840' CMS NPI prefix (8 + 0 + 8 + 8 + 0)

const EIN_PREFIX_LUT = new Uint8Array(100);
for (const prefix of VALID_EIN_PREFIXES) {
    EIN_PREFIX_LUT[Number(prefix)] = 1;
}

const UNICODE_LETTER_REGEX = /^\p{L}$/u;
const UNICODE_DIGIT_REGEX = /^\p{N}$/u;
const UNICODE_COMBINING_MARK_REGEX = /^\p{M}$/u;

const IGNORED_AT_DIRECTIVES: readonly string[] = [
    'lookup:',
    'parent:',
    'file:',
    'media',
    'import',
    'keyframes',
    'font-face',
    'supports',
    'layer',
    'charset',
    'page',
    'namespace',
];

function isAsciiDigit(code: number): boolean {
    return code >= 0x30 && code <= 0x39;
}

function isAsciiLetter(code: number): boolean {
    return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isAsciiAlnum(code: number): boolean {
    return isAsciiDigit(code) || isAsciiLetter(code);
}

function isAsciiEmailAtextSpecial(code: number): boolean {
    return (
        code === 0x21 || // !
        code === 0x23 || // #
        code === 0x24 || // $
        code === 0x25 || // %
        code === 0x26 || // &
        code === 0x2a || // *
        code === 0x2b || // +
        code === 0x2d || // -
        code === 0x2e || // .
        code === 0x5e || // ^
        code === 0x5f || // _
        code === 0x7e // ~
    );
}

/** Reads the UTF-16 code point slice starting at `pos`, keeping surrogate pairs intact. */
function readCharAt(text: string, pos: number): { Slice: string; Length: number; Code: number } {
    const code = text.charCodeAt(pos);
    if (code >= 0xd800 && code <= 0xdbff && pos + 1 < text.length) {
        const low = text.charCodeAt(pos + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
            return { Slice: text.slice(pos, pos + 2), Length: 2, Code: code };
        }
    }
    return { Slice: text[pos], Length: 1, Code: code };
}

/** Reads the UTF-16 code point slice ending immediately before `endPos`, keeping surrogate pairs intact. */
function readCharBefore(text: string, endPos: number): { Start: number; Slice: string; Code: number } {
    const lastIdx = endPos - 1;
    const code = text.charCodeAt(lastIdx);
    if (code >= 0xdc00 && code <= 0xdfff && lastIdx > 0) {
        const high = text.charCodeAt(lastIdx - 1);
        if (high >= 0xd800 && high <= 0xdbff) {
            return { Start: lastIdx - 1, Slice: text.slice(lastIdx - 1, endPos), Code: high };
        }
    }
    return { Start: lastIdx, Slice: text[lastIdx], Code: code };
}

function isUnicodeWordChar(slice: string): boolean {
    return (
        UNICODE_LETTER_REGEX.test(slice) ||
        UNICODE_DIGIT_REGEX.test(slice) ||
        UNICODE_COMBINING_MARK_REGEX.test(slice)
    );
}

function isUnicodeLabelStartChar(slice: string): boolean {
    return UNICODE_LETTER_REGEX.test(slice) || UNICODE_DIGIT_REGEX.test(slice);
}

function isUnicodeLetterOrMarkChar(slice: string): boolean {
    return UNICODE_LETTER_REGEX.test(slice) || UNICODE_COMBINING_MARK_REGEX.test(slice);
}

function isEmailWordAt(text: string, pos: number): boolean {
    const code = text.charCodeAt(pos);
    if (code < 0x80) {
        return isAsciiAlnum(code);
    }
    return isUnicodeWordChar(readCharAt(text, pos).Slice);
}

function isEmailWordBefore(text: string, endPos: number): boolean {
    const code = text.charCodeAt(endPos - 1);
    if (code < 0x80) {
        return isAsciiAlnum(code);
    }
    return isUnicodeWordChar(readCharBefore(text, endPos).Slice);
}

function isHexOrColon(code: number): boolean {
    return (
        isAsciiDigit(code) ||
        (code >= 0x41 && code <= 0x46) ||
        (code >= 0x61 && code <= 0x66) ||
        code === 0x3a
    );
}

function isOriginalUnicodeDash(pos: number, context?: PIIRecognizerContext): boolean {
    const mapping = context?.NormalizedMapping;
    if (!mapping || mapping.IsIdentity || !mapping.OriginalIndexMap) {
        return false;
    }
    if (pos < 0 || pos >= mapping.NormalizedText.length) {
        return false;
    }
    const origIdx = mapping.OriginalIndexMap[pos];
    return IsUnicodeDashCodeUnit(mapping.OriginalText.charCodeAt(origIdx));
}

function isOriginalEmOrEnDash(pos: number, context?: PIIRecognizerContext): boolean {
    const mapping = context?.NormalizedMapping;
    if (!mapping || mapping.IsIdentity || !mapping.OriginalIndexMap) {
        return false;
    }
    if (pos < 0 || pos >= mapping.NormalizedText.length) {
        return false;
    }
    const code = mapping.OriginalText.charCodeAt(mapping.OriginalIndexMap[pos]);
    return code >= 0x2013 && code <= 0x2015;
}

/** Rejects a preceding `-` only when it continues a numeric identifier (a digit on its far side). */
function isLeftNumericHyphen(text: string, start: number, context?: PIIRecognizerContext): boolean {
    if (start < 2 || text.charCodeAt(start - 1) !== 0x2d) {
        return false;
    }
    if (isOriginalEmOrEnDash(start - 1, context) || HasJsonEscapeBefore(text, start - 1)) {
        return false;
    }
    return isAsciiDigit(text.charCodeAt(start - 2));
}

/** Rejects a following `-` only when it continues a numeric identifier (a digit on its far side). */
function isRightNumericHyphen(text: string, end: number, context?: PIIRecognizerContext): boolean {
    if (end + 1 >= text.length || text.charCodeAt(end) !== 0x2d) {
        return false;
    }
    if (isOriginalEmOrEnDash(end, context)) {
        return false;
    }
    return isAsciiDigit(text.charCodeAt(end + 1));
}

function hasCleanTokenBoundaries(
    text: string,
    start: number,
    end: number,
    forbidAdjacentHyphen: boolean,
    context?: PIIRecognizerContext
): boolean {
    if (start > 0 && !HasSyntheticLeftBoundary(text, start, context)) {
        const prev = text.charCodeAt(start - 1);
        if (isAsciiAlnum(prev) || (forbidAdjacentHyphen && isLeftNumericHyphen(text, start, context))) {
            return false;
        }
    }
    if (end < text.length && !HasStrippedZeroWidthBefore(end, context)) {
        const next = text.charCodeAt(end);
        if (isAsciiAlnum(next) || (forbidAdjacentHyphen && isRightNumericHyphen(text, end, context))) {
            return false;
        }
    }
    return true;
}

/**
 * Computes or retrieves the cached single-pass index of maximal 9-, 10-, and 11-digit ASCII runs
 * plus the document's 26-bit ASCII letter mask so all digit-run recognizers share one linear `O(n)` scan.
 */
export function GetOrBuildDigitRunIndex(
    text: string,
    context?: PIIRecognizerContext
): DocumentDigitRunIndex {
    if (context?.DigitRunIndex && context.DigitRunIndex.Text === text) {
        return context.DigitRunIndex;
    }
    const starts9: number[] = [];
    const starts10: number[] = [];
    const starts11: number[] = [];
    let asciiLetterMask = 0;
    const len = text.length;
    const mayHaveBackslash = context?.HasBackslash !== false;
    let i = 0;
    while (i < len) {
        const c = text.charCodeAt(i);
        if (c >= 0x30 && c <= 0x39) {
            const start = i;
            i++;
            while (i < len) {
                const d = text.charCodeAt(i);
                if (d < 0x30 || d > 0x39) {
                    break;
                }
                if (mayHaveBackslash && i - start <= 4 && HasJsonEscapeBefore(text, i)) {
                    break;
                }
                i++;
            }
            const runLen = i - start;
            if (runLen === 9) {
                starts9.push(start);
            } else if (runLen === 10) {
                starts10.push(start);
            } else if (runLen === 11) {
                starts11.push(start);
            }
            continue;
        }
        if (c >= 0x61 && c <= 0x7a) {
            asciiLetterMask |= 1 << (c - 0x61);
        } else if (c >= 0x41 && c <= 0x5a) {
            asciiLetterMask |= 1 << (c - 0x41);
        }
        i++;
    }
    const index: DocumentDigitRunIndex = {
        Text: text,
        Starts9: starts9,
        Starts10: starts10,
        Starts11: starts11,
        AsciiLetterMask: asciiLetterMask,
    };
    if (context) {
        context.DigitRunIndex = index;
    }
    return index;
}

/**
 * Returns `false` when a candidate with `(baseScore, boostDelta, positiveWords)` mathematically
 * cannot reach `context.MinSurvivingScore` (either because even maximum boost falls short or
 * because no positive context word can match anywhere in the document).
 */
function canCandidateReachThreshold(
    baseScore: number,
    boostDelta: number,
    positiveWords: readonly string[],
    context?: PIIRecognizerContext
): boolean {
    const minScore = context?.MinSurvivingScore;
    if (minScore === undefined || baseScore >= minScore) {
        return true;
    }
    const maxAchievable = Math.min(1, Math.round((baseScore + Math.max(0, boostDelta)) * 10_000) / 10_000);
    if (maxAchievable < minScore || boostDelta <= 0 || positiveWords.length === 0) {
        return false;
    }
    return context?.CanMatchPositiveContext ? context.CanMatchPositiveContext(positiveWords) : true;
}

/** Zero-allocation SSA SSN validation on 9 contiguous ASCII digits starting at `start`. */
function isValidUSSSNAt(text: string, start: number): boolean {
    const area =
        (text.charCodeAt(start) - 0x30) * 100 +
        (text.charCodeAt(start + 1) - 0x30) * 10 +
        (text.charCodeAt(start + 2) - 0x30);
    if (area === 0 || area === 666 || area >= 900) {
        return false;
    }
    const group = (text.charCodeAt(start + 3) - 0x30) * 10 + (text.charCodeAt(start + 4) - 0x30);
    if (group === 0) {
        return false;
    }
    return (
        text.charCodeAt(start + 5) !== 0x30 ||
        text.charCodeAt(start + 6) !== 0x30 ||
        text.charCodeAt(start + 7) !== 0x30 ||
        text.charCodeAt(start + 8) !== 0x30
    );
}

/** Zero-allocation IRS ITIN validation on 9 contiguous ASCII digits starting at `start`. */
function isValidUSITINAt(text: string, start: number): boolean {
    if (text.charCodeAt(start) !== 0x39) {
        return false;
    }
    const group = (text.charCodeAt(start + 3) - 0x30) * 10 + (text.charCodeAt(start + 4) - 0x30);
    const validGroup =
        (group >= 50 && group <= 65) ||
        (group >= 70 && group <= 88) ||
        (group >= 90 && group <= 92) ||
        (group >= 94 && group <= 99);
    if (!validGroup) {
        return false;
    }
    return (
        text.charCodeAt(start + 5) !== 0x30 ||
        text.charCodeAt(start + 6) !== 0x30 ||
        text.charCodeAt(start + 7) !== 0x30 ||
        text.charCodeAt(start + 8) !== 0x30
    );
}

/** Zero-allocation IRS EIN campus-prefix validation on 9 contiguous ASCII digits starting at `start`. */
function isValidUSEINAt(text: string, start: number): boolean {
    const prefix = (text.charCodeAt(start) - 0x30) * 10 + (text.charCodeAt(start + 1) - 0x30);
    return EIN_PREFIX_LUT[prefix] === 1;
}

/** Zero-allocation US ABA routing validation on 9 contiguous ASCII digits starting at `start`. */
function isValidUSABARoutingAt(text: string, start: number): boolean {
    const d0 = text.charCodeAt(start) - 0x30;
    const d1 = text.charCodeAt(start + 1) - 0x30;
    const prefix = d0 * 10 + d1;
    const validPrefix =
        prefix <= 12 ||
        (prefix >= 21 && prefix <= 32) ||
        (prefix >= 61 && prefix <= 72) ||
        prefix === 80;
    if (!validPrefix) {
        return false;
    }
    const d2 = text.charCodeAt(start + 2) - 0x30;
    const d3 = text.charCodeAt(start + 3) - 0x30;
    const d4 = text.charCodeAt(start + 4) - 0x30;
    const d5 = text.charCodeAt(start + 5) - 0x30;
    const d6 = text.charCodeAt(start + 6) - 0x30;
    const d7 = text.charCodeAt(start + 7) - 0x30;
    const d8 = text.charCodeAt(start + 8) - 0x30;
    if ((d0 | d1 | d2 | d3 | d4 | d5 | d6 | d7 | d8) === 0) {
        return false;
    }
    const weightedSum = 3 * (d0 + d3 + d6) + 7 * (d1 + d4 + d7) + (d2 + d5 + d8);
    return weightedSum % 10 === 0;
}

/** Zero-allocation CMS NPI `80840`-prefixed Luhn validation on 10 contiguous ASCII digits starting at `start`. */
function isValidUSNPIAt(text: string, start: number): boolean {
    const first = text.charCodeAt(start);
    if (first !== 0x31 && first !== 0x32) {
        return false;
    }
    let sum = CMS_NPI_PREFIX_LUHN_SUM;
    for (let k = 0; k < 10; k++) {
        let d = text.charCodeAt(start + k) - 0x30;
        if ((k & 1) === 0) {
            d *= 2;
            if (d > 9) {
                d -= 9;
            }
        }
        sum += d;
    }
    return sum % 10 === 0;
}

/** Creates a candidate with recognizer metadata pre-filled. */
function makeCandidate(
    recognizer: IPIIRecognizer,
    start: number,
    end: number,
    baseScore: number,
    checksumValidated?: boolean,
    priorityOverride?: number
): PIIRawCandidate {
    return {
        Start: start,
        End: end,
        EntityType: recognizer.EntityType,
        BaseScore: baseScore,
        Priority: priorityOverride ?? recognizer.Priority,
        RecognizerName: recognizer.Name,
        ChecksumValidated: checksumValidated,
        PositiveContextWords: recognizer.PositiveContextWords,
        NegativeContextWords: recognizer.NegativeContextWords,
        ContextBoostDelta: recognizer.ContextBoostDelta,
        NegativeContextPenalty: recognizer.NegativeContextPenalty,
        SupersedesImmunity: recognizer.SupersedesImmunity,
    };
}

/** 1. US Social Security Number recognizer (formatted + context-gated bare 9-digit). */
export class USSSNRecognizer implements IPIIRecognizer {
    public readonly Name = 'USSSNRecognizer';
    public readonly EntityType: PIIEntityType = 'US_SSN';
    public readonly Priority = 75;
    public readonly PositiveContextWords: readonly string[] = [
        'ssn', 'ss#', 'social', 'social security', 'social security number', 'tin', 'taxpayer',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.45;
    public readonly NegativeContextPenalty = 0.35;

    private static readonly FORMATTED_SSN_REGEX = /(\d{3})([- ])\n?(\d{2})\2\n?(\d{4})/g;
    private static readonly FORMATTED_BASE_SCORE = 0.85; // High confidence for SSA-valid formatted AAA-GG-SSSS
    private static readonly BARE_BASE_SCORE = 0.40; // Context/Stage-2 gated for unformatted 9-digit numbers
    private static readonly BARE_PRIORITY = 45; // Lower priority than ABA routing / formatted IDs

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        if (canCandidateReachThreshold(USSSNRecognizer.FORMATTED_BASE_SCORE, 0.10, this.PositiveContextWords, context)) {
            USSSNRecognizer.FORMATTED_SSN_REGEX.lastIndex = 0;
            let match = USSSNRecognizer.FORMATTED_SSN_REGEX.exec(normalizedText);
            while (match !== null) {
                const start = match.index;
                const end = start + match[0].length;
                if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && ValidateUSSSN(match[0])) {
                    candidates.push({
                        ...makeCandidate(this, start, end, USSSNRecognizer.FORMATTED_BASE_SCORE, true),
                        ContextBoostDelta: 0.10,
                        NegativeContextPenalty: 0,
                    });
                }
                match = USSSNRecognizer.FORMATTED_SSN_REGEX.exec(normalizedText);
            }
        }

        if (canCandidateReachThreshold(USSSNRecognizer.BARE_BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            const starts9 = GetOrBuildDigitRunIndex(normalizedText, context).Starts9;
            for (let i = 0; i < starts9.length; i++) {
                const start = starts9[i];
                const end = start + 9;
                if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && isValidUSSSNAt(normalizedText, start)) {
                    candidates.push(
                        makeCandidate(this, start, end, USSSNRecognizer.BARE_BASE_SCORE, true, USSSNRecognizer.BARE_PRIORITY)
                    );
                }
            }
        }
        return candidates;
    }
}

/** 2. US Individual Taxpayer Identification Number (ITIN) recognizer (formatted + context-gated bare 9-digit). */
export class USITINRecognizer implements IPIIRecognizer {
    public readonly Name = 'USITINRecognizer';
    public readonly EntityType: PIIEntityType = 'US_ITIN';
    public readonly Priority = 74;
    public readonly PositiveContextWords: readonly string[] = ['itin', 'taxpayer', 'tax id', 'irs', 'tin'];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.45;
    public readonly NegativeContextPenalty = 0.35;

    private static readonly FORMATTED_ITIN_REGEX = /(9\d{2})([- ])\n?(\d{2})\2\n?(\d{4})/g;
    private static readonly FORMATTED_BASE_SCORE = 0.80; // High confidence for IRS middle-group-validated formatted ITIN
    private static readonly BARE_BASE_SCORE = 0.40; // Context/Stage-2 gated for unformatted 9-digit ITIN numbers
    private static readonly BARE_PRIORITY = 44; // Lower priority than ABA routing / formatted IDs

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        if (canCandidateReachThreshold(USITINRecognizer.FORMATTED_BASE_SCORE, 0.15, this.PositiveContextWords, context)) {
            USITINRecognizer.FORMATTED_ITIN_REGEX.lastIndex = 0;
            let match = USITINRecognizer.FORMATTED_ITIN_REGEX.exec(normalizedText);
            while (match !== null) {
                const start = match.index;
                const end = start + match[0].length;
                if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && ValidateUSITIN(match[0])) {
                    candidates.push({
                        ...makeCandidate(this, start, end, USITINRecognizer.FORMATTED_BASE_SCORE, true),
                        ContextBoostDelta: 0.15,
                        NegativeContextPenalty: 0,
                    });
                }
                match = USITINRecognizer.FORMATTED_ITIN_REGEX.exec(normalizedText);
            }
        }

        if (canCandidateReachThreshold(USITINRecognizer.BARE_BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            const starts9 = GetOrBuildDigitRunIndex(normalizedText, context).Starts9;
            for (let i = 0; i < starts9.length; i++) {
                const start = starts9[i];
                const end = start + 9;
                if (
                    normalizedText.charCodeAt(start) === 0x39 &&
                    hasCleanTokenBoundaries(normalizedText, start, end, true, context) &&
                    isValidUSITINAt(normalizedText, start)
                ) {
                    candidates.push(
                        makeCandidate(
                            this,
                            start,
                            end,
                            USITINRecognizer.BARE_BASE_SCORE,
                            true,
                            USITINRecognizer.BARE_PRIORITY
                        )
                    );
                }
            }
        }
        return candidates;
    }
}

/** 3. US Employer Identification Number (EIN) recognizer (formatted + context-gated bare 9-digit). */
export class USEINRecognizer implements IPIIRecognizer {
    public readonly Name = 'USEINRecognizer';
    public readonly EntityType: PIIEntityType = 'US_EIN';
    public readonly Priority = 60;
    public readonly PositiveContextWords: readonly string[] = [
        'ein', 'fein', 'tax id', 'employer', 'employer identification', 'irs', 'w9', 'w-9',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.38;
    public readonly NegativeContextPenalty = 0.25;

    private static readonly EIN_REGEX = /(\d{2})-(\d{7})/g;
    private static readonly BASE_SCORE = 0.50; // Context-boosted to 0.88 to prevent numeric ID collisions
    private static readonly BARE_BASE_SCORE = 0.40; // Context/Stage-2 gated for unformatted 9-digit EIN numbers
    private static readonly BARE_CONTEXT_BOOST_DELTA = 0.45; // Boosts labeled bare EINs to 0.85 matching bare SSN/ITIN
    private static readonly BARE_NEGATIVE_CONTEXT_PENALTY = 0.35; // Suppresses bare 9-digit order/invoice/ticket IDs below ambiguity floor
    private static readonly BARE_PRIORITY = 43; // Lower priority than bare SSN (45), bare ITIN (44), and ABA routing (64)
    private static readonly BARE_POSITIVE_CONTEXT_WORDS: readonly string[] = [
        'ein', 'fein', 'tax id', 'employer identification', 'employer tax', 'federal tax', 'irs', 'w9', 'w-9',
    ];

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        if (canCandidateReachThreshold(USEINRecognizer.BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            USEINRecognizer.EIN_REGEX.lastIndex = 0;
            let match = USEINRecognizer.EIN_REGEX.exec(normalizedText);
            while (match !== null) {
                const start = match.index;
                const end = start + match[0].length;
                if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && ValidateUSEIN(match[0])) {
                    candidates.push(makeCandidate(this, start, end, USEINRecognizer.BASE_SCORE, true));
                }
                match = USEINRecognizer.EIN_REGEX.exec(normalizedText);
            }
        }

        if (
            canCandidateReachThreshold(
                USEINRecognizer.BARE_BASE_SCORE,
                USEINRecognizer.BARE_CONTEXT_BOOST_DELTA,
                USEINRecognizer.BARE_POSITIVE_CONTEXT_WORDS,
                context
            )
        ) {
            const starts9 = GetOrBuildDigitRunIndex(normalizedText, context).Starts9;
            for (let i = 0; i < starts9.length; i++) {
                const start = starts9[i];
                const end = start + 9;
                if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && isValidUSEINAt(normalizedText, start)) {
                    candidates.push({
                        ...makeCandidate(
                            this,
                            start,
                            end,
                            USEINRecognizer.BARE_BASE_SCORE,
                            true,
                            USEINRecognizer.BARE_PRIORITY
                        ),
                        PositiveContextWords: USEINRecognizer.BARE_POSITIVE_CONTEXT_WORDS,
                        ContextBoostDelta: USEINRecognizer.BARE_CONTEXT_BOOST_DELTA,
                        NegativeContextPenalty: USEINRecognizer.BARE_NEGATIVE_CONTEXT_PENALTY,
                    });
                }
            }
        }
        return candidates;
    }
}

/** 4. Payment Card (Credit Card) linear-time recognizer with Luhn + IIN/BIN validation. */
export class CreditCardRecognizer implements IPIIRecognizer {
    public readonly Name = 'CreditCardRecognizer';
    public readonly EntityType: PIIEntityType = 'CREDIT_CARD';
    public readonly Priority = 85;
    public readonly PositiveContextWords: readonly string[] = [
        'card', 'credit', 'credit card', 'debit', 'visa', 'mastercard', 'amex', 'discover', 'pan', 'payment', 'billing',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.07;
    public readonly NegativeContextPenalty = 0.20;

    private static readonly BASE_SCORE = 0.92; // Luhn + IIN/BIN validated PAN

    private readonly groupStartsScratch = new Int32Array(MAX_CREDIT_CARD_GROUPS);
    private readonly groupEndsScratch = new Int32Array(MAX_CREDIT_CARD_GROUPS);
    private readonly candidateScratch = { Valid: false, End: 0, NextScanIndex: 0 };

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        const hasNormalizedMap = Boolean(context?.NormalizedMapping && !context.NormalizedMapping.IsIdentity);
        const mayHaveBackslash = context?.HasBackslash !== false;
        let i = 0;
        let lastAcceptedEnd = -1;
        while (i < normalizedText.length) {
            const c = normalizedText.charCodeAt(i);
            if (!isAsciiDigit(c)) {
                i++;
                continue;
            }
            // Major card BIN prefixes only begin with digits 2, 3, 4, 5, or 6; skip other digit runs immediately.
            const validStartDigit = c >= 0x32 && c <= 0x36;
            const joinedToLastCard =
                lastAcceptedEnd >= 0 &&
                i === lastAcceptedEnd + 1 &&
                normalizedText.charCodeAt(lastAcceptedEnd) === 0x2d;
            const leftSyntheticBreak =
                (hasNormalizedMap && HasStrippedZeroWidthBefore(i, context)) ||
                (mayHaveBackslash && HasJsonEscapeBefore(normalizedText, i));
            const leftBlocked =
                i > 0 &&
                !leftSyntheticBreak &&
                !joinedToLastCard &&
                (isAsciiAlnum(normalizedText.charCodeAt(i - 1)) || isLeftNumericHyphen(normalizedText, i, context));
            if (!validStartDigit || leftBlocked) {
                i++;
                while (
                    i < normalizedText.length &&
                    isAsciiDigit(normalizedText.charCodeAt(i)) &&
                    (!hasNormalizedMap || !HasStrippedZeroWidthBefore(i, context)) &&
                    (!mayHaveBackslash || !HasJsonEscapeBefore(normalizedText, i))
                ) {
                    i++;
                }
                continue;
            }
            this.readCardCandidateInto(normalizedText, i, hasNormalizedMap, context);
            if (this.candidateScratch.Valid) {
                const matchEnd = this.candidateScratch.End;
                candidates.push(makeCandidate(this, i, matchEnd, CreditCardRecognizer.BASE_SCORE, true));
                lastAcceptedEnd = matchEnd;
                i = matchEnd;
            } else {
                i = this.candidateScratch.NextScanIndex;
            }
        }
        return candidates;
    }

    private readCardCandidateInto(
        text: string,
        start: number,
        hasNormalizedMap: boolean,
        context?: PIIRecognizerContext
    ): void {
        let pos = start;
        let digitCount = 0;
        let groupCount = 0;
        let separator: number | null = null;
        let firstGroupEnd = -1;
        let firstGroupZeroWidthPos = -1;
        let candidateEnds: Array<{ End: number; DigitLength: number }> | null = null;

        while (pos < text.length && groupCount < MAX_CREDIT_CARD_GROUPS) {
            const groupStart = pos;
            const isFirstGroup = firstGroupEnd < 0;
            const scan = this.scanCardDigitGroup(text, groupStart, digitCount, isFirstGroup, hasNormalizedMap, context);
            pos = scan.End;
            if (isFirstGroup) {
                firstGroupEnd = pos;
                if (scan.FirstZeroWidthPos > start) {
                    firstGroupZeroWidthPos = scan.FirstZeroWidthPos;
                }
            }
            const groupLen = pos - groupStart;
            if (groupLen === 0) {
                break;
            }
            const newDigitCount = digitCount + groupLen;
            if (newDigitCount > MAX_CREDIT_CARD_DIGITS) {
                break;
            }
            this.groupStartsScratch[groupCount] = groupStart;
            this.groupEndsScratch[groupCount] = pos;
            groupCount++;
            digitCount = newDigitCount;

            const rightBoundaryOk =
                pos >= text.length ||
                (hasNormalizedMap && HasStrippedZeroWidthBefore(pos, context)) ||
                !isAsciiAlnum(text.charCodeAt(pos));
            if (digitCount >= MIN_CREDIT_CARD_DIGITS && rightBoundaryOk) {
                candidateEnds ??= [];
                candidateEnds.push({ End: pos, DigitLength: digitCount });
            }
            if (digitCount === MAX_CREDIT_CARD_DIGITS || pos >= text.length) {
                break;
            }
            const sepCode = text.charCodeAt(pos);
            if (sepCode !== 0x20 && sepCode !== 0x2d) {
                break;
            }
            if (separator === null) {
                separator = sepCode;
            } else if (separator !== sepCode) {
                break;
            }
            let nextPos = pos + 1;
            if (nextPos < text.length && text.charCodeAt(nextPos) === 0x0a) {
                nextPos++;
            }
            if (nextPos >= text.length || !isAsciiDigit(text.charCodeAt(nextPos))) {
                break;
            }
            pos = nextPos;
        }

        if (candidateEnds !== null) {
            const digits = this.assembleCardDigits(text, groupCount);
            const matchedEnd = this.findFirstValidCardEnd(digits, candidateEnds);
            if (matchedEnd !== null) {
                this.candidateScratch.Valid = true;
                this.candidateScratch.End = matchedEnd;
                this.candidateScratch.NextScanIndex = matchedEnd;
                return;
            }
        }
        // If a valid 13-19 digit PAN is followed directly by a zero-width separator and more digits
        // (e.g. `4111111111111111\u200b5500000000000004`), validate the prefix up to that first ZW boundary.
        const firstZwLen = firstGroupZeroWidthPos - start;
        if (firstZwLen >= MIN_CREDIT_CARD_DIGITS && firstZwLen <= MAX_CREDIT_CARD_DIGITS) {
            if (ValidateCreditCardDigits(text.slice(start, firstGroupZeroWidthPos))) {
                this.candidateScratch.Valid = true;
                this.candidateScratch.End = firstGroupZeroWidthPos;
                this.candidateScratch.NextScanIndex = firstGroupZeroWidthPos;
                return;
            }
        }
        // Resume at the first stripped zero-width boundary inside the first digit group (if any) so
        // preceding digits like `5512\u200b4111...` retry at `4111...` while keeping obfuscated PANs joined.
        const fallbackNext = firstGroupZeroWidthPos > start ? firstGroupZeroWidthPos : firstGroupEnd;
        this.candidateScratch.Valid = false;
        this.candidateScratch.End = start;
        this.candidateScratch.NextScanIndex = Math.max(fallbackNext, start + 1);
    }

    private scanCardDigitGroup(
        text: string,
        groupStart: number,
        priorDigits: number,
        isFirstGroup: boolean,
        hasNormalizedMap: boolean,
        context?: PIIRecognizerContext
    ): { End: number; FirstZeroWidthPos: number } {
        let pos = groupStart;
        let firstZeroWidthPos = -1;
        const maxCharsBeforeOverflow = MAX_CREDIT_CARD_DIGITS - priorDigits + 1;

        while (pos < text.length && isAsciiDigit(text.charCodeAt(pos))) {
            if (
                isFirstGroup &&
                hasNormalizedMap &&
                firstZeroWidthPos < 0 &&
                pos > groupStart &&
                HasStrippedZeroWidthBefore(pos, context)
            ) {
                firstZeroWidthPos = pos;
            }
            pos++;
            if (pos - groupStart >= maxCharsBeforeOverflow) {
                if (!isFirstGroup || firstZeroWidthPos >= 0) {
                    break;
                }
                while (pos < text.length && isAsciiDigit(text.charCodeAt(pos))) {
                    if (hasNormalizedMap && HasStrippedZeroWidthBefore(pos, context)) {
                        firstZeroWidthPos = pos;
                        break;
                    }
                    pos++;
                }
                break;
            }
        }
        return { End: pos, FirstZeroWidthPos: firstZeroWidthPos };
    }

    private assembleCardDigits(text: string, groupCount: number): string {
        if (groupCount === 1) {
            return text.slice(this.groupStartsScratch[0], this.groupEndsScratch[0]);
        }
        let digits = '';
        for (let k = 0; k < groupCount; k++) {
            digits += text.slice(this.groupStartsScratch[k], this.groupEndsScratch[k]);
        }
        return digits;
    }

    private findFirstValidCardEnd(
        digits: string,
        candidates: readonly { End: number; DigitLength: number }[] | null
    ): number | null {
        if (candidates === null) {
            return null;
        }
        for (let k = 0; k < candidates.length; k++) {
            const cand = candidates[k];
            const sliceDigits = cand.DigitLength === digits.length ? digits : digits.slice(0, cand.DigitLength);
            if (ValidateCreditCardDigits(sliceDigits)) {
                return cand.End;
            }
        }
        return null;
    }
}

/** 5. IBAN recognizer with ISO-3166 country length table and ISO-7064 Mod-97-10 validation. */
export class IBANRecognizer implements IPIIRecognizer {
    public readonly Name = 'IBANRecognizer';
    public readonly EntityType: PIIEntityType = 'IBAN_CODE';
    public readonly Priority = 88;
    public readonly PositiveContextWords: readonly string[] = ['iban', 'bank', 'account', 'swift', 'bic', 'sepa', 'wire'];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.04;
    public readonly NegativeContextPenalty = 0.10;

    private static readonly BASE_SCORE = 0.95; // ISO-7064 mod-97 + country-length validated IBAN

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        let i = 0;
        while (i <= normalizedText.length - 15) {
            const c0 = normalizedText.charCodeAt(i);
            const c1 = normalizedText.charCodeAt(i + 1);
            const c2 = normalizedText.charCodeAt(i + 2);
            const c3 = normalizedText.charCodeAt(i + 3);
            const isHeader =
                c0 >= 0x41 && c0 <= 0x5a &&
                c1 >= 0x41 && c1 <= 0x5a &&
                isAsciiDigit(c2) &&
                isAsciiDigit(c3);

            const leftBlocked =
                i > 0 &&
                !HasSyntheticLeftBoundary(normalizedText, i, context) &&
                isAsciiAlnum(normalizedText.charCodeAt(i - 1));
            if (!isHeader || leftBlocked) {
                i++;
                continue;
            }
            const country = normalizedText.slice(i, i + 2);
            const expectedLen = IBAN_COUNTRY_LENGTHS[country];
            if (expectedLen === undefined) {
                i++;
                continue;
            }
            const end = this.readIBANEnd(normalizedText, i, expectedLen);
            const rightBoundaryOk =
                end >= normalizedText.length ||
                HasStrippedZeroWidthBefore(end, context) ||
                !isAsciiAlnum(normalizedText.charCodeAt(end));
            if (end > i && rightBoundaryOk) {
                const candidate = normalizedText.slice(i, end);
                if (ValidateIBAN(candidate)) {
                    candidates.push(makeCandidate(this, i, end, IBANRecognizer.BASE_SCORE, true));
                    i = end;
                    continue;
                }
            }
            i++;
        }
        return candidates;
    }

    private readIBANEnd(text: string, start: number, expectedLen: number): number {
        let pos = start;
        let alnumCount = 0;
        let lastWasSep = false;
        while (pos < text.length && alnumCount < expectedLen) {
            const code = text.charCodeAt(pos);
            if (isAsciiAlnum(code)) {
                alnumCount++;
                lastWasSep = false;
                pos++;
            } else if ((code === 0x20 || code === 0x2d) && !lastWasSep && alnumCount > 0) {
                lastWasSep = true;
                pos++;
            } else {
                break;
            }
        }
        return alnumCount === expectedLen ? pos : -1;
    }
}

/** 6. US CMS National Provider Identifier (NPI) recognizer (`80840`-prefixed Luhn). */
export class USNPIRecognizer implements IPIIRecognizer {
    public readonly Name = 'USNPIRecognizer';
    public readonly EntityType: PIIEntityType = 'US_NPI';
    public readonly Priority = 65;
    public readonly PositiveContextWords: readonly string[] = [
        'npi', 'provider', 'cms', 'prescriber', 'physician', 'clinician', 'medicare', 'medicaid',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.40;
    public readonly NegativeContextPenalty = 0.25;

    private static readonly BASE_SCORE = 0.55; // Below 0.70 threshold unless boosted by clinical/provider context

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        if (!canCandidateReachThreshold(USNPIRecognizer.BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        const starts10 = GetOrBuildDigitRunIndex(normalizedText, context).Starts10;
        for (let i = 0; i < starts10.length; i++) {
            const start = starts10[i];
            const end = start + 10;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && isValidUSNPIAt(normalizedText, start)) {
                candidates.push(makeCandidate(this, start, end, USNPIRecognizer.BASE_SCORE, true));
            }
        }
        return candidates;
    }
}

/** 7. US ABA Routing Number recognizer (Federal Reserve prefix + weighted checksum). */
export class USABARoutingRecognizer implements IPIIRecognizer {
    public readonly Name = 'USABARoutingRecognizer';
    public readonly EntityType: PIIEntityType = 'US_ABA_ROUTING';
    public readonly Priority = 64;
    public readonly PositiveContextWords: readonly string[] = [
        'routing', 'aba', 'ach', 'wire', 'bank', 'transit', 'direct deposit', 'routing number',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.37;
    public readonly NegativeContextPenalty = 0.25;

    private static readonly BASE_SCORE = 0.55; // Context-boosted to 0.92 with banking/routing terms

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        if (!canCandidateReachThreshold(USABARoutingRecognizer.BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        const starts9 = GetOrBuildDigitRunIndex(normalizedText, context).Starts9;
        for (let i = 0; i < starts9.length; i++) {
            const start = starts9[i];
            const end = start + 9;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true, context) && isValidUSABARoutingAt(normalizedText, start)) {
                candidates.push(makeCandidate(this, start, end, USABARoutingRecognizer.BASE_SCORE, true));
            }
        }
        return candidates;
    }
}

/** 8. Linear-time RFC-5322 practical Email Address recognizer. */
export class EmailAddressRecognizer implements IPIIRecognizer {
    public readonly Name = 'EmailAddressRecognizer';
    public readonly EntityType: PIIEntityType = 'EMAIL_ADDRESS';
    public readonly Priority = 80;
    public readonly PositiveContextWords: readonly string[] = ['email', 'e-mail', 'mail', 'contact', 'mailto', 'inbox', 'reply'];
    public readonly NegativeContextWords: readonly string[] = [];
    public readonly ContextBoostDelta = 0.07;
    public readonly NegativeContextPenalty = 0;

    private static readonly BASE_SCORE = 0.90; // High precision RFC-5322 email scanner

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        const hasNormalizedMap = Boolean(context?.NormalizedMapping && !context.NormalizedMapping.IsIdentity);
        const mayHaveBackslash = context?.HasBackslash !== false;
        let searchFrom = 0;
        let lastMatchEnd = 0;
        while (searchFrom < normalizedText.length) {
            const atIdx = normalizedText.indexOf('@', searchFrom);
            if (atIdx < 0) {
                break;
            }
            if (this.isIgnoredDirective(normalizedText, atIdx, context, hasNormalizedMap, mayHaveBackslash)) {
                searchFrom = atIdx + 1;
                continue;
            }
            const localStart = this.findLocalPartStart(
                normalizedText,
                atIdx,
                context,
                lastMatchEnd,
                hasNormalizedMap,
                mayHaveBackslash
            );
            const domainEnd = this.findDomainEnd(normalizedText, atIdx, context, hasNormalizedMap);
            if (
                localStart >= 0 &&
                domainEnd > atIdx + 1 &&
                this.isValidLocalAndDomainRange(normalizedText, localStart, atIdx, domainEnd)
            ) {
                candidates.push(makeCandidate(this, localStart, domainEnd, EmailAddressRecognizer.BASE_SCORE, false));
                searchFrom = domainEnd;
                lastMatchEnd = domainEnd;
                continue;
            }
            searchFrom = atIdx + 1;
        }
        return candidates;
    }

    private isIgnoredDirective(
        text: string,
        atIdx: number,
        context: PIIRecognizerContext | undefined,
        hasNormalizedMap: boolean,
        hasBackslash: boolean
    ): boolean {
        if (atIdx > 0 && (!hasBackslash || !HasJsonEscapeBefore(text, atIdx))) {
            const prevCode = text.charCodeAt(atIdx - 1);
            if (prevCode < 0x80) {
                const prevIsUnicodeDash =
                    hasNormalizedMap && prevCode === 0x2d && isOriginalUnicodeDash(atIdx - 1, context);
                if ((isAsciiAlnum(prevCode) || isAsciiEmailAtextSpecial(prevCode)) && !prevIsUnicodeDash) {
                    return false;
                }
            } else if (isUnicodeWordChar(readCharBefore(text, atIdx).Slice)) {
                return false;
            }
        }
        const after = text.slice(atIdx + 1, atIdx + 16).toLowerCase();
        for (const directive of IGNORED_AT_DIRECTIVES) {
            if (!after.startsWith(directive)) {
                continue;
            }
            if (directive.endsWith(':')) {
                return true;
            }
            const boundaryPos = atIdx + 1 + directive.length;
            if (boundaryPos >= text.length) {
                return true;
            }
            const boundaryCode = text.charCodeAt(boundaryPos);
            if (!isAsciiAlnum(boundaryCode) && boundaryCode !== 0x2d) {
                return true;
            }
        }
        return false;
    }

    private isInteriorApostrophe(text: string, apoIdx: number, atIdx: number, hasBackslash: boolean): boolean {
        if (apoIdx <= 0 || apoIdx + 1 >= atIdx || (hasBackslash && HasJsonEscapeBefore(text, apoIdx))) {
            return false;
        }
        return isEmailWordBefore(text, apoIdx) && isEmailWordAt(text, apoIdx + 1);
    }

    private findLocalPartStart(
        text: string,
        atIdx: number,
        context: PIIRecognizerContext | undefined,
        lastMatchEnd: number,
        hasNormalizedMap: boolean,
        hasBackslash: boolean
    ): number {
        const minStart = Math.max(lastMatchEnd, atIdx - MAX_EMAIL_LOCAL_LENGTH);
        let pos = atIdx;
        while (pos > minStart) {
            if (hasBackslash && HasJsonEscapeBefore(text, pos)) {
                break;
            }
            const code = text.charCodeAt(pos - 1);
            if (code < 0x80) {
                const charIdx = pos - 1;
                if (hasNormalizedMap && code === 0x2d && isOriginalUnicodeDash(charIdx, context)) {
                    break;
                }
                if (code === 0x27) {
                    if (!this.isInteriorApostrophe(text, charIdx, atIdx, hasBackslash)) {
                        break;
                    }
                    pos = charIdx;
                    continue;
                }
                if (!isAsciiAlnum(code) && !isAsciiEmailAtextSpecial(code)) {
                    break;
                }
                // Stop at consecutive dots ('..') so preceding prose like `Email...jane.doe@example.com` is excluded
                if (code === 0x2e && pos < atIdx && text.charCodeAt(pos) === 0x2e) {
                    break;
                }
                pos = charIdx;
            } else {
                const prev = readCharBefore(text, pos);
                if (prev.Start < minStart || !isUnicodeWordChar(prev.Slice)) {
                    break;
                }
                pos = prev.Start;
            }
        }
        // When directly adjacent to a previously matched email joined by hyphen(s) (e.g. `a@b.co-c@d.co`), skip the delimiter
        if (lastMatchEnd > 0 && pos === lastMatchEnd) {
            while (pos < atIdx && text.charCodeAt(pos) === 0x2d) {
                pos++;
            }
        }
        return this.trimLeadingLocalChars(text, pos, atIdx);
    }

    /** Trims leading dots, surrounding quotes, or orphaned combining marks from the local-part start. */
    private trimLeadingLocalChars(text: string, startPos: number, atIdx: number): number {
        let start = startPos;
        while (start < atIdx) {
            const code = text.charCodeAt(start);
            if (code < 0x80) {
                if (code === 0x2e || code === 0x27 || code === 0x60 || code === 0x2a) {
                    start++;
                } else {
                    break;
                }
            } else {
                const ch = readCharAt(text, start);
                if (UNICODE_COMBINING_MARK_REGEX.test(ch.Slice)) {
                    start += ch.Length;
                } else {
                    break;
                }
            }
        }
        return start < atIdx ? start : -1;
    }

    /**
     * Scans forward from `atIdx + 1` in strict linear time and returns the end offset of the
     * longest valid DNS/IDN domain prefix (stopping at empty/invalid labels, stripping trailing
     * hyphens, dropping trailing non-TLD labels, and honoring stripped zero-width TLD boundaries).
     */
    private findDomainEnd(
        text: string,
        atIdx: number,
        context: PIIRecognizerContext | undefined,
        hasNormalizedMap: boolean
    ): number {
        const domainStart = atIdx + 1;
        const maxEnd = Math.min(text.length, domainStart + MAX_EMAIL_DOMAIN_LENGTH);
        let pos = domainStart;
        let labelCount = 0;
        let bestEnd = -1;
        const scanned = {
            End: domainStart,
            FirstHyphenPos: -1,
            AllLetters: true,
            AllLettersBeforeHyphen: true,
            HasLetter: false,
            HasLetterBeforeHyphen: false,
            HasTrailingHyphen: false,
            ZeroWidthTldEnd: -1,
            AsciiLetterPrefixEnd: domainStart,
            HasNonAsciiAfterAsciiPrefix: false,
        };

        while (pos < maxEnd) {
            const labelStart = pos;
            if (!this.isValidLabelStart(text, labelStart)) {
                break;
            }
            this.scanDomainLabelInto(
                text,
                labelStart,
                maxEnd,
                domainStart,
                labelCount,
                context,
                hasNormalizedMap,
                scanned
            );
            pos = scanned.End;
            const hitMaxDomainCut =
                pos < text.length &&
                (!hasNormalizedMap || !HasStrippedZeroWidthBefore(pos, context)) &&
                isEmailWordAt(text, pos) &&
                pos + readCharAt(text, pos).Length > maxEnd;
            const labelTooLong = scanned.End - labelStart > MAX_EMAIL_LABEL_LENGTH || hitMaxDomainCut;

            if (labelCount >= 1) {
                const candidateEnd = !labelTooLong
                    ? this.extractValidTldPrefixEnd(domainStart, labelStart, scanned)
                    : this.extractNonAsciiSwitchTldEnd(domainStart, labelStart, scanned);
                if (candidateEnd > 0) {
                    bestEnd = candidateEnd;
                } else if (scanned.ZeroWidthTldEnd > 0) {
                    bestEnd = scanned.ZeroWidthTldEnd;
                }
            }
            if (labelTooLong || scanned.HasTrailingHyphen) {
                break;
            }
            labelCount++;
            if (pos < maxEnd && text.charCodeAt(pos) === 0x2e) {
                pos++;
            } else {
                break;
            }
        }
        return bestEnd;
    }

    private isValidLabelStart(text: string, pos: number): boolean {
        const code = text.charCodeAt(pos);
        if (code < 0x80) {
            return isAsciiAlnum(code);
        }
        return isUnicodeLabelStartChar(readCharAt(text, pos).Slice);
    }

    private isValidZeroWidthTldPrefix(
        domainStart: number,
        labelStart: number,
        endPos: number,
        allLetters: boolean,
        hasLetter: boolean,
        firstHyphenPos: number
    ): boolean {
        const tldLen = endPos - labelStart;
        return (
            firstHyphenPos < 0 &&
            allLetters &&
            hasLetter &&
            tldLen >= MIN_TLD_LENGTH &&
            tldLen <= MAX_TLD_LENGTH &&
            endPos - domainStart >= 4
        );
    }

    /**
     * Classifies a non-ASCII UTF-16 code point in a domain label without object allocation:
     * returns `0` to stop, `1`/`2` for letter (step length), `11`/`12` for combining mark (`10 + step`),
     * or `21`/`22` for Unicode digit (`20 + step`).
     */
    private classifyNonAsciiDomainChar(text: string, pos: number): number {
        const ch = readCharAt(text, pos);
        if (UNICODE_LETTER_REGEX.test(ch.Slice)) {
            return ch.Length;
        }
        if (UNICODE_COMBINING_MARK_REGEX.test(ch.Slice)) {
            return 10 + ch.Length;
        }
        if (UNICODE_DIGIT_REGEX.test(ch.Slice)) {
            return 20 + ch.Length;
        }
        return 0;
    }

    private scanDomainLabelInto(
        text: string,
        labelStart: number,
        maxEnd: number,
        domainStart: number,
        labelCount: number,
        context: PIIRecognizerContext | undefined,
        hasNormalizedMap: boolean,
        out: {
            End: number;
            FirstHyphenPos: number;
            AllLetters: boolean;
            AllLettersBeforeHyphen: boolean;
            HasLetter: boolean;
            HasLetterBeforeHyphen: boolean;
            HasTrailingHyphen: boolean;
            ZeroWidthTldEnd: number;
            AsciiLetterPrefixEnd: number;
            HasNonAsciiAfterAsciiPrefix: boolean;
        }
    ): void {
        let pos = labelStart;
        let firstHyphenPos = -1;
        let allLetters = true;
        let allLettersBeforeHyphen = true;
        let hasLetter = false;
        let hasLetterBeforeHyphen = false;
        let zeroWidthTldEnd = -1;
        let asciiLetterPrefixEnd = labelStart;
        let inAsciiLetterPrefix = true;
        let hasNonAsciiAfterAsciiPrefix = false;

        while (pos < maxEnd) {
            if (
                hasNormalizedMap &&
                labelCount >= 1 &&
                pos > labelStart &&
                HasStrippedZeroWidthBefore(pos, context) &&
                this.isValidZeroWidthTldPrefix(domainStart, labelStart, pos, allLetters, hasLetter, firstHyphenPos)
            ) {
                zeroWidthTldEnd = pos;
            }
            const code = text.charCodeAt(pos);
            if (code < 0x80) {
                if ((code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a)) {
                    hasLetter = true;
                    if (firstHyphenPos < 0) {
                        hasLetterBeforeHyphen = true;
                    }
                    if (inAsciiLetterPrefix) {
                        asciiLetterPrefixEnd = pos + 1;
                    }
                    pos++;
                } else if (code >= 0x30 && code <= 0x39) {
                    inAsciiLetterPrefix = false;
                    allLetters = false;
                    if (firstHyphenPos < 0) {
                        allLettersBeforeHyphen = false;
                    }
                    pos++;
                } else if (code === 0x2d && (!hasNormalizedMap || !isOriginalUnicodeDash(pos, context))) {
                    inAsciiLetterPrefix = false;
                    if (firstHyphenPos < 0) {
                        firstHyphenPos = pos;
                    }
                    allLetters = false;
                    pos++;
                } else {
                    break;
                }
            } else {
                const encoded = this.classifyNonAsciiDomainChar(text, pos);
                if (encoded === 0) {
                    break;
                }
                const step = encoded % 10;
                if (pos + step > maxEnd) {
                    break;
                }
                inAsciiLetterPrefix = false;
                if (asciiLetterPrefixEnd > labelStart && (encoded < 10 || encoded >= 20)) {
                    hasNonAsciiAfterAsciiPrefix = true;
                }
                if (encoded < 10) {
                    hasLetter = true;
                    if (firstHyphenPos < 0) {
                        hasLetterBeforeHyphen = true;
                    }
                } else if (encoded >= 20) {
                    allLetters = false;
                    if (firstHyphenPos < 0) {
                        allLettersBeforeHyphen = false;
                    }
                }
                pos += step;
            }
        }
        out.End = pos;
        out.FirstHyphenPos = firstHyphenPos;
        out.AllLetters = allLetters;
        out.AllLettersBeforeHyphen = allLettersBeforeHyphen;
        out.HasLetter = hasLetter;
        out.HasLetterBeforeHyphen = hasLetterBeforeHyphen;
        out.HasTrailingHyphen = pos > labelStart && text.charCodeAt(pos - 1) === 0x2d;
        out.ZeroWidthTldEnd = zeroWidthTldEnd;
        out.AsciiLetterPrefixEnd = asciiLetterPrefixEnd;
        out.HasNonAsciiAfterAsciiPrefix = hasNonAsciiAfterAsciiPrefix;
    }

    /**
     * When a candidate TLD label begins with a valid 2-24 char ASCII-letter run and switches to
     * non-ASCII text (either directly like `.com電話03-...` or after digits like `.com2024年`),
     * returns the end of that ASCII-letter run while leaving pure IDN TLDs (like `.рф`) untouched.
     */
    private extractNonAsciiSwitchTldEnd(
        domainStart: number,
        labelStart: number,
        scanned: {
            AsciiLetterPrefixEnd: number;
            HasNonAsciiAfterAsciiPrefix: boolean;
        }
    ): number {
        if (!scanned.HasNonAsciiAfterAsciiPrefix) {
            return -1;
        }
        const asciiPrefixLen = scanned.AsciiLetterPrefixEnd - labelStart;
        if (
            asciiPrefixLen >= MIN_TLD_LENGTH &&
            asciiPrefixLen <= MAX_TLD_LENGTH &&
            scanned.AsciiLetterPrefixEnd - domainStart >= 4
        ) {
            return scanned.AsciiLetterPrefixEnd;
        }
        return -1;
    }

    private extractValidTldPrefixEnd(
        domainStart: number,
        labelStart: number,
        scanned: {
            End: number;
            FirstHyphenPos: number;
            AllLetters: boolean;
            AllLettersBeforeHyphen: boolean;
            HasLetter: boolean;
            HasLetterBeforeHyphen: boolean;
            AsciiLetterPrefixEnd: number;
            HasNonAsciiAfterAsciiPrefix: boolean;
        }
    ): number {
        const nonAsciiSwitchEnd = this.extractNonAsciiSwitchTldEnd(domainStart, labelStart, scanned);
        if (nonAsciiSwitchEnd > 0) {
            return nonAsciiSwitchEnd;
        }
        const candidateEnd = scanned.FirstHyphenPos < 0 ? scanned.End : scanned.FirstHyphenPos;
        const lettersOnly = scanned.FirstHyphenPos < 0 ? scanned.AllLetters : scanned.AllLettersBeforeHyphen;
        const hasLetter = scanned.FirstHyphenPos < 0 ? scanned.HasLetter : scanned.HasLetterBeforeHyphen;
        const tldLen = candidateEnd - labelStart;
        if (
            lettersOnly &&
            hasLetter &&
            tldLen >= MIN_TLD_LENGTH &&
            tldLen <= MAX_TLD_LENGTH &&
            candidateEnd - domainStart >= 4
        ) {
            return candidateEnd;
        }
        return -1;
    }

    /** Validates local and domain segments directly in-place on `text` with zero substring/array allocations. */
    private isValidLocalAndDomainRange(text: string, localStart: number, atIdx: number, domainEnd: number): boolean {
        const localLen = atIdx - localStart;
        const domainStart = atIdx + 1;
        const domainLen = domainEnd - domainStart;
        if (localLen === 0 || localLen > MAX_EMAIL_LOCAL_LENGTH || text.charCodeAt(atIdx - 1) === 0x2e) {
            return false;
        }
        if (domainLen < 4 || domainLen > MAX_EMAIL_DOMAIN_LENGTH) {
            return false;
        }
        for (let i = localStart + 1; i < atIdx; i++) {
            if (text.charCodeAt(i) === 0x2e && text.charCodeAt(i - 1) === 0x2e) {
                return false;
            }
        }

        let labelStart = domainStart;
        let labelCount = 0;
        let lastLabelStart = domainStart;
        let lastLabelEnd = domainStart;

        for (let i = domainStart; i <= domainEnd; i++) {
            const isDot = i === domainEnd || text.charCodeAt(i) === 0x2e;
            if (!isDot) {
                continue;
            }
            const labelLen = i - labelStart;
            if (
                labelLen === 0 ||
                labelLen > MAX_EMAIL_LABEL_LENGTH ||
                text.charCodeAt(labelStart) === 0x2d ||
                text.charCodeAt(i - 1) === 0x2d
            ) {
                return false;
            }
            lastLabelStart = labelStart;
            lastLabelEnd = i;
            labelCount++;
            labelStart = i + 1;
        }
        if (labelCount < 2) {
            return false;
        }
        return this.isValidTldRange(text, lastLabelStart, lastLabelEnd);
    }

    private isValidTldRange(text: string, tldStart: number, tldEnd: number): boolean {
        const tldLen = tldEnd - tldStart;
        if (tldLen < MIN_TLD_LENGTH || tldLen > MAX_TLD_LENGTH) {
            return false;
        }
        let hasLetter = false;
        let i = tldStart;
        while (i < tldEnd) {
            const code = text.charCodeAt(i);
            if (code < 0x80) {
                if (!isAsciiLetter(code)) {
                    return false;
                }
                hasLetter = true;
                i++;
            } else {
                const ch = readCharAt(text, i);
                if (!isUnicodeLetterOrMarkChar(ch.Slice)) {
                    return false;
                }
                if (!UNICODE_COMBINING_MARK_REGEX.test(ch.Slice)) {
                    hasLetter = true;
                }
                i += ch.Length;
            }
        }
        return hasLetter;
    }
}

/** 9. E.164, formatted NANP, and context-gated bare 10/11-digit NANP Phone Number recognizer with semver/IP/date/UUID guards. */
export class PhoneNumberRecognizer implements IPIIRecognizer {
    public readonly Name = 'PhoneNumberRecognizer';
    public readonly EntityType: PIIEntityType = 'PHONE_NUMBER';
    public readonly Priority = 70;
    public readonly PositiveContextWords: readonly string[] = [
        'phone', 'tel', 'telephone', 'mobile', 'cell', 'fax', 'call', 'sms', 'dial', 'ext', 'contact',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.14;
    public readonly NegativeContextPenalty = 0;

    private static readonly E164_REGEX = /\+[1-9]\d{6,14}/g;
    private static readonly NANP_REGEX =
        /(\+?1(?:[-. \t]|(?=\()))?(?:\([2-9]\d{2}\)[-. \t]?\n?|[2-9]\d{2}[-. \t]\n?)[2-9]\d{2}[-. \t]\n?\d{4}/g;
    private static readonly ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
    private static readonly BASE_SCORE = 0.78; // Formatted E.164 / NANP phone number
    private static readonly BARE_BASE_SCORE = 0.40; // Context/Stage-2 gated for unformatted 10-digit / 1+10-digit NANP phone numbers
    private static readonly BARE_CONTEXT_BOOST_DELTA = 0.42; // Boosts labeled bare phone numbers to 0.82 while staying below high-confidence floor
    private static readonly BARE_NEGATIVE_CONTEXT_PENALTY = 0.35; // Suppresses bare 10/11-digit order/invoice/ticket IDs below ambiguity floor
    private static readonly BARE_PRIORITY = 46; // Lower priority than US_NPI (65) and formatted IDs so valid NPIs win on overlap
    private static readonly MAX_EXTENSION_DIGITS = 6; // Standard PBX/telephone extension digit upper bound (1-6 digits)
    private static readonly BARE_POSITIVE_CONTEXT_WORDS: readonly string[] = [
        'phone',
        'tel',
        'telephone',
        'mobile',
        'fax',
        'sms',
        'cell phone',
        'cellphone',
        'cell number',
        'cell no',
        'cell#',
        'contact number',
        'contact no',
        'contact#',
        'callback',
        'call back',
    ];

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        this.scanPattern(normalizedText, PhoneNumberRecognizer.E164_REGEX, candidates, context);
        this.scanPattern(normalizedText, PhoneNumberRecognizer.NANP_REGEX, candidates, context);
        this.scanBareNANPDigits(normalizedText, candidates, context);
        return candidates;
    }

    private scanBareNANPDigits(
        text: string,
        out: PIIRawCandidate[],
        context?: PIIRecognizerContext
    ): void {
        if (
            !canCandidateReachThreshold(
                PhoneNumberRecognizer.BARE_BASE_SCORE,
                PhoneNumberRecognizer.BARE_CONTEXT_BOOST_DELTA,
                PhoneNumberRecognizer.BARE_POSITIVE_CONTEXT_WORDS,
                context
            )
        ) {
            return;
        }
        const digitRuns = GetOrBuildDigitRunIndex(text, context);
        this.emitBareNANPStarts(text, digitRuns.Starts10, 10, out, context);
        this.emitBareNANPStarts(text, digitRuns.Starts11, 11, out, context);
    }

    private emitBareNANPStarts(
        text: string,
        starts: readonly number[],
        digitLen: number,
        out: PIIRawCandidate[],
        context?: PIIRecognizerContext
    ): void {
        for (let idx = 0; idx < starts.length; idx++) {
            const start = starts[idx];
            const resolvedEnd = this.resolveBareNANPEnd(text, start, start + digitLen, context);
            if (resolvedEnd >= 0) {
                out.push({
                    ...makeCandidate(
                        this,
                        start,
                        resolvedEnd,
                        PhoneNumberRecognizer.BARE_BASE_SCORE,
                        false,
                        PhoneNumberRecognizer.BARE_PRIORITY
                    ),
                    PositiveContextWords: PhoneNumberRecognizer.BARE_POSITIVE_CONTEXT_WORDS,
                    ContextBoostDelta: PhoneNumberRecognizer.BARE_CONTEXT_BOOST_DELTA,
                    NegativeContextPenalty: PhoneNumberRecognizer.BARE_NEGATIVE_CONTEXT_PENALTY,
                });
            }
        }
    }

    private resolveBareNANPEnd(
        text: string,
        start: number,
        end: number,
        context?: PIIRecognizerContext
    ): number {
        const len = end - start;
        let npaStart = start;
        if (len === 11) {
            if (text.charCodeAt(start) !== 0x31) {
                return -1;
            }
            npaStart = start + 1;
        }
        const npaFirst = text.charCodeAt(npaStart);
        const nxxFirst = text.charCodeAt(npaStart + 3);
        if (npaFirst < 0x32 || npaFirst > 0x39 || nxxFirst < 0x32 || nxxFirst > 0x39) {
            return -1;
        }
        if (start > 0 && !HasSyntheticLeftBoundary(text, start, context)) {
            const prev = text.charCodeAt(start - 1);
            // Skip alnum/hyphenated tokens, `+`-prefixed E.164 runs (already handled by E164_REGEX), and dotted numeric tokens
            if (isAsciiAlnum(prev) || prev === 0x2b || prev === 0x2e || isLeftNumericHyphen(text, start, context)) {
                return -1;
            }
        }
        if (this.hasCleanPhoneRightBoundary(text, end, context)) {
            return end;
        }
        return this.matchGluedExtensionEnd(text, end, context);
    }

    private scanPattern(
        text: string,
        regex: RegExp,
        out: PIIRawCandidate[],
        context?: PIIRecognizerContext
    ): void {
        regex.lastIndex = 0;
        let match = regex.exec(text);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            const resolvedEnd = this.resolvePhoneMatchEnd(text, start, end, match[0], context);
            if (resolvedEnd >= 0) {
                out.push({
                    ...makeCandidate(this, start, resolvedEnd, PhoneNumberRecognizer.BASE_SCORE, false),
                    NegativeContextPenalty: 0,
                });
                if (resolvedEnd > end) {
                    regex.lastIndex = resolvedEnd;
                }
            } else if (match[1] !== undefined) {
                // Retry immediately after the optional country-code prefix so a preceding token ending in '1'
                // (e.g. '12/21/2021 703-555-0199' or '1001\t703-555-0199') cannot swallow the phone number.
                regex.lastIndex = start + match[1].length;
            }
            match = regex.exec(text);
        }
    }

    private resolvePhoneMatchEnd(
        text: string,
        start: number,
        end: number,
        raw: string,
        context?: PIIRecognizerContext
    ): number {
        if (PhoneNumberRecognizer.ISO_DATE_REGEX.test(raw)) {
            return -1;
        }
        if (start > 0 && !HasSyntheticLeftBoundary(text, start, context)) {
            const prev = text.charCodeAt(start - 1);
            if (isAsciiAlnum(prev) || prev === 0x2e || isLeftNumericHyphen(text, start, context)) {
                return -1;
            }
        }
        // Reject valid IPv4 literals while permitting dotted NANP forms like `1.703.555.0199` and `+1.703.555.0199`
        if (ValidateIPv4(raw).Valid) {
            return -1;
        }
        if (this.hasCleanPhoneRightBoundary(text, end, context)) {
            return end;
        }
        return this.matchGluedExtensionEnd(text, end, context);
    }

    private hasCleanPhoneRightBoundary(
        text: string,
        end: number,
        context?: PIIRecognizerContext
    ): boolean {
        if (end >= text.length || HasStrippedZeroWidthBefore(end, context)) {
            return true;
        }
        const next = text.charCodeAt(end);
        const trailingDotContinuesToken =
            next === 0x2e && end + 1 < text.length && isAsciiAlnum(text.charCodeAt(end + 1));
        return !isAsciiAlnum(next) && !trailingDotContinuesToken && !isRightNumericHyphen(text, end, context);
    }

    /** Matches a glued extension suffix (`x12`, `ext5`, `ext.5`) with 1-6 digits and a clean right boundary. */
    private matchGluedExtensionEnd(
        text: string,
        end: number,
        context?: PIIRecognizerContext
    ): number {
        if (end >= text.length || HasStrippedZeroWidthBefore(end, context)) {
            return -1;
        }
        let cursor = -1;
        const first = text.charCodeAt(end);
        if (first === 0x78 || first === 0x58) {
            cursor = end + 1;
        } else if (
            (first === 0x65 || first === 0x45) &&
            end + 2 < text.length &&
            !HasStrippedZeroWidthBefore(end + 1, context) &&
            !HasStrippedZeroWidthBefore(end + 2, context)
        ) {
            const second = text.charCodeAt(end + 1);
            const third = text.charCodeAt(end + 2);
            if ((second === 0x78 || second === 0x58) && (third === 0x74 || third === 0x54)) {
                cursor = end + 3;
            }
        }
        if (cursor < 0 || cursor >= text.length) {
            return -1;
        }
        if (text.charCodeAt(cursor) === 0x2e) {
            cursor++;
        }
        if (cursor < text.length && text.charCodeAt(cursor) === 0x20) {
            cursor++;
        }
        const digitsStart = cursor;
        while (
            cursor < text.length &&
            cursor - digitsStart < PhoneNumberRecognizer.MAX_EXTENSION_DIGITS &&
            isAsciiDigit(text.charCodeAt(cursor))
        ) {
            cursor++;
        }
        if (cursor === digitsStart) {
            return -1;
        }
        return this.hasCleanPhoneRightBoundary(text, cursor, context) ? cursor : -1;
    }
}

/** 10. IPv4 and IPv6 Address recognizer with loopback/private filtering. */
export class IPAddressRecognizer implements IPIIRecognizer {
    public readonly Name = 'IPAddressRecognizer';
    public readonly EntityType: PIIEntityType = 'IP_ADDRESS';
    public readonly Priority = 68;
    public readonly PositiveContextWords: readonly string[] = [
        'ip', 'ipv4', 'ipv6', 'client ip', 'remote', 'address', 'source', 'host', 'x-forwarded-for',
    ];
    public readonly NegativeContextWords: readonly string[] = ['version', 'release', 'semver', 'build', 'package'];
    public readonly ContextBoostDelta = 0.20;
    public readonly NegativeContextPenalty = 0.30;

    private static readonly IPV4_REGEX = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/g;
    private static readonly BASE_SCORE = 0.70; // Validated public IP address

    public Detect(normalizedText: string, context: PIIRecognizerContext): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        this.detectIPv4(normalizedText, context, candidates);
        this.detectIPv6(normalizedText, context, candidates);
        return candidates;
    }

    private detectIPv4(text: string, context: PIIRecognizerContext, out: PIIRawCandidate[]): void {
        IPAddressRecognizer.IPV4_REGEX.lastIndex = 0;
        let match = IPAddressRecognizer.IPV4_REGEX.exec(text);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (this.hasCleanIPBoundary(text, start, end, context)) {
                const check = ValidateIPv4(match[0]);
                if (check.Valid && (!context.IgnoreLoopbackAndPrivateIPs || !check.IsLoopbackOrPrivate)) {
                    out.push(makeCandidate(this, start, end, IPAddressRecognizer.BASE_SCORE, true));
                }
            } else {
                const firstDot = text.indexOf('.', start);
                const retry = firstDot > start + 1 ? FindJsonEscapeRetryOffset(text, start, firstDot, 3) : -1;
                if (retry > start) {
                    IPAddressRecognizer.IPV4_REGEX.lastIndex = retry;
                }
            }
            match = IPAddressRecognizer.IPV4_REGEX.exec(text);
        }
    }

    private detectIPv6(text: string, context: PIIRecognizerContext, out: PIIRawCandidate[]): void {
        if (!text.includes(':')) {
            return;
        }
        let i = 0;
        while (i < text.length) {
            if (!isHexOrColon(text.charCodeAt(i))) {
                i++;
                continue;
            }
            const start = i;
            let colonCount = 0;
            while (i < text.length && isHexOrColon(text.charCodeAt(i))) {
                if (i > start && colonCount === 0 && HasSyntheticLeftBoundary(text, i, context)) {
                    break;
                }
                if (text.charCodeAt(i) === 0x3a) {
                    colonCount++;
                }
                i++;
            }
            let candStart = start;
            let candEnd = i;
            // Trim a single leading or trailing delimiter colon that is not part of `::`
            if (
                candEnd - candStart >= 2 &&
                text.charCodeAt(candStart) === 0x3a &&
                text.charCodeAt(candStart + 1) !== 0x3a
            ) {
                candStart++;
                colonCount--;
            }
            if (
                candEnd - candStart >= 2 &&
                text.charCodeAt(candEnd - 1) === 0x3a &&
                text.charCodeAt(candEnd - 2) !== 0x3a
            ) {
                candEnd--;
                colonCount--;
            }
            const candLen = candEnd - candStart;
            if (
                colonCount >= 2 &&
                candLen >= 2 &&
                candLen <= 39 &&
                this.hasCleanIPBoundary(text, candStart, candEnd, context)
            ) {
                const token = text.slice(candStart, candEnd);
                const check = ValidateIPv6(token);
                if (check.Valid && (!context.IgnoreLoopbackAndPrivateIPs || !check.IsLoopbackOrPrivate)) {
                    out.push(makeCandidate(this, candStart, candEnd, IPAddressRecognizer.BASE_SCORE, true));
                }
            }
        }
    }

    private hasCleanIPBoundary(text: string, start: number, end: number, context?: PIIRecognizerContext): boolean {
        if (start > 0 && !HasSyntheticLeftBoundary(text, start, context)) {
            const prev = text.charCodeAt(start - 1);
            if (isAsciiAlnum(prev) || prev === 0x2e) {
                return false;
            }
        }
        if (end < text.length && !HasStrippedZeroWidthBefore(end, context)) {
            const next = text.charCodeAt(end);
            const trailingDotContinuesToken =
                next === 0x2e && end + 1 < text.length && isAsciiAlnum(text.charCodeAt(end + 1));
            if (isAsciiAlnum(next) || trailingDotContinuesToken) {
                return false;
            }
        }
        return true;
    }
}

/** 11. Context-gated US Passport Number recognizer. */
export class USPassportRecognizer implements IPIIRecognizer {
    public readonly Name = 'USPassportRecognizer';
    public readonly EntityType: PIIEntityType = 'US_PASSPORT';
    public readonly Priority = 50;
    public readonly PositiveContextWords: readonly string[] = [
        'passport', 'passport#', 'passport number', 'passport no', 'travel document',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.55;
    public readonly NegativeContextPenalty = 0.20;

    private static readonly PASSPORT_REGEX = /[A-Z]\d{8}|\d{9}/g;
    private static readonly BASE_SCORE = 0.30; // Strict context-gated base score (0.85 with passport context)

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        if (!canCandidateReachThreshold(USPassportRecognizer.BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        USPassportRecognizer.PASSPORT_REGEX.lastIndex = 0;
        let match = USPassportRecognizer.PASSPORT_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (isAsciiLetter(normalizedText.charCodeAt(start)) && HasSyntheticLeftBoundary(normalizedText, start + 1, context)) {
                USPassportRecognizer.PASSPORT_REGEX.lastIndex = start + 1;
            } else if (hasCleanTokenBoundaries(normalizedText, start, end, true, context)) {
                candidates.push(makeCandidate(this, start, end, USPassportRecognizer.BASE_SCORE, false));
            } else {
                const retry = FindJsonEscapeRetryOffset(normalizedText, start, end, 4);
                if (retry > start) {
                    USPassportRecognizer.PASSPORT_REGEX.lastIndex = retry;
                }
            }
            match = USPassportRecognizer.PASSPORT_REGEX.exec(normalizedText);
        }
        return candidates;
    }
}

/** 12. Context-gated US Driver License recognizer. */
export class USDriverLicenseRecognizer implements IPIIRecognizer {
    public readonly Name = 'USDriverLicenseRecognizer';
    public readonly EntityType: PIIEntityType = 'US_DRIVER_LICENSE';
    public readonly Priority = 48;
    public readonly PositiveContextWords: readonly string[] = [
        'driver', 'drivers', 'license', 'licence', 'dl', 'dl#', 'dmv', 'driver license', 'drivers license',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.52;
    public readonly NegativeContextPenalty = 0.20;

    private static readonly DL_REGEX = /[A-Z]{1,2}\d{6,12}|\d{7,9}/g;
    private static readonly BASE_SCORE = 0.30; // Strict context-gated base score (0.82 with DL/DMV context)

    public Detect(normalizedText: string, context?: PIIRecognizerContext): PIIRawCandidate[] {
        if (!canCandidateReachThreshold(USDriverLicenseRecognizer.BASE_SCORE, this.ContextBoostDelta, this.PositiveContextWords, context)) {
            return [];
        }
        const candidates: PIIRawCandidate[] = [];
        USDriverLicenseRecognizer.DL_REGEX.lastIndex = 0;
        let match = USDriverLicenseRecognizer.DL_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            const splitOffset = this.findPrefixSyntheticBreak(normalizedText, start, end, context);
            if (splitOffset > start) {
                USDriverLicenseRecognizer.DL_REGEX.lastIndex = splitOffset;
            } else if (hasCleanTokenBoundaries(normalizedText, start, end, true, context)) {
                candidates.push(makeCandidate(this, start, end, USDriverLicenseRecognizer.BASE_SCORE, false));
            } else {
                const retry = FindJsonEscapeRetryOffset(normalizedText, start, end, 4);
                if (retry > start) {
                    USDriverLicenseRecognizer.DL_REGEX.lastIndex = retry;
                }
            }
            match = USDriverLicenseRecognizer.DL_REGEX.exec(normalizedText);
        }
        return candidates;
    }

    private findPrefixSyntheticBreak(
        text: string,
        start: number,
        end: number,
        context?: PIIRecognizerContext
    ): number {
        const maxPrefix = Math.min(start + 2, end);
        for (let pos = start; pos < maxPrefix; pos++) {
            if (!isAsciiLetter(text.charCodeAt(pos))) {
                break;
            }
            if (pos + 1 < end && HasSyntheticLeftBoundary(text, pos + 1, context)) {
                return pos + 1;
            }
        }
        return -1;
    }
}

/** Instantiates all 16 built-in Stage-1 deterministic recognizers. */
export function CreateBuiltInRecognizers(): IPIIRecognizer[] {
    return [
        new PEMPrivateKeyRecognizer(),
        new JWTRecognizer(),
        new APIKeyRecognizer(),
        new BearerTokenRecognizer(),
        new IBANRecognizer(),
        new CreditCardRecognizer(),
        new EmailAddressRecognizer(),
        new USSSNRecognizer(),
        new USITINRecognizer(),
        new PhoneNumberRecognizer(),
        new IPAddressRecognizer(),
        new USNPIRecognizer(),
        new USABARoutingRecognizer(),
        new USEINRecognizer(),
        new USPassportRecognizer(),
        new USDriverLicenseRecognizer(),
    ];
}
