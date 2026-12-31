/**
 * @module @memberjunction/teams-app-manifest
 * @description Reads an agent logo from a data URL or an https URL, with a time and size limit.
 */

/** The image types an agent logo can have. */
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'] as const;
export type LogoType = (typeof LOGO_TYPES)[number];

/** A logo that was read. */
export interface LogoImage {
    Type: LogoType;
    Bytes: Uint8Array;
}

/** A logo, or why it could not be read. */
export type LogoResult = { Ok: true; Logo: LogoImage } | { Ok: false; Reason: string };

/** Options of {@link ReadAgentLogo}. Tests pass a fake fetch and a short timeout. */
export interface LogoReadOptions {
    FetchFn?: typeof fetch;
    TimeoutMs?: number;
}

/** A logo download stops after 5 seconds, so a slow host cannot hold up a package build or an icon request. */
export const LOGO_TIMEOUT_MS = 5_000;

/** A logo is at most 2 MB. An icon is 192×192, so a larger file is not a logo. */
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/** A logo host needs one or two redirects; more is a loop or a misconfigured host. */
export const MAX_LOGO_REDIRECTS = 3;

/** HTTP statuses that redirect to the URL in the Location header. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Splits a data URL into its media type, its parameters, the base64 marker and its data. */
const DATA_URL = /^data:([^;,]+)((?:;[^;,]*)*?)(;base64)?,(.*)$/s;

/**
 * Reads a logo. Only data URLs and https URLs are read. Redirects are followed by hand, so no request
 * ever goes to a URL that does not use https.
 * Never throws: a logo that cannot be read gives `{ Ok: false, Reason }`.
 */
export async function ReadAgentLogo(logoURL: string, options: LogoReadOptions = {}): Promise<LogoResult> {
    const url = logoURL.trim();
    if (url.startsWith('data:')) {
        return readDataURL(url);
    }
    if (!url.startsWith('https://')) {
        return { Ok: false, Reason: 'The logo URL must start with https:// or data:.' };
    }
    return downloadLogo(url, options);
}

function readDataURL(url: string): LogoResult {
    const match = DATA_URL.exec(url);
    const type = match?.[1].toLowerCase() ?? '';
    if (!match || !isLogoType(type)) {
        return { Ok: false, Reason: 'The logo data URL is not a PNG, JPEG, GIF, WebP or SVG image.' };
    }
    let bytes: Uint8Array;
    try {
        bytes = match[3] ? new Uint8Array(Buffer.from(match[4], 'base64')) : new TextEncoder().encode(decodeURIComponent(match[4]));
    } catch (error) {
        return { Ok: false, Reason: `The logo data URL could not be decoded: ${error instanceof Error ? error.message : String(error)}` };
    }
    return bytes.length > MAX_LOGO_BYTES ? tooLarge() : { Ok: true, Logo: { Type: type, Bytes: bytes } };
}

async function downloadLogo(url: string, options: LogoReadOptions): Promise<LogoResult> {
    const timeoutMs = options.TimeoutMs ?? LOGO_TIMEOUT_MS;
    const fetchFn = options.FetchFn ?? fetch;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
        let currentURL = url;
        for (let hop = 0; ; hop++) {
            const response = await fetchFn(currentURL, { redirect: 'manual', signal });
            const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null;
            if (!location) {
                return await readResponse(response);
            }
            if (hop >= MAX_LOGO_REDIRECTS) {
                return { Ok: false, Reason: `The logo URL redirected more than ${MAX_LOGO_REDIRECTS} times.` };
            }
            const next = new URL(location, currentURL);
            if (next.protocol !== 'https:') {
                return { Ok: false, Reason: 'The logo URL redirected to a URL that does not use https.' };
            }
            currentURL = next.href;
        }
    } catch (error) {
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
            return { Ok: false, Reason: `The logo download took more than ${timeoutMs / 1000} seconds.` };
        }
        return { Ok: false, Reason: `The logo download failed: ${error instanceof Error ? error.message : String(error)}` };
    }
}

async function readResponse(response: Response): Promise<LogoResult> {
    if (!response.ok) {
        return { Ok: false, Reason: `The logo host answered ${response.status}.` };
    }
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!isLogoType(type)) {
        return { Ok: false, Reason: `The logo is not a PNG, JPEG, GIF, WebP or SVG image (content type "${type}").` };
    }
    const bytes = await readLimited(response);
    return bytes ? { Ok: true, Logo: { Type: type, Bytes: bytes } } : tooLarge();
}

/** Reads the body, and stops at the size limit. Null when the body is too large. */
async function readLimited(response: Response): Promise<Uint8Array | null> {
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > MAX_LOGO_BYTES || !response.body) {
        return declared > MAX_LOGO_BYTES ? null : new Uint8Array(0);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
        total += next.value.length;
        if (total > MAX_LOGO_BYTES) {
            await reader.cancel();
            return null;
        }
        chunks.push(next.value);
    }
    return new Uint8Array(Buffer.concat(chunks));
}

function isLogoType(type: string): type is LogoType {
    return (LOGO_TYPES as readonly string[]).includes(type);
}

function tooLarge(): LogoResult {
    return { Ok: false, Reason: 'The logo is larger than 2 MB.' };
}
