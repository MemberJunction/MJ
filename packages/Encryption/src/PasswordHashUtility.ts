/**
 * @fileoverview Reusable, salted `scrypt` password hashing, constant-time verification,
 * and human-friendly memorable password generation using Node's built-in `node:crypto`.
 *
 * Designed for human-chosen or memorable passwords (e.g., per-page passcodes, share passcodes)
 * where unsalted fast hashes (like SHA-256) are unsafe against offline GPU attacks.
 * Never logs or persists plaintext passwords.
 *
 * @module @memberjunction/encryption
 */
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

/** Scrypt CPU/memory cost parameter (2^14 = 16384, ~16 MiB RAM per derivation). */
export const PASSWORD_SCRYPT_N = 16_384; // OWASP/Node interactive KDF minimum cost parameter
/** Scrypt block size parameter. */
export const PASSWORD_SCRYPT_R = 8; // Standard scrypt r=8 (1024-byte block size)
/** Scrypt parallelization parameter. */
export const PASSWORD_SCRYPT_P = 1; // Standard single-lane scrypt p=1
/** Derived key length in bytes (256-bit key). */
export const PASSWORD_SCRYPT_KEY_LEN = 32; // 256-bit derived key output
/** Random salt length in bytes (128-bit unique salt per hash). */
export const PASSWORD_SCRYPT_SALT_BYTES = 16; // 128-bit CSPRNG salt prevents rainbow tables
/** Scrypt memory ceiling passed to Node's crypto.scrypt. */
const SCRYPT_MAX_MEM_BYTES = 64 * 1024 * 1024; // 64 MiB cap covers N=16384,r=8 (16 MiB) while capping hostile params
/** Minimum accepted scrypt N parameter during verification. */
const MIN_VERIFY_SCRYPT_N = 1_024; // Reject weakened hashes below 2^10
/** Maximum accepted scrypt N parameter during verification. */
const MAX_VERIFY_SCRYPT_N = 131_072; // 2^17 cap keeps verification within SCRYPT_MAX_MEM_BYTES
/** Default minimum accepted plaintext password length. */
export const DEFAULT_MIN_PASSWORD_LENGTH = 4; // Short enough for event passcodes while rejecting trivial 1-3 char inputs
/** Default maximum accepted plaintext password length. */
export const DEFAULT_MAX_PASSWORD_LENGTH = 100; // Allows custom passphrases up to 100 chars while bounding KDF input
/** Number of alphanumeric characters in the suffix of a memorable password (`WORD-XXXX`). */
const MEMORABLE_SUFFIX_LENGTH = 4; // 4 unambiguous chars (31^4 = 923,521) * 64 words = 59M+ combinations

/** Unambiguous uppercase alphanumeric characters (omits 0, O, 1, I, L for printed card readability). */
const UNAMBIGUOUS_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Safe, curated 64-word vocabulary for human-friendly memorable passwords (`WORD-XXXX`). */
const MEMORABLE_WORDS: readonly string[] = Object.freeze([
    'ALPINE', 'AMBER', 'ANCHOR', 'AURORA', 'BEACON', 'BIRCH', 'BRIDGE', 'CANYON',
    'CEDAR', 'COBALT', 'COMPASS', 'CORAL', 'CREST', 'CYPRESS', 'DELTA', 'EMBER',
    'FALCON', 'FERN', 'FJORD', 'FOREST', 'GLACIER', 'GRANITE', 'GROVE', 'HARBOR',
    'HAWK', 'HORIZON', 'INDIGO', 'ISLAND', 'IVORY', 'JASPER', 'JUNIPER', 'LAGOON',
    'LANTERN', 'LAUREL', 'MAPLE', 'MARBLE', 'MEADOW', 'MESA', 'NORTH', 'OAK',
    'ORCHARD', 'ORION', 'OSPREY', 'PEBBLE', 'PINE', 'PRAIRIE', 'QUARTZ', 'REDWOOD',
    'RIDGE', 'RIVER', 'SAFFRON', 'SEQUOIA', 'SIERRA', 'SILVER', 'SPRUCE', 'STAR',
    'STONE', 'SUMMIT', 'TIMBER', 'VALLEY', 'VERDANT', 'WILLOW', 'ZEPHYR', 'ZENITH',
]);

/** Canonical persisted scrypt hash format: `scrypt$N$r$p$<saltB64>$<hashB64>`. */
const SCRYPT_HASH_PATTERN = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/]+={0,2})\$([A-Za-z0-9+/]+={0,2})$/;

/** Optional bounds for {@link ValidatePasswordInput} and {@link HashPassword}. */
export interface PasswordValidationOptions {
    MinLength?: number;
    MaxLength?: number;
}

/** Validation outcome for a candidate plaintext password. */
export interface PasswordValidationResult {
    Valid: boolean;
    Error?: string;
}

interface ParsedScryptHash {
    N: number;
    R: number;
    P: number;
    Salt: Buffer;
    Hash: Buffer;
}

/** Validates a candidate plaintext password against length bounds (default 4–100 characters). */
export function ValidatePasswordInput(
    password: string | null | undefined,
    options?: PasswordValidationOptions,
): PasswordValidationResult {
    const minLen = options?.MinLength ?? DEFAULT_MIN_PASSWORD_LENGTH;
    const maxLen = options?.MaxLength ?? DEFAULT_MAX_PASSWORD_LENGTH;
    if (typeof password !== 'string') {
        return { Valid: false, Error: 'Password must be a non-empty string.' };
    }
    if (password.length < minLen) {
        return { Valid: false, Error: `Password must be at least ${minLen} characters long.` };
    }
    if (password.length > maxLen) {
        return { Valid: false, Error: `Password must be at most ${maxLen} characters long.` };
    }
    return { Valid: true };
}

function parseScryptHash(encoded: string): ParsedScryptHash | null {
    const match = SCRYPT_HASH_PATTERN.exec(encoded);
    if (!match) return null;
    const n = Number(match[1]);
    const r = Number(match[2]);
    const p = Number(match[3]);
    if (!Number.isInteger(n) || n < MIN_VERIFY_SCRYPT_N || n > MAX_VERIFY_SCRYPT_N || (n & (n - 1)) !== 0) {
        return null;
    }
    if (!Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) {
        return null;
    }
    const salt = Buffer.from(match[4], 'base64');
    const hash = Buffer.from(match[5], 'base64');
    if (salt.length < 16 || salt.length > 64 || hash.length < 16 || hash.length > 64) {
        return null;
    }
    return { N: n, R: r, P: p, Salt: salt, Hash: hash };
}

function deriveScryptAsync(password: string, salt: Buffer, keyLen: number, n: number, r: number, p: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scrypt(password, salt, keyLen, { N: n, r, p, maxmem: SCRYPT_MAX_MEM_BYTES }, (err, derivedKey) => {
            if (err) reject(err);
            else resolve(derivedKey);
        });
    });
}

/** True when `value` matches the canonical `scrypt$N$r$p$<saltB64>$<hashB64>` hash format with safe parameters. */
export function IsValidPasswordHash(value: string | null | undefined): boolean {
    if (typeof value !== 'string') return false;
    return parseScryptHash(value) !== null;
}

/**
 * Hashes a plaintext password with Node's async `crypto.scrypt` (`N=16384, r=8, p=1`, 32-byte key)
 * and a fresh 16-byte CSPRNG salt. Returns `scrypt$16384$8$1$<saltB64>$<hashB64>`.
 */
export async function HashPassword(password: string, options?: PasswordValidationOptions): Promise<string> {
    const validation = ValidatePasswordInput(password, options);
    if (!validation.Valid) {
        throw new Error(validation.Error ?? 'Invalid password.');
    }
    const salt = randomBytes(PASSWORD_SCRYPT_SALT_BYTES);
    const derived = await deriveScryptAsync(
        password,
        salt,
        PASSWORD_SCRYPT_KEY_LEN,
        PASSWORD_SCRYPT_N,
        PASSWORD_SCRYPT_R,
        PASSWORD_SCRYPT_P,
    );
    return `scrypt$${PASSWORD_SCRYPT_N}$${PASSWORD_SCRYPT_R}$${PASSWORD_SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/**
 * Verifies a candidate password against a stored `scrypt$...` hash using `crypto.timingSafeEqual`.
 * Fails closed (`false`) on empty, oversized, or malformed inputs.
 */
export async function VerifyPassword(
    candidate: string | null | undefined,
    encodedHash: string | null | undefined,
    options?: Pick<PasswordValidationOptions, 'MaxLength'>,
): Promise<boolean> {
    const maxLen = options?.MaxLength ?? DEFAULT_MAX_PASSWORD_LENGTH;
    if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > maxLen) {
        return false;
    }
    if (typeof encodedHash !== 'string') {
        return false;
    }
    const parsed = parseScryptHash(encodedHash);
    if (!parsed) {
        return false;
    }
    try {
        const derived = await deriveScryptAsync(candidate, parsed.Salt, parsed.Hash.length, parsed.N, parsed.R, parsed.P);
        if (derived.length !== parsed.Hash.length) {
            return false;
        }
        return timingSafeEqual(derived, parsed.Hash);
    } catch {
        return false;
    }
}

/**
 * Generates a human-friendly, unambiguous password of the form `WORD-XXXX` using `crypto.randomInt`
 * (zero modulo bias) over a curated 64-word list and 31-character unambiguous alphabet (omits 0, O, 1, I, L).
 */
export function GenerateMemorablePassword(): string {
    const word = MEMORABLE_WORDS[randomInt(0, MEMORABLE_WORDS.length)];
    let suffix = '';
    for (let i = 0; i < MEMORABLE_SUFFIX_LENGTH; i++) {
        suffix += UNAMBIGUOUS_ALPHABET[randomInt(0, UNAMBIGUOUS_ALPHABET.length)];
    }
    return `${word}-${suffix}`;
}
