import { NormalizeUUID } from '@memberjunction/global';
import { LogErrorEx, WithoutDiagnosticCapture } from '@memberjunction/core';

/** Code carried by {@link EncryptionKeyUnavailableError}, for checks across package copies. */
export const ENCRYPTION_KEY_UNAVAILABLE = 'ENCRYPTION_KEY_UNAVAILABLE';

/**
 * Thrown when an encryption key's source has no material for it on this install, for example
 * when the environment variable an `EnvVarKeySource` key names is not set.
 */
export class EncryptionKeyUnavailableError extends Error {
    public readonly Code = ENCRYPTION_KEY_UNAVAILABLE;

    /**
     * @param KeyID - The encryption key's ID
     * @param KeyName - The encryption key's name
     * @param SourceName - The key source's name (e.g. "Environment Variable")
     * @param LookupValue - Where the source looks for the key (e.g. the environment variable name)
     */
    constructor(
        public readonly KeyID: string,
        public readonly KeyName: string,
        public readonly SourceName: string,
        public readonly LookupValue: string,
        public readonly KeyVersion: string | null = null,
        public readonly Operation: EncryptionKeyDiagnostic['Operation'] = 'Read'
    ) {
        super(ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE);
        this.name = 'EncryptionKeyUnavailableError';
        for (const key of ['KeyName', 'LookupValue', 'SourceName']) {
            Object.defineProperty(this, key, { enumerable: false });
        }
    }
}

/**
 * Whether `err` is an {@link EncryptionKeyUnavailableError}. Checks the code rather than
 * `instanceof`, so it holds when two copies of this package are loaded.
 */
export function IsEncryptionKeyUnavailable(err: unknown): err is EncryptionKeyUnavailableError {
    return err instanceof Error && (err as { Code?: unknown }).Code === ENCRYPTION_KEY_UNAVAILABLE;
}

export const ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE = 'Encryption key unavailable — contact administrator';

export interface EncryptionKeyDiagnostic {
    readonly Code: typeof ENCRYPTION_KEY_UNAVAILABLE;
    readonly KeyID: string;
    readonly KeyName: string;
    readonly SourceName: string;
    readonly LookupName: string;
    readonly KeyVersion: string | null;
    readonly Operation: 'Read' | 'Write' | 'Startup';
}

// Suppress repeated reports during a typical configuration recovery window.
const diagnosticIntervalMs = 15 * 60 * 1000;
// Bound memory even with many historical versions.
const maxDiagnostics = 4096;
const reportedKeys = new Map<string, number>();
type DiagnosticInput = EncryptionKeyDiagnostic | EncryptionKeyUnavailableError;

function diagnosticFor(input: DiagnosticInput): EncryptionKeyDiagnostic {
    return {
        Code: ENCRYPTION_KEY_UNAVAILABLE, KeyID: NormalizeUUID(input.KeyID),
        KeyName: input.KeyName, SourceName: input.SourceName,
        LookupName: 'LookupName' in input ? input.LookupName : input.LookupValue,
        KeyVersion: input.KeyVersion ?? null, Operation: input.Operation ?? 'Read'
    };
}

function identity(d: EncryptionKeyDiagnostic): string {
    return JSON.stringify([d.KeyID, d.KeyVersion, d.SourceName, d.LookupName, d.Operation, d.Code]);
}

export function ResetEncryptionKeyUnavailableDiagnostic(input: DiagnosticInput): void {
    if (!reportedKeys.size) return;
    const diagnostic = diagnosticFor(input);
    for (const Operation of ['Read', 'Write', 'Startup'] as const) {
        reportedKeys.delete(identity({ ...diagnostic, Operation }));
    }
}

export interface EncryptionKeyDiagnosticExtra {
    readonly Reason?: 'Missing' | 'InvalidLength' | 'SourceError';
    readonly ErrorClass?: string;
}

export function ReportEncryptionKeyUnavailable(input: DiagnosticInput, extra?: EncryptionKeyDiagnosticExtra): void {
    const metadata = diagnosticFor(input);
    const id = identity(metadata);
    const now = Date.now();
    for (const [key, expiry] of reportedKeys) {
        if (expiry <= now) reportedKeys.delete(key);
    }
    if (reportedKeys.has(id)) return;
    if (reportedKeys.size >= maxDiagnostics) {
        const oldest = reportedKeys.keys().next();
        if (!oldest.done) reportedKeys.delete(oldest.value);
    }
    reportedKeys.set(id, now + diagnosticIntervalMs);
    WithoutDiagnosticCapture(() => LogErrorEx({
        message: ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE,
        category: 'Encryption', severity: 'warning', metadata: { ...metadata, ...(extra ?? {}) }
    }));
}
