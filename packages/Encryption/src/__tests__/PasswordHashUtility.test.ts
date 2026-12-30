import { describe, expect, it } from 'vitest';
import {
    DEFAULT_MAX_PASSWORD_LENGTH,
    DEFAULT_MIN_PASSWORD_LENGTH,
    GenerateMemorablePassword,
    HashPassword,
    IsValidPasswordHash,
    ValidatePasswordInput,
    VerifyPassword,
} from '../PasswordHashUtility';

describe('PasswordHashUtility (@memberjunction/encryption)', () => {
    it('hashes with salted scrypt$16384$8$1 and verifies with timingSafeEqual', async () => {
        const hash1 = await HashPassword('CEDAR-7K4M');
        const hash2 = await HashPassword('CEDAR-7K4M');

        expect(hash1).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]+={0,2}\$[A-Za-z0-9+/]+={0,2}$/);
        expect(IsValidPasswordHash(hash1)).toBe(true);
        expect(hash1).not.toBe(hash2);

        expect(await VerifyPassword('CEDAR-7K4M', hash1)).toBe(true);
        expect(await VerifyPassword('CEDAR-7K4M', hash2)).toBe(true);
        expect(await VerifyPassword('CEDAR-7K4N', hash1)).toBe(false);
        expect(await VerifyPassword('cedar-7k4m', hash1)).toBe(false);
        expect(await VerifyPassword('', hash1)).toBe(false);
    });

    it('enforces 4..100 char custom password bounds and fails closed on malformed hashes', async () => {
        expect(DEFAULT_MIN_PASSWORD_LENGTH).toBe(4);
        expect(DEFAULT_MAX_PASSWORD_LENGTH).toBe(100);
        expect(ValidatePasswordInput('abc').Valid).toBe(false);
        expect(ValidatePasswordInput('abcd').Valid).toBe(true);
        expect(ValidatePasswordInput('a'.repeat(100)).Valid).toBe(true);
        expect(ValidatePasswordInput('a'.repeat(101)).Valid).toBe(false);

        const maxHash = await HashPassword('x'.repeat(100));
        expect(await VerifyPassword('x'.repeat(100), maxHash)).toBe(true);
        expect(await VerifyPassword('x'.repeat(101), maxHash)).toBe(false);

        expect(IsValidPasswordHash('plaintext')).toBe(false);
        expect(IsValidPasswordHash('scrypt$512$8$1$AAAA$BBBB')).toBe(false);
        expect(await VerifyPassword('anything', 'plaintext')).toBe(false);
        expect(await VerifyPassword('anything', null)).toBe(false);
    });

    it('generates human-friendly WORD-XXXX memorable passwords with unambiguous characters', () => {
        const seen = new Set<string>();
        for (let i = 0; i < 40; i++) {
            const code = GenerateMemorablePassword();
            expect(code).toMatch(/^[A-Z]+-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
            const suffix = code.split('-')[1];
            expect(suffix).not.toMatch(/[01ILO]/);
            seen.add(code);
        }
        expect(seen.size).toBeGreaterThan(35);
    });
});
