import type { MJAIConfigurationParamEntity } from '@memberjunction/core-entities';

/** AI Configuration parameter specifying the ranked list of preferred vendor names or UUIDs. */
export const AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER = 'VendorPreferenceOrder';

/** AI Configuration parameter controlling whether unlisted vendors are kept ('Prefer') or excluded ('Strict'). */
export const AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE = 'VendorPreferenceMode';

/** AI Configuration parameter allowing ranked vendor preference to expand prompts with a pinned AIPromptModel.VendorID. */
export const AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS = 'OverridePinnedVendors';

/**
 * Controls how vendors not listed in {@link ResolvedVendorPreferenceConfig.VendorPreferenceOrder} are treated.
 * - `'Prefer'`: ranks listed vendors first, then falls back to remaining active inference vendors by `AIModelVendor.Priority` DESC.
 * - `'Strict'`: restricts candidates to listed vendors only (plus any explicit runtime `preferredVendorId`).
 */
export type VendorPreferenceMode = 'Prefer' | 'Strict';

/**
 * Resolved vendor preference settings for an AI Configuration (after walking its inheritance chain).
 */
export interface ResolvedVendorPreferenceConfig {
    /** Ordered list of preferred vendor identifiers (vendor names or UUIDs), highest priority first. */
    VendorPreferenceOrder: string[];
    /** 'Prefer' ranks listed vendors first then falls back to AIModelVendor.Priority; 'Strict' restricts to listed vendors only. */
    VendorPreferenceMode: VendorPreferenceMode;
    /** When true, prompts with an explicit AIPromptModel.VendorID still expand across all active vendors ranked by VendorPreferenceOrder. */
    OverridePinnedVendors: boolean;
}

interface ParsedOrderResult {
    Valid: boolean;
    Entries: string[];
}

function parseVendorPreferenceOrderInternal(raw: string | null | undefined): ParsedOrderResult {
    if (!raw) {
        return { Valid: true, Entries: [] };
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return { Valid: true, Entries: [] };
    }

    if (trimmed.startsWith('[')) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (!Array.isArray(parsed)) {
                console.warn(
                    `[VendorPreferenceResolver] Ignoring invalid ${AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER} JSON value (expected array): ${trimmed}`
                );
                return { Valid: false, Entries: [] };
            }
            const entries = parsed
                .filter((entry): entry is string => typeof entry === 'string')
                .map(entry => entry.trim())
                .filter(entry => entry.length > 0);
            return { Valid: true, Entries: entries };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(
                `[VendorPreferenceResolver] Failed to parse ${AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER} as JSON (${msg}); ignoring invalid value.`
            );
            return { Valid: false, Entries: [] };
        }
    }

    const entries = trimmed
        .split(',')
        .map(entry => entry.trim())
        .filter(entry => entry.length > 0);
    return { Valid: true, Entries: entries };
}

/**
 * Parses a raw `VendorPreferenceOrder` configuration parameter value into a trimmed list of
 * non-empty vendor identifiers (names or UUIDs).
 *
 * Accepts either a JSON string array (e.g., `["Antigravity CLI","Google"]`) or a comma-separated
 * string (e.g., `"Antigravity CLI, Google"`).
 */
export function ParseVendorPreferenceOrder(raw: string | null | undefined): string[] {
    return parseVendorPreferenceOrderInternal(raw).Entries;
}

/**
 * Parses a raw `VendorPreferenceMode` configuration parameter value.
 * Recognizes `'Strict'` and `'Prefer'` (case-insensitive); emits a warning and defaults to `'Prefer'` for unrecognized non-empty values.
 */
export function ParseVendorPreferenceMode(raw: string | null | undefined): VendorPreferenceMode {
    if (!raw) {
        return 'Prefer';
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized.length === 0 || normalized === 'prefer') {
        return 'Prefer';
    }
    if (normalized === 'strict') {
        return 'Strict';
    }
    console.warn(
        `[VendorPreferenceResolver] Unrecognized ${AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE} value "${raw.trim()}"; defaulting to "Prefer".`
    );
    return 'Prefer';
}

/**
 * Parses a boolean AI Configuration parameter value (`'true'`, `'1'`, `'yes'`, `'on'`, case-insensitive).
 */
export function ParseBooleanConfigParam(raw: string | null | undefined): boolean {
    if (!raw) {
        return false;
    }
    const normalized = raw.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
}

/**
 * Finds the nearest configuration in `chain` (ordered child -> parent -> grandparent) that defines
 * a non-empty value for `paramName`.
 */
function findNearestParamValue(
    chain: ReadonlyArray<{ ID: string }>,
    paramName: string,
    getParam: (configurationId: string, name: string) => MJAIConfigurationParamEntity | null
): string | null {
    for (const config of chain) {
        const param = getParam(config.ID, paramName);
        if (param && param.Value != null && param.Value.trim().length > 0) {
            return param.Value;
        }
    }
    return null;
}

/**
 * Finds the nearest valid `VendorPreferenceOrder` in `chain`, skipping malformed JSON overrides
 * while still honoring an explicit empty array (`[]`) as an opt-out.
 */
function findNearestValidOrder(
    chain: ReadonlyArray<{ ID: string }>,
    getParam: (configurationId: string, name: string) => MJAIConfigurationParamEntity | null
): string[] {
    for (const config of chain) {
        const param = getParam(config.ID, AI_CONFIG_PARAM_VENDOR_PREFERENCE_ORDER);
        if (param && param.Value != null && param.Value.trim().length > 0) {
            const parsed = parseVendorPreferenceOrderInternal(param.Value);
            if (parsed.Valid) {
                return parsed.Entries;
            }
        }
    }
    return [];
}

/**
 * Resolves the effective vendor preference configuration by walking a configuration inheritance chain
 * (`child -> parent -> grandparent`). Each of the three parameters (`VendorPreferenceOrder`,
 * `VendorPreferenceMode`, `OverridePinnedVendors`) is resolved independently from the nearest
 * configuration in the chain that defines it.
 *
 * Returns `null` when no configuration in the chain defines a non-empty `VendorPreferenceOrder`
 * (preserving 100% backward-compatible default behavior).
 */
export function ResolveVendorPreferenceFromChain(
    chain: ReadonlyArray<{ ID: string }>,
    getParam: (configurationId: string, name: string) => MJAIConfigurationParamEntity | null
): ResolvedVendorPreferenceConfig | null {
    if (chain.length === 0) {
        return null;
    }

    const vendorPreferenceOrder = findNearestValidOrder(chain, getParam);
    if (vendorPreferenceOrder.length === 0) {
        return null;
    }

    const rawMode = findNearestParamValue(chain, AI_CONFIG_PARAM_VENDOR_PREFERENCE_MODE, getParam);
    const rawOverride = findNearestParamValue(chain, AI_CONFIG_PARAM_OVERRIDE_PINNED_VENDORS, getParam);

    return {
        VendorPreferenceOrder: vendorPreferenceOrder,
        VendorPreferenceMode: ParseVendorPreferenceMode(rawMode),
        OverridePinnedVendors: ParseBooleanConfigParam(rawOverride),
    };
}
