import { describe, expect, it } from 'vitest';
import { BaseEntity, ValidationResult } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
    CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE,
    MJContentSourceEntityServer,
    ValidateContentSourceGraphOverlayConfig,
} from '../custom/MJContentSourceEntityServer.server';
import {
    CONTENT_SOURCE_TYPE_GRAPH_OVERLAY_ERROR,
    MJContentSourceTypeEntityServer,
    ValidateContentSourceTypeGraphOverlayConfig,
} from '../custom/MJContentSourceTypeEntityServer.server';

const GRAPH_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const GRAPH_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

function runEntityValidate<T extends MJContentSourceEntityServer | MJContentSourceTypeEntityServer>(
    ctor: new () => T,
    state: { IsSaved: boolean; GraphID?: string | null; Configuration: string | null; DirtyFields?: ReadonlySet<string> },
): ValidationResult {
    const entity = Object.create(ctor.prototype) as T;
    Object.defineProperties(entity, {
        IsSaved: { value: state.IsSaved, configurable: true },
        GraphID: { value: state.GraphID ?? null, configurable: true },
        Configuration: { value: state.Configuration, configurable: true },
        GetFieldByName: {
            value: (name: string) => ({ Dirty: state.DirtyFields?.has(name) ?? false }),
            configurable: true,
        },
    });
    const baseValidate = BaseEntity.prototype.Validate;
    BaseEntity.prototype.Validate = () => {
        const res = new ValidationResult();
        res.Success = true;
        return res;
    };
    try {
        return entity.Validate();
    } finally {
        BaseEntity.prototype.Validate = baseValidate;
    }
}

describe('MJContentSourceEntityServer (Finding 155)', () => {
    it('registers as the server entity subclass for MJ: Content Sources', () => {
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseEntity, 'MJ: Content Sources');
        expect(regs.some((r) => r.SubClass === MJContentSourceEntityServer)).toBe(true);
    });

    it('accepts null/empty Configuration, disabled GraphOverlay, and enabled GraphOverlay with GraphID or TargetGraphs', () => {
        expect(ValidateContentSourceGraphOverlayConfig(null, null)).toEqual([]);
        expect(ValidateContentSourceGraphOverlayConfig(null, '')).toEqual([]);
        expect(ValidateContentSourceGraphOverlayConfig(null, JSON.stringify({ GraphOverlay: { Enabled: false } }))).toEqual([]);
        expect(ValidateContentSourceGraphOverlayConfig(GRAPH_A, JSON.stringify({ GraphOverlay: { Enabled: true } }))).toEqual([]);
        expect(
            ValidateContentSourceGraphOverlayConfig(
                null,
                JSON.stringify({ GraphOverlay: { Enabled: true, GraphID: GRAPH_A } }),
            ),
        ).toEqual([]);
        expect(
            ValidateContentSourceGraphOverlayConfig(
                null,
                JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: GRAPH_B }] } }),
            ),
        ).toEqual([]);
    });

    it('rejects GraphOverlay.Enabled: true when no target GraphID is configured anywhere', () => {
        const errors = ValidateContentSourceGraphOverlayConfig(null, JSON.stringify({ GraphOverlay: { Enabled: true } }));
        expect(errors).toHaveLength(1);
        expect(errors[0].Source).toBe('GraphID');
        expect(errors[0].Message).toContain('no target GraphID is configured');

        const emptyTargets = ValidateContentSourceGraphOverlayConfig(
            '   ',
            JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [] } }),
        );
        expect(emptyTargets).toHaveLength(1);
        expect(emptyTargets[0].Source).toBe('GraphID');
    });

    it('rejects malformed JSON, string Enabled, legacy EnableGraphOverlay, Options.GraphOverlay, and malformed TargetGraphs with canonical migration hint', () => {
        const badJsonErr = ValidateContentSourceGraphOverlayConfig(GRAPH_A, '{not-valid-json')[0];
        expect(badJsonErr?.Source).toBe('Configuration');
        expect(badJsonErr?.Message).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const strEnabledMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ GraphOverlay: { Enabled: 'true' } }),
        )[0]?.Message;
        expect(strEnabledMsg).toContain('must be a boolean');
        expect(strEnabledMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const legacyNestedMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ GraphOverlay: { EnableGraphOverlay: true } }),
        )[0]?.Message;
        expect(legacyNestedMsg).toContain('EnableGraphOverlay');
        expect(legacyNestedMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const legacyTopMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ EnableGraphOverlay: true }),
        )[0]?.Message;
        expect(legacyTopMsg).toContain('Top-level');
        expect(legacyTopMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const legacyOptionsMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ Options: { GraphOverlay: { Enabled: true } } }),
        )[0]?.Message;
        expect(legacyOptionsMsg).toContain('Options.GraphOverlay');
        expect(legacyOptionsMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const badTargetMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: '' }] } }),
        )[0]?.Message;
        expect(badTargetMsg).toContain('TargetGraphs[0]');
        expect(badTargetMsg).toContain('not read by Canon');
        expect(badTargetMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);
    });

    it('allows unrelated edits on an existing row holding a legacy Configuration shape, while rejecting new or dirty legacy Configuration saves with "not read"', () => {
        const legacyConfig = JSON.stringify({ EnableGraphOverlay: true });

        // Existing saved row with untouched Configuration (e.g. renaming or updating URL) succeeds
        const unrelatedEdit = runEntityValidate(MJContentSourceEntityServer, {
            IsSaved: true,
            GraphID: GRAPH_A,
            Configuration: legacyConfig,
            DirtyFields: new Set(['Name', 'URL']),
        });
        expect(unrelatedEdit.Success).toBe(true);
        expect(unrelatedEdit.Errors).toHaveLength(0);

        // Existing saved row with dirty Configuration is rejected with plain "not read" notice
        const dirtyLegacyEdit = runEntityValidate(MJContentSourceEntityServer, {
            IsSaved: true,
            GraphID: GRAPH_A,
            Configuration: legacyConfig,
            DirtyFields: new Set(['Configuration']),
        });
        expect(dirtyLegacyEdit.Success).toBe(false);
        expect(dirtyLegacyEdit.Errors[0]?.Message).toContain('not read by Canon');

        // Brand-new row (IsSaved = false) with legacy Configuration is rejected with plain "not read" notice
        const newLegacyRow = runEntityValidate(MJContentSourceEntityServer, {
            IsSaved: false,
            GraphID: GRAPH_A,
            Configuration: legacyConfig,
            DirtyFields: new Set(),
        });
        expect(newLegacyRow.Success).toBe(false);
        expect(newLegacyRow.Errors[0]?.Message).toContain('not read by Canon');
    });
});

describe('MJContentSourceTypeEntityServer (Finding 155)', () => {
    it('registers as the server entity subclass for MJ: Content Source Types', () => {
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseEntity, 'MJ: Content Source Types');
        expect(regs.some((r) => r.SubClass === MJContentSourceTypeEntityServer)).toBe(true);
    });

    it('accepts null/empty Configuration and non-GraphOverlay settings', () => {
        expect(ValidateContentSourceTypeGraphOverlayConfig(null)).toEqual([]);
        expect(ValidateContentSourceTypeGraphOverlayConfig('')).toEqual([]);
        expect(
            ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify({ Crawler: { TimeoutMs: 5000 } })),
        ).toEqual([]);
    });

    it('rejects any GraphOverlay key (including Enabled: true, Enabled: false, or defaults) with clear migration message (never "cannot be enabled")', () => {
        for (const payload of [
            { GraphOverlay: { Enabled: true } },
            { GraphOverlay: { Enabled: false } },
            { GraphOverlay: { MaxCostPerRunUSD: 5.0 } },
            { GraphOverlay: { EnableGraphOverlay: true } },
        ]) {
            const errors = ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify(payload));
            expect(errors).toHaveLength(1);
            expect(errors[0].Source).toBe('Configuration');
            expect(errors[0].Message).toBe(CONTENT_SOURCE_TYPE_GRAPH_OVERLAY_ERROR);
            expect(errors[0].Message).not.toContain('cannot be enabled');
        }

        const topLegacy = ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify({ EnableGraphOverlay: true }));
        expect(topLegacy).toHaveLength(1);
        expect(topLegacy[0].Message).toContain('EnableGraphOverlay');
        expect(topLegacy[0].Message).toContain('not read by Canon');

        const optionsLegacy = ValidateContentSourceTypeGraphOverlayConfig(
            JSON.stringify({ Options: { GraphOverlay: { Enabled: true } } }),
        );
        expect(optionsLegacy).toHaveLength(1);
        expect(optionsLegacy[0].Message).toContain('Options.GraphOverlay');
        expect(optionsLegacy[0].Message).toContain('not read by Canon');

        const badJson = ValidateContentSourceTypeGraphOverlayConfig('{bad-json');
        expect(badJson).toHaveLength(1);
        expect(badJson[0].Message).toContain('valid JSON object');
    });

    it('allows unrelated edits on an existing ContentSourceType with legacy Configuration, while rejecting new or dirty legacy Configuration saves with "not read"', () => {
        const legacyTypeConfig = JSON.stringify({ GraphOverlay: { Enabled: true } });

        const unrelatedEdit = runEntityValidate(MJContentSourceTypeEntityServer, {
            IsSaved: true,
            Configuration: legacyTypeConfig,
            DirtyFields: new Set(['Name']),
        });
        expect(unrelatedEdit.Success).toBe(true);

        const dirtyEdit = runEntityValidate(MJContentSourceTypeEntityServer, {
            IsSaved: true,
            Configuration: legacyTypeConfig,
            DirtyFields: new Set(['Configuration']),
        });
        expect(dirtyEdit.Success).toBe(false);
        expect(dirtyEdit.Errors[0]?.Message).toContain('not read by Canon');

        const newRow = runEntityValidate(MJContentSourceTypeEntityServer, {
            IsSaved: false,
            Configuration: legacyTypeConfig,
            DirtyFields: new Set(),
        });
        expect(newRow.Success).toBe(false);
        expect(newRow.Errors[0]?.Message).toContain('not read by Canon');
    });
});
