import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJCredentialEntity } from '@memberjunction/core-entities';
import { CredentialEngine, CredentialValuesUnreadableError } from '../CredentialEngine';

const CREDENTIAL_ID = '11111111-1111-1111-1111-111111111111';
const CIPHERTEXT = '$ENC$22222222-2222-2222-2222-222222222222$AES-256-GCM$iv$ct$tag';

interface EngineInternals {
    _loaded: boolean;
    _provider: IMetadataProvider | undefined;
    _credentials: MJCredentialEntity[];
    logAccess: (credential: MJCredentialEntity | null, contextUser: UserInfo | undefined, details: { success: boolean; errorMessage?: string }) => Promise<void>;
    updateLastUsedAt: () => Promise<void>;
}

function seedEngine(values: string) {
    const engine = new CredentialEngine();
    const internals = engine as unknown as EngineInternals;
    (engine as unknown as { _isLoaded: boolean })._isLoaded = true;
    internals._provider = {} as IMetadataProvider;
    internals._credentials = [{
        ID: CREDENTIAL_ID,
        Name: 'Secret Cred',
        Values: values,
        IsActive: true,
        IsDefault: true,
        ExpiresAt: null,
    } as unknown as MJCredentialEntity];
    const failures: string[] = [];
    internals.logAccess = async (_credential, _contextUser, details) => {
        if (details.errorMessage) failures.push(details.errorMessage);
    };
    internals.updateLastUsedAt = vi.fn(async () => undefined);
    return { engine, failures };
}

describe('CredentialEngine unreadable values redaction', () => {
    it('throws safe public error and logs safe code when credential remains encrypted', async () => {
        const { engine, failures } = seedEngine(CIPHERTEXT);
        const ReportUnavailable = vi.fn();
        engine.SetEncryptionDiagnosticResolver({ ReportUnavailable });

        let caught: unknown;
        try {
            await engine.getCredential('Secret Cred', { contextUser: { ID: 'user-1' } as UserInfo });
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(CredentialValuesUnreadableError);
        const err = caught as CredentialValuesUnreadableError;
        expect(err.StillEncrypted).toBe(true);
        expect(err.message).toBe('Encryption key unavailable — contact administrator');
        expect(ReportUnavailable).toHaveBeenCalledWith(CIPHERTEXT, CREDENTIAL_ID);
        expect(failures).toEqual(['ENCRYPTION_KEY_UNAVAILABLE']);
    });

    it('preserves safe credential error even if diagnostic resolver throws', async () => {
        const { engine } = seedEngine(CIPHERTEXT);
        engine.SetEncryptionDiagnosticResolver({
            ReportUnavailable: () => { throw new Error('internal env var name'); },
        });

        await expect(
            engine.getCredential('Secret Cred', { contextUser: { ID: 'user-1' } as UserInfo })
        ).rejects.toThrow('Encryption key unavailable — contact administrator');
    });
});
