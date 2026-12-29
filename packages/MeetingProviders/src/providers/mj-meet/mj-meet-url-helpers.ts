/**
 * Lightweight, zero-dependency pure URL and dial-in formatting helpers for MJ Meet server providers.
 *
 * Kept local to `@memberjunction/meeting-providers` so server packages never depend on the
 * browser LiveKit SDK package (`@memberjunction/livekit-room-core`).
 */

/** Number of digits in a standard North American Numbering Plan (NANP) local number. */
const NANP_LOCAL_DIGITS = 10; // 3-digit area code + 7-digit subscriber number
/** Number of digits in a NANP number including country code 1. */
const NANP_COUNTRY_DIGITS = 11; // '1' country prefix + 10-digit NANP number

/**
 * Formats the canonical `/meet/<JoinCode>` URL, optionally prefixed with `baseUrl`.
 */
export function FormatMJMeetJoinUrl(joinCode: string, baseUrl?: string | null): string {
    const cleanCode = joinCode.trim();
    const path = `/meet/${encodeURIComponent(cleanCode)}`;
    let cleanBase = (baseUrl ?? '').trim();
    while (cleanBase.endsWith('/')) {
        cleanBase = cleanBase.slice(0, -1);
    }
    return cleanBase ? `${cleanBase}${path}` : path;
}

/**
 * Strips whitespace, punctuation, and non-dialable characters from a phone number while
 * preserving an optional leading `+` for E.164 dialing. Returns `null` when no digits remain.
 */
export function NormalizeMJMeetDialInPhoneNumber(phoneNumber: string | null | undefined): string | null {
    if (!phoneNumber) {
        return null;
    }
    const trimmed = phoneNumber.trim();
    if (!trimmed) {
        return null;
    }
    const hasLeadingPlus = trimmed.startsWith('+');
    const digitsOnly = trimmed.replace(/\D+/g, '');
    if (!digitsOnly) {
        return null;
    }
    return hasLeadingPlus ? `+${digitsOnly}` : digitsOnly;
}

/**
 * Extracts only numeric DTMF digits from a dial-in PIN/conference code.
 */
export function NormalizeMJMeetDialInPin(pin: string | null | undefined): string | null {
    if (!pin) {
        return null;
    }
    const digitsOnly = pin.replace(/\D+/g, '');
    return digitsOnly.length > 0 ? digitsOnly : null;
}

/**
 * Formats a one-tap RFC-3966-compatible `tel:` URI for mobile/desktop phone dial-in,
 * inserting two DTMF pause commas (`,,`) before the numeric PIN and terminating `#`.
 */
export function FormatMJMeetDialInTelUri(
    phoneNumber: string | null | undefined,
    pin?: string | null
): string | null {
    const normalizedPhone = NormalizeMJMeetDialInPhoneNumber(phoneNumber);
    if (!normalizedPhone) {
        return null;
    }
    const normalizedPin = NormalizeMJMeetDialInPin(pin);
    if (normalizedPin) {
        return `tel:${normalizedPhone},,${normalizedPin}#`;
    }
    return `tel:${normalizedPhone}`;
}

/**
 * Formats a human-readable dial-in summary string suitable for invite details and tooltips.
 */
export function FormatMJMeetDialInDisplay(
    phoneNumber: string | null | undefined,
    pin?: string | null
): string | null {
    const normalizedPhone = NormalizeMJMeetDialInPhoneNumber(phoneNumber);
    if (!normalizedPhone) {
        return null;
    }
    const readablePhone = formatReadablePhoneNumber(normalizedPhone);
    const normalizedPin = NormalizeMJMeetDialInPin(pin);
    if (normalizedPin) {
        return `${readablePhone} · PIN ${normalizedPin}#`;
    }
    return readablePhone;
}

function formatReadablePhoneNumber(normalizedPhone: string): string {
    const digits = normalizedPhone.startsWith('+') ? normalizedPhone.slice(1) : normalizedPhone;
    if (digits.length === NANP_COUNTRY_DIGITS && digits.startsWith('1')) {
        return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`;
    }
    if (digits.length === NANP_LOCAL_DIGITS && !normalizedPhone.startsWith('+')) {
        return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    }
    return normalizedPhone;
}
