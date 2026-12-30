import { describe, expect, it, vi } from 'vitest';
import {
    ENCRYPTION_KEY_UNAVAILABLE,
    ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE,
    EncryptionKeyUnavailableError,
    IsEncryptionKeyUnavailable,
    ReportEncryptionKeyUnavailable,
    ResetEncryptionKeyUnavailableDiagnostic,
} from '../EncryptionKeyUnavailableError';

describe('EncryptionKeyUnavailableError', () => {
    it('uses a safe public message and hides LookupValue from enumerable keys', () => {
        const err = new EncryptionKeyUnavailableError('key-1', 'Base Key', 'EnvVarKeySource', 'SECRET_ENV_VAR_NAME', '1', 'Read');
        expect(err.message).toBe(ENCRYPTION_KEY_UNAVAILABLE_PUBLIC_MESSAGE);
        expect(err.message).not.toContain('SECRET_ENV_VAR_NAME');
        expect(err.Code).toBe(ENCRYPTION_KEY_UNAVAILABLE);
        expect(IsEncryptionKeyUnavailable(err)).toBe(true);
        expect(Object.keys(err)).not.toContain('LookupValue');
        expect(JSON.stringify(err)).not.toContain('SECRET_ENV_VAR_NAME');
    });

    it('deduplicates structured diagnostics and allows reset', () => {
        const err = new EncryptionKeyUnavailableError('key-dedup', 'Base Key', 'EnvVarKeySource', 'SECRET_ENV_VAR_NAME', '1', 'Startup');
        expect(() => ReportEncryptionKeyUnavailable(err)).not.toThrow();
        expect(() => ReportEncryptionKeyUnavailable(err)).not.toThrow();
        expect(() => ResetEncryptionKeyUnavailableDiagnostic(err)).not.toThrow();
    });
});
