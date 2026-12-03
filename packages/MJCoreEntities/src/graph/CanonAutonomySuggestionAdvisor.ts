/**
 * @fileoverview Read-only D41 Autonomy Suggestion Advisor (Findings 610 & 644).
 *
 * Reads operational sample-size and human-AI agreement thresholds from `MJ: Application Settings`
 * (`canon.autonomySuggestion.minDecisionCount`, `canon.autonomySuggestion.minAgreementRate`)
 * and emits strictly read-only suggestions to escalate a decision class (`Review` -> `Auto With Audit`
 * -> `Auto`). Never mutates `MJ: Graph Decision Classes` (only a direct human steward may change modes).
 *
 * @module @memberjunction/core-entities
 */

import { LogError, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString } from '@memberjunction/global';
import type { MJApplicationEntity, MJApplicationSettingEntity, MJGraphDecisionClassEntity } from '../generated/entity_subclasses';

const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const APPLICATIONS_ENTITY = 'MJ: Applications';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const EXTERNAL_AUDIENCE_DECISION_CLASS_LOWER = 'graph:externalaudience';
const INTERNALLY_BLOCKED_DECISION_CLASS_SUBSTRINGS = [
    ':policy',
    ':process',
    'resolve graph contradiction',
    'ratify provisional item',
] as const;

/**
 * Returns true when `decisionClass` is ALWAYS ineligible for automatic approval suggestions
 * (D32 hard floor or `Graph:ExternalAudience` opt-in gate; Finding 664), regardless of caller's
 * `D32Blocked` hint.
 */
export function IsDecisionClassBlockedFromAutonomySuggestion(decisionClass: string | null | undefined): boolean {
    const norm = decisionClass?.trim().toLowerCase() ?? '';
    if (!norm || norm === EXTERNAL_AUDIENCE_DECISION_CLASS_LOWER) {
        return true;
    }
    return INTERNALLY_BLOCKED_DECISION_CLASS_SUBSTRINGS.some((token) => norm.includes(token));
}

/** Entity-derived decision class autonomy mode union (`'Auto' | 'Auto With Audit' | 'Review'`). */
export type AutonomyAdvisorDecisionClassMode = MJGraphDecisionClassEntity['Mode'];

/** Host setting keys for D41 autonomy-suggestion thresholds (Findings 610 & 644). */
export const AUTONOMY_SUGGESTION_SETTING_KEYS = {
    MinDecisionCount: 'canon.autonomySuggestion.minDecisionCount',
    MinAgreementRate: 'canon.autonomySuggestion.minAgreementRate',
} as const;

/** Default operational minimum historical decision count before suggesting a D41 autonomy upgrade (Finding 610). */
export const MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION = 50; // Configurable via canon.autonomySuggestion.minDecisionCount
/** Default operational strictly-greater-than human-AI agreement rate before suggesting a D41 autonomy upgrade (Finding 610). */
export const MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION = 0.95; // Configurable via canon.autonomySuggestion.minAgreementRate

/** Configurable thresholds for {@link ComputeDecisionClassAutonomySuggestion} (Finding 610). */
export interface AutonomySuggestionThresholds {
    readonly MinDecisionCount?: number;
    readonly MinAgreementRate?: number;
}

/** Historical agreement statistics for one `(GraphID, DecisionClass)` pair (D41 / D50). */
export interface DecisionClassAgreementRecord {
    readonly GraphID: string;
    readonly DecisionClass: string;
    readonly CurrentMode: AutonomyAdvisorDecisionClassMode;
    readonly DecisionCount: number;
    readonly AgreementCount?: number | null;
    readonly AgreementRate?: number | null;
    readonly D32Blocked?: boolean | null;
}

/** Read-only autonomy suggestion returned by {@link ComputeDecisionClassAutonomySuggestion}. */
export interface DecisionClassAutonomySuggestion {
    readonly GraphID: string;
    readonly DecisionClass: string;
    readonly CurrentMode: AutonomyAdvisorDecisionClassMode;
    readonly SuggestedMode: AutonomyAdvisorDecisionClassMode | null;
    readonly DecisionCount: number;
    readonly AgreementRate: number;
    readonly ShouldSuggest: boolean;
    readonly Reason: string;
}

/**
 * Strictly READ-ONLY D41 autonomy escalation advisor (Findings 610 & 644). Never writes to the DB.
 * Suggests switching a decision class's mode ONLY when `DecisionCount >= minDecisionCount`
 * (default 50) AND `AgreementRate > minAgreementRate` (default 0.95) and the class is not
 * D32-blocked or already `'Auto'`.
 */
export function ComputeDecisionClassAutonomySuggestion(
    records: readonly DecisionClassAgreementRecord[],
    thresholds?: AutonomySuggestionThresholds,
): DecisionClassAutonomySuggestion[] {
    const minCount =
        typeof thresholds?.MinDecisionCount === 'number' &&
        Number.isFinite(thresholds.MinDecisionCount) &&
        thresholds.MinDecisionCount > 0
            ? Math.floor(thresholds.MinDecisionCount)
            : MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION;
    const minRate =
        typeof thresholds?.MinAgreementRate === 'number' &&
        Number.isFinite(thresholds.MinAgreementRate) &&
        thresholds.MinAgreementRate > 0 &&
        thresholds.MinAgreementRate < 1
            ? thresholds.MinAgreementRate
            : MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION;

    return records.map((rec) => {
        const decisionCount = Number.isFinite(rec.DecisionCount) ? Math.max(0, Math.floor(rec.DecisionCount)) : 0;
        let agreementRate = 0;
        if (rec.AgreementRate != null && Number.isFinite(rec.AgreementRate)) {
            agreementRate = Math.max(0, Math.min(1, rec.AgreementRate));
        } else if (rec.AgreementCount != null && Number.isFinite(rec.AgreementCount) && decisionCount > 0) {
            agreementRate = Math.max(0, Math.min(1, rec.AgreementCount / decisionCount));
        }

        if (rec.D32Blocked === true || IsDecisionClassBlockedFromAutonomySuggestion(rec.DecisionClass)) {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: 'Decision class is subject to D32 hard floor or external-audience steward gate and cannot be suggested for automatic approval.',
            };
        }
        if (rec.CurrentMode === 'Auto') {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: 'Decision class is already in Auto mode.',
            };
        }
        if (decisionCount === 0) {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: 0,
                AgreementRate: 0,
                ShouldSuggest: false,
                Reason: `Not enough data: 0 human blind-sample decisions observed yet (need DecisionCount >= ${minCount} and AgreementRate > ${minRate}).`,
            };
        }
        if (decisionCount < minCount || agreementRate <= minRate) {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: `Threshold not met (need DecisionCount >= ${minCount} and AgreementRate > ${minRate}; observed ${decisionCount} decisions at ${agreementRate.toFixed(4)}).`,
            };
        }

        const suggestedMode: AutonomyAdvisorDecisionClassMode = rec.CurrentMode === 'Review' ? 'Auto With Audit' : 'Auto';
        return {
            GraphID: rec.GraphID,
            DecisionClass: rec.DecisionClass,
            CurrentMode: rec.CurrentMode,
            SuggestedMode: suggestedMode,
            DecisionCount: decisionCount,
            AgreementRate: agreementRate,
            ShouldSuggest: true,
            Reason: `Observed ${decisionCount} decisions with ${(agreementRate * 100).toFixed(2)}% agreement (> ${(minRate * 100).toFixed(1)}%); suggest switching from '${rec.CurrentMode}' to '${suggestedMode}' (requires direct human Approve action).`,
        };
    });
}

async function resolveKnowledgeHubApplicationId(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (!provider.EntityByName?.(APPLICATIONS_ENTITY)) {
        return null;
    }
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
        contextUser,
    );
    if (!appRes.Success) {
        LogError(
            `CanonAutonomySuggestionAdvisor: failed resolving ApplicationID for '${KNOWLEDGE_HUB_APP_NAME}': ${appRes.ErrorMessage ?? 'unknown error'}`,
        );
        return null;
    }
    return appRes.Results?.[0]?.ID?.trim() || null;
}

/**
 * Reads D41 autonomy-suggestion thresholds (`AUTONOMY_SUGGESTION_SETTING_KEYS`) scoped to the
 * `Knowledge Hub` application in `MJ: Application Settings`, logging any read error or out-of-range
 * value and falling back to operational defaults (`50` decisions, `0.95` agreement rate)
 * (Findings 610, 644 & 664).
 */
export async function ReadAutonomySuggestionThresholds(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Required<AutonomySuggestionThresholds>> {
    const defaults: Required<AutonomySuggestionThresholds> = {
        MinDecisionCount: MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION,
        MinAgreementRate: MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION,
    };
    if (!provider || !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY)) {
        return defaults;
    }
    try {
        // Finding 981: read Knowledge Hub operational settings under server system-user authority so two
        // viewers with different permissions never observe divergent thresholds.
        const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider).catch(() => null);
        const readUser = sysUser ?? contextUser;
        const appId = await resolveKnowledgeHubApplicationId(readUser, provider);
        if (!appId) {
            // Findings 687 & 704: never silently fall back to an unscoped settings query when
            // MJ: Applications metadata or the Knowledge Hub application row is missing.
            LogError(
                `CanonAutonomySuggestionAdvisor.ReadAutonomySuggestionThresholds: '${KNOWLEDGE_HUB_APP_NAME}' application could not be resolved; using defaults.`,
            );
            return defaults;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const countKey = EscapeSQLString(AUTONOMY_SUGGESTION_SETTING_KEYS.MinDecisionCount);
        const rateKey = EscapeSQLString(AUTONOMY_SUGGESTION_SETTING_KEYS.MinAgreementRate);
        const appClause = ` AND [ApplicationID] = '${EscapeSQLString(appId)}'`;
        const res = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[Name] IN ('${countKey}', '${rateKey}')${appClause}`,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!res.Success || !res.Results) {
            LogError(
                `CanonAutonomySuggestionAdvisor.ReadAutonomySuggestionThresholds: failed reading '${APPLICATION_SETTINGS_ENTITY}'; using defaults: ${res.ErrorMessage ?? 'unknown error'}`,
            );
            return defaults;
        }
        let minCount = defaults.MinDecisionCount;
        let minRate = defaults.MinAgreementRate;
        for (const row of res.Results) {
            const parsed = Number(row.Value);
            if (row.Name === AUTONOMY_SUGGESTION_SETTING_KEYS.MinDecisionCount) {
                if (Number.isFinite(parsed) && parsed > 0) {
                    minCount = Math.floor(parsed);
                } else {
                    LogError(
                        `CanonAutonomySuggestionAdvisor: ignoring out-of-range '${row.Name}' value '${String(row.Value)}' (must be > 0); using default ${defaults.MinDecisionCount}.`,
                    );
                }
            } else if (row.Name === AUTONOMY_SUGGESTION_SETTING_KEYS.MinAgreementRate) {
                if (Number.isFinite(parsed) && parsed > 0 && parsed < 1) {
                    minRate = parsed;
                } else {
                    LogError(
                        `CanonAutonomySuggestionAdvisor: ignoring out-of-range '${row.Name}' value '${String(row.Value)}' (must be in (0, 1)); using default ${defaults.MinAgreementRate}.`,
                    );
                }
            }
        }
        return { MinDecisionCount: minCount, MinAgreementRate: minRate };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonAutonomySuggestionAdvisor.ReadAutonomySuggestionThresholds failed; using defaults: ${msg}`);
        return defaults;
    }
}

/**
 * Convenience wrapper combining {@link ReadAutonomySuggestionThresholds} with
 * {@link ComputeDecisionClassAutonomySuggestion} so callers read configured host settings
 * automatically (Findings 610 & 644). Strictly READ-ONLY.
 */
export async function ComputeDecisionClassAutonomySuggestionsFromSettings(
    records: readonly DecisionClassAgreementRecord[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<DecisionClassAutonomySuggestion[]> {
    const thresholds = await ReadAutonomySuggestionThresholds(contextUser, provider);
    return ComputeDecisionClassAutonomySuggestion(records, thresholds);
}
