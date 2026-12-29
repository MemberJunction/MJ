/**
 * Framework-free layout preference helpers for `<mj-notetaker-studio>`.
 *
 * Persisted per-user via `UserInfoEngine.Instance` under {@link NOTETAKER_LAYOUT_PREF_KEY}
 * (never `localStorage` / `sessionStorage`). Kept free of Angular imports so clamping,
 * parsing, and serialization are unit-testable in isolation.
 */

import { IsValidUUID } from '@memberjunction/global';
import {
    NOTETAKER_DISCLOSURE_METHODS,
    type NotetakerAudioSourceMode,
    type NotetakerDisclosureMethod,
} from './notetaker-types';

/** `MJ: User Settings` key storing Notetaker Studio's pane collapse and splitter widths. */
export const NOTETAKER_LAYOUT_PREF_KEY = 'mj.notetaker.studio.layout.v1';

/** `MJ: User Settings` key storing the user's preferred Notetaker audio source mode (`'mic-only'` default). */
export const NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY = 'mj.notetaker.audioSourceMode.v1';

/** `MJ: User Settings` key storing the user's preferred Notetaker note template UUID. */
export const NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY = 'mj.notetaker.noteTemplateId.v1';

/** `MJ: User Settings` key storing the user's preferred Notetaker participant disclosure method. */
export const NOTETAKER_DISCLOSURE_METHOD_PREF_KEY = 'mj.notetaker.disclosureMethod.v1';

/** `MJ: User Settings` key storing the user's custom Notetaker disclosure notice text override. */
export const NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY = 'mj.notetaker.disclosureNoticeText.v1';

/** `MJ: User Settings` key storing whether mic-only sessions prefer live transcript over end-of-call re-transcription. */
export const NOTETAKER_PREFER_LIVE_TRANSCRIPT_PREF_KEY = 'mj.notetaker.preferLiveTranscript.v1';

/** Default Notetaker audio source mode: microphone-only so starting a recording never pops a screen-share picker unexpectedly. */
export const DEFAULT_NOTETAKER_AUDIO_SOURCE_MODE: NotetakerAudioSourceMode = 'mic-only';

/** Default Notetaker disclosure method used when no user preference has been saved. */
export const DEFAULT_NOTETAKER_DISCLOSURE_METHOD: NotetakerDisclosureMethod = 'Spoken Notice Confirmed By Owner';

/** Minimum left-rail width (px) so session titles and status pills remain legible. */
export const NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX = 200;

/** Maximum left-rail width (px) so the primary workspace retains comfortable room. */
export const NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX = 420;

/** Default left-rail width (px) matching the standard Notetaker Studio layout. */
export const NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX = 296;

/** Keyboard arrow step (px) for the left-rail vertical splitter handle. */
export const NOTETAKER_LEFT_RAIL_KEYBOARD_STEP_PX = 16;

/** Minimum scratchpad share (%) so the live/detail Markdown editor remains usable. */
export const NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT = 35;

/** Maximum scratchpad share (%) so the Pinned Timestamps column stays readable. */
export const NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT = 75;

/** Default scratchpad share (%) approximating the original 1.5 : 0.9 split. */
export const NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT = 62;

/** Keyboard arrow step (percentage points) for the scratchpad vertical splitter handle. */
export const NOTETAKER_SCRATCHPAD_KEYBOARD_STEP_PCT = 2;

/** Persisted per-user layout preferences for Notetaker Studio. */
export interface NotetakerStudioLayoutPrefs {
    /** Whether the Recent Sessions left rail is collapsed. */
    LeftRailCollapsed: boolean;
    /** Width (px) of the Recent Sessions left rail when expanded. */
    LeftRailWidthPx: number;
    /** Percentage width [35..75] allocated to the Scratchpad pane beside Pinned Timestamps. */
    ScratchpadWidthPct: number;
}

/** Returns a fresh default layout preferences snapshot. */
export function DefaultNotetakerLayoutPrefs(): NotetakerStudioLayoutPrefs {
    return {
        LeftRailCollapsed: false,
        LeftRailWidthPx: NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX,
        ScratchpadWidthPct: NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT,
    };
}

/** Clamps a candidate left-rail width (px) to `[200, 420]`; falls back to default for non-finite values. */
export function ClampNotetakerLeftRailWidth(widthPx: number): number {
    if (!Number.isFinite(widthPx)) {
        return NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX;
    }
    return Math.round(
        Math.min(
            Math.max(widthPx, NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX),
            NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX,
        ),
    );
}

/** Clamps a candidate scratchpad percentage to `[35, 75]`; falls back to default for non-finite values. */
export function ClampNotetakerScratchpadWidthPct(widthPct: number): number {
    if (!Number.isFinite(widthPct)) {
        return NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT;
    }
    return Math.round(
        Math.min(
            Math.max(widthPct, NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT),
            NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT,
        ),
    );
}

/**
 * Parses a raw `UserInfoEngine` setting string into validated, clamped layout preferences.
 * Never throws; missing, blank, or corrupt payloads fall back cleanly to defaults.
 */
export function ParseNotetakerLayoutPrefs(raw: string | null | undefined): NotetakerStudioLayoutPrefs {
    const defaults = DefaultNotetakerLayoutPrefs();
    if (!raw || typeof raw !== 'string') {
        return defaults;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return defaults;
        }
        const record = parsed as Record<string, unknown>;
        const collapsed =
            typeof record['LeftRailCollapsed'] === 'boolean'
                ? record['LeftRailCollapsed']
                : defaults.LeftRailCollapsed;
        const railWidth =
            typeof record['LeftRailWidthPx'] === 'number'
                ? ClampNotetakerLeftRailWidth(record['LeftRailWidthPx'])
                : defaults.LeftRailWidthPx;
        const scratchpadPct =
            typeof record['ScratchpadWidthPct'] === 'number'
                ? ClampNotetakerScratchpadWidthPct(record['ScratchpadWidthPct'])
                : defaults.ScratchpadWidthPct;

        return {
            LeftRailCollapsed: collapsed,
            LeftRailWidthPx: railWidth,
            ScratchpadWidthPct: scratchpadPct,
        };
    } catch {
        return defaults;
    }
}

/** Serializes clamped layout preferences for `UserInfoEngine.Instance.SetSettingDebounced`. */
export function SerializeNotetakerLayoutPrefs(prefs: NotetakerStudioLayoutPrefs): string {
    const normalized: NotetakerStudioLayoutPrefs = {
        LeftRailCollapsed: Boolean(prefs.LeftRailCollapsed),
        LeftRailWidthPx: ClampNotetakerLeftRailWidth(prefs.LeftRailWidthPx),
        ScratchpadWidthPct: ClampNotetakerScratchpadWidthPct(prefs.ScratchpadWidthPct),
    };
    return JSON.stringify(normalized);
}

/**
 * Parses a raw `UserInfoEngine` audio source preference into a valid {@link NotetakerAudioSourceMode}.
 * Defaults cleanly to `'mic-only'` whenever unset or unrecognized.
 */
export function ParseNotetakerAudioSourceMode(raw: string | null | undefined): NotetakerAudioSourceMode {
    const trimmed = raw?.trim();
    return trimmed === 'mic-and-tab' ? 'mic-and-tab' : DEFAULT_NOTETAKER_AUDIO_SOURCE_MODE;
}

/**
 * Parses a raw `UserInfoEngine` note template preference into a valid UUID or `null`.
 * Callers must still verify the returned UUID exists in the loaded templates catalog.
 */
export function ParseNotetakerNoteTemplateId(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return IsValidUUID(trimmed) ? trimmed : null;
}

/**
 * Parses a raw `UserInfoEngine` disclosure method preference into a supported {@link NotetakerDisclosureMethod},
 * returning `null` when unset or unrecognized so the caller can keep the default method.
 */
export function ParseNotetakerDisclosureMethod(
    raw: string | null | undefined,
): NotetakerDisclosureMethod | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    return (NOTETAKER_DISCLOSURE_METHODS as readonly string[]).includes(trimmed)
        ? (trimmed as NotetakerDisclosureMethod)
        : null;
}

/**
 * Parses a raw `UserInfoEngine` custom disclosure notice override, returning `null` when unset or blank
 * so the method's default disclosure notice text remains active.
 */
export function ParseNotetakerDisclosureNoticeText(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    return raw.trim().length > 0 ? raw : null;
}

/**
 * Parses a raw `UserInfoEngine` preference for skipping end-of-call re-transcription on mic-only calls
 * when Live Call Agent live transcript turns were captured (defaults to `false`).
 */
export function ParseNotetakerPreferLiveTranscript(raw: string | null | undefined): boolean {
    return (raw ?? '').trim().toLowerCase() === 'true';
}
