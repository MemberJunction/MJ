/**
 * Compiles hierarchical Agent Computer Egress Governance policies into `atenet-egress`-ready
 * `SubstrateEgressRule[]` plus explicit deny patterns and hard-blocked CIDRs.
 *
 * Builds cleanly on top of `#7312`'s `CompileSubstrateEgressRules` (100% backwards-compatible with
 * `'none'`, `'mcp-only'`, `'allowlist'`, and `'open'`, preserving `actorJwt` and header credential
 * injection verbatim).
 */

import {
    EffectiveEgressPolicy,
    EgressBaseNetworkPolicy,
    EgressCeilingEnforcementRecord,
    EgressPolicyHierarchyInput,
    EvaluateEgressDestination,
    IsOrgCeilingHardBlockedTarget,
    MatchesEgressPattern,
    NormalizeEgressHostname,
    ORG_CEILING_HARD_DENY_INVARIANTS,
    ResolveEffectiveEgressPolicy,
} from '@memberjunction/ai-core-plus';
import {
    CompileSubstrateEgressRules,
    SubstrateEgressRule,
} from '../substrate/SubstrateControlClient.js';
import { SubstrateCredentialInjectionRule } from '../types.js';

/** Input options for `CompileHierarchicalEgressRules`. */
export interface CompileHierarchicalEgressOptions {
    /** Either a 5-tier policy hierarchy input or an already-resolved `EffectiveEgressPolicy`. */
    Policy: EgressPolicyHierarchyInput | EffectiveEgressPolicy;
    /** Optional LLM vendor API hostnames (defaults to `DEFAULT_LLM_VENDOR_HOSTS`). */
    LlmVendorHosts?: readonly string[];
    /** Optional MJ MCPServer hostname (emits `actorJwt` replacement header rule). */
    McpServerHost?: string;
    /** Optional JWT audience override for MCPServer `actorJwt`. */
    McpJwtAudience?: string;
    /** Additional runtime-provided allowed hostnames (filtered through Org Ceiling & deny rules). */
    AdditionalAllowedHosts?: readonly string[];
    /** Out-of-band credential injection rules for `atenet-egress`. */
    CredentialInjectionRules?: readonly SubstrateCredentialInjectionRule[];
}

/** Deterministic compilation artifact ready for `ISubstrateControlClient.CreateActorEgressPolicy`. */
export interface CompiledHierarchicalEgressPolicy {
    /** Resolved effective policy after Org Ceiling enforcement. */
    EffectivePolicy: EffectiveEgressPolicy;
    /** `atenet-egress`-compatible allow rules (with `actorJwt` & credential injection). */
    SubstrateRules: SubstrateEgressRule[];
    /** Explicit allow host/wildcard patterns surviving deny precedence and ceiling checks. */
    AllowedPatterns: string[];
    /** Explicit deny host/wildcard patterns ordered from highest authority (`org-ceiling`) down. */
    DenyPatterns: string[];
    /** Immutable Org Ceiling CIDR & hostname blocklist for L3/L4/L7 proxy enforcement. */
    HardBlockedTargets: string[];
    /** Lower-tier or runtime-supplied patterns stripped because of Org Ceiling or deny rules. */
    StrippedPatterns: EgressCeilingEnforcementRecord[];
}

function isEffectivePolicy(
    policy: EgressPolicyHierarchyInput | EffectiveEgressPolicy,
): policy is EffectiveEgressPolicy {
    return 'HardDenyInvariants' in policy && 'AllowRules' in policy && 'DenyRules' in policy;
}

/**
 * Compiles a 5-tier hierarchical egress policy into `atenet-egress` rules with strict
 * Org Ceiling precedence and full backwards-compatibility with `CompileSubstrateEgressRules`.
 */
export function CompileHierarchicalEgressRules(
    options: CompileHierarchicalEgressOptions,
): CompiledHierarchicalEgressPolicy {
    const effective = isEffectivePolicy(options.Policy)
        ? options.Policy
        : ResolveEffectiveEgressPolicy(options.Policy);

    const stripped: EgressCeilingEnforcementRecord[] = [...effective.CeilingEnforcements];
    const denyPatterns = collectOrderedDenyPatterns(effective);
    const hardBlockedTargets = collectHardBlockedTargets(effective);

    if (effective.BaseNetworkPolicy === 'none') {
        return {
            EffectivePolicy: effective,
            SubstrateRules: CompileSubstrateEgressRules({
                networkPolicy: 'none',
                llmVendorHosts: options.LlmVendorHosts,
                mcpServerHost: options.McpServerHost,
                mcpJwtAudience: options.McpJwtAudience,
            }),
            AllowedPatterns: [],
            DenyPatterns: denyPatterns,
            HardBlockedTargets: hardBlockedTargets,
            StrippedPatterns: stripped,
        };
    }

    const allowedPatterns = collectSurvivingAllowPatterns(
        effective,
        options.AdditionalAllowedHosts ?? [],
        stripped,
    );

    const basePolicy: EgressBaseNetworkPolicy = effective.BaseNetworkPolicy;
    const compiledNetworkPolicy: EgressBaseNetworkPolicy =
        basePolicy === 'mcp-only' && allowedPatterns.length === 0
            ? 'mcp-only'
            : basePolicy === 'open'
              ? 'open'
              : 'allowlist';

    const substrateRules = CompileSubstrateEgressRules({
        networkPolicy: compiledNetworkPolicy,
        llmVendorHosts: options.LlmVendorHosts,
        mcpServerHost: options.McpServerHost,
        mcpJwtAudience: options.McpJwtAudience,
        allowedHosts: compiledNetworkPolicy === 'allowlist' ? allowedPatterns : undefined,
        credentialInjectionRules: filterCredentialInjections(
            options.CredentialInjectionRules ?? [],
            effective,
            stripped,
        ),
    });

    return {
        EffectivePolicy: effective,
        SubstrateRules: substrateRules,
        AllowedPatterns: allowedPatterns,
        DenyPatterns: denyPatterns,
        HardBlockedTargets: hardBlockedTargets,
        StrippedPatterns: stripped,
    };
}

function stripTrailingDots(value: string): string {
    let end = value.length;
    while (end > 0 && value.charCodeAt(end - 1) === 46 /* '.' */) {
        end -= 1;
    }
    return end === value.length ? value : value.slice(0, end);
}

function collectOrderedDenyPatterns(effective: EffectiveEgressPolicy): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const rule of effective.DenyRules) {
        const normalized = stripTrailingDots(rule.Pattern.trim().toLowerCase());
        if (normalized && !seen.has(normalized)) {
            seen.add(normalized);
            out.push(normalized);
        }
    }
    return out;
}

function collectHardBlockedTargets(effective: EffectiveEgressPolicy): string[] {
    const targets: string[] = [];
    for (const inv of ORG_CEILING_HARD_DENY_INVARIANTS) {
        if (!inv.AlwaysLocked && inv.Id === 'raw-ip-literals' && !effective.BlockRawIpLiterals) {
            continue;
        }
        for (const t of inv.Targets) {
            targets.push(t);
        }
    }
    return targets;
}

function collectSurvivingAllowPatterns(
    effective: EffectiveEgressPolicy,
    additionalHosts: readonly string[],
    stripped: EgressCeilingEnforcementRecord[],
): string[] {
    const surviving = new Set<string>();

    for (const rule of effective.AllowRules) {
        const pattern = stripTrailingDots(rule.Pattern.trim().toLowerCase());
        if (!pattern) continue;

        if (pattern.startsWith('*.')) {
            const probeHost = `probe.${pattern.slice(2)}`;
            const probeEval = EvaluateEgressDestination(effective, probeHost);
            if (!probeEval.Allowed) {
                stripped.push({
                    Kind: 'allow-rule',
                    Target: pattern,
                    RequestedByTier: rule.SourceTier ?? 'agent',
                    Reason: probeEval.Reason,
                });
                continue;
            }
            surviving.add(pattern);
            continue;
        }

        const evalResult = EvaluateEgressDestination(effective, pattern);
        if (!evalResult.Allowed) {
            stripped.push({
                Kind: 'allow-rule',
                Target: pattern,
                RequestedByTier: rule.SourceTier ?? 'agent',
                Reason: evalResult.Reason,
            });
            continue;
        }
        surviving.add(evalResult.NormalizedHostname ?? pattern);
    }

    for (const rawHost of additionalHosts) {
        const cleaned = stripTrailingDots(rawHost.trim().toLowerCase());
        if (!cleaned) continue;

        if (cleaned.startsWith('*.')) {
            const probe = `probe.${cleaned.slice(2)}`;
            const hardCheck = IsOrgCeilingHardBlockedTarget(probe, false);
            if (hardCheck.Blocked || isBlockedByAnyDeny(probe, effective)) {
                stripped.push({
                    Kind: 'allow-rule',
                    Target: cleaned,
                    RequestedByTier: 'agent',
                    Reason: hardCheck.Blocked ? hardCheck.Reason : `Blocked by explicit deny rule.`,
                });
                continue;
            }
            surviving.add(cleaned);
            continue;
        }

        const normalized = NormalizeEgressHostname(cleaned);
        if (!normalized) {
            stripped.push({
                Kind: 'allow-rule',
                Target: rawHost,
                RequestedByTier: 'agent',
                Reason: 'Invalid runtime allowed host rejected.',
            });
            continue;
        }
        const hardCheck = IsOrgCeilingHardBlockedTarget(normalized, effective.BlockRawIpLiterals);
        if (hardCheck.Blocked || isBlockedByAnyDeny(normalized, effective)) {
            stripped.push({
                Kind: 'allow-rule',
                Target: rawHost,
                RequestedByTier: 'agent',
                Reason: hardCheck.Blocked ? hardCheck.Reason : `Blocked by explicit deny rule.`,
            });
            continue;
        }
        surviving.add(normalized);
    }

    return Array.from(surviving).sort();
}

function isBlockedByAnyDeny(normalizedHost: string, effective: EffectiveEgressPolicy): boolean {
    return effective.DenyRules.some((rule) => MatchesEgressPattern(normalizedHost, rule.Pattern));
}

function filterCredentialInjections(
    rules: readonly SubstrateCredentialInjectionRule[],
    effective: EffectiveEgressPolicy,
    stripped: EgressCeilingEnforcementRecord[],
): SubstrateCredentialInjectionRule[] {
    const out: SubstrateCredentialInjectionRule[] = [];
    for (const rule of rules) {
        const normalized = NormalizeEgressHostname(rule.Hostname);
        if (!normalized) continue;
        const hardCheck = IsOrgCeilingHardBlockedTarget(normalized, effective.BlockRawIpLiterals);
        if (hardCheck.Blocked || isBlockedByAnyDeny(normalized, effective)) {
            stripped.push({
                Kind: 'allow-rule',
                Target: rule.Hostname,
                RequestedByTier: 'agent',
                Reason: `Credential injection rule stripped: ${hardCheck.Blocked ? hardCheck.Reason : 'host is denied by policy.'}`,
            });
            continue;
        }
        out.push(rule);
    }
    return out;
}
