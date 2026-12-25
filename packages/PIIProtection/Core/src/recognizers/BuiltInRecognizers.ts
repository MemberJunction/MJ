/**
 * Built-in Stage-1 deterministic PII and credential recognizers.
 *
 * Every recognizer runs in strict linear `O(n)` time (zero nested quantifiers,
 * zero catastrophic backtracking) so 100 KB hostile inputs finish in milliseconds.
 */

import type { PIIEntityType } from '../types.js';
import {
    IBAN_COUNTRY_LENGTHS,
    ValidateCreditCard,
    ValidateIBAN,
    ValidateIPv4,
    ValidateIPv6,
    ValidateUSABARouting,
    ValidateUSEIN,
    ValidateUSITIN,
    ValidateUSNPI,
    ValidateUSSSN,
} from './Checksums.js';
import { DEFAULT_NEGATIVE_CONTEXT_WORDS } from './ContextBooster.js';
import type { IPIIRecognizer, PIIRawCandidate, PIIRecognizerContext } from './IPIIRecognizer.js';

const MAX_EMAIL_LOCAL_LENGTH = 64; // RFC 5321 maximum email local-part length
const MAX_EMAIL_DOMAIN_LENGTH = 253; // RFC 1035 maximum DNS domain name length
const MAX_EMAIL_LABEL_LENGTH = 63; // RFC 1035 maximum single DNS label length
const MIN_TLD_LENGTH = 2; // Shortest valid IANA top-level domain length
const MAX_TLD_LENGTH = 24; // Longest practical top-level domain length
const MIN_CREDIT_CARD_DIGITS = 13; // Shortest valid Visa/PAN length
const MAX_CREDIT_CARD_DIGITS = 19; // ISO/IEC 7812 maximum PAN length
const MIN_JWT_SEGMENT_LENGTH = 11; // Minimum length of a valid base64url-encoded JSON JWT header/payload (`eyJ...`)
const MIN_JWT_SIGNATURE_LENGTH = 8; // Minimum length of a JWT signature segment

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

function isEmailLocalChar(code: number): boolean {
    return (
        isAsciiAlnum(code) ||
        code === 0x2e || // .
        code === 0x5f || // _
        code === 0x25 || // %
        code === 0x2b || // +
        code === 0x2d // -
    );
}

function isEmailDomainChar(code: number): boolean {
    return isAsciiAlnum(code) || code === 0x2e || code === 0x2d;
}

function isHexOrColon(code: number): boolean {
    return (
        isAsciiDigit(code) ||
        (code >= 0x41 && code <= 0x46) ||
        (code >= 0x61 && code <= 0x66) ||
        code === 0x3a
    );
}

function hasCleanTokenBoundaries(text: string, start: number, end: number, forbidAdjacentHyphen: boolean): boolean {
    if (start > 0) {
        const prev = text.charCodeAt(start - 1);
        if (isAsciiAlnum(prev) || (forbidAdjacentHyphen && prev === 0x2d)) {
            return false;
        }
    }
    if (end < text.length) {
        const next = text.charCodeAt(end);
        if (isAsciiAlnum(next) || (forbidAdjacentHyphen && next === 0x2d)) {
            return false;
        }
    }
    return true;
}

/** Collects all maximal contiguous ASCII digit runs in `O(n)` time. */
function scanDigitRuns(text: string): Array<{ Start: number; End: number; Value: string }> {
    const runs: Array<{ Start: number; End: number; Value: string }> = [];
    let i = 0;
    while (i < text.length) {
        if (!isAsciiDigit(text.charCodeAt(i))) {
            i++;
            continue;
        }
        const start = i;
        while (i < text.length && isAsciiDigit(text.charCodeAt(i))) {
            i++;
        }
        runs.push({ Start: start, End: i, Value: text.slice(start, i) });
    }
    return runs;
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        USSSNRecognizer.FORMATTED_SSN_REGEX.lastIndex = 0;
        let match = USSSNRecognizer.FORMATTED_SSN_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true) && ValidateUSSSN(match[0])) {
                candidates.push({
                    ...makeCandidate(this, start, end, USSSNRecognizer.FORMATTED_BASE_SCORE, true),
                    ContextBoostDelta: 0.10,
                });
            }
            match = USSSNRecognizer.FORMATTED_SSN_REGEX.exec(normalizedText);
        }

        for (const run of scanDigitRuns(normalizedText)) {
            if (run.Value.length === 9 && hasCleanTokenBoundaries(normalizedText, run.Start, run.End, true) && ValidateUSSSN(run.Value)) {
                candidates.push(
                    makeCandidate(this, run.Start, run.End, USSSNRecognizer.BARE_BASE_SCORE, true, USSSNRecognizer.BARE_PRIORITY)
                );
            }
        }
        return candidates;
    }
}

/** 2. US Individual Taxpayer Identification Number (ITIN) recognizer. */
export class USITINRecognizer implements IPIIRecognizer {
    public readonly Name = 'USITINRecognizer';
    public readonly EntityType: PIIEntityType = 'US_ITIN';
    public readonly Priority = 74;
    public readonly PositiveContextWords: readonly string[] = ['itin', 'taxpayer', 'tax id', 'irs'];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.15;
    public readonly NegativeContextPenalty = 0.30;

    private static readonly FORMATTED_ITIN_REGEX = /(9\d{2})([- ])(\d{2})\2(\d{4})/g;
    private static readonly BASE_SCORE = 0.80; // High confidence for IRS middle-group-validated ITIN

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        USITINRecognizer.FORMATTED_ITIN_REGEX.lastIndex = 0;
        let match = USITINRecognizer.FORMATTED_ITIN_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true) && ValidateUSITIN(match[0])) {
                candidates.push(makeCandidate(this, start, end, USITINRecognizer.BASE_SCORE, true));
            }
            match = USITINRecognizer.FORMATTED_ITIN_REGEX.exec(normalizedText);
        }
        return candidates;
    }
}

/** 3. US Employer Identification Number (EIN) recognizer. */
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        USEINRecognizer.EIN_REGEX.lastIndex = 0;
        let match = USEINRecognizer.EIN_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true) && ValidateUSEIN(match[0])) {
                candidates.push(makeCandidate(this, start, end, USEINRecognizer.BASE_SCORE, true));
            }
            match = USEINRecognizer.EIN_REGEX.exec(normalizedText);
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        let i = 0;
        while (i < normalizedText.length) {
            const c = normalizedText.charCodeAt(i);
            if (!isAsciiDigit(c)) {
                i++;
                continue;
            }
            if (i > 0 && (isAsciiAlnum(normalizedText.charCodeAt(i - 1)) || normalizedText.charCodeAt(i - 1) === 0x2d)) {
                while (i < normalizedText.length && isAsciiDigit(normalizedText.charCodeAt(i))) {
                    i++;
                }
                continue;
            }
            const parsed = this.readCardCandidate(normalizedText, i);
            if (parsed.Valid) {
                candidates.push(makeCandidate(this, i, parsed.End, CreditCardRecognizer.BASE_SCORE, true));
                i = parsed.End;
            } else {
                i = parsed.NextScanIndex;
            }
        }
        return candidates;
    }

    private readCardCandidate(text: string, start: number): { Valid: boolean; End: number; NextScanIndex: number } {
        let pos = start;
        let digitCount = 0;
        let separator: number | null = null;
        let lastWasSep = false;
        let endOfDigits = start;

        while (pos < text.length) {
            const code = text.charCodeAt(pos);
            if (isAsciiDigit(code)) {
                digitCount++;
                lastWasSep = false;
                endOfDigits = pos + 1;
                pos++;
                if (digitCount > MAX_CREDIT_CARD_DIGITS) {
                    while (pos < text.length && isAsciiDigit(text.charCodeAt(pos))) {
                        pos++;
                    }
                    return { Valid: false, End: start, NextScanIndex: pos };
                }
            } else if ((code === 0x20 || code === 0x2d) && !lastWasSep) {
                if (separator === null) {
                    separator = code;
                } else if (separator !== code) {
                    break;
                }
                lastWasSep = true;
                pos++;
                if (pos < text.length && text.charCodeAt(pos) === 0x0a) {
                    pos++;
                }
            } else {
                break;
            }
        }

        const rightBoundaryOk = endOfDigits >= text.length || !isAsciiAlnum(text.charCodeAt(endOfDigits));
        if (digitCount >= MIN_CREDIT_CARD_DIGITS && rightBoundaryOk) {
            const slice = text.slice(start, endOfDigits);
            if (ValidateCreditCard(slice)) {
                return { Valid: true, End: endOfDigits, NextScanIndex: endOfDigits };
            }
        }
        // Advance past the initial contiguous digit group so we stay strictly linear O(n).
        let next = start;
        while (next < text.length && isAsciiDigit(text.charCodeAt(next))) {
            next++;
        }
        return { Valid: false, End: start, NextScanIndex: Math.max(next, start + 1) };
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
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

            if (!isHeader || (i > 0 && isAsciiAlnum(normalizedText.charCodeAt(i - 1)))) {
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
            if (end > i && (end >= normalizedText.length || !isAsciiAlnum(normalizedText.charCodeAt(end)))) {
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        for (const run of scanDigitRuns(normalizedText)) {
            if (run.Value.length === 10 && hasCleanTokenBoundaries(normalizedText, run.Start, run.End, true) && ValidateUSNPI(run.Value)) {
                candidates.push(makeCandidate(this, run.Start, run.End, USNPIRecognizer.BASE_SCORE, true));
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        for (const run of scanDigitRuns(normalizedText)) {
            if (run.Value.length === 9 && hasCleanTokenBoundaries(normalizedText, run.Start, run.End, true) && ValidateUSABARouting(run.Value)) {
                candidates.push(makeCandidate(this, run.Start, run.End, USABARoutingRecognizer.BASE_SCORE, true));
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        let searchFrom = 0;
        while (searchFrom < normalizedText.length) {
            const atIdx = normalizedText.indexOf('@', searchFrom);
            if (atIdx < 0) {
                break;
            }
            if (this.isIgnoredDirective(normalizedText, atIdx)) {
                searchFrom = atIdx + 1;
                continue;
            }
            const localStart = this.findLocalPartStart(normalizedText, atIdx);
            const domainEnd = this.findDomainEnd(normalizedText, atIdx);
            if (localStart >= 0 && domainEnd > atIdx + 1) {
                const local = normalizedText.slice(localStart, atIdx);
                const domain = normalizedText.slice(atIdx + 1, domainEnd);
                if (this.isValidLocalAndDomain(local, domain)) {
                    candidates.push(makeCandidate(this, localStart, domainEnd, EmailAddressRecognizer.BASE_SCORE, false));
                    searchFrom = domainEnd;
                    continue;
                }
            }
            searchFrom = atIdx + 1;
        }
        return candidates;
    }

    private isIgnoredDirective(text: string, atIdx: number): boolean {
        const after = text.slice(atIdx + 1, atIdx + 16).toLowerCase();
        for (const directive of IGNORED_AT_DIRECTIVES) {
            if (after.startsWith(directive)) {
                return true;
            }
        }
        return false;
    }

    private findLocalPartStart(text: string, atIdx: number): number {
        const minStart = Math.max(0, atIdx - MAX_EMAIL_LOCAL_LENGTH);
        let pos = atIdx - 1;
        while (pos >= minStart && isEmailLocalChar(text.charCodeAt(pos))) {
            pos--;
        }
        let start = pos + 1;
        while (start < atIdx && text.charCodeAt(start) === 0x2e) {
            start++;
        }
        return start < atIdx ? start : -1;
    }

    private findDomainEnd(text: string, atIdx: number): number {
        const maxEnd = Math.min(text.length, atIdx + 1 + MAX_EMAIL_DOMAIN_LENGTH);
        let pos = atIdx + 1;
        while (pos < maxEnd && isEmailDomainChar(text.charCodeAt(pos))) {
            pos++;
        }
        while (pos > atIdx + 1 && text.charCodeAt(pos - 1) === 0x2e) {
            pos--;
        }
        return pos;
    }

    private isValidLocalAndDomain(local: string, domain: string): boolean {
        if (local.length === 0 || local.length > MAX_EMAIL_LOCAL_LENGTH || local.endsWith('.') || local.includes('..')) {
            return false;
        }
        if (domain.length < 4 || domain.length > MAX_EMAIL_DOMAIN_LENGTH || !domain.includes('.') || domain.includes('..')) {
            return false;
        }
        const labels = domain.split('.');
        if (labels.length < 2) {
            return false;
        }
        for (const label of labels) {
            if (label.length === 0 || label.length > MAX_EMAIL_LABEL_LENGTH || label.startsWith('-') || label.endsWith('-')) {
                return false;
            }
        }
        const tld = labels[labels.length - 1];
        if (tld.length < MIN_TLD_LENGTH || tld.length > MAX_TLD_LENGTH) {
            return false;
        }
        for (let i = 0; i < tld.length; i++) {
            if (!isAsciiLetter(tld.charCodeAt(i))) {
                return false;
            }
        }
        return true;
    }
}

/** 9. E.164 and NANP Phone Number recognizer with semver/IP/date/UUID guards. */
export class PhoneNumberRecognizer implements IPIIRecognizer {
    public readonly Name = 'PhoneNumberRecognizer';
    public readonly EntityType: PIIEntityType = 'PHONE_NUMBER';
    public readonly Priority = 70;
    public readonly PositiveContextWords: readonly string[] = [
        'phone', 'tel', 'telephone', 'mobile', 'cell', 'fax', 'call', 'sms', 'dial', 'ext', 'contact',
    ];
    public readonly NegativeContextWords: readonly string[] = DEFAULT_NEGATIVE_CONTEXT_WORDS;
    public readonly ContextBoostDelta = 0.14;
    public readonly NegativeContextPenalty = 0.30;

    private static readonly E164_REGEX = /\+[1-9]\d{6,14}/g;
    private static readonly NANP_REGEX = /(?:\+?1[-. \t])?(?:\([2-9]\d{2}\)[-. \t]?\n?|[2-9]\d{2}[-. \t]\n?)[2-9]\d{2}[-. \t]\n?\d{4}/g;
    private static readonly ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
    private static readonly BASE_SCORE = 0.78; // Formatted E.164 / NANP phone number

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        this.scanPattern(normalizedText, PhoneNumberRecognizer.E164_REGEX, candidates);
        this.scanPattern(normalizedText, PhoneNumberRecognizer.NANP_REGEX, candidates);
        return candidates;
    }

    private scanPattern(text: string, regex: RegExp, out: PIIRawCandidate[]): void {
        regex.lastIndex = 0;
        let match = regex.exec(text);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (this.isValidPhoneMatch(text, start, end, match[0])) {
                out.push(makeCandidate(this, start, end, PhoneNumberRecognizer.BASE_SCORE, false));
            }
            match = regex.exec(text);
        }
    }

    private isValidPhoneMatch(text: string, start: number, end: number, raw: string): boolean {
        if (PhoneNumberRecognizer.ISO_DATE_REGEX.test(raw)) {
            return false;
        }
        if (start > 0) {
            const prev = text.charCodeAt(start - 1);
            if (isAsciiAlnum(prev) || prev === 0x2e || prev === 0x2d) {
                return false;
            }
        }
        if (end < text.length) {
            const next = text.charCodeAt(end);
            if (isAsciiAlnum(next) || next === 0x2e || next === 0x2d) {
                return false;
            }
        }
        // Reject dot-separated strings that look like semver/IPv4 (e.g. `123.456.7890` preceded by `v` already rejected above)
        const dotCount = (raw.match(/\./g) ?? []).length;
        if (dotCount >= 3) {
            return false;
        }
        return true;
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
            if (this.hasCleanIPBoundary(text, start, end)) {
                const check = ValidateIPv4(match[0]);
                if (check.Valid && (!context.IgnoreLoopbackAndPrivateIPs || !check.IsLoopbackOrPrivate)) {
                    out.push(makeCandidate(this, start, end, IPAddressRecognizer.BASE_SCORE, true));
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
                if (text.charCodeAt(i) === 0x3a) {
                    colonCount++;
                }
                i++;
            }
            if (colonCount >= 2 && i - start >= 2 && i - start <= 39 && this.hasCleanIPBoundary(text, start, i)) {
                const token = text.slice(start, i);
                const check = ValidateIPv6(token);
                if (check.Valid && (!context.IgnoreLoopbackAndPrivateIPs || !check.IsLoopbackOrPrivate)) {
                    out.push(makeCandidate(this, start, i, IPAddressRecognizer.BASE_SCORE, true));
                }
            }
        }
    }

    private hasCleanIPBoundary(text: string, start: number, end: number): boolean {
        if (start > 0) {
            const prev = text.charCodeAt(start - 1);
            if (isAsciiAlnum(prev) || prev === 0x2e) {
                return false;
            }
        }
        if (end < text.length) {
            const next = text.charCodeAt(end);
            if (isAsciiAlnum(next) || next === 0x2e) {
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        USPassportRecognizer.PASSPORT_REGEX.lastIndex = 0;
        let match = USPassportRecognizer.PASSPORT_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true)) {
                candidates.push(makeCandidate(this, start, end, USPassportRecognizer.BASE_SCORE, false));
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

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        USDriverLicenseRecognizer.DL_REGEX.lastIndex = 0;
        let match = USDriverLicenseRecognizer.DL_REGEX.exec(normalizedText);
        while (match !== null) {
            const start = match.index;
            const end = start + match[0].length;
            if (hasCleanTokenBoundaries(normalizedText, start, end, true)) {
                candidates.push(makeCandidate(this, start, end, USDriverLicenseRecognizer.BASE_SCORE, false));
            }
            match = USDriverLicenseRecognizer.DL_REGEX.exec(normalizedText);
        }
        return candidates;
    }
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
            candidates.push(makeCandidate(this, match.index, match.index + match[0].length, APIKeyRecognizer.BASE_SCORE, false));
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
                out.push(makeCandidate(this, start, end, JWTRecognizer.BASE_SCORE, false));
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
    private static readonly BASE_SCORE = 0.96; // Explicit HTTP Bearer credential scheme

    public Detect(normalizedText: string): PIIRawCandidate[] {
        const candidates: PIIRawCandidate[] = [];
        BearerTokenRecognizer.BEARER_REGEX.lastIndex = 0;
        let match = BearerTokenRecognizer.BEARER_REGEX.exec(normalizedText);
        while (match !== null) {
            const tokenStart = match.index + match[1].length;
            const tokenEnd = tokenStart + match[2].length;
            candidates.push(makeCandidate(this, tokenStart, tokenEnd, BearerTokenRecognizer.BASE_SCORE, false));
            match = BearerTokenRecognizer.BEARER_REGEX.exec(normalizedText);
        }
        return candidates;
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
            candidates.push(makeCandidate(this, begin.index, blockEnd, PEMPrivateKeyRecognizer.BASE_SCORE, false));
            PEMPrivateKeyRecognizer.PEM_BEGIN_REGEX.lastIndex = blockEnd;
            begin = PEMPrivateKeyRecognizer.PEM_BEGIN_REGEX.exec(normalizedText);
        }
        return candidates;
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
