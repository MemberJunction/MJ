/**
 * @fileoverview Type guards for the host-supplied extras that ride `ExecuteAgentParams.data` into a bridged
 * realtime session (`realtimeHostTools`, `realtimeHostFraming`, `realtimePriorTranscript`, `conversationId`).
 *
 * `data` is an open bag, so a value of the wrong shape is possible (a host bug, a stale caller). A malformed
 * value is ignored and logged rather than thrown on, so one bad optional extra cannot fail a call.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 */

import { LogError } from '@memberjunction/core';
import type { RealtimeToolDefinition } from '@memberjunction/ai';
import type { ConversationArtifactSummary } from './realtime-client-session-service';

/** Whether a value is a well-formed tool definition (a name, a description, and an object parameter schema). */
function isToolDefinition(value: unknown): value is RealtimeToolDefinition {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const candidate = value as Partial<Record<keyof RealtimeToolDefinition, unknown>>;
    return (
        typeof candidate.Name === 'string' &&
        candidate.Name.trim().length > 0 &&
        typeof candidate.Description === 'string' &&
        typeof candidate.ParametersSchema === 'object' &&
        candidate.ParametersSchema !== null &&
        !Array.isArray(candidate.ParametersSchema)
    );
}

/**
 * Reads `data.realtimeHostTools`. Absent yields `undefined`; a value that is not an array of well-formed tool
 * definitions is ignored (logged) as a whole, so the model never sees a half-valid tool set.
 */
export function ReadHostTools(value: unknown): RealtimeToolDefinition[] | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!Array.isArray(value) || !value.every(isToolDefinition)) {
        LogError('[BridgeRealtime] ignoring malformed realtimeHostTools (expected an array of { Name, Description, ParametersSchema }).');
        return undefined;
    }
    return value.length > 0 ? value : undefined;
}

/**
 * Reads a trimmed, non-empty string from the data bag. Absent or blank yields `undefined`; a non-string value is
 * ignored and logged under `name`.
 */
export function ReadTrimmedString(value: unknown, name: string): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== 'string') {
        LogError(`[BridgeRealtime] ignoring ${name}: expected a string, got ${typeof value}.`);
        return undefined;
    }
    return value.trim() || undefined;
}

/** Whether a value is a well-formed conversation artifact summary (non-empty ArtifactID and Name). */
function isConversationArtifactSummary(value: unknown): value is ConversationArtifactSummary {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const candidate = value as Partial<Record<keyof ConversationArtifactSummary, unknown>>;
    return (
        typeof candidate.ArtifactID === 'string' &&
        candidate.ArtifactID.trim().length > 0 &&
        typeof candidate.Name === 'string' &&
        candidate.Name.trim().length > 0 &&
        (candidate.Type === undefined || typeof candidate.Type === 'string') &&
        (candidate.LatestVersionID === undefined || typeof candidate.LatestVersionID === 'string') &&
        (candidate.LatestVersionNumber === undefined || typeof candidate.LatestVersionNumber === 'number')
    );
}

/**
 * Reads `data.conversationArtifacts`. Absent or empty yields `undefined`; malformed values are logged
 * and ignored so a bad optional extra never fails session start.
 */
export function ReadConversationArtifacts(value: unknown): ConversationArtifactSummary[] | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!Array.isArray(value) || !value.every(isConversationArtifactSummary)) {
        LogError('[BridgeRealtime] ignoring malformed conversationArtifacts (expected an array of { ArtifactID, Name }).');
        return undefined;
    }
    return value.length > 0 ? value : undefined;
}
