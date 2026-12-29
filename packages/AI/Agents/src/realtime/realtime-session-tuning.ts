/**
 * @fileoverview Pure normalization and Config-bag projection helpers for `realtime.session`
 * tuning settings ({@link RealtimeSessionTuningConfig}). Extracted from
 * `realtime-coagent-config.ts` to keep that module under its file-line-limit cap.
 */

import { NormalizeTurnDetectionSettings } from '@memberjunction/ai';
import type { JSONObjectLike, RealtimeSessionTuningConfig } from './realtime-coagent-config';

/**
 * Projects a normalized `realtime.session` tuning section onto the flat Config-bag keys
 * the realtime drivers consume (`effortLevel`, `parallelToolCalls`, `mcpTools`,
 * `inputTranscriptionModel`, `transcriptionLanguages`, `transcriptionKeyterms`, `voiceSpeed`,
 * `providerTools`, `turnDetection`). Returns `null` when absent or empty.
 */
export function ProjectSessionTuningSettings(
    tuning: RealtimeSessionTuningConfig | null | undefined,
): JSONObjectLike | null {
    if (!tuning) {
        return null;
    }
    const bag: JSONObjectLike = {};
    if (typeof tuning.effortLevel === 'string' || typeof tuning.effortLevel === 'number') {
        bag['effortLevel'] = tuning.effortLevel;
    }
    if (typeof tuning.parallelToolCalls === 'boolean') {
        bag['parallelToolCalls'] = tuning.parallelToolCalls;
    }
    if (Array.isArray(tuning.mcpTools) && tuning.mcpTools.length > 0) {
        bag['mcpTools'] = tuning.mcpTools;
    }
    if (typeof tuning.inputTranscriptionModel === 'string' && tuning.inputTranscriptionModel.trim().length > 0) {
        bag['inputTranscriptionModel'] = tuning.inputTranscriptionModel.trim();
    }
    const languages = readNonBlankStrings(tuning.transcriptionLanguages);
    if (languages) {
        bag['transcriptionLanguages'] = languages;
    }
    const keyterms = readNonBlankStrings(tuning.transcriptionKeyterms);
    if (keyterms) {
        bag['transcriptionKeyterms'] = keyterms;
    }
    if (typeof tuning.voiceSpeed === 'number' && Number.isFinite(tuning.voiceSpeed) && tuning.voiceSpeed > 0) {
        bag['voiceSpeed'] = tuning.voiceSpeed;
    }
    if (Array.isArray(tuning.providerTools) && tuning.providerTools.length > 0) {
        bag['providerTools'] = tuning.providerTools;
    }
    if (isPlainObject(tuning.turnDetection)) {
        bag['turnDetection'] = { ...tuning.turnDetection } as JSONObjectLike;
    }
    return Object.keys(bag).length > 0 ? bag : null;
}

/**
 * Normalizes the `realtime.session` tuning sub-object from a merged config layer, keeping ONLY the
 * recognized, correctly-typed knobs (the input is parsed JSON of unknown shape). Returns
 * `undefined` when nothing valid is present.
 */
export function NormalizeSessionTuning(raw: unknown): RealtimeSessionTuningConfig | undefined {
    if (!isPlainObject(raw)) {
        return undefined;
    }
    const tuning: RealtimeSessionTuningConfig = {};
    applyEffortAndTools(raw, tuning);
    applyTranscriptionAndVoice(raw, tuning);
    applyTurnAndDurationLimits(raw, tuning);
    return Object.keys(tuning).length > 0 ? tuning : undefined;
}

function applyEffortAndTools(raw: JSONObjectLike, tuning: RealtimeSessionTuningConfig): void {
    const effort = raw['effortLevel'];
    if (typeof effort === 'string' && effort.trim().length > 0) {
        tuning.effortLevel = effort.trim();
    }
    else if (typeof effort === 'number' && Number.isFinite(effort)) {
        tuning.effortLevel = effort;
    }

    if (typeof raw['parallelToolCalls'] === 'boolean') {
        tuning.parallelToolCalls = raw['parallelToolCalls'];
    }

    const mcpTools = raw['mcpTools'];
    if (Array.isArray(mcpTools) && mcpTools.length > 0 && mcpTools.every(isPlainObject)) {
        tuning.mcpTools = mcpTools as JSONObjectLike[];
    }

    const providerTools = raw['providerTools'];
    if (Array.isArray(providerTools) && providerTools.length > 0 && providerTools.every(isPlainObject)) {
        tuning.providerTools = providerTools as JSONObjectLike[];
    }
}

function applyTranscriptionAndVoice(raw: JSONObjectLike, tuning: RealtimeSessionTuningConfig): void {
    const itModel = raw['inputTranscriptionModel'];
    if (typeof itModel === 'string' && itModel.trim().length > 0) {
        tuning.inputTranscriptionModel = itModel.trim();
    }

    const languages = readNonBlankStrings(raw['transcriptionLanguages']);
    if (languages) {
        tuning.transcriptionLanguages = languages;
    }

    const keyterms = readNonBlankStrings(raw['transcriptionKeyterms']);
    if (keyterms) {
        tuning.transcriptionKeyterms = keyterms;
    }

    const voiceSpeed = raw['voiceSpeed'];
    if (typeof voiceSpeed === 'number' && Number.isFinite(voiceSpeed) && voiceSpeed > 0) {
        tuning.voiceSpeed = voiceSpeed;
    }
}

function applyTurnAndDurationLimits(raw: JSONObjectLike, tuning: RealtimeSessionTuningConfig): void {
    const turnDetection = NormalizeTurnDetectionSettings(raw['turnDetection']);
    if (turnDetection) {
        tuning.turnDetection = turnDetection;
    }

    const unverifiedMaxSeconds = readPositiveInteger(raw['unverifiedMaxSeconds']);
    if (unverifiedMaxSeconds !== undefined) {
        tuning.unverifiedMaxSeconds = unverifiedMaxSeconds;
    }
    const verifiedMaxSeconds = readPositiveInteger(raw['verifiedMaxSeconds']);
    if (verifiedMaxSeconds !== undefined) {
        tuning.verifiedMaxSeconds = verifiedMaxSeconds;
    }
}

function isPlainObject(value: unknown): value is JSONObjectLike {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The non-blank strings of an array, trimmed — or `undefined` when none remain (a lone string is not a list). */
function readNonBlankStrings(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const codes = value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
    return codes.length > 0 ? codes : undefined;
}

/** A finite, positive, whole number — or `undefined` for anything else (a limit of 0, -5 or 1.5 is a typo, not a limit). */
function readPositiveInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}
