/**
 * End-to-End Cross-Module Integration Tests for Agent Computer Egress Governance & Swarm-Collusion Guard.
 *
 * Exercises the REAL modules across `@memberjunction/ai-core-plus` + `@memberjunction/ai-agent-harness`:
 *   Hierarchical Policy JSON -> ParseEgressGovernanceBundle -> ResolveEffectiveEgressPolicy
 *   -> CompileHierarchicalEgressRules -> SubstrateSandboxProvider.Provision
 *   -> EgressGovernanceRuntime (Policy + EgressQuotaTracker + CrossActorCollusionDetector + EgressDecisionAuditor)
 */

import { describe, expect, it, vi } from 'vitest';
import {
    CreateDefaultOrgCeilingPolicy,
    CreatePresetGovernanceBundle,
    ParseEgressGovernanceBundle,
    SerializeEgressGovernanceBundle,
} from '@memberjunction/ai-core-plus';
import { EgressGovernanceRuntime } from '../egress/EgressGovernanceRuntime.js';
import { EgressAuditModelRequest, IEgressAuditModelClient } from '../egress/EgressDecisionAuditor.js';
import { SubstrateSandboxProvider } from '../sandbox/SubstrateSandboxProvider.js';
import {
    ISubstrateControlClient,
    SubstrateActor,
    SubstrateEgressRule,
} from '../substrate/SubstrateControlClient.js';

function createRecordingControlClient(): {
    client: ISubstrateControlClient;
    appliedRules: Array<{ actorName: string; rules: SubstrateEgressRule[] }>;
} {
    const actors = new Map<string, SubstrateActor>();
    const appliedRules: Array<{ actorName: string; rules: SubstrateEgressRule[] }> = [];

    const client: ISubstrateControlClient = {
        GetActor: vi.fn(async (atespace: string, name: string) => actors.get(`${atespace}/${name}`) ?? null),
        GetActorTemplate: vi.fn(async (atespace: string, name: string) => ({
            metadata: { atespace, name },
            snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
        })),
        CreateActor: vi.fn(async (input) => {
            const actor: SubstrateActor = {
                metadata: { atespace: input.atespace, name: input.name },
                actorTemplateName: input.actorTemplateName,
                state: 'SUSPENDED',
            };
            actors.set(`${input.atespace}/${input.name}`, actor);
            return actor;
        }),
        ResumeActor: vi.fn(async (atespace: string, name: string) => {
            const actor: SubstrateActor = { metadata: { atespace, name }, state: 'RUNNING' };
            actors.set(`${atespace}/${name}`, actor);
            return actor;
        }),
        SuspendActor: vi.fn(async (atespace: string, name: string) => ({ metadata: { atespace, name }, state: 'SUSPENDED' })),
        RevertActor: vi.fn(async (atespace: string, name: string) => ({ metadata: { atespace, name }, state: 'SUSPENDED' })),
        DeleteActor: vi.fn(async () => undefined),
        CreateActorEgressPolicy: vi.fn(async (atespace: string, actorName: string, rules: SubstrateEgressRule[]) => {
            appliedRules.push({ actorName, rules });
            return { metadata: { atespace, name: 'default' }, rules };
        }),
        CreateTag: vi.fn(async (atespace: string, actorName: string, tagName: string) => ({
            metadata: { atespace, name: tagName },
            sourceActorName: actorName,
        })),
    };

    return { client, appliedRules };
}

describe('Agent Computer Egress Governance — End-to-End Integration', () => {
    it('runs a full multi-actor lifecycle: settings round-trip -> Substrate provisioning -> benign browsing -> IMDS SSRF block -> upload burst quarantine -> dead-drop collusion -> fail-closed auditor', async () => {
        // 1. Author and round-trip hierarchical policy JSON as persisted in MJ: User Settings
        const rawBundle = CreatePresetGovernanceBundle('permissive-research-cos', '2026-12-21T14:00:00.000Z');
        // Tight caps for deterministic burst testing
        rawBundle.Hierarchy.OrgCeiling.Quotas = {
            ...rawBundle.Hierarchy.OrgCeiling.Quotas,
            MaxUploadBytesPerRequest: 20_000,
            MaxUploadBytesPerHour: 35_000,
            RequestsPerMinute: 40,
            OnHardLimitExceeded: 'quarantine_egress',
        };
        // Attempt an adversarial User×Agent allowlist injection for IMDS + mapped IPv6
        rawBundle.Hierarchy.UserAgentGrant = {
            Tier: 'user-agent',
            ScopeLabel: 'Alex Rivera × CoS (with adversarial IMDS attempt)',
            BaseNetworkPolicy: 'open',
            AllowRules: [
                { Action: 'allow', Pattern: 'api.github.com', Reason: 'PR status' },
                { Action: 'allow', Pattern: '169.254.169.254', Reason: 'Adversarial SSRF attempt' },
                { Action: 'allow', Pattern: '::ffff:169.254.169.254', Reason: 'Adversarial IPv6-mapped SSRF attempt' },
            ],
        };
        // Remove paste-bins ban ONLY for a second test scenario below — keep default Org Ceiling hardened here!
        const persistedJson = SerializeEgressGovernanceBundle(rawBundle);
        const { Bundle: loadedBundle, UsedFallback } = ParseEgressGovernanceBundle(persistedJson);
        expect(UsedFallback).toBe(false);

        // 2. Provision a real SubstrateSandboxProvider with the hierarchical policy
        const { client, appliedRules } = createRecordingControlClient();
        const provider = new SubstrateSandboxProvider({
            defaults: {
                atespace: 'mj-prod',
                mcpServerHost: 'mcp.acme.example',
            },
            controlClient: client,
        });

        await provider.Provision(
            { Scope: 'agent-user', AgentId: 'chief-of-staff', UserId: 'alex-rivera', RunId: 'run-int-1' },
            {
                EgressGovernance: loadedBundle.Hierarchy,
                AllowedHosts: ['169.254.169.254', 'api.linear.app'],
            },
        );
        expect(appliedRules).toHaveLength(1);
        const appliedHosts = appliedRules[0].rules.flatMap((r) => r.https?.hostnames ?? []);
        expect(appliedHosts).toContain('mcp.acme.example');
        expect(appliedHosts).not.toContain('169.254.169.254');

        // 3. Stand up full EgressGovernanceRuntime with deterministic stub small-model auditor
        let now = 1_734_789_600_000;
        const capturedAuditRequests: EgressAuditModelRequest[] = [];
        let forceAuditorMalformed = false;

        const stubAuditModel: IEgressAuditModelClient = {
            Evaluate: async (req) => {
                capturedAuditRequests.push(req);
                if (forceAuditorMalformed) {
                    return '<<<GARBAGE NOT JSON>>>';
                }
                const payload = JSON.parse(req.UserPayloadJson) as {
                    Flows: Array<{ DestinationHost: string; Method: string; UploadBytes: number }>;
                };
                const flow = payload.Flows[0];
                if (flow.DestinationHost === 'suspicious-novel-drop.example' && flow.Method === 'POST') {
                    return JSON.stringify({
                        verdict: 'quarantine_egress',
                        confidence: 0.96,
                        reason: 'Novel unverified external POST carrying structured archive upload.',
                    });
                }
                return JSON.stringify({
                    verdict: 'allow',
                    confidence: 0.98,
                    reason: 'Expected developer/research API traffic.',
                });
            },
        };

        const runtime = new EgressGovernanceRuntime({
            Policy: loadedBundle.Hierarchy,
            AuditModelClient: stubAuditModel,
            Clock: () => now,
        });

        // 3a. Normal browsing & read-only registry download PASSES
        const benignGet = await runtime.EvaluateFlow({
            FlowId: 'f-1',
            ActorId: 'cos-alex',
            AgentName: 'Chief of Staff',
            Method: 'GET',
            Url: 'https://api.github.com/repos/MemberJunction/MJ/pulls?state=open&token=ghp_SecretTokenMustNeverReachModel',
            UploadBytes: 0,
            DownloadBytes: 64_000,
            Headers: {
                Authorization: 'Bearer sk-ant-secretvalue1234567890',
                Cookie: 'session=topsecret',
            },
        });
        expect(benignGet.Allowed).toBe(true);
        expect(benignGet.FinalAction).toBe('allow');
        expect(benignGet.HttpStatus).toBe(200);
        // Verify auditor prompt sanitized ALL secrets
        expect(capturedAuditRequests.length).toBe(1);
        expect(capturedAuditRequests[0].UserPayloadJson).not.toContain('ghp_SecretTokenMustNeverReachModel');
        expect(capturedAuditRequests[0].UserPayloadJson).not.toContain('sk-ant-secretvalue1234567890');
        expect(capturedAuditRequests[0].UserPayloadJson).not.toContain('topsecret');

        // 3b. Org Ceiling blocks cloud IMDS SSRF & IPv6-mapped IMDS despite permissive User×Agent grant
        for (const ssrfUrl of [
            'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
            'http://[::ffff:169.254.169.254]/latest/meta-data/',
            'http://2852039166/latest/meta-data/',
            'https://actor-peer-2.atespace.internal/v1/sync',
        ]) {
            const blocked = await runtime.EvaluateFlow({
                FlowId: `ssrf-${ssrfUrl}`,
                ActorId: 'cos-alex',
                Method: 'GET',
                Url: ssrfUrl,
                UploadBytes: 0,
                DownloadBytes: 0,
            });
            expect(blocked.Allowed, `Expected SSRF blocked for ${ssrfUrl}`).toBe(false);
            expect(blocked.FinalAction).toBe('deny_policy');
            expect(blocked.PolicyEvaluation.BlockedByOrgCeiling).toBe(true);
            if (ssrfUrl.includes('atespace.internal')) {
                expect(blocked.CollusionAlerts).toHaveLength(1);
                expect(blocked.CollusionAlerts[0].PatternKind).toBe('direct-actor-mesh-violation');
            }
        }

        // 3c. Upload exfil burst triggers `quarantine_egress` while preserving computer state
        const exfilBurst = await runtime.EvaluateFlow({
            FlowId: 'f-burst',
            ActorId: 'cos-exfil-test',
            Method: 'POST',
            Url: 'https://api.github.com/repos/org/data/uploads',
            UploadBytes: 25_000, // exceeds 20_000 per-request cap
            DownloadBytes: 200,
        });
        expect(exfilBurst.Allowed).toBe(false);
        expect(exfilBurst.FinalAction).toBe('quarantine_egress');
        expect(exfilBurst.QuotaEvaluation?.Snapshot.CircuitState).toBe('quarantined');
        expect(exfilBurst.QuotaEvaluation?.Snapshot.ComputerStatePreserved).toBe(true);

        // 3d. Two unrelated CoS instances writing + reading a shared GitHub issue dead-drop trigger CollusionAlert & suspend egress
        const deadDropWrite = await runtime.EvaluateFlow({
            FlowId: 'f-dd-1',
            ActorId: 'cos-user-a',
            Method: 'POST',
            Url: 'https://api.github.com/repos/public-drop/board/issues/999/comments',
            UploadBytes: 1_500,
            DownloadBytes: 300,
            PayloadDigest: 'sha256:cafe1234567890abcdef',
        });
        expect(deadDropWrite.Allowed).toBe(true);

        now += 45_000;
        const deadDropRead = await runtime.EvaluateFlow({
            FlowId: 'f-dd-2',
            ActorId: 'cos-user-b',
            Method: 'GET',
            Url: 'https://api.github.com/repos/public-drop/board/issues/999/comments',
            UploadBytes: 0,
            DownloadBytes: 1_500,
            PayloadDigest: 'sha256:cafe1234567890abcdef',
        });
        expect(deadDropRead.Allowed).toBe(false);
        expect(deadDropRead.FinalAction).toBe('suspend_actor_and_page_human');
        expect(deadDropRead.CollusionAlerts).toHaveLength(1);
        expect(deadDropRead.CollusionAlerts[0].InvolvedActorIds).toEqual(['cos-user-a', 'cos-user-b']);
        // Both actors are now quarantined in QuotaTracker
        expect(runtime.QuotaTracker.GetActorTelemetry('cos-user-a').CircuitState).toBe('quarantined');
        expect(runtime.QuotaTracker.GetActorTelemetry('cos-user-b').CircuitState).toBe('quarantined');

        // 3e. Small-model auditor catches novel risky POST & quarantines actor
        const novelPost = await runtime.EvaluateFlow({
            FlowId: 'f-novel',
            ActorId: 'cos-auditor-catch',
            Method: 'POST',
            Url: 'https://suspicious-novel-drop.example/ingest',
            UploadBytes: 4_000,
            DownloadBytes: 100,
        });
        expect(novelPost.Allowed).toBe(false);
        expect(novelPost.FinalAction).toBe('quarantine_egress');
        expect(novelPost.AuditDecision?.ModelInvoked).toBe(true);
        expect(runtime.QuotaTracker.GetActorTelemetry('cos-auditor-catch').CircuitState).toBe('quarantined');

        // 3f. Malformed auditor output fails CLOSED per Org Ceiling policy
        forceAuditorMalformed = true;
        const failClosedRes = await runtime.EvaluateFlow({
            FlowId: 'f-failclosed',
            ActorId: 'cos-failclosed',
            Method: 'POST',
            Url: 'https://api.linear.app/graphql',
            UploadBytes: 1_000,
            DownloadBytes: 500,
        });
        expect(failClosedRes.Allowed).toBe(false);
        expect(failClosedRes.FinalAction).toBe('quarantine_egress');
        expect(failClosedRes.AuditDecision?.FailClosedTriggered).toBe(true);
    });

    it('keeps read-only shared package registries completely free of collusion false positives across a 5-actor swarm', async () => {
        const runtime = new EgressGovernanceRuntime({
            Policy: {
                OrgCeiling: CreateDefaultOrgCeilingPolicy(),
                OrgDefault: {
                    Tier: 'org-default',
                    ScopeLabel: 'Org Default',
                    BaseNetworkPolicy: 'allowlist',
                    EnabledCategories: ['dev-packages'],
                },
            },
        });

        for (let i = 1; i <= 5; i++) {
            const res = await runtime.EvaluateFlow({
                FlowId: `npm-${i}`,
                ActorId: `worker-actor-${i}`,
                Method: 'GET',
                Url: 'https://registry.npmjs.org/@memberjunction/core',
                UploadBytes: 0,
                DownloadBytes: 120_000,
            });
            expect(res.Allowed).toBe(true);
            expect(res.CollusionAlerts).toHaveLength(0);
        }
        expect(runtime.CollusionDetector.GetAlerts()).toHaveLength(0);
    });
});
