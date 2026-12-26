/**
 * Pure mathematical checksum and format validators for Stage-1 PII recognizers.
 *
 * Zero dependencies, strict linear time.
 */

/** ISO-3166 per-country exact IBAN lengths (2-letter country code + 2 check digits + BBAN). */
export const IBAN_COUNTRY_LENGTHS: Readonly<Record<string, number>> = {
    AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22,
    BH: 22, BI: 27, BR: 29, BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24,
    DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18,
    FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27,
    GT: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27,
    JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20,
    LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27,
    MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28,
    PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24, SC: 31,
    SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28,
    TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

/** Valid IRS Employer Identification Number (EIN) two-digit campus prefixes. */
export const VALID_EIN_PREFIXES: ReadonlySet<string> = new Set([
    '01', '02', '03', '04', '05', '06',
    '10', '11', '12', '13', '14', '15', '16',
    '20', '21', '22', '23', '24', '25', '26', '27',
    '30', '31', '32', '33', '34', '35', '36', '37', '38', '39',
    '40', '41', '42', '43', '44', '45', '46', '47', '48',
    '50', '51', '52', '53', '54', '55', '56', '57', '58', '59',
    '60', '61', '62', '63', '64', '65', '66', '67', '68',
    '71', '72', '73', '74', '75', '76', '77',
    '80', '81', '82', '83', '84', '85', '86', '87', '88',
    '90', '91', '92', '93', '94', '95', '98', '99',
]);

/** Result of validating an IPv4 or IPv6 literal. */
export interface IPValidationResult {
    Valid: boolean;
    IsLoopbackOrPrivate: boolean;
}

const ASCII_ZERO = 0x30; // ASCII '0' code point
const ASCII_NINE = 0x39; // ASCII '9' code point
const ASCII_UPPER_A = 0x41; // ASCII 'A' code point
const ASCII_UPPER_Z = 0x5a; // ASCII 'Z' code point
const CMS_NPI_LUHN_PREFIX = '80840';

/** Returns true when every character in `value` is an ASCII digit `0-9`. */
function isAllDigits(value: string): boolean {
    if (value.length === 0) {
        return false;
    }
    for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        if (c < ASCII_ZERO || c > ASCII_NINE) {
            return false;
        }
    }
    return true;
}

/** Strips spaces and hyphens from a raw numeric identifier string. */
export function StripDigitSeparators(raw: string): string {
    return raw.replace(/[\s-]+/g, '');
}

/**
 * Validates a digit-only string using the Luhn mod-10 checksum algorithm.
 */
export function ValidateLuhn(digits: string): boolean {
    if (!isAllDigits(digits) || digits.length < 2) {
        return false;
    }
    let sum = 0;
    let shouldDouble = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let digit = digits.charCodeAt(i) - ASCII_ZERO;
        if (shouldDouble) {
            digit *= 2;
            if (digit > 9) {
                digit -= 9;
            }
        }
        sum += digit;
        shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
}

/** Rejects degenerate all-identical or strictly sequential digit runs (e.g., `0000...`, `1234567890...`). */
function isDegenerateDigitSequence(digits: string): boolean {
    let allSame = true;
    let ascending = true;
    let descending = true;
    for (let i = 1; i < digits.length; i++) {
        const prev = digits.charCodeAt(i - 1) - ASCII_ZERO;
        const curr = digits.charCodeAt(i) - ASCII_ZERO;
        if (curr !== prev) {
            allSame = false;
        }
        if (curr !== (prev + 1) % 10) {
            ascending = false;
        }
        if (curr !== (prev + 9) % 10) {
            descending = false;
        }
    }
    return allSame || ascending || descending;
}

/**
 * Validates major payment card IIN/BIN prefix and length rules
 * (Visa, MasterCard, Amex, Discover, JCB, Diners Club).
 */
export function ValidateCreditCardBin(digits: string): boolean {
    const len = digits.length;
    if (len < 13 || len > 19 || !isAllDigits(digits)) {
        return false;
    }
    const p2 = Number(digits.slice(0, 2));
    const p3 = Number(digits.slice(0, 3));
    const p4 = Number(digits.slice(0, 4));

    // Visa: starts with 4, length 13, 16, or 19
    if (digits[0] === '4' && (len === 13 || len === 16 || len === 19)) {
        return true;
    }
    // MasterCard: 51-55 or 2221-2720, length 16
    if (len === 16 && ((p2 >= 51 && p2 <= 55) || (p4 >= 2221 && p4 <= 2720))) {
        return true;
    }
    // Amex: 34 or 37, length 15
    if (len === 15 && (p2 === 34 || p2 === 37)) {
        return true;
    }
    // Discover: 6011, 65, or 644-649, length 16 or 19
    if ((len === 16 || len === 19) && (p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649))) {
        return true;
    }
    // JCB: 3528-3589, length 16-19
    if (len >= 16 && len <= 19 && p4 >= 3528 && p4 <= 3589) {
        return true;
    }
    // Diners Club: 300-305, 36, 38-39, length 14-19
    if (len >= 14 && len <= 19 && ((p3 >= 300 && p3 <= 305) || p2 === 36 || p2 === 38 || p2 === 39)) {
        return true;
    }
    return false;
}

/**
 * Full payment card validator on a pre-stripped ASCII digit string (zero regex overhead for hot scanner paths).
 */
export function ValidateCreditCardDigits(digits: string): boolean {
    if (!ValidateCreditCardBin(digits)) {
        return false;
    }
    if (isDegenerateDigitSequence(digits)) {
        return false;
    }
    return ValidateLuhn(digits);
}

/**
 * Full payment card validator combining IIN/BIN prefix checks, degenerate sequence rejection, and Luhn mod-10.
 */
export function ValidateCreditCard(raw: string): boolean {
    return ValidateCreditCardDigits(StripDigitSeparators(raw));
}

/**
 * Validates a 10-digit US CMS National Provider Identifier (NPI) using the `80840`-prefixed Luhn rule.
 */
export function ValidateUSNPI(raw: string): boolean {
    const digits = StripDigitSeparators(raw);
    if (digits.length !== 10 || !isAllDigits(digits)) {
        return false;
    }
    if (digits[0] !== '1' && digits[0] !== '2') {
        return false;
    }
    return ValidateLuhn(CMS_NPI_LUHN_PREFIX + digits);
}

/**
 * Validates an International Bank Account Number (IBAN) against ISO-3166 per-country lengths
 * and ISO-7064 Mod-97-10 checksum.
 */
export function ValidateIBAN(raw: string): boolean {
    const cleaned = raw.replace(/[\s-]+/g, '').toUpperCase();
    if (cleaned.length < 15 || cleaned.length > 34) {
        return false;
    }
    const country = cleaned.slice(0, 2);
    const expectedLength = IBAN_COUNTRY_LENGTHS[country];
    if (expectedLength === undefined || cleaned.length !== expectedLength) {
        return false;
    }
    if (!isAllDigits(cleaned.slice(2, 4))) {
        return false;
    }
    const checkNum = Number(cleaned.slice(2, 4));
    if (checkNum < 2 || checkNum > 98) {
        return false;
    }

    const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
    let remainder = 0;
    for (let i = 0; i < rearranged.length; i++) {
        const code = rearranged.charCodeAt(i);
        if (code >= ASCII_ZERO && code <= ASCII_NINE) {
            remainder = (remainder * 10 + (code - ASCII_ZERO)) % 97;
        } else if (code >= ASCII_UPPER_A && code <= ASCII_UPPER_Z) {
            const val = code - ASCII_UPPER_A + 10;
            remainder = (remainder * 100 + val) % 97;
        } else {
            return false;
        }
    }
    return remainder === 1;
}

/**
 * Validates a 9-digit US ABA routing transit number using Federal Reserve district prefixes
 * and the weighted checksum `3(d1+d4+d7) + 7(d2+d5+d8) + (d3+d6+d9) === 0 (mod 10)`.
 */
export function ValidateUSABARouting(raw: string): boolean {
    const digits = StripDigitSeparators(raw);
    if (digits.length !== 9 || !isAllDigits(digits) || digits === '000000000') {
        return false;
    }
    const prefix = Number(digits.slice(0, 2));
    const validPrefix =
        (prefix >= 0 && prefix <= 12) ||
        (prefix >= 21 && prefix <= 32) ||
        (prefix >= 61 && prefix <= 72) ||
        prefix === 80;
    if (!validPrefix) {
        return false;
    }
    const d = (idx: number): number => digits.charCodeAt(idx) - ASCII_ZERO;
    const weightedSum =
        3 * (d(0) + d(3) + d(6)) +
        7 * (d(1) + d(4) + d(7)) +
        (d(2) + d(5) + d(8));
    return weightedSum % 10 === 0;
}

/**
 * Validates a 9-digit US Social Security Number against SSA area/group/serial rules:
 * area not in `{000, 666, 900-999}`, group `!= 00`, serial `!= 0000`.
 */
export function ValidateUSSSN(raw: string): boolean {
    const digits = StripDigitSeparators(raw);
    if (digits.length !== 9 || !isAllDigits(digits)) {
        return false;
    }
    const area = Number(digits.slice(0, 3));
    const group = Number(digits.slice(3, 5));
    const serial = Number(digits.slice(5, 9));
    if (area === 0 || area === 666 || area >= 900) {
        return false;
    }
    return group !== 0 && serial !== 0;
}

/**
 * Validates a 9-digit US IRS Individual Taxpayer Identification Number (ITIN):
 * starts with `9`, middle group in IRS ranges (`50-65`, `70-88`, `90-92`, `94-99`), serial `!= 0000`.
 */
export function ValidateUSITIN(raw: string): boolean {
    const digits = StripDigitSeparators(raw);
    if (digits.length !== 9 || !isAllDigits(digits) || digits[0] !== '9') {
        return false;
    }
    const group = Number(digits.slice(3, 5));
    const serial = Number(digits.slice(5, 9));
    const validGroup =
        (group >= 50 && group <= 65) ||
        (group >= 70 && group <= 88) ||
        (group >= 90 && group <= 92) ||
        (group >= 94 && group <= 99);
    return validGroup && serial !== 0;
}

/**
 * Validates a 9-digit US IRS Employer Identification Number (EIN) against the valid campus prefix table.
 */
export function ValidateUSEIN(raw: string): boolean {
    const digits = StripDigitSeparators(raw);
    if (digits.length !== 9 || !isAllDigits(digits)) {
        return false;
    }
    return VALID_EIN_PREFIXES.has(digits.slice(0, 2));
}

/**
 * Validates an IPv4 address string and reports whether it is loopback, unspecified, link-local, or RFC-1918 private.
 */
export function ValidateIPv4(text: string): IPValidationResult {
    const len = text.length;
    if (len < 7 || len > 15) {
        return { Valid: false, IsLoopbackOrPrivate: false };
    }
    let octetIndex = 0;
    let octetVal = 0;
    let octetDigits = 0;
    let firstOctet = 0;
    let secondOctet = 0;

    for (let i = 0; i <= len; i++) {
        const code = i < len ? text.charCodeAt(i) : 0x2e; // sentinel '.' at end
        if (code === 0x2e) {
            if (octetDigits === 0 || octetVal > 255 || octetIndex >= 4) {
                return { Valid: false, IsLoopbackOrPrivate: false };
            }
            if (octetIndex === 0) {
                firstOctet = octetVal;
            } else if (octetIndex === 1) {
                secondOctet = octetVal;
            }
            octetIndex++;
            octetVal = 0;
            octetDigits = 0;
        } else if (code >= ASCII_ZERO && code <= ASCII_NINE) {
            if (octetDigits === 1 && octetVal === 0) {
                return { Valid: false, IsLoopbackOrPrivate: false }; // Reject leading zero (e.g. `01`)
            }
            octetDigits++;
            if (octetDigits > 3) {
                return { Valid: false, IsLoopbackOrPrivate: false };
            }
            octetVal = octetVal * 10 + (code - ASCII_ZERO);
        } else {
            return { Valid: false, IsLoopbackOrPrivate: false };
        }
    }
    if (octetIndex !== 4) {
        return { Valid: false, IsLoopbackOrPrivate: false };
    }
    const isPrivateOrLoopback =
        firstOctet === 0 ||
        firstOctet === 10 ||
        firstOctet === 127 ||
        (firstOctet === 169 && secondOctet === 254) ||
        (firstOctet === 172 && secondOctet >= 16 && secondOctet <= 31) ||
        (firstOctet === 192 && secondOctet === 168);
    return { Valid: true, IsLoopbackOrPrivate: isPrivateOrLoopback };
}

/** Returns true when `segment` is 1..4 ASCII hexadecimal digits. */
function isHexGroup(segment: string): boolean {
    if (segment.length === 0 || segment.length > 4) {
        return false;
    }
    for (let i = 0; i < segment.length; i++) {
        const c = segment.charCodeAt(i);
        const isHex =
            (c >= 0x30 && c <= 0x39) ||
            (c >= 0x41 && c <= 0x46) ||
            (c >= 0x61 && c <= 0x66);
        if (!isHex) {
            return false;
        }
    }
    return true;
}

/**
 * Validates a canonical or zero-compressed IPv6 address and reports loopback/private status.
 */
export function ValidateIPv6(text: string): IPValidationResult {
    if (!text.includes(':') || text.length < 2 || text.length > 39) {
        return { Valid: false, IsLoopbackOrPrivate: false };
    }
    const doubleColonIdx = text.indexOf('::');
    if (doubleColonIdx >= 0 && text.indexOf('::', doubleColonIdx + 2) >= 0) {
        return { Valid: false, IsLoopbackOrPrivate: false };
    }
    if (text.includes(':::')) {
        return { Valid: false, IsLoopbackOrPrivate: false };
    }

    const halves = doubleColonIdx >= 0 ? text.split('::') : [text];
    const leftGroups = halves[0].length > 0 ? halves[0].split(':') : [];
    const rightGroups = halves.length === 2 && halves[1].length > 0 ? halves[1].split(':') : [];
    const totalGroups = leftGroups.length + rightGroups.length;

    if (doubleColonIdx >= 0 ? totalGroups >= 8 : totalGroups !== 8) {
        return { Valid: false, IsLoopbackOrPrivate: false };
    }
    for (const g of leftGroups) {
        if (!isHexGroup(g)) {
            return { Valid: false, IsLoopbackOrPrivate: false };
        }
    }
    for (const g of rightGroups) {
        if (!isHexGroup(g)) {
            return { Valid: false, IsLoopbackOrPrivate: false };
        }
    }

    const lower = text.toLowerCase();
    const firstHex = leftGroups.length > 0 ? parseInt(leftGroups[0], 16) : 0;
    const isAllZerosExceptLastOne =
        lower === '::1' ||
        lower === '::' ||
        (leftGroups.every((g) => parseInt(g, 16) === 0) &&
            rightGroups.slice(0, -1).every((g) => parseInt(g, 16) === 0) &&
            (rightGroups.length === 0 || parseInt(rightGroups[rightGroups.length - 1], 16) <= 1));
    const isUla = leftGroups.length > 0 && (firstHex & 0xfe00) === 0xfc00;
    const isLinkLocal = leftGroups.length > 0 && (firstHex & 0xffc0) === 0xfe80;
    return { Valid: true, IsLoopbackOrPrivate: isAllZerosExceptLastOne || isUla || isLinkLocal };
}
