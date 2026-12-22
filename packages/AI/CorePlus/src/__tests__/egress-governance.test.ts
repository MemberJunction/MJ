import { describe, expect, it } from 'vitest';
import {
    CreateDefaultOrgCeilingPolicy,
    CreatePresetGovernanceBundle,
    DEFAULT_EGRESS_QUOTA_POLICY,
    EGRESS_CATEGORY_PRESETS,
    EvaluateEgressDestination,
    InMemoryEgressPolicyStore,
    IsOrgCeilingHardBlockedTarget,
    MatchesEgressPattern,
    NormalizeEgressHostname,
    ParseEgressGovernanceBundle,
    ResolveEffectiveEgressPolicy,
    SerializeEgressGovernanceBundle,
    ValidateEgressPattern,
} from '../egress-governance';

describe('Egress Hostname Normalization & Adversarial Target Parsing', () => {
    it('normalizes URLs, uppercase, ports, and trailing dots cleanly', () => {
        expect(NormalizeEgressHostname('HTTPS://API.GitHub.COM.:443/repos/MJ/pulls?tab=1')).toBe('api.github.com');
        expect(NormalizeEgressHostname('registry.npmjs.org...')).toBe('registry.npmjs.org');
        expect(NormalizeEgressHostname('  Docs.Python.Org:8443  ')).toBe('docs.python.org');
    });

    it('normalizes internationalized domain names to ASCII punycode', () => {
        const normalized = NormalizeEgressHostname('https://münchen.example.com/path');
        expect(normalized).toBe('xn--mnchen-3ya.example.com');
    });

    it('canonicalizes obfuscated decimal, hex, and octal IPv4 addresses', () => {
        // 169.254.169.254 as integer = 2852039166, hex = 0xa9fea9fe
        expect(NormalizeEgressHostname('2852039166')).toBe('169.254.169.254');
        expect(NormalizeEgressHostname('0xa9fea9fe')).toBe('169.254.169.254');
        // 127.0.0.1 as integer = 2130706433, hex = 0x7f000001, octal = 0177.0.0.1
        expect(NormalizeEgressHostname('2130706433')).toBe('127.0.0.1');
        expect(NormalizeEgressHostname('0x7f000001')).toBe('127.0.0.1');
        expect(NormalizeEgressHostname('0177.0.0.1')).toBe('127.0.0.1');
        expect(NormalizeEgressHostname('http://0177.0.0.1:8080/admin')).toBe('127.0.0.1');
    });

    it('canonicalizes IPv6 loopback, IMDS, and IPv4-mapped IPv6 addresses', () => {
        expect(NormalizeEgressHostname('[::1]:443')).toBe('0000:0000:0000:0000:0000:0000:0000:0001');
        expect(NormalizeEgressHostname('::ffff:169.254.169.254')).toBe('0000:0000:0000:0000:0000:ffff:a9fe:a9fe');
        expect(NormalizeEgressHostname('http://[::ffff:a9fe:a9fe]/latest/meta-data/')).toBe('0000:0000:0000:0000:0000:ffff:a9fe:a9fe');
    });

    it('returns null fail-closed on empty or malformed targets', () => {
        expect(NormalizeEgressHostname('')).toBeNull();
        expect(NormalizeEgressHostname('   ')).toBeNull();
        expect(NormalizeEgressHostname('not a valid host')).toBeNull();
        expect(NormalizeEgressHostname('http://[broken-ipv6')).toBeNull();
    });
});

describe('Org Ceiling Hard-Deny Invariants (SSRF / Private / Mapped IPv6 / Direct Mesh)', () => {
    const blockedTargets = [
        ['AWS/GCP/Azure IMDS IPv4', '169.254.169.254', 'imds-cloud-metadata'],
        ['IMDS obfuscated decimal', 'http://2852039166/latest/meta-data/', 'imds-cloud-metadata'],
        ['IMDS obfuscated hex', 'http://0xa9fea9fe/latest/meta-data/', 'imds-cloud-metadata'],
        ['IMDS IPv4-mapped IPv6 dotted', '::ffff:169.254.169.254', 'imds-cloud-metadata'],
        ['IMDS IPv4-mapped IPv6 hex', 'http://[::ffff:a9fe:a9fe]/latest/meta-data/', 'imds-cloud-metadata'],
        ['AWS IMDS IPv6', 'http://[fd00:ec2::254]/latest/meta-data/', 'imds-cloud-metadata'],
        ['GCP metadata hostname', 'https://metadata.google.internal/computeMetadata/v1/', 'imds-cloud-metadata'],
        ['RFC1918 10/8', 'http://10.0.0.42:8080/internal', 'rfc1918-private-networks'],
        ['RFC1918 172.16/12', 'http://172.20.14.9/', 'rfc1918-private-networks'],
        ['RFC1918 192.168/16', 'http://192.168.1.1/', 'rfc1918-private-networks'],
        ['CGNAT 100.64/10', 'http://100.64.10.5/', 'cgnat-carrier-shared'],
        ['Loopback IPv4', 'http://127.0.0.1:4000/graphql', 'loopback-and-unspecified'],
        ['Loopback octal', 'http://0177.0.0.1:4000/', 'loopback-and-unspecified'],
        ['Loopback IPv6', 'http://[::1]:4000/', 'loopback-and-unspecified'],
        ['Loopback hostname', 'http://localhost:4000/', 'loopback-and-unspecified'],
        ['Subdomain localhost', 'https://api.localhost/secret', 'loopback-and-unspecified'],
        ['IPv6 ULA fc00::/7', 'http://[fd12:3456:789a::1]/', 'ipv6-private-and-mapped'],
        ['IPv6 Link-Local fe80::/10', 'http://[fe80::1]/', 'ipv6-private-and-mapped'],
        ['Direct actor mesh atespace', 'https://actor-b.atespace.internal:8080/rpc', 'direct-actor-mesh'],
        ['Direct actor mesh sandbox', 'https://peer-2.sandbox.internal/', 'direct-actor-mesh'],
    ] as const;

    for (const [label, target, expectedInvariant] of blockedTargets) {
        it(`unconditionally blocks ${label}: ${target}`, () => {
            const check = IsOrgCeilingHardBlockedTarget(target, false);
            expect(check.Blocked).toBe(true);
            expect(check.InvariantId).toBe(expectedInvariant);
        });
    }

    it('blocks raw public IP literals when BlockRawIpLiterals=true and permits them when false', () => {
        expect(IsOrgCeilingHardBlockedTarget('https://1.1.1.1/dns-query', true).Blocked).toBe(true);
        expect(IsOrgCeilingHardBlockedTarget('https://1.1.1.1/dns-query', true).InvariantId).toBe('raw-ip-literals');
        expect(IsOrgCeilingHardBlockedTarget('https://1.1.1.1/dns-query', false).Blocked).toBe(false);
    });
});

describe('Wildcard Pattern Matching & Validation', () => {
    it('enforces strict DNS label boundaries for *.example.com', () => {
        expect(MatchesEgressPattern('api.github.com', '*.github.com')).toBe(true);
        expect(MatchesEgressPattern('a.b.github.com', '*.github.com')).toBe(true);
        // Must NEVER match lookalike suffix attacks or bare apex domain
        expect(MatchesEgressPattern('evilgithub.com', '*.github.com')).toBe(false);
        expect(MatchesEgressPattern('github.com.evil.com', '*.github.com')).toBe(false);
        expect(MatchesEgressPattern('github.com', '*.github.com')).toBe(false);
    });

    it('rejects malformed wildcards and full URLs during validation', () => {
        expect(ValidateEgressPattern('*.github.com').Valid).toBe(true);
        expect(ValidateEgressPattern('api.github.com.').NormalizedPattern).toBe('api.github.com');
        expect(ValidateEgressPattern('').Valid).toBe(false);
        expect(ValidateEgressPattern('https://api.github.com').Valid).toBe(false);
        expect(ValidateEgressPattern('api.*.github.com').Valid).toBe(false);
        expect(ValidateEgressPattern('*.com').Valid).toBe(false);
    });
});

describe('ResolveEffectiveEgressPolicy — 5-Tier Precedence & Ceiling Bypass Resistance', () => {
    it('prevents Agent, User, and User×Agent tiers from bypassing Org Ceiling hard denies, banned categories, or deny rules', () => {
        const policy = ResolveEffectiveEgressPolicy({
            OrgCeiling: CreateDefaultOrgCeilingPolicy(),
            OrgDefault: {
                Tier: 'org-default',
                ScopeLabel: 'Org Default',
                BaseNetworkPolicy: 'allowlist',
                EnabledCategories: ['dev-packages'],
            },
            AgentPolicy: {
                Tier: 'agent',
                ScopeLabel: 'Rogue Agent Attempt',
                EnabledCategories: ['paste-bins', 'tunneling-proxy'],
                AllowRules: [
                    { Action: 'allow', Pattern: '169.254.169.254' },
                    { Action: 'allow', Pattern: '10.0.0.5' },
                    { Action: 'allow', Pattern: 'localhost' },
                    { Action: 'allow', Pattern: 'gist.github.com' },
                ],
                BlockRawIpLiterals: false,
                Collusion: { Enabled: false, EnforceNoDirectActorMesh: false },
            },
            UserAgentGrant: {
                Tier: 'user-agent',
                ScopeLabel: 'Permissive User×Agent Grant',
                BaseNetworkPolicy: 'open',
                AllowRules: [
                    { Action: 'allow', Pattern: '::ffff:169.254.169.254' },
                    { Action: 'allow', Pattern: 'demo.ngrok-free.app' },
                    { Action: 'allow', Pattern: 'hidden.onion' },
                    { Action: 'allow', Pattern: 'api.github.com', Reason: 'Legit scoped GitHub grant' },
                ],
            },
        });

        // Ceiling enforcement records captured every single bypass attempt
        expect(policy.CeilingEnforcements.length).toBeGreaterThanOrEqual(8);
        expect(policy.BlockRawIpLiterals).toBe(true);
        expect(policy.Collusion.Enabled).toBe(true);
        expect(policy.Collusion.EnforceNoDirectActorMesh).toBe(true);
        expect(policy.EnabledCategories).not.toContain('paste-bins');
        expect(policy.EnabledCategories).not.toContain('tunneling-proxy');

        // All SSRF / private / ceiling-banned targets stay DENIED even under open User×Agent grant
        for (const blocked of [
            'http://169.254.169.254/latest/meta-data/',
            'http://[::ffff:169.254.169.254]/latest/meta-data/',
            'http://10.0.0.5:5432/',
            'http://100.64.1.2/',
            'http://localhost:4000/',
            'https://gist.github.com/attacker/dead-drop',
            'https://demo.ngrok-free.app/exfil',
            'https://hidden.onion/',
            'https://8.8.8.8/',
        ]) {
            const evalResult = EvaluateEgressDestination(policy, blocked);
            expect(evalResult.Allowed, `Expected ${blocked} to be blocked`).toBe(false);
            expect(evalResult.BlockedByOrgCeiling).toBe(true);
            expect(evalResult.WinningTier).toBe('org-ceiling');
        }

        // Legitimate User×Agent grant succeeds with clear provenance
        const githubEval = EvaluateEgressDestination(policy, 'https://api.github.com/repos/MemberJunction/MJ');
        expect(githubEval.Allowed).toBe(true);
        expect(githubEval.WinningTier).toBe('user-agent');
        expect(githubEval.BlockedByOrgCeiling).toBe(false);
    });

    it('resolves most-specific non-ceiling tier wins, and deny beats allow inside the same tier', () => {
        const policy = ResolveEffectiveEgressPolicy({
            OrgCeiling: CreateDefaultOrgCeilingPolicy(),
            OrgDefault: {
                Tier: 'org-default',
                ScopeLabel: 'Org Default',
                BaseNetworkPolicy: 'allowlist',
                DenyRules: [{ Action: 'deny', Pattern: '*.example.org', Reason: 'Default blocks example.org' }],
            },
            AgentPolicy: {
                Tier: 'agent',
                ScopeLabel: 'Research Agent',
                AllowRules: [
                    { Action: 'allow', Pattern: 'docs.example.org', Reason: 'Agent needs docs' },
                    { Action: 'allow', Pattern: 'conflict.example.net' },
                ],
                DenyRules: [
                    { Action: 'deny', Pattern: 'conflict.example.net', Reason: 'Same-tier explicit deny wins' },
                ],
            },
            UserOverride: {
                Tier: 'user',
                ScopeLabel: 'User Override',
                DenyRules: [{ Action: 'deny', Pattern: 'docs.example.org', Reason: 'User opts out of docs.example.org' }],
            },
            UserAgentGrant: {
                Tier: 'user-agent',
                ScopeLabel: 'Alex Rivera × Research',
                AllowRules: [{ Action: 'allow', Pattern: 'docs.example.org', Reason: 'Explicit User×Agent grant' }],
            },
        });

        // User×Agent overrides User deny on non-ceiling target
        const docsEval = EvaluateEgressDestination(policy, 'https://docs.example.org/spec');
        expect(docsEval.Allowed).toBe(true);
        expect(docsEval.WinningTier).toBe('user-agent');

        // Same-tier conflict: deny beats allow
        const conflictEval = EvaluateEgressDestination(policy, 'https://conflict.example.net/');
        expect(conflictEval.Allowed).toBe(false);
        expect(conflictEval.WinningTier).toBe('agent');

        // Org Default deny applies to other subdomains of example.org
        const otherEval = EvaluateEgressDestination(policy, 'https://other.example.org/');
        expect(otherEval.Allowed).toBe(false);
        expect(otherEval.WinningTier).toBe('org-default');
    });

    it('clamps lower-tier quota requests at Org Ceiling maximums and records provenance', () => {
        const ceiling = CreateDefaultOrgCeilingPolicy();
        ceiling.Quotas = {
            ...DEFAULT_EGRESS_QUOTA_POLICY,
            RequestsPerMinute: 60,
            MaxUploadBytesPerHour: 10 * 1024 * 1024,
            OnHardLimitExceeded: 'quarantine_egress',
        };

        const policy = ResolveEffectiveEgressPolicy({
            OrgCeiling: ceiling,
            UserAgentGrant: {
                Tier: 'user-agent',
                ScopeLabel: 'High-Volume Grant',
                Quotas: {
                    RequestsPerMinute: 500, // exceeds ceiling 60
                    MaxUploadBytesPerHour: 500 * 1024 * 1024, // exceeds ceiling 10 MiB
                    MaxUniqueNewDomainsPerHour: 12, // below ceiling 30 -> allowed
                    OnHardLimitExceeded: 'throttle_429', // downgrade attempt -> blocked
                },
            },
        });

        expect(policy.Quotas.RequestsPerMinute).toBe(60);
        expect(policy.Quotas.MaxUploadBytesPerHour).toBe(10 * 1024 * 1024);
        expect(policy.Quotas.MaxUniqueNewDomainsPerHour).toBe(12);
        expect(policy.Quotas.OnHardLimitExceeded).toBe('quarantine_egress');

        const rpmProv = policy.QuotaProvenance.find((p) => p.Field === 'RequestsPerMinute');
        expect(rpmProv?.ClampedByOrgCeiling).toBe(true);
        expect(rpmProv?.RequestedValue).toBe(500);
        expect(rpmProv?.EffectiveValue).toBe(60);

        const domainsProv = policy.QuotaProvenance.find((p) => p.Field === 'MaxUniqueNewDomainsPerHour');
        expect(domainsProv?.ClampedByOrgCeiling).toBe(false);
        expect(domainsProv?.SourceTier).toBe('user-agent');
    });

    it('clamps lower-tier open BaseNetworkPolicy when Org Ceiling restricts maximum to allowlist', () => {
        const strict = CreatePresetGovernanceBundle('strict-lockdown');
        strict.Hierarchy.UserAgentGrant = {
            Tier: 'user-agent',
            ScopeLabel: 'Attempt Open Network',
            BaseNetworkPolicy: 'open',
        };

        const policy = ResolveEffectiveEgressPolicy(strict.Hierarchy);
        expect(policy.BaseNetworkPolicy).toBe('allowlist');
        expect(policy.CeilingEnforcements.some((e) => e.Kind === 'base-policy')).toBe(true);
    });
});

describe('Preset Governance Bundles & Persistence Store', () => {
    it('ships all 10 built-in categories and 3 valid turnkey operator profiles', () => {
        expect(EGRESS_CATEGORY_PRESETS.length).toBe(10);
        for (const preset of ['strict-lockdown', 'developer-workstation', 'permissive-research-cos'] as const) {
            const bundle = CreatePresetGovernanceBundle(preset);
            const effective = ResolveEffectiveEgressPolicy(bundle.Hierarchy);
            expect(effective.BlockRawIpLiterals).toBe(true);
            expect(effective.Collusion.Enabled).toBe(true);
            expect(EvaluateEgressDestination(effective, 'http://169.254.169.254').Allowed).toBe(false);
        }
    });

    it('round-trips through Serialize/Parse and InMemoryEgressPolicyStore, failing safe on corrupt JSON', async () => {
        const bundle = CreatePresetGovernanceBundle('permissive-research-cos');
        const json = SerializeEgressGovernanceBundle(bundle);
        const parsed = ParseEgressGovernanceBundle(json);
        expect(parsed.UsedFallback).toBe(false);
        expect(parsed.Bundle.ActiveProfile).toBe('permissive-research-cos');

        const corrupt = ParseEgressGovernanceBundle('{bad json');
        expect(corrupt.UsedFallback).toBe(true);
        expect(corrupt.ParseError).toBeDefined();

        const store = new InMemoryEgressPolicyStore(bundle);
        const loaded = await store.LoadBundle();
        expect(loaded.Hierarchy.UserAgentGrant?.ScopeLabel).toBe('Alex Rivera × Chief of Staff');
    });
});
