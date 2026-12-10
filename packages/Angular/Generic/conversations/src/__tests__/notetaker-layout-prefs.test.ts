import { describe, expect, it } from 'vitest';
import {
    ClampNotetakerLeftRailWidth,
    ClampNotetakerScratchpadWidthPct,
    DEFAULT_NOTETAKER_AUDIO_SOURCE_MODE,
    DEFAULT_NOTETAKER_DISCLOSURE_METHOD,
    DefaultNotetakerLayoutPrefs,
    NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY,
    NOTETAKER_DISCLOSURE_METHOD_PREF_KEY,
    NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY,
    NOTETAKER_LAYOUT_PREF_KEY,
    NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX,
    NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX,
    NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX,
    NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY,
    NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT,
    NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT,
    NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT,
    ParseNotetakerAudioSourceMode,
    ParseNotetakerDisclosureMethod,
    ParseNotetakerDisclosureNoticeText,
    ParseNotetakerLayoutPrefs,
    ParseNotetakerNoteTemplateId,
    SerializeNotetakerLayoutPrefs,
} from '../lib/notetaker/notetaker-layout-prefs';

describe('notetaker-layout-prefs', () => {
    it('uses the versioned mj.notetaker.studio.layout.v1 key', () => {
        expect(NOTETAKER_LAYOUT_PREF_KEY).toBe('mj.notetaker.studio.layout.v1');
    });

    it('clamps left rail width to [200, 420] and falls back to default for non-finite inputs', () => {
        expect(ClampNotetakerLeftRailWidth(120)).toBe(NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX);
        expect(ClampNotetakerLeftRailWidth(280.4)).toBe(280);
        expect(ClampNotetakerLeftRailWidth(600)).toBe(NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX);
        expect(ClampNotetakerLeftRailWidth(Number.NaN)).toBe(NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX);
        expect(ClampNotetakerLeftRailWidth(Number.POSITIVE_INFINITY)).toBe(NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX);
    });

    it('clamps scratchpad width percentage to [35, 75] and falls back to default for non-finite inputs', () => {
        expect(ClampNotetakerScratchpadWidthPct(10)).toBe(NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT);
        expect(ClampNotetakerScratchpadWidthPct(55.2)).toBe(55);
        expect(ClampNotetakerScratchpadWidthPct(92)).toBe(NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT);
        expect(ClampNotetakerScratchpadWidthPct(Number.NaN)).toBe(NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT);
    });

    it('round-trips valid layout preferences through Serialize and Parse with clamping', () => {
        const serialized = SerializeNotetakerLayoutPrefs({
            LeftRailCollapsed: true,
            LeftRailWidthPx: 360,
            ScratchpadWidthPct: 70,
        });
        expect(ParseNotetakerLayoutPrefs(serialized)).toEqual({
            LeftRailCollapsed: true,
            LeftRailWidthPx: 360,
            ScratchpadWidthPct: 70,
        });

        // Out-of-bounds raw payload is clamped safely
        const clamped = ParseNotetakerLayoutPrefs(
            JSON.stringify({ LeftRailCollapsed: false, LeftRailWidthPx: 999, ScratchpadWidthPct: 5 }),
        );
        expect(clamped).toEqual({
            LeftRailCollapsed: false,
            LeftRailWidthPx: NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX,
            ScratchpadWidthPct: NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT,
        });
    });

    it.each([
        ['undefined', undefined],
        ['null', null],
        ['empty string', ''],
        ['malformed JSON', '{bad-json'],
        ['array JSON', '[1,2,3]'],
        ['primitive JSON', '"collapsed"'],
        ['wrong property types', '{"LeftRailCollapsed":"yes","LeftRailWidthPx":"wide","ScratchpadWidthPct":null}'],
    ])('falls back safely to defaults for %s without throwing', (_label, raw) => {
        expect(ParseNotetakerLayoutPrefs(raw as string | null | undefined)).toEqual(DefaultNotetakerLayoutPrefs());
    });

    it('defaults Notetaker audio source mode to mic-only and parses persisted mic-and-tab via mj.notetaker.audioSourceMode.v1', () => {
        expect(NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY).toBe('mj.notetaker.audioSourceMode.v1');
        expect(DEFAULT_NOTETAKER_AUDIO_SOURCE_MODE).toBe('mic-only');
        expect(ParseNotetakerAudioSourceMode(undefined)).toBe('mic-only');
        expect(ParseNotetakerAudioSourceMode(null)).toBe('mic-only');
        expect(ParseNotetakerAudioSourceMode('')).toBe('mic-only');
        expect(ParseNotetakerAudioSourceMode('invalid-mode')).toBe('mic-only');
        expect(ParseNotetakerAudioSourceMode('mic-only')).toBe('mic-only');
        expect(ParseNotetakerAudioSourceMode('mic-and-tab')).toBe('mic-and-tab');
    });

    it('parses Note Template ID, Disclosure Method, and Disclosure Notice Text capture defaults safely', () => {
        expect(NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY).toBe('mj.notetaker.noteTemplateId.v1');
        expect(NOTETAKER_DISCLOSURE_METHOD_PREF_KEY).toBe('mj.notetaker.disclosureMethod.v1');
        expect(NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY).toBe('mj.notetaker.disclosureNoticeText.v1');
        expect(DEFAULT_NOTETAKER_DISCLOSURE_METHOD).toBe('Spoken Notice Confirmed By Owner');

        const validUuid = '11111111-1111-4111-8111-111111111111';
        expect(ParseNotetakerNoteTemplateId(validUuid)).toBe(validUuid);
        expect(ParseNotetakerNoteTemplateId(`  ${validUuid}  `)).toBe(validUuid);
        expect(ParseNotetakerNoteTemplateId('not-a-uuid')).toBeNull();
        expect(ParseNotetakerNoteTemplateId('')).toBeNull();
        expect(ParseNotetakerNoteTemplateId(undefined)).toBeNull();

        expect(ParseNotetakerDisclosureMethod('Posted To Meeting')).toBe('Posted To Meeting');
        expect(ParseNotetakerDisclosureMethod('  Calendar Invite Notice  ')).toBe('Calendar Invite Notice');
        expect(ParseNotetakerDisclosureMethod('Unknown Method')).toBeNull();
        expect(ParseNotetakerDisclosureMethod(null)).toBeNull();

        expect(ParseNotetakerDisclosureNoticeText('Custom disclosure text.')).toBe('Custom disclosure text.');
        expect(ParseNotetakerDisclosureNoticeText('   ')).toBeNull();
        expect(ParseNotetakerDisclosureNoticeText('')).toBeNull();
        expect(ParseNotetakerDisclosureNoticeText(undefined)).toBeNull();
    });
});
