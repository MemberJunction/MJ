import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
    BuildImmunityMask,
    ComputeSha256Hex,
    InMemoryPIIVaultStorage,
    MAX_PLACEHOLDER_INDEX,
    MAX_PLACEHOLDER_INDEX_DIGITS,
    NormalizeCoreferenceValue,
    PIIProtectionEngine,
    PIIRedactionOperatorRegistry,
    PIIStreamingRehydrator,
    PIIVault,
    type IPIIRedactionOperator,
} from '../index.js';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = resolve(THIS_DIR, '..', '..');

describe('Pure-TS SHA-256, Operators, PIIVault & Custom Plugin Operators', () => {
    it('matches official NIST FIPS 180-4 SHA-256 test vectors', () => {
        expect(ComputeSha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(ComputeSha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(ComputeSha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
            '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
        );
        // Cross-check UTF-8 multi-byte surrogate pairs and multi-block messages against Node's OpenSSL SHA-256
        for (const sample of ['😀', '🏥 Patient １２３－４５－６７８９', 'a'.repeat(128), 'hello world'.repeat(20)]) {
            const expected = createHash('sha256').update(sample, 'utf8').digest('hex');
            expect(ComputeSha256Hex(sample)).toBe(expected);
        }
    });

    it('applies all 5 built-in operators and per-entity EntityOperators overrides', () => {
        const engine = new PIIProtectionEngine();
        const text = 'SSN 123-45-6789, email jane@aha.org, card 4111-1111-1111-1111';

        const redacted = engine.RedactSync(text, { Mode: 'redact' });
        expect(redacted.RedactedText).toBe(
            'SSN [REDACTED_US_SSN], email [REDACTED_EMAIL_ADDRESS], card [REDACTED_CREDIT_CARD]'
        );

        const masked = engine.RedactSync(text, { Mode: 'mask' });
        expect(masked.RedactedText).toBe('SSN ***-**-6789, email j***@aha.org, card ****-****-****-1111');

        const hashed1 = engine.RedactSync(text, {
            Mode: 'hash',
            OperatorConfig: { HashSalt: 'tenant-salt', HashLength: 10 },
        });
        const hashed2 = engine.RedactSync(text, {
            Mode: 'hash',
            OperatorConfig: { HashSalt: 'tenant-salt', HashLength: 10 },
        });
        expect(hashed1.RedactedText).toBe(hashed2.RedactedText);
        expect(hashed1.RedactedText).toMatch(/\[HASH:US_SSN:[0-9a-f]{10}\]/);

        const replaced = engine.RedactSync(text, { Mode: 'replace' });
        expect(replaced.RedactedText).toBe('SSN <US_SSN>, email <EMAIL_ADDRESS>, card <CREDIT_CARD>');

        // Mixed-mode safety: US_SSN irreversibly redacted, CREDIT_CARD masked, EMAIL pseudonymized
        const mixed = engine.RedactSync(text, {
            Mode: 'pseudonymize',
            EntityOperators: {
                US_SSN: { Type: 'redact' },
                CREDIT_CARD: { Type: 'mask', MaskVisibleTailChars: 4 },
            },
        });
        expect(mixed.RedactedText).toBe(
            'SSN [REDACTED_US_SSN], email [[PII:EMAIL_ADDRESS_1]], card ****-****-****-1111'
        );
        expect(mixed.Vault?.Size).toBe(1);
        expect(engine.Rehydrate(mixed.RedactedText, mixed.Vault!).Text).toBe(
            'SSN [REDACTED_US_SSN], email jane@aha.org, card ****-****-****-1111'
        );
    });

    it('normalizes coreference values, persists snapshots, and sweeps expired vaults deterministically', async () => {
        expect(NormalizeCoreferenceValue('PHONE_NUMBER', '(555) 234-5678')).toBe('5552345678');
        expect(NormalizeCoreferenceValue('PHONE_NUMBER', '+1-555-234-5678')).toBe('5552345678');
        expect(NormalizeCoreferenceValue('EMAIL_ADDRESS', 'Jane.Doe@Example.ORG')).toBe('jane.doe@example.org');
        expect(NormalizeCoreferenceValue('PERSON', '  Jane   Doe ')).toBe('jane doe');

        const vault = new PIIVault({ OwnerUserID: 'user-1', ConversationID: 'conv-1', TTLMs: 5_000 });
        const t1 = vault.GetOrCreateToken('PHONE_NUMBER', '(555) 234-5678');
        const t2 = vault.GetOrCreateToken('PHONE_NUMBER', '555-234-5678');
        expect(t1).toBe('[[PII:PHONE_NUMBER_1]]');
        expect(t2).toBe(t1);

        const storage = new InMemoryPIIVaultStorage();
        await storage.Save(vault.ExportSnapshot());
        expect(await storage.Has(vault.VaultID)).toBe(true);

        const loaded = await storage.Load(vault.VaultID);
        expect(loaded).toBeDefined();
        const restoredVault = PIIVault.FromSnapshot(loaded!);
        expect(restoredVault.Rehydrate(`Call ${t1}`).Text).toBe('Call (555) 234-5678');

        // Deterministic expiration sweep
        const expiredVault = new PIIVault({ CreatedAt: 1_000, ExpiresAt: 2_000 });
        await storage.Save(expiredVault.ExportSnapshot());
        expect(await storage.SweepExpired(3_000)).toBe(1);
        expect(await storage.Load(expiredVault.VaultID)).toBeUndefined();

        await storage.Dispose();
        expect(storage.Size).toBe(0);
    });

    it('preserves exact case for credential and CUSTOM vault keys while folding natural-language types (F-13)', () => {
        const vault = new PIIVault();

        const apiKeyA = vault.GetOrCreateToken('API_KEY', 'sk-AbC1234567890123456');
        const apiKeyB = vault.GetOrCreateToken('API_KEY', 'sk-aBc1234567890123456');
        expect(apiKeyA).not.toBe(apiKeyB);
        expect(vault.Rehydrate(`${apiKeyA} ${apiKeyB}`).Text).toBe('sk-AbC1234567890123456 sk-aBc1234567890123456');

        const bearerA = vault.GetOrCreateToken('BEARER_TOKEN', 'AbCdEfGh1234');
        const bearerB = vault.GetOrCreateToken('BEARER_TOKEN', 'aBcDeFgH1234');
        expect(bearerA).not.toBe(bearerB);
        expect(vault.Rehydrate(`${bearerA}|${bearerB}`).Text).toBe('AbCdEfGh1234|aBcDeFgH1234');

        const customA = vault.GetOrCreateToken('CUSTOM:FORCED_REDACTION', 'SecretCaseA');
        const customB = vault.GetOrCreateToken('CUSTOM:FORCED_REDACTION', 'secretcasea');
        expect(customA).not.toBe(customB);
        expect(vault.Rehydrate(`${customA}|${customB}`).Text).toBe('SecretCaseA|secretcasea');

        // Natural-language types like PERSON still fold case/whitespace for coreference
        const personA = vault.GetOrCreateToken('PERSON', 'Jane Doe');
        const personB = vault.GetOrCreateToken('PERSON', '  jane   doe ');
        expect(personA).toBe(personB);
    });

    it('treats tokens as unresolved in ResolveToken and Rehydrate once the vault has expired (F-14)', () => {
        const expiredVault = new PIIVault({ CreatedAt: 1_000, ExpiresAt: 2_000 });
        const token = expiredVault.GetOrCreateToken('US_SSN', '123-45-6789');

        expect(expiredVault.IsExpired()).toBe(true);
        expect(expiredVault.ResolveToken(token)).toBeUndefined();

        const keepLiteral = expiredVault.Rehydrate(`SSN ${token}`);
        expect(keepLiteral.Text).toBe(`SSN ${token}`);
        expect(keepLiteral.TokensRestoredCount).toBe(0);
        expect(keepLiteral.UnresolvedTokens).toEqual([token]);

        const redactUnknown = expiredVault.Rehydrate(`SSN ${token}`, { UnknownTokenBehavior: 'Redact' });
        expect(redactUnknown.Text).toBe('SSN [REDACTED_UNKNOWN]');
        expect(redactUnknown.TokensRestoredCount).toBe(0);
        expect(redactUnknown.UnresolvedTokens).toEqual([token]);
    });

    it('supports custom redaction operator plugins dynamically across RedactSync, Redact, and ScrubStructured', async () => {
        const syntheticOperator: IPIIRedactionOperator = {
            Name: 'synthetic_token',
            IsReversible: false,
            Description: 'Replaces values with deterministic synthetic domain labels.',
            Apply(ctx) {
                const prefix = typeof ctx.Config.CustomConfig?.Prefix === 'string'
                    ? ctx.Config.CustomConfig.Prefix
                    : 'SYN';
                return `${prefix}:${ctx.EntityType}:${ctx.OriginalValue.length}`;
            },
        };

        const registry = PIIRedactionOperatorRegistry.CreateDefault();
        expect(registry.List()).toHaveLength(5);
        expect(registry.Has('REDACT')).toBe(true);

        const cloned = registry.Clone();
        cloned.Register(syntheticOperator);
        expect(cloned.Has('SYNTHETIC_TOKEN')).toBe(true);
        expect(registry.Has('synthetic_token')).toBe(false);

        const engine = new PIIProtectionEngine();
        engine.RegisterOperator(syntheticOperator);
        expect(engine.GetOperatorRegistry().Has('synthetic_token')).toBe(true);

        // 1. RedactSync with custom mode (case-insensitive) + CustomConfig
        const syncRes = engine.RedactSync('Email jane@example.org', {
            Mode: 'SYNTHETIC_TOKEN',
            OperatorConfig: { CustomConfig: { Prefix: 'DEMO' } },
        });
        expect(syncRes.RedactedText).toBe('Email DEMO:EMAIL_ADDRESS:16');

        // 2. Async Redact with per-entity custom operator override
        const asyncRes = await engine.Redact('SSN 123-45-6789 and email jane@example.org', {
            Mode: 'redact',
            EntityOperators: {
                EMAIL_ADDRESS: { Type: 'synthetic_token', CustomConfig: { Prefix: 'MAIL' } },
            },
        });
        expect(asyncRes.RedactedText).toBe('SSN [REDACTED_US_SSN] and email MAIL:EMAIL_ADDRESS:16');

        // 3. ScrubStructured with custom operator mode
        const structRes = await engine.ScrubStructured(
            { customerEmail: 'jane@example.org', ssn: '123-45-6789' },
            { Mode: 'synthetic_token', OperatorConfig: { CustomConfig: { Prefix: 'STRUCT' } } }
        );
        expect(structRes.ScrubbedData).toEqual({
            customerEmail: 'STRUCT:EMAIL_ADDRESS:16',
            ssn: 'STRUCT:US_SSN:11',
        });

        // Unknown operator throws descriptive error
        expect(() => engine.RedactSync('Email jane@example.org', { Mode: 'nonexistent_op' })).toThrow(
            /Unknown PII redaction operator/
        );
    });

    it('reserves pre-existing [[PII:...]] tokens across RedactSync, Redact, and RedactBatch to prevent collisions (F-5)', async () => {
        const engine = new PIIProtectionEngine();

        // Exact F-5 repro in RedactSync
        const firstRun = engine.RedactSync('alice@example.com wrote to bob@example.com', { Mode: 'pseudonymize' });
        expect(firstRun.RedactedText).toBe('[[PII:EMAIL_ADDRESS_1]] wrote to [[PII:EMAIL_ADDRESS_2]]');

        const secondPassOnMixed = engine.RedactSync('[[PII:EMAIL_ADDRESS_1]] wrote to bob@example.com', {
            Mode: 'pseudonymize',
        });
        expect(secondPassOnMixed.RedactedText).toBe('[[PII:EMAIL_ADDRESS_1]] wrote to [[PII:EMAIL_ADDRESS_2]]');
        expect(engine.Rehydrate(secondPassOnMixed.RedactedText, secondPassOnMixed.Vault!).Text).toBe(
            '[[PII:EMAIL_ADDRESS_1]] wrote to bob@example.com'
        );
        // Applying original vault restores alice@example.com without cross-person data corruption
        const fullyRestored = engine.Rehydrate(
            engine.Rehydrate(secondPassOnMixed.RedactedText, secondPassOnMixed.Vault!).Text,
            firstRun.Vault!
        );
        expect(fullyRestored.Text).toBe('alice@example.com wrote to bob@example.com');

        // RedactBatch reserves tokens across ALL texts upfront (even when placeholder appears in a LATER text)
        const batchResults = await engine.RedactBatch(
            ['bob@example.com', 'Reply from [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_4]]'],
            { Mode: 'pseudonymize' }
        );
        expect(batchResults[0].RedactedText).toBe('[[PII:EMAIL_ADDRESS_5]]');
        expect(batchResults[1].RedactedText).toBe('Reply from [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_4]]');
        const sharedVault = batchResults[0].Vault!;
        expect(engine.Rehydrate(batchResults[0].RedactedText, sharedVault).Text).toBe('bob@example.com');
        expect(engine.Rehydrate(batchResults[1].RedactedText, sharedVault).Text).toBe(
            'Reply from [[PII:EMAIL_ADDRESS_1]] and [[PII:EMAIL_ADDRESS_4]]'
        );

        // Adversarial oversized index in ReserveTokens does not overflow counter arithmetic
        const vault = new PIIVault();
        vault.ReserveTokens('[[PII:EMAIL_ADDRESS_99999999999999999999]]');
        expect(vault.GetOrCreateToken('EMAIL_ADDRESS', 'carol@example.com')).toBe('[[PII:EMAIL_ADDRESS_1]]');
    });

    it('keeps vault reservation, minting, and immunity mask index widths in lockstep across 99999999 and 123456788', () => {
        const engine = new PIIProtectionEngine();

        // 1. 9-digit external placeholder index (123456788) exceeds the 8-digit immunity width:
        //    Pass 1 must redact the embedded 9-digit SSN without advancing the vault counter into 9 digits,
        //    Pass 2 must be strictly idempotent, and Rehydrate (batch & streaming) must restore the exact input.
        const nineDigitInput = 'Prior [[PII:US_SSN_123456788]] then SSN is 123-45-6789';
        const nineDigitPass1 = engine.RedactSync(nineDigitInput, { Mode: 'pseudonymize' });
        expect(nineDigitPass1.RedactedText).toBe('Prior [[PII:US_SSN_[[PII:US_SSN_1]]]] then SSN is [[PII:US_SSN_2]]');
        expect(nineDigitPass1.RedactedText).not.toContain('123456788');
        expect(nineDigitPass1.RedactedText).not.toContain('123-45-6789');

        const nineDigitPass2SameVault = engine.RedactSync(nineDigitPass1.RedactedText, {
            Mode: 'pseudonymize',
            Vault: nineDigitPass1.Vault,
        });
        expect(nineDigitPass2SameVault.RedactionCount).toBe(0);
        expect(nineDigitPass2SameVault.RedactedText).toBe(nineDigitPass1.RedactedText);

        const nineDigitPass2FreshVault = engine.RedactSync(nineDigitPass1.RedactedText, { Mode: 'pseudonymize' });
        expect(nineDigitPass2FreshVault.RedactionCount).toBe(0);
        expect(nineDigitPass2FreshVault.RedactedText).toBe(nineDigitPass1.RedactedText);

        expect(engine.Rehydrate(nineDigitPass2SameVault.RedactedText, nineDigitPass1.Vault!).Text).toBe(nineDigitInput);
        const rehydrator = new PIIStreamingRehydrator(nineDigitPass1.Vault!);
        let streamed = '';
        for (const ch of nineDigitPass2SameVault.RedactedText) {
            streamed += rehydrator.Push(ch);
        }
        streamed += rehydrator.Flush();
        expect(streamed).toBe(nineDigitInput);

        // 2. Max 8-digit index (99999999): pre-existing token stays immune and newly minted token stays <= 8 digits
        const maxEightInput = 'Prior [[PII:US_SSN_99999999]] then SSN is 123-45-6789';
        const maxEightPass1 = engine.RedactSync(maxEightInput, { Mode: 'pseudonymize' });
        expect(maxEightPass1.RedactedText).toBe('Prior [[PII:US_SSN_99999999]] then SSN is [[PII:US_SSN_1]]');
        expect(BuildImmunityMask(maxEightPass1.RedactedText)).toHaveLength(2);

        const maxEightPass2 = engine.RedactSync(maxEightPass1.RedactedText, { Mode: 'pseudonymize' });
        expect(maxEightPass2.RedactionCount).toBe(0);
        expect(maxEightPass2.RedactedText).toBe(maxEightPass1.RedactedText);
        expect(engine.Rehydrate(maxEightPass2.RedactedText, maxEightPass1.Vault!).Text).toBe(maxEightInput);

        // 3. Wraparound across 99999998 -> 99999999 -> 1 (with US_EIN, where 100000000 is a valid 9-digit EIN!)
        const einWrapInput = 'Prior [[PII:US_EIN_99999998]] then EIN 12-3456789 and EIN 23-4567890';
        const einWrapPass1 = engine.RedactSync(einWrapInput, { Mode: 'pseudonymize' });
        expect(einWrapPass1.RedactedText).toBe(
            'Prior [[PII:US_EIN_99999998]] then EIN [[PII:US_EIN_99999999]] and EIN [[PII:US_EIN_1]]'
        );
        const einWrapPass2 = engine.RedactSync(einWrapPass1.RedactedText, { Mode: 'pseudonymize' });
        expect(einWrapPass2.RedactionCount).toBe(0);
        expect(einWrapPass2.RedactedText).toBe(einWrapPass1.RedactedText);
        expect(engine.Rehydrate(einWrapPass2.RedactedText, einWrapPass1.Vault!).Text).toBe(einWrapInput);

        // 4. Wraparound skips already-reserved low indexes without collision
        const skipReservedInput = 'Prior [[PII:US_SSN_1]] and [[PII:US_SSN_99999998]] then SSNs 123-45-6789 and 234-56-7890';
        const skipReservedPass1 = engine.RedactSync(skipReservedInput, { Mode: 'pseudonymize' });
        expect(skipReservedPass1.RedactedText).toBe(
            'Prior [[PII:US_SSN_1]] and [[PII:US_SSN_99999998]] then SSNs [[PII:US_SSN_99999999]] and [[PII:US_SSN_2]]'
        );
        expect(engine.RedactSync(skipReservedPass1.RedactedText, { Mode: 'pseudonymize' }).RedactionCount).toBe(0);
        expect(engine.Rehydrate(skipReservedPass1.RedactedText, skipReservedPass1.Vault!).Text).toBe(skipReservedInput);

        // 5. Restored snapshot with out-of-range counter still mints an immune <= 8-digit token
        const restored = PIIVault.FromSnapshot({
            VaultID: 'snap-overflow',
            CreatedAt: 1_000,
            Counters: { US_SSN: 123_456_788 },
            Entries: [],
        });
        const mintedFromSnapshot = restored.GetOrCreateToken('US_SSN', '123-45-6789');
        expect(mintedFromSnapshot).toBe('[[PII:US_SSN_1]]');
        expect(BuildImmunityMask(mintedFromSnapshot)).toHaveLength(1);

        // 6. Shared boundary constants agree with immunity mask exact max width
        expect(MAX_PLACEHOLDER_INDEX).toBe(10 ** MAX_PLACEHOLDER_INDEX_DIGITS - 1);
        expect(BuildImmunityMask(`[[PII:US_SSN_${MAX_PLACEHOLDER_INDEX}]]`)).toHaveLength(1);
        expect(BuildImmunityMask(`[[PII:US_SSN_${MAX_PLACEHOLDER_INDEX + 1}]]`)).toHaveLength(0);
    });

    it('masks full-width digits and accented/non-Latin letters properly and keeps distinct full-width SSNs separate (F-6)', () => {
        const engine = new PIIProtectionEngine();

        // Exact F-6 MaskOperator repros
        expect(engine.RedactSync('SSN １２３-45-6789', { Mode: 'mask' }).RedactedText).toBe('SSN ***-**-6789');
        expect(engine.RedactSync('card ４１１１-1111-1111-1111', { Mode: 'mask' }).RedactedText).toBe(
            'card ****-****-****-1111'
        );

        // Accented, NFD-decomposed, and CJK names masked without leaking non-ASCII letters
        const maskOp = engine.GetOperatorRegistry().Resolve('mask');
        const dummySpan = { Start: 0, End: 10, EntityType: 'PERSON' as const, Score: 0.9, Priority: 60 };
        expect(
            maskOp.Apply({
                OriginalValue: 'José García',
                EntityType: 'PERSON',
                Span: dummySpan,
                Config: { Type: 'mask', MaskVisibleTailChars: 0 },
            })
        ).toBe('**** ******');
        expect(
            maskOp.Apply({
                OriginalValue: 'Jose\u0301',
                EntityType: 'PERSON',
                Span: dummySpan,
                Config: { Type: 'mask', MaskVisibleTailChars: 0 },
            })
        ).toBe('****');
        expect(
            maskOp.Apply({
                OriginalValue: '田中太郎',
                EntityType: 'PERSON',
                Span: dummySpan,
                Config: { Type: 'mask', MaskVisibleTailChars: 4 },
            })
        ).toBe('**太郎');

        // Exact F-6 coreference repro: distinct full-width SSNs MUST receive distinct vault tokens
        expect(NormalizeCoreferenceValue('US_SSN', '１２３-45-6789')).toBe('123456789');
        expect(NormalizeCoreferenceValue('US_SSN', '４５６-45-6789')).toBe('456456789');

        const pseudoDistinct = engine.RedactSync('SSN １２３-45-6789 and SSN ４５６-45-6789', {
            Mode: 'pseudonymize',
        });
        expect(pseudoDistinct.RedactedText).toBe('SSN [[PII:US_SSN_1]] and SSN [[PII:US_SSN_2]]');
        expect(engine.Rehydrate(pseudoDistinct.RedactedText, pseudoDistinct.Vault!).Text).toBe(
            'SSN １２３-45-6789 and SSN ４５６-45-6789'
        );

        // Equivalent full-width and ASCII SSNs share coreference cleanly
        const pseudoSame = engine.RedactSync('SSN １２３-45-6789 and SSN 123-45-6789', {
            Mode: 'pseudonymize',
        });
        expect(pseudoSame.RedactedText).toBe('SSN [[PII:US_SSN_1]] and SSN [[PII:US_SSN_1]]');
    });

    it('normalizes IBAN coreference consistently across ASCII hyphen, U+2010..U+2015, U+2212, and U+FF0D dashes (F-8)', () => {
        const dashes = [
            ' ',
            '-',
            '\u2010',
            '\u2011',
            '\u2012',
            '\u2013',
            '\u2014',
            '\u2015',
            '\u2212',
            '\uFF0D',
        ];
        const expectedCanonical = 'DE89370400440532013000';
        const vault = new PIIVault();
        const canonicalToken = vault.GetOrCreateToken('IBAN_CODE', 'DE89 3704 0044 0532 0130 00');

        for (const sep of dashes) {
            const formatted = ['DE89', '3704', '0044', '0532', '0130', '00'].join(sep);
            expect(
                NormalizeCoreferenceValue('IBAN_CODE', formatted),
                `IBAN normalization failed for separator U+${sep.charCodeAt(0).toString(16).toUpperCase()}`
            ).toBe(expectedCanonical);
            expect(
                vault.GetOrCreateToken('IBAN_CODE', formatted),
                `IBAN coreference token mismatch for separator U+${sep.charCodeAt(0).toString(16).toUpperCase()}`
            ).toBe(canonicalToken);
        }
        expect(vault.Size).toBe(1);

        // End-to-end pseudonymization with mixed Unicode dashes assigns the same IBAN token
        const engine = new PIIProtectionEngine();
        const mixed =
            'IBAN A: DE89\u20113704\u20120044\u20130532\u20140130\u201500 and IBAN B: DE89\u22123704\uFF0D0044\u20100532-0130 00';
        const res = engine.RedactSync(mixed, { Mode: 'pseudonymize' });
        expect(res.RedactedText).toBe('IBAN A: [[PII:IBAN_CODE_1]] and IBAN B: [[PII:IBAN_CODE_1]]');
        expect(res.Vault?.Size).toBe(1);
    });
});

describe('Runtime Purity Guard (Zero Dependencies & Zero Node Built-in Imports)', () => {
    it('declares zero runtime dependencies in package.json', () => {
        const pkgJsonPath = join(PKG_ROOT, 'package.json');
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
            name: string;
            dependencies?: Record<string, string>;
        };
        expect(pkg.name).toBe('@memberjunction/pii-protection');
        expect(Object.keys(pkg.dependencies ?? {})).toHaveLength(0);
    });

    it('contains zero node:* or @memberjunction/* imports in compiled dist/**/*.js', () => {
        const distDir = join(PKG_ROOT, 'dist');
        expect(existsSync(distDir)).toBe(true);

        const jsFiles: string[] = [];
        const walk = (dir: string): void => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(full);
                } else if (entry.isFile() && entry.name.endsWith('.js')) {
                    jsFiles.push(full);
                }
            }
        };
        walk(distDir);
        expect(jsFiles.length).toBeGreaterThan(0);

        const forbiddenImportRegex = /\b(?:import|from|require)\s*\(?['"](?:node:|@memberjunction\/|(?:crypto|fs|path|os|http|https|net|tls|stream|buffer|worker_threads|child_process)(?:\/|['"]))/;
        for (const file of jsFiles) {
            const content = readFileSync(file, 'utf8');
            expect(content, `Forbidden import detected in ${file}`).not.toMatch(forbiddenImportRegex);
        }
    });
});
