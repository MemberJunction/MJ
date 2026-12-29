/**
 * @fileoverview Shared Knowledge Hub `MJ: Application Settings` reader under server system-user
 * authority and SARGable case-insensitive UUID `IN (...)` expansion helper
 * (Wave 5 Findings 981 & 987, Review 19 Finding 1056).
 *
 * Leaf module within `@memberjunction/core-entities` so both `CanonAutonomySuggestionAdvisor`
 * and `CanonAgreementStats` (plus `@memberjunction/clustering-engine` and `@memberjunction/ai-agents`)
 * share ONE system-authority settings implementation with zero circular imports.
 *
 * @module @memberjunction/core-entities
 */

import {
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID } from '@memberjunction/global';
import type { MJApplicationEntity, MJApplicationSettingEntity } from '../generated/entity_subclasses';

const APPLICATIONS_ENTITY = 'MJ: Applications';
const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';

/**
 * Expands valid UUIDs into both lowercase and uppercase canonical forms so SQL `IN (...)`
 * predicates against `VARCHAR`/`NVARCHAR` polymorphic record-ID columns (`PrimaryScopeRecordID`,
 * `TargetRecordID`, `SourceRecordID`) stay SARGable (index-friendly) while matching case-insensitively
 * on PostgreSQL (Finding 987).
 */
export function BuildCaseInsensitiveUUIDInValues(ids: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids) {
        const trimmed = raw?.trim() ?? '';
        if (trimmed.length === 0) continue;
        if (IsValidUUID(trimmed)) {
            const lower = trimmed.toLowerCase();
            const upper = trimmed.toUpperCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                out.push(lower);
            }
            if (!seen.has(upper)) {
                seen.add(upper);
                out.push(upper);
            }
        } else if (!seen.has(trimmed)) {
            seen.add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}

/**
 * Reads `Knowledge Hub` `MJ: Application Settings` entries using server system-user authority
 * (`WellKnownUserSource.Instance.GetSystemUser`) so two callers with different read permissions
 * never observe divergent operational settings (Findings 981 & 1056). Logs every missing metadata,
 * unresolved system user, missing application row, or query error rather than falling back silently.
 */
export async function ReadKnowledgeHubSettingsWithSystemAuthority(
    settingNames: readonly string[],
    fallbackUser: UserInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
    callerLabel: string,
): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (settingNames.length === 0) return out;
    if (!provider || !provider.EntityByName?.(APPLICATIONS_ENTITY) || !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY)) {
        LogError(
            `${callerLabel}: '${APPLICATIONS_ENTITY}' or '${APPLICATION_SETTINGS_ENTITY}' metadata unavailable; using operational defaults.`,
        );
        return out;
    }

    let readUser: UserInfo | null = null;
    try {
        readUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    } catch (err: unknown) {
        LogError(
            `${callerLabel}: failed resolving MJ system user for settings read: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    if (!readUser) {
        if (!fallbackUser) {
            LogError(`${callerLabel}: neither system user nor fallback user available for settings read; using operational defaults.`);
            return out;
        }
        LogError(`${callerLabel}: MJ system user unavailable for Knowledge Hub settings read; falling back to caller user context.`);
        readUser = fallbackUser;
    }

    try {
        const rv = RunView.FromMetadataProvider(provider);
        const appRes = await rv.RunView<Pick<MJApplicationEntity, 'ID'>>(
            {
                EntityName: APPLICATIONS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[Name] = '${EscapeSQLString(KNOWLEDGE_HUB_APP_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!appRes.Success) {
            LogError(
                `${callerLabel}: failed resolving '${KNOWLEDGE_HUB_APP_NAME}' application for settings read; using defaults: ${appRes.ErrorMessage ?? 'unknown error'}`,
            );
            return out;
        }
        const appId = appRes.Results?.[0]?.ID?.trim() || null;
        if (!appId) {
            LogError(`${callerLabel}: '${KNOWLEDGE_HUB_APP_NAME}' application row not found; using operational defaults.`);
            return out;
        }

        const nameIn = settingNames.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
        const settingRes = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[ApplicationID] = '${EscapeSQLString(appId)}' AND [Name] IN (${nameIn})`,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!settingRes.Success) {
            LogError(
                `${callerLabel}: failed reading Knowledge Hub settings (${settingNames.join(', ')}); using defaults: ${settingRes.ErrorMessage ?? 'unknown error'}`,
            );
            return out;
        }
        for (const row of settingRes.Results ?? []) {
            if (row.Name && row.Value != null) {
                out.set(row.Name, String(row.Value));
            }
        }
    } catch (err: unknown) {
        LogError(
            `${callerLabel}: unexpected error reading Knowledge Hub settings; using defaults: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return out;
}
