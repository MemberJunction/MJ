import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { AIEngineBase } from '../BaseAIEngine';
import {
    AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
    AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
    AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
    ParseBooleanConfigParam,
    ParseVendorPreferenceMode,
    ParseVendorPreferenceOrder,
} from '../VendorPreferenceResolver';

function setEngineField(field: string, value: unknown): void {
    (AIEngineBase.Instance as unknown as Record<string, unknown>)[field] = value;
}

describe('VendorPreferenceResolver parsers', () => {
    describe('ParseVendorPreferenceOrder', () => {
        it('parses JSON string arrays, trimming whitespace and dropping blank entries', () => {
            const parsed = ParseVendorPreferenceOrder('[" Antigravity CLI ", "", "  ", "Google", "Vertex AI"]');
            expect(parsed).toEqual(['Antigravity CLI', 'Google', 'Vertex AI']);
        });

        it('parses comma-separated strings, trimming whitespace and dropping blanks', () => {
            const parsed = ParseVendorPreferenceOrder(' Antigravity CLI , , Claude Code CLI, Google ');
            expect(parsed).toEqual(['Antigravity CLI', 'Claude Code CLI', 'Google']);
        });

        it('handles empty, whitespace, non-string array elements, and malformed JSON gracefully with warning', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            expect(ParseVendorPreferenceOrder(null)).toEqual([]);
            expect(ParseVendorPreferenceOrder(undefined)).toEqual([]);
            expect(ParseVendorPreferenceOrder('   ')).toEqual([]);
            expect(ParseVendorPreferenceOrder('[]')).toEqual([]);
            expect(ParseVendorPreferenceOrder('[123, null, "Google"]')).toEqual(['Google']);
            expect(warnSpy).not.toHaveBeenCalled();

            expect(ParseVendorPreferenceOrder('["unterminated')).toEqual([]);
            expect(warnSpy).toHaveBeenCalledTimes(1);
            warnSpy.mockRestore();
        });
    });

    describe('ParseVendorPreferenceMode', () => {
        it('returns Strict for strict (case-insensitive) and Prefer otherwise, warning on unrecognized values', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            expect(ParseVendorPreferenceMode('Strict')).toBe('Strict');
            expect(ParseVendorPreferenceMode('  strict  ')).toBe('Strict');
            expect(ParseVendorPreferenceMode('Prefer')).toBe('Prefer');
            expect(ParseVendorPreferenceMode(null)).toBe('Prefer');
            expect(ParseVendorPreferenceMode(undefined)).toBe('Prefer');
            expect(warnSpy).not.toHaveBeenCalled();

            expect(ParseVendorPreferenceMode('unknown')).toBe('Prefer');
            expect(warnSpy).toHaveBeenCalledTimes(1);
            warnSpy.mockRestore();
        });
    });

    describe('ParseBooleanConfigParam', () => {
        it('recognizes truthy strings and defaults to false otherwise', () => {
            expect(ParseBooleanConfigParam('true')).toBe(true);
            expect(ParseBooleanConfigParam('TRUE')).toBe(true);
            expect(ParseBooleanConfigParam(' 1 ')).toBe(true);
            expect(ParseBooleanConfigParam('yes')).toBe(true);
            expect(ParseBooleanConfigParam('on')).toBe(true);

            expect(ParseBooleanConfigParam('false')).toBe(false);
            expect(ParseBooleanConfigParam('0')).toBe(false);
            expect(ParseBooleanConfigParam('no')).toBe(false);
            expect(ParseBooleanConfigParam('')).toBe(false);
            expect(ParseBooleanConfigParam(null)).toBe(false);
            expect(ParseBooleanConfigParam(undefined)).toBe(false);
        });
    });
});

describe('AIEngineBase.GetVendorPreferenceConfig', () => {
    const ROOT_ID = '11111111-1111-1111-1111-111111111111';
    const PARENT_ID = '22222222-2222-2222-2222-222222222222';
    const CHILD_ID = '33333333-3333-3333-3333-333333333333';

    beforeEach(() => {
        setEngineField('_configurations', []);
        setEngineField('_configurationParams', []);
        setEngineField('_configurationChainCache', new Map());
        setEngineField('_configurationParamsByConfigID', null);
        setEngineField('_configurationParamsIndexedRef', null);
        setEngineField('_configurationParamsIndexedLen', -1);
    });

    it('returns null when configurationId is omitted or unknown', () => {
        expect(AIEngineBase.Instance.GetVendorPreferenceConfig()).toBeNull();
        expect(AIEngineBase.Instance.GetVendorPreferenceConfig('')).toBeNull();
        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(ROOT_ID)).toBeNull();
    });

    it('returns null when no config in the chain defines VendorPreferenceOrder', () => {
        setEngineField('_configurations', [
            { ID: ROOT_ID, Name: 'Standard', ParentID: null },
        ]);
        setEngineField('_configurationParams', [
            { ConfigurationID: ROOT_ID, Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE, Value: 'Strict' },
            { ConfigurationID: ROOT_ID, Name: AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS, Value: 'true' },
        ]);

        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(ROOT_ID)).toBeNull();
    });

    it('returns resolved config with default mode=Prefer and OverridePinnedVendors=false when only order is set', () => {
        setEngineField('_configurations', [
            { ID: ROOT_ID, Name: 'Dev', ParentID: null },
        ]);
        setEngineField('_configurationParams', [
            {
                ConfigurationID: ROOT_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
                Value: '["Antigravity CLI", "Google", "Vertex AI"]',
            },
        ]);

        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(ROOT_ID)).toEqual({
            VendorPreferenceOrder: ['Antigravity CLI', 'Google', 'Vertex AI'],
            VendorPreferenceMode: 'Prefer',
            OverridePinnedVendors: false,
        });
    });

    it('inherits VendorPreferenceOrder from parent and resolves Mode and OverridePinnedVendors independently', () => {
        setEngineField('_configurations', [
            { ID: ROOT_ID, Name: 'Grandparent', ParentID: null },
            { ID: PARENT_ID, Name: 'Parent', ParentID: ROOT_ID },
            { ID: CHILD_ID, Name: 'Child', ParentID: PARENT_ID },
        ]);
        setEngineField('_configurationParams', [
            {
                ConfigurationID: ROOT_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
                Value: 'Antigravity CLI, Claude Code CLI, Google',
            },
            {
                ConfigurationID: ROOT_ID,
                Name: AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
                Value: 'true',
            },
            {
                ConfigurationID: PARENT_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE,
                Value: 'Strict',
            },
            {
                ConfigurationID: CHILD_ID,
                Name: AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS,
                Value: 'false',
            },
        ]);

        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(CHILD_ID)).toEqual({
            VendorPreferenceOrder: ['Antigravity CLI', 'Claude Code CLI', 'Google'],
            VendorPreferenceMode: 'Strict',
            OverridePinnedVendors: false,
        });
    });

    it('lets child override parent VendorPreferenceOrder and supports case-insensitive param names', () => {
        setEngineField('_configurations', [
            { ID: PARENT_ID, Name: 'Parent', ParentID: null },
            { ID: CHILD_ID, Name: 'Child', ParentID: PARENT_ID },
        ]);
        setEngineField('_configurationParams', [
            {
                ConfigurationID: PARENT_ID,
                Name: 'vendorpreferenceorder',
                Value: '["Antigravity CLI", "Google"]',
            },
            {
                ConfigurationID: CHILD_ID,
                Name: 'VENDORPREFERENCEORDER',
                Value: '["Vertex AI", "Anthropic"]',
            },
            {
                ConfigurationID: CHILD_ID,
                Name: 'vendorpreferencemode',
                Value: 'strict',
            },
            {
                ConfigurationID: CHILD_ID,
                Name: 'overridepinnedvendors',
                Value: '1',
            },
        ]);

        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(CHILD_ID)).toEqual({
            VendorPreferenceOrder: ['Vertex AI', 'Anthropic'],
            VendorPreferenceMode: 'Strict',
            OverridePinnedVendors: true,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('returns null when child explicitly overrides VendorPreferenceOrder to an empty JSON array', () => {
        setEngineField('_configurations', [
            { ID: PARENT_ID, Name: 'Parent', ParentID: null },
            { ID: CHILD_ID, Name: 'Child', ParentID: PARENT_ID },
        ]);
        setEngineField('_configurationParams', [
            {
                ConfigurationID: PARENT_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
                Value: '["Antigravity CLI"]',
            },
            {
                ConfigurationID: CHILD_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
                Value: '[]',
            },
        ]);

        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(CHILD_ID)).toBeNull();
    });

    it('skips a malformed JSON child VendorPreferenceOrder override with a warning and falls back to parent', () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        setEngineField('_configurations', [
            { ID: PARENT_ID, Name: 'Parent', ParentID: null },
            { ID: CHILD_ID, Name: 'Child', ParentID: PARENT_ID },
        ]);
        setEngineField('_configurationParams', [
            {
                ConfigurationID: PARENT_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
                Value: '["Antigravity CLI", "Google"]',
            },
            {
                ConfigurationID: CHILD_ID,
                Name: AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER,
                Value: '["broken-json',
            },
        ]);

        expect(AIEngineBase.Instance.GetVendorPreferenceConfig(CHILD_ID)).toEqual({
            VendorPreferenceOrder: ['Antigravity CLI', 'Google'],
            VendorPreferenceMode: 'Prefer',
            OverridePinnedVendors: false,
        });
        expect(warnSpy).toHaveBeenCalledTimes(1);
    });
});
