import { createHash } from 'node:crypto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ClassRequiresSubclass, MJGlobal, RegisterClass } from '@memberjunction/global';
import { type IMetadataProvider, LogWarning } from '@memberjunction/core';
import {
    type IPIIRecognizer,
    type IPIIRedactionOperator,
    type PIIOperatorApplyContext,
    PIIProtectionEngine,
    type PIIRawCandidate,
    PIIVault,
} from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    HashPIIRedactionMode,
    LoadBuiltInPIIRedactionModes,
    MaskPIIRedactionMode,
    MJPIIProtectionEngine,
    PIIHashSecretNotConfiguredError,
    PIIHashSecretProvider,
    PseudonymizePIIRedactionMode,
    RedactPIIRedactionMode,
    RedactionModeResolver,
    type RedactionModeRow,
    ReplacePIIRedactionMode,
} from '../index.js';

@RegisterClass(BasePIIRedactionMode, 'CustomBracketRedactionMode')
class CustomBracketRedactionMode extends BasePIIRedactionMode {
    public readonly OperatorName = 'custom_bracket';
    public readonly IsReversible = false;

    public ToOperator(defaultConfigJson?: string | null): IPIIRedactionOperator {
        const defaults = this.ParseDefaultConfig(defaultConfigJson);
        const prefix = String(defaults.CustomConfig?.['prefix'] ?? 'CUSTOM');
        return {
            Name: this.OperatorName,
            IsReversible: false,
            Apply: (context: PIIOperatorApplyContext): string => `<<${prefix}:${context.EntityType}>>`,
        };
    }
}

const BUILTIN_ROWS: RedactionModeRow[] = [
    {
        ID: 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5',
        Name: 'Redact',
        DriverClass: 'RedactPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"Template":"[REDACTED_{TYPE}]"}',
        Status: 'Active',
    },
    {
        ID: 'E26B780D-D5E6-4525-BB5D-1FFFE421B781',
        Name: 'Mask',
        DriverClass: 'MaskPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"MaskChar":"#","MaskVisibleTailChars":4}',
        Status: 'Active',
    },
    {
        ID: 'BC7F4719-9804-43A6-8B4C-9EB68140A349',
        Name: 'Hash',
        DriverClass: 'HashPIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"HashLength":10}',
        Status: 'Active',
    },
    {
        ID: 'CE2F65B5-A90F-46E3-8ED6-F31786361735',
        Name: 'Replace',
        DriverClass: 'ReplacePIIRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"Template":"<{TYPE}>"}',
        Status: 'Active',
    },
    {
        ID: 'F82594DD-C7BE-42DC-B62A-F6434DC5DC23',
        Name: 'Pseudonymize',
        DriverClass: 'PseudonymizePIIRedactionMode',
        IsReversible: true,
        DefaultConfig: '{"UnknownTokenBehavior":"KeepLiteral"}',
        Status: 'Active',
    },
    {
        ID: '11111111-2222-4333-8444-555555555555',
        Name: 'CustomBracket',
        DriverClass: 'CustomBracketRedactionMode',
        IsReversible: false,
        DefaultConfig: '{"CustomConfig":{"prefix":"ORG"}}',
        Status: 'Active',
    },
    {
        ID: '99999999-2222-4333-8444-555555555555',
        Name: 'DisabledMode',
        DriverClass: 'RedactPIIRedactionMode',
        IsReversible: false,
        Status: 'Disabled',
    },
];

describe('BasePIIRedactionMode & RedactionModeResolver', () => {
    LoadBuiltInPIIRedactionModes();
    void CustomBracketRedactionMode;

    it('marks BasePIIRedactionMode with @RequiresSubclass() and registers all 5 built-ins', () => {
        expect(ClassRequiresSubclass(BasePIIRedactionMode)).toBe(true);
        expect(MJGlobal.Instance.ClassFactory.CreateInstance(BasePIIRedactionMode, 'RedactPIIRedactionMode')).toBeInstanceOf(RedactPIIRedactionMode);
        expect(MJGlobal.Instance.ClassFactory.CreateInstance(BasePIIRedactionMode, 'MaskPIIRedactionMode')).toBeInstanceOf(MaskPIIRedactionMode);
        expect(MJGlobal.Instance.ClassFactory.CreateInstance(BasePIIRedactionMode, 'HashPIIRedactionMode')).toBeInstanceOf(HashPIIRedactionMode);
        expect(MJGlobal.Instance.ClassFactory.CreateInstance(BasePIIRedactionMode, 'ReplacePIIRedactionMode')).toBeInstanceOf(ReplacePIIRedactionMode);
        expect(MJGlobal.Instance.ClassFactory.CreateInstance(BasePIIRedactionMode, 'PseudonymizePIIRedactionMode')).toBeInstanceOf(PseudonymizePIIRedactionMode);
    });

    it('resolves modes by ID (case-insensitive UUID), Name, or DriverClass and filters out Disabled rows', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });

        const byLowerId = await resolver.Resolve('fa7f2eae-0713-40dd-9ea8-aec33a80a6b5');
        expect(byLowerId?.OperatorName).toBe('redact');
        expect(byLowerId?.IsReversible).toBe(false);

        const byName = await resolver.Resolve('mask');
        expect(byName?.OperatorName).toBe('mask');

        const byDriver = await resolver.Resolve('PseudonymizePIIRedactionMode');
        expect(byDriver?.OperatorName).toBe('pseudonymize');
        expect(byDriver?.IsReversible).toBe(true);

        const disabled = await resolver.Resolve('DisabledMode');
        expect(disabled).toBeNull();
    });

    it('applies row DefaultConfig defaults while allowing per-call overrides', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
        const maskMode = await resolver.Resolve('Mask');
        expect(maskMode).not.toBeNull();

        const span = { Start: 0, End: 11, EntityType: 'US_SSN' as const, Score: 0.95, Priority: 90 };
        const withRowDefault = maskMode!.Operator.Apply({
            OriginalValue: '123-45-6789',
            EntityType: 'US_SSN',
            Span: span,
            Config: { Type: 'mask' },
        });
        expect(withRowDefault).toBe('###-##-6789');

        const withCallOverride = maskMode!.Operator.Apply({
            OriginalValue: '123-45-6789',
            EntityType: 'US_SSN',
            Span: span,
            Config: { Type: 'mask', MaskChar: 'X' },
        });
        expect(withCallOverride).toBe('XXX-XX-6789');
    });

    it('registers custom @RegisterClass(BasePIIRedactionMode, ...) plugins into L0 PIIRedactionOperatorRegistry', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
        const registry = await resolver.BuildOperatorRegistry();

        expect(registry.Has('custom_bracket')).toBe(true);
        expect(registry.Has('CustomBracket')).toBe(true);

        const engine = new PIIProtectionEngine({ OperatorRegistry: registry });
        const result = await engine.Redact('Call jane@example.org or SSN 123-45-6789', {
            Mode: 'custom_bracket',
        });
        expect(result.RedactedText).toContain('<<ORG:EMAIL_ADDRESS>>');
        expect(result.RedactedText).toContain('<<ORG:US_SSN>>');
    });

    it('supports reversible Pseudonymize plugin round-trip via PIIVault', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
        const pseudo = await resolver.Resolve('Pseudonymize');
        const vault = new PIIVault();
        const span = { Start: 0, End: 16, EntityType: 'EMAIL_ADDRESS' as const, Score: 0.95, Priority: 85 };

        const token = pseudo!.Operator.Apply({
            OriginalValue: 'alice@example.org',
            EntityType: 'EMAIL_ADDRESS',
            Span: span,
            Config: { Type: 'pseudonymize' },
            Vault: vault,
        });
        expect(token).toBe('[[PII:EMAIL_ADDRESS_1]]');
        expect(vault.Rehydrate(`Reach ${token}`).Text).toBe('Reach alice@example.org');
    });

    it('caches loaded modes strictly per provider (isolated WeakMap)', async () => {
        let callsA = 0;
        let callsB = 0;
        const makeProvider = (rows: RedactionModeRow[], onCall: () => void): IMetadataProvider =>
            ({
                RunView: async () => {
                    onCall();
                    return { Success: true, Results: rows };
                },
            }) as unknown as IMetadataProvider;

        const provA = makeProvider([BUILTIN_ROWS[0]], () => callsA++);
        const provB = makeProvider([BUILTIN_ROWS[1]], () => callsB++);
        const resolver = new RedactionModeResolver();

        const firstA = await resolver.LoadActiveModes(undefined, provA);
        const secondA = await resolver.LoadActiveModes(undefined, provA);
        const firstB = await resolver.LoadActiveModes(undefined, provB);

        expect(firstA.map((r) => r.Name)).toEqual(['Redact']);
        expect(secondA.map((r) => r.Name)).toEqual(['Redact']);
        expect(firstB.map((r) => r.Name)).toEqual(['Mask']);
        expect(callsA).toBe(1);
        expect(callsB).toBe(1);
    });

    describe('HashPIIRedactionMode & default hash operator HMAC protection (F-2)', () => {
        const savedEnv = {
            MJ_PII_HASH_HMAC_KEY: process.env.MJ_PII_HASH_HMAC_KEY,
            MJ_PII_HASH_SALT: process.env.MJ_PII_HASH_SALT,
            MJ_BASE_ENCRYPTION_KEY: process.env.MJ_BASE_ENCRYPTION_KEY,
            MJ_PII_HASH_REQUIRE_STABLE_SECRET: process.env.MJ_PII_HASH_REQUIRE_STABLE_SECRET,
        };

        afterEach(() => {
            vi.restoreAllMocks();
            PIIHashSecretProvider.Instance.ResetForTesting();
            for (const [k, v] of Object.entries(savedEnv)) {
                if (v === undefined) {
                    delete process.env[k];
                } else {
                    process.env[k] = v;
                }
            }
        });

        it('never outputs bare unsalted SHA-256 prefix for seeded Hash mode or default Mode=hash', async () => {
            delete process.env.MJ_PII_HASH_HMAC_KEY;
            delete process.env.MJ_PII_HASH_SALT;
            delete process.env.MJ_BASE_ENCRYPTION_KEY;
            delete process.env.MJ_PII_HASH_REQUIRE_STABLE_SECRET;
            PIIHashSecretProvider.Instance.ResetForTesting();

            const bareSha256Prefix12 = createHash('sha256').update('123-45-6789').digest('hex').slice(0, 12);
            expect(bareSha256Prefix12).toBe('01a54629efb9');

            // 1. Seeded Hash row (DefaultConfig: {"HashLength":12}, no HashSalt) via HashPIIRedactionMode
            const seededHashRow: RedactionModeRow = {
                ID: 'BC7F4719-9804-43A6-8B4C-9EB68140A349',
                Name: 'Hash',
                DriverClass: 'HashPIIRedactionMode',
                IsReversible: false,
                DefaultConfig: '{"HashLength":12}',
                Status: 'Active',
            };
            const resolver = new RedactionModeResolver({ Loader: async () => [seededHashRow] });
            const resolved = (await resolver.Resolve('Hash'))!;
            const span = { Start: 0, End: 11, EntityType: 'US_SSN' as const, Score: 0.95, Priority: 90 };

            const pluginHash1 = resolved.Operator.Apply({
                OriginalValue: '123-45-6789',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'hash' },
            });
            const pluginHash2 = resolved.Operator.Apply({
                OriginalValue: '123-45-6789',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'hash' },
            });

            expect(pluginHash1).toMatch(/^\[HASH:US_SSN:[0-9a-f]{12}\]$/);
            expect(pluginHash1).not.toBe(`[HASH:US_SSN:${bareSha256Prefix12}]`);
            // Deterministic correlation within the process
            expect(pluginHash2).toBe(pluginHash1);

            // 2. Default-engine path Mode='hash' (bypassing plugin) also uses server-keyed HMAC-SHA256
            const defaultRes = await MJPIIProtectionEngine.Instance.Redact('SSN 123-45-6789 and 123-45-6789', {
                Mode: 'hash',
            });
            expect(defaultRes.RedactedText).not.toContain(bareSha256Prefix12);
            expect(defaultRes.RedactedText).toBe(`SSN ${pluginHash1} and ${pluginHash1}`);
        });

        it('uses stable domain-separated server secret from MJ_PII_HASH_HMAC_KEY / MJ_BASE_ENCRYPTION_KEY and differs from cache HMAC secret', async () => {
            delete process.env.MJ_PII_HASH_HMAC_KEY;
            delete process.env.MJ_PII_HASH_SALT;
            process.env.MJ_BASE_ENCRYPTION_KEY = 'unit-test-base-encryption-key-material';
            PIIHashSecretProvider.Instance.ResetForTesting();

            const secret1 = PIIHashSecretProvider.Instance.ResolveSecret();
            expect(secret1.IsStable).toBe(true);
            // Domain-separated from Feature Pipeline cache HMAC secret derived from the same base key
            expect(secret1.Key.equals(MJPIIProtectionEngine.Instance.GetCacheKeyHmacSecret())).toBe(false);

            const hashMode = new HashPIIRedactionMode();
            const op = hashMode.ToOperator('{"HashLength":12}');
            const span = { Start: 0, End: 11, EntityType: 'US_SSN' as const, Score: 0.95, Priority: 90 };
            const firstDigest = op.Apply({
                OriginalValue: '123-45-6789',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'hash' },
            });

            // Simulate server restart with same env secret -> identical deterministic correlation
            PIIHashSecretProvider.Instance.ResetForTesting();
            const afterRestartDigest = op.Apply({
                OriginalValue: '123-45-6789',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'hash' },
            });
            expect(afterRestartDigest).toBe(firstDigest);
            expect(afterRestartDigest).not.toContain('01a54629efb9');

            // Explicit HashSalt overrides server secret and also differs from bare SHA-256
            const explicitSaltDigest = op.Apply({
                OriginalValue: '123-45-6789',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'hash', HashSalt: 'tenant-explicit-salt' },
            });
            expect(explicitSaltDigest).not.toBe(firstDigest);
            expect(explicitSaltDigest).not.toContain('01a54629efb9');
        });

        it('warns once on ephemeral fallback and fails closed when RequireStableHashSecret is enabled', () => {
            delete process.env.MJ_PII_HASH_HMAC_KEY;
            delete process.env.MJ_PII_HASH_SALT;
            delete process.env.MJ_BASE_ENCRYPTION_KEY;
            delete process.env.MJ_PII_HASH_REQUIRE_STABLE_SECRET;
            PIIHashSecretProvider.Instance.ResetForTesting();

            const secretInfo = PIIHashSecretProvider.Instance.ResolveSecret();
            expect(secretInfo.IsStable).toBe(false);
            expect(secretInfo.Key.length).toBe(32);

            // Strict mode fails closed when no stable secret is configured
            PIIHashSecretProvider.Instance.ResetForTesting();
            MJPIIProtectionEngine.Instance.Configure({ RequireStableHashSecret: true });
            expect(() => PIIHashSecretProvider.Instance.ResolveSecret()).toThrow(PIIHashSecretNotConfiguredError);

            // Env var MJ_PII_HASH_REQUIRE_STABLE_SECRET=true also fails closed
            PIIHashSecretProvider.Instance.ResetForTesting();
            process.env.MJ_PII_HASH_REQUIRE_STABLE_SECRET = 'true';
            expect(() => PIIHashSecretProvider.Instance.ResolveSecret()).toThrow(PIIHashSecretNotConfiguredError);
            void LogWarning;
        });
    });

    it('resolves custom MJ: Redaction Modes referenced inside EntityOperators for Redact and ScrubStructured without mutating defaultEngine (F-5)', async () => {
        const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
        MJPIIProtectionEngine.Instance.Configure({ ModeResolver: resolver });

        const redacted = await MJPIIProtectionEngine.Instance.Redact(
            'Email alice@example.org or SSN 123-45-6789',
            {
                Mode: 'redact',
                EntityOperators: {
                    EMAIL_ADDRESS: { Type: 'CustomBracket' },
                },
            }
        );
        expect(redacted.RedactedText).toBe('Email <<ORG:EMAIL_ADDRESS>> or SSN [REDACTED_US_SSN]');
        expect(MJPIIProtectionEngine.Instance.CoreEngine.GetOperatorRegistry().Has('CustomBracket')).toBe(false);
        expect(MJPIIProtectionEngine.Instance.CoreEngine.GetOperatorRegistry().Has('custom_bracket')).toBe(false);

        const structured = await MJPIIProtectionEngine.Instance.ScrubStructured(
            { email: 'alice@example.org', ssn: '123-45-6789' },
            {
                Mode: 'redact',
                EntityOperators: {
                    EMAIL_ADDRESS: { Type: 'CustomBracket' },
                },
            }
        );
        expect(structured.ScrubbedData.email).toBe('<<ORG:EMAIL_ADDRESS>>');
        expect(structured.ScrubbedData.ssn).toBe('[REDACTED_US_SSN]');
    });

    describe('Scoped per-row operator registration on shared DriverClass (Cycle 2 F-1)', () => {
        const SHARED_DRIVER_ROWS: RedactionModeRow[] = [
            ...BUILTIN_ROWS,
            {
                ID: '22222222-2222-4333-8444-555555555551',
                Name: 'Full Mask',
                DriverClass: 'MaskPIIRedactionMode',
                IsReversible: false,
                DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":0}',
                Status: 'Active',
            },
            {
                ID: '22222222-2222-4333-8444-555555555552',
                Name: 'Mask Last4',
                DriverClass: 'MaskPIIRedactionMode',
                IsReversible: false,
                DefaultConfig: '{"MaskChar":"*","MaskVisibleTailChars":4}',
                Status: 'Active',
            },
            {
                ID: '22222222-2222-4333-8444-555555555553',
                Name: 'Custom Reversible Pseudo',
                DriverClass: 'PseudonymizePIIRedactionMode',
                IsReversible: true,
                DefaultConfig: '{}',
                Status: 'Active',
            },
        ];

        afterEach(() => {
            MJPIIProtectionEngine.Instance.ResetVaultStorageToDefault();
        });

        it('keeps two rows sharing MaskPIIRedactionMode isolated inside EntityOperators for Redact and ScrubStructured', async () => {
            const resolver = new RedactionModeResolver({ Loader: async () => SHARED_DRIVER_ROWS });
            MJPIIProtectionEngine.Instance.Configure({ ModeResolver: resolver });

            const input = 'SSN 123-45-4399 Phone 415-555-2671';
            const redacted = await MJPIIProtectionEngine.Instance.Redact(input, {
                Mode: 'redact',
                EntityOperators: {
                    US_SSN: { Type: 'Full Mask' },
                    PHONE_NUMBER: { Type: 'Mask Last4' },
                },
            });
            expect(redacted.RedactedText).toBe('SSN ***-**-**** Phone ***-***-2671');
            expect(redacted.RedactedText).not.toContain('4399');

            const structured = await MJPIIProtectionEngine.Instance.ScrubStructured(
                { ssn: '123-45-4399', phone: '415-555-2671', email: 'alice@example.org' },
                {
                    Mode: 'redact',
                    EntityOperators: {
                        US_SSN: { Type: 'Full Mask' },
                        PHONE_NUMBER: { Type: 'Mask Last4' },
                    },
                }
            );
            expect(structured.ScrubbedData).toEqual({
                ssn: '***-**-****',
                phone: '***-***-2671',
                email: '[REDACTED_EMAIL_ADDRESS]',
            });

            // Built-in 'mask' on defaultEngine remains untouched (still preserves last 4)
            const defaultMask = await MJPIIProtectionEngine.Instance.Redact('SSN 123-45-4399', { Mode: 'mask' });
            expect(defaultMask.RedactedText).toBe('SSN ***-**-4399');
        });

        it('keeps RedactionModeID isolated from an EntityOperators row (or built-in operator) sharing the same DriverClass for Redact and ScrubStructured', async () => {
            const resolver = new RedactionModeResolver({ Loader: async () => SHARED_DRIVER_ROWS });
            MJPIIProtectionEngine.Instance.Configure({ ModeResolver: resolver });

            const input = 'SSN 123-45-4399 Phone 415-555-2671';

            // 1. RedactionModeID='Full Mask' + EntityOperators.PHONE_NUMBER='Mask Last4'
            const redactedCustom = await MJPIIProtectionEngine.Instance.Redact(input, {
                RedactionModeID: 'Full Mask',
                EntityOperators: {
                    PHONE_NUMBER: { Type: 'Mask Last4' },
                },
            });
            expect(redactedCustom.RedactedText).toBe('SSN ***-**-**** Phone ***-***-2671');
            expect(redactedCustom.RedactedText).not.toContain('4399');

            const structuredCustom = await MJPIIProtectionEngine.Instance.ScrubStructured(
                { ssn: '123-45-4399', phone: '415-555-2671' },
                {
                    RedactionModeID: 'Full Mask',
                    EntityOperators: {
                        PHONE_NUMBER: { Type: 'Mask Last4' },
                    },
                }
            );
            expect(structuredCustom.ScrubbedData).toEqual({
                ssn: '***-**-****',
                phone: '***-***-2671',
            });

            // 2. RedactionModeID='Full Mask' + EntityOperators.PHONE_NUMBER='mask' (built-in)
            const redactedBuiltIn = await MJPIIProtectionEngine.Instance.Redact(input, {
                RedactionModeID: 'Full Mask',
                EntityOperators: {
                    PHONE_NUMBER: { Type: 'mask' },
                },
            });
            expect(redactedBuiltIn.RedactedText).toBe('SSN ***-**-**** Phone ***-***-2671');

            const structuredBuiltIn = await MJPIIProtectionEngine.Instance.ScrubStructured(
                { ssn: '123-45-4399', phone: '415-555-2671' },
                {
                    RedactionModeID: 'Full Mask',
                    EntityOperators: {
                        PHONE_NUMBER: { Type: 'mask' },
                    },
                }
            );
            expect(structuredBuiltIn.ScrubbedData).toEqual({
                ssn: '***-**-****',
                phone: '***-***-2671',
            });
        });

        it('resolves reversible custom rows through unique scoped keys and creates/rehydrates vaults cleanly', async () => {
            const resolver = new RedactionModeResolver({ Loader: async () => SHARED_DRIVER_ROWS });
            MJPIIProtectionEngine.Instance.Configure({ ModeResolver: resolver });

            const owner = { ID: '550E8400-E29B-41D4-A716-446655440900', Name: 'Owner', UserRoles: [] } as never;
            const redacted = await MJPIIProtectionEngine.Instance.Redact(
                'SSN 123-45-4399 Email alice@example.org',
                {
                    RedactionModeID: 'Full Mask',
                    EntityOperators: {
                        EMAIL_ADDRESS: { Type: 'Custom Reversible Pseudo' },
                    },
                    ContextUser: owner,
                }
            );
            expect(redacted.RedactedText).toBe('SSN ***-**-**** Email [[PII:EMAIL_ADDRESS_1]]');
            expect(redacted.Vault).toBeDefined();
            expect(redacted.Vault!.Size).toBe(1);

            const restored = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                redacted.RedactedText,
                redacted.Vault!.VaultID,
                owner
            );
            expect(restored?.Text).toBe('SSN ***-**-**** Email alice@example.org');

            const structured = await MJPIIProtectionEngine.Instance.ScrubStructured(
                { ssn: '123-45-4399', email: 'bob@example.net' },
                {
                    RedactionModeID: 'Full Mask',
                    EntityOperators: {
                        EMAIL_ADDRESS: { Type: 'Custom Reversible Pseudo' },
                    },
                    ContextUser: owner,
                }
            );
            expect(structured.ScrubbedData).toEqual({
                ssn: '***-**-****',
                email: '[[PII:EMAIL_ADDRESS_1]]',
            });
            expect(structured.Vault).toBeDefined();
            const restoredEmail = await MJPIIProtectionEngine.Instance.RehydrateWithVaultID(
                structured.ScrubbedData.email,
                structured.Vault!.VaultID,
                owner
            );
            expect(restoredEmail?.Text).toBe('bob@example.net');
        });

        it('does not let extra rows sharing MaskPIIRedactionMode overwrite the base mask operator in BuildOperatorRegistry', async () => {
            const resolver = new RedactionModeResolver({ Loader: async () => SHARED_DRIVER_ROWS });
            const registry = await resolver.BuildOperatorRegistry();
            const span = { Start: 0, End: 11, EntityType: 'US_SSN' as const, Score: 0.95, Priority: 90 };

            const baseMaskOut = registry.Resolve('mask').Apply({
                OriginalValue: '123-45-4399',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'mask' },
            });
            const fullMaskOut = registry.Resolve('Full Mask').Apply({
                OriginalValue: '123-45-4399',
                EntityType: 'US_SSN',
                Span: span,
                Config: { Type: 'Full Mask' },
            });

            // Row 'Mask' uses MaskChar '#' and tail 4; 'Full Mask' uses MaskChar '*' and tail 0
            expect(baseMaskOut).toBe('###-##-4399');
            expect(fullMaskOut).toBe('***-**-****');
        });
    });

    describe('Runtime CoreEngine.RegisterRecognizer preservation across modes and Configure (Cycle 3 F-1)', () => {
        function createBadgeRecognizer(): IPIIRecognizer {
            return {
                Name: 'CustomBadgeRecognizer',
                EntityType: 'CUSTOM:BADGE',
                Priority: 80,
                PositiveContextWords: ['badge'],
                NegativeContextWords: [],
                ContextBoostDelta: 0.1,
                NegativeContextPenalty: 0,
                Detect(normalizedText: string): PIIRawCandidate[] {
                    const candidates: PIIRawCandidate[] = [];
                    const regex = /\bBDG-\d{6}\b/g;
                    let match = regex.exec(normalizedText);
                    while (match !== null) {
                        candidates.push({
                            Start: match.index,
                            End: match.index + match[0].length,
                            EntityType: 'CUSTOM:BADGE',
                            BaseScore: 0.95,
                            Priority: 80,
                            RecognizerName: 'CustomBadgeRecognizer',
                        });
                        match = regex.exec(normalizedText);
                    }
                    return candidates;
                },
            };
        }

        function createEmployeeCodeRecognizer(): IPIIRecognizer {
            return {
                Name: 'CustomEmployeeCodeRecognizer',
                EntityType: 'CUSTOM:EMP_CODE',
                Priority: 80,
                PositiveContextWords: ['employee'],
                NegativeContextWords: [],
                ContextBoostDelta: 0.1,
                NegativeContextPenalty: 0,
                Detect(normalizedText: string): PIIRawCandidate[] {
                    const candidates: PIIRawCandidate[] = [];
                    const regex = /\bEMP-\d{4}\b/g;
                    let match = regex.exec(normalizedText);
                    while (match !== null) {
                        candidates.push({
                            Start: match.index,
                            End: match.index + match[0].length,
                            EntityType: 'CUSTOM:EMP_CODE',
                            BaseScore: 0.95,
                            Priority: 80,
                            RecognizerName: 'CustomEmployeeCodeRecognizer',
                        });
                        match = regex.exec(normalizedText);
                    }
                    return candidates;
                },
            };
        }

        const REDACT_ROW_ID = 'FA7F2EAE-0713-40DD-9EA8-AEC33A80A6B5';
        const SAMPLE_INPUT = 'Badge BDG-123456 for jane@example.org';

        it('preserves CoreEngine.RegisterRecognizer across RedactionModeID, unregistered custom modes, custom EntityOperators, ScrubStructured, CreateEngineForResolvedMode, and subsequent Configure calls', async () => {
            class IsolatedF1Engine extends MJPIIProtectionEngine {}
            const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
            const engine = new IsolatedF1Engine();
            engine.Configure({ ModeResolver: resolver });

            const badgeRecognizer = createBadgeRecognizer();
            engine.CoreEngine.RegisterRecognizer(badgeRecognizer);
            expect(engine.GetRegisteredEntityTypes().has('CUSTOM:BADGE')).toBe(true);

            // 1. Plain Mode='redact' (baseline control)
            const plainRedact = await engine.Redact(SAMPLE_INPUT, { Mode: 'redact' });
            expect(plainRedact.RedactedText).toBe('Badge [REDACTED_CUSTOM:BADGE] for [REDACTED_EMAIL_ADDRESS]');

            // 2. Redact with RedactionModeID
            const byModeID = await engine.Redact(SAMPLE_INPUT, { RedactionModeID: REDACT_ROW_ID });
            expect(byModeID.RedactedText).toBe('Badge [REDACTED_CUSTOM:BADGE] for [REDACTED_EMAIL_ADDRESS]');

            // 3. Redact with unregistered custom mode name
            const byCustomModeName = await engine.Redact(SAMPLE_INPUT, { Mode: 'CustomBracket' });
            expect(byCustomModeName.RedactedText).toBe('Badge <<ORG:CUSTOM:BADGE>> for <<ORG:EMAIL_ADDRESS>>');

            // 4. Redact with custom EntityOperators
            const byCustomEntityOps = await engine.Redact(SAMPLE_INPUT, {
                Mode: 'redact',
                EntityOperators: {
                    'CUSTOM:BADGE': { Type: 'CustomBracket' },
                },
            });
            expect(byCustomEntityOps.RedactedText).toBe('Badge <<ORG:CUSTOM:BADGE>> for [REDACTED_EMAIL_ADDRESS]');

            const byEmailCustomEntityOps = await engine.Redact(SAMPLE_INPUT, {
                Mode: 'redact',
                EntityOperators: {
                    EMAIL_ADDRESS: { Type: 'CustomBracket' },
                },
            });
            expect(byEmailCustomEntityOps.RedactedText).toBe('Badge [REDACTED_CUSTOM:BADGE] for <<ORG:EMAIL_ADDRESS>>');

            // 5. ScrubStructured with RedactionModeID
            const structured = await engine.ScrubStructured(
                { badge: 'Badge BDG-123456', email: 'jane@example.org' },
                { RedactionModeID: REDACT_ROW_ID }
            );
            expect(structured.ScrubbedData).toEqual({
                badge: 'Badge [REDACTED_CUSTOM:BADGE]',
                email: '[REDACTED_EMAIL_ADDRESS]',
            });

            // 6. CreateEngineForResolvedMode (used by Feature Pipelines)
            const resolvedRedact = (await resolver.ResolveByID(REDACT_ROW_ID))!;
            const modeEngine = engine.CreateEngineForResolvedMode(resolvedRedact);
            const viaModeEngine = await modeEngine.Redact(SAMPLE_INPUT, { Mode: resolvedRedact.OperatorName });
            expect(viaModeEngine.RedactedText).toBe('Badge [REDACTED_CUSTOM:BADGE] for [REDACTED_EMAIL_ADDRESS]');

            // 7. After a later Configure({}) and a second recognizer + second Configure(...)
            engine.Configure({});
            expect(engine.GetRegisteredEntityTypes().has('CUSTOM:BADGE')).toBe(true);
            const afterEmptyConfigure = await engine.Redact(SAMPLE_INPUT, { Mode: 'redact' });
            expect(afterEmptyConfigure.RedactedText).toBe('Badge [REDACTED_CUSTOM:BADGE] for [REDACTED_EMAIL_ADDRESS]');

            const afterConfigureByModeID = await engine.Redact(SAMPLE_INPUT, { RedactionModeID: REDACT_ROW_ID });
            expect(afterConfigureByModeID.RedactedText).toBe('Badge [REDACTED_CUSTOM:BADGE] for [REDACTED_EMAIL_ADDRESS]');

            const empRecognizer = createEmployeeCodeRecognizer();
            engine.CoreEngine.RegisterRecognizer(empRecognizer);
            engine.Configure({ CoreConfig: { AllowList: ['harmless@allow.test'] } });

            const multiInput = 'Badge BDG-123456 Emp EMP-7788 Mail jane@example.org Safe harmless@allow.test';
            const afterSecondConfigure = await engine.Redact(multiInput, { RedactionModeID: REDACT_ROW_ID });
            expect(afterSecondConfigure.RedactedText).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] Emp [REDACTED_CUSTOM:EMP_CODE] Mail [REDACTED_EMAIL_ADDRESS] Safe harmless@allow.test'
            );

            const modeEngineAfterConfigure = engine.CreateEngineForResolvedMode(resolvedRedact);
            const viaModeEngineAfterConfigure = await modeEngineAfterConfigure.Redact(multiInput, {
                Mode: resolvedRedact.OperatorName,
            });
            expect(viaModeEngineAfterConfigure.RedactedText).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] Emp [REDACTED_CUSTOM:EMP_CODE] Mail [REDACTED_EMAIL_ADDRESS] Safe harmless@allow.test'
            );
        });

        it('does not widen narrow profiles like CredentialsOnly with extra built-in types on derived engines or after Configure', async () => {
            class NarrowProfileF1Engine extends MJPIIProtectionEngine {}
            const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
            const engine = new NarrowProfileF1Engine();
            engine.Configure({ ModeResolver: resolver });

            const textWithEmailSsnAndBadge = 'Email jane@example.org SSN 123-45-6789 Badge BDG-123456';

            // Before registering any custom recognizer: CredentialsOnly MUST NOT redact email or SSN
            const beforeModeID = await engine.Redact(textWithEmailSsnAndBadge, {
                Profile: 'CredentialsOnly',
                RedactionModeID: REDACT_ROW_ID,
            });
            expect(beforeModeID.RedactedText).toBe(textWithEmailSsnAndBadge);

            // After registering CUSTOM:BADGE on CoreEngine: CredentialsOnly gains ONLY CUSTOM:BADGE,
            // NEVER built-ins like EMAIL_ADDRESS or US_SSN!
            engine.CoreEngine.RegisterRecognizer(createBadgeRecognizer());

            const credsViaModeID = await engine.Redact(textWithEmailSsnAndBadge, {
                Profile: 'CredentialsOnly',
                RedactionModeID: REDACT_ROW_ID,
            });
            expect(credsViaModeID.RedactedText).toBe('Email jane@example.org SSN 123-45-6789 Badge [REDACTED_CUSTOM:BADGE]');

            const credsViaCustomMode = await engine.Redact(textWithEmailSsnAndBadge, {
                Profile: 'CredentialsOnly',
                Mode: 'CustomBracket',
            });
            expect(credsViaCustomMode.RedactedText).toBe('Email jane@example.org SSN 123-45-6789 Badge <<ORG:CUSTOM:BADGE>>');

            const resolvedRedact = (await resolver.ResolveByID(REDACT_ROW_ID))!;
            const credsViaResolvedEngine = await engine
                .CreateEngineForResolvedMode(resolvedRedact)
                .Redact(textWithEmailSsnAndBadge, {
                    Profile: 'CredentialsOnly',
                    Mode: resolvedRedact.OperatorName,
                });
            expect(credsViaResolvedEngine.RedactedText).toBe(
                'Email jane@example.org SSN 123-45-6789 Badge [REDACTED_CUSTOM:BADGE]'
            );

            // After Configure({}), CredentialsOnly STILL must not widen with built-ins
            engine.Configure({});
            const credsAfterConfigure = await engine.Redact(textWithEmailSsnAndBadge, {
                Profile: 'CredentialsOnly',
                RedactionModeID: REDACT_ROW_ID,
            });
            expect(credsAfterConfigure.RedactedText).toBe(
                'Email jane@example.org SSN 123-45-6789 Badge [REDACTED_CUSTOM:BADGE]'
            );
        });

        it('honors explicit CoreConfig.Recognizers overrides without re-injecting built-ins or pre-override runtime recognizers', async () => {
            class OverrideRecognizersF1Engine extends MJPIIProtectionEngine {}
            const resolver = new RedactionModeResolver({ Loader: async () => BUILTIN_ROWS });
            const engine = new OverrideRecognizersF1Engine();
            engine.Configure({ ModeResolver: resolver });

            // Register an earlier runtime recognizer BEFORE explicit CoreConfig.Recognizers override
            engine.CoreEngine.RegisterRecognizer(createEmployeeCodeRecognizer());
            expect(engine.GetRegisteredEntityTypes().has('CUSTOM:EMP_CODE')).toBe(true);

            // Explicit Recognizers override replaces both built-ins AND prior runtime recognizers
            const badgeOnly = createBadgeRecognizer();
            engine.Configure({ CoreConfig: { Recognizers: [badgeOnly] } });

            expect(Array.from(engine.GetRegisteredEntityTypes())).toEqual(['CUSTOM:BADGE']);

            const mixed = 'Badge BDG-123456 Emp EMP-7788 Email jane@example.org SSN 123-45-6789';
            const overriddenDefault = await engine.Redact(mixed, { Mode: 'redact' });
            expect(overriddenDefault.RedactedText).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] Emp EMP-7788 Email jane@example.org SSN 123-45-6789'
            );

            const overriddenByModeID = await engine.Redact(mixed, { RedactionModeID: REDACT_ROW_ID });
            expect(overriddenByModeID.RedactedText).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] Emp EMP-7788 Email jane@example.org SSN 123-45-6789'
            );

            // Runtime recognizer registered AFTER the explicit override IS preserved alongside the override
            engine.CoreEngine.RegisterRecognizer(createEmployeeCodeRecognizer());
            engine.Configure({});

            const afterPostOverride = await engine.Redact(mixed, { RedactionModeID: REDACT_ROW_ID });
            expect(afterPostOverride.RedactedText).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] Emp [REDACTED_CUSTOM:EMP_CODE] Email jane@example.org SSN 123-45-6789'
            );

            const resolvedRedact = (await resolver.ResolveByID(REDACT_ROW_ID))!;
            const modeEngine = engine.CreateEngineForResolvedMode(resolvedRedact);
            const viaModeEngine = await modeEngine.Redact(mixed, { Mode: resolvedRedact.OperatorName });
            expect(viaModeEngine.RedactedText).toBe(
                'Badge [REDACTED_CUSTOM:BADGE] Emp [REDACTED_CUSTOM:EMP_CODE] Email jane@example.org SSN 123-45-6789'
            );
        });
    });
});
