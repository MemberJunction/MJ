/**
 * @fileoverview Pluggable security probe discovery and orchestration engine backed by
 * `MJGlobal.Instance.ClassFactory`. Shared by `SecurityRedTeamTestDriver` and
 * `scripts/security/live-security-verification.mjs` with zero duplication.
 * @module @memberjunction/testing-engine
 */

import { MJGlobal } from '@memberjunction/global';
import { BaseSecurityProbe } from './BaseSecurityProbe';
import { GenerateSecurityScorecard } from './ScorecardGenerator';
import { ValidateTargetUrlAsync } from './SecurityHttpHelpers';
import type {
    RunSecurityProbesOptions,
    SecurityProbeResult,
    SecurityScorecard,
} from './types';

/**
 * Discovers and instantiates all registered {@link BaseSecurityProbe} subclasses from
 * `MJGlobal.Instance.ClassFactory` (both built-in MJ Core probes and any downstream
 * OpenApp probes registered via `@RegisterClass(BaseSecurityProbe, '<key>')`).
 *
 * Results are deduplicated by `ProbeId` (last registration wins if overridden) and
 * sorted deterministically by `Order` ascending, then `ProbeId` ascending.
 */
export function DiscoverRegisteredSecurityProbes(): BaseSecurityProbe[] {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseSecurityProbe);
    const byProbeId = new Map<string, BaseSecurityProbe>();

    for (const reg of registrations) {
        if (!reg.Key) {
            continue;
        }
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseSecurityProbe>(
            BaseSecurityProbe,
            reg.Key
        );
        if (instance instanceof BaseSecurityProbe && instance.ProbeId) {
            byProbeId.set(instance.ProbeId, instance);
        }
    }

    return [...byProbeId.values()].sort((a, b) => {
        if (a.Order !== b.Order) {
            return a.Order - b.Order;
        }
        return a.ProbeId.localeCompare(b.ProbeId);
    });
}

/** Category filter subset used when `Profile === 'smoke'` (fast baseline compatibility). */
const SMOKE_PROFILE_PROBE_IDS: ReadonlySet<string> = new Set([
    'core-http-surface-and-anon-auth',
    'core-graphql-ws-and-limits',
    'core-multi-principal-rls-fls',
    'bizapps-estate-discovery-and-isolation',
]);

/**
 * Executes all matching registered security probes against the configured target and
 * produces a deterministic, SHA-256 bound {@link SecurityScorecard}.
 */
export async function RunSecurityProbes(options: RunSecurityProbesOptions): Promise<{
    ProbeResults: SecurityProbeResult[];
    Scorecard: SecurityScorecard;
}> {
    const { Context, Categories, IncludeProbes, ExcludeProbes, Probes } = options;

    const urlValidation = await ValidateTargetUrlAsync(Context.TargetApiUrl, Context.AllowLocalTarget);
    if (!urlValidation.Valid) {
        throw new Error(urlValidation.Error);
    }
    Context.TargetApiUrl = urlValidation.NormalizedUrl;

    if (Context.ExplorerUrl) {
        const explorerValidation = await ValidateTargetUrlAsync(Context.ExplorerUrl, Context.AllowLocalTarget);
        if (!explorerValidation.Valid) {
            throw new Error(`Explorer URL invalid: ${explorerValidation.Error}`);
        }
        Context.ExplorerUrl = explorerValidation.NormalizedUrl;
    }

    if (Context.McpServerUrl) {
        const mcpValidation = await ValidateTargetUrlAsync(Context.McpServerUrl, Context.AllowLocalTarget);
        if (!mcpValidation.Valid) {
            throw new Error(`MCP Server URL invalid: ${mcpValidation.Error}`);
        }
        Context.McpServerUrl = mcpValidation.NormalizedUrl;
    }

    if (Context.A2AServerUrl) {
        const a2aValidation = await ValidateTargetUrlAsync(Context.A2AServerUrl, Context.AllowLocalTarget);
        if (!a2aValidation.Valid) {
            throw new Error(`A2A Server URL invalid: ${a2aValidation.Error}`);
        }
        Context.A2AServerUrl = a2aValidation.NormalizedUrl;
    }

    if (Context.PagesGate?.PageUrl) {
        const rawPageUrl = Context.PagesGate.PageUrl.trim();
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPageUrl)) {
            const pageValidation = await ValidateTargetUrlAsync(rawPageUrl, Context.AllowLocalTarget);
            if (!pageValidation.Valid) {
                throw new Error(`PagesGate.PageUrl invalid: ${pageValidation.Error}`);
            }
            Context.PagesGate = { ...Context.PagesGate, PageUrl: pageValidation.NormalizedUrl };
        }
    }

    const candidates = Probes
        ? [...Probes]
        : DiscoverRegisteredSecurityProbes();

    const categorySet = Categories && Categories.length > 0
        ? new Set(Categories.map((c) => c.trim().toLowerCase()).filter(Boolean))
        : null;
    const includeSet = IncludeProbes && IncludeProbes.length > 0
        ? new Set(IncludeProbes.map((id) => id.trim()).filter(Boolean))
        : null;
    const excludeSet = ExcludeProbes && ExcludeProbes.length > 0
        ? new Set(ExcludeProbes.map((id) => id.trim()).filter(Boolean))
        : null;

    const selected = candidates.filter((probe) => {
        if (excludeSet?.has(probe.ProbeId)) {
            return false;
        }
        if (includeSet && !includeSet.has(probe.ProbeId)) {
            return false;
        }
        if (categorySet && !categorySet.has(probe.Category.toLowerCase())) {
            return false;
        }
        if (Context.Profile === 'smoke' && !includeSet && !categorySet && !SMOKE_PROFILE_PROBE_IDS.has(probe.ProbeId)) {
            return false;
        }
        return probe.AppliesTo(Context);
    });

    const probeResults: SecurityProbeResult[] = [];
    let aborted = false;
    for (const probe of selected) {
        if (Context.AbortSignal?.aborted) {
            aborted = true;
            break;
        }
        const result = await probe.Execute(Context);
        probeResults.push(result);
        if (Context.AbortSignal?.aborted) {
            aborted = true;
            break;
        }
    }

    const scorecard = GenerateSecurityScorecard(probeResults, Context, new Date().toISOString(), aborted);
    return { ProbeResults: probeResults, Scorecard: scorecard };
}
