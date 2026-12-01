import { describe, expect, it } from 'vitest';
import { BaseEntity } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
    MJContentSourceEntityServer,
    ValidateContentSourceGraphOverlayConfig,
} from '../custom/MJContentSourceEntityServer.server';
import {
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

    it('rejects malformed JSON, string Enabled, legacy EnableGraphOverlay, Options.GraphOverlay, and malformed TargetGraphs', () => {
        expect(ValidateContentSourceGraphOverlayConfig(GRAPH_A, '{not-valid-json')[0]?.Source).toBe('Configuration');
        expect(
            ValidateContentSourceGraphOverlayConfig(GRAPH_A, JSON.stringify({ GraphOverlay: { Enabled: 'true' } }))[0]
                ?.Message,
        ).toContain('must be a boolean');
        expect(
            ValidateContentSourceGraphOverlayConfig(
                GRAPH_A,
                JSON.stringify({ GraphOverlay: { EnableGraphOverlay: true } }),
            )[0]?.Message,
        ).toContain('EnableGraphOverlay');
        expect(
            ValidateContentSourceGraphOverlayConfig(GRAPH_A, JSON.stringify({ EnableGraphOverlay: true }))[0]?.Message,
        ).toContain('Top-level');
        expect(
            ValidateContentSourceGraphOverlayConfig(
                GRAPH_A,
                JSON.stringify({ Options: { GraphOverlay: { Enabled: true } } }),
            )[0]?.Message,
        ).toContain('Options.GraphOverlay');
        expect(
            ValidateContentSourceGraphOverlayConfig(
                GRAPH_A,
                JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: '' }] } }),
            )[0]?.Message,
        ).toContain('TargetGraphs[0]');
    });
});

describe('MJContentSourceTypeEntityServer (Finding 155)', () => {
    it('registers as the server entity subclass for MJ: Content Source Types', () => {
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseEntity, 'MJ: Content Source Types');
        expect(regs.some((r) => r.SubClass === MJContentSourceTypeEntityServer)).toBe(true);
    });

    it('accepts null/empty Configuration and valid non-enablement GraphOverlay defaults', () => {
        expect(ValidateContentSourceTypeGraphOverlayConfig(null)).toEqual([]);
        expect(ValidateContentSourceTypeGraphOverlayConfig('')).toEqual([]);
        expect(
            ValidateContentSourceTypeGraphOverlayConfig(
                JSON.stringify({ GraphOverlay: { MaxCostPerRunUSD: 5.0 } }),
            ),
        ).toEqual([]);
    });

    it('rejects GraphOverlay.Enabled (true or false), legacy EnableGraphOverlay, and malformed JSON on Content Source Types', () => {
        const enabledTrue = ValidateContentSourceTypeGraphOverlayConfig(
            JSON.stringify({ GraphOverlay: { Enabled: true } }),
        );
        expect(enabledTrue).toHaveLength(1);
        expect(enabledTrue[0].Source).toBe('Configuration');
        expect(enabledTrue[0].Message).toContain('cannot be enabled on a Content Source Type');

        const enabledFalse = ValidateContentSourceTypeGraphOverlayConfig(
            JSON.stringify({ GraphOverlay: { Enabled: false } }),
        );
        expect(enabledFalse).toHaveLength(1);
        expect(enabledFalse[0].Message).toContain('cannot be enabled on a Content Source Type');

        const legacy = ValidateContentSourceTypeGraphOverlayConfig(
            JSON.stringify({ GraphOverlay: { EnableGraphOverlay: true } }),
        );
        expect(legacy).toHaveLength(1);
        expect(legacy[0].Message).toContain('EnableGraphOverlay');

        const topLegacy = ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify({ EnableGraphOverlay: true }));
        expect(topLegacy).toHaveLength(1);

        const badJson = ValidateContentSourceTypeGraphOverlayConfig('{bad-json');
        expect(badJson).toHaveLength(1);
        expect(badJson[0].Message).toContain('valid JSON object');
    });
});
