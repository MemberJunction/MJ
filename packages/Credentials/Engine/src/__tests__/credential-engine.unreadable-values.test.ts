import { describe, expect, it, vi } from 'vitest';
import { CredentialEngine } from '../CredentialEngine';
import { CredentialValuesUnreadableError } from '../types';

describe('CredentialValuesUnreadableError', () => {
    it('returns the generic administrator message when values remain encrypted', () => {
        const err = new CredentialValuesUnreadableError('Prod Secret', 'cred-1', true);
        expect(err.Code).toBe('ENCRYPTION_KEY_UNAVAILABLE');
        expect(err.StillEncrypted).toBe(true);
        expect(err.message).toBe('Encryption key unavailable — contact administrator');
        expect(err.message).not.toContain('Prod Secret');
        expect(err.message).not.toContain('cred-1');
    });

    it('throws CredentialValuesUnreadableError and invokes diagnostic resolver on still-encrypted values', () => {
        const engine = CredentialEngine.Instance;
        const report = vi.fn();
        engine.SetEncryptionDiagnosticResolver({ ReportUnavailable: report });
        const parse = (engine as unknown as {
            parseCredentialValues(v: string, c?: { ID: string; Name: string }): Record<string, string>;
        }).parseCredentialValues.bind(engine);
        expect(() => parse('$ENC$key-1$AES-256-GCM$iv$ct$tag', { ID: 'cred-1', Name: 'Prod Secret' }))
            .toThrow(CredentialValuesUnreadableError);
        expect(report).toHaveBeenCalledWith('$ENC$key-1$AES-256-GCM$iv$ct$tag', 'cred-1');
    });
});
