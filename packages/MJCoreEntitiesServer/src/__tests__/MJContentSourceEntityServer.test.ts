import { describe, expect, it } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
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
        expect(badTargetMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);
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

        const optionsLegacy = ValidateContentSourceTypeGraphOverlayConfig(
            JSON.stringify({ Options: { GraphOverlay: { Enabled: true } } }),
        );
        expect(optionsLegacy).toHaveLength(1);
        expect(optionsLegacy[0].Message).toContain('Options.GraphOverlay');

        const badJson = ValidateContentSourceTypeGraphOverlayConfig('{bad-json');
        expect(badJson).toHaveLength(1);
        expect(badJson[0].Message).toContain('valid JSON object');
    });
});
