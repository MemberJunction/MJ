import { describe, it, expect } from 'vitest';
import { ClassRequiresSubclass, MJGlobal, RegisterClass } from '@memberjunction/global';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    type IPIIRedactionOperator,
    type PIIOperatorApplyContext,
    PIIProtectionEngine,
    PIIVault,
} from '@memberjunction/pii-protection';
import {
    BasePIIRedactionMode,
    HashPIIRedactionMode,
    LoadBuiltInPIIRedactionModes,
    MaskPIIRedactionMode,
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
});
