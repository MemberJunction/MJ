import {
    DEFAULT_MAX_RECORDING_FILE_SIZE_BYTES,
    HARD_MAX_RECORDING_FILE_SIZE_BYTES,
    type DownloadedRecordingContent,
} from './meeting-recording-types.js';

/** Per-request download timeout (2 minutes) for binary meeting audio/video downloads. */
export const RECORDING_DOWNLOAD_TIMEOUT_MS = 120_000;
/** Maximum redirect hops followed during a recording download (1 hop from API to signed CDN URL). */
const MAX_RECORDING_REDIRECT_HOPS = 1;

/**
 * Thrown when a meeting recording exceeds the configured or maximum allowed byte ceiling,
 * either via `Content-Length` pre-check or during incremental stream consumption.
 */
export class RecordingFileSizeLimitError extends Error {
    public readonly MaxBytes: number;
    public readonly ObservedBytes: number;

    constructor(maxBytes: number, observedBytes: number, providerName: string) {
        super(
            `${providerName} recording exceeds maximum permitted file size (${observedBytes} bytes > limit ${maxBytes} bytes).`
        );
        this.name = 'RecordingFileSizeLimitError';
        this.MaxBytes = maxBytes;
        this.ObservedBytes = observedBytes;
    }
}

/**
 * Host predicate used to prevent SSRF and credential leakage on recording downloads and redirects.
 */
export interface RecordingHostPolicy {
    ProviderDisplayName: string;
    /** Returns true iff the parsed HTTPS URL is trusted to receive the initial or redirected request. */
    IsTrustedHost: (hostname: string) => boolean;
    /** Returns true iff the Bearer Authorization header may be sent to this trusted host. */
    AllowBearerOnHost: (hostname: string) => boolean;
}

/** Checks whether `hostname` equals `domain` or is a strict subdomain of `domain`. */
export function IsDomainOrSubdomain(hostname: string, domain: string): boolean {
    const normalizedHost = hostname.trim().toLowerCase();
    const normalizedDomain = domain.trim().toLowerCase();
    return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

/** Strict SSRF host policy for Zoom cloud recording downloads (`*.zoom.us`, `*.zoomgov.com`). */
export const ZOOM_RECORDING_HOST_POLICY: RecordingHostPolicy = {
    ProviderDisplayName: 'Zoom',
    IsTrustedHost: (hostname: string) =>
        IsDomainOrSubdomain(hostname, 'zoom.us') || IsDomainOrSubdomain(hostname, 'zoomgov.com'),
    AllowBearerOnHost: (hostname: string) =>
        IsDomainOrSubdomain(hostname, 'zoom.us') || IsDomainOrSubdomain(hostname, 'zoomgov.com'),
};

/**
 * Strict SSRF host policy for Microsoft Teams recording downloads.
 * Bearer tokens are sent ONLY to `graph.microsoft.com` and stripped on redirects to SharePoint/OneDrive/svc.ms.
 */
export const TEAMS_RECORDING_HOST_POLICY: RecordingHostPolicy = {
    ProviderDisplayName: 'Microsoft Teams',
    IsTrustedHost: (hostname: string) =>
        hostname.trim().toLowerCase() === 'graph.microsoft.com' ||
        IsDomainOrSubdomain(hostname, 'sharepoint.com') ||
        IsDomainOrSubdomain(hostname, 'onedrive.com') ||
        IsDomainOrSubdomain(hostname, 'svc.ms'),
    AllowBearerOnHost: (hostname: string) => hostname.trim().toLowerCase() === 'graph.microsoft.com',
};

/**
 * Strict SSRF host policy for Google Meet / Drive recording downloads.
 * Bearer tokens are sent ONLY to `www.googleapis.com` and stripped on redirects to `*.googleusercontent.com`.
 */
export const GOOGLE_RECORDING_HOST_POLICY: RecordingHostPolicy = {
    ProviderDisplayName: 'Google Meet',
    IsTrustedHost: (hostname: string) =>
        hostname.trim().toLowerCase() === 'www.googleapis.com' ||
        IsDomainOrSubdomain(hostname, 'googleusercontent.com'),
    AllowBearerOnHost: (hostname: string) => hostname.trim().toLowerCase() === 'www.googleapis.com',
};

/** Validates that a recording URL is HTTPS and allowed by the provider's {@link RecordingHostPolicy}. */
export function AssertTrustedRecordingUrl(rawUrl: string, policy: RecordingHostPolicy): URL {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error(`${policy.ProviderDisplayName} recording download URL is malformed.`);
    }
    if (parsed.protocol !== 'https:' || !policy.IsTrustedHost(parsed.hostname)) {
        throw new Error(
            `Refusing to download ${policy.ProviderDisplayName} recording from untrusted host '${parsed.hostname}'.`
        );
    }
    return parsed;
}

/** Resolves and clamps the effective byte ceiling for a recording download. */
export function ResolveEffectiveMaxRecordingBytes(maxBytes?: number): number {
    if (maxBytes === undefined) {
        return DEFAULT_MAX_RECORDING_FILE_SIZE_BYTES;
    }
    if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
        throw new Error('MaxFileSizeBytes must be a positive finite number.');
    }
    return Math.min(HARD_MAX_RECORDING_FILE_SIZE_BYTES, Math.floor(maxBytes));
}

async function readResponseWithSizeLimit(
    response: Response,
    maxBytes: number,
    providerDisplayName: string
): Promise<Buffer> {
    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
        const declaredSize = Number(contentLengthHeader);
        if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
            if (response.body) {
                await response.body.cancel().catch(() => undefined);
            }
            throw new RecordingFileSizeLimitError(maxBytes, declaredSize, providerDisplayName);
        }
    }

    if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }
                if (value && value.byteLength > 0) {
                    totalBytes += value.byteLength;
                    if (totalBytes > maxBytes) {
                        await reader.cancel().catch(() => undefined);
                        throw new RecordingFileSizeLimitError(maxBytes, totalBytes, providerDisplayName);
                    }
                    chunks.push(value);
                }
            }
        } finally {
            reader.releaseLock();
        }

        return Buffer.concat(chunks, totalBytes);
    }

    const arrayBuf = await response.arrayBuffer();
    if (arrayBuf.byteLength > maxBytes) {
        throw new RecordingFileSizeLimitError(maxBytes, arrayBuf.byteLength, providerDisplayName);
    }
    return Buffer.from(arrayBuf);
}

/**
 * Downloads a binary recording with strict SSRF host validation, safe OAuth bearer handling
 * (never leaking Bearer tokens across redirects to untrusted or non-API hosts), and bounded
 * memory consumption enforced against `Content-Length` and the incremental byte stream.
 */
export async function DownloadBoundedRecording(params: {
    DownloadUrl: string;
    AccessToken: string;
    Policy: RecordingHostPolicy;
    FallbackMimeType: string;
    MaxBytes?: number;
    BuildError: (actionLabel: string, status: number, detail: string) => Error;
}): Promise<DownloadedRecordingContent> {
    const effectiveMaxBytes = ResolveEffectiveMaxRecordingBytes(params.MaxBytes);
    let currentUrl = AssertTrustedRecordingUrl(params.DownloadUrl, params.Policy);
    let allowAuthHeader = params.Policy.AllowBearerOnHost(currentUrl.hostname);

    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_RECORDING_REDIRECT_HOPS; hop++) {
        const headers: Record<string, string> = {
            Accept: '*/*',
        };
        if (allowAuthHeader) {
            headers.Authorization = `Bearer ${params.AccessToken}`;
        }

        const currentResponse = await fetch(currentUrl.toString(), {
            method: 'GET',
            headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(RECORDING_DOWNLOAD_TIMEOUT_MS),
        });

        if (currentResponse.status >= 300 && currentResponse.status < 400) {
            if (hop === MAX_RECORDING_REDIRECT_HOPS) {
                throw new Error(
                    `${params.Policy.ProviderDisplayName} recording download exceeded maximum redirects (${MAX_RECORDING_REDIRECT_HOPS}).`
                );
            }
            const location = currentResponse.headers.get('location');
            if (!location) {
                throw new Error(
                    `${params.Policy.ProviderDisplayName} recording download redirect (${currentResponse.status}) missing Location header.`
                );
            }
            currentUrl = AssertTrustedRecordingUrl(new URL(location, currentUrl).toString(), params.Policy);
            // Never forward Bearer tokens on redirect hops (signed CDN URLs carry their own auth).
            allowAuthHeader = false;
            continue;
        }

        response = currentResponse;
        break;
    }

    if (!response) {
        throw new Error(`${params.Policy.ProviderDisplayName} recording download did not produce a response.`);
    }

    if (!response.ok) {
        const detail = await response.text();
        throw params.BuildError('recording download', response.status, detail);
    }

    const buffer = await readResponseWithSizeLimit(
        response,
        effectiveMaxBytes,
        params.Policy.ProviderDisplayName
    );
    const rawContentType = response.headers.get('content-type')?.split(';')[0]?.trim();
    const mimeType =
        rawContentType && rawContentType.toLowerCase() !== 'application/octet-stream'
            ? rawContentType
            : params.FallbackMimeType;

    return {
        Buffer: buffer,
        MimeType: mimeType,
        SizeBytes: buffer.byteLength,
    };
}
