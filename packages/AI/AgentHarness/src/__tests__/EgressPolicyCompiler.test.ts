import { describe, expect, it } from 'vitest';
import {
    CreateDefaultOrgCeilingPolicy,
    CreatePresetGovernanceBundle,
    EvaluateEgressDestination,
    ResolveEffectiveEgressPolicy,
} from '@memberjunction/ai-core-plus';
import { CompileHierarchicalEgressRules } from '../egress/CompileHierarchicalEgressRules.js';
import { DEFAULT_LLM_VENDOR_HOSTS } from '../substrate/SubstrateControlClient.js';

describe('CompileHierarchicalEgressRules', () => {
    it('preserves none network policy semantics (empty SubstrateRules)', () => {
        const compiled = CompileHierarchicalEgressRules({
            Policy: {
                OrgCeiling: CreateDefaultOrgCeilingPolicy(),
                OrgDefault: {
                    Tier: 'org-default',
                    ScopeLabel: 'Airgapped',
                    BaseNetworkPolicy: 'none',
                },
            },
            McpServerHost: 'mj-mcp.internal.example.com',
            AdditionalAllowedHosts: ['api.github.com'],
        });

        expect(compiled.SubstrateRules).toEqual([]);
        expect(compiled.AllowedPatterns).toEqual([]);
        expect(compiled.HardBlockedTargets).toContain('169.254.169.254');
    });

    it('preserves mcp-only semantics with actorJwt header injection and LLM vendor hosts', () => {
        const compiled = CompileHierarchicalEgressRules({
            Policy: {
                OrgCeiling: CreateDefaultOrgCeilingPolicy(),
                OrgDefault: {
                    Tier: 'org-default',
                    ScopeLabel: 'MCP-Only Org',
                    BaseNetworkPolicy: 'mcp-only',
                },
            },
            McpServerHost: 'mcp.company.example',
            McpJwtAudience: 'https://mcp.company.example/v1',
        });

        expect(compiled.SubstrateRules).toHaveLength(2);
        const mcpRule = compiled.SubstrateRules.find((r) => r.https?.hostnames.includes('mcp.company.example'));
        expect(mcpRule?.https?.effects?.replaceHeaders?.[0]?.actorJwt?.audiences).toEqual([
            'https://mcp.company.example/v1',
        ]);
        const llmRule = compiled.SubstrateRules.find((r) => r.https?.hostnames.includes(DEFAULT_LLM_VENDOR_HOSTS[0]));
        expect(llmRule?.https?.hostnames).toEqual([...DEFAULT_LLM_VENDOR_HOSTS].sort());
    });

    it('expands enabled categories and wildcards while stripping Org Ceiling hard denies and banned categories', () => {
        const compiled = CompileHierarchicalEgressRules({
            Policy: {
                OrgCeiling: CreateDefaultOrgCeilingPolicy(),
                OrgDefault: {
                    Tier: 'org-default',
                    ScopeLabel: 'Dev Default',
                    BaseNetworkPolicy: 'allowlist',
                    EnabledCategories: ['dev-packages', 'github'],
                },
                AgentPolicy: {
                    Tier: 'agent',
                    ScopeLabel: 'Build Agent',
                    EnabledCategories: ['paste-bins'], // banned by Org Ceiling
                    AllowRules: [
                        { Action: 'allow', Pattern: '*.docs.example.com' },
                        { Action: 'allow', Pattern: '169.254.169.254' }, // IMDS blocked
                        { Action: 'allow', Pattern: '10.1.2.3' }, // RFC1918 blocked
                        { Action: 'allow', Pattern: 'gist.github.com' }, // banned via paste-bins
                    ],
                },
            },
            AdditionalAllowedHosts: ['192.168.0.1', 'foo.ngrok-free.app', 'releases.hashicorp.com'],
            CredentialInjectionRules: [
                { Hostname: 'api.github.com', Header: 'Authorization', Prefix: 'Bearer ', CredentialUri: 'mj://cred/gh' },
                { Hostname: '169.254.169.254', Header: 'X-Metadata', CredentialUri: 'mj://cred/bad' },
            ],
        });

        expect(compiled.AllowedPatterns).toContain('registry.npmjs.org');
        expect(compiled.AllowedPatterns).toContain('api.github.com');
        expect(compiled.AllowedPatterns).toContain('*.docs.example.com');
        expect(compiled.AllowedPatterns).toContain('releases.hashicorp.com');

        // Stripped forbidden targets never appear in AllowedPatterns or SubstrateRules
        for (const forbidden of ['169.254.169.254', '10.1.2.3', '192.168.0.1', 'gist.github.com', 'foo.ngrok-free.app']) {
            expect(compiled.AllowedPatterns).not.toContain(forbidden);
            expect(
                compiled.SubstrateRules.some((r) => r.https?.hostnames.includes(forbidden)),
            ).toBe(false);
        }

        // Credential injection kept for api.github.com and stripped for 169.254.169.254
        const ghRule = compiled.SubstrateRules.find((r) => r.https?.hostnames.includes('api.github.com'));
        expect(ghRule?.https?.effects?.replaceHeaders?.[0]?.credentialUri).toBe('mj://cred/gh');
        expect(compiled.StrippedPatterns.length).toBeGreaterThanOrEqual(6);
    });

    it('accepts a pre-resolved EffectiveEgressPolicy and keeps open mode bounded by DenyPatterns and HardBlockedTargets', () => {
        const bundle = CreatePresetGovernanceBundle('permissive-research-cos');
        const effective = ResolveEffectiveEgressPolicy(bundle.Hierarchy);
        const compiled = CompileHierarchicalEgressRules({ Policy: effective });

        expect(compiled.SubstrateRules.some((r) => r.https?.hostnames.includes('*'))).toBe(true);
        expect(compiled.DenyPatterns).toContain('*.dropbox.com');
        expect(compiled.DenyPatterns).toContain('gist.github.com');
        expect(compiled.DenyPatterns).toContain('*.ngrok-free.app');
        expect(compiled.HardBlockedTargets).toContain('169.254.169.254');
        expect(EvaluateEgressDestination(compiled.EffectivePolicy, 'https://files.dropbox.com/upload').Allowed).toBe(false);
    });
});
